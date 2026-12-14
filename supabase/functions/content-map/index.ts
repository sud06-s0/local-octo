// supabase/functions/content-map/index.ts
// Content Map (Business → Content Map). Signed-in members of the business:
//   { action: 'options', businessId } → Google categories + services, website, cities/service areas (for the dropdowns)
//   { action: 'draft', businessId }   → adds a row for each chosen keyword that isn't mapped yet (up to 8 rows), with the
//        matching category, Google service, website page, 2–5 target areas and a call to action; customer questions
//        (from reviews, marked "AI" for checking), facts stated on the Google profile / Train Local Octo (marked "Profile"),
//        and proof: reviews that mention the row's service (marked "Review"). Nothing is invented as a fact.
//   { action: 'fill', businessId, rowId } → fills a row's empty fields (category, service, page, areas, button) and adds
//        questions, stated facts and proof the same way — for a row added by hand. Filled fields are never overwritten.
//   { action: 'proof', businessId, rowId } → adds reviews that mention this row's service as proof, and photos whose
//        description shows the service (skips ones already there)
// Tables: content_map_rows, content_map_items. Secrets: GROQ_API_KEY.
import { adminClient, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { accessTokenFor, gbp } from '../_shared/gbp.ts'
import { loadProfile, pickKeywords, trainingLines } from '../_shared/profile.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const INFO = 'https://mybusinessbusinessinformation.googleapis.com/v1'
const MAX_ROWS = 8

async function groq(prompt: string, maxTokens: number): Promise<string> {
  const key = Deno.env.get('GROQ_API_KEY')
  if (!key) throw new Error('GROQ_API_KEY is not set')
  const model = Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature: 0.3,
      max_completion_tokens: maxTokens,
      ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: prompt }],
    }),
    signal: AbortSignal.timeout(90_000),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error?.message ?? `Groq HTTP ${res.status}`)
  return String(body?.choices?.[0]?.message?.content ?? '').trim()
}

/** Google profile: categories, services, description, hours, service areas, website (live; the latest audit when not connected). */
async function profileFacts(admin: SupabaseClient, businessId: string) {
  const out = { categories: [] as string[], services: [] as string[], description: '', areas: [] as string[], website: '', hours: '', phone: '' }
  try {
    const { token, conn } = await accessTokenFor(admin, businessId)
    if (conn.location_name) {
      const l = await gbp(token, `${INFO}/${conn.location_name}?readMask=categories,serviceItems,profile,regularHours,serviceArea,websiteUri,phoneNumbers`)
      const cats = [l.categories?.primaryCategory, ...((l.categories?.additionalCategories ?? []) as Any[])].filter(Boolean)
      const names = new Map<string, string>()
      for (const c of cats) for (const t of (c?.serviceTypes ?? []) as Any[]) if (t.serviceTypeId) names.set(t.serviceTypeId, t.displayName)
      out.categories = cats.map((c: Any) => String(c.displayName ?? '')).filter(Boolean)
      out.services = [
        ...new Set(
          ((l.serviceItems ?? []) as Any[])
            .map((s) => (s.freeFormServiceItem ? String(s.freeFormServiceItem.label?.displayName ?? '') : String(names.get(s.structuredServiceItem?.serviceTypeId ?? '') ?? '')))
            .filter(Boolean),
        ),
      ]
      out.description = String(l.profile?.description ?? '')
      out.areas = ((l.serviceArea?.places?.placeInfos ?? []) as Any[]).map((p) => String(p.placeName ?? '').split(',')[0].trim()).filter(Boolean)
      out.website = String(l.websiteUri ?? '')
      out.phone = String(l.phoneNumbers?.primaryPhone ?? '')
      const periods = (l.regularHours?.periods ?? []) as Any[]
      if (periods.length) {
        const t = (x: Any) => `${String(x?.hours ?? 0).padStart(2, '0')}:${String(x?.minutes ?? 0).padStart(2, '0')}`
        out.hours = [...new Set(periods.map((p) => `${String(p.openDay).slice(0, 3)} ${t(p.openTime)}–${t(p.closeTime)}`))].join(', ')
      }
      return out
    }
  } catch {
    // not connected: the latest audit
  }
  const { data } = await admin.from('business_audits').select('report').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle()
  const r = (data?.report ?? {}) as Any
  if (r.business?.category) out.categories = [String(r.business.category)]
  out.services = ((r.suggestions?.services ?? []) as string[]).slice(0, 30)
  out.description = String(r.suggestions?.description ?? '')
  return out
}

