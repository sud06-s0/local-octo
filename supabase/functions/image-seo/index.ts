// supabase/functions/image-seo/index.ts
// Image SEO for the photo library (agency only while in testing). For each photo:
//   1. a vision model reads the photo and writes a short, keyword-aware description
//   2. an SEO file name: <business>-<city>-<what's in the photo>-<id>.jpg
//   3. a geotag: the business location written into the JPEG (EXIF GPS + description)
//   4. optional: uploaded to the Google Business Profile photos with that description
// Signed-in POST bodies:
//   { action: 'optimize', businessId, photoIds?, limit? } -> optimizes the given (or next not-yet-optimized) photos
//   { action: 'save', photoId, description }               -> saves an edited description (and updates Google)
//   { action: 'scan', businessId }                         -> marks photos that are already optimized (no AI):
//   Upload link page (no sign-in, the link password): { action: 'link-optimize' | 'link-delete', k, password, photoIds }
//        photoIds starting with "v-" are videos (business_clips): optimize = AI description from the video's frame + SEO
//        file name (no geotag for videos), then uploaded to the Google Business Profile as a VIDEO when "Upload to
//        Google" is on; delete = videos not on Google yet
//        -> optimizes waiting photos (100 a day) / deletes wrong uploads that aren't on Google yet
//        Google photos that already have a description on Google, and JPEGs that already carry a geotag + description
// Cron (cron-job.org, EVERY MINUTE, header x-cron-secret: <CRON_SECRET>): { action: 'cron' } — replies 202 at once, works in the background
//   -> for every business with automatic Image SEO on: at most ONE uploaded photo a day is optimized (oldest first; none
//      waiting: nothing). By hand (signed in) there is no limit. With "Upload to Google" on too, photos go up
//      on the plan's photo days (Rules → Photos, default 1 a week — see _shared/plan.ts), one per day from noon India
//      time, oldest optimized first; a missed day is made up later that week. (Optimizing by hand still uploads straight away.)
// Secrets: GROQ_API_KEY (optional GROQ_VISION_MODEL), CRON_SECRET. Uses the existing Google connection.

import { AiBusy, aiFetch, type AiFor, aiOpen, busyFrom, photoModel } from '../_shared/aiUse.ts'
import piexif from 'npm:piexifjs@1.0.6'
import { adminClient, getUser, isAgency, isMember } from '../_shared/supabase.ts'
import { json, preflight, safeEqual } from '../_shared/http.ts'
import { accessTokenFor, gbp } from '../_shared/gbp.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { recordCron } from '../_shared/cronLog.ts'
import { getFile, putFile, removeFiles } from '../_shared/storage.ts'
import { loadProfile, pickKeywords, trainingLines } from '../_shared/profile.ts'
import { loadMap } from '../_shared/contentMap.ts'
import { istDate, istWeekStart, photoWeekdays } from '../_shared/plan.ts'
import { extraRules, loadLogic } from '../_shared/logic.ts'

// deno-lint-ignore no-explicit-any
type Any = any

const BATCH = 8
const LINK_DAILY = 100
const COLS = 'id, business_id, url, path, source, notes, seo_description, seo_filename, seo_path, seo_url, geo_lat, geo_lng, optimized_at, gbp_uploaded_media, seo_error, created_at'

export const slug = (s: string, max = 60) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '')

function cityFrom(address: string): string {
  // "…, Hadadi Road, Davangere, Karnataka 577005, India" -> "Davangere"
  const parts = address.split(',').map((p) => p.trim()).filter(Boolean)
  const i = parts.findIndex((p) => /\d{6}/.test(p) || /karnataka|maharashtra|tamil nadu|kerala|telangana|andhra|gujarat|delhi|west bengal|india/i.test(p))
  return i > 0 ? parts[i - 1].replace(/\d+/g, '').trim() : parts.length > 1 ? parts[parts.length - 2] : ''
}

async function context(admin: SupabaseClient, businessId: string) {
  const [{ data: b }, { data: audit }, profile, map, logic] = await Promise.all([
    admin.from('businesses').select('id, name, address, image_seo').eq('id', businessId).maybeSingle(),
    admin.from('business_audits').select('keywords, report').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    loadProfile(admin, businessId),
    loadMap(admin, businessId).catch(() => null),
    loadLogic(admin, businessId),
  ])
  if (!b) throw new Error('Business not found')
  const rb = (audit?.report as Any)?.business ?? {}
  const center = (audit?.report as Any)?.center ?? null
  const address = String(rb.address || b.address || '')
  return {
    name: String(rb.name || b.name || ''),
    category: String(rb.category || ''),
    city: cityFrom(address),
    // Business page keywords first, then the latest audit's
    keywords: pickKeywords(profile, audit?.keywords as string[] | null, 10),
    lat: (rb.lat ?? center?.lat ?? null) as number | null,
    lng: (rb.lng ?? center?.lng ?? null) as number | null,
    settings: (b.image_seo ?? {}) as { auto?: boolean; uploadToGoogle?: boolean; perWeek?: number },
    // Train Local Octo: website summary, tone, notes for Images
    extra: trainingLines(profile, ['images']),
    // Content Map rows: a photo that shows one of these services is described with that service + one of its areas
    mapRows: map?.rows ?? [],
    // Rules & Logic → Photos: the agency's extra rules for photo descriptions
    rules: extraRules(logic.photos.instructions),
  }
}
type Ctx = Awaited<ReturnType<typeof context>>
/** Today in India, 2026-12-29 */
const istKey = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)

