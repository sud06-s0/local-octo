// src/lib/site/pageCodes.ts
// Page codes for a client's own website: which pages there are, and what a code's data-page means. The code is
//   <div data-localocto="page" data-page="<path>" data-key="…"></div> + widget.js
// A path never changes once pasted: services keep /services/<slug> also after they got a Content Map page (services.ts).
import { norm, serviceWords } from '../../../supabase/functions/_shared/onboardingRules'
import { OLD_POLICY_SLUG, POLICY_LABEL, POLICY_SLUG, policyTaken } from './policy'
import { PAGE_SLUG, serviceSlugs, type SitePage } from './render'
import { serviceLinks, type MapPage, type ServiceLink } from './services'
import { SECTION_LABELS, type SiteContent } from './types'

export interface PageCode {
  path: string
  label: string
  group: 'pages' | 'services'
}
/** Gallery, Reviews, FAQ and Blog have their own widget codes. */
const SECTION_PAGES = ['about', 'services', 'areas', 'news', 'contact'] as const

export function pageCodes(c: SiteContent, maps: MapPage[]): PageCode[] {
  const { links } = serviceLinks(c, maps, serviceSlugs(c))
  const has: Record<(typeof SECTION_PAGES)[number], boolean> = { about: c.about.paragraphs.length > 0, services: links.length > 0, areas: c.areas.places.length > 0, news: c.news.items.length > 0, contact: true }
  return [
    ...SECTION_PAGES.filter((id) => has[id]).map((id): PageCode => ({ path: PAGE_SLUG[id], label: id === 'news' ? 'Latest updates' : SECTION_LABELS[id], group: 'pages' })),
    ...(c.customPages ?? []).map((p): PageCode => ({ path: p.slug, label: p.title, group: 'pages' })),
    ...(!policyTaken(c) ? [{ path: POLICY_SLUG, label: POLICY_LABEL, group: 'pages' } as PageCode] : []),
    ...links.map((l): PageCode => ({ path: codePath(c, l), label: l.title, group: 'services' })),
  ]
}
const codePath = (c: SiteContent, l: ServiceLink) => (l.index >= 0 ? `services/${serviceSlugs(c)[l.index]}` : l.href.slice(1))

/** The page of a code, or null when it isn't there any more. link = the service, for its live data. */
export function pageOfCode(c: SiteContent, maps: MapPage[], path: string): { page: SitePage; link?: ServiceLink } | null {
  const at = path.toLowerCase().replace(/^\/+|\/+$/g, '')
  const id = SECTION_PAGES.find((x) => PAGE_SLUG[x] === at)
  if (id) return { page: { kind: 'section', id } }
  if ((c.customPages ?? []).some((p) => p.slug === at)) return { page: { kind: 'custom', slug: at } }
  if (at === POLICY_SLUG || at === OLD_POLICY_SLUG) return { page: { kind: 'policy' } }
  const { links, forward } = serviceLinks(c, maps, serviceSlugs(c), true)
  const href = forward[`/${at}`] ?? `/${at}`
  // A service renamed a little after its code was pasted: found again by its words
  const w = serviceWords(at.replace(/^services\//, '').replace(/-/g, ' '))
  const link = links.find((l) => l.href === href) ?? (at.startsWith('services/') ? links.find((l) => norm(l.title) !== '' && w.length > 0 && w.every((x) => serviceWords(l.title).includes(x))) : undefined)
  return link ? { page: { kind: 'service', index: link.index, page: null }, link } : null
}
/** Links between the pages: from the addresses the codes were seen at (path → address) to the hrefs the pages use. */
export function pageLinks(c: SiteContent, maps: MapPage[], seen: Record<string, string>): Record<string, string> {
  const { forward } = serviceLinks(c, maps, serviceSlugs(c))
  const out: Record<string, string> = {}
  for (const [path, url] of Object.entries(seen)) {
    out[`/${path}`] = url
    if (forward[`/${path}`]) out[forward[`/${path}`]] = url
  }
  return out
}
