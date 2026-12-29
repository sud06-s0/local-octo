// supabase/functions/onboarding/index.ts
// The 9-screen onboarding (/setup): Connect → Health check → Categories → Services → Keywords → Areas → Content map →
// Approval → Launch. Rules: _shared/onboardingRules.ts · Google changes and the hourly follow-up: _shared/onboarding.ts.
// Signed in, member of the business, and allowed to onboard (agency / "All businesses"). Body { action, businessId, … }:
//   get                         the onboarding (created for a new business; a client from before this flow gets the same
//                               screens filled with what the app and Google have, see _shared/onboardingOld.ts. They count as
//                               finished the whole time, so their content, posts and automations never stop)
//   map_add                     old clients: Content Map rows for main services that have none
//   save { section, value }     saves one screen; decisions get the manager's name and time · screen { screen }
//   connect                     reads the Google profile and keeps an untouched copy
//   health                      looks at the website, service hours and reviews · website  only the website link, again
//   categories · category_find { q }
//   services                    profile + Google's suggestions + website, with labels and merges suggested
//   keywords                    ideas per Core service + city volume (one request)
//   rank { serviceId }          Google Maps check for the best 4 keywords of a service, then scores
//   keyword_add { text, serviceId, reason }
//   area_find { name }          distance, and a whole city is refused
//   map                         one group of keywords per Core service
//   text                        description suggestion + profile links · extras  services with descriptions + attributes
//   approval_link · approve { name, rejected } · reopen
//   heatmap { keyword, force? } first heatmap of one keyword · dot { keyword, i } who ranks at one clicked dot (looked up once) · send · status · finish · unlock
// Public (the approval link's token is the key):
//   approval_view { token } · approval_submit { token, name, rejected, hash }
// Secrets: GOOGLE_PLACES_API_KEY, DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD, GROQ_API_KEY, Google OAuth.
import { aiFetch, type AiFor } from '../_shared/aiUse.ts'
import { adminClient, canOnboard, getUser, isAgency, isMember } from '../_shared/supabase.ts'
import { json, preflight, sha256Hex } from '../_shared/http.ts'
import { gbp, GoogleDisconnected } from '../_shared/gbp.ts'
import { loadLogic } from '../_shared/logic.ts'
import { cityVolume, clean, volumeOk, websiteTerms } from '../_shared/keywordResearch.ts'
import { mapsSearch, type MapsHit } from '../_shared/mapsSearch.ts'
import { places, rankAtDot, rankKeywordSquare } from '../_shared/rankGrid.ts'
import { publicPageUrl } from '../_shared/widgetCheck.ts'
import { addTasks, copyOf, INFO, loadChanges, location, officialCategory, readLocation, runChanges, startChanges, findCategories } from '../_shared/onboarding.ts'
import {
  approvalIds,
  approvedCats,
  areaProblem,
  buildCats,
  buildChanges,
  buildGroups,
  contentKeyword,
  cityKey,
  cores,
  hasCity,
  DESCRIPTION_AIM,
  wholeSentences,
  chosenServices,
  type ServiceText,
  groupOf,
  healthItems,
  isNearMe,
  judgeRivals,
  keywordIdeas,
  kmBetween,
  missing,
  norm,
  pageMatch,
  preselect,
  pruneServices,
  SCREENS,
  scoreKeywords,
  serviceHoursIn,
  suggestMerges,
  type Approval,
  type KwItem,
  type OnbData,
  type OnbLogic,
  type ProfileCopy,
  type Progress,
  type Rival,
  type SvcItem,
} from '../_shared/onboardingRules.ts'
import { mapLeft, newKeywords, regroup, seedOld, syncOld, type MapRow } from '../_shared/onboardingOld.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
interface Place {
  id: string
  name: string
  address: string
  city: string
  state: string
  area: string
  pin: string
  lat: number | null
  lng: number | null
  category: string
  website: string
}
interface Row {
  business_id: string
  manager_name: string
  screen: number
  started_at: string
  finished_at: string | null
  original: Any | null
  original_at: string | null
  data: OnbData & { place?: Place; live?: Any /* old clients: the Google profile now, refreshed when opened */; liveAt?: string }
  share_token: string | null
  approval: Approval | null
  approved_items: Any | null
  heatmap: Record<string, Any>
}
class Stop extends Error {} // a message for the person, not a fault

const APP = () => (Deno.env.get('APP_URL') || 'https://review.localocto.com').replace(/\/+$/, '')
const cut = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n)

async function groqJson(who: [SupabaseClient, Row], prompt: string, maxTokens: number, failed?: (why: string) => void): Promise<Any | null> {
  try {
    const w: AiFor = { admin: who[0], businessId: who[1].business_id, work: 'Onboarding', free: true } // counted, never stopped: the client is watching
    const model = Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
    const res = await aiFetch(w, { model, temperature: 0.2, max_completion_tokens: maxTokens, ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}), response_format: { type: 'json_object' }, messages: [{ role: 'user', content: prompt }] }, 45_000)
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body?.error?.message ?? `Groq HTTP ${res.status}`)
    return JSON.parse(String(body?.choices?.[0]?.message?.content ?? '{}'))
  } catch (e) {
    // The screens work without it: suggestions are just simpler
    console.error('onboarding ai', String(e))
    failed?.(e instanceof Error ? e.message : String(e))
    return null
  }
}

/* ---------------- loading and saving ---------------- */

const COLS = 'business_id, manager_name, screen, started_at, finished_at, original, original_at, data, share_token, approval, approved_items, heatmap'
async function load(admin: SupabaseClient, businessId: string): Promise<Row | null> {
  const { data, error } = await admin.from('onboardings').select(COLS).eq('business_id', businessId).maybeSingle()
  if (error) throw new Stop('Run the SQL for the new onboarding first (20261226000001_onboarding.sql)')
  return (data as Row | null) ?? null
}
async function write(admin: SupabaseClient, r: Row, patch: Partial<Row>) {
  Object.assign(r, patch)
  const { error } = await admin.from('onboardings').update({ ...patch, updated_at: new Date().toISOString() }).eq('business_id', r.business_id)
  if (error) throw new Error(error.message)
}
const put = (admin: SupabaseClient, r: Row, part: Partial<Row['data']>) => write(admin, r, { data: { ...r.data, ...part } })
const profileOf = (r: Row): ProfileCopy | null => {
  const l = r.data.live ?? r.original
  return l ? copyOf(l, r.data.place ?? {}) : null
}
/** Works on screens 3–6 without Google access too: the city, area and position come from Google Maps. */
const where = (r: Row) => {
  const p = profileOf(r)
  const pl = r.data.place
  const own = r.data.keywords?.cityName?.trim() // typed on the Keywords screen
  return { city: own || p?.locality || pl?.city || '', state: own ? '' : (pl?.state ?? ''), area: p?.area || pl?.area || '', lat: p?.lat ?? pl?.lat ?? null, lng: p?.lng ?? pl?.lng ?? null, name: p?.title || pl?.name || '', website: p?.website || pl?.website || '', placeId: pl?.id ?? '' }
}
const progress = (r: Row, sent: boolean): Progress => ({ data: r.data, profile: profileOf(r), approval: r.approval, heatmaps: Object.keys(r.heatmap ?? {}), sent })

/* ---------------- clients from before this onboarding ---------------- */

