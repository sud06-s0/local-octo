// supabase/functions/_shared/onboardingRules.ts
// Onboarding (9 screens): every rule that decides a colour, a score, a limit or whether the next screen opens.
// Plain TypeScript (no Deno or browser imports) so the onboarding function and the app (/setup) use this one file.
// The numbers (limits, days, points) come from Rules & Logic → Onboarding.

export const SCREENS = [
  { id: 'connect', label: 'Connect' },
  { id: 'health', label: 'Health check' },
  { id: 'categories', label: 'Categories' },
  { id: 'services', label: 'Services' },
  { id: 'keywords', label: 'Keywords' },
  { id: 'areas', label: 'Areas' },
  { id: 'map', label: 'Content map' },
  { id: 'approval', label: 'Approval' },
  { id: 'launch', label: 'Launch' },
] as const
export type ScreenKey = (typeof SCREENS)[number]['id']

export interface OnbLogic {
  minKeywords: number
  maxKeywords: number
  capMany: number // 3+ Core services: keywords per service
  capManyTop: number // … for the most valuable one
  capTwo: number // 2 Core services
  capOne: number // 1 Core service
  winRank: number // chance 3 points: rank 1 to this
  midRank: number // chance 2 points: up to this
  minReviews: number
  reviewDays: number
  suggestCats: number
  minAreas: number
  maxAreas: number
  lockDays: number
  grid: number
}
export const DEFAULT_ONB: OnbLogic = {
  minKeywords: 5,
  maxKeywords: 8,
  capMany: 2,
  capManyTop: 3,
  capTwo: 4,
  capOne: 5,
  winRank: 10,
  midRank: 20,
  minReviews: 10,
  reviewDays: 14,
  suggestCats: 12,
  minAreas: 3,
  maxAreas: 15,
  lockDays: 90,
  grid: 5,
}

/* ---------------- what each screen stores (onboardings.data) ---------------- */

