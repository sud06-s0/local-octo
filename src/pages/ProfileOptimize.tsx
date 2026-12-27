// src/pages/ProfileOptimize.tsx
// Profile optimization (Business → See Optimizations), from the optimize edge function:
//  header with the optimization rating, the Google profile checks that are failing (cards with a link to fix each),
//  then the steps: AI business description with the business's keywords (saved to Google), attributes and social
//  links (saved to Google), reviews that may break Google's rules (to report), and AI replies for unanswered reviews.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { AlertTriangle, ArrowLeft, CheckCircle2, ExternalLink, Loader2, PencilLine, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import { Avatar, Button, Card, Stars, Textarea, Toggle } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { useToast } from '../components/ui/Toast'
import { invokeFn } from '../lib/supabase'
import { AuditArt } from '../components/AuditArt'
import { GreatWork } from '../components/GreatWork'
import { cn } from '../lib/utils'

interface Check {
  key: string
  title: string
  pass: boolean | null
  value: string
  sub: string
  text: string
  link: { label: string; to: string }
}
interface Summary {
  business: { name: string; address: string; rating: number | null; reviewCount: number; logoUrl: string | null; category: string }
  keywords: string[]
  score: number | null
  failing: Check[]
}
// Dashboard rules (optimize → tasks); pending ones not covered by an audit card are shown as audit cards too
interface Task {
  key: string
  title: string
  done: boolean | null
  status: string
  todo: string
  link: string
}
const TASK_COVERED_BY: Record<string, string> = { keywords: 'keywords', post: 'posts', video: 'videos', photo: 'photos', rating: 'rating', replies: 'replies' }
const TASK_LINK: Record<string, string> = {
  review: 'Go to Messaging',
  frequency: 'Go to Messaging',
  images: 'Go to Upload Images',
  gbpVideos: 'Go to Videos',
  socials: 'See social profiles below',
  waiting: 'Go to approvals',
  post: 'Go to Posting',
  video: 'Go to Videos',
  photo: 'Go to Upload Images',
  keywords: 'Go to Messaging',
  rating: 'Go to Messaging',
  replies: 'See replies below',
}
const TASK_VALUE: Record<string, (t: Task) => { value: string; sub: string }> = {
  frequency: (t) => ({ value: t.status.match(/^\d+/)?.[0] ?? '', sub: 'reviews in 30 days' }),
  images: (t) => ({ value: t.status.match(/^\d+/)?.[0] ?? '', sub: 'images on Google' }),
  gbpVideos: (t) => ({ value: t.status.match(/^\d+/)?.[0] ?? '', sub: 'videos on Google' }),
  socials: (t) => ({ value: t.status.replace(/^Not linked:\s*/, ''), sub: '' }),
  review: (t) => ({ value: t.status.match(/(\d+) day/)?.[1] ?? '', sub: 'days since the last review' }),
}

interface ReviewRow {
  id: string
  author: string
  author_photo_url: string | null
  avatar_color: string
  rating: number
  text: string
  review_created_at: string
  reply_text?: string
  reason?: string
}
type Toggles = { id: string; label: string; group: string; value: boolean | null }[]
type Links = { id: string; label: string; value: string }[]
type Cat = { name: string; displayName: string }
type Svc = { label: string; serviceTypeId: string | null; description?: string }
type SvcDesc = { label: string; description: string; suggested: string }

const date = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
// Google's own tool for reporting reviews (pick the business, then the review)
const REPORT_URL = 'https://support.google.com/business/workflow/9945796'

function Ring({ value }: { value: number | null }) {
  const v = Math.max(0, Math.min(100, value ?? 0))
  const len = Math.PI * 80
  return (
    <div className="relative w-40 shrink-0">
      <svg viewBox="0 0 200 115" className="w-full">
        <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="rgba(255,255,255,.25)" strokeWidth="16" strokeLinecap="round" />
        {value != null && <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="#fbbf24" strokeWidth="16" strokeLinecap="round" strokeDasharray={`${(v / 100) * len} ${len}`} />}
      </svg>
      <p className="absolute inset-x-0 bottom-2 text-center text-3xl font-semibold text-amber-300">{value == null ? '—' : `${v}%`}</p>
    </div>
  )
}

function Person({ r }: { r: ReviewRow }) {
  return (
    <div className="w-44 shrink-0">
      <p className="text-xs text-muted">{date(r.review_created_at)}</p>
      <Stars rating={r.rating} size={14} className="mt-1" />
      <div className="mt-2 flex items-center gap-2">
        {r.author_photo_url ? <img src={r.author_photo_url} alt="" className="size-9 rounded-full object-cover" referrerPolicy="no-referrer" /> : <Avatar name={r.author} color={r.avatar_color} size={36} />}
        <span className="text-sm font-semibold text-ink">{r.author}</span>
      </div>
    </div>
  )
}

/** Only these steps are shown (Business page → Onboarding steps); null = the whole page */
const Only = createContext<string[] | null>(null)

