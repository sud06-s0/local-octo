// src/components/site/FieldEditor.tsx
// Direct editing of one section of the site: text fields, lists (add / remove / move) and images
// (pick from the photo library or paste a link). Works on any JSON shape from SiteContent.

import { useState } from 'react'
import { ArrowDown, ArrowUp, ImagePlus, Plus, Trash2, X } from 'lucide-react'
import type { Img } from '../../lib/site/types'
import { cn } from '../../lib/utils'

// deno-lint-ignore no-explicit-any
type Any = any

const LABELS: Record<string, string> = {
  ctaLabel: 'Button text',
  paragraphs: 'Paragraphs',
  badges: 'Highlights',
  items: 'Items',
  places: 'Places',
  q: 'Question',
  a: 'Answer',
  url: 'Link',
  logoUrl: 'Logo',
  primary: 'Main colour',
  about: 'About text',
}
const label = (k: string) => LABELS[k] ?? k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())
const isImg = (v: Any) => v === null || (v && typeof v === 'object' && 'url' in v && 'alt' in v)
const LONG = ['subtitle', 'text', 'a', 'about', 'note', 'description']

export function ImagePicker({ value, library, onChange }: { value: Img | null; library: Img[]; onChange: (v: Img | null) => void }) {
  const [open, setOpen] = useState(false)
  const [link, setLink] = useState('')
  return (
    <div>
      <div className="flex items-center gap-2">
        {value?.url ? <img src={value.url} alt="" className="h-16 w-24 rounded-lg object-cover ring-1 ring-line" /> : <span className="flex h-16 w-24 items-center justify-center rounded-lg bg-canvas text-xs text-muted ring-1 ring-line">No image</span>}
        <button type="button" onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 rounded-lg border border-line bg-white px-2.5 py-1.5 text-sm text-ink hover:bg-canvas">
          <ImagePlus className="size-4" /> Change
        </button>
        {value && (
          <button type="button" onClick={() => onChange(null)} aria-label="Remove image" className="rounded p-1.5 text-muted hover:text-red-700">
            <X className="size-4" />
          </button>
        )}
      </div>
      {open && (
        <div className="mt-2 rounded-lg border border-line bg-white p-2">
          <div className="grid max-h-52 grid-cols-4 gap-1.5 overflow-y-auto">
            {library.map((i) => (
              <button
                key={i.url}
                type="button"
                onClick={() => (onChange(i), setOpen(false))}
                className={cn('overflow-hidden rounded-md ring-2', value?.url === i.url ? 'ring-brand-600' : 'ring-transparent hover:ring-brand-200')}
              >
                <img src={i.url} alt="" loading="lazy" className="aspect-square w-full object-cover" />
              </button>
            ))}
          </div>
          <div className="mt-2 flex gap-1.5">
            <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="…or paste an image link" className="h-9 min-w-0 flex-1 rounded-md border border-line px-2 text-sm" />
            <button
              type="button"
              disabled={!/^https:\/\//.test(link)}
              onClick={() => (onChange({ url: link.trim(), alt: value?.alt ?? '' }), setLink(''), setOpen(false))}
              className="rounded-md bg-brand-700 px-3 text-sm font-medium text-white disabled:opacity-50"
            >
              Use
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function blankLike(sample: Any): Any {
  if (typeof sample === 'string') return ''
  if (typeof sample === 'number') return 5
  if (isImg(sample)) return null
  if (Array.isArray(sample)) return []
  if (sample && typeof sample === 'object') return Object.fromEntries(Object.entries(sample).filter(([k]) => k !== 'src' && k !== 'added').map(([k, v]) => [k, blankLike(v)]))
  return ''
}

export function FieldEditor({ value, onChange, library, k = '' }: { value: Any; onChange: (v: Any) => void; library: Img[]; k?: string }) {
  if (k === 'image' || k === 'logoUrl' || isImg(value)) {
    if (k === 'logoUrl')
      return <ImagePicker value={value ? { url: value, alt: 'logo' } : null} library={library} onChange={(v) => onChange(v?.url ?? '')} />
    return <ImagePicker value={value} library={library} onChange={onChange} />
  }
  if (k === 'primary')
    return (
      <div className="flex items-center gap-2">
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#9b30d9'} onChange={(e) => onChange(e.target.value)} className="h-9 w-12 cursor-pointer rounded border border-line" />
        <button type="button" onClick={() => onChange('')} className="text-sm text-brand-800 hover:underline">
          Use template colour
        </button>
      </div>
    )
  if (typeof value === 'string') {
    const long = LONG.includes(k) || value.length > 90
    return long ? (
      <textarea value={value} onChange={(e) => onChange(e.target.value)} rows={Math.min(8, Math.max(3, Math.ceil(value.length / 60)))} className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm leading-relaxed outline-none focus:border-brand-500" />
    ) : (
      <input value={value} onChange={(e) => onChange(e.target.value)} className="h-9 w-full rounded-lg border border-line bg-white px-3 text-sm outline-none focus:border-brand-500" />
    )
  }
  if (typeof value === 'number' || value === null) {
    const rating = k === 'rating'
    return (
      <input
        type="number"
        min={rating ? 1 : 0}
        max={rating ? 5 : undefined}
        step={rating ? 0.1 : 1}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
        className="h-9 w-28 rounded-lg border border-line px-2 text-sm"
      />
    )
  }
  if (Array.isArray(value)) {
    const sample = value[0] ?? (k === 'images' ? null : k === 'paragraphs' || k === 'badges' || k === 'places' ? '' : {})
    const move = (i: number, d: number) => {
      const next = [...value]
      const [x] = next.splice(i, 1)
      next.splice(i + d, 0, x)
      onChange(next)
    }
    return (
      <div className="space-y-2">
        {value.map((item, i) => (
          <div key={i} className={cn('rounded-lg', typeof item === 'object' && item && !isImg(item) ? 'border border-line bg-canvas/60 p-2.5' : '')}>
            <div className="flex items-start gap-1.5">
              <div className="min-w-0 flex-1">
                <FieldEditor value={item} k={k === 'images' ? 'image' : k === 'paragraphs' ? 'text' : ''} library={library} onChange={(v) => onChange(value.map((x, j) => (j === i ? v : x)))} />
              </div>
              <div className="flex shrink-0 flex-col">
                <button type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up" className="rounded p-1 text-muted hover:text-ink disabled:opacity-30">
                  <ArrowUp className="size-3.5" />
                </button>
                <button type="button" disabled={i === value.length - 1} onClick={() => move(i, 1)} aria-label="Move down" className="rounded p-1 text-muted hover:text-ink disabled:opacity-30">
                  <ArrowDown className="size-3.5" />
                </button>
                <button type="button" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label="Remove" className="rounded p-1 text-muted hover:text-red-700">
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            </div>
          </div>
        ))}
        <button
          type="button"
          onClick={() => onChange([...value, k === 'images' ? library[0] ?? null : blankLike(sample)].filter((x) => x !== null || k !== 'images'))}
          className="inline-flex items-center gap-1 text-sm font-medium text-brand-800 hover:underline"
        >
          <Plus className="size-4" /> Add
        </button>
      </div>
    )
  }
  if (value && typeof value === 'object') {
    return (
      <div className="space-y-3">
        {Object.entries(value).map(([key, v]) => {
          if (key === 'lat' || key === 'lng' || key === 'src' || key === 'added' || key === 'cards' || key === 'cardOrder') return null // src / added: items that update by themselves
          const field = <FieldEditor value={v} k={key} library={library} onChange={(nv) => onChange({ ...value, [key]: nv })} />
          return (
            <div key={key}>
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">{label(key)}</p>
              {field}
            </div>
          )
        })}
      </div>
    )
  }
  return null
}
