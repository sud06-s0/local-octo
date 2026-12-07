// supabase/functions/_shared/siteCheck.ts
// Website & AI SEO check for the audit: reads the business website (homepage + a few key pages) the way Google and
// AI tools do, compares it with the Google profile and the audit keywords, and returns rows of
// { item, current, recommended } plus ready-to-paste fixes (schema code; better title/meta/H1 written by Groq).
// Optional secret: PAGESPEED_API_KEY (Google PageSpeed Insights; works without a key at a low daily limit).

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

export interface SiteInput {
  url: string
  name: string
  address: string
  city: string
  phone: string
  category: string
  keywords: string[]
  lat: number | null
  lng: number | null
  rating: number | null
  reviewCount: number | null
  hours: [string, string, string][]
  description: string
}

export type RowStatus = 'ok' | 'warn' | 'fail' | 'unknown'
export interface SiteRow {
  key: string
  label: string
  status: RowStatus
  current: string
  recommended: string
  code?: string
  /** Exact text to paste (shown with a Copy button) */
  copy?: string
  widget?: 'faq' | 'reviews'
}
export interface SiteReport {
  url: string
  finalUrl: string
  reachable: boolean
  error: string
  score: number
  pagesChecked: number
  rows: SiteRow[]
  pagespeed: { performance: number | null; seo: number | null; lcp: string; cls: string } | null
}

const UA = 'Mozilla/5.0 (compatible; LocalOctoAudit/1.0; +https://review.localocto.com)'
const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended']

async function get(url: string, ms = 10_000): Promise<{ ok: boolean; status: number; url: string; text: string }> {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,*/*' }, redirect: 'follow', signal: AbortSignal.timeout(ms) })
    const text = (await r.text()).slice(0, 1_500_000)
    return { ok: r.ok, status: r.status, url: r.url || url, text }
  } catch {
    return { ok: false, status: 0, url, text: '' }
  }
}

const decode = (s: string) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
const clean = (s: string) => decode(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
const attr = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  return decode(m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim()
}
const meta = (html: string, key: string) => {
  const tag = [...html.matchAll(/<meta\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi)].map((m) => m[0]).find((t) => new RegExp(`(name|property)\\s*=\\s*["']${key}["']`, 'i').test(t))
  return tag ? attr(tag, 'content') : ''
}
const digits = (s: string) => s.replace(/\D/g, '')

/** All JSON-LD blocks, flattened to a list of objects (with @graph expanded). */
function jsonLd(html: string): { items: Any[]; errors: number } {
  const items: Any[] = []
  let errors = 0
  for (const m of html.matchAll(/<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const v = JSON.parse(m[1].trim())
      const push = (x: Any) => {
        if (!x || typeof x !== 'object') return
        if (Array.isArray(x)) return x.forEach(push)
        if (Array.isArray(x['@graph'])) x['@graph'].forEach(push)
        items.push(x)
      }
      push(v)
    } catch {
      errors++
    }
  }
  return { items, errors }
}
const types = (x: Any): string[] => (Array.isArray(x['@type']) ? x['@type'] : [x['@type']]).filter(Boolean).map(String)

const LOCAL_TYPES = /LocalBusiness|Organization|School|College|Dentist|Restaurant|Store|HealthClub|Salon|Hotel|Clinic|Physician|Repair|Dealer|Agency|Service/i

function schemaTypeFor(category: string): string {
  const c = category.toLowerCase()
  if (/college|school|academy|institute|university|coaching|tutor/.test(c)) return 'EducationalOrganization'
  if (/dent/.test(c)) return 'Dentist'
  if (/gym|fitness|yoga/.test(c)) return 'HealthClub'
  if (/restaurant|cafe|food|bakery/.test(c)) return 'Restaurant'
  if (/salon|beauty|spa|barber/.test(c)) return 'BeautySalon'
  if (/hotel|resort|lodge/.test(c)) return 'Hotel'
  if (/car|auto|bike|garage/.test(c)) return 'AutoRepair'
  if (/clinic|hospital|doctor|medical/.test(c)) return 'MedicalClinic'
  return 'LocalBusiness'
}

/** Ready-to-paste LocalBusiness schema from the Google profile data. */
export function schemaCode(s: SiteInput, finalUrl: string): string {
  const byDay = new Map<string, { opens: string; closes: string; days: string[] }>()
  for (const [day, opens, closes] of s.hours) {
    const k = `${opens}-${closes}`
    const cur = byDay.get(k) ?? { opens, closes, days: [] }
    cur.days.push(day)
    byDay.set(k, cur)
  }
  const data: Any = {
    '@context': 'https://schema.org',
    '@type': schemaTypeFor(s.category),
    name: s.name,
    url: finalUrl || s.url,
    ...(s.phone ? { telephone: s.phone } : {}),
    ...(s.address ? { address: { '@type': 'PostalAddress', streetAddress: s.address, ...(s.city ? { addressLocality: s.city } : {}), addressCountry: 'IN' } } : {}),
    ...(s.lat != null && s.lng != null ? { geo: { '@type': 'GeoCoordinates', latitude: s.lat, longitude: s.lng } } : {}),
    ...(byDay.size ? { openingHoursSpecification: [...byDay.values()].map((h) => ({ '@type': 'OpeningHoursSpecification', dayOfWeek: h.days, opens: h.opens, closes: h.closes })) } : {}),
    ...(s.rating != null && s.reviewCount ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: s.rating, reviewCount: s.reviewCount } } : {}),
    ...(s.description ? { description: s.description.slice(0, 300) } : {}),
  }
  return `<script type="application/ld+json">\n${JSON.stringify(data, null, 2)}\n</script>`
}

