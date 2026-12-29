// supabase/functions/posts/index.ts
// Google Business Profile posts (agency only while in testing).
// Signed-in POST bodies:
//   { action: 'info', businessId }                 -> Google connection status + default button link
//   { action: 'generate', businessId, count? }     -> writes the next posts (Groq text + library photos) and schedules them
//   { action: 'publish', postId }                  -> publishes one post to Google now
// Cron (cron-job.org, every 15 minutes, header x-cron-secret: <CRON_SECRET>):
//   POST { action: 'cron' }                        -> for businesses with Automatic posting on (post_settings.auto):
//                                                     publishes posts whose time has come, and keeps ~2 weeks of posts
//                                                     written ahead (every 6 h at most). Off = nothing goes out by itself.
// Secrets: GROQ_API_KEY (optional GROQ_MODEL), CRON_SECRET. Uses the existing Google connection.

import { AiBusy, aiFetch, type AiFor, aiOpen, busyFrom } from '../_shared/aiUse.ts'
import { adminClient, getUser, isAgency, isMember } from '../_shared/supabase.ts'
import { json, preflight, safeEqual } from '../_shared/http.ts'
import { recordCron } from '../_shared/cronLog.ts'
import { accessTokenFor, gbp, GoogleDisconnected } from '../_shared/gbp.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { loadProfile, pickKeywords, profileLines, randomStart, rotate } from '../_shared/profile.ts'
import { gbpImport } from '../_shared/gbpPhotos.ts'
import { BRIEF_RULES, briefLines, checkDraft, pickBriefs, recordUses, type Brief } from '../_shared/contentMap.ts'
import { istWeekStart, postSlots, postSlotsMixed, postsThisWeek } from '../_shared/plan.ts'
import { extraRules, loadLogic, type Logic } from '../_shared/logic.ts'
import { copyGooglePost, publishDueSocial } from '../_shared/social.ts'
import { CONTENT_CLOSED, contentOpen } from '../_shared/onboarding.ts'

// deno-lint-ignore no-explicit-any
type Any = any

const CTA_TYPES = ['LEARN_MORE', 'BOOK', 'ORDER', 'SHOP', 'SIGN_UP', 'CALL']

/* ---------------- helpers ---------------- */

async function groq(w: AiFor, prompt: string, maxTokens: number): Promise<string> {
  const model = Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
  try {
    const res = await aiFetch(w, {
        model,
        temperature: 0.7,
        max_completion_tokens: maxTokens,
        ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
        messages: [{ role: 'user', content: prompt }],
      }, 45_000)
    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      if (res.status === 429) throw busyFrom(res, body)
      console.error('groq', res.status, JSON.stringify(body).slice(0, 300))
      return ''
    }
    return String(body?.choices?.[0]?.message?.content ?? '').trim()
  } catch (e) {
    if (e instanceof AiBusy) throw e // the limit is used up: the posts wait
    console.error('groq', String(e))
    return ''
  }
}

function parseJson(text: string): Any {
  const s = text.indexOf('{')
  const e = text.lastIndexOf('}')
  if (s < 0 || e <= s) return null
  try {
    return JSON.parse(text.slice(s, e + 1))
  } catch {
    return null
  }
}

/** Next posting slots after `after`: the plan's weekdays (3 a week → Mon, Wed, Sat), 11 AM IST. See _shared/plan.ts. */
export const slots = (after: Date, perWeek: number, count: number, hour?: number): Date[] => postSlots(after, perWeek, count, hour)
/** Posts a week: the business's own number, else the plan's (Rules & Logic → Google posts). */
// Rules & Logic → Google posts apply to every business (a business's own old pick is ignored)
const perWeekOf = (_s: Any, L: Logic) => L.posts.perWeek
/** Rules & Logic → Google posts → Random each week */
const mixedOf = (_s: Any, L: Logic) => L.posts.weekMix === 'random'
/** The plan's post times: random 1–3 a week (steady per business and week), or the same number every week. */
const planSlots = (businessId: string, s: Any, L: Logic, after: Date, count: number) =>
  mixedOf(s, L) ? postSlotsMixed(after, count, L.posts.hour, businessId, L.posts.minPerWeek, L.posts.maxPerWeek) : slots(after, perWeekOf(s, L), count, L.posts.hour)

