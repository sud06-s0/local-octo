// video-render/server.mjs
// Local Octo video renderer for Google Cloud Run.
// POST /render  { videoId }   header: Authorization: Bearer <RENDER_SECRET>
// Reads the video row from Supabase, makes a voiceover per scene with Google Text-to-Speech,
// builds the MP4 with ffmpeg (photo slideshow + captions + logo), uploads it to <business_id>/videos/<id>.mp4
// on Cloudflare R2 (or the Supabase business-assets bucket if R2 isn't set) and marks the row 'ready' (or 'failed').
// Env: SUPABASE_URL, SUPABASE_SECRET_KEY, RENDER_SECRET, and for R2: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
// R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_URL. Text-to-Speech uses the Cloud Run service account.

import http from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rename, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { timingSafeEqual } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { AwsClient } from 'aws4fetch'

const run = promisify(execFile)
const PORT = Number(process.env.PORT || 8080)
const FONT = process.env.FONT_FILE || '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
const BUCKET = 'business-assets'
const FPS = 30

/* ---------------- storage: R2 when configured ---------------- */
const R2 = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_PUBLIC_URL'].every((k) => process.env[k]?.trim())
const r2 = R2 ? new AwsClient({ accessKeyId: process.env.R2_ACCESS_KEY_ID.trim(), secretAccessKey: process.env.R2_SECRET_ACCESS_KEY.trim(), service: 's3', region: 'auto' }) : null
const r2Url = (key) => `https://${process.env.R2_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com/${process.env.R2_BUCKET.trim()}/${key}`

async function saveVideo(supa, key, bytes) {
  if (r2) {
    const res = await r2.fetch(r2Url(key), { method: 'PUT', body: bytes, headers: { 'Content-Type': 'video/mp4', 'Cache-Control': 'public, max-age=31536000, immutable' }, signal: AbortSignal.timeout(120_000) })
    if (!res.ok) throw new Error(`R2 upload failed (${res.status})`)
    return { path: `r2:${key}`, url: `${process.env.R2_PUBLIC_URL.trim().replace(/\/+$/, '')}/${key}` }
  }
  const up = await supa.storage.from(BUCKET).upload(key, bytes, { contentType: 'video/mp4', upsert: true })
  if (up.error) throw new Error(up.error.message)
  return { path: key, url: supa.storage.from(BUCKET).getPublicUrl(key).data.publicUrl }
}

async function removeVideo(supa, p) {
  if (!p) return
  if (p.startsWith('r2:')) {
    if (r2) await r2.fetch(r2Url(p.slice(3)), { method: 'DELETE' }).catch(() => {})
  } else await supa.storage.from(BUCKET).remove([p]).catch(() => {})
}
const DEFAULT_VOICE = 'en-IN-Chirp3-HD-Kore'
const FALLBACK_VOICES = { female: 'en-IN-Neural2-A', male: 'en-IN-Neural2-B' }
const MALE = ['Charon', 'Puck', 'Fenrir', 'Orus']

const db = () =>
  createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    // Every Supabase call gives up after 2 minutes instead of waiting forever
    global: { fetch: (url, init = {}) => fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(120_000) }) },
  })

function authorized(req) {
  const secret = process.env.RENDER_SECRET || ''
  const got = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!secret || got.length !== secret.length) return false
  return timingSafeEqual(Buffer.from(got), Buffer.from(secret))
}

/* ---------------- Google Text-to-Speech (service account token from the metadata server) ---------------- */

let token = { value: '', exp: 0 }
const t0 = { v: Date.now() }
const step = (msg) => console.log(`[render +${((Date.now() - t0.v) / 1000).toFixed(1)}s] ${msg}`)

async function googleToken() {
  if (token.value && Date.now() < token.exp - 60_000) return token.value
  const res = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
    headers: { 'Metadata-Flavor': 'Google' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`Could not get a Google token (${res.status})`)
  const body = await res.json()
  token = { value: body.access_token, exp: Date.now() + body.expires_in * 1000 }
  return token.value
}

