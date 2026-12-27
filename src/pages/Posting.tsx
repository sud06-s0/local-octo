// src/pages/Posting.tsx
// Automate Google Business Posting (agency only while in testing):
// post settings (how often, button, images, branding, approvals, channels) and the posts themselves —
// Create posts (Groq writes them from library photos), edit, approve, publish now, or let them go out on schedule.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { BadgePercent, Check, ExternalLink, Loader2, Send, Sparkles, Trash2 } from 'lucide-react'
import { Modal } from '../components/ui/Modal'
import { useAuth } from '../store/AuthProvider'
import { Badge, Button, Card, Input, PageHeader, Textarea } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { useToast } from '../components/ui/Toast'
import { db, invokeFn } from '../lib/supabase'
import { brandImage } from '../lib/brandImage'
import { CTA_LABELS, PostSettings, type PostSettingsValue } from '../components/photos/PostSettings'
import { removeFiles, uploadFile } from '../lib/storage'

interface Post {
  id: string
  status: 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'rejected'
  kind: 'photo' | 'review' | 'offer'
  summary: string
  cta_type: PostSettingsValue['ctaType']
  cta_url: string
  image_url: string
  image_path: string | null
  brand_text: string
  needs_branding: boolean
  scheduled_for: string | null
  published_at: string | null
  gbp_post_url: string | null
  error: string | null
  updated_at: string
}

const COLS = 'id, status, kind, summary, cta_type, cta_url, image_url, image_path, brand_text, needs_branding, scheduled_for, published_at, gbp_post_url, error, updated_at'
const when = (d: string | null) =>
  d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'
