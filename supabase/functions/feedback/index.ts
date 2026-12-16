// supabase/functions/feedback/index.ts
// Public API for the review page (review.localocto.com/review?t=<contact token> or ?b=<business public key>).
//  GET  ?t= | ?b=                       → { businessName, firstName, knownContact, logoUrl }
//  POST { t | b, rating, text?, photo?, name?, email?, phone? } → saves the answer.
//       rating 5 (Happy) / 4 (Good): text + optional photo (data URL, max 5 MB) → returns { reviewLink }
//       rating 2 (Bad) / 1 (Worse): text + optional photo saved for the business (plus contact details on shared links);
//       nothing goes to Google → returns { reviewLink: null }
//  POST { t | b, action: 'likes' }                      → { likes } — "What did you like the most?" chips (AI once per business, then cached)
//  POST { t | b, action: 'draft', rating, likes: [] }  → { text } — a short review draft from the chips the customer picked

import { addSlips } from '../_shared/slips.ts'
import { adminClient } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { putFile } from '../_shared/storage.ts'
import { loadProfile, pickKeywords, trainingLines } from '../_shared/profile.ts'
import { loadLogic, pickStyle } from '../_shared/logic.ts'

const LABEL: Record<number, string> = { 5: 'Happy', 4: 'Good', 2: 'Bad', 1: 'Worse' }
const MAX_PHOTO = 5 * 1024 * 1024
// Used until the business has details (Google categories, Business page keywords/notes or reviews)
const GENERAL_LIKES = ['service', 'staff', 'experience', 'value', 'communication']

async function groq(prompt: string, maxTokens: number): Promise<string> {
  const key = Deno.env.get('GROQ_API_KEY')
  if (!key) return ''
  const model = Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0.8,
        max_completion_tokens: maxTokens,
        ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(20_000),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      console.error('feedback groq', res.status, JSON.stringify(body).slice(0, 300))
      return ''
    }
    return String(body?.choices?.[0]?.message?.content ?? '').trim()
  } catch (e) {
    console.error('feedback groq', String(e))
    return ''
  }
}

/** What we know about what the business does: Google categories (latest audit), Business page keywords and notes,
 *  and a few recent happy Google reviews. Empty lines are dropped. */
async function businessContext(admin: ReturnType<typeof adminClient>, businessId: string) {
  const [{ data: biz }, profile, { data: audit }, { data: reviews }] = await Promise.all([
    admin.from('businesses').select('name, address').eq('id', businessId).maybeSingle(),
    loadProfile(admin, businessId),
    admin.from('business_audits').select('report, keywords').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    admin.from('reviews').select('text').eq('business_id', businessId).gte('rating', 4).neq('text', '').order('review_created_at', { ascending: false }).limit(5),
  ])
  const categories = ((audit?.report as { categories?: { list?: string[] } } | null)?.categories?.list ?? []).filter(Boolean)
  const keywords = pickKeywords(profile, (audit?.keywords as string[] | null) ?? null, 10)
  const samples = (reviews ?? []).map((r) => String(r.text).replace(/\s+/g, ' ').slice(0, 300)).filter(Boolean)
  const lines = [
    categories.length ? `Google categories: ${categories.join(', ')}` : '',
    keywords.length ? `Searches it wants to rank for: ${keywords.join(', ')}` : '',
    profile.notes ? `About the business (from the owner): ${profile.notes.slice(0, 800)}` : '',
    samples.length ? `What real customers said:\n${samples.map((x) => `- ${x}`).join('\n')}` : '',
    trainingLines(profile, ['suggested_reviews']),
  ].filter(Boolean)
  return { name: String(biz?.name ?? ''), address: String(biz?.address ?? ''), lines, keywords, cities: profile.cities, known: lines.length > 0, category: categories[0] ?? '', profile }
}


