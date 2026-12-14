// supabase/functions/hosting/index.ts
// Hosting for websites made by the site builder, on Cloudflare (zone localoctosites.com, Cloudflare for SaaS).
//
// Public (called by the Cloudflare Worker "localocto-sites" for every page view; Verify JWT off):
//   POST { action: 'serve', host, path } → { status, headers, body } or { status, location } (redirect)
//     <slug>.localoctosites.com  = preview: noindex (meta + X-Robots-Tag + robots.txt Disallow). Once the client's domain is
//                                  active it 301-redirects there, so the site opens only on the client's domain.
//     client domain (e.g. www.x.com) = the live site; the bare domain (x.com) 301-redirects to it.
//     Pages: /  /blog  /blog/<slug>  /robots.txt  /sitemap.xml  (anything else → 404 page in the site's template)
//   POST { action: 'enquiry', host, name, phone, email, message, page, company } — the contact form (Worker path /__enquiry):
//     saved in site_enquiries and emailed to business_sites.enquiry_emails. "company" is a hidden trap field for bots.
//   The Worker turns the JSON into the response (Supabase functions can't send HTML themselves) and caches it 5 minutes.
//
// Signed in (member of the business):
//   { action: 'publish', businessId }          → gives the site its preview address and puts it online
//   { action: 'unpublish', businessId }        → takes it offline (preview and domain show "not found")
//   { action: 'domain-add', businessId, domain } → adds www + bare domain as Cloudflare custom hostnames; returns the DNS records
//   { action: 'domain-status', businessId }    → checks Cloudflare; when both certificate and hostname are active → live
//   { action: 'domain-remove', businessId }    → removes the custom hostnames; the preview works again
//   { action: 'enquiry-emails', businessId, emails } → where contact-form enquiries are emailed
//   { action: 'setup' }  (agency)              → uploads the Worker and its route (*/*) to Cloudflare. Run once (and after Worker changes).
//
// Secrets: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ZONE_ID, CLOUDFLARE_ACCOUNT_ID; GMAIL_USER, GMAIL_APP_PASSWORD (enquiry emails).
import { adminClient, functionsUrl, getUser, isAgency, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { sendGmail } from '../_shared/email.ts'
import { renderSite, type BlogArticle, type BlogCard } from '../../../src/lib/site/render.ts'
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
    if (d.status === 200) {
      res.headers.set('cache-control', 'public, max-age=300')
      ctx.waitUntil(cache.put(key, res.clone()))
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
  const site = await siteByHost(admin, input.host, 'business_id, published, enquiry_emails, content')
  if (!site?.published) return { ok: false, error: 'This website is not available.' }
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
  const cols = 'business_id, content, slug, published, domain, apex, domain_status'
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

  if (path === '/sitemap.xml') {
    const urls = [`${origin}/`, ...(hasBlog ? [`${origin}/blog`] : []), ...posts.map((p) => `${origin}/blog/${p.slug}`)]
    const lastmod = (i: number) => (i >= (hasBlog ? 2 : 1) ? `<lastmod>${posts[i - 2]?.published_at?.slice(0, 10) ?? ''}</lastmod>` : '')
    return text(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u, i) => `<url><loc>${xmlEsc(u)}</loc>${lastmod(i)}</url>`).join('')}</urlset>\n`,
      'application/xml; charset=utf-8',
      robotsHeader,
    )
  }

  const opts = { hasBlog, noindex: preview }
  if (path === '/' || path === '/index.html') return html(renderSite(content, { ...opts, canonical: `${origin}/` }), 200, robotsHeader)
  if (path === '/blog' || path === '/blog/') return html(renderSite(content, { ...opts, page: { kind: 'blog', posts }, canonical: `${origin}/blog` }), 200, robotsHeader)
  const m = path.match(/^\/blog\/([a-z0-9-]{1,90})\/?$/)
  if (m) {
    const { data: post } = await admin.from('blog_posts').select('slug, title, meta_description, body, image_url, published_at').eq('business_id', site.business_id).eq('slug', m[1]).maybeSingle()
    if (post) return html(renderSite(content, { ...opts, page: { kind: 'post', post: post as BlogArticle }, canonical: `${origin}/blog/${m[1]}` }), 200, robotsHeader)
  }
  return html(renderSite(content, { ...opts, page: { kind: 'notfound' } }), 404, { 'x-robots-tag': 'noindex' })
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
      ? [{ type: 'CNAME', name: '@', value: ORIGIN, note: `Only if the DNS provider allows a CNAME on the root (Cloudflare, Namecheap ALIAS…). Otherwise use domain forwarding: ${apex} → https://${domain} (permanent / 301).` }]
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
    if (input.action === 'enquiry-emails') {
      const emails = [...new Set(((input.emails ?? []) as unknown[]).map((e) => String(e).trim().toLowerCase()).filter(Boolean))]
      const bad = emails.filter((e) => !emailOk(e))
      if (bad.length) return json({ error: `Check: ${bad.join(', ')}` }, 400)
      if (emails.length > 5) return json({ error: 'Up to 5 email addresses' }, 400)
      await admin.from('business_sites').update({ enquiry_emails: emails }).eq('business_id', businessId)
      return json({ emails })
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
