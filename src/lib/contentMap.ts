// src/lib/contentMap.ts
// The content map as cards: one per service, with every keyword that belongs to it. Used by the onboarding (screen 7,
// clients from before it) and by the Content Map page (Activation → Fill Content Map), so both always look the same.
import { groupKeywords } from '../../supabase/functions/_shared/blogKeywords'
import { isNearMe, norm, type OnbData, type SvcItem } from '../../supabase/functions/_shared/onboardingRules'
import { db } from './supabase'

export interface MapRow {
  id: string
  keyword: string
  keywords?: string[] | null
  category: string
  gbp_service: string
  target_areas: string[] | null
  priority: 'high' | 'normal'
}
export interface MapCardData<R extends MapRow> {
  key: string
  name: string
  services: string[]
  keywords: string[]
  rows: R[]
}
export interface Chosen {
  text: string
  serviceId: string
}
/** The names without repeats (small differences in spelling don't count) */
export const unique = (list: (string | null | undefined)[]) => {
  const seen = new Set<string>()
  return list.filter((x): x is string => !!x && !!norm(x) && !seen.has(norm(x)) && !!seen.add(norm(x)))
}
/** The keywords chosen in the onboarding decide what is in the map: for clients from before it, once their services are
 *  looked at and every keyword in use has its service. Until then the map keeps what it had. */
export const keywordsDecide = (d: OnbData | null | undefined, chosen: Chosen[]) => !!d?.old && !!d.services?.built && chosen.length > 0 && chosen.every((k) => d.services!.items.some((s) => s.on && s.id === k.serviceId))

/** services = the onboarding's (may be empty), chosen = the keywords in use. strict (keywordsDecide): a card has exactly
 *  the keywords chosen for its service, nothing the map had from before.
 *  unplaced = chosen keywords that belong to no card. */
