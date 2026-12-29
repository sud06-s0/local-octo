// supabase/functions/health/index.ts
// Agency page "Automation health": one simple report of whether the automations run as Rules & Logic says.
//  POST {} (signed in, agency logins only) -> {
//    jobs: each scheduled job (cron-job.org → edge function): last run, ok / failed / late / never, runs and failures in 24 h
//          (from public.cron_runs, written by _shared/cronLog.ts in each job)
//    businesses: per business, a check for each automation that is switched on, compared with the rules:
//          review requests (last 24 h), review replies (unanswered > 24 h), posts (this week vs plan), photos
//          (optimizing queue, uploads this week vs plan), videos (this month vs plan), weekly FAQ, blog (10th / 25th)
//  }
//  POST { action: 'plan', businessId } -> one business, item by item: what Rules & Logic planned and what actually went out
//    (posts and photo uploads last week + this week, videos and blog last month + this month, FAQ last 4 weeks,
//    review replies in the lookback, review requests per day for 7 days), each done / waiting / missed / failed / planned.
//    Shown under Automation → Plan check.
// Who: agency logins (all businesses), and client logins given the Automation health permission in Settings → Users
// (only the businesses they can open). Read-only: it changes nothing. Verify JWT: off (the sign-in is checked here).
import { adminClient, getUser, isAgency } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { loadLogic } from '../_shared/logic.ts'
import { isConnected } from '../_shared/widgetCheck.ts'
import { istAt, istDate, istMonthStart, istWeekStart, photoWeekdays, postWeekdays, videoDays } from '../_shared/plan.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

// deno-lint-ignore no-explicit-any
type Any = any
type Status = 'ok' | 'warn' | 'bad' | 'off'
interface Check {
  key: string
  label: string
  status: Status
  value: string
  rule: string
}

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/** The scheduled jobs, how often cron-job.org should call them, and what they do. */
const JOBS = [
  { job: 'dispatch', label: 'Review requests', every: 1, what: 'Sends review requests and follow-ups (9 AM–7 PM)' },
  { job: 'image-seo', label: 'Photo optimizing', every: 1, what: 'Optimizes new photos and uploads them to Google on photo days' },
  { job: 'posts', label: 'Google & social posts', every: 15, what: 'Publishes due posts and writes posts ahead' },
  { job: 'planner', label: 'Replies, FAQ, blog', every: 60, what: 'AI review replies, review sync, weekly FAQ, blog articles, website widget check' },
  { job: 'video', label: 'Videos', every: 60, what: 'Makes the month’s automatic videos on their plan days' },
  { job: 'account-manager', label: 'Account Manager', every: 1440, what: 'Client emails, monthly report, website report' },
]

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  const admin = adminClient()
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in again' }, 401)
  // Agency: every business. Client login with the Automation health permission: only its businesses.
  let only: string[] | null = null
  if (!(await isAgency(admin, user.id))) {
    const { data: perm } = await admin.from('user_permissions').select('permissions').eq('user_id', user.id).maybeSingle()
    const a = String(((perm?.permissions ?? {}) as Any).health ?? 'hide')
    if (a !== 'edit' && a !== 'view') return json({ error: 'No access to Automation health' }, 403)
    const { data: mem } = await admin.from('business_members').select('business_id').eq('user_id', user.id)
    only = ((mem ?? []) as Any[]).map((m) => String(m.business_id))
  }
  try {
    const input = (await req.json().catch(() => ({}))) as Any
    if (input.action === 'plan') {
      if (!input.businessId) return json({ error: 'businessId is required' }, 400)
      if (only && !only.includes(String(input.businessId))) return json({ error: 'Not allowed' }, 403)
      const [jobs, plan] = await Promise.all([jobChecks(admin), planCheck(admin, String(input.businessId))])
      return json({ checkedAt: new Date().toISOString(), jobs, ...plan })
    }
    const [jobs, businesses] = await Promise.all([jobChecks(admin), businessChecks(admin, only)])
    return json({ checkedAt: new Date().toISOString(), jobs, businesses })
  } catch (e) {
    console.error('health', String(e))
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})

/* ---------------- scheduled jobs ---------------- */

async function jobChecks(admin: SupabaseClient) {
  const since = new Date(Date.now() - DAY).toISOString()
  const out = []
  let tableMissing = false
  for (const j of JOBS) {
    const { data: last, error } = await admin.from('cron_runs').select('started_at, finished_at, ok, result, error').eq('job', j.job).order('started_at', { ascending: false }).limit(1).maybeSingle()
    if (error) tableMissing = true
    const { count: runs } = await admin.from('cron_runs').select('id', { count: 'exact', head: true }).eq('job', j.job).gte('started_at', since)
    const { count: failed } = await admin.from('cron_runs').select('id', { count: 'exact', head: true }).eq('job', j.job).gte('started_at', since).eq('ok', false)
    const l = last as Any
    let status: Status = 'ok'
    let note = 'Running on time'
    const lateAfter = Math.max(5 * MIN, j.every * MIN * 2.5)
    if (!l) {
      status = 'bad'
      note = tableMissing ? 'Not recorded yet: run the cron_runs SQL' : 'No run recorded: check the job in cron-job.org'
    } else if (!l.finished_at && Date.now() - new Date(l.started_at).getTime() > 15 * MIN) {
      status = 'bad'
      note = 'Last run never finished (stopped or timed out)'
    } else if (l.ok === false) {
      status = 'bad'
      note = `Last run failed: ${String(l.error ?? '').slice(0, 160)}`
    } else if (Date.now() - new Date(l.started_at).getTime() > lateAfter) {
      status = 'bad'
      note = 'Late: no run when one was due (check cron-job.org)'
    } else if ((failed ?? 0) > 0) {
      status = 'warn'
      note = `${failed} failed run${failed === 1 ? '' : 's'} in the last 24 hours`
    }
    out.push({ ...j, status, note, lastRun: l?.started_at ?? null, lastResult: l?.result ?? null, runs24h: runs ?? 0, failed24h: failed ?? 0 })
  }
  return out
}

