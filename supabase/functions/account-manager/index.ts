// supabase/functions/account-manager/index.ts
// Automation → Account Manager emails. Called once a day by cron-job.org with header `x-cron-secret: <CRON_SECRET>`
// (or POST { businessId, test: true } by a signed-in member to send every switched-on email once, as a test).
// For each business with businesses.account_manager set, sends the switched-on emails when due:
//  updates        every N days: "Anything new to post about?" (replies go to the "copy of response" people)
//  lowReviews     fewer than 4 new Google reviews in the last 30 days          (at most weekly)
//  greatReviews   3+ five-star reviews in the last 7 days                       (at most weekly)
//  greatImages    5+ photos uploaded in the last 7 days                         (at most weekly)
//  needImages     no photos uploaded in the last 30 days                        (at most weekly)
//  profileChange  the Google profile's name, phone, website, description, hours or categories changed (daily check)
//  weeklySummary  what was done in the last 7 days                              (weekly)
//  report         the monthly report, once a month from Rules → Monthly report day (default the 1st): you choose the subject, the opening lines and which
//                 sections go in — Google performance (calls, website clicks, directions, views), reviews,
//                 work done, ranking. Settings in account_manager.report.
// Email: Gmail SMTP (GMAIL_USER + GMAIL_APP_PASSWORD, optional GMAIL_FROM). Links use APP_URL (default review.localocto.com).

import { adminClient, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight, safeEqual } from '../_shared/http.ts'
import { sendGmail } from '../_shared/email.ts'
import { accessTokenFor, gbp } from '../_shared/gbp.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { functionsUrl } from '../_shared/supabase.ts'
import { loadLogic } from '../_shared/logic.ts'
import { istDate, istMonthKey } from '../_shared/plan.ts'
import { recordCron } from '../_shared/cronLog.ts'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const DAY = 86_400_000
const WEEK = 7 * DAY
const APP = () => (Deno.env.get('APP_URL') || 'https://review.localocto.com').replace(/\/+$/, '')
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)

type AlertKey = 'lowReviews' | 'greatReviews' | 'greatImages' | 'profileChange' | 'needImages' | 'weeklySummary'
interface Alert {
  on: boolean
  to: 'me' | 'people'
  emails: string[]
}
interface ReportCfg {
  on: boolean
  to: 'me' | 'people'
  emails: string[]
  subject?: string
  intro?: string
  sections?: Partial<Record<'performance' | 'reviews' | 'work' | 'ranking', boolean>>
}
interface AM {
  me?: string
  report?: ReportCfg
  updates?: { on: boolean; everyDays: number; ask: 'me' | 'other' | 'both'; askEmails: string[]; copy: 'nobody' | 'me' | 'other' | 'both'; copyEmails: string[] }
  alerts?: Partial<Record<AlertKey, Alert>>
  sent?: Record<string, string>
  snapshot?: Record<string, string>
}

const uniq = (xs: string[]) => [...new Set(xs.map((x) => x.trim().toLowerCase()).filter(emailOk))]
const alertTo = (am: AM, a: Alert | undefined) => uniq(a?.to === 'people' ? a.emails ?? [] : [am.me ?? ''])
const pick = (mode: string, me: string | undefined, others: string[]) => uniq(mode === 'me' ? [me ?? ''] : mode === 'other' ? others : mode === 'both' ? [me ?? '', ...others] : [])

function html(business: string, title: string, lines: string[], button?: { label: string; url: string }) {
  return `<!DOCTYPE html><html><body style="margin:0;background:#f6f5fa;font-family:Arial,Helvetica,sans-serif;color:#1f1b2e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f5fa;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:16px">
<tr><td style="padding:28px 28px 6px;font-size:13px;color:#7c3aed;font-weight:700">${esc(business)}</td></tr>
<tr><td style="padding:0 28px 8px;font-size:20px;font-weight:700">${esc(title)}</td></tr>
<tr><td style="padding:8px 28px 8px;font-size:15px;line-height:1.6">${lines.map((l) => `<p style="margin:0 0 10px">${esc(l)}</p>`).join('')}</td></tr>
${button ? `<tr><td align="center" style="padding:10px 28px 30px"><a href="${esc(button.url)}" style="display:inline-block;background:#7c3aed;color:#fff;text-decoration:none;font-weight:700;padding:13px 28px;border-radius:10px">${esc(button.label)}</a></td></tr>` : ''}
<tr><td style="padding:0 28px 24px;font-size:12px;color:#8a8597">Sent by your Local Octo account manager. Change these emails in Automation → Account Manager.</td></tr>
</table></td></tr></table></body></html>`
}

