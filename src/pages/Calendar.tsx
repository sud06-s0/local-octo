// src/pages/Calendar.tsx
// Automation → Calendar: the content plan for the selected business — what has been done and what is planned.
// The plan (src/lib/plan.ts, same rules as the automations in supabase/functions/_shared/plan.ts):
//   Google post     3 a week (Mon, Wed, Sat)  — when Automatic posting is on
//   Photo upload    3 a week (Tue, Thu, Sun)  — when automatic Image SEO + Upload to Google are on (while photos wait)
//   FAQ             1 a week (Thu)            — when "A new FAQ every week" is on
//   Video           2 a month (5th, 20th)     — when Automatic videos is on
//   Report email    every 30 days             — when the Monthly report is on (Account Manager)
//   Review reply    within 24 hours of each review — when Automatic replies is on (shown once done)
// Blog articles (2 a month, 10th and 25th) are planned when on, a reminder when off. Not built yet → reminders: social media copies, offer / festival posts.
// Website widgets: once, in the first 14 days — a reminder until both are installed.
// Done = solid ✓, written for a future date = dashed, planned = dotted, reminder = grey.
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { BarChart3, Bell, Check, ChevronLeft, ChevronRight, CircleHelp, Code2, FileText, Globe, Image as ImageIcon, Loader2, Star, Video } from 'lucide-react'
import { useStore } from '../store/AppStore'
import { db } from '../lib/supabase'
import { cn } from '../lib/utils'
import { REPORT_EVERY_DAYS, weekdays } from '../lib/plan'
import { istWeekStart, postsThisWeek } from '../../supabase/functions/_shared/plan'
import { DEFAULT_LOGIC, useLogic } from '../lib/logic'

type Kind = 'post' | 'image' | 'faq' | 'video' | 'reply' | 'report' | 'page' | 'widgets'
type State = 'done' | 'scheduled' | 'planned' | 'reminder'
interface Item {
  id: string
  kind: Kind
  at: Date
  state: State
  title: string
  to: string
}

const KINDS: Record<Kind, { label: string; short: string; dot: string; chip: string; line: string; icon: typeof FileText }> = {
  post: { label: 'Post', short: 'Post', dot: 'bg-blue-600', chip: 'bg-blue-100 text-blue-950 border-blue-300', line: 'border-blue-600 text-blue-950', icon: FileText },
  image: { label: 'Image upload', short: 'Image upload', dot: 'bg-emerald-600', chip: 'bg-emerald-100 text-emerald-950 border-emerald-300', line: 'border-emerald-600 text-emerald-950', icon: ImageIcon },
  faq: { label: 'FAQ', short: 'FAQ', dot: 'bg-orange-700', chip: 'bg-orange-100 text-orange-950 border-orange-300', line: 'border-orange-700 text-orange-950', icon: CircleHelp },
  video: { label: 'Video', short: 'Video', dot: 'bg-violet-600', chip: 'bg-violet-100 text-violet-950 border-violet-300', line: 'border-violet-600 text-violet-950', icon: Video },
  reply: { label: 'Review reply', short: 'Review reply', dot: 'bg-amber-500', chip: 'bg-amber-100 text-amber-950 border-amber-300', line: 'border-amber-500 text-amber-950', icon: Star },
  report: { label: 'Report', short: 'Report', dot: 'bg-slate-600', chip: 'bg-slate-200 text-slate-950 border-slate-300', line: 'border-slate-600 text-slate-950', icon: BarChart3 },
  page: { label: 'Blog article', short: 'Blog', dot: 'bg-cyan-700', chip: 'bg-cyan-100 text-cyan-950 border-cyan-300', line: 'border-cyan-700 text-cyan-950', icon: Globe },
  widgets: { label: 'Website widgets', short: 'Widgets', dot: 'bg-rose-600', chip: 'bg-rose-100 text-rose-950 border-rose-300', line: 'border-rose-600 text-rose-950', icon: Code2 },
}
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
const DAY = 86_400_000

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const sameDay = (a: Date, b: Date) => dayKey(a) === dayKey(b)

interface Setup {
  posts: { on: boolean; perWeek: number }
  images: { on: boolean; perWeek: number }
  faq: boolean
  blog: boolean
  lastBlog: Date | null
  videos: boolean
  report: { on: boolean; last: Date | null }
  replies: boolean
  widgetsMissing: boolean
  createdAt: Date
  lastQueued: Date | null // last post already written for the future
  photoWaiting: number
  lastPhotoUpload: Date | null
  lastFaq: Date | null
  lastVideo: Date | null
}

