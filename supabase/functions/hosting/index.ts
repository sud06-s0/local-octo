// supabase/functions/hosting/index.ts
// Hosting for websites made by the site builder, on Cloudflare (zone localoctosites.com, Cloudflare for SaaS).
//
// Public (called by the Cloudflare Worker "localocto-sites" for every page view; Verify JWT off):
//   POST { action: 'serve', host, path } → { status, headers, body } or { status, location } (redirect)
//     <slug>.localoctosites.com  = preview: noindex (meta + X-Robots-Tag + robots.txt Disallow). Once the client's domain is
//                                  active it 301-redirects there, so the site opens only on the client's domain.
//     client domain (e.g. www.x.com) = the live site; the bare domain (x.com) 301-redirects to it.
//     Pages: /  /about /services /gallery /service-areas /reviews /faqs /news /contact (each menu item, shown sections only)
//            one page per service: /<slug> once it has a page from the Content Map (site_pages), until then
//            /services/<slug>, which then 301-redirects to /<slug> (src/lib/site/services.ts)
//            /<slug> (pages added in the editor, content.customPages)  /policies (policy.ts)  /blog  /blog/<slug>  /robots.txt  /sitemap.xml
//     (anything else → 404 page in the site's template). Photos go through Cloudflare image resizing when the
//     secret SITES_IMAGE_RESIZING=on (Images → Transformations enabled for localoctosites.com).
//   POST { action: 'enquiry', host, name, phone, email, message, page, company } — the contact form (Worker path /__enquiry):
//     (or key = the business's public_key, from a page code on the client's own website)
//     saved in site_enquiries and emailed to business_sites.enquiry_emails. "company" is a hidden trap field for bots.
//   POST { action: 'live-sync' } with x-cron-secret (the planner calls it every hour): websites update by themselves —
//     new Google photos, posts and reviews and Content Map answers go into the saved website (src/lib/site/live.ts),
//     and confirmed Content Map services without a page get one on clients' own websites (page codes). Replies at once and works in the background.
//   The Worker turns the JSON into the response (Supabase functions can't send HTML themselves) and caches it 5 minutes.
//
// Signed in (member of the business):
//   { action: 'publish', businessId }          → gives the site its preview address and puts it online
//   { action: 'unpublish', businessId }        → takes it offline (preview and domain show "not found")
//   { action: 'domain-add', businessId, domain } → adds www + bare domain as Cloudflare custom hostnames; returns the DNS records
//   { action: 'domain-status', businessId }    → checks Cloudflare; when both certificate and hostname are active → live
//   { action: 'domain-remove', businessId }    → removes the custom hostnames; the preview works again
//   { action: 'enquiry-emails', businessId, emails } → where contact-form enquiries are emailed
//   { action: 'pages', businessId }                → the service pages and the Content Map rows without one
//   { action: 'pages-build', businessId, rowId?, rebuild? } → writes service pages (all rows without one, one row, or
//        all again) from each row's service, areas, facts, answered questions and proof. When the client's domain is
//        live, the row's website page + button link are pointed at its page.
//   { action: 'map-page', businessId, rowIds } → Content Map → Sync with website, one service card (its rows) per call: the
//        page gets the card's text, facts, answers, areas, photos and reviews, and nothing else. Written again by the AI
//        only when what the text is made from changed. Then 'pages-sync' with only = the rows puts these pages online
//   { action: 'service-data', businessId }     → for the editor: updates the website from Google / the app, then gives the Content Map pages with their live parts, and
//        the photos and reviews about each website service
//   { action: 'setup' }  (agency)              → uploads the Worker and its route (*/*) to Cloudflare. Run once (and after Worker changes).
//
// Secrets: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ZONE_ID, CLOUDFLARE_ACCOUNT_ID; GMAIL_USER, GMAIL_APP_PASSWORD (enquiry emails).
import { adminClient, functionsUrl, getUser, isAgency, isMember } from '../_shared/supabase.ts'
import { json, preflight, safeEqual } from '../_shared/http.ts'
import { AiBusy, type AiFor, AiLimit, groqJson, waitReply } from '../_shared/groq.ts'
import { library, mapPages, serviceData, servicePage, nextPages, type MapCopy } from '../_shared/servicePages.ts'
import { siteLiveSync, syncSite } from '../_shared/siteLive.ts'
import { sendGmail } from '../_shared/email.ts'
import { PAGE_SLUG, renderSite, sectionForPath, serviceSlugs, type BlogArticle, type BlogCard, type ServicePage } from '../../../src/lib/site/render.ts'
import { advise } from '../../../src/lib/site/advise.ts'
import { serviceLinks, textKey } from '../../../src/lib/site/services.ts'
import { hasPolicies, OLD_POLICY_SLUG, POLICY_SLUG } from '../../../src/lib/site/policy.ts'
import { checkDraft } from '../_shared/contentMap.ts'
import type { SiteContent } from '../../../src/lib/site/types.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const BASE = 'localoctosites.com'
const ORIGIN = `sites.${BASE}` // fallback origin (custom hostnames CNAME here)
const WORKER = 'localocto-sites'
const RESERVED = new Set(['www', 'sites', 'app', 'api', 'admin', 'mail', 'blog', 'preview', 'static'])

/* ---------------- Cloudflare API ---------------- */

async function cf(path: string, init: RequestInit = {}): Promise<Any> {
  const token = Deno.env.get('CLOUDFLARE_API_TOKEN')
  if (!token) throw new Error('CLOUDFLARE_API_TOKEN is not set')
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.body && typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(30_000),
  })
  const body = (await res.json().catch(() => ({}))) as Any
  if (!res.ok || body.success === false) {
    const msg = ((body.errors ?? []) as Any[]).map((e) => e.message).join('; ') || `Cloudflare HTTP ${res.status}`
    throw new Error(msg)
  }
  return body
}
const zone = () => {
  const z = Deno.env.get('CLOUDFLARE_ZONE_ID')
  if (!z) throw new Error('CLOUDFLARE_ZONE_ID is not set')
  return z
}

/* ---------------- the Worker ---------------- */

const WORKER_JS = `// localocto-sites — uploaded by the Local Octo hosting function (action 'setup'). Do not edit in the dashboard.
export default {
  async fetch(request, env, ctx) {
    const u = new URL(request.url)
    if (u.pathname === '/__enquiry' && request.method === 'POST') {
      let f = {}
      try { f = await request.json() } catch (e) {}
      try {
        const r = await fetch(env.API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...f, action: 'enquiry', host: u.hostname }) })
        return new Response(await r.text(), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: 'Could not send. Please call us instead.' }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 })
    const cache = caches.default
    const key = new Request(u.origin + u.pathname, { method: 'GET' })
    const hit = await cache.match(key)
    if (hit) return hit
    let d = null
    try {
      const r = await fetch(env.API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'serve', host: u.hostname, path: u.pathname }) })
      d = await r.json()
    } catch (e) {}
    if (!d || !d.status) return new Response('This website is temporarily unavailable. Please try again in a minute.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '60' } })
    if (d.location) return new Response(null, { status: d.status, headers: { location: d.location + (u.search || ''), 'cache-control': 'public, max-age=300' } })
    const res = new Response(request.method === 'HEAD' ? null : d.body, { status: d.status, headers: d.headers || {} })
    // Only a full page is kept (a HEAD request has no body: visitors would get an empty page for 5 minutes)
    if (d.status === 200) {
      res.headers.set('cache-control', 'public, max-age=300')
      if (request.method === 'GET') ctx.waitUntil(cache.put(key, res.clone()))
    }
    return res
  },
}
`

async function setupWorker() {
  const account = Deno.env.get('CLOUDFLARE_ACCOUNT_ID')
  if (!account) throw new Error('CLOUDFLARE_ACCOUNT_ID is not set')
  const form = new FormData()
  form.append(
    'metadata',
    new Blob([JSON.stringify({ main_module: 'worker.js', compatibility_date: '2024-11-01', bindings: [{ type: 'plain_text', name: 'API', text: `${functionsUrl()}/hosting` }] })], { type: 'application/json' }),
  )
  form.append('worker.js', new Blob([WORKER_JS], { type: 'application/javascript+module' }), 'worker.js')
  await cf(`/accounts/${account}/workers/scripts/${WORKER}`, { method: 'PUT', body: form })
  // Route every hostname of the zone (incl. custom hostnames) to the Worker
  const routes = (await cf(`/zones/${zone()}/workers/routes`)).result as Any[]
  const route = routes.find((r) => r.pattern === '*/*')
  if (!route) await cf(`/zones/${zone()}/workers/routes`, { method: 'POST', body: JSON.stringify({ pattern: '*/*', script: WORKER }) })
  else if (route.script !== WORKER) await cf(`/zones/${zone()}/workers/routes/${route.id}`, { method: 'PUT', body: JSON.stringify({ pattern: '*/*', script: WORKER }) })
  return { worker: WORKER, route: '*/*' }
}

