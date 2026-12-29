// supabase/functions/planner/index.ts
// Content plan jobs that have no other home. Called hourly by cron-job.org with header `x-cron-secret: <CRON_SECRET>`.
//  1. Automatic review replies (businesses.ai.autoPostPositive = "Automatic replies"): reviews are synced from
//     Google, then every review without a reply (any rating) from the last 30 days gets an AI reply posted on Google —
//     so each review is answered within about an hour, well inside the plan's 24 hours. Ignored reviews are skipped.
//     Off → nothing is posted automatically.
//  2. Weekly FAQ (businesses.widget_settings.autoFaq): on Thursdays (India time, from 10 AM) one new FAQ is written
//     and added to the website FAQ widget, if none was added in the last 6 days.
//  3. Blog articles (businesses.widget_settings.autoBlog): on the 10th and 25th (India time, from 10 AM; retried for
//     up to 3 days if a run fails) one article is written from the chosen keywords + Google profile (_shared/blog.ts)
//     and appears in the website Blog widget. Skipped if an article was added since that day.
//  4. Daily review sync: every business connected to Google gets its reviews, rating and review count refreshed at
//     least once a day (5 per run, the longest-waiting first), so Reviews and the counts stay current with
//     automatic replies off too.
//  5. Website widgets on clients' own websites (widget_connections): each page address is opened once a day to see
//     that the widget code is still there (_shared/widgetCheck.ts).
//  6. New clients (_shared/onboarding.ts): approved changes still waiting are sent to Google and checked; a service
//     page that went live opens the blogs about it. No FAQ or blog before onboarding is finished.
//  7. Local Octo websites update by themselves: starts the hosting function's 'live-sync' (new Google photos, posts,
//     reviews and Content Map answers; pages for new services). It works on its own, in the background.
//  8. Master dashboard: starts the ops function's 'cron' (scheduled client messages, Google profile looks).
// Signed-in POST { action: 'blog', businessId } writes one article now ("Write one now" in Website & AI SEO → Blog).
// See _shared/plan.ts for the plan. Secrets: CRON_SECRET, GROQ_API_KEY (+ the AI provider used for replies).
import { adminClient, functionsUrl, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight, safeEqual } from '../_shared/http.ts'
import { recordCron } from '../_shared/cronLog.ts'
import { checkWidgetsDaily } from '../_shared/widgetCheck.ts'
import { contentOpen, followUp, pagesNeeded } from '../_shared/onboarding.ts'
import { postReply, syncReviews } from '../_shared/gbp.ts'
import { draftReply } from '../_shared/replyAi.ts'
import { loadProfile, pickKeywords, trainingLines } from '../_shared/profile.ts'
import { istAt, istDate } from '../_shared/plan.ts'
import { extraRules, loadLogic } from '../_shared/logic.ts'
import { AiBusy, type AiFor, groqText, waitReply } from '../_shared/groq.ts'
import { writeBlogPost } from '../_shared/blog.ts'
import { publishDueSocial } from '../_shared/social.ts'
import { briefLines, checkDraft, loadMap, pickBriefs, recordUses, type Brief } from '../_shared/contentMap.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const DAY = 86_400_000
const MAX_REPLIES_PER_RUN = 10

/** Waits up to a minute for the AI's limit per minute. */
const groq = (w: AiFor, prompt: string, maxTokens: number) => groqText(w, prompt, maxTokens, { temperature: 0.7, until: Date.now() + 65_000 })

/* ---------------- automatic review replies ---------------- */

async function autoReplies(admin: SupabaseClient) {
  const { data: biz } = await admin.from('businesses').select('id, optimize').eq('ai->>autoPostPositive', 'true').limit(300)
  let posted = 0
  for (const b of biz ?? []) {
    if (posted >= MAX_REPLIES_PER_RUN * 3) break
    try {
      await syncReviews(admin, b.id)
    } catch (e) {
      console.error('planner sync', b.id, String(e))
      continue // not connected to Google: nothing to reply to
    }
    const ignored = new Set<string>(((b.optimize as Any)?.ignoredReplies ?? []) as string[])
    const lookback = (await loadLogic(admin, b.id)).replies.lookbackDays // Rules & Logic → Review replies (default 30)
    const { data: rows } = await admin
      .from('reviews')
      .select('id, business_id, author, rating, text, reply_text, reply_source, google_review_id')
      .eq('business_id', b.id)
      .or('reply_text.is.null,reply_source.eq.draft')
      .gte('review_created_at', new Date(Date.now() - lookback * DAY).toISOString())
      .order('review_created_at', { ascending: true })
      .limit(MAX_REPLIES_PER_RUN)
    for (const r of rows ?? []) {
      if (ignored.has(r.id) || !r.google_review_id || String(r.google_review_id).startsWith('places/')) continue
      try {
        let text = r.reply_source === 'draft' ? String(r.reply_text ?? '') : ''
        if (!text) {
          text = await draftReply(admin, r)
          // Kept before it is posted: when Google says no, the next run posts this one instead of asking the AI again
          await admin.from('reviews').update({ reply_text: text, reply_source: 'draft' }).eq('id', r.id)
        }
        await postReply(admin, b.id, r.id, text)
        posted++
      } catch (e) {
        console.error('planner reply', r.id, String(e))
        if (e instanceof AiBusy && e.daily) break // no AI left today for this client
      }
    }
  }
  return posted
}