export default function Calendar() {
  const { activeBusinessId } = useStore()
  const { logic } = useLogic(activeBusinessId)
  const [view, setView] = useState<'month' | 'week'>('month')
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()))
  const [items, setItems] = useState<Item[] | null>(null)
  const [setup, setSetup] = useState<Setup | null>(null)
  const [hidden, setHidden] = useState<Set<Kind>>(new Set())

  // Visible range: whole weeks covering the month, or one week
  const { from, to } = useMemo(() => {
    if (view === 'week') {
      const f = addDays(anchor, -anchor.getDay())
      return { from: f, to: addDays(f, 7) }
    }
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1)
    const f = addDays(first, -first.getDay())
    const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0)
    return { from: f, to: addDays(last, 7 - last.getDay()) }
  }, [anchor, view])

  // Which automations are on, and where each plan continues from
  useEffect(() => {
    if (!activeBusinessId) return
    setSetup(null)
    const b = activeBusinessId
    Promise.all([
      db().from('businesses').select('post_settings, image_seo, video_settings, widget_settings, ai, created_at').eq('id', b).maybeSingle(),
      // Needs the grants SQL (20261214000001); the calendar still works without it
      db().from('businesses').select('account_manager, widget_seen').eq('id', b).maybeSingle(),
      db().from('business_posts').select('scheduled_for').eq('business_id', b).in('status', ['draft', 'scheduled']).order('scheduled_for', { ascending: false }).limit(1).maybeSingle(),
      db().from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', b).neq('source', 'gbp').is('gbp_uploaded_media', null).is('seo_error', null),
      db().from('business_photos').select('gbp_uploaded_at').eq('business_id', b).neq('source', 'gbp').not('gbp_uploaded_at', 'is', null).order('gbp_uploaded_at', { ascending: false }).limit(1).maybeSingle(),
      db().from('faqs').select('created_at').eq('business_id', b).order('created_at', { ascending: false }).limit(1).maybeSingle(),
      db().from('business_videos').select('created_at').eq('business_id', b).order('created_at', { ascending: false }).limit(1).maybeSingle(),
      db().from('blog_posts').select('created_at').eq('business_id', b).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    ]).then(([s, extra, q, w, lp, lf, lv, lb]) => {
      const d = { ...((s.data ?? {}) as Record<string, unknown>), ...((extra.data ?? {}) as Record<string, unknown>) } as Record<string, Record<string, unknown> | null>
      const ps = (d.post_settings ?? {}) as { auto?: boolean; frequency?: string; perWeek?: number }
      const im = (d.image_seo ?? {}) as { auto?: boolean; uploadToGoogle?: boolean; perWeek?: number }
      const am = (d.account_manager ?? {}) as { report?: { on?: boolean }; sent?: Record<string, string> }
      const seen = (d.widget_seen ?? {}) as Record<string, string>
      setSetup({
        posts: { on: ps.auto === true, perWeek: ps.frequency === 'custom' ? Math.min(7, Math.max(1, Number(ps.perWeek) || 0)) : 0 }, // 0 = the plan's (Rules & Logic)
        images: { on: im.auto === true && im.uploadToGoogle === true, perWeek: Math.min(7, Math.max(0, Number(im.perWeek) || 0)) },
        faq: (d.widget_settings as { autoFaq?: boolean } | null)?.autoFaq === true,
        blog: (d.widget_settings as { autoBlog?: boolean } | null)?.autoBlog === true,
        lastBlog: lb.data?.created_at ? new Date(lb.data.created_at) : null,
        videos: (d.video_settings as { auto?: boolean } | null)?.auto === true,
        report: { on: am.report?.on === true, last: am.sent?.report ? new Date(am.sent.report) : null },
        replies: (d.ai as { autoPostPositive?: boolean } | null)?.autoPostPositive === true,
        widgetsMissing: !extra.error && (!seen.faq || !seen.reviews),
        createdAt: (s.data as { created_at?: string } | null)?.created_at ? new Date((s.data as { created_at: string }).created_at) : new Date(),
        lastQueued: q.data?.scheduled_for ? new Date(q.data.scheduled_for) : null,
        photoWaiting: w.count ?? 0,
        lastPhotoUpload: lp.data?.gbp_uploaded_at ? new Date(lp.data.gbp_uploaded_at) : null,
        lastFaq: lf.data?.created_at ? new Date(lf.data.created_at) : null,
        lastVideo: lv.data?.created_at ? new Date(lv.data.created_at) : null,
      })
    })
  }, [activeBusinessId])

  // What happened (and posts already written for later) in the visible range
  useEffect(() => {
    if (!activeBusinessId) return
    let off = false
    setItems(null)
    const a = from.toISOString()
    const z = to.toISOString()
    Promise.all([
      db().from('business_posts').select('id, status, summary, scheduled_for, published_at').eq('business_id', activeBusinessId).or(`and(published_at.gte.${a},published_at.lt.${z}),and(scheduled_for.gte.${a},scheduled_for.lt.${z})`),
      db().from('business_videos').select('id, status, title, updated_at').eq('business_id', activeBusinessId).in('status', ['ready', 'approved', 'posted']).gte('updated_at', a).lt('updated_at', z),
      db().from('business_photos').select('id, gbp_uploaded_at').eq('business_id', activeBusinessId).neq('source', 'gbp').gte('gbp_uploaded_at', a).lt('gbp_uploaded_at', z),
      db().from('reviews').select('id, author, rating, reply_at').eq('business_id', activeBusinessId).eq('reply_source', 'app').gte('reply_at', a).lt('reply_at', z),
      db().from('faqs').select('id, question, created_at').eq('business_id', activeBusinessId).gte('created_at', a).lt('created_at', z),
      db().from('blog_posts').select('id, title, published_at').eq('business_id', activeBusinessId).gte('published_at', a).lt('published_at', z),
    ]).then(([posts, videos, photos, replies, faqs, blog]) => {
      if (off) return
      const out: Item[] = []
      for (const p of posts.data ?? []) {
        const published = p.status === 'published' && p.published_at
        if (!published && !['scheduled', 'draft', 'publishing'].includes(p.status)) continue
        out.push({
          id: `p${p.id}`,
          kind: 'post',
          at: new Date(published ? p.published_at : p.scheduled_for),
          state: published ? 'done' : 'scheduled',
          title: `${p.status === 'draft' ? 'Waiting for approval · ' : ''}${String(p.summary ?? '').slice(0, 120)}`,
          to: '/automation/posting',
        })
      }
      for (const v of videos.data ?? []) out.push({ id: `v${v.id}`, kind: 'video', at: new Date(v.updated_at), state: 'done', title: `${v.status === 'posted' ? 'Posted' : 'Ready'} · ${v.title || 'Video'}`, to: '/automation/videos' })
      const perDay = new Map<string, { at: Date; n: number }>()
      for (const ph of photos.data ?? []) {
        const at = new Date(ph.gbp_uploaded_at)
        perDay.set(dayKey(at), { at, n: (perDay.get(dayKey(at))?.n ?? 0) + 1 })
      }
      for (const [k, x] of perDay) out.push({ id: `i${k}`, kind: 'image', at: x.at, state: 'done', title: `${x.n} photo${x.n === 1 ? '' : 's'} uploaded to Google`, to: '/automation/image-seo' })
      for (const r of replies.data ?? []) out.push({ id: `r${r.id}`, kind: 'reply', at: new Date(r.reply_at), state: 'done', title: `Replied to ${r.author} (${r.rating}★)`, to: '/reviews' })
      for (const f of faqs.data ?? []) out.push({ id: `f${f.id}`, kind: 'faq', at: new Date(f.created_at), state: 'done', title: `FAQ added · ${f.question}`, to: '/automation/website' })
      for (const x of blog.data ?? []) out.push({ id: `b${x.id}`, kind: 'page', at: new Date(x.published_at), state: 'done', title: `Blog article live · ${x.title}`, to: '/automation/website?tab=blog' })
      setItems(out)
    })
    return () => {
      off = true
    }
  }, [activeBusinessId, from, to])

  // Past + the plan ahead (only for automations that are on) + reminders for what isn't set up yet
  const shown = useMemo(() => {
    if (!items || !setup) return null
    const today = startOfDay(new Date())
    const endToday = addDays(today, 1)
    // Posts written for later only show while automatic posting is on (off → only up to today)
    const list: Item[] = setup.posts.on ? [...items] : items.filter((it) => !(it.kind === 'post' && it.state === 'scheduled' && it.at >= endToday))
    // Days and times from Rules & Logic (this business's values; defaults until loaded)
    const L = logic?.merged ?? DEFAULT_LOGIC
    const at = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`
    const add = (kind: Kind, d: Date, state: State, title: string, link: string, hour = L.posts.hour) => {
      if (d >= from && d < to) list.push({ id: `${kind}-${state}-${dayKey(d)}`, kind, at: new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour), state, title, to: link })
    }
    const horizon = to

    // Posts: plan weekdays from the day after the last post already written (or tomorrow)
    if (setup.posts.on) {
      // Random each week (Rules & Logic) for businesses on the plan: that week's own number, same as the server picks
      const mixed = !setup.posts.perWeek && L.posts.weekMix === 'random'
      const fixedDays = weekdays(setup.posts.perWeek || L.posts.perWeek)
      const daysFor = (d: Date) => (mixed ? weekdays(postsThisWeek(activeBusinessId ?? '', istWeekStart(new Date(d.getFullYear(), d.getMonth(), d.getDate(), L.posts.hour)), L.posts.minPerWeek, L.posts.maxPerWeek)) : fixedDays)
      const start = setup.lastQueued && setup.lastQueued > new Date() ? addDays(startOfDay(setup.lastQueued), 1) : addDays(today, 1)
      for (let d = start; d < horizon; d = addDays(d, 1)) if (daysFor(d).includes(d.getDay())) add('post', d, 'planned', `Planned Google post — written ahead, published at ${at(L.posts.hour)}`, '/automation/posting')
    }
    // Photo uploads: photo weekdays from today, one per day while photos are waiting; then a reminder to add photos
    if (setup.images.on) {
      // Random each week (Rules → Photos) unless the business picked its own number; same pattern the server uses
      const photoMixed = !setup.images.perWeek && L.photos.weekMix === 'random'
      const fixedPhotoDays = weekdays(setup.images.perWeek || L.photos.perWeek, 1)
      const photoDaysFor = (d: Date) =>
        photoMixed ? weekdays(postsThisWeek(`${activeBusinessId ?? ''}|photos`, istWeekStart(new Date(d.getFullYear(), d.getMonth(), d.getDate(), L.photos.hour)), L.photos.minPerWeek, L.photos.maxPerWeek), 1) : fixedPhotoDays
      let left = setup.photoWaiting
      let start = today
      if (setup.lastPhotoUpload && sameDay(setup.lastPhotoUpload, today)) start = addDays(today, 1)
      for (let d = start; d < horizon; d = addDays(d, 1)) {
        if (!photoDaysFor(d).includes(d.getDay())) continue
        if (left > 0) {
          add('image', d, 'planned', 'Planned photo upload to Google (next waiting photo)', '/automation/image-seo', L.photos.hour)
          left--
        } else {
          add('image', d, 'reminder', 'No photo waiting — add photos so uploads can continue', '/automation/images', L.photos.hour)
          break
        }
      }
    }
    // FAQ: Thursdays (this week's is skipped if one was added in the last 6 days)
    if (setup.faq) {
      for (let d = today; d < horizon; d = addDays(d, 1)) {
        if (d.getDay() !== L.faq.weekday) continue
        if (setup.lastFaq && d.getTime() - startOfDay(setup.lastFaq).getTime() < L.faq.minGapDays * DAY) continue
        add('faq', d, 'planned', 'Planned FAQ — written and added to the website FAQ widget', '/automation/website', L.faq.hour)
      }
    }
    // Videos: the 5th and 20th (skipped if a video was made in the last 7 days)
    if (setup.videos) {
      for (let d = today; d < horizon; d = addDays(d, 1)) {
        if (d.getDate() !== L.videos.day1 && d.getDate() !== L.videos.day2) continue
        if (setup.lastVideo && d.getTime() - startOfDay(setup.lastVideo).getTime() < L.videos.minGapDays * DAY) continue
        add('video', d, 'planned', 'Planned video — made and rendered automatically', '/automation/videos', L.videos.hour)
      }
    }
    // Report: every 30 days from the last one sent (the next run sends the first one)
    if (setup.report.on) {
      let d = setup.report.last ? startOfDay(new Date(setup.report.last.getTime() + REPORT_EVERY_DAYS * DAY)) : today
      if (d < today) d = today
      for (; d < horizon; d = addDays(d, REPORT_EVERY_DAYS)) add('report', d, 'planned', 'Monthly report email', '/automation/account-manager', 10)
    }
    if (setup.report.last) add('report', startOfDay(setup.report.last), 'done', 'Monthly report emailed', '/automation/account-manager', 10)
    // Blog articles: the 10th and 25th (skipped if one was already added since that day); off → a reminder on those days
    for (let d = today; d < horizon; d = addDays(d, 1)) {
      if (d.getDate() !== L.blog.day1 && d.getDate() !== L.blog.day2) continue
      if (!setup.blog) add('page', d, 'reminder', 'Blog article — turn on 2 blog articles a month', '/automation/website?tab=blog', L.blog.hour)
      else if (!(setup.lastBlog && startOfDay(setup.lastBlog) >= d)) add('page', d, 'planned', 'Planned blog article — written from your keywords and Google profile, live on the website blog', '/automation/website?tab=blog', L.blog.hour)
    }
    // Website widgets: once, in the first 14 days
    if (setup.widgetsMissing) {
      const due = startOfDay(new Date(setup.createdAt.getTime() + 14 * DAY))
      add('widgets', due < today ? today : due, 'reminder', due < today ? 'Install the FAQ and Reviews widgets — overdue (first 14 days)' : 'Install the FAQ and Reviews widgets (first 14 days)', '/automation/website')
    }
    return list.sort((x, y) => x.at.getTime() - y.at.getTime())
  }, [items, setup, from, to, logic, activeBusinessId])

  const byDay = useMemo(() => {
    const m = new Map<string, Item[]>()
    for (const it of shown ?? []) {
      if (hidden.has(it.kind)) continue
      m.set(dayKey(it.at), [...(m.get(dayKey(it.at)) ?? []), it])
    }
    return m
  }, [shown, hidden])

  const days: Date[] = []
  for (let d = from; d < to; d = addDays(d, 1)) days.push(d)
  const today = dayKey(new Date())
  const move = (n: number) => setAnchor((a) => (view === 'week' ? addDays(a, 7 * n) : new Date(a.getFullYear(), a.getMonth() + n, 1)))
  const title =
    view === 'month'
      ? anchor.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
      : `${from.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} – ${addDays(to, -1).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`

  // The plan, with each automation's status
  const status = setup
    ? [
        { label: 'Google posts', plan: `${setup.posts.perWeek} a week`, on: setup.posts.on, to: '/automation/posting' },
        { label: 'Photo uploads', plan: `${setup.images.perWeek} a week`, on: setup.images.on, to: '/automation/image-seo' },
        { label: 'FAQ', plan: '1 a week', on: setup.faq, to: '/automation/website' },
        { label: 'Blog articles', plan: '2 a month', on: setup.blog, to: '/automation/website?tab=blog' },
        { label: 'Videos', plan: '2 a month', on: setup.videos, to: '/automation/videos' },
        { label: 'Review replies', plan: 'within 24 h', on: setup.replies, to: '/reviews' },
        { label: 'Report email', plan: 'every 30 days', on: setup.report.on, to: '/automation/account-manager' },
      ]
    : []
  const reminders = [
    'Social media copies of each post (Facebook, Instagram, LinkedIn, YouTube) — connect the accounts so the Calendar can plan them',
    'Offer / festival posts — add an offer or festival so it can be planned',
  ]

  return (
    <div className="rounded-xl border border-black/[0.04] bg-white p-5 shadow-[0_1px_3px_rgba(16,24,40,0.05)] sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-lg font-semibold text-ink">Calendar</p>
          <p className="mt-0.5 text-sm text-ink/75">Everything done for this business, and the plan ahead for every automation that is on.</p>
        </div>
        <div className="flex rounded-lg bg-canvas p-0.5 text-sm">
          {(['month', 'week'] as const).map((v) => (
            <button key={v} type="button" onClick={() => setView(v)} className={cn('rounded-md px-3 py-1.5 capitalize', view === v ? 'bg-brand-50 font-medium text-brand-800' : 'text-ink/70 hover:text-ink')}>
              {v}
            </button>
          ))}
        </div>
      </div>

      {/* The plan: each automation, on or off */}
      {setup && (
        <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {status.map((s) => (
            <Link key={s.label} to={s.to} className={cn('flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm', s.on ? 'border-emerald-300 bg-emerald-50' : 'border-line bg-[#f6f6f9]')}>
              <span>
                <span className="font-semibold text-ink">{s.label}</span> <span className="text-ink/70">· {s.plan}</span>
              </span>
              <span className={cn('rounded-full px-2 py-0.5 text-xs font-semibold', s.on ? 'bg-emerald-600 text-white' : 'bg-[#e2e2ea] text-ink/80')}>{s.on ? 'On' : 'Off — turn on'}</span>
            </Link>
          ))}
        </div>
      )}
      <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-950">
        <p className="flex items-center gap-1.5 font-semibold">
          <Bell className="size-4" /> Set these up so the Calendar can plan them
        </p>
        <ul className="mt-1 list-disc space-y-0.5 pl-6">
          {reminders.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => move(-1)} aria-label="Previous" className="rounded-lg border border-line p-2 hover:bg-canvas">
          <ChevronLeft className="size-4" />
        </button>
        <p className="min-w-44 text-center font-semibold text-ink">{title}</p>
        <button type="button" onClick={() => move(1)} aria-label="Next" className="rounded-lg border border-line p-2 hover:bg-canvas">
          <ChevronRight className="size-4" />
        </button>
        <button type="button" onClick={() => setAnchor(startOfDay(new Date()))} className="rounded-lg border border-line px-3 py-1.5 text-sm font-medium hover:bg-canvas">
          Today
        </button>
        {!shown && <Loader2 className="size-4 animate-spin text-brand-700" />}
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {(Object.keys(KINDS) as Kind[]).map((k) => {
          const off = hidden.has(k)
          return (
            <button
              key={k}
              type="button"
              onClick={() => setHidden((h) => (off ? new Set([...h].filter((x) => x !== k)) : new Set(h).add(k)))}
              aria-pressed={!off}
              className={cn('flex items-center gap-1.5 rounded-full border border-line px-3 py-1 text-sm', off ? 'text-ink/50 line-through' : 'text-ink')}
            >
              <span className={cn('size-2 rounded-full', KINDS[k].dot)} /> {KINDS[k].label}
            </button>
          )
        })}
      </div>

      <div className="mt-4 overflow-x-auto">
        <div className="min-w-[720px] overflow-hidden rounded-xl border border-line">
          <div className="grid grid-cols-7 bg-canvas text-center text-xs font-semibold tracking-wide text-ink/70">
            {DAYS.map((d) => (
              <div key={d} className="py-2.5">
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {days.map((d) => {
              const list = byDay.get(dayKey(d)) ?? []
              const outside = view === 'month' && d.getMonth() !== anchor.getMonth()
              const isToday = dayKey(d) === today
              return (
                <div key={d.toISOString()} className={cn('border-t border-l border-line p-1.5 [&:nth-child(7n+1)]:border-l-0', view === 'week' ? 'min-h-72' : 'min-h-28', outside && 'bg-[#fafafc]', isToday && 'bg-brand-50/50 ring-1 ring-inset ring-brand-600')}>
                  <p className={cn('px-1 text-xs font-semibold', outside ? 'text-ink/40' : isToday ? 'text-brand-800' : 'text-ink')}>{d.getDate()}</p>
                  <div className={cn('mt-1 space-y-1 overflow-y-auto', view === 'month' && 'max-h-24')}>
                    {list.map((it) => {
                      const k = KINDS[it.kind]
                      const Icon = k.icon
                      return (
                        <Link
                          key={it.id}
                          to={it.to}
                          title={`${it.at.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} · ${it.title}`}
                          className={cn(
                            'flex items-center gap-1 rounded-md border px-1.5 py-1 text-[11px] font-medium',
                            it.state === 'done' && k.chip,
                            it.state === 'scheduled' && cn('border-dashed bg-white', k.line),
                            it.state === 'planned' && cn('border-dotted bg-white', k.line),
                            it.state === 'reminder' && 'border-dashed border-[#9a9aab] bg-[#f1f1f5] text-ink/75',
                          )}
                        >
                          {it.state === 'reminder' ? <Bell className="size-3 shrink-0" /> : <Icon className="size-3 shrink-0" />}
                          <span className="min-w-0 flex-1 truncate">{view === 'week' ? it.title : k.short}</span>
                          {it.state === 'done' && <Check className="size-3 shrink-0" />}
                        </Link>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-ink/75">
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-5 rounded border border-blue-300 bg-blue-100" /> Done ✓
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-5 rounded border border-dashed border-blue-600 bg-white" /> Written, going out on that day
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-5 rounded border border-dotted border-blue-600 bg-white" /> Planned
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-5 rounded border border-dashed border-[#9a9aab] bg-[#f1f1f5]" /> Reminder — needs you
        </span>
        <span>Review replies appear once posted (within 24 hours of each review).</span>
      </div>
    </div>
  )
}