async function mail(to: string[], business: string, subject: string, title: string, lines: string[], button?: { label: string; url: string }, replyTo?: string) {
  const user = Deno.env.get('GMAIL_USER') ?? ''
  const pass = (Deno.env.get('GMAIL_APP_PASSWORD') ?? '').replace(/\s/g, '')
  if (!user || !pass) throw new Error('GMAIL_USER / GMAIL_APP_PASSWORD are not set')
  const text = [title, '', ...lines, button ? `\n${button.label}: ${button.url}` : ''].join('\n')
  const out: string[] = []
  for (const t of to) {
    const r = await sendGmail({ user, pass, from: Deno.env.get('GMAIL_FROM') || undefined }, { to: t, fromName: 'Local Octo', subject: `${subject} · ${business}`, text, html: html(business, title, lines, button), replyTo })
    if (!r.ok) console.error('account-manager email', t, r.error)
    else out.push(t)
  }
  return out
}

/** Google profile fields we watch for changes. null when Google is not connected. */
async function profileSnapshot(admin: SupabaseClient, businessId: string): Promise<Record<string, string> | null> {
  try {
    const { token, conn } = await accessTokenFor(admin, businessId)
    if (!conn.location_name) return null
    const l = await gbp(token, `https://mybusinessbusinessinformation.googleapis.com/v1/${conn.location_name}?readMask=title,phoneNumbers,websiteUri,profile,regularHours,categories`)
    const hours = ((l.regularHours?.periods ?? []) as Any[])
      .map((p) => `${p.openDay} ${p.openTime?.hours ?? 0}:${String(p.openTime?.minutes ?? 0).padStart(2, '0')}-${p.closeTime?.hours ?? 0}:${String(p.closeTime?.minutes ?? 0).padStart(2, '0')}`)
      .join(', ')
    return {
      Name: String(l.title ?? ''),
      Phone: String(l.phoneNumbers?.primaryPhone ?? ''),
      Website: String(l.websiteUri ?? ''),
      Description: String(l.profile?.description ?? ''),
      Hours: hours,
      Category: String(l.categories?.primaryCategory?.displayName ?? ''),
    }
  } catch (e) {
    console.error('account-manager profile', businessId, String(e))
    return null
  }
}

