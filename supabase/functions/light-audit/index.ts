// supabase/functions/light-audit/index.ts
// Light audit — public page /light-audit (no login, not part of the app): find any business on Google, pick up to 5
// keywords and an area, and see where it ranks (a 7 × 7 grid per keyword) with the top competitors. For showing
// prospects their position. Reports are saved with a share link (/light-audit/<token>).
//  POST { action: 'search', query }                 -> { results: [{ placeId, name, address }] }   (business dropdown)
//  POST { action: 'details', placeId }              -> { business, keywords: [{ keyword, volume }], volumeFor }
//    keyword ideas for the category (categories + AI), checked with DataForSEO (Google Ads monthly searches in the
//    city, like onboarding's keyword research): only searched ones, most searched first. Cached 30 days per category + city.
//  POST { action: 'geocode', query, center? }       -> { results: [{ name, address, lat, lng }] }  (area centre search)
//  POST { action: 'run', placeId, keywords[1..5], center?, areaKm? } -> { token, createdAt, report }
//  POST { action: 'get', token }                    -> { createdAt, report }
// Limits per visitor (hashed IP) per day: 150 searches, 6 audits; 300 audits a day in total.
// Secrets: GOOGLE_PLACES_API_KEY, GROQ_API_KEY (keyword ideas), DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD (search volume;
// without it the ideas show without volume). Verify JWT: off.
import { adminClient } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { NOT_FOUND, places, rankKeywordSquare, type Nearby } from '../_shared/rankGrid.ts'
import { cityVolume, clean } from '../_shared/keywordResearch.ts'

// deno-lint-ignore no-explicit-any
type Any = Record<string, any>

const MAX_KEYWORDS = 5
const GRID = 7 // 7 × 7 = 49 points per keyword
const DEFAULT_AREA_KM = 5.6 // 3.5 × 3.5 miles
const LIMITS = { searches: 150, runs: 6, runsTotal: 300 }

async function ipHash(req: Request) {
  const ip = (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown'
  const data = new TextEncoder().encode(`${ip}|${Deno.env.get('CRON_SECRET') ?? 'lo'}`)
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32)
}

/** Counts a use; false when over today's limit. */
async function use(admin: ReturnType<typeof adminClient>, ip: string, what: 'searches' | 'runs') {
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const { data } = await admin.from('light_audit_usage').select('searches, runs').eq('ip_hash', ip).eq('day', day).maybeSingle()
  const cur = (data as Any) ?? { searches: 0, runs: 0 }
  if (cur[what] >= LIMITS[what]) return false
  await admin.from('light_audit_usage').upsert({ ip_hash: ip, day, searches: cur.searches + (what === 'searches' ? 1 : 0), runs: cur.runs + (what === 'runs' ? 1 : 0) })
  return true
}

async function groq(prompt: string, maxTokens = 900): Promise<string> {
  const key = Deno.env.get('GROQ_API_KEY')
  if (!key) return ''
  const model = Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, temperature: 0.4, max_completion_tokens: maxTokens, ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}), messages: [{ role: 'user', content: prompt }] }),
      signal: AbortSignal.timeout(25_000),
    })
    const body = await res.json()
    return res.ok ? String(body?.choices?.[0]?.message?.content ?? '').trim() : ''
  } catch {
    return ''
  }
}

const title = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase())

/** Ideas with their monthly searches in the city (DataForSEO, as in onboarding): searched ones only, most searched first. */
async function rankedIdeas(admin: ReturnType<typeof adminClient>, category: string, name: string, city: string, state: string) {
  const key = `${category}|${city}|${state}`.toLowerCase()
  const { data: hit } = await admin.from('light_keyword_cache').select('keywords, created_at').eq('key', key).maybeSingle()
  if (hit && Date.now() - new Date(hit.created_at).getTime() < 30 * 86_400_000) return hit.keywords as { keywords: { keyword: string; volume: number | null }[]; volumeFor: string }
  const ideas = await keywordIdeas(category, name, city, 45)
  try {
    const v = await cityVolume([...new Set(ideas.map(clean))], city, state)
    const withVol = ideas
      .map((k) => ({ keyword: k, volume: v.values[clean(k)] ?? null }))
      .filter((x) => (x.volume ?? 0) > 0)
      .sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0))
      .slice(0, 28)
    // Nothing searched (very new or rare category): show the ideas without volume
    const out = withVol.length >= 5 ? { keywords: withVol, volumeFor: v.label } : { keywords: ideas.slice(0, 28).map((k) => ({ keyword: k, volume: v.values[clean(k)] ?? null })), volumeFor: v.label }
    await admin.from('light_keyword_cache').upsert({ key, keywords: out, created_at: new Date().toISOString() })
    return out
  } catch (e) {
    console.error('volume', String(e))
    return { keywords: ideas.slice(0, 28).map((k) => ({ keyword: k, volume: null })), volumeFor: '' }
  }
}

