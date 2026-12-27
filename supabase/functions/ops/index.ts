// supabase/functions/ops/index.ts
// Master dashboard (/master) and the steps on the Business page (/business/steps/…).
// The one login in ops_owner may do everything. "All businesses" logins (employees) work on the steps of a client: client,
// stage, section-done, client-save, messages. The overview, the master list and WhatsApp's approval stay with the owner.
// POST (signed in):
//   { action: 'overview' }                          all clients: how far each section is, flags, stuck steps
//   { action: 'client', businessId, fresh? }        one client: every step with its stage, what the system sees, messages
//   { action: 'stage', businessId, stepId, stage }  Done / WIP / Stuck / not started ('system' = let the system decide)
//   { action: 'section-done', businessId, section } marks the open steps of a section done
//   { action: 'pending-add', businessId, title, due? } · 'pending-done' { id, done } · 'pending-delete' { id }   what the client must send
//   { action: 'client-save', businessId, contact }  name, email, phone, citations
//   { action: 'master' }                            the master list (sections + steps), the same for every client
//   { action: 'step-save', step } · 'step-delete' { id } · 'order' { ids } · 'section-save' { section } · 'section-order' { keys }
//   { action: 'draft', businessId, kind, channel }  the message, written from the client's numbers
//   { action: 'send' | 'schedule', businessId, stepId, kind, channel, to, subject, body, sendAt?, repeat? }
//       send: email now (WhatsApp by hand opens in the app) · schedule: goes out by itself, once or every week / month
//   { action: 'unschedule', id }
//   { action: 'wa-status' } · { action: 'wa-submit' }   WhatsApp's approval of the two client messages
// POST with x-cron-secret { action: 'cron' } (planner, every hour): sends what is due, reads Google profiles again (each
//   once a day) and writes down the steps that got done. Replies at once and works in the background.
// Secrets: CRON_SECRET, GMAIL_USER, GMAIL_APP_PASSWORD, WHATSAPP_* (the platform's number). Verify JWT: off.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { adminClient, getUser } from '../_shared/supabase.ts'
import { json, preflight, safeEqual } from '../_shared/http.ts'
import { gbp } from '../_shared/gbp.ts'
import { sendGmail } from '../_shared/email.ts'
import { INFO, location, readLocation } from '../_shared/onboarding.ts'
import { loadLogic } from '../_shared/logic.ts'
import { istDate, postWeekdays } from '../_shared/plan.ts'
import { createTemplate, findTemplateByName, type MetaConfig } from '../_shared/waTemplates.ts'
import { check, dueAt, monthStart, pendingState, periodOf, stageOf, weekStart, type Client, type Progress, type Repeat, type Result, type Seen, type Stage } from '../_shared/opsRules.ts'

// deno-lint-ignore no-explicit-any
type Any = any
class Stop extends Error {}
const DAY = 86_400_000
const APP = () => (Deno.env.get('APP_URL') || 'https://review.localocto.com').replace(/\/+$/, '')
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)
const clip = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n)
const must = <T>(r: { data: T; error: Any }): T => {
  if (r.error) throw new Stop(/ops_|schema cache|does not exist/.test(r.error.message) ? 'Run the SQL of the Master dashboard first (20261227000004, 20261228000002)' : r.error.message)
  return r.data
}

interface Step {
  id: string
  key: string | null
  section: string
  grp: string
  title: string
  position: number
  enabled: boolean
  repeat: Repeat
  video: string
  how: string
  /** Must be done by this day of the month / two weeks / week, or days after the client was added */
  deadline: number | null
}
interface Section {
  key: string
  title: string
  position: number
  days: number | null
  enabled: boolean
}
const STEP_COLS = 'id, key, section, grp, title, position, enabled, repeat, video, how, deadline'

async function master(admin: SupabaseClient) {
  const [a, b] = await Promise.all([admin.from('ops_sections').select('key, title, position, days, enabled').order('position'), admin.from('ops_steps').select(STEP_COLS).is('deleted_at', null).order('position').order('created_at')])
  return { sections: must(a) as Section[], steps: must(b) as Step[] }
}

/* ---------------- what the system knows ---------------- */

