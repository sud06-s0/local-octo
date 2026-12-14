// src/pages/Calendar.tsx
// Automation → Calendar: everything done for the selected business, and what is scheduled, in one place.
// Past: published posts, posted/ready videos, uploaded photos, review replies sent from the app, FAQs added.
// Automatic posting on (post_settings.auto): also scheduled posts and posts waiting for approval (dashed), and the
// plan ahead at the chosen frequency (dotted "Planned" — written ~2 weeks ahead by the posts cron, 11 AM IST).
// Off: only what has gone out, up to today. Image uploads work the same way with automatic Image SEO + "Upload to
// Google" on: one photo every round(7 ÷ image_seo.perWeek) days (planned only while photos are waiting).
// Month and week views; the legend filters types.
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { Check, ChevronLeft, ChevronRight, CircleHelp, FileText, Image as ImageIcon, Loader2, Star, Video } from 'lucide-react'
import { useStore } from '../store/AppStore'
import { db } from '../lib/supabase'
import { cn } from '../lib/utils'

type Kind = 'post' | 'video' | 'image' | 'reply' | 'faq'
interface Item {
  id: string
  kind: Kind
  at: Date
  /** done (solid) or upcoming (dashed) */
  done: boolean
  /** a planned slot with no post written yet (dotted) */
  planned?: boolean
  title: string
  to: string
}

const KINDS: Record<Kind, { label: string; short: string; dot: string; chip: string; dashed: string; icon: typeof FileText }> = {
  post: { label: 'Post', short: 'Post', dot: 'bg-blue-500', chip: 'bg-blue-100 text-blue-900 border-blue-200', dashed: 'border-blue-500 text-blue-900', icon: FileText },
  video: { label: 'Video', short: 'Video', dot: 'bg-violet-600', chip: 'bg-violet-100 text-violet-900 border-violet-200', dashed: 'border-violet-600 text-violet-900', icon: Video },
  image: { label: 'Image upload', short: 'Photos', dot: 'bg-emerald-500', chip: 'bg-emerald-100 text-emerald-900 border-emerald-200', dashed: 'border-emerald-500 text-emerald-900', icon: ImageIcon },
  reply: { label: 'Review reply', short: 'Reply', dot: 'bg-amber-400', chip: 'bg-amber-100 text-amber-900 border-amber-200', dashed: 'border-amber-400 text-amber-900', icon: Star },
  faq: { label: 'FAQ', short: 'FAQ', dot: 'bg-orange-700', chip: 'bg-orange-100 text-orange-900 border-orange-200', dashed: 'border-orange-700 text-orange-900', icon: CircleHelp },
}
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)

