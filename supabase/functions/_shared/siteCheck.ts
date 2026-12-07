// supabase/functions/_shared/siteCheck.ts
// Website & AI SEO check for the audit: reads the business website (homepage + a few key pages) the way Google and
// AI tools do, compares it with the Google profile and the audit keywords, and returns rows of
// { item, current, recommended } plus ready-to-paste fixes (schema code; better title/meta/H1 written by Groq).
// Page speed is not part of this check (it takes up to a minute): pagespeed() runs on its own from the Website page.
// Optional secret: PAGESPEED_API_KEY (Google PageSpeed Insights; works without a key at a low shared limit).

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
  pagespeed: SpeedReport | null
}

export interface SpeedMetric {
  id: string
  label: string
  value: string
  /** good / average / poor, from Lighthouse's own score for the metric */
  rating: 'good' | 'average' | 'poor' | 'unknown'
  hint: string
}
export interface SpeedFile {
  url: string
  type: string
  kb: number
  /** KB or ms that could be saved, when Lighthouse gives it */
  saving?: string
}
export interface SpeedIssue {
  id: string
  title: string
  /** e.g. "Save ~2.4 s" or "Save ~640 KB" */
  saving: string
  savingMs: number
  description: string
  files: SpeedFile[]
}
export interface SpeedReport {
  checkedAt: string
  url: string
  device: string
  performance: number | null
  seo: number | null
  lcp: string
  cls: string
  metrics: SpeedMetric[]
  lcpElement: { label: string; snippet: string } | null
  lcpPhases: { phase: string; ms: number }[]
  issues: SpeedIssue[]
  heaviest: SpeedFile[]
  pageKb: number | null
  requests: number | null
  /** How the page appeared over time on the test phone (small JPEG data URLs) */
  filmstrip: { ms: number; img: string }[]
}

const METRICS: [string, string, string][] = [
  ['first-contentful-paint', 'First content (FCP)', 'When the first text or image shows'],
  ['largest-contentful-paint', 'Main content (LCP)', 'When the biggest image or text block shows — Google wants under 2.5 s'],
  ['total-blocking-time', 'Blocking time (TBT)', 'How long scripts freeze the page so taps do nothing'],
  ['cumulative-layout-shift', 'Layout shift (CLS)', 'How much things jump around while loading'],
  ['speed-index', 'Speed Index', 'How quickly the visible page fills in'],
  ['server-response-time', 'Server response', 'How long the website server takes to start answering'],
]
const METRIC_IDS = new Set(METRICS.map((m) => m[0]).concat(['interactive', 'max-potential-fid', 'first-meaningful-paint']))

const kb = (bytes: unknown) => (typeof bytes === 'number' ? Math.round(bytes / 1024) : 0)
const plain = (md: string) => md.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').trim()
const rate = (score: unknown): SpeedMetric['rating'] => (typeof score !== 'number' ? 'unknown' : score >= 0.9 ? 'good' : score >= 0.5 ? 'average' : 'poor')

