// supabase/functions/_shared/mapsSearch.ts
// One Google Maps search at the business through DataForSEO (SERP → Google Maps → live advanced): the top 20 with their
// main AND extra categories, rating, reviews and hours. Used by onboarding (competitor categories, rank per keyword).
// Two tries; throws after that, and the caller marks the result as incomplete.
// Secrets: DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD.
import type { Rival } from './onboardingRules.ts'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export interface MapsHit extends Rival {
  placeId: string
}

export async function mapsSearch(keyword: string, lat: number, lng: number): Promise<MapsHit[]> {
  const login = Deno.env.get('DATAFORSEO_LOGIN')
  const password = Deno.env.get('DATAFORSEO_PASSWORD')
  if (!login || !password) throw new Error('DataForSEO is not set up yet (DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD secrets)')
  let last: unknown
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetch('https://api.dataforseo.com/v3/serp/google/maps/live/advanced', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Basic ${btoa(`${login}:${password}`)}` },
        body: JSON.stringify([{ keyword, location_coordinate: `${lat.toFixed(6)},${lng.toFixed(6)},14z`, language_code: 'en', depth: 20 }]),
        signal: AbortSignal.timeout(40_000),
      })
      const body = (await res.json().catch(() => ({}))) as Any
      const task = (body.tasks ?? [])[0]
      // 40102: "No Search Results" is an answer, not a failure
      if (task?.status_code === 40102) return []
      if (!res.ok || task?.status_code !== 20000) throw new Error(`DataForSEO: ${task?.status_message || body.status_message || `HTTP ${res.status}`}`)
      return parseMaps(((task.result ?? [])[0]?.items ?? []) as Any[])
    } catch (e) {
      last = e
      console.error('maps search', keyword, String(e))
    }
  }
  throw last instanceof Error ? last : new Error('Google Maps check failed')
}

export function parseMaps(items: Any[]): MapsHit[] {
  return items
    .filter((x) => x.type === 'maps_search')
    .slice(0, 20)
    .map((x, i) => ({
      placeId: String(x.place_id ?? ''),
      name: String(x.title ?? ''),
      pos: Number(x.rank_group ?? i + 1),
      category: String(x.category ?? ''),
      others: ((x.additional_categories ?? []) as unknown[]).map(String),
      rating: x.rating?.value == null ? null : Number(x.rating.value),
      reviews: x.rating?.votes_count == null ? null : Number(x.rating.votes_count),
      hours: todayHours(x.work_hours?.timetable),
    }))
}
function todayHours(t: Any | null | undefined): string {
  if (!t) return ''
  const day = new Date().toLocaleDateString('en-US', { weekday: 'long', timeZone: 'Asia/Kolkata' }).toLowerCase()
  const list = t[day] as Any[] | null
  if (!list?.length) return 'Closed today'
  const f = (x: Any) => `${(Number(x?.hour ?? 0) % 12) || 12}${x?.minute ? `:${String(x.minute).padStart(2, '0')}` : ''} ${Number(x?.hour ?? 0) < 12 ? 'AM' : 'PM'}`
  return list.map((x) => `${f(x.open)} – ${f(x.close)}`).join(', ')
}
