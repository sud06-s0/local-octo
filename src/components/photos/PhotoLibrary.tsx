// src/components/photos/PhotoLibrary.tsx
// Photo library with Image SEO & geotagging, shown on Automation → Upload Images (agency only while in testing).
// AI description, SEO file name and geotag per photo, optional upload to the Google Business Profile, automatic mode
// (cron every minute; batch size and gap from Rules → Photos), and bulk actions: optimize selected / all waiting / failed, download, delete.

import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, ChevronLeft, ChevronRight, CloudUpload, Download, FileImage, Loader2, MapPin, Pencil, RefreshCw, Save, Sparkles, Trash2, X, AlertCircle } from 'lucide-react'
import { Button, Card, Textarea, Toggle } from '../ui/primitives'
import { useStore } from '../../store/AppStore'
import { useToast } from '../ui/Toast'
import { db, invokeFn } from '../../lib/supabase'
import { cn } from '../../lib/utils'
import { removeFiles } from '../../lib/storage'
import { DEFAULT_LOGIC, useLogic } from '../../lib/logic'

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
  gbp_uploaded_at: string | null
  status: 'new' | 'posted'
  created_at: string
}
interface Settings {
  auto?: boolean
  uploadToGoogle?: boolean
  /** automatic mode: photos uploaded to Google per week (default 2) */
  perWeek?: number
}

const COLS = 'id, url, path, source, seo_description, seo_filename, seo_path, seo_url, geo_lat, geo_lng, optimized_at, gbp_uploaded_media, gbp_uploaded_at, status, seo_error, created_at'
const fmt = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

const CHUNK = 6 // photos per request while optimizing in bulk
type Filter = 'all' | 'waiting' | 'optimized' | 'failed' | 'google'
const isWaiting = (p: Photo) => !p.optimized_at && !p.seo_error
const isFailed = (p: Photo) => !p.optimized_at && !!p.seo_error
const onGoogle = (p: Photo) => p.source === 'gbp' || !!p.gbp_uploaded_media
const matches: Record<Filter, (p: Photo) => boolean> = { all: () => true, waiting: isWaiting, optimized: (p) => !!p.optimized_at, failed: isFailed, google: onGoogle }
const folderOf = (path: string) => path.replace(/^r2:/, '').split('/')[0]

