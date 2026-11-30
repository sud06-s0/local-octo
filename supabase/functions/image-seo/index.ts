// supabase/functions/image-seo/index.ts
// Image SEO for the photo library (agency only while in testing). For each photo:
//   1. a vision model reads the photo and writes a short, keyword-aware description
//   2. an SEO file name: <business>-<city>-<what's in the photo>-<id>.jpg
//   3. a geotag: the business location written into the JPEG (EXIF GPS + description)
//   4. optional: uploaded to the Google Business Profile photos with that description
// Signed-in POST bodies:
//   { action: 'optimize', businessId, photoIds?, limit? } -> optimizes the given (or next not-yet-optimized) photos
//   { action: 'save', photoId, description }               -> saves an edited description (and updates Google)
// Cron (cron-job.org, every 15 minutes, header x-cron-secret: <CRON_SECRET>): { action: 'cron' }
//   -> for businesses with automatic Image SEO on, optimizes new photos.
// Secrets: GROQ_API_KEY (optional GROQ_VISION_MODEL), CRON_SECRET. Uses the existing Google connection.

import piexif from 'npm:piexifjs@1.0.6'
import { adminClient, getUser, isAgency, isMember } from '../_shared/supabase.ts'
import { json, preflight, safeEqual } from '../_shared/http.ts'
import { accessTokenFor, gbp } from '../_shared/gbp.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

// deno-lint-ignore no-explicit-any
type Any = any

const BATCH = 8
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
  const [{ data: b }, { data: audit }] = await Promise.all([
    admin.from('businesses').select('id, name, address, image_seo').eq('id', businessId).maybeSingle(),
    admin.from('business_audits').select('keywords, report').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ])
  if (!b) throw new Error('Business not found')
  const rb = (audit?.report as Any)?.business ?? {}
  const center = (audit?.report as Any)?.center ?? null
  const address = String(rb.address || b.address || '')
  return {
    name: String(rb.name || b.name || ''),
    category: String(rb.category || ''),
    city: cityFrom(address),
    keywords: ((audit?.keywords as string[] | null) ?? []).slice(0, 5),
    lat: (rb.lat ?? center?.lat ?? null) as number | null,
    lng: (rb.lng ?? center?.lng ?? null) as number | null,
    settings: (b.image_seo ?? {}) as { auto?: boolean; uploadToGoogle?: boolean },
  }
}
type Ctx = Awaited<ReturnType<typeof context>>

async function vision(url: string, ctx: Ctx): Promise<{ description: string; keywords: string; caption: string }> {
  const key = Deno.env.get('GROQ_API_KEY')
  if (!key) throw new Error('GROQ_API_KEY is not set in Supabase secrets')
  const model = Deno.env.get('GROQ_VISION_MODEL') || 'qwen/qwen3.8-27b'
  const prompt = `This photo belongs to "${ctx.name}"${ctx.category ? ` (${ctx.category})` : ''}${ctx.city ? ` in ${ctx.city}` : ''}. It will be uploaded to its Google Business Profile.
Search keywords for this business: ${ctx.keywords.join(', ') || '(none)'}
Reply with JSON only:
{"caption": "one plain sentence saying exactly what is visible",
 "description": "1 or 2 natural sentences (max 220 characters) describing the photo for Google, mentioning the business name and city once and, only if it fits what is shown, one keyword",
 "keywords": "3 to 6 words naming what the photo shows, for the file name, e.g. computer lab students practical"}
Describe only what is really in the photo. No hashtags, no emojis.`
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, temperature: 0.3, max_completion_tokens: 500, messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url } }] }] }),
    signal: AbortSignal.timeout(40_000),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`Vision model: ${body?.error?.message ?? res.status}`)
  const text = String(body?.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '')
  const s = text.indexOf('{')
  const e = text.lastIndexOf('}')
  const j = s >= 0 && e > s ? JSON.parse(text.slice(s, e + 1)) : {}
  return { caption: String(j.caption ?? '').slice(0, 200), description: String(j.description ?? '').slice(0, 300), keywords: String(j.keywords ?? '') }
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

