// supabase/functions/dispatch/index.ts
// Called every minute by cron-job.org with header `x-cron-secret: <CRON_SECRET>`.
// Sends due automatic first messages and follow-ups inside each business's 9 AM–7 PM window.
// (Sends from the Contacts menu go instantly through send-now.)

import { adminClient } from '../_shared/supabase.ts'
import { json, safeEqual } from '../_shared/http.ts'
import { recordCron } from '../_shared/cronLog.ts'
import { loadSendContext, sendContact, type DueRow } from '../_shared/sendContact.ts'

const PER_RUN = Number(Deno.env.get('DISPATCH_PER_RUN') ?? 100)
const PER_BUSINESS = Number(Deno.env.get('DISPATCH_PER_BUSINESS') ?? 20)
const CONCURRENCY = 5

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET') ?? ''
  const given = req.headers.get('x-cron-secret') ?? new URL(req.url).searchParams.get('secret') ?? ''
  if (!secret || !safeEqual(given, secret)) return json({ error: 'Unauthorized' }, 401)

  const admin = adminClient()
  try {
    // Recorded for Automation health (cron_runs)
    return json(await recordCron(admin, 'dispatch', () => run(admin)))
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})

async function run(admin: ReturnType<typeof adminClient>) {
  const { data, error } = await admin.rpc('claim_due_contacts', { p_limit: PER_RUN, p_per_business: PER_BUSINESS })
  if (error) throw new Error(error.message)

  const rows = (data ?? []) as DueRow[]
  const stats = { claimed: rows.length, sent: 0, failed: 0, finished: 0 }
  if (!rows.length) return { ok: true, ...stats, at: new Date().toISOString() }
  const ctx = await loadSendContext(admin, rows.map((r) => r.business_id))

  // One contact's error must not stop the others or leave it stuck: logged, retried in an hour
  const safeHandle = async (row: DueRow) => {
    console.log(`dispatch: ${row.contact_id} send_kind=${row.send_kind || 'auto'} sent=${row.requests_sent}`)
    try {
      const r = await sendContact(admin, row, ctx)
      stats[r.status]++
      if (r.error) console.log(`dispatch: ${row.contact_id} not sent: ${r.error}`)
    } catch (e) {
      console.error(`dispatch: ${row.contact_id} failed`, e)
      stats.failed++
      await admin.from('contacts').update({ next_send_at: new Date(Date.now() + 3_600_000).toISOString() }).eq('id', row.contact_id)
    }
  }
  for (let i = 0; i < rows.length; i += CONCURRENCY) {
    await Promise.all(rows.slice(i, i + CONCURRENCY).map(safeHandle))
  }

  return { ok: true, ...stats, at: new Date().toISOString() }
}
