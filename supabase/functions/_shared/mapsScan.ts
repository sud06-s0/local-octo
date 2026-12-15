// supabase/functions/_shared/mapsScan.ts
// Maps scans for Local Maps difficulty (keyword research):
//   screenKeyword — 1 Text Search (Pro) at the business: does its category show in the top 20 at all?
//   getScan       — 3×3 grid over the scan radius, top 20 at each point (Text Search Enterprise: rating + reviews),
//                   cached in maps_scan_cache by keyword + city + grid centre for cacheDays, shared by all businesses.
// The grid centre is the business pin rounded to 0.01° (about 1 km), so businesses close together share a scan;
// each business's own rank is read from the saved lists. Secret: GOOGLE_PLACES_API_KEY.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { ScanPlace, ScanPoints } from './difficultyScore.ts'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const ENTERPRISE = 'places.id,places.displayName,places.primaryType,places.primaryTypeDisplayName,places.types,places.rating,places.userRatingCount,places.location'
const PRO = 'places.id,places.primaryType,places.primaryTypeDisplayName,places.types'

async function searchText(fields: string, keyword: string, lat: number, lng: number, radiusM: number): Promise<Any[]> {
  const key = (globalThis as Any).Deno?.env.get('GOOGLE_PLACES_API_KEY')
  if (!key) throw new Error('GOOGLE_PLACES_API_KEY is not set in Supabase secrets')
  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': fields },
    body: JSON.stringify({ textQuery: keyword, languageCode: 'en', regionCode: 'IN', pageSize: 20, locationBias: { circle: { center: { latitude: lat, longitude: lng }, radius: radiusM } } }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error?.message ?? `Google Places HTTP ${res.status}`)
  return (body.places ?? []) as Any[]
}

const toPlace = (x: Any): ScanPlace => ({
  id: String(x.id),
  name: String(x.displayName?.text ?? ''),
  cat: String(x.primaryType ?? ''),
  catName: String(x.primaryTypeDisplayName?.text ?? ''),
  types: ((x.types ?? []) as string[]).map(String),
  rating: x.rating == null ? null : Number(x.rating),
  reviews: x.userRatingCount == null ? null : Number(x.userRatingCount),
  lat: x.location?.latitude ?? null,
  lng: x.location?.longitude ?? null,
})

/** 3×3 points, step = radius (centre ± radius), row by row from the north-west. */
export function grid3(lat: number, lng: number, radiusKm: number) {
  const dLat = radiusKm / 111.32
  const dLng = radiusKm / (111.32 * Math.cos((lat * Math.PI) / 180))
  const pts: { lat: number; lng: number }[] = []
  for (let r = 1; r >= -1; r--) for (let c = -1; c <= 1; c++) pts.push({ lat: lat + r * dLat, lng: lng + c * dLng })
  return pts
}
const snap = (n: number) => Math.round(n * 100) / 100
const cleanKw = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()
export const scanCacheKey = (keyword: string, city: string, lat: number, lng: number, radiusKm: number) =>
  `${cleanKw(keyword)}|${cleanKw(city)}|${snap(lat).toFixed(2)},${snap(lng).toFixed(2)}|${radiusKm}`

type Search = (keyword: string, lat: number, lng: number, radiusM: number) => Promise<ScanPlace[]>
const liveSearch: Search = async (keyword, lat, lng, radiusM) => (await searchText(ENTERPRISE, keyword, lat, lng, radiusM)).map(toPlace)

/** The 9 result lists for a keyword around (lat, lng): saved scan if fresh (and not force), else 9 Maps searches. */
export async function getScan(admin: SupabaseClient, keyword: string, city: string, lat: number, lng: number, radiusKm: number, cacheDays: number, force = false, search: Search = liveSearch): Promise<{ points: ScanPoints; cached: boolean; at: string }> {
  const key = scanCacheKey(keyword, city, lat, lng, radiusKm)
  if (!force && cacheDays > 0) {
    const since = new Date(Date.now() - cacheDays * 86400_000).toISOString()
    const { data } = await admin.from('maps_scan_cache').select('created_at, points').eq('key', key).gte('created_at', since).maybeSingle()
    if (data?.points) return { points: data.points as ScanPoints, cached: true, at: String(data.created_at) }
  }
  const centre = { lat: snap(lat), lng: snap(lng) }
  // Search circle around each point: 3/4 of the gap between points (same as the ranking audit)
  const radiusM = Math.round(Math.min(50_000, Math.max(500, radiusKm * 750)))
  const points = await Promise.all(grid3(centre.lat, centre.lng, radiusKm).map((p) => search(keyword, p.lat, p.lng, radiusM)))
  const at = new Date().toISOString()
  const { error } = await admin.from('maps_scan_cache').upsert({ key, keyword: cleanKw(keyword), city: cleanKw(city), lat: centre.lat, lng: centre.lng, radius_km: radiusKm, points, created_at: at })
  if (error) console.error('maps_scan_cache', error.message)
  return { points, cached: false, at }
}

/** One search at the business: its rank there, and whether any of the top 20 shares its category. */
export async function screenKeyword(keyword: string, lat: number, lng: number, radiusKm: number, placeId: string, typeIds: string[], categoryNames: string[]) {
  const list = await searchText(PRO, keyword, lat, lng, Math.round(Math.min(50_000, Math.max(500, radiusKm * 1000))))
  const at = list.findIndex((x) => x.id === placeId)
  const names = new Set(categoryNames.map((n) => n.toLowerCase().trim()))
  const ids = new Set(typeIds)
  const ok = at >= 0 || list.some((x) => ids.has(String(x.primaryType ?? '')) || names.has(String(x.primaryTypeDisplayName?.text ?? '').toLowerCase().trim()))
  return { ok, rank: at >= 0 ? at + 1 : null, at: new Date().toISOString() }
}
