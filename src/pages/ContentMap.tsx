// src/pages/ContentMap.tsx
// Business → Content Map: one row per target keyword (5–8), each tied to a Google category, a Google service, a website
// page, target areas and a call to action, with the facts, customer questions and proof that make content specific.
// Everything that can be found is filled in automatically (content-map function): an empty map is drafted on first
// open from the keywords, the Google profile and reviews; a row added by hand is filled from its keyword. Whatever is
// still empty shows as "Missing" — that's what to ask the client (facts, answers). Edited here (tables
// content_map_rows / content_map_items, members' RLS). Confirm map = the sign-off (confirmed_at on every row).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { ArrowLeft, Check, CheckCircle2, ImageIcon, Loader2, Map as MapIcon, MessageCircleQuestion, Plus, Quote, Save, Search, Sparkles, Trash2, Upload, X } from 'lucide-react'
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

const SOURCE_LABEL: Record<Source, string> = { manual: 'Added', onboarding: 'Onboarding', review: 'Review', call: 'Call note', whatsapp: 'WhatsApp', profile: 'Google profile — check', ai: 'Suggested — check', photo: 'Matched photo' }
const SOURCE_CLS: Record<Source, string> = {
  manual: 'bg-slate-100 text-slate-900',
  onboarding: 'bg-slate-100 text-slate-900',
  review: 'bg-emerald-100 text-emerald-900',
  call: 'bg-sky-100 text-sky-900',
  whatsapp: 'bg-emerald-100 text-emerald-900',
  profile: 'bg-amber-100 text-amber-950',
  ai: 'bg-amber-100 text-amber-950',
  photo: 'bg-sky-100 text-sky-900',
}
const ADD_SOURCES: Source[] = ['manual', 'call', 'whatsapp', 'review', 'onboarding']
const ROW_COLS = 'id, keyword, category, gbp_service, page_url, target_areas, priority, cta_label, cta_url, position, confirmed_at'
const ITEM_COLS = 'id, row_id, kind, text, answer, source, photo_id, last_used_at'
const Missing = () => <span className="ml-1.5 rounded bg-red-50 px-1.5 py-0.5 text-xs font-semibold text-red-800">Missing</span>
const field = 'w-full rounded-lg border border-line bg-white px-3 py-2 text-[15px] text-ink outline-none focus:border-brand-500 focus:ring-3 focus:ring-brand-100'

