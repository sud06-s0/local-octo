// supabase/functions/_shared/send.ts
// Message delivery: WhatsApp (Meta Cloud API), SMS (MSG91) and email (MSG91 Email, or Google Workspace / Gmail).
// Every provider needs PRE-APPROVED templates — see SETUP.md for the exact template text.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { approvedTemplates, defaultFollowUp, templateById, type ParamKey } from './waTemplates.ts'
import { reviewEmailHtml, sendGmail, sendMsg91Email, type GmailConfig, type Msg91EmailConfig } from './email.ts'

type Kind = 'initial' | 'follow_up' | 'test'
type Channel = 'whatsapp' | 'sms' | 'email'

export interface Messaging {
  mode?: 'smart' | 'custom'
  ownerFirstName?: string
  /** Front desk / reception person's name for {reception_name} */
  receptionName?: string
  personalizedImage?: boolean
  useTitle?: boolean
  imageDataUrl?: string | null
  businessName?: string
  customMessage?: string
  customFollowUp?: string
  /** WhatsApp: 'standard' templates, or the agency's own approved 'custom' templates */
  waMode?: 'standard' | 'custom'
  /** chosen templates from the shared library (row ids); empty = this business's own latest approved */
  waTemplateId?: string | null
  waFollowUpTemplateId?: string | null
  /** second message (photo + text) template picked from the library */
  waSecondTemplateId?: string | null
  /** photo message for contacts already added and sent again from Contacts (e.g. "how has it been so far?");
   *  new contacts get waSecondTemplateId */
  waResendTemplateId?: string | null
  /** Photos for the 1st and 2nd follow-up (with the customer's name), when the photo follow-up template is set */
  followUpImage1?: string | null
  followUpImage2?: string | null
  /** Photo for old contacts' photo message (first message sent again) */
  resendImage?: string | null
  followUpsEnabled?: boolean
  /** Which channels each review request goes out on (set on the Messaging page). Default: WhatsApp only */
  channels?: { whatsapp?: boolean; sms?: boolean; email?: boolean }
  /** SMS timing: 'window' = only 10 AM–9 PM India time (default), 'now' = send straight away */
  smsTiming?: 'now' | 'window'
  /** Custom email template subjects; empty = default subject */
  emailSubject?: string
  emailFollowUpSubject?: string
}

/** Channels turned on for this business (WhatsApp only when nothing has been saved yet). */
export function enabledChannels(m: Messaging): Record<Channel, boolean> {
  const c = m.channels
  if (!c) return { whatsapp: true, sms: false, email: false }
  return { whatsapp: c.whatsapp === true, sms: c.sms === true, email: c.email === true }
}

interface Channels {
  whatsapp: null | {
    phoneNumberId: string
    token: string
    initial: string
    initialImage: string
    followUp: string
    lang: string
    version: string
  }
  sms: null | { authKey: string; initial: string; followUp: string }
  email: null | GmailConfig | Msg91EmailConfig
}

interface SendResult {
  ok: boolean
  id?: string
  error?: string
}

const env = (k: string) => Deno.env.get(k) ?? ''

