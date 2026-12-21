// src/pages/Photos.tsx
// Upload Images: photo library for the selected business, with Image SEO & geotags and bulk actions (PhotoLibrary). Ways in: the password-protected upload link (for phones) and
// drag & drop here. Photos are kept for Google Business Profile posts (posting comes later) and can be shown on
// the website with the Gallery widget.

import { useEffect, useRef, useState, type DragEvent } from 'react'
import { Link } from 'react-router'
import { Check, Code2, Copy, Eye, EyeOff, Link2, Loader2, Mail, Save, UploadCloud } from 'lucide-react'
import { Button, Card, Input, PageHeader } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { useToast } from '../components/ui/Toast'
import { db, functionsBase, invokeFn, supabase } from '../lib/supabase'
import { toJpegWithSize } from '../lib/image'
import { cn } from '../lib/utils'
import { GbpImport } from '../components/photos/GbpImport'
import { uploadFile } from '../lib/storage'
import { PhotoLibrary } from '../components/photos/PhotoLibrary'
import { MoveToR2 } from '../components/photos/MoveToR2'
import { OptionCards } from '../components/ui/OptionCards'
import { LINK_ORIGIN } from '../lib/links'
import { useReviewSlug } from '../components/ReviewSlugField'

interface Uploading {
  name: string
  state: 'working' | 'done' | 'error'
  error?: string
}

export default function Photos() {
  const { mode, activeBusinessId, publicKey } = useStore()
  const toast = useToast()
  const [tab, setTab] = useState<'link' | 'drop' | 'gbp'>('link')
  const [reload, setReload] = useState(0)
  const [password, setPassword] = useState('')
  const [savedPassword, setSavedPassword] = useState('')
  const [show, setShow] = useState(false)
  const [savingPw, setSavingPw] = useState(false)
  const [emailing, setEmailing] = useState(false)
  const [copied, setCopied] = useState(false)
  const [uploads, setUploads] = useState<Uploading[]>([])
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  // Same name as the review link (Business details); the code is used only if no name is set
  const [reviewSlug] = useReviewSlug()
  const link = `${LINK_ORIGIN}/upload/${reviewSlug || publicKey}`
  // Agency link: the give-review.com link with an agency key (#a=…, valid 12 hours), made when this page opens, so
  // Optimize, Delete, Sync and Delete from Google show there however the link is opened (click, new tab, middle-click).
  // If the key can't be made, the link carries the reason (#ae=…), shown at the top of that page.
  // Copy gives the plain link for clients (upload and view only, no tools).
  const [toolsHref, setToolsHref] = useState('')
  useEffect(() => {
    setToolsHref('')
    if (mode !== 'live' || !activeBusinessId || !(reviewSlug || publicKey)) return
    let off = false
    invokeFn<{ key: string }>('gbp-photo-delete', { action: 'mint', k: reviewSlug || publicKey })
      .then((r) => !off && setToolsHref(`${link}#a=${r.key}`))
      .catch((e) => {
        if (off) return
        const why = e instanceof Error ? e.message : 'unknown error'
        // Client logins without "Optimize photos: Edit" just get the plain link (no tools, no note)
        setToolsHref(why === 'Not allowed' ? link : `${link}#ae=${encodeURIComponent(why.slice(0, 200))}`)
      })
    return () => {
      off = true
    }
  }, [mode, activeBusinessId, reviewSlug, publicKey, link])

  useEffect(() => {
    if (mode !== 'live' || !activeBusinessId) return
    let off = false
    setUploads([])
    setPassword('')
    setSavedPassword('')
    void db()
      .from('businesses')
      .select('upload_password')
      .eq('id', activeBusinessId)
      .maybeSingle()
      .then(({ data }) => {
        if (off) return
        const pw = (data?.upload_password as string | undefined) ?? ''
        setPassword(pw)
        setSavedPassword(pw)
      })
    return () => {
      off = true
    }
  }, [mode, activeBusinessId])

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
        const { path, url } = await uploadFile(activeBusinessId, `photos/${crypto.randomUUID()}.jpg`, blob, 'image/jpeg')
        const { error } = await db().from('business_photos').insert({ business_id: activeBusinessId, path, url, width, height, size_bytes: blob.size, source: 'app' })
        if (error) throw new Error(error.message)
        setUploads((cur) => cur.map((u) => (u.name === f.name && u.state === 'working' ? { ...u, state: 'done' } : u)))
      } catch (e) {
        setUploads((cur) => cur.map((u) => (u.name === f.name && u.state === 'working' ? { ...u, state: 'error', error: e instanceof Error ? e.message : 'Failed' } : u)))
      }
    }
    setReload((n) => n + 1) // show them in the library below
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setOver(false)
    if (e.dataTransfer.files?.length) void addFiles(e.dataTransfer.files)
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
      <PageHeader className="[&_h1]:text-[20px]" title="Automate Image Uploading" subtitle="Upload photos of the business. Then optimize them for Google search and add them to the Google Business Profile, all on this page." />

      {activeBusinessId && <MoveToR2 businessId={activeBusinessId} onMoved={() => setReload((n) => n + 1)} />}
      <Card className="mb-8 p-6">
        <p className="mb-4 text-lg font-semibold text-ink">You have 3 ways to upload photos:</p>
        <OptionCards
          className="mb-6"
          value={tab}
          onChange={setTab}
          options={[
            ['link', 'Upload using link', 'Upload from your phone with the upload link'],
            ['drop', 'Drag and drop', 'Upload photos directly here'],
            ['gbp', 'From Google profile', 'Import photos already on Google'],
          ] as const}
        />

        <div className="border-t border-line pt-6" />
        {tab === 'gbp' && activeBusinessId ? (
          <GbpImport businessId={activeBusinessId} onImported={() => setReload((n) => n + 1)} />
        ) : tab === 'link' ? (
          <div className="space-y-6">
            <div>
              <p className="mb-1 flex items-center gap-2 font-medium text-ink">
                <Link2 className="size-4 text-brand-700" /> Your upload link
              </p>
              <p className="mb-2 text-sm text-muted">Open it on any phone, enter the password, and upload photos straight from the camera or gallery.</p>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={toolsHref || link}
                  target="_blank"
                  rel="noreferrer"
                  title="Opens with your agency tools (optimize, delete, sync)"
                  className="break-all text-sm font-medium text-brand-800 hover:underline"
                >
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
                  {pwDirty ? 'Save password' : savedPassword ? 'Saved' : 'Save password'}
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


      {/* Settings only: the photos, their status and bulk actions are on the photo upload page */}
      <PhotoLibrary refresh={reload} settingsOnly />
    </div>
  )
}
