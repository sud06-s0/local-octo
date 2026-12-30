// src/pages/ContentMap.tsx
// Business → Content Map (also Activation → Fill Content Map): one card per service, the same card as in the onboarding,
// with every keyword of the service, the page and button, and below it the facts, questions, proof and photos.
// Data: one row per target keyword (5–8), each tied to a Google category, a Google service, a website
// page, target areas and a call to action, with the facts, customer questions and proof that make content specific.
// Everything that can be found is filled in automatically (content-map function): an empty map is drafted on first
// open from the keywords, the Google profile and reviews. Whatever is
// still empty shows as "Missing" — that's what to ask the client (facts, answers). Edited here (tables
// content_map_rows / content_map_items, members' RLS). Sync with website = every card's page on the website gets exactly
// what the card has (hosting: map-page, then pages-sync). Confirm map = the sign-off (confirmed_at on every row).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { ArrowLeft, Check, CheckCircle2, ImageIcon, ListChecks, Loader2, Map as MapIcon, MessageCircleQuestion, Pencil, Plus, Quote, Save, Search, Sparkles, Trash2, Upload, UploadCloud, X } from 'lucide-react'
import { Button, Card, Stars } from '../components/ui/primitives'
import { useToast } from '../components/ui/Toast'
import { Modal } from '../components/ui/Modal'
import { toJpegWithSize } from '../lib/image'
import { uploadFile } from '../lib/storage'
import { useStore } from '../store/AppStore'
import { db, invokeFn } from '../lib/supabase'
import { askAi } from '../lib/ai'
import { FILL_NEEDED, fillOf } from '../lib/contentFill'
import { cn } from '../lib/utils'
import { deletedAreas, dropAreas, hasArea, keywordsDecide, mapCards, syncKeywords, unique, withArea, type MapCardData } from '../lib/contentMap'
import { FoldCard, MapCard, NoKeyword } from '../components/content/MapCard'
import { useAuth } from '../store/AuthProvider'
import { Section } from '../components/onboarding/ui'
import { catOn, norm, type OnbData } from '../../supabase/functions/_shared/onboardingRules'

type Kind = 'fact' | 'question' | 'proof'
type Source = 'manual' | 'onboarding' | 'review' | 'call' | 'whatsapp' | 'profile' | 'ai' | 'photo'
export interface LibPhoto {
  id: string
  url: string
  seo_description: string | null
  notes: { caption?: string } | null
}
interface Row {
  id: string
  keyword: string
  /** Every keyword of this service; missing until the SQL 20261227000001 was run */
  keywords?: string[]
  category: string
  gbp_service: string
  page_url: string
  target_areas: string[]
  priority: 'high' | 'normal'
  cta_label: string
  cta_url: string
  position: number
  confirmed_at: string | null
}
interface Item {
  id: string
  row_id: string
  kind: Kind
  text: string
  answer: string
  source: Source
  photo_id: string | null
  /** The Google review this proof was taken from */
  review_id?: string | null
  last_used_at: string | null
}
interface Options {
  categories: string[]
  services: string[]
  areas: string[]
  website: string
}

const SOURCE_LABEL: Record<Source, string> = { manual: 'Added', onboarding: 'Onboarding', review: 'Review', call: 'Call note', whatsapp: 'WhatsApp', profile: 'From Google · check', ai: 'Suggested · check', photo: 'Matched photo' }
const SOURCE_CLS: Record<Source, string> = {
  manual: 'bg-slate-100 text-slate-800',
  onboarding: 'bg-slate-100 text-slate-800',
  review: 'bg-emerald-50 text-emerald-900',
  call: 'bg-sky-50 text-sky-900',
  whatsapp: 'bg-emerald-50 text-emerald-900',
  profile: 'bg-amber-50 text-amber-900',
  ai: 'bg-amber-50 text-amber-900',
  photo: 'bg-sky-50 text-sky-900',
}
const ADD_SOURCES: Source[] = ['manual', 'call', 'whatsapp', 'review', 'onboarding']
const ROW_COLS = '*'
const ITEM_COLS = 'id, row_id, kind, text, answer, source, photo_id, last_used_at, review_id'
const field = 'w-full rounded-lg border border-line bg-white px-3 py-2.5 text-[15px] text-ink outline-none placeholder:text-ink/40 focus:border-brand-500 focus:ring-3 focus:ring-brand-100'
const missingField = 'border-amber-400 bg-amber-50/40'

function SourceTag({ s }: { s: Source }) {
  return <span className={cn('shrink-0 rounded-md px-2 py-0.5 text-xs font-medium', SOURCE_CLS[s])}>{SOURCE_LABEL[s]}</span>
}

/** Label above a field; "Missing" on the right when empty. */
function FieldLabel({ label, hint, missing, htmlFor }: { label: string; hint?: string; missing?: boolean; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="mb-1.5 flex items-baseline justify-between gap-2 text-sm font-medium text-ink">
      <span>
        {label}
        {hint && <span className="ml-1 font-normal text-ink/55">{hint}</span>}
      </span>
      {missing && <span className="text-xs font-semibold text-amber-800">Missing</span>}
    </label>
  )
}