/* ---------------- daily limit for new contacts (scheduling.dailyNewLimit) ---------------- */

const dailyLimit = (b: Any) => Math.max(0, Math.round(Number((b.scheduling as Any)?.dailyNewLimit ?? 0)) || 0)

/** First messages per IST day (distinct contacts, not failed) for the last `days` days, and the new contacts waiting in line */
async function newContactsData(admin: SupabaseClient, businessId: string, days: number) {
  const from = istDayStart(Date.now()) - (days - 1) * DAY
  const [{ data: firsts }, { data: waiting }] = await Promise.all([
    admin.from('messages').select('contact_id, created_at').eq('business_id', businessId).eq('kind', 'initial').neq('status', 'failed').gte('created_at', new Date(from).toISOString()).limit(10000),
    admin
      .from('contacts')
      .select('next_send_at')
      .eq('business_id', businessId)
      .eq('requests_sent', 0)
      .eq('send_kind', '')
      .eq('do_not_contact', false)
      .not('next_send_at', 'is', null)
      .lte('next_send_at', new Date().toISOString())
      .limit(10000),
  ])
  const perDay = new Map<string, Set<string>>()
  for (const m of (firsts ?? []) as Any[]) {
    const k = istKey(m.created_at)
    perDay.set(k, (perDay.get(k) ?? new Set()).add(m.contact_id ?? m.created_at))
  }
  return { from, perDay, waiting: ((waiting ?? []) as Any[]).map((c) => new Date(c.next_send_at).getTime()) }
}

/** Midnight IST of the day containing t (ms) */
function istDayStart(t: number) {
  const IST = 5.5 * HOUR
  return Math.floor((t + IST) / DAY) * DAY - IST
}

/* ---------------- per business ---------------- */