/** "try again in 1h2m3.5s" / "7.5s" / "12m" → milliseconds (null when not said) */
function waitFrom(msg: string): number | null {
  const m = msg.match(/try again in ((?:\d+(?:\.\d+)?[hms]){1,3})/i)
  if (!m) return null
  let ms = 0
  for (const [, n, u] of m[1].matchAll(/(\d+(?:\.\d+)?)([hms])/gi)) ms += Number(n) * (u.toLowerCase() === 'h' ? 3_600_000 : u.toLowerCase() === 'm' ? 60_000 : 1000)
  return Math.round(ms)
}
/** Errors that pass (rate limits, timeouts, the AI or Google busy): the photo is tried again later, not marked failed for good */
const RETRY_PREFIX = 'Will retry: '
const MAX_RETRIES = 6
const isTemporary = (msg: string) => /rate limit|429|too many requests|timed? ?out|timeout|overloaded|temporarily|unavailable|50[0234]|fetch failed|network/i.test(msg)

/** focus: this photo's keyword (each photo gets one of the business's keywords in turn) */
async function vision(w: AiFor, url: string, ctx: Ctx, focus: string): Promise<{ description: string; keywords: string; caption: string; service: string }> {
  const model = photoModel()
  const prompt = `This photo belongs to "${ctx.name}"${ctx.category ? ` (${ctx.category})` : ''}${ctx.city ? ` in ${ctx.city}` : ''}. It will be uploaded to its Google Business Profile.
${focus ? `Keyword for this photo: "${focus}"` : 'No keyword for this photo.'}
${ctx.mapRows.length ? `Services of this business: ${ctx.mapRows.map((r) => `"${r.gbp_service || r.keyword}"`).join(', ')}. If the photo clearly shows one of them, put it in "service" exactly as written; otherwise "service": "".\n` : ''}Reply with JSON only:
{"caption": "one plain sentence saying exactly what is visible",${ctx.mapRows.length ? '\n "service": "",' : ''}
 "description": "1 or 2 natural sentences (max 220 characters) describing the photo for Google, mentioning the business name and city once${focus ? ` and including the keyword "${focus}" word for word` : ''}",
 "keywords": "3 to 6 words naming what the photo shows, for the file name, e.g. computer lab students practical"}
Describe only what is really in the photo. No hashtags, no emojis.${ctx.extra ? `\n${ctx.extra}` : ''}${ctx.rules}`
  const call = () =>
    aiFetch(w, { model, temperature: 0.3, max_completion_tokens: 500, messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url } }] }] }, 40_000)
  let res = await call()
  let body = await res.json().catch(() => ({}))
  // Rate limit for a few seconds ("Please try again in 7.5s"): wait and try once more
  if (res.status === 429) {
    const ms = waitFrom(String(body?.error?.message ?? ''))
    if (ms != null && ms <= 20_000) {
      await new Promise((r) => setTimeout(r, ms + 500))
      res = await call()
      body = await res.json().catch(() => ({}))
    }
  }
  // The AI's own limit: not the photo's fault. It keeps its place and is not counted as a failed try
  if (res.status === 429) throw busyFrom(res, body)
  if (!res.ok) throw new Error(`Vision model: ${body?.error?.message ?? res.status}`)
  const text = String(body?.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '')
  const s = text.indexOf('{')
  const e = text.lastIndexOf('}')
  const j = s >= 0 && e > s ? JSON.parse(text.slice(s, e + 1)) : {}
  return { caption: String(j.caption ?? '').slice(0, 200), description: String(j.description ?? '').slice(0, 300), keywords: String(j.keywords ?? ''), service: String(j.service ?? '').trim() }
}

// --- EXIF (piexifjs works on binary strings) ---
function toBinary(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return s
}
function fromBinary(s: string): Uint8Array {
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}
const rational = (d: number) => {
  const a = Math.abs(d)
  const deg = Math.floor(a)
  const min = Math.floor((a - deg) * 60)
  const sec = Math.round(((a - deg) * 60 - min) * 60 * 100)
  return [[deg, 1], [min, 1], [sec, 100]]
}
const ascii = (s: string) => s.replace(/[^\x20-\x7e]/g, '')

