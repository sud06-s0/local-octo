// src/pages/Videos.tsx
// Photo videos with voiceover (agency only while in testing).
// Create video -> the video function picks photos and writes the script (draft) -> edit -> Make video
// (rendered on Google Cloud Run) -> approve / reject / download. Posting to Google comes later.

import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Check, Clapperboard, Download, Loader2, RefreshCw, Sparkles, Trash2, Wand2, X } from 'lucide-react'
import { Badge, Button, Card, Input, PageHeader, Textarea } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { useToast } from '../components/ui/Toast'
import { db, invokeFn } from '../lib/supabase'
import { AutoSwitch } from '../components/AutoSwitch'
import { VideoSettings } from '../components/videos/VideoSettings'
import { MusicPicker, useTracks } from '../components/videos/Music'

interface Scene {
  photoId: string
  url: string
  text: string
}
interface Video {
  id: string
  status: 'draft' | 'rendering' | 'ready' | 'failed' | 'approved' | 'rejected' | 'posted'
  theme: string
  title: string
  description: string
  scenes: Scene[]
  video_url: string | null
  duration_sec: number | null
  error: string | null
  created_at: string
  updated_at: string
}

const COLS = 'id, status, theme, title, description, scenes, video_url, duration_sec, error, created_at, updated_at'
const STUCK_MS = 16 * 60_000 // Cloud Run time limit is 15 min
const fmt = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
const STATUS: Record<Video['status'], { label: string; tone: 'green' | 'gray' | 'amber' | 'red' | 'blue' }> = {
  draft: { label: 'Draft script', tone: 'gray' },
  rendering: { label: 'Making video', tone: 'blue' },
  ready: { label: 'Waiting for approval', tone: 'amber' },
  failed: { label: 'Failed', tone: 'red' },
  approved: { label: 'Approved', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'gray' },
  posted: { label: 'Posted', tone: 'green' },
}

