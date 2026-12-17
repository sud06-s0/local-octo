// supabase/functions/_shared/waTemplates.ts
// Turns a client's Custom Message into a WhatsApp template, submits it to Meta and tracks approval.
// Only needs the WABA ID + token. Photo (image-header) templates are submitted too: the app ID needed for
// Meta's sample-photo upload is read from the access token itself, so nobody has to enter it.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export type TemplateKind = 'initial' | 'initial_image' | 'followup' | 'followup_image'
export type ParamKey = 'first_name' | 'review_link' | 'business_name' | 'owner_name' | 'reception_name'

const env = (k: string) => Deno.env.get(k) ?? ''
const EXAMPLES: Record<ParamKey, string> = { first_name: 'Priya', review_link: 'https://g.page/r/example/review', business_name: 'Sharma Dental Clinic', owner_name: 'Rahul', reception_name: 'Anita' }
const SAMPLE_PHOTO_URL = () => env('DEFAULT_REVIEW_IMAGE_URL') || 'https://review.localocto.com/default-personal.jpg'

/** The 4 standard templates: {{1}} first name, {{2}} business name, {{3}} review link (same order as send.ts). */
export const STANDARD_TEMPLATES: Array<{ kind: TemplateKind; col: string; key: string; def: string; body: string }> = [
  { kind: 'initial', col: 'whatsapp_template_initial', key: 'WHATSAPP_TEMPLATE_INITIAL', def: 'review_request', body: 'Hi {{1}}, thanks for choosing {{2}}! Would you mind taking a moment to leave us a Google review? {{3}} Thank you!' },
  { kind: 'initial_image', col: 'whatsapp_template_initial_image', key: 'WHATSAPP_TEMPLATE_INITIAL_IMAGE', def: 'review_request_image', body: 'Hi {{1}}, thanks for choosing {{2}}! Would you mind taking a moment to leave us a Google review? {{3}} Thank you!' },
  { kind: 'followup', col: 'whatsapp_template_followup', key: 'WHATSAPP_TEMPLATE_FOLLOWUP', def: 'review_followup', body: 'Hi {{1}}, just a quick reminder from {{2}} — your feedback means a lot to us! {{3}} Thank you!' },
]
export const STANDARD_EXAMPLE = ['Priya', 'Sharma Dental Clinic', 'https://g.page/r/example/review']

export interface MetaConfig {
  wabaId: string
  token: string
  version: string
  lang: string
}

export async function metaConfig(admin: SupabaseClient, businessId: string): Promise<MetaConfig> {
  const { data: row } = await admin.from('business_channels').select('*').eq('business_id', businessId).maybeSingle()
  return {
    wabaId: (row?.whatsapp_waba_id as string) || env('WHATSAPP_WABA_ID'),
    token: (row?.whatsapp_access_token as string) || env('WHATSAPP_ACCESS_TOKEN'),
    version: env('WHATSAPP_API_VERSION') || 'v23.0',
    lang: (row?.whatsapp_template_lang as string) || env('WHATSAPP_TEMPLATE_LANG') || 'en',
  }
}

/**
 * {first_name}, {review_link}, {business_name}, {owner_name} and {reception_name} become {{1}}, {{2}}… (in order of appearance),
 * so one template works for every business (each fills in its own name when sending).
 * Meta rejects bodies that start or end with a variable, so a short greeting / sign-off is added when needed.
 */
export function buildTemplateBody(source: string, _vars?: { businessName: string; ownerName: string }) {
  let text = source
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  const params: ParamKey[] = []
  text = text.replace(/\{(first_name|review_link|business_name|owner_name|reception_name)\}/g, (_m, key: ParamKey) => {
    params.push(key)
    return `{{${params.length}}}`
  })

  if (/^\{\{\d+\}\}/.test(text)) text = `Hi ${text}`
  if (/\{\{\d+\}\}[\s.!?,]*$/.test(text)) text = `${text} Thank you!`
  // Two variables with nothing between them are rejected too
  text = text.replace(/(\{\{\d+\}\})\s*(\{\{\d+\}\})/g, '$1 - $2')

  return { body: text, params, example: params.map((p) => EXAMPLES[p]) }
}

export function templateName(businessId: string, kind: TemplateKind): string {
  return `lo_${businessId.replace(/-/g, '').slice(0, 10)}_${kind}_${Date.now().toString(36)}`
}

export function mapStatus(meta: string | undefined): string {
  switch ((meta ?? '').toUpperCase()) {
    case 'APPROVED':
      return 'approved'
    case 'REJECTED':
      return 'rejected'
    case 'PAUSED':
      return 'paused'
    case 'DISABLED':
      return 'disabled'
    default:
      return 'pending' // PENDING, IN_APPEAL, LIMIT_EXCEEDED…
  }
}

