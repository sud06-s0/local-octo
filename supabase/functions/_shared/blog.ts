// supabase/functions/_shared/blog.ts
// Writes one blog article for a business's website Blog widget (table blog_posts) — used by the planner function
// (automatic, the 10th and 25th) and its "Write one now" action.
// Inputs: the business's chosen keywords (Profile optimization / onboarding, then the latest audit's), important
// cities, Train Local Octo (website area), and the Google Business Profile: categories, services, description,
// phone, hours, service area (live from Google when connected; the latest audit when not), plus a few good reviews.
// With a Content Map, an article is about ONE service and uses every keyword of that service (content_map_rows.keywords;
// maps without them: the chosen keywords that name the service), with that service's own areas.
// Without a map each article targets a keyword that no earlier article used (then repeats the least-used one).
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { accessTokenFor, gbp } from './gbp.ts'
import { loadProfile, pickKeywords, profileLines } from './profile.ts'
import { loadMap, pickBriefs, recordUses } from './contentMap.ts'
import { CONTENT_CLOSED, contentOpen, pagesNeeded } from './onboarding.ts'
import { sameService } from './onboardingRules.ts'
import { extraRules, loadLogic } from './logic.ts'
import { groupKeywords, missingKeywords, writtenKeywords } from './blogKeywords.ts'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const INFO = 'https://mybusinessbusinessinformation.googleapis.com/v1'
const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY']

async function groq(prompt: string, maxTokens: number): Promise<string> {
  const key = Deno.env.get('GROQ_API_KEY')
  if (!key) throw new Error('GROQ_API_KEY is not set')
  const model = Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature: 0.7,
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

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/[\s-]+/g, '-')
    .slice(0, 80)
    .replace(/-+$/, '') || 'article'

/** Google Business Profile facts as prompt lines (live from Google when connected, else the latest audit). */
async function gbpFacts(admin: SupabaseClient, businessId: string, audit: Any | null): Promise<string[]> {
  const lines: string[] = []
  try {
    const { token, conn } = await accessTokenFor(admin, businessId)
    if (conn.location_name) {
      const l = await gbp(token, `${INFO}/${conn.location_name}?readMask=title,categories,serviceItems,profile,phoneNumbers,regularHours,serviceArea,websiteUri,storefrontAddress`)
      const cats = [l.categories?.primaryCategory, ...((l.categories?.additionalCategories ?? []) as Any[])].filter(Boolean)
      const typeNames = new Map<string, string>()
      for (const c of cats) for (const t of (c?.serviceTypes ?? []) as Any[]) if (t.serviceTypeId) typeNames.set(t.serviceTypeId, t.displayName)
      const services = ((l.serviceItems ?? []) as Any[])
        .map((s) => (s.freeFormServiceItem ? String(s.freeFormServiceItem.label?.displayName ?? '') : String(typeNames.get(s.structuredServiceItem?.serviceTypeId ?? '') ?? '')))
        .filter(Boolean)
      if (cats.length) lines.push(`Google categories: ${cats.map((c: Any) => c.displayName).filter(Boolean).join(', ')}`)
      if (services.length) lines.push(`Services: ${[...new Set(services)].slice(0, 30).join(', ')}`)
      if (l.profile?.description) lines.push(`Business description: ${String(l.profile.description).slice(0, 750)}`)
      const a = l.storefrontAddress
      if (a) lines.push(`Address: ${[...(a.addressLines ?? []), a.locality, a.administrativeArea, a.postalCode].filter(Boolean).join(', ')}`)
      const areas = ((l.serviceArea?.places?.placeInfos ?? []) as Any[]).map((p) => String(p.placeName ?? '')).filter(Boolean)
      if (areas.length) lines.push(`Service areas: ${areas.slice(0, 15).join(', ')}`)
      if (l.phoneNumbers?.primaryPhone) lines.push(`Phone: ${l.phoneNumbers.primaryPhone}`)
      if (l.websiteUri) lines.push(`Website: ${l.websiteUri}`)
      const periods = (l.regularHours?.periods ?? []) as Any[]
      if (periods.length) {
        const open = new Set(periods.map((p) => String(p.openDay)))
        const closed = DAYS.filter((d) => !open.has(d)).map((d) => d[0] + d.slice(1).toLowerCase())
        lines.push(closed.length ? `Closed on: ${closed.join(', ')}` : 'Open 7 days a week')
      }
      if (lines.length) return lines
    }
  } catch {
    // Google not connected: the latest audit below
  }
  const b = audit?.business ?? {}
  if (b.category) lines.push(`Google category: ${b.category}`)
  const sv = (audit?.suggestions?.services ?? []) as string[]
  if (sv.length) lines.push(`Services: ${sv.slice(0, 30).join(', ')}`)
  if (audit?.suggestions?.description) lines.push(`Business description: ${String(audit.suggestions.description).slice(0, 750)}`)
  if (b.address) lines.push(`Address: ${b.address}`)
  return lines
}

