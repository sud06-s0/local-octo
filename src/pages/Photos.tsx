// src/pages/Photos.tsx
// Photo library for the selected business. Two ways in: the password-protected upload link (for phones) and
// drag & drop here. Photos are kept for Google Business Profile posts (posting comes later) and can be shown on
// the website with the Gallery widget.

import { useEffect, useRef, useState, type DragEvent } from 'react'
import { Link } from 'react-router'
import { Check, Code2, Copy, Download, Eye, EyeOff, Link2, Loader2, Mail, Save, Trash2, UploadCloud } from 'lucide-react'
import { Button, Card, Input, PageHeader } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { useToast } from '../components/ui/Toast'
import { db, functionsBase, supabase } from '../lib/supabase'
import { toJpegWithSize } from '../lib/image'
import { cn } from '../lib/utils'
import { GbpImport } from '../components/photos/GbpImport'

interface Photo {
  id: string
  path: string
  url: string
  source: 'app' | 'link' | 'gbp'
  status: 'new' | 'posted'
  created_at: string
}
interface Uploading {
  name: string
  state: 'working' | 'done' | 'error'
  error?: string
}

const fmtDate = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

export default function Photos() {
  const { mode, activeBusinessId, publicKey } = useStore()
  const toast = useToast()
  const [tab, setTab] = useState<'link' | 'drop' | 'gbp'>('link')
  const [reload, setReload] = useState(0)
  const [photos, setPhotos] = useState<Photo[]>([])
  const [loading, setLoading] = useState(true)
  const [password, setPassword] = useState('')
  const [savedPassword, setSavedPassword] = useState('')
  const [show, setShow] = useState(false)
  const [savingPw, setSavingPw] = useState(false)
  const [emailing, setEmailing] = useState(false)
  const [copied, setCopied] = useState(false)
  const [uploads, setUploads] = useState<Uploading[]>([])
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  const link = `${window.location.origin}/upload/${publicKey}`

  useEffect(() => {
    if (mode !== 'live' || !activeBusinessId) return setLoading(false)
    let off = false
    setLoading(true)
    setUploads([])
    Promise.all([
      db().from('business_photos').select('id, path, url, source, status, created_at').eq('business_id', activeBusinessId).order('created_at', { ascending: false }).limit(500),
      db().from('businesses').select('upload_password').eq('id', activeBusinessId).maybeSingle(),
    ]).then(([p, b]) => {
      if (off) return
      setLoading(false)
      if (p.error) toast(p.error.message.includes('business_photos') ? 'Run the SQL for photos first' : p.error.message, 'error')
      setPhotos((p.data ?? []) as Photo[])
      const pw = (b.data?.upload_password as string | undefined) ?? ''
      setPassword(pw)
      setSavedPassword(pw)
    })
    return () => {
      off = true
    }
  }, [mode, activeBusinessId, reload]) // eslint-disable-line react-hooks/exhaustive-deps

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      window.prompt('Copy this link', link)
    }
  }

  const savePassword = async () => {
    if (!activeBusinessId) return
    const pw = password.trim()
    if (pw.length < 4) return toast('Use at least 4 characters', 'error')
    setSavingPw(true)
    const { error } = await db().from('businesses').update({ upload_password: pw }).eq('id', activeBusinessId)
    setSavingPw(false)
    if (error) return toast(error.message, 'error')
    setPassword(pw)
    setSavedPassword(pw)
    toast('Password saved')
  }

  const emailMe = async () => {
    if (!activeBusinessId || !supabase) return
    if (!savedPassword) return toast('Set a link password first', 'error')
    setEmailing(true)
    try {
      const { data } = await supabase.auth.getSession()
      const res = await fetch(`${functionsBase}/photo-upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token ?? ''}` },
        body: JSON.stringify({ action: 'email', businessId: activeBusinessId, link }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body?.error ?? 'Email failed')
      toast(`Sent to ${body.to}`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Email failed', 'error')
    } finally {
      setEmailing(false)
    }
  }

  const addFiles = async (files: FileList | File[]) => {
    if (!activeBusinessId) return
    const list = [...files].filter((f) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name)).slice(0, 30)
    if (!list.length) return toast('Choose photos (JPG, PNG, WebP or iPhone photos)', 'error')
    setUploads((cur) => [...list.map((f) => ({ name: f.name, state: 'working' as const })), ...cur])
    for (const f of list) {
      try {
        const { blob, width, height } = await toJpegWithSize(f)
        const path = `${activeBusinessId}/photos/${crypto.randomUUID()}.jpg`
        const up = await db().storage.from('business-assets').upload(path, blob, { contentType: 'image/jpeg' })
        if (up.error) throw new Error(up.error.message)
        const url = db().storage.from('business-assets').getPublicUrl(path).data.publicUrl
        const { data, error } = await db()
          .from('business_photos')
          .insert({ business_id: activeBusinessId, path, url, width, height, size_bytes: blob.size, source: 'app' })
          .select('id, path, url, source, status, created_at')
          .single()
        if (error) throw new Error(error.message)
        setPhotos((cur) => [data as Photo, ...cur])
        setUploads((cur) => cur.map((u) => (u.name === f.name && u.state === 'working' ? { ...u, state: 'done' } : u)))
      } catch (e) {
        setUploads((cur) => cur.map((u) => (u.name === f.name && u.state === 'working' ? { ...u, state: 'error', error: e instanceof Error ? e.message : 'Failed' } : u)))
      }
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setOver(false)
    if (e.dataTransfer.files?.length) void addFiles(e.dataTransfer.files)
  }

  const remove = async (p: Photo) => {
    if (!window.confirm('Delete this photo?')) return
    const { data: extra } = await db().from('business_photos').select('seo_path').eq('id', p.id).maybeSingle()
    await db().storage.from('business-assets').remove([p.path, ...(extra?.seo_path ? [extra.seo_path as string] : [])])
    const { error } = await db().from('business_photos').delete().eq('id', p.id)
    if (error) return toast(error.message, 'error')
    setPhotos((cur) => cur.filter((x) => x.id !== p.id))
  }

  const download = async (p: Photo) => {
    try {
      const blob = await (await fetch(p.url)).blob()
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = p.path.split('/').pop() ?? 'photo.jpg'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 2000)
    } catch {
      window.open(p.url, '_blank')
    }
  }

  if (mode !== 'live') {
    return (
      <div className="w-full">
        <PageHeader className="[&_h1]:text-[20px]" title="Automate Image Uploading" subtitle="Works once Supabase is connected" />
      </div>
    )
  }

  const pwDirty = password.trim() !== savedPassword

  return (
    <div className="w-full">
      <PageHeader className="[&_h1]:text-[20px]" title="Automate Image Uploading" subtitle="Upload photos of the business. They're kept here for Google Business Profile posts and can be shown on the website." />

      <Card className="mb-6 p-5">
        <p className="mb-3 font-medium text-ink">Ways to upload photos</p>
        <div className="mb-5 grid gap-2 sm:grid-cols-3">
          {(
            [
              ['link', 'Upload using link', 'Upload from your phone with the upload link'],
              ['drop', 'Drag and drop', 'Upload photos directly here'],
              ['gbp', 'From Google profile', 'Import photos already on Google'],
            ] as const
          ).map(([k, title, sub]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={cn('rounded-lg px-4 py-3 text-left transition', tab === k ? 'bg-brand-700 text-white' : 'bg-canvas text-ink ring-1 ring-line hover:ring-brand-300')}
            >
              <span className="block font-medium">{title}</span>
              <span className={cn('block text-sm', tab === k ? 'text-white/85' : 'text-muted')}>{sub}</span>
            </button>
          ))}
        </div>

        {tab === 'gbp' && activeBusinessId ? (
          <GbpImport businessId={activeBusinessId} onImported={() => setReload((n) => n + 1)} />
        ) : tab === 'link' ? (
          <div className="space-y-4">
            <div>
              <p className="mb-1 flex items-center gap-2 font-medium text-ink">
                <Link2 className="size-4 text-brand-700" /> Your upload link
              </p>
              <p className="mb-2 text-sm text-muted">Open it on any phone, enter the password, and upload photos straight from the camera or gallery.</p>
              <div className="flex flex-wrap items-center gap-2">
                <a href={link} target="_blank" rel="noreferrer" className="break-all text-sm font-medium text-brand-800 hover:underline">
                  {link}
                </a>
                <Button size="sm" variant="outline" icon={copied ? Check : Copy} onClick={copyLink}>
                  {copied ? 'Copied' : 'Copy'}
                </Button>
              </div>
              <Link to="/automation/website?tab=gallery" className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-brand-800 hover:underline">
                <Code2 className="size-4" /> Embed photos on your website
              </Link>
            </div>

            <div>
              <p className="mb-2 font-medium text-ink">Link password</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <div className="relative flex-1">
                  <Input
                    type={show ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), savePassword())}
                    placeholder="Set a password (at least 4 characters)"
                    maxLength={40}
                    className="pr-10"
                  />
                  <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted hover:text-ink">
                    {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
                <Button icon={savingPw ? Loader2 : Save} onClick={savePassword} disabled={savingPw || !pwDirty}>
                  {pwDirty ? 'Save password' : 'Saved'}
                </Button>
              </div>
              {!savedPassword && <p className="mt-1 text-sm text-amber-700">The link doesn't work until a password is set.</p>}
            </div>

            <div className="flex justify-end">
              <Button variant="outline" icon={emailing ? Loader2 : Mail} onClick={emailMe} disabled={emailing || !savedPassword}>
                Email myself link & password
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <div
              onDragOver={(e) => {
                e.preventDefault()
                setOver(true)
              }}
              onDragLeave={() => setOver(false)}
              onDrop={onDrop}
              onClick={() => input.current?.click()}
              className={cn(
                'flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition',
                over ? 'border-brand-500 bg-brand-50' : 'border-line bg-canvas hover:border-brand-300',
              )}
            >
              <UploadCloud className="mb-2 size-9 text-brand-700" />
              <p className="font-medium text-ink">Drop photos here or click to choose</p>
              <p className="text-sm text-muted">JPG, PNG, WebP or iPhone photos · up to 30 at a time</p>
              <input
                ref={input}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files) void addFiles(e.target.files)
                  e.target.value = ''
                }}
              />
            </div>
          </div>
        )}

        {uploads.length > 0 && (
          <ul className="mt-4 space-y-1 text-sm">
            {uploads.slice(0, 8).map((u, i) => (
              <li key={`${u.name}-${i}`} className="flex items-center gap-2">
                {u.state === 'working' ? <Loader2 className="size-4 animate-spin text-muted" /> : u.state === 'done' ? <Check className="size-4 text-emerald-700" /> : <span className="size-4 text-center text-red-600">!</span>}
                <span className="truncate text-ink">{u.name}</span>
                {u.error && <span className="text-red-700">— {u.error}</span>}
              </li>
            ))}
          </ul>
        )}
      </Card>


      <h2 className="mb-3 text-lg font-semibold text-ink">
        Photos <span className="text-base font-normal text-muted">({photos.length})</span>
      </h2>
      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-brand-700" />
        </div>
      ) : photos.length ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {photos.map((p) => (
            <div key={p.id} className="group relative overflow-hidden rounded-xl border border-line bg-canvas">
              <img src={p.url} alt="" loading="lazy" className="aspect-square w-full object-cover" />
              <div className="absolute right-2 top-2 flex gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100">
                <button onClick={() => download(p)} aria-label="Download" className="rounded-lg bg-white/95 p-1.5 text-ink shadow hover:bg-white">
                  <Download className="size-4" />
                </button>
                <button onClick={() => remove(p)} aria-label="Delete" className="rounded-lg bg-white/95 p-1.5 text-red-700 shadow hover:bg-white">
                  <Trash2 className="size-4" />
                </button>
              </div>
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs text-muted">
                <span>{fmtDate(p.created_at)}</span>
                <span>{p.status === 'posted' ? 'Posted' : p.source === 'link' ? 'From link' : p.source === 'gbp' ? 'From Google' : 'Uploaded'}</span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Card className="p-10 text-center text-muted">No photos yet. Use the upload link on a phone or drag photos in.</Card>
      )}
    </div>
  )
}
