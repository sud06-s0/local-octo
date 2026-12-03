// src/components/videos/Music.tsx
// Background music for videos: the agency-wide library (upload, preview, delete) and a picker
// ('' = no music, 'random' = a different library track each video, or a track id).

import { useEffect, useRef, useState } from 'react'
import { Loader2, Music2, Pause, Play, Trash2, Upload } from 'lucide-react'
import { Button } from '../ui/primitives'
import { useToast } from '../ui/Toast'
import { db, invokeFn } from '../../lib/supabase'

export interface Track {
  id: string
  name: string
  url: string
  duration_sec: number | null
}

/** Shared track list, loaded once per page. */
let cache: Promise<Track[]> | null = null
export function loadTracks(force = false): Promise<Track[]> {
  if (!cache || force)
    cache = Promise.resolve(db().from('music_tracks').select('id, name, url, duration_sec').order('created_at', { ascending: false })).then(({ data }) => (data ?? []) as Track[])
  return cache
}

export function useTracks() {
  const [tracks, setTracks] = useState<Track[] | null>(null)
  const reload = (force = true) => loadTracks(force).then(setTracks)
  useEffect(() => {
    void loadTracks().then(setTracks)
  }, [])
  return { tracks, reload }
}

const fmt = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : '')

function audioLength(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const a = new Audio()
    a.preload = 'metadata'
    a.onloadedmetadata = () => resolve(Number.isFinite(a.duration) ? a.duration : null)
    a.onerror = () => resolve(null)
    a.src = URL.createObjectURL(file)
  })
}

/** Plays one track at a time. */
function usePreview() {
  const audio = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState('')
  useEffect(() => () => audio.current?.pause(), [])
  const toggle = (t: Track) => {
    if (playing === t.id) {
      audio.current?.pause()
      return setPlaying('')
    }
    audio.current?.pause()
    audio.current = new Audio(t.url)
    audio.current.onended = () => setPlaying('')
    void audio.current.play()
    setPlaying(t.id)
  }
  return { playing, toggle }
}

export function MusicPicker({ value, onChange, tracks, allowDefault }: { value: string; onChange: (v: string) => void; tracks: Track[] | null; allowDefault?: boolean }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm sm:w-72" disabled={!tracks}>
      {allowDefault && <option value="default">Use business setting</option>}
      <option value="">No music</option>
      {!!tracks?.length && <option value="random">Random track from the library</option>}
      {tracks?.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
        </option>
      ))}
    </select>
  )
}

export function MusicLibrary({ tracks, onChanged }: { tracks: Track[] | null; onChanged: () => void }) {
  const toast = useToast()
  const input = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const { playing, toggle } = usePreview()

  const upload = async (files: FileList) => {
    setUploading(true)
    try {
      for (const file of Array.from(files)) {
        if (file.size > 20 * 1024 * 1024) {
          toast(`${file.name} is over 20 MB`, 'error')
          continue
        }
        const signed = await invokeFn<{ uploadUrl: string; path: string; url: string }>('storage', { action: 'music-sign', contentType: file.type })
        const res = await fetch(signed.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': file.type } })
        if (!res.ok) throw new Error(`Upload failed (${res.status})`)
        await invokeFn('storage', { action: 'music-save', name: file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '), path: signed.path, url: signed.url, durationSec: await audioLength(file) })
      }
      onChanged()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Upload failed', 'error')
    } finally {
      setUploading(false)
    }
  }

  const remove = async (t: Track) => {
    if (!window.confirm(`Delete "${t.name}" from the music library? Videos already made keep their music.`)) return
    await invokeFn('storage', { action: 'music-delete', id: t.id }).catch((e) => toast(e instanceof Error ? e.message : 'Delete failed', 'error'))
    onChanged()
  }

  return (
    <div className="rounded-xl bg-canvas p-4 ring-1 ring-line">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium text-ink">Music library</p>
          <p className="text-xs text-muted">Shared by all businesses. Use only royalty-free music, e.g. from the YouTube Audio Library or Pixabay Music.</p>
        </div>
        <Button size="sm" variant="outline" icon={uploading ? Loader2 : Upload} disabled={uploading} onClick={() => input.current?.click()}>
          {uploading ? 'Uploading…' : 'Upload music'}
        </Button>
        <input
          ref={input}
          type="file"
          accept="audio/mpeg,audio/mp3,audio/mp4,audio/x-m4a,audio/aac,audio/wav,audio/x-wav"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) void upload(e.target.files)
            e.target.value = ''
          }}
        />
      </div>
      {!tracks ? (
        <Loader2 className="size-5 animate-spin text-brand-700" />
      ) : !tracks.length ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Music2 className="size-4" /> No music yet. Upload MP3 files to choose from.
        </p>
      ) : (
        <ul className="max-h-56 divide-y divide-line overflow-auto rounded-lg bg-white ring-1 ring-line">
          {tracks.map((t) => (
            <li key={t.id} className="flex items-center gap-2 px-3 py-2 text-sm">
              <button onClick={() => toggle(t)} className="rounded-full p-1.5 text-brand-800 hover:bg-brand-50" aria-label={playing === t.id ? 'Pause' : 'Play'}>
                {playing === t.id ? <Pause className="size-4" /> : <Play className="size-4" />}
              </button>
              <span className="min-w-0 flex-1 truncate text-ink">{t.name}</span>
              <span className="text-xs text-muted">{fmt(t.duration_sec)}</span>
              <button onClick={() => remove(t)} className="rounded p-1.5 text-muted hover:text-red-700" aria-label="Delete track">
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
