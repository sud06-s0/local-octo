// supabase/functions/_shared/siteLive.ts
// Local Octo websites update by themselves (hosting → 'live-sync', every hour): what is new on Google and in the
// Content Map goes into the saved website (rules: src/lib/site/live.ts).
//   Gallery ← photos on the Google profile (without logo / profile / cover photos; photos the library knows use our own copy)
//   News    ← posts on the Google profile (offers and events leave when they are over)
//   Reviews ← Google reviews of 4 and 5 stars with text, plus the rating and the number of reviews
//   Areas   ← the service areas chosen in onboarding (the page and the home page's list)
//   FAQs    ← answered questions of the Content Map and the website FAQ list, in the list's order. Questions that are only on
//             the website (written when it was built, or in the editor) go into the FAQ list, so the FAQ widget has them too
// A client's own website is never touched: there this content only feeds the page codes placed on it (widget-data). business_sites.live keeps what was written; live_synced_at = last run.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { accessTokenFor, gbp } from './gbp.ts'
import { chosenAreas } from './chosenAreas.ts'
import { norm } from './onboardingRules.ts'
import { LIVE, orderFaqs, syncAreas, syncPart, type LivePart, type LiveState, type Source } from '../../../src/lib/site/live.ts'
import type { SiteContent } from '../../../src/lib/site/types.ts'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const SITES_PER_RUN = 25
const BUILT_WITH = 12 // websites were built with the first 12 of the FAQ list: the others were never left out on purpose
const fmtDate = (iso: string) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '')
const last = (name: unknown) => String(name ?? '').split('/').pop() ?? ''

interface Got {
  source: Source[]
  /** Nothing left out: what is missing was deleted */
  all: boolean
}

async function google(admin: SupabaseClient, businessId: string, name: string): Promise<{ gallery?: Got; news?: Got }> {
  const { data: conn } = await admin.from('google_connections').select('location_name, account_name').eq('business_id', businessId).maybeSingle()
  if (!conn?.location_name || !conn.account_name) return {}
  const { token } = await accessTokenFor(admin, businessId)
  const base = `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}`
  const out: { gallery?: Got; news?: Got } = {}

  try {
    const media: Any[] = []
    let page = ''
    for (let n = 0; n < 5; n++) {
      const r = await gbp(token, `${base}/media?pageSize=100${page ? `&pageToken=${page}` : ''}`)
      media.push(...((r.mediaItems ?? []) as Any[]))
      page = r.nextPageToken ?? ''
      if (!page) break
    }
    const { data: lib, error } = await admin.from('business_photos').select('url, seo_url, seo_description, notes, gbp_media_id, gbp_uploaded_media').eq('business_id', businessId).or('gbp_media_id.not.is.null,gbp_uploaded_media.not.is.null').limit(1000)
    if (error) throw new Error(error.message)
    const known = new Map<string, Any>()
    for (const p of (lib ?? []) as Any[]) for (const m of [p.gbp_media_id, p.gbp_uploaded_media]) if (m) known.set(last(m), p)
    out.gallery = {
      all: !page,
      source: media
        .filter((m) => m.name && m.mediaFormat === 'PHOTO' && m.googleUrl && !['LOGO', 'PROFILE', 'COVER'].includes(m.locationAssociation?.category ?? ''))
        .filter((m) => known.get(last(m.name))?.notes?.usable !== false)
        .map((m) => {
          const p = known.get(last(m.name))
          return { key: `g:${last(m.name)}`, at: String(m.createTime ?? ''), value: { url: String(p ? p.seo_url || p.url : m.googleUrl), alt: String(p?.seo_description || p?.notes?.caption || m.description || name) } }
        }),
    }
  } catch (e) {
    console.error('site live photos', businessId, String(e))
  }

  try {
    const r = await gbp(token, `${base}/localPosts?pageSize=50`)
    const today = new Date().toISOString().slice(0, 10)
    const ends = (p: Any) => {
      const d = p.event?.schedule?.endDate
      return d?.year ? `${d.year}-${String(d.month ?? 12).padStart(2, '0')}-${String(d.day ?? 31).padStart(2, '0')}` : ''
    }
    out.news = {
      all: !r.nextPageToken,
      source: ((r.localPosts ?? []) as Any[])
        .filter((p) => p.name && p.summary && (p.state ?? 'LIVE') === 'LIVE' && !(ends(p) && ends(p) < today))
        .map((p) => {
          const text = String(p.summary).trim().slice(0, 600)
          const photo = String(p.media?.[0]?.googleUrl ?? '')
          return {
            key: `p:${last(p.name)}`,
            at: String(p.createTime ?? ''),
            value: { date: fmtDate(p.createTime), title: String(p.event?.title || text.split(/[.!?\n]/)[0]).trim().slice(0, 90), text, image: photo ? { url: photo, alt: name } : null, url: String(p.callToAction?.url ?? p.searchUrl ?? '') },
          }
        }),
    }
  } catch (e) {
    console.error('site live posts', businessId, String(e))
  }
  return out
}

