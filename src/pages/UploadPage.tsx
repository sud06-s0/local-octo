// src/pages/UploadPage.tsx
// Public photo upload page: /upload/<review link name> (or <public_key>, older links). No login — the link password unlocks it.
// Left: upload box (choose files / drag & drop / take photo on phones). Right: the business's photos —
// "Waiting to go to your Google profile" and "On your Google profile" (photo-upload action=list), click one to see it
// bigger with its description. Photos are shrunk on the phone (max 2400px JPEG) before upload so they go fast on mobile data.
// Clients (anyone with the link + password): upload, and see what's waiting (optimized or not) and what's on Google.
// A client login with "Optimize photos: View" only gets the upload box (no photo lists).
// Agency, or a client login given "Optimize photos: Edit" in Settings → Users (signed in to the app in this browser,
// e.g. review.localocto.com/upload/…): Optimize, select,
// Delete and Sync from Google; their requests carry the agency's sign-in so the functions can check it.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Camera, Check, ChevronDown, ChevronUp, ImagePlus, Loader2, Lock, Plus, RefreshCw, Sparkles, Trash2, X } from 'lucide-react'
import { brand } from '../config/brand'
import { toJpegWithSize } from '../lib/image'
import { cn, formatDate } from '../lib/utils'
import { supabase } from '../lib/supabase'

const API = `${((import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '').trim()}/functions/v1/photo-upload`
const KEY = ((import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ?? '').trim()
const SEO_API = API.replace(/photo-upload$/, 'image-seo')
const DELETE_API = API.replace(/photo-upload$/, 'gbp-photo-delete')
const CHUNK = 6 // photos per request while optimizing
const FIRST = 10 // photos shown per section before "Show all"

interface Item {
  id: number
  name: string
  preview: string
  state: 'working' | 'done' | 'error'
  error?: string
}
interface Photo {
  id: string
  url: string
  /** Small version for the grid */
  thumb?: string
  description: string
  at: string
  /** When the photo went on Google; null while waiting, or if Google's date isn't saved yet */
  googleAt?: string | null
  /** Image SEO: done in the app (Automation → Upload Images) */
  optimized?: boolean
  filename?: string
  lat?: number | null
  lng?: number | null
}
interface Lists {
  queued: Photo[]
  uploaded: Photo[]
  queuedCount: number
  uploadedCount: number
  /** Set when Google couldn't be reached (the list then has only our own records) */
  googleError?: string
}

// Agency sign-in for this browser (none for clients): sent with agency-only actions
let agencyToken = ''
const authHeaders = (): Record<string, string> => (agencyToken ? { Authorization: `Bearer ${agencyToken}` } : {})

async function post(form: FormData) {
  const res = await fetch(API, { method: 'POST', headers: { apikey: KEY, ...authHeaders() }, body: form })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error ?? 'Upload failed')
  return body
}

async function seoCall<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch(SEO_API, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify(body) })
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(out?.error ?? 'Something went wrong. Please try again.')
  return out as T
}

interface Picking {
  ids: Set<string>
  toggle: (id: string) => void
  locked: boolean
}