/** Google PageSpeed Insights mobile test with the details shown on the Website page. Takes 20–90 seconds. */
export async function pagespeed(url: string, timeoutMs = 100_000): Promise<{ report: SpeedReport | null; error: string }> {
  const q = new URLSearchParams({ url, strategy: 'mobile' })
  q.append('category', 'performance')
  q.append('category', 'seo')
  const key = Deno.env.get('PAGESPEED_API_KEY')
  if (key) q.set('key', key)
  let b: Any
  try {
    const r = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${q}`, { signal: AbortSignal.timeout(timeoutMs) })
    if (!r.ok) {
      const body = await r.text().catch(() => '')
      console.error('pagespeed', r.status, body.slice(0, 300))
      const msg = (() => {
        try {
          return String(JSON.parse(body)?.error?.message ?? '')
        } catch {
          return ''
        }
      })()
      return { report: null, error: r.status === 429 ? 'Google’s daily PageSpeed limit is used up. Add PAGESPEED_API_KEY or try tomorrow.' : msg || `Google PageSpeed answered with error ${r.status}.` }
    }
    b = await r.json()
  } catch (e) {
    console.error('pagespeed', String(e))
    return { report: null, error: 'The page took too long to test. Try again in a few minutes.' }
  }

  const lh = b.lighthouseResult ?? {}
  const cat = lh.categories ?? {}
  const audits: Any = lh.audits ?? {}
  const pct = (v: unknown) => (typeof v === 'number' ? Math.round(v * 100) : null)

  const metrics: SpeedMetric[] = METRICS.filter(([id]) => audits[id]).map(([id, label, hint]) => ({
    id,
    label,
    value: String(audits[id].displayValue ?? '').replace(/^Root document took /, ''),
    rating: rate(audits[id].score),
    hint,
  }))

  // The element counted as "main content", and where its time went
  let lcpElement: SpeedReport['lcpElement'] = null
  const lcpPhases: SpeedReport['lcpPhases'] = []
  const lcpAudit = audits['largest-contentful-paint-element'] ?? audits['lcp-breakdown-insight'] ?? audits['lcp-discovery-insight']
  const walk = (d: Any) => {
    if (!d || typeof d !== 'object') return
    for (const it of d.items ?? []) {
      const node = it.node ?? (it.element?.type === 'node' ? it.element : null)
      if (node && !lcpElement) lcpElement = { label: String(node.nodeLabel ?? ''), snippet: String(node.snippet ?? '').slice(0, 300) }
      if (typeof it.phase === 'string' || typeof it.subpart === 'string') {
        const ms = Number(it.timing ?? it.duration ?? 0)
        if (ms > 0) lcpPhases.push({ phase: String(it.phase ?? it.label ?? it.subpart), ms: Math.round(ms) })
      }
      if (it.type === 'table' || it.items) walk(it)
    }
  }
  walk(lcpAudit?.details)
  if (!lcpElement) walk(audits['largest-contentful-paint-element']?.details)

  // What is slowing it down: failing audits that Lighthouse says would save time, biggest saving first
  const issues: SpeedIssue[] = Object.entries(audits)
    .filter(([id, a]: [string, Any]) => !METRIC_IDS.has(id) && typeof a.score === 'number' && a.score < 0.9 && ['metricSavings', 'numeric', 'binary'].includes(a.scoreDisplayMode))
    .map(([id, a]: [string, Any]) => {
      const ms = Number(a.details?.overallSavingsMs ?? 0) || Math.max(0, ...Object.values((a.metricSavings ?? {}) as Record<string, number>).filter((v) => typeof v === 'number' && v > 1))
      const bytes = Number(a.details?.overallSavingsBytes ?? 0)
      const files: SpeedFile[] = ((a.details?.items ?? []) as Any[])
        .filter((it) => typeof it.url === 'string' && /^https?:/.test(it.url))
        .slice(0, 4)
        .map((it) => ({
          url: String(it.url),
          type: String(it.resourceType ?? ''),
          kb: kb(it.totalBytes ?? it.transferSize),
          saving: it.wastedMs ? `${Math.round(it.wastedMs)} ms` : it.wastedBytes ? `${kb(it.wastedBytes)} KB` : undefined,
        }))
      const saving = ms >= 50 ? `Save ~${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)} s` : bytes > 10_240 ? `Save ~${kb(bytes)} KB` : String(a.displayValue ?? '')
      return { id, title: plain(String(a.title ?? id)), saving, savingMs: ms, bytes, description: plain(String(a.description ?? '')).split('. ')[0].slice(0, 220), files }
    })
    .filter((x) => x.savingMs >= 50 || x.bytes > 10_240 || x.files.length)
    .sort((x, y) => y.savingMs - x.savingMs || y.bytes - x.bytes)
    .slice(0, 8)
    .map(({ bytes: _b, ...x }) => x)

  // Heaviest files on the page
  const reqs = ((audits['network-requests']?.details?.items ?? []) as Any[]).filter((r) => typeof r.url === 'string' && /^https?:/.test(r.url))
  const heaviest: SpeedFile[] = [...reqs]
    .sort((x, y) => Number(y.transferSize ?? 0) - Number(x.transferSize ?? 0))
    .slice(0, 6)
    .map((r) => ({ url: String(r.url), type: String(r.resourceType ?? ''), kb: kb(r.transferSize) }))
  const total = audits['total-byte-weight']?.numericValue

  const filmstrip = ((audits['screenshot-thumbnails']?.details?.items ?? []) as Any[])
    .filter((f) => typeof f.data === 'string' && f.data.startsWith('data:image/'))
    .map((f) => ({ ms: Math.round(Number(f.timing ?? 0)), img: String(f.data) }))
    .slice(0, 10)

  return {
    error: '',
    report: {
      checkedAt: new Date().toISOString(),
      url: String(lh.finalDisplayedUrl ?? lh.finalUrl ?? url),
      device: 'Mid-range phone on slow 4G (Google’s mobile test)',
      performance: pct(cat.performance?.score),
      seo: pct(cat.seo?.score),
      lcp: String(audits['largest-contentful-paint']?.displayValue ?? ''),
      cls: String(audits['cumulative-layout-shift']?.displayValue ?? ''),
      metrics,
      lcpElement,
      lcpPhases,
      issues,
      heaviest,
      pageKb: typeof total === 'number' ? kb(total) : null,
      requests: reqs.length || null,
      filmstrip,
    },
  }
}

/** The "Page speed (mobile)" row. Not run with the website check (it is slow); started with Check now on the Website page. */
export function speedRow(speed: SiteReport['pagespeed']): SiteRow {
  if (!speed || speed.performance == null)
    return { key: 'speed', label: 'Page speed (mobile)', status: 'unknown', current: 'Not checked yet', recommended: 'Use Check now (Website & AI SEO) to test it on a phone. Takes up to a minute.' }
  const p = speed.performance
  return {
    key: 'speed',
    label: 'Page speed (mobile)',
    status: p >= 70 ? 'ok' : p >= 40 ? 'warn' : 'fail',
    current: `${p}/100${speed.lcp ? ` · loads main content in ${speed.lcp}` : ''}`,
    recommended: p >= 70 ? 'This is already optimized' : 'See "Mobile page speed" for what is slow and where.',
  }
}

/** Score = share of known rows that pass (warn counts half). */
export function siteScore(rows: SiteRow[]) {
  const known = rows.filter((r) => r.status !== 'unknown')
  return known.length ? Math.round((known.reduce((a, r) => a + (r.status === 'ok' ? 1 : r.status === 'warn' ? 0.5 : 0), 0) / known.length) * 100) : 0
}

/** Put a speed result into a saved report: replace the speed row and recount the score. */
export function withSpeed(report: SiteReport, speed: SpeedReport | null): SiteReport {
  const rows = report.rows.some((r) => r.key === 'speed') ? report.rows.map((r) => (r.key === 'speed' ? speedRow(speed) : r)) : [...report.rows, speedRow(speed)]
  return { ...report, rows, score: siteScore(rows), pagespeed: speed }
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

/** opts.speed: an earlier speed result to keep (same website); page speed itself is not measured here. */
export async function checkSite(s: SiteInput, write: Writer | null, opts: { speed?: SpeedReport | null } = {}): Promise<SiteReport> {
  let url = s.url.trim()
  if (!url) return { url: '', finalUrl: '', reachable: false, error: 'No website on the Google profile.', score: 0, pagesChecked: 0, rows: [], pagespeed: null }
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`

  const speed = opts.speed ?? null
  const home = await get(url, 15_000)
  if (!home.ok || !home.text) {
    return { url, finalUrl: home.url, reachable: false, error: home.status ? `The website answered with error ${home.status}.` : 'The website could not be opened.', score: 0, pagesChecked: 0, rows: [], pagespeed: speed }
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
    speedRow(speed),
    { key: 'alt', label: 'Image alt text', status: imgs.length === 0 ? 'unknown' : noAlt === 0 ? 'ok' : noAlt / imgs.length > 0.3 ? 'fail' : 'warn', current: imgs.length ? `${noAlt} of ${imgs.length} images have no alt text` : 'No images', recommended: noAlt ? `Describe each image in its alt text (e.g. "Front entrance of ${s.name.replace(/\s*\(.*?\)/g, '')}").` : 'This is already optimized' },
    { key: 'og', label: 'Link preview (Open Graph)', status: ok(!!ogImage), current: ogImage ? 'Preview image set' : 'No preview image', recommended: ogImage ? 'This is already optimized' : 'Add og:title, og:description and og:image so shared links look good on WhatsApp and Facebook.' },
  ]

  const score = siteScore(rows)
  return { url, finalUrl, reachable: true, error: '', score, pagesChecked: 1 + extraPages.length, rows, pagespeed: speed }
}