/* ---------------- serving ---------------- */

/** The site a hostname belongs to (preview <slug>.localoctosites.com, or the client's domain / bare domain). */
async function siteByHost(admin: SupabaseClient, rawHost: string, cols: string) {
  const host = String(rawHost ?? '').toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '')
  if (!/^[a-z0-9.-]{1,253}$/.test(host)) return null
  if (host.endsWith(`.${BASE}`)) {
    const slug = host.slice(0, -(BASE.length + 1))
    if (!/^[a-z0-9-]{1,63}$/.test(slug)) return null
    return ((await admin.from('business_sites').select(cols).eq('slug', slug).maybeSingle()).data as Any | null) ?? null
  }
  return ((await admin.from('business_sites').select(cols).or(`domain.eq.${host},apex.eq.${host}`).maybeSingle()).data as Any | null) ?? null
}

const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)
const clip = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

async function enquiry(admin: SupabaseClient, input: Any) {
  if (String(input.company ?? '').trim()) return { ok: true } // bot filled the hidden field
  // From a page code on the client's own website: found by the code's key
  const byKey = /^[a-f0-9]{24}$/.test(String(input.key ?? ''))
  let site: Any | null
  if (byKey) {
    const { data: b } = await admin.from('businesses').select('id').eq('public_key', input.key).maybeSingle()
    site = b ? (((await admin.from('business_sites').select('business_id, enquiry_emails, content').eq('business_id', b.id).maybeSingle()).data as Any | null) ?? null) : null
  } else site = await siteByHost(admin, input.host, 'business_id, published, enquiry_emails, content')
  if (!site || (!byKey && !site.published)) return { ok: false, error: 'This website is not available.' }
  const name = clip(input.name, 100)
  const phone = clip(input.phone, 30)
  const email = clip(input.email, 150)
  const message = String(input.message ?? '').trim().slice(0, 3000)
  const page = clip(input.page, 200)
  if (!name || phone.replace(/\D/g, '').length < 7) return { ok: false, error: 'Please enter your name and phone number.' }
  if (email && !emailOk(email)) return { ok: false, error: 'Please check the email address.' }
  // At most 20 enquiries per website in 10 minutes
  const { count } = await admin.from('site_enquiries').select('id', { count: 'exact', head: true }).eq('business_id', site.business_id).gte('created_at', new Date(Date.now() - 600_000).toISOString())
  if ((count ?? 0) >= 20) return { ok: false, error: 'Too many messages right now. Please call us instead.' }

  const to = ((site.enquiry_emails ?? []) as string[]).filter(emailOk)
  const bizName = String((site.content as SiteContent)?.brand?.name ?? 'your website')
  const sent: string[] = []
  const user = Deno.env.get('GMAIL_USER') ?? ''
  const pass = (Deno.env.get('GMAIL_APP_PASSWORD') ?? '').replace(/\s/g, '')
  if (to.length && user && pass) {
    const rows: [string, string][] = [['Name', name], ['Phone', phone], ['Email', email || '—'], ['Message', message || '—'], ['Page', page || '/']]
    const text = [`New enquiry from the ${bizName} website`, '', ...rows.map(([k, v]) => `${k}: ${v}`)].join('\n')
    const html = `<div style="font:16px/1.6 Arial,sans-serif;color:#1c1530"><h2 style="margin:0 0 12px">New website enquiry</h2><table cellpadding="6" style="border-collapse:collapse">${rows
      .map(([k, v]) => `<tr><td style="color:#555;vertical-align:top"><b>${k}</b></td><td>${escHtml(v).replace(/\n/g, '<br>')}</td></tr>`)
      .join('')}</table>${phone ? `<p style="margin-top:16px"><a href="tel:${escHtml(phone.replace(/[^\d+]/g, ''))}" style="background:#9A4DFF;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Call ${escHtml(name)}</a></p>` : ''}<p style="color:#777;font-size:13px">Sent from the contact form on the ${escHtml(bizName)} website (Local Octo).</p></div>`
    for (const t of to) {
      const r = await sendGmail({ user, pass, from: Deno.env.get('GMAIL_FROM') || undefined }, { to: t, fromName: bizName, subject: `New enquiry from ${name} · ${bizName} website`, text, html, ...(email ? { replyTo: email } : {}) })
      if (r.ok) sent.push(t)
      else console.error('hosting enquiry email', t, r.error)
    }
  }
  await admin.from('site_enquiries').insert({ business_id: site.business_id, name, phone, email, message, page, emailed_to: sent })
  return { ok: true }
}

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const html = (body: string, status = 200, extra: Record<string, string> = {}) => ({ status, headers: { 'content-type': 'text/html; charset=utf-8', ...extra }, body })
const text = (body: string, type = 'text/plain; charset=utf-8', extra: Record<string, string> = {}) => ({ status: 200, headers: { 'content-type': type, ...extra }, body })
const plain404 = () => html('<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Not found</title><p style="font:16px system-ui;padding:40px">This website is not available.</p>', 404)

