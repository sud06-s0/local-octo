// supabase/functions/gbp-photo-delete/index.ts
// Delete photos from the Google Business Profile (photo upload link page → "On your Google profile").
// POST JSON { k, photoIds } with the signed-in user's token (Authorization: Bearer …).
//   k        = the upload link's name (review_slug) or the business public key
//   photoIds = our photo ids (business_photos.id) or Google media names (accounts/…/locations/…/media/…)
// Allowed for agency logins, and client logins given "Optimize photos: Edit" (Settings → Users), who can open the business.
// For each photo: DELETE the media item on Google, then remove our copy (row + file). Photos customers added to Google
// can't be deleted by the owner; Google's error is returned for those.
// → { deleted, failed, errors: string[] }
// Verify JWT off (it checks the sign-in itself).

import { adminClient, getUser, isAgency, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { GoogleDisconnected } from '../_shared/gbp.ts'
import { gbpBase } from '../_shared/gbpPhotos.ts'
import { removeFiles } from '../_shared/storage.ts'

// deno-lint-ignore no-explicit-any
type Any = any

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in to Local Octo to delete photos from Google' }, 401)

  const body = (await req.json().catch(() => ({}))) as { k?: string; photoIds?: string[] }
  const k = String(body.k ?? '').toLowerCase()
  const ids = [...new Set((body.photoIds ?? []).map(String))].slice(0, 30)
  if (!/^[a-z0-9_-]{1,60}$/.test(k) || !ids.length) return json({ error: 'Pick photos to delete' }, 400)

  // The business: by its link name, or the public key (older links)
  const bySlug = await admin.from('businesses').select('id').eq('review_slug', k).maybeSingle()
  const biz = bySlug.data ?? (await admin.from('businesses').select('id').eq('public_key', k).maybeSingle()).data
  if (!biz) return json({ error: 'Link not found' }, 404)
  const businessId = String(biz.id)

  // Agency, or a client login with "Optimize photos: Edit", who can open this business
  if (!(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)
  if (!(await isAgency(admin, user.id))) {
    const { data: perm } = await admin.from('user_permissions').select('permissions').eq('user_id', user.id).maybeSingle()
    if ((perm?.permissions as Record<string, string> | null)?.photos !== 'edit') return json({ error: 'Not allowed' }, 403)
  }

  let token: string
  let base: string
  try {
    ;({ token, base } = await gbpBase(admin, businessId))
  } catch (e) {
    if (e instanceof GoogleDisconnected) return json({ error: 'Google Business Profile is not connected for this business. Connect it in Integrations.' }, 400)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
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