function Section({ title, hint, photos, count, uploads, action, note, picking, status, onOpen }: { title: string; hint: string; photos: Photo[]; count: number; uploads?: Item[]; action?: ReactNode; note?: ReactNode; picking?: Picking; status?: boolean; onOpen: (p: Photo) => void }) {
  const [all, setAll] = useState(false)
  const extra = uploads?.filter((u) => u.state !== 'done') ?? []
  const shown = all ? photos : photos.slice(0, Math.max(0, FIRST - extra.length))
  const total = count + extra.length
  return (
    <section>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[19px] font-bold text-ink">{title}</h2>
        <span className="rounded-full bg-brand-50 px-2.5 py-0.5 text-sm font-semibold text-brand-800">{total}</span>
        {action && <div className="ml-auto">{action}</div>}
      </div>
      <p className="mt-1 text-[15px] text-ink/65">{hint}</p>
      {note}
      {total === 0 ? (
        <p className="mt-3 rounded-xl border border-dashed border-line bg-white/60 px-4 py-6 text-center text-[15px] text-ink/60">Nothing here yet.</p>
      ) : (
        <div className="mt-3 grid grid-cols-3 items-start gap-2.5 sm:grid-cols-4 lg:grid-cols-5">
          {extra.map((it) => (
            <div key={it.id} className="relative overflow-hidden rounded-xl bg-white ring-1 ring-line">
              <img src={it.preview} alt="" className="aspect-square w-full object-cover" />
              <span className="absolute inset-0 flex items-center justify-center bg-black/20">
                {it.state === 'working' ? (
                  <span className="rounded-full bg-white/95 p-1.5">
                    <Loader2 className="size-5 animate-spin text-brand-700" />
                  </span>
                ) : (
                  <span className="mx-1 rounded bg-red-700 px-1.5 py-0.5 text-center text-xs text-white">{it.error}</span>
                )}
              </span>
            </div>
          ))}
          {shown.map((p) => (
            <div key={p.id} className={cn('relative overflow-hidden rounded-xl bg-white transition', picking?.ids.has(p.id) ? 'ring-2 ring-brand-600' : 'ring-1 ring-line hover:ring-2 hover:ring-brand-400')}>
              <button type="button" onClick={() => onOpen(p)} className="block w-full focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                <img src={p.thumb || p.url} alt={p.description || 'Business photo'} loading="lazy" referrerPolicy="no-referrer" onError={(e) => p.thumb && e.currentTarget.src !== p.url && (e.currentTarget.src = p.url)} className="aspect-square w-full object-cover" />
                {p.googleAt && <span className="block px-1 py-1.5 text-center text-xs font-medium text-ink/70">{formatDate(p.googleAt)}</span>}
                {status && <span className={cn('block px-1 py-1.5 text-center text-xs font-semibold', p.optimized ? 'text-emerald-700' : 'text-amber-800')}>{p.optimized ? 'Optimized' : 'Not optimized yet'}</span>}
              </button>
              {picking && (
                <label className="absolute right-1.5 top-1.5 flex size-9 cursor-pointer items-center justify-center rounded-lg bg-white/95 shadow">
                  <input type="checkbox" className="size-4 accent-brand-700" aria-label="Select photo" checked={picking.ids.has(p.id)} disabled={picking.locked} onChange={() => picking.toggle(p.id)} />
                </label>
              )}
            </div>
          ))}
        </div>
      )}
      {photos.length + extra.length > FIRST && (
        <div className="mt-4 flex justify-center">
          <button type="button" onClick={() => setAll(!all)} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-4 py-2 text-sm font-semibold text-ink shadow-sm hover:bg-canvas">
            {all ? 'Show less' : `Show all${count > photos.length ? ` (latest ${photos.length})` : ''}`}
            {all ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
          </button>
        </div>
      )}
    </section>
  )
}

export default function UploadPage({ publicKey }: { publicKey: string }) {
  const store = `lo.upload.${publicKey}`
  const [info, setInfo] = useState<{ name: string; hasPassword: boolean } | null>(null)
  const [error, setError] = useState('')
  const [password, setPassword] = useState('')
  const [unlocked, setUnlocked] = useState('')
  const [checking, setChecking] = useState(false)
  const [items, setItems] = useState<Item[]>([])
  const [lists, setLists] = useState<Lists | null>(null)
  const [open, setOpen] = useState<Photo | null>(null)
  const [drag, setDrag] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  // Photos ticked in "On your Google profile" (agency): delete from Google
  const [gPicked, setGPicked] = useState<Set<string>>(new Set())
  const [gDeleting, setGDeleting] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [seoNote, setSeoNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [syncNote, setSyncNote] = useState<{ ok: boolean; text: string } | null>(null)
  const camera = useRef<HTMLInputElement>(null)
  const gallery = useRef<HTMLInputElement>(null)
  // Agency signed in to the app in this browser → Optimize, select, Delete and Sync show; clients never see them
  const [agency, setAgency] = useState(false)
  // A client login given "Optimize photos: View": upload only, no photo lists
  const [uploadOnly, setUploadOnly] = useState(false)
  // Who is signed in to Local Octo in this browser (each site keeps its own sign-in, so on give-review.com the
  // agency signs in here with "Agency sign in")
  const [signedIn, setSignedIn] = useState('')
  const checkAccess = useCallback(async () => {
    if (!supabase) return
    const { data } = await supabase.auth.getSession()
    const s = data.session
    agencyToken = ''
    setAgency(false)
    setUploadOnly(false)
    setSignedIn(s?.user.email ?? '')
    if (!s) return
    const { data: prof } = await supabase.from('profiles').select('account_type, is_platform_admin').eq('id', s.user.id).maybeSingle()
    let allowed = prof?.account_type === 'agency' || !!prof?.is_platform_admin
    if (!allowed) {
      // A client login given "Optimize photos: Edit" (Settings → Users) who can open this business
      const [{ data: perm }, { data: biz }] = await Promise.all([
        supabase.from('user_permissions').select('permissions').eq('user_id', s.user.id).maybeSingle(),
        supabase.from('businesses').select('id').or(`review_slug.eq.${publicKey},public_key.eq.${publicKey}`).maybeSingle(),
      ])
      const level = (perm?.permissions as Record<string, string> | null)?.photos
      allowed = level === 'edit' && !!biz
      if (level === 'view' && biz) setUploadOnly(true)
    }
    if (!allowed) return
    agencyToken = s.access_token
    setAgency(true)
  }, [publicKey])
  useEffect(() => {
    void checkAccess().catch(() => null)
  }, [checkAccess])

  // Agency sign in on this page
  const [signInOpen, setSignInOpen] = useState(false)
  const [siEmail, setSiEmail] = useState('')
  const [siPassword, setSiPassword] = useState('')
  const [siBusy, setSiBusy] = useState(false)
  const [siError, setSiError] = useState('')
  const signIn = async () => {
    if (!supabase) return
    setSiBusy(true)
    setSiError('')
    const { error: e } = await supabase.auth.signInWithPassword({ email: siEmail.trim(), password: siPassword })
    setSiBusy(false)
    if (e) return setSiError(e.message === 'Invalid login credentials' ? 'Wrong email or password' : e.message)
    setSignInOpen(false)
    setSiPassword('')
    await checkAccess()
  }
  const signOut = async () => {
    await supabase?.auth.signOut()
    await checkAccess()
  }

  useEffect(() => {
    fetch(`${API}?k=${publicKey}`, { headers: { apikey: KEY } })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body?.error ?? 'Link not found')
        setInfo(body)
        document.title = `Upload photos — ${body.name}`
        try {
          const saved = sessionStorage.getItem(store)
          if (saved) setUnlocked(saved)
        } catch {
          /* private mode */
        }
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Link not found'))
  }, [publicKey, store])

  const forget = useCallback(() => {
    setUnlocked('')
    try {
      sessionStorage.removeItem(store)
    } catch {
      /* private mode */
    }
  }, [store])

  // The business's photos (queued for Google / already on Google)
  const loadLists = useCallback(
    async (pw: string) => {
      const f = new FormData()
      f.set('k', publicKey)
      f.set('password', pw)
      f.set('action', 'list')
      try {
        setLists((await post(f)) as Lists)
      } catch (e) {
        if (e instanceof Error && e.message === 'Wrong password') forget()
      }
    },
    [publicKey, forget],
  )
  useEffect(() => {
    if (unlocked) void loadLists(unlocked)
  }, [unlocked, loadLists])

  // Sync button: get the newest photos from the Google Business Profile now
  const sync = async () => {
    setSyncing(true)
    setSyncNote(null)
    try {
      const f = new FormData()
      f.set('k', publicKey)
      f.set('password', unlocked)
      f.set('action', 'list')
      f.set('sync', '1')
      const next = (await post(f)) as Lists
      if (next.googleError) return setSyncNote({ ok: false, text: next.googleError }) // keep what's on screen
      const before = new Set((lists?.uploaded ?? []).map((p) => p.id))
      const added = next.uploaded.filter((p) => !before.has(p.id)).length
      setLists(next)
      const time = new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
      setSyncNote({ ok: true, text: `Synced at ${time} · ${added ? `${added} new photo${added === 1 ? '' : 's'}` : 'already up to date'}` })
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Sync failed'
      if (msg === 'Wrong password') return forget()
      setSyncNote({ ok: false, text: msg })
    } finally {
      setSyncing(false)
    }
  }

  // Image SEO for waiting photos: description, file name and geotag, a few at a time
  const optimize = async (list: Photo[]) => {
    const ids = list.filter((p) => !p.optimized).map((p) => p.id)
    if (!ids.length || progress) return
    setSeoNote(null)
    setProgress({ done: 0, total: ids.length })
    let ok = 0
    let failed = 0
    let why = ''
    try {
      for (let i = 0; i < ids.length; i += CHUNK) {
        const out = await seoCall<{ optimized: number; failed: number; error: string }>({ action: 'link-optimize', k: publicKey, password: unlocked, photoIds: ids.slice(i, i + CHUNK) })
        ok += out.optimized
        failed += out.failed
        why = why || out.error
        setProgress({ done: Math.min(i + CHUNK, ids.length), total: ids.length })
      }
    } catch (e) {
      why = e instanceof Error ? e.message : 'Could not optimize'
    }
    setOpen(null)
    setPicked(new Set())
    await loadLists(unlocked)
    setProgress(null)
    const did = `${ok} photo${ok === 1 ? '' : 's'} optimized`
    setSeoNote(why ? { ok: false, text: `${did}${failed ? `, ${failed} failed` : ''}. ${why}` } : { ok: true, text: `${did}. Open a photo to see its description, file name and location.` })
  }

  // Delete from the Google Business Profile (gbp-photo-delete; agency / "Optimize photos: Edit" only)
  const removeFromGoogle = async (list: Photo[]) => {
    if (!list.length || !window.confirm(`Delete ${list.length} photo${list.length === 1 ? '' : 's'} from the Google Business Profile? They're removed from Google and from here. This can't be undone.`)) return
    setGDeleting(true)
    setSyncNote(null)
    let deleted = 0
    const errors: string[] = []
    try {
      for (let i = 0; i < list.length; i += CHUNK) {
        const res = await fetch(DELETE_API, {
          method: 'POST',
          headers: { apikey: KEY, 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ k: publicKey, photoIds: list.slice(i, i + CHUNK).map((p) => p.id) }),
        })
        const out = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(out?.error ?? 'Could not delete')
        deleted += Number(out.deleted ?? 0)
        errors.push(...((out.errors ?? []) as string[]))
      }
    } catch (e) {
      errors.push(e instanceof Error ? e.message : 'Could not delete')
    }
    setOpen(null)
    setGPicked(new Set())
    await loadLists(unlocked)
    setGDeleting(false)
    const why = [...new Set(errors)].join(' ')
    setSyncNote({ ok: !why, text: `${deleted} photo${deleted === 1 ? '' : 's'} deleted from Google.${why ? ` ${why}` : ''}` })
  }

  const remove = async (list: Photo[]) => {
    if (!list.length || !window.confirm(`Delete ${list.length} photo${list.length === 1 ? '' : 's'}? This can't be undone.`)) return
    setDeleting(true)
    setSeoNote(null)
    let deleted = 0
    let skipped = 0
    let why = ''
    try {
      for (let i = 0; i < list.length; i += CHUNK) {
        const out = await seoCall<{ deleted: number; skipped: number }>({ action: 'link-delete', k: publicKey, password: unlocked, photoIds: list.slice(i, i + CHUNK).map((p) => p.id) })
        deleted += out.deleted
        skipped += out.skipped
      }
    } catch (e) {
      why = e instanceof Error ? e.message : 'Could not delete'
    }
    if (skipped) why = why || `${skipped} ${skipped === 1 ? 'was' : 'were'} added inside the Local Octo app and can only be deleted there.`
    setOpen(null)
    setPicked(new Set())
    await loadLists(unlocked)
    setDeleting(false)
    setSeoNote({ ok: !why, text: `${deleted} photo${deleted === 1 ? '' : 's'} deleted.${why ? ` ${why}` : ''}` })
  }

  const unlock = async () => {
    if (!password.trim()) return
    setChecking(true)
    setError('')
    try {
      const f = new FormData()
      f.set('k', publicKey)
      f.set('password', password.trim())
      await post(f)
      setUnlocked(password.trim())
      try {
        sessionStorage.setItem(store, password.trim())
      } catch {
        /* private mode */
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Wrong password')
    } finally {
      setChecking(false)
    }
  }

  const upload = async (files: FileList | File[]) => {
    const list = [...files].filter((f) => f.type.startsWith('image/')).slice(0, 30)
    if (!list.length) return
    const start = Date.now()
    const added: Item[] = list.map((f, i) => ({ id: start + i, name: f.name, preview: URL.createObjectURL(f), state: 'working' }))
    setItems((cur) => [...added, ...cur])
    for (let i = 0; i < list.length; i++) {
      const id = added[i].id
      try {
        const { blob, width, height } = await toJpegWithSize(list[i])
        const f = new FormData()
        f.set('k', publicKey)
        f.set('password', unlocked)
        f.set('width', String(width))
        f.set('height', String(height))
        f.set('file', new File([blob], 'photo.jpg', { type: 'image/jpeg' }))
        await post(f)
        setItems((cur) => cur.map((it) => (it.id === id ? { ...it, state: 'done' } : it)))
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Upload failed'
        setItems((cur) => cur.map((it) => (it.id === id ? { ...it, state: 'error', error: msg } : it)))
        if (msg === 'Wrong password') {
          forget()
          break
        }
      }
    }
    // The new photos now show in the queued list
    await loadLists(unlocked)
    setItems((cur) => cur.filter((it) => it.state === 'error'))
  }

  const queued = lists?.queued ?? []
  const todo = queued.filter((p) => !p.optimized)
  const selected = queued.filter((p) => picked.has(p.id))
  const selectedTodo = selected.filter((p) => !p.optimized)
  const locked = !!progress || deleting
  const working = items.some((i) => i.state === 'working')
  const justDone = items.length === 0 ? 0 : items.filter((i) => i.state === 'done').length

  return (
    <div className="min-h-screen bg-[#f4f3ef]">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex max-w-[1100px] items-center gap-2 px-4 py-3">
          <img src={brand.logoUrl} alt="" className="size-8 object-contain" />
          <span className="font-semibold text-ink">{brand.appName}</span>
          {supabase && unlocked && (
            <span className="ml-auto flex items-center gap-3 text-sm">
              {signedIn ? (
                <>
                  <span className="hidden text-ink/60 sm:inline">{agency ? 'Agency tools on' : 'Signed in'} · {signedIn}</span>
                  <button type="button" onClick={() => void signOut()} className="font-semibold text-brand-800 hover:underline">
                    Sign out
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => setSignInOpen(true)} className="font-semibold text-brand-800 hover:underline">
                  Agency sign in
                </button>
              )}
            </span>
          )}
        </div>
      </header>
      {signInOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setSignInOpen(false)} role="dialog" aria-modal="true">
          <form
            className="w-full max-w-[400px] rounded-2xl bg-white p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault()
              void signIn()
            }}
          >
            <p className="text-lg font-semibold text-ink">Agency sign in</p>
            <p className="mt-1 text-sm text-ink/65">Your Local Octo login. Optimize, delete and sync show once you're signed in.</p>
            <label htmlFor="si-email" className="mt-4 block text-sm font-medium text-ink">
              Email
            </label>
            <input id="si-email" type="email" autoComplete="email" value={siEmail} onChange={(e) => setSiEmail(e.target.value)} className="mt-1 h-11 w-full rounded-lg border border-line px-3 text-[15px] outline-none focus:border-brand-500" />
            <label htmlFor="si-pw" className="mt-3 block text-sm font-medium text-ink">
              Password
            </label>
            <input id="si-pw" type="password" autoComplete="current-password" value={siPassword} onChange={(e) => setSiPassword(e.target.value)} className="mt-1 h-11 w-full rounded-lg border border-line px-3 text-[15px] outline-none focus:border-brand-500" />
            {siError && <p className="mt-2 text-sm text-red-700">{siError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setSignInOpen(false)} className="h-10 rounded-lg border border-line px-4 text-sm font-semibold text-ink hover:bg-canvas">
                Cancel
              </button>
              <button type="submit" disabled={siBusy || !siEmail.trim() || !siPassword} className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-700 px-4 text-sm font-semibold text-white hover:bg-brand-800 disabled:opacity-60">
                {siBusy && <Loader2 className="size-4 animate-spin" />} Sign in
              </button>
            </div>
          </form>
        </div>
      )}
      <main className="mx-auto max-w-[1100px] px-4 py-8">
        {!info ? (
          error ? (
            <p className="py-20 text-center text-muted">{error}</p>
          ) : (
            <div className="flex h-64 items-center justify-center">
              <Loader2 className="size-8 animate-spin text-brand-700" />
            </div>
          )
        ) : !unlocked ? (
          <div className="mx-auto max-w-[480px] rounded-2xl border border-line bg-white p-6 shadow-sm">
            <div className="mb-4 flex size-11 items-center justify-center rounded-full bg-brand-50 text-brand-700">
              <Lock className="size-5" />
            </div>
            <h1 className="text-xl font-semibold text-ink">Upload photos for {info.name}</h1>
            {info.hasPassword ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  void unlock()
                }}
                className="mt-4 space-y-3"
              >
                <label htmlFor="pw" className="block text-sm font-medium text-ink">
                  Password
                </label>
                <input
                  id="pw"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  className="h-11 w-full rounded-lg border border-line bg-white px-3 text-[15px] text-ink outline-none focus:border-brand-500"
                  placeholder="Enter the password you were given"
                />
                {error && <p className="text-sm text-red-700">{error}</p>}
                <button type="submit" disabled={checking || !password.trim()} className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-brand-700 font-medium text-white hover:bg-brand-800 disabled:opacity-60">
                  {checking && <Loader2 className="size-4 animate-spin" />} Continue
                </button>
              </form>
            ) : (
              <p className="mt-3 text-muted">This upload link isn't switched on yet. Ask for the password to be set.</p>
            )}
          </div>
        ) : (
          <>
            <h1 className="text-[24px] font-bold tracking-tight text-ink">Photos for {info.name}</h1>
            <p className="mt-1 text-[15px] text-ink/70">Add photos here. They're described and added to the Google profile for you, a few each week.</p>

            <div className={cn('mt-6 grid items-start gap-8', uploadOnly ? 'mx-auto max-w-[420px]' : 'lg:grid-cols-[330px_minmax(0,1fr)]')}>
              {/* Upload box */}
              <div className="lg:sticky lg:top-6">
                <div
                  onDragOver={(e) => {
                    e.preventDefault()
                    setDrag(true)
                  }}
                  onDragLeave={() => setDrag(false)}
                  onDrop={(e) => {
                    e.preventDefault()
                    setDrag(false)
                    if (e.dataTransfer.files?.length) void upload(e.dataTransfer.files)
                  }}
                  className={`rounded-3xl border-2 border-dashed bg-white px-6 py-9 text-center transition ${drag ? 'border-brand-600 bg-brand-50' : 'border-brand-300'}`}
                >
                  <div className="relative mx-auto mb-5 h-20 w-28">
                    <span className="absolute left-0 top-3 h-14 w-16 -rotate-12 rounded-lg bg-[#e9e6df]" />
                    <span className="absolute right-0 top-3 h-14 w-16 rotate-12 rounded-lg bg-[#e9e6df]" />
                    <span className="absolute left-1/2 top-0 flex size-16 -translate-x-1/2 items-center justify-center rounded-2xl bg-brand-600 text-white shadow-lg">
                      <Plus className="size-8" strokeWidth={2.5} />
                    </span>
                  </div>
                  <p className="text-[21px] font-bold text-ink">Upload photos</p>
                  <p className="mt-2 text-[15px] text-ink/65">Click to choose files, or drag &amp; drop them here.</p>
                  <button type="button" onClick={() => gallery.current?.click()} className="mt-5 inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand-600 text-[16px] font-semibold text-white shadow-md hover:bg-brand-700">
                    <ImagePlus className="size-5" /> Choose files
                  </button>
                  <button type="button" onClick={() => camera.current?.click()} className="mt-2.5 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-line bg-white text-[15px] font-semibold text-ink hover:bg-canvas lg:hidden">
                    <Camera className="size-5 text-brand-700" /> Take photo
                  </button>
                </div>
                <p className="mt-2 text-center text-sm text-ink/60">JPG, PNG or WebP · up to 30 at a time</p>
                {(working || justDone > 0) && (
                  <p className="mt-3 flex items-center justify-center gap-2 text-[15px] font-medium text-ink">
                    {working ? <Loader2 className="size-4 animate-spin text-brand-700" /> : <Check className="size-4 text-emerald-600" />}
                    {working ? 'Uploading…' : `${justDone} photo${justDone === 1 ? '' : 's'} added`}
                  </p>
                )}
                <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => (e.target.files?.length && upload(e.target.files), (e.target.value = ''))} />
                <input ref={gallery} type="file" accept="image/*" multiple hidden onChange={(e) => (e.target.files?.length && upload(e.target.files), (e.target.value = ''))} />
              </div>

              {/* The business's photos (not for "Optimize photos: View" logins: upload only) */}
              {!uploadOnly && (
              <div className="min-w-0 space-y-9">
                {!lists ? (
                  <div className="flex h-40 items-center justify-center">
                    <Loader2 className="size-6 animate-spin text-brand-700" />
                  </div>
                ) : (
                  <>
                    <Section
                      title="Waiting to go to your Google profile"
                      hint="Added here and not on Google yet. Click one to see it bigger."
                      photos={lists.queued}
                      count={lists.queuedCount}
                      uploads={items}
                      onOpen={setOpen}
                      status
                      picking={agency ? {
                        ids: picked,
                        locked,
                        toggle: (id) =>
                          setPicked((cur) => {
                            const next = new Set(cur)
                            if (!next.delete(id)) next.add(id)
                            return next
                          }),
                      } : undefined}
                      action={
                        agency && queued.length > 0 && (
                          <button type="button" onClick={() => void optimize(todo)} disabled={locked || !todo.length} className="inline-flex h-10 items-center gap-2 rounded-full bg-brand-700 px-4 text-sm font-semibold text-white hover:bg-brand-800 disabled:opacity-60">
                            {progress ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                            {progress ? `Optimizing ${progress.done} of ${progress.total}…` : todo.length ? `Optimize all (${todo.length})` : 'All optimized'}
                          </button>
                        )
                      }
                      note={
                        <>
                          {seoNote && (
                            <p role="status" className={cn('mt-2 text-sm font-medium', seoNote.ok ? 'text-emerald-700' : 'text-red-700')}>
                              {seoNote.text}
                            </p>
                          )}
                          {agency && queued.length > 0 && (
                            <div className="mt-3 flex min-h-[54px] flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-white px-4 py-2">
                              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-ink">
                                <input type="checkbox" className="size-4 accent-brand-700" checked={selected.length === queued.length} disabled={locked} onChange={() => setPicked(selected.length === queued.length ? new Set() : new Set(queued.map((p) => p.id)))} />
                                Select all {queued.length}
                              </label>
                              {selected.length > 0 && (
                                <div className="ml-auto flex flex-wrap gap-2">
                                  <button type="button" onClick={() => void optimize(selectedTodo)} disabled={locked || !selectedTodo.length} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand-700 px-3 text-sm font-semibold text-white hover:bg-brand-800 disabled:opacity-60">
                                    <Sparkles className="size-4" /> Optimize {selectedTodo.length}
                                  </button>
                                  <button type="button" onClick={() => void remove(selected)} disabled={locked} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">
                                    <Trash2 className="size-4" /> Delete {selected.length}
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </>
                      }
                    />
                    <Section title="On your Google profile" hint="The latest 30 photos on the Google Business Profile, with the date each was uploaded. Click one to see it bigger." photos={lists.uploaded} count={lists.uploadedCount} onOpen={setOpen}
                      picking={
                        agency
                          ? {
                              ids: gPicked,
                              locked: gDeleting,
                              toggle: (id) =>
                                setGPicked((cur) => {
                                  const next = new Set(cur)
                                  if (!next.delete(id)) next.add(id)
                                  return next
                                }),
                            }
                          : undefined
                      }
                      note={
                        <>
                          {(syncNote || lists.googleError) && (
                            <p role="status" className={cn('mt-2 text-sm font-medium', syncNote?.ok ? 'text-emerald-700' : 'text-red-700')}>
                              {syncNote?.text ?? lists.googleError}
                            </p>
                          )}
                          {agency && lists.uploaded.length > 0 && (
                            <div className="mt-3 flex min-h-[54px] flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-white px-4 py-2">
                              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-ink">
                                <input
                                  type="checkbox"
                                  className="size-4 accent-brand-700"
                                  checked={gPicked.size > 0 && gPicked.size === lists.uploaded.length}
                                  disabled={gDeleting}
                                  onChange={() => setGPicked(gPicked.size === lists.uploaded.length ? new Set() : new Set(lists.uploaded.map((p) => p.id)))}
                                />
                                Select all {lists.uploaded.length}
                              </label>
                              {gPicked.size > 0 && (
                                <button
                                  type="button"
                                  onClick={() => void removeFromGoogle(lists.uploaded.filter((p) => gPicked.has(p.id)))}
                                  disabled={gDeleting}
                                  className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                                >
                                  {gDeleting ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} {gDeleting ? 'Deleting…' : `Delete ${gPicked.size} from Google`}
                                </button>
                              )}
                            </div>
                          )}
                        </>
                      }
                      action={
                        agency && <button type="button" onClick={() => void sync()} disabled={syncing} className="inline-flex h-10 items-center gap-2 rounded-full bg-brand-700 px-4 text-sm font-semibold text-white hover:bg-brand-800 disabled:opacity-60">
                          <RefreshCw className={cn('size-4', syncing && 'animate-spin')} /> {syncing ? 'Syncing…' : 'Sync from Google'}
                        </button>
                      }
                    />
                  </>
                )}
              </div>
              )}
            </div>
          </>
        )}
      </main>
      <footer className="border-t border-line py-5 text-center text-xs font-semibold tracking-wide text-ink/50">POWERED BY {brand.appName.toUpperCase()}</footer>

      {/* Bigger view */}
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" onClick={() => setOpen(null)} role="dialog" aria-modal="true">
          <div className="relative max-h-full w-full max-w-3xl overflow-auto rounded-2xl bg-white" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => setOpen(null)} aria-label="Close" className="absolute right-3 top-3 rounded-full bg-white/90 p-1.5 text-ink shadow hover:bg-white">
              <X className="size-5" />
            </button>
            <img src={open.url} referrerPolicy="no-referrer" alt={open.description || 'Business photo'} className="max-h-[55vh] w-full bg-black object-contain" />
            <div className="p-4">
              {open.googleAt && (
                <p className="mb-3 text-[15px] text-ink">
                  <span className="font-semibold text-ink/60">Uploaded to Google:</span> {formatDate(open.googleAt)}
                </p>
              )}
              {agency && lists?.uploaded.some((p) => p.id === open.id) && (
                <button type="button" onClick={() => void removeFromGoogle([open])} disabled={gDeleting} className="mb-4 inline-flex h-11 items-center gap-2 rounded-xl border border-red-200 bg-white px-4 text-[15px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">
                  {gDeleting ? <Loader2 className="size-5 animate-spin" /> : <Trash2 className="size-5" />} Delete from Google
                </button>
              )}
              {!open.googleAt && (
                <div className="mb-4 flex flex-wrap items-center gap-2">
                  {open.optimized ? (
                    <span className="mr-auto inline-flex items-center gap-1.5 text-[15px] font-semibold text-emerald-700">
                      <Check className="size-4" /> Optimized
                    </span>
                  ) : !agency ? (
                    <span className="mr-auto text-[15px] font-semibold text-amber-800">Not optimized yet</span>
                  ) : (
                    <button type="button" onClick={() => void optimize([open])} disabled={locked} className="inline-flex h-11 items-center gap-2 rounded-xl bg-brand-700 px-5 text-[15px] font-semibold text-white hover:bg-brand-800 disabled:opacity-60">
                      {progress ? <Loader2 className="size-5 animate-spin" /> : <Sparkles className="size-5" />} {progress ? 'Optimizing…' : 'Optimize this photo'}
                    </button>
                  )}
                  {agency && <button type="button" onClick={() => void remove([open])} disabled={locked} className="inline-flex h-11 items-center gap-2 rounded-xl border border-red-200 bg-white px-4 text-[15px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">
                    <Trash2 className="size-5" /> Delete
                  </button>}
                </div>
              )}
              <dl className="space-y-3 text-[15px] text-ink">
                <div>
                  <dt className="text-sm font-semibold text-ink/60">Description</dt>
                  <dd className="mt-0.5">{open.description || (open.googleAt ? 'No description' : 'Not written yet')}</dd>
                </div>
                {(open.filename || !open.googleAt) && (
                  <div>
                    <dt className="text-sm font-semibold text-ink/60">File name</dt>
                    <dd className="mt-0.5 break-all">{open.filename || 'Not changed yet'}</dd>
                  </div>
                )}
                {(open.lat != null || !open.googleAt) && (
                  <div>
                    <dt className="text-sm font-semibold text-ink/60">Location (geotag)</dt>
                    <dd className="mt-0.5">
                      {open.lat != null && open.lng != null ? (
                        <a href={`https://www.google.com/maps?q=${open.lat},${open.lng}`} target="_blank" rel="noreferrer" className="font-medium text-brand-800 hover:underline">
                          {open.lat.toFixed(4)}, {open.lng.toFixed(4)}
                        </a>
                      ) : open.optimized ? (
                        'Not added: no map location found for the business, or the photo isn\'t a JPG'
                      ) : (
                        'Not added yet'
                      )}
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