async function facts(admin: SupabaseClient, now: number): Promise<Map<string, Any>> {
  const rows = must(await admin.rpc('ops_facts', { p_week: new Date(weekStart(now)).toISOString(), p_month: new Date(monthStart(now)).toISOString() })) as { business_id: string; facts: Any }[]
  return new Map((rows ?? []).map((r) => [r.business_id, r.facts]))
}
/** Google posts that should be out by now this week (Rules → Posts), or null when automatic posting is off */
async function postPlan(admin: SupabaseClient, id: string, f: Any, now: number): Promise<number | null> {
  if (f.auto?.Posts !== true) return null
  const P = (await loadLogic(admin, id)).posts
  const t = istDate(new Date(now))
  const today = (t.dow + 6) % 7
  return postWeekdays(id, weekStart(now), P).filter((dow) => {
    const i = (dow + 6) % 7
    return i < today || (i === today && t.hour >= P.hour + 1)
  }).length
}
/** Looks at the Google profile: description, categories, services, attributes, website, photos and videos. */
async function lookAtGoogle(admin: SupabaseClient, businessId: string): Promise<Client['google']> {
  const loc = await location(admin, businessId)
  if (!loc) return null
  const [l, at, { data: conn }] = await Promise.all([
    readLocation(loc),
    gbp(loc.token, `${INFO}/${loc.name}/attributes`).catch(() => ({})) as Promise<Any>,
    admin.from('google_connections').select('account_name').eq('business_id', businessId).maybeSingle(),
  ])
  let photos = 0
  let videos = 0
  if (conn?.account_name) {
    let page = ''
    for (let n = 0; n < 10; n++) {
      const r = (await gbp(loc.token, `https://mybusiness.googleapis.com/v4/${conn.account_name}/${loc.name}/media?pageSize=100${page ? `&pageToken=${page}` : ''}`)) as Any
      for (const m of (r.mediaItems ?? []) as Any[]) m.mediaFormat === 'VIDEO' ? videos++ : photos++
      page = r.nextPageToken ?? ''
      if (!page) break
    }
  }
  const services = (l.serviceItems ?? []) as Any[]
  const attrs = (at.attributes ?? []) as Any[]
  const social = (a: Any) => /url_(facebook|instagram|linkedin|youtube|twitter|tiktok|pinterest)/.test(String(a.name ?? a.attributeId ?? ''))
  return {
    description: !!String(l.profile?.description ?? '').trim(),
    categories: (l.categories?.primaryCategory ? 1 : 0) + ((l.categories?.additionalCategories ?? []) as Any[]).length,
    services: services.length,
    described: services.filter((s) => String(s.freeFormServiceItem?.label?.description ?? s.structuredServiceItem?.description ?? '').trim()).length,
    attributes: attrs.filter((a) => !social(a)).length,
    socials: attrs.filter(social).length,
    website: String(l.websiteUri ?? ''),
    photos,
    videos,
  }
}
async function refreshGoogle(admin: SupabaseClient, businessId: string) {
  // The time is kept also when it fails, so one broken client isn't tried again and again
  const google = await lookAtGoogle(admin, businessId).catch((e) => (console.error('ops google', businessId, String(e)), undefined))
  await admin.from('ops_clients').upsert({ business_id: businessId, google_at: new Date().toISOString(), ...(google === undefined ? {} : { google }) }, { onConflict: 'business_id' })
}

/* ---------------- stages ---------------- */

interface Out extends Omit<Result, 'stage'> {
  id: string
  stage: Result['stage'] | 'idle' // idle = nothing to do, not counted
  due: string | null
  late: boolean
  text: string
  to: string
}
const clientOf = (row: Any): Client => ({ citations: row?.citations ?? null, google: row?.google ?? null })

async function progress(admin: SupabaseClient, ids: string[] | null, steps: Step[], now: number) {
  // Only this week's / month's rows (and the ones that count once), page by page
  const periods = [...new Set(steps.map((s) => periodOf(s.repeat, now)))]
  const out = new Map<string, Progress>()
  for (let from = 0; ; from += 1000) {
    let q = admin.from('ops_progress').select('business_id, step_id, period, stage, by, note, at').in('period', periods).order('business_id').order('step_id').order('period').range(from, from + 999)
    if (ids) q = q.in('business_id', ids)
    const rows = (must(await q) ?? []) as Any[]
    for (const r of rows) out.set(`${r.business_id}|${r.step_id}|${r.period}`, r)
    if (rows.length < 1000) return out
  }
}
/** Every step of one client; `write` collects steps seen done for the first time. */
function stages(businessId: string, steps: Step[], f: Any, c: Client, plan: number | null, prog: Map<string, Progress>, open: Any[], now: number, write: Any[]): Out[] {
  const start = new Date(f.onboarding?.started ?? f.created_at).getTime()
  const by = (due: number | null, busy: boolean) => ({ due: due && busy ? new Date(due - 1).toISOString() : null, late: !!due && busy && now >= due })
  return steps.map((s) => {
    if (s.key === 'gro_pending') {
      const p = pendingState(open)
      return { id: s.id, stage: p.stage, by: null, at: null, who: '', text: p.text, to: '', ...by(p.due, true) }
    }
    const period = periodOf(s.repeat, now)
    const mine = prog.get(`${businessId}|${s.id}|${period}`)
    const seen: Seen = s.key ? check(s.key, f, c, plan, now) : null
    const r = stageOf(s.repeat, seen, mine, now)
    if (r.record) write.push({ business_id: businessId, step_id: s.id, period, stage: 'done', by: 'auto', at: r.record })
    return { id: s.id, stage: r.stage, by: r.by, at: r.at, who: r.who ?? '', text: seen?.text ?? '', to: seen?.to ?? '', ...by(dueAt(s.repeat, s.deadline, start, now), r.stage !== 'done' && r.stage !== 'ok') }
  })
}
async function keep(admin: SupabaseClient, write: Any[]) {
  if (write.length) {
    const { error } = await admin.from('ops_progress').upsert(write, { onConflict: 'business_id,step_id,period' })
    if (error) console.error('ops keep', error.message)
  }
}
const weekly = (f: Any, msgs: Any[], id: string) => ({ ...f, weekly_mail: msgs.some((m) => m.business_id === id && m.kind === 'weekly' && m.repeat === 'week' && m.status === 'scheduled') })