const mapRows = async (admin: SupabaseClient, businessId: string) => {
  const { data, error } = await admin.from('content_map_rows').select('keyword, keywords, gbp_service, target_areas').eq('business_id', businessId)
  if (error) throw new Error(error.message)
  return (data ?? []) as MapRow[]
}
const settingsOf = async (admin: SupabaseClient, businessId: string) => {
  const { data, error } = await admin.from('businesses').select('profile_settings').eq('id', businessId).maybeSingle()
  if (error) throw new Error(error.message)
  return ((data?.profile_settings as Any) ?? {}) as Any
}
/** Takes over what changed on Google and on the Business page. Google is read at most once a minute. */
async function refresh(admin: SupabaseClient, r: Row, force = false) {
  const id = r.business_id
  const [settings, rows] = await Promise.all([settingsOf(admin, id), mapRows(admin, id)])
  let live: Any | null = null
  if (force || !r.data.liveAt || Date.now() - new Date(r.data.liveAt).getTime() > 60_000) {
    const loc = await location(admin, id)
    if (loc) {
      const [l, a] = await Promise.all([readLocation(loc), gbp(loc.token, `${INFO}/${loc.name}/attributes`).catch(() => null)])
      live = { ...l, attributes: (a as Any)?.attributes ?? r.data.live?.attributes ?? [] }
    }
  }
  const d: Row['data'] = { ...r.data, ...(live ? { live, liveAt: new Date().toISOString() } : {}) }
  const p = d.live ? copyOf(d.live, d.place ?? {}) : null
  const next = r.approval ? d : syncOld(d, p, d.live?.attributes ?? null, settings, rows) // approved: stays as it was approved
  if (JSON.stringify(next) !== JSON.stringify(r.data)) await write(admin, r, { data: next, ...(live && !r.original ? { original: live, original_at: new Date().toISOString() } : {}) })
  // A finished round of changes makes room for the next one
  if (r.approval) {
    const list = await loadChanges(admin, id)
    const busy = list.some((c) => c.status === 'waiting' || c.status === 'sent')
    if (!busy && (list.length || !p || !buildChanges(r.data, p).length)) {
      await write(admin, r, { approval: null, approved_items: null, share_token: null })
      await refresh(admin, r)
    }
  }
}
/** What was chosen here is used by the whole app right away (Business page, posts, rank tracking). */
async function apply(admin: SupabaseClient, r: Row, what: { keywords?: boolean; area?: boolean }) {
  const s = await settingsOf(admin, r.business_id)
  const kw = what.keywords ? newKeywords(s, r.data.keywords?.items ?? []) : null
  const a = what.area ? r.data.areas?.audit : undefined
  const area = a && JSON.stringify([a.lat, a.lng, a.areaKm, a.unit, a.shape]) !== JSON.stringify([s.area?.lat, s.area?.lng, s.area?.areaKm, s.area?.unit, s.area?.shape]) ? a : null
  if (!kw && !area) return
  if (kw && s.keywordsLockedUntil && new Date(s.keywordsLockedUntil).getTime() > Date.now()) throw new Stop(`Keywords are locked until ${String(s.keywordsLockedUntil).slice(0, 10)}`)
  if (kw && !kw.keywords.length && (s.keywords ?? []).length) throw new Stop('Keep at least one keyword')
  const { error } = await admin.from('businesses').update({ profile_settings: { ...s, ...(kw ?? {}), ...(area ? { area } : {}) } }).eq('id', r.business_id)
  if (error) throw new Error(error.message)
}
/** Content Map rows: one per keyword group. Its keyword never has "near me" (that is only for tracking) */
async function addRows(admin: SupabaseClient, r: Row, groups: NonNullable<OnbData['map']>['groups'], kws: KwItem[], areas: string[]) {
  const id = r.business_id
  const { data: have } = await admin.from('content_map_rows').select('keyword').eq('business_id', id)
  const taken = new Set(((have ?? []) as Any[]).map((x) => norm(String(x.keyword))))
  const tasks: Parameters<typeof addTasks>[2] = []
  let position = taken.size
  for (const g of groups) {
    const mine = { ...g, keywords: g.keywords.filter((k) => kws.some((x) => x.text === k)) }
    if (!mine.keywords.length) continue
    const keyword = contentKeyword(mine, kws)
    if (taken.has(norm(keyword))) continue
    const { data: row, error } = await admin
      .from('content_map_rows')
      .insert({ business_id: id, keyword, keywords: mine.keywords, category: g.category, gbp_service: g.service, page_url: '', page_status: 'needed', target_areas: g.areas.filter((a) => areas.includes(a)), priority: g.priority, position: position++, confirmed_at: r.approval?.at ?? null })
      .select('id')
      .single()
    if (error) throw new Error(error.message)
    tasks.push({ key: `page:${row.id}`, title: `Add or build the ${g.service} page`, detail: `Ask the client for the page link, or build the page. Then add the link in Business → Content Map. Blogs about ${g.service} wait until the page is live.`, link: '/business/content-map', days: 7 })
  }
  return tasks
}

async function view(admin: SupabaseClient, r: Row, L: OnbLogic) {
  const [changes, { data: tasks }] = await Promise.all([loadChanges(admin, r.business_id), admin.from('onboarding_tasks').select('id, key, title, detail, link, due_on, done_at').eq('business_id', r.business_id).order('due_on')])
  // Nothing to change on Google counts as sent
  const p = profileOf(r)
  const nothing = !!r.approval && !!p && !buildChanges(r.data, p).some((c) => !r.approval!.rejected.includes(c.id))
  const old = !!r.data.old
  const sent = old ? changes.some((c) => c.status === 'waiting' || c.status === 'sent') || nothing : changes.length > 0 || nothing
  const rows = old ? await mapRows(admin, r.business_id) : []
  const map = old ? { rows: rows.length, left: mapLeft(r.data, rows) } : undefined
  if (old) {
    // For the Master dashboard: 8 = everything is filled
    const open = SCREENS.filter((s) => missing(s.id, { ...progress(r, sent), map }, L)).length
    const screen = open ? Math.min(7, SCREENS.length - open) : 8
    if (screen !== r.screen) await write(admin, r, { screen, ...(screen === 8 ? { finished_at: new Date().toISOString() } : {}) })
  }
  const { live: _l, liveAt: _t, ...data } = r.data
  const { heatmap, original: _o, ...rest } = r
  return {
    ...rest,
    data,
    map,
    ...(old ? { finished_at: null } : {}), // its screens can always be changed
    profile: p,
    heatmaps: heatmap ?? {},
    changes: changes.map(({ payload: _p, ...c }) => c),
    sent,
    tasks: tasks ?? [],
    logic: L,
    approvalUrl: r.share_token ? `${APP()}/approve/${r.share_token}` : '',
  }
}

async function readPlace(admin: SupabaseClient, businessId: string): Promise<Place | null> {
  const { data: b } = await admin.from('businesses').select('place_id, name, address, website').eq('id', businessId).maybeSingle()
  if (!b?.place_id) return b ? { id: '', name: b.name ?? '', address: b.address ?? '', city: '', state: '', area: '', pin: '', lat: null, lng: null, category: '', website: b.website ?? '' } : null
  const p = await places(`places/${b.place_id}?languageCode=en`, 'displayName,formattedAddress,location,addressComponents,primaryTypeDisplayName,websiteUri')
  const c = (t: string) => String(((p.addressComponents ?? []) as Any[]).find((x) => (x.types ?? []).includes(t))?.longText ?? '')
  return {
    id: String(b.place_id),
    name: String(p.displayName?.text ?? b.name ?? ''),
    address: String(p.formattedAddress ?? b.address ?? ''),
    city: c('locality'),
    state: c('administrative_area_level_1'),
    area: c('sublocality_level_1') || c('sublocality') || c('neighborhood'),
    pin: c('postal_code'),
    lat: p.location?.latitude ?? null,
    lng: p.location?.longitude ?? null,
    category: String(p.primaryTypeDisplayName?.text ?? ''),
    website: String(p.websiteUri ?? b.website ?? ''),
  }
}