async function serve(admin: SupabaseClient, rawHost: string, rawPath: string) {
  const host = String(rawHost ?? '').toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '')
  const path = ('/' + String(rawPath ?? '/').replace(/^\/+/, '')).replace(/\/{2,}/g, '/')
  const cols = 'business_id, content, slug, published, domain, apex, domain_status, live'
  let site: Any | null = null
  let preview = false

  if (!/^[a-z0-9.-]{1,253}$/.test(host)) return plain404()
  if (host === BASE || host === `www.${BASE}` || host === ORIGIN) return plain404()
  if (host.endsWith(`.${BASE}`)) {
    const slug = host.slice(0, -(BASE.length + 1))
    if (!/^[a-z0-9-]{1,63}$/.test(slug)) return plain404()
    const { data } = await admin.from('business_sites').select(cols).eq('slug', slug).maybeSingle()
    site = data
    preview = true
    if (site?.published && site.domain && site.domain_status === 'active') return { status: 301, location: `https://${site.domain}${path}` }
  } else {
    const { data } = await admin.from('business_sites').select(cols).or(`domain.eq.${host},apex.eq.${host}`).maybeSingle()
    site = data
    if (site && site.apex === host && site.domain && site.domain !== host) return { status: 301, location: `https://${site.domain}${path}` }
  }
  if (!site?.published) return plain404()

  const origin = `https://${preview ? host : site.domain}`
  const robotsHeader: Record<string, string> = preview ? { 'x-robots-tag': 'noindex, nofollow' } : {}
  const content = site.content as SiteContent

  if (path === '/robots.txt')
    return text(preview ? 'User-agent: *\nDisallow: /\n' : `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`, 'text/plain; charset=utf-8', robotsHeader)

  const { data: postRows } = await admin
    .from('blog_posts')
    .select('slug, title, excerpt, image_url, published_at')
    .eq('business_id', site.business_id)
    .lte('published_at', new Date().toISOString())
    .order('published_at', { ascending: false })
    .limit(200)
  const posts = (postRows ?? []) as BlogCard[]
  const hasBlog = posts.length > 0
  const { data: pageRows } = await admin.from('site_pages').select('slug, row_id, content').eq('business_id', site.business_id)
  const pages = (pageRows ?? []) as { slug: string; row_id: string; content: Any }[]
  const services = mapPages(pages)
  // One page per service: the address that stays, and the ones that lead to it
  const { links, forward } = serviceLinks(content, services, serviceSlugs(content))

  // Each menu item's own page (only sections that are shown)
  const sectionPages = content.order.filter((id) => id !== 'hero' && !content.hidden.includes(id)).map((id) => PAGE_SLUG[id as keyof typeof PAGE_SLUG])
  const ownPages = [...links.map((l) => l.href.slice(1)), ...(content.customPages ?? []).map((p) => p.slug), ...(hasPolicies(content) ? [POLICY_SLUG] : [])]
  if (path === '/sitemap.xml') {
    const urls = [`${origin}/`, ...sectionPages.map((s) => `${origin}/${s}`), ...ownPages.map((s) => `${origin}/${s}`), ...(hasBlog ? [`${origin}/blog`] : []), ...posts.map((p) => `${origin}/blog/${p.slug}`)]
    const first = 1 + sectionPages.length + ownPages.length + (hasBlog ? 1 : 0)
    const lastmod = (i: number) => (i >= first ? `<lastmod>${posts[i - first]?.published_at?.slice(0, 10) ?? ''}</lastmod>` : '')
    return text(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u, i) => `<url><loc>${xmlEsc(u)}</loc>${lastmod(i)}</url>`).join('')}</urlset>\n`,
      'application/xml; charset=utf-8',
      robotsHeader,
    )
  }

  const opts = { hasBlog, posts: posts.map((p) => ({ slug: p.slug, title: p.title })), noindex: preview, services, resize: Deno.env.get('SITES_IMAGE_RESIZING') === 'on' }
  const secId = sectionForPath(path)
  if (secId === 'services' && links.some((l) => l.index < 0)) {
    // Services that are only in the Content Map get a card with a photo
    const lib = await library(admin, site.business_id)
    for (const l of links) if (l.index < 0 && l.map) l.map.photo = serviceData(content, links.map((x) => x.title), l.title, lib).photos[0] ?? null
  }
  if (secId && !content.hidden.includes(secId))
    return html(renderSite(content, { ...opts, page: { kind: 'section', id: secId }, canonical: `${origin}/${PAGE_SLUG[secId]}` }), 200, robotsHeader)
  const cp = (content.customPages ?? []).find((p) => path === `/${p.slug}` || path === `/${p.slug}/`)
  if (cp) return html(renderSite(content, { ...opts, page: { kind: 'custom', slug: cp.slug }, canonical: `${origin}/${cp.slug}` }), 200, robotsHeader)
  const at = path.replace(/\/+$/, '').toLowerCase()
  if (forward[at]) return { status: 301, location: `${origin}${forward[at]}` }
  const link = links.find((l) => l.href === at)
  if (link) {
    const row = link.map ? pages.find((p) => p.slug === link.map!.slug) : undefined
    const page = await servicePage(admin, site.business_id, content, links.map((l) => l.title), link.title, row)
    return html(renderSite(content, { ...opts, page: { kind: 'service', index: link.index, page }, canonical: `${origin}${link.href}` }), 200, robotsHeader)
  }
  if (at === `/${OLD_POLICY_SLUG}` && hasPolicies(content)) return { status: 301, location: `${origin}/${POLICY_SLUG}` }
  if (at === `/${POLICY_SLUG}` && hasPolicies(content)) return html(renderSite(content, { ...opts, page: { kind: 'policy' }, canonical: `${origin}/${POLICY_SLUG}` }), 200, robotsHeader)
  if (path === '/' || path === '/index.html') return html(renderSite(content, { ...opts, canonical: `${origin}/` }), 200, robotsHeader)
  if (path === '/blog' || path === '/blog/') return html(renderSite(content, { ...opts, page: { kind: 'blog', posts }, canonical: `${origin}/blog` }), 200, robotsHeader)
  const m = path.match(/^\/blog\/([a-z0-9-]{1,90})\/?$/)
  if (m) {
    const { data: post } = await admin.from('blog_posts').select('slug, title, meta_description, body, image_url, published_at').eq('business_id', site.business_id).eq('slug', m[1]).lte('published_at', new Date().toISOString()).maybeSingle()
    if (post) return html(renderSite(content, { ...opts, page: { kind: 'post', post: post as BlogArticle }, canonical: `${origin}/blog/${m[1]}` }), 200, robotsHeader)
  }
  // A page that was deleted: its visitors go to the page of that service, else to the services
  const gone = ((site.live as Any)?.gonePages ?? {})[at.slice(1)]
  if (gone) {
    const x = serviceLinks(content, [...services, { slug: '-', service: String(gone), title: '' }], serviceSlugs(content))
    const card = x.links.find((l) => l.href === '/-' && l.index >= 0)
    const to = card ? `/services/${serviceSlugs(content)[card.index]}` : x.forward['/-'] ?? (content.hidden.includes('services') ? '/' : '/services')
    return { status: 301, location: `${origin}${to}` }
  }
  return html(renderSite(content, { ...opts, page: { kind: 'notfound' } }), 404, { 'x-robots-tag': 'noindex' })
}

/* ---------------- service pages ---------------- */

type PageText = { intro?: string; sections?: { heading: string; body: string }[] }
/** Is the new text really better for customers than the one that is there? In doubt, or no answer: no, the old one stays. */
async function better(w: AiFor, service: string, facts: string, now: PageText, next: PageText): Promise<boolean> {
  if (!next.sections?.length) return false
  if (!now.sections?.length) return true
  const show = (t: PageText) => `${t.intro ?? ''}\n${(t.sections ?? []).map((x) => `## ${x.heading}\n${x.body}`).join('\n')}`.slice(0, 6000)
  try {
    const j = (await groqJson(
      w,
      `Two texts for the page of the service "${service}" on a local business website. NOW is online, NEW could take its place.
True facts: ${facts.slice(0, 2500) || '(none given)'}

NOW:
${show(now)}

NEW:
${show(next)}