async function graph(cfg: MetaConfig, path: string, init: RequestInit = {}) {
  const res = await fetch(`https://graph.facebook.com/${cfg.version}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${cfg.token}`, ...(init.headers ?? {}) },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const e = body?.error
    throw new Error(e?.error_user_msg || e?.message || `Meta HTTP ${res.status}`)
  }
  return body
}

/** The Meta app the access token belongs to (needed only for the sample-photo upload). */
async function appIdFromToken(cfg: MetaConfig): Promise<string> {
  if (env('WHATSAPP_APP_ID')) return env('WHATSAPP_APP_ID')
  try {
    const app = await graph(cfg, 'app?fields=id')
    if (app?.id) return String(app.id)
  } catch {
    // fall through to debug_token
  }
  const dbg = await graph(cfg, `debug_token?input_token=${encodeURIComponent(cfg.token)}`)
  const id = dbg?.data?.app_id
  if (!id) throw new Error('Could not read the Meta app from the access token')
  return String(id)
}

/**
 * Uploads the sample photo Meta wants to see on an image-header template and returns its handle.
 * Meta's resumable upload: POST /{app-id}/uploads → session id, then POST the bytes to the session.
 */
export async function uploadSamplePhoto(cfg: MetaConfig): Promise<string> {
  const appId = await appIdFromToken(cfg)
  const img = await fetch(SAMPLE_PHOTO_URL())
  if (!img.ok) throw new Error(`Could not load the sample photo (${img.status})`)
  const bytes = new Uint8Array(await img.arrayBuffer())
  const type = img.headers.get('content-type')?.split(';')[0]?.trim() || 'image/jpeg'
  const ext = type === 'image/png' ? 'png' : 'jpg'
  const session = await graph(cfg, `${appId}/uploads?file_name=sample.${ext}&file_length=${bytes.length}&file_type=${encodeURIComponent(type)}`, { method: 'POST' })
  if (!session?.id) throw new Error('Meta did not start the photo upload')
  const res = await fetch(`https://graph.facebook.com/${cfg.version}/${session.id}`, {
    method: 'POST',
    headers: { Authorization: `OAuth ${cfg.token}`, file_offset: '0' },
    body: bytes,
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body?.h) throw new Error(body?.error?.error_user_msg || body?.error?.message || `Photo upload failed (HTTP ${res.status})`)
  return String(body.h)
}

/** Creates a template. Pass headerHandle (from uploadSamplePhoto) for an Image-header template. */
/** Quick-reply button on a custom template, and what happens when the customer taps it. */
export type ButtonAction = 'review' | 'feedback' | 'second' | 'template' | 'none'
export interface TemplateButton {
  text: string
  action: ButtonAction
  /** action 'template': the approved template to send */
  templateId?: string
}

/** Up to 3 buttons, 1–25 characters, no repeats (WhatsApp's limits for quick replies we use). */
export function cleanButtons(list: unknown): TemplateButton[] {
  const out: TemplateButton[] = []
  for (const b of Array.isArray(list) ? list : []) {
    const text = String((b as TemplateButton)?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 25)
    const a = String((b as TemplateButton)?.action ?? 'none')
    if (!text || out.some((x) => x.text.toLowerCase() === text.toLowerCase())) continue
    const templateId = String((b as TemplateButton)?.templateId ?? '')
    if (a === 'template' && /^[0-9a-f-]{36}$/i.test(templateId)) out.push({ text, action: 'template', templateId })
    else out.push({ text, action: a === 'review' || a === 'feedback' || a === 'second' ? a : 'none' })
    if (out.length === 3) break
  }
  return out
}

export async function createTemplate(
  cfg: MetaConfig,
  name: string,
  body: string,
  example: string[],
  headerHandle?: string,
  category: 'MARKETING' | 'UTILITY' = 'MARKETING',
  buttons: TemplateButton[] = [],
): Promise<{ id: string; status: string; category: string | null }> {
  const components: unknown[] = []
  if (headerHandle) components.push({ type: 'HEADER', format: 'IMAGE', example: { header_handle: [headerHandle] } })
  components.push({ type: 'BODY', text: body, ...(example.length ? { example: { body_text: [example] } } : {}) })
  if (buttons.length) components.push({ type: 'BUTTONS', buttons: buttons.map((b) => ({ type: 'QUICK_REPLY', text: b.text })) })
  const res = await graph(cfg, `${cfg.wabaId}/message_templates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, language: cfg.lang, category, components }),
  })
  return { id: String(res.id), status: mapStatus(res.status), category: res.category ? String(res.category).toLowerCase() : category.toLowerCase() }
}

/** Delete one template from the WhatsApp account (by its Meta id + name, so other languages / names are untouched). */
export async function deleteTemplate(cfg: MetaConfig, name: string, metaId?: string | null): Promise<void> {
  const q = `name=${encodeURIComponent(name)}${metaId ? `&hsm_id=${encodeURIComponent(metaId)}` : ''}`
  try {
    await graph(cfg, `${cfg.wabaId}/message_templates?${q}`, { method: 'DELETE' })
  } catch (e) {
    // Already gone in Meta (or never created there) is fine; anything else is a real error
    if (!/not found|does not exist|nonexisting|could not be found/i.test(e instanceof Error ? e.message : String(e))) throw e
  }
}

/** Every template in the WhatsApp Business Account (name, status, category), all pages. */
export async function listAllTemplates(cfg: MetaConfig): Promise<Array<{ name: string; status: string; category: string | null }>> {
  const out: Array<{ name: string; status: string; category: string | null }> = []
  let path: string | null = `${cfg.wabaId}/message_templates?fields=name,status,category&limit=200`
  for (let i = 0; path && i < 10; i++) {
    const res = await graph(cfg, path)
    for (const t of res.data ?? []) out.push({ name: String(t.name), status: mapStatus(t.status), category: t.category ? String(t.category).toLowerCase() : null })
    const next: string | undefined = res.paging?.next
    path = next ? next.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+\//, '') : null
  }
  return out
}

/** Looks a template up by exact name in the WhatsApp Business Account (works for API- and hand-made ones). */
export async function findTemplateByName(
  cfg: MetaConfig,
  name: string,
): Promise<{ id: string; status: string; reason: string | null; language: string; category: string | null } | null> {
  const res = await graph(cfg, `${cfg.wabaId}/message_templates?name=${encodeURIComponent(name)}&fields=id,name,status,rejected_reason,language,category&limit=50`)
  const hit = (res.data ?? []).find((t: { name: string; language: string }) => t.name === name && (!cfg.lang || t.language === cfg.lang))
    ?? (res.data ?? []).find((t: { name: string }) => t.name === name)
  if (!hit) return null
  const reason = hit.rejected_reason && hit.rejected_reason !== 'NONE' ? String(hit.rejected_reason) : null
  return { id: String(hit.id), status: mapStatus(hit.status), reason, language: hit.language, category: hit.category ? String(hit.category).toLowerCase() : null }
}

export interface ApprovedTemplate {
  name: string
  language: string
  params: ParamKey[]
  buttons: TemplateButton[]
}

/** Latest approved custom template of each kind for a business. */
/**
 * The custom templates a business sends with. Templates are a shared library (made by the agency in any business):
 * a business uses the ones it picked (messaging.waTemplateId / waFollowUpTemplateId), otherwise its own latest approved.
 * Kinds: 'initial' = first message (text), 'initial_image' = second message (photo + text), 'followup'.
 */
export async function approvedTemplates(
  admin: SupabaseClient,
  businessId: string,
  chosen: { initial?: string | null; second?: string | null; followup?: string | null } = {},
): Promise<Partial<Record<TemplateKind, ApprovedTemplate>>> {
  const { data } = await admin
    .from('whatsapp_templates')
    .select('id, business_id, kind, name, language, params, is_default, buttons')
    .eq('status', 'approved')
    .order('created_at', { ascending: false })
    .limit(500)
  const rows = data ?? []
  const as = (r: (typeof rows)[number]): ApprovedTemplate => ({ name: r.name, language: r.language, params: (r.params ?? []) as ParamKey[], buttons: cleanButtons(r.buttons) })
  const out: Partial<Record<TemplateKind, ApprovedTemplate>> = {}

  const pickedInitial = chosen.initial ? rows.find((r) => r.id === chosen.initial && r.kind === 'initial') : undefined
  const pickedFollow = chosen.followup ? rows.find((r) => r.id === chosen.followup && r.kind === 'followup') : undefined
  const own = rows.filter((r) => r.business_id === businessId)

  // Each message: the business's own pick → the agency's default for all businesses → its own latest approved
  const initial = pickedInitial ?? rows.find((r) => r.kind === 'initial' && r.is_default) ?? own.find((r) => r.kind === 'initial')
  if (initial) out.initial = as(initial)
  const pickedSecond = chosen.second ? rows.find((r) => r.id === chosen.second && r.kind === 'initial_image') : undefined
  const second = pickedSecond ?? rows.find((r) => r.kind === 'initial_image' && r.is_default) ?? own.find((r) => r.kind === 'initial_image')
  if (second) out.initial_image = as(second)
  // Follow-up: the business's own pick → the agency's default for all businesses → its own latest approved
  const defaultFollow = rows.find((r) => r.kind === 'followup' && r.is_default)
  const follow = pickedFollow ?? defaultFollow ?? own.find((r) => r.kind === 'followup')
  if (follow) out.followup = as(follow)
  return out
}

/** The "default for all businesses" template of a kind (approved), used even when a business is on Standard templates. */
export async function defaultFollowUp(admin: SupabaseClient, kind: TemplateKind = 'followup'): Promise<ApprovedTemplate | null> {
  const { data } = await admin
    .from('whatsapp_templates')
    .select('name, language, params, buttons')
    .eq('kind', kind)
    .eq('status', 'approved')
    .eq('is_default', true)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return data ? { name: data.name, language: data.language, params: (data.params ?? []) as ParamKey[], buttons: cleanButtons(data.buttons) } : null
}

/** One approved template by id (any business in the shared library). */
export async function templateById(admin: SupabaseClient, id: string): Promise<ApprovedTemplate | null> {
  const { data } = await admin.from('whatsapp_templates').select('name, language, params, buttons').eq('id', id).eq('status', 'approved').maybeSingle()
  return data ? { name: data.name, language: data.language, params: (data.params ?? []) as ParamKey[], buttons: cleanButtons(data.buttons) } : null
}

/** Every template in the WhatsApp Business Account with its text and header (for "Pull from WhatsApp"). */
export async function listTemplatesFull(cfg: MetaConfig): Promise<
  Array<{ id: string; name: string; status: string; reason: string | null; category: string | null; language: string; body: string; imageHeader: boolean }>
> {
  const out: Array<{ id: string; name: string; status: string; reason: string | null; category: string | null; language: string; body: string; imageHeader: boolean }> = []
  let path: string | null = `${cfg.wabaId}/message_templates?fields=id,name,status,rejected_reason,category,language,components&limit=100`
  for (let i = 0; path && i < 20; i++) {
    const res = await graph(cfg, path)
    for (const t of res.data ?? []) {
      const comps = (t.components ?? []) as Array<{ type?: string; format?: string; text?: string }>
      const body = comps.find((c) => String(c.type).toUpperCase() === 'BODY')?.text ?? ''
      const header = comps.find((c) => String(c.type).toUpperCase() === 'HEADER')
      out.push({
        id: String(t.id),
        name: String(t.name),
        status: mapStatus(t.status),
        reason: t.rejected_reason && t.rejected_reason !== 'NONE' ? String(t.rejected_reason) : null,
        category: t.category ? String(t.category).toLowerCase() : null,
        language: String(t.language ?? 'en'),
        body: String(body),
        imageHeader: String(header?.format ?? '').toUpperCase() === 'IMAGE',
      })
    }
    const next: string | undefined = res.paging?.next
    path = next ? next.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+\//, '') : null
  }
  return out
}

/**
 * What fills each {{n}} of a template pulled from WhatsApp, read from the words before it
 * ("Hi {{1}}" → first name, "this is {{2}}" → front desk name, "from {{3}}" → business name, "review: {{4}}" → review link).
 * The agency can change any of them in the Template library.
 */
export function guessParams(body: string, needsLink: boolean): ParamKey[] {
  const vars = [...body.matchAll(/\{\{(\d+)\}\}/g)]
  const n = vars.reduce((m, v) => Math.max(m, Number(v[1])), 0)
  const out: (ParamKey | null)[] = Array.from({ length: n }, () => null)
  for (const v of vars) {
    const i = Number(v[1]) - 1
    if (out[i]) continue
    const before = body.slice(Math.max(0, (v.index ?? 0) - 40), v.index).toLowerCase()
    out[i] = /(hi|hello|hey|dear|namaste)[\s,]*$/.test(before)
      ? 'first_name'
      : /(this is|i am|i'm|regards,?|from the desk of)[\s,]*$/.test(before)
        ? 'reception_name'
        : /(link|here|below|click|review|feedback)[\s:\-–—]*$/.test(before) || /https?:\/\/\S*$/.test(before)
          ? 'review_link'
          : /(from|at|choosing|chose|visiting|visited|with|of|to|team)[\s,]*$/.test(before)
            ? 'business_name'
            : null
  }
  if (needsLink && n && !out.includes('review_link')) {
    const last = out.lastIndexOf(null)
    out[last >= 0 ? last : n - 1] = 'review_link'
  }
  return out.map((p, i) => p ?? (i === 0 ? 'first_name' : 'business_name'))
}