type Page = { ok: boolean; html: string; url: string; why: '' | 'slow' | 'blocked' | 'missing' | 'error' | 'unreachable'; status: number }
async function openPage(u: string, ms: number): Promise<Page> {
  try {
    const res = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LocalOcto/1.0)', Accept: 'text/html,*/*' }, redirect: 'follow', signal: AbortSignal.timeout(ms) })
    if (res.ok) return { ok: true, html: (await res.text()).slice(0, 700_000), url: res.url || u, why: '', status: res.status }
    const st = res.status
    await res.body?.cancel().catch(() => {})
    // Firewalls answer 401/403/429 (Cloudflare also 503) to a check that isn't a person: that says nothing about the page
    const shield = st === 503 && /cloudflare|sucuri|ddos/i.test(`${res.headers.get('server') ?? ''} ${res.headers.get('x-sucuri-id') ? 'sucuri' : ''}`)
    return { ok: false, html: '', url: res.url || u, why: [401, 403, 406, 429].includes(st) || shield ? 'blocked' : st === 404 || st === 410 ? 'missing' : 'error', status: st }
  } catch (e) {
    return { ok: false, html: '', url: u, why: e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'slow' : 'unreachable', status: 0 }
  }
}
/** Opens a page. Slow, down or not reachable: tried once more, with a longer wait, before we say so. */
async function fetchPage(url: string): Promise<Page> {
  const u = publicPageUrl(url)
  if (!u) return { ok: false, html: '', url, why: 'unreachable', status: 0 }
  const first = await openPage(u, 12_000)
  if (first.ok || first.why === 'blocked' || first.why === 'missing') return first
  await new Promise((r) => setTimeout(r, 1500))
  const again = await openPage(u, 30_000)
  if (!again.ok) console.warn('website check', u, first.why, first.status, again.why, again.status)
  return again
}
const isHome = (u: string) => {
  try {
    return new URL(u).pathname.replace(/\/+$/, '') === ''
  } catch {
    return false
  }
}
function checkPage(url: string, g: Page, p: Pick<ProfileCopy, 'area' | 'pin' | 'phone' | 'locality'>) {
  if (g.why === 'slow') return { url, match: 'slow' as const, detail: 'The website is very slow: it did not open within 30 seconds.', home: false }
  if (g.why === 'blocked') return { url, match: 'blocked' as const, detail: 'The website does not allow automatic checks, so this could not be checked.', home: false }
  if (!g.ok) return { url, match: 'broken' as const, detail: g.why === 'missing' ? 'This page does not exist on the website.' : g.why === 'error' ? `The website shows an error (${g.status}).` : 'The website could not be reached.', home: false }
  // Asked for a page, sent to the homepage: the page isn't there
  if (!isHome(url) && isHome(g.url)) return { url, match: 'broken' as const, detail: 'The link goes to the homepage, so this page does not exist', home: true }
  return { url: g.url, ...pageMatch(g.url, g.html, p), home: isHome(g.url) }
}

/* ---------------- screens 1 and 2 ---------------- */

async function connect(admin: SupabaseClient, r: Row) {
  const loc = await location(admin, r.business_id)
  if (!loc) throw new Stop('Google is not connected yet, or no location is chosen')
  if (r.data.old) {
    if (!r.data.place?.id) await put(admin, r, { place: (await readPlace(admin, r.business_id)) ?? undefined })
    return refresh(admin, r, true)
  }
  const [l, links] = await Promise.all([readLocation(loc), gbp(loc.token, `${INFO}/${loc.name}/attributes`).catch(() => ({}))])
  const place = await readPlace(admin, r.business_id)
  await write(admin, r, { ...(r.original ? {} : { original: { ...l, attributes: (links as Any).attributes ?? [] }, original_at: new Date().toISOString() }), data: { ...r.data, place: place ?? undefined, connect: { ...r.data.connect, noAccess: false } } })
  await admin.from('onboarding_tasks').update({ done_at: new Date().toISOString() }).eq('business_id', r.business_id).eq('key', 'connect').is('done_at', null)
}

async function health(admin: SupabaseClient, r: Row) {
  const p = profileOf(r)
  if (!p) throw new Stop('Connect Google first')
  const [{ data: b }, { data: last }, page] = await Promise.all([
    admin.from('businesses').select('google_review_count').eq('id', r.business_id).maybeSingle(),
    admin.from('reviews').select('review_created_at').eq('business_id', r.business_id).order('review_created_at', { ascending: false }).limit(1).maybeSingle(),
    p.website ? fetchPage(p.website) : Promise.resolve(null),
  ])
  const text = page?.html ? page.html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ') : ''
  const found = serviceHoursIn(`${p.description}. ${text}`, p.services.map((s) => s.label).slice(0, 40))
  const cur = r.data.health ?? {}
  await put(admin, r, {
    health: {
      ...cur,
      reviewCount: Number(b?.google_review_count ?? 0),
      lastReviewAt: last?.review_created_at ?? null,
      serviceHours: cur.serviceHours?.length ? cur.serviceHours : found,
      website: p.website && page ? checkPage(p.website, page, p) : null,
    },
  })
}
/** Only the website link, again */
async function website(admin: SupabaseClient, r: Row) {
  const p = profileOf(r)
  if (!p) throw new Stop('Connect Google first')
  const now = p.website ? checkPage(p.website, await fetchPage(p.website), p) : null
  await put(admin, r, { health: { ...(r.data.health ?? {}), website: now } })
}

/* ---------------- screen 3 ---------------- */

/** Official categories with Google's services for each. */
async function fullCategories(token: string, region: string, ids: string[]): Promise<Map<string, { id: string; name: string; types: { id: string; name: string }[] }>> {
  const out = new Map<string, { id: string; name: string; types: { id: string; name: string }[] }>()
  const list = [...new Set(ids.filter(Boolean))]
  if (!list.length) return out
  const r = await gbp(token, `${INFO}/categories:batchGet?${list.map((i) => `names=${encodeURIComponent(i)}`).join('&')}&languageCode=en&regionCode=${region}&view=FULL`)
  for (const c of (r.categories ?? []) as Any[])
    out.set(String(c.name), { id: String(c.name), name: String(c.displayName ?? ''), types: ((c.serviceTypes ?? []) as Any[]).filter((t) => t.serviceTypeId).map((t) => ({ id: String(t.serviceTypeId), name: String(t.displayName ?? '') })) })
  return out
}

const COMMON = new Set('the and for with our your best top near google business online local services service agency company'.split(' '))
/** The words themselves, and each telling word alone: "digital marketing" finds nothing, "marketing" finds "Marketing agency" */
const starts = (list: string[]) => {
  const whole = list.map((x) => norm(x)).filter((x) => x.length > 2)
  return [...new Set([...whole, ...whole.flatMap((x) => x.split(' ')).filter((x) => x.length > 2 && !COMMON.has(x))])]
}

async function categories(admin: SupabaseClient, r: Row, L: OnbLogic) {
  const p = profileOf(r)
  const w = where(r)
  const sentence = cut(r.data.categories?.sentence, 200)
  const mainName = p?.categories[0]?.name || r.data.place?.category || ''
  if (!mainName && !sentence) throw new Stop('Complete the sentence “We are a …” first')
  // Competitors: the main category's name, and the client's own words
  let hits: MapsHit[] = []
  let incomplete = false
  if (w.lat != null && w.lng != null) {
    const res = await Promise.all([...new Set([mainName, sentence].map((x) => x.toLowerCase()).filter(Boolean))].map((q) => mapsSearch(q, w.lat!, w.lng!).catch(() => ((incomplete = true), [] as MapsHit[]))))
    const seen = new Set<string>()
    hits = res
      .flat()
      .sort((a, b) => a.pos - b.pos)
      .filter((h) => h.placeId !== w.placeId && norm(h.name) !== norm(w.name) && !seen.has(h.placeId || h.name) && seen.add(h.placeId || h.name))
  } else incomplete = true
  const terms = await websiteTerms(w.website)
  const current = p?.categories ?? (mainName ? [{ id: '', name: mainName }] : [])
  const names = [...new Set(hits.slice(0, 20).flatMap((h) => [h.category, ...h.others]).filter(Boolean))]
  const facts = [
    `Business: "${w.name}"${w.area || w.city ? ` in ${[w.area, w.city].filter(Boolean).join(', ')}` : ''}.`,
    sentence ? `The owner says: "We are a ${sentence}".` : '',
    p?.description ? `About: ${p.description.slice(0, 600)}` : '',
    `Services on its profile: ${p?.services.map((s) => s.label).slice(0, 40).join(', ') || 'none'}.`,
    terms.length ? `Headings and menu of its website: ${terms.slice(0, 50).join(', ')}.` : '',
    `Its Google categories now: ${current.map((c) => c.name).join(', ') || 'none'}.`,
  ].filter(Boolean)
  const loc = await location(admin, r.business_id).catch(() => null)
  const region = String(r.original?.storefrontAddress?.regionCode ?? 'IN')
  // 1) What this business does → words to look up in Google's official list, so every suggestion is a real category
  const listed = new Map<string, { id: string; name: string }>()
  // What went wrong, shown on the screen when nothing is suggested
  const trouble: string[] = []
  const aiFailed = (e: string) => trouble.push(`The AI did not answer: ${cut(e, 220)}`)
  if (!loc) trouble.push('Google is not connected, so its category list could not be read')
  let looked: string[] = []
  if (loc) {
    const plan = await groqJson(
      [admin, r],
      [...facts, 'Write up to 16 searches for the list of Google Business Profile categories. The list only matches the START of a category name, so write real category names or their first word, for the kinds of business this is and for what it sells, taken ONLY from the facts above. Example for a preschool with day care: "preschool", "day care", "kindergarten", "nursery school", "child care agency". Example for a shop that sells and repairs phones: "phone", "cell phone store", "mobile phone repair shop", "electronics store".', 'Reply with JSON: {"search":["…"]}'].join('\n'),
      900,
      aiFailed,
    )
    const words = [...((plan?.search ?? []) as unknown[]).map((x) => cut(x, 40)), sentence, mainName, ...(plan ? [] : (p?.services ?? []).slice(0, 10).map((s) => s.label))]
    looked = starts(words).slice(0, 40)
    await findCategories(loc.token, region, looked[0] ?? 'store').catch(() => null) // settles the request form before the rest go together
    let searchError = ''
    const found = await Promise.all(looked.map((q) => findCategories(loc.token, region, q).catch((e) => ((searchError = e instanceof Error ? e.message : String(e)), console.error('category search', q, String(e)), []))))
    if (searchError) trouble.push(`Google’s category search failed: ${cut(searchError, 220)}`)
    for (const c of found.flat()) if (listed.size < 220) listed.set(norm(c.name), c)
  }
  // 2) Which of them are true for this business. The list is numbered: an answer that repeats the services instead of
  //    category names is caught, and then it is asked once more with the list alone
  const numbered = [...listed.values()].filter((c) => !current.some((x) => norm(x.name) === norm(c.name)))
  const ai = await groqJson(
      [admin, r],
    [
      ...facts,
      `Categories used by nearby competitors: ${names.join(', ') || 'unknown'}.`,
      numbered.length ? `Google's official categories to choose from, with their numbers: ${numbered.map((c, i) => `${i + 1}. ${c.name}`).join('; ')}.` : '',
      '1) Its own categories now: for each, fits = true when it completes "This business IS a …" truthfully, else false.',
      `2) Suggest ${Math.min(5, L.suggestCats)} to ${L.suggestCats} MORE categories${listed.size ? ' from the official list' : ' (real Google Business Profile categories)'} for the owner to choose from, closest first, with fits = true. A category belongs here when it names this kind of business or something the facts say it sells or does; a wider or a more specific name for the same work is fine. Leave out lines of business the facts don't mention, and never add one only because competitors use it. Give fewer only when the list really has no more that belong.`,
      'Services are not categories: never answer with a service from the profile. Copy each name exactly, with its number (n) when it is from the official list. reason: at most 8 words naming the fact, e.g. "day care is on the website". Reply with JSON: {"categories":[{"n":12,"name":"exact category name","fits":true,"reason":"…"}]}',
    ]
      .filter(Boolean)
      .join('\n'),
    3000,
    aiFailed,
  )
  const named = (c: Any) => {
    const name = cut(c.name, 100)
    return !name || !(listed.has(norm(name)) || current.some((x) => norm(x.name) === norm(name))) ? (numbered[Number(c.n) - 1]?.name ?? name) : name
  }
  const said = ((ai?.categories ?? []) as Any[]).map((c) => ({ name: named(c), fits: c.fits === true, reason: cut(c.reason, 90) })).filter((c) => c.name)
  if (ai && numbered.length && !said.some((c) => c.fits && numbered.some((x) => norm(x.name) === norm(c.name)))) {
    const again = await groqJson(
      [admin, r],
      [...facts, `Google categories: ${numbered.map((c, i) => `${i + 1}. ${c.name}`).join('; ')}.`, `Which of these numbered categories name this kind of business, or something the facts say it sells or does? At most ${L.suggestCats}, closest first. None if none belongs. reason: at most 8 words naming the fact. Reply with JSON: {"pick":[{"n":12,"reason":"…"}]}`].join('\n'),
      1200,
      aiFailed,
    )
    for (const x of ((again?.pick ?? []) as Any[]).slice(0, L.suggestCats)) {
      const c = numbered[Number(x?.n ?? x) - 1]
      if (c) said.push({ name: c.name, fits: true, reason: cut(x?.reason, 90) })
    }
  }
  // Only names from Google's official list for the country, with their IDs
  const official: { id: string; name: string; googleServices: number; reason: string; fits: boolean }[] = []
  if (loc) {
    const known = new Map([...listed].map(([k, c]) => [k, c.id]))
    for (const c of current) if (c.id) known.set(norm(c.name), c.id)
    const ok = await Promise.all(
      said
        .filter((c) => c.fits || current.some((x) => norm(x.name) === norm(c.name)))
        .slice(0, 30)
        .map(async (c) => ({ c, o: known.get(norm(c.name)) ? { id: known.get(norm(c.name))!, name: c.name } : await officialCategory(loc.token, region, c.name).catch(() => null) })),
    )
    const full = await fullCategories(loc.token, region, [...current.map((c) => c.id), ...ok.map((x) => x.o?.id ?? '')]).catch(() => new Map())
    for (const x of ok) if (x.o && !official.some((o) => o.id === x.o!.id)) official.push({ id: x.o.id, name: listed.get(norm(x.o.name))?.name ?? x.o.name, googleServices: full.get(x.o.id)?.types.length ?? 0, reason: x.c.reason, fits: x.c.fits })
    for (const c of current) if (!official.some((o) => o.id === c.id)) official.push({ id: c.id, name: c.name, googleServices: full.get(c.id)?.types.length ?? 0, reason: '', fits: !ai })
  } else for (const c of said.filter((x) => x.fits)) official.push({ id: '', name: c.name, googleServices: 0, reason: c.reason, fits: true })
  const rivals: Rival[] = hits.map(({ placeId: _p, ...h }) => h)
  const items = buildCats(
    current.map((c) => ({ ...c, googleServices: official.find((o) => norm(o.name) === norm(c.name))?.googleServices ?? 0, onProfile: p?.services.filter((s) => s.categoryId === c.id).length ?? 0 })),
    official,
    rivals,
    L,
    r.data.categories?.items ?? [],
  )
  const picked = said.filter((c) => c.fits && !current.some((x) => norm(x.name) === norm(c.name))).map((c) => c.name)
  const why = items.some((c) => c.suggested) ? '' : [...new Set(trouble)].join('. ') || 'No other Google category fits the services of this business' // the details are in the log
  console.log('category suggestions', JSON.stringify({ looked, listed: [...listed.values()].map((c) => c.name).slice(0, 60), picked, trouble }))
  await put(admin, r, { categories: { sentence, items, built: true, incomplete, why } })
}

/* ---------------- screen 4 ---------------- */

async function services(admin: SupabaseClient, r: Row) {
  const p = profileOf(r)
  const w = where(r)
  const cats = approvedCats(r.data)
  if (!cats.length) throw new Stop('Decide the categories first')
  const before = new Map((r.data.services?.items ?? []).map((s) => [norm(s.name), s]))
  const items: SvcItem[] = []
  const add = (s: Omit<SvcItem, 'id' | 'on' | 'label'> & Partial<SvcItem>) => {
    const k = norm(s.name)
    if (!k || items.some((x) => norm(x.name) === k)) return
    const old = before.get(k)
    items.push({ on: false, label: '', ...s, ...(old ? { on: old.on, label: old.label, parent: old.parent, value: old.value } : {}), id: old?.id ?? crypto.randomUUID().slice(0, 8) })
  }
  const catOf = (id: string) => cats.find((c) => c.id && c.id === id) ?? cats[0]
  for (const s of p?.services ?? []) add({ name: s.label, category: catOf(s.categoryId).name, categoryId: catOf(s.categoryId).id, serviceTypeId: s.serviceTypeId, source: 'profile', on: true })
  const loc = await location(admin, r.business_id).catch(() => null)
  if (loc) {
    const full = await fullCategories(loc.token, String(r.original?.storefrontAddress?.regionCode ?? 'IN'), cats.map((c) => c.id)).catch(() => new Map())
    for (const c of cats) for (const t of full.get(c.id)?.types ?? []) add({ name: t.name, category: c.name, categoryId: c.id, serviceTypeId: t.id, source: 'google' })
  }
  const terms = await websiteTerms(w.website)
  const ai = await groqJson(
      [admin, r],
    [
      `Business: "${w.name}". It is: ${cats.map((c) => c.name).join(', ')}.${r.data.categories?.sentence ? ` In the owner's words: ${r.data.categories.sentence}.` : ''}`,
      p?.description ? `About: ${p.description.slice(0, 600)}` : '',
      terms.length ? `Headings and menu of its website: ${terms.join(', ')}` : '',
      `Services listed already: ${JSON.stringify(items.filter((i) => i.source === 'profile').map((i) => i.name))}`,
      `Google's suggested service names: ${JSON.stringify(items.filter((i) => i.source === 'google').map((i) => i.name).slice(0, 120))}`,
      '1) website: services the website clearly names that are in neither list (at most 10, 1–5 words, each with the category it belongs to). Never guess.',
      '2) offered: names from Google’s list that the website or description clearly shows the business offers.',
      '3) labels: for every service listed already, and for "website" and "offered" ones: "core" = something a customer can buy or enrol in (at most 5 in total, the main ones), "duplicate" = another name for a core one (parent = that core name), "feature" = a benefit or facility such as CCTV, nap beds, parking.',
      'JSON: {"website":[{"name":"","category":""}],"offered":[""],"labels":[{"name":"","label":"core|duplicate|feature","parent":""}]}',
    ]
      .filter(Boolean)
      .join('\n'),
    4000,
  )
  for (const x of ((ai?.website ?? []) as Any[]).slice(0, 10)) {
    const c = cats.find((k) => norm(k.name) === norm(String(x?.category ?? ''))) ?? cats[0]
    add({ name: cut(x?.name, 80), category: c.name, categoryId: c.id, serviceTypeId: null, source: 'website' })
  }
  // Added by hand earlier
  for (const o of before.values()) if (o.source === 'custom') add({ ...o })
  // Labels are suggestions; the manager's own choices stay
  const labels = new Map(((ai?.labels ?? []) as Any[]).map((x) => [norm(String(x?.name ?? '')), x]))
  // Old clients: what has no label yet gets one suggested too
  const isNew = (s: SvcItem) => !before.has(norm(s.name)) || (!!r.data.old && !before.get(norm(s.name))!.label)
  let coreCount = items.filter((s) => s.on && s.label === 'core').length
  for (const s of items) {
    const l = labels.get(norm(s.name))
    if (!isNew(s) || !l || !s.on) continue
    if (l.label === 'core' && coreCount < 5) {
      s.label = 'core'
      coreCount++
    } else if (l.label === 'feature') s.label = 'feature'
  }
  const merged = suggestMerges([...items].sort((a, b) => Number(b.label === 'core') - Number(a.label === 'core')))
  for (const s of merged) {
    const l = labels.get(norm(s.name))
    const parent = l?.label === 'duplicate' ? merged.find((x) => x.label === 'core' && norm(x.name) === norm(String(l.parent ?? ''))) : merged.find((x) => x.id === s.mergeWith && x.label === 'core')
    if (isNew(s) && s.on && !s.label && parent) Object.assign(s, { label: 'duplicate', parent: parent.id })
  }
  const pos = new Map(items.map((s, i) => [s.id, i]))
  await put(admin, r, { services: { items: merged.sort((a, b) => pos.get(a.id)! - pos.get(b.id)!), built: true, stale: false } })
}

/* ---------------- screen 5 ---------------- */

/** Real searches that showed the profile in the last 3 full months. Google gives small counts only as "below N". */
async function realSearches(admin: SupabaseClient, businessId: string): Promise<{ text: string; count: number | null; low: boolean }[]> {
  const loc = await location(admin, businessId).catch(() => null)
  if (!loc) return []
  const now = new Date()
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 1))
  const q = new URLSearchParams({
    'monthlyRange.startMonth.year': String(start.getUTCFullYear()),
    'monthlyRange.startMonth.month': String(start.getUTCMonth() + 1),
    'monthlyRange.endMonth.year': String(end.getUTCFullYear()),
    'monthlyRange.endMonth.month': String(end.getUTCMonth() + 1),
    pageSize: '100',
  })
  const r = (await gbp(loc.token, `https://businessprofileperformance.googleapis.com/v1/${loc.name}/searchkeywords/impressions/monthly?${q}`).catch(() => ({}))) as Any
  return ((r.searchKeywordsCounts ?? []) as Any[]).map((k) => ({ text: clean(String(k.searchKeyword ?? '')), count: k.insightsValue?.value ? Math.round(Number(k.insightsValue.value) / 3) : null, low: !k.insightsValue?.value })).filter((k) => volumeOk(k.text)) // whole addresses people typed are no keywords
}