/** Saves the photo (the optimized copy when there is one) to the computer. */
async function downloadPhoto(p: Photo) {
  const res = await fetch(p.seo_url || p.url)
  if (!res.ok) throw new Error(`Could not download (${res.status})`)
  const a = document.createElement('a')
  a.href = URL.createObjectURL(await res.blob())
  a.download = p.seo_filename || p.path.split('/').pop() || 'photo.jpg'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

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
    await removeFiles(folderOf(p.path), [p.path, p.seo_path])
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
            {p.gbp_uploaded_at && ` · ${fmt(p.gbp_uploaded_at)}`}
          </p>
          {p.seo_error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{p.seo_error}</p>}
          <Button variant="outline" className="w-full" icon={busy === 'redo' ? Loader2 : p.optimized_at ? RefreshCw : Sparkles} onClick={redo} disabled={!!busy}>
            {p.optimized_at ? 'Optimize again' : 'Optimize this photo'}
          </Button>
          <Button variant="outline" className="w-full" icon={Download} onClick={() => downloadPhoto(p).catch(() => window.open(p.url, '_blank'))}>
            Download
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

/** refresh: change it to reload the list (after uploading or importing photos). */
/** settingsOnly (Automation → Upload Images): just the settings; the photos, their status and bulk actions are on the
 *  photo upload page. */
export function PhotoLibrary({ refresh, settingsOnly = false }: { refresh: number; settingsOnly?: boolean }) {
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
  const [openId, setOpenId] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [progress, setProgress] = useState<{ done: number; failed: number; total: number } | null>(null)
  const [busy, setBusy] = useState<'' | 'delete' | 'download'>('')
  const stop = useRef(false)
  const current = useRef(activeBusinessId)
  current.current = activeBusinessId

  const load = useCallback(async () => {
    if (!activeBusinessId) return
    const [p, b] = await Promise.all([
      db().from('business_photos').select(COLS).eq('business_id', activeBusinessId).order('created_at', { ascending: false }).limit(500),
      db().from('businesses').select('image_seo').eq('id', activeBusinessId).maybeSingle(),
    ])
    if (current.current !== activeBusinessId) return // switched business meanwhile
    if (p.error) toast(/seo_|gbp_uploaded/.test(p.error.message) ? 'Run the SQL for Image SEO first' : p.error.message, 'error')
    setPhotos((p.data ?? []) as Photo[])
    setSettings((b.data?.image_seo ?? {}) as Settings)
    setSavedSettings((b.data?.image_seo ?? {}) as Settings)
    setLoading(false)
  }, [activeBusinessId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (mode !== 'live') return setLoading(false)
    setLoading(true)
    setPicked(new Set())
    setOpenId(null)
    setFilter('all')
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
    return () => {
      stop.current = true // leaving the page or switching business ends a bulk run after the photos already sent
    }
  }, [mode, load]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (refresh && mode === 'live') void load()
  }, [refresh]) // eslint-disable-line react-hooks/exhaustive-deps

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

  /** Optimizes these photos a few at a time, showing progress. */
  const optimize = async (list: Photo[]) => {
    const businessId = activeBusinessId
    if (!businessId || !list.length || progress) return
    const toGoogle = settings.uploadToGoogle ? list.filter((p) => !onGoogle(p)).length : 0
    const again = list.filter((p) => p.optimized_at).length
    const notes = [
      toGoogle ? `${toGoogle} will also go onto the Google profile straight away, because "Upload to Google Business Profile" is on.` : '',
      again ? `${again} already optimized: their descriptions will be written again.` : '',
    ].filter(Boolean)
    if ((list.length > 1 || toGoogle) && !window.confirm([`Optimize ${list.length} photo${list.length === 1 ? '' : 's'}?`, ...notes].join('\n\n'))) return
    stop.current = false
    let done = 0
    let failed = 0
    setProgress({ done, failed, total: list.length })
    try {
      for (let i = 0; i < list.length && !stop.current; i += CHUNK) {
        const r = await invokeFn<{ optimized: number; failed: number }>('image-seo', { action: 'optimize', businessId, photoIds: list.slice(i, i + CHUNK).map((p) => p.id) })
        done += r.optimized
        failed += r.failed
        if (current.current !== businessId) return
        setProgress({ done, failed, total: list.length })
        await load()
      }
      setPicked(new Set())
      toast(`Optimized ${done} of ${list.length} photo${list.length === 1 ? '' : 's'}${failed ? ` · ${failed} failed` : ''}`, failed && !done ? 'error' : 'success')
    } catch (e) {
      toast(`${done ? `Optimized ${done}, then stopped: ` : ''}${e instanceof Error ? e.message : 'Could not optimize'}`, 'error')
      if (current.current === businessId) await load()
    } finally {
      setProgress(null)
    }
  }

  const removeMany = async (list: Photo[]) => {
    if (!list.length || !window.confirm(`Delete ${list.length} photo${list.length === 1 ? '' : 's'} from the library? This can't be undone. Photos already on Google stay on Google.`)) return
    setBusy('delete')
    try {
      for (let i = 0; i < list.length; i += 20) {
        const part = list.slice(i, i + 20)
        await removeFiles(folderOf(part[0].path), part.flatMap((p) => [p.path, p.seo_path]))
        const { error } = await db().from('business_photos').delete().in('id', part.map((p) => p.id))
        if (error) throw new Error(error.message)
      }
      toast(`Deleted ${list.length} photo${list.length === 1 ? '' : 's'}`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not delete', 'error')
    } finally {
      setPicked(new Set())
      setBusy('')
      void load()
    }
  }

  const downloadMany = async (list: Photo[]) => {
    setBusy('download')
    let bad = 0
    for (const p of list) {
      await downloadPhoto(p).catch(() => bad++)
      await new Promise((r) => setTimeout(r, 300)) // browsers drop downloads started all at once
    }
    setBusy('')
    if (bad) toast(`${bad} photo${bad === 1 ? '' : 's'} could not be downloaded`, 'error')
  }

  if (mode !== 'live') return null

  const count = (f: Filter) => photos.filter(matches[f]).length
  const waiting = photos.filter(isWaiting)
  const failedList = photos.filter(isFailed)
  const shown = photos.filter(matches[filter])
  const selected = photos.filter((p) => picked.has(p.id))
  const allShownPicked = shown.length > 0 && shown.every((p) => picked.has(p.id))
  const toggle = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const locked = !!progress || !!busy
  const openIndex = photos.findIndex((p) => p.id === openId)
  const tabs: [Filter, string][] = [
    ['all', 'All'],
    ['waiting', 'Not optimized'],
    ['optimized', 'Optimized'],
    ['failed', 'Failed'],
    ['google', 'On Google'],
  ]

  return (
    <section>
      <h2 className="text-lg font-semibold text-ink">Image SEO &amp; Geotags</h2>
      <p className="mb-4 mt-1 text-[15px] text-ink/70">AI reads each photo and adds a keyword-friendly description, an SEO file name and the business location (geotag).</p>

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
                {L.photos.weekMix === 'random' ? `${L.photos.minPerWeek}–${L.photos.maxPerWeek} a week, a different number each week` : `${L.photos.perWeek} a week`}, oldest optimized first, from {L.photos.hour % 12 || 12} {L.photos.hour < 12 ? 'AM' : 'PM'}; a missed day is made up later that week. Shown on the Calendar. Set for all businesses in Settings → Rules → Photos. Optimizing by hand still uploads straight away.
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
        {!settingsOnly && (
        <div className="flex flex-col gap-3 px-6 py-5 sm:flex-row sm:items-center sm:justify-between">
          {progress ? (
            <div className="min-w-0 flex-1" role="status">
              <p className="mb-2 text-sm font-medium text-ink">
                Optimizing {progress.done + progress.failed} of {progress.total}
                {progress.failed ? ` · ${progress.failed} failed` : ''}. Keep this page open.
              </p>
              <div className="h-2 overflow-hidden rounded-full bg-[#ececf1]">
                <div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${Math.max(3, ((progress.done + progress.failed) / progress.total) * 100)}%` }} />
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted">
              <span className="text-lg font-semibold text-ink">{count('optimized')}</span> of {photos.length} photos optimized{waiting.length ? ` · ${waiting.length} waiting` : ''}
              {failedList.length ? ` · ${failedList.length} failed` : ''}
            </p>
          )}
          <div className="flex shrink-0 flex-wrap gap-2">
            {progress ? (
              <Button variant="outline" icon={X} onClick={() => (stop.current = true)}>
                Stop
              </Button>
            ) : (
              <>
                {failedList.length > 0 && (
                  <Button variant="outline" icon={RefreshCw} onClick={() => optimize(failedList)} disabled={locked}>
                    Retry {failedList.length} failed
                  </Button>
                )}
                <Button icon={Sparkles} onClick={() => optimize(waiting)} disabled={locked || !waiting.length}>
                  {waiting.length ? `Optimize all ${waiting.length} waiting` : 'All optimized'}
                </Button>
              </>
            )}
          </div>
        </div>
        )}
      </Card>

      {!settingsOnly && (
        <>
      <h2 className="mb-3 text-lg font-semibold text-ink">
        Photos <span className="text-base font-normal text-muted">({photos.length})</span>
      </h2>
      {photos.length > 0 && (
        <>
          <div className="mb-3 flex flex-wrap gap-2">
            {tabs.map(([f, label]) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                onClick={() => (setFilter(f), setPicked(new Set()))}
                className={cn('rounded-full border px-3.5 py-1.5 text-sm font-medium', filter === f ? 'border-brand-700 bg-brand-700 text-white' : 'border-line bg-white text-ink hover:bg-canvas')}
              >
                {label} ({count(f)})
              </button>
            ))}
          </div>
          <div className="sticky top-[86px] z-20 mb-4 flex min-h-[58px] flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-white px-4 py-2.5 shadow-sm">
            <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-ink">
              <input type="checkbox" className="size-4 accent-brand-700" checked={allShownPicked} disabled={locked || !shown.length} onChange={() => setPicked(allShownPicked ? new Set() : new Set(shown.map((p) => p.id)))} />
              Select all {shown.length}
            </label>
            <span className="text-sm text-muted">{selected.length ? `${selected.length} selected` : 'Tick photos to work on several at once'}</span>
            {selected.length > 0 && (
              <div className="ml-auto flex flex-wrap gap-2">
                <Button size="sm" icon={progress ? Loader2 : Sparkles} onClick={() => optimize(selected)} disabled={locked}>
                  Optimize
                </Button>
                <Button size="sm" variant="outline" icon={busy === 'download' ? Loader2 : Download} onClick={() => downloadMany(selected)} disabled={locked}>
                  Download
                </Button>
                <Button size="sm" variant="danger" icon={busy === 'delete' ? Loader2 : Trash2} onClick={() => removeMany(selected)} disabled={locked}>
                  Delete
                </Button>
              </div>
            )}
          </div>
        </>
      )}

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-brand-700" />
        </div>
      ) : shown.length ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {shown.map((p) => (
            <div key={p.id} className={cn('group relative flex flex-col overflow-hidden rounded-xl border bg-white shadow-[0_1px_3px_rgba(16,24,40,0.05)]', picked.has(p.id) ? 'border-brand-600 ring-2 ring-brand-500' : 'border-black/[0.04]')}>
              <label className="absolute right-2 top-2 z-10 flex size-8 cursor-pointer items-center justify-center rounded-lg bg-white/95 shadow">
                <input type="checkbox" className="size-4 accent-brand-700" aria-label={`Select ${p.seo_filename ?? 'photo'}`} checked={picked.has(p.id)} disabled={locked} onChange={() => toggle(p.id)} />
              </label>
              <button type="button" onClick={() => setOpenId(p.id)} className="flex flex-1 flex-col text-left">
                <div className="relative w-full">
                  <img src={p.seo_url || p.url} alt="" loading="lazy" className="aspect-square w-full object-cover transition group-hover:opacity-90" />
                  <span
                    className={cn(
                      'absolute left-2 top-2 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold shadow-sm',
                      p.optimized_at ? 'bg-emerald-700 text-white' : p.seo_error ? 'bg-red-600 text-white' : 'bg-amber-400 text-amber-950',
                    )}
                  >
                    {p.optimized_at ? <CheckCircle2 className="size-3.5" /> : <AlertCircle className="size-3.5" />}
                    {p.optimized_at ? 'Optimized' : p.seo_error ? 'Failed' : 'Not yet'}
                  </span>
                </div>
                <div className="px-3 py-2.5">
                  <p className="line-clamp-2 min-h-[2.5em] text-xs leading-[1.25] text-muted">{p.seo_description || p.seo_error || 'Not optimized yet'}</p>
                  <p className="mt-1.5 text-xs font-medium text-ink/70">
                    {onGoogle(p) ? `On Google${p.gbp_uploaded_at ? ` · ${fmt(p.gbp_uploaded_at)}` : ''}` : `${p.status === 'posted' ? 'Posted' : p.source === 'link' ? 'From link' : 'Uploaded'} · ${fmt(p.created_at)}`}
                  </p>
                </div>
              </button>
            </div>
          ))}
        </div>
      ) : (
        <Card className="p-10 text-center text-muted">{photos.length ? 'No photos here.' : 'No photos yet. Use the upload link on a phone or drag photos in.'}</Card>
      )}

      {openIndex >= 0 && activeBusinessId && (
        <Viewer
          businessId={activeBusinessId}
          photos={photos}
          index={openIndex}
          onIndex={(i) => setOpenId(photos[i]?.id ?? null)}
          onClose={() => setOpenId(null)}
          onChange={(np) => setPhotos((cur) => cur.map((x) => (x.id === np.id ? np : x)))}
          onDelete={(id) => {
            const next = photos[openIndex + 1] ?? photos[openIndex - 1]
            setPhotos((cur) => cur.filter((x) => x.id !== id))
            setPicked((cur) => new Set([...cur].filter((x) => x !== id)))
            setOpenId(next?.id ?? null)
          }}
        />
      )}
        </>
      )}
    </section>
  )
}
