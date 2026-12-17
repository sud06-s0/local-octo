// supabase/functions/photo-upload/index.ts
// Photos for a business.
//   GET  ?k=<public_key>                         -> { name, hasPassword }  (the public upload page)
//   POST multipart k, password, file             -> { ok }  photo uploaded from the password-protected link (/upload/<public_key>)
//   POST multipart k, password, file (video), thumb, duration -> { ok }  video (MP4 / MOV, up to 25 MB and 30 seconds,
//        Google's limit) saved in business_clips; thumb = a JPEG frame made in the browser
//   POST multipart k, password, action=list[, sync=1] -> { queued, uploaded, googleError } photos waiting to go to Google /
//        on Google right now (the business's own and customers' photos, latest 30; sync=1 asks Google again)
//   POST JSON { action: 'email', businessId, link } (signed in) -> emails the upload link + password to the signed-in user (Gmail)
//   POST JSON { action: 'gbp-info', businessId } (signed in) -> how many photos the Google Business Profile has
//   POST JSON { action: 'gbp-import', businessId, limit, customers, skipLogo } (signed in) -> copies the newest
//        Google profile photos (not already imported) into the photo library, source 'gbp'
// Files go to Cloudflare R2 (or the business-assets bucket if R2 isn't set up) under <business_id>/photos/. No login for the link: the password is the key.

import { adminClient, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { sendGmail } from '../_shared/email.ts'
import { GoogleDisconnected } from '../_shared/gbp.ts'
import { putFile, removeFiles } from '../_shared/storage.ts'
import { fillGoogleDates, gbpImport, gbpInfo, livePhotos, mediaKey } from '../_shared/gbpPhotos.ts'

const MAX_BYTES = 12 * 1024 * 1024
const MAX_VIDEO_BYTES = 25 * 1024 * 1024
const MAX_VIDEO_SEC = 30 // Google Business Profile videos: 30 seconds at most
const SHOW_LATEST = 30
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}

// deno-lint-ignore no-explicit-any
type Any = any