Which one helps a customer more to choose? Count: concrete, useful details (ages, what is included, how a day or visit goes, food, timings); clear and natural sentences; really about this service. Against a text: claims that contradict the true facts, empty praise, repeating itself, search phrases stuffed in, and sentences that only say details are missing or to contact the business for them. Longer is not better.
Answer NEW only when it is clearly better. Reply with JSON only: {"better":"NOW" or "NEW"}`,
      300,
      { temperature: 0, until: Date.now() + 65_000 },
    )) as Any
    return String(j?.better ?? '').trim().toUpperCase() === 'NEW'
  } catch (e) {
    console.error('hosting compare', service, String(e))
    return false
  }
}
/** The website's own text of the service that this page belongs to (undefined: it has none). */
function ownText(content: SiteContent, pages: { slug: string; content: Any }[], slug: string) {
  if (pages.find((p) => p.slug === slug)?.content?.map) return undefined // shows only what the Content Map has
  const l = serviceLinks(content, mapPages(pages), serviceSlugs(content)).links.find((x) => x.map?.slug === slug)
  const d = l && l.index >= 0 ? content.services.items[l.index]?.details : undefined
  return d?.sections?.length ? d : undefined
}
/** Rows whose service has its page under another address already → that address. */
function opensAt(content: SiteContent, rows: Any[], pages: { row_id: string; slug: string; content: Any }[]): Map<string, string> {
  const out = new Map<string, string>()
  const { forward } = serviceLinks(content, mapPages(pages), serviceSlugs(content))
  for (const r of rows) {
    const p = pages.find((x) => x.row_id === r.id)
    const service = String(r.gbp_service || r.keyword)
    let to = p ? forward[`/${p.slug}`] : undefined
    if (!p) {
      // As if it had a page ('-'): would that be a second one of a service that has its page?
      const f = serviceLinks(content, [...mapPages(pages), { slug: '-', service, title: service }], serviceSlugs(content)).forward
      const twin = f['/-'] ?? pages.map((x) => `/${x.slug}`).find((x) => f[x] === '/-')
      to = twin && (forward[twin] ?? twin)
    }
    if (to) out.set(r.id, to)
  }
  return out
}

/** Services that need no page of their own, with the reason (src/lib/site/advise.ts). */
const adviceFor = (content: SiteContent, rows: Any[], pages: { row_id: string; slug: string; content: Any }[]) => {
  const online = pages.filter((p) => !p.content?.fresh)
  const maps = mapPages(online)
  return advise(
    content,
    serviceSlugs(content),
    rows.map((r) => ({ id: String(r.id), service: String(r.gbp_service || r.keyword), areas: (r.target_areas ?? []) as string[] })),
    maps.map((m) => ({ ...m, rowId: online.find((p) => p.slug === m.slug)!.row_id })),
  )
}

/** The same content? (jsonb gives the fields back in another order) */
const sameCopy = (a: MapCopy, b: MapCopy) => {
  const flat = (m: MapCopy) => JSON.stringify([m.key, m.facts, m.faqs.map((f) => [f.q, f.a]), m.areas, m.photos, m.reviews])
  return flat(a) === flat(b)
}
const once = (list: string[]) => [...new Set(list.map((x) => x.trim()).filter(Boolean))]
/** What a service's card in the Content Map has now. Reviews and photos are shown as they are: they don't change the text. */
function mapCopy(rows: Any[], items: Any[]): MapCopy {
  const ids = rows.map((r) => String(r.id))
  const its = ids.flatMap((id) => items.filter((i) => i.row_id === id))
  const facts = once(its.filter((i) => i.kind === 'fact').map((i) => String(i.text)))
  const areas = once(rows.flatMap((r) => (r.target_areas ?? []) as string[]))
  const made = [String(rows[0].gbp_service || rows[0].keyword), once(rows.flatMap((r) => [r.keyword, ...(r.keywords ?? [])])), areas, facts, its.filter((i) => i.kind === 'question').map((i) => [i.text, i.answer ?? '']), its.filter((i) => i.kind === 'proof' && !i.photo_id && !i.review_id).map((i) => i.text)]
  return {
    rows: ids,
    key: textKey({ intro: '', sections: [{ heading: '', body: JSON.stringify(made) }] }),
    facts,
    faqs: its.filter((i) => i.kind === 'question' && String(i.answer ?? '').trim()).map((i) => ({ q: String(i.text), a: String(i.answer) })),
    areas,
    photos: once(its.filter((i) => i.photo_id).map((i) => String(i.photo_id))).slice(0, 24),
    reviews: once(its.filter((i) => i.review_id).map((i) => String(i.review_id))).slice(0, 24),
  }
}

/** Writes (or rewrites) the page for one Content Map row. A page that is there is only replaced by a better text; the
 *  website's own text of the service stays first unless this one is better. It waits for "Sync with website"; direct:
 *  straight away (page codes on a client's own website, which has no sync). card = the rows of its Content Map card: the
 *  page is synced from there, with nothing else on it, so no text is compared with it. */
async function writePage(admin: SupabaseClient, businessId: string, row: Any, site: Any, taken: Set<string>, until?: number, direct = false, apart = false, card?: Any[]): Promise<{ slug: string; kept: boolean }> {
  const { data: now } = await admin.from('site_pages').select('slug, content').eq('row_id', row.id).maybeSingle()
  const before = now ? ((now.content as Any).draft ?? now.content) : null
  // Synced from the Content Map before: it stays a page of the map when it is written again
  const wasMap = (before as Any)?.map as MapCopy | undefined
  let rows: Any[] = card ?? [row]
  if (!card && wasMap) {
    const { data } = await admin.from('content_map_rows').select('*').eq('business_id', businessId).in('id', wasMap.rows).order('position')
    rows = [row, ...((data ?? []) as Any[]).filter((r) => r.id !== row.id)]
  }
  const { data: items } = await admin.from('content_map_items').select('row_id, kind, text, answer, photo_id, review_id').in('row_id', rows.map((r) => r.id)).order('created_at')
  const map = card || wasMap ? mapCopy(rows, (items ?? []) as Any[]) : undefined
  const its = (items ?? []) as Any[]
  const brand = (site.content as SiteContent)?.brand ?? ({} as Any)
  const service = String(row.gbp_service || row.keyword)
  const areas = map?.areas ?? ((row.target_areas ?? []) as string[])
  const facts = map?.facts ?? its.filter((i) => i.kind === 'fact').map((i) => i.text)
  const more = map ? once(rows.flatMap((r) => [r.keyword, ...(r.keywords ?? [])])).filter((k) => k !== row.keyword).slice(0, 5) : []
  const qa = its.filter((i) => i.kind === 'question').map((i) => (i.answer ? `Q: ${i.text} A: ${i.answer}` : `Q: ${i.text}`))
  const proof = its.filter((i) => i.kind === 'proof' && !i.photo_id && !(map && i.review_id)).map((i) => i.text)
  const allowed = [facts.join(' '), qa.join(' '), proof.join(' '), brand.address ?? '', brand.phone ?? '', (brand.hours ?? []).map((h: Any) => `${h.day} ${h.time}`).join(' ')].join(' ')
  const prompt = (note = '') =>
    [
      `Write the website page for the service "${service}" of "${brand.name}"${brand.city ? ` in ${brand.city}` : ''}${brand.category ? ` (${brand.category})` : ''}.`,
      `Search it should rank for: "${row.keyword}"${more.length ? `, also: ${more.join(', ')}` : ''}. Areas served (main first): ${areas.join(', ') || brand.city || 'the local area'}.`,
      facts.length ? `True facts (use them; never invent other prices, numbers, names or claims): ${facts.join(' | ')}` : 'No facts are given: do not state prices, timings, numbers or results — say "call us for details" where needed.',
      qa.length ? `What customers ask: ${qa.join(' | ')}` : '',
      proof.length ? `Real proof (may mention in your own words): ${proof.join(' | ')}` : '',
      !map && (site.content as SiteContent)?.about?.paragraphs?.length ? `About the business: ${(site.content as SiteContent).about.paragraphs.join(' ').slice(0, 700)}` : '',
      'Write for a customer in that area deciding whether to choose this business, in simple Indian English. Mention the service name 3–4 times in the whole page and the main area 2–3 times — never stuff the keyword phrase.',
      'Sections (each 80–150 words, short paragraphs separated by a blank line, "- " bullets allowed, no other markdown): 1) what the service is and what the customer gets, 2) who it is for, 3) how it works / what to expect, 4) why choose this business here.',
      note,
      'Reply with JSON only: {"title":"max 60 chars: service + main area + business name","meta":"max 155 chars, ends with a call to action","h1":"service + main area","intro":"2 sentences","nav":"short menu label, 1–3 words","sections":[{"heading":"","body":""}]}',
    ]
      .filter(Boolean)
      .join('\n')
  const w: AiFor = { admin, businessId, work: 'Website pages' }
  let j = (await groqJson(w, prompt(), 3500, { until })) as Any
  const text = (o: Any) => [o.title, o.meta, o.h1, o.intro, ...((o.sections ?? []) as Any[]).map((x) => `${x.heading} ${x.body}`)].join(' ')
  if (checkDraft(text(j), allowed, []) === 'invented') {
    // The first draft is written already: this one waits for the minute limit itself
    j = (await groqJson(w, prompt('The last draft used a number that was not given. Use only the numbers in the facts above.'), 3500, { until: Math.max(until ?? 0, Date.now() + 65_000) })) as Any
    if (checkDraft(text(j), allowed, []) === 'invented') throw new Error(`"${service}": the AI kept adding details that aren't in the map. Add facts for it and try again.`)
  }
  const fromUrl = (() => {
    try {
      return String(new URL(row.page_url || 'https://x.invalid/').pathname).split('/').filter(Boolean).pop() ?? ''
    } catch {
      return String(row.page_url ?? '').split('/').filter(Boolean).pop() ?? ''
    }
  })()
  for (const x of (site.content as SiteContent)?.customPages ?? []) taken.add(x.slug)
  // An existing page keeps its address when it is written again
  // Deleted before: it gets its old address back. The address of a menu page (/services) is not a service's own
  const { data: was } = await admin.from('business_sites').select('live').eq('business_id', businessId).maybeSingle()
  const old = Object.entries(((was?.live as Any)?.gonePages ?? {}) as Record<string, string>).find(([k, v]) => v === service && !taken.has(k))?.[0]
  const wish = !apart && fromUrl && !(Object.values(PAGE_SLUG) as string[]).includes(fromUrl) ? fromUrl : service
  let slug = now?.slug || old || slugify(wish).slice(0, 60) || 'service'
  if (['blog', 'robots-txt', 'sitemap-xml', 'enquiry', POLICY_SLUG, ...Object.values(PAGE_SLUG)].includes(slug)) slug = `${slug}-service`
  for (let n = 2; taken.has(slug); n++) slug = `${slugify(wish).slice(0, 55)}-${n}`
  taken.add(slug)
  const content: Any = {
    service,
    nav: String(j.nav || service).slice(0, 40),
    title: String(j.title ?? '').slice(0, 90),
    meta: String(j.meta ?? '').slice(0, 300),
    h1: String(j.h1 ?? service).slice(0, 140),
    intro: String(j.intro ?? '').slice(0, 600),
    sections: ((j.sections ?? []) as Any[]).slice(0, 6).map((x) => ({ heading: String(x.heading ?? '').slice(0, 140), body: String(x.body ?? '').replace(/\*\*(.+?)\*\*/g, '$1').slice(0, 3000) })),
  }
  if (map) content.map = map
  if (apart || (before as Any)?.apart) content.apart = true
  if (card && !content.sections.some((x: Any) => x.heading && x.body)) throw new Error(`"${service}": the AI gave no text. Try again.`)
  if (!card && now && !(now.content as Any).gone && !(await better(w, service, allowed, before as PageText, content))) return { slug, kept: true }
  // The website has a text of its own for this service: the better one goes first
  const { data: others } = await admin.from('site_pages').select('slug, content').eq('business_id', businessId).neq('row_id', row.id)
  const own = ownText(site.content as SiteContent, [...nextPages((others ?? []) as { slug: string; content: Any }[]), { slug, content }], slug)
  if (own) {
    content.seen = textKey(own)
    if (await better(w, service, allowed, own, content)) content.beats = content.seen
  }
  const saved = direct ? content : now ? { ...(now.content as Any), gone: false, draft: content } : { service, nav: content.nav, fresh: true, draft: content }
  const { error } = await admin.from('site_pages').upsert({ business_id: businessId, row_id: row.id, slug, content: saved, built_at: new Date().toISOString() }, { onConflict: 'row_id' })
  if (error) throw new Error(error.message)
  return { slug, kept: false }
}

