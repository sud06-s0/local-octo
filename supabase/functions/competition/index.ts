// supabase/functions/competition/index.ts
// Competition page data (agency only while in testing). POST { businessId }
// Built from the latest audit: every business found on the audit's map dots gets an average keyword rank
// (all keywords × all dots, not found = 21). The top 10 plus this business get Google details (rating, reviews,
// category, hours, website, Maps link, location). Saved on the audit, so Google is asked once per audit.
// Momentum = reviews gained since the previous audit (review counts kept in businesses.competitor_snapshot).
// Secrets: GOOGLE_PLACES_API_KEY

import { adminClient, getUser, isAgency, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'

// deno-lint-ignore no-explicit-any
type Any = any

import { loadLogic } from '../_shared/logic.ts'
const PLACES = 'https://places.googleapis.com/v1'
const NOT_FOUND = 21
const VERSION = 3
const FIELDS = 'id,displayName,formattedAddress,location,rating,userRatingCount,primaryTypeDisplayName,regularOpeningHours,websiteUri,googleMapsUri,businessStatus,photos,types'

async function details(placeId: string): Promise<Any | null> {
  const key = Deno.env.get('GOOGLE_PLACES_API_KEY')
  if (!key) throw new Error('GOOGLE_PLACES_API_KEY is not set in Supabase secrets')
  const res = await fetch(`${PLACES}/places/${placeId}?languageCode=en`, { headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': FIELDS } })
  if (!res.ok) return null
  return await res.json().catch(() => null)
}

/** Small thumbnail URL for the first photo (one Place Photo request; the URL is saved with the audit). */
async function thumb(p: Any): Promise<string> {
  const name = p?.photos?.[0]?.name
  const key = Deno.env.get('GOOGLE_PLACES_API_KEY')
  if (!name || !key) return ''
  try {
    const res = await fetch(`${PLACES}/${name}/media?maxWidthPx=120&maxHeightPx=120&skipHttpRedirect=true`, { headers: { 'X-Goog-Api-Key': key } })
    if (!res.ok) return ''
    const body = await res.json().catch(() => ({}))
    return String(body?.photoUri ?? '')
  } catch {
    return ''
  }
}

/** Average rank of every business seen on the audit's dots. */
export function averageRanks(keywords: Any[]): { placeId: string; avg: number; found: number; top3: number }[] {
  const dots = keywords.reduce((a, k) => a + (Array.isArray(k?.ids) ? k.ids.length : 0), 0)
  if (!dots) return []
  const sum = new Map<string, { s: number; n: number; top3: number }>()
  for (const k of keywords)
    for (const list of (k?.ids ?? []) as (string[] | null)[])
      (list ?? []).slice(0, 20).forEach((id, idx) => {
        const cur = sum.get(id) ?? { s: 0, n: 0, top3: 0 }
        cur.s += idx + 1
        cur.n += 1
        if (idx < 3) cur.top3 += 1
        sum.set(id, cur)
      })
  return [...sum.entries()]
    .map(([placeId, v]) => ({ placeId, avg: Math.round(((v.s + (dots - v.n) * NOT_FOUND) / dots) * 10) / 10, found: v.n, top3: v.top3 }))
    .sort((a, b) => a.avg - b.avg)
}

/** This business's rank for each keyword, averaged over that keyword's map points (not found = 21). */
export function keywordRanks(keywords: Any[], placeId: string): { keyword: string; rank: number }[] {
  return keywords.map((k) => {
    const lists = (k?.ids ?? []) as (string[] | null)[]
    if (!lists.length) return { keyword: String(k?.keyword ?? ''), rank: NOT_FOUND }
    const sum = lists.reduce((a, list) => {
      const idx = (list ?? []).slice(0, 20).indexOf(placeId)
      return a + (idx === -1 ? NOT_FOUND : idx + 1)
    }, 0)
    return { keyword: String(k?.keyword ?? ''), rank: Math.round((sum / lists.length) * 10) / 10 }
  })
}

const GENERIC_TYPES = new Set(['point_of_interest', 'establishment', 'store', 'food', 'health', 'finance', 'general_contractor', 'political', 'premise'])
/** Readable Google place types, primary category first. */
function categories(p: Any): string[] {
  const primary = String(p?.primaryTypeDisplayName?.text ?? '')
  const rest = ((p?.types ?? []) as string[])
    .filter((t) => !GENERIC_TYPES.has(t))
    .map((t) => t.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()))
  return [...new Set([primary, ...rest].filter(Boolean).map((c) => c.trim()))].filter(
    (c, i, all) => all.findIndex((x) => x.toLowerCase() === c.toLowerCase()) === i,
  )
}

/** Opening hours for the week, Sunday first: [{ day, hours }] */
function weekHours(p: Any): { day: string; hours: string }[] {
  const list: string[] = p?.regularOpeningHours?.weekdayDescriptions ?? []
  if (list.length !== 7) return []
  const rows = list.map((line) => {
    const [day, ...rest] = line.split(':')
    return { day: day.trim().slice(0, 3), hours: rest.join(':').trim().replace(/ | /g, ' ') }
  })
  return [rows[6], ...rows.slice(0, 6)]
}

// Monday-first like Google's weekdayDescriptions
function hoursToday(p: Any): string {
  const list: string[] = p?.regularOpeningHours?.weekdayDescriptions ?? []
  if (!list.length) return ''
  const day = new Date(Date.now() + 5.5 * 3600_000).getUTCDay() // 0 = Sunday (India time)
  const line = list[(day + 6) % 7] ?? ''
  return line.replace(/^[^:]+:\s*/, '').replace(/ | /g, ' ')
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in required' }, 401)
  if (!(await isAgency(admin, user.id))) return json({ error: 'Competition is available to agency logins only for now' }, 403)
  const input = (await req.json().catch(() => ({}))) as { businessId?: string; refresh?: boolean }
  const businessId = input.businessId ?? ''
  if (!businessId) return json({ error: 'businessId is required' }, 400)
  if (!(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)

  try {
    const [{ data: b }, { data: audit }] = await Promise.all([
      admin.from('businesses').select('id, name, place_id, competitor_snapshot').eq('id', businessId).maybeSingle(),
      admin.from('business_audits').select('id, created_at, keywords, report, competition').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    ])
    if (!b) return json({ error: 'Business not found' }, 404)
    if (!audit) return json({ noAudit: true })
    const top = (await loadLogic(admin, businessId)).competition.top // Rules & Logic → Competition (default 10)
    if (audit.competition?.version === VERSION && (audit.competition?.top ?? 10) === top && !input.refresh) return json(audit.competition)

    const report = (audit.report ?? {}) as Any
    const ranks = averageRanks(report.keywords ?? [])
    if (!ranks.length) return json({ error: 'This audit has no map data. Run a new audit.' }, 400)
    const mine = b.place_id ? ranks.find((r) => r.placeId === b.place_id) : undefined
    const others = ranks.filter((r) => r.placeId !== b.place_id).slice(0, top)
    const wanted = [...others, ...(b.place_id ? [mine ?? { placeId: b.place_id, avg: NOT_FOUND, found: 0, top3: 0 }] : [])]

    const got = await Promise.all(wanted.map((w) => details(w.placeId)))
    const photos = await Promise.all(got.map((p) => (p ? thumb(p) : Promise.resolve(''))))
    const rows = wanted
      .map((w, i) => {
        const p = got[i]
        if (!p) return null
        return {
          placeId: w.placeId,
          you: w.placeId === b.place_id,
          avgRank: w.avg,
          dotsFound: w.found,
          dotsTop3: w.top3,
          name: String(p.displayName?.text ?? ''),
          photo: photos[i],
          address: String(p.formattedAddress ?? ''),
          lat: p.location?.latitude ?? null,
          lng: p.location?.longitude ?? null,
          rating: p.rating ?? null,
          reviews: p.userRatingCount ?? 0,
          category: String(p.primaryTypeDisplayName?.text ?? ''),
          hoursToday: hoursToday(p),
          hours: weekHours(p),
          categories: categories(p),
          keywordRanks: keywordRanks(report.keywords ?? [], w.placeId),
          website: String(p.websiteUri ?? ''),
          mapsUrl: String(p.googleMapsUri ?? ''),
          status: String(p.businessStatus ?? ''),
        }
      })
      .filter(Boolean) as Any[]
    rows.sort((a, b2) => a.avgRank - b2.avgRank)

    // Top 3 = the three best-ranked competitors (not this business)
    const top3 = rows.filter((r) => !r.you).slice(0, 3)
    const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, x) => a + x, 0) / xs.length) * 10) / 10 : null)
    const you = rows.find((r) => r.you) ?? null
    const compare = {
      top3: top3.map((r) => r.name),
      rating: { you: you?.rating ?? null, top3: avg(top3.map((r) => r.rating).filter((x) => x != null)) },
      reviews: { you: you?.reviews ?? null, top3: avg(top3.map((r) => r.reviews)) === null ? null : Math.round(avg(top3.map((r) => r.reviews))!) },
      rank: { you: you?.avgRank ?? null, top3: avg(top3.map((r) => r.avgRank)) },
    }

    // Momentum: reviews gained since the previous audit's snapshot
    const snap = (b.competitor_snapshot ?? null) as { at: string; auditId: string; reviews: Record<string, number> } | null
    const prevSnap = snap && snap.auditId !== audit.id ? snap : (audit.competition?.momentum?.previousSnapshot ?? null)
    const momentum = prevSnap
      ? {
          since: prevSnap.at,
          previousSnapshot: prevSnap,
          rows: rows
            .filter((r) => prevSnap.reviews[r.placeId] !== undefined)
            .map((r) => ({ placeId: r.placeId, name: r.name, you: r.you, gained: r.reviews - prevSnap.reviews[r.placeId] }))
            .sort((a, z) => z.gained - a.gained),
        }
      : null

    const result = {
      version: VERSION,
      top,
      auditId: audit.id,
      auditAt: audit.created_at,
      keywords: (report.keywords ?? []).map((k: Any) => k.keyword),
      center: report.center ?? (report.business?.lat ? { lat: report.business.lat, lng: report.business.lng } : null),
      areaKm: report.areaKm ?? null,
      rows,
      compare,
      momentum,
    }
    await admin.from('business_audits').update({ competition: result }).eq('id', audit.id)
    if (!snap || snap.auditId !== audit.id) {
      await admin
        .from('businesses')
        .update({ competitor_snapshot: { at: audit.created_at, auditId: audit.id, reviews: Object.fromEntries(rows.map((r) => [r.placeId, r.reviews])) } })
        .eq('id', businessId)
    }
    return json(result)
  } catch (e) {
    console.error(e)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})