/** Per-business overrides from business_channels, falling back to platform secrets. */
export async function loadChannels(admin: SupabaseClient, businessId: string): Promise<Channels> {
  const { data: row } = await admin.from('business_channels').select('*').eq('business_id', businessId).maybeSingle()
  const pick = (col: string, key: string, fallback = '') => (row?.[col] as string | null) || env(key) || fallback

  const waId = pick('whatsapp_phone_number_id', 'WHATSAPP_PHONE_NUMBER_ID')
  const waToken = pick('whatsapp_access_token', 'WHATSAPP_ACCESS_TOKEN')
  const msgKey = env('MSG91_AUTH_KEY')
  // DLT-approved MSG91 templates (lo_review_request_p / lo_review_followup_p); secrets override them
  const smsInitial = pick('msg91_sms_template_initial', 'MSG91_SMS_TEMPLATE_INITIAL', '6b02bf24e1174c82ca0e0792')
  const gmailUser = env('GMAIL_USER')
  // app passwords are shown as 4 groups of 4 letters; spaces don't belong in it
  const gmailPass = env('GMAIL_APP_PASSWORD').replace(/\s/g, '')

  return {
    whatsapp:
      waId && waToken
        ? {
            phoneNumberId: waId,
            token: waToken,
            initial: pick('whatsapp_template_initial', 'WHATSAPP_TEMPLATE_INITIAL', 'review_request'),
            initialImage: pick('whatsapp_template_initial_image', 'WHATSAPP_TEMPLATE_INITIAL_IMAGE', 'review_request_image'),
            followUp: pick('whatsapp_template_followup', 'WHATSAPP_TEMPLATE_FOLLOWUP', 'review_followup'),
            lang: pick('whatsapp_template_lang', 'WHATSAPP_TEMPLATE_LANG', 'en'),
            version: env('WHATSAPP_API_VERSION') || 'v23.0',
          }
        : null,
    sms:
      msgKey && smsInitial
        ? { authKey: msgKey, initial: smsInitial, followUp: pick('msg91_sms_template_followup', 'MSG91_SMS_TEMPLATE_FOLLOWUP', '6b02be340483eded070eb952') }
        : null,
    // MSG91 Email when its domain, sender and template are set; otherwise Gmail
    email:
      msgKey && env('MSG91_EMAIL_DOMAIN') && env('MSG91_EMAIL_FROM') && env('MSG91_EMAIL_TEMPLATE')
        ? { kind: 'msg91', authKey: msgKey, domain: env('MSG91_EMAIL_DOMAIN'), from: env('MSG91_EMAIL_FROM'), template: env('MSG91_EMAIL_TEMPLATE') }
        : gmailUser && gmailPass
          ? { user: gmailUser, pass: gmailPass, from: env('GMAIL_FROM') || undefined }
          : null,
  }
}

function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m)
}

/** Email subject: the custom template's subject when Custom is on and one is written, else the default. */
export function emailSubject(kind: Kind, m: Messaging, firstName: string, businessName: string): string {
  const custom = m.mode === 'custom' ? (kind === 'follow_up' ? m.emailFollowUpSubject : m.emailSubject)?.trim() : ''
  if (custom) return fill(custom, { first_name: firstName, business_name: businessName, owner_name: m.ownerFirstName ?? '', reception_name: m.receptionName || m.ownerFirstName || businessName })
  return kind === 'follow_up' ? `A quick reminder from ${businessName}` : `How was your visit to ${businessName}?`
}

/** Full text used for email (WhatsApp/SMS text is fixed by their approved templates). */
export function buildText(kind: Kind, m: Messaging, firstName: string, businessName: string, link: string): string {
  const vars = { first_name: firstName, business_name: businessName, owner_name: m.ownerFirstName ?? '', reception_name: m.receptionName || m.ownerFirstName || businessName, review_link: link }
  if (m.mode === 'custom') {
    return fill(kind === 'follow_up' ? m.customFollowUp || m.customMessage || '' : m.customMessage || '', vars)
  }
  return kind === 'follow_up'
    ? `Hey ${firstName}, just wanted to quickly follow up. We'd really appreciate your feedback! ${link}`
    : `Hey ${firstName}, we hope you enjoyed your experience with ${businessName}! Would you mind taking a moment to leave a review? Here's the link: ${link}`
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>
  } catch {
    return {}
  }
}

