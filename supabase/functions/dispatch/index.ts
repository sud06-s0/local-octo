// supabase/functions/dispatch/index.ts
// Called every minute by cron-job.org with header `x-cron-secret: <CRON_SECRET>`.
// Sends due review requests and follow-ups inside each business's 9 AM–7 PM window.

import { adminClient, functionsUrl } from '../_shared/supabase.ts'
import { deliver, type Messaging } from '../_shared/send.ts'
import { json, safeEqual } from '../_shared/http.ts'
import { contactImageUrl } from '../_shared/reviewImage.ts'

const FOLLOW_UP_GAP_DAYS = Number(Deno.env.get('FOLLOW_UP_GAP_DAYS') ?? 3)
const PER_RUN = Number(Deno.env.get('DISPATCH_PER_RUN') ?? 100)
const PER_BUSINESS = Number(Deno.env.get('DISPATCH_PER_BUSINESS') ?? 20)
const CONCURRENCY = 5

interface DueRow {
  contact_id: string
  business_id: string
  first_name: string
  gender: string
  /** set by the Contacts menu: 'initial' | 'follow_up' — a manual send ('' = automatic) */
  send_kind: string
  status: string
  email: string
  phone: string
  token: string
  /** 4-character contact code + the business's 5–6 character short code → short link r?t=<short_code>-<code> */
  code: string | null
  short_code: string | null
  requests_sent: number
  business_name: string
  review_link: string
  messaging: Messaging
  scheduling: { followUps?: number; followUpGapHours?: number }
}

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET') ?? ''
  const given = req.headers.get('x-cron-secret') ?? new URL(req.url).searchParams.get('secret') ?? ''
  if (!secret || !safeEqual(given, secret)) return json({ error: 'Unauthorized' }, 401)

  const admin = adminClient()
  const { data, error } = await admin.rpc('claim_due_contacts', { p_limit: PER_RUN, p_per_business: PER_BUSINESS })
  if (error) return json({ error: error.message }, 500)

  const rows = (data ?? []) as DueRow[]
  const linkBase = Deno.env.get('LINK_BASE_URL') || `${functionsUrl()}/r`
  // Name links (give-review.com/<review_slug>/<contact code>) when LINK_BASE_URL is on our own review domain
  const nameBase = Deno.env.get('LINK_BASE_URL') ? linkBase.replace(/\/r\/?$/, '') : ''
  const slugs = new Map<string, string>()
  if (nameBase && rows.length) {
    const { data: bs } = await admin.from('businesses').select('id, review_slug').in('id', [...new Set(rows.map((r) => r.business_id))])
    for (const b of bs ?? []) if (b.review_slug) slugs.set(b.id, b.review_slug)
  }
  // Photo follow-ups: the approved photo template the agency chose for every business's follow-ups (Messaging →
  // Template library → Use for follow-ups). Not set (or the column isn't there yet) = text follow-ups as before.
  let followUpPhotoId: string | null = null
  if (rows.length) {
    const { data: fp, error: fpErr } = await admin.from('whatsapp_templates').select('id').eq('followup_photo', true).eq('status', 'approved').limit(1).maybeSingle()
    if (!fpErr && fp) followUpPhotoId = fp.id
  }
  // Old contacts' photo template for every business (Template library → Use for old contacts)
  let resendPhotoId: string | null = null
  if (rows.length) {
    const { data: rp, error: rpErr } = await admin.from('whatsapp_templates').select('id').eq('resend_photo', true).eq('status', 'approved').limit(1).maybeSingle()
    if (!rpErr && rp) resendPhotoId = rp.id
  }
  const stats = { claimed: rows.length, sent: 0, failed: 0, finished: 0 }

  const handle = async (row: DueRow) => {
    const maxFollowUps = row.messaging?.followUpsEnabled === false ? 0 : Number(row.scheduling?.followUps ?? 2)
    // Manual send from the Contacts menu: exactly the message that was picked, even past the follow-up limit
    const manual = row.send_kind === 'initial' || row.send_kind === 'follow_up' || row.send_kind === 'second'
    // Manual "Send first message (photo)" from Contacts: the first message, with the photo
    const second = row.send_kind === 'second'
    const kind = second ? 'initial' : manual ? (row.send_kind as 'initial' | 'follow_up') : row.requests_sent === 0 ? 'initial' : 'follow_up'

    // Nothing left to send (follow-ups turned down since it was scheduled)
    if (!manual && kind === 'follow_up' && row.requests_sent > maxFollowUps) {
      await admin.from('contacts').update({ next_send_at: null }).eq('id', row.contact_id)
      stats.finished++
      return
    }

    // 1st follow-up = after 1 message sent, 2nd (and later) = the 2nd follow-up's photo
    const followUpNo: 1 | 2 = row.requests_sent <= 1 ? 1 : 2
    const photoFollowUp = kind === 'follow_up' && !second && !!followUpPhotoId
    // Old contacts (already sent before): their own photo template and photo
    const resendId = resendPhotoId ?? (row.messaging?.waResendTemplateId ? String(row.messaging.waResendTemplateId) : null)
    const resend = second && row.requests_sent > 0 && !!resendId
    const result = await deliver({
      admin,
      businessId: row.business_id,
      contactId: row.contact_id,
      kind,
      firstName: row.first_name,
      gender: row.gender,
      email: row.email,
      phone: row.phone,
      businessName: row.business_name,
      messaging: row.messaging ?? {},
      // Short link when the business has set its short code (r?t=sirmv-ab12), else the long token link
      link: slugs.get(row.business_id) && row.code ? `${nameBase}/${slugs.get(row.business_id)}/${row.code}` : row.short_code && row.code ? `${linkBase}?t=${row.short_code}-${row.code}` : `${linkBase}?t=${row.token}`,
      // SMS: the DLT template's fixed link format
      smsLink: row.short_code && row.code ? `${linkBase}?t=${row.short_code}-${row.code}` : `${linkBase}?t=${row.token}`,
      // Old contacts (already sent before) get the old-contacts photo template; a contact's very first send gets the
      // new-contacts one
      templateId: resend
        ? resendId!
        : photoFollowUp
          ? followUpPhotoId!
          : undefined,
      // Order when Personalized Image is on: 1st send = the photo message (photo with the customer's name + text),
      // then follow-ups (2nd, 3rd…). Off: 1st send = the text message, then follow-ups.
      // Manual "photo message" from Contacts always sends the photo — with the old-contacts template when one is set
      // (Messaging → Template library → Use for old contacts), since these contacts were added earlier.
      imageUrl: resend
        ? contactImageUrl(row.token, row.messaging?.resendImage || row.messaging?.imageDataUrl, row.messaging?.useTitle === false ? '' : row.gender, 'r')
        : second || (!manual && kind === 'initial' && row.messaging?.personalizedImage)
        ? contactImageUrl(row.token, row.messaging?.imageDataUrl, row.messaging?.useTitle === false ? '' : row.gender)
        : photoFollowUp
          // Follow-ups: that follow-up's own photo with the customer's name (first-message photo if none uploaded)
          ? contactImageUrl(
              row.token,
              (followUpNo === 1 ? row.messaging?.followUpImage1 : row.messaging?.followUpImage2) || row.messaging?.imageDataUrl,
              row.messaging?.useTitle === false ? '' : row.gender,
              followUpNo,
            )
          : undefined,
    })

    const now = new Date()
    if (result.ok) {
      // A first message sent again (Contacts menu) starts a new round: the count restarts at 1, so the follow-ups
      // (1st, then 2nd follow-up photo) come after it again as per the settings
      const sent = manual && kind === 'initial' ? 1 : row.requests_sent + 1
      // Clicked / Left review contacts (only reachable by a manual send) keep their status and get no automatic follow-ups
      const open = row.status === 'pending' || row.status === 'sent'
      // Gap set on Contacts → Schedule Requests (hours); default FOLLOW_UP_GAP_DAYS days
      const gapHours = Number(row.scheduling?.followUpGapHours) > 0 ? Number(row.scheduling.followUpGapHours) : FOLLOW_UP_GAP_DAYS * 24
      const next = open && sent <= maxFollowUps ? new Date(now.getTime() + gapHours * 3_600_000).toISOString() : null
      await admin
        .from('contacts')
        .update({ requests_sent: sent, last_sent_at: now.toISOString(), next_send_at: next, send_kind: '', ...(open ? { status: 'sent' } : {}) })
        .eq('id', row.contact_id)
      stats.sent++
    } else {
      // No channel configured: stop. Monthly limit reached: try again in a day (picked again once a channel has room).
      // Provider error: retry in 1 hour, max 3 failed attempts per day.
      let next: string | null = null
      if (result.limitReached) {
        next = new Date(now.getTime() + 86_400_000).toISOString()
      } else if (!result.noChannel) {
        const since = new Date(now.getTime() - 86_400_000).toISOString()
        const { count } = await admin
          .from('messages')
          .select('id', { count: 'exact', head: true })
          .eq('contact_id', row.contact_id)
          .eq('status', 'failed')
          .gte('created_at', since)
        if ((count ?? 0) < 3) next = new Date(now.getTime() + 3_600_000).toISOString()
      }
      // a manual send keeps its choice while it is being retried
      await admin.from('contacts').update({ next_send_at: next, ...(next ? {} : { send_kind: '' }) }).eq('id', row.contact_id)
      stats.failed++
    }
  }

  // One contact's error must not stop the others or leave it stuck: logged, retried in an hour
  const safeHandle = async (row: DueRow) => {
    console.log(`dispatch: ${row.contact_id} send_kind=${row.send_kind || 'auto'} sent=${row.requests_sent}`)
    try {
      await handle(row)
    } catch (e) {
      console.error(`dispatch: ${row.contact_id} failed`, e)
      stats.failed++
      await admin.from('contacts').update({ next_send_at: new Date(Date.now() + 3_600_000).toISOString() }).eq('id', row.contact_id)
    }
  }
  for (let i = 0; i < rows.length; i += CONCURRENCY) {
    await Promise.all(rows.slice(i, i + CONCURRENCY).map(safeHandle))
  }

  return json({ ok: true, ...stats, at: new Date().toISOString() })
})
