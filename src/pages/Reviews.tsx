// src/pages/Reviews.tsx
import { useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { GoogleG } from '../components/ui/BrandIcons'
import { CheckCheck, ChevronLeft, ChevronRight, Globe, Link2, Loader2, MessageSquare, MessageSquareText, Pencil, RefreshCw, Search, Send, Sparkles, Star, Trash2 } from 'lucide-react'
import { Avatar, Badge, Button, Card, EmptyState, Input, Label, Segmented, Stars, Textarea, Toggle } from '../components/ui/primitives'
import { FeedbackList } from '../components/FeedbackList'
import { useStore } from '../store/AppStore'
import { useToast } from '../components/ui/Toast'
import { Modal } from '../components/ui/Modal'
import { BusinessOverview } from '../components/BusinessOverview'
import { brand } from '../config/brand'
import { cn, timeAgo } from '../lib/utils'
import type { Review } from '../types'
import { activeStyles, DEFAULT_LOGIC, useLogic } from '../lib/logic'

type ReplyFilter = 'all' | 'needs' | 'replied'
type Sort = 'newest' | 'oldest' | 'highest' | 'lowest'
const PAGE_SIZE = 10

/** The 10 review & reply styles (Rules), with "Any style" = take turns. */
function StylePicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { activeBusinessId } = useStore()
  const { logic } = useLogic(activeBusinessId)
  const list = activeStyles(logic?.merged ?? DEFAULT_LOGIC)
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Reply style" className="h-8 rounded-lg border border-line bg-white px-2 text-sm text-ink">
      <option value="">Any style (takes turns)</option>
      {list.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </select>
  )
}

