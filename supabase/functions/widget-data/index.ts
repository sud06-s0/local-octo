// supabase/functions/widget-data/index.ts
// Public data for the website widgets (public/widget.js): GET ?k=<business public_key>&w=faq|reviews|gallery|blog
// (blog: the article list, or one article with &p=<slug>)
// -> { business: { name, reviewUrl, rating, reviewCount }, settings, items }. No login: public_key is meant to be shared.
// &u=<page address> (sent by widget.js): records that this widget loaded on that page (widget_connections.loaded_*,
// at most every 10 minutes), so the app can show it as connected.

import { adminClient } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { publicPageUrl } from '../_shared/widgetCheck.ts'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'GET') return json({ error: 'Use GET' }, 405)

  const q = new URL(req.url).searchParams
  const key = q.get('k') ?? ''
  const w = (['reviews', 'gallery', 'blog'] as const).find((x) => x === q.get('w')) ?? 'faq'
  if (!/^[a-f0-9]{24}$/.test(key)) return json({ error: 'Widget not found' }, 404)

  const admin = adminClient()
  const { data: b } = await admin
    .from('businesses')
    .select('id, name, review_link, google_rating, google_review_count, widget_settings, widget_seen')
    .eq('public_key', key)
    .maybeSingle()
  if (!b) return json({ error: 'Widget not found' }, 404)

  // Remember that this widget is live on a website (Profile optimization → Website code); at most once an hour
  const seen = ((b.widget_seen as Any) ?? {}) as Record<string, string>
  if (!seen[w] || Date.now() - new Date(seen[w]).getTime() > 3_600_000)
    await admin.from('businesses').update({ widget_seen: { ...seen, [w]: new Date().toISOString() } }).eq('id', b.id)

  // The widget loaded on a page: remember where and when (Website → widget status)
  const page = publicPageUrl(q.get('u'))
  if (page) {
    const { data: wc } = await admin.from('widget_connections').select('loaded_at, loaded_url').eq('business_id', b.id).eq('widget', w).maybeSingle()
    if (!wc?.loaded_at || wc.loaded_url !== page || Date.now() - new Date(wc.loaded_at).getTime() > 600_000) {
      const now = new Date().toISOString()
      await admin.from('widget_connections').upsert({ business_id: b.id, widget: w, loaded_at: now, loaded_url: page, updated_at: now }, { onConflict: 'business_id,widget' })
    }
  }

  const settings = ((b.widget_settings as Any) ?? {})[w] ?? {}
  const business = { name: b.name, reviewUrl: b.review_link || '', rating: b.google_rating != null ? Number(b.google_rating) : null, reviewCount: b.google_review_count ?? null }
  const cache = { 'Cache-Control': 'public, max-age=300' }

  if (w === 'faq') {
    const { data } = await admin.from('faqs').select('question, answer').eq('business_id', b.id).order('position').order('created_at').limit(50)
    return json({ business, settings, items: data ?? [] }, 200, cache)
  }

  if (w === 'blog') {
    const slug = (q.get('p') ?? '').toLowerCase()
    if (slug) {
      if (!/^[a-z0-9-]{1,90}$/.test(slug)) return json({ error: 'Article not found' }, 404)
      const { data } = await admin.from('blog_posts').select('slug, title, meta_description, body, image_url, published_at').eq('business_id', b.id).eq('slug', slug).maybeSingle()
      if (!data) return json({ business, settings, error: 'Article not found' }, 404)
      return json({ business, settings, post: data }, 200, cache)
    }
    const count = Math.min(60, Math.max(3, Number(settings.count) || 12))
    const { data } = await admin.from('blog_posts').select('slug, title, excerpt, image_url, published_at').eq('business_id', b.id).lte('published_at', new Date().toISOString()).order('published_at', { ascending: false }).limit(count)
    return json({ business, settings, items: data ?? [] }, 200, cache)
  }

  if (w === 'gallery') {
    const count = Math.min(48, Math.max(1, Number(settings.count) || 12))
    const { data } = await admin.from('business_photos').select('url, width, height').eq('business_id', b.id).order('created_at', { ascending: false }).limit(count)
    return json({ business, settings, items: data ?? [] }, 200, cache)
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
