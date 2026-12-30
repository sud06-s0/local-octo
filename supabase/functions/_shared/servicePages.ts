// supabase/functions/_shared/servicePages.ts
// What a service's page adds to the website's own text: its Content Map page, facts, answers, areas, photos and reviews.
// Used by hosting (our websites, the editor) and widget-data (page codes on clients' own websites).
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { ServicePage } from '../../../src/lib/site/render.ts'
import { aboutService, serviceName, type MapPage, type ServiceLink } from '../../../src/lib/site/services.ts'
import type { SiteContent } from '../../../src/lib/site/types.ts'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

/* What is written, rewritten or deleted waits in the page's row until "Sync with website":
 *   content.draft = the text that waits · content.fresh = was never on the website · content.gone = is taken off by the sync */
type PageRow = { slug: string; content: Any }
/** content.map = the page was synced from the Content Map ("Sync with website" there) and shows only this: what the
 *  service's card had at that sync. rows = the card's rows, key = what the text was written from. */
export interface MapCopy {
  rows: string[]
  key: string
  facts: string[]
  faqs: { q: string; a: string }[]
  areas: string[]
  photos: string[]
  reviews: string[]
}
const plain = (c: Any): Any => {
  const { draft: _d, fresh: _f, gone: _g, ...rest } = c
  return rest
}
/** The pages as they will be after the sync. */
export const nextPages = <T extends PageRow>(pages: T[]): T[] => pages.filter((p) => !p.content?.gone).map((p) => ({ ...p, content: p.content?.draft ? plain(p.content.draft) : plain(p.content ?? {}) }))

/** site_pages as the menus and the matching with the website's own service cards need them: only pages that are online. */
export const mapPages = (pages: PageRow[]): MapPage[] =>
  // Always in the same order: of several pages of one service it is always the same one that stays
  pages.filter((p) => !p.content?.fresh).sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0)).map((p) => ({ slug: p.slug, title: serviceName(String(p.content?.label || p.content?.service || p.content?.nav || p.slug)), service: String(p.content?.service ?? ''), intro: String(p.content?.intro ?? ''), ...(p.content?.map ? { synced: true, rows: (p.content.map.rows ?? []) as string[] } : {}), ...(p.content?.apart ? { apart: true } : {}), ...(p.content?.card ? { card: String(p.content.card) } : {}) }))

/** The business's photos and good reviews, to find the ones about a service. */
export async function library(admin: SupabaseClient, businessId: string) {
  const [{ data: photos }, { data: reviews }] = await Promise.all([
    admin.from('business_photos').select('id, url, seo_url, seo_description, notes').eq('business_id', businessId).order('created_at', { ascending: false }).limit(300),
    admin.from('reviews').select('id, author, author_photo_url, rating, text, review_created_at').eq('business_id', businessId).gte('rating', 4).neq('text', '').order('review_created_at', { ascending: false }).limit(300),
  ])
  return { photos: ((photos ?? []) as Any[]).filter((p) => p.notes?.usable !== false), reviews: (reviews ?? []) as Any[] }
}
const dayOf = (iso: string) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '')

/** Photos (own = how many really show the service; then the others, up to 5) and reviews about one service. */
export function serviceData(content: SiteContent, all: string[], service: string, lib: Awaited<ReturnType<typeof library>>, linked: { photos: Set<string>; reviews: Set<string> } = { photos: new Set(), reviews: new Set() }) {
  const b = content.brand
  const about = aboutService(service, all, [b?.name ?? '', b?.city ?? '', ...(content.areas?.places ?? [])])
  const shows = (p: Any) => about(`${p.seo_description ?? ''} ${p.notes?.caption ?? ''} ${(p.notes?.tags ?? []).join(' ')}`)
  const mine = [...lib.photos.filter((p) => linked.photos.has(p.id)), ...lib.photos.filter((p) => !linked.photos.has(p.id) && shows(p))].slice(0, 9)
  const pics = mine.length < 5 ? [...mine, ...lib.photos.filter((p) => !mine.includes(p)).slice(0, 5 - mine.length)] : mine
  const revs = [...lib.reviews.filter((r) => linked.reviews.has(r.id)), ...lib.reviews.filter((r) => !linked.reviews.has(r.id) && about(String(r.text)))].slice(0, 8)
  return {
    photos: ofPhotos(pics, service),
    own: mine.length,
    reviews: ofReviews(revs),
  }
}

/** The photo of each service's card: the first one chosen for it in the Content Map, else one about it; two cards don't
 *  show the same one while there is another. */
