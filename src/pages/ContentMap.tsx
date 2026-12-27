// src/pages/ContentMap.tsx
// Business → Content Map: one row per target keyword (5–8), each tied to a Google category, a Google service, a website
// page, target areas and a call to action, with the facts, customer questions and proof that make content specific.
// Everything that can be found is filled in automatically (content-map function): an empty map is drafted on first
// open from the keywords, the Google profile and reviews; a row added by hand is filled from its keyword. Whatever is
// still empty shows as "Missing" — that's what to ask the client (facts, answers). Edited here (tables
// content_map_rows / content_map_items, members' RLS). Confirm map = the sign-off (confirmed_at on every row).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { ArrowLeft, Check, CheckCircle2, ChevronDown, ImageIcon, ListChecks, Loader2, Map as MapIcon, MessageCircleQuestion, Pencil, Plus, Quote, Save, Search, Sparkles, Trash2, Upload, X } from 'lucide-react'
import { Button, Card } from '../components/ui/primitives'
import { useToast } from '../components/ui/Toast'
import { Modal } from '../components/ui/Modal'
import { toJpegWithSize } from '../lib/image'
import { uploadFile } from '../lib/storage'
import { useStore } from '../store/AppStore'
import { db, invokeFn } from '../lib/supabase'
import { cn } from '../lib/utils'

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
const ITEM_COLS = 'id, row_id, kind, text, answer, source, photo_id, last_used_at'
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