async function businessChecks(admin: SupabaseClient, only: string[] | null = null) {
  if (only && !only.length) return []
  let q = admin.from('businesses').select('id, name, post_settings, image_seo, ai, widget_settings, video_settings, optimize, scheduling').order('name').limit(300)
  if (only) q = q.in('id', only)
  const { data: rows } = await q
  const list = (rows ?? []) as Any[]
  if (!list.length) return []
  const ids = list.map((b) => b.id)
  const now = new Date()
  const ist = istDate(now)
  const weekStart = istWeekStart(now)
  const monthStart = istMonthStart(now)

  // Bulk reads (one query each, grouped by business below)
  const [msgs, unreplied, posts, photosWaiting, photoErrors, photosUploaded, videos, faqs, blogs, conns] = await Promise.all([
    admin.from('messages').select('business_id, status').in('business_id', ids).neq('kind', 'test').gte('created_at', new Date(Date.now() - DAY).toISOString()).limit(10000),
    admin
      .from('reviews')
      .select('id, business_id, review_created_at, google_review_id')
      .in('business_id', ids)
      .or('reply_text.is.null,reply_source.eq.draft')
      .gte('review_created_at', new Date(Date.now() - 60 * DAY).toISOString())
      .lte('review_created_at', new Date(Date.now() - DAY).toISOString())
      .limit(5000),
    admin.from('business_posts').select('business_id, status, scheduled_for, published_at, updated_at').in('business_id', ids).gte('updated_at', new Date(Date.now() - 14 * DAY).toISOString()).limit(5000),
    admin.from('business_photos').select('business_id, created_at').in('business_id', ids).neq('source', 'gbp').is('optimized_at', null).is('seo_error', null).limit(10000),
    admin.from('business_photos').select('business_id').in('business_id', ids).not('seo_error', 'is', null).limit(10000),
    admin.from('business_photos').select('business_id, gbp_uploaded_at').in('business_id', ids).gte('gbp_uploaded_at', new Date(weekStart).toISOString()).limit(5000),
    admin.from('business_videos').select('business_id, status, created_at, updated_at').in('business_id', ids).gte('created_at', new Date(Math.min(monthStart, Date.now() - 7 * DAY)).toISOString()).limit(5000),
    admin.from('faqs').select('business_id, created_at').in('business_id', ids).order('created_at', { ascending: false }).limit(10000),
    admin.from('blog_posts').select('business_id, created_at').in('business_id', ids).order('created_at', { ascending: false }).limit(10000),
    admin.from('google_connections').select('business_id, location_name').in('business_id', ids),
  ])
  const { data: widgetData } = await admin.from('widget_connections').select('business_id, widget, page_url, found_at, loaded_at').in('business_id', ids)
  const widgetRows = (widgetData ?? []) as Any[]
  const by = <T extends { business_id: string }>(r: { data: T[] | null }) => {
    const m = new Map<string, T[]>()
    for (const x of r.data ?? []) m.set(x.business_id, [...(m.get(x.business_id) ?? []), x])
    return m
  }
  // The last photo optimized for each business: one a day while photos wait
  const { data: lastOpt } = await admin.from('business_photos').select('business_id').in('business_id', ids).gte('optimized_at', new Date(Date.now() - 26 * HOUR).toISOString()).limit(10000)
  const movedToday = new Set(((lastOpt ?? []) as Any[]).map((p) => p.business_id as string))
  const M = { msgs: by(msgs as Any), unreplied: by(unreplied as Any), posts: by(posts as Any), waiting: by(photosWaiting as Any), errors: by(photoErrors as Any), uploaded: by(photosUploaded as Any), videos: by(videos as Any), faqs: by(faqs as Any), blogs: by(blogs as Any) }
  const google = new Set(((conns.data ?? []) as Any[]).filter((c) => c.location_name).map((c) => c.business_id))

  const out = []
  for (const b of list) {
    const L = await loadLogic(admin, b.id)
    const checks: Check[] = []
    const ps = (b.post_settings ?? {}) as Any
    const iso = (b.image_seo ?? {}) as Any
    const w = (b.widget_settings ?? {}) as Any
    const vs = (b.video_settings ?? {}) as Any
    const ai = (b.ai ?? {}) as Any

    // Review requests: messages in the last 24 hours (sent vs failed)
    {
      const m = M.msgs.get(b.id) ?? []
      const failed = m.filter((x: Any) => x.status === 'failed').length
      const sent = m.length - failed
      checks.push(
        !m.length
          ? { key: 'requests', label: 'Review requests', status: 'off', value: 'None in 24 h', rule: 'Sent to contacts 9 AM–7 PM as they come due' }
          : {
              key: 'requests',
              label: 'Review requests',
              status: failed === 0 ? 'ok' : failed >= sent ? 'bad' : 'warn',
              value: failed ? `${sent} sent · ${failed} failed` : `${sent} sent`,
              rule: 'Last 24 hours. Failed = WhatsApp/SMS/email not delivered',
            },
      )
    }

    // New contacts per day: no more than the limit started today, and the line keeps moving
    {
      const limit = dailyLimit(b)
      if (limit) {
        const d = await newContactsData(admin, b.id, 1)
        const today = d.perDay.get(istKey(Date.now()))?.size ?? 0
        const wait = d.waiting.length
        const daysLeft = Math.ceil(wait / limit)
        checks.push({
          key: 'newlimit',
          label: 'New contacts per day',
          status: today > limit ? 'bad' : 'ok',
          value: `${today} of ${limit} today${wait ? ` · ${wait} waiting (~${daysLeft} day${daysLeft === 1 ? '' : 's'})` : ''}`,
          rule: `At most ${limit} new contacts get a first request each day; follow-ups as scheduled`,
        })
      } else checks.push({ key: 'newlimit', label: 'New contacts per day', status: 'off', value: 'No limit', rule: 'Every new contact is sent as scheduled' })
    }

    // Website widgets on the client's own website: each placed widget found on its page / loading recently
    {
      const rows = widgetRows.filter((r) => r.business_id === b.id && (r.page_url || r.loaded_at))
      if (!rows.length) checks.push({ key: 'widgets', label: 'Website widgets', status: 'off', value: 'None placed', rule: 'FAQ / Blog / Reviews / Gallery widgets on the client’s own website' })
      else {
        const bad = rows.filter((r) => !isConnected(r))
        const name = (w: string) => ({ faq: 'FAQ', reviews: 'Reviews', gallery: 'Gallery', blog: 'Blog' })[w] ?? w
        checks.push({
          key: 'widgets',
          label: 'Website widgets',
          status: bad.length ? 'bad' : 'ok',
          value: bad.length ? `${rows.length - bad.length} of ${rows.length} connected · ${bad.map((r) => name(r.widget)).join(', ')} not found` : `${rows.length} connected`,
          rule: 'Code found on the page (checked daily) or the widget loaded in the last 3 days',
        })
      }
    }

    // Review replies: automatic replies on → every Google review older than a day (within the lookback) is answered
    if (ai.autoPostPositive === true) {
      const ignored = new Set<string>(((b.optimize as Any)?.ignoredReplies ?? []) as string[])
      const lookFrom = Date.now() - L.replies.lookbackDays * DAY
      const open = (M.unreplied.get(b.id) ?? []).filter(
        (r: Any) => !ignored.has(r.id) && r.google_review_id && !String(r.google_review_id).startsWith('places/') && new Date(r.review_created_at).getTime() >= lookFrom,
      ).length
      checks.push({
        key: 'replies',
        label: 'Review replies',
        status: !google.has(b.id) ? 'bad' : open ? 'bad' : 'ok',
        value: !google.has(b.id) ? 'Google not connected' : open ? `${open} waiting over 24 h` : 'All answered',
        rule: `Every review in the last ${L.replies.lookbackDays} days answered within 24 hours`,
      })
    } else checks.push({ key: 'replies', label: 'Review replies', status: 'off', value: 'Off', rule: 'Automatic replies are off' })

    // Posts: published this week vs the plan's days so far; stuck or failed posts
    if (ps.auto === true) {
      const P = L.posts
      const days = postWeekdays(b.id, weekStart, P)
      const dueSoFar = days.filter((dow) => {
        const idx = (dow + 6) % 7 // Monday = 0
        const todayIdx = (ist.dow + 6) % 7
        return idx < todayIdx || (idx === todayIdx && ist.hour >= P.hour + 1)
      }).length
      const rows = M.posts.get(b.id) ?? []
      const published = rows.filter((p: Any) => (p.status === 'published' || p.status === 'posted') && p.published_at && new Date(p.published_at).getTime() >= weekStart).length
      const stuck = rows.filter((p: Any) => p.status === 'scheduled' && p.scheduled_for && new Date(p.scheduled_for).getTime() < Date.now() - HOUR).length
      const failed = rows.filter((p: Any) => p.status === 'failed' && Date.now() - new Date(p.updated_at).getTime() < 7 * DAY).length
      const planText = P.weekMix === 'random' ? `${P.minPerWeek}–${P.maxPerWeek} a week` : `${P.perWeek} a week`
      checks.push({
        key: 'posts',
        label: 'Posts',
        status: !google.has(b.id) ? 'bad' : stuck || failed ? 'bad' : published < dueSoFar || ps.autoError ? 'warn' : 'ok',
        value: !google.has(b.id)
          ? 'Google not connected'
          : stuck
            ? `${stuck} overdue, not sent`
            : failed
              ? `${failed} failed this week`
              : `${published} of ${dueSoFar} due this week${ps.autoError ? ` · No new posts: ${ps.autoError}` : ''}`,
        rule: `Rules: ${planText} (${days.length} this week)`,
      })
    } else checks.push({ key: 'posts', label: 'Posts', status: 'off', value: 'Off', rule: 'Automatic posting is off' })

    // Photos: the optimizing queue keeps moving; uploads this week vs the plan's photo days
    if (iso.auto === true) {
      const waiting = M.waiting.get(b.id) ?? []
      const oldest = waiting.reduce((t: number, p: Any) => Math.min(t, new Date(p.created_at).getTime()), Date.now())
      const stalled = waiting.length > 0 && Date.now() - oldest > 26 * HOUR && !movedToday.has(b.id)
      const errors = (M.errors.get(b.id) ?? []).length
      let value = waiting.length ? `${waiting.length} waiting to optimize` : 'All optimized'
      let status: Status = stalled ? 'bad' : errors ? 'warn' : 'ok'
      if (errors) value += ` · ${errors} failed`
      let rule = 'One uploaded photo a day is optimized'
      if (iso.uploadToGoogle === true) {
        const P = L.photos
        const days = photoWeekdays(b.id, weekStart, P)
        const dueSoFar = days.filter((dow) => {
          const idx = (dow + 6) % 7
          const todayIdx = (ist.dow + 6) % 7
          return idx < todayIdx || (idx === todayIdx && ist.hour >= P.hour + 1)
        }).length
        const up = (M.uploaded.get(b.id) ?? []).length
        value += ` · ${up} of ${dueSoFar} uploaded this week`
        rule += `; Rules: ${P.weekMix === 'random' ? `${P.minPerWeek}–${P.maxPerWeek}` : P.perWeek} uploads a week to Google`
        if (status === 'ok' && up < dueSoFar) status = 'warn'
        if (!google.has(b.id)) {
          status = 'bad'
          value = 'Google not connected'
        }
      }
      if (stalled) value = `${waiting.length} waiting, none optimized since yesterday`
      checks.push({ key: 'photos', label: 'Photos', status, value, rule })
    } else checks.push({ key: 'photos', label: 'Photos', status: 'off', value: 'Off', rule: 'Automatic photo optimizing is off' })

    // Videos: this month vs the plan days so far; failed or stuck renders
    if (vs.auto === true) {
      const V = L.videos
      const dueSoFar = videoDays(b.id, ist.y, ist.m, V.perMonth).filter((d) => d < ist.d || (d === ist.d && ist.hour >= V.hour + 1)).length
      const rows = M.videos.get(b.id) ?? []
      const made = rows.filter((v: Any) => new Date(v.created_at).getTime() >= monthStart).length
      const failed = rows.filter((v: Any) => v.status === 'failed' && Date.now() - new Date(v.updated_at).getTime() < 7 * DAY).length
      const stuck = rows.filter((v: Any) => v.status === 'rendering' && Date.now() - new Date(v.updated_at).getTime() > 20 * MIN).length
      checks.push({
        key: 'videos',
        label: 'Videos',
        status: stuck || failed ? 'bad' : made < dueSoFar ? 'warn' : 'ok',
        value: stuck ? `${stuck} stuck rendering` : failed ? `${failed} failed this week` : `${made} of ${dueSoFar} due this month`,
        rule: `Rules: ${V.perMonth} a month, on the plan days`,
      })
    } else checks.push({ key: 'videos', label: 'Videos', status: 'off', value: 'Off', rule: 'Automatic videos are off' })

    // Weekly FAQ: one at least every week (Rules: weekday, at least N days apart)
    if (w.autoFaq === true) {
      const last = (M.faqs.get(b.id) ?? [])[0] as Any
      const age = last ? (Date.now() - new Date(last.created_at).getTime()) / DAY : Infinity
      const limit = Math.max(7, L.faq.minGapDays) + 2
      checks.push({
        key: 'faq',
        label: 'Weekly FAQ',
        status: age <= limit ? 'ok' : age <= limit + 7 ? 'warn' : 'bad',
        value: last ? `Last added ${Math.floor(age)} day${Math.floor(age) === 1 ? '' : 's'} ago` : 'None yet',
        rule: 'Rules: one new FAQ a week',
      })
    } else checks.push({ key: 'faq', label: 'Weekly FAQ', status: 'off', value: 'Off', rule: 'Weekly FAQ is off' })

    // Blog: an article since the last blog day (10th / 25th by default), allowing a day
    if (w.autoBlog === true) {
      const B = L.blog
      const cands = [istAt(ist.y, ist.m, B.day1, B.hour), istAt(ist.y, ist.m, B.day2, B.hour), istAt(ist.y, ist.m - 1, B.day1, B.hour), istAt(ist.y, ist.m - 1, B.day2, B.hour)]
        .map((t) => t.getTime())
        .filter((t) => t <= Date.now() - DAY)
      const lastDue = cands.length ? Math.max(...cands) : 0
      const last = (M.blogs.get(b.id) ?? [])[0] as Any
      const lastAt = last ? new Date(last.created_at).getTime() : 0
      checks.push({
        key: 'blog',
        label: 'Blog',
        status: !lastDue || lastAt >= lastDue - DAY ? 'ok' : 'warn',
        value: last ? `Last article ${Math.floor((Date.now() - lastAt) / DAY)} days ago` : 'None yet',
        rule: `Rules: an article on the ${B.day1}th and ${B.day2}th`,
      })
    } else checks.push({ key: 'blog', label: 'Blog', status: 'off', value: 'Off', rule: 'Automatic blog is off' })

    const on = checks.filter((c) => c.status !== 'off')
    const status: Status = on.some((c) => c.status === 'bad') ? 'bad' : on.some((c) => c.status === 'warn') ? 'warn' : on.length ? 'ok' : 'off'
    out.push({ id: b.id, name: b.name, status, checks })
  }
  return out
}