export function cardPhotos(content: SiteContent, links: ServiceLink[], pages: PageRow[], lib: Awaited<ReturnType<typeof library>>) {
  const used = new Set<string>()
  const all = links.map((l) => l.title)
  for (const l of links) {
    if (!l.map || (l.index >= 0 && !l.map.synced)) continue
    const ids = ((pages.find((p) => p.slug === l.map!.slug)?.content?.map as MapCopy | undefined)?.photos ?? []).map(String)
    const mine = ofPhotos(ids.map((id) => lib.photos.find((p) => p.id === id)).filter((x): x is Any => !!x), l.title)
    const pics = [...mine, ...serviceData(content, all, l.title, lib).photos]
    l.map.photo = pics.find((p) => !used.has(p.url)) ?? pics[0] ?? null
    if (l.map.photo) used.add(l.map.photo.url)
  }
}

const ofReviews = (list: Any[]) => list.map((r) => ({ author: String(r.author ?? 'Customer'), photo: String(r.author_photo_url ?? ''), date: dayOf(r.review_created_at), rating: Number(r.rating) || 5, text: String(r.text) }))
const ofPhotos = (list: Any[], service: string) => list.map((p) => ({ url: String(p.seo_url || p.url), alt: String(p.seo_description || p.notes?.caption || service) }))
/** The photos and reviews chosen in the Content Map, in that order. */
async function chosen(admin: SupabaseClient, businessId: string, m: MapCopy, service: string) {
  const [{ data: ph }, { data: rv }] = await Promise.all([
    m.photos.length ? admin.from('business_photos').select('id, url, seo_url, seo_description, notes').eq('business_id', businessId).in('id', m.photos) : Promise.resolve({ data: [] }),
    m.reviews.length ? admin.from('reviews').select('id, author, author_photo_url, rating, text, review_created_at').eq('business_id', businessId).in('id', m.reviews) : Promise.resolve({ data: [] }),
  ])
  const order = (ids: string[], list: Any[]) => ids.map((id) => list.find((x) => x.id === id)).filter((x): x is Any => !!x)
  const photos = ofPhotos(order(m.photos, (ph ?? []) as Any[]), service)
  return { photos, own: photos.length, reviews: ofReviews(order(m.reviews, (rv ?? []) as Any[])) }
}

/** What one service's page adds to the website's own text: the Content Map row's written page, facts, answers and areas,
 *  and the photos and reviews about it. p = its page from the Content Map (undefined: it has none yet). */
export async function servicePage(admin: SupabaseClient, businessId: string, content: SiteContent, all: string[], service: string, p?: { slug: string; row_id: string; content: Any }, lib?: Awaited<ReturnType<typeof library>>): Promise<ServicePage> {
  const map = p?.content?.map as MapCopy | undefined
  const [{ data: row }, { data: items }] = p
    ? await Promise.all([
        admin.from('content_map_rows').select('keyword, gbp_service, target_areas, cta_label, cta_url').eq('id', p.row_id).maybeSingle(),
        admin.from('content_map_items').select('kind, text, answer, review_id, photo_id').eq('row_id', p.row_id),
      ])
    : [{ data: null }, { data: [] }]
  const c = p?.content ?? {}
  const its = (items ?? []) as Any[]
  const d = map ? await chosen(admin, businessId, map, service) : serviceData(content, all, service, lib ?? (await library(admin, businessId)), { photos: new Set(its.filter((i) => i.photo_id).map((i) => String(i.photo_id))), reviews: new Set(its.filter((i) => i.review_id).map((i) => String(i.review_id))) })
  return {
    slug: p?.slug ?? '',
    service: map ? service : String(c.service || row?.gbp_service || service),
    areas: map?.areas ?? ((row?.target_areas ?? []) as string[]),
    title: String(c.title ?? ''),
    meta: String(c.meta ?? ''),
    h1: String(c.h1 ?? ''),
    intro: String(c.intro ?? ''),
    sections: ((c.sections ?? []) as Any[]).map((x) => ({ heading: String(x.heading ?? ''), body: String(x.body ?? '') })).filter((x) => x.heading && x.body),
    beats: String(c.beats ?? ''),
    facts: map?.facts ?? its.filter((i) => i.kind === 'fact').map((i) => String(i.text)),
    faqs: map?.faqs ?? its.filter((i) => i.kind === 'question' && String(i.answer ?? '').trim()).map((i) => ({ q: String(i.text), a: String(i.answer) })),
    ...d,
    ...(map ? { only: true } : {}),
    cta: row?.cta_url || row?.cta_label ? { label: String(row?.cta_label || 'Enquire now'), url: String(row?.cta_url ?? '') } : null,
  }
}