export function geotag(jpeg: Uint8Array, lat: number | null, lng: number | null, description: string, artist: string): Uint8Array {
  const exif: Any = { '0th': { [piexif.ImageIFD.ImageDescription]: ascii(description), [piexif.ImageIFD.Artist]: ascii(artist) }, Exif: {}, GPS: {} }
  if (lat != null && lng != null) {
    exif.GPS = {
      [piexif.GPSIFD.GPSVersionID]: [2, 3, 0, 0],
      [piexif.GPSIFD.GPSLatitudeRef]: lat >= 0 ? 'N' : 'S',
      [piexif.GPSIFD.GPSLatitude]: rational(lat),
      [piexif.GPSIFD.GPSLongitudeRef]: lng >= 0 ? 'E' : 'W',
      [piexif.GPSIFD.GPSLongitude]: rational(lng),
    }
  }
  return fromBinary(piexif.insert(piexif.dump(exif), toBinary(jpeg)))
}

/** Existing optimization inside a JPEG: EXIF description and GPS, if both are there. */
export function readExisting(jpeg: Uint8Array): { description: string; lat: number; lng: number } | null {
  try {
    const ex = piexif.load(toBinary(jpeg))
    const desc = String(ex?.['0th']?.[piexif.ImageIFD.ImageDescription] ?? '').replace(/\0/g, '').trim()
    const g = ex?.GPS ?? {}
    const lat = g[piexif.GPSIFD.GPSLatitude]
    const lng = g[piexif.GPSIFD.GPSLongitude]
    if (!desc || !lat || !lng) return null
    const dec = (r: number[][]) => r[0][0] / r[0][1] + r[1][0] / r[1][1] / 60 + r[2][0] / r[2][1] / 3600
    const la = dec(lat) * (g[piexif.GPSIFD.GPSLatitudeRef] === 'S' ? -1 : 1)
    const ln = dec(lng) * (g[piexif.GPSIFD.GPSLongitudeRef] === 'W' ? -1 : 1)
    return Number.isFinite(la) && Number.isFinite(ln) ? { description: desc.slice(0, 300), lat: la, lng: ln } : null
  } catch {
    return null
  }
}

/** Marks a photo as already optimized when Google already has a description for it, or its file already has a geotag + description. */
async function checkExisting(admin: SupabaseClient, p: Any, token: string | null): Promise<boolean> {
  if (p.source === 'gbp' && p.gbp_media_id && token) {
    try {
      const m = await gbp(token, `https://mybusiness.googleapis.com/v4/${p.gbp_media_id}`)
      const d = String(m?.description ?? '').trim()
      if (d) {
        await admin.from('business_photos').update({ seo_description: d.slice(0, 300), optimized_at: new Date().toISOString(), seo_error: null }).eq('id', p.id)
        return true
      }
    } catch {
      /* customer photos and some items can't be read one by one: fall through to the file check */
    }
  }
  try {
    const res = await fetch(p.url)
    if (!res.ok) return false
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (!(bytes[0] === 0xff && bytes[1] === 0xd8)) return false
    const ex = readExisting(bytes)
    if (!ex) return false
    await admin
      .from('business_photos')
      .update({ seo_description: ex.description, geo_lat: ex.lat, geo_lng: ex.lng, optimized_at: new Date().toISOString(), seo_error: null })
      .eq('id', p.id)
    return true
  } catch {
    return false
  }
}

async function scan(admin: SupabaseClient, businessId: string) {
  const { data: photos } = await admin
    .from('business_photos')
    .select(`${COLS}, gbp_media_id`)
    .eq('business_id', businessId)
    .is('optimized_at', null)
    .order('created_at', { ascending: false })
    .limit(40)
  if (!photos?.length) return { checked: 0, alreadyOptimized: 0 }
  let token: string | null = null
  if (photos.some((p: Any) => p.source === 'gbp')) {
    try {
      token = (await accessTokenFor(admin, businessId)).token
    } catch {
      token = null
    }
  }
  let found = 0
  for (let i = 0; i < photos.length; i += 5) {
    const r = await Promise.all(photos.slice(i, i + 5).map((p: Any) => checkExisting(admin, p, token)))
    found += r.filter(Boolean).length
  }
  return { checked: photos.length, alreadyOptimized: found }
}

/** auto: the daily run (one a day) · hand: a signed-in person, no limit · link: the upload link page */
type How = 'auto' | 'hand' | 'link'
const forAi = (admin: SupabaseClient, businessId: string, how: How): AiFor => ({ admin, businessId, work: how === 'hand' ? 'Photos (by hand)' : 'Photo descriptions', free: how === 'hand' })

