// src/components/videos/VideoSettings.tsx
// Video preferences for the selected business, saved in businesses.video_settings.
// Read by the video Edge Function (photos per video, music track) and the video-render service (format, voice, text, logo, music volume).

import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ImagePlus, Loader2, Save, Trash2, X } from 'lucide-react'
import { Button, Card, Input, Segmented, Toggle } from '../ui/primitives'
import { useToast } from '../ui/Toast'
import { useAuth } from '../../store/AuthProvider'
import { db } from '../../lib/supabase'
import { cn } from '../../lib/utils'
import { uploadFile } from '../../lib/storage'
import { MusicLibrary, MusicPicker, useTracks } from './Music'
import { SocialControls, useSocialStatus } from '../SocialConnect'

export interface VideoSettingsValue {
  publishTo: Record<'gbp' | 'youtube' | 'facebook' | 'instagram' | 'linkedin', boolean>
  approval: 'yes' | 'no'
  approvers: 'me' | 'people' | 'nobody'
  approverEmails: string[]
  format: 'vertical' | 'horizontal'
  photosPerVideo: number
  textOverlay: boolean
  imageEffects: boolean
  logoUrl: string
  logoWatermark: boolean
  introLogo: boolean
  voice: string
  musicTrackId: string // '' none, 'random', or a music_tracks id
  musicVolume: number // 0.05 – 0.4
}

export const VIDEO_DEFAULTS: VideoSettingsValue = {
  publishTo: { gbp: true, youtube: false, facebook: false, instagram: false, linkedin: false },
  approval: 'yes',
  approvers: 'me',
  approverEmails: [],
  format: 'vertical',
  photosPerVideo: 5,
  textOverlay: true,
  imageEffects: true,
  logoUrl: '',
  logoWatermark: true,
  introLogo: true,
  voice: 'en-IN-Chirp3-HD-Kore',
  musicTrackId: '',
  musicVolume: 0.15,
}

const VOICES = [
  ['en-IN-Chirp3-HD-Kore', 'Kore — female, Indian English'],
  ['en-IN-Chirp3-HD-Aoede', 'Aoede — female, Indian English'],
  ['en-IN-Chirp3-HD-Charon', 'Charon — male, Indian English'],
  ['en-IN-Chirp3-HD-Puck', 'Puck — male, Indian English'],
] as const

const CHANNELS = [
  ['gbp', 'Google Business Profile', "Video goes to the profile's photos & videos section"],
  ['facebook', 'Facebook', 'Page video'],
  ['instagram', 'Instagram', 'Reel'],
  ['linkedin', 'LinkedIn', 'Page video'],
] as const

