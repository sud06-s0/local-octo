// supabase/functions/_shared/onboardingOld.ts
// Clients from before the 9-screen onboarding: the same screens, filled with what the app and Google already have, so
// only what is new gets asked. Plain TypeScript (no Deno or browser imports). Used by the onboarding function.
//   seedOld    what is known already → the first answers (nothing is invented: what isn't known stays open)
//   syncOld    every time it's opened: Google's categories, services, links … and the keywords as they are now.
//              What was chosen here and isn't on Google yet stays.
//   newKeywords  the keywords chosen here → the same list the Business page and the rank tracking use
//   mapLeft    main services with a keyword that have no Content Map row yet
import { cores, groupOf, isNearMe, norm, type CatItem, type KwItem, type OnbData, type ProfileCopy, type SvcItem } from './onboardingRules.ts'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export interface MapRow {
  keyword: string
  keywords?: string[] | null
  gbp_service: string
  target_areas?: string[] | null
}
const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : [])
/** Every keyword the app uses for this business (Business page + the "near me" ones that are only tracked) */
export const usedKeywords = (s: Any) => {
  const seen = new Set<string>()
  return [...list(s.keywords), ...list(s.trackKeywords)].filter((k) => !seen.has(norm(k)) && seen.add(norm(k)))
}
const id = () => crypto.randomUUID().slice(0, 8)

export function seedOld(settings: Any, rows: MapRow[], city: string): Partial<OnbData> {
  // The services of the Content Map are the ones the business is promoted for
  const items: SvcItem[] = []
  for (const r of rows) {
    const name = r.gbp_service?.trim()
    if (name && !items.some((s) => norm(s.name) === norm(name))) items.push({ id: id(), name, category: '', categoryId: '', serviceTypeId: null, source: 'custom', on: true, label: 'core' })
  }
  const seen = new Set([norm(city)])
  const found = [...rows.flatMap((r) => list(r.target_areas)), ...list(settings.cities)].filter((a) => norm(a) && !seen.has(norm(a)) && seen.add(norm(a)))
  return {
    connect: { ok: true },
    services: { items, built: false },
    areas: { items: [], ...(settings.area?.lat != null ? { audit: { ...settings.area, shape: settings.area.shape === 'square' ? 'square' : 'circle' } } : {}) },
    foundAreas: found.slice(0, 15).map((name) => ({ name, km: null })),
  }
}

function syncCats(before: CatItem[], p: ProfileCopy): CatItem[] {
  const google = new Map(p.categories.map((c, i) => [norm(c.name), { ...c, main: i === 0 }]))
  const out: CatItem[] = []
  // Another main category chosen here, not on Google yet
  const next = before.find((c) => c.decision === 'main' && !c.main && !google.get(norm(c.name))?.main)
  for (const c of before) {
    const g = google.get(norm(c.name))
    if (g) {
      google.delete(norm(c.name))
      const removing = c.decision === 'remove' && c.current
      out.push({ ...c, id: g.id || c.id, current: true, suggested: false, main: g.main, decision: c === next ? 'main' : removing ? 'remove' : g.main && !next ? 'main' : 'keep' })
    } else if (!c.current) out.push(c) // a suggestion, or chosen and not sent yet
  }
  for (const g of google.values()) out.push({ id: g.id, name: g.name, main: g.main, current: true, suggested: false, reason: 'On the profile now', usedBy: 0, of: 0, googleServices: 0, onProfile: p.services.filter((s) => s.categoryId === g.id).length, decision: g.main && !next ? 'main' : 'keep' })
  return out.sort((a, b) => Number(b.main) - Number(a.main) || Number(b.current) - Number(a.current))
}

function syncServices(before: SvcItem[], p: ProfileCopy, cats: CatItem[]): SvcItem[] {
  const google = new Map(p.services.map((s) => [norm(s.label), s]))
  const main = cats.find((c) => c.main) ?? cats[0]
  const under = (categoryId: string) => {
    const c = cats.find((x) => x.id && x.id === categoryId) ?? main
    return { category: c?.name ?? '', categoryId: c?.id ?? '' }
  }
  const out: SvcItem[] = []
  for (const s of before) {
    const g = google.get(norm(s.name))
    if (g) {
      google.delete(norm(s.name))
      // Suggested before and on Google now: it is offered. Unticked here while on Google: it is waiting to be removed.
      out.push({ ...s, name: g.label, ...under(g.categoryId), serviceTypeId: g.serviceTypeId, source: 'profile', on: s.source === 'profile' ? s.on : true })
    } else if (s.source !== 'profile') out.push(s.category ? s : { ...s, ...under('') })
  }
  for (const g of google.values()) out.push({ id: id(), name: g.label, ...under(g.categoryId), serviceTypeId: g.serviceTypeId, source: 'profile', on: true, label: '' })
  const on = new Set(out.filter((s) => s.on && s.label === 'core').map((s) => s.id))
  // The service it was the same as is gone: asked again
  return out.map((s) => (s.label === 'duplicate' && s.parent && !on.has(s.parent) ? { ...s, label: '', parent: undefined } : s))
}