/** Point each mapped keyword's website page + button at its service page on the live domain. */
async function linkRows(admin: SupabaseClient, businessId: string, domain: string, only?: string[]) {
  const [{ data }, { data: site }] = await Promise.all([
    admin.from('site_pages').select('row_id, slug, content').eq('business_id', businessId),
    admin.from('business_sites').select('content').eq('business_id', businessId).maybeSingle(),
  ])
  const all = ((data ?? []) as { row_id: string; slug: string; content: Any }[]).filter((p) => !p.content?.fresh)
  const forward = site?.content ? serviceLinks(site.content as SiteContent, mapPages(all), serviceSlugs(site.content as SiteContent)).forward : {}
  for (const p of all.filter((x) => !only || only.includes(x.row_id))) {
    // A second keyword of the same service points to the page that stays
    const url = `https://${domain}${forward[`/${p.slug}`] ?? `/${p.slug}`}`
    await admin.from('content_map_rows').update({ page_url: url, cta_url: `${url}#contact`, updated_at: new Date().toISOString() }).eq('id', p.row_id)
  }
}

/* ---------------- websites update by themselves (every hour, from the planner) ---------------- */

const PAGES_PER_RUN = 3 // ~20 s each
/** Confirmed Content Map services without a page get one, for page codes on clients' own websites. On Local Octo websites
 *  pages are written and put online by hand (Service pages → Write, Sync with website). */
async function newPages(admin: SupabaseClient, until: number) {
  const { data: rows } = await admin.from('content_map_rows').select('*').not('confirmed_at', 'is', null).order('position').limit(1000)
  const ids = [...new Set(((rows ?? []) as Any[]).map((r) => String(r.business_id)))]
  if (!ids.length) return { built: 0 }
  const [{ data: sites }, { data: pages }, { data: biz }] = await Promise.all([
    admin.from('business_sites').select('business_id, content, slug, published, domain, domain_status, live').in('business_id', ids),
    admin.from('site_pages').select('business_id, row_id, slug, content').in('business_id', ids).limit(1000),
    admin.from('businesses').select('id, widget_settings').in('id', ids),
  ])
  const own = new Set(((biz ?? []) as Any[]).filter((b) => b.widget_settings?.websiteMode === 'own').map((b) => b.id))
  let built = 0
  let tries = 0
  for (const site of (sites ?? []) as Any[]) {
    // Own website: the pages are for its page codes
    const isOwn = own.has(site.business_id)
    if (!isOwn) continue
    const have = ((pages ?? []) as Any[]).filter((p) => p.business_id === site.business_id)
    const fails = { ...((site.live as Any)?.pageFails ?? {}) } as Record<string, string>
    for (const row of ((rows ?? []) as Any[]).filter((r) => r.business_id === site.business_id && !have.some((p) => p.row_id === r.id))) {
      if (tries >= PAGES_PER_RUN) return { built }
      const service = String(row.gbp_service || row.keyword)
      // Another keyword of a service that already has its page: one page per service
      if (serviceLinks({ ...(site.content as SiteContent), hidden: ['services'] }, [...mapPages(have as { slug: string; content: Any }[]), { slug: '-', service, title: service }], []).forward['/-']) continue
      // Like another one that has its page: no AI for the same page again
      const mine = ((rows ?? []) as Any[]).filter((r) => r.business_id === site.business_id)
      if (adviceFor({ ...(site.content as SiteContent), hidden: ['services'] }, mine, have as unknown as { row_id: string; slug: string; content: Any }[]).has(String(row.id))) continue
      // Its page is one of the website's own pages already
      const ownPage = String(row.page_url ?? '').replace(/^https?:\/\/[^/]+/, '').replace(/^\/+|[/?#].*$/g, '')
      if (ownPage && [...Object.values(PAGE_SLUG), ...((site.content as SiteContent).customPages ?? []).map((p) => p.slug)].includes(ownPage)) continue
      // The AI couldn't write it with what the map has: tried again a day later
      if (fails[row.id] && Date.now() - new Date(fails[row.id]).getTime() < 86_400_000) continue
      tries++
      try {
        const { slug } = await writePage(admin, site.business_id, row, site, new Set(have.map((p) => p.slug)), until, true)
        have.push({ business_id: site.business_id, row_id: row.id, slug, content: { service } })
        delete fails[row.id]
        built++
      } catch (e) {
        if (e instanceof AiLimit && e.scope === 'client') break // only this client is full today
        if (e instanceof AiBusy) return { built, busy: e.wait } // the next hour goes on
        console.error('hosting new page', site.business_id, service, String(e))
        fails[row.id] = new Date().toISOString()
      }
      const { data: cur } = await admin.from('business_sites').select('live').eq('business_id', site.business_id).maybeSingle()
      await admin.from('business_sites').update({ live: { ...((cur?.live as Any) ?? {}), pageFails: fails } }).eq('business_id', site.business_id)
    }
  }
  return { built }
}
async function liveSync(admin: SupabaseClient) {
  const until = Date.now() + 120_000
  const lists = await siteLiveSync(admin).catch((e) => ({ error: String(e) }))
  const pages = await newPages(admin, until).catch((e) => ({ error: String(e) }))
  return { lists, pages }
}

/* ---------------- publishing & domains ---------------- */

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/[\s-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '') || 'site'

async function uniqueSlug(admin: SupabaseClient, base: string, businessId: string) {
  let slug = RESERVED.has(base) ? `${base}-site` : base
  for (let n = 2; n < 200; n++) {
    const { data } = await admin.from('business_sites').select('business_id').eq('slug', slug).neq('business_id', businessId).maybeSingle()
    if (!data) return slug
    slug = `${base.slice(0, 36)}-${n}`
  }
  return `${base.slice(0, 30)}-${crypto.randomUUID().slice(0, 6)}`
}

/** "https://WWW.Example.com/about" → { domain: 'www.example.com', apex: 'example.com' }; a subdomain such as shop.example.com has no apex. */
function parseDomain(input: string) {
  const d = String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/\.$/, '')
  if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d)) throw new Error('Enter a domain like yourbusiness.com')
  if (d === BASE || d.endsWith(`.${BASE}`)) throw new Error('Use the client’s own domain, not localoctosites.com')
  const labels = d.split('.')
  // Two-part public suffixes (co.in, org.in, co.uk, com.au …): the registrable domain has 3 labels
  const twoPart = /^(co|com|net|org|gov|edu|ac|gen|firm|ind)\.[a-z]{2}$/.test(labels.slice(-2).join('.'))
  const registrable = labels.slice(-(twoPart ? 3 : 2)).join('.')
  if (d === registrable || d === `www.${registrable}`) return { domain: `www.${registrable}`, apex: registrable }
  return { domain: d, apex: null as string | null }
}