/** Five short things customers usually like about this business. Made once, then read from businesses.review_likes. */
async function likesFor(admin: ReturnType<typeof adminClient>, businessId: string): Promise<string[]> {
  const { data } = await admin.from('businesses').select('review_likes').eq('id', businessId).maybeSingle()
  const saved = (data?.review_likes as string[] | null) ?? []
  if (saved.length) return saved
  const ctx = await businessContext(admin, businessId)
  if (!ctx.known) return GENERAL_LIKES // nothing to go on yet; not saved, so it improves once the business has details
  const out = await groq(
    [
      `Business: "${ctx.name}"${ctx.address ? `, ${ctx.address}` : ''}.`,
      ...ctx.lines,
      'Based only on the details above, list the 5 things happy customers of this business would most likely praise, for buttons under "What did you like the most?".',
      'Each one 1 or 2 lowercase words (like "staff", "results", "value for money"). Reply with a JSON array of 5 strings only.',
    ].join('\n'),
    400,
  )
  let likes: string[] = []
  try {
    const arr = JSON.parse(out.slice(out.indexOf('['), out.lastIndexOf(']') + 1))
    if (Array.isArray(arr)) likes = arr.map((x) => String(x).trim().toLowerCase().slice(0, 30)).filter(Boolean).slice(0, 5)
  } catch {
    /* fall back below */
  }
  if (likes.length < 3) return GENERAL_LIKES // not saved, so the next tap tries AI again
  await admin.from('businesses').update({ review_likes: likes }).eq('id', businessId)
  return likes
}

/** A short review draft in the customer's voice, only about what they ticked, in one of the 10 styles
 *  (Rules → Review & reply styles) — a different style from the last draft for this business, and from `exclude`
 *  ("Write it differently"). The customer can edit it before posting. */