function ReviewCard({ review, selected, onSelect, onEdit }: { review: Review; selected?: boolean; onSelect?: (on: boolean) => void; onEdit?: (text: string) => void }) {
  const { setReviewReply, draftReply, postReviewReply, deleteReviewReply } = useStore()
  const [style, setStyle] = useState('')
  const [sending, setSending] = useState(false)
  const toast = useToast()
  const [editing, setEditing] = useState(false)
  const [drafting, setDrafting] = useState(false)
  const [text, setText] = useState(review.reply?.text ?? '')
  const reply = review.reply

  const post = async (t: string) => {
    if (!t.trim()) return
    setSending(true)
    try {
      const where = await postReviewReply(review, t.trim())
      setEditing(false)
      toast(where === 'google' ? 'Reply posted to Google' : 'Reply saved. Connect Google Business Profile in Integrations to post it on Google')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not post the reply', 'error')
    } finally {
      setSending(false)
    }
  }

  const startDraft = async () => {
    setDrafting(true)
    try {
      const t = await draftReply(review, style || undefined)
      setReviewReply(review.id, { text: t, source: 'draft', at: new Date().toISOString() })
      setText(t)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not draft a reply', 'error')
    } finally {
      setDrafting(false)
    }
  }

  return (
    <Card className="p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <Avatar name={review.author} color={review.avatarColor} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[16px] font-semibold">{review.author}</p>
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <Stars rating={review.rating} size={15} />
            <span className="text-sm text-muted">{timeAgo(review.createdAt)}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <a
            href={review.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 text-sm hover:bg-canvas"
          >
            <Link2 className="size-4" /> <span className="hidden sm:inline">Link</span>
          </a>
        </div>
      </div>

      {review.text && <p className="mt-4 text-[16px] leading-relaxed text-ink/90">{review.text}</p>}

      {/* Reply states */}
      {!reply && !editing && (
        <div className="mt-4 flex flex-wrap gap-2">
          <StylePicker value={style} onChange={setStyle} />
          <Button variant="soft" size="sm" icon={Sparkles} onClick={startDraft} disabled={drafting}>{drafting ? 'Drafting…' : 'Draft with AI'}</Button>
          <Button variant="outline" size="sm" icon={MessageSquare} onClick={() => { setText(''); setEditing(true) }}>Write reply</Button>
        </div>
      )}

      {(editing || reply?.source === 'draft') && (
        <div className={cn('mt-4 rounded-xl border p-4', reply?.source === 'draft' && !editing ? 'border-brand-200 bg-brand-50/50' : 'border-line')}>
          {reply?.source === 'draft' && !editing && (
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-brand-800">
                <Sparkles className="size-3.5" /> AI draft · waiting for your approval
              </p>
              {onSelect && (
                <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-ink">
                  <input type="checkbox" checked={!!selected} onChange={(e) => onSelect(e.target.checked)} className="size-4 accent-brand-700" />
                  Select
                </label>
              )}
            </div>
          )}
          <Textarea
            rows={3}
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              onEdit?.(e.target.value)
            }}
            placeholder="Write a reply…"
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" icon={Send} disabled={!text.trim() || sending} onClick={() => post(text)}>
              {reply?.source === 'draft' ? 'Approve & Post' : 'Post Reply'}
            </Button>
            {reply?.source === 'draft' && (
              <>
                <StylePicker value={style} onChange={setStyle} />
                <Button variant="outline" size="sm" icon={RefreshCw} onClick={startDraft} disabled={drafting}>{drafting ? 'Drafting…' : 'Regenerate'}</Button>
              </>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                if (reply?.source === 'draft') setReviewReply(review.id, undefined)
                setEditing(false)
                setText(reply?.source === 'app' ? reply.text : '')
              }}
            >
              {reply?.source === 'draft' ? 'Discard' : 'Cancel'}
            </Button>
          </div>
        </div>
      )}

      {reply && reply.source !== 'draft' && !editing && (
        <>
          <div className="mt-4 rounded-lg border border-line bg-canvas/70 p-4">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
              <span className="font-semibold text-ink">Live on Google</span>
              <span className="inline-flex items-center gap-1">
                <Globe className="size-3.5" /> {reply.source === 'google' ? 'Not sent from here' : `Sent from ${brand.appName}`}
              </span>
              <span>· {timeAgo(reply.at)}</span>
            </p>
            <p className="mt-2 text-[15px] leading-relaxed text-ink/90">{reply.text}</p>
          </div>
          {reply.source === 'google' ? (
            <p className="mt-3 text-xs text-muted">Because this reply wasn't sent from here, it can only be changed in Google.</p>
          ) : (
            <div className="mt-3 flex gap-2">
              <Button variant="ghost" size="sm" icon={Pencil} onClick={() => { setText(reply.text); setEditing(true) }}>Edit</Button>
              <Button
                variant="ghost"
                size="sm"
                icon={Trash2}
                onClick={async () => {
                  try {
                    await deleteReviewReply(review)
                    toast('Reply removed')
                  } catch (e) {
                    toast(e instanceof Error ? e.message : 'Could not remove the reply', 'error')
                  }
                }}
              >
                Delete
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  )
}

export default function Reviews() {
  const { state, updateSettings, importFromGoogle, google, syncGoogleReviews } = useStore()
  const toast = useToast()
  const [syncing, setSyncing] = useState(false)
  const biz = state.settings.business
  const gbpReady = !!google?.connected && !google.needsLocation
  const syncGoogle = async () => {
    setSyncing(true)
    try {
      // Connected Business Profile → every review; otherwise the Places API's latest 5
      const r = gbpReady ? await syncGoogleReviews() : await importFromGoogle(biz.placeId)
      toast(r.added ? `${r.added} new review${r.added > 1 ? 's' : ''} from Google` : 'Up to date with Google')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Google sync failed', 'error')
    } finally {
      setSyncing(false)
    }
  }
  const [params, setParams] = useSearchParams()
  // Bulk approve: drafts ticked on the cards; text edited on a card (not posted yet) is used instead of the saved draft
  const { postReviewReply } = useStore()
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const edits = useRef(new Map<string, string>())
  const [confirmAll, setConfirmAll] = useState<null | 'selected' | 'all'>(null)
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null)
  const drafts = state.reviews.filter((r) => r.reply?.source === 'draft' && r.reply.text.trim())
  const pickedDrafts = drafts.filter((r) => picked.has(r.id))
  const approve = async (list: Review[]) => {
    setConfirmAll(null)
    setBulk({ done: 0, total: list.length })
    let ok = 0
    let saved = 0
    const failed: string[] = []
    // One at a time, so Google isn't flooded and a failure doesn't stop the rest
    for (const r of list) {
      try {
        const where = await postReviewReply(r, (edits.current.get(r.id) ?? r.reply!.text).trim())
        if (where === 'google') ok++
        else saved++
        edits.current.delete(r.id)
      } catch (e) {
        failed.push(`${r.author}: ${e instanceof Error ? e.message : 'failed'}`)
      }
      setBulk((b) => (b ? { ...b, done: b.done + 1 } : b))
    }
    setBulk(null)
    setPicked(new Set())
    if (failed.length) toast(`${ok + saved} posted, ${failed.length} failed. ${failed[0]}`, 'error')
    else if (saved && !ok) toast(`${saved} replies saved. Connect Google Business Profile in Integrations to post them on Google`)
    else toast(`${ok + saved} repl${ok + saved === 1 ? 'y' : 'ies'} posted to Google`)
  }
  const [query, setQuery] = useState('')
  const [replyFilter, setReplyFilter] = useState<ReplyFilter>('all')
  const [rating, setRating] = useState<number | null>(null)
  const [nickname, setNickname] = useState(state.settings.ai.nickname)
  const view = params.get('view') === 'feedback' ? 'feedback' : 'google'
  const { feedback } = useStore()
  const attention = feedback.filter((f) => f.rating <= 2).length
  const page = Math.max(0, Number(params.get('page') ?? 0))
  const sort = (params.get('sort') as Sort) || 'newest'

  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(params)
    next.set(k, v)
    if (k !== 'page') next.set('page', '0')
    setParams(next, { replace: true })
  }

  const isReplied = (r: Review) => !!r.reply && r.reply.source !== 'draft'
  const counts = {
    needs: state.reviews.filter((r) => !isReplied(r)).length,
    replied: state.reviews.filter(isReplied).length,
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = state.reviews.filter((r) => {
      if (q && !(r.author.toLowerCase().includes(q) || r.text.toLowerCase().includes(q))) return false
      if (replyFilter === 'needs' && isReplied(r)) return false
      if (replyFilter === 'replied' && !isReplied(r)) return false
      if (rating && r.rating !== rating) return false
      return true
    })
    const by: Record<Sort, (a: Review, b: Review) => number> = {
      newest: (a, b) => +new Date(b.createdAt) - +new Date(a.createdAt),
      oldest: (a, b) => +new Date(a.createdAt) - +new Date(b.createdAt),
      highest: (a, b) => b.rating - a.rating,
      lowest: (a, b) => a.rating - b.rating,
    }
    return list.sort(by[sort] ?? by.newest)
  }, [state.reviews, query, replyFilter, rating, sort])

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const current = Math.min(page, pages - 1)
  const visible = filtered.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE)

  return (
    <div className="w-full">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-semibold tracking-tight">Reviews</h1>
          <p className="mt-1 text-[16px] text-muted">What Google actually shows, and where every reply stands.</p>
        </div>
        {view === 'google' && (biz.placeId || gbpReady) && (
          <div className="flex items-center gap-3">
            {biz.googleSyncedAt && <span className="text-xs text-muted">Synced {timeAgo(biz.googleSyncedAt)}</span>}
            <Button variant="outline" icon={RefreshCw} disabled={syncing} onClick={syncGoogle}>
              {syncing ? 'Syncing…' : 'Sync from Google'}
            </Button>
          </div>
        )}
      </div>
      {/* Business, last 30 days performance, review requests this month, Review History (moved from the Dashboard) */}
      <div className="mt-5">
        <BusinessOverview />
      </div>
      <Segmented
        className="mt-6"
        value={view}
        onChange={(v) => setParams(v === 'feedback' ? { view: 'feedback' } : {}, { replace: true })}
        options={[
          { value: 'google', label: 'Positive Reviews', icon: Star },
          { value: 'feedback', label: attention ? `Negative Reviews (${attention})` : 'Negative Reviews', icon: MessageSquareText },
        ]}
      />

      {view === 'feedback' ? (
        <FeedbackList />
      ) : (
      <>
      {!gbpReady && (
        <div className="mt-5 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-white p-4">
          <GoogleG className="size-6" />
          <p className="flex-1 text-[15px] text-ink/85">Connect your Google Business Profile to get all your reviews and post replies straight to Google.</p>
          <Link to="/integrations" className="text-sm font-medium text-brand-800 hover:underline">
            Connect in Integrations →
          </Link>
        </div>
      )}

      {/* AI settings */}
      <Card className="mt-6 p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-50">
            <Sparkles className="size-5 text-brand-800" />
          </span>
          <div>
            <p className="text-[17px] font-semibold">AI Response Settings</p>
            <p className="text-[15px] text-muted">Configure how AI responds to your reviews</p>
          </div>
        </div>
        <div className="mt-5 flex items-center justify-between gap-4 border-b border-line pb-5">
          <div>
            <p className="text-[15px] font-medium">Automatic replies (all ratings)</p>
            <p className="text-xs text-ink/70">On: every new review (any rating) gets an AI reply posted on Google within 24 hours. Off: nothing is posted automatically — drafts wait for your approval.</p>
          </div>
          <Toggle
            checked={state.settings.ai.autoPostPositive}
            onChange={(v) => {
              updateSettings('ai', { autoPostPositive: v })
              toast(v ? 'Automatic replies on — every new review gets a reply within 24 hours' : 'Automatic replies off — replies wait for your approval')
            }}
            label="Auto-post AI replies"
          />
        </div>
        <div className="mt-5">
          <Label htmlFor="nickname">Business nickname</Label>
          <p className="-mt-1.5 mb-2 text-xs text-muted">The name AI uses when referencing your business in replies</p>
          <Input
            id="nickname"
            placeholder="e.g. Joe's Pizza"
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            onBlur={() => {
              if (nickname !== state.settings.ai.nickname) {
                updateSettings('ai', { nickname: nickname.trim() })
                toast('Business nickname saved')
              }
            }}
          />
        </div>
      </Card>

      {/* Filters */}
      <div className="relative mt-6">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
        <input
          value={query}
          onChange={(e) => { setQuery(e.target.value); setParam('page', '0') }}
          placeholder="Search reviews by text or reviewer name..."
          className="h-10 w-full rounded-lg border border-line bg-white pl-9 pr-3 text-[15px] outline-none focus:border-brand-500 focus:ring-3 focus:ring-brand-100"
        />
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {([
          ['all', 'All', null],
          ['needs', 'Needs reply', counts.needs],
          ['replied', 'Replied', counts.replied],
        ] as Array<[ReplyFilter, string, number | null]>).map(([v, label, n]) => (
          <button
            key={v}
            onClick={() => { setReplyFilter(v); setParam('page', '0') }}
            className={cn(
              'inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-[15px] transition',
              replyFilter === v ? 'bg-brand-50 font-medium text-ink ring-1 ring-brand-100' : 'text-ink/80 hover:bg-white',
            )}
          >
            {label}
            {n !== null && <span className="rounded bg-black/5 px-1.5 text-xs">{n}</span>}
          </button>
        ))}
        <select
          value={sort}
          onChange={(e) => setParam('sort', e.target.value)}
          className="ml-auto h-9 rounded-lg border border-line bg-white px-2 text-sm outline-none"
          aria-label="Sort reviews"
        >
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="highest">Highest rating</option>
          <option value="lowest">Lowest rating</option>
        </select>
      </div>

      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex gap-1 overflow-x-auto rounded-lg bg-[#f1edf9] p-1 scrollbar-none">
          <button
            onClick={() => setRating(null)}
            className={cn('whitespace-nowrap rounded-md px-3 py-1.5 text-[15px]', rating === null ? 'bg-white font-medium shadow-sm' : 'text-ink/80')}
          >
            All ratings
          </button>
          {[5, 4, 3, 2, 1].map((r) => (
            <button
              key={r}
              onClick={() => setRating(r)}
              className={cn('flex items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm', rating === r ? 'bg-white font-medium shadow-sm' : 'text-ink/80')}
            >
              <Star className="size-4 text-star" fill="currentColor" strokeWidth={0} /> {r} Star{r > 1 ? 's' : ''}
            </button>
          ))}
        </div>
        <p className="text-sm text-muted">
          Showing <b className="text-ink">{filtered.length ? current * PAGE_SIZE + 1 : 0}-{current * PAGE_SIZE + visible.length}</b> of <b className="text-ink">{filtered.length}</b>
        </p>
      </div>

      {drafts.length > 0 && (
        <Card className="mt-6 flex flex-wrap items-center gap-3 border-brand-200 bg-brand-50/60 p-4">
          <p className="text-[15px] font-semibold text-ink">
            {drafts.length} AI draft{drafts.length === 1 ? '' : 's'} waiting for approval
            {pickedDrafts.length > 0 && <span className="font-normal text-ink/70"> · {pickedDrafts.length} selected</span>}
          </p>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {bulk ? (
              <p className="flex items-center gap-2 text-sm font-medium text-brand-800">
                <Loader2 className="size-4 animate-spin" /> Posting {bulk.done} of {bulk.total}…
              </p>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const onPage = visible.filter((r) => r.reply?.source === 'draft' && r.reply.text.trim()).map((r) => r.id)
                    const allOn = onPage.length > 0 && onPage.every((id) => picked.has(id))
                    const next = new Set(picked)
                    onPage.forEach((id) => (allOn ? next.delete(id) : next.add(id)))
                    setPicked(next)
                  }}
                >
                  Select all on this page
                </Button>
                <Button size="sm" variant="outline" icon={Send} disabled={!pickedDrafts.length} onClick={() => setConfirmAll('selected')}>
                  Approve & post selected{pickedDrafts.length ? ` (${pickedDrafts.length})` : ''}
                </Button>
                <Button size="sm" icon={CheckCheck} onClick={() => setConfirmAll('all')}>
                  Approve & post all ({drafts.length})
                </Button>
              </>
            )}
          </div>
        </Card>
      )}

      <Modal
        open={!!confirmAll}
        onClose={() => setConfirmAll(null)}
        title={confirmAll === 'all' ? `Post all ${drafts.length} replies?` : `Post ${pickedDrafts.length} selected replies?`}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmAll(null)}>
              Cancel
            </Button>
            <Button icon={Send} onClick={() => approve(confirmAll === 'all' ? drafts : pickedDrafts)}>
              Approve & post
            </Button>
          </>
        }
      >
        <p className="text-[15px] text-ink/80">
          {confirmAll === 'all' ? 'Every AI draft' : 'The selected drafts'} will be posted to Google as your replies, as they are now (including any edits you made on a card). They show publicly on your Google profile. You can still edit or delete each reply afterwards.
        </p>
      </Modal>

      <div className="mt-6 space-y-4">
        {visible.length === 0 ? (
          <Card>
            <EmptyState icon={Star} title="No reviews found" body="Try a different rating, filter or search." />
          </Card>
        ) : (
          visible.map((r) => (
            <ReviewCard
              key={r.id + (r.reply?.at ?? '')}
              review={r}
              selected={picked.has(r.id)}
              onSelect={
                bulk
                  ? undefined
                  : (on) =>
                      setPicked((cur) => {
                        const next = new Set(cur)
                        if (on) next.add(r.id)
                        else next.delete(r.id)
                        return next
                      })
              }
              onEdit={(t) => edits.current.set(r.id, t)}
            />
          ))
        )}
      </div>

      {pages > 1 && (
        <div className="mt-6 flex items-center justify-center gap-2">
          <Button variant="outline" size="sm" icon={ChevronLeft} disabled={current === 0} onClick={() => setParam('page', String(current - 1))}>Prev</Button>
          <Badge tone="gray">Page {current + 1} of {pages}</Badge>
          <Button variant="outline" size="sm" disabled={current >= pages - 1} onClick={() => setParam('page', String(current + 1))}>
            Next <ChevronRight className="size-4" />
          </Button>
        </div>
      )}
      </>
      )}
    </div>
  )
}