async function addHostname(hostname: string) {
  // Reuse one that already exists (e.g. added before and not cleaned up)
  const found = (await cf(`/zones/${zone()}/custom_hostnames?hostname=${encodeURIComponent(hostname)}`)).result as Any[]
  if (found?.length) return found[0]
  return (await cf(`/zones/${zone()}/custom_hostnames`, { method: 'POST', body: JSON.stringify({ hostname, ssl: { method: 'http', type: 'dv', settings: { min_tls_version: '1.2' } } }) })).result as Any
}

function describe(h: Any | null) {
  if (!h) return null
  return {
    hostname: h.hostname,
    status: h.status, // pending | active | moved | deleted …
    ssl: h.ssl?.status ?? 'pending',
    errors: [...((h.verification_errors ?? []) as string[]), ...(((h.ssl?.validation_errors ?? []) as Any[]).map((e) => e.message))].filter(Boolean),
    txt: h.ownership_verification?.type === 'txt' ? { name: h.ownership_verification.name, value: h.ownership_verification.value } : null,
  }
}

function records(domain: string, apex: string | null) {
  const sub = apex ? 'www' : domain.split('.')[0]
  return [
    { type: 'CNAME', name: sub, value: ORIGIN, note: `Points ${domain} to the website` },
    ...(apex
      ? [
          { type: 'CNAME', name: '@', value: ORIGIN, note: `Only if the DNS provider allows a CNAME on the root (Cloudflare, Namecheap ALIAS…). If it doesn’t (Wix, GoDaddy…), skip this and add the two records below instead.` },
          // Free forwarding by DNS (forwarddomain.net): sends ${apex} to the www site, with HTTPS
          { type: 'A', name: '@', value: '167.172.5.31', note: `If @ can’t take a CNAME: sends ${apex} to https://${domain} (free forwarding, forwarddomain.net). Delete any other A record on @ first.` },
          { type: 'TXT', name: 'fwd', value: `forward-domain=https://${domain}`, note: 'Goes with the A record above: tells the forwarding where to send visitors.' },
        ]
      : []),
  ]
}

async function domainStatus(admin: SupabaseClient, site: Any) {
  const ids = (site.cf_hostnames ?? {}) as { domain?: string; apex?: string }
  const get = async (id?: string) => (id ? ((await cf(`/zones/${zone()}/custom_hostnames/${id}`).catch(() => null))?.result as Any | null) : null)
  const [d, a] = await Promise.all([get(ids.domain), get(ids.apex)])
  const main = describe(d)
  const live = !!main && main.status === 'active' && main.ssl === 'active'
  const status = live ? 'active' : site.domain ? 'pending' : 'none'
  await admin.from('business_sites').update({ domain_status: status, domain_checked_at: new Date().toISOString() }).eq('business_id', site.business_id)
  if (live && site.domain_status !== 'active') await linkRows(admin, site.business_id, site.domain).catch((e) => console.error('hosting link rows', String(e)))
  return { domain: site.domain, apex: site.apex, status, main, apexHost: describe(a), records: site.domain ? records(site.domain, site.apex) : [] }
}

