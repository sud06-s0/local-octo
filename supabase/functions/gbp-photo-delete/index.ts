// supabase/functions/gbp-photo-delete/index.ts
// Delete photos from the Google Business Profile (photo upload link page → "On your Google profile").
// POST JSON { k, photoIds } with the signed-in user's token (Authorization: Bearer …).
//   k        = the upload link's name (review_slug) or the business public key
//   photoIds = our photo ids (business_photos.id) or Google media names (accounts/…/locations/…/media/…)
// Allowed for agency logins, and client logins given "Optimize photos: Edit" (Settings → Users), who can open the business.
// For each photo: DELETE the media item on Google, then remove our copy (row + file). Photos customers added to Google
// can't be deleted by the owner; Google's error is returned for those.
// → { deleted, failed, errors: string[] }
// Push to Google by hand ("Waiting to go to your Google profile"): { action: 'push', k, pushIds } → { pushed, failed, errors }
//   up to 5 optimized photos that aren't on Google yet, with their description. Same people as deleting. They count for
//   the week's automatic uploads (image-seo dripUpload). pushIds, not photoIds: an older version of this function would
//   take photoIds as photos to delete.
// Agency key for the upload link page (so the tools show on give-review.com, where nobody is signed in):
//   { action: 'mint', k } (signed in: agency or "Optimize photos: Edit") → { key, expires } — the app adds it to the
//        link it opens (#a=<key>); valid 12 hours, for that business only (HMAC with the service role key)
//   { action: 'verify', k, key } → { ok }   the page shows Optimize / Delete / Sync / Delete from Google when ok
//   Deleting accepts { key } instead of a sign-in.
// Verify JWT off (it checks the sign-in itself).