/** Google performance totals for the last 30 days (Google's newest 2 days are not ready yet). null if not available. */
async function performance30(admin: SupabaseClient, businessId: string) {
  try {
    const { token, conn } = await accessTokenFor(admin, businessId)
    if (!conn.location_name) return null
    const end = new Date(Date.now() - 2 * DAY)
    const start = new Date(end.getTime() - 29 * DAY)
    const q = new URLSearchParams({
      'dailyRange.startDate.year': String(start.getUTCFullYear()),
      'dailyRange.startDate.month': String(start.getUTCMonth() + 1),
      'dailyRange.startDate.day': String(start.getUTCDate()),
      'dailyRange.endDate.year': String(end.getUTCFullYear()),
      'dailyRange.endDate.month': String(end.getUTCMonth() + 1),
      'dailyRange.endDate.day': String(end.getUTCDate()),
    })
    for (const m of ['CALL_CLICKS', 'WEBSITE_CLICKS', 'BUSINESS_DIRECTION_REQUESTS', 'BUSINESS_IMPRESSIONS_DESKTOP_SEARCH', 'BUSINESS_IMPRESSIONS_MOBILE_SEARCH', 'BUSINESS_IMPRESSIONS_DESKTOP_MAPS', 'BUSINESS_IMPRESSIONS_MOBILE_MAPS'])
      q.append('dailyMetrics', m)
    const body = await gbp(token, `https://businessprofileperformance.googleapis.com/v1/${conn.location_name}:fetchMultiDailyMetricsTimeSeries?${q}`)
    const t = { calls: 0, website: 0, directions: 0, views: 0 }
    for (const g of (body?.multiDailyMetricTimeSeries ?? []) as Any[])
      for (const series of (g?.dailyMetricTimeSeries ?? []) as Any[]) {
        const metric = String(series?.dailyMetric ?? '')
        for (const v of (series?.timeSeries?.datedValues ?? []) as Any[]) {
          const n = Number(v?.value ?? 0) || 0
          if (metric === 'CALL_CLICKS') t.calls += n
          else if (metric === 'WEBSITE_CLICKS') t.website += n
          else if (metric === 'BUSINESS_DIRECTION_REQUESTS') t.directions += n
          else t.views += n
        }
      }
    return t
  } catch (e) {
    console.error('account-manager performance', businessId, String(e))
    return null
  }
}