/** uploadNow false: optimize only; the scheduled upload (dripUpload) sends it to Google later */
async function optimizeOne(admin: SupabaseClient, p: Any, ctx: Ctx, conn: { token: string; base: string } | null, uploadNow = true, how: How = 'auto') {
  try {
    const res = await fetch(p.url)
    if (!res.ok) throw new Error(`Could not read the photo (${res.status})`)
    const type = (res.headers.get('content-type') ?? '').split(';')[0]
    let bytes = new Uint8Array(await res.arrayBuffer())
    // Same photo → same keyword; different photos spread across the keywords
    const hash = [...String(p.id)].reduce((a, c) => a + c.charCodeAt(0), 0)
    let focus = ctx.mapRows.length ? '' : ctx.keywords.length ? ctx.keywords[hash % ctx.keywords.length] : ''
    const v = await vision(forAi(admin, p.business_id, how), p.url, ctx, focus)
    let description = v.description || v.caption || `${ctx.name}${ctx.city ? `, ${ctx.city}` : ''}`
    // Content Map: the photo shows a row's service → description, file name and alt text say that service + one of
    // its areas (no keyword stuffing). No match / no map → the keyword way.
    const row = v.service ? ctx.mapRows.find((r) => (r.gbp_service || r.keyword).toLowerCase() === v.service.toLowerCase()) : undefined
    const area = row ? (row.target_areas ?? [])[hash % Math.max(1, (row.target_areas ?? []).length)] ?? '' : ''
    if (row) {
      const service = row.gbp_service || row.keyword
      const lower = description.toLowerCase()
      const add = [!lower.includes(service.toLowerCase()) ? service : '', area && !lower.includes(area.toLowerCase()) ? area : ''].filter(Boolean)
      if (add.length) description = `${description.replace(/\.?\s*$/, '')} · ${add.join(', ')}`.slice(0, 300)
      focus = area ? `${service} ${area}` : service
    } else if (ctx.mapRows.length && ctx.keywords.length) {
      focus = ctx.keywords[hash % ctx.keywords.length]
      if (!description.toLowerCase().includes(focus.toLowerCase())) description = `${description.replace(/\.?\s*$/, '')} · ${focus}`.slice(0, 300)
    }
    if (!row && !ctx.mapRows.length && focus && !description.toLowerCase().includes(focus.toLowerCase())) description = `${description.replace(/\.?\s*$/, '')} · ${focus}`.slice(0, 300)
    const isJpeg = type === 'image/jpeg' || (bytes[0] === 0xff && bytes[1] === 0xd8)
    const ext = isJpeg ? 'jpg' : type === 'image/png' ? 'png' : 'webp'
    const inKw = focus && ctx.city && focus.toLowerCase().includes(ctx.city.toLowerCase())
    const name = [slug(ctx.name, 40), slug(focus, 40), inKw ? '' : slug(ctx.city, 20), slug(v.keywords, 40)].filter(Boolean).join('-') || 'photo'
    const filename = `${name}-${String(p.id).slice(0, 4)}.${ext}`
    let geoLat: number | null = null
    let geoLng: number | null = null
    if (isJpeg) {
      bytes = geotag(bytes, ctx.lat, ctx.lng, description, ctx.name)
      if (ctx.lat != null && ctx.lng != null) [geoLat, geoLng] = [ctx.lat, ctx.lng]
    }
    const { path, url } = await putFile(admin, `${p.business_id}/seo/${filename}`, bytes, isJpeg ? 'image/jpeg' : type || 'image/jpeg', { upsert: true })
    if (p.seo_path && p.seo_path !== path) await removeFiles(admin, [p.seo_path])

    let gbpName: string | null = p.gbp_uploaded_media ?? null
    let note: string | null = null
    // Photos that came from Google are already there; others are uploaded once when the setting is on
    let uploadedAt: string | null = null
    if (uploadNow && ctx.settings.uploadToGoogle && conn && p.source !== 'gbp' && !gbpName) {
      try {
        const m = await gbp(conn.token, `${conn.base}/media`, {
          method: 'POST',
          body: JSON.stringify({ mediaFormat: 'PHOTO', locationAssociation: { category: 'ADDITIONAL' }, sourceUrl: url, description }),
        })
        gbpName = m?.name ?? null
        if (gbpName) uploadedAt = new Date().toISOString()
      } catch (e) {
        note = `Optimized, but the Google upload failed: ${e instanceof Error ? e.message : String(e)}`
      }
    }
    await admin
      .from('business_photos')
      .update({
        seo_description: description,
        seo_filename: filename,
        seo_path: path,
        seo_url: url,
        geo_lat: geoLat,
        geo_lng: geoLng,
        optimized_at: new Date().toISOString(),
        gbp_uploaded_media: gbpName,
        ...(uploadedAt ? { gbp_uploaded_at: uploadedAt } : {}),
        seo_error: note,
        notes: { ...(p.notes ?? {}), caption: p.notes?.caption || v.caption, ...(how === 'auto' ? { autoDay: istKey() } : {}) },
      })
      .eq('id', p.id)
    return { id: p.id, ok: true }
  } catch (e) {
    if (e instanceof AiBusy) return { id: p.id, ok: false, error: e.message, busy: true } // the photo stays as it is and waits
    const msg = (e instanceof Error ? e.message : String(e)).replace(RETRY_PREFIX, '')
    const tries = Number(p.notes?.retries ?? 0) + 1
    if (isTemporary(msg) && tries <= MAX_RETRIES) {
      // Tried again by the automatic run: after the wait the AI asked for, else 10 min, 20 min, 40 min… (at most 6 h)
      const wait = Math.min(6 * 3_600_000, Math.max(waitFrom(msg) ?? 0, 10 * 60_000 * 2 ** (tries - 1)))
      await admin
        .from('business_photos')
        .update({ seo_error: (RETRY_PREFIX + msg).slice(0, 400), notes: { ...(p.notes ?? {}), retries: tries, retryAt: new Date(Date.now() + wait).toISOString() } })
        .eq('id', p.id)
    } else await admin.from('business_photos').update({ seo_error: msg.slice(0, 400) }).eq('id', p.id)
    return { id: p.id, ok: false, error: msg }
  }
}