export function mapCards<R extends MapRow>(rows: R[], all: SvcItem[], chosen: Chosen[], strict = false): { cards: MapCardData<R>[]; unplaced: Chosen[] } {
  const services = all.filter((s) => s.on)
  // A duplicate goes into the card of its main service
  const coreOf = (name: string) => {
    const s = services.find((x) => norm(x.name) === norm(name))
    return s?.label === 'duplicate' ? (services.find((x) => x.id === s.parent)?.name ?? name) : name
  }
  const groups = new Map<string, R[]>()
  for (const r of rows) {
    const k = norm(coreOf(r.gbp_service)) || r.id
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  // Under the service picked in the onboarding, else the row it names best (the same rule blogs use)
  const mapped = rows.map((r) => ({ id: r.id, keyword: r.keyword, gbp_service: r.gbp_service }))
  const place = new Map<string, string>()
  for (const k of chosen) {
    const own = norm(services.find((s) => s.id === k.serviceId)?.name ?? '')
    const row = strict ? undefined : mapped.find((r) => groupKeywords(r, mapped, [], [k.text]).length > 1 || norm(r.keyword) === norm(k.text))
    const card = own && groups.has(own) ? own : [...groups].find(([, list]) => list.some((r) => r.id === row?.id))?.[0]
    if (card) place.set(k.text, card)
  }
  const cards = [...groups].map(([key, mine]) => {
    const core = services.find((s) => norm(s.name) === key)
    const name = core?.name ?? (mine[0].gbp_service || mine[0].keyword)
    return {
      key,
      name,
      services: mine[0].gbp_service ? unique([name, ...mine.map((r) => r.gbp_service), ...services.filter((s) => core && s.label === 'duplicate' && s.parent === core.id).map((s) => s.name)]) : [],
      keywords: unique([...(strict ? [] : mine.flatMap((r) => [r.keyword, ...(r.keywords ?? [])])), ...chosen.filter((k) => place.get(k.text) === key).map((k) => k.text)]),
      rows: mine,
    }
  })
  return { cards, unplaced: chosen.filter((k) => !place.has(k.text)) }
}

let queue: Promise<unknown> = Promise.resolve()
/** Puts the chosen keywords into the client's Content Map rows, so posts, blogs and pages use them too. A row keeps its
 *  facts, questions, proof and page; only its keywords change. Rows of a service without a chosen keyword stay as they are.
 *  Returns what went wrong ('' = fine) and whether something changed. One at a time. */
export function syncKeywords(businessId: string, d: OnbData | null | undefined): Promise<{ changed: boolean; error: string }> {
  const run = async () => {
    const items = (d?.keywords?.items ?? []).filter((k) => k.selected)
    if (!keywordsDecide(d, items)) return { changed: false, error: '' }
    const { data, error } = await db().from('content_map_rows').select('id, keyword, keywords, category, gbp_service, target_areas, priority').eq('business_id', businessId).order('position')
    if (error) return { changed: false, error: error.message }
    const total = new Map(items.map((k) => [norm(k.text), k.total]))
    const patches: { id: string; keyword: string; keywords: string[] }[] = []
    for (const card of mapCards((data ?? []) as MapRow[], d!.services!.items, items, true).cards) {
      if (!card.keywords.length) continue
      // Best first; "near me" is only for tracking, so last
      const best = [...card.keywords].sort((a, b) => Number(isNearMe(a)) - Number(isNearMe(b)) || (total.get(norm(b)) ?? 0) - (total.get(norm(a)) ?? 0))
      const same = (a: string, b: string) => norm(a) === norm(b)
      const taken = card.rows.filter((r) => best.some((k) => same(k, r.keyword))).map((r) => r.keyword)
      for (const r of card.rows) {
        let keyword = r.keyword
        if (!best.some((k) => same(k, keyword))) {
          keyword = best.find((k) => !taken.some((t) => same(t, k)) && !isNearMe(k)) ?? best[0]
          taken.push(keyword)
        }
        const words = (l: string[]) => unique(l).map(norm).sort().join('|')
        if (keyword !== r.keyword || words(r.keywords ?? []) !== words(card.keywords)) patches.push({ id: r.id, keyword, keywords: card.keywords })
      }
    }
    const done = await Promise.all(patches.map(({ id, ...x }) => db().from('content_map_rows').update({ ...x, updated_at: new Date().toISOString() }).eq('id', id)))
    return { changed: patches.length > 0, error: done.find((x) => x.error)?.error?.message ?? '' }
  }
  const p = queue.then(run, run)
  queue = p.catch(() => {})
  return p
}
/** A keyword added in the map is a keyword in use: it goes on the Business page's list too. '' = done, else why not */
export async function addKeywordToBusiness(businessId: string, keyword: string): Promise<string> {
  const { data, error } = await db().from('businesses').select('profile_settings').eq('id', businessId).maybeSingle()
  if (error) return error.message
  const s = (data?.profile_settings ?? {}) as { keywords?: string[]; trackKeywords?: string[] }
  if ([...(s.keywords ?? []), ...(s.trackKeywords ?? [])].some((k) => norm(k) === norm(keyword))) return ''
  const key = isNearMe(keyword) ? 'trackKeywords' : 'keywords'
  const r = await db().from('businesses').update({ profile_settings: { ...s, [key]: [...(s[key] ?? []), keyword] } }).eq('id', businessId)
  return r.error?.message ?? ''
}
export const hasArea = (r: MapRow, a: string) => (r.target_areas ?? []).some((x) => norm(x) === norm(a))
/** The row's areas after ticking / unticking one */
export const withArea = (r: MapRow, a: string, on: boolean) => (on ? (hasArea(r, a) ? (r.target_areas ?? []) : [...(r.target_areas ?? []), a]) : (r.target_areas ?? []).filter((x) => norm(x) !== norm(a)))

/** Takes areas out of every Content Map row; '' = done, else why not */
export async function dropAreas(businessId: string, names: string[]): Promise<string> {
  if (!names.length) return ''
  const gone = new Set(names.map(norm))
  const { data, error } = await db().from('content_map_rows').select('id, target_areas').eq('business_id', businessId)
  if (error) return error.message
  const change = ((data ?? []) as { id: string; target_areas: string[] | null }[]).filter((x) => x.target_areas?.some((a) => gone.has(norm(a))))
  const done = await Promise.all(change.map((x) => db().from('content_map_rows').update({ target_areas: x.target_areas!.filter((a) => !gone.has(norm(a))), updated_at: new Date().toISOString() }).eq('id', x.id)))
  return done.find((x) => x.error)?.error?.message ?? ''
}
/** Areas the Content Map had that were deleted on the Areas screen (nothing before that list is confirmed) */
export function deletedAreas(d: Pick<OnbData, 'areas' | 'foundAreas'>): string[] {
  const has = new Set((d.areas?.items ?? []).map((a) => norm(a.name)))
  const known = (d.foundAreas ?? []).map((a) => a.name)
  return known.some((a) => has.has(norm(a))) ? known.filter((a) => !has.has(norm(a))) : []
}
