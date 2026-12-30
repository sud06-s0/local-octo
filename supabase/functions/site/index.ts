// supabase/functions/site/index.ts
// Website builder (agency only while in testing). Signed-in POST bodies:
//   { action: 'build', businessId, template }                       -> builds the whole site from the Google Business Profile
//        (profile, hours, services, service areas, photos, reviews, posts) + the photo library, Groq writes the copy;
//        saves it to business_sites and returns { content }
//   { action: 'edit', businessId, target, instruction, content }     -> AI change to one section ('hero', 'about', … 'header',
//        'footer') or the whole site ('all'); returns { content } (the app saves it and keeps Undo/Redo)
//   { action: 'service-blog', businessId }                          -> writes the next of the up-to-4 service articles (one per
//        website service, first 4, written once — businesses.widget_settings.serviceBlogs lists the done ones);
//        returns { post, left } or { done: true }. The app calls it after building the site.
//   { action: 'pages', businessId, content }                        -> writes the extra text for the menu pages: a short intro
//        per page and more About text (service pages come from the Content Map, see hosting 'map-page'); returns { pages } (PagesText) for the
//        app to merge into its content (the app saves it). New builds get it straight away.
// The AI works in phases because Groq limits the tokens per minute (_shared/groq.ts). With phases: true (src/lib/ai.ts):
//   build → { home } first, then again with that home → { content } · edit 'all' → { content, targets }, then one edit per
//   target
//   { wait: seconds } instead of an answer = the minute's limit is reached, ask the same again after that.
// POST with x-cron-secret (planner, every hour): finishes page text that was left halfway.
// Secrets: GROQ_API_KEY (optional GROQ_MODEL), CRON_SECRET. Uses the existing Google connection when there is one.