async function runBusiness(admin: SupabaseClient, b: Any, force: boolean) {
  const am = (b.account_manager ?? {}) as AM
  // Switched off from the Automation menu: nothing is sent (a test send with force still works)
  if ((am as Any).paused === true && !force) return []
  const sent = { ...(am.sent ?? {}) }
  const now = Date.now()
  const due = (key: string, every: number) => force || !sent[key] || now - new Date(sent[key]).getTime() >= every - 3_600_000
  const name = String(b.name ?? 'Your business')
  const app = APP()
  const done: string[] = []
  const since = (ms: number) => new Date(now - ms).toISOString()
  const count = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0

  // Ask for news to post about
  const u = am.updates
  if (u?.on && due('updates', Math.max(1, Number(u.everyDays) || 10) * DAY)) {
    const to = pick(u.ask, am.me, u.askEmails ?? [])
    const copy = pick(u.copy, am.me, u.copyEmails ?? [])
    if (to.length) {
      await mail(
        to,
        name,
        'Anything new to post about?',
        `Anything new at ${name} to post about?`,
        [
          'New courses, results, events, offers, staff, or anything customers should know — just reply to this email with a few lines and we will turn it into Google posts.',
          'Photos help too: use the button to upload them from your phone.',
        ],
        b.public_key ? { label: 'Upload photos', url: `${app}/upload/${b.public_key}` } : undefined,
        copy.join(', ') || undefined,
      )
      sent.updates = new Date().toISOString()
      done.push('updates')
    }
  }

  const A = am.alerts ?? {}
  const on = (k: AlertKey) => !!A[k]?.on && alertTo(am, A[k]).length > 0

  if (on('lowReviews') && due('lowReviews', WEEK)) {
    const n = await count(admin.from('reviews').select('id', { count: 'exact', head: true }).eq('business_id', b.id).gte('review_created_at', since(30 * DAY)))
    if (n < 4 || force) {
      await mail(alertTo(am, A.lowReviews), name, 'You’re not getting enough reviews', 'You’re not getting enough reviews', [`${name} got ${n} new Google review${n === 1 ? '' : 's'} in the last 30 days. Businesses that rank well get several every week.`, 'Add more customers so review requests go out to them.'], { label: 'Add customers', url: `${app}/contacts?tab=add` })
      sent.lowReviews = new Date().toISOString()
      done.push('lowReviews')
    }
  }

  if (on('greatReviews') && due('greatReviews', WEEK)) {
    const n = await count(admin.from('reviews').select('id', { count: 'exact', head: true }).eq('business_id', b.id).eq('rating', 5).gte('review_created_at', since(WEEK)))
    if (n >= 3 || force) {
      await mail(alertTo(am, A.greatReviews), name, 'Doing great with reviews', 'You’re doing great with reviews!', [`${n} new five-star Google review${n === 1 ? '' : 's'} this week. Keep adding customers to keep it going.`], { label: 'See reviews', url: `${app}/reviews` })
      sent.greatReviews = new Date().toISOString()
      done.push('greatReviews')
    }
  }

  const photos7 = on('greatImages') || on('weeklySummary') ? await count(admin.from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', b.id).neq('source', 'gbp').gte('created_at', since(WEEK))) : 0
  if (on('greatImages') && due('greatImages', WEEK) && (photos7 >= 5 || force)) {
    await mail(alertTo(am, A.greatImages), name, 'Doing great with image uploading', 'You’re doing great with photos!', [`${photos7} photo${photos7 === 1 ? '' : 's'} uploaded this week. Fresh photos keep the Google profile active and feed new posts and videos.`])
    sent.greatImages = new Date().toISOString()
    done.push('greatImages')
  }

  if (on('needImages') && due('needImages', WEEK)) {
    const n = await count(admin.from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', b.id).neq('source', 'gbp').gte('created_at', since(30 * DAY)))
    if (n === 0 || force) {
      await mail(alertTo(am, A.needImages), name, 'Need to upload more images', 'Time for new photos', ['No new photos were uploaded in the last 30 days. New photos keep the Google profile fresh and give us material for posts and videos.'], b.public_key ? { label: 'Upload photos', url: `${app}/upload/${b.public_key}` } : undefined)
      sent.needImages = new Date().toISOString()
      done.push('needImages')
    }
  }

  // Google profile changes: compare with the snapshot from the last check
  let snapshot = am.snapshot
  if (on('profileChange') && due('profileCheck', DAY)) {
    const cur = await profileSnapshot(admin, b.id)
    if (cur) {
      const changed = snapshot ? Object.keys(cur).filter((k) => (snapshot![k] ?? '') !== cur[k]) : []
      if (changed.length || (force && snapshot)) {
        await mail(
          alertTo(am, A.profileChange),
          name,
          'A change was made to your profile',
          'A change was made to your Google profile',
          changed.length ? changed.map((k) => `${k}: "${(snapshot![k] || '—').slice(0, 200)}" → "${(cur[k] || '—').slice(0, 200)}"`) : ['Test email: no changes since the last check.'],
          { label: 'Open Profile optimization', url: `${app}/business/optimize` },
        )
        done.push('profileChange')
      }
      snapshot = cur
      sent.profileCheck = new Date().toISOString()
    }
  }

  if (on('weeklySummary') && due('weeklySummary', WEEK)) {
    const w = since(WEEK)
    const [posts, replies, videos, reviews] = await Promise.all([
      count(admin.from('business_posts').select('id', { count: 'exact', head: true }).eq('business_id', b.id).eq('status', 'published').gte('published_at', w)),
      count(admin.from('reviews').select('id', { count: 'exact', head: true }).eq('business_id', b.id).eq('reply_source', 'app').gte('reply_at', w)),
      count(admin.from('business_videos').select('id', { count: 'exact', head: true }).eq('business_id', b.id).eq('status', 'posted').gte('updated_at', w)),
      count(admin.from('reviews').select('id', { count: 'exact', head: true }).eq('business_id', b.id).gte('review_created_at', w)),
    ])
    await mail(alertTo(am, A.weeklySummary), name, 'Weekly summary of automations', 'Your week with Local Octo', [`Google posts published: ${posts}`, `Review replies sent: ${replies}`, `Videos posted: ${videos}`, `Photos uploaded: ${photos7}`, `New Google reviews: ${reviews}`], { label: 'See the calendar', url: `${app}/automation/calendar` })
    sent.weeklySummary = new Date().toISOString()
    done.push('weeklySummary')
  }

  // Monthly report: once each month (India time), from Rules → Monthly report day; a missed day goes the next run
  const rc = am.report
  const rTo = uniq(rc?.to === 'people' ? rc.emails ?? [] : [am.me ?? ''])
  const R = (await loadLogic(admin, b.id)).report
  const reportDue = force || ((!sent.report || istMonthKey(new Date(sent.report)) !== istMonthKey(new Date())) && istDate(new Date()).d >= R.day)
  if (rc?.on && rTo.length && reportDue) {
    const sec = { performance: true, reviews: true, work: true, ranking: true, ...(rc.sections ?? {}) }
    const m = since(30 * DAY)
    const lines: string[] = []
    if (rc.intro?.trim()) lines.push(...rc.intro.trim().split(/\n+/).map((l) => l.trim()).filter(Boolean))
    if (sec.performance) {
      const p = await performance30(admin, b.id)
      if (p) lines.push(`On Google (last 30 days): ${p.views.toLocaleString('en-IN')} profile views · ${p.calls} calls · ${p.website} website clicks · ${p.directions} direction requests.`)
    }
    if (sec.reviews) {
      const { data: rv } = await admin.from('reviews').select('rating').eq('business_id', b.id).gte('review_created_at', m)
      const n = rv?.length ?? 0
      const avg = n ? (rv!.reduce((a, r) => a + Number(r.rating), 0) / n).toFixed(1) : null
      lines.push(`Reviews: ${n} new Google review${n === 1 ? '' : 's'}${avg ? `, average ${avg}★` : ''}.`)
    }
    if (sec.work) {
      const [posts, photos, videos, faqs, replies] = await Promise.all([
        count(admin.from('business_posts').select('id', { count: 'exact', head: true }).eq('business_id', b.id).eq('status', 'published').gte('published_at', m)),
        count(admin.from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', b.id).neq('source', 'gbp').gte('gbp_uploaded_at', m)),
        count(admin.from('business_videos').select('id', { count: 'exact', head: true }).eq('business_id', b.id).eq('status', 'posted').gte('updated_at', m)),
        count(admin.from('faqs').select('id', { count: 'exact', head: true }).eq('business_id', b.id).gte('created_at', m)),
        count(admin.from('reviews').select('id', { count: 'exact', head: true }).eq('business_id', b.id).eq('reply_source', 'app').gte('reply_at', m)),
      ])
      lines.push(`Work done: ${posts} Google posts · ${photos} photos uploaded · ${videos} videos · ${faqs} FAQs · ${replies} review replies.`)
    }
    if (sec.ranking) {
      const { data: au } = await admin.from('business_audits').select('report, created_at').eq('business_id', b.id).order('created_at', { ascending: false }).limit(1).maybeSingle()
      const r = Number((au?.report as Any)?.searchRank)
      if (Number.isFinite(r) && r > 0) lines.push(`Google Maps ranking: #${r > 20 ? '20+' : r} on average for your main keywords (latest audit, ${new Date(au!.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}).`)
    }
    await mail(rTo, name, rc.subject?.trim() || 'Your monthly report', rc.subject?.trim() || `Your month with Local Octo`, lines.length ? lines : ['Your monthly report is ready.'], { label: 'Open the full report', url: `${app}/reports` })
    sent.report = new Date().toISOString()
    done.push('report')
  }

  await admin.from('businesses').update({ account_manager: { ...am, sent, ...(snapshot ? { snapshot } : {}) } }).eq('id', b.id)
  return done
}

/** Website report, twice a month (Rules → Website report days, default the 1st and 15th), for businesses with
 *  Website & AI SEO on: runs the Website & AI SEO check (audit function) and emails the result to the Monthly report
 *  people (or the account manager's own address). A missed day goes on the next run. At most 2 checks per run (each takes a while). */
async function websiteReports(admin: SupabaseClient): Promise<number> {
  const { data: rows } = await admin.from('businesses').select('id, name, widget_settings, site_check, account_manager')
  const now = new Date()
  const t = istDate(now)
  let done = 0
  for (const b of rows ?? []) {
    if (done >= 2) break
    const w = (b.widget_settings ?? {}) as Any
    if (w.autoFaq !== true && w.autoBlog !== true) continue
    const W = (await loadLogic(admin, b.id)).website
    // The latest check day this month that has come
    const slot = [W.day1, W.day2].filter((d) => d <= t.d).sort((x, y) => y - x)[0]
    if (!slot) continue
    const slotStart = Date.UTC(t.y, t.m, slot) - 5.5 * 3_600_000
    const last = (b.site_check as Any)?.checkedAt ? Date.parse((b.site_check as Any).checkedAt) : 0
    if (last >= slotStart) continue
    done++
    try {
      const res = await fetch(`${functionsUrl()}/audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-cron-secret': Deno.env.get('CRON_SECRET') ?? '' },
        body: JSON.stringify({ action: 'site-cron', businessId: b.id }),
      })
      const saved = (await res.json().catch(() => ({}))) as Any
      if (!res.ok || !saved?.report) {
        console.error('website report check', b.id, saved?.error ?? res.status)
        continue
      }
      const r = saved.report as Any
      const am = (b.account_manager ?? {}) as AM
      const to = uniq(am.report?.to === 'people' ? am.report.emails ?? [] : [am.me ?? ''])
      if (!to.length) continue
      const rowsAll = (r.rows ?? []) as Any[]
      const fails = rowsAll.filter((x) => x.status === 'fail')
      const warns = rowsAll.filter((x) => x.status === 'warn')
      const lines = r.reachable
        ? [
            `Website score: ${Math.round(Number(r.score) || 0)}/100 (${r.finalUrl || r.url}).`,
            `${rowsAll.length - fails.length - warns.length} checks passed · ${warns.length} to improve · ${fails.length} to fix.`,
            ...fails.slice(0, 6).map((x) => `To fix — ${x.label}: ${String(x.recommended ?? '').slice(0, 160)}`),
            ...warns.slice(0, Math.max(0, 6 - fails.length)).map((x) => `To improve — ${x.label}: ${String(x.recommended ?? '').slice(0, 160)}`),
          ]
        : [`We could not open the website (${r.url}): ${r.error || 'no answer'}. Please check it is online.`]
      await mail(to, String(b.name ?? 'Your business'), 'Your website report', `Website report for ${b.name}`, lines, { label: 'Open the website report', url: `${APP()}/automation/website` })
    } catch (e) {
      console.error('website report', b.id, String(e))
    }
  }
  return done
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  const admin = adminClient()

  // Test from the app: every switched-on email for one business, now
  const secret = Deno.env.get('CRON_SECRET') ?? ''
  const given = req.headers.get('x-cron-secret') ?? new URL(req.url).searchParams.get('secret') ?? ''
  if (!secret || !safeEqual(given, secret)) {
    const user = await getUser(req, admin)
    if (!user) return json({ error: 'Unauthorized' }, 401)
    const { businessId } = (await req.json().catch(() => ({}))) as { businessId?: string }
    if (!businessId || !(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)
    const { data: b } = await admin.from('businesses').select('id, name, public_key, account_manager').eq('id', businessId).single()
    try {
      return json({ sent: await runBusiness(admin, b, true) })
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : 'Could not send' }, 500)
    }
  }

  // Daily run (recorded for Automation health)
  try {
    return json(await recordCron(admin, 'account-manager', () => daily(admin)))
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})

async function daily(admin: SupabaseClient) {
  const websites = await websiteReports(admin).catch((e) => {
    console.error('website reports', String(e))
    return 0
  })
  const { data: rows } = await admin.from('businesses').select('id, name, public_key, account_manager').neq('account_manager', '{}')
  const results: Record<string, string[] | string> = {}
  for (const b of rows ?? []) {
    try {
      results[b.id] = await runBusiness(admin, b, false)
    } catch (e) {
      console.error('account-manager', b.id, String(e))
      results[b.id] = e instanceof Error ? e.message : 'failed'
    }
  }
  // Per business: the emails sent (results kept short for the health page)
  const sent = Object.values(results).filter((r) => Array.isArray(r) && r.length).length
  const failed = Object.values(results).filter((r) => typeof r === 'string').length
  return { ok: true, businesses: (rows ?? []).length, websiteReports: websites, sent, failed, results }
}
