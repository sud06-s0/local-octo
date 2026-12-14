// supabase/functions/content-map/index.ts
// Content Map (Business → Content Map). Signed-in members of the business:
//   { action: 'options', businessId } → Google categories + services, website, cities/service areas (for the dropdowns)
//   { action: 'draft', businessId }   → adds a row for each chosen keyword that isn't mapped yet (up to 8 rows), with the
//        matching category, Google service, website page, 2–5 target areas and a call to action; customer questions
//        (from reviews, marked "AI" for checking), facts stated on the Google profile / Train Local Octo (marked "Profile"),
//        and proof: reviews that mention the row's service (marked "Review"). Nothing is invented as a fact.
//   { action: 'proof', businessId, rowId } → adds reviews that mention this row's service as proof (skips ones already there)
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
  return pick.length
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/[\s-]+/g, '-')
    .slice(0, 60)

async function draft(admin: SupabaseClient, businessId: string) {
  const [profile, facts, { data: audit }, { data: existing }, { data: reviews }, { data: biz }, { data: faqs }] = await Promise.all([
    loadProfile(admin, businessId),
    profileFacts(admin, businessId),
    admin.from('business_audits').select('keywords').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    admin.from('content_map_rows').select('id, keyword, position').eq('business_id', businessId),
    admin.from('reviews').select('text').eq('business_id', businessId).neq('text', '').order('review_created_at', { ascending: false }).limit(60),
    admin.from('businesses').select('name, website').eq('id', businessId).maybeSingle(),
    admin.from('faqs').select('question').eq('business_id', businessId).limit(30),
  ])
  const have = existing ?? []
  const room = MAX_ROWS - have.length
  if (room <= 0) return { added: 0, message: `The map already has ${MAX_ROWS} rows` }
  const mapped = new Set(have.map((r) => String(r.keyword).toLowerCase()))
  const keywords = pickKeywords(profile, (audit?.keywords as string[] | null) ?? null, 50).filter((k) => !mapped.has(k.toLowerCase()))
  if (!keywords.length) return { added: 0, message: 'Every chosen keyword is already in the map. Add keywords on the Business page first, or add a row yourself.' }

  const places = [...new Set([...profile.cities, ...facts.areas])].slice(0, 20)
  const website = (facts.website || biz?.website || '').replace(/\/+$/, '')
  const prompt = [
    `Business: "${biz?.name}". Build its Content Map: pick the ${Math.min(room, keywords.length)} most valuable target keywords from the list (different services first, no two rows for the same service) and fill one row for each.`,
    `Keywords (best first): ${keywords.slice(0, 30).join(' | ')}`,
    `Google categories (use one of these exactly): ${facts.categories.join(' | ') || 'unknown'}`,
    `Google services on the profile (use one exactly when it fits, else a short new service name): ${facts.services.join(' | ') || 'none'}`,
    `Areas served / important cities: ${places.join(', ') || 'unknown'}`,
    facts.description ? `Google description: ${facts.description.slice(0, 900)}` : '',
    facts.hours ? `Opening hours: ${facts.hours}` : '',
    trainingLines(profile, ['general', 'faqs', 'website']),
    (reviews ?? []).length ? `Recent customer reviews: ${(reviews ?? []).map((r) => String(r.text).slice(0, 200)).join(' | ')}` : '',
    (faqs ?? []).length ? `Existing website FAQs: ${(faqs ?? []).map((f) => f.question).join(' | ')}` : '',
    'For each row give:',
    '- keyword (exactly as in the list), category, gbp_service, page (a short URL path for the page that answers this search, e.g. /personal-training), areas (2–5 neighbourhoods/towns from the areas list, most relevant first), cta_label (Book / Call now / Get a quote / Visit us…), priority (high for the main money service, else normal)',
    '- questions: 3–5 real questions a customer asks before buying THIS service (use what reviews and FAQs show people care about). Questions only, no answers.',
    '- facts: ONLY true details stated above (description, hours, training notes) that relate to this service — prices, timings, people, equipment, certifications. Copy them, never invent. Empty list if none are stated.',
    'Reply with JSON only: {"rows":[{"keyword":"","category":"","gbp_service":"","page":"","areas":[],"cta_label":"","priority":"normal","questions":[],"facts":[]}]}',
  ]
    .filter(Boolean)
    .join('\n')
  const raw = await groq(prompt, 5000)
  const rows = ((JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as Any).rows ?? []) as Any[]
  let pos = Math.max(-1, ...have.map((r) => Number(r.position) || 0)) + 1
  let added = 0
  for (const r of rows.slice(0, room)) {
    const keyword = String(r.keyword ?? '').trim().slice(0, 120)
    if (!keyword || mapped.has(keyword.toLowerCase())) continue
    mapped.add(keyword.toLowerCase())
    const page = '/' + slug(String(r.page ?? r.gbp_service ?? keyword).replace(/^\/+/, ''))
    const { data: row, error } = await admin
      .from('content_map_rows')
      .insert({
        business_id: businessId,
        keyword,
        category: String(r.category ?? '').slice(0, 120),
        gbp_service: String(r.gbp_service ?? '').slice(0, 140),
        page_url: website ? `${website}${page}` : page,
        target_areas: ((r.areas ?? []) as unknown[]).map((a) => String(a).trim()).filter(Boolean).slice(0, 5),
        priority: r.priority === 'high' ? 'high' : 'normal',
        cta_label: String(r.cta_label ?? 'Call now').slice(0, 40),
        cta_url: website ? `${website}${page}` : page,
        position: pos++,
      })
      .select('id, keyword, gbp_service, category')
      .single()
    if (error || !row) {
      console.error('content-map insert', error?.message)
      continue
    }
    const items = [
      ...((r.questions ?? []) as unknown[]).slice(0, 5).map((q) => ({ kind: 'question', text: String(q).trim().slice(0, 300), source: 'ai' })),
      ...((r.facts ?? []) as unknown[]).slice(0, 6).map((f) => ({ kind: 'fact', text: String(f).trim().slice(0, 300), source: 'profile' })),
    ]
      .filter((i) => i.text)
      .map((i) => ({ ...i, row_id: row.id, business_id: businessId }))
    if (items.length) await admin.from('content_map_items').insert(items)
    await addProof(admin, businessId, row, places, 3)
    added++
  }
  return { added }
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
