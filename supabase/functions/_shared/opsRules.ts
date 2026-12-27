// supabase/functions/_shared/opsRules.ts
// Master dashboard: what the system can see by itself for each step, and the stage a step ends up with. Plain functions,
// no database (used by the ops function; keys are the ones in the ops_steps table).
import { serviceWords } from './onboardingRules.ts'

// deno-lint-ignore no-explicit-any
type Any = any
export type Repeat = 'once' | 'week' | 'two_weeks' | 'month' | 'live'
export type Stage = 'todo' | 'wip' | 'stuck' | 'done'
/** done / todo for steps; ok / flag for checks that are always on (repeat 'live'); null = only you can tell */
export type Seen = { state: 'done' | 'todo' | 'ok' | 'flag'; text: string; to?: string; at?: string | null } | null
export interface Client {
  citations: number | null
  /** The last look at the Google profile */
  google: { description: boolean; categories: number; services: number; described: number; attributes: number; socials: number; website: string; photos: number; videos: number } | null
}

const DAY = 86_400_000
const IST = 5.5 * 3_600_000
/** Monday 00:00 IST of the week with t */
export const weekStart = (t: number) => {
  const d = Math.floor((t + IST) / DAY)
  return (d - ((d + 3) % 7)) * DAY - IST
}
export const monthStart = (t: number) => {
  const d = new Date(t + IST)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - IST
}
const isoDay = (t: number) => new Date(t + IST).toISOString().slice(0, 10)
/** What "this time" is for a repeating step: a new week, two weeks or month starts empty again. */
export function periodOf(repeat: Repeat, t: number): string {
  if (repeat === 'once') return ''
  if (repeat === 'month') return isoDay(t).slice(0, 7)
  const w = weekStart(t)
  if (repeat === 'two_weeks') {
    const n = Math.round((w + IST) / (7 * DAY))
    return `2w:${isoDay(w - (n % 2) * 7 * DAY)}`
  }
  return isoDay(w)
}

/** The moment a step must be done by (end of that day, IST), or null. start = when the client was added: a client added
 *  after a period began gets the same number of days, counted from then. */
export function dueAt(repeat: Repeat, deadline: number | null | undefined, start: number, t: number): number | null {
  if (!deadline || repeat === 'live') return null
  const day0 = Math.floor((start + IST) / DAY) * DAY - IST
  if (repeat === 'once') return day0 + deadline * DAY
  let from = weekStart(t)
  let end = from + 7 * DAY
  if (repeat === 'two_weeks') {
    from -= (Math.round((from + IST) / (7 * DAY)) % 2) * 7 * DAY
    end = from + 14 * DAY
  }
  if (repeat === 'month') {
    from = monthStart(t)
    end = monthStart(from + 32 * DAY)
  }
  return Math.min(end, Math.max(from, day0) + deadline * DAY)
}
/** "Pending from client": what was added by hand and isn't received yet. Empty = nothing to do, it isn't counted. */
export function pendingState(open: { due_on: string | null }[]): { stage: 'todo' | 'idle'; text: string; due: number | null } {
  const dates = open.map((x) => x.due_on).filter(Boolean).sort() as string[]
  return { stage: open.length ? 'todo' : 'idle', text: open.length ? `${open.length} pending` : 'Nothing pending', due: dates.length ? Date.parse(`${dates[0]}T00:00:00Z`) - IST + DAY : null }
}

