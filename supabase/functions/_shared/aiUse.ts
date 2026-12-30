// supabase/functions/_shared/aiUse.ts
// Every AI call goes through here: it is counted per client and stopped when today's limit is used up (Master dashboard →
// AI usage; SQL: 20261229000002_ai_usage.sql). Until that SQL is run nothing is counted or stopped.
//   aiFetch  — one AI call: OpenAI first, Groq when OpenAI can't; returns the Response like fetch. Throws AiLimit when
//              our limit is used up, AiBusy while the AI companies said "later" (nobody asks before that time).
//   aiCall   — the same around any other AI company's call
//   aiOpen   — for automatic work: how long nothing can run, and which clients are full, before anything is picked
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/** Who the call is for. work: a short name shown in the Master dashboard. free: counted, never stopped (onboarding). */
export interface AiFor {
  admin: SupabaseClient
  businessId: string | null
  work: string
  free?: boolean
  /** Ask only this AI, never the other one (contacts-read: customers' numbers go to Groq only) */
  only?: 'openai' | 'groq'
}

export class AiBusy extends Error {
  daily: boolean
  constructor(
    public wait: number,
    daily: boolean,
  ) {
    super(daily ? `The AI's limit for today is used up. It opens again in about ${wait >= 5400 ? `${Math.round(wait / 3600)} hours` : `${Math.ceil(wait / 60)} minutes`}.` : `The AI's limit per minute is reached. Try again in ${wait} seconds.`)
    this.daily = daily
  }
}
/** Our own daily limit. scope 'client': only this client is full, others go on. */
export class AiLimit extends AiBusy {
  constructor(
    wait: number,
    public scope: 'client' | 'total',
  ) {
    super(wait, true)
    this.message = 'Today’s AI limit is used up. Ask your account manager for more, or it starts again tomorrow.'
  }
}

/** "Please try again in 1m7.5s" / "2h3m" / "850ms" → seconds */
export function tryAgainIn(msg: string): number | null {
  const m = msg.match(/try again in\s+((?:\d+(?:\.\d+)?(?:ms|h|m|s)\s*)+)/i)
  if (!m) return null
  let s = 0
  for (const [, n, u] of m[1].matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/gi)) s += Number(n) * ({ ms: 0.001, s: 1, m: 60, h: 3600 }[u.toLowerCase()] ?? 0)
  return s
}
export const isDaily = (msg: string) => /per day|\bTPD\b|\bRPD\b/i.test(msg)

/** Groq answered "too many": what to throw, so the work waits instead of going on without a text */
// deno-lint-ignore no-explicit-any
export function busyFrom(res: Response, body: any): AiBusy {
  const msg = String(body?.error?.message ?? '')
  if (String(body?.error?.code ?? body?.error?.type ?? '').includes('insufficient_quota')) return new AiBusy(1800, true)
  return new AiBusy(Math.ceil(tryAgainIn(msg) ?? (Number(res.headers.get('retry-after')) || 60)), isDaily(msg))
}

type Kind = 'photo' | 'text'
const LONG = 60 // seconds: a wait this long is kept for everyone

// deno-lint-ignore no-explicit-any
/** Counts one call around `run`. `tokens` reads [in, out] from the answer. */
export async function aiCall(w: AiFor, kind: Kind, model: string, run: () => Promise<Response>, tokens: (body: any) => [number, number]): Promise<Response> {
  const who = { p_business: w.businessId, p_kind: kind, p_work: w.work, p_model: model }
  const { data, error } = await w.admin.rpc('ai_take', { ...who, p_free: !!w.free })
  if (error) console.error('ai usage', error.message) // the SQL isn't there yet: goes on without counting
  else if (data && data.ok === false) throw data.why === 'paused' ? new AiBusy(Number(data.wait) || 60, Number(data.wait) > 180) : new AiLimit(Number(data.wait) || 3600, data.why)
  const done = async (status: 'ok' | 'refused' | 'failed', io: [number, number] = [0, 0], pause = 0) => {
    if (error || !data?.day) return
    await w.admin.rpc('ai_done', { ...who, p_day: data.day, p_status: status, p_in: Math.round(io[0]) || 0, p_out: Math.round(io[1]) || 0, p_pause: Math.ceil(pause) }).then(() => null, () => null)
  }
  let res: Response
  try {
    res = await run()
  } catch (e) {
    await done('failed')
    throw e
  }
  const body = await res.clone().json().catch(() => ({}))
  if (res.ok) {
    let io: [number, number] = [0, 0]
    try {
      io = tokens(body)
    } catch {
      /* no numbers in the answer */
    }
    await done('ok', io)
  } else if (res.status === 429) {
    const msg = String(body?.error?.message ?? '')
    if (String(body?.error?.code ?? body?.error?.type ?? '').includes('insufficient_quota')) {
      await done('refused', [0, 0], 1800) // no credit left: looked at again every half hour
      return res
    }
    const wait = (tryAgainIn(msg) ?? (Number(res.headers.get('retry-after')) || (isDaily(msg) ? 600 : 20))) + 1
    await done('refused', [0, 0], isDaily(msg) || wait >= LONG ? wait : 0)
  } else if (res.status === 401 || res.status === 403) await done('refused', [0, 0], 600) // a wrong key: not asked every minute
  else await done('failed')
  return res
}