async function ours(admin: SupabaseClient, businessId: string, state: LiveState, reviewsSince: string): Promise<{ reviews: Got; faqs: Got; faqOrder: string[]; faqLast: number }> {
  const seenIds = Object.keys(state.seen?.reviews ?? {}).map((k) => k.slice(2))
  const cols = 'id, author, author_photo_url, rating, text, review_created_at'
  const good = () => admin.from('reviews').select(cols).eq('business_id', businessId).gte('rating', 4).neq('text', '')
  const [fresh, old, map, faqs] = await Promise.all([
    good().gt('review_created_at', reviewsSince || '1970-01-01').order('review_created_at', { ascending: false }).limit(LIVE.reviews.cap),
    seenIds.length ? good().in('id', seenIds) : Promise.resolve({ data: [], error: null }),
    admin.from('content_map_items').select('id, text, answer, created_at').eq('business_id', businessId).eq('kind', 'question').neq('answer', '').limit(500),
    admin.from('faqs').select('id, question, answer, position, created_at').eq('business_id', businessId).order('position').order('created_at').limit(500),
  ])
  for (const x of [fresh, old, map, faqs]) if (x.error) throw new Error(x.error.message)
  const reviews = new Map<string, Any>()
  for (const r of [...((fresh.data ?? []) as Any[]), ...((old.data ?? []) as Any[])]) reviews.set(r.id, r)
  return {
    faqOrder: ((faqs.data ?? []) as Any[]).map((f) => `f:${f.id}`),
    faqLast: Math.max(0, ...((faqs.data ?? []) as Any[]).map((f) => Number(f.position) || 0)),
    reviews: {
      all: true,
      source: [...reviews.values()].map((r) => ({
        key: `r:${r.id}`,
        at: new Date(r.review_created_at).toISOString(),
        value: { author: String(r.author ?? 'Customer'), photo: String(r.author_photo_url ?? ''), rating: Number(r.rating) || 5, date: fmtDate(r.review_created_at), text: String(r.text).slice(0, 700) },
      })),
    },
    faqs: {
      all: true,
      source: [
        ...((faqs.data ?? []) as Any[]).map((f, n) => ({ key: `f:${f.id}`, at: n >= BUILT_WITH ? '9' : new Date(f.created_at).toISOString(), value: { q: String(f.question).trim(), a: String(f.answer).trim() } })),
        ...((map.data ?? []) as Any[]).filter((i) => String(i.answer).trim()).map((i) => ({ key: `m:${i.id}`, at: '9', value: { q: String(i.text).trim(), a: String(i.answer).trim() } })), // answers count from the day they are given
      ],
    },
  }
}