const ago = (iso: string | null | undefined, now: number) => {
  if (!iso) return Infinity
  return (now - new Date(iso).getTime()) / DAY
}
const daysText = (d: number) => (d < 1 ? 'today' : Math.floor(d) === 1 ? 'yesterday' : `${Math.floor(d)} days ago`)
/** "Last blog 3 days ago" / "No blog yet" */
const last = (what: string, d: number) => (d === Infinity ? `No ${what} yet` : `Last ${what} ${daysText(d)}`)
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
export const hostOf = (u: unknown) => {
  try {
    const s = String(u ?? '').trim()
    return s ? new URL(/^https?:/i.test(s) ? s : `https://${s}`).hostname.toLowerCase().replace(/^www\./, '') : ''
  } catch {
    return ''
  }
}
const SOCIALS = { instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn', youtube: 'YouTube' } as const

/** f = ops_facts row, plan = Google posts due this week so far (null: automatic posting is off) */
export function check(key: string, f: Any, c: Client, plan: number | null, now: number): Seen {
  const g = c.google
  const done = (yes: boolean, text: string, to?: string, at?: string | null): Seen => ({ state: yes ? 'done' : 'todo', text, to, at })
  const live = (good: boolean, text: string, to?: string): Seen => ({ state: good ? 'ok' : 'flag', text, to })
  const R = f.reviews ?? {}
  const P = f.posts ?? {}
  const V = f.videos ?? {}
  const ph = f.photos ?? {}
  const M = f.map ?? {}
  const site = f.site
  const onb = f.onboarding
  const net: Record<string, boolean> = { facebook: 'meta' in (f.connected ?? {}), instagram: !!f.connected?.meta, linkedin: 'linkedin' in (f.connected ?? {}), youtube: 'youtube' in (f.connected ?? {}) }
  const noGoogle = f.google ? 'Not read from Google yet' : 'Google is not connected'
  const few = Number(R.last30 ?? 0)
  const week = weekStart(now)
  const thisWeek = (iso: string | null | undefined) => !!iso && new Date(iso).getTime() >= week
  const optimize = '/business/optimize'
  /** The new onboarding is past this screen (3 = categories chosen, 4 = services, 5 = keywords, 8 = approved) */
  const past = (screen: number) => !!onb && !onb.finished && Number(onb.screen ?? 0) >= screen

  switch (key) {
    /* Onboarding */
    case 'onb_call':
      // A client from before this onboarding: 8 = everything in it is filled
      if (onb?.finished && Number(onb.screen ?? 8) < 8) return done(false, `${onb.screen} of 9 parts filled`, '/setup')
      return onb?.finished ? done(true, 'Onboarding finished', '/setup', onb.finished) : done(false, onb ? 'Onboarding started, not finished' : 'Tick it after the call', '/setup')
    case 'onb_keywords':
      if (!f.keywords?.length && past(5)) return done(true, 'Chosen in onboarding', '/setup')
      return done(f.keywords?.length > 0, f.keywords?.length ? plural(f.keywords.length, 'keyword') : 'No keywords chosen', '/business')
    case 'onb_description':
      if (!g?.description && past(8)) return done(true, 'Approved in onboarding', '/setup')
      return done(!!g?.description, g ? (g.description ? 'On the Google profile' : 'No description on Google') : noGoogle, optimize)
    case 'onb_categories':
      if ((g?.categories ?? 0) < 2 && past(3)) return done(true, 'Chosen in onboarding', '/setup')
      return done((g?.categories ?? 0) >= 2, g ? `${g.categories} on the Google profile` : noGoogle, optimize)
    case 'onb_services':
      if (past(4)) return done(true, 'Chosen in onboarding', '/setup')
      return done(!!g && g.services > 0 && g.described === g.services, g ? (g.services ? `${g.described} of ${g.services} services have a description` : 'No services on Google') : noGoogle, optimize)
    case 'onb_attributes':
      return done((g?.attributes ?? 0) > 0, g ? `${plural(g.attributes, 'attribute')} on Google` : noGoogle, optimize)
    case 'onb_socials':
      return done((g?.socials ?? 0) > 0, g ? `${plural(g.socials, 'social link')} on Google` : noGoogle, optimize)
    case 'onb_replies':
      return done(f.auto?.['Review replies'] === true, f.auto?.['Review replies'] === true ? 'Automatic replies are on' : 'Automatic replies are off', '/reviews')
    case 'onb_audit':
      return done(!!f.audit || (onb?.heatmaps ?? 0) > 0, f.audit || onb?.heatmaps ? 'Audit done' : 'No audit yet', '/audit')
    case 'onb_website':
      return done(!!f.website_mode || !!site, f.website_mode === 'own' ? 'Their own website' : f.website_mode || site ? 'Local Octo website' : 'Not decided', '/automation/website')

    /* Activation */
    case 'act_website':
      return f.website_mode === 'own'
        ? done(f.widgets > 0, f.widgets ? `${plural(f.widgets, 'code')} working on their website` : 'No code found on their website', '/automation/website')
        : done(!!site?.published && !!site?.live, !site ? 'No website built' : !site.published ? 'Built, not published' : site.live ? `Live on ${site.domain}` : 'Published, their domain is not connected', '/automation/website')
    case 'act_map':
      return done(M.rows > 0 && M.open === 0 && M.confirmed === M.rows, mapText(M), '/business/content-map')
    case 'act_photos':
      return done(ph.added >= 10, `${plural(ph.added ?? 0, 'photo')} uploaded (10 needed)`, '/automation/images')
    case 'act_socials': {
      const missing = (Object.keys(SOCIALS) as (keyof typeof SOCIALS)[]).filter((k) => !net[k]).map((k) => SOCIALS[k])
      return done(!missing.length, missing.length ? `Not connected: ${missing.join(', ')}` : 'All four connected', '/settings/integrations')
    }
    case 'act_automation': {
      const off = Object.entries(f.auto ?? {}).filter(([, v]) => v !== true).map(([k]) => k)
      return done(!off.length, off.length ? `Off: ${off.join(', ')}` : 'All automations are on', '/automation')
    }
    case 'act_posts':
      return done(P.next7 > 0 && !P.drafts, P.drafts ? `${plural(P.drafts, 'post')} waiting for approval` : `${plural(P.next7 ?? 0, 'post')} approved for the next 7 days`, '/automation/posting')
    case 'act_mail': {
      const on = f.am?.alerts?.weeklySummary?.on === true && f.am?.paused !== true
      return done(on || f.weekly_mail === true, on ? 'On in Account Manager' : f.weekly_mail ? 'Scheduled every week' : 'Not switched on', '/automation/account-manager')
    }
    case 'act_train': {
      const t = String(f.trained ?? '').replace(/[{}[\]":,\s]|null|true|false|\d/g, '')
      return done(t.length > 80, t.length > 80 ? 'Trained' : 'Nothing trained yet', '/business')
    }

    /* Growth */
    case 'gro_heatmap':
      return done(!!f.audit && new Date(f.audit).getTime() >= monthStart(now), f.audit ? last('audit', ago(f.audit, now)) : 'No audit yet', '/audit', f.audit)
    case 'gro_offer':
      return done(!!P.offer, P.offer ? 'This month’s offer is in the plan' : 'No offer this month', '/automation/posting?offer=1')
    case 'gro_map':
      return done(M.rows > 0 && M.open === 0, mapText(M), '/business/content-map')
    case 'gro_photos':
      return done(ph.unused >= 5, `${plural(ph.unused ?? 0, 'unused photo')} in the queue (5 needed)`, '/automation/images')

    /* Optimisation: flags */
    case 'opt_keywords': {
      const words = new Set(((f.keywords ?? []) as string[]).flatMap((k) => serviceWords(String(k))))
      const hit = ((f.review_texts ?? []) as string[]).filter((t) => serviceWords(t).some((w) => words.has(w))).length
      return live(hit > 0, words.size ? `${hit} of ${few} reviews in 30 days name a service` : 'No keywords chosen yet', '/reviews')
    }
    case 'opt_post':
      return live(ago(P.last, now) <= 7, last('Google post', ago(P.last, now)), '/automation/posting')
    case 'opt_video':
      return live(ago(V.last, now) <= 14, last('video', ago(V.last, now)), '/automation/videos')
    case 'opt_review':
      return live(ago(R.last, now) <= 7, last('review', ago(R.last, now)), '/contacts')
    case 'opt_website': {
      if (!g) return live(false, noGoogle, optimize)
      const at = hostOf(g.website)
      const want = [hostOf(f.website), hostOf(site?.domain)].filter(Boolean)
      return live(!!at && (!want.length || want.includes(at)), !at ? 'No website on the Google profile' : !want.length || want.includes(at) ? at : `Google shows ${at}, the app has ${want[0]}`, optimize)
    }
    case 'opt_instagram':
    case 'opt_facebook':
    case 'opt_linkedin':
    case 'opt_youtube': {
      const on = net[key.slice(4)]
      return live(on, on ? 'Connected' : 'Not connected', '/settings/integrations')
    }
    case 'opt_photos':
      return live(ago(ph.last, now) <= 14, last('photo', ago(ph.last, now)), '/automation/images')
    case 'opt_unreplied': {
      const share = R.total ? (R.unreplied / R.total) * 100 : 0
      return live(share <= 5, R.total ? `${R.unreplied} of ${R.total} without a reply (${share < 10 ? share.toFixed(1) : Math.round(share)}%)` : 'No reviews yet', '/reviews')
    }
    case 'opt_rating':
      return live(Number(f.rating) > 4.6, f.rating ? `${Number(f.rating).toFixed(1)} on Google` : 'No rating yet', '/reviews')
    case 'opt_citations':
      return live((c.citations ?? 0) >= 5, c.citations == null ? 'Enter the number in Client details' : plural(c.citations, 'citation'))
    case 'opt_frequency':
      return live(few >= 5, `${plural(few, 'review')} in 30 days`, '/contacts')
    case 'opt_images':
      return live((g?.photos ?? 0) > 20, g ? `${plural(g.photos, 'photo')} on Google` : noGoogle, '/automation/images')
    case 'opt_tasks': {
      const n = Number(f.tasks_old ?? 0) + Number(P.drafts_old ?? 0) + Number(V.ready_old ?? 0)
      return live(!n, n ? `${plural(n, 'task')} older than 2 days` : 'Nothing older than 2 days', '/dashboard')
    }
    case 'opt_videos':
      return live((g?.videos ?? 0) >= 3, g ? `${plural(g.videos, 'video')} on Google` : noGoogle, '/automation/videos')

    /* Communication: only needed when the numbers say so */
    case 'com_mail_weekly': {
      const a = f.am?.alerts?.weeklySummary
      const at = f.am?.sent?.weeklySummary
      const on = a?.on === true && a?.to === 'people' && f.am?.paused !== true
      return done(on && thisWeek(at), on ? `Account Manager sends it by itself${at ? `, last ${daysText(ago(at, now))}` : ''}` : 'Not sent this week', undefined, at)
    }
    case 'com_mail_report': {
      const r = f.am?.report
      const at = f.am?.sent?.report
      const on = r?.on === true && r?.to === 'people' && f.am?.paused !== true
      return done(on && !!at && new Date(at).getTime() >= monthStart(now), on ? `Account Manager sends it by itself${at ? `, last ${daysText(ago(at, now))}` : ''}` : 'Not sent this month', undefined, at)
    }
    case 'com_mail_reviews':
    case 'com_wa_reviews':
    case 'com_call_reviews':
      return few >= 5 ? live(true, `Not needed: ${plural(few, 'review')} in 30 days`) : done(false, `Only ${plural(few, 'review')} in 30 days`)
    case 'com_wa_photos':
    case 'com_call_photos':
      return ago(ph.last, now) <= 14 ? live(true, `Not needed: last photo ${daysText(ago(ph.last, now))}`) : done(false, last('photo', ago(ph.last, now)))

    /* Weekly system check */
    case 'wk_website':
      if (f.website_mode === 'own') return done(f.widgets > 0 && thisWeek(P.last), f.widgets ? (thisWeek(P.last) ? 'Their website shows this week’s content' : 'Nothing new this week') : 'No code working on their website', '/automation/website')
      return done(!!site?.published && thisWeek(P.last) && thisWeek(site.synced), !site?.published ? 'No published website' : thisWeek(P.last) && thisWeek(site.synced) ? 'This week’s post is on the website' : 'No new post on the website this week', '/automation/website', P.last)
    case 'wk_blog':
      return done(thisWeek(f.blog), last('blog', ago(f.blog, now)), '/automation/website?tab=blog', f.blog)
    case 'wk_facebook':
    case 'wk_instagram':
    case 'wk_linkedin': {
      const n = key.slice(3)
      const at = f.social?.[n]
      return done(thisWeek(at), !net[n] ? 'Not connected' : last('post', ago(at, now)), '/automation/posting', at)
    }
    case 'wk_youtube':
      return done(thisWeek(V.youtube), !net.youtube ? 'Not connected' : last('video', ago(V.youtube, now)), '/automation/videos', V.youtube)
    case 'wk_gbp':
      return done(P.week > 0, P.week ? `${plural(P.week, 'post')} this week` : last('post', ago(P.last, now)), '/automation/posting', P.last)
    case 'wk_calendar': {
      const bad = [P.overdue && `${P.overdue} overdue`, P.failed && `${P.failed} failed`, f.social?.failed && `${f.social.failed} social failed`].filter(Boolean)
      if (bad.length) return done(false, bad.join(', '), '/automation/calendar')
      if (plan == null) return done(false, 'Automatic posting is off', '/automation/calendar')
      return done(P.week >= plan, `${P.week} of ${plan} posts due so far are out`, '/automation/calendar')
    }
    case 'wk_video':
      return done(thisWeek(V.last), last('video', ago(V.last, now)), '/automation/videos', V.last)

    /* Content Map */
    case 'map_services':
      return live(M.rows > 0, M.rows ? plural(M.rows, 'service') : 'The map is empty', '/business/content-map')
    case 'map_filled':
      return live(M.rows > 0 && M.open === 0, mapText(M), '/business/content-map')
    case 'map_confirmed':
      return live(M.rows > 0 && M.confirmed === M.rows, M.rows ? `${M.confirmed} of ${M.rows} confirmed` : 'The map is empty', '/business/content-map')
  }
  return null
}
const mapText = (M: Any) => (!M.rows ? 'The map is empty' : M.open ? `${M.open} of ${M.rows} services need facts, answers or proof` : M.confirmed < M.rows ? `Filled, ${M.rows - M.confirmed} not confirmed` : `${plural(M.rows, 'service')} filled in`)

export interface Progress {
  stage: Stage
  by: 'you' | 'auto'
  at: string
  note: string
}
export interface Result {
  stage: Stage | 'ok' | 'flag'
  by: 'you' | 'auto' | null
  at: string | null
  /** The employee who set it (empty = the owner or the system) */
  who?: string
  /** Seen done for the first time: to be written down with its time */
  record?: string
}
/** The stage to show. mine = what is saved for this period. */
export function stageOf(repeat: Repeat, seen: Seen, mine: Progress | undefined, now: number): Result {
  const saved = (m: Progress): Result => ({ stage: m.stage, by: m.by, at: m.at, who: m.by === 'you' ? m.note : '' })
  if (seen?.state === 'ok') return { stage: 'ok', by: 'auto', at: null }
  if (seen?.state === 'flag') return mine && mine.stage !== 'todo' ? saved(mine) : { stage: 'flag', by: 'auto', at: null }
  // Repeating steps are looked at again each time (a message that went out stays done)
  if (mine?.by === 'auto' && mine.note !== 'sent' && repeat !== 'once' && seen?.state === 'todo') return { stage: 'todo', by: null, at: null }
  // Your own Done or "Not started" stays; WIP and Stuck end when the system sees it is done
  if (mine && (mine.stage === 'done' || (mine.by === 'you' && mine.stage === 'todo'))) return saved(mine)
  if (seen?.state === 'done') {
    const at = seen.at && new Date(seen.at).getTime() <= now ? new Date(seen.at).toISOString() : new Date(now).toISOString()
    return { stage: 'done', by: 'auto', at, record: at }
  }
  if (mine) return saved(mine)
  return { stage: 'todo', by: null, at: null }
}