const blank = (text: string, serviceId: string): KwItem => ({ text, serviceId, volume: null, rank: null, ranked: false, sV: 0, sD: 0, sC: 0, total: 0, selected: false })

async function keywords(admin: SupabaseClient, r: Row, L: OnbLogic, typed?: string) {
  // A city typed by hand; the profile's own city is the default
  if (typed != null) {
    const t = cut(typed, 60).replace(/\s+/g, ' ')
    const google = profileOf(r)?.locality || r.data.place?.city || ''
    r.data = { ...r.data, keywords: { items: [], ...r.data.keywords, cityName: cityKey(t) === cityKey(google) ? '' : t } }
  }
  const core = cores(r.data)
  if (!core.length) throw new Stop('Mark at least one service as Core first')
  const all = r.data.services?.items ?? []
  const w = where(r)
  const [ai, real] = await Promise.all([
    groqJson(
      [admin, r],
      [
        `Business: "${w.name}" in ${[w.area, w.city].filter(Boolean).join(', ') || 'India'}. It is: ${approvedCats(r.data).map((c) => c.name).join(', ')}.`,
        `For each service, give up to 3 other words customers in this city type into Google for exactly the same thing (e.g. Preschool → "play school", "nursery"). 1–3 words each, no place names, no "near me", no "best", nothing the business doesn't offer.`,
        `Services: ${JSON.stringify(core.map((s) => s.name))}`,
        'JSON: {"service name": ["…"]}',
      ].join('\n'),
      900,
    ),
    realSearches(admin, r.business_id),
  ])
  const items: KwItem[] = []
  const add = (text: string, serviceId: string, extra: Partial<KwItem> = {}) => {
    const t = clean(text)
    const old = items.find((k) => k.text === t)
    if (old) Object.assign(old, extra)
    else if (t && t.length <= 80) items.push({ ...blank(t, serviceId), ...extra })
  }
  // Keywords somebody moved to another service stay there
  for (const k of r.data.keywords?.items ?? []) if (k.moved && core.some((s) => s.id === k.serviceId)) add(k.text, k.serviceId, { moved: true, ...(k.own ? { own: true, reason: k.reason } : {}) })
  for (const s of core) {
    const words = Object.entries(ai ?? {}).find(([k]) => norm(k) === norm(s.name))?.[1]
    const dup = all.filter((x) => x.on && x.label === 'duplicate' && x.parent === s.id).map((x) => x.name)
    for (const k of keywordIdeas(s.name, dup, (Array.isArray(words) ? words : []).map((x) => cut(x, 40)).slice(0, 3), w.area, w.city)) add(k, s.id)
  }
  const own = norm(w.name)
  let taken = 0
  for (const k of real) {
    const sid = groupOf(k.text, all)
    if (!sid || !core.some((s) => s.id === sid) || k.text.includes(own) || (taken >= 15 && !items.some((x) => x.text === k.text))) continue
    add(k.text, sid, { found: k.count, low: k.low })
    taken++
  }
  // The client's own words from before stay
  for (const k of r.data.keywords?.items ?? []) if (k.own && (r.data.old || core.some((s) => s.id === k.serviceId))) add(k.text, k.serviceId, { own: true, reason: k.reason })
  // Old clients: the keywords in use stay chosen, the new ones are ideas
  const inUse = new Map((r.data.old ? (r.data.keywords?.items ?? []) : []).filter((k) => k.selected).map((k) => [norm(k.text), k]))
  for (const k of inUse.values()) if (!items.some((x) => norm(x.text) === norm(k.text))) add(k.text, k.serviceId, { own: true, reason: k.reason })
  let volumeError = ''
  let label = w.city
  try {
    const v = await cityVolume(items.map((k) => k.text), w.city, w.state)
    label = v.label
    for (const k of items) k.volume = v.values[k.text] ?? null
  } catch (e) {
    volumeError = e instanceof Error ? e.message : 'Search volume is not available'
  }
  const scored = scoreKeywords(items, all, L)
  const chosen = inUse.size ? scored.map((k) => ({ ...k, selected: inUse.has(norm(k.text)), auto: inUse.has(norm(k.text)) && (inUse.get(norm(k.text))!.auto ?? false) })) : preselect(scored, core, L, w.city)
  await put(admin, r, { keywords: { cityName: r.data.keywords?.cityName ?? '', city: label, items: chosen, built: true, stale: false, volumeError } })
}

