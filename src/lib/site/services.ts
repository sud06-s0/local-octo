// src/lib/site/services.ts
// One page per service on hosted websites. A service can be known twice: as a service card of the website
// (content.services.items) and as a page written from the Content Map (site_pages). They are matched here by name, so
// each service has ONE address: the Content Map page's (/<slug>) when it has one, else /services/<slug>.
// Pure functions: used by render.ts, the hosting function and the editor.
import { norm, SERVICE_KINDS, serviceWords } from '../../../supabase/functions/_shared/onboardingRules'
import type { CardEdit, Img, SiteContent } from './types'

/** A page written from the Content Map, as the menus need it. */
export interface MapPage {
  slug: string
  service: string
  title: string
  intro?: string
  photo?: Img | null
  /** Made as a page of its own on purpose ("Create anyway"): never joined with another one */
  apart?: boolean
  /** Title of the website's service card whose page it is, when the names alone don't tell (Content Map → Sync) */
  card?: string
  /** Written by "Sync with website" from the Content Map: from then on the website shows only the map's services */
  synced?: boolean
  /** The rows of its card in the Content Map */
  rows?: string[]
}
export interface ServiceLink {
  href: string
  title: string
  /** Which website service card it is; -1 = only in the Content Map */
  index: number
  map: MapPage | null
}

