// supabase/functions/_shared/cronLog.ts
// Records each scheduled run in public.cron_runs (start, finish, ok/failed, a short result) for the agency
// "Automation health" page. Recording never breaks a job: if the table is missing or a write fails, the job still runs.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

// deno-lint-ignore no-explicit-any
type Any = any

/** Runs `work` and records it as one run of `job`. Returns what `work` returns; rethrows its error. */
export async function recordCron<T>(admin: SupabaseClient, job: string, work: () => Promise<T>): Promise<T> {
  let id: string | null = null
  try {
    const { data } = await admin.from('cron_runs').insert({ job }).select('id').single()
    id = (data as Any)?.id ?? null
  } catch {
    id = null
  }
  const finish = async (patch: Record<string, unknown>) => {
    if (!id) return
    try {
      await admin.from('cron_runs').update({ finished_at: new Date().toISOString(), ...patch }).eq('id', id)
      // Keep a week (once an hour is enough)
      if (new Date().getUTCMinutes() === 7) await admin.from('cron_runs').delete().lt('started_at', new Date(Date.now() - 7 * 86_400_000).toISOString())
    } catch {
      /* recording is best-effort */
    }
  }
  try {
    const result = await work()
    await finish({ ok: true, result: small(result) })
    return result
  } catch (e) {
    await finish({ ok: false, error: (e instanceof Error ? e.message : String(e)).slice(0, 500) })
    throw e
  }
}

/** The result as stored: plain numbers/strings only, at most ~2 KB. */
function small(v: unknown): Any {
  if (v == null || typeof v !== 'object') return { value: v ?? null }
  try {
    const s = JSON.stringify(v)
    return s.length <= 2000 ? JSON.parse(s) : { note: 'result too long to keep', size: s.length }
  } catch {
    return {}
  }
}