/** Days left (or late, negative) for a section that has a time limit */
const dueIn = (s: Section, f: Any, now: number) => (s.days ? Math.ceil((new Date(f.onboarding?.started ?? f.created_at).getTime() + s.days * DAY - now) / DAY) : null)

async function overview(admin: SupabaseClient, now: number) {
  const { sections, steps } = await master(admin)
  const on = sections.filter((s) => s.enabled)
  const list = steps.filter((s) => s.enabled && on.some((x) => x.key === s.section))
  const [F, prog, c, m, w] = await Promise.all([facts(admin, now), progress(admin, null, list, now), admin.from('ops_clients').select('business_id, citations, google, google_at').limit(1000), admin.from('ops_messages').select('business_id, kind, repeat, status').eq('status', 'scheduled').limit(1000), admin.from('ops_pending').select('business_id, due_on').is('done_at', null).limit(1000)])
  const waits = (must(w) ?? []) as Any[]
  const clients = new Map(((must(c) ?? []) as Any[]).map((r) => [r.business_id, r]))
  const msgs = (must(m) ?? []) as Any[]
  const write: Any[] = []
  const rows = await Promise.all(
    [...F].map(async ([id, raw]) => {
      const f = weekly(raw, msgs, id)
      const st = stages(id, list, f, clientOf(clients.get(id)), await postPlan(admin, id, f, now), prog, waits.filter((x) => x.business_id === id), now, write)
      const by = new Map(st.map((x) => [x.id, x]))
      return {
        id,
        name: f.name,
        logo: f.logo,
        added: f.created_at,
        sections: on.map((s) => {
          const mine = list.filter((x) => x.section === s.key).map((x) => by.get(x.id)!).filter((x) => x.stage !== 'idle')
          const done = mine.filter((x) => x.stage === 'done' || x.stage === 'ok').length
          return { key: s.key, total: mine.length, done, flags: mine.filter((x) => x.stage === 'flag').length, stuck: mine.filter((x) => x.stage === 'stuck').length, late: mine.filter((x) => x.late).length, due: done < mine.length ? dueIn(s, f, now) : null }
        }),
      }
    }),
  )
  await keep(admin, write)
  return { sections: on, clients: rows.sort((a, b) => a.name.localeCompare(b.name)) }
}

async function client(admin: SupabaseClient, id: string, fresh: boolean, now: number) {
  const { data: row0 } = await admin.from('ops_clients').select('google_at').eq('business_id', id).maybeSingle()
  if (fresh || !row0?.google_at || now - new Date(row0.google_at).getTime() > DAY) await refreshGoogle(admin, id)
  const { sections, steps } = await master(admin)
  const on = sections.filter((s) => s.enabled)
  const list = steps.filter((s) => s.enabled && on.some((x) => x.key === s.section))
  const [F, prog, c, m, w] = await Promise.all([
    facts(admin, now),
    progress(admin, [id], list, now),
    admin.from('ops_clients').select('*').eq('business_id', id).maybeSingle(),
    admin.from('ops_messages').select('id, business_id, step_id, kind, channel, recipient, subject, repeat, status, send_at, sent_at, error').eq('business_id', id).order('created_at', { ascending: false }).limit(60),
    admin.from('ops_pending').select('id, title, due_on, added_by, done_at, created_at').eq('business_id', id).order('due_on', { nullsFirst: false }).order('created_at').limit(300),
  ])
  const raw = F.get(id)
  if (!raw) throw new Stop('Client not found')
  const row = must(c) as Any
  const msgs = (must(m) ?? []) as Any[]
  const f = weekly(raw, msgs, id)
  const write: Any[] = []
  const items = (must(w) ?? []) as Any[]
  const out = stages(id, list, f, clientOf(row), await postPlan(admin, id, f, now), prog, items.filter((x) => !x.done_at), now, write)
  await keep(admin, write)
  const am = f.am?.report
  return {
    id,
    name: f.name,
    logo: f.logo,
    added: f.created_at,
    googleAt: row?.google_at ?? null,
    pending: f.setup_pending === true, // onboarding still running
    sections: on.map((s) => ({ ...s, due: dueIn(s, f, now) })),
    steps: list,
    stages: out,
    contact: { name: row?.contact_name ?? '', email: row?.email || (am?.to === 'people' ? ((am.emails ?? [])[0] ?? '') : ''), phone: row?.phone ?? '', citations: row?.citations ?? null },
    messages: msgs,
    items, // pending from client
  }
}