/* ---------------- which AI: OpenAI first, Groq as the backup ---------------- */

interface Provider {
  name: 'openai' | 'groq'
  url: string
  key: string
  model: (kind: Kind, asked?: string) => string
}
/** Secrets: OPENAI_API_KEY (optional OPENAI_MODEL, default gpt-6-luna), GROQ_API_KEY (optional GROQ_MODEL,
 *  GROQ_VISION_MODEL). AI_FIRST=groq turns the order round. Without OPENAI_API_KEY only Groq is used. */
function providers(): Provider[] {
  const openai: Provider = { name: 'openai', url: 'https://api.openai.com/v1/chat/completions', key: Deno.env.get('OPENAI_API_KEY') ?? '', model: () => Deno.env.get('OPENAI_MODEL') || 'gpt-6-luna' }
  const groq: Provider = { name: 'groq', url: 'https://api.groq.com/openai/v1/chat/completions', key: Deno.env.get('GROQ_API_KEY') ?? '', model: (k, asked) => asked ?? (k === 'photo' ? Deno.env.get('GROQ_VISION_MODEL') || 'qwen/qwen3.8-27b' : Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b') }
  const list = (Deno.env.get('AI_FIRST') ?? '').toLowerCase() === 'groq' ? [groq, openai] : [openai, groq]
  return list.filter((p) => p.key)
}

type Payload = { model: string; [k: string]: unknown }
/** The same request the way OpenAI wants it: its own model, no hidden thinking (it is billed as text), nothing stored */
function forOpenAi(p: Payload, model: string): Payload {
  return { ...p, model, reasoning_effort: Deno.env.get('OPENAI_REASONING') || 'none', store: false, ...((Deno.env.get('OPENAI_REASONING') || 'none') !== 'none' ? { temperature: undefined } : {}) }
}

/** One chat call (payload as Groq wants it). A message with a picture counts as a photo. The first AI is asked; when it
 *  can't (no credit, its limit, down, too slow) the other one is. Returns the last answer, like fetch. */
export async function aiFetch(w: AiFor, payload: Payload, timeoutMs: number): Promise<Response> {
  const list = providers().filter((p) => !w.only || p.name === w.only)
  if (!list.length && w.only) throw new Error(`${w.only.toUpperCase()}_API_KEY is not set in Supabase secrets`)
  if (!list.length) throw new Error('OPENAI_API_KEY or GROQ_API_KEY is not set in Supabase secrets')
  const kind: Kind = JSON.stringify(payload.messages ?? '').includes('"image_url"') ? 'photo' : 'text'
  let first: AiBusy | null = null // how long the first AI is closed
  for (let n = 0; n < list.length; n++) {
    const p = list[n]
    const last = n === list.length - 1
    const body = p.name === 'openai' ? forOpenAi(payload, p.model(kind)) : { ...payload, model: p.model(kind, payload.model) }
    try {
      const res = await aiCall(
        w,
        kind,
        body.model,
        () =>
          fetch(p.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(n ? Math.min(timeoutMs, 45_000) : timeoutMs),
          }),
        (b) => [b?.usage?.prompt_tokens ?? 0, b?.usage?.completion_tokens ?? 0],
      )
      // 400, 413, 422: the request itself is wrong (e.g. a picture that can't be opened); the other AI wouldn't help
      if (res.ok || last) return res
      const said = await res.clone().json().catch(() => ({}))
      const setting = /unsupported_(parameter|value)|model_not_found/.test(String(said?.error?.code ?? '')) // the model in OPENAI_MODEL can't do this: the other AI can
      if ([400, 413, 422].includes(res.status) && !setting) return res
      if (res.status === 429) first = busyFrom(res, said)
      console.error('ai', p.name, res.status, 'using', list[n + 1].name)
    } catch (e) {
      if (e instanceof AiLimit) throw e // our own daily limit: for every AI
      if (last) {
        // Both are closed: until the earlier one opens
        if (e instanceof AiBusy && first && first.wait < e.wait) throw first
        throw e
      }
      if (e instanceof AiBusy) first = e
      else console.error('ai', p.name, String(e), 'using', list[n + 1].name)
    }
  }
  throw new Error('The AI did not answer')
}

/** wait > 0: no AI for anyone for that many seconds; full: clients with nothing left today. */
export async function aiOpen(admin: SupabaseClient, kind: Kind): Promise<{ wait: number; full: Set<string> }> {
  let out: { wait: number; full: Set<string> } | null = null
  for (const p of providers()) {
    const { data, error } = await admin.rpc('ai_open', { p_kind: kind, p_model: p.model(kind) })
    if (error || !data) return { wait: 0, full: new Set() }
    const one = { wait: Number(data.wait) || 0, full: new Set((data.full ?? []) as string[]) }
    if (!out || one.wait < out.wait) out = one
    if (!out.wait) break
  }
  return out ?? { wait: 0, full: new Set() }
}
export const photoModel = () => Deno.env.get('GROQ_VISION_MODEL') || 'qwen/qwen3.8-27b'