async function synthesize(text, voice, file) {
  if (process.env.TTS_MOCK === '1') {
    // Local testing without Google: silence, about 0.38 s per word
    const sec = Math.max(1.5, text.split(/\s+/).length * 0.38).toFixed(2)
    await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', sec, '-c:a', 'libmp3lame', file])
    return
  }
  const call = async (name) => {
    const res = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await googleToken()}` },
      body: JSON.stringify({ input: { text }, voice: { languageCode: name.slice(0, 5), name }, audioConfig: { audioEncoding: 'MP3' } }),
      signal: AbortSignal.timeout(45_000),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body?.error?.message || `Text-to-Speech failed (${res.status})`)
    return Buffer.from(body.audioContent, 'base64')
  }
  let audio
  try {
    audio = await call(voice)
  } catch (e) {
    const fallback = MALE.some((m) => voice.endsWith(m)) ? FALLBACK_VOICES.male : FALLBACK_VOICES.female
    if (voice === fallback) throw e
    console.warn(`Voice ${voice} failed (${e.message}), using ${fallback}`)
    audio = await call(fallback)
  }
  await writeFile(file, audio)
}

/* ---------------- helpers ---------------- */

async function duration(file) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file])
  return Number(stdout.trim()) || 0
}

async function download(url, file) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Error(`Could not download ${url} (${res.status})`)
  await writeFile(file, Buffer.from(await res.arrayBuffer()))
}

/** Wrap a caption into lines of about `max` characters (at most `limit` lines). */
export function wrap(text, max, limit = 5) {
  const lines = []
  let cur = ''
  for (const w of String(text).replace(/\s+/g, ' ').trim().split(' ')) {
    if (!w) continue
    if ((cur + ' ' + w).trim().length > max && cur) {
      lines.push(cur)
      cur = w
    } else cur = (cur + ' ' + w).trim()
  }
  if (cur) lines.push(cur)
  if (lines.length > limit) {
    const kept = lines.slice(0, limit)
    kept[limit - 1] = kept[limit - 1].replace(/[.,;:!?]?$/, '…')
    return kept
  }
  return lines
}

const ENC = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2']

/* ---------------- render ---------------- */

export async function render(job, dir) {
  const s = job.settings || {}
  const vertical = s.format !== 'horizontal'
  const W = vertical ? 720 : 1280
  const H = vertical ? 1280 : 720
  const scenes = (job.scenes || []).filter((x) => x?.url)
  if (!scenes.length) throw new Error('No photos in this video')
  const voice = s.voice || DEFAULT_VOICE
  const effects = s.imageEffects !== false
  const captions = s.textOverlay !== false
  const logo = s.logoUrl ? path.join(dir, 'logo') : ''
  if (logo) await download(s.logoUrl, logo)
  const watermark = Boolean(logo && s.logoWatermark !== false)
  const segments = []

  // Optional intro: logo on white, 1.6 s
  if (logo && s.introLogo !== false) {
    const out = path.join(dir, 'seg_intro.mp4')
    const lw = Math.round(W * 0.45)
    await run('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', `color=white:s=${W}x${H}:d=1.6:r=${FPS}`, '-i', logo,
      '-f', 'lavfi', '-t', '1.6', '-i', 'anullsrc=r=44100:cl=stereo',
      '-filter_complex', `[1:v]scale=${lw}:-1[l];[0:v][l]overlay=(W-w)/2:(H-h)/2,fade=t=in:st=0:d=0.4,fade=t=out:st=1.3:d=0.3,format=yuv420p[v]`,
      '-map', '[v]', '-map', '2:a', '-t', '1.6', ...ENC, out,
    ])
    segments.push(out)
  }

  let total = 0
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i]
    const img = path.join(dir, `p${i}`)
    const voiceFile = path.join(dir, `a${i}.mp3`)
    step(`scene ${i + 1}/${scenes.length}: downloading photo`)
    await download(sc.url, img)
    const text = String(sc.text || '').trim()
    let seg = 3
    if (text) {
      step(`scene ${i + 1}: voiceover`)
      await synthesize(text, voice, voiceFile)
      seg = Math.max(2.5, (await duration(voiceFile)) + 0.45)
    }
    total += seg
    const frames = Math.ceil(seg * FPS)
    const inputs = ['-loop', '1', '-framerate', String(FPS), '-t', seg.toFixed(2), '-i', img]
    inputs.push(...(text ? ['-i', voiceFile] : ['-f', 'lavfi', '-t', seg.toFixed(2), '-i', 'anullsrc=r=44100:cl=stereo']))
    if (watermark) inputs.push('-i', logo)

    const cover = `scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},setsar=1`
    const zoom = i % 2 === 0 ? `min(1+0.0007*on,1.14)` : `max(1.14-0.0007*on,1)`
    let v = effects
      ? `[0:v]${cover},zoompan=z='${zoom}':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${W}x${H}:fps=${FPS}`
      : `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${FPS}`
    if (captions && text) {
      const capFile = path.join(dir, `c${i}.txt`)
      await writeFile(capFile, wrap(text, vertical ? 26 : 52, vertical ? 5 : 3).join('\n'))
      const fs = vertical ? 36 : 34
      v += `,drawtext=fontfile=${FONT}:textfile=${capFile}:expansion=none:fontcolor=white:fontsize=${fs}:line_spacing=10:box=1:boxcolor=black@0.55:boxborderw=18:x=(w-text_w)/2:y=h-text_h-${Math.round(H * 0.1)}`
    }
    const fades = `fade=t=in:st=0:d=0.3,fade=t=out:st=${(seg - 0.3).toFixed(2)}:d=0.3`
    let graph = ''
    if (watermark) graph = `${v}[base];[2:v]scale=${Math.round(W * 0.16)}:-1,format=rgba,colorchannelmixer=aa=0.85[lg];[base][lg]overlay=W-w-24:24,${fades}[vo]`
    else graph = `${v},${fades}[vo]`
    const outV = '[vo]'
    graph += `;[1:a]aformat=sample_rates=44100:channel_layouts=stereo,apad,atrim=0:${seg.toFixed(2)},asetpts=N/SR/TB[a]`
    const out = path.join(dir, `seg${i}.mp4`)
    step(`scene ${i + 1}: rendering ${seg.toFixed(1)}s`)
    await run('ffmpeg', ['-y', ...inputs, '-filter_complex', graph, '-map', outV, '-map', '[a]', '-frames:v', String(frames), ...ENC, out], { maxBuffer: 1 << 24 })
    segments.push(out)
  }

  step('joining scenes')
  const list = path.join(dir, 'list.txt')
  await writeFile(list, segments.map((f) => `file '${f}'`).join('\n'))
  const joined = path.join(dir, 'joined.mp4')
  await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', joined])
  const final = path.join(dir, 'video.mp4')

  // Background music under the voiceover: looped to the video length, faded in and out
  if (s.musicUrl) {
    step('adding background music')
    const music = path.join(dir, 'music')
    await download(s.musicUrl, music)
    const len = await duration(joined)
    const vol = Math.min(1, Math.max(0.02, Number(s.musicVolume) || 0.15))
    const fadeOut = Math.max(0, len - 2.5).toFixed(2)
    const graph =
      `[1:a]aformat=sample_rates=44100:channel_layouts=stereo,volume=${vol},afade=t=in:st=0:d=1.5,afade=t=out:st=${fadeOut}:d=2.5[m];` +
      `[0:a][m]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[a]`
    await run('ffmpeg', ['-y', '-i', joined, '-stream_loop', '-1', '-i', music, '-filter_complex', graph, '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-t', len.toFixed(2), '-movflags', '+faststart', final])
  } else await rename(joined, final)
  return { file: final, duration: Math.round((await duration(final)) * 10) / 10 || Math.round(total) }
}

async function handle(videoId) {
  const supa = db()
  t0.v = Date.now()
  step(`request for video ${videoId}: reading it from Supabase (${String(process.env.SUPABASE_URL || 'SUPABASE_URL not set').replace(/^https?:\/\//, '')})`)
  const { data: job, error } = await supa.from('business_videos').select('*').eq('id', videoId).maybeSingle()
  if (error || !job) throw new Error(error?.message || 'Video not found')
  const dir = await mkdtemp(path.join(tmpdir(), 'lo-video-'))
  step(`start video ${videoId} (${(job.scenes || []).length} scenes)`)
  try {
    const { file, duration: sec } = await render(job, dir)
    step('uploading')
    const { path: objectPath, url } = await saveVideo(supa, `${job.business_id}/videos/${job.id}-${Date.now()}.mp4`, await readFile(file))
    await removeVideo(supa, job.video_path)
    const approval = job.settings?.approval !== 'no'
    await supa
      .from('business_videos')
      .update({ status: approval ? 'ready' : 'approved', video_path: objectPath, video_url: url, duration_sec: sec, error: null, updated_at: new Date().toISOString() })
      .eq('id', job.id)
    step('done')
    return { ok: true, url, duration: sec }
  } catch (e) {
    const message = String(e?.stderr || e?.message || e).slice(-600)
    console.error(message)
    await supa.from('business_videos').update({ status: 'failed', error: message, updated_at: new Date().toISOString() }).eq('id', job.id)
    throw e
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  http
    .createServer(async (req, res) => {
      if (req.method === 'GET' && req.url === '/') return send(res, 200, { ok: true, service: 'video-render' })
      if (req.method !== 'POST' || !req.url?.startsWith('/render')) return send(res, 404, { error: 'Not found' })
      if (!authorized(req)) return send(res, 401, { error: 'Not allowed' })
      let raw = ''
      for await (const chunk of req) raw += chunk
      const videoId = (() => {
        try {
          return JSON.parse(raw).videoId
        } catch {
          return ''
        }
      })()
      if (!/^[0-9a-f-]{36}$/i.test(String(videoId || ''))) return send(res, 400, { error: 'videoId is required' })
      try {
        send(res, 200, await handle(videoId))
      } catch (e) {
        send(res, 500, { error: String(e?.message || e).slice(0, 300) })
      }
    })
    .listen(PORT, () => console.log(`video-render listening on ${PORT}`))
}