export default function Calendar() {
  const { activeBusinessId } = useStore()
  const [view, setView] = useState<'month' | 'week'>('month')
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()))
  const [items, setItems] = useState<Item[] | null>(null)
  const [hidden, setHidden] = useState<Set<Kind>>(new Set())
  // Automatic posting and how often (from post_settings)
  const [auto, setAuto] = useState<{ on: boolean; perWeek: number; images: boolean; imagesPerWeek: number } | null>(null)
  // Image upload plan: photos waiting to go to Google, and when the last one went
  const [imgQueue, setImgQueue] = useState<{ waiting: number; last: Date | null } | null>(null)

  useEffect(() => {
    if (!activeBusinessId) return
    setAuto(null)
    db()
      .from('businesses')
      .select('post_settings, image_seo')
      .eq('id', activeBusinessId)
      .maybeSingle()
      .then(({ data }) => {
        const ps = (data?.post_settings ?? {}) as { auto?: boolean; frequency?: string; perWeek?: number }
        const im = (data?.image_seo ?? {}) as { auto?: boolean; uploadToGoogle?: boolean; perWeek?: number }
        setAuto({
          on: ps.auto === true,
          perWeek: ps.frequency === 'custom' ? Math.min(7, Math.max(1, Number(ps.perWeek) || 2)) : 2,
          images: im.auto === true && im.uploadToGoogle === true,
          imagesPerWeek: Math.min(7, Math.max(1, Number(im.perWeek) || 2)),
        })
      })
    setImgQueue(null)
    Promise.all([
      db().from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', activeBusinessId).neq('source', 'gbp').is('gbp_uploaded_media', null).is('seo_error', null),
      db().from('business_photos').select('gbp_uploaded_at').eq('business_id', activeBusinessId).neq('source', 'gbp').not('gbp_uploaded_at', 'is', null).order('gbp_uploaded_at', { ascending: false }).limit(1).maybeSingle(),
    ]).then(([w, l]) => setImgQueue({ waiting: w.count ?? 0, last: l.data?.gbp_uploaded_at ? new Date(l.data.gbp_uploaded_at) : null }))
  }, [activeBusinessId])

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

  useEffect(() => {
    if (!activeBusinessId) return
    let off = false
    setItems(null)
    const a = from.toISOString()
    const z = to.toISOString()
    Promise.all([
      db().from('business_posts').select('id, kind, status, summary, scheduled_for, published_at').eq('business_id', activeBusinessId).or(`and(published_at.gte.${a},published_at.lt.${z}),and(scheduled_for.gte.${a},scheduled_for.lt.${z})`),
      db().from('business_videos').select('id, status, title, created_at, updated_at').eq('business_id', activeBusinessId).in('status', ['ready', 'approved', 'posted']).gte('updated_at', a).lt('updated_at', z),
      db().from('business_photos').select('id, gbp_uploaded_at, source').eq('business_id', activeBusinessId).neq('source', 'gbp').gte('gbp_uploaded_at', a).lt('gbp_uploaded_at', z),
      db().from('reviews').select('id, author, rating, reply_at, reply_source').eq('business_id', activeBusinessId).eq('reply_source', 'app').gte('reply_at', a).lt('reply_at', z),
      db().from('faqs').select('id, question, created_at').eq('business_id', activeBusinessId).gte('created_at', a).lt('created_at', z),
    ]).then(([posts, videos, photos, replies, faqs]) => {
      if (off) return
      const out: Item[] = []
      for (const p of posts.data ?? []) {
        const published = p.status === 'published' && p.published_at
        if (!published && !['scheduled', 'draft', 'publishing'].includes(p.status)) continue
        out.push({
          id: `p${p.id}`,
          kind: 'post',
          at: new Date(published ? p.published_at : p.scheduled_for),
          done: !!published,
          title: `${p.status === 'draft' ? 'Waiting for approval · ' : ''}${String(p.summary ?? '').slice(0, 120)}`,
          to: '/automation/posting',
        })
      }
      for (const v of videos.data ?? []) out.push({ id: `v${v.id}`, kind: 'video', at: new Date(v.updated_at), done: true, title: `${v.status === 'posted' ? 'Posted' : 'Ready'} · ${v.title || 'Video'}`, to: '/automation/videos' })
      // Photos uploaded to Google: one entry per day with the count
      const perDay = new Map<string, { at: Date; n: number }>()
      for (const ph of photos.data ?? []) {
        const at = new Date(ph.gbp_uploaded_at)
        const k = dayKey(at)
        perDay.set(k, { at, n: (perDay.get(k)?.n ?? 0) + 1 })
      }
      for (const [k, x] of perDay) out.push({ id: `i${k}`, kind: 'image', at: x.at, done: true, title: `${x.n} photo${x.n === 1 ? '' : 's'} uploaded to Google`, to: '/automation/images' })
      for (const r of replies.data ?? []) out.push({ id: `r${r.id}`, kind: 'reply', at: new Date(r.reply_at), done: true, title: `Replied to ${r.author} (${r.rating}★)`, to: '/reviews' })
      for (const f of faqs.data ?? []) out.push({ id: `f${f.id}`, kind: 'faq', at: new Date(f.created_at), done: true, title: `FAQ added · ${f.question}`, to: '/automation/website' })
      out.sort((x, y) => x.at.getTime() - y.at.getTime())
      setItems(out)
      setLastQueued(null)
      // The last post already written for the future (where the plan continues from)
      db()
        .from('business_posts')
        .select('scheduled_for')
        .eq('business_id', activeBusinessId)
        .in('status', ['draft', 'scheduled'])
        .order('scheduled_for', { ascending: false })
        .limit(1)
        .maybeSingle()
        .then(({ data }) => !off && setLastQueued(data?.scheduled_for ? new Date(data.scheduled_for) : new Date(0)))
    })
    return () => {
      off = true
    }
  }, [activeBusinessId, from, to])

  const [lastQueued, setLastQueued] = useState<Date | null>(null)

  // What the calendar shows: off → only up to today; on → plus the plan ahead (same slots as the posts cron)
  const shown = useMemo(() => {
    if (!items || !auto) return items
    const endToday = addDays(startOfDay(new Date()), 1)
    const planned: Item[] = []
    // Image uploads ahead: only while automatic uploads are on and photos are waiting
    if (auto.images && imgQueue?.waiting) {
      const gapI = Math.round(7 / auto.imagesPerWeek)
      const today = startOfDay(new Date())
      let t = imgQueue.last ? startOfDay(addDays(imgQueue.last, gapI)) : today
      if (t < today) t = today
      for (let n = 0; n < imgQueue.waiting && t < to; n++, t = addDays(t, gapI)) {
        if (t >= from) planned.push({ id: `iplan${t.getTime()}`, kind: 'image', at: new Date(t.getFullYear(), t.getMonth(), t.getDate(), 12), done: false, planned: true, title: 'Planned photo upload to Google (next waiting photo)', to: '/automation/image-seo' })
      }
    }
    if (!auto.on) return [...items.filter((it) => it.at < endToday), ...planned].sort((x, y) => x.at.getTime() - y.at.getTime())
    const gap = Math.round(7 / auto.perWeek)
    const base = lastQueued && lastQueued > new Date() ? lastQueued : new Date()
    // Same as the posts cron: the day after the last written post (or tomorrow), 11 AM, then every `gap` days
    let t = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1, 11)
    for (let i = 0; i < 400 && t < to; i++, t = addDays(t, gap)) {
      if (t < from) continue
      planned.push({ id: `plan${t.getTime()}`, kind: 'post', at: new Date(t), done: false, planned: true, title: 'Planned post — written about 2 weeks ahead, then published at 11 AM', to: '/automation/posting' })
    }
    return [...items, ...planned].sort((x, y) => x.at.getTime() - y.at.getTime())
  }, [items, auto, lastQueued, imgQueue, from, to])

  const byDay = useMemo(() => {
    const m = new Map<string, Item[]>()
    for (const it of shown ?? []) {
      if (hidden.has(it.kind)) continue
      const k = dayKey(it.at)
      m.set(k, [...(m.get(k) ?? []), it])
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

  return (
    <div className="rounded-xl border border-black/[0.04] bg-white p-5 shadow-[0_1px_3px_rgba(16,24,40,0.05)] sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-lg font-semibold text-ink">Calendar</p>
          <p className="mt-0.5 text-sm text-muted">Everything done for this business, and what is planned, in one place.</p>
          {auto && (
            <p className={cn('mt-2 mr-2 inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium', auto.images ? 'bg-emerald-50 text-emerald-800' : 'bg-[#ececf2] text-ink/80')}>
              {auto.images
                ? `Automatic image uploads are on — ${auto.imagesPerWeek} a week${imgQueue ? `, ${imgQueue.waiting} photo${imgQueue.waiting === 1 ? '' : 's'} waiting` : ''}.`
                : 'Automatic image uploads are off — uploads shown only up to today.'}
              <Link to="/automation/image-seo" className="font-semibold text-brand-700 hover:underline">
                {auto.images ? 'Change' : 'Turn on'}
              </Link>
            </p>
          )}
          {auto && (
            <p className={cn('mt-2 inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium', auto.on ? 'bg-emerald-50 text-emerald-800' : 'bg-[#ececf2] text-ink/80')}>
              {auto.on ? `Automatic posting is on — ${auto.perWeek} post${auto.perWeek === 1 ? '' : 's'} a week planned ahead.` : 'Automatic posting is off — posts shown only up to today.'}
              <Link to="/automation/posting" className="font-semibold text-brand-700 hover:underline">
                {auto.on ? 'Change' : 'Turn on'}
              </Link>
            </p>
          )}
        </div>
        <div className="flex rounded-lg bg-canvas p-0.5 text-sm">
          {(['month', 'week'] as const).map((v) => (
            <button key={v} type="button" onClick={() => setView(v)} className={cn('rounded-md px-3 py-1.5 capitalize', view === v ? 'bg-brand-50 font-medium text-brand-800' : 'text-muted hover:text-ink')}>
              {v}
            </button>
          ))}
        </div>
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
        {!items && <Loader2 className="size-4 animate-spin text-brand-700" />}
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
              className={cn('flex items-center gap-1.5 rounded-full border border-line px-3 py-1 text-sm', off ? 'text-muted line-through opacity-60' : 'text-ink')}
            >
              <span className={cn('size-2 rounded-full', KINDS[k].dot)} /> {KINDS[k].label}
            </button>
          )
        })}
        <span className="ml-auto flex items-center gap-3 text-xs text-muted">
          <span className="flex items-center gap-1">
            <span className="h-3 w-5 rounded border border-blue-200 bg-blue-100" /> Done
          </span>
          <span className="flex items-center gap-1">
            <span className="h-3 w-5 rounded border border-dashed border-blue-500" /> Scheduled
          </span>
          {(auto?.on || auto?.images) && (
            <span className="flex items-center gap-1">
              <span className="h-3 w-5 rounded border border-dotted border-blue-400 bg-blue-50/50" /> Planned
            </span>
          )}
        </span>
      </div>

      <div className="mt-4 overflow-x-auto">
        <div className="min-w-[720px] overflow-hidden rounded-xl border border-line">
          <div className="grid grid-cols-7 bg-canvas text-center text-xs font-semibold tracking-wide text-muted">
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
                  <p className={cn('px-1 text-xs font-semibold', outside ? 'text-muted/60' : isToday ? 'text-brand-800' : 'text-ink')}>{d.getDate()}</p>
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
                            it.done ? k.chip : it.planned ? cn('border-dotted bg-white/60 opacity-80', k.dashed) : cn('border-dashed bg-white', k.dashed),
                          )}
                        >
                          <Icon className="size-3 shrink-0" />
                          <span className="min-w-0 flex-1 truncate">{view === 'week' ? it.title : k.short}</span>
                          {it.done && <Check className="size-3 shrink-0 opacity-60" />}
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
      {shown && !shown.length && <p className="mt-3 text-sm text-muted">Nothing done or scheduled in this {view} yet.</p>}
    </div>
  )
}
