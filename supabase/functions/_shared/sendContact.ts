// supabase/functions/_shared/sendContact.ts
// Sending one contact's message: used by the every-minute dispatch (automatic first messages and follow-ups) and by
// send-now (Contacts menu: sends instantly). Picks the template and photo, sends, and updates the contact.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { functionsUrl } from './supabase.ts'
import { deliver, type Messaging } from './send.ts'
import { contactImageUrl } from './reviewImage.ts'

const FOLLOW_UP_GAP_DAYS = Number(Deno.env.get('FOLLOW_UP_GAP_DAYS') ?? 3)

export interface DueRow {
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

export interface SendContext {
  linkBase: string
  nameBase: string
  slugs: Map<string, string>
  followUpPhotoId: string | null
  resendPhotoId: string | null
}

export interface SendOutcome {
  status: 'sent' | 'failed' | 'finished'
  error?: string
}

/** Links and the agency's chosen photo templates (follow-ups, old contacts), loaded once per run. */
export async function loadSendContext(admin: SupabaseClient, businessIds: string[]): Promise<SendContext> {
  const linkBase = Deno.env.get('LINK_BASE_URL') || `${functionsUrl()}/r`
  // Name links (give-review.com/<review_slug>/<contact code>) when LINK_BASE_URL is on our own review domain
  const nameBase = Deno.env.get('LINK_BASE_URL') ? linkBase.replace(/\/r\/?$/, '') : ''
  const slugs = new Map<string, string>()
  if (nameBase && businessIds.length) {
    const { data: bs } = await admin.from('businesses').select('id, review_slug').in('id', [...new Set(businessIds)])
    for (const b of bs ?? []) if (b.review_slug) slugs.set(b.id, b.review_slug)
  }
  // Photo follow-ups (Template library → Use for follow-ups) and old contacts (→ Use for old contacts), all businesses
  const pick = async (col: string) => {
    const { data, error } = await admin.from('whatsapp_templates').select('id').eq(col, true).eq('status', 'approved').limit(1).maybeSingle()
    return !error && data ? (data.id as string) : null
  }
  const [followUpPhotoId, resendPhotoId] = await Promise.all([pick('followup_photo'), pick('resend_photo')])
  return { linkBase, nameBase, slugs, followUpPhotoId, resendPhotoId }
}

export async function sendContact(admin: SupabaseClient, row: DueRow, ctx: SendContext, opts: { instant?: boolean; newContact?: boolean } = {}): Promise<SendOutcome> {
  const { linkBase, nameBase, slugs, followUpPhotoId, resendPhotoId } = ctx
    const maxFollowUps = row.messaging?.followUpsEnabled === false ? 0 : Number(row.scheduling?.followUps ?? 2)
    // Manual send from the Contacts menu: exactly the message that was picked, even past the follow-up limit
    const manual = row.send_kind === 'initial' || row.send_kind === 'follow_up' || row.send_kind === 'second'
    // Manual "Send first message (photo)" from Contacts: the first message, with the photo
    const second = row.send_kind === 'second'
    const kind = second ? 'initial' : manual ? (row.send_kind as 'initial' | 'follow_up') : row.requests_sent === 0 ? 'initial' : 'follow_up'

    // Follow-ups sent in this round (since the last first message). Requests keeps counting every message.
    const { data: fsRow, error: fsErr } = await admin.from('contacts').select('followups_sent').eq('id', row.contact_id).maybeSingle()
    const followUpsSent = !fsErr && fsRow ? Number(fsRow.followups_sent ?? 0) : Math.max(row.requests_sent - 1, 0)
    const hasRoundColumn = !fsErr

    // Nothing left to send (follow-ups turned down since it was scheduled)
    if (!manual && kind === 'follow_up' && followUpsSent >= maxFollowUps) {
      await admin.from('contacts').update({ next_send_at: null }).eq('id', row.contact_id)
      return { status: 'finished' }
    }

    // 1st follow-up of the round → 1st follow-up photo; 2nd and later → the 2nd follow-up's photo
    const followUpNo: 1 | 2 = followUpsSent < 1 ? 1 : 2
    const photoFollowUp = kind === 'follow_up' && !second && !!followUpPhotoId
    // Old contacts (already sent before): their own photo template and photo
    const resendId = resendPhotoId ?? (row.messaging?.waResendTemplateId ? String(row.messaging.waResendTemplateId) : null)
    // New-contacts template only when the contact is being added (Add Contact form, or an added contact's automatic
    // first message); every first message sent from the Contacts menu uses the old-contacts template
    const resend = second && !opts.newContact && !!resendId
    if (second && !opts.newContact && !resendId) {
      const error = 'No old-contacts template set (Messaging → Template library → Use for old contacts)'
      if (opts.instant) return { status: 'failed', error }
      await admin.from('contacts').update({ next_send_at: null, send_kind: '' }).eq('id', row.contact_id)
      return { status: 'failed', error }
    }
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
      // Requests counts every message sent. A first message (also sent again from the Contacts menu) starts a new
      // round: its follow-ups (1st, then 2nd follow-up photo) come after it again as per the settings
      const sent = row.requests_sent + 1
      const roundFollowUps = kind === 'initial' ? 0 : followUpsSent + 1
      // Clicked / Left review contacts (only reachable by a manual send) keep their status and get no automatic follow-ups
      const open = row.status === 'pending' || row.status === 'sent'
      // Gap set on Contacts → Schedule Requests (hours); default FOLLOW_UP_GAP_DAYS days
      const gapHours = Number(row.scheduling?.followUpGapHours) > 0 ? Number(row.scheduling.followUpGapHours) : FOLLOW_UP_GAP_DAYS * 24
      const next = open && roundFollowUps < maxFollowUps ? new Date(now.getTime() + gapHours * 3_600_000).toISOString() : null
      await admin
        .from('contacts')
        .update({
          requests_sent: sent,
          ...(hasRoundColumn ? { followups_sent: roundFollowUps } : {}),
          last_sent_at: now.toISOString(),
          next_send_at: next,
          send_kind: '',
          ...(open ? { status: 'sent' } : {}),
        })
        .eq('id', row.contact_id)
      return { status: 'sent' }
    } else {
      // Instant send (Contacts menu): nothing changes on the contact; the error is shown right away
      if (opts.instant) return { status: 'failed', error: result.error ?? 'Not sent' }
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
      return { status: 'failed', error: result.error }
    }
}