async function googleFor(admin: SupabaseClient, businessId: string) {
  try {
    const { token, conn } = await accessTokenFor(admin, businessId)
    if (!conn.account_name || !conn.location_name) return null
    return { token, base: `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}` }
  } catch {
    return null
  }
}

async function optimize(admin: SupabaseClient, businessId: string, photoIds?: string[], limit = BATCH, uploadNow = true, how: How = 'auto') {
  const ctx = await context(admin, businessId)
  if (!photoIds?.length) await scan(admin, businessId) // skip photos that are already optimized
  let q = admin.from('business_photos').select(COLS).eq('business_id', businessId)
  q = photoIds?.length ? q.in('id', photoIds.slice(0, BATCH)) : q.is('optimized_at', null).is('seo_error', null).order('created_at', { ascending: false }).limit(Math.min(BATCH, limit))
  const { data: photos } = await q
  if (!photos?.length) return { optimized: 0, failed: 0, results: [] }
  const conn = ctx.settings.uploadToGoogle ? await googleFor(admin, businessId) : null
  const results: Any[] = []
  for (let i = 0; i < photos.length; i += 3) results.push(...(await Promise.all(photos.slice(i, i + 3).map((p: Any) => optimizeOne(admin, p, ctx, conn, uploadNow, how)))))
  return { optimized: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results }
}

/** A video (business_clips): description from its frame, an SEO file name, then up to Google as a VIDEO (when on). */
async function optimizeClip(admin: SupabaseClient, c: Any, ctx: Ctx, conn: { token: string; base: string } | null) {
  try {
    if (!c.thumb_url) throw new Error('This video has no preview frame to describe')
    const hash = [...String(c.id)].reduce((a, ch) => a + ch.charCodeAt(0), 0)
    const focus = ctx.keywords.length ? ctx.keywords[hash % ctx.keywords.length] : ''
    const v = await vision({ admin, businessId: c.business_id, work: 'Photo descriptions' }, c.thumb_url, ctx, focus)
    let description = (v.description || v.caption || `${ctx.name}${ctx.city ? `, ${ctx.city}` : ''}`).replace(/\bphoto\b/gi, 'video')
    if (focus && !description.toLowerCase().includes(focus.toLowerCase())) description = `${description.replace(/\.?\s*$/, '')} · ${focus}`.slice(0, 300)
    const ext = /\.mov$/i.test(c.path) ? 'mov' : 'mp4'
    const inKw = focus && ctx.city && focus.toLowerCase().includes(ctx.city.toLowerCase())
    const name = [slug(ctx.name, 40), slug(focus, 40), inKw ? '' : slug(ctx.city, 20), slug(v.keywords, 40)].filter(Boolean).join('-') || 'video'
    const filename = `${name}-${String(c.id).slice(0, 4)}.${ext}`
    const bytes = await getFile(admin, c.path)
    const { path, url } = await putFile(admin, `${c.business_id}/seo/${filename}`, bytes, ext === 'mov' ? 'video/quicktime' : 'video/mp4', { upsert: true })
    if (c.seo_path && c.seo_path !== path) await removeFiles(admin, [c.seo_path])
    let media: string | null = c.gbp_media_name ?? null
    let uploadedAt: string | null = null
    let note: string | null = null
    if (ctx.settings.uploadToGoogle && conn && !media) {
      try {
        const m = await gbp(conn.token, `${conn.base}/media`, {
          method: 'POST',
          body: JSON.stringify({ mediaFormat: 'VIDEO', locationAssociation: { category: 'ADDITIONAL' }, sourceUrl: url, description }),
        })
        media = m?.name ?? null
        if (media) uploadedAt = new Date().toISOString()
      } catch (e) {
        note = `Optimized, but the Google upload failed: ${e instanceof Error ? e.message : String(e)}`
      }
    }
    await admin
      .from('business_clips')
      .update({ seo_description: description, seo_filename: filename, seo_path: path, seo_url: url, optimized_at: new Date().toISOString(), gbp_media_name: media, ...(uploadedAt ? { gbp_uploaded_at: uploadedAt } : {}), seo_error: note })
      .eq('id', c.id)
    return { id: c.id, ok: !note, error: note ?? undefined }
  } catch (e) {
    if (e instanceof AiBusy) return { id: c.id, ok: false, error: e.message, busy: true }
    const msg = e instanceof Error ? e.message : String(e)
    await admin.from('business_clips').update({ seo_error: msg.slice(0, 400) }).eq('id', c.id)
    return { id: c.id, ok: false, error: msg }
  }
}