/** The upload link's business: by its name (review_slug) or the 24-character public key. */
async function findBusiness(admin: Any, k: string) {
  const cols = 'id, name, upload_password'
  if (/^[a-f0-9]{24}$/.test(k)) {
    const { data } = await admin.from('businesses').select(cols).eq('public_key', k).maybeSingle()
    if (data) return data
  }
  if (!/^[a-z0-9_-]{1,60}$/.test(k)) return null
  const { data } = await admin.from('businesses').select(cols).eq('review_slug', k).maybeSingle()
  return data ?? null
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  const admin = adminClient()

  if (req.method === 'GET') {
    const b = await findBusiness(admin, (new URL(req.url).searchParams.get('k') ?? '').toLowerCase())
    if (!b) return json({ error: 'Link not found' }, 404)
    return json({ name: b.name, hasPassword: !!b.upload_password })
  }
  if (req.method !== 'POST') return json({ error: 'Use GET or POST' }, 405)

  // Signed-in actions (JSON)
  if ((req.headers.get('content-type') ?? '').includes('application/json')) {
    const user = await getUser(req, admin)
    if (!user?.email) return json({ error: 'Sign in required' }, 401)
    const body = (await req.json().catch(() => ({}))) as Any
    if (!body.businessId || !['email', 'gbp-info', 'gbp-import'].includes(body.action ?? '')) return json({ error: 'Unknown action' }, 400)
    if (!(await isMember(admin, user.id, body.businessId))) return json({ error: 'Not allowed' }, 403)
    if (body.action === 'gbp-info' || body.action === 'gbp-import') {
      try {
        return json(body.action === 'gbp-info' ? await gbpInfo(admin, body.businessId) : await gbpImport(admin, body.businessId, body))
      } catch (e) {
        if (e instanceof GoogleDisconnected) return json({ error: 'Google Business Profile is not connected for this business. Connect it in Integrations.' }, 400)
        return json({ error: e instanceof Error ? e.message : String(e) }, 500)
      }
    }
    const { data: b } = await admin.from('businesses').select('name, upload_password, public_key').eq('id', body.businessId).single()
    if (!b?.upload_password) return json({ error: 'Set a link password first' }, 400)
    const link = String(body.link ?? '').startsWith('https://') ? String(body.link) : ''
    const { data: sl } = await admin.from('businesses').select('review_slug').eq('id', body.businessId).maybeSingle()
    if (!link.endsWith(`/upload/${b.public_key}`) && !(sl?.review_slug && link.endsWith(`/upload/${sl.review_slug}`))) return json({ error: 'Bad link' }, 400)
    const gUser = Deno.env.get('GMAIL_USER') ?? ''
    const gPass = (Deno.env.get('GMAIL_APP_PASSWORD') ?? '').replace(/\s/g, '')
    if (!gUser || !gPass) return json({ error: 'Email is not set up (GMAIL_USER / GMAIL_APP_PASSWORD)' }, 500)
    const text = `Upload photos for ${b.name} from your phone:\n\nLink: ${link}\nPassword: ${b.upload_password}\n\nSave this link on your phone's home screen to upload quickly.`
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#1f1b2e"><p>Upload photos for <b>${esc(b.name)}</b> from your phone:</p><p>Link: <a href="${esc(link)}">${esc(link)}</a><br>Password: <b>${esc(b.upload_password)}</b></p><p style="color:#6b6680">Save this link on your phone's home screen to upload quickly.</p></div>`
    const r = await sendGmail({ user: gUser, pass: gPass, from: Deno.env.get('GMAIL_FROM') || undefined }, { to: user.email, fromName: 'Local Octo', subject: `Photo upload link for ${b.name}`, text, html })
    return r.ok ? json({ ok: true, to: user.email }) : json({ error: r.error ?? 'Email failed' }, 502)
  }

  // The public link (multipart): password checked first
  const form = await req.formData().catch(() => null)
  if (!form) return json({ error: 'Bad upload' }, 400)
  const k = String(form.get('k') ?? '').toLowerCase()
  const password = String(form.get('password') ?? '')
  const file = form.get('file')
  const b = await findBusiness(admin, k)
  if (!b) return json({ error: 'Link not found' }, 404)
  if (!b.upload_password || !sameText(password, b.upload_password)) {
    await new Promise((r) => setTimeout(r, 800))
    return json({ error: 'Wrong password' }, 401)
  }

  if (form.get('action') === 'list') {
    await fillGoogleDates(admin, b.id).catch((e) => console.error('google photo dates', String(e)))
    // What's on Google right now (business's own and customers' photos); sync=1 asks Google again
    let googleError = ''
    const live = await livePhotos(admin, b.id, form.get('sync') === '1').catch((e) => {
      console.error('google photos live', String(e))
      googleError = e instanceof GoogleDisconnected ? 'The Google profile is not connected. Please ask your agency to connect it.' : 'Could not reach Google just now. Please try again in a minute.'
      return []
    })
    const cols = 'id, url, seo_description, seo_filename, geo_lat, geo_lng, optimized_at, created_at, gbp_uploaded_at, gbp_media_id, gbp_uploaded_media'
    const seo = (r: Any) => ({ optimized: !!r?.optimized_at, filename: r?.seo_filename ?? '', lat: r?.geo_lat ?? null, lng: r?.geo_lng ?? null })
    const [queued, uploaded] = await Promise.all([
      admin.from('business_photos').select(cols, { count: 'exact' }).eq('business_id', b.id).neq('source', 'gbp').is('gbp_uploaded_at', null).order('created_at', { ascending: false }).limit(200),
      admin.from('business_photos').select(cols, { count: 'exact' }).eq('business_id', b.id).or('gbp_uploaded_at.not.is.null,source.eq.gbp').order('gbp_uploaded_at', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }).limit(1000),
    ])
    const out = (rows: Any[] | null) => (rows ?? []).map((r) => ({ id: r.id, url: r.url, description: r.seo_description ?? '', at: r.gbp_uploaded_at ?? r.created_at, googleAt: r.gbp_uploaded_at ?? null, ...seo(r) }))
    // Videos (business_clips): ids start with "v-"; before the SQL is run there are none
    const { data: clipRows } = await admin
      .from('business_clips')
      .select('id, url, thumb_url, seo_description, seo_filename, optimized_at, gbp_uploaded_at, created_at, duration_sec')
      .eq('business_id', b.id)
      .order('created_at', { ascending: false })
      .limit(200)
    const clip = (r: Any) => ({
      id: `v-${r.id}`,
      url: r.url,
      thumb: r.thumb_url ?? '',
      video: true,
      duration: r.duration_sec ? Number(r.duration_sec) : null,
      description: r.seo_description ?? '',
      at: r.gbp_uploaded_at ?? r.created_at,
      googleAt: r.gbp_uploaded_at ?? null,
      optimized: !!r.optimized_at,
      filename: r.seo_filename ?? '',
      lat: null,
      lng: null,
    })
    const clipsWaiting = ((clipRows ?? []) as Any[]).filter((r) => !r.gbp_uploaded_at).map(clip)
    const clipsOnGoogle = ((clipRows ?? []) as Any[]).filter((r) => r.gbp_uploaded_at).map(clip)
    const rows = (uploaded.data ?? []) as Any[]
    const byKey = new Map<string, Any>()
    for (const r of rows) for (const n of [r.gbp_media_id, r.gbp_uploaded_media]) if (n) byKey.set(mediaKey(n), r)
    const matched = new Set(live.map((m) => byKey.get(m.key)?.id).filter(Boolean))
    const all = [
      ...clipsOnGoogle,
      ...live.map((m) => ({ id: `g-${m.key}`, url: m.url, thumb: m.thumb, description: byKey.get(m.key)?.seo_description || m.description, at: m.at, googleAt: m.at || null, customer: m.customer, ...seo(byKey.get(m.key)) })),
      ...out(rows.filter((r) => !matched.has(r.id))),
    ]
      .sort((x, y) => (Date.parse(y.googleAt ?? '') || 0) - (Date.parse(x.googleAt ?? '') || 0))
      .slice(0, SHOW_LATEST)
    return json({ queued: [...clipsWaiting, ...out(queued.data)], uploaded: all, queuedCount: (queued.count ?? 0) + clipsWaiting.length, uploadedCount: all.length, googleError })
  }

  // No file: just checking the password
  if (!(file instanceof File)) return json({ ok: true, checked: true })

  // A video: saved in business_clips with the frame the browser made
  if (/^video\//.test(file.type)) {
    if (!/^video\/(mp4|quicktime)$/.test(file.type)) return json({ error: 'Videos must be MP4 or MOV' }, 400)
    if (file.size > MAX_VIDEO_BYTES) return json({ error: 'Video is too large (max 25 MB)' }, 400)
    const duration = Number(form.get('duration')) || 0
    if (duration > MAX_VIDEO_SEC + 0.5) return json({ error: `Google takes videos up to ${MAX_VIDEO_SEC} seconds — this one is ${Math.round(duration)} s` }, 400)
    const thumb = form.get('thumb')
    const id = crypto.randomUUID()
    const ext = file.type === 'video/quicktime' ? 'mov' : 'mp4'
    let v: { path: string; url: string }
    let t: { path: string; url: string } | null = null
    try {
      v = await putFile(admin, `${b.id}/videos/${id}.${ext}`, new Uint8Array(await file.arrayBuffer()), file.type)
      if (thumb instanceof File && thumb.type === 'image/jpeg' && thumb.size < 3 * 1024 * 1024) t = await putFile(admin, `${b.id}/videos/${id}.jpg`, new Uint8Array(await thumb.arrayBuffer()), 'image/jpeg')
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : 'Upload failed' }, 500)
    }
    const ins = await admin.from('business_clips').insert({
      business_id: b.id,
      path: v.path,
      url: v.url,
      thumb_path: t?.path ?? null,
      thumb_url: t?.url ?? null,
      size_bytes: file.size,
      duration_sec: duration || null,
      width: Number(form.get('width')) || null,
      height: Number(form.get('height')) || null,
      source: 'link',
    })
    if (ins.error) {
      await removeFiles(admin, [v.path, t?.path])
      return json({ error: ins.error.message.includes('business_clips') ? 'Videos are not switched on yet (run 20261217000005_business_clips.sql)' : ins.error.message }, 500)
    }
    return json({ ok: true })
  }
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return json({ error: 'Only JPG, PNG or WebP photos' }, 400)
  if (file.size > MAX_BYTES) return json({ error: 'Photo is too large (max 12 MB)' }, 400)
  const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg'
  let saved: { path: string; url: string }
  try {
    saved = await putFile(admin, `${b.id}/photos/${crypto.randomUUID()}.${ext}`, new Uint8Array(await file.arrayBuffer()), file.type)
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Upload failed' }, 500)
  }
  const { path, url } = saved
  const width = Number(form.get('width')) || null
  const height = Number(form.get('height')) || null
  const ins = await admin.from('business_photos').insert({ business_id: b.id, path, url, width, height, size_bytes: file.size, source: 'link' })
  if (ins.error) {
    await removeFiles(admin, [path])
    return json({ error: ins.error.message }, 500)
  }
  return json({ ok: true })
})
