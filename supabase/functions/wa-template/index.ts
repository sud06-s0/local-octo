// supabase/functions/wa-template/index.ts
// WhatsApp templates. Body: { businessId, action, kinds? }
//  - submit:          Custom Message / Custom Follow-up → submitted to Meta as text AND photo (Image header) templates,
//                     uses the WhatsApp template fields (waMessage / waFollowUp, named waTemplateName /
//                     waFollowUpTemplateName). First message: text only; second message: photo + text; follow-up: text only.
//  - refresh:         "Check WhatsApp" — looks every custom template up by name and updates its status.
//  - standard:        approval status of the 3 standard templates (review_request, review_request_image, review_followup).
// Any member of the business (agency or client login) can submit and check templates.
//  - submit_standard: submits whichever of the 4 standard templates don't exist yet, then returns their status.
//  - import:          (agency) "Pull from WhatsApp" — the 3 templates in use, the same for every business:
//                     review_secs_op_s (new contacts), review_secs_op (old contacts), review_fol_of (follow-ups).
//  - set_params:      (agency) what fills each {{n}} of a library template (first name, business name, review link…).
// Only the WABA ID + access token are needed. The app ID for the sample-photo upload is read from the token.

import { adminClient, getUser, isAgency, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import {
  listAllTemplates,
  listTemplatesFull,
  guessParams,
  type ParamKey,
  buildTemplateBody,
  createTemplate,
  deleteTemplate,
  findTemplateByName,
  metaConfig,
  STANDARD_EXAMPLE,
  STANDARD_TEMPLATES,
  templateName,
  uploadSamplePhoto,
  type MetaConfig,
  type TemplateKind,
  cleanButtons,
  type TemplateButton,
} from '../_shared/waTemplates.ts'

interface Messaging {
  /** quick-reply buttons for each custom template */
  waButtons?: TemplateButton[]
  waSecondButtons?: TemplateButton[]
  waFollowUpButtons?: TemplateButton[]
  businessName?: string
  ownerFirstName?: string
  waMessage?: string
  waFollowUp?: string
  waTemplateName?: string
  waFollowUpTemplateName?: string
  /** WhatsApp category to request for the custom templates ('marketing' default, or 'utility') */
  waCategory?: 'marketing' | 'utility'
  waFollowUpCategory?: 'marketing' | 'utility'
  /** second message (photo + text) */
  waSecondMessage?: string
  waSecondTemplateName?: string
  waSecondCategory?: 'marketing' | 'utility'
}

/** WhatsApp template names: lowercase letters, numbers and underscores. */
const cleanName = (v?: string) => (v ?? '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60)

const COLS = 'id, business_id, kind, name, language, body, params, status, reason, category, is_default, followup_photo, resend_photo, buttons, created_at, updated_at, businesses(name)'
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** One sample-photo upload per request, shared by every photo template submitted in it. */
function photoHandle(cfg: MetaConfig) {
  let p: Promise<string> | null = null
  return () => (p ??= uploadSamplePhoto(cfg))
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)

  const admin = adminClient()
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in required' }, 401)

  const { businessId, action = 'refresh', kinds, templateId, standardKinds, names, params: newParams } = (await req.json().catch(() => ({}))) as {
    businessId?: string
    /** set_params: one entry per {{n}} */
    params?: string[]
    /** delete_unused: template names to delete from WhatsApp */
    names?: string[]
    templateId?: string
    action?: 'submit' | 'refresh' | 'standard' | 'submit_standard' | 'delete' | 'set_default' | 'set_followup_photo' | 'set_resend_photo' | 'delete_standard' | 'list_unused' | 'delete_unused' | 'import' | 'set_params'
    /** submit_standard / delete_standard: which standard templates (follow-up is optional, only when asked) */
    standardKinds?: TemplateKind[]
    kinds?: Array<'initial' | 'second' | 'followup'>
  }
  if (!businessId) return json({ error: 'businessId is required' }, 400)
  if (!(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)

  const cfg = await metaConfig(admin, businessId)
  // Agency accounts work with the shared template library (every business's custom templates)
  const agency = await isAgency(admin, user.id)
  if (!cfg.wabaId || !cfg.token) return json({ error: 'WhatsApp is not connected yet (WHATSAPP_WABA_ID / WHATSAPP_ACCESS_TOKEN missing)' }, 400)

  const getPhoto = photoHandle(cfg)
  const warnings: string[] = []

  // Old templates: the ones in WhatsApp that aren't in the app's template library (the library ones are in use)
  if (action === 'list_unused' || action === 'delete_unused') {
    if (!agency) return json({ error: 'Only the agency can remove templates' }, 403)
    const { data: lib } = await admin.from('whatsapp_templates').select('name')
    const keep = new Set((lib ?? []).map((t) => String(t.name)))
    if (action === 'list_unused') {
      try {
        const all = await listAllTemplates(cfg)
        const seen = new Set<string>()
        const unused = all.filter((t) => !keep.has(t.name) && !seen.has(t.name) && seen.add(t.name))
        return json({ unused })
      } catch (e) {
        return json({ error: `WhatsApp could not list the templates: ${errText(e)}` }, 400)
      }
    }
    const deleted: string[] = []
    const failed: string[] = []
    for (const name of [...new Set((names ?? []).map(String))]) {
      if (keep.has(name)) {
        failed.push(`${name} (in use)`)
        continue
      }
      try {
        await deleteTemplate(cfg, name)
        deleted.push(name)
      } catch (e) {
        failed.push(`${name}: ${errText(e)}`)
      }
    }
    return json({ deleted, failed })
  }

  // Delete a standard template from WhatsApp (agency only) — e.g. the optional marketing follow-up
  if (action === 'delete_standard') {
    if (!agency) return json({ error: 'Only the agency can delete templates' }, 403)
    const { data: ch } = await admin.from('business_channels').select('*').eq('business_id', businessId).maybeSingle()
    for (const t of STANDARD_TEMPLATES.filter((x) => standardKinds?.includes(x.kind))) {
      const name = (ch?.[t.col] as string) || (Deno.env.get(t.key) ?? '') || t.def
      try {
        await deleteTemplate(cfg, name)
      } catch (e) {
        return json({ error: `WhatsApp could not delete ${name}: ${errText(e)}` }, 400)
      }
    }
  }

  if (action === 'standard' || action === 'submit_standard' || action === 'delete_standard') {
    const { data: ch } = await admin.from('business_channels').select('*').eq('business_id', businessId).maybeSingle()
    const env = (k: string) => Deno.env.get(k) ?? ''
    const standard = []
    for (const t of STANDARD_TEMPLATES) {
      const name = (ch?.[t.col] as string) || env(t.key) || t.def
      try {
        let found = await findTemplateByName(cfg, name)
        // The standard follow-up is optional: only submitted when asked for (the default follow-up is a custom one)
        const wanted = standardKinds?.length ? standardKinds.includes(t.kind) : t.kind !== 'followup'
        if (!found && action === 'submit_standard' && wanted) {
          const header = t.kind.endsWith('_image') ? await getPhoto() : undefined
          const created = await createTemplate(cfg, name, t.body, STANDARD_EXAMPLE, header)
          found = { id: created.id, status: created.status, reason: null, language: cfg.lang, category: created.category }
        }
        standard.push({ kind: t.kind, name, status: found ? found.status : 'not_created', reason: found?.reason ?? null, category: found?.category ?? null })
      } catch (e) {
        standard.push({ kind: t.kind, name, status: 'failed', reason: errText(e), category: null })
      }
    }
    return json({ ok: true, standard })
  }

  if (action === 'submit') {
    const { data: b } = await admin.from('businesses').select('name, messaging').eq('id', businessId).single()
    if (!b) return json({ error: 'Business not found' }, 404)
    const m = (b.messaging ?? {}) as Messaging
    const vars = { businessName: m.businessName || b.name, ownerName: m.ownerFirstName || '' }
    const want = new Set(kinds?.length ? kinds : ['initial', 'followup'])

    const cat = (c?: string) => (c === 'utility' ? 'UTILITY' : 'MARKETING') as 'MARKETING' | 'UTILITY'
    const jobs: Array<{ kind: TemplateKind; source: string; name: string; category: 'MARKETING' | 'UTILITY'; buttons: TemplateButton[] }> = []
    if (want.has('initial') && m.waMessage) jobs.push({ kind: 'initial', source: m.waMessage, name: cleanName(m.waTemplateName), category: cat(m.waCategory), buttons: cleanButtons(m.waButtons) })
    // Second message = the photo message (Image header + text), sent one follow-up gap after the first
    if (want.has('second') && m.waSecondMessage) jobs.push({ kind: 'initial_image', source: m.waSecondMessage, name: cleanName(m.waSecondTemplateName), category: cat(m.waSecondCategory), buttons: cleanButtons(m.waSecondButtons) })
    if (want.has('followup') && m.waFollowUp) jobs.push({ kind: 'followup', source: m.waFollowUp, name: cleanName(m.waFollowUpTemplateName), category: cat(m.waFollowUpCategory), buttons: cleanButtons(m.waFollowUpButtons) })

    for (const job of jobs) {
      const built = buildTemplateBody(job.source, vars)
      const base = { business_id: businessId, language: cfg.lang, body: built.body, params: built.params, buttons: job.buttons }
      // One template per job: first message and follow-up are text only; the second message carries the photo.
      // Name comes from the business; generated if none was given.
      for (const kind of [job.kind]) {
        const name = job.name || templateName(businessId, kind)
        try {
          // Hand-typed placeholders ({{1}}, {customer_name}) can't be filled in; WhatsApp rejects them
          if (/\{\{\s*[^}]*\}\}|\{(?!\{)[^{}]*\}/.test(job.source.replace(/\{(first_name|review_link|business_name|owner_name|reception_name)\}/g, '')))
            throw new Error('Typed placeholders like {{1}} or {customer_name} are not allowed. Insert names with the buttons above the message box.')
          // The first message may skip the link (the second message and follow-up carry it)
          if (kind !== 'initial' && !built.params.includes('review_link')) throw new Error('The message must include the Review Link')
          const header = kind === 'initial_image' ? await getPhoto() : undefined
          const created = await createTemplate(cfg, name, built.body, built.example, header, job.category, job.buttons)
          await admin.from('whatsapp_templates').insert({ ...base, kind, name, status: created.status, category: created.category, meta_template_id: created.id })
        } catch (e) {
          await admin.from('whatsapp_templates').insert({ ...base, kind, name, status: 'failed', reason: errText(e) })
        }
      }
    }
  }

  // Delete a custom template (this business's own only): from WhatsApp first, then from the app
  if (action === 'delete') {
    let q = admin.from('whatsapp_templates').select('id, name, meta_template_id').eq('id', templateId ?? '')
    if (!agency) q = q.eq('business_id', businessId) // clients: only their own business's templates
    const { data: t } = await q.maybeSingle()
    if (!t) return json({ error: 'Template not found' }, 404)
    // Only delete in Meta if no other business row uses the same template name (the WhatsApp account is shared)
    const { count } = await admin.from('whatsapp_templates').select('id', { count: 'exact', head: true }).eq('name', t.name).neq('id', t.id)
    try {
      if (!count) await deleteTemplate(cfg, t.name, t.meta_template_id)
    } catch (e) {
      return json({ error: `WhatsApp could not delete it: ${errText(e)}` }, 400)
    }
    await admin.from('whatsapp_templates').delete().eq('id', t.id)
  }

  // Make one follow-up the default for all businesses (agency only); pressing it again on the default turns it off
  if (action === 'set_default') {
    if (!agency) return json({ error: 'Only the agency can set the default' }, 403)
    const { data: t } = await admin.from('whatsapp_templates').select('id, kind, is_default').eq('id', templateId ?? '').maybeSingle()
    if (!t) return json({ error: 'Template not found' }, 404)
    await admin.from('whatsapp_templates').update({ is_default: false }).eq('kind', t.kind).neq('id', t.id)
    await admin.from('whatsapp_templates').update({ is_default: !t.is_default }).eq('id', t.id)
  }

  // The photo template every business uses for its follow-ups (agency only); pressing it again turns it off
  if (action === 'set_followup_photo') {
    if (!agency) return json({ error: 'Only the agency can choose the follow-up template' }, 403)
    const { data: t } = await admin.from('whatsapp_templates').select('id, kind, followup_photo').eq('id', templateId ?? '').maybeSingle()
    if (!t) return json({ error: 'Template not found' }, 404)
    if (t.kind !== 'initial_image') return json({ error: 'Only a photo template can be used for photo follow-ups' }, 400)
    await admin.from('whatsapp_templates').update({ followup_photo: false }).neq('id', t.id).eq('followup_photo', true)
    await admin.from('whatsapp_templates').update({ followup_photo: !t.followup_photo }).eq('id', t.id)
  }

  // The photo template every business sends to old contacts (first message sent again); again = turn off
  if (action === 'set_resend_photo') {
    if (!agency) return json({ error: 'Only the agency can choose the old contacts template' }, 403)
    const { data: t } = await admin.from('whatsapp_templates').select('id, kind, resend_photo').eq('id', templateId ?? '').maybeSingle()
    if (!t) return json({ error: 'Template not found' }, 404)
    if (t.kind !== 'initial_image') return json({ error: 'Only a photo template can be used for old contacts' }, 400)
    await admin.from('whatsapp_templates').update({ resend_photo: false }).neq('id', t.id).eq('resend_photo', true)
    await admin.from('whatsapp_templates').update({ resend_photo: !t.resend_photo }).eq('id', t.id)
  }

  // Pull from WhatsApp: everything in the WhatsApp account that isn't in the library yet, shared by every business
  if (action === 'import') {
    if (!agency) return json({ error: 'Only the agency can pull templates from WhatsApp' }, 403)
    let all: Awaited<ReturnType<typeof listTemplatesFull>>
    try {
      all = await listTemplatesFull(cfg)
    } catch (e) {
      return json({ error: `WhatsApp could not list the templates: ${errText(e)}` }, 400)
    }
    // The 3 templates every business uses, and what each is for
    const ROLE: Record<string, { is_default?: boolean; resend_photo?: boolean; followup_photo?: boolean }> = {
      review_secs_op_s: { is_default: true },
      review_secs_op: { resend_photo: true },
      review_fol_of: { followup_photo: true },
    }
    const { data: lib } = await admin.from('whatsapp_templates').select('name')
    const have = new Set((lib ?? []).map((t) => String(t.name)))
    const rows: Record<string, unknown>[] = []
    for (const t of all) {
      if (!ROLE[t.name] || have.has(t.name) || !t.body) continue
      have.add(t.name)
      const kind = t.imageHeader ? 'initial_image' : /fol|remind/i.test(t.name) || /follow|remind/i.test(t.body) ? 'followup' : 'initial'
      rows.push({
        ...ROLE[t.name],
        business_id: null,
        kind,
        name: t.name,
        language: t.language,
        body: t.body,
        params: guessParams(t.body, kind !== 'initial'),
        status: t.status,
        reason: t.reason,
        meta_template_id: t.id,
        category: t.category,
        buttons: [],
      })
    }
    if (rows.length) {
      // only one template per role
      for (const r of rows) for (const f of ['is_default', 'resend_photo', 'followup_photo']) if (r[f]) await admin.from('whatsapp_templates').update({ [f]: false }).eq(f, true).eq('kind', String(r.kind))
      const { error } = await admin.from('whatsapp_templates').insert(rows)
      if (error) {
        const hint = /business_id/.test(error.message) ? ' Run supabase/migrations/20261217000002_shared_template_library.sql first.' : ''
        return json({ error: `Could not add the templates: ${error.message}.${hint}` }, 400)
      }
    }
    warnings.push(rows.length ? `Pulled ${rows.map((r) => r.name).join(', ')}` : 'review_secs_op_s, review_secs_op and review_fol_of are already in the library')
  }

  // What fills each {{n}} of a template (agency)
  if (action === 'set_params') {
    if (!agency) return json({ error: 'Only the agency can change a template' }, 403)
    const { data: t } = await admin.from('whatsapp_templates').select('id, body').eq('id', templateId ?? '').maybeSingle()
    if (!t) return json({ error: 'Template not found' }, 404)
    const n = [...String(t.body).matchAll(/\{\{(\d+)\}\}/g)].reduce((m, v) => Math.max(m, Number(v[1])), 0)
    const ok: ParamKey[] = ['first_name', 'review_link', 'business_name', 'owner_name', 'reception_name']
    const list = (newParams ?? []).map(String)
    if (list.length !== n || list.some((p) => !ok.includes(p as ParamKey))) return json({ error: `This template has ${n} value${n === 1 ? '' : 's'} to fill` }, 400)
    await admin.from('whatsapp_templates').update({ params: list }).eq('id', t.id)
  }

  // Check every template that isn't final yet (also runs right after submit)
  let openQ = admin
    .from('whatsapp_templates')
    .select('id, name')
    .or('status.in.(not_created,pending,paused),and(status.eq.approved,category.is.null)')
  if (!agency) openQ = openQ.eq('business_id', businessId)
  const { data: open } = await openQ
  for (const t of open ?? []) {
    try {
      const found = await findTemplateByName(cfg, t.name)
      if (found) {
        await admin.from('whatsapp_templates').update({ status: found.status, reason: found.reason, meta_template_id: found.id, language: found.language, category: found.category }).eq('id', t.id)
      }
    } catch (e) {
      warnings.push(errText(e))
    }
  }

  let listQ = admin.from('whatsapp_templates').select(COLS).order('created_at', { ascending: false }).limit(agency ? 200 : 30)
  if (!agency) listQ = listQ.eq('business_id', businessId)
  const { data: rows } = await listQ
  return json({ ok: true, templates: rows ?? [], warnings: [...new Set(warnings)] })
})