/** Which service each keyword belongs to; '' = not known, it is asked. */
export function regroup(items: KwItem[], d: OnbData, rows: MapRow[] = []): KwItem[] {
  const all = d.services?.items ?? []
  const core = cores(d)
  return items.map((k) => {
    if (core.some((s) => s.id === k.serviceId)) return k
    const row = rows.find((r) => [r.keyword, ...list(r.keywords)].some((x) => norm(x) === norm(k.text)))
    const byMap = row ? core.find((s) => norm(s.name) === norm(row.gbp_service)) : undefined
    // Before the services are looked at, only what the Content Map says is certain
    const g = byMap?.id ?? (d.services?.built ? groupOf(k.text, all) : '')
    return { ...k, serviceId: core.some((s) => s.id === g) ? g : d.services?.built && core.length === 1 ? core[0].id : '' }
  })
}

/** p = the Google profile now (null: not connected), links / attributes as Google has them. */
export function syncOld(d: OnbData, p: ProfileCopy | null, attributes: Any[] | null, settings: Any, rows: MapRow[]): OnbData {
  const next: OnbData = { ...d }
  if (p) {
    const cats = syncCats(d.categories?.items ?? [], p)
    next.categories = { why: 'Press “Check again” to look for more categories', ...d.categories, items: cats, built: true }
    next.services = { ...d.services, items: syncServices(d.services?.items ?? [], p, cats) }
    if (d.text) {
      const t = { ...d.text }
      if (t.description) t.description = { ...t.description, current: p.description }
      if (attributes) {
        const now = new Map(attributes.map((a) => [String(a.name), a]))
        t.links = t.links?.map((l) => {
          const current = String(now.get(l.id)?.uriValues?.[0]?.uri ?? '')
          return { ...l, current, value: l.value === l.current ? current : l.value }
        })
        t.attributes = t.attributes?.map((a) => {
          const v = now.get(a.id)?.values?.[0]
          const current = typeof v === 'boolean' ? v : null
          return { ...a, current, value: a.value === a.current ? current : a.value }
        })
      }
      next.text = t
    }
  }
  // Keywords: the list the Business page has
  const used = usedKeywords(settings)
  const has = new Set(used.map(norm))
  const items = (d.keywords?.items ?? []).map((k) => (has.has(norm(k.text)) ? { ...k, selected: true, auto: k.reason ? k.auto : true } : { ...k, selected: false }))
  for (const text of used) if (!items.some((k) => norm(k.text) === norm(text))) items.push({ text, serviceId: '', volume: null, rank: null, ranked: false, sV: 0, sD: 0, sC: 0, total: 0, selected: true, auto: true, own: true })
  next.keywords = { ...d.keywords, items: regroup(items, next, rows), built: items.length > 0 || !!d.keywords?.built }
  if (settings.area?.lat != null) next.areas = { items: [], ...d.areas, audit: { ...settings.area, shape: settings.area.shape === 'square' ? 'square' : 'circle' } }
  return next
}

/** The app's lists with the choice made here; null when nothing changed. The other keywords keep their place and spelling. */
export function newKeywords(settings: Any, items: KwItem[]): { keywords: string[]; trackKeywords: string[] } | null {
  const sel = items.filter((k) => k.selected).map((k) => k.text)
  const want = new Set(sel.map(norm))
  const used = usedKeywords(settings)
  const add = sel.filter((k) => !used.some((x) => norm(x) === norm(k)))
  if (!add.length && used.every((k) => want.has(norm(k)))) return null
  const keep = (v: unknown) => list(v).filter((k) => want.has(norm(k)))
  return { keywords: [...keep(settings.keywords), ...add.filter((k) => !isNearMe(k))], trackKeywords: [...keep(settings.trackKeywords), ...add.filter(isNearMe)] }
}

export function mapLeft(d: OnbData, rows: MapRow[]): string[] {
  const names = new Set(rows.map((r) => norm(r.gbp_service ?? '')))
  const words = new Set(rows.flatMap((r) => [r.keyword, ...list(r.keywords)]).map(norm))
  return cores(d)
    .filter((s) => {
      const mine = (d.keywords?.items ?? []).filter((k) => k.selected && k.serviceId === s.id && !isNearMe(k.text))
      return !names.has(norm(s.name)) && mine.length > 0 && !mine.some((k) => words.has(norm(k.text)))
    })
    .map((s) => s.name)
}
