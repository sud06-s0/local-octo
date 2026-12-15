// supabase/functions/whatsapp-webhook/index.ts
// Meta webhook for the WhatsApp number:
//  - GET  verification (hub.verify_token = WHATSAPP_VERIFY_TOKEN)
//  - POST delivery statuses -> messages.status, and STOP replies -> Do Not Contact
//  - POST quick-reply button taps on custom templates -> saved on the contact, and the button's action:
//         review   -> replies with the contact's review link
//         feedback -> replies with the private feedback link and stops further review messages
//         second   -> sends the second (photo) message now
//         template -> sends the chosen approved template (e.g. a marketing message)
//         none     -> only saves the answer

import { adminClient } from '../_shared/supabase.ts'
import { safeEqual } from '../_shared/http.ts'
import { deliver, loadChannels, type Messaging } from '../_shared/send.ts'
import { contactImageUrl, testImageUrl } from '../_shared/reviewImage.ts'
import { functionsUrl } from '../_shared/supabase.ts'

const STOP_WORDS = /^\s*(stop|unsubscribe|cancel|opt\s?out|end|quit)\s*$/i
const STATUS_MAP: Record<string, string> = { sent: 'sent', delivered: 'delivered', read: 'read', failed: 'failed' }
const TEMPLATE_MAP: Record<string, string> = { APPROVED: 'approved', REJECTED: 'rejected', PAUSED: 'paused', DISABLED: 'disabled', PENDING: 'pending' }

async function validSignature(raw: string, header: string | null): Promise<boolean> {
  const secret = Deno.env.get('WHATSAPP_APP_SECRET')
  if (!secret) return true // signature check is skipped until the app secret is set
  if (!header?.startsWith('sha256=')) return false
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw))
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return safeEqual(hex, header.slice(7))
}

interface WaValue {
  // message_template_status_update
  event?: string
  message_template_id?: number | string
  message_template_name?: string
  reason?: string
  metadata?: { phone_number_id?: string }
  statuses?: Array<{ id: string; status: string; errors?: Array<{ title?: string; message?: string }> }>
  messages?: Array<{ from: string; type: string; text?: { body?: string }; button?: { text?: string; payload?: string } }>
  contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>
}

