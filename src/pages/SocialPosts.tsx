// src/pages/SocialPosts.tsx
// Social Posts (Automation → Social Posts): write a post, add a photo (upload or from the library), pick
// Facebook / Instagram / LinkedIn, then post now or schedule it. Below: every social post with how it went on
// each channel (link to the live post, or the error with Retry). Copies of Google posts show here too.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { CalendarClock, ExternalLink, ImagePlus, Images, Loader2, RotateCcw, Send, Trash2, X } from 'lucide-react'
import { Badge, Button, Card, Input, Textarea } from '../components/ui/primitives'
import { Modal } from '../components/ui/Modal'
import { useToast } from '../components/ui/Toast'
import { useStore } from '../store/AppStore'
import { db, invokeFn } from '../lib/supabase'
import { uploadFile, removeFiles } from '../lib/storage'
import { toJpegWithSize } from '../lib/image'
import { cn, uid } from '../lib/utils'
import { ChannelMark, useSocialStatus, type SocialStatus } from '../components/SocialConnect'

type Channel = 'facebook' | 'instagram' | 'linkedin'
const CHANNELS: [Channel, string][] = [
  ['facebook', 'Facebook'],
  ['instagram', 'Instagram'],
  ['linkedin', 'LinkedIn'],
]
interface Result {
  ok: boolean
  url?: string
  error?: string
  at: string
}
interface SocialPost {
  id: string
  text: string
  link: string
  image_url: string
  image_path: string | null
  channels: Channel[]
  status: 'draft' | 'scheduled' | 'publishing' | 'published' | 'partial' | 'failed'
  scheduled_for: string | null
  published_at: string | null
  results: Record<string, Result>
  source_post_id: string | null
  created_at: string
}
const COLS = 'id, text, link, image_url, image_path, channels, status, scheduled_for, published_at, results, source_post_id, created_at'
const STATUS: Record<SocialPost['status'], { label: string; tone: 'green' | 'gray' | 'amber' | 'red' | 'blue' }> = {
  draft: { label: 'Draft', tone: 'gray' },
  scheduled: { label: 'Scheduled', tone: 'blue' },
  publishing: { label: 'Posting…', tone: 'blue' },
  published: { label: 'Posted', tone: 'green' },
  partial: { label: 'Partly posted', tone: 'amber' },
  failed: { label: 'Failed', tone: 'red' },
}
const when = (d: string | null) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '')

/** Can this channel be posted to right now? */
function ready(status: SocialStatus | null, c: Channel): { ok: boolean; why: string } {
  if (!status) return { ok: false, why: 'Loading…' }
  const acc = c === 'linkedin' ? status.linkedin : status.meta
  if (!acc?.connected) return { ok: false, why: 'Not connected' }
  if (acc.needsChoice) return { ok: false, why: 'Choose a page in Automate Posting' }
  if (c === 'instagram' && !acc.igUsername) return { ok: false, why: 'No Instagram linked to the Page' }
  return { ok: true, why: c === 'linkedin' ? (acc.pageName ?? '') : c === 'instagram' ? `@${acc.igUsername}` : (acc.pageName ?? '') }
}