async function context(admin: SupabaseClient, businessId: string) {
  const [{ data: b }, { data: audit }, { data: reviews }, profile, logic] = await Promise.all([
    admin.from('businesses').select('id, name, address, website, post_settings').eq('id', businessId).maybeSingle(),
    admin.from('business_audits').select('keywords, report').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    admin.from('reviews').select('id, author, text, rating').eq('business_id', businessId).gte('rating', 5).neq('text', '').order('review_created_at', { ascending: false }).limit(20),
    loadProfile(admin, businessId),
    loadLogic(admin, businessId),
  ])
  if (!b) throw new Error('Business not found')
  const rb = (audit?.report as Any)?.business ?? {}
  return {
    b,
    name: String(rb.name || b.name || ''),
    address: String(rb.address || b.address || ''),
    category: String(rb.category || ''),
    keywords: pickKeywords(profile, audit?.keywords as string[] | null, 10),
    extra: profileLines(profile, 'posts'),
    reviews: (reviews ?? []).filter((r: Any) => String(r.text).length > 40),
    settings: (b.post_settings ?? {}) as Record<string, Any>,
    logic,
  }
}

/* ---------------- generate ---------------- */

async function generate(admin: SupabaseClient, businessId: string, userId: string | null, countIn?: number) {
  if (!(await contentOpen(admin, businessId))) throw new Error(CONTENT_CLOSED) // new client, onboarding not finished
  const ctx = await context(admin, businessId)
  const s = ctx.settings
  const L = ctx.logic
  const perWeek = mixedOf(s, L) ? postsThisWeek(businessId, istWeekStart(new Date()), L.posts.minPerWeek, L.posts.maxPerWeek) : perWeekOf(s, L)
  const count = Math.min(10, Math.max(1, Number(countIn) || perWeek))

  // Photos: least used first; Google profile photos only when the setting allows them
  const sources = s.imageSource === 'uploads' ? ['app', 'link'] : ['app', 'link', 'gbp']
  const { data: photos } = await admin
    .from('business_photos')
    .select('id, url, notes, source, last_used_at, created_at')
    .eq('business_id', businessId)
    .in('source', sources)
    .order('last_used_at', { ascending: true, nullsFirst: true })
    .order('created_at', { ascending: false })
    .limit(200)
  let usable = (photos ?? []).filter((p: Any) => p.notes?.usable !== false)
  // No photos to use: pull the newest ones from the Google Business Profile (setting "Pull photos from Google", on by default)
  if (!usable.length && s.pullPhotos !== false) {
    try {
      const r = await gbpImport(admin, businessId, { limit: 20, customers: false, skipLogo: true })
      console.log('posts pulled photos from Google', businessId, r.imported)
      const { data: pulled } = await admin
        .from('business_photos')
        .select('id, url, notes, source, last_used_at, created_at')
        .eq('business_id', businessId)
        .eq('source', 'gbp')
        .order('last_used_at', { ascending: true, nullsFirst: true })
        .limit(200)
      usable = (pulled ?? []).filter((p: Any) => p.notes?.usable !== false)
    } catch (e) {
      console.error('posts pull photos', businessId, String(e))
    }
  }
  // Own uploads before Google profile photos
  usable.sort((a: Any, z: Any) => Number(a.source === 'gbp') - Number(z.source === 'gbp'))
  if (!usable.length) throw new Error(s.imageSource === 'uploads' ? 'Upload some photos first.' : 'Upload or import some photos first (Google had none to pull).')

  // Review posts: 1 in every L.posts.reviewEvery (default 4), when allowed and there are good reviews
  const reviewSlots = s.reviewPosts !== false && ctx.reviews.length ? new Set([...Array(count).keys()].filter((i) => i % L.posts.reviewEvery === L.posts.reviewEvery - 1)) : new Set<number>()
  const picked = [...Array(count).keys()].map((i) => usable[i % usable.length])

  // Each post gets its own focus keyword (the business's keywords in turn)
  const kwStart = randomStart()
  // Content Map: photo posts are written from a map row (service, area, angle, fact, proof, button link) when the
  // business has one; anything the row lacks — or no map at all — falls back to the keyword way.
  const photoSlots = [...Array(count).keys()].filter((i) => !reviewSlots.has(i))
  const briefs = await pickBriefs(admin, businessId, 'post', photoSlots.length).catch(() => [] as Brief[])
  const briefAt = new Map(photoSlots.map((slot, k) => [slot, briefs[k] ?? null]))
  const taken = new Set<string>()
  const items = picked.map((p: Any, i: number) => {
    const review = reviewSlots.has(i) ? ctx.reviews[i % ctx.reviews.length] : null
    const brief = review ? null : briefAt.get(i) ?? null
    // A photo that shows this row's service, when there is one
    let photo = p
    const own = brief ? usable.find((u: Any) => !taken.has(u.id) && brief.photoIds.includes(u.id)) : undefined
    if (own) photo = own
    else if (brief) {
      const ws = `${brief.service} ${brief.keyword}`.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4)
      const match = usable.find((u: Any) => !taken.has(u.id) && ws.some((w) => `${u.notes?.caption ?? ''} ${(u.notes?.tags ?? []).join(' ')}`.toLowerCase().includes(w.replace(/(ing|ers|er|s)$/, ''))))
      if (match) photo = match
    }
    taken.add(photo.id)
    return { i, photo, review, brief, keyword: brief ? '' : (rotate(ctx.keywords, kwStart + i)[0] ?? '') }
  })
  const { data: recentRows } = await admin.from('business_posts').select('summary').eq('business_id', businessId).gte('created_at', new Date(Date.now() - 90 * 86_400_000).toISOString()).order('created_at', { ascending: false }).limit(60)
  const recent = (recentRows ?? []).map((r: Any) => String(r.summary ?? ''))
  const openings = [...new Set(recent.slice(0, 10).map((t) => t.split(/\s+/).slice(0, 4).join(' ')).filter(Boolean))]
  const describe = (it: (typeof items)[number], note = '') =>
    (it.review
      ? `${it.i + 1}. REVIEW POST — customer ${String(it.review.author || 'a customer').split(' ')[0]} wrote: "${String(it.review.text).replace(/\s+/g, ' ').slice(0, 400)}"`
      : `${it.i + 1}. PHOTO POST — photo shows: ${it.photo.notes?.caption || 'the business'}`) +
    (it.brief ? `\n   ${briefLines(it.brief).replace(/\n/g, '\n   ')}` : it.keyword ? `\n   KEYWORD: "${it.keyword}"` : '') +
    (note ? `\n   (${note})` : '')
  const list = items.map((it) => describe(it)).join('\n')
  const mapRules = briefs.length
    ? `\n- Posts with a SERVICE block are written from it: 100 to 200 words. ${BRIEF_RULES.replace(/\n- /g, ' ')}${openings.length ? ` Do not start the way these recent posts start: ${openings.map((o) => `"${o}…"`).join(', ')}.` : ''}`
    : ''
  const makePrompt = (listText: string, n: number) => `Write ${n} Google Business Profile posts (updates) for this business.
Business: ${ctx.name}
Category: ${ctx.category || 'local business'}
Address: ${ctx.address}
Keywords to use naturally (local SEO): ${ctx.keywords.join(', ') || '(none)'}
${ctx.extra ? ctx.extra + '\n' : ''}
Posts to write, in order:
${listText}

Rules:
- Each post ${L.posts.minWords} to ${L.posts.maxWords} words, 2 or 3 short paragraphs, warm and specific, simple Indian English.
- Start with a short hook line. Mention the business name and the city once.
- Each post with a KEYWORD MUST include it word for word, once, in a natural sentence (not as a tag). Other keywords only if they fit.
- PHOTO POST: about what the photo shows and why it matters to customers. REVIEW POST: thank the customer and share what they liked, quoting at most one short phrase.
- No hashtags, no emojis, no phone numbers, no prices or facts that are not given above. End with one short call-to-action sentence.
- Every post must be different.${mapRules}${extraRules(L.posts.instructions)}
Reply with JSON only: {"posts": ["...", "..."]}`
  const prompt = makePrompt(list, count)
  const w: AiFor = { admin, businessId, work: 'Google posts' }
  const out = parseJson(await groq(w, prompt, 3500)) ?? {}
  const texts: string[] = Array.isArray(out.posts) ? out.posts.map((t: Any) => String(t).trim()) : []
  // No text at all: no posts now, rather than posts with a standard text
  if (!texts.some(Boolean)) throw new Error('The AI could not write the posts right now. Try again in a few minutes.')

  // Map posts: too similar to the last 90 days, or a number that isn't in what it was given → write once more;
  // a number still invented → the safe fallback text
  const allowedFor = (it: (typeof items)[number]) => [it.brief ? briefLines(it.brief) : '', ctx.extra, it.photo.notes?.caption ?? '', ctx.address].join(' ')
  const bad = items.filter((it) => it.brief && texts[it.i] && checkDraft(texts[it.i], allowedFor(it), recent, it.brief!.overlap) !== 'ok')
  if (bad.length) {
    try {
      const notes = bad.map((it) => (checkDraft(texts[it.i], allowedFor(it), recent, it.brief!.overlap) === 'similar' ? 'the last draft was too similar to an earlier post: take a new angle and new wording' : 'the last draft used a number that was not given: use only the numbers above'))
      const again = parseJson(await groq(w, makePrompt(bad.map((it, k) => describe(it, notes[k])).join('\n'), bad.length), 2500)) ?? {}
      const redo: string[] = Array.isArray(again.posts) ? again.posts.map((t: Any) => String(t).trim()) : []
      bad.forEach((it, k) => {
        const t = redo[k]
        texts[it.i] = t && checkDraft(t, allowedFor(it), recent, it.brief!.overlap) !== 'invented' ? t : ''
      })
    } catch (e) {
      console.error('posts rewrite', String(e))
      for (const it of bad) if (checkDraft(texts[it.i], allowedFor(it), recent, it.brief!.overlap) === 'invented') texts[it.i] = ''
    }
  }

  // Schedule after the last scheduled/draft post (or now)
  const { data: last } = await admin
    .from('business_posts')
    .select('scheduled_for')
    .eq('business_id', businessId)
    .neq('kind', 'offer')
    .in('status', ['draft', 'scheduled'])
    .order('scheduled_for', { ascending: false })
    .limit(1)
    .maybeSingle()
  const after = last?.scheduled_for && new Date(last.scheduled_for) > new Date() ? new Date(last.scheduled_for) : new Date()
  const when = planSlots(businessId, s, L, after, count)

  const style = s.imageStyle ?? 'some'
  const ctas: string[] = Array.isArray(s.ctas) && s.ctas.length ? s.ctas : ['Call Us Today!']
  const approval = s.approval ?? 'no'
  const ctaType = CTA_TYPES.includes(s.ctaType) ? s.ctaType : 'LEARN_MORE'
  const ctaUrl = String(s.ctaUrl || ctx.b.website || '')

  const rows = items.map((it, i) => {
    const branded = style === 'all' || (style === 'some' && i % 2 === 0)
    const status = approval === 'yes' || (approval === 'branded' && branded) ? 'draft' : 'scheduled'
    const fallback = it.review
      ? `Thank you for the kind words! We're glad you had a good experience at ${ctx.name}. Visit us or get in touch to know more.`
      : `${it.photo.notes?.caption ? it.photo.notes.caption + '. ' : ''}At ${ctx.name}${it.brief ? `, for ${it.brief.service}${it.brief.area ? ` in ${it.brief.area}` : ''}` : it.keyword ? `, your choice for ${it.keyword}` : ''}, we look forward to welcoming you. Get in touch to know more.`
    return {
      business_id: businessId,
      status,
      kind: it.review ? 'review' : 'photo',
      summary: (texts[i] || fallback).slice(0, 1450),
      cta_type: ctaType,
      cta_url: ctaType === 'CALL' ? '' : it.brief?.cta?.url || ctaUrl, // the map row's page when there is one
      photo_id: it.photo.id,
      image_url: it.photo.url,
      brand_text: branded ? ctas[i % ctas.length] : '',
      needs_branding: branded,
      scheduled_for: when[i].toISOString(),
      created_by: userId || null,
    }
  })
  const { data: inserted, error } = await admin.from('business_posts').insert(rows).select('*')
  if (error) throw new Error(error.message)
  await admin.from('business_photos').update({ last_used_at: new Date().toISOString() }).in('id', [...new Set(items.map((it) => it.photo.id))])
  await recordUses(admin, businessId, 'post', items.map((it) => it.brief), (inserted ?? []).map((r: Any) => r.id)).catch((e) => console.error('posts map uses', String(e)))
  return { posts: inserted }
}

