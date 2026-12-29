// supabase/functions/_shared/groq.ts
// Groq text AI with its per-minute limit handled. (The plan's tokens per minute cover the prompt + max_completion_tokens.)
//  - limit reached: waits as long as Groq says when that fits before `until`, then goes on; otherwise throws AiBusy with
//    the seconds to wait, and the caller continues later (the app: src/lib/ai.ts asks again by itself)
//  - one request is bigger than the whole minute: asks again with a shorter answer that fits
// Keep single requests small (prompt + answer under ~7,500 tokens) and split big jobs into phases.
import { AiBusy, aiFetch, type AiFor, isDaily, tryAgainIn } from './aiUse.ts'
export { AiBusy, AiLimit, type AiFor, tryAgainIn } from './aiUse.ts'

interface Opts {
  json?: boolean
  temperature?: number
  /** Time (ms) until which it may wait for the limit. Not set: no waiting. */
  until?: number
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
export async function groqText(w: AiFor, prompt: string, maxTokens: number, o: Opts = {}): Promise<string> {
  const model = Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
  let max = maxTokens
  for (let n = 0; ; n++) {
    const res = await aiFetch(w, {
        model,
        temperature: o.temperature ?? 0.6,
        max_completion_tokens: max,
        ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
        ...(o.json ? { response_format: { type: 'json_object' } } : {}),
        messages: [{ role: 'user', content: prompt }],
      }, 90_000)
    // deno-lint-ignore no-explicit-any
    const body = (await res.json().catch(() => ({}))) as any
    if (res.ok) {
      const c = body?.choices?.[0]
      if (c?.finish_reason === 'length') throw new Error('The AI ran out of room for its answer. Try again.')
      return String(c?.message?.content ?? '').trim()
    }
    const msg = String(body?.error?.message ?? `Groq HTTP ${res.status}`)
    if (n >= 6) throw new Error(`AI: ${msg}`)
    // Bigger than the whole minute: "Limit 8000, Requested 9500"
    const size = msg.match(/limit\s+(\d+)[^]*?requested\s+(\d+)/i)
    if (size && Number(size[2]) > Number(size[1])) {
      const fits = max - (Number(size[2]) - Number(size[1])) - 50
      if (fits < 1000) throw new Error('This text is too long for the AI plan’s limit per minute.')
      max = fits
      continue
    }
    // Its answer wasn't valid JSON: once more
    if (res.status === 400 && /json/i.test(msg) && n < 2) continue
    if (res.status !== 429) throw new Error(`AI: ${msg}`)
    const daily = isDaily(msg)
    const wait = Math.max(1, Math.ceil((tryAgainIn(msg) ?? (Number(res.headers.get('retry-after')) || 20)) + 1))
    if (!o.until || Date.now() + wait * 1000 > o.until) throw new AiBusy(wait, daily)
    await sleep(wait * 1000)
  }
}
/** The answer as an object. */
// deno-lint-ignore no-explicit-any
export async function groqJson(w: AiFor, prompt: string, maxTokens: number, o: Opts = {}): Promise<any> {
  const raw = await groqText(w, prompt, maxTokens, { json: true, ...o })
  const s = raw.indexOf('{')
  const e = raw.lastIndexOf('}')
  if (s < 0 || e <= s) throw new Error('AI returned no content')
  return JSON.parse(raw.slice(s, e + 1))
}
/** For answers to the app: { wait } while the minute limit is reached (only when the app asked in phases). */
export const waitReply = (e: unknown, phases: unknown): { wait: number } | null => (phases && e instanceof AiBusy && !e.daily && e.wait <= 180 ? { wait: e.wait } : null)