/** The best 4 of a service are checked on Google Maps: the most searched ones, always one with the area. */
function toRank(items: KwItem[], city: string): KwItem[] {
  const by = [...items].sort((a, b) => Number(!!b.own) - Number(!!a.own) || (b.volume ?? 0) - (a.volume ?? 0) || a.text.length - b.text.length)
  const pick = by.slice(0, 4)
  const area = items.find((k) => city && hasCity(k.text, city) && !/^best /.test(k.text)) ?? items.find((k) => / in /.test(k.text) && !/^best /.test(k.text))
  if (area && !pick.includes(area)) pick[pick.length - 1] = area
  return pick
}
async function rankOne(r: Row, k: KwItem): Promise<KwItem> {
  const w = where(r)
  if (w.lat == null || w.lng == null) return { ...k, ranked: true, failed: true }
  try {
    const hits = await mapsSearch(k.text, w.lat, w.lng)
    const me = hits.find((h) => (w.placeId && h.placeId === w.placeId) || norm(h.name) === norm(w.name))
    const others: Rival[] = hits.filter((h) => h !== me).map(({ placeId: _p, ...h }) => h)
    return { ...k, ranked: true, failed: false, rank: me?.pos ?? null, ...judgeRivals(others, approvedCats(r.data)), rivals: others.slice(0, 5) }
  } catch {
    return { ...k, ranked: true, failed: true } // the score is marked incomplete; onboarding goes on
  }
}
async function rank(admin: SupabaseClient, r: Row, L: OnbLogic, serviceId: string) {
  const all = r.data.keywords?.items ?? []
  const mine = all.filter((k) => k.serviceId === serviceId)
  if (!mine.length) return
  const done = await Promise.all(toRank(mine, where(r).city).map((k) => rankOne(r, k)))
  const byText = new Map(done.map((k) => [k.text, k]))
  const scored = scoreKeywords(all.map((k) => byText.get(k.text) ?? k), r.data.services?.items ?? [], L)
  // Until the manager changes something, the system's choice follows the scores
  const touched = !!r.data.old || all.some((k) => k.reason || k.moved || k.selected !== !!k.auto)
  await put(admin, r, { keywords: { ...r.data.keywords!, items: touched ? scored : preselect(scored, cores(r.data), L, where(r).city) } })
}
async function keywordAdd(admin: SupabaseClient, r: Row, L: OnbLogic, input: Any) {
  const text = clean(cut(input.text, 80))
  const serviceId = String(input.serviceId ?? '')
  if (text.length < 3) throw new Stop('Type the keyword')
  if (!cores(r.data).some((s) => s.id === serviceId)) throw new Stop('Choose the service it belongs to')
  const all = r.data.keywords?.items ?? []
  if (all.some((k) => k.text === text)) throw new Stop('This keyword is already in the list')
  const w = where(r)
  const vol = await cityVolume([text], w.city, w.state).catch(() => null)
  const k = await rankOne(r, { ...blank(text, serviceId), own: true, volume: vol?.values[text] ?? null, reason: cut(input.reason, 200) || 'The client’s own words' })
  await put(admin, r, { keywords: { ...r.data.keywords!, items: scoreKeywords([...all, k], r.data.services?.items ?? [], L) } })
}

/* ---------------- screens 6 and 7 ---------------- */

async function areaFind(r: Row, L: OnbLogic, name: string) {
  const w = where(r)
  const wrong = areaProblem(name, { locality: w.city }, r.data.areas?.items ?? [], L)
  if (wrong) throw new Stop(wrong)
  const find = async (q: string) =>
    ((
      (await places('places:searchText', 'places.displayName,places.location,places.types', {
        method: 'POST',
        body: JSON.stringify({ textQuery: q, languageCode: 'en', regionCode: 'IN', pageSize: 1, ...(w.lat != null ? { locationBias: { circle: { center: { latitude: w.lat, longitude: w.lng }, radius: 30_000 } } } : {}) }),
      }).catch(() => ({}))) as Any
    ).places ?? [])[0] as Any
  const isCity = (h: Any) => ((h?.types ?? []) as string[]).some((t) => t === 'locality' || t.startsWith('administrative_area'))
  const away = (h: Any) => (h?.location && w.lat != null && w.lng != null ? kmBetween({ lat: w.lat, lng: w.lng }, { lat: h.location.latitude, lng: h.location.longitude }) : null)
  // Another city is found by its name alone; a far-away area of the same name means the one in this city was meant
  let hit = await find(name.trim())
  if (w.city && (!hit || (!isCity(hit) && (away(hit) ?? 0) > 60))) hit = (await find(`${name.trim()}, ${w.city}`)) ?? hit
  const again = isCity(hit) ? areaProblem(String(hit.displayName?.text ?? ''), { locality: w.city }, [], L) : ''
  if (again) throw new Stop(again)
  return { name: name.trim().replace(/\s+/g, ' '), km: away(hit) }
}

async function contentMap(admin: SupabaseClient, r: Row) {
  await put(admin, r, { map: { groups: buildGroups(r.data, r.data.map?.groups ?? []), built: true } })
}

/* ---------------- screen 8 ---------------- */

