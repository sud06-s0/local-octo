// supabase/functions/_shared/keywordResearch.ts
// Keyword research for onboarding (optimize → keyword_ideas / keyword_more / keyword_city).
//  1. Candidates: Google categories and services (+ "near me", "in <area>", "best … in <city>"), the website's page
//     titles and menu links, the top 5 competitors' categories, and the Performance API's real search terms.
//     (Keyword Planner ideas need a Google Ads developer token, so they're not used yet.)
//  2. Filter: own name (tracked separately as brand searches), competitor names, domain-like / emoji / random-letter
//     strings, job and research searches, and anything the business doesn't offer (AI check against its categories
//     and services). Terms with no search volume are hidden once DataForSEO answers.
//  Review: the found keywords are shown grouped (main category, services, …) to tick / untick and add custom ones
//     (keyword_candidates); nothing goes to DataForSEO until the list is submitted (keyword_submit).
//  3. City volume: DataForSEO Google Ads search volume for the city — 50 keywords first, then 10 more per request.
//     Results are saved per business and city, so opening onboarding again doesn't pay again.
//  4. Local difficulty from Google Maps near the business: top 3 results' reviews / rating / category, matching
//     competitors within 3 km, and the business's own rank (latest audit grid, else this Maps search). The level is
//     worked out each time the list is shown (levelFor), so rule changes apply to saved results without paying again.
//  5. Opportunity = volume × relevance (primary 1.0, secondary 0.6) × ease (Easy 1.0, Average 0.6, Hard 0.3);
//     8 recommended: 1–2 main category, 3–4 services, 1–2 quick wins (rank 4–10), at most 3 Hard and 5 Easy/Average.
// Secrets: DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD (volume), GOOGLE_PLACES_API_KEY, GROQ_API_KEY,
//          KEYWORD_RULES (optional JSON to change the difficulty thresholds, see RULES).

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { accessTokenFor, gbp } from './gbp.ts'
import { loadProfile } from './profile.ts'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export type Level = 'Easy' | 'Average' | 'Hard' | 'Unknown'
type Relevance = 'primary' | 'secondary'
type Kind = 'category' | 'service' | 'search' | 'website' | 'competitor' | 'custom'

import { DEFAULT_LOGIC, loadLogic, type Logic } from './logic.ts'
const FIRST_BATCH = 50
const MORE_BATCH = 10
const MAX_CANDIDATES = 100
const RECOMMEND = 8
const MAX_HARD = 3
const MAX_EASY = 5
const INFO = 'https://mybusinessbusinessinformation.googleapis.com/v1'

/** Difficulty thresholds. Override any of them with the KEYWORD_RULES secret, e.g. {"denseNearby":8}. */
const DEFAULT_RULES = {
  easyRank: 10, // already in the top 10 → Easy
  easyReviewShare: 0.5, // or at least 50% of the top 3's average reviews…
  easyMaxNearby: 10, // …and fewer than 10 matching competitors within nearbyKm
  hardReviewMultiple: 3, // Hard: top 3 have more than 3× the business's reviews, and either an exact category match,
  denseNearby: 10, // 10+ matching competitors nearby,
  hardVolume: 1000, // or 1,000+ searches a month in the city
  nearbyKm: 3,
  quickWinFrom: 4,
  quickWinTo: 10,
  searchRadiusM: 5000,
}
type Rules = typeof DEFAULT_RULES & { recommend: number; maxHard: number; maxEasy: number; minPick: number; maxPick: number }
/** Defaults ← KEYWORD_RULES secret ← Rules & Logic → Keyword research (only values changed there from its defaults). */
function rules(L?: Logic['keywords']): Rules {
  let base = { ...DEFAULT_RULES }
  try {
    base = { ...base, ...JSON.parse(Deno.env.get('KEYWORD_RULES') || '{}') }
  } catch {
    /* bad secret: defaults */
  }
  const out: Rules = { ...base, recommend: RECOMMEND, maxHard: MAX_HARD, maxEasy: MAX_EASY, minPick: DEFAULT_LOGIC.keywords.minPick, maxPick: DEFAULT_LOGIC.keywords.maxPick }
  if (!L) return out
  const D = DEFAULT_LOGIC.keywords
  const set = <K extends keyof Rules>(k: K, v: Rules[K], d: unknown, raw: unknown) => {
    if (raw !== d) out[k] = v
  }
  set('easyRank', L.easyRank, D.easyRank, L.easyRank)
  set('easyReviewShare', L.easyReviewPct / 100, D.easyReviewPct, L.easyReviewPct)
  set('easyMaxNearby', L.easyMaxNearby, D.easyMaxNearby, L.easyMaxNearby)
  set('hardReviewMultiple', L.hardReviewMultiple, D.hardReviewMultiple, L.hardReviewMultiple)
  set('denseNearby', L.denseNearby, D.denseNearby, L.denseNearby)
  set('hardVolume', L.hardVolume, D.hardVolume, L.hardVolume)
  set('nearbyKm', L.nearbyKm, D.nearbyKm, L.nearbyKm)
  set('quickWinFrom', L.quickWinFrom, D.quickWinFrom, L.quickWinFrom)
  set('quickWinTo', L.quickWinTo, D.quickWinTo, L.quickWinTo)
  out.maxHard = L.recommendHard
  out.maxEasy = L.recommendEasy
  out.recommend = L.recommendHard + L.recommendEasy
  out.minPick = L.minPick
  out.maxPick = Math.max(L.minPick, L.maxPick)
  return out
}
const rulesFor = async (admin: SupabaseClient, businessId: string) => rules((await loadLogic(admin, businessId)).keywords)

