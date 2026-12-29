// supabase/functions/_shared/replyAi.ts
// AI reply to a Google review, used by ai-reply (Reviews page) and optimize (Profile optimization page).
// Provider: AI_PROVIDER=gemini (default) with GEMINI_API_KEY, AI_PROVIDER=groq with GROQ_API_KEY,
// or AI_PROVIDER=openai with OPENAI_API_KEY. Every AI call gives up after 25 seconds.
import { aiCall, aiFetch, type AiFor } from './aiUse.ts'
import { loadMap, matchRow, recordUses } from './contentMap.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { loadProfile, pickKeywords, randomStart, rotate, trainingLines } from './profile.ts'
import { extraRules, loadLogic, pickStyle, type Style } from './logic.ts'

/** keywords: this reply's 1–2 search phrases from the business's keywords */
function prompt(business: string, author: string, rating: number, text: string, keywords: string[], extra = '', mapLine = '', style?: Style): string {
  return [
    `You write replies to Google reviews for a local business called "${business}".`,
    `Write a reply to this ${rating}-star review by ${author}.`,
    text ? `Review text: """${text.slice(0, 2000)}"""` : 'The review has a rating but no text.',
    style
      ? `Rules: use the reviewer's first name once, mention the business name once. STYLE — ${style.name}: ${style.text} (Stay professional, as the business.)`
      : 'Rules: 2-3 sentences, warm and professional, use the reviewer\'s first name once, mention the business name once.',
    rating <= 3
      ? 'Apologise sincerely, do not argue or admit legal fault, and invite them to contact the business directly to make it right.'
      : 'Thank them specifically for what they mentioned.',
    keywords.length
      ? rating <= 3
        ? `Work in this search phrase once, word for word, naturally and without sounding like an advert: "${keywords[0]}".`
        : `Work in ${keywords.length > 1 ? '1 or 2 of these search phrases' : 'this search phrase'} word for word, naturally: ${keywords.map((k) => `"${k}"`).join(', ')}.`
      : '',
    mapLine,
    'Do not use hashtags, emojis, placeholders or quotation marks. Do not ask for another review. Reply with the text only.',
    extra,
  ]
    .filter(Boolean)
    .join('\n')
}

async function gemini(w: AiFor, p: string): Promise<string> {
  const key = Deno.env.get('GEMINI_API_KEY')
  if (!key) throw new Error('GEMINI_API_KEY is not set')
  const model = Deno.env.get('GEMINI_MODEL') || 'gemini-2.5-flash'
  const res = await aiCall(w, 'text', model, () => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ parts: [{ text: p }] }], generationConfig: { temperature: 0.7, maxOutputTokens: 300 } }),
    signal: AbortSignal.timeout(25_000),
  }), (b) => [b?.usageMetadata?.promptTokenCount ?? 0, b?.usageMetadata?.candidatesTokenCount ?? 0])
  const body = await res.json()
  if (!res.ok) throw new Error(body?.error?.message ?? `Gemini HTTP ${res.status}`)
  return (body?.candidates?.[0]?.content?.parts ?? []).map((x: { text?: string }) => x.text ?? '').join('').trim()
}

// Groq: OpenAI-compatible. Default model openai/gpt-oss-120b (reasoning kept low so replies come back fast).
async function groq(w: AiFor, p: string): Promise<string> {
  const model = Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
  const res = await aiFetch(w, {
      model,
      temperature: 0.7,
      max_completion_tokens: 1024,
      ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
      messages: [{ role: 'user', content: p }],
    }, 25_000)
  const body = await res.json()
  if (!res.ok) throw new Error(body?.error?.message ?? `Groq HTTP ${res.status}`)
  return String(body?.choices?.[0]?.message?.content ?? '').trim()
}

