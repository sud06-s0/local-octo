// supabase/functions/_shared/rankGrid.ts
// Where a business ranks for a keyword across an area: an n × n grid of points around a centre, one Google Places text
// search per point (IDs only, free; the centre one also returns the businesses around). Used by the light audit
// (same method as the audit function's heatmaps).
// deno-lint-ignore no-explicit-any
type Any = Record<string, any>

const PLACES = 'https://places.googleapis.com/v1'
export const NOT_FOUND = 21 // shown as "20+"

export async function places(path: string, fields: string, init: RequestInit = {}) {
  const key = Deno.env.get('GOOGLE_PLACES_API_KEY')
  if (!key) throw new Error('GOOGLE_PLACES_API_KEY is not set in Supabase secrets')
  const res = await fetch(`${PLACES}/${path}`, { ...init, headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': fields } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error?.message ?? `Google Places HTTP ${res.status}`)
  return body as Any
}

export async function pool<T>(jobs: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++
        out[i] = await jobs[i]()
      }
    }),
  )
  return out
}

function gridPoints(lat: number, lng: number, size: number, stepKm: number) {
  const dLat = stepKm / 111.32
  const dLng = stepKm / (111.32 * Math.cos((lat * Math.PI) / 180))
  const half = (size - 1) / 2
  const pts: { lat: number; lng: number }[] = []
  for (let r = half; r >= -half; r--) for (let c = -half; c <= half; c++) pts.push({ lat: lat + r * dLat, lng: lng + c * dLng })
  return pts // row by row, north-west first; the middle point is the centre
}

const searchBody = (keyword: string, p: { lat: number; lng: number }, radiusM: number) =>
  JSON.stringify({ textQuery: keyword, languageCode: 'en', regionCode: 'IN', pageSize: 20, locationBias: { circle: { center: { latitude: p.lat, longitude: p.lng }, radius: radiusM } } })
const biasRadius = (stepKm: number) => Math.round(Math.min(50_000, Math.max(500, stepKm * 750)))

/** Who ranks at ONE dot (names only: the cheaper Google price): one search, plus a lookup for each saved business it doesn't
 *  return. ids = the order the audit saw there; without it, the order Google gives now. */
export async function rankAtDot(h: { keyword: string; lat: number; lng: number; size: number; stepKm: number; radiusM?: number }, i: number, ids: string[] | null, placeId: string) {
  const body = await places('places:searchText', 'places.id,places.displayName', { method: 'POST', body: searchBody(h.keyword, gridPoints(h.lat, h.lng, h.size, h.stepKm)[i], h.radiusM ?? biasRadius(h.stepKm)) })
  const now = (body.places ?? []) as Any[]
  const names = new Map<string, string>(now.map((p) => [String(p.id), String(p.displayName?.text ?? '')]))
  const order = (ids ?? now.map((p) => String(p.id))).slice(0, 20)
  await Promise.all(
    order
      .filter((id) => !names.has(id))
      .map(async (id) => {
        const p = await places(`places/${encodeURIComponent(id)}?languageCode=en`, 'id,displayName').catch(() => null)
        if (p) names.set(id, String(p.displayName?.text ?? ''))
      }),
  )
  const at = order.indexOf(placeId)
  return { rows: order.map((id, n) => ({ rank: n + 1, name: names.get(id) || 'Unknown business', rating: null, reviews: null, you: id === placeId })), yourRank: at < 0 ? NOT_FOUND : at + 1 }
}

export interface Nearby {
  placeId: string
  name: string
  address: string
  rating: number | null
  reviews: number | null
  rank: number
  category: string
}

/** Square n × n grid (all points checked). */
export async function rankKeywordSquare(keyword: string, placeId: string, lat: number, lng: number, stepKm: number, size: number) {
  const radiusM = biasRadius(stepKm)
  const pts = gridPoints(lat, lng, size, stepKm)
  const mid = (pts.length - 1) / 2
  let nearby: Nearby[] = []
  // Place IDs in the order seen at each dot, saved so the Competition Drilldown (audit-drill) shows the same list
  const ids: string[][] = new Array(pts.length)
  const grid = await pool(
    pts.map((pt, i) => async () => {
      if (i === mid) {
        const body = await places('places:searchText', 'places.id,places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.primaryTypeDisplayName', { method: 'POST', body: searchBody(keyword, pt, radiusM) })
        const list = (body.places ?? []) as Any[]
        ids[i] = list.map((x) => x.id as string)
        nearby = list.map((x, n) => ({ placeId: x.id, name: x.displayName?.text ?? '', address: x.formattedAddress ?? '', rating: x.rating ?? null, reviews: x.userRatingCount ?? null, rank: n + 1, category: x.primaryTypeDisplayName?.text ?? '' }))
        const idx = list.findIndex((x) => x.id === placeId)
        return idx === -1 ? NOT_FOUND : idx + 1
      }
      const body = await places('places:searchText', 'places.id', { method: 'POST', body: searchBody(keyword, pt, radiusM) })
      ids[i] = ((body.places ?? []) as Any[]).map((x) => x.id as string)
      const idx = ids[i].indexOf(placeId)
      return idx === -1 ? NOT_FOUND : idx + 1
    }),
    16,
  )
  const average = Math.round((grid.reduce((a, b) => a + b, 0) / grid.length) * 10) / 10
  return {
    keyword,
    size,
    stepKm: Math.round(stepKm * 1000) / 1000,
    radiusM,
    grid,
    ids,
    center: grid[mid],
    average,
    foundIn: grid.filter((r) => r <= 20).length,
    top3In: grid.filter((r) => r <= 3).length,
    points: grid.length,
    impressions: null as number | null,
    nearby: nearby.filter((x) => x.placeId !== placeId),
  }
}
