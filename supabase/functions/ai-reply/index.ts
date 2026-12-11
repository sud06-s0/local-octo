// supabase/functions/ai-reply/index.ts
// Drafts a reply to a Google review. Body: { reviewId }. Returns { text }.
// Provider: AI_PROVIDER=gemini (default) with GEMINI_API_KEY, AI_PROVIDER=groq with GROQ_API_KEY (free, no card),
// or AI_PROVIDER=openai with OPENAI_API_KEY. Every AI call gives up after 25 seconds so the app never spins forever.
// Model names are env-configurable (GEMINI_MODEL / OPENAI_MODEL) so they can be updated without a redeploy.

import { adminClient, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { loadProfile, pickKeywords, randomStart, rotate } from '../_shared/profile.ts'

/** keywords: this reply's 1–2 search phrases from the business's keywords */
function prompt(business: string, author: string, rating: number, text: string, keywords: string[]): string {
  return [
    `You write replies to Google reviews for a local business called "${business}".`,
    `Write a reply to this ${rating}-star review by ${author}.`,
    text ? `Review text: """${text.slice(0, 2000)}"""` : 'The review has a rating but no text.',
    'Rules: 2-3 sentences, warm and professional, use the reviewer\'s first name once, mention the business name once.',
    rating <= 3
      ? 'Apologise sincerely, do not argue or admit legal fault, and invite them to contact the business directly to make it right.'
      : 'Thank them specifically for what they mentioned.',
    keywords.length
      ? rating <= 3
        ? `Work in this search phrase once, word for word, naturally and without sounding like an advert: "${keywords[0]}".`
        : `Work in ${keywords.length > 1 ? '1 or 2 of these search phrases' : 'this search phrase'} word for word, naturally: ${keywords.map((k) => `"${k}"`).join(', ')}.`
      : '',
    'Do not use hashtags, emojis, placeholders or quotation marks. Reply with the text only.',
  ]
    .filter(Boolean)
    .join('\n')
}

async function gemini(p: string): Promise<string> {
  const key = Deno.env.get('GEMINI_API_KEY')
  if (!key) throw new Error('GEMINI_API_KEY is not set')
  const model = Deno.env.get('GEMINI_MODEL') || 'gemini-2.5-flash'
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ parts: [{ text: p }] }], generationConfig: { temperature: 0.7, maxOutputTokens: 300 } }),
    signal: AbortSignal.timeout(25_000),
  })
  const body = await res.json()
  if (!res.ok) throw new Error(body?.error?.message ?? `Gemini HTTP ${res.status}`)
  return (body?.candidates?.[0]?.content?.parts ?? []).map((x: { text?: string }) => x.text ?? '').join('').trim()
}

// Groq: OpenAI-compatible. Default model openai/gpt-oss-120b (reasoning kept low so replies come back fast).
async function groq(p: string): Promise<string> {
  const key = Deno.env.get('GROQ_API_KEY')
  if (!key) throw new Error('GROQ_API_KEY is not set')
  const model = Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature: 0.7,
      max_completion_tokens: 1024,
      ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
      messages: [{ role: 'user', content: p }],
    }),
    signal: AbortSignal.timeout(25_000),
  })
  const body = await res.json()
  if (!res.ok) throw new Error(body?.error?.message ?? `Groq HTTP ${res.status}`)
  return String(body?.choices?.[0]?.message?.content ?? '').trim()
}

async function openai(p: string): Promise<string> {
  const key = Deno.env.get('OPENAI_API_KEY')
  if (!key) throw new Error('OPENAI_API_KEY is not set')
  const model = Deno.env.get('OPENAI_MODEL') || 'gpt-4o-mini'
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, temperature: 0.7, max_tokens: 300, messages: [{ role: 'user', content: p }] }),
    signal: AbortSignal.timeout(25_000),
  })
  const body = await res.json()
  if (!res.ok) throw new Error(body?.error?.message ?? `OpenAI HTTP ${res.status}`)
  return String(body?.choices?.[0]?.message?.content ?? '').trim()
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)

  const admin = adminClient()
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in required' }, 401)

  const { reviewId } = (await req.json().catch(() => ({}))) as { reviewId?: string }
  if (!reviewId) return json({ error: 'reviewId is required' }, 400)

  const { data: review } = await admin
    .from('reviews')
    .select('business_id, author, rating, text, businesses(name, ai)')
    .eq('id', reviewId)
    .maybeSingle()
  if (!review) return json({ error: 'Review not found' }, 404)
  if (!(await isMember(admin, user.id, review.business_id))) return json({ error: 'Not allowed' }, 403)

  const b = review.businesses as unknown as { name: string; ai: { nickname?: string } }
  const businessName = b?.ai?.nickname || b?.name || 'our business'

  try {
    // Business page keywords first, then the latest audit's; a different pair for each reply
    const [profile, { data: audit }] = await Promise.all([
      loadProfile(admin, review.business_id),
      admin.from('business_audits').select('keywords').eq('business_id', review.business_id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    ])
    const keywords = rotate(pickKeywords(profile, audit?.keywords as string[] | null, 10), randomStart(), 2)
    const p = prompt(businessName, review.author, review.rating, review.text, keywords)
    const provider = (Deno.env.get('AI_PROVIDER') ?? 'gemini').toLowerCase()
    const text = provider === 'groq' ? await groq(p) : provider === 'openai' ? await openai(p) : await gemini(p)
    if (!text) throw new Error('Empty reply from AI')
    return json({ text })
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
    return json({ error: timedOut ? 'AI took too long to answer (25 s). Please try again.' : e instanceof Error ? e.message : 'AI request failed' }, 502)
  }
})