async function openai(w: AiFor, p: string): Promise<string> {
  const key = Deno.env.get('OPENAI_API_KEY')
  if (!key) throw new Error('OPENAI_API_KEY is not set')
  const model = Deno.env.get('OPENAI_MODEL') || 'gpt-4o-mini'
  const res = await aiCall(w, 'text', model, () => fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, temperature: 0.7, max_tokens: 300, messages: [{ role: 'user', content: p }] }),
    signal: AbortSignal.timeout(25_000),
  }), (b) => [b?.usage?.prompt_tokens ?? 0, b?.usage?.completion_tokens ?? 0])
  const body = await res.json()
  if (!res.ok) throw new Error(body?.error?.message ?? `OpenAI HTTP ${res.status}`)
  return String(body?.choices?.[0]?.message?.content ?? '').trim()
}


/** Reply text for one review row (id, business_id, author, rating, text). Uses 1–2 of the business's keywords. */
export async function draftReply(admin: SupabaseClient, review: { id?: string; business_id: string; author: string; rating: number; text: string }): Promise<string> {
  return (await draftReplyStyled(admin, review)).text
}

/** Same, in one of the 10 styles (Rules → Review & reply styles): the one asked for, else a different one from
 *  the last reply for this business. Returns the text and the style used. */
export async function draftReplyStyled(admin: SupabaseClient, review: { id?: string; business_id: string; author: string; rating: number; text: string }, styleId?: string | null): Promise<{ text: string; style: string }> {
  const { data: b } = await admin.from('businesses').select('name, ai, last_reply_style').eq('id', review.business_id).maybeSingle()
  const businessName = (b?.ai as { nickname?: string } | null)?.nickname || b?.name || 'our business'
  // Business page keywords first, then the latest audit's; a different pair for each reply
  const [profile, { data: audit }, logic] = await Promise.all([
    loadProfile(admin, review.business_id),
    admin.from('business_audits').select('keywords').eq('business_id', review.business_id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    loadLogic(admin, review.business_id),
  ])
  let keywords = rotate(pickKeywords(profile, audit?.keywords as string[] | null, 10), randomStart(), 2)
  // Content Map: the row whose service the review talks about → echo that service (area only if natural), no
  // search-phrase stuffing. A map but no matching row → a plain thank-you. No map → the keywords as before.
  const map = await loadMap(admin, review.business_id).catch(() => null)
  const row = map ? matchRow(map, review.text) : null
  let mapLine = ''
  if (map) {
    keywords = []
    if (row) {
      const area = (row.target_areas ?? [])[0] ?? ''
      mapLine = `The review is about the business's ${row.gbp_service || row.keyword}. Echo in your own words what they said about it${area ? `; mention ${area} only if it reads naturally` : ''}. Invite them back.`
    } else mapLine = 'Keep it a simple, genuine thank-you (or apology) about what they said.'
  }
  // Rules & Logic → Review replies (agency's extra rules) and Content Map rules when the reply is tied to a row
  const rules = extraRules(logic.replies.instructions, row ? logic.contentMap.instructions : '')
  const style = pickStyle(logic, [(b as { last_reply_style?: string } | null)?.last_reply_style], styleId)
  const p = prompt(businessName, review.author, review.rating, review.text, keywords, trainingLines(profile, ['review_replies']) + rules, mapLine, style)
  const w: AiFor = { admin, businessId: review.business_id, work: 'Review replies' }
  const provider = (Deno.env.get('AI_PROVIDER') ?? 'gemini').toLowerCase()
  const text = provider === 'groq' ? await groq(w, p) : provider === 'openai' ? await openai(w, p) : await gemini(w, p)
  if (!text) throw new Error('Empty reply from AI')
  await admin.from('businesses').update({ last_reply_style: style.id }).eq('id', review.business_id).then(() => null, () => null)
  if (row)
    await recordUses(admin, review.business_id, 'reply', [{ row, keyword: row.keyword, service: row.gbp_service || row.keyword, area: '', angle: 'review reply', fact: null, proof: null, question: null, cta: null, photoIds: [], rules: '', overlap: 0.6 }], [review.id ?? null]).catch(() => null)
  return { text, style: style.id }
}