const STOP = new Set(['in', 'near', 'me', 'the', 'and', 'for', 'best', 'top', 'of', 'a', 'to', 'with', 'service', 'services', 'center', 'centre', 'shop', 'company'])
/** Words of a service/keyword that a review would use ("personal trainer Indiranagar" → personal, trainer, train). */
function serviceWords(row: { keyword: string; gbp_service: string; category: string }, places: string[]) {
  const placeWords = new Set(places.flatMap((p) => p.toLowerCase().split(/[^a-z0-9]+/)))
  const words = `${row.gbp_service} ${row.keyword}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !STOP.has(w) && !placeWords.has(w))
  return [...new Set(words.flatMap((w) => [w, w.replace(/(ing|er|ers|s)$/, '')]).filter((w) => w.length >= 4))]
}

async function addProof(admin: SupabaseClient, businessId: string, row: Any, places: string[], max = 5) {
  const words = serviceWords(row, places)
  if (!words.length) return 0
  const { data: reviews } = await admin.from('reviews').select('id, author, rating, text').eq('business_id', businessId).gte('rating', 4).neq('text', '').order('review_created_at', { ascending: false }).limit(300)
  const { data: have } = await admin.from('content_map_items').select('review_id').eq('row_id', row.id).eq('kind', 'proof')
  const used = new Set((have ?? []).map((h) => h.review_id))
  const hits = (reviews ?? []).filter((r) => !used.has(r.id) && words.some((w) => new RegExp(`\\b${w}`, 'i').test(String(r.text))))
  const pick = hits.slice(0, max).map((r) => {
    const text = String(r.text).replace(/\s+/g, ' ').trim()
    const first = String(r.author ?? '').split(/\s+/)[0] || 'A customer'
    return { row_id: row.id, business_id: businessId, kind: 'proof', text: `${first} (${r.rating}★): "${text.length > 300 ? `${text.slice(0, 297)}…` : text}"`, source: 'review', review_id: r.id }
  })
  if (pick.length) await admin.from('content_map_items').insert(pick)
  return pick.length + (await addPhotos(admin, businessId, row, words))
}

/** Photos whose description / caption / tags show this row's service → photo proof (up to 6 per run). */
async function addPhotos(admin: SupabaseClient, businessId: string, row: Any, words: string[]) {
  const { data: photos } = await admin.from('business_photos').select('id, seo_description, notes').eq('business_id', businessId).order('created_at', { ascending: false }).limit(400)
  const { data: have } = await admin.from('content_map_items').select('photo_id').eq('row_id', row.id).not('photo_id', 'is', null)
  const linked = new Set((have ?? []).map((h) => h.photo_id))
  const hits = ((photos ?? []) as Any[])
    .filter((p) => !linked.has(p.id) && p.notes?.usable !== false)
    .filter((p) => {
      const t = `${p.seo_description ?? ''} ${p.notes?.caption ?? ''} ${(p.notes?.tags ?? []).join(' ')}`.toLowerCase()
      return words.some((w) => t.includes(w.replace(/(ing|ers|er|s)$/, '')))
    })
    .slice(0, 6)
  if (!hits.length) return 0
  await admin.from('content_map_items').insert(
    hits.map((p) => ({ row_id: row.id, business_id: businessId, kind: 'proof', text: String(p.seo_description || p.notes?.caption || 'Photo').slice(0, 300), source: 'photo', photo_id: p.id })),
  )
  return hits.length
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/[\s-]+/g, '-')
    .slice(0, 60)

async function context(admin: SupabaseClient, businessId: string) {
  const [profile, facts, { data: audit }, { data: existing }, { data: reviews }, { data: biz }, { data: faqs }] = await Promise.all([
    loadProfile(admin, businessId),
    profileFacts(admin, businessId),
    admin.from('business_audits').select('keywords').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    admin.from('content_map_rows').select('id, keyword, position').eq('business_id', businessId),
    admin.from('reviews').select('text').eq('business_id', businessId).neq('text', '').order('review_created_at', { ascending: false }).limit(60),
    admin.from('businesses').select('name, website').eq('id', businessId).maybeSingle(),
    admin.from('faqs').select('question').eq('business_id', businessId).limit(30),
  ])
  const places = [...new Set([...profile.cities, ...facts.areas])].slice(0, 20)
  const website = (facts.website || biz?.website || '').replace(/\/+$/, '')
  return { profile, facts, auditKeywords: (audit?.keywords as string[] | null) ?? null, existing: existing ?? [], reviews: reviews ?? [], name: String(biz?.name ?? ''), faqs: faqs ?? [], places, website }
}
type Ctx = Awaited<ReturnType<typeof context>>

/** AI rows for these keywords (pick `count` when choosing; exactly these when `exact`). */
async function generate(ctx: Ctx, keywords: string[], count: number, exact: boolean): Promise<Any[]> {
  const f = ctx.facts
  const prompt = [
    exact
      ? `Business: "${ctx.name}". Fill one Content Map row for EACH of these keywords: ${keywords.join(' | ')}`
      : `Business: "${ctx.name}". Build its Content Map: pick the ${count} most valuable target keywords from the list (different services first, no two rows for the same service) and fill one row for each.\nKeywords (best first): ${keywords.slice(0, 30).join(' | ')}`,
    `Google categories (use one of these exactly): ${f.categories.join(' | ') || 'unknown'}`,
    `Google services on the profile (use one exactly when it fits, else a short new service name): ${f.services.join(' | ') || 'none'}`,
    `Areas served / important cities: ${ctx.places.join(', ') || 'unknown'}`,
    f.description ? `Google description: ${f.description.slice(0, 900)}` : '',
    f.hours ? `Opening hours: ${f.hours}` : '',
    trainingLines(ctx.profile, ['general', 'faqs', 'website']),
    ctx.reviews.length ? `Recent customer reviews: ${ctx.reviews.map((r) => String(r.text).slice(0, 200)).join(' | ')}` : '',
    ctx.faqs.length ? `Existing website FAQs: ${ctx.faqs.map((q) => q.question).join(' | ')}` : '',
    'For each row give:',
    '- keyword (exactly as given), category, gbp_service, page (a short URL path for the page that answers this search, e.g. /personal-training), areas (2–5 neighbourhoods/towns from the areas list, most relevant first; if the keyword names an area put it first), cta_label (Book / Call now / Get a quote / Visit us…), priority (high for the main money service, else normal)',
    '- questions: 3–5 real questions a customer asks before buying THIS service (use what reviews and FAQs show people care about). Questions only, no answers.',
    '- facts: ONLY true details stated above (description, hours, training notes) that relate to this service — prices, timings, people, equipment, certifications. Copy them, never invent. Empty list if none are stated.',
    'Reply with JSON only: {"rows":[{"keyword":"","category":"","gbp_service":"","page":"","areas":[],"cta_label":"","priority":"normal","questions":[],"facts":[]}]}',
  ]
    .filter(Boolean)
    .join('\n')
  const raw = await groq(prompt, 5000)
  return ((JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as Any).rows ?? []) as Any[]
}

const pagePath = (r: Any, keyword: string) => '/' + slug(String(r.page || r.gbp_service || keyword).replace(/^\/+/, ''))

async function addItems(admin: SupabaseClient, businessId: string, rowId: string, r: Any) {
  const { data: have } = await admin.from('content_map_items').select('kind, text').eq('row_id', rowId)
  const seen = new Set((have ?? []).map((h) => `${h.kind}|${String(h.text).toLowerCase()}`))
  const items = [
    ...((r.questions ?? []) as unknown[]).slice(0, 5).map((q) => ({ kind: 'question', text: String(q).trim().slice(0, 300), source: 'ai' })),
    ...((r.facts ?? []) as unknown[]).slice(0, 6).map((f) => ({ kind: 'fact', text: String(f).trim().slice(0, 300), source: 'profile' })),
  ]
    .filter((i) => i.text && !seen.has(`${i.kind}|${i.text.toLowerCase()}`))
    .map((i) => ({ ...i, row_id: rowId, business_id: businessId }))
  if (items.length) await admin.from('content_map_items').insert(items)
}

async function draft(admin: SupabaseClient, businessId: string) {
  const ctx = await context(admin, businessId)
  const room = MAX_ROWS - ctx.existing.length
  if (room <= 0) return { added: 0, message: `The map already has ${MAX_ROWS} rows` }
  const mapped = new Set(ctx.existing.map((r) => String(r.keyword).toLowerCase()))
  const keywords = pickKeywords(ctx.profile, ctx.auditKeywords, 50).filter((k) => !mapped.has(k.toLowerCase()))
  if (!keywords.length) return { added: 0, message: 'Every chosen keyword is already in the map. Add keywords on the Business page first, or add a row yourself.' }
  const rows = await generate(ctx, keywords, Math.min(room, keywords.length), false)
  let pos = Math.max(-1, ...ctx.existing.map((r) => Number(r.position) || 0)) + 1
  let added = 0
  for (const r of rows.slice(0, room)) {
    const keyword = String(r.keyword ?? '').trim().slice(0, 120)
    if (!keyword || mapped.has(keyword.toLowerCase())) continue
    mapped.add(keyword.toLowerCase())
    const page = pagePath(r, keyword)
    const { data: row, error } = await admin
      .from('content_map_rows')
      .insert({
        business_id: businessId,
        keyword,
        category: String(r.category ?? '').slice(0, 120),
        gbp_service: String(r.gbp_service ?? '').slice(0, 140),
        page_url: ctx.website ? `${ctx.website}${page}` : page,
        target_areas: ((r.areas ?? []) as unknown[]).map((a) => String(a).trim()).filter(Boolean).slice(0, 5),
        priority: r.priority === 'high' ? 'high' : 'normal',
        cta_label: String(r.cta_label ?? 'Call now').slice(0, 40),
        cta_url: ctx.website ? `${ctx.website}${page}` : page,
        position: pos++,
      })
      .select('id, keyword, gbp_service, category')
      .single()
    if (error || !row) {
      console.error('content-map insert', error?.message)
      continue
    }
    await addItems(admin, businessId, row.id, r)
    await addProof(admin, businessId, row, ctx.places, 3)
    added++
  }
  return { added }
}

/** Fill a row added by hand: only its empty fields; adds questions / stated facts / proof. */
async function fill(admin: SupabaseClient, businessId: string, rowId: string) {
  const { data: row } = await admin.from('content_map_rows').select('*').eq('id', rowId).eq('business_id', businessId).maybeSingle()
  if (!row) throw new Error('Row not found')
  const ctx = await context(admin, businessId)
  const r = (await generate(ctx, [row.keyword], 1, true))[0] ?? {}
  const page = pagePath(r, row.keyword)
  const url = ctx.website ? `${ctx.website}${page}` : page
  const patch: Any = {}
  if (!row.category) patch.category = String(r.category ?? '').slice(0, 120)
  if (!row.gbp_service) patch.gbp_service = String(r.gbp_service ?? '').slice(0, 140)
  if (!row.page_url) patch.page_url = url
  if (!(row.target_areas ?? []).length) patch.target_areas = ((r.areas ?? []) as unknown[]).map((a) => String(a).trim()).filter(Boolean).slice(0, 5)
  if (!row.cta_label) patch.cta_label = String(r.cta_label ?? 'Call now').slice(0, 40)
  if (!row.cta_url) patch.cta_url = row.page_url || url
  if (Object.keys(patch).length) await admin.from('content_map_rows').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', rowId)
  await addItems(admin, businessId, rowId, r)
  await addProof(admin, businessId, { ...row, ...patch }, ctx.places, 3)
  return { ok: true }
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  const admin = adminClient()
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in again' }, 401)
  const input = (await req.json().catch(() => ({}))) as Any
  const businessId = String(input.businessId ?? '')
  if (!businessId || !(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)
  try {
    if (input.action === 'options') {
      const [f, profile] = await Promise.all([profileFacts(admin, businessId), loadProfile(admin, businessId)])
      return json({ categories: f.categories, services: f.services, areas: [...new Set([...profile.cities, ...f.areas])], website: f.website })
    }
    if (input.action === 'draft') return json(await draft(admin, businessId))
    if (input.action === 'fill') return json(await fill(admin, businessId, String(input.rowId ?? '')))
    if (input.action === 'proof') {
      const { data: row } = await admin.from('content_map_rows').select('id, keyword, gbp_service, category, target_areas').eq('id', input.rowId).eq('business_id', businessId).maybeSingle()
      if (!row) return json({ error: 'Row not found' }, 404)
      const profile = await loadProfile(admin, businessId)
      return json({ added: await addProof(admin, businessId, row, [...profile.cities, ...((row.target_areas ?? []) as string[])], 5) })
    }
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    console.error('content-map', input.action, String(e))
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})