/** Customer tapped a quick-reply button: payload "lo|<businessId>|<contactId or ->|<action>". */
async function handleButton(admin: ReturnType<typeof adminClient>, from: string, payload: string, label: string, profileName = '') {
  const [, businessId, contactId, rawAction] = payload.split('|')
  if (!/^[0-9a-f-]{36}$/i.test(businessId ?? '')) return
  const { data: biz } = await admin.from('businesses').select('id, name, short_code, review_slug, public_key, messaging, scheduling').eq('id', businessId).maybeSingle()
  if (!biz) return
  const messaging = (biz.messaging ?? {}) as Messaging
  const name = messaging.businessName || (biz.name as string)
  const templateId = rawAction?.startsWith('template:') ? rawAction.slice(9) : ''
  let action = templateId ? 'template' : rawAction

  const linkBase = Deno.env.get('LINK_BASE_URL') || `${functionsUrl()}/r`
  type C = { id: string; first_name: string; gender: string | null; email: string | null; phone: string; token: string; code: string | null; requests_sent: number; status: string }
  let c: C | null = null
  if (/^[0-9a-f-]{36}$/i.test(contactId ?? '')) {
    const { data } = await admin
      .from('contacts')
      .select('id, first_name, gender, email, phone, token, code, requests_sent, status')
      .eq('id', contactId)
      .eq('business_id', businessId)
      .maybeSingle()
    if (data && data.phone === from) c = data as C
  }
  // Name link (give-review.com/<review_slug>/<code>) when LINK_BASE_URL is our review domain; SMS keeps its DLT format
  const nameBase = Deno.env.get('LINK_BASE_URL') ? linkBase.replace(/\/r\/?$/, '') : ''
  const smsLink = c ? (biz.short_code && c.code ? `${linkBase}?t=${biz.short_code}-${c.code}` : `${linkBase}?t=${c.token}`) : undefined
  const link = c
    ? nameBase && biz.review_slug && c.code
      ? `${nameBase}/${biz.review_slug}/${c.code}`
      : biz.short_code && c.code
      ? `${linkBase}?t=${biz.short_code}-${c.code}`
      : `${linkBase}?t=${c.token}`
    : nameBase && biz.review_slug
      ? `${nameBase}/${biz.review_slug}`
      : biz.public_key
      ? `${(Deno.env.get('APP_URL') || 'https://review.localocto.com').replace(/\/+$/, '')}/review?b=${biz.public_key}`
      : ''

  if (c) {
    const patch: Record<string, unknown> = { reply_text: label.slice(0, 60), replied_at: new Date().toISOString() }
    // Unhappy answer: no more review requests to this customer
    if (action === 'feedback') patch.next_send_at = null
    await admin.from('contacts').update(patch).eq('id', c.id)
  }
  if (action === 'none') return

  // Test message (no saved contact): send the second (photo) message as a test, so the setup can be checked
  if (action === 'second' && !c) {
    const firstName = profileName.split(/\s+/)[0] || 'there'
    const result = await deliver({
      admin,
      businessId,
      contactId: null,
      kind: 'test',
      firstName,
      email: '',
      phone: from,
      businessName: name,
      messaging,
      link,
      smsLink,
      imageUrl: await testImageUrl(businessId, firstName, messaging.imageDataUrl),
      only: 'whatsapp',
    })
    if (!result.ok) console.error('button test send', result.error)
    return
  }

  // Send a template now: the second (photo) message, or a chosen template (e.g. a marketing message)
  if ((action === 'second' || action === 'template') && c) {
    let imageUrl: string | undefined
    // The photo goes with the second message (the customer asked for it) and with any photo template
    if (action === 'second' || (await admin.from('whatsapp_templates').select('kind').eq('id', templateId).maybeSingle()).data?.kind === 'initial_image') {
      imageUrl = contactImageUrl(c.token, messaging.imageDataUrl, messaging.useTitle === false ? '' : c.gender)
    }
    const result = await deliver({
      admin,
      businessId,
      contactId: c.id,
      kind: 'follow_up',
      firstName: c.first_name,
      gender: c.gender ?? '',
      email: c.email ?? '',
      phone: c.phone,
      businessName: name,
      messaging,
      link,
      smsLink,
      imageUrl,
      only: 'whatsapp',
      templateId: action === 'template' ? templateId : undefined,
    })
    // When this replaces the scheduled second message, count it so the next scheduled send is the follow-up
    if (result.ok && action === 'second' && c.requests_sent === 1) {
      const sched = (biz.scheduling ?? {}) as { followUps?: number; followUpGapHours?: number }
      const maxFollowUps = messaging.followUpsEnabled === false ? 0 : Number(sched.followUps ?? 2)
      const sent = c.requests_sent + 1
      const open = c.status === 'pending' || c.status === 'sent'
      const gapHours = Number(sched.followUpGapHours) > 0 ? Number(sched.followUpGapHours) : Number(Deno.env.get('FOLLOW_UP_GAP_DAYS') ?? 3) * 24
      await admin
        .from('contacts')
        .update({ requests_sent: sent, last_sent_at: new Date().toISOString(), next_send_at: open && sent <= maxFollowUps ? new Date(Date.now() + gapHours * 3_600_000).toISOString() : null })
        .eq('id', c.id)
    }
    if (!result.ok) console.error('button template send', result.error)
    return
  }
  if (action === 'template' || !link) return

  const hi = c?.first_name ? ` ${c.first_name}` : ''
  const body =
    action === 'review'
      ? `Thank you${hi}! Please share your review here: ${link}`
      : `Thank you for telling us${hi}. Please let us know what went wrong here. It goes only to the ${name} team: ${link}`

  const ch = (await loadChannels(admin, businessId)).whatsapp
  if (!ch) return
  // The customer just wrote to us, so a normal text message is allowed (24-hour window)
  const res = await fetch(`https://graph.facebook.com/${ch.version}/${ch.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ch.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: from, type: 'text', text: { preview_url: true, body } }),
  })
  if (!res.ok) console.error('button reply send', res.status, (await res.text()).slice(0, 300))
}

Deno.serve(async (req) => {
  const url = new URL(req.url)

  if (req.method === 'GET') {
    const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === Deno.env.get('WHATSAPP_VERIFY_TOKEN')
    return ok ? new Response(url.searchParams.get('hub.challenge') ?? '', { status: 200 }) : new Response('Forbidden', { status: 403 })
  }
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })

  const raw = await req.text()
  if (!(await validSignature(raw, req.headers.get('x-hub-signature-256')))) return new Response('Bad signature', { status: 401 })

  let payload: { entry?: Array<{ changes?: Array<{ field?: string; value?: WaValue }> }> }
  try {
    payload = JSON.parse(raw)
  } catch {
    return new Response('ok', { status: 200 })
  }

  const admin = adminClient()
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {}

      // Template approved / rejected (subscribe to "message_template_status_update" in Meta)
      if (change.field === 'message_template_status_update' && value.message_template_id) {
        const status = TEMPLATE_MAP[(value.event ?? '').toUpperCase()]
        if (status) {
          const id = String(value.message_template_id).replace(/\D/g, '')
          const name = /^[a-z0-9_]+$/.test(value.message_template_name ?? '') ? value.message_template_name : ''
          // Match by Meta ID, or by name for templates created by hand in WhatsApp Manager
          await admin
            .from('whatsapp_templates')
            .update({ status, meta_template_id: id, reason: value.reason && value.reason !== 'NONE' ? value.reason : null })
            .or(name ? `meta_template_id.eq.${id},name.eq.${name}` : `meta_template_id.eq.${id}`)
        }
        continue
      }

      for (const s of value.statuses ?? []) {
        const status = STATUS_MAP[s.status]
        if (!status) continue
        await admin
          .from('messages')
          .update({ status, error: s.errors?.[0]?.message ?? s.errors?.[0]?.title ?? null })
          .eq('provider_message_id', s.id)
      }

      for (const m of value.messages ?? []) {
        const text = m.text?.body ?? m.button?.text ?? ''
        if (m.button?.payload?.startsWith('lo|')) {
          const profile = (value.contacts ?? []).find((x) => x.wa_id === m.from)?.profile?.name ?? ''
          await handleButton(admin, m.from, m.button.payload, m.button.text ?? '', profile).catch((e) => console.error('button reply', String(e)))
          continue
        }
        if (!STOP_WORDS.test(text)) continue
        // If this number belongs to specific businesses, only opt out there; the shared platform number opts out everywhere.
        let query = admin
          .from('contacts')
          .update({ do_not_contact: true, status: 'stopped', next_send_at: null, stopped_at: new Date().toISOString() })
          .eq('phone', m.from)
        const phoneId = value.metadata?.phone_number_id
        if (phoneId) {
          const { data: owners } = await admin.from('business_channels').select('business_id').eq('whatsapp_phone_number_id', phoneId)
          if (owners && owners.length) query = query.in('business_id', owners.map((o) => o.business_id))
        }
        await query
      }
    }
  }
  return new Response('ok', { status: 200 })
})
