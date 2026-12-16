// supabase/functions/_shared/gbpPhotos.ts
// Google Business Profile photos: list them and copy the newest (not already imported) into the photo library
// (business_photos, source 'gbp'). Used by photo-upload (Import from Google) and posts (automatic posting pulls
// photos from Google when it has none to use).
import { accessTokenFor, gbp } from './gbp.ts'
import { putFile, removeFiles } from './storage.ts'

// deno-lint-ignore no-explicit-any
type Any = any
export const MAX_IMPORT = 50

export async function gbpBase(admin: Any, businessId: string) {
  const { token, conn } = await accessTokenFor(admin, businessId)
  if (!conn.account_name || !conn.location_name) throw new Error('Choose which Google business to use in Integrations first.')
  return { token, base: `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}` }
}

export async function listMedia(token: string, url: string, cap: number): Promise<Any[]> {
  const out: Any[] = []
  let page = ''
  do {
    const body = await gbp(token, `${url}?pageSize=100${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`)
    out.push(...(body?.mediaItems ?? []))
    page = body?.nextPageToken ?? ''
  } while (page && out.length < cap)
  return out
}

export async function gbpInfo(admin: Any, businessId: string) {
  const { token, base } = await gbpBase(admin, businessId)
  const [own, cust, done] = await Promise.all([
    gbp(token, `${base}/media?pageSize=1`).catch(() => null),
    gbp(token, `${base}/media/customers?pageSize=1`).catch(() => null),
    admin.from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', businessId).eq('source', 'gbp'),
  ])
  return { owner: own?.totalMediaItemCount ?? own?.mediaItems?.length ?? 0, customers: cust?.totalMediaItemCount ?? cust?.mediaItems?.length ?? 0, imported: done.count ?? 0 }
}

export async function gbpImport(admin: Any, businessId: string, opts: { limit?: number; customers?: boolean; skipLogo?: boolean }) {
  const limit = Math.min(MAX_IMPORT, Math.max(1, Number(opts.limit) || 10))
  const { token, base } = await gbpBase(admin, businessId)
  const lists = await Promise.all([listMedia(token, `${base}/media`, 1000), opts.customers ? listMedia(token, `${base}/media/customers`, 500).catch(() => []) : Promise.resolve([])])
  const skip = new Set(opts.skipLogo === false ? [] : ['LOGO', 'PROFILE'])
  const photos = lists
    .flat()
    .filter((m) => m?.mediaFormat === 'PHOTO' && m?.googleUrl && m?.name && !skip.has(m?.locationAssociation?.category ?? ''))
  const { data: have } = await admin.from('business_photos').select('id, gbp_media_id, gbp_uploaded_at').eq('business_id', businessId).not('gbp_media_id', 'is', null)
  const already = new Set((have ?? []).map((r: Any) => r.gbp_media_id))
  // Photos imported before the Google date was saved: fill it in now
  const dates = new Map(lists.flat().map((m) => [m?.name, m?.createTime]))
  const undated = (have ?? []).filter((r: Any) => !r.gbp_uploaded_at && dates.get(r.gbp_media_id))
  for (let i = 0; i < undated.length; i += 20)
    await Promise.all(undated.slice(i, i + 20).map((r: Any) => admin.from('business_photos').update({ gbp_uploaded_at: dates.get(r.gbp_media_id) }).eq('id', r.id)))
  const fresh = photos.filter((m) => !already.has(m.name)).sort((a, b) => String(b.createTime ?? '').localeCompare(String(a.createTime ?? '')))
  const todo = fresh.slice(0, limit)
  let imported = 0
  let failed = 0
  for (let i = 0; i < todo.length; i += 5) {
    await Promise.all(
      todo.slice(i, i + 5).map(async (m) => {
        try {
          const res = await fetch(m.googleUrl)
          if (!res.ok) throw new Error(String(res.status))
          const type = (res.headers.get('content-type') ?? 'image/jpeg').split(';')[0]
          if (!/^image\/(jpeg|png|webp)$/.test(type)) throw new Error(type)
          const bytes = new Uint8Array(await res.arrayBuffer())
          if (bytes.byteLength > 15 * 1024 * 1024) throw new Error('too big')
          const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg'
          const { path, url } = await putFile(admin, `${businessId}/photos/gbp-${crypto.randomUUID()}.${ext}`, bytes, type)
          const ins = await admin.from('business_photos').insert({
            business_id: businessId,
            path,
            url,
            width: m.dimensions?.widthPixels ?? null,
            height: m.dimensions?.heightPixels ?? null,
            size_bytes: bytes.byteLength,
            source: 'gbp',
            gbp_media_id: m.name,
            gbp_uploaded_at: m.createTime ?? null, // when it was added to Google, not when it was imported
            // A description already on Google means the photo is already optimized
            ...(String(m.description ?? '').trim() ? { seo_description: String(m.description).trim().slice(0, 300), optimized_at: new Date().toISOString() } : {}),
          })
          if (ins.error) {
            await removeFiles(admin, [path])
            throw new Error(ins.error.message)
          }
          imported++
        } catch (e) {
          console.error('gbp photo', m.name, String(e))
          failed++
        }
      }),
    )
  }
  return { imported, failed, available: photos.length, alreadyImported: photos.length - fresh.length, remaining: Math.max(0, fresh.length - imported - failed) }
}