/* ---------------- handler ---------------- */

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  const admin = adminClient()
  const input = (await req.json().catch(() => ({}))) as Any

  if (input.action === 'enquiry') {
    try {
      return json(await enquiry(admin, input))
    } catch (e) {
      console.error('hosting enquiry', input.host, String(e))
      return json({ ok: false, error: 'Could not send. Please call us instead.' })
    }
  }
  if (input.action === 'serve') {
    try {
      return json(await serve(admin, input.host, input.path))
    } catch (e) {
      console.error('hosting serve', input.host, input.path, String(e))
      return json({ status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: 'Something went wrong. Please try again.' })
    }
  }

  if (input.action === 'live-sync') {
    const secret = Deno.env.get('CRON_SECRET') ?? ''
    if (!secret || !safeEqual(req.headers.get('x-cron-secret') ?? '', secret)) return json({ error: 'Not allowed' }, 401)
    const work = liveSync(admin).then((r) => (console.log('live-sync', JSON.stringify(r)), r))
    const rt = (globalThis as Any).EdgeRuntime
    if (rt?.waitUntil) {
      rt.waitUntil(work)
      return json({ started: true }, 202)
    }
    return json(await work)
  }

  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in again' }, 401)

  try {
    if (input.action === 'setup') {
      if (!(await isAgency(admin, user.id))) return json({ error: 'Only the agency can set up hosting' }, 403)
      return json(await setupWorker())
    }

    const businessId = String(input.businessId ?? '')
    if (!businessId || !(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)
    const { data: site } = await admin.from('business_sites').select('business_id, content, slug, published, domain, apex, cf_hostnames, domain_status').eq('business_id', businessId).maybeSingle()
    if (!site) return json({ error: 'Build the website first' }, 400)

    if (input.action === 'publish') {
      const slug = site.slug || (await uniqueSlug(admin, slugify(String((site.content as SiteContent)?.brand?.name ?? 'site')), businessId))
      await admin.from('business_sites').update({ slug, published: true, published_at: new Date().toISOString() }).eq('business_id', businessId)
      return json({ slug, previewUrl: `https://${slug}.${BASE}`, domain: site.domain, domainStatus: site.domain_status })
    }
    if (input.action === 'service-data') {
      // Opened in the editor: bring the website up to date first (the hourly run does the same)
      await syncSite(admin, businessId).catch((e) => console.error('service-data sync', businessId, String(e)))
      const { data: fresh } = await admin.from('business_sites').select('content').eq('business_id', businessId).maybeSingle()
      const content = (fresh?.content ?? site.content) as SiteContent
      const { data: rows } = await admin.from('site_pages').select('slug, row_id, content').eq('business_id', businessId)
      const pages = (rows ?? []) as { slug: string; row_id: string; content: Any }[]
      const maps = mapPages(pages)
      const { links } = serviceLinks(content, maps, serviceSlugs(content))
      const lib = await library(admin, businessId)
      const all = links.map((l) => l.title)
      const data: Record<string, ServicePage> = {}
      for (const l of links) data[l.href] = await servicePage(admin, businessId, content, all, l.title, l.map ? pages.find((p) => p.slug === l.map!.slug) : undefined, lib)
      for (const l of links) if (l.index < 0 && l.map) l.map.photo = data[l.href].photos[0] ?? null
      return json({ maps, data })
    }
    if (input.action === 'enquiry-emails') {
      const emails = [...new Set(((input.emails ?? []) as unknown[]).map((e) => String(e).trim().toLowerCase()).filter(Boolean))]
      const bad = emails.filter((e) => !emailOk(e))
      if (bad.length) return json({ error: `Check: ${bad.join(', ')}` }, 400)
      if (emails.length > 5) return json({ error: 'Up to 5 email addresses' }, 400)
      await admin.from('business_sites').update({ enquiry_emails: emails }).eq('business_id', businessId)
      return json({ emails })
    }
    if (input.action === 'pages') {
      const [{ data: rows }, { data: pages }] = await Promise.all([
        admin.from('content_map_rows').select('id, keyword, gbp_service, target_areas').eq('business_id', businessId).order('position'),
        admin.from('site_pages').select('row_id, slug, built_at, content').eq('business_id', businessId),
      ])
      const content = site.content as SiteContent
      const all = nextPages((pages ?? []) as { row_id: string; slug: string; content: Any }[])
      const opens = opensAt(content, rows ?? [], all)
      const advice = adviceFor(content, rows ?? [], all)
      const names = serviceLinks(content, mapPages(all), serviceSlugs(content)).links
      return json({
        rows: (rows ?? []).map((r) => {
          const pg = (pages ?? []).find((x) => x.row_id === r.id)
          const own = pg && !opens.has(r.id) ? ownText(content, all, pg.slug) : undefined
          const raw = (pg?.content ?? {}) as Any
          const c = (raw.draft ?? raw) as Any
          return {
            // Compared with the website: waits for the sync, or is the same
            state: !pg ? null : raw.gone ? 'removing' : raw.fresh ? 'new' : raw.draft ? 'changed' : 'live',
            // Another page is the page of this service
            opens: opens.get(r.id) ?? null,
            // No page of its own needed, and why
            reason: pg && !raw.gone
              ? opens.has(r.id) ? `Same service as “${names.find((l) => l.href === opens.get(r.id))?.title ?? opens.get(r.id)}”: visitors are sent to that page.` : null
              : advice.get(r.id)?.reason ?? (opens.has(r.id) ? `Already on the website: ${opens.get(r.id)} is the page for this.` : null),
            uses: opens.get(r.id) ?? advice.get(r.id)?.uses ?? null,
            // Which text goes first: the website's own, or this page's; 'check' = not compared yet
            text: !own ? null : c.beats === textKey(own) ? 'new' : c.seen === textKey(own) ? 'website' : 'check',
            rowId: r.id, keyword: r.keyword, service: r.gbp_service || r.keyword, slug: pg?.slug ?? null, title: String(c.title ?? ''), builtAt: pg?.built_at ?? null }
        }),
      })
    }
    // Compares the pages there are with the website's own text, one per call
    if (input.action === 'pages-compare') {
      const { data } = await admin.from('site_pages').select('row_id, slug, content').eq('business_id', businessId)
      const raw = (data ?? []) as { row_id: string; slug: string; content: Any }[]
      const all = nextPages(raw)
      const content = site.content as SiteContent
      const { forward } = serviceLinks(content, mapPages(all), serviceSlugs(content))
      const todo = all.filter((p) => !forward[`/${p.slug}`]).map((p) => ({ p, own: ownText(content, all, p.slug) })).filter((x) => x.own && x.p.content?.seen !== textKey(x.own) && x.p.content?.beats !== textKey(x.own))
      const x = todo[0]
      if (!x) return json({ remaining: 0 })
      const { data: items } = await admin.from('content_map_items').select('kind, text, answer').eq('row_id', x.p.row_id)
      const facts = ((items ?? []) as Any[]).filter((i) => i.kind === 'fact' || i.answer).map((i) => `${i.text} ${i.answer ?? ''}`).join(' | ')
      const seen = textKey(x.own)
      const win = await better({ admin, businessId, work: 'Website pages' }, String(x.p.content?.service ?? ''), facts, x.own!, x.p.content)
      const was = raw.find((p) => p.row_id === x.p.row_id)!.content as Any
      const next = { ...x.p.content, seen, beats: win ? seen : '' }
      // Nothing changes on the website when its own text stays first
      const { error } = await admin.from('site_pages').update({ content: was.draft || win ? { ...was, draft: next } : { ...was, seen, beats: '' } }).eq('row_id', x.p.row_id)
      if (error) throw new Error(error.message)
      return json({ slug: x.p.slug, replaced: win, remaining: todo.length - 1 })
    }
    // Off the website with the next sync (one that never was online: straight away); undo: it stays
    if (input.action === 'page-delete') {
      const { data: p } = await admin.from('site_pages').select('row_id, content').eq('business_id', businessId).eq('row_id', String(input.rowId ?? '')).maybeSingle()
      if (!p) return json({ error: 'This page is not there any more' }, 404)
      const c = p.content as Any
      const { error } = c.fresh ? await admin.from('site_pages').delete().eq('row_id', p.row_id) : await admin.from('site_pages').update({ content: { ...c, gone: !input.undo } }).eq('row_id', p.row_id)
      if (error) throw new Error(error.message)
      return json({ ok: true })
    }
    // The page as it will look after the sync
    if (input.action === 'page-preview') {
      const { data } = await admin.from('site_pages').select('row_id, slug, content').eq('business_id', businessId)
      const all = nextPages((data ?? []) as { row_id: string; slug: string; content: Any }[])
      const content = site.content as SiteContent
      const maps = mapPages(all)
      const { links } = serviceLinks(content, maps, serviceSlugs(content))
      const p = all.find((x) => x.row_id === input.rowId)
      const link = p && links.find((l) => l.map?.slug === p.slug)
      if (!p || !link) return json({ error: 'This page is not there any more' }, 404)
      const page = await servicePage(admin, businessId, content, links.map((l) => l.title), link.title, p)
      return json({ html: renderSite(content, { services: maps, noindex: true, page: { kind: 'service', index: link.index, page } }) })
    }
    // One service card of the Content Map → its page (waits for 'pages-sync')
    if (input.action === 'map-page') {
      const ids = ((input.rowIds ?? []) as unknown[]).map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 20)
      const [{ data: every }, { data: pg }, { data: cur }] = await Promise.all([
        admin.from('content_map_rows').select('*').eq('business_id', businessId).order('position'),
        admin.from('site_pages').select('row_id, slug, content').eq('business_id', businessId),
        admin.from('business_sites').select('live').eq('business_id', businessId).maybeSingle(),
      ])
      const rows = ((every ?? []) as Any[]).filter((r) => ids.includes(r.id))
      if (!rows.length) return json({ error: 'This service is not in the Content Map any more' }, 404)
      const content = site.content as SiteContent
      const raw = (pg ?? []) as { row_id: string; slug: string; content: Any }[]
      const all = nextPages(raw)
      const skip = (reason: string) => json({ result: 'skipped', reason })
      const nameOf = (r: Any) => String(r.gbp_service || r.keyword)
      const mine = rows.filter((r) => raw.some((p) => p.row_id === r.id))
      const opens = opensAt(content, every ?? [], all)
      let row = mine.find((r) => all.some((p) => p.row_id === r.id) && !opens.has(r.id))
      if (!row) {
        if (mine.some((r) => all.some((p) => p.row_id === r.id))) return skip(`Same service as the page ${opens.get(mine.find((r) => opens.has(r.id))!.id)}: visitors are sent there.`)
        const goneNames = Object.values(((cur?.live as Any)?.gonePages ?? {}) as Record<string, string>)
        if (mine.length || rows.some((r) => goneNames.includes(nameOf(r)))) return skip('Its page was deleted. To have it again, click Write page in Website → Service pages.')
        const advice = adviceFor(content, every ?? [], all)
        // The website's own page of this service: its address and place in the menu go to the page from the map
        const takes = (r: Any) => serviceLinks(content, [...mapPages(all), { slug: '-', service: nameOf(r), title: nameOf(r) }], serviceSlugs(content)).links.some((l) => l.map?.slug === '-' && l.index >= 0)
        row = rows.find((r) => !opens.has(r.id) && (!advice.has(r.id) || (advice.get(r.id)!.card && takes(r))))
        if (!row) return skip(rows.map((r) => advice.get(r.id)?.reason).find(Boolean) ?? `Already on the website: ${opens.get(rows[0].id)} is the page for this.`)
      }
      const card = [row, ...rows.filter((r) => r !== row)]
      const { data: items } = await admin.from('content_map_items').select('row_id, kind, text, answer, photo_id, review_id').in('row_id', card.map((r) => r.id)).order('created_at')
      const next = mapCopy(card, (items ?? []) as Any[])
      const there = raw.find((p) => p.row_id === row!.id)
      const text = there && ((there.content.draft ?? there.content) as Any)
      const was = text?.map as MapCopy | undefined
      if (there && was && was.key === next.key) {
        if (sameCopy(was, next)) return json({ result: there.content.draft ? 'updated' : 'same', rowId: row.id, slug: there.slug })
        // Only photos or reviews changed: the text stays, no AI
        const { error } = await admin.from('site_pages').update({ content: { ...there.content, draft: { ...text, map: next } } }).eq('row_id', row.id)
        if (error) throw new Error(error.message)
        return json({ result: 'updated', rowId: row.id, slug: there.slug })
      }
      try {
        const done = await writePage(admin, businessId, row, site, new Set(raw.filter((p) => p.row_id !== row!.id).map((p) => p.slug)), undefined, false, false, card)
        return json({ result: there ? 'updated' : 'new', rowId: row.id, slug: done.slug })
      } catch (e) {
        const wait = waitReply(e, input.phases)
        if (wait) return json(wait)
        throw e
      }
    }
    // Everything that waits goes onto the website (only = just the pages of these rows)
    if (input.action === 'pages-sync') {
      const { data } = await admin.from('site_pages').select('row_id, slug, content').eq('business_id', businessId)
      const only = Array.isArray(input.only) ? (input.only as unknown[]).map(String) : null
      const all = ((data ?? []) as { row_id: string; slug: string; content: Any }[]).filter((p) => !only || only.includes(p.row_id))
      const { data: cur } = await admin.from('business_sites').select('live').eq('business_id', businessId).maybeSingle()
      const goneList = { ...(((cur?.live as Any)?.gonePages ?? {}) as Record<string, string>) }
      const removed = only ? [] : all.filter((p) => p.content?.gone)
      const online = nextPages(all).filter((p) => all.find((x) => x.row_id === p.row_id)!.content?.draft)
      for (const p of removed) goneList[p.slug] = String(p.content.service ?? p.slug)
      for (const p of online) delete goneList[p.slug]
      // The old addresses are kept first: nobody lands on "not found" in between
      const { error: e1 } = await admin.from('business_sites').update({ live: { ...((cur?.live as Any) ?? {}), gonePages: goneList } }).eq('business_id', businessId)
      if (e1) throw new Error(e1.message)
      for (const p of online) {
        const { error } = await admin.from('site_pages').update({ content: p.content }).eq('row_id', p.row_id)
        if (error) throw new Error(error.message)
      }
      if (removed.length) {
        const { error } = await admin.from('site_pages').delete().in('row_id', removed.map((p) => p.row_id))
        if (error) throw new Error(error.message)
      }
      if (site.domain && site.domain_status === 'active') {
        await linkRows(admin, businessId, site.domain)
        // Services without a page of their own: their posts lead to the page that covers them, not to an address that isn't there
        const { data: rows } = await admin.from('content_map_rows').select('id, keyword, gbp_service, target_areas, page_url, cta_url').eq('business_id', businessId).order('position')
        const { data: after } = await admin.from('site_pages').select('row_id, slug, content').eq('business_id', businessId)
        const now = ((after ?? []) as { row_id: string; slug: string; content: Any }[]).filter((p) => !p.content?.fresh)
        const advice = adviceFor(site.content as SiteContent, rows ?? [], now)
        for (const r of rows ?? []) {
          const uses = advice.get(r.id)?.uses
          const old = String(r.page_url ?? '')
          const ours = !old || old.startsWith('/') || old.replace(/^https?:\/\/(www\.)?/, '').startsWith(`${String(site.domain).replace(/^www\./, '')}/`)
          const url = `https://${site.domain}${uses}`
          if (!uses || !ours || old === url) continue
          await admin.from('content_map_rows').update({ page_url: url, ...(!r.cta_url || r.cta_url === old || (old && String(r.cta_url).startsWith(`${old}#`)) ? { cta_url: `${url}#contact` } : {}), updated_at: new Date().toISOString() }).eq('id', r.id)
        }
        // Post buttons of a deleted page go to the services
        const content = site.content as SiteContent
        const to = `https://${site.domain}${content.hidden.includes('services') ? '' : '/services'}`
        for (const p of removed) {
          const old = `https://${site.domain}/${p.slug}`
          await admin.from('content_map_rows').update({ page_url: to, updated_at: new Date().toISOString() }).eq('id', p.row_id).eq('page_url', old)
          await admin.from('content_map_rows').update({ cta_url: `${to}#contact` }).eq('id', p.row_id).like('cta_url', `${old}%`)
        }
      }
      return json({ online: online.length, removed: removed.length, published: !!site.published })
    }
    // A page that leads to another one of the same service becomes a page of its own (its text is there already: no AI)
    if (input.action === 'page-apart') {
      const { data: p } = await admin.from('site_pages').select('row_id, content').eq('business_id', businessId).eq('row_id', String(input.rowId ?? '')).maybeSingle()
      if (!p) return json({ error: 'This page is not there any more' }, 404)
      const c = p.content as Any
      const { draft: _d, fresh: _f, gone: _g, ...now } = (c.draft ?? c) as Any
      const { error } = await admin.from('site_pages').update({ content: { ...c, gone: false, draft: { ...now, apart: true } } }).eq('row_id', p.row_id)
      if (error) throw new Error(error.message)
      return json({ ok: true })
    }
    if (input.action === 'pages-build') {
      const { data: rows } = await admin.from('content_map_rows').select('*').eq('business_id', businessId).order('position')
      const { data: pages } = await admin.from('site_pages').select('row_id, slug, content').eq('business_id', businessId)
      const have = new Map((pages ?? []).map((p) => [p.row_id, p.slug]))
      // Only services without a page: another keyword of a service that has one doesn't get a second
      const opens = opensAt(site.content as SiteContent, rows ?? [], nextPages((pages ?? []) as { row_id: string; slug: string; content: Any }[]))
      // Services like another one get no page (and use no AI) unless someone asks for that page itself
      const advice = adviceFor(site.content as SiteContent, rows ?? [], nextPages((pages ?? []) as { row_id: string; slug: string; content: Any }[]))
      for (const id of advice.keys()) if (!opens.has(id)) opens.set(id, '')
      const todo = (rows ?? []).filter((r) => (input.rowId ? r.id === input.rowId : !opens.has(r.id) && (input.rebuild || !have.has(r.id)))).filter((r) => !((input.skip ?? []) as string[]).includes(r.id)).slice(0, input.phases ? 1 : 4) // ~20 s each; in phases one at a time
      if (!todo.length) return json({ built: [], message: (rows ?? []).length ? 'Every service that needs a page has one' : 'Add keywords in the Content Map first' })
      const taken = new Set((pages ?? []).filter((p) => !todo.some((t) => t.id === p.row_id)).map((p) => p.slug))
      const built: string[] = []
      const failed: string[] = []
      const kept: string[] = []
      const until = input.phases ? undefined : Date.now() + 60_000
      for (const r of todo) {
        try {
          const done = await writePage(admin, businessId, r, site, taken, until, false, !!input.anyway && !advice.get(r.id)?.card)
          ;(done.kept ? kept : built).push(done.slug)
        } catch (e) {
          const wait = waitReply(e, input.phases)
          if (wait) return json(wait)
          failed.push(e instanceof Error ? e.message : String(e))
        }
      }
      const remaining = (rows ?? []).filter((r) => !input.rowId && !input.rebuild && !have.has(r.id) && !opens.has(r.id) && !todo.includes(r) && !((input.skip ?? []) as string[]).includes(r.id)).length
      return json({ built, kept, failed, remaining, tried: todo.map((r) => r.id) })
    }
    if (input.action === 'unpublish') {
      await admin.from('business_sites').update({ published: false }).eq('business_id', businessId)
      return json({ ok: true })
    }
    if (input.action === 'domain-add') {
      const { domain, apex } = parseDomain(input.domain)
      const { data: taken } = await admin.from('business_sites').select('business_id').or(`domain.eq.${domain},apex.eq.${domain}${apex ? `,domain.eq.${apex},apex.eq.${apex}` : ''}`).neq('business_id', businessId).limit(1)
      if (taken?.length) return json({ error: 'That domain is already connected to another business' }, 409)
      // Replace a different domain connected before
      const old = (site.cf_hostnames ?? {}) as { domain?: string; apex?: string }
      if (site.domain && site.domain !== domain) for (const id of [old.domain, old.apex]) if (id) await cf(`/zones/${zone()}/custom_hostnames/${id}`, { method: 'DELETE' }).catch(() => null)
      const d = await addHostname(domain)
      const a = apex ? await addHostname(apex) : null
      await admin
        .from('business_sites')
        .update({ domain, apex, cf_hostnames: { domain: d.id, ...(a ? { apex: a.id } : {}) }, domain_status: 'pending', domain_checked_at: new Date().toISOString() })
        .eq('business_id', businessId)
      return json(await domainStatus(admin, { ...site, domain, apex, cf_hostnames: { domain: d.id, apex: a?.id } }))
    }
    if (input.action === 'domain-status') {
      if (!site.domain) return json({ status: 'none', records: [] })
      return json(await domainStatus(admin, site))
    }
    if (input.action === 'domain-remove') {
      const ids = (site.cf_hostnames ?? {}) as { domain?: string; apex?: string }
      for (const id of [ids.domain, ids.apex]) if (id) await cf(`/zones/${zone()}/custom_hostnames/${id}`, { method: 'DELETE' }).catch(() => null)
      await admin.from('business_sites').update({ domain: null, apex: null, cf_hostnames: {}, domain_status: 'none' }).eq('business_id', businessId)
      return json({ ok: true })
    }
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    console.error('hosting', input.action, String(e))
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})