const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-t border-line py-3 first:border-t-0 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="text-[15px] text-ink">{label}</p>
        {hint && <p className="text-xs text-muted">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

export function VideoSettings({ businessId }: { businessId: string }) {
  const { tracks, reload: reloadTracks } = useTracks()
  const { status: social, reload: reloadSocial } = useSocialStatus()
  const toast = useToast()
  const { user, isAgency } = useAuth()
  const [v, setV] = useState<VideoSettingsValue>(VIDEO_DEFAULTS)
  const [saved, setSaved] = useState(JSON.stringify(VIDEO_DEFAULTS))
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [uploading, setUploading] = useState(false)
  const logoInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let off = false
    setLoading(true)
    db()
      .from('businesses')
      .select('video_settings')
      .eq('id', businessId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (off) return
        setLoading(false)
        if (error) return toast(error.message.includes('video_settings') ? 'Run the SQL for videos first' : error.message, 'error')
        const stored = (data?.video_settings ?? {}) as Partial<VideoSettingsValue>
        const next = { ...VIDEO_DEFAULTS, ...stored, publishTo: { ...VIDEO_DEFAULTS.publishTo, ...(stored.publishTo ?? {}) } }
        setV(next)
        setSaved(JSON.stringify(next))
        if (!stored.voice) setOpen(true) // first time: show the settings
      })
    return () => {
      off = true
    }
  }, [businessId]) // eslint-disable-line react-hooks/exhaustive-deps

  const set = <K extends keyof VideoSettingsValue>(k: K, val: VideoSettingsValue[K]) => setV((cur) => ({ ...cur, [k]: val }))
  const dirty = JSON.stringify(v) !== saved

  const addEmail = () => {
    const e = email.trim().toLowerCase()
    if (!e) return
    if (!emailOk(e)) return toast('Enter a valid email', 'error')
    if (!v.approverEmails.includes(e)) set('approverEmails', [...v.approverEmails, e])
    setEmail('')
  }

  const uploadLogo = async (file: File) => {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return toast('Use a PNG, JPG or WebP logo', 'error')
    if (file.size > 3 * 1024 * 1024) return toast('Logo must be under 3 MB', 'error')
    setUploading(true)
    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg'
    try {
      set('logoUrl', (await uploadFile(businessId, `logo-${Date.now()}.${ext}`, file, file.type)).url)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Upload failed', 'error')
    } finally {
      setUploading(false)
    }
  }

  const save = async () => {
    if (v.approval === 'yes' && v.approvers === 'people' && !v.approverEmails.length) return toast('Add at least one email for approvals', 'error')
    setSaving(true)
    const { error } = await db().from('businesses').update({ video_settings: v }).eq('id', businessId)
    setSaving(false)
    if (error) return toast(error.message, 'error')
    setSaved(JSON.stringify(v))
    toast('Video settings saved')
  }

  return (
    <Card className="mb-6 p-5">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center justify-between text-left">
        <span>
          <span className="block font-medium text-ink">Video settings</span>
          <span className="block text-sm text-muted">
            {v.format === 'vertical' ? 'Vertical' : 'Horizontal'} · {v.photosPerVideo} photos · {VOICES.find(([id]) => id === v.voice)?.[1].split(' —')[0] ?? 'Voice'} ·{' '}
            {v.approval === 'yes' ? 'approval on' : 'no approval'}
          </span>
        </span>
        <ChevronDown className={cn('size-5 text-muted transition', open && 'rotate-180')} />
      </button>

      {open &&
        (loading ? (
          <div className="flex h-24 items-center justify-center">
            <Loader2 className="size-5 animate-spin text-brand-700" />
          </div>
        ) : (
          <div className="mt-4 space-y-5">
            <div className="rounded-xl bg-canvas p-4 ring-1 ring-line">
              <p className="font-medium text-ink">Where should these videos be published?</p>
              <p className="mb-3 text-xs text-muted">Saved for when posting is switched on. Google uses the business's existing Google connection.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {CHANNELS.map(([k, label, hint]) => (
                  <div key={k} className="rounded-lg bg-white px-3 py-2.5 ring-1 ring-line">
                    <div className="flex items-center justify-between gap-3">
                      <span>
                        <span className="block text-sm font-medium text-ink">{label}</span>
                        <span className="block text-xs text-muted">{hint}</span>
                      </span>
                      <Toggle checked={v.publishTo[k]} onChange={(on) => set('publishTo', { ...v.publishTo, [k]: on })} label={label} />
                    </div>
                    {/* Same connections as Automate Posting → Social media (one per business, so connected there = connected here). */}
                    {(k === 'facebook' || k === 'instagram' || k === 'linkedin') && (
                      <SocialControls
                        platform={k === 'linkedin' ? 'linkedin' : 'meta'}
                        acc={k === 'linkedin' ? social?.linkedin : social?.meta}
                        onChange={reloadSocial}
                        handleReturn={k !== 'instagram'}
                        via={k === 'instagram'}
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* YouTube is never automatic (YouTube API policy): connect the channel here, upload each video yourself */}
            <div className="rounded-xl bg-canvas p-4 ring-1 ring-line">
              <p className="font-medium text-ink">YouTube channel</p>
              <p className="mb-3 text-xs text-muted">
                Videos are never uploaded to YouTube automatically. To publish a video, open it, click “Upload to YouTube”, check the title, description and privacy, and confirm.
              </p>
              <div className="rounded-lg bg-white px-3 py-2.5 ring-1 ring-line">
                <SocialControls platform="youtube" acc={social?.youtube} onChange={reloadSocial} handleReturn />
              </div>
            </div>

            <div className="rounded-xl bg-canvas p-4 ring-1 ring-line">
              <p className="mb-2 font-medium text-ink">Approve videos before they're published?</p>
              {(['no', 'yes'] as const).map((a) => (
                <label key={a} className="flex cursor-pointer items-center gap-2.5 py-1 text-[15px] text-ink">
                  <input type="radio" name="vappr" checked={v.approval === a} onChange={() => set('approval', a)} className="size-4 accent-[var(--color-brand-700)]" />
                  {a === 'no' ? 'No' : 'Yes'}
                </label>
              ))}
              {v.approval === 'yes' && (
                <div className="mt-2 rounded-lg border border-dashed border-line bg-white p-3">
                  <p className="mb-1 text-sm font-medium text-ink">Who should approve?</p>
                  {(
                    [
                      ['me', `Me (${user.email})`],
                      ['people', 'Specific people'],
                      ['nobody', 'Nobody — just show it here'],
                    ] as const
                  ).map(([k, label]) => (
                    <label key={k} className="flex cursor-pointer items-center gap-2.5 py-1 text-sm text-ink">
                      <input type="radio" name="vwho" checked={v.approvers === k} onChange={() => set('approvers', k)} className="size-4 accent-[var(--color-brand-700)]" />
                      {label}
                    </label>
                  ))}
                  {v.approvers === 'people' && (
                    <div className="mt-2 space-y-2">
                      <div className="flex gap-2">
                        <Input value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addEmail())} placeholder="person@email.com" type="email" />
                        <Button variant="outline" onClick={addEmail}>
                          Add
                        </Button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {v.approverEmails.map((e) => (
                          <span key={e} className="inline-flex items-center gap-1 rounded-md bg-brand-50 py-1 pl-2 pr-1 text-xs text-brand-800">
                            {e}
                            <button onClick={() => set('approverEmails', v.approverEmails.filter((x) => x !== e))} aria-label={`Remove ${e}`} className="rounded p-0.5 hover:bg-brand-100">
                              <X className="size-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="rounded-xl bg-canvas px-4 py-1 ring-1 ring-line">
              <Row label="Format" hint="Vertical suits Google, Reels and Shorts">
                <Segmented value={v.format} onChange={(f) => set('format', f)} options={[{ value: 'vertical', label: 'Vertical' }, { value: 'horizontal', label: 'Horizontal' }]} />
              </Row>
              <Row label="Photos per video" hint="About 6 seconds each">
                <select value={v.photosPerVideo} onChange={(e) => set('photosPerVideo', Number(e.target.value))} className="rounded-lg border border-line bg-white px-3 py-2 text-sm">
                  {[3, 4, 5, 6, 7, 8].map((n) => (
                    <option key={n} value={n}>
                      {n} photos
                    </option>
                  ))}
                </select>
              </Row>
              <Row label="Voice">
                <select value={v.voice} onChange={(e) => set('voice', e.target.value)} className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm sm:w-72">
                  {VOICES.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </Row>
              <Row label="Background music" hint="Plays softly under the voiceover">
                <MusicPicker value={v.musicTrackId} onChange={(x) => set('musicTrackId', x)} tracks={tracks} />
              </Row>
              {!!v.musicTrackId && (
                <Row label="Music volume" hint="Keep it low so the voice stays clear">
                  <div className="flex items-center gap-3 sm:w-72">
                    <input
                      type="range"
                      min={0.05}
                      max={0.4}
                      step={0.05}
                      value={v.musicVolume}
                      onChange={(e) => set('musicVolume', Number(e.target.value))}
                      className="w-full accent-[#9b30d9]"
                      aria-label="Music volume"
                    />
                    <span className="w-10 text-right text-sm text-muted">{Math.round(v.musicVolume * 100)}%</span>
                  </div>
                </Row>
              )}
              <Row label="Text on screen" hint="Shows each voiceover line as a caption">
                <Segmented value={v.textOverlay ? 'on' : 'off'} onChange={(x) => set('textOverlay', x === 'on')} options={[{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }]} />
              </Row>
              <Row label="Image effects" hint="Slow zoom on each photo">
                <Segmented value={v.imageEffects ? 'on' : 'off'} onChange={(x) => set('imageEffects', x === 'on')} options={[{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }]} />
              </Row>
              <Row label="Logo" hint="PNG with a transparent background looks best">
                <div className="flex items-center gap-2">
                  {v.logoUrl && <img src={v.logoUrl} alt="" className="h-10 max-w-28 rounded border border-line bg-white object-contain p-1" />}
                  <Button variant="outline" size="sm" icon={uploading ? Loader2 : ImagePlus} onClick={() => logoInput.current?.click()} disabled={uploading}>
                    {v.logoUrl ? 'Change' : 'Upload logo'}
                  </Button>
                  {v.logoUrl && (
                    <button onClick={() => set('logoUrl', '')} aria-label="Remove logo" className="rounded p-1.5 text-muted hover:text-red-700">
                      <Trash2 className="size-4" />
                    </button>
                  )}
                  <input
                    ref={logoInput}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    hidden
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      if (f) void uploadLogo(f)
                      e.target.value = ''
                    }}
                  />
                </div>
              </Row>
              <Row label="Logo watermark" hint="Small logo in the corner">
                <Segmented value={v.logoWatermark ? 'on' : 'off'} onChange={(x) => set('logoWatermark', x === 'on')} options={[{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }]} />
              </Row>
              <Row label="Intro logo" hint="Logo on white for the first 1.5 seconds">
                <Segmented value={v.introLogo ? 'on' : 'off'} onChange={(x) => set('introLogo', x === 'on')} options={[{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }]} />
              </Row>
            </div>
            {!v.logoUrl && (v.logoWatermark || v.introLogo) && <p className="-mt-3 text-xs text-amber-700">Upload a logo to use the watermark and intro.</p>}

            {/* Only agencies manage the shared music library, even if video settings are opened to clients later */}
            {isAgency && <MusicLibrary tracks={tracks} onChanged={() => void reloadTracks()} />}

            <div className="flex justify-end">
              <Button icon={saving ? Loader2 : Save} onClick={save} disabled={saving || !dirty}>
                {dirty ? 'Save settings' : 'Saved'}
              </Button>
            </div>
          </div>
        ))}
    </Card>
  )
}