function LibraryPicker({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (url: string) => void }) {
  const { activeBusinessId } = useStore()
  const [photos, setPhotos] = useState<{ id: string; url: string }[] | null>(null)
  useEffect(() => {
    if (!open || !activeBusinessId) return
    setPhotos(null)
    db()
      .from('business_photos')
      .select('id, url')
      .eq('business_id', activeBusinessId)
      .order('created_at', { ascending: false })
      .limit(200)
      .then(({ data }) => setPhotos((data ?? []) as { id: string; url: string }[]))
  }, [open, activeBusinessId])
  return (
    <Modal open={open} onClose={onClose} title="Pick a photo" size="lg">
      {!photos ? (
        <div className="flex h-40 items-center justify-center"><Loader2 className="size-6 animate-spin text-brand-700" /></div>
      ) : !photos.length ? (
        <p className="py-8 text-center text-muted">No photos yet. Add some in Upload Images, or upload one here.</p>
      ) : (
        <div className="grid max-h-[60vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
          {photos.map((p) => (
            <button key={p.id} type="button" onClick={() => (onPick(p.url), onClose())} className="aspect-square overflow-hidden rounded-lg ring-1 ring-line hover:ring-2 hover:ring-brand-700">
              <img src={p.url} alt="" loading="lazy" className="size-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </Modal>
  )
}

function Composer({ status, onCreated }: { status: SocialStatus | null; onCreated: (p: SocialPost) => void }) {
  const { activeBusinessId } = useStore()
  const toast = useToast()
  const [text, setText] = useState('')
  const [link, setLink] = useState('')
  const [image, setImage] = useState<{ url: string; path: string | null } | null>(null)
  const [channels, setChannels] = useState<Channel[]>([])
  const [schedule, setSchedule] = useState(false)
  const [at, setAt] = useState('')
  const [busy, setBusy] = useState('')
  const [lib, setLib] = useState(false)
  const file = useRef<HTMLInputElement>(null)

  // Tick every connected channel the first time the status arrives
  const ticked = useRef(false)
  useEffect(() => {
    if (!status || ticked.current) return
    ticked.current = true
    setChannels(CHANNELS.map(([c]) => c).filter((c) => ready(status, c).ok))
  }, [status])

  const upload = async (f: File) => {
    if (!activeBusinessId) return
    setBusy('upload')
    try {
      const { blob } = await toJpegWithSize(f, 2048)
      const r = await uploadFile(activeBusinessId, `social/${uid('s')}.jpg`, blob, 'image/jpeg')
      setImage({ url: r.url, path: r.path })
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Upload failed', 'error')
    } finally {
      setBusy('')
    }
  }

  const igNeedsPhoto = channels.includes('instagram') && !image
  const submit = async () => {
    if (!activeBusinessId) return
    if (!text.trim()) return toast('Write the post first', 'error')
    if (!channels.length) return toast('Pick at least one channel', 'error')
    if (igNeedsPhoto) return toast('Instagram posts need a photo', 'error')
    let scheduledFor: string | null = null
    if (schedule) {
      const t = new Date(at)
      if (!at || Number.isNaN(t.getTime()) || t.getTime() < Date.now() + 60_000) return toast('Pick a time in the future', 'error')
      scheduledFor = t.toISOString()
    }
    setBusy('send')
    try {
      const { data, error } = await db()
        .from('social_posts')
        .insert({
          business_id: activeBusinessId,
          text: text.trim(),
          link: link.trim(),
          image_url: image?.url ?? '',
          image_path: image?.path ?? null,
          channels,
          status: schedule ? 'scheduled' : 'draft',
          scheduled_for: scheduledFor,
        })
        .select(COLS)
        .single()
      if (error) throw new Error(error.message)
      let post = data as SocialPost
      if (!schedule) {
        await invokeFn('social', { action: 'publish', postId: post.id }).catch(() => null)
        const { data: fresh } = await db().from('social_posts').select(COLS).eq('id', post.id).single()
        post = (fresh as SocialPost) ?? post
        const bad = Object.entries(post.results ?? {}).filter(([, r]) => !r.ok)
        if (post.status === 'published') toast('Posted')
        else toast(bad.length ? `Not posted on ${bad.map(([c]) => c).join(', ')} — see below` : 'Could not post', 'error')
      } else toast(`Scheduled for ${when(scheduledFor)}`)
      onCreated(post)
      setText('')
      setLink('')
      setImage(null)
      setSchedule(false)
      setAt('')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save the post', 'error')
    } finally {
      setBusy('')
    }
  }

  const none = status && !CHANNELS.some(([c]) => ready(status, c).ok)
  return (
    <Card className="p-6">
      <p className="text-lg font-semibold text-ink">New social post</p>
      {none && (
        <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
          No social account is connected yet.{' '}
          <Link to="/automation/posting" className="font-semibold underline">Connect Facebook, Instagram or LinkedIn in Automate Posting → Social media</Link>.
        </p>
      )}

      <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-sm font-medium text-ink" htmlFor="sp-text">Post</label>
            <Textarea id="sp-text" rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder="What do you want to share?" maxLength={2200} />
            <p className="mt-1 text-right text-xs text-muted">{text.length}/2200 (Instagram's limit)</p>
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-medium text-ink" htmlFor="sp-link">Link (optional)</label>
            <Input id="sp-link" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" />
            <p className="mt-1 text-xs text-muted">Added to Facebook and LinkedIn. Instagram doesn't allow links in posts.</p>
          </div>
        </div>

        <div>
          <p className="mb-1.5 text-sm font-medium text-ink">Photo</p>
          {image ? (
            <div className="relative overflow-hidden rounded-lg ring-1 ring-line">
              <img src={image.url} alt="" className="aspect-square w-full object-cover" />
              <button type="button" aria-label="Remove photo" onClick={() => setImage(null)} className="absolute right-2 top-2 flex size-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80">
                <X className="size-4" />
              </button>
            </div>
          ) : (
            <div className="flex aspect-square flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-line bg-canvas p-4">
              <Button size="sm" variant="outline" icon={busy === 'upload' ? Loader2 : ImagePlus} disabled={!!busy} onClick={() => file.current?.click()}>
                {busy === 'upload' ? 'Uploading…' : 'Upload'}
              </Button>
              <Button size="sm" variant="outline" icon={Images} disabled={!!busy} onClick={() => setLib(true)}>From library</Button>
            </div>
          )}
          <input ref={file} type="file" accept="image/*" className="hidden" onChange={(e) => (e.target.files?.[0] && upload(e.target.files[0]), (e.target.value = ''))} />
        </div>
      </div>

      <p className="mb-2 mt-5 text-sm font-medium text-ink">Post to</p>
      <div className="grid gap-2 sm:grid-cols-3">
        {CHANNELS.map(([c, label]) => {
          const r = ready(status, c)
          const on = channels.includes(c)
          return (
            <label key={c} className={cn('flex items-center gap-3 rounded-lg border p-3', !r.ok ? 'cursor-not-allowed border-line bg-canvas opacity-70' : on ? 'cursor-pointer border-brand-700 bg-brand-50' : 'cursor-pointer border-line hover:bg-canvas')}>
              <input type="checkbox" className="size-4 accent-brand-700" disabled={!r.ok} checked={on && r.ok} onChange={() => setChannels(on ? channels.filter((x) => x !== c) : [...channels, c])} />
              <ChannelMark channel={c} />
              <span className="min-w-0">
                <span className="block font-medium text-ink">{label}</span>
                <span className="block truncate text-xs text-muted">{r.why}</span>
              </span>
            </label>
          )
        })}
      </div>
      {igNeedsPhoto && <p className="mt-2 text-sm font-medium text-amber-800">Instagram needs a photo — add one, or untick Instagram.</p>}

      <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-line pt-5">
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" className="size-4 accent-brand-700" checked={schedule} onChange={(e) => setSchedule(e.target.checked)} />
          Schedule for later
        </label>
        {schedule && <Input type="datetime-local" className="w-auto" value={at} onChange={(e) => setAt(e.target.value)} aria-label="When" />}
        <Button className="ml-auto" icon={busy === 'send' ? Loader2 : schedule ? CalendarClock : Send} disabled={!!busy || !channels.length} onClick={submit}>
          {busy === 'send' ? (schedule ? 'Saving…' : 'Posting…') : schedule ? 'Schedule' : 'Post now'}
        </Button>
      </div>
      {schedule && <p className="mt-2 text-xs text-muted">Scheduled posts go out within the hour after the time you pick.</p>}
      <LibraryPicker open={lib} onClose={() => setLib(false)} onPick={(url) => setImage({ url, path: null })} />
    </Card>
  )
}

function PostRow({ post, onChange, onDelete }: { post: SocialPost; onChange: (p: SocialPost) => void; onDelete: (id: string) => void }) {
  const { activeBusinessId } = useStore()
  const toast = useToast()
  const [busy, setBusy] = useState('')
  const st = STATUS[post.status]
  const send = async () => {
    setBusy('send')
    try {
      await invokeFn('social', { action: 'publish', postId: post.id })
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not post', 'error')
    }
    const { data } = await db().from('social_posts').select(COLS).eq('id', post.id).single()
    if (data) onChange(data as SocialPost)
    setBusy('')
  }
  const remove = async () => {
    setBusy('delete')
    const { error } = await db().from('social_posts').delete().eq('id', post.id)
    if (error) {
      setBusy('')
      return toast(error.message, 'error')
    }
    if (post.image_path && activeBusinessId) removeFiles(activeBusinessId, [post.image_path])
    onDelete(post.id)
  }
  const canRetry = post.status === 'failed' || post.status === 'partial'
  return (
    <div className="flex flex-col gap-4 border-t border-line py-5 first:border-t-0 sm:flex-row">
      {post.image_url ? <img src={post.image_url} alt="" className="size-24 shrink-0 rounded-lg object-cover ring-1 ring-line" /> : <div className="hidden size-24 shrink-0 rounded-lg bg-canvas ring-1 ring-line sm:block" />}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={st.tone}>{st.label}</Badge>
          {post.source_post_id && <Badge tone="gray">Copy of Google post</Badge>}
          <span className="text-sm text-muted">
            {post.status === 'scheduled' ? `For ${when(post.scheduled_for)}` : post.published_at ? when(post.published_at) : when(post.created_at)}
          </span>
        </div>
        <p className="mt-2 line-clamp-3 whitespace-pre-line text-ink">{post.text}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {post.channels.map((c) => {
            const r = post.results?.[c]
            return (
              <span key={c} className={cn('inline-flex max-w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm ring-1', r?.ok ? 'bg-emerald-50 ring-emerald-200' : r ? 'bg-red-50 ring-red-200' : 'bg-canvas ring-line')}>
                <ChannelMark channel={c} className="size-5 text-[11px]" />
                {r?.ok ? (
                  r.url ? (
                    <a href={r.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline">
                      View post <ExternalLink className="size-3.5" />
                    </a>
                  ) : (
                    <span className="font-medium text-emerald-800">Posted</span>
                  )
                ) : r ? (
                  <span className="min-w-0 text-red-800">{r.error}</span>
                ) : (
                  <span className="text-muted">Waiting</span>
                )}
              </span>
            )
          })}
        </div>
      </div>
      <div className="flex shrink-0 gap-2 sm:flex-col">
        {canRetry && <Button size="sm" icon={busy === 'send' ? Loader2 : RotateCcw} disabled={!!busy} onClick={send}>Retry</Button>}
        {(post.status === 'scheduled' || post.status === 'draft') && <Button size="sm" icon={busy === 'send' ? Loader2 : Send} disabled={!!busy} onClick={send}>Post now</Button>}
        {post.status !== 'publishing' && (
          <Button size="sm" variant="outline" icon={Trash2} disabled={!!busy} onClick={remove} title={post.status === 'published' || post.status === 'partial' ? 'Removes it from this list only, not from the social sites' : 'Delete'}>
            {post.status === 'published' || post.status === 'partial' ? 'Remove' : 'Delete'}
          </Button>
        )}
      </div>
    </div>
  )
}

export default function SocialPosts() {
  const { activeBusinessId } = useStore()
  const { status } = useSocialStatus()
  const [posts, setPosts] = useState<SocialPost[] | null>(null)
  const load = useCallback(async () => {
    if (!activeBusinessId) return
    const { data } = await db().from('social_posts').select(COLS).eq('business_id', activeBusinessId).order('created_at', { ascending: false }).limit(60)
    setPosts((data ?? []) as SocialPost[])
  }, [activeBusinessId])
  useEffect(() => {
    setPosts(null)
    load()
  }, [load])

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-ink">Social Posts</h2>
        <p className="mt-1 text-muted">Write once and post to Facebook, Instagram and LinkedIn. Google posts can be copied there automatically too — switch it on in Automate Posting → Post to.</p>
      </div>
      <Composer status={status} onCreated={(p) => setPosts((cur) => [p, ...(cur ?? [])])} />
      <Card className="p-6">
        <p className="text-lg font-semibold text-ink">Posts</p>
        {!posts ? (
          <div className="flex h-24 items-center justify-center"><Loader2 className="size-6 animate-spin text-brand-700" /></div>
        ) : !posts.length ? (
          <p className="mt-3 text-muted">No social posts yet.</p>
        ) : (
          <div className="mt-2">
            {posts.map((p) => (
              <PostRow key={p.id} post={p} onChange={(n) => setPosts((cur) => (cur ?? []).map((x) => (x.id === n.id ? n : x)))} onDelete={(id) => setPosts((cur) => (cur ?? []).filter((x) => x.id !== id))} />
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}