async function optimizeClips(admin: SupabaseClient, businessId: string, clipIds?: string[], limit = 2) {
  let q = admin.from('business_clips').select('*').eq('business_id', businessId).is('gbp_uploaded_at', null)
  q = clipIds?.length ? q.in('id', clipIds.slice(0, 4)) : q.is('optimized_at', null).is('seo_error', null).order('created_at', { ascending: true }).limit(limit)
  const { data: clips, error } = await q
  if (error || !clips?.length) return { optimized: 0, failed: 0, results: [] as Any[] }
  const ctx = await context(admin, businessId)
  const conn = ctx.settings.uploadToGoogle ? await googleFor(admin, businessId) : null
  const results: Any[] = []
  for (const c of clips) results.push(await optimizeClip(admin, c, ctx, conn)) // one at a time: each is up to 25 MB
  return { optimized: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results }
}

/** Scheduled upload: on a photo day (from noon India time), one optimized photo (oldest first) if none went up today. */
async function dripUpload(admin: SupabaseClient, businessId: string, perWeek?: number) {
  const { data: last } = await admin
    .from('business_photos')
    .select('gbp_uploaded_at')
    .eq('business_id', businessId)
    .neq('source', 'gbp')
    .not('gbp_uploaded_at', 'is', null)
    .order('gbp_uploaded_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  void perWeek // Rules apply to every business (a business's own old pick is ignored)
  const now = new Date()
  const L = (await loadLogic(admin, businessId)).photos
  // Rules → Photos (shared plan): this week's upload days. Due so far = plan days up to today (after the upload hour
  // today); a missed day is made up on the next run, so the week always gets its number — never more.
  const t = istDate(now)
  const week = istWeekStart(now)
  const days = photoWeekdays(businessId, week, L)
  const todayIdx = (t.dow + 6) % 7 // days since Monday
  const dueSoFar = days.filter((d) => {
    const idx = (d + 6) % 7
    return idx < todayIdx || (idx === todayIdx && t.hour >= L.hour)
  }).length
  if (!dueSoFar) return false
  const { count: doneThisWeek } = await admin
    .from('business_photos')
    .select('id', { count: 'exact', head: true })
    .eq('business_id', businessId)
    .neq('source', 'gbp')
    .gte('gbp_uploaded_at', new Date(week).toISOString())
  if ((doneThisWeek ?? 0) >= dueSoFar) return false
  if (last?.gbp_uploaded_at) {
    const a = istDate(new Date(last.gbp_uploaded_at))
    const b = istDate(now)
    if (a.y === b.y && a.m === b.m && a.d === b.d) return false // already one today
  }
  // Google said no within the last hour: later (else every waiting photo would be tried, and lost, minute after minute)
  const { data: resting } = await admin.from('business_photos').select('id').eq('business_id', businessId).gt('notes->>upTry', new Date(Date.now() - 3_600_000).toISOString()).limit(1)
  if (resting?.length) return false
  const { data: p } = await admin
    .from('business_photos')
    .select('id, seo_url, seo_description, notes')
    .eq('business_id', businessId)
    .neq('source', 'gbp')
    .is('gbp_uploaded_media', null)
    .or('seo_error.is.null,seo_error.like."*Google upload failed*"')
    .or('notes->>upTries.is.null,notes->>upTries.lt.3') // three tries for each photo
    .not('seo_url', 'is', null)
    .order('optimized_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (!p) return false
  const conn = await googleFor(admin, businessId)
  if (!conn) return false
  try {
    const m = await gbp(conn.token, `${conn.base}/media`, {
      method: 'POST',
      body: JSON.stringify({ mediaFormat: 'PHOTO', locationAssociation: { category: 'ADDITIONAL' }, sourceUrl: p.seo_url, description: p.seo_description ?? '' }),
    })
    await admin.from('business_photos').update({ gbp_uploaded_media: m?.name ?? null, gbp_uploaded_at: new Date().toISOString(), seo_error: null }).eq('id', p.id)
    return true
  } catch (e) {
    await admin.from('business_photos').update({ seo_error: `Google upload failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 400), notes: { ...((p.notes as Any) ?? {}), upTries: Number((p.notes as Any)?.upTries ?? 0) + 1, upTry: new Date().toISOString() } }).eq('id', p.id)
    return false
  }
}

/** Upload link page (give-review.com/upload/<name>): optimize waiting photos, or delete wrong uploads, with the link password. */
async function fromLink(admin: SupabaseClient, input: Any) {
  const k = String(input.k ?? '').toLowerCase()
  if (!/^[a-z0-9_-]{1,60}$/.test(k)) return json({ error: 'Link not found' }, 404)
  const find = async (col: string) => (await admin.from('businesses').select('id, upload_password, image_seo').eq(col, k).maybeSingle()).data as Any
  const b = (/^[a-f0-9]{24}$/.test(k) ? await find('public_key') : null) ?? (await find('review_slug'))
  if (!b) return json({ error: 'Link not found' }, 404)
  if (!b.upload_password || !safeEqual(String(input.password ?? ''), b.upload_password)) {
    await new Promise((r) => setTimeout(r, 800))
    return json({ error: 'Wrong password' }, 401)
  }
  const all = (Array.isArray(input.photoIds) ? input.photoIds : []).map(String)
  const asked = all.filter((id: string) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, BATCH)
  // Videos: "v-<id>"
  const clipIds = all.map((id: string) => id.match(/^v-([0-9a-f-]{36})$/i)?.[1]).filter(Boolean).slice(0, 6) as string[]
  if (!asked.length && !clipIds.length) return json({ error: 'Choose a photo first' }, 400)
  if (clipIds.length) {
    if (input.action === 'link-delete') {
      const { data: rows } = await admin.from('business_clips').select('id, path, thumb_path, seo_path').eq('business_id', b.id).in('id', clipIds).is('gbp_uploaded_at', null)
      const list = (rows ?? []) as Any[]
      if (list.length) {
        await admin.from('business_clips').delete().in('id', list.map((c) => c.id))
        await removeFiles(admin, list.flatMap((c) => [c.path, c.thumb_path, c.seo_path]).filter(Boolean))
      }
      if (!asked.length) return json({ deleted: list.length, skipped: clipIds.length - list.length })
    } else {
      const r = await optimizeClips(admin, b.id, clipIds)
      if (!asked.length) return json({ optimized: r.optimized, failed: r.failed, error: r.results.find((x: Any) => !x.ok)?.error ?? '' })
    }
  }
  // Only photos still waiting (not from Google, not on Google yet)
  const { data } = await admin.from('business_photos').select('id, path, seo_path, source, optimized_at').eq('business_id', b.id).in('id', asked).neq('source', 'gbp').is('gbp_uploaded_at', null).is('gbp_uploaded_media', null)
  const photos = (data ?? []) as Any[]
  if (input.action === 'link-delete') {
    const own = photos.filter((p) => p.source === 'link')
    if (own.length) {
      const { error } = await admin.from('business_photos').delete().in('id', own.map((p) => p.id))
      if (error) return json({ error: error.message }, 500)
      await removeFiles(admin, own.flatMap((p) => [p.path, p.seo_path]).filter(Boolean)).catch((e) => console.error('link delete files', String(e)))
    }
    return json({ deleted: own.length, skipped: asked.length - own.length })
  }
  const ids = photos.filter((p) => !p.optimized_at).map((p) => p.id)
  if (!ids.length) return json({ optimized: 0, failed: 0, error: '' })
  const { count } = await admin.from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', b.id).gte('optimized_at', new Date(Date.now() - 86_400_000).toISOString())
  const left = LINK_DAILY - (count ?? 0)
  if (left <= 0) return json({ error: `The limit of ${LINK_DAILY} photos a day is reached. Please try again tomorrow.` }, 429)
  // Automatic Image SEO on: Google gets them on the photo days; off: straight away
  const r = await optimize(admin, b.id, ids.slice(0, left), BATCH, b.image_seo?.auto !== true, 'link')
  return json({ optimized: r.optimized, failed: r.failed, error: r.results.find((x: Any) => !x.ok)?.error ?? '' })
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const input = (await req.json().catch(() => ({}))) as Any

  if (input.action === 'link-optimize' || input.action === 'link-delete') {
    try {
      return await fromLink(admin, input)
    } catch (e) {
      console.error('link', e)
      return json({ error: e instanceof Error ? e.message : String(e) }, 500)
    }
  }

  if (input.action === 'cron') {
    const given = req.headers.get('x-cron-secret') ?? new URL(req.url).searchParams.get('secret') ?? ''
    const secret = Deno.env.get('CRON_SECRET') ?? ''
    if (!secret || !safeEqual(given, secret)) return json({ error: 'Not allowed' }, 401)
    // The run takes about a minute (batches every N seconds), longer than cron-job.org waits:
    // reply straight away and do the work in the background (results in this function's logs)
    const work = recordCron(admin, 'image-seo', () => cronRun(admin))
      .then((r) => console.log('cron', JSON.stringify(r)))
      .catch((e) => console.error('cron', String(e)))
    const rt = (globalThis as Any).EdgeRuntime
    if (rt?.waitUntil) {
      rt.waitUntil(work)
      return json({ started: true }, 202)
    }
    await work
    return json({ started: true })
  }

  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in required' }, 401)
  if (!(await isAgency(admin, user.id))) return json({ error: 'Image SEO is available to agency logins only for now' }, 403)

  try {
    if (input.action === 'save') {
      const { data: p } = await admin.from('business_photos').select(COLS).eq('id', input.photoId ?? '').maybeSingle()
      if (!p) return json({ error: 'Photo not found' }, 404)
      if (!(await isMember(admin, user.id, p.business_id))) return json({ error: 'Not allowed' }, 403)
      const description = String(input.description ?? '').trim().slice(0, 300)
      if (!description) return json({ error: 'Description is empty' }, 400)
      let note: string | null = null
      // Rewrite the EXIF description in the SEO copy
      if (p.seo_path && /\.jpe?g$/i.test(p.seo_path)) {
        try {
          const ctx = await context(admin, p.business_id)
          const bytes = geotag(await getFile(admin, p.seo_path), p.geo_lat, p.geo_lng, description, ctx.name)
          const key = p.seo_path.startsWith('r2:') ? p.seo_path.slice(3) : p.seo_path
          const saved = await putFile(admin, key, bytes, 'image/jpeg', { upsert: true })
          // Same file name, so only the link (cache-busted) can change; a Supabase copy moves to R2 here
          if (saved.path !== p.seo_path) await removeFiles(admin, [p.seo_path])
          await admin.from('business_photos').update({ seo_path: saved.path, seo_url: saved.url }).eq('id', p.id)
        } catch (e) {
          console.error('exif update', String(e))
        }
      }
      if (p.gbp_uploaded_media) {
        const conn = await googleFor(admin, p.business_id)
        if (conn) {
          try {
            await gbp(conn.token, `https://mybusiness.googleapis.com/v4/${p.gbp_uploaded_media}?updateMask=description`, { method: 'PATCH', body: JSON.stringify({ description }) })
          } catch (e) {
            note = `Saved here, but Google did not accept the change: ${e instanceof Error ? e.message : String(e)}`
          }
        }
      }
      await admin.from('business_photos').update({ seo_description: description, seo_error: note }).eq('id', p.id)
      return json({ ok: true, note })
    }

    const businessId = input.businessId ?? ''
    if (!businessId) return json({ error: 'businessId is required' }, 400)
    if (!(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)
    if (input.action === 'optimize') return json(await optimize(admin, businessId, input.photoIds, input.limit, true, 'hand'))
    if (input.action === 'scan') return json(await scan(admin, businessId))
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    console.error(e)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})

