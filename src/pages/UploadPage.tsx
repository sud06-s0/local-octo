// src/pages/UploadPage.tsx
// Public photo upload page: /upload/<public_key>. No login — the link password unlocks it.
// Photos are shrunk on the phone (max 2400px JPEG) before upload so they go fast on mobile data.

import { useEffect, useRef, useState } from 'react'
import { Camera, Check, ImagePlus, Loader2, Lock } from 'lucide-react'
import { brand } from '../config/brand'
import { toJpegWithSize } from '../lib/image'

const API = `${((import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '').trim()}/functions/v1/photo-upload`
const KEY = ((import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ?? '').trim()

interface Item {
  id: number
  name: string
  preview: string
  state: 'working' | 'done' | 'error'
  error?: string
}

async function post(form: FormData) {
  const res = await fetch(API, { method: 'POST', headers: { apikey: KEY }, body: form })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error ?? 'Upload failed')
  return body
}

export default function UploadPage({ publicKey }: { publicKey: string }) {
  const store = `lo.upload.${publicKey}`
  const [info, setInfo] = useState<{ name: string; hasPassword: boolean } | null>(null)
  const [error, setError] = useState('')
  const [password, setPassword] = useState('')
  const [unlocked, setUnlocked] = useState('')
  const [checking, setChecking] = useState(false)
  const [items, setItems] = useState<Item[]>([])
  const camera = useRef<HTMLInputElement>(null)
  const gallery = useRef<HTMLInputElement>(null)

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

  const upload = async (files: FileList) => {
    const list = [...files].slice(0, 30)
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
          setUnlocked('')
          try {
            sessionStorage.removeItem(store)
          } catch {
            /* private mode */
          }
          break
        }
      }
    }
  }

  const done = items.filter((i) => i.state === 'done').length
  const working = items.some((i) => i.state === 'working')

  return (
    <div className="min-h-screen bg-canvas">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex max-w-[560px] items-center gap-2 px-4 py-3">
          <img src={brand.logoUrl} alt="" className="size-8 object-contain" />
          <span className="font-semibold text-ink">{brand.appName}</span>
        </div>
      </header>
      <main className="mx-auto max-w-[560px] px-4 py-8">
        {!info ? (
          error ? (
            <p className="py-20 text-center text-muted">{error}</p>
          ) : (
            <div className="flex h-64 items-center justify-center">
              <Loader2 className="size-8 animate-spin text-brand-700" />
            </div>
          )
        ) : !unlocked ? (
          <div className="rounded-2xl border border-line bg-white p-6 shadow-sm">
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
          <div>
            <h1 className="text-xl font-semibold text-ink">Upload photos for {info.name}</h1>
            <p className="mt-1 text-muted">Take a photo or choose from your gallery. You can pick many at once.</p>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button onClick={() => camera.current?.click()} className="flex flex-col items-center gap-2 rounded-2xl bg-brand-700 px-4 py-6 font-medium text-white hover:bg-brand-800">
                <Camera className="size-7" /> Take photo
              </button>
              <button onClick={() => gallery.current?.click()} className="flex flex-col items-center gap-2 rounded-2xl border border-line bg-white px-4 py-6 font-medium text-ink hover:border-brand-300">
                <ImagePlus className="size-7 text-brand-700" /> Choose photos
              </button>
            </div>
            <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => (e.target.files?.length && upload(e.target.files), (e.target.value = ''))} />
            <input ref={gallery} type="file" accept="image/*" multiple hidden onChange={(e) => (e.target.files?.length && upload(e.target.files), (e.target.value = ''))} />

            {items.length > 0 && (
              <>
                <p className="mt-6 mb-2 text-sm font-medium text-ink">
                  {working ? 'Uploading…' : `${done} photo${done === 1 ? '' : 's'} uploaded`}
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {items.map((it) => (
                    <div key={it.id} className="relative overflow-hidden rounded-lg border border-line bg-white">
                      <img src={it.preview} alt="" className="aspect-square w-full object-cover" />
                      <span className="absolute inset-0 flex items-center justify-center">
                        {it.state === 'working' ? (
                          <span className="rounded-full bg-white/90 p-1.5">
                            <Loader2 className="size-5 animate-spin text-brand-700" />
                          </span>
                        ) : it.state === 'done' ? (
                          <span className="absolute right-1.5 top-1.5 rounded-full bg-emerald-600 p-1 text-white">
                            <Check className="size-3.5" />
                          </span>
                        ) : (
                          <span className="mx-1 rounded bg-red-700 px-1.5 py-0.5 text-center text-xs text-white">{it.error}</span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  )
}
