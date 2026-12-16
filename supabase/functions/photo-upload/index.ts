// supabase/functions/photo-upload/index.ts
// Photos for a business.
//   GET  ?k=<public_key>                         -> { name, hasPassword }  (the public upload page)
//   POST multipart k, password, file             -> { ok }  photo uploaded from the password-protected link (/upload/<public_key>)
//   POST multipart k, password, action=list      -> { queued, uploaded } photos waiting to go to Google / already on Google
//                                                   (each { id, url, description, at, googleAt }, newest first; counts in queuedCount, uploadedCount)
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
import { fillGoogleDates, gbpImport, gbpInfo } from '../_shared/gbpPhotos.ts'

const MAX_BYTES = 12 * 1024 * 1024
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}

/* ---------------- Google Business Profile photos: see _shared/gbpPhotos.ts ---------------- */

// deno-lint-ignore no-explicit-any
type Any = any

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  const admin = adminClient()

  if (req.method === 'GET') {
    const k = new URL(req.url).searchParams.get('k') ?? ''
    if (!/^[a-f0-9]{24}$/.test(k)) return json({ error: 'Link not found' }, 404)
    const { data: b } = await admin.from('businesses').select('name, upload_password').eq('public_key', k).maybeSingle()
    if (!b) return json({ error: 'Link not found' }, 404)
    return json({ name: b.name, hasPassword: !!b.upload_password })
  }
  if (req.method !== 'POST') return json({ error: 'Use GET or POST' }, 405)

  // Signed-in: email the link and password to yourself
  if ((req.headers.get('content-type') ?? '').includes('application/json')) {
    const user = await getUser(req, admin)
    if (!user?.email) return json({ error: 'Sign in required' }, 401)
    const body = (await req.json().catch(() => ({}))) as { action?: string; businessId?: string; link?: string; limit?: number; customers?: boolean; skipLogo?: boolean }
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
    if (!link.endsWith(`/upload/${b.public_key}`)) return json({ error: 'Bad link' }, 400)
    const gUser = Deno.env.get('GMAIL_USER') ?? ''
    const gPass = (Deno.env.get('GMAIL_APP_PASSWORD') ?? '').replace(/\s/g, '')
    if (!gUser || !gPass) return json({ error: 'Email is not set up (GMAIL_USER / GMAIL_APP_PASSWORD)' }, 500)
    const text = `Upload photos for ${b.name} from your phone:\n\nLink: ${link}\nPassword: ${b.upload_password}\n\nSave this link on your phone's home screen to upload quickly.`
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#1f1b2e"><p>Upload photos for <b>${esc(b.name)}</b> from your phone:</p><p>Link: <a href="${esc(link)}">${esc(link)}</a><br>Password: <b>${esc(b.upload_password)}</b></p><p style="color:#6b6680">Save this link on your phone's home screen to upload quickly.</p></div>`
    const r = await sendGmail({ user: gUser, pass: gPass, from: Deno.env.get('GMAIL_FROM') || undefined }, { to: user.email, fromName: 'Local Octo', subject: `Photo upload link for ${b.name}`, text, html })
    return r.ok ? json({ ok: true, to: user.email }) : json({ error: r.error ?? 'Email failed' }, 502)
  }

  // Public upload link
  const form = await req.formData().catch(() => null)
  if (!form) return json({ error: 'Bad upload' }, 400)
  const k = String(form.get('k') ?? '')
  const password = String(form.get('password') ?? '')
  const file = form.get('file')
  if (!/^[a-f0-9]{24}$/.test(k)) return json({ error: 'Link not found' }, 404)
  const { data: b } = await admin.from('businesses').select('id, upload_password').eq('public_key', k).maybeSingle()
  if (!b) return json({ error: 'Link not found' }, 404)
  if (!b.upload_password || !sameText(password, b.upload_password)) {
    await new Promise((r) => setTimeout(r, 800)) // slow down guessing
    return json({ error: 'Wrong password' }, 401)
  }
  // The photos on the upload page: queued for Google, and already on Google
  if (form.get('action') === 'list') {
    // Photos imported from Google without the date they went on Google: fill it from Google first (at most every 10 min)
    await fillGoogleDates(admin, b.id).catch((e) => console.error('google photo dates', String(e)))
    const cols = 'id, url, seo_description, created_at, gbp_uploaded_at'
    const [queued, uploaded] = await Promise.all([
      admin.from('business_photos').select(cols, { count: 'exact' }).eq('business_id', b.id).neq('source', 'gbp').is('gbp_uploaded_at', null).order('created_at', { ascending: false }).limit(200),
      admin.from('business_photos').select(cols, { count: 'exact' }).eq('business_id', b.id).or('gbp_uploaded_at.not.is.null,source.eq.gbp').order('gbp_uploaded_at', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }).limit(200),
    ])
    const out = (rows: Any[] | null) => (rows ?? []).map((r) => ({ id: r.id, url: r.url, description: r.seo_description ?? '', at: r.gbp_uploaded_at ?? r.created_at, googleAt: r.gbp_uploaded_at ?? null }))
    return json({ queued: out(queued.data), uploaded: out(uploaded.data), queuedCount: queued.count ?? 0, uploadedCount: uploaded.count ?? 0 })
  }
  if (!(file instanceof File)) return json({ ok: true, checked: true }) // password check only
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