async function text(admin: SupabaseClient, r: Row) {
  const p = profileOf(r)
  if (!p) throw new Stop('Connect Google first')
  const w = where(r)
  const kws = (r.data.keywords?.items ?? []).filter((k) => k.selected && !isNearMe(k.text)).map((k) => k.text)
  const ai = await groqJson(
      [admin, r],
    [
      `Write the Google Business Profile description for "${r.data.health?.realName || p.title}"${w.city ? ` in ${[w.area, w.city].filter(Boolean).join(', ')}` : ''}.`,
      `It is: ${approvedCats(r.data).map((c) => c.name).join(', ')}. Services: ${(r.data.services?.items ?? []).filter((s) => s.on && s.label !== 'duplicate').map((s) => s.name).slice(0, 25).join(', ')}.`,
      p.description ? `Current description (keep its facts, improve it): ${p.description}` : '',
      kws.length ? `Search keywords, use 2 or 3 where they read naturally: ${kws.join(', ')}` : '',
      'Rules: 80 to 100 words (500 to 680 characters), 2 short paragraphs, whole sentences, plain text. Only facts given above: no made-up awards, years, numbers, timings or prices. No links, phone numbers, offers, ALL CAPS or emojis. Never write "near me".',
      'JSON: {"description":"…"}',
    ]
      .filter(Boolean)
      .join('\n'),
    1300,
  )
  const links: NonNullable<NonNullable<OnbData['text']>['links']> = []
  const loc = await location(admin, r.business_id)
  if (loc) {
    const meta = (await gbp(loc.token, `${INFO}/attributes?parent=${loc.name}&pageSize=200`).catch(() => ({}))) as Any
    const now = new Map((((r.data.live ?? r.original)?.attributes ?? []) as Any[]).map((a) => [String(a.name), String(a.uriValues?.[0]?.uri ?? '')]))
    for (const m of (meta.attributeMetadata ?? []) as Any[]) {
      if (m.deprecated || m.valueType !== 'URL') continue
      const id = String(m.parent)
      links.push({ id, label: String(m.displayName ?? id), current: now.get(id) ?? '', value: r.data.text?.links?.find((x) => x.id === id)?.value ?? now.get(id) ?? '' })
    }
  }
  let value = String(ai?.description ?? '').trim()
  if (value.length > DESCRIPTION_AIM) {
    // Too long: ask for a shorter one, and if it still is, keep only whole sentences
    const again = await groqJson([admin, r], `This Google Business Profile description has ${value.length} characters, too many. Rewrite it in 75 to 90 words, at most 650 characters, 2 short paragraphs, whole sentences. Keep its facts and wording, drop the least important details, add nothing.\n\n${value.slice(0, 3000)}\n\nJSON: {"description":"…"}`, 1300)
    const short = String(again?.description ?? '').trim()
    value = wholeSentences(short.length >= 200 && short.length < value.length ? short : value, DESCRIPTION_AIM)
  }
  await put(admin, r, { text: { ...r.data.text, description: { current: p.description, value: value || p.description, use: !!value && !(r.data.old && p.description) /* old clients: the text on Google stays unless someone ticks the new one */ }, links } })
}

/** A description for every chosen service, and the yes/no attributes Google has for this business. Only prepared here:
 *  they go to Google with the other changes after the approval. again = write new texts (what Google has already stays). */
async function extras(admin: SupabaseClient, r: Row, again: boolean) {
  const p = profileOf(r)
  if (!p) throw new Stop('Connect Google first')
  const w = where(r)
  const old = r.data.text
  const chosen = chosenServices(r.data, p).slice(0, 60)
  const before = (label: string) => old?.services?.find((s) => norm(s.label) === norm(label))?.description ?? ''
  const need = chosen.filter((s) => !s.current && (again || !before(s.label))).map((s) => s.label)
  const kws = (r.data.keywords?.items ?? []).filter((k) => k.selected && !isNearMe(k.text)).map((k) => k.text)
  const place = [w.area, w.city].filter(Boolean).join(', ')
  // 20 at a time: long answers get cut off
  const parts = Array.from({ length: Math.ceil(need.length / 20) }, (_, i) => need.slice(i * 20, i * 20 + 20))
  const [texts, meta] = await Promise.all([
    Promise.all(
      parts.map((names) =>
        groqJson(
      [admin, r],
          [
            `Business: "${r.data.health?.realName || p.title}"${place ? ` in ${place}` : ''}. It is: ${approvedCats(r.data).map((c) => c.name).join(', ')}.`,
            `About: ${(old?.description?.use ? old.description.value : p.description).slice(0, 750) || 'nothing known'}`,
            kws.length ? `Target keywords, use one where it fits the service naturally: ${kws.slice(0, 20).join(', ')}` : '',
            `Write the Google Business Profile description of each of these services, and of no others. Copy each name exactly: ${JSON.stringify(names)}.`,
            'Each: 1–2 whole sentences, at most 240 characters, what the customer gets, the service named naturally. Only facts given above: no prices, ages, numbers, phone numbers, links, offers or made-up facts, no "near me", no "best".',
            'JSON: {"describe":[{"name":"","description":""}]}',
          ]
            .filter(Boolean)
            .join('\n'),
          3000,
        ),
      ),
    ),
    (async () => {
      const loc = await location(admin, r.business_id)
      const out: Any[] = []
      let page = ''
      for (let i = 0; loc && i < 5; i++) {
        const x = (await gbp(loc.token, `${INFO}/attributes?parent=${loc.name}&pageSize=200${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`)) as Any
        out.push(...((x.attributeMetadata ?? []) as Any[]))
        page = String(x.nextPageToken ?? '')
        if (!page) break
      }
      return out
    })().catch((e) => (console.error('attributes', String(e)), [] as Any[])),
  ])
  const written = new Map(texts.flatMap((t) => (t?.describe ?? []) as Any[]).map((x) => [norm(cut(x?.name, 140)), wholeSentences(String(x?.description ?? ''), 300)]))
  const services: ServiceText[] = chosen.map((s) => ({ label: s.label, description: (need.includes(s.label) ? written.get(norm(s.label)) : '') || before(s.label) || s.current }))
  const now = new Map((((r.data.live ?? r.original)?.attributes ?? []) as Any[]).map((a) => [String(a.name), a.values?.[0]]))
  const attributes = (meta as Any[])
    .filter((m) => !m.deprecated && m.valueType === 'BOOL')
    .map((m) => {
      const id = String(m.parent)
      const v = now.get(id)
      const current = typeof v === 'boolean' ? v : null
      return { id, label: String(m.displayName ?? id), group: String(m.groupDisplayName ?? ''), current, value: old?.attributes?.find((a) => a.id === id)?.value ?? current }
    })
  await put(admin, r, { text: { ...r.data.text, services, servicesDone: !again && !!old?.servicesDone && !need.length, attributes: attributes.length ? attributes : (old?.attributes ?? []) } })
}

/** What the client sees and approves. */
async function sheet(r: Row) {
  const p = profileOf(r)
  if (!p) throw new Stop('Connect Google first')
  const svc = new Map((r.data.services?.items ?? []).map((s) => [s.id, s.name]))
  const items = {
    business: p.title,
    keywords: (r.data.keywords?.items ?? []).filter((k) => k.selected).map((k) => ({ id: `kw:${k.text}`, text: k.text, service: svc.get(k.serviceId) ?? '' })),
    areas: (r.data.areas?.items ?? []).map((a) => ({ id: `area:${a.name}`, text: a.name, km: a.km })),
    changes: buildChanges(r.data, p),
  }
  return { ...items, hash: (await sha256Hex(JSON.stringify(items))).slice(0, 24) }
}
async function approve(admin: SupabaseClient, r: Row, L: OnbLogic, input: Any, how: Approval['how']) {
  // Old clients: only what goes to Google has to be complete
  for (const s of SCREENS.slice(0, 7).filter((x) => !r.data.old || x.id === 'connect' || x.id === 'categories')) {
    const m = missing(s.id, progress(r, false), L)
    if (m) throw new Stop(how === 'link' ? 'This page is not ready yet. Your account manager will send it again.' : `${s.label}: ${m}`)
  }
  if (r.approval) throw new Stop('This is already approved')
  const by = cut(input.name, 80)
  if (by.length < 2) throw new Stop('Type your name')
  const p = profileOf(r)!
  const s = await sheet(r)
  if (how === 'link' && input.hash !== s.hash) throw new Stop('Something changed since you opened this page. Reload it and check again.')
  const ids = approvalIds(r.data, p)
  const rejected = ((Array.isArray(input.rejected) ? input.rejected : []) as unknown[]).map(String).filter((x) => ids.includes(x))
  if ((!r.data.old || s.keywords.length) && !s.keywords.some((k) => !rejected.includes(k.id))) throw new Stop('Keep at least one keyword, or ask for other keywords')
  if ((!r.data.old || s.areas.length) && !s.areas.some((a) => !rejected.includes(a.id))) throw new Stop('Keep at least one area, or ask for other areas')
  if (r.data.old) {
    if (!s.changes.length) throw new Stop('There is nothing to change on Google')
    // Keywords and areas the client said no to stop being used now; the last round of changes makes room for this one
    if (rejected.some((x) => /^(kw|area):/.test(x))) {
      await put(admin, r, {
        keywords: { ...r.data.keywords!, items: (r.data.keywords?.items ?? []).map((k) => (rejected.includes(`kw:${k.text}`) ? { ...k, selected: false } : k)) },
        areas: { ...r.data.areas!, items: (r.data.areas?.items ?? []).filter((a) => !rejected.includes(`area:${a.name}`)) },
      })
      await apply(admin, r, { keywords: true })
    }
    await admin.from('onboarding_changes').delete().eq('business_id', r.business_id)
  }
  await write(admin, r, { approval: { by, at: new Date().toISOString(), how, approved: ids.filter((x) => !rejected.includes(x)), rejected }, approved_items: s })
}

/* ---------------- screen 9 ---------------- */

