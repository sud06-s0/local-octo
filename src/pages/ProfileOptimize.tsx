// src/pages/ProfileOptimize.tsx
// Profile optimization (Business → See Optimizations), from the optimize edge function:
//  header with the optimization rating, the Google profile checks that are failing (cards with a link to fix each),
//  then the steps: AI business description with the business's keywords (saved to Google), attributes and social
//  links (saved to Google), reviews that may break Google's rules (to report), and AI replies for unanswered reviews.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { AlertTriangle, ArrowLeft, CheckCircle2, ExternalLink, Loader2, PencilLine, RefreshCw, Sparkles } from 'lucide-react'
import { Avatar, Button, Card, Stars, Textarea, Toggle } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { useToast } from '../components/ui/Toast'
import { invokeFn } from '../lib/supabase'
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

function Step({ id, title, subtitle, children, action }: { id: string; title: string; subtitle: string; children: React.ReactNode; action?: React.ReactNode }) {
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

const Spinner = ({ text }: { text: string }) => (
  <p className="flex items-center gap-2 py-6 text-sm text-muted">
    <Loader2 className="size-4 animate-spin text-brand-700" /> {text}
  </p>
)

export default function ProfileOptimize() {
  const { activeBusinessId, google } = useStore()
  const toast = useToast()
  const bid = activeBusinessId
  const call = useCallback(<T,>(action: string, extra: Record<string, unknown> = {}) => invokeFn<T>('optimize', { businessId: bid, action, ...extra }), [bid])

  const [summary, setSummary] = useState<Summary | null>(null)
  const [desc, setDesc] = useState<{ connected: boolean; current?: string; suggested?: string } | null>(null)
  const [descText, setDescText] = useState('')
  const [descBusy, setDescBusy] = useState(false)
  const [attrs, setAttrs] = useState<{ connected: boolean; toggles?: Toggles; links?: Links } | null>(null)
  const [attrEdits, setAttrEdits] = useState<Record<string, boolean | string>>({})
  const [attrBusy, setAttrBusy] = useState<'' | 'toggles' | 'links'>('')
  const [flags, setFlags] = useState<{ reviews: ReviewRow[]; pending: number } | null>(null)
  const [replies, setReplies] = useState<{ reviews: ReviewRow[]; waiting: number } | null>(null)
  const [replyEdits, setReplyEdits] = useState<Record<string, string>>({})
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set())
  const [errors, setErrors] = useState<Record<string, string>>({})

  const fail = (k: string) => (e: unknown) => setErrors((x) => ({ ...x, [k]: e instanceof Error ? e.message : 'Could not load' }))
  const loadSummary = useCallback(() => call<Summary>('summary').then(setSummary).catch(fail('summary')), [call])

  useEffect(() => {
    if (!bid) return
    setSummary(null)
    setDesc(null)
    setAttrs(null)
    setFlags(null)
    setReplies(null)
    setErrors({})
    setAttrEdits({})
    setReplyEdits({})
    loadSummary()
    call<typeof desc>('description')
      .then((d) => {
        setDesc(d)
        setDescText(d?.suggested ?? '')
      })
      .catch(fail('description'))
    call<typeof attrs>('attributes').then(setAttrs).catch(fail('attributes'))
    call<typeof flags>('flags').then(setFlags).catch(fail('flags'))
    call<typeof replies>('replies').then(setReplies).catch(fail('replies'))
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
  const approveAll = async () => {
    const list = replies?.reviews ?? []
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

  const groupedToggles = useMemo(() => attrs?.toggles ?? [], [attrs])
  const togglesChanged = groupedToggles.some((t) => t.id in attrEdits)
  const linksChanged = (attrs?.links ?? []).some((l) => l.id in attrEdits)
  const notConnected = <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">Connect Google (Integrations) to see and change this on the Google profile.</p>
  const b = summary?.business

  return (
    <div className="mx-auto max-w-6xl space-y-8 pb-16">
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

      {/* Failing checks */}
      <section>
        <p className="text-lg font-semibold text-ink">Google Business Profile Audit</p>
        <p className="mt-0.5 text-sm text-muted">Below are the metrics you are currently failing and what you can do to fix them.</p>
        {errors.summary && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{errors.summary}</p>}
        {!summary && !errors.summary && <Spinner text="Checking the profile…" />}
        {summary && summary.failing.length === 0 && (
          <p className="mt-4 flex items-center gap-2 rounded-xl bg-emerald-50 p-4 text-sm font-medium text-emerald-800">
            <CheckCircle2 className="size-5" /> Nothing is failing right now.
          </p>
        )}
        {!!summary?.failing.length && (
          <div className="mt-4 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {summary.failing.map((c) => (
              <div key={c.key} className="flex flex-col rounded-xl border border-orange-300 bg-orange-50/60 p-3">
                <div className="flex h-32 flex-col items-center justify-center rounded-lg bg-[#1d2133] text-white">
                  {c.value ? <p className="text-3xl font-semibold text-amber-300">{c.value}</p> : <AlertTriangle className="size-9 text-amber-300" />}
                  {c.sub && <p className="mt-1 text-xs text-white/70">{c.sub}</p>}
                </div>
                <p className="mt-3 font-semibold text-ink">{c.title}</p>
                <p className="mt-1 flex-1 text-sm text-ink/70">{c.text}</p>
                {c.link.to.startsWith('#') ? (
                  <a href={c.link.to} className="mt-4 text-sm font-medium text-brand-800 hover:underline">
                    {c.link.label}
                  </a>
                ) : (
                  <Link to={c.link.to} className="mt-4 text-sm font-medium text-brand-800 hover:underline">
                    {c.link.label}
                  </Link>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-6">
        <div>
          <p className="text-lg font-semibold text-ink">Optimization steps</p>
          <p className="mt-0.5 text-sm text-muted">Review each recommendation, edit it if needed, and save it to Google.</p>
          {!google?.connected && <div className="mt-3">{notConnected}</div>}
        </div>

        {/* Description */}
        <Step
          id="description"
          title="Business description"
          subtitle="A suggested Google description based on the business and its target keywords."
          action={
            desc?.connected ? (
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

        {/* Attributes */}
        <Step
          id="attributes"
          title="Attributes"
          subtitle="Turn on every attribute that applies. Google shows these on the profile and uses them in search filters."
          action={
            attrs?.connected && groupedToggles.length ? (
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
            attrs?.connected && attrs.links?.length ? (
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
          ) : (
            <div className="space-y-2.5">
              {attrs.links.map((l) => (
                <div key={l.id} className="grid items-center gap-2 sm:grid-cols-[13rem_1fr]">
                  <span className="rounded-lg border border-line px-3 py-2 text-sm font-medium text-ink">{l.label}</span>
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
          title="Reviews you can report to Google"
          subtitle="These reviews may break Google’s review rules, so you may be able to get them removed. Open Google’s review tool, pick the review and choose the reason shown."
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
            <p className="text-sm text-muted">No reviews look reportable.{flags.pending ? ` ${flags.pending} more will be checked next time you open this page.` : ''}</p>
          ) : (
            <div className="space-y-3">
              {flags.reviews.map((r) => (
                <div key={r.id} className="flex flex-col gap-4 rounded-xl bg-amber-50 p-4 sm:flex-row">
                  <Person r={r} />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 font-semibold text-ink">
                      <AlertTriangle className="size-4 text-amber-600" /> {r.reason}
                    </p>
                    <p className="mt-2 max-h-40 overflow-y-auto whitespace-pre-line rounded-lg border border-line bg-white p-3 text-sm text-ink/80">{r.text}</p>
                  </div>
                </div>
              ))}
              {!!flags.pending && <p className="text-xs text-muted">{flags.pending} more reviews will be checked next time you open this page.</p>}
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
                <Button variant="outline" onClick={() => ignore(replies.reviews.map((r) => r.id))} disabled={busyIds.size > 0}>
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
            <p className="flex items-center gap-2 text-sm text-emerald-800">
              <CheckCircle2 className="size-4" /> Every review has a reply.
            </p>
          ) : (
            <div className="space-y-4">
              {replies.reviews.map((r) => {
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
              {!!replies.waiting && <p className="text-xs text-muted">{replies.waiting} more replies will be written next time you open this page.</p>}
            </div>
          )}
        </Step>
      </section>
    </div>
  )
}