async function optimizeOne(admin: SupabaseClient, p: Any, ctx: Ctx, conn: { token: string; base: string } | null) {
  try {
    const res = await fetch(p.url)
    if (!res.ok) throw new Error(`Could not read the photo (${res.status})`)
    const type = (res.headers.get('content-type') ?? '').split(';')[0]
    let bytes = new Uint8Array(await res.arrayBuffer())
    const v = await vision(p.url, ctx)
    const description = v.description || v.caption || `${ctx.name}${ctx.city ? `, ${ctx.city}` : ''}`
    const isJpeg = type === 'image/jpeg' || (bytes[0] === 0xff && bytes[1] === 0xd8)
    const ext = isJpeg ? 'jpg' : type === 'image/png' ? 'png' : 'webp'
    const name = [slug(ctx.name, 40), slug(ctx.city, 20), slug(v.keywords, 50)].filter(Boolean).join('-') || 'photo'
    const filename = `${name}-${String(p.id).slice(0, 4)}.${ext}`
    let geoLat: number | null = null
    let geoLng: number | null = null
    if (isJpeg) {
      bytes = geotag(bytes, ctx.lat, ctx.lng, description, ctx.name)
      if (ctx.lat != null && ctx.lng != null) [geoLat, geoLng] = [ctx.lat, ctx.lng]
    }
    const path = `${p.business_id}/seo/${filename}`
    const up = await admin.storage.from('business-assets').upload(path, bytes, { contentType: isJpeg ? 'image/jpeg' : type || 'image/jpeg', upsert: true })
    if (up.error) throw new Error(up.error.message)
    if (p.seo_path && p.seo_path !== path) await admin.storage.from('business-assets').remove([p.seo_path])
    const url = admin.storage.from('business-assets').getPublicUrl(path).data.publicUrl

    let gbpName: string | null = p.gbp_uploaded_media ?? null
    let note: string | null = null
    // Photos that came from Google are already there; others are uploaded once when the setting is on
    if (ctx.settings.uploadToGoogle && conn && p.source !== 'gbp' && !gbpName) {
      try {
        const m = await gbp(conn.token, `${conn.base}/media`, {
          method: 'POST',
          body: JSON.stringify({ mediaFormat: 'PHOTO', locationAssociation: { category: 'ADDITIONAL' }, sourceUrl: url, description }),
        })
        gbpName = m?.name ?? null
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
        seo_error: note,
        notes: { ...(p.notes ?? {}), caption: p.notes?.caption || v.caption },
      })
      .eq('id', p.id)
    return { id: p.id, ok: true }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await admin.from('business_photos').update({ seo_error: msg.slice(0, 400) }).eq('id', p.id)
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

async function optimize(admin: SupabaseClient, businessId: string, photoIds?: string[], limit = BATCH) {
  const ctx = await context(admin, businessId)
  let q = admin.from('business_photos').select(COLS).eq('business_id', businessId)
  q = photoIds?.length ? q.in('id', photoIds.slice(0, BATCH)) : q.is('optimized_at', null).is('seo_error', null).order('created_at', { ascending: false }).limit(Math.min(BATCH, limit))
  const { data: photos } = await q
  if (!photos?.length) return { optimized: 0, failed: 0, results: [] }
  const conn = ctx.settings.uploadToGoogle ? await googleFor(admin, businessId) : null
  const results: Any[] = []
  for (let i = 0; i < photos.length; i += 3) results.push(...(await Promise.all(photos.slice(i, i + 3).map((p: Any) => optimizeOne(admin, p, ctx, conn)))))
  return { optimized: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results }
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const input = (await req.json().catch(() => ({}))) as { action?: string; businessId?: string; photoIds?: string[]; photoId?: string; description?: string; limit?: number }

  if (input.action === 'cron') {
    const given = req.headers.get('x-cron-secret') ?? new URL(req.url).searchParams.get('secret') ?? ''
    const secret = Deno.env.get('CRON_SECRET') ?? ''
    if (!secret || !safeEqual(given, secret)) return json({ error: 'Not allowed' }, 401)
    const { data: businesses } = await admin.from('businesses').select('id').eq('image_seo->>auto', 'true').limit(200)
    let done = 0
    for (const b of businesses ?? []) {
      if (done >= 15) break
      const r = await optimize(admin, b.id, undefined, 5)
      done += r.optimized + r.failed
    }
    return json({ processed: done })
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
          const file = await admin.storage.from('business-assets').download(p.seo_path)
          if (file.data) {
            const bytes = geotag(new Uint8Array(await file.data.arrayBuffer()), p.geo_lat, p.geo_lng, description, ctx.name)
            await admin.storage.from('business-assets').upload(p.seo_path, bytes, { contentType: 'image/jpeg', upsert: true })
          }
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
    if (input.action === 'optimize') return json(await optimize(admin, businessId, input.photoIds, input.limit))
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    console.error(e)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})