/** Open now, India time? No hours = unknown = yes. */
function openNow(p: ProfileCopy) {
  if (!p.hours.length) return true
  const d = new Date(Date.now() + 5.5 * 3_600_000)
  const day = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'][d.getUTCDay()]
  const t = d.toISOString().slice(11, 16)
  return p.hours.some((h) => h.day === day && h.open <= t && t < h.close)
}
const approvedKeywords = (r: Row) => (r.data.keywords?.items ?? []).filter((k) => k.selected && !r.approval?.rejected.includes(`kw:${k.text}`))

async function heatmap(admin: SupabaseClient, r: Row, L: OnbLogic, keyword: string, force: boolean) {
  const p = profileOf(r)
  if (!r.approval || !p) throw new Stop('The client has not approved yet')
  if (!approvedKeywords(r).some((k) => k.text === keyword)) throw new Stop('This keyword is not approved')
  if (r.heatmap?.[keyword]) return // the first heatmap is never replaced
  if ((await loadChanges(admin, r.business_id)).some((c) => c.sent_at)) throw new Stop('Changes were already sent to Google')
  if (!force && !openNow(p)) return { closed: true }
  const w = where(r)
  if (!w.placeId || w.lat == null || w.lng == null) throw new Stop('The business has no Google Maps position yet')
  const a = r.data.areas?.audit
  const km = a?.areaKm ?? 6
  const g = Number(L.grid)
  const h = await rankKeywordSquare(keyword, w.placeId, a?.lat ?? w.lat, a?.lng ?? w.lng, km / (g - 1), g)
  const { ids, nearby, impressions: _m, ...keep } = h
  await write(admin, r, { heatmap: { ...(r.heatmap ?? {}), [keyword]: { ...keep, lat: a?.lat ?? w.lat, lng: a?.lng ?? w.lng, top: nearby.slice(0, 5).map((n) => ({ name: n.name, rank: n.rank, rating: n.rating, reviews: n.reviews })), at: new Date().toISOString() } } })
  // Who was seen at each dot (already in hand, no extra Google calls): names are looked up when a dot is clicked
  const { error } = await admin.from('onboarding_dots').upsert(ids.map((list, i) => ({ business_id: r.business_id, keyword, point_idx: i, ids: list ?? [], results: null })), { onConflict: 'business_id,keyword,point_idx' })
  if (error) console.error('onboarding dots', error.message)
}

async function dot(admin: SupabaseClient, r: Row, keyword: string, i: number) {
  const h = r.heatmap?.[keyword]
  if (!h || !Number.isInteger(i) || i < 0 || i >= h.size * h.size) throw new Stop('Dot not found')
  const placeId = where(r).placeId
  if (!placeId) throw new Stop('The business has no Google Maps position yet')
  const { data: saved, error } = await admin.from('onboarding_dots').select('ids, results').eq('business_id', r.business_id).eq('keyword', keyword).eq('point_idx', i).maybeSingle()
  // Without the table every click would be paid for again
  if (error) throw new Stop('Run the SQL 20261227000002 first')
  if (saved?.results) return saved.results
  const ids = (saved?.ids ?? null) as string[] | null
  const results = { ...(await rankAtDot({ ...(h as { lat: number; lng: number; size: number; stepKm: number; radiusM?: number }), keyword }, i, ids, placeId)), ...(ids ? {} : { today: new Date().toISOString() }) }
  await admin.from('onboarding_dots').upsert({ business_id: r.business_id, keyword, point_idx: i, ids, results }, { onConflict: 'business_id,keyword,point_idx' })
  return results
}

async function sendChanges(admin: SupabaseClient, r: Row) {
  const p = profileOf(r)
  if (!r.approval || !p) throw new Stop('The client has not approved yet')
  // The first heatmap must be saved before any change, or later rises and drops can't be measured
  if (!r.data.old && approvedKeywords(r).some((k) => !r.heatmap?.[k.text])) throw new Stop('Run the first heatmap for every keyword first')
  await startChanges(admin, r.business_id, r.data, p, r.approval)
  await runChanges(admin, r.business_id)
}

async function finish(admin: SupabaseClient, r: Row, L: OnbLogic) {
  if (r.data.old) throw new Stop('This client is onboarded already')
  const v = await view(admin, r, L)
  const m = missing('launch', progress(r, v.sent), L)
  if (m) throw new Stop(m)
  if (r.finished_at) return
  const id = r.business_id
  const no = new Set(r.approval!.rejected)
  const kws = approvedKeywords(r)
  const areas = (r.data.areas?.items ?? []).filter((a) => !no.has(`area:${a.name}`)).map((a) => a.name)
  const w = where(r)

  const tasks = await addRows(admin, r, r.data.map?.groups ?? [], kws, areas)

  // Setup tasks from the health check
  const h = { ...(r.data.health ?? {}), ...(no.has('hours') ? { newHours: null } : {}) }
  for (const i of healthItems(profileOf(r)!, h, L)) {
    const d = h.decisions?.[i.key]
    if (i.key === 'reviews' && i.colour === 'red') tasks.push({ key: 'reviews', title: `Reach ${L.minReviews} reviews`, detail: `First growth task: ${i.value} now.`, link: '/contacts', days: 30 })
    if (i.key === 'name' || i.key === 'reviews' || (i.key === 'website' && d?.decision === 'fix' && h.newWebsite)) continue // sent to Google at launch
    if (i.key === 'hours' && h.newHours && i.colour !== 'red') continue
    if (i.key === 'website' && i.colour !== 'red') continue // it opens by now
    if (d?.decision === 'fix') tasks.push({ key: `fix:${i.key}`, title: `Fix: ${i.label.toLowerCase()}`, detail: `${i.fix}${d.note ? ` Note: ${d.note}` : ''}`, days: 2 })
    if (d?.decision === 'confirm') tasks.push({ key: `ask:${i.key}`, title: `Client will confirm: ${i.label.toLowerCase()}`, detail: `${i.note}${d.note ? ` Note: ${d.note}` : ''}`, days: 2 })
  }
  const name = h.decisions?.name
  if (name?.decision === 'refused') tasks.push({ key: 'name:refused', title: 'Business name: the client refused the change', detail: `Kept “${profileOf(r)!.title}”. Decided by ${name.by ?? 'the manager'} on ${String(name.at ?? '').slice(0, 10)}.${name.note ? ` Note: ${name.note}` : ''}` })
  if (name?.decision === 'confirm') tasks.push({ key: 'ask:name', title: 'Client will confirm: business name', detail: `Ask for a photo of the signboard.${name.note ? ` Note: ${name.note}` : ''}`, days: 2 })
  if (v.changes.some((c) => c.field === 'name')) tasks.push({ key: 'rescan', title: 'Run the ranking audit again after the name change', detail: 'Two weeks after the new name went live, to see what moved.', link: '/audit', days: 16 })
  await addTasks(admin, id, tasks)

  const { data: b } = await admin.from('businesses').select('profile_settings').eq('id', id).maybeSingle()
  const cur = ((b?.profile_settings as Any) ?? {}) as Any
  const lock = new Date(Date.now() + L.lockDays * 86_400_000).toISOString()
  const { error } = await admin
    .from('businesses')
    .update({
      profile_settings: {
        ...cur,
        setupScreen: undefined,
        keywords: kws.filter((k) => !isNearMe(k.text)).map((k) => k.text),
        trackKeywords: kws.filter((k) => isNearMe(k.text)).map((k) => k.text),
        cities: r.data.keywords?.cityName ? [...new Set([w.city, ...((cur.cities ?? []) as string[])])] : cur.cities?.length ? cur.cities : w.city ? [w.city] : [],
        ...(r.data.areas?.audit ? { area: r.data.areas.audit } : {}),
        keywordsLockedUntil: L.lockDays > 0 ? lock : null,
        setupPending: false,
      },
    })
    .eq('id', id)
  if (error) throw new Error(error.message)
  await write(admin, r, { finished_at: new Date().toISOString(), screen: 8 })
}

/* ---------------- handler ---------------- */

