// supabase/functions/send-now/index.ts
// Contacts menu → Send first message (photo) / Send first message / Send follow-up: sends right away (no queue, any
// time of day) and answers with what happened for each contact, so the app can show it at once.
//   POST { businessId, contactIds: string[], kind: 'initial' | 'second' | 'follow_up' }
//   or   { businessId, phones: string[], kind }  (Add Contact: the contact just saved, found by its number)
//   → { results: [{ contactId, name, status: 'sent' | 'failed', error? }] }

import { adminClient, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { loadSendContext, sendContact, type DueRow } from '../_shared/sendContact.ts'

const CONCURRENCY = 5

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  const admin = adminClient()
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in again' }, 401)

  const body = (await req.json().catch(() => ({}))) as { businessId?: string; contactIds?: string[]; phones?: string[]; kind?: string }
  const { businessId, kind } = body
  if (!businessId) return json({ error: 'businessId is required' }, 400)
  if (kind !== 'initial' && kind !== 'second' && kind !== 'follow_up') return json({ error: 'kind must be initial, second or follow_up' }, 400)
  if (!(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)
  let contactIds = Array.isArray(body.contactIds) ? body.contactIds.map(String) : []
  const fromForm = !contactIds.length
  // Added just now: find the contact by its number, stored the way the database saves it
  if (!contactIds.length && Array.isArray(body.phones) && body.phones.length) {
    const { data: biz } = await admin.from('businesses').select('country_code').eq('id', businessId).maybeSingle()
    for (const p of body.phones.slice(0, 50)) {
      const { data: norm } = await admin.rpc('normalize_phone', { p_phone: String(p), p_country: biz?.country_code ?? '91' })
      if (!norm) continue
      const { data: hit } = await admin.from('contacts').select('id').eq('business_id', businessId).eq('phone', String(norm)).maybeSingle()
      if (hit) contactIds.push(hit.id as string)
    }
  }
  if (!contactIds.length) return json({ error: 'Contact not found' }, 404)

  const [{ data: b, error: bErr }, { data: cs, error: cErr }] = await Promise.all([
    admin.from('businesses').select('id, name, review_link, short_code, messaging, scheduling').eq('id', businessId).maybeSingle(),
    admin.from('contacts').select('id, first_name, gender, status, email, phone, token, code, requests_sent, do_not_contact').eq('business_id', businessId).in('id', contactIds.slice(0, 200)),
  ])
  if (bErr || !b) return json({ error: bErr?.message ?? 'Business not found' }, 404)
  if (cErr) return json({ error: cErr.message }, 500)

  const ctx = await loadSendContext(admin, [businessId])
  const results: Array<{ contactId: string; name: string; status: string; error?: string }> = []
  const one = async (c: Record<string, unknown>) => {
    const name = String(c.first_name ?? '')
    // Saved without a name (import from a photo or CSV): messages start with the name, so none goes out
    if (!name.trim()) return void results.push({ contactId: String(c.id), name: String(c.phone || 'Contact'), status: 'failed', error: 'No name yet. Add the name first' })
    if (c.do_not_contact) return void results.push({ contactId: String(c.id), name, status: 'failed', error: 'On the Do Not Contact list' })
    const row: DueRow = {
      contact_id: String(c.id),
      business_id: businessId,
      first_name: name,
      gender: String(c.gender ?? ''),
      send_kind: kind,
      status: String(c.status ?? 'pending'),
      email: String(c.email ?? ''),
      phone: String(c.phone ?? ''),
      token: String(c.token ?? ''),
      code: (c.code as string | null) ?? null,
      short_code: (b.short_code as string | null) ?? null,
      requests_sent: Number(c.requests_sent ?? 0),
      business_name: String(b.name ?? ''),
      review_link: String(b.review_link ?? ''),
      messaging: (b.messaging ?? {}) as DueRow['messaging'],
      scheduling: (b.scheduling ?? {}) as DueRow['scheduling'],
    }
    try {
      // Found by number = just added with the Add Contact form → new-contacts template; picked in the Contacts menu → old-contacts
      const r = await sendContact(admin, row, ctx, { instant: true, newContact: fromForm })
      results.push({ contactId: row.contact_id, name, status: r.status === 'sent' ? 'sent' : 'failed', ...(r.error ? { error: r.error } : {}) })
    } catch (e) {
      console.error('send-now', row.contact_id, e)
      results.push({ contactId: row.contact_id, name, status: 'failed', error: e instanceof Error ? e.message : String(e) })
    }
  }
  const list = (cs ?? []) as Record<string, unknown>[]
  for (let i = 0; i < list.length; i += CONCURRENCY) await Promise.all(list.slice(i, i + CONCURRENCY).map(one))
  return json({ results })
})