interface Candidate {
  keyword: string
  relevance: Relevance
  kind: Kind
  why: string
  impressions: number | null
}
interface Local {
  level: Level
  rank: number | null // 1–20, null = not in the top 20
  rankFrom: 'audit' | 'maps' | null
  top3Reviews: number | null
  top3Rating: number | null
  nearby: number | null
  categoryMatch: boolean
}
export interface KwState {
  v: 1
  at: string
  city: string // business city (default for volume)
  state: string
  area: string // neighbourhood, used in "in <area>" candidates
  cityOptions: string[]
  primary: string
  brand: { keyword: string; impressions: number }
  pool?: Candidate[] // every keyword found (shown for review before anything goes to DataForSEO)
  approved?: boolean // false until the chosen list is submitted (older saved lists have no flag = approved)
  candidates: Candidate[] // the chosen list, in order
  sent: number // how many of the chosen list have been sent for volume
  volumes: Record<string, { label: string; values: Record<string, number | null> }> // per city
  local: Record<string, Local>
  volumeError?: string
}

/* ---------------- small helpers ---------------- */

async function placesApi(path: string, fields: string, init: RequestInit = {}) {
  const key = Deno.env.get('GOOGLE_PLACES_API_KEY')
  if (!key) throw new Error('GOOGLE_PLACES_API_KEY is not set in Supabase secrets')
  const res = await fetch(`https://places.googleapis.com/v1/${path}`, { ...init, headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': fields } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error?.message ?? `Google Places HTTP ${res.status}`)
  return body as Any
}

async function groq(prompt: string, maxTokens: number): Promise<string> {
  const key = Deno.env.get('GROQ_API_KEY')
  if (!key) throw new Error('GROQ_API_KEY is not set in Supabase secrets')
  const model = Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      max_completion_tokens: maxTokens,
      ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
      messages: [{ role: 'user', content: prompt }],
    }),
    signal: AbortSignal.timeout(45_000),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error?.message ?? `Groq HTTP ${res.status}`)
  return String(body?.choices?.[0]?.message?.content ?? '').trim()
}

const parseJson = (s: string): Any | null => {
  const a = s.search(/[[{]/)
  const z = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'))
  if (a < 0 || z <= a) return null
  try {
    return JSON.parse(s.slice(a, z + 1))
  } catch {
    return null
  }
}

const clean = (s: string) =>
  s
    .toLowerCase()
    .replace(/[&+]/g, ' and ')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const r = (x: number) => (x * Math.PI) / 180
  const d = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(d))
}

// Words that say nothing about a brand (kept out of brand-name matching)
const GENERIC = new Set(
  'the and of in at for near me best top local new india pvt ltd private limited llp inc co company services service solutions agency studio centre center clinic shop store hub group enterprises enterprise associates international global digital media marketing india bangalore bengaluru'.split(
    ' ',
  ),
)
const JOB_OR_RESEARCH = /\b(salary|salaries|jobs?|vacanc(y|ies)|hiring|careers?|internships?|resume|how to|what is|what are|meaning|definition|define|wiki|pdf|free download|course fees?|syllabus|business plan|franchise cost)\b/