const SECTIONS = ['connect', 'health', 'categories', 'services', 'keywords', 'areas', 'map', 'text'] as const
/** Who decided, and when: added to every decision that is new or changed. */
function stamp(section: string, next: Any, prev: Any, by: string) {
  const at = new Date().toISOString()
  if (section === 'health')
    for (const [k, d] of Object.entries((next.decisions ?? {}) as Record<string, Any>)) {
      const old = prev?.decisions?.[k]
      if (old?.decision !== d.decision || old?.note !== d.note) Object.assign(d, { by, at })
    }
  if (section === 'categories')
    for (const c of (next.items ?? []) as Any[]) {
      const old = ((prev?.items ?? []) as Any[]).find((x) => norm(x.name) === norm(c.name))
      if (old?.decision !== c.decision) Object.assign(c, { by, at })
    }
  return next
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const input = (await req.json().catch(() => ({}))) as Any
  const action = String(input.action ?? '')
  try {
    // ---- The client's approval page (no login) ----
    if (action === 'approval_view' || action === 'approval_submit') {
      const token = String(input.token ?? '')
      if (!/^[a-f0-9]{48}$/.test(token)) return json({ error: 'This link is not valid' }, 404)
      const { data } = await admin.from('onboardings').select(COLS).eq('share_token', token).maybeSingle()
      const r = data as Row | null
      if (!r) return json({ error: 'This link is not valid any more. Ask your account manager for a new one.' }, 404)
      if (action === 'approval_submit') await approve(admin, r, (await loadLogic(admin, r.business_id)).onboarding, input, 'link')
      const { data: b } = await admin.from('businesses').select('post_settings').eq('id', r.business_id).maybeSingle()
      const s = r.approved_items ?? (await sheet(r))
      return json({ ...s, logo: String((b?.post_settings as Any)?.logoUrl ?? ''), approval: r.approval ? { by: r.approval.by, at: r.approval.at, rejected: r.approval.rejected } : null })
    }

    const user = await getUser(req, admin)
    if (!user) return json({ error: 'Sign in again' }, 401)
    const businessId = String(input.businessId ?? '')
    if (!businessId || !(await isMember(admin, user.id, businessId)) || !(await canOnboard(admin, user.id))) return json({ error: 'Not allowed' }, 403)
    const L = (await loadLogic(admin, businessId)).onboarding as OnbLogic
    const by = cut(user.user_metadata?.full_name || user.user_metadata?.name || user.email, 80)

    if (action === 'unlock') {
      if (!(await isAgency(admin, user.id))) return json({ error: 'Only the agency can unlock keywords early' }, 403)
      const { data: b } = await admin.from('businesses').select('profile_settings').eq('id', businessId).maybeSingle()
      await admin.from('businesses').update({ profile_settings: { ...((b?.profile_settings as Any) ?? {}), keywordsLockedUntil: null } }).eq('id', businessId)
      return json({ ok: true })
    }

    let r = await load(admin, businessId)
    if (!r) {
      const { data: b } = await admin.from('businesses').select('profile_settings, created_at').eq('id', businessId).maybeSingle()
      const place = await readPlace(admin, businessId).catch(() => null)
      const settings = ((b?.profile_settings as Any) ?? {}) as Any
      // Onboarded before this flow: filled with what is known. finished_at is set from the start, so nothing of theirs stops
      const old = settings.setupPending !== true
      const since = String(b?.created_at ?? new Date().toISOString())
      const row: Any = old
        ? { business_id: businessId, screen: 0, started_at: since, finished_at: since, data: { old: true, place, ...seedOld(settings, await mapRows(admin, businessId), place?.city ?? '') } }
        : { business_id: businessId, manager_id: user.id, manager_name: by, data: { place } }
      const { error } = await admin.from('onboardings').upsert(row, { onConflict: 'business_id', ignoreDuplicates: true })
      if (error) throw new Error(error.message)
      r = (await load(admin, businessId))!
    }
    const done = async (extra: Any = {}) => json({ ...(await view(admin, r!, L)), ...extra })
    if (action === 'get') {
      // Google was connected before onboarding opened (invite link): the copy is taken right away
      if (r.data.old) await refresh(admin, r).catch((e) => e instanceof GoogleDisconnected || console.error('onboarding refresh', String(e)))
      else if (!r.original && !r.data.connect?.noAccess) await connect(admin, r).catch((e) => e instanceof Stop || console.error('onboarding connect', String(e)))
      return done()
    }
    if (action === 'screen' && r.data.old) return done()
    if (action === 'screen') {
      const n = Math.max(0, Math.min(8, Math.round(Number(input.screen) || 0)))
      await write(admin, r, { screen: n })
      // Shown on the Businesses list, so an unfinished onboarding is easy to spot
      const { data: b } = await admin.from('businesses').select('profile_settings').eq('id', businessId).maybeSingle()
      await admin.from('businesses').update({ profile_settings: { ...((b?.profile_settings as Any) ?? {}), setupScreen: n + 1 } }).eq('id', businessId)
      return done()
    }
    if (action === 'status') {
      await runChanges(admin, businessId)
      return done()
    }
    if (action === 'category_find') {
      const loc = await location(admin, businessId)
      if (!loc) return json({ list: [] })
      const q = cut(input.q, 60)
      const region = String(r.original?.storefrontAddress?.regionCode ?? 'IN')
      const list = await findCategories(loc.token, region, q)
      // Nothing starts with the whole text: try its words
      const more = list.length ? [] : (await Promise.all(starts([q]).slice(1, 5).map((x) => findCategories(loc.token, region, x)))).flat()
      return json({ list: [...new Map([...list, ...more].map((c) => [c.id, c])).values()].slice(0, 30) })
    }
    if (action === 'area_find') return json(await areaFind(r, L, cut(input.name, 80)))
    if (action === 'heatmap') return done((await heatmap(admin, r, L, String(input.keyword ?? ''), input.force === true)) ?? {})
    if (action === 'dot') return json(await dot(admin, r, String(input.keyword ?? ''), Number(input.i)))
    if (action === 'send') {
      await sendChanges(admin, r)
      return done()
    }
    if (action === 'finish') {
      await finish(admin, r, L)
      return done()
    }
    if (action === 'reopen') {
      if ((await loadChanges(admin, businessId)).some((c) => c.sent_at) || (r.finished_at && !r.data.old)) throw new Stop('Changes were already sent to Google')
      await admin.from('onboarding_changes').delete().eq('business_id', businessId)
      // A new link: the old one showed what is being changed now
      await write(admin, r, { approval: null, approved_items: null, share_token: null })
      return done()
    }

    // ---- Everything below edits a screen: closed once the client has approved ----
    const over = !!r.finished_at && !r.data.old
    if (over || r.approval) throw new Stop(over ? 'Onboarding is finished' : 'The client has approved. Reopen it to change something.')
    switch (action) {
      case 'save': {
        const section = SECTIONS.find((s) => s === input.section)
        if (!section || typeof input.value !== 'object' || !input.value || JSON.stringify(input.value).length > 900_000) return json({ error: 'Nothing to save' }, 400)
        const prev = r.data
        const part: Partial<Row['data']> = { [section]: stamp(section, input.value, prev[section] ?? {}, by) }
        if (section === 'categories') {
          // A removed category takes its suggested services with it; the services and keywords need another look
          const names = (d: OnbData) => approvedCats(d).map((c) => norm(c.name)).join('|')
          const next = { ...prev, ...part }
          if (names(prev) !== names(next) && prev.services?.built) part.services = { ...prev.services, items: pruneServices(prev.services.items, next.categories?.items ?? []), stale: true }
          if (names(prev) !== names(next) && prev.keywords?.built && !prev.old) part.keywords = { ...prev.keywords, stale: true }
        }
        if (section === 'services' && prev.keywords?.built && prev.old) part.keywords = { ...prev.keywords, items: scoreKeywords(regroup(prev.keywords.items, { ...prev, ...part }, await mapRows(admin, businessId)), part.services!.items, L) }
        else if (section === 'services' && prev.keywords?.built) {
          const sig = (d: OnbData) => cores(d).map((s) => s.id).sort().join()
          const next = { ...prev, ...part }
          part.keywords = { ...prev.keywords, stale: prev.keywords.stale || sig(prev) !== sig(next), items: scoreKeywords(prev.keywords.items.filter((k) => cores(next).some((s) => s.id === k.serviceId)), next.services?.items ?? [], L) }
        }
        const kept = r.data
        r.data = { ...prev, ...part }
        try {
          if (prev.old && (section === 'keywords' || section === 'areas')) await apply(admin, r, { keywords: section === 'keywords', area: section === 'areas' })
        } catch (e) {
          r.data = kept
          throw e
        }
        await write(admin, r, { data: { ...prev, ...part } })
        if (section === 'connect' && input.value.noAccess && !r.original) await addTasks(admin, businessId, [{ key: 'connect', title: 'Get Google access from the client', detail: 'Onboarding can’t be approved or launched until Google is connected.', link: '/setup' }])
        break
      }
      case 'connect':
        await connect(admin, r)
        break
      case 'health':
        await health(admin, r)
        break
      case 'website':
        await website(admin, r)
        break
      case 'categories':
        await categories(admin, r, L)
        break
      case 'services':
        await services(admin, r)
        if (r.data.old && r.data.keywords) await put(admin, r, { keywords: { ...r.data.keywords, items: regroup(r.data.keywords.items, r.data, await mapRows(admin, businessId)) } })
        break
      case 'keywords':
        await keywords(admin, r, L, typeof input.city === 'string' ? input.city : undefined)
        break
      case 'rank':
        await rank(admin, r, L, String(input.serviceId ?? ''))
        break
      case 'keyword_add':
        await keywordAdd(admin, r, L, input)
        if (r.data.old) await apply(admin, r, { keywords: true })
        break
      case 'map':
        await contentMap(admin, r)
        break
      case 'map_add': {
        if (!r.data.old) return json({ error: 'Unknown action' }, 400)
        const left = mapLeft(r.data, await mapRows(admin, businessId))
        const areas = (r.data.areas?.items ?? []).map((a) => a.name)
        await addTasks(admin, businessId, await addRows(admin, r, buildGroups(r.data).filter((g) => left.includes(g.service)), approvedKeywords(r), areas))
        break
      }
      case 'extras':
        await extras(admin, r, input.again === true)
        break
      case 'text':
        await text(admin, r)
        break
      case 'approval_link': {
        for (const s of SCREENS.slice(0, 7).filter((x) => !r!.data.old || x.id === 'connect' || x.id === 'categories')) {
          const m = missing(s.id, progress(r, false), L)
          if (m) throw new Stop(`${s.label}: ${m}`)
        }
        if (!profileOf(r)) throw new Stop('Connect Google first')
        if (!r.share_token) await write(admin, r, { share_token: [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('') })
        break
      }
      case 'approve':
        await approve(admin, r, L, input, 'call')
        break
      default:
        return json({ error: 'Unknown action' }, 400)
    }
    return done()
  } catch (e) {
    if (e instanceof Stop || e instanceof GoogleDisconnected) return json({ error: e.message }, 400)
    console.error('onboarding', action, String(e))
    return json({ error: e instanceof Error ? e.message : 'Something went wrong' }, 500)
  }
})