const STATUS: Record<Post['status'], { label: string; tone: 'green' | 'gray' | 'amber' | 'red' | 'blue' }> = {
  draft: { label: 'Waiting for approval', tone: 'amber' },
  scheduled: { label: 'Scheduled', tone: 'blue' },
  publishing: { label: 'Publishing…', tone: 'blue' },
  published: { label: 'Published', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
  rejected: { label: 'Rejected', tone: 'gray' },
}

function PostCard({ post, onChange, onDelete }: { post: Post; onChange: (p: Post) => void; onDelete: (id: string) => void }) {
  const toast = useToast()
  const [d, setD] = useState(post)
  const [busy, setBusy] = useState('')
  useEffect(() => setD(post), [post])
  const locked = post.status === 'published' || post.status === 'publishing'
  const dirty = d.summary !== post.summary || d.cta_type !== post.cta_type || d.cta_url !== post.cta_url

  const update = async (patch: Partial<Post>) => {
    const { data, error } = await db()
      .from('business_posts')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', post.id)
      .select(COLS)
      .single()
    if (error) throw new Error(error.message)
    onChange(data as Post)
  }

  const save = async () => {
    if (!d.summary.trim()) return toast('The post needs some text', 'error')
    setBusy('save')
    try {
      await update({ summary: d.summary.trim(), cta_type: d.cta_type, cta_url: d.cta_type === 'CALL' ? '' : d.cta_url.trim() })
      toast('Post saved')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save', 'error')
    } finally {
      setBusy('')
    }
  }

  const approve = async () => {
    setBusy('approve')
    try {
      if (dirty) await update({ summary: d.summary.trim(), cta_type: d.cta_type, cta_url: d.cta_type === 'CALL' ? '' : d.cta_url.trim() })
      await update({ status: 'scheduled' })
      toast(`Approved — goes out ${when(post.scheduled_for)}`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not approve', 'error')
    } finally {
      setBusy('')
    }
  }

  const publishNow = async () => {
    if (post.needs_branding) return toast('The branded image is still being made — try again in a moment', 'error')
    if (!window.confirm('Publish this post on the Google Business Profile now?')) return
    setBusy('publish')
    try {
      if (dirty) await update({ summary: d.summary.trim(), cta_type: d.cta_type, cta_url: d.cta_type === 'CALL' ? '' : d.cta_url.trim() })
      await invokeFn('posts', { action: 'publish', postId: post.id })
      onChange({ ...post, ...d, status: 'published', published_at: new Date().toISOString(), error: null })
      toast('Published on Google')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not publish', 'error')
      onChange({ ...post, status: 'failed', error: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy('')
    }
  }

  const remove = async () => {
    if (!window.confirm(post.status === 'published' ? 'Remove this post from the list? (It stays on Google.)' : 'Delete this post?')) return
    const { error } = await db().from('business_posts').delete().eq('id', post.id)
    if (error) return toast(error.message, 'error')
    if (post.image_path) await removeFiles(post.image_path.replace(/^r2:/, '').split('/')[0], [post.image_path])
    onDelete(post.id)
  }

  const st = STATUS[post.status]
  return (
    <Card className="flex flex-col overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3 text-sm">
        <span className="text-muted">{post.status === 'published' ? when(post.published_at) : when(post.scheduled_for)}</span>
        <div className="flex items-center gap-2">
          {post.kind === 'review' && <Badge tone="gray">Review post</Badge>}
          <Badge tone={st.tone}>{st.label}</Badge>
          {post.gbp_post_url && (
            <a href={post.gbp_post_url} target="_blank" rel="noreferrer" aria-label="Open on Google" className="rounded p-1 text-muted hover:text-ink">
              <ExternalLink className="size-4" />
            </a>
          )}
        </div>
      </div>
      <div className="relative aspect-[4/3] bg-canvas">
        {post.image_url && <img src={post.image_url} alt="" className="size-full object-cover" />}
        {post.needs_branding && (
          <span className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-2 bg-black/50 py-2 text-sm text-white">
            <Loader2 className="size-4 animate-spin" /> Adding logo and "{post.brand_text}"…
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-3 p-4">
        <Textarea value={d.summary} rows={7} maxLength={1450} disabled={locked} onChange={(e) => setD({ ...d, summary: e.target.value })} />
        <div className="flex flex-col gap-2 sm:flex-row">
          <select
            value={d.cta_type}
            disabled={locked}
            onChange={(e) => setD({ ...d, cta_type: e.target.value as Post['cta_type'] })}
            className="h-10 rounded-lg border border-line bg-white px-3 text-sm sm:w-40"
          >
            {Object.entries(CTA_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          {d.cta_type !== 'CALL' && <Input value={d.cta_url} disabled={locked} onChange={(e) => setD({ ...d, cta_url: e.target.value })} placeholder="https://…" />}
        </div>
        {post.status === 'failed' && post.error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{post.error}</p>}
        <div className="mt-auto flex flex-wrap justify-end gap-2 pt-1">
          <Button variant="ghost" icon={Trash2} onClick={remove} disabled={!!busy || post.status === 'publishing'} aria-label="Delete post" />
          {!locked && dirty && (
            <Button variant="outline" icon={busy === 'save' ? Loader2 : undefined} onClick={save} disabled={!!busy}>
              Save
            </Button>
          )}
          {post.status === 'draft' && (
            <Button variant="outline" icon={busy === 'approve' ? Loader2 : Check} onClick={approve} disabled={!!busy}>
              Approve
            </Button>
          )}
          {!locked && (
            <Button icon={busy === 'publish' ? Loader2 : Send} onClick={publishNow} disabled={!!busy}>
              Publish now
            </Button>
          )}
        </div>
      </div>
    </Card>
  )
}

export default function Posting({ only }: { only?: 'offer' }) {
  const { mode, activeBusinessId } = useStore()
  const toast = useToast()
  const [posts, setPosts] = useState<Post[]>([])
  const [info, setInfo] = useState<{ connected: boolean; locationTitle: string; website: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const branding = useRef(new Set<string>())

  const load = useCallback(async () => {
    if (!activeBusinessId) return
    const { data, error } = await db().from('business_posts').select(COLS).eq('business_id', activeBusinessId).order('scheduled_for', { ascending: false }).limit(60)
    if (error) toast(error.message.includes('business_posts') ? 'Run the SQL for posts first' : error.message, 'error')
    setPosts((data ?? []) as Post[])
    setLoading(false)
  }, [activeBusinessId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (mode !== 'live' || !activeBusinessId) return setLoading(false)
    setLoading(true)
    setInfo(null)
    void load()
    invokeFn<{ connected: boolean; locationTitle: string; website: string }>('posts', { action: 'info', businessId: activeBusinessId })
      .then(setInfo)
      .catch(() => setInfo({ connected: false, locationTitle: '', website: '' }))
  }, [mode, activeBusinessId, load])

  // Make branded images for posts that need them (logo + call to action on the photo)
  useEffect(() => {
    if (!activeBusinessId) return
    const todo = posts.filter((p) => p.needs_branding && !branding.current.has(p.id) && ['draft', 'scheduled', 'failed'].includes(p.status))
    if (!todo.length) return
    void (async () => {
      const { data: b } = await db().from('businesses').select('post_settings, video_settings').eq('id', activeBusinessId).maybeSingle()
      const logo = (b?.post_settings as { logoUrl?: string } | null)?.logoUrl || (b?.video_settings as { logoUrl?: string } | null)?.logoUrl || ''
      for (const p of todo) {
        branding.current.add(p.id)
        try {
          const blob = await brandImage(p.image_url, p.brand_text || 'Call Us Today!', logo || undefined)
          const { path, url } = await uploadFile(activeBusinessId, `posts/${p.id}-${Date.now()}.jpg`, blob, 'image/jpeg')
          const { data, error } = await db().from('business_posts').update({ image_url: url, image_path: path, needs_branding: false, updated_at: new Date().toISOString() }).eq('id', p.id).select(COLS).single()
          if (error) throw new Error(error.message)
          setPosts((cur) => cur.map((x) => (x.id === p.id ? (data as Post) : x)))
        } catch (e) {
          // Keep the raw photo rather than blocking the post
          console.error('branding', e)
          const { data } = await db().from('business_posts').update({ needs_branding: false, updated_at: new Date().toISOString() }).eq('id', p.id).select(COLS).single()
          if (data) setPosts((cur) => cur.map((x) => (x.id === p.id ? (data as Post) : x)))
        }
      }
    })()
  }, [posts, activeBusinessId])

  const create = async () => {
    if (!activeBusinessId) return
    setCreating(true)
    try {
      const { posts: made } = await invokeFn<{ posts: Post[] }>('posts', { action: 'generate', businessId: activeBusinessId })
      setPosts((cur) => [...made.sort((a, z) => String(z.scheduled_for).localeCompare(String(a.scheduled_for))), ...cur])
      toast(`${made.length} post${made.length === 1 ? '' : 's'} written — check them below`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not create posts', 'error')
    } finally {
      setCreating(false)
    }
  }

  if (mode !== 'live') {
    return (
      <div className="w-full">
        <PageHeader className="[&_h1]:text-[20px]" title="Automate Google Business Posting" subtitle="Works once Supabase is connected" />
      </div>
    )
  }

  if (only === 'offer') return activeBusinessId ? <OfferCard businessId={activeBusinessId} onAdded={() => {}} /> : null
  return (
    <div className="w-full">
      <PageHeader
        className="[&_h1]:text-[20px]"
        title="Automate Google Business Posting"
        subtitle="SEO-friendly Google Business posts written from your photos, branded with your logo and published on schedule."
      />

      {info && !info.connected && (
        <Card className="mb-6 flex flex-wrap items-center justify-between gap-3 border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Google Business Profile isn't connected for this business, so posts can be written but not published.
          <Link to="/settings/integrations" className="font-medium text-brand-800 hover:underline">
            Connect in Integrations
          </Link>
        </Card>
      )}

      {activeBusinessId && (
        <PostSettings key={activeBusinessId} businessId={activeBusinessId} website={info?.website ?? ''} title="Preference settings" subtitle="The recommended options are selected. Change anything and save." />
      )}

      {activeBusinessId && <OfferCard businessId={activeBusinessId} onAdded={(p) => setPosts((cur) => [p, ...cur])} />}

      <Card className="mb-6 flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-medium text-ink">Create posts</p>
          <p className="text-sm text-muted">
            Writes the next posts from the least-used photos and schedules them by your settings.{' '}
            <Link to="/automation/images" className="font-medium text-brand-800 hover:underline">
              Add photos
            </Link>
          </p>
        </div>
        <Button className="shrink-0 whitespace-nowrap" icon={creating ? Loader2 : Sparkles} onClick={create} disabled={creating}>
          {creating ? 'Writing posts…' : 'Create posts'}
        </Button>
      </Card>

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-brand-700" />
        </div>
      ) : posts.length ? (
        <div className="grid gap-5 lg:grid-cols-2">
          {posts.map((p) => (
            <PostCard key={p.id} post={p} onChange={(np) => setPosts((cur) => cur.map((x) => (x.id === np.id ? np : x)))} onDelete={(id) => setPosts((cur) => cur.filter((x) => x.id !== id))} />
          ))}
        </div>
      ) : (
        <Card className="p-10 text-center text-muted">No posts yet. Click Create posts.</Card>
      )}
    </div>
  )
}

/** Offer — 1 a month (Rules → Offer), written by the agency (or a user with Edit on Automation) and posted to Google as an Offer post (and the
 *  connected social accounts). Opens by itself from My Tasks (?offer=1). */
function OfferCard({ businessId, onAdded }: { businessId: string; onAdded: (p: Post) => void }) {
  const { access } = useAuth()
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const [open, setOpen] = useState(params.get('offer') === '1')
  const [busy, setBusy] = useState(false)
  const [thisMonth, setThisMonth] = useState<boolean | null>(null)
  const today = new Date()
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const endOfMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0)
  const empty = { title: '', text: '', start: iso(today), end: iso(endOfMonth), coupon: '', url: '', terms: '', when: 'now' as 'now' | 'date', at: iso(today) }
  const [f, setF] = useState(empty)
  const set = (k: keyof typeof empty, v: string) => setF((cur) => ({ ...cur, [k]: v }))

  useEffect(() => {
    void db()
      .from('business_posts')
      .select('id', { count: 'exact', head: true })
      .eq('business_id', businessId)
      .eq('kind', 'offer')
      .gte('scheduled_for', new Date(today.getFullYear(), today.getMonth(), 1).toISOString())
      .then(({ count }) => setThisMonth((count ?? 0) > 0))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId])

  // Agency, or a user with Edit on Automation (the posts function checks the same)
  if (access('automation') !== 'edit') return null
  const close = () => {
    setOpen(false)
    if (params.get('offer')) {
      params.delete('offer')
      setParams(params, { replace: true })
    }
  }
  const save = async () => {
    if (!f.title.trim() || !f.text.trim()) return toast('Write the offer title and text', 'error')
    setBusy(true)
    try {
      const at = f.when === 'now' ? undefined : new Date(`${f.at}T10:00:00`).toISOString()
      const r = await invokeFn<{ post: Post; published: boolean; url?: string }>('posts', { action: 'offer', businessId, offer: { ...f, at } })
      onAdded(r.post)
      setThisMonth(true)
      toast(r.published ? 'Offer posted on Google' : `Offer scheduled for ${new Date(f.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`)
      setF(empty)
      close()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save the offer', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Card className={`mb-6 flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between ${thisMonth === false ? 'border-fuchsia-300 bg-fuchsia-50' : ''}`}>
        <div>
          <p className="flex items-center gap-2 font-medium text-ink">
            <BadgePercent className="size-5 text-fuchsia-700" /> Offer — 1 a month
          </p>
          <p className="text-sm text-muted">
            {thisMonth ? 'This month’s offer is written.' : 'This month’s offer isn’t written yet. It goes to Google as an Offer post and to the connected social accounts.'}
          </p>
        </div>
        <Button className="shrink-0 whitespace-nowrap" icon={BadgePercent} onClick={() => setOpen(true)}>
          Write this month’s offer
        </Button>
      </Card>
      <Modal
        open={open}
        onClose={() => !busy && close()}
        title="This month’s offer"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button icon={busy ? Loader2 : Send} disabled={busy} onClick={save}>
              {busy ? 'Saving…' : f.when === 'now' ? 'Post now' : 'Schedule'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <label className="block text-[15px] font-medium text-ink">
            Offer title <span className="text-sm font-normal text-muted">({f.title.length}/58)</span>
            <Input className="mt-1" maxLength={58} value={f.title} onChange={(e) => set('title', e.target.value)} placeholder="e.g. 10% off admission this month" />
          </label>
          <label className="block text-[15px] font-medium text-ink">
            Offer text
            <Textarea className="mt-1" rows={4} value={f.text} onChange={(e) => set('text', e.target.value)} placeholder="What the offer is, who it’s for and how to claim it." />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-[15px] font-medium text-ink">
              Starts
              <Input className="mt-1" type="date" value={f.start} onChange={(e) => set('start', e.target.value)} />
            </label>
            <label className="block text-[15px] font-medium text-ink">
              Ends
              <Input className="mt-1" type="date" value={f.end} onChange={(e) => set('end', e.target.value)} />
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-[15px] font-medium text-ink">
              Coupon code <span className="text-sm font-normal text-muted">(optional)</span>
              <Input className="mt-1" value={f.coupon} onChange={(e) => set('coupon', e.target.value)} />
            </label>
            <label className="block text-[15px] font-medium text-ink">
              Link to claim <span className="text-sm font-normal text-muted">(optional)</span>
              <Input className="mt-1" value={f.url} onChange={(e) => set('url', e.target.value)} placeholder="https://" />
            </label>
          </div>
          <label className="block text-[15px] font-medium text-ink">
            Terms <span className="text-sm font-normal text-muted">(optional)</span>
            <Textarea className="mt-1" rows={2} value={f.terms} onChange={(e) => set('terms', e.target.value)} />
          </label>
          <div className="flex flex-wrap items-center gap-4 text-[15px]">
            <label className="flex items-center gap-2">
              <input type="radio" checked={f.when === 'now'} onChange={() => set('when', 'now')} className="size-4 accent-brand-700" /> Post now
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" checked={f.when === 'date'} onChange={() => set('when', 'date')} className="size-4 accent-brand-700" /> On
              <Input type="date" className="h-9 w-40" value={f.at} disabled={f.when !== 'date'} onChange={(e) => set('at', e.target.value)} />
            </label>
          </div>
          <p className="text-sm text-muted">A photo from the library is added automatically (the least used one).</p>
        </div>
      </Modal>
    </>
  )
}