export interface WrittenPost {
  id: string
  slug: string
  title: string
  meta_description: string
  excerpt: string
  body: string
  keyword: string
  image_url: string | null
  published_at: string
  auto: boolean
}

/** Writes, saves and returns one article. */
/** opts.service: write about this service (the website's service articles, site → 'service-blog'). */
export async function writeBlogPost(admin: SupabaseClient, businessId: string, auto: boolean, opts: { service?: string } = {}): Promise<WrittenPost> {
  const [{ data: biz }, profile, { data: auditRow }, { data: posts }, { data: reviews }, { data: photos }] = await Promise.all([
    admin.from('businesses').select('name, address, website, google_rating, google_review_count').eq('id', businessId).maybeSingle(),
    loadProfile(admin, businessId),
    admin.from('business_audits').select('keywords, report').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    admin.from('blog_posts').select('title, slug, keyword').eq('business_id', businessId).order('published_at', { ascending: false }).limit(200),
    admin.from('reviews').select('text, rating').eq('business_id', businessId).gte('rating', 4).neq('text', '').order('review_created_at', { ascending: false }).limit(6),
    admin.from('business_photos').select('id, url, notes').eq('business_id', businessId).order('created_at', { ascending: false }).limit(60),
  ])
  if (!biz) throw new Error('Business not found')
  if (!(await contentOpen(admin, businessId))) throw new Error(CONTENT_CLOSED)
  const audit = (auditRow?.report as Any) ?? null
  const existing = posts ?? []

  // Focus keyword: the first chosen keyword no article has used yet, else the least used
  const keywords = pickKeywords(profile, (auditRow?.keywords as string[] | null) ?? null, 50)
  const used = new Map<string, number>()
  for (const p of existing) used.set(String(p.keyword).toLowerCase(), (used.get(String(p.keyword).toLowerCase()) ?? 0) + 1)
  // Content Map: the article is about the next row in rotation — its service, areas, facts, answered customer
  // questions, proof and page link. No map → the least-used chosen keyword, as before.
  const service = String(opts.service ?? '').trim()
  const fullMap = await loadMap(admin, businessId).catch(() => null)
  const map = service ? null : fullMap && { ...fullMap }
  // Services whose website page isn't built yet wait (new onboarding); their Google posts don't
  if (map) {
    const waits = await pagesNeeded(admin, businessId)
    map.rows = map.rows.filter((x) => !waits.has(x.id))
    if (!map.rows.length) throw new Error('Blogs wait until a service page is live. Add the page in Business → Content Map.')
  }
  const brief = map ? ((await pickBriefs(admin, businessId, 'blog', 1, map).catch(() => []))[0] ?? null) : null
  // The keywords of this service: all of them go into the article
  const row = brief?.row ?? fullMap?.rows.find((r) => sameService(r.gbp_service || r.keyword, service)) ?? null
  let group: string[] = []
  if (row) {
    const { data: kw } = await admin.from('content_map_rows').select('keywords').eq('id', row.id).maybeSingle()
    group = writtenKeywords(groupKeywords(row, fullMap?.rows ?? [], ((kw as Any)?.keywords ?? []) as string[], keywords))
  }
  const areas = (row?.target_areas ?? []) as string[]
  const rowItems = brief ? map!.items.filter((i) => i.row_id === brief.row.id) : []
  // A service article: its focus is the chosen keyword that names the service (else the service itself)
  const svcWords = service.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4)
  // The main phrase takes turns between the service's keywords
  const turn = [...group].sort((a, b) => (used.get(a.toLowerCase()) ?? 0) - (used.get(b.toLowerCase()) ?? 0))[0]
  const focus = turn
    ? turn
    : service
    ? keywords.find((k) => svcWords.some((w) => k.toLowerCase().includes(w.replace(/(ing|es|s)$/, '')))) ?? service
    : brief
      ? brief.keyword
      : keywords.length
        ? [...keywords].sort((a, b) => (used.get(a.toLowerCase()) ?? 0) - (used.get(b.toLowerCase()) ?? 0))[0]
        : ''
  const related = group.length ? group.filter((k) => k !== focus) : brief ? [] : keywords.filter((k) => k !== focus).slice(0, 6)
  const mapLines = service
    ? `This article is about the business's service "${service}": what it is, who it is for, what to expect and why choose this business for it.${areas.length ? ` It is for people in ${areas.join(', ')}.` : ''}`
    : brief
    ? [
        `This article is only about the service "${brief.service}" (no other service of the business), for people in ${areas.join(', ') || 'the area'}. Use the main area in the title if it fits.`,
        rowItems.some((i) => i.kind === 'fact') ? `True facts about this service (use them; never invent others): ${rowItems.filter((i) => i.kind === 'fact').map((i) => i.text).join(' | ')}` : 'No facts about prices or timings are given: do not state any.',
        rowItems.some((i) => i.kind === 'question' && i.answer)
          ? `Real customer questions with the business's answers (answer them in the article): ${rowItems
              .filter((i) => i.kind === 'question' && i.answer)
              .map((i) => `Q: ${i.text} A: ${i.answer}`)
              .join(' | ')}`
          : rowItems.some((i) => i.kind === 'question')
            ? `Questions customers ask (cover them without inventing facts): ${rowItems.filter((i) => i.kind === 'question').map((i) => i.text).join(' | ')}`
            : '',
        rowItems.some((i) => i.kind === 'proof' && !i.photo_id) ? `Real proof (mention in your own words): ${rowItems.filter((i) => i.kind === 'proof' && !i.photo_id).map((i) => i.text).join(' | ')}` : '',
        brief.cta ? `The closing section invites readers to "${brief.cta.label}".` : '',
      ]
        .filter(Boolean)
        .join('\n')
    : ''

  const facts = await gbpFacts(admin, businessId, audit)
  const L = (await loadLogic(admin, businessId)).blog // Rules & Logic → Website blog
  const prompt = [
    `Write ONE blog article for the website of "${biz.name}"${biz.address ? `, ${biz.address}` : ''}.`,
    'Facts from its Google Business Profile (use only these facts about the business — never invent prices, years, awards, staff names or guarantees):',
    ...facts.map((f) => `- ${f}`),
    biz.google_rating ? `- Google rating: ${biz.google_rating}★ from ${biz.google_review_count ?? 'many'} reviews` : '',
    (reviews ?? []).length ? `What customers say (paraphrase, never quote names): ${(reviews ?? []).map((r) => String(r.text).slice(0, 220)).join(' | ')}` : '',
    profileLines(profile, 'website'),
    mapLines,
    focus ? `Main search phrase (SEO): "${focus}". Use it word for word in the title, in the first paragraph, in one subheading and 2–3 more times naturally.` : 'Pick the main service as the topic.',
    areas.length > 1 ? `Say where this service is offered, naming these areas once each in a natural sentence or list: ${areas.join(', ')}. Say nothing else about them (no landmarks, distances or travel times).` : '',
    group.length && related.length
      ? `Other searches for this same service. Use EACH of them once, word for word, where it reads naturally — spread over different sections and subheadings, never several in one sentence and never as a list of keywords: ${related.map((k) => `"${k}"`).join(', ')}.`
      : related.length ? `Also work in 1–3 of these where they fit: ${related.join(', ')}.` : '',
    existing.length ? `Earlier articles (pick a clearly different angle, do not repeat these titles): ${existing.slice(0, 30).map((p) => p.title).join(' | ')}` : '',
    'The article must help a local customer: e.g. a guide, how to choose, what to expect, common problems and fixes, costs factors (no actual prices unless given), seasonal advice, or a checklist — tied to the business\'s services and area.',
    `Length ${L.minWords}–${L.maxWords} words. Structure: an intro paragraph, 4–6 sections each with a "## " subheading, short paragraphs (2–4 sentences), one bullet list with "- " lines somewhere, and a closing section "## Get in touch" that invites readers to call or visit using the phone/address above.`,
    extraRules(L.instructions).trim(),
    'Plain text only inside "body": paragraphs separated by a blank line, "## " for subheadings, "- " for bullets. No other markdown, no bold, no links, no emojis, no H1 (the title is separate).',
    'Reply with JSON only: {"title": "max 65 characters, contains the main phrase", "meta_description": "max 155 characters, contains the main phrase, ends with a call to action", "excerpt": "1–2 sentences for the blog list, max 220 characters", "body": "..."}',
  ]
    .filter(Boolean)
    .join('\n')

  const ask = async (p: string) => {
    const raw = await groq(p, 5000)
    return JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as Any
  }
  let j = await ask(prompt)
  // A keyword of the service was left out: one more pass over the same article
  const textOf = (x: Any) => `${x.title ?? ''}\n${x.body ?? ''}`
  const left = group.length ? missingKeywords(textOf(j), group) : []
  if (left.length) {
    const again = await ask(
      `Edit this blog article: work in each of these phrases once, word for word, in a sentence where it reads naturally (different sections, never several together, no list of keywords): ${left.map((k) => `"${k}"`).join(', ')}. Change nothing else, add no new facts, prices or numbers, keep the length, the "## " subheadings and the plain-text format. Reply with JSON only, the same shape.\n${JSON.stringify({ title: j.title, meta_description: j.meta_description, excerpt: j.excerpt, body: j.body })}`,
    ).catch(() => null)
    if (again && String(again.body ?? '').length >= String(j.body ?? '').length * 0.8 && missingKeywords(textOf(again), group).length < left.length) j = { ...j, ...again }
  }
  const title = String(j.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 160)
  const body = String(j.body ?? '')
    .replace(/\r/g, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^#{3,}\s*/gm, '## ')
    .replace(/^#\s+/gm, '## ')
    .replace(/^\s*[*•]\s+/gm, '- ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 20000)
  if (!title || body.length < 300) throw new Error('The AI did not return a usable article. Try again.')

  // Unique slug per business
  const taken = new Set(existing.map((p) => p.slug))
  const base = slugify(title)
  let slug = base
  for (let n = 2; taken.has(slug); n++) slug = `${base.slice(0, 85)}-${n}`

  // A photo of the business, a different one each time (one showing the map row's service when there is one)
  const pics = (photos ?? []) as { id: string; url: string; notes?: { caption?: string } }[]
  const ws = brief || service ? `${brief ? brief.service : service}`.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4).map((w) => w.replace(/(ing|ers|er|s)$/, '')) : []
  const match = (brief ? pics.find((p) => brief.photoIds.includes(p.id)) : undefined) ?? (ws.length ? pics.find((p) => ws.some((w) => String(p.notes?.caption ?? '').toLowerCase().includes(w))) : undefined)
  const image_url = match ? match.url : pics.length ? String(pics[existing.length % pics.length].url) : null

  const { data, error } = await admin
    .from('blog_posts')
    .insert({
      business_id: businessId,
      slug,
      title,
      meta_description: String(j.meta_description ?? '').trim().slice(0, 300),
      excerpt: String(j.excerpt ?? '').trim().slice(0, 500),
      body,
      keyword: focus,
      image_url,
      auto,
    })
    .select('id, slug, title, meta_description, excerpt, body, keyword, image_url, published_at, auto')
    .single()
  if (error) throw new Error(error.message)
  if (brief) await recordUses(admin, businessId, 'blog', [brief], [data.id]).catch(() => null)
  return data as WrittenPost
}