/** Keyword ideas for the category (what people type into Google Maps): categories + AI. */
async function keywordIdeas(category: string, name: string, city: string, max = 28): Promise<string[]> {
  const cat = category || 'Business'
  const base = [cat, `${cat}s`, `Best ${cat}`, `Top ${cat}`, `${cat} Near Me`, `Best ${cat} Near Me`, ...(city ? [`${cat} In ${city}`, `Best ${cat} In ${city}`] : [])]
  const out = await groq(
    [
      `List ${max} Google Maps search keywords that customers type to find a "${cat}" (example business: "${name}"${city ? `, in ${city}` : ''}).`,
      'Mix: the category itself and its plural, best / top, near me, the main types and specialities of this kind of business, features people look for, and buying-intent searches (admissions, fees, booking, open now…).',
      'Short (1–6 words), Title Case, no business names, no duplicates. Reply with a JSON array of strings only.',
    ].join('\n'),
  )
  let ai: string[] = []
  try {
    const m = out.match(/\[[\s\S]*\]/)
    ai = m ? (JSON.parse(m[0]) as unknown[]).map((x) => String(x)) : []
  } catch {
    ai = []
  }
  const seen = new Set<string>()
  return [...base, ...ai]
    .map((k) => title(k).slice(0, 60))
    .filter((k) => k && !seen.has(k.toLowerCase()) && seen.add(k.toLowerCase()))
    .slice(0, max)
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const input = (await req.json().catch(() => ({}))) as Any
  const ip = await ipHash(req)
  try {
    switch (input.action) {
      case 'search': {
        const q = String(input.query ?? '').trim().slice(0, 120)
        if (q.length < 2) return json({ results: [] })
        if (!(await use(admin, ip, 'searches'))) return json({ error: 'Too many searches today. Please try again tomorrow.' }, 429)
        const body = await places('places:autocomplete', 'suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat', {
          method: 'POST',
          body: JSON.stringify({ input: q, languageCode: 'en', regionCode: 'IN', includeQueryPredictions: false }),
        })
        const results = ((body.suggestions ?? []) as Any[])
          .map((s) => s.placePrediction)
          .filter(Boolean)
          .map((p) => ({ placeId: String(p.placeId), name: String(p.structuredFormat?.mainText?.text ?? ''), address: String(p.structuredFormat?.secondaryText?.text ?? '') }))
          .slice(0, 6)
        return json({ results })
      }

      case 'details': {
        const id = String(input.placeId ?? '')
        if (!/^[\w-]{10,300}$/.test(id)) return json({ error: 'Pick the business from the list' }, 400)
        if (!(await use(admin, ip, 'searches'))) return json({ error: 'Too many searches today. Please try again tomorrow.' }, 429)
        const p = await places(`places/${id}`, 'id,displayName,formattedAddress,location,primaryTypeDisplayName,rating,userRatingCount,addressComponents')
        const comps = (p.addressComponents ?? []) as Any[]
        const city = comps.find((c) => (c.types ?? []).includes('locality'))?.longText ?? ''
        const state = comps.find((c) => (c.types ?? []).includes('administrative_area_level_1'))?.longText ?? ''
        const category = String(p.primaryTypeDisplayName?.text ?? '')
        const business = {
          placeId: String(p.id),
          name: String(p.displayName?.text ?? ''),
          address: String(p.formattedAddress ?? ''),
          lat: Number(p.location?.latitude),
          lng: Number(p.location?.longitude),
          category,
          city,
          rating: p.rating ?? null,
          reviewCount: p.userRatingCount ?? null,
        }
        const ideas = await rankedIdeas(admin, category || 'Business', business.name, city, state)
        return json({ business, keywords: ideas.keywords, volumeFor: ideas.volumeFor })
      }

      case 'geocode': {
        const q = String(input.query ?? '').trim().slice(0, 160)
        if (q.length < 3) return json({ results: [] })
        if (!(await use(admin, ip, 'searches'))) return json({ error: 'Too many searches today. Please try again tomorrow.' }, 429)
        const c = input.center
        const body = await places('places:searchText', 'places.displayName,places.formattedAddress,places.location', {
          method: 'POST',
          body: JSON.stringify({ textQuery: q, languageCode: 'en', regionCode: 'IN', pageSize: 5, ...(c && Number.isFinite(c.lat) ? { locationBias: { circle: { center: { latitude: c.lat, longitude: c.lng }, radius: 50000 } } } : {}) }),
        })
        return json({ results: ((body.places ?? []) as Any[]).map((x) => ({ name: x.displayName?.text ?? '', address: x.formattedAddress ?? '', lat: x.location?.latitude, lng: x.location?.longitude })) })
      }

      case 'run': {
        const id = String(input.placeId ?? '')
        if (!/^[\w-]{10,300}$/.test(id)) return json({ error: 'Pick the business from the list' }, 400)
        const keywords = [...new Set(((input.keywords ?? []) as unknown[]).map((k) => String(k).trim().replace(/\s+/g, ' ').slice(0, 80)).filter(Boolean))].slice(0, MAX_KEYWORDS)
        if (!keywords.length) return json({ error: 'Pick at least one keyword' }, 400)
        const since = new Date(Date.now() - 86_400_000).toISOString()
        const { count } = await admin.from('light_audits').select('id', { count: 'exact', head: true }).gte('created_at', since)
        if ((count ?? 0) >= LIMITS.runsTotal) return json({ error: 'The audit is busy today. Please try again tomorrow.' }, 429)
        if (!(await use(admin, ip, 'runs'))) return json({ error: `You can run ${LIMITS.runs} audits a day. Please try again tomorrow.` }, 429)

        const p = await places(`places/${id}`, 'id,displayName,formattedAddress,location,primaryTypeDisplayName,rating,userRatingCount')
        const business = { name: String(p.displayName?.text ?? ''), address: String(p.formattedAddress ?? ''), category: String(p.primaryTypeDisplayName?.text ?? ''), rating: p.rating ?? null, reviewCount: p.userRatingCount ?? null, lat: Number(p.location?.latitude), lng: Number(p.location?.longitude) }
        if (!Number.isFinite(business.lat)) return json({ error: 'Could not get the business location from Google' }, 400)
        const c = input.center
        const center = c && Number.isFinite(c.lat) && Number.isFinite(c.lng) && Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180 ? { lat: Number(c.lat), lng: Number(c.lng) } : { lat: business.lat, lng: business.lng }
        const areaKm = Math.min(40, Math.max(1, Number(input.areaKm) || DEFAULT_AREA_KM))
        const stepKm = areaKm / (GRID - 1)

        // Keywords two at a time; the 49 points of each in parallel
        const rows: Awaited<ReturnType<typeof rankKeywordSquare>>[] = new Array(keywords.length)
        for (let i = 0; i < keywords.length; i += 2)
          await Promise.all(keywords.slice(i, i + 2).map(async (k, j) => (rows[i + j] = await rankKeywordSquare(k, id, center.lat, center.lng, stepKm, GRID))))

        // Top competitors: seen most often and highest at the centre, across the keywords
        const comp = new Map<string, Nearby & { times: number; rankSum: number }>()
        for (const r of rows)
          for (const x of r.nearby.slice(0, 10)) {
            const cur = comp.get(x.placeId) ?? { ...x, times: 0, rankSum: 0 }
            cur.times += 1
            cur.rankSum += x.rank
            comp.set(x.placeId, cur)
          }
        const overall = (x: { rankSum: number; times: number }) => (x.rankSum + (rows.length - x.times) * NOT_FOUND) / rows.length
        const competitors = [...comp.values()]
          .sort((a, b) => overall(a) - overall(b))
          .slice(0, 5)
          .map((x) => ({ name: x.name, address: x.address, rating: x.rating, reviews: x.reviews, averageRank: Math.round((x.rankSum / x.times) * 10) / 10, keywords: x.times, totalKeywords: rows.length }))
        const searchRank = Math.round((rows.reduce((a, r) => a + r.average, 0) / rows.length) * 10) / 10
        const report = {
          version: 1,
          light: true,
          business,
          center,
          areaKm,
          shape: 'square',
          searchRank,
          keywords: rows.map(({ nearby: _n, ...r }) => r),
          competitors,
        }
        const { data, error } = await admin.from('light_audits').insert({ place_id: id, name: business.name, keywords, report, ip_hash: ip }).select('share_token, created_at').single()
        if (error) throw new Error(error.message.includes('light_audits') ? 'Run the SQL for the light audit first' : error.message)
        return json({ token: data.share_token, createdAt: data.created_at, report })
      }

      case 'get': {
        const t = String(input.token ?? '')
        if (!/^[a-f0-9]{24}$/.test(t)) return json({ error: 'Report not found' }, 404)
        const { data } = await admin.from('light_audits').select('created_at, report').eq('share_token', t).maybeSingle()
        if (!data) return json({ error: 'Report not found' }, 404)
        return json({ createdAt: data.created_at, report: data.report })
      }

      default:
        return json({ error: 'Unknown action' }, 400)
    }
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Something went wrong' }, 502)
  }
})