export function RowCard({
  businessId,
  row,
  items,
  options,
  onChanged,
  filling,
  onFill,
  library = [],
  onLibrary = () => {},
  defaultOpen = false,
}: {
  businessId: string
  row: Row
  items: Item[]
  options: Options | null
  onChanged: (row: Row | null, items?: Item[]) => void
  filling?: boolean
  onFill: () => void
  library?: LibPhoto[]
  onLibrary?: (p: LibPhoto) => void
  defaultOpen?: boolean
}) {
  const toast = useToast()
  const [open, setOpen] = useState(defaultOpen)
  const [v, setV] = useState<Row>(row)
  const [area, setArea] = useState('')
  const [more, setMore] = useState('')
  const [saving, setSaving] = useState(false)
  const [finding, setFinding] = useState(false)
  useEffect(() => setV(row), [row])
  const dirty = JSON.stringify(v) !== JSON.stringify(row)
  const set = <K extends keyof Row>(k: K, val: Row[K]) => setV({ ...v, [k]: val })

  const save = async () => {
    if (!v.keyword.trim()) return toast('Add the keyword', 'error')
    setSaving(true)
    const patch = {
      keyword: v.keyword.trim(),
      ...(v.keywords ? { keywords: v.keywords } : {}),
      category: v.category.trim(),
      gbp_service: v.gbp_service.trim(),
      page_url: v.page_url.trim(),
      target_areas: v.target_areas,
      priority: v.priority,
      cta_label: v.cta_label.trim(),
      cta_url: v.cta_url.trim(),
      updated_at: new Date().toISOString(),
    }
    const { data, error } = await db().from('content_map_rows').update(patch).eq('id', row.id).select(ROW_COLS).single()
    setSaving(false)
    if (error) return toast(error.message, 'error')
    onChanged(data as Row)
    toast('Saved')
  }
  const remove = async () => {
    if (!window.confirm(`Remove "${row.keyword}" and its facts, questions and proof from the map?`)) return
    const { error } = await db().from('content_map_rows').delete().eq('id', row.id)
    if (error) return toast(error.message, 'error')
    onChanged(null)
  }
  const addItem = (kind: Kind) => async (text: string, source: Source, answer: string) => {
    const { data, error } = await db()
      .from('content_map_items')
      .insert({ row_id: row.id, business_id: businessId, kind, text, answer, source })
      .select(ITEM_COLS)
      .single()
    if (error) {
      toast(error.message, 'error')
      return false
    }
    onChanged(row, [...items, data as Item])
    return true
  }
  const saveItem = async (id: string, patch: Partial<Item>) => {
    const { error } = await db().from('content_map_items').update({ text: patch.text, answer: patch.answer ?? '' }).eq('id', id)
    if (error) return toast(error.message, 'error')
    onChanged(row, items.map((i) => (i.id === id ? { ...i, ...patch } : i)))
  }
  const deleteItem = async (id: string) => {
    const { error } = await db().from('content_map_items').delete().eq('id', id)
    if (error) return toast(error.message, 'error')
    onChanged(row, items.filter((i) => i.id !== id))
  }
  const findProof = async () => {
    setFinding(true)
    try {
      const r = await invokeFn<{ added: number }>('content-map', { action: 'proof', businessId, rowId: row.id })
      toast(r.added ? `Added ${r.added} review${r.added === 1 ? '' : 's'} as proof` : 'No new reviews mention this service')
      onChanged(row, undefined)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not search reviews', 'error')
    } finally {
      setFinding(false)
    }
  }
  const of = (k: Kind) => items.filter((i) => i.row_id === row.id && i.kind === k && (k !== 'proof' || !i.photo_id))
  const photoItems = items.filter((i) => i.row_id === row.id && i.kind === 'proof' && i.photo_id)
  const emptyFields = !row.category || !row.gbp_service || !row.page_url || !row.target_areas.length || !row.cta_label
  const questions = of('question')
  const unanswered = questions.filter((q) => !q.answer).length
  const ask = [
    !row.category && 'Google category',
    !row.gbp_service && 'Google service',
    !row.page_url && 'Website page',
    !row.target_areas.length && 'Target areas',
    !row.cta_label && 'Button',
    !of('fact').length && 'Facts — prices, timings, who does the work, equipment, results',
    !questions.length && 'Customer questions — what people ask on calls or WhatsApp',
    unanswered > 0 && `Answers to ${unanswered} customer question${unanswered === 1 ? '' : 's'} (needed for FAQs)`,
    !of('proof').length && !photoItems.length && 'Proof — a review or photo that shows this service',
    !photoItems.length && of('proof').length > 0 && 'Photos of this service',
  ].filter(Boolean) as string[]
  const listId = `cmap-${row.id}`
  let pagePath = row.page_url
  try {
    pagePath = new URL(row.page_url).pathname
  } catch {
    /* not a full URL */
  }


  return (
    <Card className="overflow-hidden p-0">
      {/* Summary line — click to open */}
      <div className="flex items-center gap-3 px-5 py-4 sm:px-6">
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-4 text-left">
          <ChevronDown className={cn('size-5 shrink-0 text-ink/50 transition', !open && '-rotate-90')} />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-lg font-semibold text-ink">{row.keyword}</span>
              {row.priority === 'high' && <span className="rounded-md bg-brand-50 px-2 py-0.5 text-xs font-semibold text-brand-800">High priority</span>}
            </span>
            <span className="mt-0.5 block truncate text-sm text-ink/65">
              {[row.gbp_service || 'No Google service', pagePath || 'No page', row.target_areas.join(', ')].filter(Boolean).join('  ·  ')}
            </span>
          </span>
          <span className="hidden shrink-0 gap-4 text-sm text-ink/70 md:flex">
            <span>
              <b className="text-ink">{of('fact').length}</b> fact{of('fact').length === 1 ? '' : 's'}
            </span>
            <span>
              {questions.length ? (
                <>
                  <b className="text-ink">{questions.length - unanswered}</b>/{questions.length} answered
                </>
              ) : (
                <>
                  <b className="text-ink">0</b> questions
                </>
              )}
            </span>
            <span>
              <b className="text-ink">{of('proof').length + photoItems.length}</b> proof
            </span>
          </span>
          {ask.length ? (
            <span className="shrink-0 rounded-full bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-900 ring-1 ring-amber-200">{ask.length} to add</span>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-3 py-1 text-sm font-semibold text-emerald-800 ring-1 ring-emerald-200">
              <CheckCircle2 className="size-4" /> Complete
            </span>
          )}
        </button>
      </div>

      {open && (
        <div className="border-t border-line">
          {/* Details */}
          <section className="px-5 py-5 sm:px-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-[15px] font-semibold uppercase tracking-wide text-ink/60">Details</h3>
              <div className="flex items-center gap-2">
                {(emptyFields || filling) && (
                  <Button size="sm" variant="outline" icon={filling ? Loader2 : Sparkles} disabled={filling} onClick={onFill}>
                    {filling ? 'Filling from Google…' : 'Fill from Google'}
                  </Button>
                )}
                <select value={v.priority} onChange={(e) => set('priority', e.target.value as Row['priority'])} className="h-9 rounded-lg border border-line bg-white px-2 text-sm text-ink" aria-label="Priority">
                  <option value="high">High priority (about twice the content)</option>
                  <option value="normal">Normal priority</option>
                </select>
                <button onClick={remove} aria-label="Remove keyword" title="Remove keyword" className="rounded-lg p-2 text-muted hover:bg-red-50 hover:text-red-700">
                  <Trash2 className="size-5" />
                </button>
              </div>
            </div>

            <datalist id={`${listId}-cat`}>{options?.categories.map((c) => <option key={c} value={c} />)}</datalist>
            <datalist id={`${listId}-svc`}>{options?.services.map((c) => <option key={c} value={c} />)}</datalist>
            <datalist id={`${listId}-area`}>{options?.areas.map((c) => <option key={c} value={c} />)}</datalist>

            <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
              <div>
                <FieldLabel label="Keyword" htmlFor={`${listId}-kw`} />
                <input id={`${listId}-kw`} value={v.keyword} onChange={(e) => set('keyword', e.target.value)} maxLength={120} className={field} />
              </div>
              {v.keywords && (
                <div className="md:order-last md:col-span-2">
                  <FieldLabel label="Other keywords of this service" hint="(every blog about this service uses all of them)" htmlFor={`${listId}-more`} />
                  <div className="flex min-h-[46px] flex-wrap items-center gap-1.5 rounded-lg border border-line bg-white px-2 py-1.5 focus-within:border-brand-500">
                    {v.keywords
                      .filter((k) => k.toLowerCase() !== v.keyword.trim().toLowerCase())
                      .map((k) => (
                        <span key={k} className="inline-flex items-center gap-1 rounded-md bg-brand-50 py-1 pl-2.5 pr-1 text-sm text-ink">
                          {k}
                          <button onClick={() => set('keywords', v.keywords!.filter((x) => x !== k))} aria-label={`Remove ${k}`} className="rounded p-0.5 text-muted hover:text-ink">
                            <X className="size-3.5" />
                          </button>
                        </span>
                      ))}
                    <input
                      id={`${listId}-more`}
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
              <div>
                <FieldLabel label="Google category" missing={!v.category.trim()} htmlFor={`${listId}-c`} />
                <input id={`${listId}-c`} list={`${listId}-cat`} value={v.category} onChange={(e) => set('category', e.target.value)} className={cn(field, !v.category.trim() && missingField)} placeholder="e.g. Personal trainer" />
              </div>
              <div>
                <FieldLabel label="Google service" missing={!v.gbp_service.trim()} htmlFor={`${listId}-s`} />
                <input id={`${listId}-s`} list={`${listId}-svc`} value={v.gbp_service} onChange={(e) => set('gbp_service', e.target.value)} className={cn(field, !v.gbp_service.trim() && missingField)} placeholder="e.g. Personal training" />
                {v.gbp_service && options && options.services.length > 0 && !options.services.some((x) => x.toLowerCase() === v.gbp_service.trim().toLowerCase()) && (
                  <p className="mt-1 text-xs text-amber-900">Not on the Google profile yet — add it in Business → Onboarding → Services so they match.</p>
                )}
              </div>
              <div>
                <FieldLabel label="Website page" missing={!v.page_url.trim()} htmlFor={`${listId}-p`} />
                <input id={`${listId}-p`} value={v.page_url} onChange={(e) => set('page_url', e.target.value)} className={cn(field, !v.page_url.trim() && missingField)} placeholder="https://site.com/personal-training" />
              </div>
              <div>
                <FieldLabel label="Target areas" hint="(2–5)" missing={!v.target_areas.length} />
                <div className={cn('flex min-h-[46px] flex-wrap items-center gap-1.5 rounded-lg border border-line bg-white px-2 py-1.5 focus-within:border-brand-500', !v.target_areas.length && missingField)}>
                  {v.target_areas.map((a) => (
                    <span key={a} className="inline-flex items-center gap-1 rounded-md bg-brand-50 py-1 pl-2.5 pr-1 text-sm text-ink">
                      {a}
                      <button onClick={() => set('target_areas', v.target_areas.filter((x) => x !== a))} aria-label={`Remove ${a}`} className="rounded p-0.5 text-muted hover:text-ink">
                        <X className="size-3.5" />
                      </button>
                    </span>
                  ))}
                  {v.target_areas.length < 5 && (
                    <input
                      list={`${listId}-area`}
                      value={area}
                      onChange={(e) => setArea(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.key === 'Enter' || e.key === ',') && area.trim()) {
                          e.preventDefault()
                          if (!v.target_areas.some((x) => x.toLowerCase() === area.trim().toLowerCase())) set('target_areas', [...v.target_areas, area.trim()])
                          setArea('')
                        }
                      }}
                      placeholder="Type an area, press Enter"
                      aria-label="Add an area"
                      className="min-w-40 flex-1 bg-transparent px-1 py-1 text-[15px] text-ink outline-none placeholder:text-ink/40"
                    />
                  )}
                </div>
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
                <div>
                  <FieldLabel label="Button" missing={!v.cta_label.trim()} htmlFor={`${listId}-b`} />
                  <input id={`${listId}-b`} value={v.cta_label} onChange={(e) => set('cta_label', e.target.value)} maxLength={40} className={cn(field, !v.cta_label.trim() && missingField)} placeholder="Book" />
                </div>
                <div>
                  <FieldLabel label="Button link" htmlFor={`${listId}-bl`} />
                  <input id={`${listId}-bl`} value={v.cta_url} onChange={(e) => set('cta_url', e.target.value)} className={field} placeholder="https://site.com/page#book" />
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
          </section>

          {/* Still to add */}
          {ask.length > 0 && (
            <section className="border-t border-line bg-amber-50/50 px-5 py-4 sm:px-6">
              <p className="mb-2 text-sm font-semibold text-amber-950">Still to add — fill these when the client gives the answers</p>
              <ul className="grid gap-x-6 gap-y-1.5 text-[15px] text-amber-950 md:grid-cols-2">
                {ask.map((a) => (
                  <li key={a} className="flex items-start gap-2">
                    <span className="mt-2 size-1.5 shrink-0 rounded-full bg-amber-600" />
                    {a}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Facts · Questions · Proof · Photos — four labelled boxes, all visible */}
          <section className="grid gap-4 border-t border-line p-5 sm:p-6 lg:grid-cols-2">
            <Box tone="sky" icon={ListChecks} title="Facts" count={of('fact').length} what="Details only the business knows">
              <ItemPanel kind="fact" items={of('fact')} onAdd={addItem('fact')} onSave={saveItem} onDelete={deleteItem} />
            </Box>
            <Box tone="violet" icon={MessageCircleQuestion} title="Customer questions" count={questions.length} what="Questions customers ask, with the answers" warn={unanswered ? `${unanswered} without an answer` : undefined}>
              <ItemPanel kind="question" items={questions} onAdd={addItem('question')} onSave={saveItem} onDelete={deleteItem} />
            </Box>
            <Box
              tone="emerald"
              icon={Quote}
              title="Reviews & proof"
              count={of('proof').length}
              what="Reviews and results that mention this service"
              action={
                <button onClick={findProof} disabled={finding} className="inline-flex items-center gap-1 text-sm font-medium text-emerald-800 hover:underline disabled:opacity-50">
                  {finding ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />} Find in reviews
                </button>
              }
            >
              <ItemPanel kind="proof" items={of('proof')} onAdd={addItem('proof')} onSave={saveItem} onDelete={deleteItem} />
            </Box>
            <Box tone="amber" icon={ImageIcon} title="Photos" count={photoItems.length} what="Photos that show this service">
              <PhotoProof businessId={businessId} rowId={row.id} linked={photoItems} library={library} onLibrary={onLibrary} onLinked={(added) => onChanged(row, [...items, ...added])} onUnlinked={(id) => onChanged(row, items.filter((i) => i.id !== id))} />
            </Box>
          </section>
        </div>
      )}
    </Card>
  )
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
  const [newKw, setNewKw] = useState<string | null>(null) // Add row: the keyword being typed
  const autoDrafted = useRef<string | null>(null)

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
  const addRow = async () => {
    const keyword = (newKw ?? '').trim()
    if (!keyword) return
    if (rows?.some((r) => r.keyword.toLowerCase() === keyword.toLowerCase())) return toast('That keyword is already in the map', 'error')
    const { data, error } = await db()
      .from('content_map_rows')
      .insert({ business_id: activeBusinessId, keyword, position: (rows?.length ?? 0) + 1 })
      .select(ROW_COLS)
      .single()
    if (error) return toast(error.message, 'error')
    setNewKw(null)
    setRows([...(rows ?? []), data as Row])
    void fill((data as Row).id)
  }
  const confirm = async () => {
    const { error } = await db().from('content_map_rows').update({ confirmed_at: new Date().toISOString() }).eq('business_id', activeBusinessId)
    if (error) return toast(error.message, 'error')
    await load()
    toast('Content Map confirmed — content will be written from it')
  }

  const stats = useMemo(() => {
    const n = (k: Kind) => items.filter((i) => i.kind === k).length
    const complete = (rows ?? []).filter((r) => (['fact', 'question', 'proof'] as Kind[]).every((k) => items.some((i) => i.row_id === r.id && i.kind === k))).length
    const confirmedAt = (rows ?? []).length && (rows ?? []).every((r) => r.confirmed_at) ? (rows ?? []).map((r) => r.confirmed_at!).sort()[0] : null
    const answered = items.filter((i) => i.kind === 'question' && i.answer).length
    return { facts: n('fact'), questions: n('question'), answered, proof: n('proof'), complete, confirmedAt }
  }, [rows, items])

  // Open the first keyword that still needs something; the rest stay folded
  const firstOpen = useMemo(() => {
    const i = (rows ?? []).findIndex((r) => {
      const its = items.filter((x) => x.row_id === r.id)
      const has = (k: Kind) => its.some((x) => x.kind === k)
      return !has('fact') || !has('question') || !has('proof') || its.some((x) => x.kind === 'question' && !x.answer) || !r.category || !r.gbp_service || !r.page_url
    })
    return i < 0 ? 0 : i
  }, [rows === null]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="mx-auto max-w-6xl">
      <Link to="/business" className="mb-3 inline-flex items-center gap-1 text-sm font-medium text-brand-800 hover:underline">
        <ArrowLeft className="size-4" /> Business
      </Link>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-3xl">
          <h1 className="flex items-center gap-2 text-2xl font-semibold text-ink">
            <MapIcon className="size-6 text-brand-700" /> Content Map
          </h1>
          <p className="mt-1.5 text-[15px] leading-relaxed text-ink/75">
            Each keyword is tied to a Google service, a website page and the areas served. Posts, FAQs, videos, review replies and pages are written from its facts, customer questions and proof.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {newKw === null ? (
            <Button variant="outline" icon={Plus} onClick={() => setNewKw('')} disabled={!rows || rows.length >= 8}>
              Add keyword
            </Button>
          ) : (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                void addRow()
              }}
            >
              <input autoFocus value={newKw} onChange={(e) => setNewKw(e.target.value)} maxLength={120} placeholder="Keyword, e.g. dentist in JP Nagar" className={cn(field, 'w-72')} />
              <Button type="submit" icon={Plus} disabled={!newKw.trim()}>
                Add
              </Button>
              <Button type="button" variant="ghost" icon={X} onClick={() => setNewKw(null)}>
                Cancel
              </Button>
            </form>
          )}
          <Button icon={drafting ? Loader2 : Sparkles} onClick={draft} disabled={drafting || !rows || rows.length >= 8}>
            {drafting ? 'Drafting… (up to a minute)' : rows?.length ? 'Draft more from keywords' : 'Draft from keywords & Google'}
          </Button>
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
                  ['Keywords', `${rows.length}`, '5–8 recommended'],
                  ['Complete', `${stats.complete} / ${rows.length}`, 'facts, questions and proof'],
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
          <div className="space-y-4">
            {rows.map((r, idx) => (
              <RowCard
                key={r.id}
                defaultOpen={idx === firstOpen}
                businessId={activeBusinessId!}
                row={r}
                items={items.filter((i) => i.row_id === r.id)}
                options={options}
                filling={filling.includes(r.id)}
                library={library}
                onLibrary={(p) => setLibrary((cur) => [p, ...cur])}
                onFill={() => fill(r.id)}
                onChanged={(next, nextItems) => {
                  if (!next) {
                    setRows(rows.filter((x) => x.id !== r.id))
                    setItems(items.filter((i) => i.row_id !== r.id))
                    return
                  }
                  setRows(rows.map((x) => (x.id === r.id ? next : x)))
                  if (nextItems) setItems([...items.filter((i) => i.row_id !== r.id), ...nextItems])
                  else void load()
                }}
              />
            ))}
          </div>
        </>
      )}
    </div>
  )
}