async function draftReview(admin: ReturnType<typeof adminClient>, businessId: string, name: string, rating: number, liked: string[], exclude?: string): Promise<{ text: string; style: string }> {
  const [ctx, logic, { data: b }] = await Promise.all([
    businessContext(admin, businessId),
    loadLogic(admin, businessId),
    admin.from('businesses').select('last_review_style').eq('id', businessId).maybeSingle(),
  ])
  const style = pickStyle(logic, [(b as { last_review_style?: string } | null)?.last_review_style, exclude])
  // A search phrase only when it is about something the customer ticked (e.g. "communication" in the phrase)
  const words = (x: string) => x.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4)
  const likedWords = new Set(liked.flatMap(words))
  const phrase = ctx.keywords.find((k) => words(k).some((w) => likedWords.has(w))) ?? ''
  const text = await groq(
    [
      `Write a short Google review, as the customer, for "${name}"${ctx.category ? ` (a ${ctx.category.toLowerCase()})` : ''}.`,
      `They rated it ${rating === 5 ? 'Excellent' : 'Good'}${liked.length ? ` and what they liked most was: ${liked.join(', ')}` : ''}.`,
      'Write ONLY about those things. Do not say which service or product they used, what results they got, numbers, rankings, calls, sales, names, prices or dates — they did not tell us any of that.',
      phrase ? `You may use this phrase once, word for word, if it fits naturally: "${phrase}".` : '',
      ctx.cities.length ? `The area can be mentioned once if natural: ${ctx.cities[0]}.` : '',
      `STYLE — ${style.name}: ${style.text}`,
      'First person, simple everyday English. Mention the business name once. Sound like a real customer, not an advert.',
      trainingLines(ctx.profile, ['suggested_reviews']),
      'No emojis, hashtags, star ratings or quotation marks. Reply with the review text only.',
    ]
      .filter(Boolean)
      .join('\n'),
    600,
  )
  await admin.from('businesses').update({ last_review_style: style.id }).eq('id', businessId).then(() => null, () => null)
  // A few typing slips (Rules → Review & reply styles), never in the business name or the ticked words
  const st = logic.styles as Record<string, string | number>
  const clean = text.replace(/^["']|["']$/g, '').trim()
  return { text: addSlips(clean, { min: Number(st.slipsMin ?? 1), max: Number(st.slipsMax ?? 3), protect: [name, ...liked, phrase] }), style: style.id }
}

/** t = contact token, b = business public key, s = review slug (give-review.com/<s>), c = contact code (…/<s>/<c>). */
async function findTarget(admin: ReturnType<typeof adminClient>, t: string, b: string, s = '', c = '') {
  if (/^[a-z0-9_-]{1,60}$/.test(s)) {
    const { data: biz } = await admin.from('businesses').select('id, name, review_link').eq('review_slug', s).maybeSingle()
    if (biz) {
      if (/^[a-z0-9]{4}$/.test(c)) {
        const { data: ct } = await admin.from('contacts').select('id, first_name').eq('business_id', biz.id).eq('code', c).maybeSingle()
        if (ct) return { businessId: biz.id as string, contactId: ct.id as string, firstName: ct.first_name as string, name: biz.name as string, reviewLink: biz.review_link as string }
      }
      return { businessId: biz.id as string, contactId: null, firstName: '', name: biz.name as string, reviewLink: biz.review_link as string }
    }
  }
  if (/^[a-f0-9]{8,64}$/.test(t)) {
    const { data } = await admin
      .from('contacts')
      .select('id, business_id, first_name, businesses(name, review_link)')
      .eq('token', t)
      .maybeSingle()
    const biz = data?.businesses as unknown as { name: string; review_link: string } | null
    if (data && biz) return { businessId: data.business_id as string, contactId: data.id as string, firstName: data.first_name as string, name: biz.name, reviewLink: biz.review_link }
  }
  if (/^[a-f0-9]{8,64}$/.test(b)) {
    const { data } = await admin.from('businesses').select('id, name, review_link').eq('public_key', b).maybeSingle()
    if (data) return { businessId: data.id as string, contactId: null, firstName: '', name: data.name as string, reviewLink: data.review_link as string }
  }
  return null
}

/** First open of a customer's review link: stops follow-ups and notifies the business (same as the r function). */
async function recordClick(admin: ReturnType<typeof adminClient>, contactId: string) {
  const { data: ct } = await admin.from('contacts').select('id, business_id, first_name, last_name, status, clicked_at').eq('id', contactId).maybeSingle()
  if (!ct || ct.clicked_at) return
  await admin
    .from('contacts')
    .update({ clicked_at: new Date().toISOString(), next_send_at: null, status: ct.status === 'reviewed' ? 'reviewed' : 'clicked' })
    .eq('id', ct.id)
  await admin.from('notifications').insert({
    business_id: ct.business_id,
    type: 'link_clicked',
    title: 'Review link clicked',
    body: `${`${ct.first_name} ${ct.last_name ?? ''}`.trim()} opened your review link.`,
  })
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  const admin = adminClient()

  if (req.method === 'GET') {
    const q = new URL(req.url).searchParams
    const target = await findTarget(admin, q.get('t') ?? '', q.get('b') ?? '', (q.get('s') ?? '').toLowerCase(), (q.get('c') ?? '').toLowerCase())
    if (!target) return json({ error: 'This review link is not valid' }, 404)
    // Name links for one customer (…/<slug>/<code>) don't go through the r function, so the click is recorded here
    if (q.get('s') && target.contactId) await recordClick(admin, target.contactId)
    // Logo uploaded for posts (or videos), shown at the top of the review page
    const { data: biz } = await admin.from('businesses').select('post_settings, video_settings').eq('id', target.businessId).maybeSingle()
    const logo = (s: unknown) => String((s as { logoUrl?: string } | null)?.logoUrl ?? '')
    const logoUrl = logo(biz?.post_settings) || logo(biz?.video_settings)
    return json({ businessName: target.name, firstName: target.firstName, knownContact: !!target.contactId, logoUrl: /^https:\/\//.test(logoUrl) ? logoUrl : null })
  }

  if (req.method !== 'POST') return json({ error: 'Use GET or POST' }, 405)
  const input = (await req.json().catch(() => ({}))) as {
    t?: string
    b?: string
    s?: string
    c?: string
    action?: string
    likes?: string[]
    rating?: number
    exclude?: string
    text?: string
    photo?: string
    name?: string
    email?: string
    phone?: string
  }
  const target = await findTarget(admin, input.t ?? '', input.b ?? '', String(input.s ?? '').toLowerCase(), String(input.c ?? '').toLowerCase())
  if (!target) return json({ error: 'This review link is not valid' }, 404)

  if (input.action === 'likes') return json({ likes: await likesFor(admin, target.businessId) })
  if (input.action === 'draft') {
    const liked = (Array.isArray(input.likes) ? input.likes : []).map((x) => String(x).trim().slice(0, 30)).filter(Boolean).slice(0, 6)
    const d = await draftReview(admin, target.businessId, target.name, Number(input.rating) === 4 ? 4 : 5, liked, input.exclude ? String(input.exclude).slice(0, 30) : undefined)
    if (!d.text) return json({ error: 'Could not write a draft right now. You can type your own.' }, 502)
    return json(d)
  }

  const rating = Number(input.rating)
  if (!LABEL[rating]) return json({ error: 'Pick one of the faces' }, 400)
  const positive = rating >= 4

  // Text and photo only for Happy / Good
  // Review text (+ photo) for every face; Bad / Worse are saved for the business only
  const text = String(input.text ?? '').trim().slice(0, 4000)
  // Contact details only matter on shared links (no contact behind them)
  const clean = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max)
  // Name the customer typed on the form (WhatsApp links come prefilled with the contact's first name)
  const customerName = clean(input.name, 120)
  const customerEmail = target.contactId ? '' : clean(input.email, 200)
  const customerPhone = target.contactId ? '' : clean(input.phone, 30)
  if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) return json({ error: 'Please check the email address' }, 400)
  let photoUrl: string | null = null
  if (input.photo) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(input.photo)
    if (!m) return json({ error: 'Photo must be a JPG, PNG or WebP image' }, 400)
    const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0))
    if (bytes.length > MAX_PHOTO) return json({ error: 'Photo is too large (5 MB max)' }, 400)
    const ext = m[1] === 'image/png' ? 'png' : m[1] === 'image/webp' ? 'webp' : 'jpg'
    try {
      photoUrl = (await putFile(admin, `${target.businessId}/feedback/${crypto.randomUUID()}.${ext}`, bytes, m[1])).url
    } catch (e) {
      console.error('feedback photo', String(e))
      return json({ error: 'Could not save the photo' }, 500)
    }
  }

  const { error } = await admin.from('review_feedback').insert({
    business_id: target.businessId,
    contact_id: target.contactId,
    rating,
    text,
    photo_url: photoUrl,
    customer_name: customerName,
    customer_email: customerEmail,
    customer_phone: customerPhone,
  })
  if (error) return json({ error: error.message }, 500)

  await admin.from('notifications').insert({
    business_id: target.businessId,
    type: positive ? 'new_review' : 'low_rating',
    title: `Review page: ${LABEL[rating]}`,
    body: `${target.firstName || customerName || 'A customer'} picked ${LABEL[rating]}${text ? `: "${text.slice(0, 120)}"` : ''}`,
  })

  // Copy and go to Google (Happy / Good) from a customer's own link → Contacts shows "Left review", no more follow-ups
  if (positive && target.contactId && target.reviewLink) {
    await admin.from('contacts').update({ status: 'reviewed', next_send_at: null, send_kind: '' }).eq('id', target.contactId)
  }

  return json({ ok: true, reviewLink: positive ? target.reviewLink || null : null })
})