/** One list (facts, questions or written proof): items as clean rows, "+ Add" opens a small form. */
function ItemPanel({
  kind,
  items,
  onAdd,
  onSave,
  onDelete,
}: {
  kind: Kind
  items: Item[]
  onAdd: (text: string, source: Source, answer: string) => Promise<boolean>
  onSave: (id: string, patch: Partial<Item>) => Promise<void>
  onDelete: (id: string) => Promise<void>
}) {
  const [adding, setAdding] = useState(false)
  const [text, setText] = useState('')
  const [answer, setAnswer] = useState('')
  const [source, setSource] = useState<Source>(kind === 'proof' ? 'review' : 'manual')
  const [edit, setEdit] = useState<{ id: string; text: string; answer: string } | null>(null)
  const [warn, setWarn] = useState('')
  const noun = kind === 'fact' ? 'fact' : kind === 'question' ? 'question' : 'proof'
  const add = async () => {
    if (!text.trim()) return
    if (kind === 'fact' && /\?\s*$/.test(text.trim())) return setWarn('That looks like a question — add it under Customer questions with its answer.')
    setWarn('')
    if (await onAdd(text.trim(), source, answer.trim())) {
      setText('')
      setAnswer('')
      setAdding(false)
    }
  }

  return (
    <div>
      {!items.length ? (
        <p className="rounded-lg bg-canvas px-4 py-4 text-center text-[15px] text-ink/60">Nothing added yet</p>
      ) : (
        <ul className="divide-y divide-line">
          {items.map((i) =>
            edit?.id === i.id ? (
              <li key={i.id} className="space-y-3 py-3">
                <div>
                  {kind === 'question' && <FieldLabel label="Question" />}
                  <textarea value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} rows={2} maxLength={1000} className={field} />
                </div>
                {kind === 'question' && (
                  <div>
                    <FieldLabel label="Answer" />
                    <textarea autoFocus={!i.answer} value={edit.answer} onChange={(e) => setEdit({ ...edit, answer: e.target.value })} rows={3} maxLength={2000} placeholder="The business’s answer (used for FAQs)" className={field} />
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    icon={Check}
                    disabled={!edit.text.trim()}
                    onClick={async () => {
                      await onSave(i.id, { text: edit.text.trim(), answer: edit.answer.trim() })
                      setEdit(null)
                    }}
                  >
                    Save
                  </Button>
                </div>
              </li>
            ) : (
              <li key={i.id} className="flex items-start gap-3 py-3 first:pt-0">
                <div className="min-w-0 flex-1">
                  {kind === 'question' ? (
                    <>
                      <p className="text-[15px] font-semibold leading-snug text-ink">{i.text}</p>
                      {i.answer ? (
                        <p className="mt-1.5 text-[15px] leading-relaxed text-ink/80">{i.answer}</p>
                      ) : (
                        <button type="button" onClick={() => setEdit({ id: i.id, text: i.text, answer: '' })} className="mt-1.5 inline-flex items-center gap-1.5 rounded-md bg-amber-50 px-2 py-1 text-sm font-medium text-amber-900 ring-1 ring-amber-200 hover:bg-amber-100">
                          <Plus className="size-3.5" /> Add the answer
                        </button>
                      )}
                    </>
                  ) : (
                    <p className={cn('text-[15px] leading-relaxed text-ink', kind === 'proof' && 'italic text-ink/85')}>{i.text}</p>
                  )}
                  {kind === 'fact' && /\?\s*$/.test(i.text) && <p className="mt-1 text-sm font-medium text-red-800">This is a question — delete it here and add it under Customer questions.</p>}
                  <div className="mt-1.5">
                    <SourceTag s={i.source} />
                  </div>
                </div>
                <div className="flex shrink-0 gap-0.5">
                  <button onClick={() => setEdit({ id: i.id, text: i.text, answer: i.answer })} aria-label="Edit" className="rounded-md p-1.5 text-muted hover:bg-canvas hover:text-ink">
                    <Pencil className="size-4" />
                  </button>
                  <button onClick={() => onDelete(i.id)} aria-label="Delete" className="rounded-md p-1.5 text-muted hover:bg-red-50 hover:text-red-700">
                    <Trash2 className="size-4" />
                  </button>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
      {adding && (
        <div className="mt-3 space-y-3 rounded-xl border border-brand-200 bg-brand-50/40 p-4">
          <div>
            <FieldLabel label={kind === 'question' ? 'Question' : kind === 'fact' ? 'Fact' : 'Proof'} />
            <textarea
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={2}
              maxLength={1000}
              placeholder={kind === 'fact' ? 'e.g. Fee ₹2,500 a month · Open 6 AM–10 PM · 4 certified trainers' : kind === 'question' ? 'e.g. Do you have female trainers?' : 'e.g. Priya: "Lost 6 kg in 3 months"'}
              className={field}
            />
          </div>
          {kind === 'question' && (
            <div>
              <FieldLabel label="Answer" hint="(leave empty if you don’t know yet)" />
              <textarea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={3} maxLength={2000} placeholder="e.g. Yes — Coach Anita leads the 7 AM women-only batch." className={field} />
            </div>
          )}
          {warn && <p className="text-sm font-medium text-red-800">{warn}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select value={source} onChange={(e) => setSource(e.target.value as Source)} className="h-9 rounded-lg border border-line bg-white px-2 text-sm text-ink" aria-label="Where it came from">
              {ADD_SOURCES.map((s) => (
                <option key={s} value={s}>
                  From: {SOURCE_LABEL[s]}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => (setAdding(false), setWarn(''))}>
                Cancel
              </Button>
              <Button size="sm" icon={Plus} disabled={!text.trim()} onClick={add}>
                Add
              </Button>
            </div>
          </div>
        </div>
      )}

      {!adding && (
        <button type="button" onClick={() => setAdding(true)} className="mt-3 inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-semibold text-brand-800 hover:bg-brand-50">
          <Plus className="size-4" /> Add {noun}
        </button>
      )}
    </div>
  )
}

function PhotoProof({
  businessId,
  rowId,
  linked,
  library,
  onLinked,
  onUnlinked,
  onLibrary,
}: {
  businessId: string
  rowId: string
  linked: Item[]
  library: LibPhoto[]
  onLinked: (items: Item[]) => void
  onUnlinked: (id: string) => void
  onLibrary: (p: LibPhoto) => void
}) {
  const toast = useToast()
  const [picking, setPicking] = useState(false)
  const [uploading, setUploading] = useState(0)
  const byId = new Map(library.map((p) => [p.id, p]))
  const linkedIds = new Set(linked.map((i) => i.photo_id))
  const label = (p: LibPhoto) => String(p.seo_description || p.notes?.caption || 'Photo').slice(0, 300)
  const link = async (ps: LibPhoto[]) => {
    const fresh = ps.filter((p) => !linkedIds.has(p.id))
    if (!fresh.length) return
    const { data, error } = await db()
      .from('content_map_items')
      .insert(fresh.map((p) => ({ row_id: rowId, business_id: businessId, kind: 'proof', text: label(p), source: 'manual', photo_id: p.id })))
      .select(ITEM_COLS)
    if (error) return toast(error.message.includes('photo_id') ? 'Run the SQL for Content Map photos first (20261215000004)' : error.message, 'error')
    onLinked((data ?? []) as Item[])
  }
  const unlink = async (item: Item) => {
    const { error } = await db().from('content_map_items').delete().eq('id', item.id)
    if (error) return toast(error.message, 'error')
    onUnlinked(item.id)
  }
  const upload = async (files: FileList | null) => {
    const list = [...(files ?? [])].filter((f) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name)).slice(0, 12)
    if (!list.length) return
    setUploading(list.length)
    const added: LibPhoto[] = []
    for (const f of list) {
      try {
        const { blob, width, height } = await toJpegWithSize(f)
        const { path, url } = await uploadFile(businessId, `photos/${crypto.randomUUID()}.jpg`, blob, 'image/jpeg')
        const { data, error } = await db().from('business_photos').insert({ business_id: businessId, path, url, width, height, size_bytes: blob.size, source: 'app' }).select('id, url, seo_description, notes').single()
        if (error) throw new Error(error.message)
        onLibrary(data as LibPhoto)
        added.push(data as LibPhoto)
      } catch (e) {
        toast(e instanceof Error ? e.message : 'Upload failed', 'error')
      } finally {
        setUploading((n) => n - 1)
      }
    }
    await link(added)
  }

  return (
    <div>
      {!linked.length ? (
        <p className="rounded-lg bg-canvas px-4 py-4 text-center text-[15px] text-ink/60">No photos linked yet</p>
      ) : (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {linked.map((i) => {
            const p = i.photo_id ? byId.get(i.photo_id) : undefined
            return (
              <div key={i.id} className="group relative aspect-square overflow-hidden rounded-xl border border-line bg-canvas" title={i.text}>
                {p ? <img src={p.url} alt={i.text} loading="lazy" className="size-full object-cover" /> : <span className="flex size-full items-center justify-center p-1 text-center text-xs text-ink/60">Photo</span>}
                <button onClick={() => unlink(i)} aria-label="Remove photo" className="absolute right-1.5 top-1.5 rounded-full bg-white/95 p-1 text-ink shadow hover:text-red-700">
                  <X className="size-3.5" />
                </button>
              </div>
            )
          })}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-ink/60">Used first for this keyword’s posts, videos, blog and page.</p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" icon={ImageIcon} onClick={() => setPicking(true)} disabled={!library.length}>
            Pick from library
          </Button>
          <label className={cn('inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-3 text-sm font-medium text-ink hover:bg-canvas', uploading > 0 && 'pointer-events-none opacity-60')}>
            {uploading > 0 ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />} {uploading > 0 ? `Uploading ${uploading}…` : 'Upload'}
            <input type="file" accept="image/*,.heic,.heif" multiple hidden onChange={(e) => upload(e.target.files)} />
          </label>
        </div>
      </div>
      <Modal open={picking} onClose={() => setPicking(false)} title="Photos that show this service" size="xl" footer={<Button onClick={() => setPicking(false)}>Done</Button>}>
        <p className="mb-3 text-[15px] text-ink/80">Tap a photo to link it to this keyword; tap again to remove it.</p>
        <div className="grid max-h-[60vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-5">
          {library.map((p) => {
            const on = linkedIds.has(p.id)
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => (on ? unlink(linked.find((i) => i.photo_id === p.id)!) : link([p]))}
                className={cn('relative aspect-square overflow-hidden rounded-lg ring-2', on ? 'ring-brand-600' : 'ring-transparent hover:ring-brand-200')}
                title={label(p)}
              >
                <img src={p.url} alt={label(p)} loading="lazy" className="size-full object-cover" />
                {on && (
                  <span className="absolute right-1 top-1 rounded-full bg-brand-700 p-0.5 text-white">
                    <Check className="size-4" />
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </Modal>
    </div>
  )
}

interface PickReview {
  id: string
  author: string | null
  rating: number
  text: string
  review_created_at: string | null
}
/** The same words as "Find in reviews" writes (content-map function) */
const proofText = (r: PickReview) => {
  const text = r.text.replace(/\s+/g, ' ').trim()
  return `${(r.author ?? '').split(/\s+/)[0] || 'A customer'} (${r.rating}★): "${text.length > 300 ? `${text.slice(0, 297)}…` : text}"`
}
/** Choose from the reviews the business has: tap to use one for this service, tap again to take it off. */
function ReviewPicker({ businessId, rowId, linked, onLinked, onUnlinked }: { businessId: string; rowId: string; linked: Item[]; onLinked: (item: Item) => void; onUnlinked: (id: string) => void }) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<PickReview[] | null>(null)
  const [find, setFind] = useState('')
  const [busy, setBusy] = useState('')
  const show = async () => {
    setOpen(true)
    setFind('')
    setList(null)
    const { data, error } = await db().from('reviews').select('id, author, rating, text, review_created_at').eq('business_id', businessId).gte('rating', 4).neq('text', '').order('review_created_at', { ascending: false }).limit(500)
    if (error) toast(error.message, 'error')
    setList((data ?? []) as PickReview[])
  }
  const itemOf = (r: PickReview) => linked.find((i) => i.review_id === r.id || i.text === proofText(r))
  const tap = async (r: PickReview) => {
    setBusy(r.id)
    const on = itemOf(r)
    if (on) {
      const { error } = await db().from('content_map_items').delete().eq('id', on.id)
      if (error) toast(error.message, 'error')
      else onUnlinked(on.id)
    } else {
      const { data, error } = await db().from('content_map_items').insert({ row_id: rowId, business_id: businessId, kind: 'proof', text: proofText(r), source: 'review', review_id: r.id }).select(ITEM_COLS).single()
      if (error) toast(error.message, 'error')
      else onLinked(data as Item)
    }
    setBusy('')
  }
  const q = find.trim().toLowerCase()
  const shown = (list ?? []).filter((r) => !q || `${r.author ?? ''} ${r.text}`.toLowerCase().includes(q))
  const picked = (list ?? []).filter(itemOf).length
  return (
    <>
      <Button size="sm" variant="outline" icon={Quote} onClick={() => void show()}>
        Pick from reviews
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Reviews about this service" size="xl" footer={<Button onClick={() => setOpen(false)}>Done{picked ? ` (${picked} chosen)` : ''}</Button>}>
        <p className="mb-3 text-[15px] text-ink/80">Tap a review to use it for this service; tap again to remove it. Reviews of 4 and 5 stars with text, newest first.</p>
        <div className="relative mb-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink/50" />
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search a word or a name" aria-label="Search reviews" className={cn(field, 'pl-9')} />
        </div>
        <ul className="max-h-[55vh] space-y-2 overflow-y-auto p-0.5">
          {list === null && <li className="flex justify-center py-10"><Loader2 className="size-6 animate-spin text-brand-700" /></li>}
          {shown.map((r) => {
            const on = !!itemOf(r)
            return (
              <li key={r.id}>
                <button type="button" aria-pressed={on} disabled={!!busy} onClick={() => void tap(r)} className={cn('flex w-full items-start gap-3 rounded-lg border px-4 py-3 text-left', on ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600' : 'border-line bg-white hover:bg-canvas')}>
                  <span className={cn('mt-0.5 flex size-5 shrink-0 items-center justify-center rounded border', on ? 'border-brand-700 bg-brand-700 text-white' : 'border-ink/40 bg-white')}>
                    {busy === r.id ? <Loader2 className="size-3.5 animate-spin" /> : on && <Check className="size-3.5" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 text-[15px] font-semibold text-ink">
                      {r.author || 'A customer'} <Stars rating={r.rating} size={15} />
                      {r.review_created_at && <span className="text-sm font-normal text-ink/70">{new Date(r.review_created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</span>}
                    </span>
                    <span className="mt-1 block text-[15px] leading-relaxed whitespace-pre-line text-ink">{r.text}</span>
                  </span>
                </button>
              </li>
            )
          })}
          {list !== null && !shown.length && <li className="rounded-lg bg-canvas px-4 py-8 text-center text-[15px] text-ink/80">{q ? 'No review with this word' : 'No reviews of 4 or 5 stars with text yet'}</li>}
        </ul>
      </Modal>
    </>
  )
}

const BOX_TONE = {
  sky: { head: 'bg-sky-50 border-sky-200', icon: 'bg-sky-600', ring: 'border-sky-200' },
  violet: { head: 'bg-violet-50 border-violet-200', icon: 'bg-violet-600', ring: 'border-violet-200' },
  emerald: { head: 'bg-emerald-50 border-emerald-200', icon: 'bg-emerald-600', ring: 'border-emerald-200' },
  amber: { head: 'bg-amber-50 border-amber-200', icon: 'bg-amber-500', ring: 'border-amber-200' },
} as const

/** A labelled box: coloured header (icon, title, count, what it's for), then its list. */
function Box({ tone, icon: Icon, title, count, what, warn, action, children }: { tone: keyof typeof BOX_TONE; icon: typeof Quote; title: string; count: number; what: string; warn?: string; action?: React.ReactNode; children: React.ReactNode }) {
  const t = BOX_TONE[tone]
  return (
    <div className={cn('flex min-w-0 flex-col overflow-hidden rounded-xl border bg-white', t.ring)}>
      <div className={cn('flex items-start gap-3 border-b px-4 py-3', t.head)}>
        <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg text-white', t.icon)}>
          <Icon className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-[16px] font-semibold text-ink">
            {title}
            {count ? (
              <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-ink ring-1 ring-line">{count}</span>
            ) : (
              <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-amber-800 ring-1 ring-amber-300">None yet</span>
            )}
            {warn && <span className="text-xs font-semibold text-amber-800">· {warn}</span>}
          </p>
          <p className="text-sm text-ink/70">{what}</p>
        </div>
        {action && <div className="shrink-0 pt-1.5">{action}</div>}
      </div>
      <div className="flex-1 p-4">{children}</div>
    </div>
  )
}

/** One keyword's page and button; with Edit also the keyword, its service and the other keywords. Saved with Save. */
function RowDetails({ row, many, choice, editing, options, onSaved, onRemoved }: { row: Row; many: boolean; choice: string[] | null /* chosen in the onboarding: only these */; editing: boolean; options: Options | null; onSaved: (row: Row) => void; onRemoved: () => void }) {
  const toast = useToast()
  const [v, setV] = useState<Row>(row)
  const [more, setMore] = useState('')
  const [saving, setSaving] = useState(false)
  // Category, priority and areas are saved by the card itself; what is typed here stays
  const text = (r: Row) => ({ keyword: r.keyword, keywords: r.keywords, gbp_service: r.gbp_service, page_url: r.page_url, cta_label: r.cta_label, cta_url: r.cta_url })
  const was = JSON.stringify(text(row))
  useEffect(() => setV(row), [was]) // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(text(v)) !== was
  const set = <K extends keyof Row>(k: K, val: Row[K]) => setV({ ...v, [k]: val })
  const id = `cmap-${row.id}`
  const save = async () => {
    if (!v.keyword.trim()) return toast('Add the keyword', 'error')
    setSaving(true)
    const patch = {
      keyword: v.keyword.trim(),
      ...(v.keywords ? { keywords: v.keywords } : {}),
      gbp_service: v.gbp_service.trim(),
      page_url: v.page_url.trim(),
      cta_label: v.cta_label.trim(),
      cta_url: v.cta_url.trim(),
      updated_at: new Date().toISOString(),
    }
    const { data, error } = await db().from('content_map_rows').update(patch).eq('id', row.id).select(ROW_COLS).single()
    setSaving(false)
    if (error) return toast(error.message, 'error')
    onSaved(data as Row)
    toast('Saved')
  }
  const remove = async () => {
    if (!window.confirm(`Remove "${row.keyword}" and its facts, questions and proof from the map?`)) return
    const { error } = await db().from('content_map_rows').delete().eq('id', row.id)
    if (error) return toast(error.message, 'error')
    onRemoved()
  }
  return (
    <div className={cn((many || editing) && 'rounded-lg border border-line p-4')}>
      {(many || editing) && (
        <div className="mb-3 flex items-center justify-between gap-3">
          <p className="text-[15px] font-semibold text-ink">{row.keyword}</p>
          {editing && (
            <button type="button" onClick={remove} aria-label={`Remove ${row.keyword}`} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium text-red-800 hover:bg-red-50">
              <Trash2 className="size-4" /> Remove
            </button>
          )}
        </div>
      )}
      <datalist id={`${id}-svc`}>{options?.services.map((c) => <option key={c} value={c} />)}</datalist>
      <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
        {editing && (
          <>
            <div>
              <FieldLabel label="Keyword" htmlFor={`${id}-kw`} />
              {choice ? (
                <>
                  <select id={`${id}-kw`} value={v.keyword} onChange={(e) => set('keyword', e.target.value)} className={field}>
                    {unique([v.keyword, ...choice]).map((k) => (
                      <option key={k}>{k}</option>
                    ))}
                  </select>
                  <Link to="/business/steps/onboarding/onb_call" className="mt-1.5 inline-block text-sm font-medium text-brand-800 hover:underline">
                    Choose other keywords in Onboarding
                  </Link>
                </>
              ) : (
                <input id={`${id}-kw`} value={v.keyword} onChange={(e) => set('keyword', e.target.value)} maxLength={120} className={field} />
              )}
            </div>
            <div>
              <FieldLabel label="Google service" missing={!v.gbp_service.trim()} htmlFor={`${id}-s`} />
              <input id={`${id}-s`} list={`${id}-svc`} value={v.gbp_service} onChange={(e) => set('gbp_service', e.target.value)} className={cn(field, !v.gbp_service.trim() && missingField)} placeholder="e.g. Personal training" />
              {v.gbp_service && options && options.services.length > 0 && !options.services.some((x) => x.toLowerCase() === v.gbp_service.trim().toLowerCase()) && (
                <p className="mt-1 text-sm text-amber-900">Not on the Google profile yet. Add it in Business → Onboarding → Services so they match.</p>
              )}
            </div>
            {v.keywords && !choice && (
              <div className="md:col-span-2">
                <FieldLabel label="Other keywords of this service" hint="(every blog about this service uses all of them)" htmlFor={`${id}-more`} />
                <div className="flex min-h-[46px] flex-wrap items-center gap-1.5 rounded-lg border border-line bg-white px-2 py-1.5 focus-within:border-brand-500">
                  {v.keywords
                    .filter((k) => k.toLowerCase() !== v.keyword.trim().toLowerCase())
                    .map((k) => (
                      <span key={k} className="inline-flex items-center gap-1 rounded-md bg-brand-50 py-1 pl-2.5 pr-1 text-sm text-ink">
                        {k}
                        <button type="button" onClick={() => set('keywords', v.keywords!.filter((x) => x !== k))} aria-label={`Remove ${k}`} className="rounded p-0.5 text-muted hover:text-ink">
                          <X className="size-3.5" />
                        </button>
                      </span>
                    ))}
                  <input
                    id={`${id}-more`}
                    value={more}
                    maxLength={120}
                    onChange={(e) => setMore(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ',') && more.trim()) {
                        e.preventDefault()
                        if (!v.keywords!.some((x) => x.toLowerCase() === more.trim().toLowerCase())) set('keywords', [...v.keywords!, more.trim()])
                        setMore('')
                      }
                    }}
                    placeholder="Type a keyword, press Enter"
                    className="min-w-40 flex-1 bg-transparent px-1 py-1 text-[15px] text-ink outline-none placeholder:text-ink/40"
                  />
                </div>
              </div>
            )}
          </>
        )}
        <div>
          <FieldLabel label="Website page" missing={!v.page_url.trim()} htmlFor={`${id}-p`} />
          <input id={`${id}-p`} value={v.page_url} onChange={(e) => set('page_url', e.target.value)} className={cn(field, !v.page_url.trim() && missingField)} placeholder="https://site.com/personal-training" />
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
          <div>
            <FieldLabel label="Button" missing={!v.cta_label.trim()} htmlFor={`${id}-b`} />
            <input id={`${id}-b`} value={v.cta_label} onChange={(e) => set('cta_label', e.target.value)} maxLength={40} className={cn(field, !v.cta_label.trim() && missingField)} placeholder="Book" />
          </div>
          <div>
            <FieldLabel label="Button link" htmlFor={`${id}-bl`} />
            <input id={`${id}-bl`} value={v.cta_url} onChange={(e) => set('cta_url', e.target.value)} className={field} placeholder="https://site.com/page#book" />
          </div>
        </div>
      </div>
      {dirty && (
        <div className="mt-4 flex items-center justify-end gap-3 rounded-lg bg-brand-50/60 px-4 py-2.5">
          <span className="mr-auto text-sm font-medium text-brand-900">You have unsaved changes</span>
          <Button size="sm" variant="ghost" onClick={() => setV(row)}>
            Undo
          </Button>
          <Button size="sm" icon={saving ? Loader2 : Save} disabled={saving} onClick={save}>
            Save
          </Button>
        </div>
      )}
    </div>
  )
}

/** Everything of one service: the card of the onboarding, the page and button, then facts, questions, proof and photos. */
function ServiceCard({
  businessId,
  card,
  items,
  areas,
  categories,
  options,
  filling,
  onFill,
  library,
  onLibrary,
  setRows,
  setItems,
  reload,
  strict,
}: {
  businessId: string
  card: MapCardData<Row>
  items: Item[]
  areas: string[]
  categories: string[]
  options: Options | null
  filling: boolean
  onFill: (rows: Row[]) => void
  library: LibPhoto[]
  onLibrary: (p: LibPhoto) => void
  setRows: (change: (rows: Row[]) => Row[]) => void
  setItems: (change: (items: Item[]) => Item[]) => void
  reload: () => Promise<unknown>
  strict: boolean // the keywords are chosen in the onboarding
}) {
  const toast = useToast()
  const [editing, setEditing] = useState(false)
  const [area, setArea] = useState('')
  const [finding, setFinding] = useState(false)
  const { rows, name } = card
  const main = rows[0] // new facts, questions and proof of the service are kept with its first keyword

  const patch = async (change: (r: Row) => Partial<Row>) => {
    const next = new Map(rows.map((r) => [r.id, change(r)]))
    const old = new Map(rows.map((r) => [r.id, r]))
    setRows((cur) => cur.map((r) => (next.has(r.id) ? { ...r, ...next.get(r.id) } : r)))
    const done = await Promise.all([...next].map(([id, x]) => db().from('content_map_rows').update({ ...x, updated_at: new Date().toISOString() }).eq('id', id)))
    const bad = done.find((x) => x.error)
    if (bad?.error) {
      setRows((cur) => cur.map((r) => old.get(r.id) ?? r))
      toast(bad.error.message, 'error')
    }
  }
  const addItem = (kind: Kind) => async (text: string, source: Source, answer: string) => {
    const { data, error } = await db().from('content_map_items').insert({ row_id: main.id, business_id: businessId, kind, text, answer, source }).select(ITEM_COLS).single()
    if (error) {
      toast(error.message, 'error')
      return false
    }
    setItems((cur) => [...cur, data as Item])
    return true
  }
  const saveItem = async (id: string, x: Partial<Item>) => {
    const { error } = await db().from('content_map_items').update({ text: x.text, answer: x.answer ?? '' }).eq('id', id)
    if (error) return toast(error.message, 'error')
    setItems((cur) => cur.map((i) => (i.id === id ? { ...i, ...x } : i)))
  }
  const deleteItem = async (id: string) => {
    const { error } = await db().from('content_map_items').delete().eq('id', id)
    if (error) return toast(error.message, 'error')
    setItems((cur) => cur.filter((i) => i.id !== id))
  }
  const findProof = async () => {
    setFinding(true)
    try {
      let added = 0
      for (const r of rows) added += (await invokeFn<{ added: number }>('content-map', { action: 'proof', businessId, rowId: r.id })).added
      toast(added ? `Added ${added} review${added === 1 ? '' : 's'} as proof` : 'No new reviews mention this service')
      await reload()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not search reviews', 'error')
    } finally {
      setFinding(false)
    }
  }
  const of = (k: Kind) => items.filter((i) => i.kind === k && (k !== 'proof' || !i.photo_id))
  const facts = of('fact')
  const questions = of('question')
  const proof = of('proof')
  const photoItems = items.filter((i) => i.kind === 'proof' && i.photo_id)
  const unanswered = questions.filter((q) => !q.answer).length
  const empty = rows.filter((r) => !r.category || !r.gbp_service || !r.page_url || !r.target_areas.length || !r.cta_label)
  const category = rows.find((r) => r.category)?.category ?? ''
  const ask = [
    rows.some((r) => !r.category) && 'Google category',
    rows.some((r) => !r.gbp_service) && 'Google service',
    rows.some((r) => !r.page_url) && 'Website page',
    rows.every((r) => !r.target_areas.length) && 'Target areas',
    rows.some((r) => !r.cta_label) && 'Button',
    !facts.length && 'Facts: prices, timings, who does the work, equipment, results',
    !questions.length && 'Customer questions: what people ask on calls or WhatsApp',
    unanswered > 0 && `Answers to ${unanswered} customer question${unanswered === 1 ? '' : 's'} (needed for FAQs)`,
    !proof.length && !photoItems.length && 'Proof: a review or photo that shows this service',
    !photoItems.length && proof.length > 0 && 'Photos of this service',
  ].filter(Boolean) as string[]
  const listId = `cmap-area-${main.id}`

  const noKeyword = strict && !card.keywords.length
  const fill = fillOf(items)
  return (
    <FoldCard
      name={name}
      keywords={card.keywords}
      summary={
        <>
          <span className={cn('rounded-full px-3 py-1 text-sm font-semibold ring-1', fill.percent >= FILL_NEEDED ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-red-50 text-red-800 ring-red-200')}>{fill.percent}% filled</span>
          <span>
            <b>{facts.length}</b> fact{facts.length === 1 ? '' : 's'}
          </span>
          <span>
            <b>{questions.length ? `${questions.length - unanswered}/${questions.length}` : 0}</b> question{questions.length === 1 ? '' : 's'} answered
          </span>
          <span>
            <b>{proof.length}</b> review{proof.length === 1 ? '' : 's'} and proof
          </span>
          <span>
            <b>{photoItems.length}</b> photo{photoItems.length === 1 ? '' : 's'}
          </span>
          {ask.length ? (
            <span className="rounded-full bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-900 ring-1 ring-amber-200">{ask.length} to add</span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3 py-1 text-sm font-semibold text-emerald-800 ring-1 ring-emerald-200">
              <CheckCircle2 className="size-4" /> Complete
            </span>
          )}
          {noKeyword && <span className="rounded-full bg-red-50 px-3 py-1 text-sm font-semibold text-red-800 ring-1 ring-red-200">No keyword chosen</span>}
        </>
      }
    >
    <MapCard
      title={name}
      keywords={card.keywords}
      services={card.services}
      category={category}
      categories={[...(category ? [] : ['']), ...unique([category, ...categories])]}
      priority={rows.some((r) => r.priority === 'high') ? 'high' : 'normal'}
      areas={areas}
      picked={areas.filter((a) => rows.some((r) => hasArea(r, a)))}
      locked={false}
      onCategory={(x) => void patch(() => ({ category: x }))}
      onPriority={(priority) => void patch(() => ({ priority }))}
      onArea={(a, on) => void patch((r) => ({ target_areas: withArea(r, a, on) }))}
      right={
        <div className="flex flex-wrap items-center gap-2">
          {(empty.length > 0 || filling) && (
            <Button size="sm" variant="outline" icon={filling ? Loader2 : Sparkles} disabled={filling} onClick={() => onFill(empty)}>
              {filling ? 'Filling from Google…' : 'Fill from Google'}
            </Button>
          )}
          <Button size="sm" variant="outline" icon={editing ? Check : Pencil} aria-pressed={editing} onClick={() => setEditing(!editing)}>
            {editing ? 'Close edit' : 'Edit keywords'}
          </Button>
        </div>
      }
      addArea={
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault()
            const a = area.trim()
            if (a) void patch((r) => ({ target_areas: withArea(r, a, true) }))
            setArea('')
          }}
        >
          <datalist id={listId}>{options?.areas.map((c) => <option key={c} value={c} />)}</datalist>
          <input list={listId} value={area} maxLength={80} onChange={(e) => setArea(e.target.value)} placeholder="Another area, press Enter" aria-label={`Add an area for ${name}`} className={cn(field, 'max-w-72')} />
        </form>
      }
    >
      {noKeyword && (
        <NoKeyword
          was={rows.map((r) => r.keyword)}
          onRemove={async () => {
            const { error } = await db().from('content_map_rows').delete().in('id', rows.map((r) => r.id))
            if (error) return toast(error.message, 'error')
            setRows((cur) => cur.filter((x) => !rows.some((r) => r.id === x.id)))
            setItems((cur) => cur.filter((i) => !rows.some((r) => r.id === i.row_id)))
          }}
        >
          <Link to="/business/steps/onboarding/onb_call" className="inline-flex h-10 items-center rounded-lg border border-line bg-white px-4 text-[15px] font-medium text-ink hover:bg-canvas">
            Choose a keyword
          </Link>
        </NoKeyword>
      )}
      <div className="mt-5 space-y-4 border-t border-line pt-5">
        {rows.map((r) => (
          <RowDetails
            key={r.id}
            row={r}
            many={rows.length > 1}
            choice={strict ? card.keywords : null}
            editing={editing}
            options={options}
            onSaved={(next) => setRows((cur) => cur.map((x) => (x.id === next.id ? next : x)))}
            onRemoved={() => {
              setRows((cur) => cur.filter((x) => x.id !== r.id))
              setItems((cur) => cur.filter((i) => i.row_id !== r.id))
            }}
          />
        ))}
      </div>

      <div className="mt-5 space-y-4">
          {ask.length > 0 && (
            <div className="rounded-lg bg-amber-50 px-4 py-3 ring-1 ring-amber-200">
              <p className="mb-1.5 text-[15px] font-semibold text-amber-950">Still to add</p>
              <ul className="grid gap-x-6 gap-y-1 text-[15px] text-amber-950 md:grid-cols-2">
                {ask.map((a) => (
                  <li key={a} className="flex items-start gap-2">
                    <span className="mt-2 size-1.5 shrink-0 rounded-full bg-amber-600" />
                    {a}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            <Box tone="sky" icon={ListChecks} title="Facts" count={facts.length} what="Details only the business knows">
              <ItemPanel kind="fact" items={facts} onAdd={addItem('fact')} onSave={saveItem} onDelete={deleteItem} />
            </Box>
            <Box tone="violet" icon={MessageCircleQuestion} title="Customer questions" count={questions.length} what="Questions customers ask, with the answers" warn={unanswered ? `${unanswered} without an answer` : undefined}>
              <ItemPanel kind="question" items={questions} onAdd={addItem('question')} onSave={saveItem} onDelete={deleteItem} />
            </Box>
            <Box
              tone="emerald"
              icon={Quote}
              title="Reviews & proof"
              count={proof.length}
              what="Reviews and results that mention this service"
              action={
                <button type="button" onClick={findProof} disabled={finding} className="inline-flex items-center gap-1 text-sm font-medium text-emerald-800 hover:underline disabled:opacity-50">
                  {finding ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />} Find in reviews
                </button>
              }
            >
              <ItemPanel kind="proof" items={proof} onAdd={addItem('proof')} onSave={saveItem} onDelete={deleteItem} />
              <div className="mt-3">
                <ReviewPicker businessId={businessId} rowId={main.id} linked={proof} onLinked={(item) => setItems((cur) => [...cur, item])} onUnlinked={(id) => setItems((cur) => cur.filter((i) => i.id !== id))} />
              </div>
            </Box>
            <Box tone="amber" icon={ImageIcon} title="Photos" count={photoItems.length} what="Photos that show this service">
              <PhotoProof businessId={businessId} rowId={main.id} linked={photoItems} library={library} onLibrary={onLibrary} onLinked={(added) => setItems((cur) => [...cur, ...added])} onUnlinked={(id) => setItems((cur) => cur.filter((i) => i.id !== id))} />
            </Box>
          </div>
      </div>
    </MapCard>
    </FoldCard>
  )
}

/** Scrolls to a service card and unfolds it. */
function openCard(rowId: string) {
  const card = document.getElementById(`card-${rowId}`)
  card?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click()
  card?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

interface SyncLine {
  name: string
  text: string
  bad?: boolean
  /** Has no page, but can get one: "Create page" */
  rowIds?: string[]
  /** Not filled enough for a page: "Fill now" opens this card (its first row) */
  fill?: string
}

export default function ContentMap() {
  const { activeBusinessId } = useStore()
  const toast = useToast()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [options, setOptions] = useState<Options | null>(null)
  const [library, setLibrary] = useState<LibPhoto[]>([])
  const [drafting, setDrafting] = useState(false)
  const [filling, setFilling] = useState<string[]>([]) // row ids being filled
  const [syncing, setSyncing] = useState('') // what the sync with the website is doing
  const [note, setNote] = useState<SyncLine[]>([]) // what it did, per service
  const autoDrafted = useRef<string | null>(null)
  const inStep = useLocation().pathname.startsWith('/business/steps/')
  // What the onboarding knows: main services and duplicates, the service of each keyword, the chosen areas
  const [onb, setOnb] = useState<OnbData | null>(null)
  const [used, setUsed] = useState<string[]>([]) // the business's keywords (Business page)
  useEffect(() => {
    let off = false
    setOnb(null)
    setUsed([])
    if (!activeBusinessId) return
    db()
      .from('businesses')
      .select('profile_settings')
      .eq('id', activeBusinessId)
      .maybeSingle()
      .then(({ data }) => {
        const ps = (data?.profile_settings ?? {}) as { keywords?: string[]; trackKeywords?: string[] }
        if (!off) setUsed(unique([...(ps.keywords ?? []), ...(ps.trackKeywords ?? [])]))
      })
    // Not everyone may read it, and it isn't needed: the keywords are then placed by their words
    invokeFn<{ data?: OnbData }>('onboarding', { action: 'get', businessId: activeBusinessId })
      .then((r) => !off && r.data && setOnb(r.data))
      .catch(() => {})
    return () => {
      off = true
    }
  }, [activeBusinessId])
  // Areas deleted on the Areas screen aren't in the map either
  useEffect(() => {
    if (!onb || !rows || !activeBusinessId) return
    const deleted = deletedAreas(onb)
    const gone = new Set(deleted.map(norm))
    if (!rows.some((r) => r.target_areas.some((a) => gone.has(norm(a))))) return
    setRows(rows.map((r) => ({ ...r, target_areas: r.target_areas.filter((a) => !gone.has(norm(a))) })))
    void dropAreas(activeBusinessId, deleted).then((bad) => bad && toast(bad, 'error'))
  }, [onb, rows === null]) // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = useMemo(() => {
    const known = (onb?.keywords?.items ?? []).filter((k) => k.selected)
    return used.map((text) => ({ text, serviceId: known.find((k) => norm(k.text) === norm(text))?.serviceId ?? '' }))
  }, [onb, used])
  // Clients from before the onboarding: once every keyword has its service, the map follows that choice
  const strict = keywordsDecide(onb, chosen)
  const canEdit = useAuth().access('business') === 'edit'
  const { cards, unplaced } = useMemo(() => mapCards(rows ?? [], onb?.services?.items ?? [], chosen, strict), [rows, onb, chosen, strict])
  useEffect(() => {
    if (!strict || !canEdit || !activeBusinessId) return
    void syncKeywords(activeBusinessId, onb).then((r) => {
      if (r.error) toast(r.error, 'error')
      if (r.changed) void load()
    })
  }, [strict, canEdit, onb]) // eslint-disable-line react-hooks/exhaustive-deps
  const areas = unique([...(onb?.areas?.items ?? []).map((a) => a.name), ...(rows ?? []).flatMap((r) => r.target_areas)])
  const categories = unique([...(onb?.categories?.items ?? []).filter(catOn).map((x) => x.name), ...(options?.categories ?? [])])

  const load = async () => {
    if (!activeBusinessId) return
    const [r, i, ph] = await Promise.all([
      db().from('content_map_rows').select(ROW_COLS).eq('business_id', activeBusinessId).order('position'),
      db().from('content_map_items').select(ITEM_COLS).eq('business_id', activeBusinessId).order('created_at'),
      db().from('business_photos').select('id, url, seo_description, notes').eq('business_id', activeBusinessId).order('created_at', { ascending: false }).limit(500),
    ])
    setLibrary((ph.data ?? []) as LibPhoto[])
    if (r.error) {
      toast(r.error.message.includes('content_map') ? 'Run the SQL for the Content Map first (20261215000001)' : r.error.message, 'error')
      setRows([])
      return
    }
    setRows((r.data ?? []) as Row[])
    setItems((i.data ?? []) as Item[])
    return (r.data ?? []) as Row[]
  }
  useEffect(() => {
    setRows(null)
    setNote([])
    setOptions(null)
    void load().then((list) => {
      // An empty map is drafted straight away, once per visit
      if (list && !list.length && activeBusinessId && autoDrafted.current !== activeBusinessId) {
        autoDrafted.current = activeBusinessId
        void draft()
      }
    })
    if (activeBusinessId)
      invokeFn<Options>('content-map', { action: 'options', businessId: activeBusinessId })
        .then(setOptions)
        .catch(() => setOptions({ categories: [], services: [], areas: [], website: '' }))
  }, [activeBusinessId]) // eslint-disable-line react-hooks/exhaustive-deps

  const draft = async () => {
    setDrafting(true)
    try {
      const r = await invokeFn<{ added: number; message?: string }>('content-map', { action: 'draft', businessId: activeBusinessId })
      await load()
      toast(r.added ? `Added ${r.added} row${r.added === 1 ? '' : 's'} — check each one, fill in facts and confirm the map` : r.message ?? 'Nothing to add')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not draft the map', 'error')
    } finally {
      setDrafting(false)
    }
  }
  const fill = async (id: string) => {
    setFilling((f) => [...f, id])
    try {
      await invokeFn('content-map', { action: 'fill', businessId: activeBusinessId, rowId: id })
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not fill the row', 'error')
    } finally {
      setFilling((f) => f.filter((x) => x !== id))
    }
  }
  const fillAll = async (list: Row[]) => {
    for (const r of list) await fill(r.id)
  }
  /** Every card → its service page, then all of them online at once. The page has only what the card has.
   *  one = "Create page" for a service that got none. */
  const syncSite = async (one?: SyncLine) => {
    const lines: SyncLine[] = []
    const ready: string[] = []
    const list = one ? [{ name: one.name, rowIds: one.rowIds! }] : cards.map((x) => ({ name: x.name, rowIds: x.rows.map((r) => r.id) }))
    if (!one) setNote([])
    try {
      for (const [n, x] of list.entries()) {
        const doing = one ? 'Creating the page…' : `Updating ${n + 1} of ${list.length}…`
        setSyncing(doing)
        try {
          const r = await askAi<{ result: 'new' | 'updated' | 'same' | 'skipped' | 'empty'; rowId?: string; reason?: string; percent?: number; missing?: string[] }>('hosting', { action: 'map-page', businessId: activeBusinessId, rowIds: x.rowIds, name: x.name, anyway: !!one }, (left) =>
            setSyncing(left ? `Goes on in ${left} s` : doing),
          )
          if (r.rowId && r.result !== 'same') ready.push(r.rowId)
          if (r.result === 'empty') lines.push({ name: x.name, fill: x.rowIds[0], text: `${r.percent ?? 0}% filled, needs ${FILL_NEEDED}% for a page. Still to add: ${(r.missing ?? []).join(', ')}` })
          else lines.push(r.result === 'skipped' ? { ...x, text: r.reason ?? 'No own page needed' } : { name: x.name, text: r.result === 'new' ? 'New page' : r.result === 'updated' ? 'Page updated' : 'No changes' })
        } catch (e) {
          const text = e instanceof Error ? e.message : 'Could not update'
          if (text === 'Build the website first') throw e
          lines.push({ ...(one ? x : { name: x.name }), text, bad: true })
        }
      }
      const failed = lines.some((l) => l.bad)
      const toFill = lines.filter((l) => l.fill).length
      // Also takes pages marked for deletion off the website
      setSyncing('Putting online…')
      const x = await invokeFn<{ online: number; removed: number; published?: boolean; cleared?: boolean; notCleared?: string }>('hosting', { action: 'pages-sync', businessId: activeBusinessId, only: ready })
      const did = [x.online && `${x.online} service page${x.online === 1 ? '' : 's'} updated`, x.removed && `${x.removed} removed`].filter(Boolean).join(', ')
      if (did) toast(`${did}. ${x.published === false ? 'Shown once the website is published' : x.cleared ? 'The website shows it now' : `The website shows it within 5 minutes${x.notCleared ? ` (Cloudflare: ${x.notCleared})` : ''}`}`)
      else if (!toFill) toast(failed ? 'Some pages could not be updated' : 'The website is up to date', failed ? 'error' : undefined)
      if (toFill) toast(`Fill ${toFill} service${toFill === 1 ? '' : 's'} first: at least ${FILL_NEEDED}% each, then sync again`, 'error')
      setNote((cur) => (one ? cur.map((l) => (l === one ? lines[0] : l)) : lines))
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not sync', 'error')
    } finally {
      setSyncing('')
    }
  }
  const confirm = async () => {
    const { error } = await db().from('content_map_rows').update({ confirmed_at: new Date().toISOString() }).eq('business_id', activeBusinessId)
    if (error) return toast(error.message, 'error')
    await load()
    toast('Content Map confirmed — content will be written from it')
  }

  const stats = useMemo(() => {
    const n = (k: Kind) => items.filter((i) => i.kind === k).length
    const complete = cards.filter((x) => (['fact', 'question', 'proof'] as Kind[]).every((k) => items.some((i) => x.rows.some((r) => r.id === i.row_id) && i.kind === k))).length
    const confirmedAt = (rows ?? []).length && (rows ?? []).every((r) => r.confirmed_at) ? (rows ?? []).map((r) => r.confirmed_at!).sort()[0] : null
    const answered = items.filter((i) => i.kind === 'question' && i.answer).length
    return { facts: n('fact'), questions: n('question'), answered, proof: n('proof'), complete, confirmedAt }
  }, [rows, items, cards])


  return (
    <div className="mx-auto max-w-6xl">
      {!inStep && (
        <Link to="/business" className="mb-3 inline-flex items-center gap-1 text-sm font-medium text-brand-800 hover:underline">
          <ArrowLeft className="size-4" /> Business
        </Link>
      )}
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-3xl">
          <h1 className="flex items-center gap-2 text-2xl font-semibold text-ink">
            <MapIcon className="size-6 text-brand-700" /> Content Map
          </h1>
          <p className="mt-1.5 text-[15px] leading-relaxed text-ink/75">
            One card per service. Posts, FAQs, videos, review replies and pages are written from its facts, customer questions and proof.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!!rows?.length && canEdit && (
            <Button icon={syncing ? Loader2 : UploadCloud} onClick={() => void syncSite()} disabled={!!syncing || filling.length > 0}>
              {syncing || 'Sync with website'}
            </Button>
          )}
        </div>
      </div>

      {!rows ? (
        <div className="flex h-60 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-brand-700" />
        </div>
      ) : !rows.length ? (
        <Card className="p-10 text-center">
          <p className="text-lg font-semibold text-ink">{drafting ? 'Building the Content Map from the keywords, Google profile and reviews…' : 'No Content Map yet'}</p>
          <p className="mx-auto mt-1 max-w-xl text-[15px] text-ink/75">
            Draft it from the chosen keywords, the Google profile and reviews, then check each row and add the facts and customer questions only the business knows.
          </p>
          <Button className="mt-4" icon={drafting ? Loader2 : Sparkles} onClick={draft} disabled={drafting}>
            {drafting ? 'Drafting… (up to a minute)' : 'Draft from keywords & Google'}
          </Button>
        </Card>
      ) : (
        <>
          <Card className="mb-6 flex flex-wrap items-center justify-between gap-4 p-5">
            <div className="grid flex-1 grid-cols-2 gap-4 sm:grid-cols-4">
              {(
                [
                  ['Services', `${cards.length}`, `${rows.length} of 8 main keywords`],
                  ['Complete', `${stats.complete} / ${cards.length}`, 'facts, questions and proof'],
                  ['Questions answered', `${stats.answered} / ${stats.questions}`, 'used for FAQs'],
                  ['Facts · Proof', `${stats.facts} · ${stats.proof}`, 'proof includes photos'],
                ] as const
              ).map(([label, value, sub]) => (
                <div key={label} className="min-w-0">
                  <p className="text-sm text-ink/65">{label}</p>
                  <p className="mt-0.5 text-2xl font-semibold text-ink">{value}</p>
                  <p className="text-xs text-ink/55">{sub}</p>
                </div>
              ))}
            </div>
            {stats.confirmedAt ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-3 py-1 text-sm font-semibold text-emerald-900">
                <CheckCircle2 className="size-4" /> Confirmed {new Date(stats.confirmedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
              </span>
            ) : (
              <Button size="sm" icon={Check} onClick={confirm}>
                Confirm map
              </Button>
            )}
          </Card>
          {!!note.length && (
            <Card className="mb-6 p-5">
              <div className="flex items-center justify-between gap-3">
                <p className="text-[17px] font-semibold text-ink">Last sync</p>
                <button type="button" onClick={() => setNote([])} aria-label="Close" className="rounded-lg p-2 text-ink hover:bg-canvas">
                  <X className="size-5" />
                </button>
              </div>
              <ul className="mt-2 divide-y divide-line">
                {note.map((l) => (
                  <li key={l.name} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 text-[15px] text-ink">
                    <p className="min-w-0 flex-1 basis-64">
                      <b>{l.name}:</b> <span className={l.bad ? 'text-red-800' : ''}>{l.text}</span>
                    </p>
                    {l.rowIds && (
                      <Button size="sm" variant="outline" icon={Plus} disabled={!!syncing} onClick={() => void syncSite(l)}>
                        Create page
                      </Button>
                    )}
                    {l.fill && (
                      <Button size="sm" variant="outline" icon={Pencil} onClick={() => openCard(l.fill!)}>
                        Fill now
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <div className="space-y-4">
            {cards.map((card) => (
              <div key={card.rows[0].id} id={`card-${card.rows[0].id}`} className="scroll-mt-24">
              <ServiceCard
                strict={strict}
                businessId={activeBusinessId!}
                card={card}
                items={items.filter((i) => card.rows.some((r) => r.id === i.row_id))}
                areas={areas}
                categories={categories}
                options={options}
                filling={card.rows.some((r) => filling.includes(r.id))}
                onFill={(list) => void fillAll(list)}
                library={library}
                onLibrary={(p) => setLibrary((cur) => [p, ...cur])}
                setRows={(change) => setRows((cur) => change(cur ?? []))}
                setItems={setItems}
                reload={load}
              />
              </div>
            ))}
            {!!onb && unplaced.length > 0 && (
              <Section title="Keywords not in the content map">
                <p className="text-[16px] text-ink">{unplaced.map((k) => k.text).join(', ')}</p>
                <Link to="/business/steps/onboarding/onb_call" className="mt-4 inline-flex h-10 items-center rounded-lg border border-line bg-white px-4 text-[15px] font-medium text-ink hover:bg-canvas">
                  Add them in Onboarding
                </Link>
              </Section>
            )}
          </div>
        </>
      )}
    </div>
  )
}