import { adminClient, getUser, isAgency, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { gbp, GoogleDisconnected } from '../_shared/gbp.ts'
import { gbpBase } from '../_shared/gbpPhotos.ts'
import { removeFiles } from '../_shared/storage.ts'

// deno-lint-ignore no-explicit-any
type Any = any

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const PUSH_MAX = 5
const HOURS = 12
const b64url = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
async function sign(text: string) {
  const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(`upload-agency:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)))
}
/** "<expires unix>.<signature of businessId|expires>" */
async function mintKey(businessId: string) {
  const exp = Math.floor(Date.now() / 1000) + HOURS * 3600
  return { key: `${exp}.${await sign(`${businessId}|${exp}`)}`, expires: new Date(exp * 1000).toISOString() }
}
/** Agency logins: "A<expires>.<signature of agency|expires>", 180 days, every business. The upload page keeps it in
 *  the browser, so the tools show there even when the link is opened on its own later. */
const AGENCY_DAYS = 180
async function mintAgencyKey() {
  const exp = Math.floor(Date.now() / 1000) + AGENCY_DAYS * 86400
  return { key: `A${exp}.${await sign(`agency|${exp}`)}`, expires: new Date(exp * 1000).toISOString() }
}
async function keyOk(businessId: string, key: string) {
  const agencyWide = String(key).startsWith('A')
  const [exp, sig] = String(key).replace(/^A/, '').split('.')
  if (!/^\d+$/.test(exp ?? '') || !sig || Number(exp) * 1000 < Date.now()) return false
  const want = await sign(agencyWide ? `agency|${exp}` : `${businessId}|${exp}`)
  if (want.length !== sig.length) return false
  let diff = 0
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i)
  return diff === 0
}

/** Optimized photos → the profile's photos, one after the other. */
async function push(admin: Any, businessId: string, token: string, base: string, ids: string[]) {
  let pushed = 0
  const errors: string[] = []
  for (const id of ids) {
    // Taken first, only when it isn't on Google: two clicks (or the automatic upload) never send the same photo twice
    const { data: p, error } = await admin
      .from('business_photos')
      .update({ gbp_uploaded_at: new Date().toISOString() })
      .eq('id', id)
      .eq('business_id', businessId)
      .neq('source', 'gbp')
      .not('optimized_at', 'is', null)
      .is('gbp_uploaded_at', null)
      .is('gbp_uploaded_media', null)
      .select('id, url, seo_url, seo_description')
      .maybeSingle()
    if (error || !p) {
      errors.push(error?.message ?? 'A photo is not optimized yet, or is on Google already')
      continue
    }
    try {
      const m = await gbp(token, `${base}/media`, {
        method: 'POST',
        body: JSON.stringify({ mediaFormat: 'PHOTO', locationAssociation: { category: 'ADDITIONAL' }, sourceUrl: p.seo_url || p.url, description: p.seo_description ?? '' }),
      })
      const { error: e } = await admin.from('business_photos').update({ gbp_uploaded_media: m?.name ?? null, seo_error: null }).eq('id', id)
      if (e) console.error('push saved', id, e.message)
      pushed++
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      await admin.from('business_photos').update({ gbp_uploaded_at: null, seo_error: `Google upload failed: ${msg}`.slice(0, 400) }).eq('id', id)
      errors.push(msg)
    }
  }
  return { pushed, failed: ids.length - pushed, errors: [...new Set(errors)] }
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const body = (await req.json().catch(() => ({}))) as { action?: string; k?: string; key?: string; photoIds?: string[]; pushIds?: string[] }
  const k = String(body.k ?? '').toLowerCase()
  if (!/^[a-z0-9_-]{1,60}$/.test(k)) return json({ error: 'Link not found' }, 404)

  // The business: by its link name, or the public key (older links)
  const bySlug = await admin.from('businesses').select('id').eq('review_slug', k).maybeSingle()
  const biz = bySlug.data ?? (await admin.from('businesses').select('id').eq('public_key', k).maybeSingle()).data
  if (!biz) return json({ error: 'Link not found' }, 404)
  const businessId = String(biz.id)

  if (body.action === 'verify') return json({ ok: await keyOk(businessId, String(body.key ?? '')) })

  // Agency, or a client login with "Optimize photos: Edit", who can open this business — or a valid agency key
  const viaKey = body.action !== 'mint' && !!body.key && (await keyOk(businessId, String(body.key)))
  if (!viaKey) {
    const user = await getUser(req, admin)
    if (!user) return json({ error: 'Open the upload link from Local Octo (Automation → Upload Images) to use this' }, 401)
    if (!(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)
    if (await isAgency(admin, user.id)) {
      if (body.action === 'mint') return json(await mintAgencyKey())
    } else {
      const { data: perm } = await admin.from('user_permissions').select('permissions').eq('user_id', user.id).maybeSingle()
      if ((perm?.permissions as Record<string, string> | null)?.photos !== 'edit') return json({ error: 'Not allowed' }, 403)
    }
  }
  if (body.action === 'mint') return json(await mintKey(businessId))

  const pushing = body.action === 'push'
  const ids = [...new Set(((pushing ? body.pushIds : body.photoIds) ?? []).map(String))].slice(0, 30)
  if (pushing && (!ids.length || !ids.every((id) => UUID.test(id)))) return json({ error: 'Pick optimized photos first' }, 400)
  if (pushing && ids.length > PUSH_MAX) return json({ error: `Up to ${PUSH_MAX} photos in one go` }, 400)
  if (!ids.length) return json({ error: 'Pick photos to delete' }, 400)

  let token: string
  let base: string
  try {
    ;({ token, base } = await gbpBase(admin, businessId))
  } catch (e) {
    if (e instanceof GoogleDisconnected) return json({ error: 'Google Business Profile is not connected for this business. Connect it in Integrations.' }, 400)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
  if (pushing) return json(await push(admin, businessId, token, base, ids))
  // accounts/…/locations/… of this business: only its own media can be deleted
  const location = base.replace('https://mybusiness.googleapis.com/v4/', '')

  // Google media name for each id
  const rowIds = ids.filter((id) => UUID.test(id))
  const { data: rows } = rowIds.length
    ? await admin.from('business_photos').select('id, gbp_media_id, gbp_uploaded_media').eq('business_id', businessId).in('id', rowIds)
    : { data: [] as Any[] }
  const names = new Map<string, string>()
  for (const id of ids) {
    if (UUID.test(id)) {
      const r = (rows ?? []).find((x: Any) => x.id === id)
      const name = r?.gbp_media_id || r?.gbp_uploaded_media
      if (name) names.set(id, String(name))
    } else if (id.startsWith(`${location}/media/`)) names.set(id, id)
  }

  let deleted = 0
  const errors: string[] = []
  for (const id of ids) {
    const name = names.get(id)
    if (!name || !name.startsWith(`${location}/media/`)) {
      errors.push('A photo is not on this business’s Google profile')
      continue
    }
    try {
      const res = await fetch(`https://mybusiness.googleapis.com/v4/${name}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
      // Already gone on Google counts as deleted
      if (!res.ok && res.status !== 404) {
        const b = await res.json().catch(() => ({}))
        throw new Error(b?.error?.message || `Google HTTP ${res.status}`)
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      errors.push(/permission|forbidden|not allowed/i.test(msg) ? 'Google doesn’t let the owner delete photos customers added' : msg)
      continue
    }
    // Our copies of it: rows (imported or uploaded by us) and their files
    const { data: ours } = await admin
      .from('business_photos')
      .select('id, path')
      .eq('business_id', businessId)
      .or(`gbp_media_id.eq.${name},gbp_uploaded_media.eq.${name}`)
    if (ours?.length) {
      await admin.from('business_photos').delete().in('id', ours.map((r: Any) => r.id))
      await removeFiles(admin, ours.map((r: Any) => String(r.path)).filter(Boolean)).catch((e) => console.error('photo files', String(e)))
    }
    deleted++
  }
  return json({ deleted, failed: ids.length - deleted, errors: [...new Set(errors)] })
})