const SMALL = new Set('a an and at by for from in of on or the to with'.split(' '))
const CAPS = new Set('ac ai cbse cctv ecg gst icse it lkg opd pg seo tv ukg usg vr'.split(' '))
/** A service's name as people see it: "daycare in wakad" → "Daycare in Wakad". Words that have capitals already stay. */
export const serviceName = (s: string) =>
  s.trim().split(/\s+/).map((w, k) => (w !== w.toLowerCase() || (k && SMALL.has(w)) ? w : CAPS.has(w) ? w.toUpperCase() : w.replace(/(^|[-/(])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase()))).join(' ')

const words = (s: string) => [...serviceWords(s)].sort()
const same = (a: string, b: string) => {
  const A = words(a)
  return A.length ? A.join(' ') === words(b).join(' ') : norm(a) === norm(b)
}
/** The same kind of service, the only difference being words of the business's own name: "Waldorf Day Care Programme" and
 *  "Day Care Center" at a Waldorf kindergarten. */
const sameKind = (a: string, b: string, brand: Set<string>) => {
  const strip = (s: string) => words(s).filter((w) => SERVICE_KINDS.has(w) || !brand.has(w))
  const A = strip(a)
  return A.some((w) => SERVICE_KINDS.has(w)) && A.join(' ') === strip(b).join(' ')
}
/** Which text it is, to notice that it was changed: '' = no text. */
export function textKey(d?: { intro: string; sections: { heading: string; body: string }[] } | null): string {
  const t = d?.sections?.length ? JSON.stringify([d.intro, d.sections]) : ''
  let h = 5381
  for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0
  return t ? h.toString(36) : ''
}
/** How alike two service names are (0 = not the same service). */
const alike = (a: string, b: string) => {
  const A = words(a)
  const B = words(b)
  const hit = A.filter((w) => B.includes(w)).length
  if (!hit || hit !== Math.min(A.length, B.length)) return 0
  const share = hit / Math.max(A.length, B.length)
  return share >= 0.6 ? share : 0
}

const otherCard = (a: MapPage, b: MapPage) => !!a.synced && !!b.synced && !(a.rows ?? []).some((r) => b.rows?.includes(r))
/** A website card has its own page: written from the Content Map, or its text from before. */
const hasPage = (l: ServiceLink, c: SiteContent) => !!l.map || !!c.services.items[l.index]?.details?.intro || !!c.services.items[l.index]?.details?.sections?.length
/** Every service of the site once (the website's cards first, in their order), and old addresses → the one that stays. links = services
 *  with a page; all = also the website's cards that have none yet. Once the Content Map is synced, a card from when the
 *  website was made that is no service of the map is not shown any more (keepOld: codes already pasted on clients' own
 *  websites still find it). */
export function serviceLinks(c: SiteContent, every: MapPage[], itemSlugs: string[], keepOld = false): { links: ServiceLink[]; all: ServiceLink[]; forward: Record<string, string> } {
  const maps = every.filter((p) => !p.apart)
  const items = c.hidden.includes('services') ? [] : (c.services?.items ?? [])
  const taken = new Set<string>()
  const brand = new Set(serviceWords(c.brand?.name ?? ''))
  const forward: Record<string, string> = {}
  const found: (MapPage | null)[] = items.map((i) => {
    const m = maps.find((p) => !taken.has(p.slug) && !!p.card && norm(p.card) === norm(i.title)) ?? maps.find((p) => !taken.has(p.slug) && same(p.service, i.title))
    if (m) taken.add(m.slug)
    return m ?? null
  })
  items.forEach((i, k) => {
    const m = found[k] ? undefined : maps.find((p) => !taken.has(p.slug) && sameKind(p.service, i.title, brand))
    if (m) {
      found[k] = m
      taken.add(m.slug)
    }
  })
  // Close names ("Dental implants" / "Dental implant surgery"): one page for one card, the closest first
  const pairs = items
    .flatMap((i, k) => (found[k] ? [] : maps.filter((p) => !taken.has(p.slug)).map((p) => ({ k, p, s: alike(p.service, i.title) }))))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
  for (const x of pairs)
    if (!found[x.k] && !taken.has(x.p.slug)) {
      found[x.k] = x.p
      taken.add(x.p.slug)
    }
  const links: ServiceLink[] = items.map((i, k) => ({ href: found[k] ? `/${found[k]!.slug}` : `/services/${itemSlugs[k]}`, title: i.title, index: k, map: found[k] }))
  links.forEach((l, k) => {
    if (l.map) forward[`/services/${itemSlugs[k]}`] = l.href
  })
  for (const p of maps) {
    if (taken.has(p.slug)) continue
    // Two keywords of the same service: the first page stays. Two synced pages are two cards of the Content Map: both stay
    const first = links.find((l) => l.map && !otherCard(l.map, p) && (same(l.map.service, p.service) || sameKind(l.map.service, p.service, brand) || (l.index >= 0 && sameKind(l.title, p.service, brand))))
    if (first) forward[`/${p.slug}`] = first.href
    else links.push({ href: `/${p.slug}`, title: p.title || p.service, index: -1, map: p })
  }
  for (const p of every) if (p.apart) links.push({ href: `/${p.slug}`, title: p.title || p.service, index: -1, map: p })
  const synced = every.some((p) => p.synced)
  // Names only now: the matching above goes by the names as they are saved
  for (const l of links) l.title = serviceName(l.map?.synced ? l.map.title : l.title)
  return { links: links.filter((l) => hasPage(l, c) && (l.map || keepOld || !synced)), all: links, forward }
}

/* ---------------- the cards of a website that is synced from the Content Map ---------------- */

export interface ServiceCard extends ServiceLink {
  text: string
  image: Img | null
}
/** What each service card shows: the Content Map's title, text and photo, unless they were changed by hand (services.cards).
 *  A website that was never synced keeps its own cards. */
export function serviceCards(c: SiteContent, links: ServiceLink[], edited = true): ServiceCard[] {
  const synced = links.some((l) => l.map?.synced)
  const order = (synced && edited && c.services?.cardOrder) || []
  const cards = links.map((l): ServiceCard => {
    const i = c.services?.items?.[l.index]
    const e = (synced && edited && l.map && c.services.cards?.[l.map.slug]) || {}
    return { ...l, title: e.title?.trim() || l.title, text: e.text ?? (l.map?.intro || i?.text || ''), image: e.image !== undefined ? e.image : (l.map?.photo ?? i?.image ?? null) }
  })
  // Cards that came later than the chosen order: at the end
  const at = (l: ServiceLink) => (l.map && order.includes(l.map.slug) ? order.indexOf(l.map.slug) : order.length)
  return order.length ? cards.map((l, k) => ({ l, k })).sort((a, b) => at(a.l) - at(b.l) || a.k - b.k).map((x) => x.l) : cards
}
/** Saves a change on one card. A field that is the Content Map's own again follows the map again. */
export function editCard(c: SiteContent, links: ServiceLink[], slug: string, change: CardEdit): SiteContent {
  const own = serviceCards(c, links, false).find((l) => l.map?.slug === slug)
  if (!own) return c
  const next: CardEdit = { ...c.services.cards?.[slug], ...change }
  if (next.title === own.title) delete next.title
  if (next.text === own.text) delete next.text
  if (next.image !== undefined && (next.image?.url ?? '') === (own.image?.url ?? '')) delete next.image
  const { [slug]: _old, ...rest } = c.services.cards ?? {}
  return { ...c, services: { ...c.services, cards: Object.keys(next).length ? { ...rest, [slug]: next } : rest } }
}

/* ---------------- which reviews and photos are about a service ---------------- */

const stem = (w: string) => w.replace(/(?<=\w{4})(ings?|ers?|es|s)$/, '')
const tokens = (t: string) => new Set(serviceWords(t).map(stem))

/** Tells whether a text is about `service`, by the words that set it apart from the business's other services, its name
 *  and its places ("dental" says nothing at a dental clinic; "implant" does). */
export function aboutService(service: string, others: string[], common: string[]): (text: string) => boolean {
  const mine = [...tokens(service)]
  const rest = new Set([...others.filter((o) => !same(o, service)), ...common].flatMap((o) => [...tokens(o)]))
  const own = mine.filter((w) => w.length >= 3 && !rest.has(w))
  if (own.length) return (t) => {
    const T = tokens(t)
    return own.some((w) => T.has(w))
  }
  // Nothing sets it apart: all of its words together, and only when there are at least two
  return mine.length >= 2 ? (t) => {
    const T = tokens(t)
    return mine.every((w) => T.has(w))
  } : () => false
}