async function pagespeed(url: string): Promise<SiteReport['pagespeed']> {
  const q = new URLSearchParams({ url, strategy: 'mobile' })
  q.append('category', 'performance')
  q.append('category', 'seo')
  const key = Deno.env.get('PAGESPEED_API_KEY')
  if (key) q.set('key', key)
  try {
    const r = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${q}`, { signal: AbortSignal.timeout(50_000) })
    if (!r.ok) {
      console.error('pagespeed', r.status, (await r.text().catch(() => '')).slice(0, 300))
      return null
    }
    const b = await r.json()
    const cat = b.lighthouseResult?.categories ?? {}
    const audits = b.lighthouseResult?.audits ?? {}
    const pct = (v: unknown) => (typeof v === 'number' ? Math.round(v * 100) : null)
    return {
      performance: pct(cat.performance?.score),
      seo: pct(cat.seo?.score),
      lcp: audits['largest-contentful-paint']?.displayValue ?? '',
      cls: audits['cumulative-layout-shift']?.displayValue ?? '',
    }
  } catch (e) {
    console.error('pagespeed', String(e)) // usually the 50 s limit on slow sites
    return null
  }
}

/** Is the path blocked for this user agent in robots.txt? (simple, enough for "Disallow: /") */
function blocked(robots: string, agent: string): boolean {
  let applies = false
  let star = false
  let blockedAgent: boolean | null = null
  let blockedStar = false
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim()
    const [k, ...rest] = line.split(':')
    const v = rest.join(':').trim()
    if (/^user-agent$/i.test(k)) {
      applies = v.toLowerCase() === agent.toLowerCase()
      star = v === '*'
      if (applies && blockedAgent === null) blockedAgent = false
    } else if (/^disallow$/i.test(k) && v === '/') {
      if (applies) blockedAgent = true
      if (star) blockedStar = true
    } else if (/^allow$/i.test(k) && v === '/' && applies) {
      blockedAgent = false
    }
  }
  return blockedAgent ?? blockedStar
}

type Writer = (prompt: string) => Promise<string>

export async function checkSite(s: SiteInput, write: Writer | null): Promise<SiteReport> {
  let url = s.url.trim()
  if (!url) return { url: '', finalUrl: '', reachable: false, error: 'No website on the Google profile.', score: 0, pagesChecked: 0, rows: [], pagespeed: null }
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`

  const speedP = pagespeed(url)
  const home = await get(url, 15_000)
  if (!home.ok || !home.text) {
    return { url, finalUrl: home.url, reachable: false, error: home.status ? `The website answered with error ${home.status}.` : 'The website could not be opened.', score: 0, pagesChecked: 0, rows: [], pagespeed: await speedP }
  }
  const finalUrl = home.url
  const origin = new URL(finalUrl).origin
  const html = home.text

  // A few key internal pages (contact, about, services, FAQ, blog) for NAP, FAQs, reviews and posts
  const links = [...html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({ href: m[1], text: clean(m[2]).toLowerCase() }))
  const internal = new Map<string, string>()
  for (const l of links) {
    try {
      const u = new URL(l.href, finalUrl)
      if (u.origin !== origin || /\.(pdf|jpe?g|png|webp|gif|zip|docx?)$/i.test(u.pathname)) continue
      const key = `${u.origin}${u.pathname}`.replace(/\/$/, '')
      if (key !== finalUrl.replace(/\/$/, '') && /contact|about|service|course|faq|blog|news|review|testimonial|gallery|admission|branch|location/i.test(`${u.pathname} ${l.text}`)) internal.set(key, u.href)
    } catch {
      // skip bad links
    }
  }
  const extraPages = (await Promise.all([...internal.values()].slice(0, 6).map((u) => get(u, 8_000)))).filter((p) => p.ok && p.text)
  const allHtml = [html, ...extraPages.map((p) => p.text)].join('\n')

  const [robotsR, llmsR, sitemapR] = await Promise.all([get(`${origin}/robots.txt`, 6_000), get(`${origin}/llms.txt`, 6_000), get(`${origin}/sitemap.xml`, 6_000)])

  // ---- homepage basics
  const title = clean(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '')
  const desc = meta(html, 'description')
  // The page as visitors see it: without scripts, styles and comments. Wix and similar builders also keep a copy of
  // the page inside a script, so an H1 there (with its schema code) must not be read as the heading.
  const visible = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>|<template[\s\S]*?<\/template>|<!--[\s\S]*?-->/gi, ' ')
  const h1s = [...visible.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => clean(m[1])).filter(Boolean)
  const body = clean(visible)
  const words = body ? body.split(' ').length : 0
  const canonicalTag = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => /rel\s*=\s*["']canonical["']/i.test(t))
  const canonical = canonicalTag ? attr(canonicalTag, 'href') : ''
  const robotsMeta = meta(html, 'robots')
  const viewport = meta(html, 'viewport')
  const ogImage = meta(html, 'og:image')
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0])
  const noAlt = imgs.filter((t) => !attr(t, 'alt')).length

  // ---- schema
  const ld = jsonLd(allHtml)
  const allTypes = [...new Set(ld.items.flatMap(types))]
  const biz = ld.items.find((x) => types(x).some((t) => LOCAL_TYPES.test(t)))
  const missingFields = biz ? ['address', 'telephone', 'openingHoursSpecification', 'geo', 'url'].filter((f) => !biz[f] && !(f === 'openingHoursSpecification' && biz.openingHours)) : []
  const hasFaqSchema = allTypes.some((t) => /FAQPage/i.test(t))
  const hasRatingSchema = ld.items.some((x) => x.aggregateRating || types(x).some((t) => /Review|AggregateRating/i.test(t)))

  // ---- page features
  const lower = allHtml.toLowerCase()
  const faqDetected = hasFaqSchema || /frequently asked|faq|<details\b/i.test(allHtml)
  const reviewsDetected = hasRatingSchema || /testimonial|google review|what (our|people) say|customer review|elfsight|trustindex|reviews?-widget/i.test(lower)
  const galleryDetected = imgs.length >= 8 || /gallery|lightbox|carousel|swiper|slick/i.test(lower)
  const postsDetected = /\/(blog|news|posts?|articles?|updates)\b/i.test(lower) || /<article\b/i.test(allHtml)
  const mapsEmbed = /google\.[a-z.]+\/maps|maps\.google|goo\.gl\/maps|maps\.app\.goo\.gl/i.test(lower)
  const telLink = /href\s*=\s*["']tel:/i.test(allHtml)

  // ---- NAP vs Google profile
  const siteDigits = digits(allHtml)
  const phoneTail = digits(s.phone).slice(-10)
  const phoneMatch = phoneTail ? siteDigits.includes(phoneTail) : null
  const nameWords = s.name.toLowerCase().replace(/\(.*?\)/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 2)
  const nameMatch = nameWords.length ? nameWords.filter((w) => lower.includes(w)).length >= Math.ceil(nameWords.length * 0.6) : null
  const pin = s.address.match(/\b\d{6}\b/)?.[0]
  const addrMatch = pin ? lower.includes(pin) : s.city ? lower.includes(s.city.toLowerCase()) : null

  // ---- keywords
  const kw = s.keywords.map((k) => {
    const terms = k.toLowerCase().split(/\s+/).filter((w) => w.length > 2 && !['near', 'best', 'top', 'the', 'and', 'for'].includes(w))
    const has = (t: string) => terms.length > 0 && terms.every((w) => t.toLowerCase().includes(w))
    return { keyword: k, title: has(title), h1: has(h1s.join(' ')), body: has(body) }
  })

  // ---- robots / llms / sitemap
  const robotsTxt = robotsR.ok ? robotsR.text : ''
  const blockedBots = robotsTxt ? AI_BOTS.filter((b) => blocked(robotsTxt, b)) : []
  const googleBlocked = robotsTxt ? blocked(robotsTxt, 'Googlebot') : false
  const llms = llmsR.ok && !/<html/i.test(llmsR.text.slice(0, 500)) && llmsR.text.trim().length > 20
  const sitemap = (sitemapR.ok && /<urlset|<sitemapindex/i.test(sitemapR.text)) || /sitemap:/i.test(robotsTxt)
  const noindex = /noindex/i.test(robotsMeta)

  // ---- better title / meta / H1 (Groq)
  // Which of title / meta / H1 need new text
  const titleOk = !!title && title.length >= 25 && title.length <= 65 && kw.some((k) => k.title)
  const metaOk = !!desc && desc.length >= 70 && desc.length <= 170
  const h1Ok = h1s.length === 1 && kw.some((k) => k.h1)

  // Better title / meta / H1: written by Groq; if Groq is unavailable, built from the profile so there is always real text
  const tc = (t: string) => t.replace(/\b\w/g, (c) => c.toUpperCase())
  const cut = (t: string, n: number) => (t.length <= n ? t : t.slice(0, n + 1).replace(/\s+\S*$/, '').replace(/[\s,|–-]+$/, ''))
  const shortName = s.name.replace(/\s*\(.*?\)/g, '').trim()
  const mainKw = tc(s.keywords[0] ?? s.category)
  const where = s.city && !mainKw.toLowerCase().includes(s.city.toLowerCase()) ? ` in ${s.city}` : ''
  const fallback = {
    title: cut(`${mainKw}${where} | ${shortName}`, 60),
    meta: cut(
      `Looking for ${(s.keywords[0] ?? s.category).toLowerCase()}${where}? ${shortName}${s.rating && s.reviewCount ? ` is rated ${s.rating}★ by ${s.reviewCount}+ customers on Google` : ' is here to help'}. ${s.phone ? `Call ${s.phone} or visit us today.` : 'Call or visit us today.'}`,
      155,
    ),
    h1: cut(`${mainKw}${where} – ${shortName}`, 70),
  }
  let better: { title?: string; meta?: string; h1?: string } = {}
  if (write && !(titleOk && metaOk && h1Ok)) {
    const raw = await write(`Write SEO text for the homepage of this local business. Reply with ONLY a JSON object {"title": "...", "meta": "...", "h1": "..."} and nothing else.
Business: ${shortName}
Category: ${s.category}
City / area: ${s.city || s.address}
Target keywords: ${s.keywords.join(', ')}
Current title: ${title || '(none)'}
Current meta description: ${desc || '(none)'}
Current H1: ${h1s[0] || '(none)'}
Rules: title 50–60 characters with the main keyword and city; meta description 140–155 characters, natural, with a call to action; H1 under 70 characters. No emojis, no made-up facts, prices or rankings.`)
    try {
      const j = JSON.parse(raw.replace(/^[\s\S]*?\{/, '{').replace(/\}[\s\S]*$/, '}'))
      better = { title: String(j.title ?? '').trim(), meta: String(j.meta ?? '').trim(), h1: String(j.h1 ?? '').trim() }
    } catch {
      better = {}
    }
  }
  const newTitle = better.title && better.title.length <= 70 ? better.title : fallback.title
  const newMeta = better.meta && better.meta.length <= 175 ? better.meta : fallback.meta
  const newH1 = better.h1 && better.h1.length <= 80 ? better.h1 : fallback.h1

  const ok = (b: boolean | null): RowStatus => (b == null ? 'unknown' : b ? 'ok' : 'fail')
  const kwMissBody = kw.filter((k) => !k.body).map((k) => k.keyword)
  const speed = await speedP
  const code = schemaCode(s, finalUrl)

  const rows: SiteRow[] = [
    {
      key: 'title',
      label: 'Page title',
      status: !title ? 'fail' : titleOk ? 'ok' : 'warn',
      current: title ? `${title} (${title.length} characters)` : 'No title',
      recommended: titleOk ? 'This is already optimized' : `${newTitle} (${newTitle.length} characters)`,
      copy: titleOk ? undefined : newTitle,
    },
    {
      key: 'meta',
      label: 'Meta description',
      status: !desc ? 'fail' : metaOk ? 'ok' : 'warn',
      current: desc ? `${desc} (${desc.length} characters)` : 'No meta description',
      recommended: metaOk ? 'This is already optimized' : `${newMeta} (${newMeta.length} characters)`,
      copy: metaOk ? undefined : newMeta,
    },
    {
      key: 'h1',
      label: 'H1 heading',
      status: h1s.length === 0 ? 'fail' : h1Ok ? 'ok' : 'warn',
      current: h1s.length ? `${h1s[0]}${h1s.length > 1 ? ` (+${h1s.length - 1} more H1s)` : ''}` : 'No H1 heading',
      recommended: h1Ok ? 'This is already optimized' : `${h1s.length > 1 ? 'Use only one H1: ' : ''}${newH1}`,
      copy: h1Ok ? undefined : newH1,
    },
    {
      key: 'keywords',
      label: 'Keywords on the page',
      status: kwMissBody.length === 0 ? 'ok' : kwMissBody.length < kw.length ? 'warn' : 'fail',
      current: `${kw.length - kwMissBody.length} of ${kw.length} keywords found · ${words.toLocaleString('en-IN')} words on the homepage`,
      recommended: kwMissBody.length ? `Mention these on the homepage: ${kwMissBody.join(', ')}${words < 400 ? '. Add more text (400+ words).' : ''}` : words < 400 ? 'Add more text (400+ words) about your services and area.' : 'This is already optimized',
    },
    {
      key: 'nap',
      label: 'Name, address, phone match Google',
      status: [nameMatch, addrMatch, phoneMatch].includes(false) ? 'fail' : [nameMatch, addrMatch, phoneMatch].every((x) => x) ? 'ok' : 'unknown',
      current: `Name ${nameMatch ? '✓' : nameMatch === false ? '✗' : '–'} · Address ${addrMatch ? '✓' : addrMatch === false ? '✗' : '–'} · Phone ${phoneMatch ? '✓' : phoneMatch === false ? '✗' : '–'}`,
      recommended: [nameMatch, addrMatch, phoneMatch].includes(false)
        ? `Show exactly the same details as Google (usually in the footer): ${s.name}${s.address ? `, ${s.address}` : ''}${s.phone ? `, ${s.phone}` : ''}`
        : 'This is already optimized',
    },
    {
      key: 'schema',
      label: 'Structured schema markup',
      status: !biz ? 'fail' : missingFields.length || ld.errors ? 'warn' : 'ok',
      current: allTypes.length ? `Found: ${allTypes.slice(0, 6).join(', ')}${ld.errors ? ` · ${ld.errors} broken block(s)` : ''}` : ld.errors ? `${ld.errors} broken schema block(s)` : 'No schema found',
      recommended: !biz ? 'Add this LocalBusiness schema to the homepage <head>.' : missingFields.length ? `Add the missing fields (${missingFields.join(', ')}). Full code below.` : 'This is already optimized',
      code: !biz || missingFields.length ? code : undefined,
    },
    {
      key: 'reviews',
      label: 'Reviews on the website',
      status: ok(reviewsDetected),
      current: reviewsDetected ? 'Reviews or testimonials found' : "I didn't detect this",
      recommended: reviewsDetected ? 'This is already optimized' : 'Embed the Reviews widget to show your Google reviews.',
      widget: reviewsDetected ? undefined : 'reviews',
    },
    {
      key: 'faq',
      label: 'FAQs',
      status: hasFaqSchema ? 'ok' : faqDetected ? 'warn' : 'fail',
      current: hasFaqSchema ? 'FAQs with FAQ schema found' : faqDetected ? 'FAQs found, but without FAQ schema' : "I didn't detect this",
      recommended: hasFaqSchema ? 'This is already optimized' : 'Embed the FAQ widget (it adds FAQ schema automatically).',
      widget: hasFaqSchema ? undefined : 'faq',
    },
    { key: 'gallery', label: 'Image gallery', status: ok(galleryDetected), current: `${imgs.length} images on the homepage`, recommended: galleryDetected ? 'This is already optimized' : 'Add a gallery with at least 8 real photos of your place and work.' },
    { key: 'posts', label: 'Recent posts / blog', status: ok(postsDetected), current: postsDetected ? 'Blog or news section found' : "I didn't detect this", recommended: postsDetected ? 'This is already optimized' : 'Add a blog or news section and post at least twice a month.' },
    { key: 'maps', label: 'Google Maps embed', status: ok(mapsEmbed), current: mapsEmbed ? 'Map found' : "I didn't detect this", recommended: mapsEmbed ? 'This is already optimized' : 'Embed your Google Maps location on the contact page or footer.' },
    { key: 'tel', label: 'Click-to-call phone', status: ok(telLink), current: telLink ? 'tel: link found' : 'No click-to-call link', recommended: telLink ? 'This is already optimized' : `Make the phone number a tap-to-call link${s.phone ? ` (tel:${digits(s.phone)})` : ''}.` },
    {
      key: 'aibots',
      label: 'AI search tools allowed',
      status: !robotsR.ok ? 'ok' : blockedBots.length ? 'fail' : 'ok',
      current: !robotsR.ok ? 'No robots.txt (all allowed)' : blockedBots.length ? `Blocked: ${blockedBots.join(', ')}` : 'ChatGPT, Claude, Perplexity and Gemini can read the site',
      recommended: blockedBots.length ? `Remove the "Disallow: /" rules for ${blockedBots.join(', ')} in robots.txt so AI tools can recommend you.` : 'This is already optimized',
    },
    { key: 'llms', label: 'llms.txt for AI tools', status: llms ? 'ok' : 'warn', current: llms ? 'llms.txt found' : 'No llms.txt', recommended: llms ? 'This is already optimized' : 'Add /llms.txt: a short plain-text summary of the business, services, area and contact for AI tools.' },
    { key: 'indexing', label: 'Google can index the page', status: noindex || googleBlocked ? 'fail' : 'ok', current: noindex ? 'Page is set to "noindex"' : googleBlocked ? 'robots.txt blocks Googlebot' : `Indexable${canonical ? ' · canonical set' : ''}`, recommended: noindex || googleBlocked ? 'Remove the noindex / Googlebot block — Google is told to hide this page.' : canonical ? 'This is already optimized' : 'Add a canonical tag pointing to the homepage URL.' },
    { key: 'sitemap', label: 'Sitemap', status: ok(sitemap), current: sitemap ? 'Sitemap found' : 'No sitemap.xml', recommended: sitemap ? 'This is already optimized' : 'Add /sitemap.xml and submit it in Google Search Console.' },
    { key: 'https', label: 'Secure (HTTPS)', status: ok(finalUrl.startsWith('https://')), current: finalUrl.startsWith('https://') ? 'HTTPS' : 'Not secure (HTTP)', recommended: finalUrl.startsWith('https://') ? 'This is already optimized' : 'Turn on HTTPS (free SSL from your host).' },
    { key: 'mobile', label: 'Mobile friendly', status: ok(/width\s*=\s*device-width/i.test(viewport)), current: viewport ? 'Mobile viewport set' : 'No mobile viewport tag', recommended: /width\s*=\s*device-width/i.test(viewport) ? 'This is already optimized' : 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.' },
    {
      key: 'speed',
      label: 'Page speed (mobile)',
      status: speed?.performance == null ? 'unknown' : speed.performance >= 70 ? 'ok' : speed.performance >= 40 ? 'warn' : 'fail',
      current: speed?.performance == null ? 'Could not measure' : `${speed.performance}/100${speed.lcp ? ` · loads main content in ${speed.lcp}` : ''}`,
      recommended: speed?.performance == null ? 'Try again later.' : speed.performance >= 70 ? 'This is already optimized' : 'Compress images (WebP), remove unused plugins/scripts, and use caching.',
    },
    { key: 'alt', label: 'Image alt text', status: imgs.length === 0 ? 'unknown' : noAlt === 0 ? 'ok' : noAlt / imgs.length > 0.3 ? 'fail' : 'warn', current: imgs.length ? `${noAlt} of ${imgs.length} images have no alt text` : 'No images', recommended: noAlt ? `Describe each image in its alt text (e.g. "Front entrance of ${s.name.replace(/\s*\(.*?\)/g, '')}").` : 'This is already optimized' },
    { key: 'og', label: 'Link preview (Open Graph)', status: ok(!!ogImage), current: ogImage ? 'Preview image set' : 'No preview image', recommended: ogImage ? 'This is already optimized' : 'Add og:title, og:description and og:image so shared links look good on WhatsApp and Facebook.' },
  ]

  const known = rows.filter((r) => r.status !== 'unknown')
  const score = known.length ? Math.round((known.reduce((a, r) => a + (r.status === 'ok' ? 1 : r.status === 'warn' ? 0.5 : 0), 0) / known.length) * 100) : 0
  return { url, finalUrl, reachable: true, error: '', score, pagesChecked: 1 + extraPages.length, rows, pagespeed: speed }
}