function Step({ id, title, subtitle, children, action }: { id: string; title: string; subtitle: string; children: React.ReactNode; action?: React.ReactNode }) {
  const only = useContext(Only)
  if (only && !only.includes(id)) return null
  return (
    <div id={id} className="scroll-mt-24">
      <Card className="p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-lg font-semibold text-ink">{title}</p>
            <p className="mt-0.5 text-sm text-muted">{subtitle}</p>
          </div>
          {action}
        </div>
        <div className="mt-5">{children}</div>
      </Card>
    </div>
  )
}

// Red outlined "Delete" button (services, categories)
function DeleteButton({ onClick, busy, disabled }: { onClick: () => void; busy?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex items-center gap-1.5 rounded-md border border-[#f43f5e] bg-white px-4 py-2 text-sm font-medium text-[#e11d48] hover:bg-rose-50 disabled:opacity-50"
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Delete
    </button>
  )
}

const Spinner = ({ text }: { text: string }) => (
  <p className="flex items-center gap-2 py-6 text-sm text-muted">
    <Loader2 className="size-4 animate-spin text-brand-700" /> {text}
  </p>
)

export default function ProfileOptimize({ only }: { only?: string[] }) {
  const want = (id: string) => !only || only.includes(id)
  const { activeBusinessId, google } = useStore()
  const toast = useToast()
  const bid = activeBusinessId
  const call = useCallback(<T,>(action: string, extra: Record<string, unknown> = {}) => invokeFn<T>('optimize', { businessId: bid, action, ...extra }), [bid])

  const [summary, setSummary] = useState<Summary | null>(null)
  const [taskList, setTaskList] = useState<Task[] | null>(null)
  const [desc, setDesc] = useState<{ connected: boolean; current?: string; suggested?: string; ok?: boolean } | null>(null)
  const [cats, setCats] = useState<{ connected: boolean; current?: Cat[]; recommended?: Cat[] } | null>(null)
  const [catList, setCatList] = useState<Cat[]>([])
  const [catBusy, setCatBusy] = useState(false)
  const [svcs, setSvcs] = useState<{ connected: boolean; current?: Svc[]; suggested?: Svc[]; optimized?: boolean; target?: number } | null>(null)
  const [svcBusy, setSvcBusy] = useState<string>('')
  const [sdesc, setSdesc] = useState<{ connected: boolean; items?: SvcDesc[]; allDone?: boolean } | null>(null)
  const [sdescEdits, setSdescEdits] = useState<Record<string, string>>({})
  const [sdescBusy, setSdescBusy] = useState('')
  // Finished steps show a green banner; "Edit …" opens the step
  const [editing, setEditing] = useState<Record<string, boolean>>({})
  const edit = (k: string) => () => setEditing((e) => ({ ...e, [k]: true }))
  const [descText, setDescText] = useState('')
  const [descBusy, setDescBusy] = useState(false)
  const [attrs, setAttrs] = useState<{ connected: boolean; toggles?: Toggles; links?: Links } | null>(null)
  const [attrEdits, setAttrEdits] = useState<Record<string, boolean | string>>({})
  const [attrBusy, setAttrBusy] = useState<'' | 'toggles' | 'links'>('')
  const [flags, setFlags] = useState<{ reviews: ReviewRow[]; pending: number } | null>(null)
  const [replies, setReplies] = useState<{ reviews: ReviewRow[]; waiting: number } | null>(null)
  // Both review lists show 5 at a time; "Load more" adds 5
  const PAGE = 5
  const [flagShown, setFlagShown] = useState(PAGE)
  const [replyShown, setReplyShown] = useState(PAGE)
  const [moreBusy, setMoreBusy] = useState(false)
  const [replyEdits, setReplyEdits] = useState<Record<string, string>>({})
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set())
  const [errors, setErrors] = useState<Record<string, string>>({})

  const fail = (k: string) => (e: unknown) => setErrors((x) => ({ ...x, [k]: e instanceof Error ? e.message : 'Could not load' }))
  const loadSummary = useCallback(() => call<Summary>('summary').then(setSummary).catch(fail('summary')), [call])

  useEffect(() => {
    if (!bid) return
    setSummary(null)
    setTaskList(null)
    setDesc(null)
    setAttrs(null)
    setCats(null)
    setSvcs(null)
    setSdesc(null)
    setSdescEdits({})
    setEditing({})
    setFlags(null)
    setReplies(null)
    setFlagShown(PAGE)
    setReplyShown(PAGE)
    setErrors({})
    setAttrEdits({})
    setReplyEdits({})
    if (want('checks')) {
      loadSummary()
      call<{ tasks: Task[] }>('tasks').then((r) => setTaskList(r.tasks)).catch(() => setTaskList([]))
    }
    if (want('description')) call<typeof desc>('description')
      .then((d) => {
        setDesc(d)
        setDescText(d?.suggested ?? '')
      })
      .catch(fail('description'))
    if (want('attributes') || want('social')) call<typeof attrs>('attributes').then(setAttrs).catch(fail('attributes'))
    if (want('categories')) call<{ connected: boolean; current?: Cat[]; recommended?: Cat[] }>('categories')
      .then((c) => {
        setCats(c)
        setCatList(c.current ?? [])
      })
      .catch(fail('categories'))
    if (want('services')) call<typeof svcs>('services').then(setSvcs).catch(fail('services'))
    if (want('service-descriptions')) call<typeof sdesc>('service_descriptions').then(setSdesc).catch(fail('sdesc'))
    if (want('flags')) call<typeof flags>('flags').then(setFlags).catch(fail('flags'))
    if (want('replies')) call<typeof replies>('replies').then(setReplies).catch(fail('replies'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bid])

  const refreshDescription = async () => {
    setDescBusy(true)
    try {
      const d = await call<{ connected: boolean; current?: string; suggested?: string }>('description', { refresh: true })
      setDesc(d)
      setDescText(d.suggested ?? '')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not write a description')
    } finally {
      setDescBusy(false)
    }
  }
  const saveDescription = async () => {
    setDescBusy(true)
    try {
      await call('save_description', { text: descText.trim() })
      setDesc((d) => (d ? { ...d, current: descText.trim() } : d))
      toast('Description updated on Google')
      loadSummary()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not update Google')
    } finally {
      setDescBusy(false)
    }
  }

  const saveAttrs = async (kind: 'toggles' | 'links') => {
    const ids = new Set((kind === 'toggles' ? attrs?.toggles : attrs?.links)?.map((a) => a.id))
    const values = Object.fromEntries(Object.entries(attrEdits).filter(([k]) => ids.has(k)))
    if (!Object.keys(values).length) return toast('Nothing changed')
    setAttrBusy(kind)
    try {
      await call('save_attributes', { values })
      setAttrs((a) =>
        a && {
          ...a,
          toggles: a.toggles?.map((t) => (t.id in values ? { ...t, value: values[t.id] as boolean } : t)),
          links: a.links?.map((l) => (l.id in values ? { ...l, value: String(values[l.id] ?? '') } : l)),
        },
      )
      setAttrEdits((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !ids.has(k))))
      toast('Saved to Google')
      call('attributes').then(() => loadSummary())
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save to Google')
    } finally {
      setAttrBusy('')
    }
  }

  const busy = (id: string, on: boolean) => setBusyIds((s) => (on ? new Set(s).add(id) : new Set([...s].filter((x) => x !== id))))
  const drop = (ids: string[]) => setReplies((r) => r && { ...r, reviews: r.reviews.filter((x) => !ids.includes(x.id)) })
  const approve = async (r: ReviewRow) => {
    const text = (replyEdits[r.id] ?? r.reply_text ?? '').trim()
    if (!text) return toast('The reply is empty')
    busy(r.id, true)
    try {
      await invokeFn('google-business', { businessId: bid, action: 'reply', reviewId: r.id, comment: text })
      drop([r.id])
      return true
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not post the reply')
      return false
    } finally {
      busy(r.id, false)
    }
  }
  // Next 5 reportable reviews; when those run out, more reviews are checked first
  const moreFlags = async () => {
    if (!flags) return
    if (flagShown + PAGE > flags.reviews.length && flags.pending > 0) {
      setMoreBusy(true)
      try {
        setFlags(await call<typeof flags>('flags'))
      } catch (e) {
        toast(e instanceof Error ? e.message : 'Could not check more reviews')
      } finally {
        setMoreBusy(false)
      }
    }
    setFlagShown((n) => n + PAGE)
  }

  // Next 5 replies: shown from what's written; when those run out, the next batch is written first
  const moreReplies = async () => {
    if (!replies) return
    if (replyShown + PAGE > replies.reviews.length && replies.waiting > 0) {
      setMoreBusy(true)
      try {
        setReplies(await call<typeof replies>('replies'))
      } catch (e) {
        toast(e instanceof Error ? e.message : 'Could not write more replies')
      } finally {
        setMoreBusy(false)
      }
    }
    setReplyShown((n) => n + PAGE)
  }

  const approveAll = async () => {
    // Only the replies on screen
    const list = (replies?.reviews ?? []).slice(0, replyShown)
    let ok = 0
    for (const r of list) if (await approve(r)) ok++
    toast(`${ok} repl${ok === 1 ? 'y' : 'ies'} posted on Google`)
    loadSummary()
  }
  const ignore = async (ids: string[]) => {
    if (!ids.length) return
    try {
      await call(ids.length === 1 ? 'ignore_reply' : 'ignore_all', ids.length === 1 ? { reviewId: ids[0] } : { reviewIds: ids })
      drop(ids)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not ignore')
    }
  }

  const saveCats = async () => {
    if (!catList.length) return toast('Keep at least one category')
    setCatBusy(true)
    try {
      await call('save_categories', { categories: catList.map((c) => ({ name: c.name })) })
      setCats((c) => c && { ...c, current: catList })
      toast('Categories updated on Google')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not update Google')
    } finally {
      setCatBusy(false)
    }
  }
  // New suggestions (written again from the description and keywords)
  const refreshServices = async () => {
    setSvcBusy('refresh')
    try {
      setSvcs(await call<typeof svcs>('services', { refresh: true }))
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not suggest services')
    } finally {
      setSvcBusy('')
    }
  }
  const changeServices = async (key: string, remove: string[], add: Svc[]) => {
    setSvcBusy(key)
    try {
      await call('save_services', { remove, add })
      setSvcs(await call<typeof svcs>('services'))
      // Added services come with their descriptions: the Service descriptions step shows the new list
      call<typeof sdesc>('service_descriptions').then(setSdesc).catch(() => {})
      toast(remove.length ? 'Service removed on Google' : add.length > 1 ? 'Services added on Google' : 'Service added on Google')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not update Google')
    } finally {
      setSvcBusy('')
    }
  }

  const saveSdesc = async (key: string, labels: string[]) => {
    const items = labels
      .map((label) => {
        const it = sdesc?.items?.find((x) => x.label === label)
        return { label, description: (sdescEdits[label] ?? (it?.description || it?.suggested) ?? '').trim() }
      })
      .filter((x) => x.description)
    if (!items.length) return toast('Write a description first')
    setSdescBusy(key)
    try {
      await call('save_service_descriptions', { items })
      setSdesc(await call<typeof sdesc>('service_descriptions'))
      setSdescEdits((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !labels.includes(k))))
      toast(items.length === 1 ? 'Description saved on Google' : `${items.length} descriptions saved on Google`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not update Google')
    } finally {
      setSdescBusy('')
    }
  }

  // Failing audit checks + pending dashboard tasks they don't already cover (done tasks are not shown)
  const cards: Check[] = useMemo(() => {
    const failing = summary?.failing ?? []
    const have = new Set(failing.map((c) => c.key))
    const extra = (taskList ?? [])
      .filter((t) => t.done === false && !have.has(TASK_COVERED_BY[t.key] ?? `task-${t.key}`))
      .map((t) => {
        const v = TASK_VALUE[t.key]?.(t) ?? { value: '', sub: '' }
        return {
          key: TASK_COVERED_BY[t.key] ?? t.key,
          title: t.title,
          pass: false,
          value: v.value,
          sub: v.sub,
          text: `${t.status}. ${t.todo}`,
          link: { label: TASK_LINK[t.key] ?? 'Do it', to: t.link.replace('/business/optimize', '') || '#' },
        } as Check
      })
    return [...failing, ...extra]
  }, [summary, taskList])

  const groupedToggles = useMemo(() => attrs?.toggles ?? [], [attrs])
  const togglesChanged = groupedToggles.some((t) => t.id in attrEdits)
  const linksChanged = (attrs?.links ?? []).some((l) => l.id in attrEdits)
  const notConnected = <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">Connect Google (Integrations) to see and change this on the Google profile.</p>
  const b = summary?.business

  return (
    <Only.Provider value={only ?? null}>
    <div className={only ? 'space-y-6' : 'mx-auto max-w-6xl space-y-8 pb-16'}>
      {!only && (
      <>
      <Link to="/business" className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-800 hover:underline">
        <ArrowLeft className="size-4" /> Business
      </Link>

      {/* Header */}
      <div className="flex flex-wrap items-center gap-5 rounded-2xl bg-brand-700 p-5 text-white">
        <div className="flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white p-1.5">
          {b?.logoUrl ? <img src={b.logoUrl} alt="" className="max-h-full max-w-full object-contain" /> : <span className="text-3xl font-semibold text-brand-700">{(b?.name ?? '·').slice(0, 1)}</span>}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xl font-semibold">{b?.name || <span className="inline-block h-6 w-56 animate-pulse rounded bg-white/25" />}</p>
          <p className="mt-0.5 text-sm text-white/80">{b?.address}</p>
          {b?.rating != null && (
            <span className="mt-2 inline-flex items-center gap-2 rounded-md bg-blue-700 px-2.5 py-1 text-sm font-semibold">
              <Stars rating={b.rating} size={14} /> {Math.round(b.rating * 10) / 10}/5
              <span className="font-normal text-white/80">({b.reviewCount} reviews)</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-4 border-white/30 sm:border-l sm:pl-6">
          <div>
            <p className="text-lg font-semibold">Optimization rating</p>
            <p className="mt-0.5 max-w-44 text-sm text-white/80">Fully optimize your profile to rank higher</p>
          </div>
          <Ring value={summary?.score ?? null} />
        </div>
      </div>
      </>
      )}

      {/* Failing checks */}
      {want('checks') && (
      <section>
        <p className="text-lg font-semibold text-ink">Google Business Profile Audit</p>
        <p className="mt-0.5 text-sm text-muted">Below are the metrics you are currently failing and what you can do to fix them.</p>
        {errors.summary && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{errors.summary}</p>}
        {!summary && !errors.summary && <Spinner text="Checking the profile…" />}
        {summary && cards.length === 0 && (
          <p className="mt-4 flex items-center gap-2 rounded-xl bg-emerald-50 p-4 text-sm font-medium text-emerald-800">
            <CheckCircle2 className="size-5" /> Nothing is failing right now.
          </p>
        )}
        {!!summary && !!cards.length && (
          <div className="mt-4 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {cards.map((c) => (
              <div key={c.key} className="flex min-h-[22rem] flex-col rounded-md border border-[#f0875f] bg-[#fdf1ec] p-3">
                <div className="flex h-36 items-center justify-center rounded-sm bg-[#1d2133] text-white">
                  <AuditArt k={c.key} value={c.value} sub={c.sub} />
                </div>
                <p className="mt-3 text-[17px] font-semibold text-ink">{c.title}</p>
                <p className="mt-1.5 flex-1 text-[15px] leading-relaxed text-ink/60">{c.text}</p>
                {c.link.to.startsWith('#') ? (
                  <a href={c.link.to} className="mt-4 text-[15px] text-ink/60 hover:text-brand-800 hover:underline">
                    {c.link.label}
                  </a>
                ) : (
                  <Link to={c.link.to} className="mt-4 text-[15px] text-ink/60 hover:text-brand-800 hover:underline">
                    {c.link.label}
                  </Link>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
      )}

      <section className="space-y-6">
        <div className={only && (!google || google.connected) ? 'hidden' : undefined}>
          {!only && (
            <>
              <p className="text-lg font-semibold text-ink">Optimization steps</p>
              <p className="mt-0.5 text-sm text-muted">Review each recommendation, edit it if needed, and save it to Google.</p>
            </>
          )}
          {google && !google.connected && <div className="mt-3">{notConnected}</div>}
        </div>

        {/* Description */}
        <Step
          id="description"
          title="Business description"
          subtitle="A suggested Google description based on the business and its target keywords."
          action={
            desc?.connected && !(desc.ok && desc.current && !editing.description) ? (
              <Button variant="outline" icon={descBusy ? Loader2 : RefreshCw} onClick={refreshDescription} disabled={descBusy}>
                Write again
              </Button>
            ) : undefined
          }
        >
          {errors.description ? (
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{errors.description}</p>
          ) : !desc ? (
            <Spinner text="Writing a description with your keywords…" />
          ) : !desc.connected ? (
            notConnected
          ) : desc.ok && desc.current && !editing.description ? (
            <GreatWork text="your business description is perfect!" edit="Edit Description" onEdit={edit('description')} />
          ) : (
            <div className="grid gap-5 lg:grid-cols-2">
              <div>
                <p className="text-sm font-medium text-muted">On Google now</p>
                <p className="mt-2 whitespace-pre-line rounded-lg bg-canvas p-3 text-sm text-ink/80">{desc.current || 'No description yet.'}</p>
              </div>
              <div>
                <p className="flex items-center gap-1.5 text-sm font-medium text-brand-800">
                  <Sparkles className="size-4" /> Suggested
                </p>
                <Textarea className="mt-2 min-h-48" value={descText} maxLength={750} onChange={(e) => setDescText(e.target.value)} />
                <div className="mt-2 flex items-center justify-between gap-3">
                  <span className={cn('text-xs', descText.length > 750 ? 'text-red-600' : 'text-muted')}>{descText.length}/750</span>
                  <Button icon={descBusy ? Loader2 : CheckCircle2} onClick={saveDescription} disabled={descBusy || !descText.trim()}>
                    Save to Google
                  </Button>
                </div>
                {!!summary?.keywords.length && (
                  <p className="mt-2 text-xs text-muted">
                    Keywords used: {summary.keywords.filter((k) => descText.toLowerCase().includes(k.toLowerCase())).join(', ') || 'none yet'}
                  </p>
                )}
              </div>
            </div>
          )}
        </Step>

        {/* Categories */}
        <Step id="categories" title="Business categories" subtitle="The categories Google uses to decide which searches show the business. The first one is the main category.">
          {errors.categories ? (
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{errors.categories}</p>
          ) : !cats ? (
            <Spinner text="Checking your categories…" />
          ) : !cats.connected ? (
            notConnected
          ) : !!cats?.current?.length && (cats.recommended ?? []).every((r) => cats.current!.some((c) => c.name === r.name)) && !editing.categories ? (
            <GreatWork text="your categories are already optimized!" edit="Edit Categories" onEdit={edit('categories')} />
          ) : (
            <div className="space-y-5">
              <div className="rounded-xl bg-canvas p-4">
                <p className="font-semibold text-ink">Your categories</p>
                <div className="mt-2 divide-y divide-line border-t border-line">
                  {catList.map((c, i) => (
                    <div key={c.name} className="flex items-center justify-between gap-3 py-2.5">
                      <span className="text-sm text-ink/80">
                        {c.displayName}
                        {i === 0 && <span className="ml-2 rounded bg-brand-50 px-1.5 py-0.5 text-xs font-medium text-brand-800">Main</span>}
                      </span>
                      <div className="flex gap-2">
                        {i > 0 && (
                          <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => setCatList([c, ...catList.filter((x) => x.name !== c.name)])}>
                            Make main
                          </button>
                        )}
                        <DeleteButton onClick={() => setCatList(catList.filter((x) => x.name !== c.name))} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              {(cats.recommended ?? []).some((r) => !catList.some((c) => c.name === r.name)) && (
                <div className="rounded-xl bg-[#f1f6ff] p-4">
                  <p className="flex items-center gap-1.5 font-semibold text-ink">
                    <Sparkles className="size-4 text-brand-700" /> Recommended categories to add
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {(cats.recommended ?? [])
                      .filter((r) => !catList.some((c) => c.name === r.name))
                      .map((r) => (
                        <button key={r.name} type="button" onClick={() => setCatList([...catList, r])} className="rounded-lg border border-brand-200 bg-white px-3 py-1.5 text-sm text-brand-800 hover:bg-brand-50">
                          + {r.displayName}
                        </button>
                      ))}
                  </div>
                </div>
              )}
              <div className="flex justify-end">
                <Button icon={catBusy ? Loader2 : CheckCircle2} onClick={saveCats} disabled={catBusy}>
                  Save to Google
                </Button>
              </div>
            </div>
          )}
        </Step>

        {/* Services */}
        <Step id="services" title="Services" subtitle="Please review the suggested services based on your business and target keywords.">
          {errors.services ? (
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{errors.services}</p>
          ) : !svcs ? (
            <Spinner text="Checking your services…" />
          ) : !svcs.connected ? (
            notConnected
          ) : (
            <div className="space-y-5">
              <div className="rounded-xl bg-[#f1f6ff] p-4 sm:p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold text-ink">Recommended services to add</p>
                    <p className="text-sm text-muted">
                      From the description and target keywords, each with its description. {svcs.current?.length ?? 0} of {svcs.target ?? 50} services on Google.
                    </p>
                  </div>
                  <Button size="sm" variant="outline" icon={svcBusy === 'refresh' ? Loader2 : RefreshCw} disabled={!!svcBusy} onClick={refreshServices}>
                    Suggest again
                  </Button>
                </div>
                <div className="mt-4">
                  {/* Services already on Google → green banner; suggestions and the current list open with Edit Services */}
                  {svcs.optimized && !editing.services ? (
                    <GreatWork text="your services are already optimized!" edit="Edit Services" onEdit={edit('services')} />
                  ) : !svcs.suggested?.length ? (
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-sm text-muted">No services to suggest right now.</p>
                      {!editing.services && (
                        <Button variant="outline" onClick={edit('services')}>
                          Edit Services
                        </Button>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="divide-y divide-line rounded-lg border border-line bg-white">
                        {svcs.suggested.map((x) => (
                          <div key={x.label} className="flex items-center justify-between gap-3 px-4 py-2.5">
                            <div className="min-w-0">
                              <p className="text-[15px] font-medium text-ink">{x.label}</p>
                              {x.description && <p className="mt-0.5 text-sm leading-snug text-muted">{x.description}</p>}
                            </div>
                            <Button size="sm" variant="outline" icon={svcBusy === `add:${x.label}` ? Loader2 : undefined} disabled={!!svcBusy} onClick={() => changeServices(`add:${x.label}`, [], [x])}>
                              Add
                            </Button>
                          </div>
                        ))}
                      </div>
                      <div className="mt-3 flex justify-end gap-2">
                        {!editing.services && (
                          <Button variant="outline" onClick={edit('services')}>
                            Edit Services
                          </Button>
                        )}
                        <Button icon={svcBusy === 'all' ? Loader2 : Sparkles} disabled={!!svcBusy} onClick={() => changeServices('all', [], svcs.suggested ?? [])}>
                          Add all {svcs.suggested.length} to Google
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              </div>
              {editing.services && (
                <div className="rounded-xl bg-canvas p-4 sm:p-5">
                  <p className="text-lg font-semibold text-ink">Your current services</p>
                  {!svcs.current?.length ? (
                    <p className="mt-2 text-sm text-muted">No services on Google yet.</p>
                  ) : (
                    <div className="mt-3 divide-y divide-line border-t border-line">
                      {svcs.current.map((x) => (
                        <div key={x.label} className="flex items-center justify-between gap-3 py-3">
                          <span className="text-[15px] text-ink/70">{x.label}</span>
                          <DeleteButton busy={svcBusy === `del:${x.label}`} disabled={!!svcBusy} onClick={() => changeServices(`del:${x.label}`, [x.label], [])} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </Step>

        {/* Service descriptions */}
        <Step id="service-descriptions" title="Service descriptions" subtitle="Below are your services without descriptions, along with a suggestion for each one. Edit any of them before saving.">
          {errors.sdesc ? (
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{errors.sdesc}</p>
          ) : !sdesc ? (
            <Spinner text="Writing descriptions for your services…" />
          ) : !sdesc.connected ? (
            notConnected
          ) : !sdesc.items?.length ? (
            <p className="text-sm text-muted">There are no services on Google yet — add them in Services above.</p>
          ) : (
            <div className="rounded-xl bg-[#f1f6ff] p-4 sm:p-5">
              {sdesc.allDone && !editing.sdesc ? (
                <GreatWork title="All of your services have descriptions!" edit="Edit Service Descriptions" onEdit={edit('sdesc')} />
              ) : (
                <>
                  <div className="space-y-3">
                    {sdesc.items
                      .filter((x) => editing.sdesc || !x.description)
                      .map((x) => {
                        const v = sdescEdits[x.label] ?? (x.description || x.suggested)
                        const changed = x.label in sdescEdits || !x.description
                        return (
                          <div key={x.label} className="rounded-lg border border-line bg-white p-4">
                            <div className="flex items-center justify-between gap-3">
                              <p className="font-semibold text-ink">{x.label}</p>
                              {!x.description && <span className="flex items-center gap-1 text-xs font-medium text-brand-700"><Sparkles className="size-3.5" /> Suggested</span>}
                            </div>
                            <Textarea className="mt-2 min-h-20 text-sm" value={v} maxLength={300} onChange={(e) => setSdescEdits((s) => ({ ...s, [x.label]: e.target.value }))} aria-label={`Description for ${x.label}`} />
                            <div className="mt-2 flex items-center justify-between gap-3">
                              <span className="text-xs text-muted">{v.length}/300</span>
                              <Button size="sm" icon={sdescBusy === x.label ? Loader2 : CheckCircle2} disabled={!!sdescBusy || !v.trim() || !changed} onClick={() => saveSdesc(x.label, [x.label])}>
                                Save to Google
                              </Button>
                            </div>
                          </div>
                        )
                      })}
                  </div>
                  {sdesc.items.filter((x) => !x.description).length > 1 && (
                    <div className="mt-3 flex justify-end">
                      <Button icon={sdescBusy === 'all' ? Loader2 : Sparkles} disabled={!!sdescBusy} onClick={() => saveSdesc('all', sdesc.items!.filter((x) => !x.description).map((x) => x.label))}>
                        Save all to Google
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </Step>

        {/* Attributes */}
        <Step
          id="attributes"
          title="Attributes"
          subtitle="Turn on every attribute that applies. Google shows these on the profile and uses them in search filters."
          action={
            attrs?.connected && groupedToggles.length && (editing.attributes || togglesChanged || !groupedToggles.every((t) => t.value != null)) ? (
              <Button icon={attrBusy === 'toggles' ? Loader2 : Sparkles} onClick={() => saveAttrs('toggles')} disabled={!togglesChanged || !!attrBusy}>
                Save
              </Button>
            ) : undefined
          }
        >
          {errors.attributes ? (
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{errors.attributes}</p>
          ) : !attrs ? (
            <Spinner text="Loading attributes from Google…" />
          ) : !attrs.connected ? (
            notConnected
          ) : !groupedToggles.length ? (
            <p className="text-sm text-muted">Google offers no yes/no attributes for this business category.</p>
          ) : groupedToggles.every((t) => t.value != null) && !togglesChanged && !editing.attributes ? (
            <GreatWork text="your attributes are all answered!" edit="Edit Attributes" onEdit={edit('attributes')} />
          ) : (
            <div className="grid gap-x-6 gap-y-3 rounded-xl bg-canvas p-4 sm:grid-cols-2 lg:grid-cols-3">
              {groupedToggles.map((t) => {
                const v = t.id in attrEdits ? (attrEdits[t.id] as boolean) : !!t.value
                return (
                  <label key={t.id} className="flex items-center gap-3 text-sm text-ink">
                    <Toggle checked={v} onChange={(x) => setAttrEdits((e) => ({ ...e, [t.id]: x }))} label={t.label} />
                    <span>
                      {t.label}
                      {t.group && <span className="block text-xs text-muted">{t.group}</span>}
                    </span>
                  </label>
                )
              })}
            </div>
          )}
        </Step>

        {/* Social profiles and links */}
        <Step
          id="social"
          title="Social profiles"
          subtitle="Share your social profile and booking links with Google to help complete your profile."
          action={
            attrs?.connected && attrs.links?.length && (editing.social || linksChanged || !attrs.links.every((l) => l.value)) ? (
              <Button icon={attrBusy === 'links' ? Loader2 : Sparkles} onClick={() => saveAttrs('links')} disabled={!linksChanged || !!attrBusy}>
                Save
              </Button>
            ) : undefined
          }
        >
          {!attrs ? (
            errors.attributes ? null : <Spinner text="Loading links from Google…" />
          ) : !attrs.connected ? (
            notConnected
          ) : !attrs.links?.length ? (
            <p className="text-sm text-muted">Google offers no link fields for this business category.</p>
          ) : attrs.links.every((l) => l.value) && !linksChanged && !editing.social ? (
            <GreatWork text="your social profiles are all linked!" edit="Edit Social Profiles" onEdit={edit('social')} />
          ) : (
            <div className="space-y-2.5">
              {attrs.links.map((l) => (
                <div key={l.id} className="grid items-center gap-2 sm:grid-cols-[13rem_1fr]">
                  <span className="rounded-lg border border-line px-3 py-2 text-sm font-medium text-ink">{l.label.replace(/\bLinkedin\b/i, 'LinkedIn').replace(/\bYoutube\b/i, 'YouTube')}</span>
                  <input
                    type="url"
                    value={l.id in attrEdits ? String(attrEdits[l.id]) : l.value}
                    onChange={(e) => setAttrEdits((x) => ({ ...x, [l.id]: e.target.value }))}
                    placeholder="https://"
                    className="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm outline-none focus:border-brand-600"
                  />
                </div>
              ))}
            </div>
          )}
        </Step>

        {/* Reviews to report */}
        <Step
          id="flags"
          title="See all reviews that you can flag with Google as being against T&Cs"
          subtitle="These reviews might break Google’s review rules, which means you might be able to get them taken down. Open Google’s review tool, pick the review and choose the reason shown."
          action={
            <a href={REPORT_URL} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-brand-700 px-3 text-sm font-medium text-brand-800 hover:bg-brand-50">
              Report on Google <ExternalLink className="size-3.5" />
            </a>
          }
        >
          {errors.flags ? (
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{errors.flags}</p>
          ) : !flags ? (
            <Spinner text="Checking low-rated reviews against Google’s rules…" />
          ) : !flags.reviews.length ? (
            flags.pending ? (
              <p className="text-sm text-muted">No reviews look reportable. {flags.pending} more will be checked next time you open this page.</p>
            ) : (
              <GreatWork text="no reviews need reporting!" />
            )
          ) : (
            <div className="rounded-xl bg-[#f1f6ff] p-4 sm:p-5">
              <div className="flex justify-end">
                <Sparkles className="size-6 text-brand-600" />
              </div>
              <div className="mt-1 space-y-5">
                {flags.reviews.slice(0, flagShown).map((r) => (
                  <div key={r.id} className="flex flex-col gap-5 rounded-lg bg-[#fdf6c3] p-5 sm:flex-row">
                    <Person r={r} />
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2 font-semibold text-ink">
                        <AlertTriangle className="size-5 text-amber-500" fill="#fcd34d" /> {r.reason}
                      </p>
                      <p className="mt-3 h-24 resize-y overflow-y-auto whitespace-pre-line rounded border border-line bg-white px-2.5 py-2 text-[13px] leading-snug text-ink/90">{r.text}</p>
                    </div>
                  </div>
                ))}
              </div>
              {(flagShown < flags.reviews.length || flags.pending > 0) && (
                <div className="mt-4 flex justify-center">
                  <Button variant="outline" icon={moreBusy ? Loader2 : undefined} disabled={moreBusy} onClick={moreFlags}>
                    {moreBusy ? 'Checking more reviews…' : 'Load more'}
                  </Button>
                </div>
              )}
            </div>
          )}
        </Step>

        {/* Replies */}
        <Step
          id="replies"
          title="Reviews"
          subtitle="It’s important to reply to every review. Below are replies written for your unanswered reviews, using your keywords. Edit any of them before approving."
          action={
            replies?.reviews.length ? (
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => ignore(replies.reviews.slice(0, replyShown).map((r) => r.id))} disabled={busyIds.size > 0}>
                  Ignore All
                </Button>
                <Button icon={Sparkles} onClick={approveAll} disabled={busyIds.size > 0}>
                  Approve All
                </Button>
              </div>
            ) : undefined
          }
        >
          {errors.replies ? (
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{errors.replies}</p>
          ) : !replies ? (
            <Spinner text="Writing replies for unanswered reviews…" />
          ) : !replies.reviews.length ? (
            <GreatWork text="every review has a reply!" />
          ) : (
            <div className="space-y-4">
              {replies.reviews.slice(0, replyShown).map((r) => {
                const on = busyIds.has(r.id)
                return (
                  <div key={r.id} className="rounded-xl border border-line p-4">
                    <div className="flex flex-col gap-4 sm:flex-row">
                      <Person r={r} />
                      <div className="min-w-0 flex-1 space-y-3">
                        <p className="rounded-lg bg-canvas px-3 py-2 text-sm text-ink">{r.text || <span className="text-muted">(rating only, no text)</span>}</p>
                        <div className="border-l-2 border-brand-600 pl-4">
                          <Textarea
                            className="min-h-24 text-sm"
                            value={replyEdits[r.id] ?? r.reply_text ?? ''}
                            onChange={(e) => setReplyEdits((x) => ({ ...x, [r.id]: e.target.value }))}
                            aria-label={`Reply to ${r.author}`}
                          />
                          <p className="mt-1 flex items-center gap-1 text-xs text-muted">
                            <PencilLine className="size-3.5" /> You can edit it before approving
                          </p>
                        </div>
                      </div>
                    </div>
                    <div className="mt-3 flex justify-end gap-2">
                      <Button variant="outline" onClick={() => ignore([r.id])} disabled={on}>
                        Ignore
                      </Button>
                      <Button icon={on ? Loader2 : Sparkles} onClick={() => approve(r).then((ok) => ok && toast('Reply posted on Google'))} disabled={on}>
                        Approve
                      </Button>
                    </div>
                  </div>
                )
              })}
              {(replyShown < replies.reviews.length || replies.waiting > 0) && (
                <div className="flex justify-center pt-1">
                  <Button variant="outline" icon={moreBusy ? Loader2 : undefined} disabled={moreBusy} onClick={moreReplies}>
                    {moreBusy ? 'Writing replies…' : 'Load more'}
                  </Button>
                </div>
              )}
            </div>
          )}
        </Step>
      </section>
    </div>
    </Only.Provider>
  )
}