async function sendWhatsApp(
  ch: NonNullable<Channels['whatsapp']>,
  to: string,
  template: string,
  params: string[],
  headerImage?: string,
  lang?: string,
  buttonPayloads: string[] = [],
): Promise<SendResult> {
  const components: unknown[] = []
  // Image header (template must be created in Meta with Header = Image)
  if (headerImage) components.push({ type: 'header', parameters: [{ type: 'image', image: { link: headerImage } }] })
  components.push({ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) })
  // Quick-reply buttons: each carries who sent it and what to do, so the webhook can answer the tap
  buttonPayloads.forEach((payload, i) =>
    components.push({ type: 'button', sub_type: 'quick_reply', index: String(i), parameters: [{ type: 'payload', payload }] }),
  )
  // Time limit: WhatsApp downloads the photo while answering; a hang must end as a failed message, not a stuck send
  let res: Response
  try {
    res = await fetch(`https://graph.facebook.com/${ch.version}/${ch.phoneNumberId}/messages`, {
    signal: AbortSignal.timeout(25_000),
    method: 'POST',
    headers: { Authorization: `Bearer ${ch.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'template',
      template: {
        name: template,
        language: { code: lang || ch.lang },
        components,
      },
    }),
  })
  } catch (e) {
    const timedOut = e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError')
    return { ok: false, error: timedOut ? `WhatsApp did not answer in 25 s (photo: ${headerImage ?? 'none'})` : `WhatsApp request failed: ${e instanceof Error ? e.message : String(e)}` }
  }
  const body = await readJson(res)
  const id = (body.messages as Array<{ id: string }> | undefined)?.[0]?.id
  if (!res.ok || !id) {
    const err = body.error as { message?: string } | undefined
    return { ok: false, error: err?.message ?? `WhatsApp HTTP ${res.status}` }
  }
  return { ok: true, id }
}

/**
 * SMS variables for the MSG91 templates. The DLT text is fixed:
 *   Hi ##name##, Thank you for visiting ##business##. Please share your feedback here: https://review.localocto.com/r?t=##token## - Local Octo
 * DLT allows at most 30 characters per variable. ##token## = short business name + "-" + the code from the
 * review link (contact token, or the business public key for test messages), e.g. "sirmvpu-fffb3b123db020e63e".
 * The `r` function ignores the part before the "-".
 */
export function smsVars(firstName: string, businessName: string, link: string): Record<string, string> {
  // DLT: each {#var#} holds at most 30 characters, or the SMS no longer matches the template and fails
  const cut = (v: string) => Array.from(v).slice(0, 30).join('')
  let code = ''
  try {
    const u = new URL(link)
    code = u.searchParams.get('t') || u.searchParams.get('b') || ''
  } catch {
    /* not a URL */
  }
  // short business name in front only when it fits: slug + "-" + code <= 30. Short links (sirmv-ab12) already have it.
  const room = code.includes('-') ? 0 : 30 - code.length - 1
  const slug = room >= 3 ? businessName.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, room) : ''
  return {
    name: cut(firstName),
    business: cut(businessName),
    token: cut(slug && code ? `${slug}-${code}` : code),
  }
}

/** Promotional SMS on DLT are only delivered 10 AM–9 PM India time. */
export function smsWindowOpen(now = new Date()): boolean {
  const ist = new Date(now.getTime() + 330 * 60_000)
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes()
  return mins >= 10 * 60 && mins < 21 * 60
}

/**
 * MSG91 flow API, same request as MSG91's own sample for the template (Code {JSON}): template_id, realTimeResponse,
 * recipients with the variables. Sender and route come from the template's active version in MSG91.
 * realTimeResponse makes MSG91 return the real failure reason, which is shown in the app.
 */
async function sendSms(ch: NonNullable<Channels['sms']>, to: string, templateId: string, vars: Record<string, string>): Promise<SendResult> {
  const res = await fetch('https://control.msg91.com/api/v5/flow', {
    method: 'POST',
    headers: { authkey: ch.authKey, accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      template_id: templateId,
      realTimeResponse: '1',
      recipients: [{ mobiles: to.replace(/\D/g, ''), ...vars }], // country code, no '+'
    }),
  })
  const raw = await res.text()
  let body: Record<string, unknown> = {}
  try {
    body = JSON.parse(raw)
  } catch {
    body = { message: raw }
  }
  if (!res.ok || body.type === 'error' || body.status === 'fail' || body.status === 'failed') {
    return { ok: false, error: `MSG91: ${typeof body.message === 'string' ? body.message : raw.slice(0, 300)}` }
  }
  return { ok: true, id: String(body.message ?? body.request_id ?? '') }
}

export interface DeliverInput {
  admin: SupabaseClient
  businessId: string
  contactId: string | null
  kind: Kind
  firstName: string
  /** 'male' | 'female' | '' — WhatsApp adds Sir / Ma'am after the first name */
  gender?: string
  email: string
  phone: string // digits with country code
  businessName: string
  messaging: Messaging
  link: string
  /** SMS keeps the DLT-approved link format (…/r?t=…); defaults to link */
  smsLink?: string
  /** Photo with the customer's name (when Personalized Image is on) — first message and follow-ups */
  imageUrl?: string
  /** Test messages: send on this one channel only (the Messaging tab it was sent from), ignoring the on/off switches */
  only?: Channel
  /** WhatsApp: send this approved template instead of the usual one (a quick-reply button's "send a template") */
  templateId?: string
  /** WhatsApp: send the text first-message template (used for the 2nd send when the photo message goes first);
   *  SMS / email still follow `kind` */
  waText?: boolean
}

/** "Adarsh" + male -> "Adarsh Sir", "Varsha" + female -> "Varsha Ma'am", otherwise just the first name. */
export function withTitle(firstName: string, gender?: string): string {
  if (gender === 'male') return `${firstName} Sir`
  if (gender === 'female') return `${firstName} Ma'am`
  return firstName
}

export interface DeliverResult {
  ok: boolean
  channel?: Channel
  /** every channel that went out */
  channels?: Channel[]
  /** every turned-on channel already used its monthly allowance */
  limitReached?: boolean
  error?: string
  noChannel?: boolean
}

/**
 * Sends on every channel the business turned on (Messaging page): WhatsApp, SMS and/or email.
 * Test messages to an email address always go by email. Every attempt is logged in `messages`.
 */
/** Review requests (first messages + follow-ups) per channel per business per calendar month. */
export const MONTHLY_LIMITS: Record<Channel, number> = { whatsapp: 500, sms: 100, email: 100 }

export async function deliver(given: DeliverInput): Promise<DeliverResult> {
  // Business Name and Reception / front desk name: exactly as typed in Messaging, for every send (automatic, instant,
  // test, button taps). The business record's name / owner name only fill in when that Messaging box is empty.
  const typedBusiness = given.messaging.businessName?.trim()
  const typedReception = given.messaging.receptionName?.trim()
  const input: DeliverInput = {
    ...given,
    businessName: typedBusiness || given.businessName,
    messaging: { ...given.messaging, receptionName: typedReception || given.messaging.receptionName },
  }
  const ch = await loadChannels(input.admin, input.businessId)
  const isFollow = input.kind === 'follow_up'
  const text = buildText(input.kind, input.messaging, input.firstName, input.businessName, input.link)
  const on = input.only
    ? { whatsapp: input.only === 'whatsapp', sms: input.only === 'sms', email: input.only === 'email' }
    : enabledChannels(input.messaging)

  // Monthly review requests per channel (WhatsApp 500, SMS and Email 100 (first messages + follow-ups; tests don't count): skip full channels
  const full: Channel[] = []
  if (input.kind !== 'test') {
    for (const c of ['whatsapp', 'sms', 'email'] as const) {
      if (!on[c]) continue
      const { data: used } = await input.admin.rpc('channel_requests_this_month', { p_business: input.businessId, p_channel: c })
      if (Number(used ?? 0) >= MONTHLY_LIMITS[c]) {
        on[c] = false
        full.push(c)
      }
    }
  }
  const attempts: Array<{ channel: Channel; recipient: string; run: () => Promise<SendResult> }> = []

  if (input.phone && on.whatsapp && ch.whatsapp) {
    const wa = ch.whatsapp
    // Only approved templates go out on WhatsApp. Standard ones: {{1}} first name, {{2}} business name, {{3}} review link.
    // Order: first message (text) → second message (photo + text, one follow-up gap later) → follow-ups (text).
    // The caller passes imageUrl only for the second message.
    const photo = input.imageUrl
    // waText: the text "first message" template (sent second, after the photo message)
    const waFollow = isFollow && !input.waText
    let template = photo ? wa.initialImage : waFollow ? wa.followUp : wa.initial
    const waName = input.messaging.useTitle === false ? input.firstName : withTitle(input.firstName, input.gender)
    let params = [waName, input.businessName, input.link]
    const header = photo
    let lang: string | undefined
    let payloads: string[] = []

    const values: Record<ParamKey, string> = {
      first_name: waName,
      review_link: input.link,
      business_name: input.businessName,
      owner_name: input.messaging.ownerFirstName || input.businessName,
      reception_name: input.messaging.receptionName || input.messaging.ownerFirstName || input.businessName,
    }
    // WhatsApp custom mode: the agency's approved custom templates (otherwise the standard ones).
    // In Standard mode the agency's "default for all businesses" template (first, second or follow-up) is used when set.
    // A chosen template (button tap, or the photo message for old contacts) when it's approved; else the usual one
    const chosen = input.templateId ? await templateById(input.admin, input.templateId) : null
    const pick = chosen
      ? chosen
      : input.messaging.waMode === 'custom'
        ? (
            await approvedTemplates(input.admin, input.businessId, {
              initial: input.messaging.waTemplateId,
              second: input.messaging.waSecondTemplateId,
              followup: input.messaging.waFollowUpTemplateId,
            })
          )[photo ? 'initial_image' : waFollow ? 'followup' : 'initial']
        : await defaultFollowUp(input.admin, photo ? 'initial_image' : waFollow ? 'followup' : 'initial')
    if (pick) {
      template = pick.name
      lang = pick.language
      params = pick.params.map((p) => values[p] ?? '')
      payloads = pick.buttons.map((b) => `lo|${input.businessId}|${input.contactId ?? '-'}|${b.action === 'template' ? `template:${b.templateId}` : b.action}`)
    }

    // Only templates from the app's library go out (old standard names are removed from WhatsApp)
    const what = photo ? 'photo message' : waFollow ? 'follow-up' : 'first (text) message'
    attempts.push({
      channel: 'whatsapp',
      recipient: input.phone,
      run: async () =>
        pick
          ? await sendWhatsApp(wa, input.phone, template, params, header, lang, payloads)
          : { ok: false, error: `No approved WhatsApp template for the ${what}. Set one in Messaging → Template library.` },
    })
  }
  if (input.phone && on.sms && ch.sms) {
    const sms = ch.sms
    attempts.push({
      channel: 'sms',
      recipient: input.phone,
      run: async () =>
        input.messaging.smsTiming !== 'now' && !smsWindowOpen()
          ? { ok: false, error: 'SMS not sent: promotional SMS only go out 10 AM–9 PM' }
          : await sendSms(sms, input.phone, isFollow ? sms.followUp : sms.initial, smsVars(input.messaging.useTitle === false ? input.firstName : withTitle(input.firstName, input.gender), input.businessName, input.smsLink ?? input.link)),
    })
  }
  if (input.email && on.email && ch.email) {
    const em = ch.email
    attempts.push({
      channel: 'email',
      recipient: input.email,
      run: () => {
        const subject = emailSubject(input.kind, input.messaging, input.firstName, input.businessName)
        return 'kind' in em
          ? sendMsg91Email(em, { to: input.email, toName: input.firstName, fromName: input.businessName, subject, text, link: input.link })
          : sendGmail(em, {
              to: input.email,
              fromName: input.businessName,
              subject,
              text,
              // Emails never carry the photo (WhatsApp only)
              html: reviewEmailHtml({ businessName: input.businessName, message: text, link: input.link }),
            })
      },
    })
  }

  if (attempts.length === 0 && full.length) {
    const label = full.map((c) => `${c === 'whatsapp' ? 'WhatsApp' : c === 'sms' ? 'SMS' : 'Email'} (${MONTHLY_LIMITS[c]})`).join(', ')
    return { ok: false, limitReached: true, error: `Monthly limit reached for ${label}` }
  }
  if (attempts.length === 0) {
    const missing = [
      on.whatsapp && input.phone && !ch.whatsapp && 'WhatsApp',
      on.sms && input.phone && !ch.sms && 'SMS',
      on.email && input.email && !ch.email && 'Email',
    ].filter(Boolean)
    if (input.only === 'email' && !input.email) return { ok: false, noChannel: true, error: 'Enter an email address to test email' }
    if (input.only && input.only !== 'email' && !input.phone) return { ok: false, noChannel: true, error: 'Enter a phone number to test WhatsApp or SMS' }
    return {
      ok: false,
      noChannel: true,
      error: missing.length
        ? `${missing.join(', ')} not connected yet`
        : 'No channel turned on for this contact (Messaging page: WhatsApp / SMS / Email)',
    }
  }

  let lastError = ''
  const sentOn: Channel[] = []
  for (const a of attempts) {
    let result: SendResult
    try {
      result = await a.run()
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    await input.admin.from('messages').insert({
      business_id: input.businessId,
      contact_id: input.contactId,
      channel: a.channel,
      kind: input.kind,
      status: result.ok ? 'sent' : 'failed',
      recipient: a.recipient,
      provider_message_id: result.id || null,
      error: result.error ?? null,
      sent_at: result.ok ? new Date().toISOString() : null,
    })
    if (result.ok) sentOn.push(a.channel)
    else lastError = `${a.channel === 'whatsapp' ? 'WhatsApp' : a.channel === 'sms' ? 'SMS' : 'Email'}: ${result.error ?? 'Unknown error'}`
  }
  if (sentOn.length) return { ok: true, channel: sentOn[0], channels: sentOn, error: lastError || undefined }
  return { ok: false, error: lastError }
}