function VideoCard({ video, onChange, onDelete }: { video: Video; onChange: (v: Video) => void; onDelete: (id: string) => void }) {
  const toast = useToast()
  const [edit, setEdit] = useState(video.status === 'draft' || video.status === 'failed')
  const [draft, setDraft] = useState(video)
  const [busy, setBusy] = useState('')
  const [music, setMusic] = useState('default')
  const { tracks } = useTracks()
  useEffect(() => {
    setDraft(video)
    if (video.status === 'draft') setEdit(true)
  }, [video])

  const stuck = video.status === 'rendering' && Date.now() - new Date(video.updated_at).getTime() > STUCK_MS
  const dirty = draft.title !== video.title || draft.description !== video.description || JSON.stringify(draft.scenes) !== JSON.stringify(video.scenes)

  const saveText = async () => {
    const { data, error } = await db()
      .from('business_videos')
      .update({ title: draft.title.trim(), description: draft.description.trim(), scenes: draft.scenes, updated_at: new Date().toISOString() })
      .eq('id', video.id)
      .select(COLS)
      .single()
    if (error) throw new Error(error.message)
    onChange(data as Video)
    return data as Video
  }

  const make = async () => {
    if (draft.scenes.some((s) => !s.text.trim())) return toast('Every photo needs a voiceover line', 'error')
    setBusy('make')
    try {
      if (dirty) await saveText()
      await invokeFn('video', { action: 'render', videoId: video.id, ...(music !== 'default' ? { music } : {}) })
      onChange({ ...video, ...draft, status: 'rendering', error: null, updated_at: new Date().toISOString() })
      setEdit(false)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not start the video', 'error')
    } finally {
      setBusy('')
    }
  }

  const setStatus = async (status: 'approved' | 'rejected') => {
    setBusy(status)
    const { data, error } = await db().from('business_videos').update({ status, updated_at: new Date().toISOString() }).eq('id', video.id).select(COLS).single()
    setBusy('')
    if (error) return toast(error.message, 'error')
    onChange(data as Video)
    toast(status === 'approved' ? 'Approved — it will be posted once posting is switched on' : 'Rejected')
  }

  const remove = async () => {
    if (!window.confirm('Delete this video?')) return
    const { error } = await db().from('business_videos').delete().eq('id', video.id)
    if (error) return toast(error.message, 'error')
    onDelete(video.id)
  }

  const download = async () => {
    if (!video.video_url) return
    try {
      const blob = await (await fetch(video.video_url)).blob()
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `${(video.title || 'video').replace(/[^\w-]+/g, '-').slice(0, 60)}.mp4`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 2000)
    } catch {
      window.open(video.video_url, '_blank')
    }
  }

  const st = STATUS[video.status]
  const showPlayer = video.video_url && !edit && video.status !== 'rendering'

  return (
    <Card className="p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
          <Badge tone={stuck ? 'red' : st.tone}>{stuck ? 'Taking too long' : st.label}</Badge>
          <span>{fmt(video.created_at)}</span>
          {video.theme && <span>· theme: {video.theme}</span>}
          {video.duration_sec ? <span>· {Math.round(video.duration_sec)} s</span> : null}
        </div>
        <button onClick={remove} aria-label="Delete video" className="rounded p-1.5 text-muted hover:text-red-700">
          <Trash2 className="size-4" />
        </button>
      </div>

      {video.status === 'rendering' && !stuck && (
        <div className="mb-4 flex items-center gap-3 rounded-lg bg-sky-50 px-4 py-3 text-sm text-sky-800">
          <Loader2 className="size-4 animate-spin" /> Making the video with voiceover. This usually takes under a minute.
        </div>
      )}
      {(video.status === 'failed' || stuck) && (
        <div className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800">
          {stuck ? 'The video did not finish.' : 'The video could not be made.'} {video.error ? <span className="break-words opacity-80">({video.error.slice(0, 240)})</span> : null}
        </div>
      )}

      <div className={showPlayer ? 'grid gap-5 md:grid-cols-[minmax(0,320px)_1fr]' : ''}>
        {showPlayer && <video src={video.video_url!} controls playsInline preload="metadata" className="w-full rounded-xl bg-black" />}

        <div className="min-w-0 space-y-3">
          {edit ? (
            <>
              <div>
                <p className="mb-1 text-sm font-medium text-ink">Voiceover — one line per photo</p>
                <div className="space-y-2">
                  {draft.scenes.map((s, i) => (
                    <div key={s.photoId + i} className="flex gap-3">
                      <img src={s.url} alt="" className="size-20 shrink-0 rounded-lg object-cover" />
                      <Textarea
                        value={s.text}
                        rows={3}
                        maxLength={220}
                        onChange={(e) => setDraft({ ...draft, scenes: draft.scenes.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })}
                      />
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <p className="mb-1 text-sm font-medium text-ink">Title</p>
                <Input value={draft.title} maxLength={100} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
              </div>
              <div>
                <p className="mb-1 text-sm font-medium text-ink">Description</p>
                <Textarea value={draft.description} rows={7} maxLength={1500} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
              </div>
              <div>
                <p className="mb-1 text-sm font-medium text-ink">Background music</p>
                <MusicPicker value={music} onChange={setMusic} tracks={tracks} allowDefault />
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {video.video_url && (
                  <Button variant="outline" onClick={() => (setDraft(video), setEdit(false))}>
                    Cancel
                  </Button>
                )}
                <Button icon={busy === 'make' ? Loader2 : Clapperboard} onClick={make} disabled={!!busy}>
                  {video.video_url ? 'Remake video' : 'Make video'}
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="font-medium text-ink">{video.title}</p>
              <p className="whitespace-pre-line text-sm text-muted">{video.description}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                {video.status === 'ready' && (
                  <>
                    <Button icon={busy === 'approved' ? Loader2 : Check} onClick={() => setStatus('approved')} disabled={!!busy}>
                      Approve
                    </Button>
                    <Button variant="outline" icon={X} onClick={() => setStatus('rejected')} disabled={!!busy}>
                      Reject
                    </Button>
                  </>
                )}
                {video.video_url && (
                  <Button variant="outline" icon={Download} onClick={download}>
                    Download
                  </Button>
                )}
                {video.status !== 'rendering' && video.status !== 'posted' && (
                  <Button variant="outline" icon={Wand2} onClick={() => setEdit(true)}>
                    Edit script & remake
                  </Button>
                )}
                {stuck && (
                  <Button variant="outline" icon={RefreshCw} onClick={make} disabled={!!busy}>
                    Try again
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </Card>
  )
}

export default function Videos() {
  const { mode, activeBusinessId } = useStore()
  const toast = useToast()
  const [videos, setVideos] = useState<Video[]>([])
  const [photoCount, setPhotoCount] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)

  const load = useCallback(async () => {
    if (!activeBusinessId) return
    const [v, p] = await Promise.all([
      db().from('business_videos').select(COLS).eq('business_id', activeBusinessId).order('created_at', { ascending: false }).limit(30),
      db().from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', activeBusinessId),
    ])
    if (v.error) toast(v.error.message.includes('business_videos') ? 'Run the SQL for videos first' : v.error.message, 'error')
    setVideos((v.data ?? []) as Video[])
    setPhotoCount(p.count ?? 0)
    setLoading(false)
  }, [activeBusinessId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (mode !== 'live') return setLoading(false)
    setLoading(true)
    void load()
  }, [mode, load])

  // Refresh while a video is being made
  const rendering = videos.some((v) => v.status === 'rendering' && Date.now() - new Date(v.updated_at).getTime() < STUCK_MS)
  useEffect(() => {
    if (!rendering) return
    const t = setInterval(() => void load(), 5000)
    return () => clearInterval(t)
  }, [rendering, load])

  const create = async () => {
    if (!activeBusinessId) return
    setCreating(true)
    try {
      const { video } = await invokeFn<{ video: Video }>('video', { action: 'plan', businessId: activeBusinessId })
      setVideos((cur) => [video, ...cur])
      toast('Script ready — check it, then make the video')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not create the video', 'error')
    } finally {
      setCreating(false)
    }
  }

  if (mode !== 'live') {
    return (
      <div className="w-full">
        <PageHeader className="[&_h1]:text-[20px]" title="Automate Video Creation" subtitle="Works once Supabase is connected" />
      </div>
    )
  }

  return (
    <div className="w-full">
      <PageHeader className="[&_h1]:text-[20px]" title="Automate Video Creation" subtitle="Short videos with voiceover made from your photos, for the Google Business Profile." />

      {activeBusinessId && (
        <AutoSwitch
          key={`auto-${activeBusinessId}`}
          businessId={activeBusinessId}
          column="video_settings"
          field="auto"
          title="Automatic videos"
          on="On — a new video is made on the 5th and 20th of each month (2 a month). Approval settings still apply."
          off="Off — videos are only made when you click Create."
        />
      )}
      {activeBusinessId && <VideoSettings key={activeBusinessId} businessId={activeBusinessId} />}

      <Card className="mb-6 flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-medium text-ink">Create a video</p>
          <p className="text-sm text-muted">
            Picks photos on one theme (least used first) and writes the voiceover, title and description. You can edit everything before the video is made.
            {photoCount !== null && (
              <>
                {' '}
                <Link to="/automation/images" className="font-medium text-brand-800 hover:underline">
                  {photoCount} photo{photoCount === 1 ? '' : 's'} uploaded
                </Link>
                .
              </>
            )}
          </p>
        </div>
        <Button icon={creating ? Loader2 : Sparkles} onClick={create} disabled={creating || photoCount === 0}>
          {creating ? 'Looking at photos…' : 'Create video'}
        </Button>
      </Card>

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-brand-700" />
        </div>
      ) : videos.length ? (
        <div className="space-y-4">
          {videos.map((v) => (
            <VideoCard key={v.id} video={v} onChange={(nv) => setVideos((cur) => cur.map((x) => (x.id === nv.id ? nv : x)))} onDelete={(id) => setVideos((cur) => cur.filter((x) => x.id !== id))} />
          ))}
        </div>
      ) : (
        <Card className="p-10 text-center text-muted">No videos yet.</Card>
      )}
    </div>
  )
}