/** Domain-like, emoji, random letters, numbers only… */
function isJunk(k: string) {
  if (k.length < 3 || k.length > 70) return true
  if (/(https?|www\.|\.(com|in|net|org|io|co|xyz|buzz|top|site|online|shop|info|biz|club|live|app)\b)/.test(k)) return true
  if (/\.[a-z]{2,}/.test(k)) return true
  if (/[^\p{L}\p{N}\s'-]/u.test(k)) return true // emoji / symbols survive clean() only as these
  if (/^[\d\s-]+$/.test(k)) return true
  const words = k.split(' ')
  if (words.length > 7) return true
  for (const w of words) {
    if (w.length >= 4 && /^[a-z]+$/.test(w) && !/[aeiouy]/.test(w)) return true // "wewxxz"
    if (/[bcdfghjklmnpqrstvwxz]{5,}/.test(w)) return true
    const run = w.match(/[bcdfghjklmnpqrstvwxz]{4,}/)?.[0]
    if (run && /[xqzjvw].*[xqzjvw]|(.)\1/.test(run)) return true // random letters like "wewxxz"
  }
  return false
}

const TLD = /\b(com|in|net|org|io|co|xyz|buzz|top|site|online|shop|info|biz|club|live|app|vip|bet|win)$/
/** Checked before cleaning: URLs / domains ("onskp.buzz", "buzzwisp com"), emoji. */
function isJunkRaw(k: string) {
  const t = k.trim().toLowerCase()
  return /https?:|www\.|\.[a-z]{2,}(\b|$)/.test(t) || /\p{Extended_Pictographic}/u.test(t) || TLD.test(t)
}

function nameTokens(name: string) {
  return clean(name)
    .split(' ')
    .filter((w) => w.length >= 3 && !GENERIC.has(w))
}

/* ---------------- step 1 + 2: candidates ---------------- */

async function websiteTerms(url: string): Promise<string[]> {
  if (!url) return []
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (LocalOctoBot)' }, signal: AbortSignal.timeout(8000), redirect: 'follow' })
    if (!res.ok) return []
    const html = (await res.text()).slice(0, 400_000)
    const out: string[] = []
    const strip = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&[a-z#0-9]+;/g, ' ')
    const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
    if (title) out.push(...strip(title).split(/[|\-–—:]/))
    for (const m of html.matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi)) out.push(strip(m[1]))
    // Menu / service links on the same site
    const host = new URL(res.url || url).host
    for (const m of html.matchAll(/<a\s[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      try {
        const u = new URL(m[1], res.url || url)
        if (u.host !== host) continue
      } catch {
        continue
      }
      out.push(strip(m[2]))
    }
    return [...new Set(out.map(clean).filter((t) => t.split(' ').length >= 1 && t.split(' ').length <= 5 && t.length >= 4))].slice(0, 60)
  } catch {
    return []
  }
}

interface Basics {
  name: string
  placeId: string
  lat: number | null
  lng: number | null
  reviews: number
  city: string
  state: string
  area: string
  categories: string[] // primary first
  services: string[]
  website: string
  impressions: Map<string, number>
  token: string | null
  location: string | null
}

async function basics(admin: SupabaseClient, businessId: string): Promise<Basics> {
  const { data: b } = await admin.from('businesses').select('name, place_id').eq('id', businessId).single()
  if (!b?.place_id) throw new Error('This business has no Google place yet')
  const p = await placesApi(`places/${b.place_id}?languageCode=en`, 'location,primaryTypeDisplayName,addressComponents,userRatingCount,websiteUri')
  const comp = (t: string) => String(((p.addressComponents ?? []) as Any[]).find((c) => (c.types ?? []).includes(t))?.longText ?? '')
  const out: Basics = {
    name: String(b.name ?? ''),
    placeId: String(b.place_id),
    lat: p.location?.latitude ?? null,
    lng: p.location?.longitude ?? null,
    reviews: Number(p.userRatingCount ?? 0),
    city: comp('locality'),
    state: comp('administrative_area_level_1'),
    area: comp('sublocality_level_1') || comp('sublocality') || comp('neighborhood'),
    categories: p.primaryTypeDisplayName?.text ? [String(p.primaryTypeDisplayName.text)] : [],
    services: [],
    website: String(p.websiteUri ?? ''),
    impressions: new Map(),
    token: null,
    location: null,
  }

  // Google Business Profile: categories, services, website, and the searches that showed the profile
  try {
    const { token, conn } = await accessTokenFor(admin, businessId)
    if (conn.location_name) {
      out.token = token
      out.location = String(conn.location_name)
      const l = await gbp(token, `${INFO}/${conn.location_name}?readMask=title,categories,serviceItems,websiteUri`)
      const cats = [l.categories?.primaryCategory, ...((l.categories?.additionalCategories ?? []) as Any[])].filter(Boolean)
      if (cats.length) out.categories = cats.map((c: Any) => String(c.displayName ?? '')).filter(Boolean)
      const typeNames = new Map<string, string>()
      for (const c of cats) for (const t of (c?.serviceTypes ?? []) as Any[]) if (t.serviceTypeId) typeNames.set(t.serviceTypeId, t.displayName)
      out.services = ((l.serviceItems ?? []) as Any[])
        .map((s) => (s.freeFormServiceItem ? String(s.freeFormServiceItem.label?.displayName ?? '') : String(typeNames.get(s.structuredServiceItem?.serviceTypeId ?? '') ?? '')))
        .filter(Boolean)
      if (l.websiteUri) out.website = String(l.websiteUri)

      const now = new Date()
      const end = new Date(now.getFullYear(), now.getMonth() - 1, 1)
      const start = new Date(end.getFullYear(), end.getMonth() - 2, 1)
      const q = new URLSearchParams({
        'monthlyRange.startMonth.year': String(start.getFullYear()),
        'monthlyRange.startMonth.month': String(start.getMonth() + 1),
        'monthlyRange.endMonth.year': String(end.getFullYear()),
        'monthlyRange.endMonth.month': String(end.getMonth() + 1),
        pageSize: '100',
      })
      const r = await gbp(token, `https://businessprofileperformance.googleapis.com/v1/${conn.location_name}/searchkeywords/impressions/monthly?${q}`).catch(() => ({}))
      for (const k of ((r as Any).searchKeywordsCounts ?? []) as Any[]) {
        const kw = clean(String(k.searchKeyword ?? ''))
        const n = Number(k.insightsValue?.value ?? k.insightsValue?.threshold ?? 0)
        if (kw) out.impressions.set(kw, Math.round(n / 3))
      }
    }
  } catch {
    // Google not connected: Places data only
  }
  return out
}

async function competitors(bz: Basics) {
  if (bz.lat == null || bz.lng == null || !bz.categories[0]) return { categories: [] as string[], names: [] as string[] }
  try {
    const r = await placesApi('places:searchText', 'places.id,places.displayName,places.primaryTypeDisplayName', {
      method: 'POST',
      body: JSON.stringify({ textQuery: bz.categories[0], languageCode: 'en', regionCode: 'IN', pageSize: 10, locationBias: { circle: { center: { latitude: bz.lat, longitude: bz.lng }, radius: 5000 } } }),
    })
    const top = ((r.places ?? []) as Any[]).filter((x) => x.id !== bz.placeId).slice(0, 5)
    return {
      categories: top.map((x) => String(x.primaryTypeDisplayName?.text ?? '')).filter(Boolean),
      names: ((r.places ?? []) as Any[]).filter((x) => x.id !== bz.placeId).map((x) => String(x.displayName?.text ?? '')).filter(Boolean),
    }
  } catch {
    return { categories: [], names: [] }
  }
}

async function buildCandidates(bz: Basics, notes: string) {
  const comp = await competitors(bz)
  const site = await websiteTerms(bz.website)
  const city = bz.city
  const area = bz.area || city
  const raw = new Map<string, Candidate>()
  const add = (k: string, c: Omit<Candidate, 'keyword' | 'impressions'>) => {
    if (isJunkRaw(k)) return
    const x = clean(k)
    if (x && !raw.has(x)) raw.set(x, { keyword: x, impressions: bz.impressions.get(x) ?? null, ...c })
  }

  // Categories (primary = the main one) and services, with local variants
  bz.categories.forEach((c, i) => {
    const relevance: Relevance = i === 0 ? 'primary' : 'secondary'
    const why = i === 0 ? 'Matches your main category' : `Matches your category: ${c}`
    add(c, { relevance, kind: 'category', why })
    add(`${c} near me`, { relevance, kind: 'category', why })
    if (area) add(`${c} in ${area}`, { relevance, kind: 'category', why })
    if (city) add(`best ${c} in ${city}`, { relevance, kind: 'category', why })
  })
  for (const s of bz.services) {
    const why = `Matches your service: ${s}`
    add(s, { relevance: 'secondary', kind: 'service', why })
    add(`${s} near me`, { relevance: 'secondary', kind: 'service', why })
    if (city) add(`${s} in ${city}`, { relevance: 'secondary', kind: 'service', why })
  }
  for (const c of comp.categories) add(c, { relevance: 'secondary', kind: 'competitor', why: 'Category used by your top competitors' })
  for (const t of site) add(t, { relevance: 'secondary', kind: 'website', why: 'From your website' })
  for (const [k] of bz.impressions) add(k, { relevance: 'secondary', kind: 'search', why: 'People already find you with it' })

  // Brand (own name) searches are tracked separately; competitor names and junk go
  const own = nameTokens(bz.name)
  const ownFull = clean(bz.name)
  const rivalTokens = new Set(comp.names.flatMap(nameTokens).filter((w) => w.length >= 4))
  const rivalFull = comp.names.map(clean).filter((n) => n.length >= 4)
  const offered = new Set([...bz.categories, ...bz.services].flatMap((x) => clean(x).split(' ')))
  let brandImpressions = 0
  const kept: Candidate[] = []
  for (const c of raw.values()) {
    const words = c.keyword.split(' ')
    if (c.keyword.includes(ownFull) || words.some((w) => own.includes(w) && !offered.has(w))) {
      brandImpressions += c.impressions ?? 0
      continue
    }
    if (rivalFull.some((n) => c.keyword.includes(n)) || words.some((w) => rivalTokens.has(w) && !offered.has(w))) continue
    if (isJunk(c.keyword) || JOB_OR_RESEARCH.test(c.keyword)) continue
    kept.push(c)
  }

  // AI: keep only what this business actually offers; mark which ones match the main category
  const checkList = kept.filter((c) => c.kind !== 'category' && c.kind !== 'service')
  let verdicts: Record<string, string> = {}
  if (checkList.length) {
    try {
      const out = parseJson(
        await groq(
          [
            `Business: "${bz.name}"${city ? ` in ${city}` : ''}.`,
            `Main Google category: ${bz.categories[0] || 'unknown'}. Other categories: ${bz.categories.slice(1).join(', ') || 'none'}.`,
            `Services: ${bz.services.join(', ') || 'not listed'}.`,
            notes ? `Notes from the business: ${notes.slice(0, 800)}` : '',
            'For each search phrase below, answer "primary" if it is a search for the main category, "secondary" if it is a search for another category or service this business offers, or "drop" if the business does not offer it, it is a brand or business name, a job / salary / how-to / research search, or not a real search.',
            'Reply with a JSON object {"phrase": "primary|secondary|drop"} only.',
            JSON.stringify(checkList.map((c) => c.keyword)),
          ]
            .filter(Boolean)
            .join('\n'),
          3000,
        ),
      )
      if (out && typeof out === 'object' && !Array.isArray(out)) verdicts = out as Record<string, string>
    } catch (e) {
      console.error('keyword relevance', String(e))
    }
  }
  const final: Candidate[] = []
  for (const c of kept) {
    if (c.kind === 'category' || c.kind === 'service') {
      final.push(c)
      continue
    }
    const v = String(verdicts[c.keyword] ?? (Object.keys(verdicts).length ? 'drop' : 'secondary')).toLowerCase()
    if (v === 'drop') continue
    final.push(v === 'primary' ? { ...c, relevance: 'primary', why: c.kind === 'search' ? 'People already find you with it' : 'Matches your main category' } : c)
  }

  // Order for the volume batches: main category, services, real searches, then the rest
  const order: Record<Kind, number> = { custom: 0, category: 0, service: 1, search: 2, competitor: 3, website: 4 }
  final.sort(
    (a, z) =>
      Number(z.relevance === 'primary') - Number(a.relevance === 'primary') ||
      order[a.kind] - order[z.kind] ||
      (z.impressions ?? -1) - (a.impressions ?? -1) ||
      a.keyword.split(' ').length - z.keyword.split(' ').length,
  )
  return { candidates: final.slice(0, MAX_CANDIDATES), brand: { keyword: ownFull, impressions: brandImpressions } }
}

/* ---------------- step 3: city volume (DataForSEO) ---------------- */

const dfsAuth = () => {
  const login = Deno.env.get('DATAFORSEO_LOGIN')
  const password = Deno.env.get('DATAFORSEO_PASSWORD')
  if (!login || !password) throw new Error('DataForSEO is not set up yet (DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD secrets)')
  return `Basic ${btoa(`${login}:${password}`)}`
}

let indiaLocations: { code: number; name: string; type: string }[] | null = null
const ALIASES: Record<string, string> = { bangalore: 'bengaluru', bombay: 'mumbai', calcutta: 'kolkata', madras: 'chennai', gurgaon: 'gurugram', mysore: 'mysuru', trivandrum: 'thiruvananthapuram' }

/** DataForSEO location for a city (falls back to its state, then India). The list call is free. */
async function resolveLocation(city: string, state: string): Promise<{ code: number; label: string }> {
  if (!indiaLocations) {
    const res = await fetch('https://api.dataforseo.com/v3/keywords_data/google_ads/locations/in', { headers: { Authorization: dfsAuth() }, signal: AbortSignal.timeout(30_000) })
    const body = await res.json().catch(() => ({}))
    indiaLocations = (((body?.tasks ?? [])[0]?.result ?? []) as Any[]).map((l) => ({ code: Number(l.location_code), name: String(l.location_name ?? ''), type: String(l.location_type ?? '') }))
  }
  const norm = (x: string) => {
    const v = x.toLowerCase().trim()
    return ALIASES[v] ?? v
  }
  const c = norm(city)
  const st = norm(state)
  if (c && c !== 'india') {
    const hits = indiaLocations.filter((l) => l.type === 'City' && norm(l.name.split(',')[0]) === c)
    const hit = hits.find((l) => !st || norm(l.name.split(',')[1] ?? '') === st) ?? hits[0]
    if (hit) return { code: hit.code, label: hit.name.split(',')[0] }
  }
  if (st) {
    const hit = indiaLocations.find((l) => l.type === 'State' && norm(l.name.split(',')[0]) === st)
    if (hit) return { code: hit.code, label: hit.name.split(',')[0] }
  }
  return { code: 2356, label: 'India' }
}

/** Search volume (monthly average) for the keywords in a city. */
async function cityVolume(keywords: string[], city: string, state: string): Promise<{ label: string; values: Record<string, number | null> }> {
  const auth = dfsAuth()
  const loc = await resolveLocation(city, state)
  const res = await fetch('https://api.dataforseo.com/v3/keywords_data/google_ads/search_volume/live', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: auth },
    body: JSON.stringify([{ keywords: keywords.map((k) => k.slice(0, 80)), location_code: loc.code, language_code: 'en' }]),
    signal: AbortSignal.timeout(60_000),
  })
  const body = await res.json().catch(() => ({}))
  const task = (body?.tasks ?? [])[0]
  console.log('dataforseo', loc.label, loc.code, keywords.length, res.status, task?.status_code, task?.status_message, 'cost', task?.cost ?? body?.cost)
  if (!res.ok || task?.status_code !== 20000) throw new Error(`DataForSEO: ${task?.status_message || body?.status_message || `HTTP ${res.status}`}`)
  const values: Record<string, number | null> = {}
  for (const r of (task.result ?? []) as Any[]) values[clean(String(r.keyword ?? ''))] = r.search_volume == null ? null : Number(r.search_volume)
  for (const k of keywords) if (!(k in values)) values[k] = null
  return { label: loc.label, values }
}

/* ---------------- step 4: local difficulty ---------------- */

async function localDifficulty(admin: SupabaseClient, businessId: string, bz: Basics, keywords: string[]) {
  const R = await rulesFor(admin, businessId)
  const { data: audit } = await admin.from('business_audits').select('report').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle()
  const gridRank = new Map<string, number>()
  for (const k of (((audit?.report as Any)?.keywords ?? []) as Any[])) if (k?.keyword && k.center) gridRank.set(clean(String(k.keyword)), Number(k.center))

  const one = async (keyword: string): Promise<Local> => {
    const unknown: Local = { level: 'Unknown', rank: null, rankFrom: null, top3Reviews: null, top3Rating: null, nearby: null, categoryMatch: false }
    if (bz.lat == null || bz.lng == null) return unknown
    try {
      const r = await placesApi('places:searchText', 'places.id,places.userRatingCount,places.rating,places.primaryTypeDisplayName,places.location', {
        method: 'POST',
        body: JSON.stringify({ textQuery: keyword, languageCode: 'en', regionCode: 'IN', pageSize: 20, locationBias: { circle: { center: { latitude: bz.lat, longitude: bz.lng }, radius: R.searchRadiusM } } }),
      })
      const list = (r.places ?? []) as Any[]
      const at = list.findIndex((x) => x.id === bz.placeId)
      const fromGrid = gridRank.get(keyword)
      const rank = fromGrid != null && fromGrid <= 20 ? fromGrid : at >= 0 ? at + 1 : null
      const others = list.filter((x) => x.id !== bz.placeId)
      const top3 = others.slice(0, 3)
      const head = keyword.replace(/\b(near me|best|top|in [\p{L}\s]+)$/u, '').replace(/\b(near me|best|top)\b/g, '').trim()
      const matches = (x: Any) => {
        const cat = clean(String(x.primaryTypeDisplayName?.text ?? ''))
        return !!cat && (head.includes(cat) || cat.includes(head) || cat.split(' ').some((w) => w.length >= 4 && head.split(' ').includes(w)))
      }
      const top3Reviews = top3.length ? top3.reduce((a, x) => a + Number(x.userRatingCount ?? 0), 0) / top3.length : 0
      const top3Rating = top3.length ? top3.reduce((a, x) => a + Number(x.rating ?? 0), 0) / top3.length : null
      const categoryMatch = top3.length > 0 && top3.filter(matches).length >= 2
      const nearby = others.filter((x) => x.location && matches(x) && km({ lat: bz.lat!, lng: bz.lng! }, { lat: x.location.latitude, lng: x.location.longitude }) <= R.nearbyKm).length

      let level: Level = 'Average'
      if ((rank != null && rank <= R.easyRank) || (top3Reviews > 0 ? bz.reviews >= R.easyReviewShare * top3Reviews : true) && nearby < R.easyMaxNearby) level = 'Easy'
      else if (top3Reviews > R.hardReviewMultiple * Math.max(bz.reviews, 1) && categoryMatch && nearby >= R.denseNearby) level = 'Hard'
      return {
        level,
        rank,
        rankFrom: fromGrid != null && fromGrid <= 20 ? 'audit' : at >= 0 ? 'maps' : null,
        top3Reviews: Math.round(top3Reviews),
        top3Rating: top3Rating == null ? null : Math.round(top3Rating * 10) / 10,
        nearby,
        categoryMatch,
      }
    } catch (e) {
      console.error('keyword difficulty', keyword, String(e))
      return unknown
    }
  }
  const out: Record<string, Local> = {}
  // A few at a time so Places isn't flooded
  for (let i = 0; i < keywords.length; i += 6) {
    const part = keywords.slice(i, i + 6)
    const res = await Promise.all(part.map(one))
    part.forEach((k, j) => (out[k] = res[j]))
  }
  return out
}

/* ---------------- step 5: score + recommend ---------------- */

export interface KwRow {
  keyword: string
  volume: number | null
  level: Level
  rank: number | null
  impressions: number | null
  why: string
  relevance: Relevance
  kind: Kind
  score: number
  recommended: boolean
  low?: boolean // checked, but too few searches in the city to measure
}

/** Easy: already top 10, or ≥50% of the top 3's reviews with fewer than 10 similar businesses within 3 km.
 *  Hard: top 3 have more than 3× the reviews and (same category, or 10+ similar nearby, or 1,000+ city searches).
 *  Average: in between. */
function levelFor(l: Local | undefined, volume: number | null, reviews: number, R: Rules): Level {
  if (!l || l.level === 'Unknown' || l.top3Reviews == null) return 'Unknown'
  if (l.rank != null && l.rank <= R.easyRank) return 'Easy'
  const top = l.top3Reviews
  const nearby = l.nearby ?? 0
  if (top > R.hardReviewMultiple * Math.max(reviews, 1) && (l.categoryMatch || nearby >= R.denseNearby || (volume ?? 0) >= R.hardVolume)) return 'Hard'
  if ((top === 0 || reviews >= R.easyReviewShare * top) && nearby < R.easyMaxNearby) return 'Easy'
  return 'Average'
}

function view(s: KwState, city: string, reviews: number, R: Rules) {
  const vol = s.volumes[city]
  const sent = s.candidates.slice(0, s.sent)
  const ease: Record<Level, number> = { Easy: 1, Average: 0.6, Hard: 0.3, Unknown: 0.5 }
  const rows: KwRow[] = []
  for (const c of sent) {
    const volume = vol ? (vol.values[c.keyword] ?? null) : null
    // Every checked keyword is shown. No measurable volume (Google reports nothing under ~10 searches a month) → shown
    // as "Under 10", sorted to the bottom and never recommended — it can still be ticked.
    const low = !!vol && !volume
    const l = s.local[c.keyword]
    const level = levelFor(l, volume, reviews, R)
    const quick = l?.rank != null && l.rank >= R.quickWinFrom && l.rank <= R.quickWinTo
    const base = quick ? `Quick win: you're #${l!.rank} now` : l?.rank != null && l.rank <= 3 ? `${c.why}; you're already top 3` : c.why
    const why = low ? `${base} · very few searches in ${vol?.label ?? city}` : base
    const score = low ? 0 : (volume ?? Math.max(1, c.impressions ?? 1)) * (c.relevance === 'primary' ? 1 : 0.6) * ease[level]
    rows.push({ keyword: c.keyword, volume, level, rank: l?.rank ?? null, impressions: c.impressions, why, relevance: c.relevance, kind: c.kind, score: Math.round(score), recommended: false, low })
  }
  rows.sort((a, z) => z.score - a.score)

  // Recommend 8: 1–2 main category, 3–4 services, 1–2 quick wins, then the best of the rest (≤3 Hard, ≤5 others)
  const picked = new Set<string>()
  let hard = 0
  let easy = 0
  const take = (r: KwRow) => {
    if (r.low || picked.has(r.keyword) || picked.size >= R.recommend) return false
    if (r.level === 'Hard' ? hard >= R.maxHard : easy >= R.maxEasy) return false
    picked.add(r.keyword)
    if (r.level === 'Hard') hard++
    else easy++
    return true
  }
  const fill = (list: KwRow[], n: number) => {
    let got = 0
    for (const r of list) if (got < n && take(r)) got++
  }
  fill(rows.filter((r) => r.relevance === 'primary' && r.kind === 'category'), 2)
  fill(rows.filter((r) => r.kind === 'service' || (r.relevance === 'secondary' && r.kind === 'category')), 4)
  fill(rows.filter((r) => r.rank != null && r.rank >= R.quickWinFrom && r.rank <= R.quickWinTo), 2)
  fill(rows, R.recommend)
  for (const r of rows) r.recommended = picked.has(r.keyword)

  return {
    city,
    // How many the client may pick in onboarding (Rules & Logic → Keyword research)
    pick: { min: R.minPick, max: R.maxPick },
    cityLabel: vol?.label ?? city,
    cityOptions: s.cityOptions,
    keywords: rows,
    brand: s.brand,
    more: s.sent < s.candidates.length,
    volumeError: vol ? '' : s.volumeError || '',
    checked: s.sent,
    total: s.candidates.length,
  }
}

/* ---------------- actions ---------------- */

async function reviewCount(admin: SupabaseClient, businessId: string) {
  const { data } = await admin.from('businesses').select('google_review_count').eq('id', businessId).maybeSingle()
  return Number(data?.google_review_count ?? 0)
}

async function loadState(admin: SupabaseClient, businessId: string): Promise<KwState | null> {
  const { data } = await admin.from('businesses').select('optimize').eq('id', businessId).maybeSingle()
  const s = (data?.optimize as Any)?.kw as KwState | undefined
  return s?.v === 1 ? s : null
}
async function saveState(admin: SupabaseClient, businessId: string, s: KwState) {
  const { data } = await admin.from('businesses').select('optimize').eq('id', businessId).maybeSingle()
  await admin
    .from('businesses')
    .update({ optimize: { ...((data?.optimize as Any) ?? {}), kw: s } })
    .eq('id', businessId)
}

/** Volume (for the city) and difficulty for candidates [from, to) that don't have them yet. */
async function check(admin: SupabaseClient, businessId: string, s: KwState, city: string, from: number, to: number, bz?: Basics) {
  const batch = s.candidates.slice(from, to).map((c) => c.keyword)
  if (!batch.length) return
  const cur = s.volumes[city]
  const needVol = batch.filter((k) => !cur || !(k in cur.values))
  if (needVol.length) {
    try {
      const v = await cityVolume(needVol, city, city === s.city ? s.state : '')
      s.volumes[city] = { label: v.label, values: { ...(cur?.values ?? {}), ...v.values } }
      s.volumeError = ''
    } catch (e) {
      s.volumeError = e instanceof Error ? e.message : 'Search volume is not available'
      console.error('keyword volume', s.volumeError)
    }
  }
  // Difficulty only for keywords people search (or all of them when volume isn't available)
  const vol = s.volumes[city]
  const custom = new Set(s.candidates.filter((c) => c.kind === 'custom').map((c) => c.keyword))
  const needLocal = batch.filter((k) => !s.local[k] && (!vol || (vol.values[k] ?? 0) > 0 || custom.has(k)))
  if (needLocal.length) Object.assign(s.local, await localDifficulty(admin, businessId, bz ?? (await basics(admin, businessId)), needLocal))
}

/** Saved state, or the found keywords built fresh (no DataForSEO yet). refresh rebuilds. */
async function ensureState(admin: SupabaseClient, businessId: string, refresh = false): Promise<KwState> {
  const saved = refresh ? null : await loadState(admin, businessId)
  if (saved) return saved
  const bz = await basics(admin, businessId)
  const profile = await loadProfile(admin, businessId)
  const { candidates, brand } = await buildCandidates(bz, profile.notes)
  const s: KwState = {
    v: 1,
    at: new Date().toISOString(),
    city: bz.city || bz.state || 'India',
    state: bz.state,
    area: bz.area,
    cityOptions: [...new Set([bz.city, ...profile.cities, 'India'].filter(Boolean))],
    primary: bz.categories[0] ?? '',
    brand,
    pool: candidates,
    approved: false,
    candidates: [],
    sent: 0,
    volumes: {},
    local: {},
  }
  await saveState(admin, businessId, s)
  return s
}

/** The found keywords for review, grouped by where they came from. Nothing is sent to DataForSEO here. */
export async function keywordCandidates(admin: SupabaseClient, businessId: string, refresh = false) {
  const s = await ensureState(admin, businessId, refresh)
  const approved = s.approved !== false
  const pool = s.pool ?? s.candidates
  const chosen = new Set(s.candidates.slice(0, s.sent).map((c) => c.keyword))
  const all = [...s.candidates.filter((c) => c.kind === 'custom' && !pool.some((p) => p.keyword === c.keyword)), ...pool]
  return {
    approved,
    city: s.city,
    // Ticked = the ones sent for volume (the first 50 by default)
    candidates: all.map((c, i) => ({ keyword: c.keyword, kind: c.kind, relevance: c.relevance, why: c.why, impressions: c.impressions, selected: approved ? chosen.has(c.keyword) : i < FIRST_BATCH })),
  }
}

/** keywords: the ticked ones (max 50), checked now (volume + difficulty). later: the found ones left unticked (not removed by
 *  you), in order — "Show 10 more" checks these 10 at a time. */
export async function keywordSubmit(admin: SupabaseClient, businessId: string, keywords: string[], later: string[] = [], city = '') {
  const s = await ensureState(admin, businessId)
  const known = new Map([...(s.pool ?? []), ...s.candidates].map((c) => [c.keyword, c]))
  const list: Candidate[] = []
  const push = (raw: string) => {
    const k = clean(String(raw ?? '')).slice(0, 80)
    if (!k || list.some((c) => c.keyword === k) || list.length >= MAX_CANDIDATES) return
    list.push(known.get(k) ?? { keyword: k, relevance: 'secondary', kind: 'custom', why: 'Added by you', impressions: null })
  }
  for (const k of (keywords ?? []).slice(0, FIRST_BATCH)) push(k)
  const now = list.length
  if (!now) throw new Error('Choose at least one keyword')
  for (const k of later ?? []) push(k)
  s.candidates = list
  s.approved = true
  s.sent = now
  // The city chosen on the review step (added to the selector if new)
  const c = String(city ?? '').trim().slice(0, 60) || s.city
  if (!s.cityOptions.includes(c)) s.cityOptions.push(c)
  // Keywords checked before keep their numbers (only new ones are paid for)
  await check(admin, businessId, s, c, 0, s.sent)
  await saveState(admin, businessId, s)
  return view(s, c, await reviewCount(admin, businessId), await rulesFor(admin, businessId))
}

/** The checked list (after submit) for a city; a city not checked yet gets its volume now. */
export async function keywordIdeas(admin: SupabaseClient, businessId: string, city?: string) {
  const s = await loadState(admin, businessId)
  if (!s || s.approved === false) throw new Error('Choose the keywords to check first')
  const c = city && s.cityOptions.includes(city) ? city : s.city
  if (c !== s.city && !s.volumes[c]) {
    await check(admin, businessId, s, c, 0, s.sent)
    await saveState(admin, businessId, s)
  }
  return view(s, c, await reviewCount(admin, businessId), await rulesFor(admin, businessId))
}

/** 10 more keywords (volume + difficulty) for the chosen city. */
export async function keywordMore(admin: SupabaseClient, businessId: string, city?: string) {
  const s = await loadState(admin, businessId)
  if (!s || s.approved === false) throw new Error('Choose the keywords to check first')
  const c = city && s.cityOptions.includes(city) ? city : s.city
  const from = s.sent
  s.sent = Math.min(s.candidates.length, s.sent + MORE_BATCH)
  await check(admin, businessId, s, c, from, s.sent)
  // The default city's volume too, so the main list stays complete
  if (c !== s.city) await check(admin, businessId, s, s.city, from, s.sent)
  await saveState(admin, businessId, s)
  return view(s, c, await reviewCount(admin, businessId), await rulesFor(admin, businessId))
}

/** Add a city to the selector (its volume is fetched for the keywords already checked). */
export async function keywordCity(admin: SupabaseClient, businessId: string, city: string) {
  const s = await loadState(admin, businessId)
  const name = String(city ?? '').trim().slice(0, 60)
  if (!s || s.approved === false) throw new Error('Choose the keywords to check first')
  if (!name) return keywordIdeas(admin, businessId)
  if (!s.cityOptions.includes(name)) s.cityOptions.push(name)
  await check(admin, businessId, s, name, 0, s.sent)
  await saveState(admin, businessId, s)
  return view(s, name, await reviewCount(admin, businessId), await rulesFor(admin, businessId))
}
