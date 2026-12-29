// supabase/functions/_shared/aiUse.ts
// Every AI call goes through here: it is counted per client and stopped when today's limit is used up (Master dashboard →
// AI usage; SQL: 20261229000002_ai_usage.sql). Until that SQL is run nothing is counted or stopped.
//   aiFetch  — one Groq call; returns the Response like fetch. Throws AiLimit when the limit is used up, AiBusy while
//              Groq itself said "later" (nobody asks it again before that time).
//   aiCall   — the same around any other AI company's call
//   aiOpen   — for automatic work: how long nothing can run, and which clients are full, before anything is picked
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/** Who the call is for. work: a short name shown in the Master dashboard. free: counted, never stopped (onboarding). */
export interface AiFor {
  admin: SupabaseClient
  businessId: string | null
  work: string
  free?: boolean
}

export class AiBusy extends Error {
  daily: boolean
  constructor(
    public wait: number,
    daily: boolean,
  ) {
    super(daily ? `Groq's limit for today is used up. It opens again in about ${wait >= 5400 ? `${Math.round(wait / 3600)} hours` : `${Math.ceil(wait / 60)} minutes`}.` : `The AI's limit per minute is reached. Try again in ${wait} seconds.`)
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
    const wait = (tryAgainIn(msg) ?? (Number(res.headers.get('retry-after')) || (isDaily(msg) ? 600 : 20))) + 1
    await done('refused', [0, 0], isDaily(msg) || wait >= LONG ? wait : 0)
  } else await done('failed')
  return res
}

/** One Groq chat call (payload as Groq wants it, with its model). A message with a picture counts as a photo. */
export function aiFetch(w: AiFor, payload: { model: string; [k: string]: unknown }, timeoutMs: number): Promise<Response> {
  const key = Deno.env.get('GROQ_API_KEY')
  if (!key) throw new Error('GROQ_API_KEY is not set in Supabase secrets')
  const photo = JSON.stringify(payload.messages ?? '').includes('"image_url"')
  return aiCall(
    w,
    photo ? 'photo' : 'text',
    payload.model,
    () =>
      fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      }),
    (b) => [b?.usage?.prompt_tokens ?? 0, b?.usage?.completion_tokens ?? 0],
  )
}

/** wait > 0: no AI for anyone for that many seconds; full: clients with nothing left today. */
export async function aiOpen(admin: SupabaseClient, kind: Kind, model: string): Promise<{ wait: number; full: Set<string> }> {
  const { data, error } = await admin.rpc('ai_open', { p_kind: kind, p_model: model })
  if (error || !data) return { wait: 0, full: new Set() }
  return { wait: Number(data.wait) || 0, full: new Set((data.full ?? []) as string[]) }
}
export const textModel = () => Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
export const photoModel = () => Deno.env.get('GROQ_VISION_MODEL') || 'qwen/qwen3.8-27b'