/** One cron run: scheduled Google uploads, the 15-minute scan, photo batches for about a minute, one video. */
async function cronRun(admin: SupabaseClient) {
  const started = Date.now()
  const { data: businesses } = await admin.from('businesses').select('id, image_seo').eq('image_seo->>auto', 'true').limit(500)
  const list = (businesses ?? []) as Any[]
  const byId = new Map(list.map((b) => [b.id as string, (b.image_seo ?? {}) as { uploadToGoogle?: boolean; perWeek?: number }]))
  let uploaded = 0
  // Scheduled uploads (cheap; at most one a day per business on its photo days). One business's trouble never stops the others
  for (const b of list)
    if (byId.get(b.id)?.uploadToGoogle)
      try {
        if (await dripUpload(admin, b.id, byId.get(b.id)?.perWeek)) uploaded++
      } catch (e) {
        console.error('photo upload', b.id, String(e))
      }
  // Every 15 minutes: mark photos that are already optimized (Google descriptions / geotagged JPEGs) so the AI skips them
  if (new Date().getUTCMinutes() % 15 === 0) for (const b of list) await scan(admin, b.id).catch(() => null)

  // One uploaded photo a day for each business, each business on its own (a long queue of one never holds up another).
  // Today's limits (Master dashboard → AI usage) or the AI closed: tried again in the next minutes, once it is open.
  const ai = await aiOpen(admin, 'photo')
  const open = new Set(ai.wait ? [] : [...byId.keys()].filter((id) => !ai.full.has(id)))
  let done = 0
  const todo: { bid: string; id: string }[] = []
  for (const bid of open) {
    // Had today's photo, or one is being done right now (the last run)
    const { data: had } = await admin
      .from('business_photos')
      .select('id')
      .eq('business_id', bid)
      .or(`notes->>autoDay.eq.${istKey()},notes->>autoTry.gt.${new Date(Date.now() - 3 * 60_000).toISOString()}`)
      .limit(1)
    if (had?.length) continue
    // The oldest uploaded photo that waits (photos that came from Google are there already); after a passing error, once its wait is over
    const { data: next } = await admin
      .from('business_photos')
      .select('id, notes')
      .eq('business_id', bid)
      .neq('source', 'gbp')
      .is('optimized_at', null)
      .or(`seo_error.is.null,seo_error.like."${RETRY_PREFIX}*",seo_error.like."Vision model: Rate limit*"`)
      .or(`notes->>retryAt.is.null,notes->>retryAt.lte.${new Date().toISOString()}`)
      .order('created_at', { ascending: true })
      .limit(1)
    const p = (next ?? [])[0] as Any
    if (!p) continue
    await admin.from('business_photos').update({ notes: { ...(p.notes ?? {}), autoTry: new Date().toISOString() } }).eq('id', p.id)
    todo.push({ bid, id: p.id })
  }
  for (let i = 0; i < todo.length; i += 3) {
    const rs = await Promise.all(todo.slice(i, i + 3).map((x) => optimize(admin, x.bid, [x.id], 1, !byId.get(x.bid)?.uploadToGoogle).catch((e) => (console.error('auto photo', x.bid, String(e)), { optimized: 0, failed: 1 }))))
    done += rs.reduce((n, r) => n + r.optimized + r.failed, 0)
  }
  // Videos: one waiting video per run in all (each is up to 25 MB), optimized and (when on) uploaded straight away
  for (const b of list.filter((x) => open.has(x.id))) {
    const c = await optimizeClips(admin, b.id, undefined, 1).catch(() => ({ optimized: 0, failed: 0 }))
    done += c.optimized + c.failed
    if (c.optimized + c.failed) break
  }
  return { processed: done, uploaded }
}