const datesTried = new Map<string, number>()
/** Photos imported before Google's own date was saved: read the dates from Google and save them. Returns id -> date.
 *  Asks Google at most once every 10 minutes per business (some photos may no longer be on Google). */
export async function fillGoogleDates(admin: Any, businessId: string): Promise<Map<string, string>> {
  const filled = new Map<string, string>()
  if (Date.now() - (datesTried.get(businessId) ?? 0) < 10 * 60_000) return filled
  const { data: undated } = await admin.from('business_photos').select('id, gbp_media_id').eq('business_id', businessId).not('gbp_media_id', 'is', null).is('gbp_uploaded_at', null)
  if (!undated?.length) return filled
  datesTried.set(businessId, Date.now())
  const { token, base } = await gbpBase(admin, businessId)
  const lists = await Promise.all([listMedia(token, `${base}/media`, 1000), listMedia(token, `${base}/media/customers`, 500).catch(() => [])])
  const dates = new Map<string, string>(lists.flat().map((m) => [m?.name, m?.createTime]))
  const todo = undated.filter((r: Any) => dates.get(r.gbp_media_id))
  for (let i = 0; i < todo.length; i += 20)
    await Promise.all(
      todo.slice(i, i + 20).map(async (r: Any) => {
        const at = dates.get(r.gbp_media_id)!
        const { error } = await admin.from('business_photos').update({ gbp_uploaded_at: at }).eq('id', r.id)
        if (error) console.error('gbp photo date', r.id, error.message)
        else filled.set(r.id, at)
      }),
    )
  return filled
}

export interface LivePhoto {
  key: string
  url: string
  thumb: string
  description: string
  at: string
  /** Added by a customer (the owner can't delete these on Google) */
  customer?: boolean
}
/** Last part of a Google media name: the same photo keeps it even if the account part of the name changes. */
export const mediaKey = (name: unknown) => String(name ?? '').split('/').pop() ?? ''
const liveCache = new Map<string, { at: number; photos: LivePhoto[] }>()
/** Every photo on the Google profile right now — the business's own and its customers' (not the logo / profile
 *  picture), newest first. Kept for 2 minutes; fresh = the Sync button: ask Google again (at most every 5 seconds). */
export async function livePhotos(admin: Any, businessId: string, fresh = false): Promise<LivePhoto[]> {
  const hit = liveCache.get(businessId)
  if (hit && Date.now() - hit.at < (fresh ? 5_000 : 2 * 60_000)) return hit.photos
  const { token, base } = await gbpBase(admin, businessId)
  const [own, customers] = await Promise.all([listMedia(token, `${base}/media`, 2000), listMedia(token, `${base}/media/customers`, 1000).catch(() => [])])
  const pick = (list: Any[], customer: boolean) =>
    list
      .filter((m) => m?.mediaFormat === 'PHOTO' && m?.googleUrl && m?.name && !['LOGO', 'PROFILE'].includes(m?.locationAssociation?.category ?? ''))
      .map((m) => {
        const url = String(m.googleUrl)
        // Google image links end in a size (=s0 is the original): ask for a small one for the grid
        const small = /^https:\/\/lh\d\.googleusercontent\.com\/.+=[swh]\d[\w-]*$/.test(url) ? url.replace(/=[swh]\d[\w-]*$/, '=s400') : ''
        return { key: mediaKey(m.name), url, thumb: small || String(m.thumbnailUrl ?? '') || url, description: String(m.description ?? '').trim(), at: String(m.createTime ?? ''), customer }
      })
  const photos = [...pick(own, false), ...pick(customers, true)].sort((a, b) => b.at.localeCompare(a.at))
  liveCache.set(businessId, { at: Date.now(), photos })
  return photos
}
