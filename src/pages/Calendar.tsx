// src/pages/Calendar.tsx
// Calendar (Automation → Calendar, and on the Dashboard): everything done for the selected business and everything
// planned, month by month. The plan comes from the same functions and Rules the automations use
// (supabase/functions/_shared/plan.ts + Rules & Logic), so it always shows what the engines will do:
//   Post (Google)        random 1–3 a week          — when Automate Posting is on
//   Social post          a copy of each Google post — when a social account is connected and switched on
//   Image upload         1 a week                   — when Upload Images (automatic SEO + Upload to Google) is on
//   Video                3 a month                  — when Automate Videos is on
//   FAQ                  1 a week                   — when Website & AI SEO (FAQ) is on
//   Blog                 2 a month                  — when Website & AI SEO (blog) is on
//   Offer                1 a month, by the agency   — while Automate Posting is on
//   Report               1 a month                  — when the Monthly report is on (Account Manager)
//   Website report       2 a month                  — when Website & AI SEO is on
//   Review reply / New review / Review request — as they happen (shown once done)
// Each week / month gets exactly its number: what is already done or written counts first, the rest is planned on
// the plan's days still to come. Automation off (or nothing connected) → nothing planned for it.
// Done = tinted ✓ · Needs approval = tinted ⓘ · Written, going out that day = solid outline · Planned = dashed.
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import {
  BadgePercent,
  BarChart3,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleDashed,
  CircleHelp,
  Download,
  FileText,
  Globe,
  Image as ImageIcon,
  Loader2,
  MessageSquareReply,
  Newspaper,
  Send,
  Share2,
  Star,
  Video,
} from 'lucide-react'
import { useStore } from '../store/AppStore'
import { brand } from '../config/brand'
import { db, invokeFn, isLive } from '../lib/supabase'
import { cn } from '../lib/utils'
import { istWeekStart, photoWeekdays, postWeekdays, videoDays } from '../lib/plan'
import { DEFAULT_LOGIC, useLogic } from '../lib/logic'

type Kind = 'post' | 'social' | 'video' | 'image' | 'reply' | 'review' | 'request' | 'faq' | 'blog' | 'report' | 'website' | 'offer'
type State = 'done' | 'approval' | 'scheduled' | 'planned'
interface Item {
  id: string
  kind: Kind
  at: Date
  state: State
  title: string
  to: string
}

