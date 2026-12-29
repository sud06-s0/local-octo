// src/pages/ImageSeo.tsx
// Image SEO & geotagging (agency only while in testing): AI description, SEO file name and geotag for each
// library photo, optional upload to the Google Business Profile, and an automatic mode (cron every minute; batch size and gap from Rules → Photos).

import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { CheckCircle2, ChevronLeft, ChevronRight, CloudUpload, FileImage, Loader2, MapPin, Pencil, RefreshCw, Save, Sparkles, Trash2, X, AlertCircle } from 'lucide-react'
import { Button, Card, PageHeader, Textarea, Toggle } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { useToast } from '../components/ui/Toast'
import { db, invokeFn } from '../lib/supabase'
import { cn } from '../lib/utils'
import { removeFiles } from '../lib/storage'
import { DEFAULT_LOGIC, useLogic } from '../lib/logic'

interface Photo {
  id: string
  url: string
  path: string
  source: 'app' | 'link' | 'gbp'
  seo_description: string | null
  seo_filename: string | null
  seo_path: string | null
  seo_url: string | null
  geo_lat: number | null
  geo_lng: number | null
  optimized_at: string | null
  gbp_uploaded_media: string | null
  seo_error: string | null
  created_at: string
}
interface Settings {
  auto?: boolean
  uploadToGoogle?: boolean
  /** automatic mode: photos uploaded to Google per week (default 2) */
  perWeek?: number
}

const COLS = 'id, url, path, source, seo_description, seo_filename, seo_path, seo_url, geo_lat, geo_lng, optimized_at, gbp_uploaded_media, seo_error, created_at'
const fmt = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

