// supabase/functions/_shared/siteSync.ts
// Website connection (table site_connections): what the WordPress plugin / localocto.php receive on each sync, and the
// hourly call to each connected site so it syncs (planner). Sections are ready-to-insert HTML with their own small CSS.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { articleBody } from '../../../src/lib/site/render.ts'

// deno-lint-ignore no-explicit-any
type Any = any

const esc = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const CSS = `<style data-localocto>
.lo-sec{margin:2.5em 0}.lo-sec h2{margin:0 0 .8em}
.lo-faq details{border:1px solid rgba(0,0,0,.12);border-radius:10px;padding:.9em 1.1em;margin:0 0 .7em;background:rgba(255,255,255,.6)}
.lo-faq summary{cursor:pointer;font-weight:600}.lo-faq details p{margin:.7em 0 0}
.lo-rv-head{display:flex;flex-wrap:wrap;gap:.6em 1.2em;align-items:center;margin:0 0 1em}.lo-rv-head b{font-size:1.3em}
.lo-rv{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:1em}
.lo-rv article{border:1px solid rgba(0,0,0,.12);border-radius:12px;padding:1.1em;background:rgba(255,255,255,.6)}
.lo-stars{color:#f5a623;letter-spacing:2px}.lo-rv p{margin:.6em 0}.lo-rv small{opacity:.7}
.lo-btn{display:inline-block;padding:.55em 1.1em;border-radius:999px;border:1px solid currentColor;text-decoration:none}
.lo-gal{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:.6em}
.lo-gal img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;display:block}
.lo-blog{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:1.2em}
.lo-blog a{text-decoration:none;color:inherit}.lo-blog img{width:100%;aspect-ratio:16/10;object-fit:cover;border-radius:12px;display:block}
.lo-blog h3{margin:.6em 0 .3em}.lo-blog p{margin:0;opacity:.8}
@media(max-width:600px){.lo-gal{grid-template-columns:repeat(2,1fr)}}
</style>`

