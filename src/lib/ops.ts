// src/lib/ops.ts
// Master dashboard: types and calls of the `ops` function, and turning a pasted video link or embed code into a player address.
import { invokeFn } from './supabase'

export type Repeat = 'once' | 'week' | 'two_weeks' | 'month' | 'live'
export type Stage = 'todo' | 'wip' | 'stuck' | 'done'
export interface Section {
  key: string
  title: string
  position: number
  days: number | null
  enabled: boolean
}
export interface Step {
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
  deadline?: number | null
}
export interface StepStage {
  id: string
  stage: Stage | 'ok' | 'flag' | 'idle' // idle = nothing to do, not counted
  /** Deadline (while it isn't done) */
  due?: string | null
  late?: boolean
  by: 'you' | 'auto' | null
  at: string | null
  /** The employee who set it */
  who?: string
  text: string
  to: string
}
export interface MasterList {
  sections: Section[]
  steps: Step[]
}
export interface OverviewClient {
  id: string
  name: string
  logo: string
  added: string
  sections: { key: string; total: number; done: number; flags: number; stuck: number; late?: number; due: number | null }[]
}
export type MessageKind = 'weekly' | 'reviews' | 'report' | 'photos'
export interface OpsMessage {
  id: string
  step_id: string | null
  kind: MessageKind
  channel: 'email' | 'whatsapp'
  recipient: string
  subject: string
  repeat: 'none' | 'week' | 'month'
  status: 'scheduled' | 'sending' | 'sent' | 'failed' | 'skipped'
  send_at: string
  sent_at: string | null
  error: string | null
}
export interface PendingItem {
  id: string
  title: string
  due_on: string | null
  added_by: string
  done_at: string | null
  created_at: string
}
export interface Contact {
  name: string
  email: string
  phone: string
  citations: number | null
}
export interface ClientBoard {
  id: string
  name: string
  logo: string
  added: string
  googleAt: string | null
  /** Onboarding still running */
  pending?: boolean
  sections: (Section & { due: number | null })[]
  steps: Step[]
  stages: StepStage[]
  contact: Contact
  messages: OpsMessage[]
  /** Pending from client, added by hand */
  items?: PendingItem[]
}

export const ops = <T = { ok: true }>(action: string, body: Record<string, unknown> = {}) => invokeFn<T>('ops', { action, ...body })
export const finished = (s: StepStage | undefined) => s?.stage === 'done' || s?.stage === 'ok'
/** "27 Dec, 8:49 pm · by Priya" */
export const byLine = (s: StepStage) => (s.at ? `${when(s.at)} · ${s.by === 'auto' ? 'by the system' : `by ${s.who || 'you'}`}` : '')
/** Where the work of a step is done (Business page) */
export const workPath = (s: Pick<Step, 'id' | 'key' | 'section'>) => `/business/steps/${s.section}/${s.key ?? s.id}`
const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
/** "Due 5 Jan" / "Late, due 5 Dec" */
export const dueLine = (s: StepStage | undefined) => (s?.due ? `${s.late ? 'Late, due' : 'Due'} ${day(s.due)}` : '')
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
/** What the number of a deadline means */
export const DEADLINE: Partial<Record<Repeat, { label: string; max: number; text: (n: number) => string }>> = {
  month: { label: 'Deadline: day of the month (1 to 31)', max: 31, text: (n) => `by day ${n} of the month` },
  two_weeks: { label: 'Deadline: day of the 2 weeks (1 to 14)', max: 14, text: (n) => `by day ${n} of the 2 weeks` },
  week: { label: 'Deadline', max: 7, text: (n) => `by ${WEEKDAYS[n - 1]}` },
  once: { label: 'Deadline: days after the client was added', max: 365, text: (n) => `in ${n} day${n === 1 ? '' : 's'}` },
}
export const errText = (e: unknown) => (e instanceof Error ? e.message : 'Could not do that')