// Colours as on the reference calendar: soft fill + coloured border, coloured dot in the filter chips
const KINDS: Record<Kind, { label: string; dot: string; fill: string; line: string; icon: typeof FileText }> = {
  post: { label: 'Post', dot: 'bg-blue-600', fill: 'bg-blue-50 border-blue-300 text-blue-950', line: 'border-blue-500 text-blue-950', icon: FileText },
  social: { label: 'Social post', dot: 'bg-sky-500', fill: 'bg-sky-50 border-sky-300 text-sky-950', line: 'border-sky-500 text-sky-950', icon: Share2 },
  video: { label: 'Video', dot: 'bg-violet-600', fill: 'bg-violet-50 border-violet-300 text-violet-950', line: 'border-violet-500 text-violet-950', icon: Video },
  image: { label: 'Image upload', dot: 'bg-emerald-600', fill: 'bg-emerald-50 border-emerald-300 text-emerald-950', line: 'border-emerald-500 text-emerald-950', icon: ImageIcon },
  reply: { label: 'Review reply', dot: 'bg-amber-500', fill: 'bg-amber-50 border-amber-300 text-amber-950', line: 'border-amber-500 text-amber-950', icon: MessageSquareReply },
  review: { label: 'New review', dot: 'bg-yellow-400', fill: 'bg-yellow-50 border-yellow-300 text-yellow-950', line: 'border-yellow-500 text-yellow-950', icon: Star },
  request: { label: 'Review request', dot: 'bg-rose-500', fill: 'bg-rose-50 border-rose-300 text-rose-950', line: 'border-rose-500 text-rose-950', icon: Send },
  faq: { label: 'FAQ', dot: 'bg-amber-800', fill: 'bg-orange-50 border-orange-300 text-orange-950', line: 'border-amber-800 text-orange-950', icon: CircleHelp },
  blog: { label: 'Blog', dot: 'bg-cyan-600', fill: 'bg-cyan-50 border-cyan-300 text-cyan-950', line: 'border-cyan-600 text-cyan-950', icon: Newspaper },
  report: { label: 'Report', dot: 'bg-slate-700', fill: 'bg-slate-100 border-slate-300 text-slate-950', line: 'border-slate-600 text-slate-950', icon: BarChart3 },
  website: { label: 'Website report', dot: 'bg-teal-600', fill: 'bg-teal-50 border-teal-300 text-teal-950', line: 'border-teal-600 text-teal-950', icon: Globe },
  offer: { label: 'Offer', dot: 'bg-fuchsia-600', fill: 'bg-fuchsia-50 border-fuchsia-300 text-fuchsia-950', line: 'border-fuchsia-500 text-fuchsia-950', icon: BadgePercent },
}
const ORDER = Object.keys(KINDS) as Kind[]
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
/** Monday of the week a day falls in (local = India time for the people using the app) */
const mondayOf = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7))
const at = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`

interface Setup {
  posting: boolean
  social: boolean
  images: boolean
  videos: boolean
  faq: boolean
  blog: boolean
  website: boolean
  report: boolean
  reportSent: Date | null
  siteChecked: Date | null
}

export default function Calendar({ embedded = false }: { embedded?: boolean }) {
  const { activeBusinessId } = useStore()
  const { logic } = useLogic(activeBusinessId)
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()))
  const [items, setItems] = useState<Item[] | null>(null)
  const [setup, setSetup] = useState<Setup | null>(null)
  const [hidden, setHidden] = useState<Set<Kind>>(new Set())

  // Whole weeks covering the month
  const { from, to } = useMemo(() => {
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1)
    const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0)
    return { from: addDays(first, -first.getDay()), to: addDays(last, 7 - last.getDay()) }
  }, [anchor])

  // Which automations are on
  useEffect(() => {
    if (!activeBusinessId || !isLive) return
    setSetup(null)
    let off = false
    Promise.all([
      db().from('businesses').select('post_settings, image_seo, video_settings, widget_settings, site_check').eq('id', activeBusinessId).maybeSingle(),
      db().from('businesses').select('account_manager').eq('id', activeBusinessId).maybeSingle(),
    ]).then(([s, extra]) => {
      if (off) return
      const d = (s.data ?? {}) as Record<string, Record<string, unknown> | null>
      const ps = (d.post_settings ?? {}) as { auto?: boolean; publishTo?: Record<string, boolean> }
      const im = (d.image_seo ?? {}) as { auto?: boolean; uploadToGoogle?: boolean }
      const ws = (d.widget_settings ?? {}) as { autoFaq?: boolean; autoBlog?: boolean }
      const am = ((extra.data as { account_manager?: Record<string, unknown> } | null)?.account_manager ?? {}) as { paused?: boolean; report?: { on?: boolean }; sent?: Record<string, string> }
      const to = ps.publishTo ?? {}
      setSetup({
        posting: ps.auto === true,
        social: false, // known a moment later, see below
        images: im.auto === true && im.uploadToGoogle === true,
        videos: (d.video_settings as { auto?: boolean } | null)?.auto === true,
        faq: ws.autoFaq === true,
        blog: ws.autoBlog === true,
        website: ws.autoFaq === true || ws.autoBlog === true,
        report: am.report?.on === true && am.paused !== true,
        reportSent: am.sent?.report ? new Date(am.sent.report) : null,
        siteChecked: (d.site_check as { checkedAt?: string } | null)?.checkedAt ? new Date((d.site_check as { checkedAt: string }).checkedAt) : null,
      })
      // Are Facebook / LinkedIn connected? This asks a server function, which can be slow to answer: the calendar doesn't
      // wait for it, the planned social posts are added when it is known
      if (ps.auto !== true || !(to.facebook === true || to.instagram === true || to.linkedin === true)) return
      invokeFn<{ meta?: { connected?: boolean; needsChoice?: boolean }; linkedin?: { connected?: boolean; needsChoice?: boolean } }>('social', { action: 'status', businessId: activeBusinessId })
        .then((soc) => {
          if (off) return
          const metaOk = !!soc?.meta?.connected && !soc.meta.needsChoice && (to.facebook === true || to.instagram === true)
          const liOk = !!soc?.linkedin?.connected && !soc.linkedin.needsChoice && to.linkedin === true
          if (metaOk || liOk) setSetup((cur) => (cur ? { ...cur, social: true } : cur))
        })
        .catch(() => {})
    })
    return () => {
      off = true
    }
  }, [activeBusinessId])

  // What happened (and what is already written) in the visible range — a week earlier too, so weekly totals count it
  useEffect(() => {
    if (!activeBusinessId || !isLive) return
    let off = false
    setItems(null)
    const a = addDays(from, -7).toISOString()
    const z = addDays(to, 7).toISOString()
    const b = activeBusinessId
    Promise.all([
      db().from('business_posts').select('id, status, kind, summary, scheduled_for, published_at').eq('business_id', b).or(`and(published_at.gte.${a},published_at.lt.${z}),and(scheduled_for.gte.${a},scheduled_for.lt.${z})`),
      db().from('social_posts').select('id, status, channels, scheduled_for, published_at').eq('business_id', b).or(`and(published_at.gte.${a},published_at.lt.${z}),and(scheduled_for.gte.${a},scheduled_for.lt.${z})`),
      db().from('business_videos').select('id, status, title, created_at, updated_at').eq('business_id', b).gte('created_at', a).lt('created_at', z),
      db().from('business_photos').select('id, gbp_uploaded_at').eq('business_id', b).neq('source', 'gbp').gte('gbp_uploaded_at', a).lt('gbp_uploaded_at', z),
      db().from('reviews').select('id, author, rating, reply_at, reply_source, review_created_at').eq('business_id', b).or(`and(reply_at.gte.${a},reply_at.lt.${z}),and(review_created_at.gte.${a},review_created_at.lt.${z})`),
      db().from('messages').select('created_at').eq('business_id', b).eq('kind', 'initial').neq('status', 'failed').gte('created_at', a).lt('created_at', z).limit(2000),
      db().from('faqs').select('id, question, created_at').eq('business_id', b).gte('created_at', a).lt('created_at', z),
      db().from('blog_posts').select('id, title, published_at').eq('business_id', b).gte('published_at', a).lt('published_at', z),
    ]).then(([posts, social, videos, photos, reviews, requests, faqs, blog]) => {
      if (off) return
      const out: Item[] = []
      for (const p of posts.data ?? []) {
        const published = p.status === 'published' && p.published_at
        if (!published && !['scheduled', 'draft', 'publishing'].includes(p.status)) continue
        const kind: Kind = p.kind === 'offer' ? 'offer' : 'post'
        out.push({
          id: `p${p.id}`,
          kind,
          at: new Date(published ? p.published_at : p.scheduled_for),
          state: published ? 'done' : p.status === 'draft' ? 'approval' : 'scheduled',
          title: `${p.status === 'draft' ? 'Waiting for approval · ' : ''}${String(p.summary ?? '').slice(0, 120)}`,
          to: '/automation/posting',
        })
      }
      for (const s of social.data ?? []) {
        const done = (s.status === 'published' || s.status === 'partial') && s.published_at
        if (!done && !['scheduled', 'draft', 'publishing'].includes(s.status)) continue
        out.push({ id: `s${s.id}`, kind: 'social', at: new Date(done ? s.published_at : s.scheduled_for), state: done ? 'done' : s.status === 'draft' ? 'approval' : 'scheduled', title: `${done ? 'Posted' : 'Going out'} on ${(s.channels ?? []).join(', ')}`, to: '/automation/posting' })
      }
      for (const v of videos.data ?? []) {
        if (!['ready', 'approved', 'posted', 'rendering', 'draft'].includes(v.status)) continue
        out.push({ id: `v${v.id}`, kind: 'video', at: new Date(v.created_at), state: v.status === 'ready' ? 'approval' : v.status === 'approved' || v.status === 'posted' ? 'done' : 'scheduled', title: `${v.status === 'ready' ? 'Waiting for approval' : v.status === 'posted' ? 'Posted' : v.status === 'approved' ? 'Approved' : 'Being made'} · ${v.title || 'Video'}`, to: '/automation/videos' })
      }
      const group = (rows: { at: Date }[], kind: Kind, title: (n: number) => string, link: string) => {
        const perDay = new Map<string, { at: Date; n: number }>()
        for (const r of rows) perDay.set(dayKey(r.at), { at: r.at, n: (perDay.get(dayKey(r.at))?.n ?? 0) + 1 })
        for (const [k, x] of perDay) out.push({ id: `${kind}${k}`, kind, at: x.at, state: 'done', title: title(x.n), to: link })
      }
      group((photos.data ?? []).map((p) => ({ at: new Date(p.gbp_uploaded_at) })), 'image', (n) => `${n} photo${n === 1 ? '' : 's'} uploaded to Google`, '/automation/images')
      const rv = (reviews.data ?? []) as { id: string; author: string; rating: number; reply_at: string | null; reply_source: string | null; review_created_at: string | null }[]
      for (const r of rv) if (r.reply_source === 'app' && r.reply_at) out.push({ id: `r${r.id}`, kind: 'reply', at: new Date(r.reply_at), state: 'done', title: `Replied to ${r.author} (${r.rating}★)`, to: '/reviews' })
      group(rv.filter((r) => r.review_created_at && new Date(r.review_created_at) >= new Date(a)).map((r) => ({ at: new Date(r.review_created_at!) })), 'review', (n) => `${n} new Google review${n === 1 ? '' : 's'}`, '/reviews')
      group((requests.data ?? []).map((m) => ({ at: new Date(m.created_at) })), 'request', (n) => `${n} review request${n === 1 ? '' : 's'} sent`, '/contacts')
      for (const f of faqs.data ?? []) out.push({ id: `f${f.id}`, kind: 'faq', at: new Date(f.created_at), state: 'done', title: `FAQ added · ${f.question}`, to: '/automation/website' })
      for (const x of blog.data ?? []) out.push({ id: `b${x.id}`, kind: 'blog', at: new Date(x.published_at), state: 'done', title: `Blog article live · ${x.title}`, to: '/automation/website?tab=blog' })
      setItems(out)
    })
    return () => {
      off = true
    }
  }, [activeBusinessId, from, to])

  // Done + the plan ahead, so each week / month gets exactly its number (Rules & Logic, shared plan)
  const shown = useMemo(() => {
    if (!items || !setup || !activeBusinessId) return null
    const L = logic?.merged ?? DEFAULT_LOGIC
    const id = activeBusinessId
    const now = new Date()
    const today = startOfDay(now)
    const list: Item[] = [...items]
    const has = (kind: Kind, d: Date) => list.some((it) => it.kind === kind && dayKey(it.at) === dayKey(d))
    const add = (kind: Kind, d: Date, state: State, title: string, link: string, hour: number) => {
      if (d < from || d >= to) return
      list.push({ id: `${kind}-${state}-${dayKey(d)}`, kind, at: new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour), state, title, to: link })
    }
    const countIn = (kind: Kind, a: Date, z: Date) => list.filter((it) => it.kind === kind && it.at >= a && it.at < z).length
    // Weekly plan: the week's plan days still to come get the rest of the week's number
    // makeUp: the engine makes up a missed plan day later that week (photo uploads), so the calendar shows it too
    const weekly = (kind: Kind, daysOf: (monday: Date) => number[], hour: number, title: string, link: string, makeUp = false) => {
      for (let mon = mondayOf(from); mon < to; mon = addDays(mon, 7)) {
        const end = addDays(mon, 7)
        if (end <= today) continue
        const planDays = daysOf(mon)
        let left = planDays.length - countIn(kind, mon, end)
        for (let i = 0; i < 7 && left > 0; i++) {
          const d = addDays(mon, i)
          if (d < today || (d.getTime() === today.getTime() && now.getHours() >= hour + 1)) continue
          if (!planDays.includes(d.getDay()) || has(kind, d)) continue
          add(kind, d, 'planned', title, link, hour)
          left--
        }
        // Plan days already passed this week: made up on the next days
        for (let d = startOfDay(addDays(today, 1)); makeUp && d < end && left > 0 && mon <= today; d = addDays(d, 1)) {
          if (has(kind, d)) continue
          add(kind, d, 'planned', `${title} (made up from an earlier day this week)`, link, hour)
          left--
        }
      }
    }
    const monthStarts: Date[] = []
    for (let m = new Date(from.getFullYear(), from.getMonth(), 1); m < to; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) monthStarts.push(m)

    if (setup.posting) {
      const at11 = (mon: Date) => istWeekStart(new Date(mon.getFullYear(), mon.getMonth(), mon.getDate(), 12))
      weekly('post', (mon) => postWeekdays(id, at11(mon), L.posts), L.posts.hour, `Planned Google post — written ahead, published at ${at(L.posts.hour)}`, '/automation/posting')
      // Offer: 1 a month, written by the agency — due from the Offer day until written
      for (const m of monthStarts) {
        const end = new Date(m.getFullYear(), m.getMonth() + 1, 1)
        if (end <= today || countIn('offer', m, end)) continue
        const due = new Date(m.getFullYear(), m.getMonth(), L.offer.day)
        add('offer', due < today ? today : due, 'approval', 'Write this month’s offer (agency) — goes to Google and social accounts', '/automation/posting?offer=1', L.offer.hour)
      }
    }
    // Social: a copy of every Google post (done ones come from Social Posts)
    if (setup.social) {
      // (an Offer not written yet has nothing to copy)
      for (const p of list.filter((it) => (it.kind === 'post' || (it.kind === 'offer' && it.state === 'scheduled')) && it.state !== 'done' && it.at >= today)) {
        if (!has('social', p.at)) add('social', startOfDay(p.at), p.state === 'planned' ? 'planned' : 'scheduled', 'Copy of the Google post on the connected social accounts', '/automation/posting', L.posts.hour)
      }
    }
    if (setup.images) {
      const at12 = (mon: Date) => istWeekStart(new Date(mon.getFullYear(), mon.getMonth(), mon.getDate(), 12))
      weekly('image', (mon) => photoWeekdays(id, at12(mon), L.photos), L.photos.hour, 'Planned photo upload to Google (next optimized photo)', '/automation/images', true)
    }
    if (setup.faq) weekly('faq', () => [L.faq.weekday], L.faq.hour, 'Planned FAQ — written and added to the website FAQ widget', '/automation/website')

    for (const m of monthStarts) {
      const end = new Date(m.getFullYear(), m.getMonth() + 1, 1)
      if (end <= today) continue
      const future = (d: Date) => d >= today && !(d.getTime() === today.getTime() && now.getHours() >= 23)
      // Videos: the month's number on this business's video days; missed ones made up next
      if (setup.videos) {
        let left = L.videos.perMonth - countIn('video', m, end)
        const days = videoDays(id, m.getFullYear(), m.getMonth(), L.videos.perMonth).sort((x, y) => x - y)
        for (const day of days) {
          const d = new Date(m.getFullYear(), m.getMonth(), day)
          if (left <= 0) break
          if (!future(d) || has('video', d)) continue
          add('video', d, 'planned', 'Planned video — made and rendered automatically', '/automation/videos', L.videos.hour)
          left--
        }
        for (let d = addDays(today, 1); left > 0 && d < end; d = addDays(d, 1)) {
          if (has('video', d)) continue
          add('video', d, 'planned', 'Planned video (made up from an earlier day this month)', '/automation/videos', L.videos.hour)
          left--
        }
      }
      // Blog: 2 a month on the blog days
      if (setup.blog) {
        let left = 2 - countIn('blog', m, end)
        for (const day of [L.blog.day1, L.blog.day2].sort((x, y) => x - y)) {
          const d = new Date(m.getFullYear(), m.getMonth(), day)
          if (left <= 0) break
          if (!future(d) || has('blog', d)) continue
          add('blog', d, 'planned', 'Planned blog article — live on the website blog', '/automation/website?tab=blog', L.blog.hour)
          left--
        }
      }
      // Monthly report
      if (setup.report) {
        const sentThisMonth = setup.reportSent && setup.reportSent >= m && setup.reportSent < end
        const d = new Date(m.getFullYear(), m.getMonth(), L.report.day)
        if (sentThisMonth) add('report', startOfDay(setup.reportSent!), 'done', 'Monthly report emailed', '/automation/account-manager', L.report.hour)
        else add('report', d < today ? today : d, 'planned', 'Monthly report email', '/automation/account-manager', L.report.hour)
      }
      // Website report: 2 a month
      // Website report: 2 a month — a slot not checked yet is done on the next daily run (today)
      if (setup.website) {
        const slots = [L.website.day1, L.website.day2].sort((x, y) => x - y).map((day) => new Date(m.getFullYear(), m.getMonth(), day))
        slots.forEach((d, i) => {
          const next = slots[i + 1] ?? end
          if (setup.siteChecked && setup.siteChecked >= d && setup.siteChecked < next) return
          if (next <= today) return
          add('website', d < today ? today : d, 'planned', 'Website & AI SEO check — result emailed to the business', '/automation/website', L.website.hour)
        })
      }
    }
    if (setup.siteChecked) add('website', startOfDay(setup.siteChecked), 'done', 'Website & AI SEO check done', '/automation/website', setup.siteChecked.getHours())
    return list.filter((it) => it.at >= from && it.at < to).sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind) || x.at.getTime() - y.at.getTime())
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
  const todayKey = dayKey(new Date())
  const move = (n: number) => setAnchor((a) => new Date(a.getFullYear(), a.getMonth() + n, 1))
  const title = anchor.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })

  // Export PDF: a print-ready page of this month (the browser's "Save as PDF")
  const exportPdf = () => {
    const w = window.open('', '_blank')
    if (!w) return
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const cells = days
      .map((d) => {
        const list = byDay.get(dayKey(d)) ?? []
        const out = d.getMonth() !== anchor.getMonth()
        return `<td class="${out ? 'out' : ''}"><b>${d.getDate()}</b>${list.map((it) => `<div class="c ${it.state}">${esc(KINDS[it.kind].label)}${it.state === 'done' ? ' ✓' : it.state === 'approval' ? ' (needs approval)' : ''}</div>`).join('')}</td>`
      })
      .reduce<string[]>((rows, c, i) => {
        if (i % 7 === 0) rows.push('')
        rows[rows.length - 1] += c
        return rows
      }, [])
      .map((r) => `<tr>${r}</tr>`)
      .join('')
    w.document.write(`<!doctype html><title>${esc(title)} calendar</title><style>
      body{font-family:Arial,sans-serif;margin:24px;color:#1f1b2e}h1{font-size:20px;margin:0 0 12px}
      table{width:100%;border-collapse:collapse;table-layout:fixed}th{font-size:11px;color:#555;padding:6px;border:1px solid #ddd;background:#f6f6f9}
      td{vertical-align:top;height:92px;border:1px solid #ddd;padding:4px;font-size:11px}td.out{background:#fafafc;color:#999}
      .c{margin-top:3px;padding:2px 4px;border:1px solid #bbb;border-radius:4px}.c.done{background:#eef6ee}.c.approval{background:#fff4e5}.c.planned{border-style:dashed}
      @page{size:A4 landscape;margin:12mm}</style><h1>${esc(title)} — ${esc(brand.appName)}</h1>
      <table><tr>${DAYS.map((d) => `<th>${d}</th>`).join('')}</tr>${cells}</table><script>window.onload=()=>setTimeout(()=>window.print(),300)</script>`)
    w.document.close()
  }

  if (!isLive) return null
  return (
    <div className={cn('rounded-xl border border-black/[0.04] bg-white shadow-[0_1px_3px_rgba(16,24,40,0.05)]', embedded ? 'p-5' : 'p-5 sm:p-6')}>
      <p className="text-lg font-semibold text-ink">Calendar</p>
      <p className="mt-0.5 text-[15px] text-ink/75">Everything {brand.appName} has done and will do on this account, in one place.</p>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => move(-1)} aria-label="Previous month" className="rounded-lg border border-line p-2 hover:bg-canvas">
          <ChevronLeft className="size-5" />
        </button>
        <p className="min-w-44 text-center text-[17px] font-semibold text-ink">{title}</p>
        <button type="button" onClick={() => move(1)} aria-label="Next month" className="rounded-lg border border-line p-2 hover:bg-canvas">
          <ChevronRight className="size-5" />
        </button>
        <button type="button" onClick={() => setAnchor(startOfDay(new Date()))} className="rounded-lg border border-line px-3 py-1.5 text-sm font-medium hover:bg-canvas">
          Today
        </button>
        {!shown && <Loader2 className="size-5 animate-spin text-brand-700" />}
      </div>

      {/* Filter chips with the colour of each kind */}
      <div className="mt-4 flex flex-wrap gap-2">
        {ORDER.map((k) => {
          const off = hidden.has(k)
          return (
            <button
              key={k}
              type="button"
              onClick={() => setHidden((h) => (off ? new Set([...h].filter((x) => x !== k)) : new Set(h).add(k)))}
              aria-pressed={!off}
              className={cn('flex items-center gap-1.5 rounded-full border border-line bg-white px-3 py-1 text-sm', off ? 'text-ink/45 line-through' : 'text-ink')}
            >
              <span className={cn('size-2.5 rounded-full', KINDS[k].dot)} /> {KINDS[k].label}
            </button>
          )
        })}
      </div>

      <div className="mt-4 overflow-x-auto">
        <div className="min-w-[760px] overflow-hidden rounded-xl border border-line">
          <div className="grid grid-cols-7 bg-[#f6f6f9] text-center text-xs font-semibold tracking-wide text-ink/70">
            {DAYS.map((d) => (
              <div key={d} className="py-3">
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {days.map((d) => {
              const list = byDay.get(dayKey(d)) ?? []
              const outside = d.getMonth() !== anchor.getMonth()
              const isToday = dayKey(d) === todayKey
              return (
                <div key={d.toISOString()} className={cn('min-h-[110px] border-t border-l border-line p-1.5 [&:nth-child(7n+1)]:border-l-0', outside && 'bg-[#fafafc]', isToday && 'border-t-2 border-t-blue-600 bg-blue-50/30')}>
                  <p className={cn('px-1 text-xs font-semibold', outside ? 'text-ink/40' : isToday ? 'text-blue-700' : 'text-ink')}>{d.getDate()}</p>
                  <div className="mt-1 max-h-[86px] space-y-1 overflow-y-auto pr-0.5">
                    {list.map((it) => {
                      const k = KINDS[it.kind]
                      const Icon = k.icon
                      return (
                        <Link
                          key={it.id}
                          to={it.to}
                          title={`${it.at.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} · ${it.title}`}
                          className={cn(
                            'flex items-center gap-1 rounded-md border px-1.5 py-1 text-[11.5px] font-semibold',
                            (it.state === 'done' || it.state === 'approval') && k.fill,
                            it.state === 'scheduled' && cn('bg-white', k.line),
                            it.state === 'planned' && cn('border-dashed bg-white', k.line),
                          )}
                        >
                          <Icon className="size-3.5 shrink-0" />
                          <span className="min-w-0 flex-1 truncate">{k.label}</span>
                          {it.state === 'done' && <Check className="size-3.5 shrink-0" />}
                          {it.state === 'approval' && <CircleAlert className="size-3.5 shrink-0 text-orange-600" />}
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

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm text-ink/75">
          <span className="flex items-center gap-1.5">
            <CircleAlert className="size-4 text-orange-600" /> Needs approval
          </span>
          <span className="flex items-center gap-1.5">
            <Check className="size-4" /> Completed
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-3.5 w-6 rounded border border-blue-500 bg-white" /> Written, going out that day
          </span>
          <span className="flex items-center gap-1.5">
            <CircleDashed className="size-4" /> Planned (not ready for review)
          </span>
        </div>
        <button type="button" onClick={exportPdf} className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm font-medium hover:bg-canvas">
          <Download className="size-4" /> Export PDF
        </button>
      </div>
    </div>
  )
}
