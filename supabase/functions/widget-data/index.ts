// supabase/functions/widget-data/index.ts
// Public data for the website widgets (public/widget.js): GET ?k=<business public_key>&w=faq|reviews|gallery|blog
// (blog: the article list, or one article with &p=<slug>)
// -> { business: { name, reviewUrl, rating, reviewCount }, settings, items }. No login: public_key is meant to be shared.
// &w=page&p=<path>: one page of the business's website content (page codes) -> { part } (src/lib/site/render.ts PagePart).
// &u=<page address> (sent by widget.js): records that this widget loaded on that page (widget_connections.loaded_*,
// at most every 10 minutes), so the app can show it as connected.

import { adminClient } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { publicPageUrl } from '../_shared/widgetCheck.ts'
import { library, mapPages, serviceData, servicePage } from '../_shared/servicePages.ts'
import { renderPart } from '../../../src/lib/site/render.ts'
import { pageLinks, pageOfCode } from '../../../src/lib/site/pageCodes.ts'
import { serviceLinks } from '../../../src/lib/site/services.ts'
import { serviceSlugs } from '../../../src/lib/site/render.ts'
import { withMapFaqs } from '../../../src/lib/site/live.ts'
import type { SiteContent } from '../../../src/lib/site/types.ts'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'GET') return json({ error: 'Use GET' }, 405)

  const q = new URL(req.url).searchParams
  const key = q.get('k') ?? ''
  const w = (['reviews', 'gallery', 'blog', 'page'] as const).find((x) => x === q.get('w')) ?? 'faq'
  if (!/^[a-f0-9]{24}$/.test(key)) return json({ error: 'Widget not found' }, 404)

  const admin = adminClient()
  const { data: b } = await admin
    .from('businesses')
    .select('id, name, review_link, google_rating, google_review_count, widget_settings, widget_seen, website')
    .eq('public_key', key)
    .maybeSingle()
  if (!b) return json({ error: 'Widget not found' }, 404)

  // Remember that this widget is live on a website (Profile optimization → Website code); at most once an hour
  const seen = ((b.widget_seen as Any) ?? {}) as Record<string, string>
  if (!seen[w] || Date.now() - new Date(seen[w]).getTime() > 3_600_000)
    await admin.from('businesses').update({ widget_seen: { ...seen, [w]: new Date().toISOString() } }).eq('id', b.id)

  // The widget loaded on a page: remember where and when (Website → widget status)
  const page = publicPageUrl(q.get('u'))
  const path = (q.get('p') ?? '').toLowerCase().replace(/^\/+|\/+$/g, '')
  if (w === 'page' && !/^[a-z0-9][a-z0-9/-]{0,90}$/.test(path)) return json({ error: 'Page not found' }, 404)
  const code = w === 'page' ? `page:${path}` : w
  const bare = (u: string) => {
    try {
      return new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.toLowerCase().replace(/^www\./, '')
    } catch {
      return ''
    }
  }
  // Only addresses on the client's own website count for links and the Content Map
  const theirs = (u: unknown) => !!b.website && !!u && bare(String(u)) === bare(String(b.website))
  let firstSeen = false
  const record = async () => {
    if (!page) return
    const { data: wc } = await admin.from('widget_connections').select('loaded_at, loaded_url').eq('business_id', b.id).eq('widget', code).maybeSingle()
    if (!wc?.loaded_at || wc.loaded_url !== page || Date.now() - new Date(wc.loaded_at).getTime() > 600_000) {
      firstSeen = wc?.loaded_url !== page
      const now = new Date().toISOString()
      await admin.from('widget_connections').upsert({ business_id: b.id, widget: code, loaded_at: now, loaded_url: page, updated_at: now }, { onConflict: 'business_id,widget' })
    }
  }
  if (w !== 'page') await record()

  const settings = ((b.widget_settings as Any) ?? {})[w] ?? {}
  const business = { name: b.name, reviewUrl: b.review_link || '', rating: b.google_rating != null ? Number(b.google_rating) : null, reviewCount: b.google_review_count ?? null }
  const cache = { 'Cache-Control': 'public, max-age=300' }

  if (w === 'page') {
    const [{ data: site }, { data: rows }, { data: seen }] = await Promise.all([
      admin.from('business_sites').select('content').eq('business_id', b.id).maybeSingle(),
      admin.from('site_pages').select('slug, row_id, content').eq('business_id', b.id),
      admin.from('widget_connections').select('widget, page_url, loaded_url').eq('business_id', b.id),
    ])
    const c = site?.content as SiteContent | undefined
    if (!c?.brand) return json({ error: 'Page not found' }, 404)
    const pages = (rows ?? []) as { slug: string; row_id: string; content: Any }[]
    const maps = mapPages(pages)
    const found = pageOfCode(c, maps, path)
    if (!found) return json({ error: 'Page not found' }, 404)
    await record() // only codes that show something count as connected
    // Where the other codes are on the website: the pages link to each other
    const at: Record<string, string> = {}
    for (const x of (seen ?? []) as Any[]) {
      const u = [x.loaded_url, x.page_url].find(theirs)
      if (u) at[String(x.widget).replace(/^page:/, '')] = String(u)
    }
    const { links } = serviceLinks(c, maps, serviceSlugs(c))
    const titles = links.map((l) => l.title)
    if (found.link && found.page.kind === 'service') {
      const row = found.link.map ? pages.find((p) => p.slug === found.link!.map!.slug) : undefined
      found.page.page = await servicePage(admin, b.id, c, titles, found.link.title, row)
      // The service's page is on the website now: the Content Map gets its address when it has none
      if (row && firstSeen && theirs(page)) await admin.from('content_map_rows').update({ page_url: page }).eq('id', row.row_id).eq('page_url', '')
    } else if (path === 'services' && links.some((l) => l.index < 0)) {
      const lib = await library(admin, b.id)
      for (const l of links) if (l.index < 0 && l.map) l.map.photo = serviceData(c, titles, l.title, lib).photos[0] ?? null
    }
    const part = renderPart(c, { page: found.page, services: maps, canonical: theirs(page) ? page : undefined, links: pageLinks(c, maps, at), siteFont: ((b.widget_settings as Any) ?? {}).pages?.font === 'site' })
    return json({ part }, 200, cache)
  }

  if (w === 'faq') {
    // The FAQ list, then the Content Map's answered questions that aren't in it (the same ones a Local Octo website shows)
    const [{ data }, { data: map }] = await Promise.all([
      admin.from('faqs').select('question, answer').eq('business_id', b.id).order('position').order('created_at').limit(50),
      admin.from('content_map_items').select('text, answer').eq('business_id', b.id).eq('kind', 'question').neq('answer', '').order('created_at').limit(100),
    ])
    return json({ business, settings, items: withMapFaqs(data ?? [], map ?? []).slice(0, 50) }, 200, cache)
  }

  if (w === 'blog') {
    const slug = (q.get('p') ?? '').toLowerCase()
    if (slug) {
      if (!/^[a-z0-9-]{1,90}$/.test(slug)) return json({ error: 'Article not found' }, 404)
      const { data } = await admin.from('blog_posts').select('slug, title, meta_description, body, image_url, published_at').eq('business_id', b.id).eq('slug', slug).lte('published_at', new Date().toISOString()).maybeSingle()
      if (!data) return json({ business, settings, error: 'Article not found' }, 404)
      return json({ business, settings, post: data }, 200, cache)
    }
    const count = Math.min(60, Math.max(3, Number(settings.count) || 12))
    const { data } = await admin.from('blog_posts').select('slug, title, excerpt, image_url, published_at').eq('business_id', b.id).lte('published_at', new Date().toISOString()).order('published_at', { ascending: false }).limit(count)
    return json({ business, settings, items: data ?? [] }, 200, cache)
  }

  if (w === 'gallery') {
    const count = Math.min(48, Math.max(1, Number(settings.count) || 12))
    const { data } = await admin.from('business_photos').select('url, width, height, seo_description, notes').eq('business_id', b.id).order('created_at', { ascending: false }).limit(count + 60)
    // Photos marked as not usable stay off the website
    const items = ((data ?? []) as Any[]).filter((p) => p.notes?.usable !== false).slice(0, count).map((p) => ({ url: p.url, width: p.width, height: p.height, alt: p.seo_description || p.notes?.caption || '' }))
    return json({ business, settings, items }, 200, cache)
  }

  const minRating = [3, 4, 5].includes(Number(settings.minRating)) ? Number(settings.minRating) : 4
  const count = Math.min(24, Math.max(3, Number(settings.count) || 6))
  const { data } = await admin
    .from('reviews')
    .select('author, author_photo_url, avatar_color, rating, text, review_created_at')
    .eq('business_id', b.id)
    .gte('rating', minRating)
    .neq('text', '')
    .order('review_created_at', { ascending: false })
    .limit(count)
  return json({ business, settings, items: data ?? [] }, 200, cache)
})