/* ---------------- one business: planned vs done, item by item ---------------- */

type ItemStatus = 'done' | 'waiting' | 'missed' | 'failed' | 'planned'
interface Item {
  when: string // the planned (or actual) time, ISO
  status: ItemStatus
  title: string
  detail?: string
  link?: string
}
interface Section {
  key: string
  title: string
  on: boolean
  rule: string
  summary: string
  items: Item[]
}

const GRACE = HOUR // a planned item counts as missed an hour after its time
const istKey = (t: Date | number | string) => {
  const d = istDate(new Date(t))
  return `${d.y}-${d.m}-${d.d}`
}
const cut = (t: unknown, n = 140) => {
  const s = String(t ?? '').replace(/\s+/g, ' ').trim()
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}
const dueState = (at: number): ItemStatus => (at + GRACE < Date.now() ? 'missed' : 'planned')

async function planCheck(admin: SupabaseClient, businessId: string) {
  const { data: b } = await admin.from('businesses').select('id, name, post_settings, image_seo, ai, widget_settings, video_settings, optimize, scheduling').eq('id', businessId).maybeSingle()
  if (!b) throw new Error('Business not found')
  const L = await loadLogic(admin, businessId)
  const now = new Date()
  const ist = istDate(now)
  const thisWeek = istWeekStart(now)
  const lastWeek = istWeekStart(new Date(thisWeek - DAY))
  const thisMonth = istMonthStart(now)
  const lastMonth = istMonthStart(new Date(thisMonth - DAY))
  const ps = (b.post_settings ?? {}) as Any
  const iso = (b.image_seo ?? {}) as Any
  const w = (b.widget_settings ?? {}) as Any
  const vs = (b.video_settings ?? {}) as Any
  const ai = (b.ai ?? {}) as Any
  const { data: conn } = await admin.from('google_connections').select('location_name').eq('business_id', businessId).maybeSingle()
  const google = !!(conn as Any)?.location_name
  const sections: Section[] = []
  const weekDays = (ws: number, dows: number[], hour: number) =>
    dows
      .map((dow) => {
        const s0 = istDate(new Date(ws))
        return istAt(s0.y, s0.m, s0.d + ((dow + 6) % 7), hour).getTime()
      })
      .sort((a, c) => a - c)

  /* Google posts (and their social copies): last week + this week */
  {
    const P = L.posts
    const plan = [...weekDays(lastWeek, postWeekdays(businessId, lastWeek, P), P.hour), ...weekDays(thisWeek, postWeekdays(businessId, thisWeek, P), P.hour)]
    const { data: rows } = await admin
      .from('business_posts')
      .select('id, status, summary, scheduled_for, published_at, gbp_post_url, error')
      .eq('business_id', businessId)
      .neq('status', 'draft')
      .or(`published_at.gte.${new Date(lastWeek).toISOString()},scheduled_for.gte.${new Date(lastWeek).toISOString()}`)
      .limit(100)
    const posts = ((rows ?? []) as Any[]).filter((p) => p.status !== 'rejected' && (p.published_at || p.scheduled_for) && new Date(p.published_at ?? p.scheduled_for).getTime() < thisWeek + 7 * DAY)
    const { data: socialRows } = await admin.from('social_posts').select('source_post_id, results, status').in('source_post_id', posts.map((p) => p.id).concat(['00000000-0000-0000-0000-000000000000']))
    const social = new Map(((socialRows ?? []) as Any[]).map((x) => [x.source_post_id, x]))
    const used = new Set<string>()
    const items: Item[] = []
    const socialLine = (id: string) => {
      const sp = social.get(id)
      if (!sp) return ''
      const r = (sp.results ?? {}) as Any
      const parts = Object.keys(r).map((ch) => `${ch[0].toUpperCase()}${ch.slice(1)} ${r[ch]?.ok ? '✓' : '✗'}`)
      return parts.length ? ` · ${parts.join(' · ')}` : ''
    }
    const postItem = (p: Any, at: number): Item => {
      const t = p.published_at ?? p.scheduled_for
      if (p.status === 'published') return { when: t, status: 'done', title: 'Published on Google', detail: cut(p.summary) + socialLine(p.id), link: p.gbp_post_url || undefined }
      if (p.status === 'failed') return { when: t, status: 'failed', title: 'Failed', detail: cut(p.error || p.summary) }
      const tt = new Date(p.scheduled_for ?? at).getTime()
      return tt + GRACE < Date.now()
        ? { when: p.scheduled_for, status: 'missed', title: 'Written but not sent', detail: cut(p.summary) }
        : { when: p.scheduled_for, status: 'planned', title: 'Written, scheduled', detail: cut(p.summary) }
    }
    for (const at of plan) {
      const p = posts.find((x) => !used.has(x.id) && istKey(x.published_at ?? x.scheduled_for) === istKey(at))
      if (p) {
        used.add(p.id)
        items.push(postItem(p, at))
      } else items.push({ when: new Date(at).toISOString(), status: dueState(at), title: dueState(at) === 'missed' ? 'Nothing posted' : 'Planned' })
    }
    for (const p of posts.filter((x) => !used.has(x.id) && (x.published_at || x.scheduled_for) && new Date(x.published_at ?? x.scheduled_for).getTime() >= lastWeek)) {
      const it = postItem(p, Date.now())
      items.push({ ...it, title: `Extra: ${it.title.toLowerCase()}` })
    }
    items.sort((a, c) => new Date(a.when).getTime() - new Date(c.when).getTime())
    sections.push(summarize({ key: 'posts', title: 'Google & social posts', on: ps.auto === true, rule: `${P.weekMix === 'random' ? `${P.minPerWeek}–${P.maxPerWeek}` : P.perWeek} a week at ${hourText(P.hour)}${google ? '' : ' · Google is not connected'}`, items, period: 'last week and this week' }))
  }

  /* Photo uploads to Google: last week + this week; optimizing as a summary */
  {
    const P = L.photos
    const plan = [...weekDays(lastWeek, photoWeekdays(businessId, lastWeek, P), P.hour), ...weekDays(thisWeek, photoWeekdays(businessId, thisWeek, P), P.hour)]
    const { data: up } = await admin.from('business_photos').select('gbp_uploaded_at').eq('business_id', businessId).gte('gbp_uploaded_at', new Date(lastWeek).toISOString()).limit(500)
    const byDay = new Map<string, number>()
    for (const x of (up ?? []) as Any[]) byDay.set(istKey(x.gbp_uploaded_at), (byDay.get(istKey(x.gbp_uploaded_at)) ?? 0) + 1)
    const items: Item[] = plan.map((at) => {
      const n = byDay.get(istKey(at)) ?? 0
      byDay.delete(istKey(at))
      return n ? { when: new Date(at).toISOString(), status: 'done', title: `${n} photo${n === 1 ? '' : 's'} uploaded to Google` } : { when: new Date(at).toISOString(), status: dueState(at), title: dueState(at) === 'missed' ? 'No photos uploaded' : 'Planned' }
    })
    for (const [k, n] of byDay) {
      const [y, m, d] = k.split('-').map(Number)
      items.push({ when: istAt(y, m, d, P.hour).toISOString(), status: 'done', title: `Extra: ${n} photo${n === 1 ? '' : 's'} uploaded` })
    }
    items.sort((a, c) => new Date(a.when).getTime() - new Date(c.when).getTime())
    const [{ count: waiting }, { count: failed }, { count: optimized }] = await Promise.all([
      admin.from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', businessId).is('optimized_at', null).is('seo_error', null),
      admin.from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', businessId).not('seo_error', 'is', null),
      admin.from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', businessId).gte('optimized_at', new Date(Date.now() - 7 * DAY).toISOString()),
    ])
    const sec = summarize({
      key: 'photos',
      title: 'Photo uploads to Google',
      on: iso.uploadToGoogle === true,
      rule: `${P.weekMix === 'random' ? `${P.minPerWeek}–${P.maxPerWeek}` : P.perWeek} upload day${P.perWeek === 1 && P.weekMix !== 'random' ? '' : 's'} a week at ${hourText(P.hour)}`,
      items,
      period: 'last week and this week',
    })
    sec.summary += ` · Optimizing (${iso.auto === true ? 'on' : 'off'}): ${optimized ?? 0} done in 7 days, ${waiting ?? 0} waiting, ${failed ?? 0} failed`
    sections.push(sec)
  }

  /* Videos: last month + this month, nth plan day ↔ nth video made that month */
  {
    const V = L.videos
    const { data: rows } = await admin.from('business_videos').select('status, title, created_at, youtube, error').eq('business_id', businessId).gte('created_at', new Date(lastMonth).toISOString()).order('created_at').limit(50)
    const items: Item[] = []
    for (const ms of [lastMonth, thisMonth]) {
      const m = istDate(new Date(ms))
      const days = videoDays(businessId, m.y, m.m, V.perMonth).sort((a, c) => a - c)
      const next = ms === lastMonth ? thisMonth : Infinity
      const made = ((rows ?? []) as Any[]).filter((v) => new Date(v.created_at).getTime() >= ms && new Date(v.created_at).getTime() < next)
      days.forEach((d, i) => {
        const at = istAt(m.y, m.m, d, V.hour).getTime()
        const v = made[i]
        if (!v) return items.push({ when: new Date(at).toISOString(), status: dueState(at), title: dueState(at) === 'missed' ? 'No video made' : 'Planned' })
        const yt = (v.youtube ?? {}) as Any
        const st: Record<string, [ItemStatus, string]> = {
          posted: ['done', 'Posted on YouTube'],
          approved: ['done', yt.ok === false ? 'Approved, YouTube upload failed' : 'Approved'],
          ready: ['waiting', 'Made, waiting for approval'],
          rendering: ['waiting', 'Being made'],
          draft: ['waiting', 'Script written, not made yet'],
          failed: ['failed', 'Failed'],
          rejected: ['failed', 'Rejected'],
        }
        const [status, title] = st[v.status] ?? ['waiting', v.status]
        items.push({ when: v.created_at, status: yt.ok === false && v.status === 'approved' ? 'failed' : status, title, detail: cut(v.status === 'failed' ? v.error || v.title : v.title), link: yt.url || undefined })
      })
      made.slice(days.length).forEach((v) => items.push({ when: v.created_at, status: 'done', title: `Extra: ${v.status}`, detail: cut(v.title) }))
    }
    sections.push(summarize({ key: 'videos', title: 'Videos', on: vs.auto === true, rule: `${V.perMonth} a month, from ${hourText(V.hour)} on the plan days`, items, period: 'last month and this month' }))
  }

  /* Review replies: every Google review in the lookback */
  {
    const look = L.replies.lookbackDays
    const ignored = new Set<string>(((b.optimize as Any)?.ignoredReplies ?? []) as string[])
    const { data: rows } = await admin
      .from('reviews')
      .select('id, author, rating, text, reply_text, reply_source, review_created_at, google_review_id')
      .eq('business_id', businessId)
      .gte('review_created_at', new Date(Date.now() - look * DAY).toISOString())
      .order('review_created_at', { ascending: false })
      .limit(60)
    const items: Item[] = ((rows ?? []) as Any[]).map((r) => {
      const who = `${r.author || 'Customer'} · ${'★'.repeat(Math.max(0, Math.min(5, Number(r.rating) || 0)))}`
      const replied = !!r.reply_text && r.reply_source !== 'draft'
      if (replied) return { when: r.review_created_at, status: 'done', title: `Replied — ${who}`, detail: cut(r.reply_text) }
      if (ignored.has(r.id)) return { when: r.review_created_at, status: 'done', title: `Skipped by you — ${who}`, detail: cut(r.text) }
      if (!r.google_review_id || String(r.google_review_id).startsWith('places/')) return { when: r.review_created_at, status: 'waiting', title: `Can’t reply (not from the connected Google profile) — ${who}`, detail: cut(r.text) }
      const late = Date.now() - new Date(r.review_created_at).getTime() > DAY
      return { when: r.review_created_at, status: late ? 'missed' : 'waiting', title: `${late ? 'Not replied' : 'Reply due'} — ${who}`, detail: cut(r.text) }
    })
    sections.push(summarize({ key: 'replies', title: 'Review replies', on: ai.autoPostPositive === true, rule: `Every Google review in the last ${look} days answered within 24 hours${google ? '' : ' · Google is not connected'}`, items, period: `last ${look} days` }))
  }

  /* Review requests: per day, last 7 days */
  {
    const { data: rows } = await admin.from('messages').select('status, created_at, error').eq('business_id', businessId).neq('kind', 'test').gte('created_at', new Date(Date.now() - 7 * DAY).toISOString()).limit(5000)
    const days = new Map<string, { at: string; sent: number; failed: number; err: string }>()
    for (const m of (rows ?? []) as Any[]) {
      const k = istKey(m.created_at)
      const d = days.get(k) ?? { at: m.created_at, sent: 0, failed: 0, err: '' }
      if (m.status === 'failed') {
        d.failed++
        d.err ||= String(m.error ?? '')
      } else d.sent++
      days.set(k, d)
    }
    const items: Item[] = [...days.values()].map((d) => ({
      when: d.at,
      status: d.failed && !d.sent ? 'failed' : d.failed ? 'waiting' : 'done',
      title: `${d.sent} sent${d.failed ? ` · ${d.failed} failed` : ''}`,
      detail: d.failed ? cut(d.err, 160) : undefined,
    }))
    items.sort((a, c) => new Date(a.when).getTime() - new Date(c.when).getTime())
    sections.push(summarize({ key: 'requests', title: 'Review requests', on: true, rule: 'Sent to contacts as they come due, 9 AM–7 PM', items, period: 'last 7 days' }))
  }

  /* New contacts per day: last 7 days, each day the limit vs how many started */
  {
    const limit = dailyLimit(b)
    if (!limit) sections.push(summarize({ key: 'newlimit', title: 'New contacts per day', on: false, rule: 'No limit: every new contact is sent as scheduled', items: [], period: 'last 7 days' }))
    else {
      const d = await newContactsData(admin, businessId, 7)
      const items: Item[] = []
      const todayStart = istDayStart(Date.now())
      for (let day = d.from; day <= todayStart; day += DAY) {
        const started = d.perDay.get(istKey(day))?.size ?? 0
        // someone was already in line that day (due before 7 PM IST) but fewer than the limit started
        const lineThatDay = d.waiting.filter((t) => t < day + 19 * HOUR).length
        const behind = started < limit && lineThatDay > 0
        const isToday = day === todayStart
        const status: ItemStatus = started > limit ? 'failed' : behind ? (isToday && Date.now() < day + 19 * HOUR ? 'waiting' : 'missed') : 'done'
        items.push({
          when: new Date(day + 9 * HOUR).toISOString(),
          status,
          title: `${started} of ${limit} new contacts started`,
          detail: started > limit ? 'More than the limit started (contacts sent from the Contacts menu also count)' : behind ? `${lineThatDay} were waiting — check sending is not paused and the monthly limit is not used up` : undefined,
        })
      }
      if (d.waiting.length)
        items.push({ when: new Date(todayStart + DAY + 9 * HOUR).toISOString(), status: 'planned', title: `${d.waiting.length} new contacts waiting in line`, detail: `About ${Math.ceil(d.waiting.length / limit)} more day(s) at ${limit} a day` })
      sections.push(summarize({ key: 'newlimit', title: 'New contacts per day', on: true, rule: `At most ${limit} new contacts get the first request each day, oldest first; follow-ups go as scheduled`, items, period: 'last 7 days' }))
    }
  }

  /* Weekly FAQ: last 4 weeks */
  {
    const F = L.faq
    const from = thisWeek - 3 * 7 * DAY
    const { data: rows } = await admin.from('faqs').select('question, created_at').eq('business_id', businessId).gte('created_at', new Date(from).toISOString()).order('created_at')
    const items: Item[] = []
    for (let ws = from; ws <= thisWeek; ws += 7 * DAY) {
      const at = weekDays(ws, [F.weekday], F.hour)[0]
      const f = ((rows ?? []) as Any[]).find((x) => new Date(x.created_at).getTime() >= ws && new Date(x.created_at).getTime() < ws + 7 * DAY)
      items.push(f ? { when: f.created_at, status: 'done', title: 'FAQ added', detail: cut(f.question) } : { when: new Date(at).toISOString(), status: dueState(at), title: dueState(at) === 'missed' ? 'No FAQ added' : 'Planned' })
    }
    sections.push(summarize({ key: 'faq', title: 'Weekly FAQ', on: w.autoFaq === true, rule: `One a week, ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][F.weekday] ?? 'weekly'} at ${hourText(F.hour)}`, items, period: 'last 4 weeks' }))
  }

  /* Blog: last month + this month, on day1 / day2 */
  {
    const B = L.blog
    const { data: rows } = await admin.from('blog_posts').select('title, slug, created_at').eq('business_id', businessId).gte('created_at', new Date(lastMonth - 2 * DAY).toISOString()).order('created_at')
    const posts = (rows ?? []) as Any[]
    const plan: number[] = []
    for (const ms of [lastMonth, thisMonth]) {
      const m = istDate(new Date(ms))
      plan.push(istAt(m.y, m.m, B.day1, B.hour).getTime(), istAt(m.y, m.m, B.day2, B.hour).getTime())
    }
    plan.sort((a, c) => a - c)
    const used = new Set<string>()
    const items: Item[] = plan.map((at, i) => {
      const until = plan[i + 1] ?? Infinity
      const p = posts.find((x) => !used.has(x.slug) && new Date(x.created_at).getTime() >= at - 2 * DAY && new Date(x.created_at).getTime() < until - 2 * DAY)
      if (p) {
        used.add(p.slug)
        return { when: p.created_at, status: 'done', title: 'Article written', detail: cut(p.title) }
      }
      return { when: new Date(at).toISOString(), status: dueState(at), title: dueState(at) === 'missed' ? 'No article written' : 'Planned' }
    })
    sections.push(summarize({ key: 'blog', title: 'Blog articles', on: w.autoBlog === true, rule: `On the ${B.day1}th and ${B.day2}th at ${hourText(B.hour)}`, items, period: 'last month and this month' }))
  }

  return { business: { id: b.id, name: b.name, google }, sections }
}

function hourText(h: number) {
  const x = ((Math.round(h) % 24) + 24) % 24
  return `${x % 12 || 12} ${x < 12 ? 'AM' : 'PM'}`
}

function summarize(s: { key: string; title: string; on: boolean; rule: string; items: Item[]; period: string }): Section {
  const n = (st: ItemStatus) => s.items.filter((i) => i.status === st).length
  const due = s.items.filter((i) => i.status !== 'planned').length
  const parts = [`${n('done')} of ${due} done (${s.period})`]
  if (n('missed')) parts.push(`${n('missed')} missed`)
  if (n('failed')) parts.push(`${n('failed')} failed`)
  if (n('waiting')) parts.push(`${n('waiting')} waiting`)
  if (n('planned')) parts.push(`${n('planned')} still to come`)
  return { key: s.key, title: s.title, on: s.on, rule: s.rule, summary: parts.join(' · '), items: s.items }
}