/** One website. Returns how many items changed, or null when it was edited in the meantime (next hour again). */
export async function syncSite(admin: SupabaseClient, businessId: string): Promise<number | null> {
  const { data: site, error } = await admin.from('business_sites').select('content, live, built_at, updated_at').eq('business_id', businessId).maybeSingle()
  if (error) throw new Error(error.message)
  if (!site?.content) return 0
  const content = site.content as SiteContent
  // Built again from Google: start over from the new website
  const prev = (site.live ?? {}) as LiveState & Any
  const state: LiveState & Any = prev.builtAt === site.built_at ? prev : { gonePages: prev.gonePages, movedPages: prev.movedPages, builtAt: site.built_at } // old addresses keep leading somewhere
  const builtAt = new Date(site.built_at).toISOString()
  const listOf = (p: LivePart) => (((content as Any)[p]?.[LIVE[p].list] ?? []) as Any[]).filter(Boolean)
  // What came before the website was built and isn't on it was left out; an empty part takes everything
  const since = Object.fromEntries((Object.keys(LIVE) as LivePart[]).map((p) => [p, state.since?.[p] ?? (listOf(p).length ? builtAt : '')])) as Record<LivePart, string>

  const name = String(content.brand?.name ?? '')
  const [mine, g, { data: b }] = await Promise.all([
    ours(admin, businessId, state, since.reviews),
    google(admin, businessId, name).catch((e) => (console.error('site live google', businessId, String(e)), {}) as { gallery?: Got; news?: Got }),
    admin.from('businesses').select('google_rating, google_review_count').eq('id', businessId).maybeSingle(),
  ])
  const { faqOrder, faqLast, ...lists } = mine
  const got: Partial<Record<LivePart, Got>> = { ...lists, ...g }
  // Questions only the website has: into the FAQ list (only complete ones; the next run finds them by their text)
  const only = listOf('faqs').filter((i) => !i.src && String(i.q ?? '').trim() && String(i.a ?? '').trim() && !lists.faqs.source.some((s) => norm(s.value.q) === norm(i.q)))
  if (only.length) {
    const { data: put, error: e1 } = await admin
      .from('faqs')
      .insert(only.map((i, n) => ({ business_id: businessId, question: String(i.q).trim().slice(0, 300), answer: String(i.a).trim().slice(0, 2000), position: faqLast + 1 + n, created_at: site.built_at })))
      .select('id, question, answer')
    if (e1) console.error('site live faq list', businessId, e1.message)
    for (const f of (put ?? []) as Any[]) {
      lists.faqs.source.push({ key: `f:${f.id}`, at: builtAt, value: { q: f.question, a: f.answer } })
      faqOrder.push(`f:${f.id}`)
    }
  }
  const next = { ...content } as Any
  const seen = { ...(state.seen ?? {}) } as Record<string, Record<string, Any>>
  const now = new Date().toISOString()
  let changed = 0
  for (const p of Object.keys(LIVE) as LivePart[]) {
    if (!got[p]) continue
    const before = listOf(p)
    const r = syncPart(p, before, got[p]!.source, seen[p] ?? {}, { since: since[p], all: got[p]!.all, now })
    seen[p] = r.seen
    if (p === 'faqs') r.items = orderFaqs(r.items, faqOrder, state.faqOrder)
    if (JSON.stringify(before) !== JSON.stringify(r.items)) {
      changed += r.items.filter((x) => !before.includes(x)).length || 1
      next[p] = { ...next[p], [LIVE[p].list]: r.items }
    }
  }
  const chosen = await chosenAreas(admin, businessId).catch((e) => (console.error('site live areas', businessId, String(e)), null))
  const places = (content.areas?.places ?? []) as string[]
  if (chosen && content.areas) {
    const list = syncAreas(places, chosen, state.areas ?? [])
    if (JSON.stringify(list) !== JSON.stringify(places)) {
      next.areas = { ...next.areas, places: list }
      changed++
    }
  }
  if (b?.google_rating && b.google_review_count && (Number(b.google_rating) !== content.reviews?.rating || b.google_review_count !== content.reviews?.count)) {
    next.reviews = { ...next.reviews, rating: Number(b.google_rating), count: b.google_review_count }
    changed++
  }
  // Only when nobody saved the website since it was read (built_at / updated_at stay: they are the person's)
  const { data: saved, error: e2 } = await admin
    .from('business_sites')
    .update({ ...(changed ? { content: next } : {}), live: { ...state, builtAt: site.built_at, since, seen, faqOrder, areas: chosen ?? state.areas ?? [] }, live_synced_at: now })
    .eq('business_id', businessId)
    .eq('updated_at', site.updated_at)
    .select('business_id')
  if (e2) throw new Error(e2.message)
  return saved?.length ? changed : null
}

/** Every Local Octo website, the longest-waiting first. */
export async function siteLiveSync(admin: SupabaseClient) {
  const { data, error } = await admin.from('business_sites').select('business_id').order('live_synced_at', { ascending: true, nullsFirst: true }).limit(200)
  if (error) throw new Error(error.message.includes('live_synced_at') ? 'Run the SQL 20261227000001 first' : error.message)
  const ids = ((data ?? []) as Any[]).map((x) => String(x.business_id))
  let changed = 0
  let done = 0
  for (const id of ids.slice(0, SITES_PER_RUN)) {
    try {
      changed += (await syncSite(admin, id)) ?? 0
      done++
    } catch (e) {
      console.error('site live', id, String(e))
      // Not first in the queue again next hour
      await admin.from('business_sites').update({ live_synced_at: new Date().toISOString() }).eq('business_id', id)
    }
  }
  return { sites: done, changed }
}