/* ---------------- messages ---------------- */

type Kind = 'weekly' | 'reviews' | 'report' | 'photos'
const KINDS: Kind[] = ['weekly', 'reviews', 'report', 'photos']
/** WhatsApp only lets a business start a chat with a message it approved before: these two, sent when scheduled. */
const WA: Partial<Record<Kind, { name: string; body: string; example: string[] }>> = {
  reviews: { name: 'localocto_client_reviews', body: 'Hi {{1}}, new Google reviews for {{2}} in the last 30 days: {{3}}. Please send us this week’s customers so we can ask them for a review. Thank you!', example: ['Priya', 'Sharma Dental Clinic', '2'] },
  photos: { name: 'localocto_client_photos', body: 'Hi {{1}}, we need a few new photos of {{2}} for Google and social media. Please upload them from your phone here: {{3}} Thank you!', example: ['Priya', 'Sharma Dental Clinic', 'https://review.localocto.com/upload/example'] },
}
const waConfig = () => ({
  meta: { wabaId: Deno.env.get('WHATSAPP_WABA_ID') ?? '', token: Deno.env.get('WHATSAPP_ACCESS_TOKEN') ?? '', version: Deno.env.get('WHATSAPP_API_VERSION') || 'v23.0', lang: Deno.env.get('WHATSAPP_TEMPLATE_LANG') || 'en' } as MetaConfig,
  phoneId: Deno.env.get('WHATSAPP_PHONE_NUMBER_ID') ?? '',
})
async function waStatus() {
  const { meta } = waConfig()
  if (!meta.wabaId || !meta.token) return { reviews: 'off', photos: 'off' }
  const one = async (k: Kind) => (await findTemplateByName(meta, WA[k]!.name))?.status ?? 'not_created'
  const [reviews, photos] = await Promise.all([one('reviews'), one('photos')])
  return { reviews, photos }
}

/** The message, from the client's numbers. params = the values for the approved WhatsApp message. */
async function draft(admin: SupabaseClient, id: string, kind: Kind, now: number) {
  const [{ data: b }, { data: c }] = await Promise.all([admin.from('businesses').select('name, public_key').eq('id', id).maybeSingle(), admin.from('ops_clients').select('contact_name').eq('business_id', id).maybeSingle()])
  if (!b) throw new Stop('Client not found')
  const name = String(b.name)
  const who = String(c?.contact_name ?? '').trim()
  const hi = `Hi${who ? ` ${who.split(/\s+/)[0]}` : ''},`
  const since = new Date(now - (kind === 'weekly' ? 7 : 30) * DAY).toISOString()
  const n = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0
  const count = (t: string) => admin.from(t).select('id', { count: 'exact', head: true }).eq('business_id', id)
  const reviews = await n(count('reviews').gte('review_created_at', since))
  const upload = b.public_key ? `${APP()}/upload/${b.public_key}` : ''
  if (kind === 'reviews')
    return { subject: `${name}: we need more Google reviews`, body: `${hi}\n\n${name} got ${reviews} new Google review${reviews === 1 ? '' : 's'} in the last 30 days. Businesses that rank well get several every week.\n\nPlease send us this week's customers (name and phone number), and we will ask them for a review.\n\nThank you,\nLocal Octo`, params: [who.split(/\s+/)[0] || 'there', name, String(reviews)], needed: reviews < 5 }
  if (kind === 'photos') {
    const recent = await n(count('business_photos').neq('source', 'gbp').gte('created_at', new Date(now - 14 * DAY).toISOString()))
    return { subject: `${name}: we need new photos`, body: `${hi}\n\nWe need a few new photos of ${name} for Google and social media: your team, your work, your place.\n\n${upload ? `Upload them from your phone here: ${upload}\n\n` : ''}Thank you,\nLocal Octo`, params: [who.split(/\s+/)[0] || 'there', name, upload || APP()], needed: recent === 0 }
  }
  const [posts, social, photos, videos, blogs, faqs, replies] = await Promise.all([
    n(count('business_posts').eq('status', 'published').gte('published_at', since)),
    n(count('social_posts').in('status', ['published', 'partial']).gte('published_at', since)),
    n(count('business_photos').gte('gbp_uploaded_at', since)),
    n(count('business_videos').eq('status', 'posted').gte('updated_at', since)),
    n(count('blog_posts').gte('published_at', since).lte('published_at', new Date(now).toISOString())),
    n(count('faqs').gte('created_at', since)),
    n(count('reviews').eq('reply_source', 'app').gte('reply_at', since)),
  ])
  const lines = ([['Google posts', posts], ['Social media posts', social], ['Photos added to Google', photos], ['Videos', videos], ['Blog articles', blogs], ['FAQs', faqs], ['Review replies', replies], ['New Google reviews', reviews]] as [string, number][]).filter(([, v]) => v > 0).map(([k, v]) => `- ${k}: ${v}`)
  const work = lines.length ? lines.join('\n') : '- Your profile was checked and is up to date.'
  if (kind === 'weekly') return { subject: `${name}: work done this week`, body: `${hi}\n\nHere is what we did for ${name} in the last 7 days:\n\n${work}\n\nReply to this email if you want anything added or changed.\n\nThank you,\nLocal Octo`, params: [], needed: true }
  const { data: au } = await admin.from('business_audits').select('report').eq('business_id', id).order('created_at', { ascending: false }).limit(1).maybeSingle()
  const rank = Number((au?.report as Any)?.searchRank)
  const rankLine = Number.isFinite(rank) && rank > 0 ? `\n\nGoogle Maps ranking: ${rank > 20 ? 'below 20' : `#${rank}`} on average for your main keywords.` : ''
  return { subject: `${name}: your monthly report`, body: `${hi}\n\nHere is your report for the last 30 days:\n\n${work}${rankLine}\n\nReply to this email with any questions.\n\nThank you,\nLocal Octo`, params: [], needed: true }
}