function Viewer({ businessId, photos, index, onIndex, onClose, onChange, onDelete }: { businessId: string; photos: Photo[]; index: number; onIndex: (i: number) => void; onClose: () => void; onChange: (p: Photo) => void; onDelete: (id: string) => void }) {
  const toast = useToast()
  const p = photos[index]
  const [text, setText] = useState(p?.seo_description ?? '')
  const [busy, setBusy] = useState('')
  useEffect(() => setText(p?.seo_description ?? ''), [p?.id, p?.seo_description])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'TEXTAREA') return
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowRight' && index < photos.length - 1) onIndex(index + 1)
      if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, photos.length, onClose, onIndex])
  if (!p) return null

  const reload = async () => {
    const { data } = await db().from('business_photos').select(COLS).eq('id', p.id).single()
    if (data) onChange(data as Photo)
  }
  const save = async () => {
    setBusy('save')
    try {
      const r = await invokeFn<{ note: string | null }>('image-seo', { action: 'save', photoId: p.id, description: text })
      toast(r.note ?? 'Description saved', r.note ? 'error' : 'success')
      await reload()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save', 'error')
    } finally {
      setBusy('')
    }
  }
  const redo = async () => {
    setBusy('redo')
    try {
      const r = await invokeFn<{ results: { ok: boolean; error?: string }[] }>('image-seo', { action: 'optimize', businessId, photoIds: [p.id] })
      if (r.results?.[0] && !r.results[0].ok) toast(r.results[0].error ?? 'Failed', 'error')
      await reload()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not optimize', 'error')
    } finally {
      setBusy('')
    }
  }
  const remove = async () => {
    if (!window.confirm('Delete this photo from the library?')) return
    await removeFiles(p.path.replace(/^r2:/, '').split('/')[0], [p.path, p.seo_path])
    const { error } = await db().from('business_photos').delete().eq('id', p.id)
    if (error) return toast(error.message, 'error')
    onDelete(p.id)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4" role="dialog" aria-modal="true">
      <span className="absolute left-4 top-3 text-sm font-medium text-white">
        {index + 1} of {photos.length}
      </span>
      <button onClick={onClose} aria-label="Close" className="absolute right-4 top-3 rounded-full bg-white/10 p-2 text-white hover:bg-white/20">
        <X className="size-5" />
      </button>
      {index > 0 && (
        <button onClick={() => onIndex(index - 1)} aria-label="Previous" className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full p-2 text-white hover:bg-white/10">
          <ChevronLeft className="size-7" />
        </button>
      )}
      {index < photos.length - 1 && (
        <button onClick={() => onIndex(index + 1)} aria-label="Next" className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-2 text-white hover:bg-white/10">
          <ChevronRight className="size-7" />
        </button>
      )}
      <div className="flex max-h-full w-full max-w-6xl flex-col items-center gap-4 lg:flex-row">
        <img src={p.seo_url || p.url} alt={p.seo_description ?? ''} className="max-h-[55vh] min-w-0 flex-1 object-contain lg:max-h-[85vh]" />
        <div className="w-full max-w-sm shrink-0 space-y-3 rounded-2xl bg-white p-5">
          {p.optimized_at ? (
            <p className="flex items-center gap-1.5 text-sm font-medium text-emerald-700">
              <CheckCircle2 className="size-4" /> Optimized {fmt(p.optimized_at)}
            </p>
          ) : (
            <p className="text-sm font-medium text-amber-700">Not optimized yet</p>
          )}
          <div>
            <p className="mb-1 flex items-center gap-1.5 text-sm font-medium text-ink">
              <Pencil className="size-3.5 text-brand-700" /> Description for Google
            </p>
            <Textarea value={text} rows={4} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder="Optimize the photo to write one, or type your own" />
            {text.trim() && text !== (p.seo_description ?? '') && (
              <div className="mt-1.5 flex justify-end">
                <Button size="sm" icon={busy === 'save' ? Loader2 : undefined} onClick={save} disabled={!!busy}>
                  Save
                </Button>
              </div>
            )}
          </div>
          {p.seo_filename && (
            <a href={p.seo_url ?? '#'} target="_blank" rel="noreferrer" className="flex items-start gap-1.5 break-all text-sm text-muted hover:text-ink">
              <FileImage className="mt-0.5 size-4 shrink-0" /> {p.seo_filename}
            </a>
          )}
          {p.geo_lat != null && p.geo_lng != null && (
            <p className="flex items-center gap-1.5 text-sm text-muted">
              <MapPin className="size-4 shrink-0" /> {p.geo_lat.toFixed(4)}° N, {p.geo_lng.toFixed(4)}° E
            </p>
          )}
          <p className="flex items-center gap-1.5 text-sm text-muted">
            <CloudUpload className="size-4 shrink-0" />
            {p.source === 'gbp' ? 'Came from the Google profile' : p.gbp_uploaded_media ? 'Uploaded to Google' : 'Not on Google yet'}
          </p>
          {p.seo_error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{p.seo_error}</p>}
          <Button variant="outline" className="w-full" icon={busy === 'redo' ? Loader2 : p.optimized_at ? RefreshCw : Sparkles} onClick={redo} disabled={!!busy}>
            {p.optimized_at ? 'Optimize again' : 'Optimize this photo'}
          </Button>
          <Button variant="danger" className="w-full" icon={Trash2} onClick={remove} disabled={!!busy}>
            Delete photo
          </Button>
          <p className="text-center text-xs text-muted">Use ← → to flip through · Esc to close</p>
        </div>
      </div>
    </div>
  )
}

