// src/lib/site/live.ts
// The parts of a website that update by themselves: Gallery and News (Google profile photos and posts), Reviews (Google)
// and FAQs (Content Map answers + the FAQ list). The hosting function's sync puts new items into the saved website, so
// they can be edited or deleted in the editor like any other; what was written or deleted by hand is never undone:
//  - `src` on an item says where it came from; `seen` (business_sites.live) keeps the last values written for it
//  - a changed source updates only the fields that still have the value written before
//  - an item deleted in the editor stays deleted; one deleted at the source leaves the website
// The home page keeps the items it shows (home = how many): new ones go in right after them.
import { norm } from '../../../supabase/functions/_shared/onboardingRules'
import type { SiteContent } from './types'

// deno-lint-ignore no-explicit-any
type Any = Record<string, any>
export type LivePart = 'gallery' | 'reviews' | 'news' | 'faqs'
export interface Source {
  key: string
  /** When it was made (ISO) */
  at: string
  value: Any
}
export interface LiveState {
  builtAt?: string
  since?: Partial<Record<LivePart, string>>
  seen?: Partial<Record<LivePart, Record<string, Any>>>
  /** Areas chosen in onboarding that were put on the website */
  areas?: string[]
}
/** Service areas (names only): chosen ones that are new go first; what was deleted by hand stays deleted, and an area no
 *  longer chosen leaves. seen = the chosen areas handled before. */
export function syncAreas(places: string[], chosen: string[], seen: string[]): string[] {
  const is = (list: string[], x: string) => list.some((y) => norm(y) === norm(x))
  const kept = places.filter((p) => !is(seen, p) || is(chosen, p))
  return [...chosen.filter((c) => !is(seen, c) && !is(kept, c)), ...kept]
}
export const LIVE: Record<LivePart, { list: string; home: number; cap: number }> = {
  gallery: { list: 'images', home: 8, cap: 80 },
  reviews: { list: 'items', home: 3, cap: 40 },
  news: { list: 'items', home: 3, cap: 15 },
  faqs: { list: 'items', home: 5, cap: 40 },
}
const J = (v: unknown) => JSON.stringify(v ?? null)
const cut = (s: unknown) => norm(String(s ?? '')).slice(0, 80)
/** Is this item, already on the site, the same thing as the source? */
const isSame: Record<LivePart, (item: Any, v: Any) => boolean> = {
  gallery: (i, v) => i.url === v.url,
  reviews: (i, v) => norm(i.author) === norm(v.author) && cut(i.text) === cut(v.text),
  news: (i, v) => cut(i.text) === cut(v.text),
  faqs: (i, v) => norm(i.q) === norm(v.q),
}

/** One part: source = everything it has now (`all`: nothing was left out, so what is missing was deleted). */
export function syncPart(part: LivePart, items: Any[], source: Source[], seen: Record<string, Any>, o: { since: string; all: boolean; now: string }): { items: Any[]; seen: Record<string, Any> } {
  const { home, cap } = LIVE[part]
  let out = [...(items ?? [])]
  const next: Record<string, Any> = { ...seen }
  const has = new Set(source.map((s) => s.key))
  if (o.all)
    for (const key of Object.keys(next))
      if (!has.has(key)) {
        out = out.filter((i) => i?.src !== key)
        delete next[key]
      }
  // Oldest first, so the newest ends up on top
  for (const s of [...source].sort((a, b) => a.at.localeCompare(b.at))) {
    const old = next[s.key]
    if (old) {
      if (J(old) === J(s.value)) continue
      out = out.map((i) => (i?.src === s.key ? { ...i, ...Object.fromEntries(Object.entries(s.value).filter(([k]) => J(i[k]) === J(old[k]))) } : i))
      next[s.key] = s.value
      continue
    }
    const k = out.findIndex((i) => i && isSame[part](i, s.value))
    if (k >= 0) {
      if (!out[k].src) out[k] = { ...out[k], src: s.key }
      next[s.key] = s.value
      continue
    }
    if (s.at <= o.since) continue // older than the website and not on it: left out on purpose
    const item = { ...s.value, src: s.key, added: o.now }
    if (part === 'faqs') out.push(item)
    else out.splice(Math.min(home, out.length), 0, item)
    next[s.key] = s.value
  }
  // Too many: the oldest ones that were added by themselves go
  for (let k = out.length - 1; k >= home && out.length > cap; k--) if (out[k]?.added) out.splice(k, 1)
  return { items: out, seen: next }
}

/** The FAQ widget: the FAQ list, then the Content Map's answered questions that aren't in it. */
export function withMapFaqs(list: { question: string; answer: string }[], map: { text: string; answer: string }[]): { question: string; answer: string }[] {
  const out = [...list]
  for (const m of map) if (m.text?.trim() && m.answer?.trim() && !out.some((f) => norm(f.question) === norm(m.text))) out.push({ question: m.text.trim(), answer: m.answer.trim() })
  return out
}
/** The FAQ list was put in another order: the website's questions from the list follow it, the others stay in their place.
 *  order = the list's keys now, before = at the last update (nothing known yet: the website's order stays). */
export function orderFaqs(items: Any[], order: string[], before: string[] | undefined): Any[] {
  if (!before) return items
  const common = (a: string[], b: string[]) => a.filter((k) => b.includes(k)).join()
  if (common(order, before) === common(before, order)) return items
  const from = items.filter((i) => order.includes(i?.src)).sort((a, b) => order.indexOf(a.src) - order.indexOf(b.src))
  return items.map((i) => (order.includes(i?.src) ? from.shift()! : i))
}

const bare = ({ src: _s, added: _a, ...rest }: Any) => J(rest)
/** The website was updated by itself while it was open in the editor: put those updates into the editor's version. */
export function mergeLive(mine: SiteContent, base: SiteContent, server: SiteContent): SiteContent {
  const out = { ...mine } as Any
  for (const part of Object.keys(LIVE) as LivePart[]) {
    const { list } = LIVE[part]
    const at = (c: SiteContent) => (((c as Any)[part]?.[list] ?? []) as Any[]).filter(Boolean)
    const B = at(base)
    const S = at(server)
    let M = at(mine)
    for (const b of B) {
      const s = b.src ? S.find((x) => x.src === b.src) : S.find((x) => bare(x) === bare(b))
      const k = M.findIndex((x) => J(x) === J(b))
      if (k < 0) continue // changed or deleted here: stays as it is here
      if (!s) M = b.src ? M.filter((_, n) => n !== k) : M
      else if (J(s) !== J(b)) M = M.map((x, n) => (n === k ? s : x))
    }
    S.forEach((s, k) => {
      if (!s.src || B.some((b) => b.src === s.src || bare(b) === bare(s)) || M.some((m) => m.src === s.src)) return
      M = [...M.slice(0, k), s, ...M.slice(k)]
    })
    out[part] = { ...(mine as Any)[part], [list]: M }
  }
  const [b, s, m] = [base, server, mine].map((c) => c.areas?.places ?? [])
  if (J(b) !== J(s)) out.areas = { ...mine.areas, places: [...s.filter((p) => !b.includes(p) && !m.includes(p)), ...m.filter((p) => !b.includes(p) || s.includes(p))] }
  out.reviews = { ...out.reviews, ...(J([mine.reviews.rating, mine.reviews.count]) === J([base.reviews.rating, base.reviews.count]) ? { rating: server.reviews.rating, count: server.reviews.count } : {}) }
  return out as SiteContent
}