/** Everything a connected site needs, built fresh on each sync. */
export async function syncPayload(admin: SupabaseClient, businessId: string, blogBase = '/blog') {
  const { data: b } = await admin.from('businesses').select('id, name, phone, review_link, google_rating, google_review_count, website, widget_settings').eq('id', businessId).maybeSingle()
  if (!b) throw new Error('Business not found')
  const ws = ((b.widget_settings as Any) ?? {}) as Any
  const minRating = [3, 4, 5].includes(Number(ws.reviews?.minRating)) ? Number(ws.reviews.minRating) : 4
  const [posts, faqs, reviews, photos] = await Promise.all([
    admin.from('blog_posts').select('slug, title, meta_description, excerpt, body, keyword, image_url, published_at').eq('business_id', businessId).lte('published_at', new Date().toISOString()).order('published_at', { ascending: false }).limit(200),
    admin.from('faqs').select('question, answer').eq('business_id', businessId).order('position').order('created_at').limit(50),
    admin.from('reviews').select('author, rating, text, review_created_at').eq('business_id', businessId).gte('rating', minRating).neq('text', '').order('review_created_at', { ascending: false }).limit(12),
    admin.from('business_photos').select('url, seo_url, seo_description').eq('business_id', businessId).order('created_at', { ascending: false }).limit(24),
  ])

  const items = ((posts.data ?? []) as Any[]).map((p) => {
    const html = articleBody(String(p.body ?? ''))
    const out = {
      slug: String(p.slug),
      title: String(p.title),
      description: String(p.meta_description || p.excerpt || '').slice(0, 300),
      excerpt: String(p.excerpt || p.meta_description || '').slice(0, 500),
      keyword: String(p.keyword ?? ''),
      html,
      image: p.image_url ? String(p.image_url) : '',
      imageAlt: String(p.title),
      publishedAt: String(p.published_at),
      hash: '',
    }
    out.hash = String(hashOf(out.title + out.description + out.html + out.image + out.publishedAt))
    return out
  })

  const fq = (faqs.data ?? []) as Any[]
  const faqHtml = fq.length
    ? `${CSS}<section class="lo-sec lo-faq"><h2>${esc(ws.faq?.title || 'Frequently asked questions')}</h2>${fq.map((f) => `<details><summary>${esc(f.question)}</summary><p>${esc(f.answer)}</p></details>`).join('')}<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: fq.map((f) => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })) }).replace(/</g, '\\u003c')}</script></section>`
    : ''
  const rv = (reviews.data ?? []) as Any[]
  const stars = (n: number) => '★'.repeat(Math.max(0, Math.min(5, Math.round(n))))
  const reviewsHtml = rv.length
    ? `${CSS}<section class="lo-sec lo-reviews"><h2>${esc(ws.reviews?.title || 'What our customers say')}</h2><div class="lo-rv-head">${b.google_rating != null ? `<span><b>${Number(b.google_rating).toFixed(1)}</b> <span class="lo-stars">${stars(Number(b.google_rating))}</span>${b.google_review_count ? ` · ${b.google_review_count} Google reviews` : ''}</span>` : ''}${b.review_link ? `<a class="lo-btn" href="${esc(b.review_link)}" target="_blank" rel="noopener">Write a review</a>` : ''}</div><div class="lo-rv">${rv
        .map((r) => `<article><span class="lo-stars">${stars(Number(r.rating))}</span><p>${esc(String(r.text).slice(0, 400))}${String(r.text).length > 400 ? '…' : ''}</p><small>${esc(r.author || 'Customer')} · Google review</small></article>`)
        .join('')}</div></section>`
    : ''
  const ph = ((photos.data ?? []) as Any[]).filter((p) => p.seo_url || p.url)
  const galleryHtml = ph.length
    ? `${CSS}<section class="lo-sec lo-gallery"><h2>${esc(ws.gallery?.title || 'Gallery')}</h2><div class="lo-gal">${ph.map((p) => `<img src="${esc(p.seo_url || p.url)}" alt="${esc(p.seo_description || b.name)}" loading="lazy">`).join('')}</div></section>`
    : ''
  // Blog list for HTML sites (WordPress has its own); links use the site's blog folder
  const blogHtml = items.length
    ? `${CSS}<section class="lo-sec lo-blog-list"><div class="lo-blog">${items.map((p) => `<a href="${esc(`${blogBase}/${p.slug}/`)}">${p.image ? `<img src="${esc(p.image)}" alt="${esc(p.imageAlt)}" loading="lazy">` : ''}<h3>${esc(p.title)}</h3><p>${esc(p.excerpt)}</p></a>`).join('')}</div></section>`
    : ''

  return {
    ok: true,
    business: { name: b.name, phone: b.phone ?? '', reviewUrl: b.review_link ?? '', website: b.website ?? '' },
    posts: items,
    sections: { faq: faqHtml, reviews: reviewsHtml, gallery: galleryHtml, blog: blogHtml },
    syncEveryMinutes: 60,
    at: new Date().toISOString(),
  }
}

function hashOf(s: string) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return (h >>> 0).toString(16)
}

/** Hourly (planner): call each connected site that the app is sending updates to, so it syncs now. */
export async function pingSites(admin: SupabaseClient) {
  const { data } = await admin.from('site_connections').select('business_id, key, endpoint').eq('enabled', true).not('endpoint', 'is', null).limit(500)
  let ok = 0
  let failed = 0
  for (const c of (data ?? []) as Any[]) {
    const r = await pingSite(admin, c).catch((e) => ({ ok: false, error: String(e) }))
    if (r.ok) ok++
    else failed++
  }
  return { sites: (data ?? []).length, ok, failed }
}

export async function pingSite(admin: SupabaseClient, c: { business_id: string; key: string; endpoint: string }) {
  let error: string | null = null
  try {
    const res = await fetch(c.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'LocalOcto-Sync/1.0' }, body: JSON.stringify({ key: c.key }), signal: AbortSignal.timeout(60_000) })
    if (!res.ok) error = `The website answered ${res.status}`
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  }
  await admin.from('site_connections').update({ last_ping_at: new Date().toISOString(), last_ping_error: error }).eq('business_id', c.business_id)
  return { ok: !error, error }
}