export default function ImageSeo() {
  const { mode, activeBusinessId } = useStore()
  const { logic } = useLogic(activeBusinessId)
  const L = logic?.merged ?? DEFAULT_LOGIC
  const toast = useToast()
  const [photos, setPhotos] = useState<Photo[]>([])
  const [settings, setSettings] = useState<Settings>({})
  // What is saved now (the Save button is on when the choices differ from it)
  const [savedSettings, setSavedSettings] = useState<Settings>({})
  const [savingSettings, setSavingSettings] = useState(false)
  const [loading, setLoading] = useState(true)
  const [running, setRunning] = useState(false)
  const [open, setOpen] = useState<number | null>(null)

  const load = useCallback(async () => {
    if (!activeBusinessId) return
    const [p, b] = await Promise.all([
      db().from('business_photos').select(COLS).eq('business_id', activeBusinessId).order('created_at', { ascending: false }).limit(300),
      db().from('businesses').select('image_seo').eq('id', activeBusinessId).maybeSingle(),
    ])
    if (p.error) toast(p.error.message.includes('seo_') ? 'Run the SQL for Image SEO first' : p.error.message, 'error')
    setPhotos((p.data ?? []) as Photo[])
    setSettings((b.data?.image_seo ?? {}) as Settings)
    setSavedSettings((b.data?.image_seo ?? {}) as Settings)
    setLoading(false)
  }, [activeBusinessId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (mode !== 'live') return setLoading(false)
    setLoading(true)
    void load().then(() =>
      // Mark photos that were already optimized before (Google description, or geotag + description in the file)
      invokeFn<{ alreadyOptimized: number }>('image-seo', { action: 'scan', businessId: activeBusinessId })
        .then((r) => {
          if (r.alreadyOptimized) {
            toast(`${r.alreadyOptimized} photo${r.alreadyOptimized === 1 ? ' was' : 's were'} already optimized`)
            void load()
          }
        })
        .catch(() => {}),
    )
  }, [mode, load]) // eslint-disable-line react-hooks/exhaustive-deps

  // Choices change here; Save writes both (automatic + upload to Google) together
  const setSetting = (k: keyof Settings, on: boolean | number) => setSettings((cur) => ({ ...cur, [k]: on }))
  const settingsDirty = !!settings.auto !== !!savedSettings.auto || !!settings.uploadToGoogle !== !!savedSettings.uploadToGoogle

  const saveSettings = async () => {
    if (!activeBusinessId) return
    setSavingSettings(true)
    // Read the saved settings again and change only these two, so other image settings aren't overwritten
    const { data: cur, error: readErr } = await db().from('businesses').select('image_seo').eq('id', activeBusinessId).maybeSingle()
    const next = { ...((cur?.image_seo ?? {}) as Settings), auto: !!settings.auto, uploadToGoogle: !!settings.uploadToGoogle }
    const { data: saved, error } = readErr ? { data: null, error: readErr } : await db().from('businesses').update({ image_seo: next }).eq('id', activeBusinessId).select('image_seo')
    setSavingSettings(false)
    if (error || !saved?.length) return toast(error?.message ?? "Not saved — this login can't change this business's settings", 'error')
    const stored = (saved[0].image_seo ?? {}) as Settings
    setSettings(stored)
    setSavedSettings(stored)
    toast('Saved')
  }

  const runBatch = async () => {
    if (!activeBusinessId) return
    setRunning(true)
    try {
      const r = await invokeFn<{ optimized: number; failed: number }>('image-seo', { action: 'optimize', businessId: activeBusinessId })
      toast(r.optimized || r.failed ? `Optimized ${r.optimized} photo${r.optimized === 1 ? '' : 's'}${r.failed ? ` · ${r.failed} failed` : ''}` : 'All photos are already optimized', r.failed && !r.optimized ? 'error' : 'success')
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not optimize', 'error')
    } finally {
      setRunning(false)
    }
  }

  if (mode !== 'live') {
    return <PageHeader className="[&_h1]:text-[20px]" title="Image SEO & Geotagging" subtitle="Works once Supabase is connected" />
  }

  const done = photos.filter((p) => p.optimized_at).length
  const waiting = photos.filter((p) => !p.optimized_at && !p.seo_error).length

  return (
    <div className="w-full">
      <PageHeader
        className="[&_h1]:text-[20px]"
        title="Image SEO & Geotagging"
        subtitle="Each photo is read by AI and gets a keyword-friendly description, an SEO file name and the business location (geotag), then can go to the Google Business Profile."
      />

      <Card className="mb-8 divide-y divide-line p-0">
        <div className="m-5 rounded-xl bg-brand-700 p-5 text-white">
          <p className="flex items-center gap-2 font-medium">
            <Sparkles className="size-5" /> Should new photos be optimized automatically?
          </p>
          <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-[15px]">
            <input type="radio" name="seo-auto" checked={!!settings.auto} onChange={() => setSetting('auto', true)} className="mt-1 size-4 accent-white" />
            <span>
              Yes, optimize them for me
              <span className="block text-sm text-white/85">One uploaded photo a day is described, renamed and geotagged, oldest first. Optimizing by hand below has no limit.</span>
            </span>
          </label>
          <label className="mt-2 flex cursor-pointer items-center gap-2.5 text-[15px]">
            <input type="radio" name="seo-auto" checked={!settings.auto} onChange={() => setSetting('auto', false)} className="size-4 accent-white" />
            No, I'll run it myself
          </label>
        </div>
        <div className="flex items-center justify-between gap-4 px-6 py-5">
          <div>
            <p className="font-medium text-ink">Upload to Google Business Profile</p>
            <p className="text-sm text-muted">Optimized photos are added to the profile's photos with their description (once each). Photos imported from Google are skipped.</p>
          </div>
          <Toggle checked={!!settings.uploadToGoogle} onChange={(on) => setSetting('uploadToGoogle', on)} label="Upload to Google" />
        </div>
        {settings.auto && settings.uploadToGoogle && (
          <div className="flex flex-col gap-2 px-6 py-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium text-ink">How often a photo goes up to Google</p>
              <p className="text-sm text-ink/70">
                {L.photos.weekMix === 'random' ? `${L.photos.minPerWeek}–${L.photos.maxPerWeek} a week, a different number each week` : `${L.photos.perWeek} a week`}, oldest optimized first, from {L.photos.hour % 12 || 12} {L.photos.hour < 12 ? 'AM' : 'PM'}. A missed day is made up later that week. Set for all businesses in Settings → Rules → Photos. Optimizing by hand still uploads straight away.
              </p>
            </div>
          </div>
        )}
        <div className="flex items-center justify-end gap-3 px-6 py-4">
          {settingsDirty && <span className="text-sm text-amber-700">Changes not saved</span>}
          <Button icon={savingSettings ? Loader2 : Save} onClick={saveSettings} disabled={!settingsDirty || savingSettings}>
            {savingSettings ? 'Saving…' : settingsDirty ? 'Save' : 'Saved'}
          </Button>
        </div>
        <div className="flex flex-col gap-3 px-6 py-5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted">
            <span className="text-lg font-semibold text-ink">{done}</span> of {photos.length} photos optimized{waiting ? ` · ${waiting} waiting` : ''} ·{' '}
            <Link to="/automation/images" className="font-medium text-brand-800 hover:underline">
              Add photos
            </Link>
          </p>
          <Button icon={running ? Loader2 : Sparkles} onClick={runBatch} disabled={running || !waiting}>
            {running ? 'Optimizing…' : 'Optimize next 8 photos'}
          </Button>
        </div>
      </Card>

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-brand-700" />
        </div>
      ) : photos.length ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {photos.map((p, i) => (
            <button key={p.id} onClick={() => setOpen(i)} className="group flex flex-col overflow-hidden rounded-xl border border-black/[0.04] bg-white text-left shadow-[0_1px_3px_rgba(16,24,40,0.05)]">
              <div className="relative">
                <img src={p.seo_url || p.url} alt="" loading="lazy" className="aspect-square w-full object-cover transition group-hover:opacity-90" />
                <span
                  className={cn(
                    'absolute left-2 top-2 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold shadow-sm',
                    p.optimized_at ? 'bg-emerald-600 text-white' : p.seo_error ? 'bg-red-600 text-white' : 'bg-amber-400 text-amber-950',
                  )}
                >
                  {p.optimized_at ? <CheckCircle2 className="size-3.5" /> : <AlertCircle className="size-3.5" />}
                  {p.optimized_at ? 'Optimized' : p.seo_error ? 'Failed' : 'Not yet'}
                </span>
              </div>
              <div className="px-3 py-2.5">
                <p className="line-clamp-2 min-h-[2.5em] text-xs leading-[1.25] text-muted">{p.seo_description || p.seo_error || 'Not optimized yet'}</p>
              </div>
            </button>
          ))}
        </div>
      ) : (
        <Card className="p-10 text-center text-muted">No photos yet.</Card>
      )}

      {open !== null && photos[open] && activeBusinessId && (
        <Viewer
          businessId={activeBusinessId}
          photos={photos}
          index={open}
          onIndex={setOpen}
          onClose={() => setOpen(null)}
          onChange={(np) => setPhotos((cur) => cur.map((x) => (x.id === np.id ? np : x)))}
          onDelete={(id) => {
            setPhotos((cur) => cur.filter((x) => x.id !== id))
            setOpen((o) => (o === null ? null : Math.max(0, Math.min(o, photos.length - 2))))
          }}
        />
      )}
    </div>
  )
}
