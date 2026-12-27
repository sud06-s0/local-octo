// supabase/functions/_shared/groq.ts
// Groq text AI with its per-minute limit handled. (The plan's tokens per minute cover the prompt + max_completion_tokens.)
//  - limit reached: waits as long as Groq says when that fits before `until`, then goes on; otherwise throws AiBusy with
//    the seconds to wait, and the caller continues later (the app: src/lib/ai.ts asks again by itself)
//  - one request is bigger than the whole minute: asks again with a shorter answer that fits
// Keep single requests small (prompt + answer under ~7,500 tokens) and split big jobs into phases.
export class AiBusy extends Error {
  constructor(
    public wait: number,
    daily: boolean,
  ) {
    super(daily ? `Groq's limit for today is used up. It opens again in about ${wait >= 5400 ? `${Math.round(wait / 3600)} hours` : `${Math.ceil(wait / 60)} minutes`}.` : `The AI's limit per minute is reached. Try again in ${wait} seconds.`)
    this.daily = daily
  }
  daily: boolean
}
interface Opts {
  json?: boolean
  temperature?: number
  /** Time (ms) until which it may wait for the limit. Not set: no waiting. */
  until?: number
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** "Please try again in 1m7.5s" / "2h3m" / "850ms" → seconds */
export function tryAgainIn(msg: string): number | null {
  const m = msg.match(/try again in\s+((?:\d+(?:\.\d+)?(?:ms|h|m|s)\s*)+)/i)
  if (!m) return null
  let s = 0
  for (const [, n, u] of m[1].matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/gi)) s += Number(n) * ({ ms: 0.001, s: 1, m: 60, h: 3600 }[u.toLowerCase()] ?? 0)
  return s
}

export async function groqText(prompt: string, maxTokens: number, o: Opts = {}): Promise<string> {
  const key = Deno.env.get('GROQ_API_KEY')
  if (!key) throw new Error('GROQ_API_KEY is not set in Supabase secrets')
  const model = Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
  let max = maxTokens
  for (let n = 0; ; n++) {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: o.temperature ?? 0.6,
        max_completion_tokens: max,
        ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
        ...(o.json ? { response_format: { type: 'json_object' } } : {}),
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(90_000),
    })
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
    const daily = /per day|\bTPD\b|\bRPD\b/i.test(msg)
    const wait = Math.max(1, Math.ceil((tryAgainIn(msg) ?? (Number(res.headers.get('retry-after')) || 20)) + 1))
    if (!o.until || Date.now() + wait * 1000 > o.until) throw new AiBusy(wait, daily)
    await sleep(wait * 1000)
  }
}
/** The answer as an object. */
// deno-lint-ignore no-explicit-any
export async function groqJson(prompt: string, maxTokens: number, o: Opts = {}): Promise<any> {
  const raw = await groqText(prompt, maxTokens, { json: true, ...o })
  const s = raw.indexOf('{')
  const e = raw.lastIndexOf('}')
  if (s < 0 || e <= s) throw new Error('AI returned no content')
  return JSON.parse(raw.slice(s, e + 1))
}
/** For answers to the app: { wait } while the minute limit is reached (only when the app asked in phases). */
export const waitReply = (e: unknown, phases: unknown): { wait: number } | null => (phases && e instanceof AiBusy && !e.daily && e.wait <= 180 ? { wait: e.wait } : null)