/* ---------------- weekly FAQ ---------------- */

async function weeklyFaqs(admin: SupabaseClient) {
  const now = istDate(new Date())
  const { data: biz } = await admin.from('businesses').select('id, name, address').eq('widget_settings->>autoFaq', 'true').limit(300)
  let added = 0
  for (const b of biz ?? []) {
    if (added >= 10) break
    if (!(await contentOpen(admin, b.id))) continue // new client, onboarding not finished
    // Day, hour and gap from Rules & Logic → Website FAQ (default Thursday from 10 AM, 6 days apart)
    const F = (await loadLogic(admin, b.id)).faq
    if (now.dow !== F.weekday || now.hour < F.hour) continue
    const { data: faqs } = await admin.from('faqs').select('question, position, created_at').eq('business_id', b.id).order('position', { ascending: true }).limit(200)
    const list = faqs ?? []
    if (list.some((f) => Date.now() - new Date(f.created_at).getTime() < F.minGapDays * DAY)) continue
    try {
      const [profile, { data: audit }] = await Promise.all([
        loadProfile(admin, b.id),
        admin.from('business_audits').select('keywords, report').eq('business_id', b.id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
      ])
      const keywords = pickKeywords(profile, (audit?.keywords as string[] | null) ?? null, 10)
      const category = String((audit?.report as Any)?.business?.category ?? '')
      const onSite = new Set(list.map((f) => String(f.question).trim().toLowerCase()))
      // Content Map: a real customer question with the business's answer (not on the site yet) → that FAQ, the
      // answer tidied up without adding anything; else an FAQ about the row's service and area using its facts only.
      // No map → a different keyword each week, as before.
      const brief = (await pickBriefs(admin, b.id, 'faq', 1).catch(() => [] as Brief[]))[0] ?? null
      if (brief) {
        const map = await loadMap(admin, b.id)
        const answered = (map?.items ?? []).filter((i) => i.row_id === brief.row.id && i.kind === 'question' && i.answer.trim() && !onSite.has(i.text.trim().toLowerCase()))
        const q = answered.find((i) => i.id === brief.question?.id) ?? answered[0] ?? null
        const facts = (map?.items ?? []).filter((i) => i.row_id === brief.row.id && i.kind === 'fact').map((i) => i.text)
        let question = ''
        let answer = ''
        if (q) {
          question = q.text.trim()
          const raw = await groq(
            { admin, businessId: b.id, work: 'Website FAQs' },
            [
              `Tidy up this answer for the FAQ on the website of "${b.name}" into 2–4 clear sentences. Keep every detail; add nothing that is not here.`,
              `Question: ${q.text}`,
              `Answer from the business: ${q.answer}`,
              facts.length ? `Other true facts you may use: ${facts.join(' | ')}` : '',
              brief.area ? `Mention ${brief.area} only if it fits naturally.` : '',
              extraRules(F.instructions).trim(),
              'No markdown. Reply with JSON only: {"answer": "..."}',
            ]
              .filter(Boolean)
              .join('\n'),
            600,
          ).catch(() => '')
          const tidy = (() => {
            try {
              return String((JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { answer?: string }).answer ?? '').trim()
            } catch {
              return ''
            }
          })()
          answer = tidy && checkDraft(tidy, `${q.answer} ${facts.join(' ')}`, []) === 'ok' ? tidy : q.answer.trim()
        } else {
          const raw = await groq(
            { admin, businessId: b.id, work: 'Website FAQs' },
            [
              `Write ONE new FAQ for the website of "${b.name}"${category ? ` (${category})` : ''}, ${b.address ?? ''}.`,
              trainingLines(profile, ['faqs']),
              `Already on the site (do not repeat or rephrase): ${list.map((f) => f.question).join(' | ') || '(none)'}`,
              briefLines(brief),
              facts.length ? `True facts about this service (use only these): ${facts.join(' | ')}` : 'No facts are given: do not state prices, timings or numbers — say "contact us for details" instead.',
              `A question real customers ask before choosing this business for ${brief.service}; a direct answer in 2–4 sentences. Mention the service once and ${brief.area || 'the area'} once where natural.`,
              extraRules(F.instructions).trim(),
              'No markdown. Reply with JSON only: {"question": "...", "answer": "..."}',
            ]
              .filter(Boolean)
              .join('\n'),
            700,
          )
          const j = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { question?: string; answer?: string }
          question = String(j.question ?? '').trim()
          answer = String(j.answer ?? '').trim()
          if (answer && checkDraft(answer, `${facts.join(' ')} ${b.address ?? ''}`, []) === 'invented') answer = ''
        }
        if (question && answer) {
          const position = list.length ? Math.max(...list.map((f) => Number(f.position) || 0)) + 1 : 0
          const { data: row, error } = await admin.from('faqs').insert({ business_id: b.id, question: question.slice(0, 300), answer: answer.slice(0, 2000), position }).select('id').single()
          if (error) throw new Error(error.message)
          await recordUses(admin, b.id, 'faq', [{ ...brief, question: q }], [row?.id ?? null])
          added++
          continue
        }
      }
      // A different keyword each week
      const focus = keywords.length ? keywords[list.length % keywords.length] : ''
      const raw = await groq(
            { admin, businessId: b.id, work: 'Website FAQs' },
        [
          `Write ONE new FAQ for the website of "${b.name}"${category ? ` (${category})` : ''}, ${b.address ?? ''}.`,
          trainingLines(profile, ['faqs']),
          `Already on the site (do not repeat or rephrase): ${list.map((f) => f.question).join(' | ') || '(none)'}`,
          focus ? `The FAQ must contain this search phrase word for word, in the question or the answer: "${focus}".` : '',
          'A question real customers ask before choosing this kind of business here; a helpful, factual answer in 2–3 sentences. No prices or promises that are not given above (say "contact us for details" instead). No markdown.',
          extraRules(F.instructions).trim(),
          'Reply with JSON only: {"question": "...", "answer": "..."}',
        ]
          .filter(Boolean)
          .join('\n'),
        700,
      )
      const j = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { question?: string; answer?: string }
      const question = String(j.question ?? '').trim().slice(0, 300)
      const answer = String(j.answer ?? '').trim().slice(0, 2000)
      if (!question || !answer) continue
      const position = list.length ? Math.max(...list.map((f) => Number(f.position) || 0)) + 1 : 0
      const { error } = await admin.from('faqs').insert({ business_id: b.id, question, answer, position })
      if (error) throw new Error(error.message)
      added++
    } catch (e) {
      console.error('planner faq', b.id, String(e))
    }
  }
  return added
}

/* ---------------- daily review sync ---------------- */

async function dailySync(admin: SupabaseClient) {
  const { data } = await admin
    .from('google_connections')
    .select('business_id, last_sync_at')
    .not('location_name', 'is', null)
    .or(`last_sync_at.is.null,last_sync_at.lt.${new Date(Date.now() - 20 * 3_600_000).toISOString()}`)
    .order('last_sync_at', { ascending: true, nullsFirst: true })
    .limit(20) // broken connections fail fast and don't hold up the rest
  let synced = 0
  for (const c of data ?? []) {
    if (synced >= 5) break
    try {
      await syncReviews(admin, c.business_id)
      synced++
    } catch (e) {
      console.error('planner daily sync', c.business_id, String(e))
    }
  }
  return synced
}

/* ---------------- blog articles (2 a month) ---------------- */

async function blogPosts(admin: SupabaseClient) {
  const now = new Date()
  const { data: biz } = await admin.from('businesses').select('id').eq('widget_settings->>autoBlog', 'true').limit(300)
  let written = 0
  for (const b of biz ?? []) {
    if (written >= 3) break // ~30 s each; the next hourly run continues
    // The latest plan day (Rules & Logic → Website blog; default the 10th / 25th from 10 AM India time) that has
    // passed, within the last 3 days
    const B = (await loadLogic(admin, b.id)).blog
    const slot = [0, 1, 2, 3]
      .map((back) => istDate(new Date(now.getTime() - back * DAY)))
      .filter((x) => x.d === B.day1 || x.d === B.day2)
      .map((x) => istAt(x.y, x.m, x.d, B.hour))
      .find((at) => at <= now)
    if (!slot) continue
    const { count } = await admin.from('blog_posts').select('id', { count: 'exact', head: true }).eq('business_id', b.id).gte('created_at', istAt(istDate(slot).y, istDate(slot).m, istDate(slot).d, 0).toISOString())
    if (count) continue
    if (!(await contentOpen(admin, b.id))) continue // new client, onboarding not finished
    // Every service still waits for its website page: no blog yet (Google posts go on)
    const waits = await pagesNeeded(admin, b.id)
    if (waits.size) {
      const { count: rows } = await admin.from('content_map_rows').select('id', { count: 'exact', head: true }).eq('business_id', b.id)
      if (waits.size >= (rows ?? 0)) continue
    }
    try {
      await writeBlogPost(admin, b.id, true, { until: Date.now() + 65_000 })
      written++
    } catch (e) {
      console.error('planner blog', b.id, String(e))
    }
  }
  return written
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  const admin0 = adminClient()

  // Signed in: write one blog article now
  if (req.headers.get('authorization')) {
    const input = (await req.clone().json().catch(() => ({}))) as { action?: string; businessId?: string; phases?: boolean }
    if (input.action === 'blog') {
      const user = await getUser(req, admin0)
      if (!user) return json({ error: 'Sign in again' }, 401)
      if (!input.businessId || !(await isMember(admin0, user.id, input.businessId))) return json({ error: 'Not allowed' }, 403)
      try {
        return json({ post: await writeBlogPost(admin0, input.businessId, false, { until: input.phases ? undefined : Date.now() + 60_000 }) })
      } catch (e) {
        const wait = waitReply(e, input.phases)
        if (wait) return json(wait)
        return json({ error: e instanceof Error ? e.message : String(e) }, 500)
      }
    }
  }

  const given = req.headers.get('x-cron-secret') ?? new URL(req.url).searchParams.get('secret') ?? ''
  const secret = Deno.env.get('CRON_SECRET') ?? ''
  if (!secret || !safeEqual(given, secret)) return json({ error: 'Not allowed' }, 401)
  const work = recordCron(admin0, 'planner', async () => {
    const admin = admin0
    const replies = await autoReplies(admin).catch((e) => (console.error('planner replies', String(e)), 0))
    const faqs = await weeklyFaqs(admin).catch((e) => (console.error('planner faqs', String(e)), 0))
    const blog = await blogPosts(admin).catch((e) => (console.error('planner blog', String(e)), 0))
    const synced = await dailySync(admin).catch((e) => (console.error('planner daily sync', String(e)), 0))
    // Scheduled social posts (the posts cron sends them too; a post is only ever sent once)
    const social = await publishDueSocial(admin).catch((e) => (console.error('planner social', String(e)), null))
    // Website widgets on clients' own websites: is the code still on the page? (each once a day)
    const widgets = await checkWidgetsDaily(admin0).catch((e) => ({ error: String(e) }))
    // New clients: approved changes still on their way to Google, and pages that went live
    const onboarding = await followUp(admin0).catch((e) => ({ error: String(e) }))
    // Website page text that was left halfway (the AI writes it in phases)
    await fetch(`${functionsUrl()}/site`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-cron-secret': Deno.env.get('CRON_SECRET') ?? '' }, body: '{}', signal: AbortSignal.timeout(20_000) }).catch((e) => console.error('planner site', String(e)))
    const websites = await fetch(`${functionsUrl()}/hosting`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-cron-secret': Deno.env.get('CRON_SECRET') ?? '' }, body: JSON.stringify({ action: 'live-sync' }), signal: AbortSignal.timeout(20_000) })
      .then((r) => r.status)
      .catch((e) => ({ error: String(e) }))
    // Master dashboard: scheduled client messages and what got done (works on its own, in the background)
    const ops = await fetch(`${functionsUrl()}/ops`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-cron-secret': Deno.env.get('CRON_SECRET') ?? '' }, body: JSON.stringify({ action: 'cron' }), signal: AbortSignal.timeout(20_000) })
      .then((r) => r.status)
      .catch((e) => ({ error: String(e) }))
    return { replies, faqs, blog, synced, social, widgets, onboarding, websites, ops }
  })
  const rt = (globalThis as Any).EdgeRuntime
  const logged = work.then((r) => console.log('cron', JSON.stringify(r))).catch((e) => console.error('cron', String(e)))
  // Reply at once (cron-job.org waits only 30 s; AI writing can take longer) and finish in the background
  if (rt?.waitUntil) {
    rt.waitUntil(logged)
    return json({ started: true }, 202)
  }
  return json(await work)
})