export type Colour = 'green' | 'amber' | 'red'
export type HealthKey = 'name' | 'hours' | 'pin' | 'website' | 'reviews'
export interface HealthItem {
  key: HealthKey
  label: string
  value: string
  colour: Colour
  note: string // why it has this colour
  fix: string // one suggested fix
}
export interface HealthDecision {
  decision: 'fix' | 'confirm' | 'refused' | ''
  note: string
  by?: string
  at?: string
}
export interface ServiceHour {
  service: string
  close: string // HH:MM
}
export interface HealthData {
  signboard?: 'same' | 'shorter' | '' // what the signboard shows
  realName?: string
  signboardPhoto?: string
  hoursOk?: boolean
  newHours?: Hour[] | null // changed on the call; goes to Google after approval
  serviceHours?: ServiceHour[] // found on the website / profile, or typed in
  pin?: 'right' | 'wrong' | ''
  website?: { url: string; match: PageMatch; detail: string; home: boolean } | null
  newWebsite?: string
  reviewCount?: number
  lastReviewAt?: string | null
  decisions?: Partial<Record<HealthKey, HealthDecision>>
}
export interface CatItem {
  id: string // categories/gcid:… ('' when added by hand without Google access)
  name: string
  main: boolean // main category on Google now
  current: boolean
  suggested: boolean
  suggestMain?: boolean
  reason: string
  usedBy: number // of the top competitors
  of: number
  googleServices: number // services Google offers for it
  onProfile: number // services on the profile under it
  decision: 'keep' | 'add' | 'remove' | 'main' | ''
  by?: string
  at?: string
}
export interface SvcItem {
  id: string
  name: string
  category: string // category name it sits under
  categoryId: string
  serviceTypeId?: string | null
  source: 'profile' | 'google' | 'website' | 'custom'
  on: boolean // the client really offers it
  label: 'core' | 'duplicate' | 'feature' | ''
  parent?: string // duplicate: id of the Core service
  value?: 1 | 2 | 3 | 0
  mergeWith?: string // suggestion: id of the service it looks the same as
}
export interface Rival {
  name: string
  pos: number
  category: string
  others: string[]
  rating: number | null
  reviews: number | null
  hours: string
}
export interface KwItem {
  text: string
  serviceId: string
  volume: number | null
  low?: boolean // Google only says "below N"
  found?: number | null // times a month the profile showed for it
  rank: number | null
  ranked: boolean // Maps check done
  failed?: boolean // Maps check failed: score incomplete
  wrongKind?: boolean // the top results are a different kind of business
  otherCat?: string // most top results use a category that isn't approved
  same?: boolean // same volume as another keyword of the service
  sV: number
  sD: number
  sC: number
  total: number
  selected: boolean
  auto?: boolean // chosen by the system
  own?: boolean // the client's own words
  moved?: boolean // put under this service by hand: it stays there
  reason?: string // set for the client's own words (nobody is asked for a reason)
  rivals?: Rival[]
}
export interface AreaItem {
  name: string
  km: number | null
}
export interface MapGroup {
  serviceId: string
  service: string
  keywords: string[]
  category: string
  services: string[]
  areas: string[]
  priority: 'high' | 'normal'
}
export interface TextData {
  description?: { current: string; value: string; use: boolean }
  links?: { id: string; label: string; current: string; value: string }[]
  services?: ServiceText[] // descriptions of the chosen services (see chosenServices)
  servicesDone?: boolean
  attributes?: { id: string; label: string; group: string; current: boolean | null; value: boolean | null }[]
  attributesDone?: boolean
}
export interface ServiceText {
  label: string
  description: string
}
export interface OnbData {
  old?: boolean // a client from before this onboarding: filled with what is known, all screens open (see onboardingOld.ts)
  foundAreas?: AreaItem[] // … areas that are in its Content Map already, offered on the Areas screen
  connect?: { ok?: boolean; noAccess?: boolean }
  health?: HealthData
  categories?: { sentence?: string; items: CatItem[]; built?: boolean; incomplete?: boolean; why?: string }
  services?: { items: SvcItem[]; built?: boolean; stale?: boolean }
  keywords?: { cityName?: string /* typed by hand; empty = the city on the Google profile */; city?: string; items: KwItem[]; built?: boolean; stale?: boolean; volumeError?: string }
  areas?: { items: AreaItem[]; audit?: { lat: number; lng: number; areaKm: number; unit: 'km' | 'mi'; shape: 'circle' | 'square' } }
  map?: { groups: MapGroup[]; built?: boolean }
  text?: TextData
}
/** Google's limit for the description; the AI's text stays a little under it */
export const DESCRIPTION_MAX = 750
export const DESCRIPTION_AIM = 735
/** Shortens a text to whole sentences ("J. P. Nagar" isn't the end of one). '' when not even the first fits. */
export function wholeSentences(text: string, max: number): string {
  const t = text.trim()
  if (t.length <= max) return t
  let out = ''
  for (const m of t.matchAll(/(?:[a-z0-9)’”"]|[A-Z]{2})[.!?](?=\s|$)/g)) {
    const end = m.index + m[0].length
    if (end > max) break
    out = t.slice(0, end)
  }
  return out
}
/** Chopped at the limit in the middle of a sentence */
export const isChopped = (text: string) => text.trim().length >= DESCRIPTION_MAX - 2 && !/[.!?)”"]$/.test(text.trim())
/** One opening time. close 24:00 = midnight; a close before the open is the next morning. */
export interface Hour {
  day: string // MONDAY …
  open: string // HH:MM
  close: string
}
/** The parts of the untouched Google copy the rules need. */
export interface ProfileCopy {
  title: string
  categories: { id: string; name: string }[] // main first
  services: { label: string; serviceTypeId: string | null; categoryId: string; description?: string }[]
  website: string
  description: string
  address: string
  locality: string // city
  area: string // neighbourhood
  pin: string // postal code
  phone: string
  hours: Hour[]
  hasHolidayHours: boolean
  lat: number | null
  lng: number | null
}
export interface Change {
  id: string
  group: 'name' | 'hours' | 'categories' | 'services' | 'description' | 'attributes' | 'links' | 'website'
  label: string
  before: string
  after: string
}
export interface Approval {
  by: string
  at: string
  how: 'link' | 'call'
  approved: string[]
  rejected: string[]
}

/* ---------------- small helpers ---------------- */

/** The same Google category is written differently in places: “Pre-school” on a profile, “Preschool” on Maps. */
export const catKey = (s: string) => norm(s).replace(/ /g, '')
export const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
const ALIASES: Record<string, string> = { bangalore: 'bengaluru', bombay: 'mumbai', calcutta: 'kolkata', madras: 'chennai', gurgaon: 'gurugram', mysore: 'mysuru', trivandrum: 'thiruvananthapuram', cochin: 'kochi', baroda: 'vadodara', poona: 'pune' }
export const cityKey = (s: string) => ALIASES[norm(s)] ?? norm(s)
/** The city and its other name ("bengaluru" → bengaluru, bangalore) */
export const cityNames = (city: string) => {
  const c = cityKey(city)
  return c ? [c, ...Object.entries(ALIASES).filter(([, v]) => v === c).map(([k]) => k)] : []
}
const mins = (t: string) => {
  const [h, m] = t.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}
export const clock = (t: string) => {
  const v = mins(t)
  const h = Math.floor(v / 60) % 24
  const m = v % 60
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`
}
export const isNearMe = (k: string) => /\bnear (me|by)\b|\bnearby\b/i.test(k)

/* ---------------- screen 2: health check ---------------- */

export const WEEK = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY']
const byDay = (list: Hour[], day: string) => list.filter((x) => x.day === day).sort((a, b) => mins(a.open) - mins(b.open))
export const dayHours = (list: Hour[], day: string) =>
  byDay(list, day)
    .map((x) => (x.open === '00:00' && x.close === '24:00' ? 'Open 24 hours' : `${x.open}–${x.close}`))
    .join(', ') || 'Closed'
export const dayName = (day: string) => day[0] + day.slice(1).toLowerCase()
export const hoursText = (list: Hour[]) => (list.length ? WEEK.map((d) => `${dayName(d)}: ${dayHours(list, d)}`).join('\n') : 'No hours')
export const sameHours = (a: Hour[], b: Hour[]) => hoursText(a) === hoursText(b)
/** What is wrong with typed hours ('' = fine) */
export function hoursProblem(list: Hour[]): string {
  if (!list.length) return 'Open at least one day'
  for (const day of WEEK) {
    const mine = byDay(list, day)
    for (const [i, x] of mine.entries()) {
      if (!/^\d\d:\d\d$/.test(x.open) || !/^\d\d:\d\d$/.test(x.close)) return `${dayName(day)}: fill in both times`
      if (x.open === x.close) return `${dayName(day)}: opening and closing time are the same`
      const next = mine[i + 1]
      if (next && (mins(x.close) < mins(x.open) || mins(next.open) < mins(x.close))) return `${dayName(day)}: the times overlap`
    }
  }
  return ''
}

/** What in the name isn't part of a real-world name. The name is only flagged, never changed by itself. */
export function nameFlags(name: string, keywords: string[] = []): string[] {
  const out: string[] = []
  if (name.includes('|')) out.push('a “|” symbol')
  const promo = name.match(/\b(best|top|no\.?\s?1|number one|leading|cheapest|#1)\b/i)
  if (promo) out.push(`the word “${promo[0]}”`)
  if (/(?:\+?\d[\s-]?){8,}/.test(name)) out.push('a phone number')
  if (/https?:|www\.|\.(com|in|org|net|co)\b/i.test(name)) out.push('a web address')
  const n = ` ${norm(name)} `
  const kw = keywords.map(norm).find((k) => k && k.split(' ').length > 1 && n.includes(` ${k} `))
  if (kw) out.push(`the keyword “${kw}”`)
  return out
}

/** The part before the first "|" — a starting point for the real name, to be checked against the signboard. */
export const suggestName = (name: string) => name.split('|')[0].replace(/[\s,–-]+$/, '').trim() || name

const T = String.raw`(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?)`
/** "Day care until 6 PM", "Daycare: 8:30 am to 6:30 pm" → the service and when it closes. */
export function serviceHoursIn(text: string, services: string[]): ServiceHour[] {
  const out: ServiceHour[] = []
  const flat = text.replace(/\s+/g, ' ')
  const names = [...new Set([...services, 'day care', 'daycare', 'extended care', 'after school', 'evening batch'])].filter((s) => s.trim().length >= 4)
  for (const s of names) {
    const esc = s.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s-]+/g, '[\\s-]*')
    // Up to 60 characters after the service, without passing a full stop
    const m = flat.match(new RegExp(String.raw`\b${esc}\b[^.|]{0,60}?\b(?:until|till|to|upto|up to|–|-|closes at)\s*${T}`, 'i'))
    if (!m) continue
    let h = Number(m[1]) % 12
    if (/^p/i.test(m[3])) h += 12
    const close = `${String(h).padStart(2, '0')}:${m[2] ?? '00'}`
    const key = norm(s).replace(/ /g, '')
    if (!out.some((x) => norm(x.service).replace(/ /g, '') === key)) out.push({ service: s.trim(), close })
  }
  return out
}

export type PageMatch = 'match' | 'other' | 'unsure' | 'broken' | 'slow' | 'blocked'
/** Is this website page about this branch? The address on it must match the Google profile. */
export function pageMatch(url: string, html: string, p: Pick<ProfileCopy, 'area' | 'pin' | 'phone' | 'locality'>): { match: PageMatch; detail: string } {
  const strip = (s: string) => s.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ')
  const body = strip(html)
  const text = ` ${norm(body)} `
  let slug = ''
  try {
    slug = decodeURIComponent(new URL(url).pathname)
  } catch {
    slug = url
  }
  const heads = [html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '', ...[...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => m[1])].map(strip).join(' ')
  const strong = ` ${norm(`${slug} ${heads}`)} `
  const area = norm(p.area)
  const inStrong = !!area && strong.includes(` ${area} `)
  // Names of other branches: the words just before another pin code, or the "in X" of the title / address
  const others = new Set<string>()
  for (const m of body.matchAll(/([A-Za-z][A-Za-z ]{3,40}),?\s+[A-Za-z ,.-]{0,60}?\b(\d{3}\s?\d{3})\b/g)) {
    const pin = m[2].replace(/\s/g, '')
    if (pin === p.pin.replace(/\s/g, '')) continue
    for (const part of m[0].split(',')) {
      const w = norm(part.replace(/\d/g, ''))
      if (w.length >= 5 && w !== area && !cityNames(p.locality).includes(w)) others.add(w)
    }
  }
  const other = [...others].find((w) => strong.includes(` ${w} `))
  if (other && !inStrong) return { match: 'other', detail: `This page is about ${other.replace(/\b\w/g, (c) => c.toUpperCase())}, not ${p.area || 'this branch'}` }
  if (inStrong) return { match: 'match', detail: `The page names ${p.area}` }
  const digits = (s: string) => s.replace(/\D/g, '').slice(-10)
  const hasPin = !!p.pin && body.replace(/\s/g, '').includes(p.pin.replace(/\s/g, ''))
  const hasPhone = digits(p.phone).length === 10 && body.replace(/[\s()-]/g, '').includes(digits(p.phone))
  const hasArea = !!area && text.includes(` ${area} `)
  if (hasPin || hasPhone || hasArea) return { match: 'match', detail: `The page shows this branch’s ${hasPin ? 'pin code' : hasPhone ? 'phone number' : 'area'}` }
  if (/\b\d{3}\s?\d{3}\b/.test(body) && /\b(address|road|street|cross|nagar|layout)\b/i.test(body)) return { match: 'other', detail: 'The address on this page does not match the Google profile' }
  return { match: 'unsure', detail: 'No address on the page to compare with the Google profile' }
}

export function healthItems(p: ProfileCopy, h: HealthData, L: OnbLogic, now = Date.now()): HealthItem[] {
  const out: HealthItem[] = []
  // Business name
  const flags = nameFlags(p.title)
  const name = (colour: Colour, note: string, fix: string) => out.push({ key: 'name', label: 'Business name', value: p.title, colour, note, fix })
  if (h.signboard === 'same') name('green', 'Matches the signboard.', h.signboardPhoto ? 'Keep it.' : 'Keep it and save a photo of the signboard.')
  else if (h.signboard === 'shorter') name('red', `The signboard shows a shorter name${h.realName ? `: “${h.realName}”` : ''}.`, 'Use the real name and get the client’s written approval.')
  else if (flags.length) name('red', `The name has ${flags.join(', ')}. Extra words can lead to suspension.`, 'Ask for a photo of the signboard and use the name on it.')
  else name('amber', 'Not confirmed yet.', 'Ask what exactly is written on the signboard.')

  // Opening hours
  const week = h.newHours ?? p.hours
  // Open past midnight counts as the latest
  const closes = week.map((x) => (mins(x.close) < mins(x.open) ? '24:00' : x.close))
  const latest = closes.sort((a, b) => mins(b) - mins(a))[0] ?? ''
  const clash = latest ? (h.serviceHours ?? []).find((s) => s.close && mins(s.close) > mins(latest)) : undefined
  const closesAt = week.length ? `Closes at ${clock(latest)}, ${new Set(week.map((x) => x.day)).size} days a week` : 'No hours on Google'
  const hours = (colour: Colour, note: string, fix: string) => out.push({ key: 'hours', label: 'Opening hours', value: closesAt, colour, note, fix })
  if (!week.length) hours('red', 'Opening hours are missing.', 'Add the real opening hours.')
  else if (clash) hours('red', `${h.newHours ? 'The new hours close' : 'Google says it closes'} at ${clock(latest)}, but ${clash.service} runs until ${clock(clash.close)}.`, `Set the closing time to ${clock(clash.close)}, or add separate hours for ${clash.service}.`)
  else if (!h.hoursOk) hours('amber', 'The client has not confirmed them.', 'Read the hours out and ask the client to confirm.')
  else if (!p.hasHolidayHours) hours('amber', 'Confirmed, but there are no holiday hours.', 'Add hours for the next holidays.')
  else hours('green', 'Confirmed by the client.', '')

  // Map pin
  const pin = (colour: Colour, note: string, fix: string) => out.push({ key: 'pin', label: 'Map pin', value: p.address || 'No address', colour, note, fix })
  if (h.pin === 'right') pin('green', 'Confirmed by you.', '')
  else if (h.pin === 'wrong') pin('red', 'The pin is in the wrong place.', 'Move the pin to the entrance of the business.')
  else pin('amber', 'Not checked.', 'Open the map and check the pin is on the entrance.')

  // Website link
  const w = h.website
  const web = (colour: Colour, note: string, fix: string) => out.push({ key: 'website', label: 'Website link', value: p.website || 'No website', colour, note, fix })
  if (!p.website) web('red', 'There is no website link.', 'Add the page for this branch, or build one.')
  else if (!w) web('amber', 'Not checked yet.', 'Check the link.')
  else if (w.match === 'broken') web('red', w.detail || 'The link does not open.', 'Replace it with a page that works.')
  else if (w.match === 'slow' || w.match === 'blocked') web('amber', w.detail, 'Open the link yourself. If the page is right, nothing has to change.')
  else if (w.match === 'other') web('red', w.detail, 'Link to the page for this branch.')
  else if (w.home) web('amber', 'It opens the homepage.', 'Link to the page for this branch if there is one.')
  else if (w.match === 'match') web('green', w.detail, '')
  else web('amber', w.detail, 'Check that this is the page for this branch.')

  // Reviews
  const n = h.reviewCount ?? 0
  const last = h.lastReviewAt ? Math.floor((now - new Date(h.lastReviewAt).getTime()) / 86_400_000) : null
  const val = `${n} review${n === 1 ? '' : 's'}${last == null ? '' : last === 0 ? ', the last one today' : `, the last one ${last} day${last === 1 ? '' : 's'} ago`}`
  const rev = (colour: Colour, note: string, fix: string) => out.push({ key: 'reviews', label: 'Reviews', value: val, colour, note, fix })
  if (n < L.minReviews) rev('red', `Fewer than ${L.minReviews} reviews.`, `First growth task: reach ${L.minReviews} reviews.`)
  else if (last == null || last > L.reviewDays) rev('amber', `No new review in the last ${L.reviewDays} days.`, 'Start review requests this week.')
  else rev('green', `New review in the last ${L.reviewDays} days.`, '')
  return out
}

/* ---------------- screen 3: categories ---------------- */

/** Google's own limit: 1 main + 9 extra */
export const MAX_CATS = 10
export const catOn = (c: CatItem) => c.decision === 'keep' || c.decision === 'add' || c.decision === 'main'
export const approvedCats = (d: OnbData) => {
  const on = (d.categories?.items ?? []).filter(catOn)
  return [...on.filter((c) => c.decision === 'main'), ...on.filter((c) => c.decision !== 'main')]
}
/** Current categories, plus the best suggestions: how many of the top competitors use each one. */
export function buildCats(
  current: { id: string; name: string; googleServices: number; onProfile: number }[],
  official: { id: string; name: string; googleServices: number; reason: string; fits: boolean }[],
  rivals: Rival[],
  L: OnbLogic,
  before: CatItem[] = [],
): CatItem[] {
  const top = rivals.slice(0, 10)
  const uses = (name: string) => top.filter((r) => [r.category, ...r.others].some((c) => catKey(c) === catKey(name))).length
  const asMain = (name: string) => top.filter((r) => catKey(r.category) === catKey(name)).length
  const old = new Map(before.map((c) => [norm(c.name), c]))
  const why = (name: string, extra: string) => {
    const u = uses(name)
    return [u ? `${u} of ${top.length} competitors use this` : '', extra].filter(Boolean).join(' · ') || 'On the profile now'
  }
  const out: CatItem[] = current.map((c, i) => ({
    ...c,
    main: i === 0,
    current: true,
    suggested: false,
    reason: why(c.name, official.find((o) => norm(o.name) === norm(c.name))?.reason ?? ''),
    usedBy: uses(c.name),
    of: top.length,
    decision: old.get(norm(c.name))?.decision ?? '',
    by: old.get(norm(c.name))?.by,
    at: old.get(norm(c.name))?.at,
  }))
  // A category must say what the business IS: never suggested only because competitors have it. Best fit first
  const extra = official
    .filter((o) => o.fits && !out.some((c) => catKey(c.name) === catKey(o.name)))
    .slice(0, L.suggestCats)
    .map((o): CatItem => ({
      id: o.id,
      name: o.name,
      googleServices: o.googleServices,
      onProfile: 0,
      main: false,
      current: false,
      suggested: true,
      reason: why(o.name, o.reason),
      usedBy: uses(o.name),
      of: top.length,
      decision: old.get(norm(o.name))?.decision ?? '',
      by: old.get(norm(o.name))?.by,
      at: old.get(norm(o.name))?.at,
    }))
  out.push(...extra)
  // Added by hand earlier
  for (const c of before) if (!out.some((x) => norm(x.name) === norm(c.name)) && c.decision) out.push(c)
  // Best main category: the fitting one most competitors have as their main (the current one stays on a tie)
  const fit = out.filter((c) => c.current || c.suggested).filter((c) => official.find((o) => norm(o.name) === norm(c.name))?.fits ?? c.main)
  const best = [...fit].sort((a, b) => asMain(b.name) - asMain(a.name) || Number(b.main) - Number(a.main))[0] ?? out[0]
  return out.map((c) => ({ ...c, suggestMain: c === best }))
}

/* ---------------- screen 4: services ---------------- */

export const cores = (d: OnbData) => (d.services?.items ?? []).filter((s) => s.on && s.label === 'core')
const FILLER = new Set('program programme programs programmes class classes service services school centre center for and the in of course courses community group near me best'.split(' '))
// Words customers use for the same thing
const SAME: string[][] = [
  ['playgroup', 'toddler', 'playschool'],
  ['preschool', 'nursery'],
  ['daycare', 'creche'],
  ['kindergarten', 'kindergarden', 'lkg', 'ukg'],
  ['dentist', 'dental'],
  ['haircut', 'hairstyling'],
]
/** The kinds of service with their own word, whatever customers call them */
export const SERVICE_KINDS = new Set(SAME.map((g) => g[0]))
const glue = (s: string) =>
  ` ${norm(s)} `
    .replace(/ play groups? /g, ' playgroup ')
    .replace(/ play schools? /g, ' playschool ')
    .replace(/ pre (school|kindergarten) /g, ' pre$1 ')
    .replace(/ day ?cares? /g, ' daycare ')
    .replace(/ toddlers /g, ' toddler ')
    .trim()
export function serviceWords(name: string): string[] {
  return [...new Set(glue(name).split(' ').filter((w) => w.length >= 3 && !FILLER.has(w)))].map((w) => SAME.find((g) => g.includes(w))?.[0] ?? w.replace(/(?<=\w{4})s$/, ''))
}
/** Names that look like the same service ("Playgroup", "Toddler Programme", "Montessori Toddler Community"). */
export function sameService(a: string, b: string): boolean {
  const A = serviceWords(a)
  const B = serviceWords(b)
  if (!A.length || !B.length) return norm(a) === norm(b)
  const syn = SAME.map((g) => g[0])
  if (A.some((w) => syn.includes(w) && B.includes(w))) return true
  const hit = A.filter((w) => B.includes(w)).length
  return hit === Math.min(A.length, B.length) && hit / Math.max(A.length, B.length) >= 0.6
}
/** Marks each service that looks like an earlier one with `mergeWith`. */
export function suggestMerges(items: SvcItem[]): SvcItem[] {
  return items.map((s, i) => {
    const first = items.slice(0, i).find((x) => !x.mergeWith && sameService(x.name, s.name))
    return { ...s, mergeWith: first?.id }
  })
}
/** Services sit under their category: a removed category takes its Google suggestions with it. */
export const pruneServices = (items: SvcItem[], cats: CatItem[]) => {
  const on = new Set(cats.filter(catOn).map((c) => norm(c.name)))
  return items.filter((s) => s.source !== 'google' || on.has(norm(s.category)))
}

/* ---------------- screen 5: keywords ---------------- */

/** Which Core service a search belongs to ('' = none). The area or "near me" doesn't change the group. */
export function groupOf(keyword: string, services: SvcItem[]): string {
  const k = serviceWords(keyword)
  let best = ''
  let hits = 0
  for (const s of services.filter((x) => x.on && (x.label === 'core' || x.label === 'duplicate'))) {
    const n = serviceWords(s.name).filter((w) => k.includes(w)).length
    if (n > hits) {
      hits = n
      best = s.label === 'duplicate' ? (s.parent ?? '') : s.id
    }
  }
  return best
}
/** 10–15 searches for one Core service. local: words customers use ("play school"). */
export function keywordIdeas(service: string, names: string[], local: string[], area: string, city: string): string[] {
  const all = [service, ...local, ...names].map((x) => norm(x)).filter(Boolean)
  const uniq = [...new Set(all)].slice(0, 5)
  const out: string[] = []
  const main = uniq[0]
  const a = norm(area)
  const c = norm(city)
  if (main && c) out.push(main, `${main} in ${c}`) // the city first, so a long list never cuts it off
  for (const s of uniq) {
    out.push(s, `${s} near me`)
    if (a) out.push(`${s} in ${a}`)
  }
  if (main) {
    if (a) out.push(`best ${main} in ${a}`)
    if (c) out.push(`best ${main} in ${c}`)
    out.push(`best ${main} near me`)
  }
  return [...new Set(out)].slice(0, 15)
}

/** business value × demand × chance of winning (highest 27). */
export function scoreKeywords(items: KwItem[], services: SvcItem[], L: OnbLogic): KwItem[] {
  const byId = new Map(services.map((s) => [s.id, s]))
  const out: KwItem[] = []
  for (const sid of [...new Set(items.map((k) => k.serviceId))]) {
    const s = byId.get(sid)
    const list = items.filter((k) => k.serviceId === sid)
    const value = Number(s?.value) || 1
    const vols = list.map((k) => k.volume ?? 0).filter((v) => v > 0).sort((a, b) => b - a)
    for (const k of list) {
      const v = k.volume ?? 0
      const at = vols.indexOf(v) // same volume = same place
      const sD = !v ? 1 : at < Math.ceil(vols.length / 3) ? 3 : at < Math.ceil((vols.length * 2) / 3) ? 2 : 1
      const sC = k.rank != null && k.rank <= L.winRank ? 3 : k.rank != null && k.rank <= L.midRank ? 2 : 1
      const same = v > 0 && list.some((x) => x !== k && x.volume === v)
      out.push({ ...k, sV: value, sD, sC, total: value * sD * sC, same })
    }
  }
  return out.sort((a, b) => b.total - a.total || (a.rank ?? 99) - (b.rank ?? 99) || (b.volume ?? 0) - (a.volume ?? 0))
}
/** Ticked by the app per Core service (more can be ticked by hand): 1 service 5 · 2 services 4 · 3+ services 2, or 3 for the most valuable. */
export function capsFor(coreList: SvcItem[], L: OnbLogic): Record<string, number> {
  const n = coreList.length
  if (n === 1) return { [coreList[0].id]: L.capOne }
  if (n === 2) return Object.fromEntries(coreList.map((s) => [s.id, L.capTwo]))
  const top = [...coreList].sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0))[0]
  return Object.fromEntries(coreList.map((s) => [s.id, s === top ? L.capManyTop : L.capMany]))
}
/** The fewest keywords needed: 5, or fewer when the services can't hold 5. */
export const minNeeded = (coreList: SvcItem[], L: OnbLogic) => Math.min(L.minKeywords, Object.values(capsFor(coreList, L)).reduce((a, b) => a + b, 0))
/** Does this keyword name the city ("… in bengaluru")? */
export const hasCity = (text: string, city: string) => cityNames(city).some((c) => ` ${norm(text)} `.includes(` ${c} `))
/** The app's own choice: one keyword with the city, one per Core service, then the best scores. */
export function preselect(items: KwItem[], coreList: SvcItem[], L: OnbLogic, city = ''): KwItem[] {
  const caps = capsFor(coreList, L)
  const most = Math.max(L.maxKeywords, coreList.length) // every Core service gets one
  const sorted = [...items].filter((k) => !k.wrongKind && caps[k.serviceId]).sort((a, b) => b.total - a.total || (a.rank ?? 99) - (b.rank ?? 99) || (b.volume ?? 0) - (a.volume ?? 0))
  const pick = new Set<string>()
  const used: Record<string, number> = {}
  const take = (k: KwItem) => {
    if (pick.has(k.text) || pick.size >= most || (used[k.serviceId] ?? 0) >= caps[k.serviceId]) return
    pick.add(k.text)
    used[k.serviceId] = (used[k.serviceId] ?? 0) + 1
  }
  const local = city ? sorted.filter((k) => hasCity(k.text, city) && !isNearMe(k.text)) : []
  const cityKw = local.find((k) => !/^best /.test(k.text)) ?? local[0]
  if (cityKw) take(cityKw)
  for (const s of [...coreList].sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0))) {
    if (used[s.id]) continue
    // The first keyword of a service is one that can be written into content ("near me" is only for tracking)
    const first = sorted.find((k) => k.serviceId === s.id && !isNearMe(k.text)) ?? sorted.find((k) => k.serviceId === s.id)
    if (first) take(first)
  }
  sorted.forEach(take)
  return items.map((k) => ({ ...k, selected: pick.has(k.text), auto: pick.has(k.text) }))
}
/** '' when the ticked keywords are fine, else what is wrong. There is no upper limit. */
export function keywordProblem(items: KwItem[], coreList: SvcItem[], L: OnbLogic): string {
  const sel = items.filter((k) => k.selected)
  for (const s of coreList) {
    if (sel.some((k) => k.serviceId === s.id) && !sel.some((k) => k.serviceId === s.id && !isNearMe(k.text))) return `${s.name}: add one keyword without “near me” (that one is only for tracking)`
  }
  const min = minNeeded(coreList, L)
  if (sel.length < min) return `Choose at least ${min} keywords`
  return ''
}
/** Top Maps results vs the approved categories: a different kind of business, or a category worth another look. */
export function judgeRivals(rivals: Rival[], cats: { name: string }[]): { wrongKind: boolean; otherCat: string } {
  const top = rivals.slice(0, 10)
  if (top.length < 3) return { wrongKind: false, otherCat: '' }
  const ok = new Set(cats.map((c) => catKey(c.name)))
  const fits = top.filter((r) => [r.category, ...r.others].some((c) => ok.has(catKey(c)))).length
  const mains = new Map<string, number>()
  for (const r of top) if (r.category) mains.set(r.category, (mains.get(r.category) ?? 0) + 1)
  const [name, n] = [...mains].sort((a, b) => b[1] - a[1])[0] ?? ['', 0]
  return { wrongKind: fits / top.length < 0.3, otherCat: n > top.length / 2 && !ok.has(catKey(name)) ? name : '' }
}

/* ---------------- screen 6: areas ---------------- */

export function areaProblem(name: string, p: Pick<ProfileCopy, 'locality'>, have: AreaItem[], L: OnbLogic): string {
  const n = norm(name)
  if (n.length < 3) return 'Type the name of an area'
  if (cityNames(p.locality).includes(n) || cityNames(p.locality).some((c) => n === `${c} city` || n === `all ${c}` || n === `all of ${c}`)) return `${name.trim()} is already the main city`
  if (have.some((x) => norm(x.name) === n)) return `${name.trim()} is already added`
  if (have.length >= L.maxAreas) return `Choose at most ${L.maxAreas} areas`
  return ''
}
export function kmBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = Math.PI / 180
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2
  return Math.round(12742 * Math.asin(Math.sqrt(h)) * 10) / 10
}

/* ---------------- screen 7: content map ---------------- */

/** One row per keyword group (Core service). Its website page is added later, in Business → Content Map. */
export function buildGroups(d: OnbData, before: MapGroup[] = []): MapGroup[] {
  const list = cores(d)
  const kws = (d.keywords?.items ?? []).filter((k) => k.selected)
  const cats = approvedCats(d)
  const areas = (d.areas?.items ?? []).map((a) => a.name)
  const best = (id: string) => Math.max(0, ...kws.filter((k) => k.serviceId === id).map((k) => k.total))
  const withKw = list.filter((s) => kws.some((k) => k.serviceId === s.id)).sort((a, b) => best(b.id) - best(a.id))
  const high = new Set(withKw.slice(0, withKw.length >= 4 ? 2 : 1).map((s) => s.id))
  return withKw.map((s) => {
    const old = before.find((g) => g.serviceId === s.id)
    const dup = (d.services?.items ?? []).filter((x) => x.on && x.label === 'duplicate' && x.parent === s.id).map((x) => x.name)
    const cat = cats.find((c) => norm(c.name) === norm(s.category)) ?? cats[0]
    return {
      serviceId: s.id,
      service: s.name,
      keywords: kws.filter((k) => k.serviceId === s.id).map((k) => k.text),
      category: old && cats.some((c) => c.name === old.category) ? old.category : (cat?.name ?? ''),
      services: [s.name, ...dup],
      areas: old?.areas?.filter((a) => areas.includes(a)).length ? old.areas.filter((a) => areas.includes(a)) : areas,
      priority: old?.priority ?? (high.has(s.id) ? 'high' : 'normal'),
    }
  })
}
/** The keyword that content is written about: the best one without "near me". */
export const contentKeyword = (g: MapGroup, items: KwItem[]) => {
  const list = items.filter((k) => g.keywords.includes(k.text)).sort((a, b) => b.total - a.total)
  return (list.find((k) => !isNearMe(k.text)) ?? list[0])?.text ?? g.service
}

/* ---------------- screen 8: approval ---------------- */

/** Every change to the Google profile, before and after. */
/** The services on Approval: every ticked one (Core first, then Duplicate and Feature). Each gets a description and is on Google
 *  after the approval. current = description on Google now. */
export function chosenServices(d: OnbData, p: ProfileCopy): { label: string; current: string; isNew: boolean }[] {
  const now = new Map(p.services.map((s) => [norm(s.label), s]))
  const seen = new Set<string>()
  const out: { label: string; current: string; isNew: boolean }[] = []
  const on = (d.services?.items ?? []).filter((s) => s.on)
  for (const s of [...on.filter((x) => x.label === 'core'), ...on.filter((x) => x.label !== 'core')]) {
    const k = norm(s.name)
    const g = now.get(k)
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ label: g?.label ?? s.name, current: g?.description ?? '', isNew: !g })
  }
  return out
}
/* WhatsApp and text messages: people enter the 10 digits, Google gets the link it wants (attributes/url_whatsapp:
 * https://wa.me/919876543210, attributes/url_text_messaging: sms:+919876543210). */
export type PhoneKind = 'whatsapp' | 'sms'
export const phoneKind = (id: string): PhoneKind | null => (/url_whatsapp$/.test(id) ? 'whatsapp' : /url_text_messaging$/.test(id) ? 'sms' : null)
/** The number as it is typed: "https://wa.me/919663373111", "sms:+919663373111", "096633 73111" → "9663373111" (a number of
 *  another country keeps its country code). */
export function phoneDigits(v: string): string {
  const link = v.match(/(?:wa\.me\/|[?&]phone=|^sms:)\D*([\d\s()-]+)/i)
  const n = (link ? link[1] : v).replace(/\D/g, '')
  if (n.length === 12 && n.startsWith('91')) return n.slice(2)
  if (n.length === 11 && n.startsWith('0')) return n.slice(1)
  return n
}
/** null: this isn't a full number yet (10 digits, not starting with 0). A number of another country that is on Google already is fine. */
export function phoneLink(kind: PhoneKind, v: string, current = ''): string | null {
  const n = phoneDigits(v)
  if (!n) return v.trim() ? null : ''
  const full = /^[1-9]\d{9}$/.test(n) ? `91${n}` : n.length > 10 && n === phoneDigits(current) ? n : ''
  return full ? (kind === 'sms' ? `sms:+${full}` : `https://wa.me/${full}`) : null
}
/** What a profile link becomes on Google. A number that isn't complete changes nothing. */
export function linkFor(l: { id: string; value: string; current: string }): string {
  const kind = phoneKind(l.id)
  return kind ? phoneLink(kind, l.value, l.current) ?? l.current.trim() : l.value.trim()
}

export function buildChanges(d: OnbData, p: ProfileCopy): Change[] {
  const out: Change[] = []
  const h = d.health ?? {}
  const real = (h.realName ?? '').trim()
  if (h.signboard === 'shorter' && real && real !== p.title && h.decisions?.name?.decision === 'fix') out.push({ id: 'name', group: 'name', label: 'Business name', before: p.title, after: real })
  if (h.newHours?.length && !sameHours(h.newHours, p.hours)) out.push({ id: 'hours', group: 'hours', label: 'Opening hours', before: hoursText(p.hours), after: hoursText(h.newHours) })
  const items = d.categories?.items ?? []
  const main = items.find((c) => c.decision === 'main')
  if (main && !main.main) out.push({ id: 'cat:main', group: 'categories', label: 'Main category', before: p.categories[0]?.name ?? 'None', after: main.name })
  for (const c of items) {
    if (!c.current && c.decision === 'add') out.push({ id: `cat:add:${norm(c.name)}`, group: 'categories', label: 'Extra category', before: 'Not on the profile', after: `Add ${c.name}` })
    if (c.current && c.decision === 'remove') out.push({ id: `cat:remove:${norm(c.name)}`, group: 'categories', label: c.main ? 'Old main category' : 'Extra category', before: c.name, after: 'Remove' })
  }
  const have = new Set(p.services.map((s) => norm(s.label)))
  const added = new Set<string>()
  for (const s of d.services?.items ?? []) {
    if (s.on && !have.has(norm(s.name)) && !added.has(norm(s.name)) && added.add(norm(s.name))) out.push({ id: `svc:add:${norm(s.name)}`, group: 'services', label: 'Service', before: 'Not on the profile', after: `Add ${s.name}` })
    if (!s.on && s.source === 'profile') out.push({ id: `svc:remove:${norm(s.name)}`, group: 'services', label: 'Service', before: s.name, after: 'Remove' })
  }
  for (const s of chosenServices(d, p)) {
    const text = d.text?.services?.find((x) => norm(x.label) === norm(s.label))?.description.trim() ?? ''
    if (!text || text === s.current.trim()) continue
    const add = s.isNew ? out.find((c) => c.id === `svc:add:${norm(s.label)}`) : undefined
    if (add) add.after = `Add ${s.label}\n${text}`
    else if (!s.isNew) out.push({ id: `svc:text:${norm(s.label)}`, group: 'services', label: `Description of ${s.label}`, before: s.current || 'No description', after: text })
  }
  const yes = (v: boolean | null) => (v == null ? 'Not set' : v ? 'Yes' : 'No')
  for (const a of d.text?.attributes ?? []) if (a.value != null && a.value !== a.current) out.push({ id: `attr:${a.id}`, group: 'attributes', label: a.label, before: yes(a.current), after: yes(a.value) })
  const t = d.text?.description
  if (t?.use && t.value.trim() && t.value.trim() !== p.description.trim()) out.push({ id: 'description', group: 'description', label: 'Description', before: p.description || 'No description', after: t.value.trim() })
  for (const l of d.text?.links ?? []) if (linkFor(l) !== l.current.trim()) out.push({ id: `link:${l.id}`, group: 'links', label: l.label, before: l.current || 'Not set', after: linkFor(l) || 'Remove' })
  const site = (h.newWebsite ?? '').trim()
  if (site && site !== p.website && h.decisions?.website?.decision === 'fix') out.push({ id: 'website', group: 'website', label: 'Website link', before: p.website || 'Not set', after: site })
  return out
}
/** Ids of everything the client is asked to approve. */
export const approvalIds = (d: OnbData, p: ProfileCopy) => [
  ...(d.keywords?.items ?? []).filter((k) => k.selected).map((k) => `kw:${k.text}`),
  ...(d.areas?.items ?? []).map((a) => `area:${a.name}`),
  ...buildChanges(d, p).map((c) => c.id),
]
/** The categories to send to Google (main first), without what the client rejected. */
export function finalCategories(d: OnbData, p: ProfileCopy, rejected: string[]): { id: string; name: string }[] {
  const no = new Set(rejected)
  const items = d.categories?.items ?? []
  const chosen = items.find((c) => c.decision === 'main')
  const main = chosen && (chosen.main || !no.has('cat:main')) ? { id: chosen.id, name: chosen.name } : p.categories[0]
  const rest = items
    .filter((c) => {
      const k = norm(c.name)
      if (c.current) return c.decision !== 'remove' || no.has(`cat:remove:${k}`)
      if (c.decision === 'add') return !no.has(`cat:add:${k}`)
      return false
    })
    .map((c) => ({ id: c.id, name: c.name }))
  return [main, ...rest.filter((c) => norm(c.name) !== norm(main?.name ?? ''))].filter(Boolean)
}

/* ---------------- does the next screen open? ---------------- */

export interface Progress {
  data: OnbData
  profile: ProfileCopy | null // null until Google access is given
  approval: Approval | null
  heatmaps: string[] // keywords with a saved first heatmap
  sent: boolean // the approved changes were sent (or are waiting for the new name)
  map?: { rows: number; left: string[] } // old clients: rows in the Content Map, main services without one
}
/** Old clients: what is different for them (undefined = the same rule as for a new client). */
function missingOld(id: ScreenKey, s: Progress, L: OnbLogic): string | undefined {
  const d = s.data
  const changes = () => (s.profile ? buildChanges(d, s.profile).length : 0)
  if (id === 'health' && s.profile && d.health?.reviewCount == null) return 'Not checked yet'
  if (id === 'services' && !d.services?.built) return 'Not checked yet'
  if (id === 'keywords') {
    const n = (d.keywords?.items ?? []).filter((k) => k.selected && !k.serviceId).length
    if (n && d.services?.built && cores(d).length) return `Choose the service of ${n} keyword${n === 1 ? '' : 's'}`
  }
  if (id === 'areas' && !d.areas?.items?.length && d.foundAreas?.length) return 'Confirm the areas'
  if (id === 'map') return s.map?.left.length ? `Add to the content map: ${s.map.left.join(', ')}` : s.map?.rows ? '' : 'The content map is empty'
  if (id === 'approval') {
    if (!s.profile || s.approval || s.sent) return undefined
    if (!d.text?.services) return 'Description, services and attributes are not checked yet'
    return changes() ? `${changes()} change${changes() === 1 ? '' : 's'} to approve` : ''
  }
  if (id === 'launch') return !s.approval || s.sent ? '' : 'Send the approved changes to Google'
  void L
  return undefined
}
/** '' when a screen is finished, else what is still missing. */
export function missing(id: ScreenKey, s: Progress, L: OnbLogic): string {
  const d = s.data
  if (d.old) {
    const m = missingOld(id, s, L)
    if (m !== undefined) return m
  }
  switch (id) {
    case 'connect':
      if (d.connect?.noAccess && !s.profile) return ''
      if (!s.profile) return 'Connect Google and choose the location'
      return d.connect?.ok ? '' : 'Confirm this is the right location'
    case 'health': {
      if (!s.profile) return d.connect?.noAccess ? '' : 'Connect Google first'
      const h = d.health ?? {}
      const open = healthItems(s.profile, h, L).filter((i) => i.colour === 'red' && i.key !== 'reviews' && !h.decisions?.[i.key]?.decision)
      if (open.length) return `Choose what to do about: ${open.map((i) => i.label.toLowerCase()).join(', ')}`
      if (h.signboard === 'shorter' && h.decisions?.name?.decision === 'fix' && !h.realName?.trim()) return 'Type the name shown on the signboard'
      return ''
    }
    case 'categories': {
      const items = d.categories?.items ?? []
      if (items.filter((c) => c.decision === 'main').length !== 1) return 'Choose the main category'
      // A suggestion nobody chose is simply not added; categories on Google now need a decision
      const left = items.filter((c) => c.current && !c.decision).length
      if (items.filter(catOn).length > MAX_CATS) return `Google allows ${MAX_CATS} categories. Remove ${items.filter(catOn).length - MAX_CATS}`
      return left ? `${left} categor${left === 1 ? 'y needs' : 'ies need'} a decision` : ''
    }
    case 'services': {
      const c = cores(d)
      if (!c.length) return 'Mark at least one service as Core'
      const un = c.find((x) => !x.value)
      if (un) return `Choose the value of “${un.name}”`
      const lost = (d.services?.items ?? []).find((x) => x.on && x.label === 'duplicate' && !c.some((y) => y.id === x.parent))
      if (lost) return `Choose which Core service “${lost.name}” belongs to`
      const no = (d.services?.items ?? []).find((x) => x.on && !x.label)
      return no ? `Label “${no.name}” as Core, Duplicate or Feature` : ''
    }
    case 'keywords':
      return d.keywords?.items?.length ? keywordProblem(d.keywords.items, cores(d), L) : 'Find the keywords first'
    case 'areas': {
      const n = d.areas?.items?.length ?? 0
      return n < L.minAreas ? `Add ${L.minAreas - n} more area${L.minAreas - n === 1 ? '' : 's'}` : n > L.maxAreas ? `Choose at most ${L.maxAreas} areas` : ''
    }
    case 'map': {
      const g = d.map?.groups ?? []
      if (!g.length) return 'Build the content map first'
      return ''
    }
    case 'approval':
      if (!s.profile) return 'Connect Google first: approval needs the real profile'
      return s.approval ? '' : 'Waiting for the client’s approval'
    case 'launch': {
      if (!s.approval) return 'The client has not approved yet'
      const no = new Set(s.approval.rejected)
      const need = (d.keywords?.items ?? []).filter((k) => k.selected && !no.has(`kw:${k.text}`))
      if (need.some((k) => !s.heatmaps.includes(k.text))) return 'Run the first heatmap'
      return s.sent ? '' : 'Send the approved changes to Google'
    }
  }
}
/** The furthest screen that may be opened (every screen before it is finished). */
export function furthest(s: Progress, L: OnbLogic): number {
  if (s.data.old) return SCREENS.length - 1
  const i = SCREENS.findIndex((x) => missing(x.id, s, L))
  return i < 0 ? SCREENS.length - 1 : i
}