export const REPEAT: Record<Repeat, string> = { once: 'Once', week: 'Every week', two_weeks: 'Every 2 weeks', month: 'Every month', live: 'Always checked' }

/** Steps that send or start a message */
export const MESSAGE: Record<string, { kind: MessageKind; channel: 'email' | 'whatsapp' | 'call' }> = {
  com_mail_weekly: { kind: 'weekly', channel: 'email' },
  com_mail_reviews: { kind: 'reviews', channel: 'email' },
  com_mail_report: { kind: 'report', channel: 'email' },
  com_wa_reviews: { kind: 'reviews', channel: 'whatsapp' },
  com_wa_photos: { kind: 'photos', channel: 'whatsapp' },
  com_call_reviews: { kind: 'reviews', channel: 'call' },
  com_call_photos: { kind: 'photos', channel: 'call' },
  com_call_issues: { kind: 'reviews', channel: 'call' },
}
export const KIND: Record<MessageKind, string> = { weekly: 'Weekly work done', reviews: 'Less reviews', report: 'Monthly report', photos: 'Photos' }

export const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

/** A link or embed code (YouTube, Vimeo, Loom, Google Drive, an .mp4 file, or any https embed) → what the player opens; null = not usable */
export function videoSource(input: string): { type: 'frame' | 'file'; src: string } | null {
  const raw = input.trim()
  if (!raw) return null
  const code = /<iframe/i.test(raw)
  const link = code ? (raw.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1] ?? '').replace(/&amp;/g, '&') : raw
  let u: URL
  try {
    u = new URL(link.startsWith('//') ? `https:${link}` : /^https?:/i.test(link) ? link : `https://${link}`)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || !u.hostname.includes('.')) return null
  const h = u.hostname.replace(/^(www|m)\./, '')
  const frame = (src: string) => ({ type: 'frame' as const, src })
  if (h === 'youtu.be' || h === 'youtube.com' || h === 'youtube-nocookie.com') {
    const id = h === 'youtu.be' ? u.pathname.slice(1) : (u.searchParams.get('v') ?? u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)/)?.[1] ?? '')
    return /^[\w-]{6,20}$/.test(id) ? frame(`https://www.youtube-nocookie.com/embed/${id}`) : null
  }
  if (h === 'vimeo.com') {
    const m = u.pathname.match(/^\/(\d+)(?:\/(\w+))?/)
    return m ? frame(`https://player.vimeo.com/video/${m[1]}${m[2] ? `?h=${m[2]}` : ''}`) : null
  }
  if (h === 'loom.com') {
    const m = u.pathname.match(/^\/(?:share|embed)\/(\w+)/)
    return m ? frame(`https://www.loom.com/embed/${m[1]}`) : null
  }
  if (h === 'drive.google.com') {
    const id = u.pathname.match(/\/file\/d\/([\w-]+)/)?.[1] ?? u.searchParams.get('id')
    return id ? frame(`https://drive.google.com/file/d/${id}/preview`) : null
  }
  if (/\.(mp4|webm|mov)$/i.test(u.pathname)) return { type: 'file', src: u.href }
  // Any other site: only with its embed code (an ordinary page wouldn't play)
  return code || /embed|player/.test(u.hostname + u.pathname) ? frame(u.href) : null
}

/** Parts of the former Profile optimization page → the step they are in now */
export const PART_STEP: Record<string, string> = {
  '#description': '/business/steps/onboarding/onb_description',
  '#categories': '/business/steps/onboarding/onb_categories',
  '#services': '/business/steps/onboarding/onb_services',
  '#service-descriptions': '/business/steps/onboarding/onb_services',
  '#attributes': '/business/steps/onboarding/onb_attributes',
  '#social': '/business/steps/onboarding/onb_socials',
  '#replies': '/business/steps/optimisation/opt_unreplied',
  '#flags': '/business/steps/optimisation/opt_unreplied',
}