function ItemList({
  title,
  icon: Icon,
  hint,
  kind,
  items,
  onAdd,
  onSave,
  onDelete,
  extra,
  middle,
}: {
  title: string
  icon: typeof Quote
  hint: string
  kind: Kind
  items: Item[]
  onAdd: (text: string, source: Source, answer: string) => Promise<boolean>
  onSave: (id: string, patch: Partial<Item>) => Promise<void>
  onDelete: (id: string) => Promise<void>
  extra?: React.ReactNode
  middle?: React.ReactNode
}) {
  const [text, setText] = useState('')
  const [answer, setAnswer] = useState('')
  const [source, setSource] = useState<Source>(kind === 'proof' ? 'review' : 'manual')
  const [edit, setEdit] = useState<{ id: string; text: string; answer: string } | null>(null)
  const [warn, setWarn] = useState('')
  const add = async () => {
    if (!text.trim()) return
    if (kind === 'fact' && /\?\s*$/.test(text.trim())) {
      setWarn('That looks like a question — add it under Customer questions with its answer.')
      return
    }
    setWarn('')
    if (await onAdd(text.trim(), source, answer.trim())) {
      setText('')
      setAnswer('')
    }
  }
  return (
    <div className="flex min-w-0 flex-col rounded-xl border border-line bg-canvas/40 p-3">
      <div className="mb-1 flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[15px] font-semibold text-ink">
          <Icon className="size-4 text-brand-700" /> {title} <span className="font-normal text-ink/60">({items.length})</span>
          {!items.length && !middle && <Missing />}
        </p>
        {extra}
      </div>
      <p className="mb-2 text-xs text-ink/70">{hint}</p>
      <ul className="space-y-2">
        {items.map((i) => (
          <li key={i.id} className="rounded-lg border border-line bg-white p-2.5">
            {edit?.id === i.id ? (
              <div className="space-y-2">
                {kind === 'question' && <span className="block text-xs font-semibold text-ink/70">Question</span>}
                <textarea value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} rows={2} maxLength={1000} className={field} />
                {kind === 'question' && (
                  <>
                    <span className="block text-xs font-semibold text-ink/70">Answer</span>
                    <textarea value={edit.answer} onChange={(e) => setEdit({ ...edit, answer: e.target.value })} rows={3} maxLength={2000} placeholder="The business’s answer (used for FAQs)" className={field} />
                  </>
                )}
                <div className="flex justify-end gap-1">
                  <Button size="sm" variant="ghost" icon={X} onClick={() => setEdit(null)}>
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
              </div>
            ) : (
              <>
                <div className="flex items-start justify-between gap-2">
                  <button type="button" onClick={() => setEdit({ id: i.id, text: i.text, answer: i.answer })} className="flex items-start gap-2 text-left text-[15px] text-ink hover:text-brand-800">
                    {kind === 'question' && <span className="mt-0.5 shrink-0 rounded bg-brand-700 px-1.5 text-xs font-bold leading-5 text-white">Q</span>}
                    <span>{i.text}</span>
                  </button>
                  <button onClick={() => onDelete(i.id)} aria-label="Delete" className="shrink-0 rounded p-1 text-muted hover:bg-red-50 hover:text-red-700">
                    <Trash2 className="size-4" />
                  </button>
                </div>
                {kind === 'question' &&
                  (i.answer ? (
                    <p className="mt-1.5 flex items-start gap-2 text-[15px] text-ink/85">
                      <span className="mt-0.5 shrink-0 rounded bg-emerald-700 px-1.5 text-xs font-bold leading-5 text-white">A</span>
                      <span>{i.answer}</span>
                    </p>
                  ) : (
                    <button type="button" onClick={() => setEdit({ id: i.id, text: i.text, answer: '' })} className="mt-1.5 flex items-center gap-2 text-sm font-medium text-red-800 hover:underline">
                      <span className="rounded bg-red-100 px-1.5 text-xs font-bold leading-5 text-red-800">A</span> No answer yet — add it
                    </button>
                  ))}
                {kind === 'fact' && /\?\s*$/.test(i.text) && <p className="mt-1 text-sm font-medium text-red-800">This is a question — delete it here and add it under Customer questions.</p>}
                <span className={cn('mt-1.5 block w-fit rounded px-1.5 py-0.5 text-xs font-medium', SOURCE_CLS[i.source])}>{SOURCE_LABEL[i.source]}</span>
              </>
            )}
          </li>
        ))}
      </ul>
      {middle}
      <div className="mt-3 space-y-1.5 border-t border-line pt-3">
        <span className="block text-xs font-semibold text-ink/70">{kind === 'fact' ? 'New fact' : kind === 'question' ? 'New question' : 'New proof'}</span>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={2}
          maxLength={1000}
          placeholder={kind === 'fact' ? 'e.g. Fee ₹2,500 a month · Open 6 AM–10 PM · 4 certified trainers' : kind === 'question' ? 'e.g. Do you have female trainers?' : 'e.g. Priya: "Lost 6 kg in 3 months"'}
          className={field}
        />
        {kind === 'question' && (
          <>
            <span className="block text-xs font-semibold text-ink/70">Answer</span>
            <textarea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={3} maxLength={2000} placeholder="e.g. Yes — Coach Anita leads the 7 AM women-only batch. (Leave empty if you don’t know yet.)" className={field} />
          </>
        )}
        {warn && <p className="text-sm font-medium text-red-800">{warn}</p>}
        <div className="flex gap-2">
          <select value={source} onChange={(e) => setSource(e.target.value as Source)} className="rounded-lg border border-line bg-white px-2 text-sm text-ink" aria-label="Where it came from">
            {ADD_SOURCES.map((s) => (
              <option key={s} value={s}>
                From: {SOURCE_LABEL[s]}
              </option>
            ))}
          </select>
          <Button size="sm" icon={Plus} disabled={!text.trim()} onClick={add} className="flex-1">
            Add
          </Button>
        </div>
      </div>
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
    <div className="mt-3 border-t border-line pt-3">
      <p className="flex items-center gap-1.5 text-sm font-semibold text-ink">
        <ImageIcon className="size-4 text-brand-700" /> Photos ({linked.length})
      </p>
      <p className="mb-2 text-xs text-ink/70">Photos that show this service. Used first for this keyword’s posts, videos, blog and service page.</p>
      {linked.length > 0 && (
        <div className="mb-2 grid grid-cols-3 gap-2">
          {linked.map((i) => {
            const p = i.photo_id ? byId.get(i.photo_id) : undefined
            return (
              <div key={i.id} className="group relative aspect-square overflow-hidden rounded-lg border border-line bg-white" title={i.text}>
                {p ? <img src={p.url} alt={i.text} loading="lazy" className="size-full object-cover" /> : <span className="flex size-full items-center justify-center p-1 text-center text-xs text-ink/60">Photo</span>}
                <button onClick={() => unlink(i)} aria-label="Remove photo" className="absolute right-1 top-1 rounded-full bg-white/95 p-1 text-ink shadow hover:text-red-700">
                  <X className="size-3.5" />
                </button>
              </div>
            )
          })}
        </div>
      )}
      <div className="flex gap-2">
        <Button size="sm" variant="outline" icon={ImageIcon} onClick={() => setPicking(true)} disabled={!library.length} className="flex-1">
          Pick photos
        </Button>
        <label className={cn('inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-medium text-ink hover:bg-canvas', uploading > 0 && 'pointer-events-none opacity-60')}>
          {uploading > 0 ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />} {uploading > 0 ? `Uploading ${uploading}…` : 'Upload'}
          <input type="file" accept="image/*,.heic,.heif" multiple hidden onChange={(e) => upload(e.target.files)} />
        </label>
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
}) {
  const toast = useToast()
  const [v, setV] = useState<Row>(row)
  const [area, setArea] = useState('')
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
  const unanswered = of('question').filter((q) => !q.answer).length
  const ask = [
    !of('fact').length && 'Facts — ask the client for prices, timings, who does the work, equipment, certifications and results for this service.',
    !of('question').length && 'Customer questions — ask what customers usually ask on calls or WhatsApp about this service.',
    unanswered > 0 && `Answers — ${unanswered} customer question${unanswered === 1 ? ' has' : 's have'} no answer yet (needed for FAQs).`,
    !of('proof').length && !photoItems.length && 'Proof — no review or photo shows this service yet. Ask happy customers of this service for a review, or add photos of it.',
    !photoItems.length && of('proof').length > 0 && 'Photos — none linked to this service yet. Pick or upload photos that show it.',
  ].filter(Boolean) as string[]
  const listId = `cmap-${row.id}`

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <label className="text-xs font-semibold uppercase tracking-wide text-ink/60">Keyword</label>
          <input value={v.keyword} onChange={(e) => set('keyword', e.target.value)} maxLength={120} className="mt-0.5 w-full rounded-lg border border-transparent bg-transparent px-1 text-xl font-semibold text-ink outline-none hover:border-line focus:border-brand-500" />
        </div>
        <div className="flex items-center gap-2">
          {(emptyFields || filling) && (
            <Button size="sm" variant="outline" icon={filling ? Loader2 : Sparkles} disabled={filling} onClick={onFill}>
              {filling ? 'Filling from Google…' : 'Fill from Google'}
            </Button>
          )}
          <select value={v.priority} onChange={(e) => set('priority', e.target.value as Row['priority'])} className="rounded-lg border border-line bg-white px-2 py-1.5 text-sm text-ink" aria-label="Priority">
            <option value="high">High priority (about twice the content)</option>
            <option value="normal">Normal priority</option>
          </select>
          <button onClick={remove} aria-label="Remove row" className="rounded p-2 text-muted hover:bg-red-50 hover:text-red-700">
            <Trash2 className="size-5" />
          </button>
        </div>
      </div>

      <datalist id={`${listId}-cat`}>{options?.categories.map((c) => <option key={c} value={c} />)}</datalist>
      <datalist id={`${listId}-svc`}>{options?.services.map((c) => <option key={c} value={c} />)}</datalist>
      <datalist id={`${listId}-area`}>{options?.areas.map((c) => <option key={c} value={c} />)}</datalist>

      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <label className="block text-sm font-medium text-ink">
          Google category{!v.category.trim() && <Missing />}
          <input list={`${listId}-cat`} value={v.category} onChange={(e) => set('category', e.target.value)} className={cn(field, 'mt-1')} placeholder="e.g. Personal trainer" />
        </label>
        <label className="block text-sm font-medium text-ink">
          Google service{!v.gbp_service.trim() && <Missing />}
          <input list={`${listId}-svc`} value={v.gbp_service} onChange={(e) => set('gbp_service', e.target.value)} className={cn(field, 'mt-1')} placeholder="e.g. Personal training" />
          {v.gbp_service && options && options.services.length > 0 && !options.services.some((s) => s.toLowerCase() === v.gbp_service.trim().toLowerCase()) && (
            <span className="mt-1 block text-xs text-amber-900">Not on the Google profile yet — add it in Profile optimization → Services so they match.</span>
          )}
        </label>
        <label className="block text-sm font-medium text-ink">
          Website page{!v.page_url.trim() && <Missing />}
          <input value={v.page_url} onChange={(e) => set('page_url', e.target.value)} className={cn(field, 'mt-1')} placeholder="https://site.com/personal-training" />
        </label>
        <div className="text-sm font-medium text-ink md:col-span-2">
          Target areas <span className="font-normal text-ink/60">(2–5)</span>
          {!v.target_areas.length && <Missing />}
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {v.target_areas.map((a) => (
              <span key={a} className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-[15px] font-normal text-ink">
                {a}
                <button onClick={() => set('target_areas', v.target_areas.filter((x) => x !== a))} aria-label={`Remove ${a}`} className="rounded-full p-0.5 text-muted hover:text-ink">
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
                placeholder="Add an area + Enter"
                className="min-w-40 flex-1 rounded-lg border border-line bg-white px-3 py-1.5 text-[15px] font-normal text-ink outline-none focus:border-brand-500"
              />
            )}
          </div>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2">
          <label className="block text-sm font-medium text-ink">
            Button{!v.cta_label.trim() && <Missing />}
            <input value={v.cta_label} onChange={(e) => set('cta_label', e.target.value)} maxLength={40} className={cn(field, 'mt-1')} placeholder="Book" />
          </label>
          <label className="block text-sm font-medium text-ink">
            Button link
            <input value={v.cta_url} onChange={(e) => set('cta_url', e.target.value)} className={cn(field, 'mt-1')} placeholder="https://site.com/personal-training#book" />
          </label>
        </div>
      </div>
      {dirty && (
        <div className="mt-3 flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setV(row)}>
            Undo
          </Button>
          <Button size="sm" icon={saving ? Loader2 : Save} disabled={saving} onClick={save}>
            Save row
          </Button>
        </div>
      )}

      {ask.length > 0 && (
        <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-[15px] text-amber-950">
          <p className="font-semibold">Missing — add these when you have the answers:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {ask.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-4 grid gap-3 lg:grid-cols-3">
        <ItemList title="Facts" icon={CheckCircle2} hint="True details only the business knows: prices, timings, people, equipment, certifications, results." kind="fact" items={of('fact')} onAdd={addItem('fact')} onSave={saveItem} onDelete={deleteItem} />
        <ItemList title="Customer questions" icon={MessageCircleQuestion} hint="Real questions customers ask about this service (calls, WhatsApp, walk-ins). Add the answer to use it for FAQs." kind="question" items={of('question')} onAdd={addItem('question')} onSave={saveItem} onDelete={deleteItem} />
        <ItemList
          title="Proof"
          icon={Quote}
          hint="Reviews and results that mention this service."
          kind="proof"
          items={of('proof')}
          onAdd={addItem('proof')}
          onSave={saveItem}
          onDelete={deleteItem}
          middle={<PhotoProof businessId={businessId} rowId={row.id} linked={photoItems} library={library} onLibrary={onLibrary} onLinked={(added) => onChanged(row, [...items, ...added])} onUnlinked={(id) => onChanged(row, items.filter((i) => i.id !== id))} />}
          extra={
            <button onClick={findProof} disabled={finding} className="inline-flex items-center gap-1 text-sm font-medium text-brand-800 hover:underline disabled:opacity-50">
              {finding ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />} Find in reviews
            </button>
          }
        />
      </div>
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
    return { facts: n('fact'), questions: n('question'), proof: n('proof'), complete, confirmedAt }
  }, [rows, items])

  return (
    <div className="mx-auto max-w-7xl">
      <Link to="/business" className="mb-3 inline-flex items-center gap-1 text-sm font-medium text-brand-800 hover:underline">
        <ArrowLeft className="size-4" /> Business
      </Link>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-3xl">
          <h1 className="flex items-center gap-2 text-2xl font-semibold text-ink">
            <MapIcon className="size-6 text-brand-700" /> Content Map
          </h1>
          <p className="mt-1 text-[15px] text-ink/80">
            One row per target keyword, tied to a Google category, a Google service, a website page and the areas served. Posts, photos, FAQs, videos, review replies and pages are written from one row at a time — using its facts, customer questions and proof — and all point to
            that row’s website page.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {newKw === null ? (
            <Button variant="outline" icon={Plus} onClick={() => setNewKw('')} disabled={!rows || rows.length >= 8}>
              Add row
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
          <Card className="mb-5 flex flex-wrap items-center justify-between gap-4 p-4">
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-[15px] text-ink">
              <span>
                <b>{rows.length}</b> keyword{rows.length === 1 ? '' : 's'} <span className="text-ink/60">(5–8 recommended)</span>
              </span>
              <span>
                <b>{stats.complete}</b> of {rows.length} complete
              </span>
              <span>
                <b>{stats.facts}</b> facts · <b>{stats.questions}</b> questions · <b>{stats.proof}</b> proof
              </span>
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
          <div className="space-y-5">
            {rows.map((r) => (
              <RowCard
                key={r.id}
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
