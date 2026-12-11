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
// Email: Gmail SMTP (GMAIL_USER + GMAIL_APP_PASSWORD, optional GMAIL_FROM). Links use APP_URL (default review.localocto.com).

import { adminClient, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight, safeEqual } from '../_shared/http.ts'
import { sendGmail } from '../_shared/email.ts'
import { accessTokenFor, gbp } from '../_shared/gbp.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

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
interface AM {
  me?: string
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

async function runBusiness(admin: SupabaseClient, b: Any, force: boolean) {
  const am = (b.account_manager ?? {}) as AM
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

  await admin.from('businesses').update({ account_manager: { ...am, sent, ...(snapshot ? { snapshot } : {}) } }).eq('id', b.id)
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

  // Daily run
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
  return json({ ok: true, businesses: (rows ?? []).length, results })
})