import { adminClient, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { accessTokenFor, gbp } from '../_shared/gbp.ts'
import { DEFAULT_ORDER, mergePages, needsPages, type Img, type PagesText, type SectionId, type SiteContent, type TemplateId } from '../../../src/lib/site/types.ts'
import { advise } from '../../../src/lib/site/advise.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { loadProfile, pickKeywords, profileLines } from '../_shared/profile.ts'
import { chosenAreas } from '../_shared/chosenAreas.ts'
import { AiBusy, type AiFor, AiLimit, groqJson, waitReply } from '../_shared/groq.ts'
import { safeEqual } from '../_shared/http.ts'
import { writeBlogPost } from '../_shared/blog.ts'

// deno-lint-ignore no-explicit-any
type Any = any

const TEMPLATES: TemplateId[] = ['warm', 'modern', 'bold', 'fresh', 'elegant']
const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY']
const prettyId = (id: string) => id.replace(/^.*:/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
const t12 = (h?: number, m?: number) => {
  const hh = h ?? 0
  return `${((hh + 11) % 12) + 1}:${String(m ?? 0).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`
}
const fmtDate = (d: string) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '')

/* ---------------- gather everything we know about the business ---------------- */

async function gather(admin: SupabaseClient, businessId: string) {
  const [{ data: b }, { data: audit }, { data: photos }, { data: reviews }, { data: faqs }, profile] = await Promise.all([
    admin.from('businesses').select('id, name, address, phone, website, google_rating, google_review_count, post_settings, video_settings').eq('id', businessId).maybeSingle(),
    admin.from('business_audits').select('keywords, report').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    admin.from('business_photos').select('url, seo_url, seo_description, notes, source').eq('business_id', businessId).order('created_at', { ascending: false }).limit(60),
    admin.from('reviews').select('author, author_photo_url, rating, text, review_created_at').eq('business_id', businessId).gte('rating', 4).neq('text', '').order('review_created_at', { ascending: false }).limit(12),
    admin.from('faqs').select('question, answer').eq('business_id', businessId).order('position').order('created_at').limit(40),
    loadProfile(admin, businessId),
  ])
  if (!b) throw new Error('Business not found')
  const rb = (audit?.report as Any)?.business ?? {}

  const info: Any = {
    name: rb.name || b.name || '',
    category: rb.category || '',
    categories: [] as string[],
    description: '',
    phone: b.phone || '',
    website: b.website || '',
    address: rb.address || b.address || '',
    city: '',
    lat: rb.lat ?? null,
    lng: rb.lng ?? null,
    mapsUrl: '',
    reviewUrl: '',
    hours: [] as { day: string; time: string }[],
    services: [] as { name: string; description: string }[],
    areas: [] as string[],
    posts: [] as { summary: string; image: string; url: string; date: string }[],
    gbpPhotos: [] as Img[],
    logo: String((b.post_settings as Any)?.logoUrl || (b.video_settings as Any)?.logoUrl || ''),
    source: 'app',
  }

  // Google Business Profile (when connected)
  const { data: conn } = await admin.from('google_connections').select('location_name, account_name').eq('business_id', businessId).maybeSingle()
  if (conn?.location_name) {
    try {
      const { token } = await accessTokenFor(admin, businessId)
      const mask = 'title,categories,profile,serviceItems,regularHours,phoneNumbers,websiteUri,storefrontAddress,latlng,serviceArea,metadata'
      const l = await gbp(token, `https://mybusinessbusinessinformation.googleapis.com/v1/${conn.location_name}?readMask=${mask}`)
      info.source = 'gbp'
      info.name = l.title || info.name
      info.category = l.categories?.primaryCategory?.displayName || info.category
      info.categories = (l.categories?.additionalCategories ?? []).map((c: Any) => c.displayName).filter(Boolean)
      info.description = l.profile?.description ?? ''
      info.phone = l.phoneNumbers?.primaryPhone || info.phone
      info.website = l.websiteUri || info.website
      const a = l.storefrontAddress
      if (a) {
        info.address = [...(a.addressLines ?? []), a.locality, [a.administrativeArea, a.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ')
        info.city = a.locality || ''
      }
      if (l.latlng) [info.lat, info.lng] = [l.latlng.latitude, l.latlng.longitude]
      info.mapsUrl = l.metadata?.mapsUri ?? ''
      info.reviewUrl = l.metadata?.mapsUri ?? ''
      // hours: group days with the same times
      const byDay = new Map<string, string[]>()
      for (const p of l.regularHours?.periods ?? []) {
        const d = p.openDay
        const span = `${t12(p.openTime?.hours, p.openTime?.minutes)} – ${t12(p.closeTime?.hours, p.closeTime?.minutes)}`
        byDay.set(d, [...(byDay.get(d) ?? []), span])
      }
      if (byDay.size) {
        const rows = DAYS.map((d) => ({ d, t: (byDay.get(d) ?? []).join(', ') || 'Closed' }))
        const groups: { from: string; to: string; t: string }[] = []
        for (const r of rows) {
          const last = groups[groups.length - 1]
          if (last && last.t === r.t) last.to = r.d
          else groups.push({ from: r.d, to: r.d, t: r.t })
        }
        const nice = (d: string) => d.slice(0, 1) + d.slice(1, 3).toLowerCase()
        info.hours = groups.map((g) => ({ day: g.from === g.to ? nice(g.from) : `${nice(g.from)}–${nice(g.to)}`, time: g.t }))
      }
      const typeNames = new Map<string, string>()
      for (const c of [l.categories?.primaryCategory, ...(l.categories?.additionalCategories ?? [])]) for (const t of c?.serviceTypes ?? []) if (t.serviceTypeId) typeNames.set(t.serviceTypeId, t.displayName)
      info.services = (l.serviceItems ?? [])
        .map((s: Any) =>
          s.freeFormServiceItem
            ? { name: s.freeFormServiceItem.label?.displayName ?? '', description: s.freeFormServiceItem.label?.description ?? '' }
            : { name: typeNames.get(s.structuredServiceItem?.serviceTypeId ?? '') ?? prettyId(s.structuredServiceItem?.serviceTypeId ?? ''), description: s.structuredServiceItem?.description ?? '' },
        )
        .filter((s: Any) => s.name)
        .slice(0, 12)
      info.areas = (l.serviceArea?.places?.placeInfos ?? []).map((p: Any) => String(p.placeName ?? '').split(',')[0].trim()).filter(Boolean)

      if (conn.account_name) {
        const base = `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}`
        const [posts, media] = await Promise.allSettled([gbp(token, `${base}/localPosts?pageSize=10`), gbp(token, `${base}/media?pageSize=50`)])
        if (posts.status === 'fulfilled')
          info.posts = (posts.value.localPosts ?? [])
            .filter((p: Any) => p.summary && (p.state ?? 'LIVE') === 'LIVE')
            .slice(0, 6)
            .map((p: Any) => ({ summary: String(p.summary).slice(0, 600), image: p.media?.[0]?.googleUrl ?? '', url: p.callToAction?.url ?? p.searchUrl ?? '', date: p.createTime ?? '' }))
        if (media.status === 'fulfilled') {
          const items = (media.value.mediaItems ?? []).filter((m: Any) => m.mediaFormat === 'PHOTO' && m.googleUrl)
          const logo = items.find((m: Any) => m.locationAssociation?.category === 'LOGO')
          if (!info.logo && logo) info.logo = logo.googleUrl
          info.gbpPhotos = items
            .filter((m: Any) => !['LOGO', 'PROFILE'].includes(m.locationAssociation?.category ?? ''))
            .map((m: Any) => ({ url: m.googleUrl, alt: m.description || info.name }))
        }
      }
    } catch (e) {
      console.error('gbp', String(e))
    }
  }
  if (!info.city && info.address) {
    const parts = String(info.address).split(',').map((p: string) => p.trim())
    const i = parts.findIndex((p) => /\d{6}/.test(p) || /karnataka|maharashtra|tamil nadu|kerala|telangana|gujarat|delhi|west bengal|india/i.test(p))
    info.city = i > 0 ? parts[i - 1].replace(/\d+/g, '').trim() : ''
  }

  // The areas chosen in onboarding, else the ones on Google
  const chosen = await chosenAreas(admin, businessId).catch((e) => (console.error('site areas', String(e)), [] as string[]))
  if (chosen.length) info.areas = chosen

  // With a Content Map, the website has exactly its services: Sync with website then makes their pages
  const { data: mapRows } = await admin.from('content_map_rows').select('id, keyword, gbp_service, target_areas').eq('business_id', businessId).order('position')
  const mapped = ((mapRows ?? []) as Any[]).map((r) => ({ id: String(r.id), service: String(r.gbp_service || r.keyword), areas: (r.target_areas ?? []) as string[] }))
  const none = { brand: { name: info.name, city: info.city }, areas: { places: info.areas }, hidden: [], services: { items: [] } } as unknown as SiteContent
  const repeats = advise(none, [], mapped, [])
  const mapServices = mapped.filter((r) => !repeats.has(r.id)).slice(0, 8).map((r) => ({ name: r.service, description: info.services.find((s) => s.name.trim().toLowerCase() === r.service.trim().toLowerCase())?.description ?? '' }))
  if (mapServices.length) info.services = mapServices
  // What the business told us there helps every other page too
  const { data: mapItems } = mapped.length ? await admin.from('content_map_items').select('row_id, kind, text, answer').eq('business_id', businessId).in('kind', ['fact', 'question']).order('created_at') : { data: [] }
  const told = mapped
    .map((r) => {
      const its = ((mapItems ?? []) as Any[]).filter((x) => x.row_id === r.id)
      const parts = [...its.filter((x) => x.kind === 'fact').map((x) => String(x.text)), ...its.filter((x) => x.kind === 'question' && String(x.answer ?? '').trim()).map((x) => `${x.text} ${x.answer}`)]
      return parts.length ? `${r.service}: ${parts.join('; ')}` : ''
    })
    .filter(Boolean)
    .join('\n')
    .slice(0, 3000)

  const library: Img[] = (photos ?? [])
    .filter((p: Any) => p.notes?.usable !== false)
    .map((p: Any) => ({ url: p.seo_url || p.url, alt: p.seo_description || p.notes?.caption || info.name }))
  const imgs = [...library, ...info.gbpPhotos.filter((g: Img) => !library.some((l) => l.url === g.url))]

  return {
    info,
    imgs,
    told: told ? `True facts from the business, per service (use them where they fit):\n${told}\n` : '',
    fixed: mapServices.map((s) => s.name), // the services the website must have, from the Content Map
    keywords: pickKeywords(profile, audit?.keywords as string[] | null),
    extra: profileLines(profile, 'website', 'faqs'),
    reviews: (reviews ?? []).map((r: Any) => ({ author: r.author ?? 'Customer', photo: r.author_photo_url ?? '', rating: r.rating ?? 5, date: fmtDate(r.review_created_at), text: String(r.text).slice(0, 700) })),
    rating: b.google_rating ? Number(b.google_rating) : null,
    count: b.google_review_count ?? null,
    faqs: (faqs ?? []).map((f: Any) => ({ q: f.question, a: f.answer })),
  }
}

/* ---------------- build ---------------- */

// Written in phases, each small enough for the AI plan's tokens per minute:
//   1 = top of the home page, about, services · 2 = the other sections (then it is saved) · afterwards 'pages'.
//   The app asks for each phase; without phases (or from the hourly run) they follow each other here.

/** half 1 or 2; the answers of both make the home page (homeContent). */
async function writeHome(w: AiFor, g: Awaited<ReturnType<typeof gather>>, half: 1 | 2, until?: number): Promise<Any> {
  const i = g.info
  const svcSource = i.services.length ? i.services : [i.category, ...i.categories].filter(Boolean).map((n: string) => ({ name: n, description: '' }))
  const prompt = `You are writing the copy for a local business website (one home page). Use ONLY the facts below; do not invent prices, awards, years or numbers that are not given. Simple, warm Indian English. Local SEO: use the city and the search keywords naturally, never stuffed — the SEO title and the hero title must each contain the first keyword word for word, and every service, FAQ answer and About paragraph must contain at least one of the keywords word for word.

BUSINESS: ${i.name}
Category: ${i.category}${i.categories.length ? ` (also: ${i.categories.join(', ')})` : ''}
City: ${i.city} · Address: ${i.address}
Google profile description: ${i.description || '(none)'}
Services on Google: ${svcSource.map((s: Any) => s.name + (s.description ? ` — ${s.description}` : '')).join(' | ') || '(none)'}
Search keywords: ${g.keywords.join(', ') || '(none)'}
${g.extra ? g.extra.slice(0, 3500) + '\n' : ''}${g.told}Service areas: ${i.areas.join(', ') || '(none)'}
What customers say: ${g.reviews.slice(0, 5).map((r) => r.text.slice(0, 200)).join(' | ') || '(none)'}
Recent Google posts: ${i.posts.map((p: Any) => p.summary.slice(0, 160)).join(' | ') || '(none)'}
Existing FAQs (kept; never repeat them): ${g.faqs.map((f: Any) => f.q).join(' | ').slice(0, 1500) || 'none'}

Reply with JSON only, this exact shape:
${half === 1 ? `{"seo":{"title":"under 60 chars, business type + city","description":"under 155 chars"},
 "hero":{"eyebrow":"2-3 words · city","title":"H1, 6-10 words with main service and city","subtitle":"1-2 sentences","ctaLabel":"Call Now","badges":["3 short trust points from the facts, 2-4 words each"]},
 "about":{"eyebrow":"Our story","title":"About <short name>","paragraphs":["2 or 3 paragraphs, 50-90 words each"]},
 "services":{"eyebrow":"1-2 words","title":"heading","subtitle":"1 sentence","items":[{"title":"service name","text":"30-45 words"}]}}
${g.fixed.length ? `Write one service item for EACH of these, titles word for word: ${g.fixed.map((n) => JSON.stringify(n)).join(', ')}.` : `Write ${Math.min(6, Math.max(3, svcSource.length))} service items${svcSource.length ? ' based on the Google services' : ''}.`}` : `{"gallery":{"eyebrow":"Gallery","title":"heading","subtitle":"1 sentence"},
 "areas":{"eyebrow":"short","title":"heading with city","subtitle":"1 sentence","places":["${i.areas.length ? 'the service areas above' : 'up to 10 real, well-known localities near the address'}"]},
 "reviews":{"eyebrow":"short","title":"heading","subtitle":"1 sentence"},
 "faqs":{"eyebrow":"FAQs","title":"heading","items":[{"q":"question customers ask","a":"2-3 sentence answer from the facts"}]},
 "news":{"eyebrow":"News · city","title":"heading","subtitle":"1 sentence","titles":["a short headline for each recent Google post, same order"]},
 "contact":{"eyebrow":"Contact","title":"heading","subtitle":"1 sentence","note":"1 short sentence"},
 "footer":{"about":"1-2 sentences"}}
Write ${Math.max(0, 5 - g.faqs.length)} FAQ items.`}`
  return await groqJson(w, prompt, half === 1 ? 3500 : 3000, { until })
}

/** The home page from the facts and the AI's texts. */
function homeContent(g: Awaited<ReturnType<typeof gather>>, template: TemplateId, ai: Any): SiteContent {
  const i = g.info
  // Assign photos: hero, about, services, areas from the library first; gallery shows the rest
  const pool = [...g.imgs]
  const take = () => pool.shift() ?? null
  const hero = take()
  const about = take()
  const wrote = (ai.services?.items ?? []) as Any[]
  const low = (x: unknown) => String(x ?? '').trim().toLowerCase()
  const items = g.fixed.length ? g.fixed.map((title) => ({ title, text: wrote.find((s) => low(s.title) === low(title))?.text ?? i.services.find((s) => s.name === title)?.description ?? '' })) : wrote.slice(0, 6)
  const svcItems = items.map((s: Any) => ({ title: String(s.title ?? ''), text: String(s.text ?? ''), image: take() }))
  const areasImg = take()
  const gallery = [...g.imgs].slice(0, 24)
  const newsTitles: string[] = ai.news?.titles ?? []
  const news = i.posts.map((p: Any, k: number) => ({
    date: fmtDate(p.date),
    title: String(newsTitles[k] ?? p.summary.split(/[.!?]/)[0]).slice(0, 90),
    text: p.summary,
    image: p.image ? { url: p.image, alt: i.name } : gallery[k % Math.max(1, gallery.length)] ?? null,
    url: p.url,
  }))
  const s = (o: Any, k: string) => String(o?.[k] ?? '')

  return {
    version: 1,
    template,
    brand: {
      name: i.name,
      category: i.category,
      logoUrl: i.logo,
      phone: i.phone,
      email: '',
      address: i.address,
      city: i.city,
      lat: i.lat,
      lng: i.lng,
      mapsUrl: i.mapsUrl,
      reviewUrl: i.reviewUrl,
      hours: i.hours,
      socials: { facebook: '', instagram: '', youtube: '' },
      primary: '',
    },
    seo: { title: s(ai.seo, 'title') || i.name, description: s(ai.seo, 'description') },
    order: [...DEFAULT_ORDER],
    hidden: [],
    hero: { eyebrow: s(ai.hero, 'eyebrow'), title: s(ai.hero, 'title') || i.name, subtitle: s(ai.hero, 'subtitle'), ctaLabel: s(ai.hero, 'ctaLabel') || 'Call Now', image: hero, badges: (ai.hero?.badges ?? []).slice(0, 4).map(String) },
    about: { eyebrow: s(ai.about, 'eyebrow'), title: s(ai.about, 'title'), paragraphs: (ai.about?.paragraphs ?? []).map(String).slice(0, 4), image: about },
    services: { eyebrow: s(ai.services, 'eyebrow'), title: s(ai.services, 'title'), subtitle: s(ai.services, 'subtitle'), items: svcItems },
    gallery: { eyebrow: s(ai.gallery, 'eyebrow') || 'Gallery', title: s(ai.gallery, 'title'), subtitle: s(ai.gallery, 'subtitle'), images: gallery },
    areas: { eyebrow: s(ai.areas, 'eyebrow'), title: s(ai.areas, 'title'), subtitle: s(ai.areas, 'subtitle'), image: areasImg, places: (i.areas.length ? i.areas : (ai.areas?.places ?? [])).map(String).slice(0, 16) },
    reviews: { eyebrow: s(ai.reviews, 'eyebrow'), title: s(ai.reviews, 'title'), subtitle: s(ai.reviews, 'subtitle'), rating: g.rating, count: g.count, items: g.reviews.slice(0, 10) },
    faqs: { eyebrow: s(ai.faqs, 'eyebrow') || 'FAQs', title: s(ai.faqs, 'title') || 'Frequently asked questions', items: [...g.faqs, ...(ai.faqs?.items ?? []).map((f: Any) => ({ q: String(f.q ?? '').trim(), a: String(f.a ?? '').trim() })).filter((f: Any) => f.q && f.a && !g.faqs.some((x: Any) => String(x.q).trim().toLowerCase() === f.q.toLowerCase())).slice(0, Math.max(0, 5 - g.faqs.length))] },
    news: { eyebrow: s(ai.news, 'eyebrow'), title: s(ai.news, 'title'), subtitle: s(ai.news, 'subtitle'), items: news },
    contact: { eyebrow: s(ai.contact, 'eyebrow') || 'Contact', title: s(ai.contact, 'title'), subtitle: s(ai.contact, 'subtitle'), note: s(ai.contact, 'note') },
    footer: { about: s(ai.footer, 'about') },
  }
}

/* ---------------- menu pages: page intros, more About text ---------------- */

/** The page intros and the longer About text. */
async function writePages(w: AiFor, g: Awaited<ReturnType<typeof gather>>, c: SiteContent, until?: number): Promise<PagesText> {
  const i = g.info
  const pageIds = c.order.filter((id) => id !== 'hero' && !c.hidden.includes(id))
  const prompt = `You write extra text for the inner pages of a local business website. The home page already has the short text shown below; the inner pages must say MORE, with new points, not repeat it. Use ONLY the facts below; do not invent prices, fees, awards, years, staff names, numbers or offers that are not given. Simple, warm Indian English. Use the city and the search keywords naturally.

BUSINESS: ${i.name}
Category: ${i.category}${i.categories.length ? ` (also: ${i.categories.join(', ')})` : ''}
City: ${i.city} · Address: ${i.address}
Google profile description: ${i.description || '(none)'}
Services on Google: ${i.services.map((s: Any) => s.name + (s.description ? ` — ${s.description}` : '')).join(' | ') || '(none)'}
Search keywords: ${g.keywords.join(', ') || '(none)'}
${g.extra ? g.extra.slice(0, 3500) + '\n' : ''}${g.told}Service areas: ${c.areas.places.join(', ') || '(none)'}
What customers say: ${g.reviews.slice(0, 6).map((r) => r.text.slice(0, 220)).join(' | ') || '(none)'}
Home page About text: ${c.about.paragraphs.join(' ')}
Home page service cards: ${c.services.items.map((x) => `${x.title}: ${x.text}`).join(' | ')}

Reply with JSON only, this exact shape:
{"intro":{${pageIds.map((id) => `"${id}":"1-2 sentences introducing the ${id === 'areas' ? 'service areas' : id} page"`).join(',')}},
 "aboutMore":["2 more About paragraphs, 60-90 words each, new points (approach, what a visit or a day looks like, why families/customers choose them) from the facts"]}`
  const ai = await groqJson(w, prompt, 2000, { until })
  const str = (v: Any) => String(v ?? '').trim()
  return {
    pages: {
      intro: Object.fromEntries(pageIds.map((id) => [id, str(ai.intro?.[id])]).filter(([, v]) => v)),
      aboutMore: (Array.isArray(ai.aboutMore) ? ai.aboutMore : []).map(str).filter(Boolean).slice(0, 3),
    },
  }
}

/* ---------------- AI edit ---------------- */

const SECTIONS: SectionId[] = [...DEFAULT_ORDER]

/** Keep only image URLs that were already in the site (the AI must not invent images). */
function keepImages(next: Any, prev: Any, allowed: Set<string>): Any {
  if (Array.isArray(next)) return next.map((v, k) => keepImages(v, Array.isArray(prev) ? prev[k] : undefined, allowed))
  if (next && typeof next === 'object') {
    if ('url' in next && 'alt' in next) return allowed.has(String(next.url)) ? next : prev ?? null
    const out: Any = {}
    for (const k of Object.keys(next)) out[k] = keepImages(next[k], prev?.[k], allowed)
    return out
  }
  return next
}

function collectUrls(o: Any, set = new Set<string>()): Set<string> {
  if (Array.isArray(o)) o.forEach((v) => collectUrls(v, set))
  else if (o && typeof o === 'object') {
    if (typeof o.url === 'string') set.add(o.url)
    Object.values(o).forEach((v) => collectUrls(v, set))
  }
  return set
}

/** Lists the AI sees numbered and short; it answers with what changes, so a long gallery or review list stays cheap. */
const LISTS: Partial<Record<string, { key: string; show: (x: Any) => Any; may: string[] }>> = {
  services: { key: 'items', show: (x) => ({ title: x.title, text: x.text, image: x.image }), may: ['title', 'text', 'image'] },
  gallery: { key: 'images', show: (x) => ({ alt: String(x.alt ?? '').slice(0, 80) }), may: ['alt'] },
  // Customers' words are never rewritten: reviews can only be removed or moved
  reviews: { key: 'items', show: (x) => ({ author: x.author, rating: x.rating, text: String(x.text ?? '').slice(0, 90) }), may: [] },
  faqs: { key: 'items', show: (x) => ({ q: x.q, a: x.a }), may: ['q', 'a'] },
  news: { key: 'items', show: (x) => ({ title: x.title, text: String(x.text ?? '').slice(0, 300) }), may: ['title', 'text'] },
}
const sameKind = (a: unknown, b: unknown) => a == null || b == null || (Array.isArray(a) === Array.isArray(b) && typeof a === typeof b)

/** Which parts of the site a request for the whole site touches, and the style when it asks for one. */
async function planEdit(w: AiFor, content: SiteContent, instruction: string, until?: number): Promise<{ content: SiteContent; targets: string[] }> {
  // The services' own pages before the services list: a change there can move their numbers
  const parts = ['header', ...content.services.items.flatMap((x, k) => (x.details?.intro ? [`service:${k}`] : [])), ...SECTIONS, 'footer']
  const out = await groqJson(
    w,
    `A local business website ("${content.brand.name}", ${content.brand.category}, ${content.brand.city}) gets this change request for the WHOLE site: "${instruction}"
Its parts:
- header: business name, phone, logo, search result title and description
${SECTIONS.map((id) => `- ${id}: ${String((content as Any)[id]?.title ?? '').slice(0, 80)}`).join('\n')}
${content.services.items.flatMap((x, k) => (x.details?.intro ? [`- service:${k}: the longer text of the page "${x.title}"`] : [])).join('\n')}
- footer: short about text, opening hours, social links, email, address
Which parts must be rewritten? Only the ones the request really changes; none when it is only about colours or the overall style. For a new tone everywhere: every part with text.
Reply with JSON only: {"parts":["..."],"template":one of ${JSON.stringify(TEMPLATES)} or null,"primary":"#rrggbb" or null} — template and primary only when the request is about colours or style.`,
    1500,
    { until },
  )
  const next = structuredClone(content)
  if (TEMPLATES.includes(out.template)) next.template = out.template
  if (typeof out.primary === 'string' && /^#[0-9a-f]{6}$/i.test(out.primary)) next.brand.primary = out.primary
  return { content: next, targets: parts.filter((p) => ((out.parts ?? []) as unknown[]).includes(p)) }
}

/** Changes one part: a section, 'header', 'footer' or 'service:<n>' (the text of that service's page). */
async function edit(w: AiFor, content: SiteContent, target: string, instruction: string, until?: number): Promise<SiteContent> {
  const next: SiteContent = structuredClone(content)
  const allowed = collectUrls(content)
  const svc = target.startsWith('service:') ? next.services.items[Number(target.slice(8))] : undefined
  const list = LISTS[target]
  const whole: Any =
    target === 'header'
      ? { name: content.brand.name, phone: content.brand.phone, logoUrl: content.brand.logoUrl, primary: content.brand.primary, seo: content.seo }
      : target === 'footer'
        ? { about: content.footer.about, hours: content.brand.hours, socials: content.brand.socials, phone: content.brand.phone, email: content.brand.email, address: content.brand.address }
        : svc
          ? svc.details
          : (SECTIONS as string[]).includes(target)
            ? (content as Any)[target]
            : null
  if (!whole) {
    if (target.startsWith('service:')) return content
    throw new Error('Unknown section')
  }
  const items: Any[] = list ? (whole[list.key] ?? []) : []
  const part = list ? Object.fromEntries(Object.entries(whole).filter(([k]) => k !== list.key)) : whole
  const out = await groqJson(
    w,
    `You edit one part (${svc ? `the page of the service "${svc.title}"` : `"${target}"`}) of a local business website. Change request: "${instruction}"
Business: ${content.brand.name} (${content.brand.category}), ${content.brand.city}.
Current text (JSON):
${JSON.stringify(part)}
${list ? `Its list, numbered (JSON):\n${JSON.stringify(items.map((x, n) => ({ n, ...list.show(x) })))}\n` : ''}Rules: keep facts true; don't invent prices, numbers or offers. Image objects ({url, alt}) may only be reused or removed, never new URLs. Colours are "#rrggbb".
Reply with JSON only, and only with what changes: {"set":{the changed fields of the current text, each complete, same names and shape}${list ? `${list.may.length ? `,"items":[{"n":number,"changed field":"new value"}]` : ''},"order":[only when items are removed, moved${list.may.length && target !== 'gallery' ? ' or added' : ''}: the numbers of the items that stay, in order${list.may.length && target !== 'gallery' ? '; a new item is an object with its fields' : ''}]` : ''}}. Nothing to change: {"set":{}}.`,
    3500,
    { until },
  )
  const set: Any = {}
  for (const [k, v] of Object.entries((out.set ?? {}) as Any)) if (k in part && sameKind(part[k], v) && v !== undefined) set[k] = keepImages(v, part[k], allowed)

  if (target === 'header') {
    if (typeof set.name === 'string' && set.name.trim()) next.brand.name = set.name
    if (typeof set.phone === 'string') next.brand.phone = set.phone
    if (typeof set.primary === 'string' && (set.primary === '' || /^#[0-9a-f]{6}$/i.test(set.primary))) next.brand.primary = set.primary
    if (set.seo) next.seo = { title: String(set.seo.title ?? next.seo.title), description: String(set.seo.description ?? next.seo.description) }
  } else if (target === 'footer') {
    if (typeof set.about === 'string') next.footer.about = set.about
    if (Array.isArray(set.hours)) next.brand.hours = set.hours.map((h: Any) => ({ day: String(h.day ?? ''), time: String(h.time ?? '') }))
    if (set.socials) next.brand.socials = { ...next.brand.socials, ...set.socials }
    for (const k of ['phone', 'email', 'address'] as const) if (typeof set[k] === 'string') next.brand[k] = set[k]
  } else if (svc) {
    svc.details = { ...svc.details!, ...set }
  } else {
    if (target === 'reviews') for (const k of ['rating', 'count']) delete set[k] // Google's numbers
    ;(next as Any)[target] = { ...whole, ...set }
    if (list) {
      const fields = (x: Any, old: Any) => Object.fromEntries(Object.entries(x ?? {}).filter(([k, v]) => list.may.includes(k) && (k === 'image' ? true : typeof v === 'string')).map(([k, v]) => [k, k === 'image' ? keepImages(v, old?.image ?? null, allowed) : v]))
      const now = items.map((x) => structuredClone(x))
      for (const x of (Array.isArray(out.items) ? out.items : []) as Any[]) if (now[x?.n]) Object.assign(now[x.n], fields(x, now[x.n]))
      const blank: Any = target === 'services' ? { title: '', text: '', image: null } : target === 'faqs' ? { q: '', a: '' } : target === 'news' ? { date: '', title: '', text: '', image: null, url: '' } : null
      const order = Array.isArray(out.order) ? (out.order as Any[]) : []
      const used = new Set<number>()
      const list2 = order
        .map((x) => {
          const n = typeof x === 'number' ? x : typeof x?.n === 'number' ? x.n : null
          if (n != null) return now[n] && !used.has(n) && used.add(n) ? now[n] : null
          const made = blank && x && typeof x === 'object' ? { ...blank, ...fields(x, null) } : null
          return made && (made.title || made.q) ? made : null
        })
        .filter(Boolean)
      ;(next as Any)[target][list.key] = list2.length ? list2 : now
    }
  }
  return next
}

/** The extra page text of websites nobody finished in the editor (hourly, from the planner). */
async function finishPages(admin: SupabaseClient) {
  const until = Date.now() + 110_000
  const { data } = await admin.from('business_sites').select('business_id, updated_at').or(`published.eq.true,built_at.gte.${new Date(Date.now() - 3 * 86_400_000).toISOString()}`).lt('updated_at', new Date(Date.now() - 10 * 60_000).toISOString()).order('updated_at', { ascending: false }).limit(200)
  let phases = 0
  for (const x of (data ?? []) as Any[]) {
    const { data: site } = await admin.from('business_sites').select('content, updated_at').eq('business_id', x.business_id).maybeSingle()
    let c = site?.content as SiteContent | undefined
    if (!c?.brand || !needsPages(c)) continue
    try {
      const g = await gather(admin, x.business_id)
      c = mergePages(c, await writePages({ admin, businessId: x.business_id, work: 'Website pages' }, g, c, until))
      phases++
      // Not over an edit made in the meantime
      await admin.from('business_sites').update({ content: c }).eq('business_id', x.business_id).eq('updated_at', site!.updated_at)
    } catch (e) {
      if (e instanceof AiLimit && e.scope === 'client') continue // only this client is full today
      if (e instanceof AiBusy) return { phases, busy: e.wait }
      console.error('site finish pages', x.business_id, String(e))
    }
    if (Date.now() > until) break
  }
  return { phases }
}

/* ---------------- handler ---------------- */

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  // Hourly, from the planner: finish page text that was left halfway
  const secret = Deno.env.get('CRON_SECRET') ?? ''
  if (secret && safeEqual(req.headers.get('x-cron-secret') ?? '', secret)) {
    const work = finishPages(admin)
      .then((r) => (console.log('site finish pages', JSON.stringify(r)), r))
      .catch((e) => (console.error('site finish pages', String(e)), { error: String(e) }))
    const rt = (globalThis as Any).EdgeRuntime
    if (rt?.waitUntil) {
      rt.waitUntil(work)
      return json({ started: true }, 202)
    }
    return json(await work)
  }
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in required' }, 401)
  // Client logins with access to this screen can use it too (business membership is checked below)
  const input = (await req.json().catch(() => ({}))) as { action?: string; businessId?: string; template?: string; target?: string; instruction?: string; content?: SiteContent; phases?: boolean; home?: Any; skip?: string[] }
  const businessId = input.businessId ?? ''
  if (!businessId) return json({ error: 'businessId is required' }, 400)
  if (!(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)

  const w: AiFor = { admin, businessId, work: 'Website pages' }
  // In phases the app does the waiting; else it waits here as long as the request may last
  const until = input.phases ? undefined : Date.now() + 60_000
  try {
    if (input.action === 'build') {
      const template = TEMPLATES.includes(input.template as TemplateId) ? (input.template as TemplateId) : 'warm'
      const g = await gather(admin, businessId)
      const home = input.home && typeof input.home === 'object' ? input.home : await writeHome(w, g, 1, until)
      if (input.phases && !input.home) return json({ home })
      const content = homeContent(g, template, { ...(await writeHome(w, g, 2, until)), ...home })
      const now = new Date().toISOString()
      const { error } = await admin.from('business_sites').upsert({ business_id: businessId, template, content, built_at: now, updated_at: now })
      if (error) throw new Error(error.message)
      return json({ content })
    }
    if (input.action === 'edit') {
      const instruction = String(input.instruction ?? '').trim().slice(0, 1000)
      if (!instruction) return json({ error: 'Describe the change' }, 400)
      if (!input.content?.brand) return json({ error: 'content is required' }, 400)
      const target = String(input.target ?? 'all')
      if (target !== 'all') return json({ content: await edit(w, input.content, target, instruction, until) })
      const plan = await planEdit(w, input.content, instruction, until)
      if (input.phases) return json(plan)
      let content = plan.content
      for (const t of plan.targets) content = await edit(w, content, t, instruction, until)
      return json({ content })
    }
    if (input.action === 'pages') {
      if (!input.content?.brand) return json({ error: 'content is required' }, 400)
      const g = await gather(admin, businessId)
      return json({ pages: await writePages(w, g, input.content, until) })
    }
    // Up to 4 service articles (one per website service, first 4), written once each
    if (input.action === 'service-blog') {
      const [{ data: site }, { data: biz }] = await Promise.all([
        admin.from('business_sites').select('content').eq('business_id', businessId).maybeSingle(),
        admin.from('businesses').select('widget_settings').eq('id', businessId).maybeSingle(),
      ])
      const services = (((site?.content as SiteContent | null)?.services?.items ?? []) as { title: string }[])
        .map((i) => String(i.title ?? '').trim())
        .filter(Boolean)
        .slice(0, 4)
      const ws = (biz?.widget_settings ?? {}) as { serviceBlogs?: string[] }
      const done = (ws.serviceBlogs ?? []).map((s) => s.toLowerCase())
      const next = services.find((s) => !done.includes(s.toLowerCase()))
      if (!next) return json({ done: true })
      const post = await writeBlogPost(admin, businessId, true, { service: next, until })
      // Fresh read so other widget settings aren't overwritten
      const { data: cur } = await admin.from('businesses').select('widget_settings').eq('id', businessId).maybeSingle()
      const w = (cur?.widget_settings ?? {}) as { serviceBlogs?: string[] }
      await admin.from('businesses').update({ widget_settings: { ...w, serviceBlogs: [...(w.serviceBlogs ?? []), next] } }).eq('id', businessId)
      return json({ post: { slug: post.slug, title: post.title }, left: services.filter((s) => s !== next && !done.includes(s.toLowerCase())).length })
    }
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    const wait = waitReply(e, input.phases)
    if (wait) return json(wait)
    console.error(e)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})
