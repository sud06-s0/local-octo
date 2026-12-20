// supabase/functions/health/index.ts
// Agency page "Automation health": one simple report of whether the automations run as Rules & Logic says.
//  POST {} (signed in, agency logins only) -> {
//    jobs: each scheduled job (cron-job.org → edge function): last run, ok / failed / late / never, runs and failures in 24 h
//          (from public.cron_runs, written by _shared/cronLog.ts in each job)
//    businesses: per business, a check for each automation that is switched on, compared with the rules:
//          review requests (last 24 h), review replies (unanswered > 24 h), posts (this week vs plan), photos
//          (optimizing queue, uploads this week vs plan), videos (this month vs plan), weekly FAQ, blog (10th / 25th)
//  }
// Read-only: it changes nothing. Verify JWT: off (the sign-in is checked here).
import { adminClient, getUser, isAgency } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { loadLogic } from '../_shared/logic.ts'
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
  { job: 'planner', label: 'Replies, FAQ, blog', every: 60, what: 'AI review replies, review sync, weekly FAQ, blog articles' },
  { job: 'video', label: 'Videos', every: 60, what: 'Makes the month’s automatic videos on their plan days' },
  { job: 'account-manager', label: 'Account Manager', every: 1440, what: 'Client emails, monthly report, website report' },
]

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  const admin = adminClient()
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in again' }, 401)
  if (!(await isAgency(admin, user.id))) return json({ error: 'Agency logins only' }, 403)
  try {
    const [jobs, businesses] = await Promise.all([jobChecks(admin), businessChecks(admin)])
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

/* ---------------- per business ---------------- */

async function businessChecks(admin: SupabaseClient) {
  const { data: rows } = await admin
    .from('businesses')
    .select('id, name, post_settings, image_seo, ai, widget_settings, video_settings, optimize')
    .order('name')
    .limit(300)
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
    admin.from('business_photos').select('business_id, created_at').in('business_id', ids).is('optimized_at', null).is('seo_error', null).limit(10000),
    admin.from('business_photos').select('business_id').in('business_id', ids).not('seo_error', 'is', null).limit(10000),
    admin.from('business_photos').select('business_id, gbp_uploaded_at').in('business_id', ids).gte('gbp_uploaded_at', new Date(weekStart).toISOString()).limit(5000),
    admin.from('business_videos').select('business_id, status, created_at, updated_at').in('business_id', ids).gte('created_at', new Date(Math.min(monthStart, Date.now() - 7 * DAY)).toISOString()).limit(5000),
    admin.from('faqs').select('business_id, created_at').in('business_id', ids).order('created_at', { ascending: false }).limit(10000),
    admin.from('blog_posts').select('business_id, created_at').in('business_id', ids).order('created_at', { ascending: false }).limit(10000),
    admin.from('google_connections').select('business_id, location_name').in('business_id', ids),
  ])
  const by = <T extends { business_id: string }>(r: { data: T[] | null }) => {
    const m = new Map<string, T[]>()
    for (const x of r.data ?? []) m.set(x.business_id, [...(m.get(x.business_id) ?? []), x])
    return m
  }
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
        status: !google.has(b.id) ? 'bad' : stuck || failed ? 'bad' : published < dueSoFar ? 'warn' : 'ok',
        value: !google.has(b.id)
          ? 'Google not connected'
          : stuck
            ? `${stuck} overdue, not sent`
            : failed
              ? `${failed} failed this week`
              : `${published} of ${dueSoFar} due this week`,
        rule: `Rules: ${planText} (${days.length} this week)`,
      })
    } else checks.push({ key: 'posts', label: 'Posts', status: 'off', value: 'Off', rule: 'Automatic posting is off' })

    // Photos: the optimizing queue keeps moving; uploads this week vs the plan's photo days
    if (iso.auto === true) {
      const waiting = M.waiting.get(b.id) ?? []
      const oldest = waiting.reduce((t: number, p: Any) => Math.min(t, new Date(p.created_at).getTime()), Date.now())
      const stalled = waiting.length > 0 && Date.now() - oldest > 2 * HOUR
      const errors = (M.errors.get(b.id) ?? []).length
      let value = waiting.length ? `${waiting.length} waiting to optimize` : 'All optimized'
      let status: Status = stalled ? 'bad' : errors ? 'warn' : 'ok'
      if (errors) value += ` · ${errors} failed`
      let rule = 'New photos optimized within minutes'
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
      if (stalled) value = `${waiting.length} waiting over 2 h (not moving)`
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