/* ---------------- publish ---------------- */

/** Errors of Google that pass. A lost connection isn't one: the post may have gone out, and would be there twice */
const PASSING = /internal error|try again|temporar|unavailable|quota|rate limit|too many|HTTP 5\d\d|HTTP 429|deadline/i
const triesOf = (error: unknown) => Number(String(error ?? '').match(/\(tried (\d+) times\)$/)?.[1] ?? 1)

async function publish(admin: SupabaseClient, postId: string) {
  const { data: owner } = await admin.from('business_posts').select('business_id').eq('id', postId).maybeSingle()
  if (owner && !(await contentOpen(admin, owner.business_id))) return { ok: false, error: CONTENT_CLOSED }
  const { data: before } = await admin.from('business_posts').select('status, error').eq('id', postId).maybeSingle()
  const { data: claimed } = await admin
    .from('business_posts')
    .update({ status: 'publishing', updated_at: new Date().toISOString() })
    .eq('id', postId)
    .in('status', ['draft', 'scheduled', 'failed'])
    .select('*')
    .maybeSingle()
  if (!claimed) return { ok: false, error: 'This post is already published or being published' }
  try {
    const { token, conn } = await accessTokenFor(admin, claimed.business_id)
    if (!conn.account_name || !conn.location_name) throw new Error('Choose which Google business to use in Integrations first.')
    const body: Any = { languageCode: 'en', summary: claimed.summary, topicType: 'STANDARD' }
    const o = claimed.kind === 'offer' ? ((claimed.offer ?? {}) as Any) : null
    if (o) {
      // Google Offer post: title + dates, coupon / link / terms when given
      const ymd = (s: string) => {
        const [y, m, d] = String(s).split('-').map(Number)
        return { year: y, month: m, day: d }
      }
      body.topicType = 'OFFER'
      body.event = { title: String(o.title ?? '').slice(0, 58), schedule: { startDate: ymd(o.start), endDate: ymd(o.end) } }
      body.offer = {
        ...(o.coupon ? { couponCode: String(o.coupon).slice(0, 58) } : {}),
        ...(o.url ? { redeemOnlineUrl: String(o.url) } : {}),
        ...(o.terms ? { termsConditions: String(o.terms).slice(0, 5000) } : {}),
      }
    } else if (claimed.cta_type === 'CALL') body.callToAction = { actionType: 'CALL' }
    else if (claimed.cta_url) body.callToAction = { actionType: claimed.cta_type || 'LEARN_MORE', url: claimed.cta_url }
    if (claimed.image_url) body.media = [{ mediaFormat: 'PHOTO', sourceUrl: claimed.image_url }]
    const res = await gbp(token, `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}/localPosts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    await admin
      .from('business_posts')
      .update({ status: 'published', published_at: new Date().toISOString(), gbp_post_name: res?.name ?? null, gbp_post_url: res?.searchUrl ?? null, error: null, updated_at: new Date().toISOString() })
      .eq('id', postId)
    if (claimed.photo_id) await admin.from('business_photos').update({ status: 'posted' }).eq('id', claimed.photo_id)
    // Same post on Facebook / Instagram / LinkedIn when switched on in post settings (never fails the Google post)
    await copyGooglePost(admin, claimed).catch((e) => console.error('social copy', String(e)))
    return { ok: true, url: res?.searchUrl ?? null }
  } catch (e) {
    const msg = e instanceof GoogleDisconnected ? 'Google Business Profile is not connected. Connect it in Integrations.' : e instanceof Error ? e.message : String(e)
    await admin.from('business_posts').update({ status: 'failed', error: msg.slice(0, 480) + (before?.status === 'failed' ? ` (tried ${triesOf(before.error) + 1} times)` : ''), updated_at: new Date().toISOString() }).eq('id', postId)
    return { ok: false, error: msg }
  }
}

/* ---------------- handler ---------------- */

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const input = (await req.json().catch(() => ({}))) as { action?: string; businessId?: string; postId?: string; count?: number; offer?: Any }

  if (input.action === 'cron') {
    const given = req.headers.get('x-cron-secret') ?? new URL(req.url).searchParams.get('secret') ?? ''
    const secret = Deno.env.get('CRON_SECRET') ?? ''
    if (!secret || !safeEqual(given, secret)) return json({ error: 'Not allowed' }, 401)
    const work = recordCron(admin, 'posts', async () => {
      // Posts stuck in 'publishing' for 15+ minutes go back to scheduled
      await admin.from('business_posts').update({ status: 'scheduled' }).eq('status', 'publishing').lt('updated_at', new Date(Date.now() - 15 * 60_000).toISOString())
      // Automatic posting (post_settings.auto) decides everything below: off = nothing goes out by itself
      const { data: autoBiz } = await admin.from('businesses').select('id, post_settings').eq('post_settings->>auto', 'true')
      // Onboarding not finished: their posts wait, and don't take the places of the others
      const { data: onb } = await admin.from('onboardings').select('business_id').is('finished_at', null)
      const closed = new Set((onb ?? []).map((o) => o.business_id as string))
      const autoIds = (autoBiz ?? []).map((b) => b.id).filter((id) => !closed.has(id))
      const { data: due } = autoIds.length
        ? await admin.from('business_posts').select('id').in('business_id', autoIds).eq('status', 'scheduled').lte('scheduled_for', new Date().toISOString()).order('scheduled_for').limit(10)
        : { data: [] as { id: string }[] }
      // Google was busy or the sign-in hiccuped: the post is sent again after an hour, up to 3 times
      const { data: again } = autoIds.length
        ? await admin.from('business_posts').select('id, error').in('business_id', autoIds).eq('status', 'failed').lte('updated_at', new Date(Date.now() - 3_600_000).toISOString()).gte('scheduled_for', new Date(Date.now() - 3 * 86_400_000).toISOString()).order('scheduled_for').limit(30)
        : { data: [] as { id: string; error: string }[] }
      const retry = (again ?? []).filter((p) => PASSING.test(String(p.error ?? '')) && triesOf(p.error) < 3).slice(0, 5)
      const results: { ok: boolean }[] = []
      for (const p of [...(due ?? []), ...retry]) results.push(await publish(admin, p.id).catch((e) => (console.error('publish', p.id, String(e)), { ok: false })))
      // Scheduled social posts written in Social Posts
      const social = await publishDueSocial(admin).catch((e) => ({ error: String(e) }))

      // Keep L.posts.aheadWeeks (default 2) weeks of posts written ahead (at most every 6 hours per business, 2 businesses per run)
      let written = 0
      let tried = 0
      const ai = await aiOpen(admin, 'text') // limit used up: tried again on the next run after it opens
      for (const b of autoBiz ?? []) {
        if (tried >= 2 || ai.wait) break
        if (ai.full.has(b.id) || closed.has(b.id)) continue
        const ps = ((b.post_settings as Any) ?? {}) as Any
        if (ps.lastAutoGen && Date.now() - new Date(ps.lastAutoGen).getTime() < 6 * 3600_000) continue
        const L = await loadLogic(admin, b.id).catch(() => null)
        if (!L) continue
        const perWeek = perWeekOf(ps, L)
        const { count } = await admin.from('business_posts').select('id', { count: 'exact', head: true }).eq('business_id', b.id).neq('kind', 'offer').in('status', ['draft', 'scheduled']).gte('scheduled_for', new Date().toISOString())
        // Posts the plan has in the next aheadWeeks weeks (random 1–3 a week, or the same number every week)
        const horizon = Date.now() + L.posts.aheadWeeks * 7 * 86_400_000
        const planned = mixedOf(ps, L) ? planSlots(b.id, ps, L, new Date(), 7 * L.posts.aheadWeeks).filter((t) => t.getTime() <= horizon).length : perWeek * L.posts.aheadWeeks
        const need = planned - (count ?? 0)
        if (need < 1) continue
        const { data: conn } = await admin.from('google_connections').select('location_name').eq('business_id', b.id).maybeSingle()
        if (!conn?.location_name) continue
        tried++
        // Read again right before writing, so a switch flipped since this run started isn't undone
        const { data: freshB } = await admin.from('businesses').select('post_settings').eq('id', b.id).maybeSingle()
        await admin.from('businesses').update({ post_settings: { ...((freshB?.post_settings as Any) ?? ps), lastAutoGen: new Date().toISOString(), autoError: null } }).eq('id', b.id)
        try {
          const r = await generate(admin, b.id, null, Math.min(need, mixedOf(ps, L) ? L.posts.maxPerWeek : perWeek))
          written += Array.isArray((r as Any)?.posts) ? (r as Any).posts.length : 0
        } catch (e) {
          console.error('auto posts', b.id, String(e))
          // Tried again in an hour (not six), and the reason is shown in Automation health
          const why = (e instanceof Error ? e.message : String(e)).slice(0, 200)
          const { data: cur } = await admin.from('businesses').select('post_settings').eq('id', b.id).maybeSingle()
          if (cur) await admin.from('businesses').update({ post_settings: { ...((cur.post_settings as Any) ?? {}), lastAutoGen: new Date(Date.now() - 5 * 3600_000).toISOString(), autoError: why } }).eq('id', b.id)
        }
      }
      return { published: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, written, social }
    })
    const rt = (globalThis as Any).EdgeRuntime
    const logged = work.then((r) => console.log('cron', JSON.stringify(r))).catch((e) => console.error('cron', String(e)))
    // Reply at once (cron-job.org waits only 30 s; AI writing can take longer) and finish in the background
    if (rt?.waitUntil) {
      rt.waitUntil(logged)
      return json({ started: true }, 202)
    }
    return json(await work)
  }

  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in required' }, 401)
  // Client logins with access to this screen can use it too (business membership is checked below)

  try {
    if (input.action === 'publish') {
      const { data: p } = await admin.from('business_posts').select('business_id').eq('id', input.postId ?? '').maybeSingle()
      if (!p) return json({ error: 'Post not found' }, 404)
      if (!(await isMember(admin, user.id, p.business_id))) return json({ error: 'Not allowed' }, 403)
      const r = await publish(admin, input.postId!)
      return r.ok ? json(r) : json({ error: r.error }, 400)
    }

    const businessId = input.businessId ?? ''
    if (!businessId) return json({ error: 'businessId is required' }, 400)
    if (!(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)

    if (input.action === 'info') {
      const [{ data: conn }, { data: b }] = await Promise.all([
        admin.from('google_connections').select('location_title, location_name').eq('business_id', businessId).maybeSingle(),
        admin.from('businesses').select('website').eq('id', businessId).maybeSingle(),
      ])
      return json({ connected: !!conn?.location_name, locationTitle: conn?.location_title ?? '', website: b?.website ?? '' })
    }
    if (input.action === 'generate') return json(await generate(admin, businessId, user.id, input.count))
    // This month's offer: { title, text, start, end (YYYY-MM-DD), coupon?, url?, terms?, at? }
    // Written by the agency, or a user of this business with Edit on Automation (Settings → Users)
    if (input.action === 'offer') {
      if (!(await isAgency(admin, user.id))) {
        const { data: perm } = await admin.from('user_permissions').select('permissions').eq('user_id', user.id).maybeSingle()
        if (((perm?.permissions ?? {}) as Any).automation !== 'edit') return json({ error: 'Needs Edit access to Automation to write offers' }, 403)
      }
      if (!(await contentOpen(admin, businessId))) return json({ error: CONTENT_CLOSED }, 400)
      const o = (input.offer ?? {}) as Any
      const title = String(o.title ?? '').trim().slice(0, 58)
      const text = String(o.text ?? '').trim().slice(0, 1450)
      const okDate = (d: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(d ?? ''))
      if (!title || !text) return json({ error: 'Write the offer title and text' }, 400)
      if (!okDate(o.start) || !okDate(o.end) || String(o.end) < String(o.start)) return json({ error: 'Pick the start and end dates' }, 400)
      const at = o.at && !Number.isNaN(Date.parse(o.at)) ? new Date(o.at) : new Date()
      // A photo for the offer: the least used one from the library (optional)
      const { data: ph } = await admin.from('business_photos').select('id, url').eq('business_id', businessId).neq('source', 'gbp').order('last_used_at', { ascending: true, nullsFirst: true }).limit(1).maybeSingle()
      const { data: row, error } = await admin
        .from('business_posts')
        .insert({
          business_id: businessId,
          status: 'scheduled',
          kind: 'offer',
          summary: text,
          offer: { title, start: o.start, end: o.end, coupon: String(o.coupon ?? '').trim(), url: String(o.url ?? '').trim(), terms: String(o.terms ?? '').trim() },
          cta_type: 'LEARN_MORE',
          cta_url: '',
          photo_id: ph?.id ?? null,
          image_url: ph?.url ?? '',
          scheduled_for: at.toISOString(),
          created_by: user.id,
        })
        .select('*')
        .single()
      if (error) return json({ error: error.message.includes('offer') ? 'Run the SQL for offers first (20261217000001_offers.sql)' : error.message }, 500)
      if (ph) await admin.from('business_photos').update({ last_used_at: new Date().toISOString() }).eq('id', ph.id)
      // Due now → straight to Google
      if (at.getTime() <= Date.now() + 60_000) {
        const r = await publish(admin, row.id)
        return r.ok ? json({ post: row, published: true, url: r.url }) : json({ error: r.error }, 400)
      }
      return json({ post: row, published: false })
    }
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    console.error(e)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})
