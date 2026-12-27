// src/lib/supabase.ts
import { createClient, FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'

const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ?? ''
const key = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined)?.trim() ?? ''

/** Live mode when both env vars are set; otherwise the app runs on sample data (demo mode). */
export const isLive = !!url && !!key

/** After something was saved (a table changed, or a function was called), so the steps page can look again */
const watched: typeof fetch = async (input, init) => {
  const res = await fetch(input, init)
  const method = (init?.method ?? 'GET').toUpperCase()
  const at = String(input instanceof Request ? input.url : input)
  if (res.ok && method !== 'GET' && method !== 'HEAD' && /\/(rest|functions)\/v1\//.test(at)) window.dispatchEvent(new CustomEvent('lo:work', { detail: { url: at, body: typeof init?.body === 'string' ? init.body.slice(0, 200) : '' } }))
  return res
}
export const supabase: SupabaseClient | null = isLive ? createClient(url, key, { global: { fetch: watched } }) : null

export function db(): SupabaseClient {
  if (!supabase) throw new Error('Supabase is not configured')
  return supabase
}

export const functionsBase = isLive ? `${url}/functions/v1` : ''

/** Calls an Edge Function and turns its JSON error into a readable message. */
export async function invokeFn<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await db().functions.invoke(name, { body })
  if (error) {
    if (error instanceof FunctionsHttpError) {
      const detail = await error.context.json().catch(() => null)
      throw new Error(detail?.error ?? error.message)
    }
    throw error
  }
  return data as T
}
