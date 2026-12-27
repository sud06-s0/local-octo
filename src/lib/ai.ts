// src/lib/ai.ts
// AI work in phases: Groq allows only so many tokens a minute. When the limit is reached the function answers { wait }
// and the same phase is asked again by itself after that many seconds. One AI request at a time, so they don't use up
// each other's minute.
import { invokeFn } from './supabase'

let chain: Promise<unknown> = Promise.resolve()

/** One phase. onWait(seconds left) is called every second while it waits, and with 0 when it goes on. */
export function askAi<T>(fn: string, body: Record<string, unknown>, onWait: (left: number) => void = () => {}): Promise<T> {
  const run = async () => {
    for (let n = 0; ; n++) {
      const r = await invokeFn<T & { wait?: number }>(fn, { ...body, phases: true })
      if (!r?.wait) return r as T
      if (n >= 12) throw new Error('The AI is busy right now. Try again in a few minutes.')
      for (let left = r.wait; left > 0; left--) {
        onWait(left)
        await new Promise((ok) => setTimeout(ok, 1000))
      }
      onWait(0)
    }
  }
  const p = chain.then(run, run)
  chain = p.catch(() => {})
  return p
}