const htmlOf = (body: string) =>
  `<div style="font:16px/1.6 Arial,Helvetica,sans-serif;color:#15151d;max-width:600px">${body
    .split(/\n\s*\n/)
    .map((p) => {
      const l = p.split('\n')
      const link = (s: string) => esc(s).replace(/https:\/\/[^\s<]+/g, (u) => `<a href="${u}" style="color:#7e22b8">${u}</a>`)
      return l.every((x) => x.startsWith('- ')) ? `<ul style="margin:0 0 16px;padding-left:20px">${l.map((x) => `<li>${link(x.slice(2))}</li>`).join('')}</ul>` : `<p style="margin:0 0 16px">${l.map(link).join('<br>')}</p>`
    })
    .join('')}</div>`
async function sendEmail(to: string[], subject: string, body: string) {
  const user = Deno.env.get('GMAIL_USER') ?? ''
  const pass = (Deno.env.get('GMAIL_APP_PASSWORD') ?? '').replace(/\s/g, '')
  if (!user || !pass) throw new Stop('Email is not set up (GMAIL_USER, GMAIL_APP_PASSWORD)')
  for (const t of to) {
    const r = await sendGmail({ user, pass, from: Deno.env.get('GMAIL_FROM') || undefined }, { to: t, fromName: 'Local Octo', subject, text: body, html: htmlOf(body) })
    if (!r.ok) throw new Stop(r.error || 'The email could not be sent')
  }
}
/** 10 digits = India */
const waNumber = (p: string) => {
  const d = p.replace(/\D/g, '').replace(/^0+/, '')
  return d.length === 10 ? `91${d}` : d
}
async function sendWhatsApp(to: string, kind: Kind, params: string[]) {
  const { meta, phoneId } = waConfig()
  const t = WA[kind]
  if (!t) throw new Stop('This message can only go by email')
  if (!meta.token || !phoneId) throw new Stop('WhatsApp is not set up')
  const res = await fetch(`https://graph.facebook.com/${meta.version}/${phoneId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${meta.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: waNumber(to), type: 'template', template: { name: t.name, language: { code: meta.lang }, components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] } }),
    signal: AbortSignal.timeout(25_000),
  })
  const body = (await res.json().catch(() => ({}))) as Any
  if (!res.ok) throw new Stop(`WhatsApp: ${body?.error?.message ?? res.status}`)
}
const emailsOf = (to: unknown) => {
  const l = String(to ?? '').split(/[\s,;]+/).filter(Boolean)
  if (!l.length || l.length > 5 || l.some((e) => !emailOk(e))) throw new Stop('Enter a valid email address (up to 5, with commas)')
  return l
}
async function markSent(admin: SupabaseClient, businessId: string, stepId: string | null, at: string) {
  if (!stepId) return
  const { data: s } = await admin.from('ops_steps').select('repeat').eq('id', stepId).maybeSingle()
  if (s) await admin.from('ops_progress').upsert({ business_id: businessId, step_id: stepId, period: periodOf(s.repeat, Date.parse(at)), stage: 'done', by: 'auto', note: 'sent', at }, { onConflict: 'business_id,step_id,period' })
}
const nextTime = (iso: string, repeat: string, now: number) => {
  const d = new Date(iso)
  do {
    if (repeat === 'week') d.setUTCDate(d.getUTCDate() + 7)
    else {
      // Same day next month (the 31st becomes the last day)
      const day = d.getUTCDate()
      d.setUTCDate(1)
      d.setUTCMonth(d.getUTCMonth() + 1)
      d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()))
    }
  } while (d.getTime() <= now)
  return d.toISOString()
}

/** Scheduled messages whose time has come. Each is claimed first, so it can never go out twice. */
async function sendDue(admin: SupabaseClient) {
  const now = Date.now()
  const { data } = await admin.from('ops_messages').select('id').eq('status', 'scheduled').lte('send_at', new Date(now).toISOString()).order('send_at').limit(40)
  let sent = 0
  for (const { id } of (data ?? []) as Any[]) {
    const { data: got } = await admin.from('ops_messages').update({ status: 'sending' }).eq('id', id).eq('status', 'scheduled').select('*')
    const m = (got ?? [])[0] as Any
    if (!m) continue
    const at = new Date().toISOString()
    let end: Any = { status: 'sent', sent_at: at, error: null }
    try {
      const d = await draft(admin, m.business_id, m.kind, now)
      if (m.repeat !== 'none' && !d.needed) end = { status: 'skipped', sent_at: at, error: 'Not needed this time' }
      else {
        if (m.channel === 'email') await sendEmail(emailsOf(m.recipient), m.subject || d.subject, m.body || d.body)
        else await sendWhatsApp(m.recipient, m.kind, d.params)
        await markSent(admin, m.business_id, m.step_id, at)
        sent++
      }
    } catch (e) {
      console.error('ops message', id, String(e))
      end = { status: 'failed', error: (e instanceof Error ? e.message : String(e)).slice(0, 300) }
    }
    await admin.from('ops_messages').update(end).eq('id', id)
    if (m.repeat !== 'none') await admin.from('ops_messages').insert({ business_id: m.business_id, step_id: m.step_id, kind: m.kind, channel: m.channel, recipient: m.recipient, subject: '', body: '', repeat: m.repeat, send_at: nextTime(m.send_at, m.repeat, now) })
  }
  return sent
}

async function cron(admin: SupabaseClient) {
  const sent = await sendDue(admin)
  const stop = Date.now() + 90_000
  const [{ data: conns }, { data: seen }] = await Promise.all([admin.from('google_connections').select('business_id').not('location_name', 'is', null).limit(1000), admin.from('ops_clients').select('business_id, google_at').limit(1000)])
  const at = new Map(((seen ?? []) as Any[]).map((r) => [r.business_id, r.google_at ? Date.parse(r.google_at) : 0]))
  const old = ((conns ?? []) as Any[]).map((c) => String(c.business_id)).filter((id) => Date.now() - (at.get(id) ?? 0) > 22 * 3_600_000).sort((a, b) => (at.get(a) ?? 0) - (at.get(b) ?? 0))
  let looked = 0
  for (const id of old.slice(0, 20)) {
    if (Date.now() > stop) break
    await refreshGoogle(admin, id)
    looked++
  }
  const o = await overview(admin, Date.now()) // writes down what got done, with its time
  return { sent, looked, clients: o.clients.length }
}

/* ---------------- requests ---------------- */

const EMPLOYEE = ['client', 'stage', 'section-done', 'client-save', 'draft', 'send', 'schedule', 'unschedule', 'wa-status', 'pending-add', 'pending-done', 'pending-delete']

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const input = (await req.json().catch(() => ({}))) as Any

  const secret = Deno.env.get('CRON_SECRET') ?? ''
  const given = req.headers.get('x-cron-secret')
  if (given) {
    if (!secret || !safeEqual(given, secret)) return json({ error: 'Not allowed' }, 401)
    const work = cron(admin)
      .then((r) => (console.log('ops', JSON.stringify(r)), r))
      .catch((e) => (console.error('ops', String(e)), { error: String(e) }))
    const rt = (globalThis as Any).EdgeRuntime
    if (rt?.waitUntil) {
      rt.waitUntil(work)
      return json({ started: true }, 202)
    }
    return json(await work)
  }

  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in again' }, 401)
  const { data: owner, error: ownerErr } = await admin.from('ops_owner').select('user_id').eq('user_id', user.id).maybeSingle()
  if (ownerErr) return json({ error: 'Run the SQL 20261227000004 first' }, 500)
  let who = '' // an employee's name, kept with the steps they set
  if (!owner) {
    const [{ data: perm }, { data: me }] = await Promise.all([admin.from('user_permissions').select('all_businesses, permissions').eq('user_id', user.id).maybeSingle(), admin.from('profiles').select('full_name, email').eq('id', user.id).maybeSingle()])
    const business = (perm?.permissions as Any)?.business
    const look = input.action === 'client' || input.action === 'draft' || input.action === 'wa-status'
    if (perm?.all_businesses !== true || !(look ? ['view', 'edit'] : ['edit']).includes(business) || !EMPLOYEE.includes(input.action)) return json({ error: 'Not allowed' }, 403)
    who = clip(me?.full_name || String(me?.email ?? '').split('@')[0] || 'Employee', 60)
  }

  try {
    const now = Date.now()
    const id = String(input.businessId ?? '')
    switch (input.action) {
      case 'overview':
        return json(await overview(admin, now))
      case 'client':
        return json(await client(admin, id, input.fresh === true, now))
      case 'stage': {
        const s = must(await admin.from('ops_steps').select('id, repeat').eq('id', String(input.stepId)).maybeSingle()) as Any
        if (!s) throw new Stop('Step not found')
        const at = { business_id: id, step_id: s.id, period: periodOf(s.repeat, now) }
        if (input.stage === 'system') must(await admin.from('ops_progress').delete().match(at))
        else if ((['todo', 'wip', 'stuck', 'done'] as Stage[]).includes(input.stage)) must(await admin.from('ops_progress').upsert({ ...at, stage: input.stage, by: 'you', note: who, at: new Date(now).toISOString() }, { onConflict: 'business_id,step_id,period' }))
        else throw new Stop('Unknown stage')
        return json({ ok: true })
      }
      case 'section-done': {
        const c = await client(admin, id, false, now)
        const open = c.steps.filter((s) => s.section === input.section && !['done', 'ok'].includes(c.stages.find((x) => x.id === s.id)!.stage))
        if (open.length) must(await admin.from('ops_progress').upsert(open.map((s) => ({ business_id: id, step_id: s.id, period: periodOf(s.repeat, now), stage: 'done', by: 'you', note: who, at: new Date(now).toISOString() })), { onConflict: 'business_id,step_id,period' }))
        return json({ ok: true })
      }
      case 'pending-add': {
        const title = clip(input.title, 200)
        const due = String(input.due ?? '')
        if (!title) throw new Stop('Write what is pending')
        if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due)))) throw new Stop('Choose a valid date')
        must(await admin.from('ops_pending').insert({ business_id: id, title, due_on: due || null, added_by: who }))
        return json({ ok: true })
      }
      case 'pending-done':
        must(await admin.from('ops_pending').update({ done_at: input.done === false ? null : new Date(now).toISOString() }).eq('id', String(input.id)).eq('business_id', id))
        return json({ ok: true })
      case 'pending-delete':
        must(await admin.from('ops_pending').delete().eq('id', String(input.id)).eq('business_id', id))
        return json({ ok: true })
      case 'client-save': {
        const c = input.contact ?? {}
        const n = c.citations === null || c.citations === '' || c.citations === undefined ? null : Math.max(0, Math.round(Number(c.citations)))
        if (n !== null && !Number.isFinite(n)) throw new Stop('Citations must be a number')
        if (clip(c.email, 400)) emailsOf(c.email)
        must(await admin.from('ops_clients').upsert({ business_id: id, contact_name: clip(c.name, 80), email: clip(c.email, 400), phone: clip(c.phone, 20), citations: n }, { onConflict: 'business_id' }))
        return json({ ok: true })
      }

      /* the master list */
      case 'master':
        return json(await master(admin))
      case 'step-save': {
        const x = input.step ?? {}
        const row = { title: clip(x.title, 120), grp: clip(x.grp, 60), section: String(x.section), enabled: x.enabled !== false, repeat: String(x.repeat), video: clip(x.video, 600), how: clip(x.how, 3000) }
        if (!row.title) throw new Stop('Give the step a name')
        const most = ({ once: 365, month: 31, two_weeks: 14, week: 7 } as Any)[row.repeat] ?? 0
        const day = Math.round(Number(x.deadline))
        if (x.deadline !== undefined) Object.assign(row, { deadline: day >= 1 && most ? Math.min(day, most) : null })
        if (x.id) {
          // How often a step the system checks comes back is part of the check
          const old = must(await admin.from('ops_steps').select('key').eq('id', x.id).maybeSingle()) as Any
          const { repeat, ...rest } = row
          must(await admin.from('ops_steps').update(old?.key ? rest : row).eq('id', x.id))
        } else {
          const { data: last } = await admin.from('ops_steps').select('position').eq('section', row.section).order('position', { ascending: false }).limit(1).maybeSingle()
          must(await admin.from('ops_steps').insert({ ...row, position: (last?.position ?? 0) + 1 }))
        }
        return json(await master(admin))
      }
      case 'step-delete':
        must(await admin.from('ops_steps').update({ deleted_at: new Date().toISOString() }).eq('id', String(input.id)))
        return json(await master(admin))
      case 'order':
        for (const [n, x] of ((input.ids ?? []) as string[]).slice(0, 200).entries()) must(await admin.from('ops_steps').update({ position: n + 1 }).eq('id', x))
        return json({ ok: true })
      case 'section-save': {
        const x = input.section ?? {}
        const days = x.days === null || x.days === '' || x.days === undefined ? null : Math.min(365, Math.max(1, Math.round(Number(x.days)) || 1))
        if (!clip(x.title, 60)) throw new Stop('Give the part a name')
        must(await admin.from('ops_sections').update({ title: clip(x.title, 60), enabled: x.enabled !== false, days }).eq('key', String(x.key)))
        return json(await master(admin))
      }
      case 'section-order':
        for (const [n, k] of ((input.keys ?? []) as string[]).slice(0, 50).entries()) must(await admin.from('ops_sections').update({ position: n + 1 }).eq('key', k))
        return json({ ok: true })

      /* messages */
      case 'draft': {
        if (!KINDS.includes(input.kind)) throw new Stop('Unknown message')
        const d = await draft(admin, id, input.kind, now)
        // What WhatsApp sends when it is scheduled: the approved words
        const wa = WA[input.kind as Kind]
        return json({ subject: d.subject, body: d.body, whatsapp: wa ? d.params.reduce((t, p, k) => t.replace(`{{${k + 1}}}`, p), wa.body) : '' })
      }
      case 'send':
      case 'schedule': {
        const { kind, channel } = input
        if (!KINDS.includes(kind) || !['email', 'whatsapp'].includes(channel) || (channel === 'whatsapp' && !WA[kind as Kind])) throw new Stop('Unknown message')
        const to = channel === 'email' ? emailsOf(input.to).join(', ') : waNumber(String(input.to ?? ''))
        if (channel === 'whatsapp' && (to.length < 11 || to.length > 15)) throw new Stop('Enter the WhatsApp number')
        const row = { business_id: id, step_id: input.stepId || null, kind, channel, recipient: to, subject: clip(input.subject, 200), body: String(input.body ?? '').trim().slice(0, 6000) }
        if (input.action === 'send') {
          if (channel !== 'email') throw new Stop('WhatsApp opens in the app when you send it by hand')
          if (!row.subject || !row.body) throw new Stop('Write a subject and a message')
          await sendEmail(emailsOf(to), row.subject, row.body)
          const at = new Date().toISOString()
          must(await admin.from('ops_messages').insert({ ...row, status: 'sent', send_at: at, sent_at: at }))
          await markSent(admin, id, row.step_id, at)
          return json({ ok: true })
        }
        const t = Date.parse(String(input.sendAt ?? ''))
        if (!Number.isFinite(t) || t < now - 60_000 || t > now + 366 * DAY) throw new Stop('Choose a time in the future')
        const repeat = ['week', 'month'].includes(input.repeat) ? input.repeat : 'none'
        if (channel === 'whatsapp' && ((await waStatus()) as Any)[kind] !== 'approved') throw new Stop('WhatsApp hasn’t approved this message yet. Send it by hand until then.')
        if (repeat !== 'none') {
          const { data: same } = await admin.from('ops_messages').select('id').eq('business_id', id).eq('kind', kind).eq('channel', channel).eq('status', 'scheduled').neq('repeat', 'none').limit(1)
          if (same?.length) throw new Stop('This message is already scheduled to repeat. Cancel that one first.')
        }
        // Repeating and WhatsApp messages are written from the numbers of that day
        must(await admin.from('ops_messages').insert({ ...row, ...(repeat !== 'none' || channel === 'whatsapp' ? { subject: '', body: '' } : {}), repeat, send_at: new Date(t).toISOString() }))
        return json({ ok: true })
      }
      case 'unschedule':
        must(await admin.from('ops_messages').delete().eq('id', String(input.id)).eq('business_id', id).eq('status', 'scheduled'))
        return json({ ok: true })
      case 'wa-status':
        return json(await waStatus())
      case 'wa-submit': {
        const { meta } = waConfig()
        if (!meta.wabaId || !meta.token) throw new Stop('WhatsApp is not set up')
        const now2 = (await waStatus()) as Any
        for (const k of ['reviews', 'photos'] as Kind[]) if (now2[k] === 'not_created') await createTemplate(meta, WA[k]!.name, WA[k]!.body, WA[k]!.example, undefined, 'UTILITY')
        return json(await waStatus())
      }
    }
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    if (!(e instanceof Stop)) console.error('ops', input.action, String(e))
    return json({ error: e instanceof Error ? e.message : String(e) }, e instanceof Stop ? 400 : 500)
  }
})
