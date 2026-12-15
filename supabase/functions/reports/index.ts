// supabase/functions/reports/index.ts
// Performance report for one business (agency only while in testing). POST { businessId, months: 1 | 3 | 6 | 12 }
// Reads Google Business Profile Performance API daily metrics (calls, website clicks, direction requests,
// Search and Maps views) for this period and the one before it, plus lifetime actions since the business
// was added. Top competitor and market estimate come from the latest audit.
// Needs the "Business Profile Performance API" enabled in Google Cloud. Uses the existing Google connection.

import { adminClient, getUser, isAgency, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { accessTokenFor, gbp, GoogleDisconnected } from '../_shared/gbp.ts'

// deno-lint-ignore no-explicit-any
type Any = any

const METRICS = [
  'CALL_CLICKS',
  'WEBSITE_CLICKS',
  'BUSINESS_DIRECTION_REQUESTS',
  'BUSINESS_IMPRESSIONS_DESKTOP_SEARCH',
  'BUSINESS_IMPRESSIONS_MOBILE_SEARCH',
  'BUSINESS_IMPRESSIONS_DESKTOP_MAPS',
  'BUSINESS_IMPRESSIONS_MOBILE_MAPS',
] as const
const MAX_HISTORY_DAYS = 540 // Google keeps about 18 months
const LAG_DAYS = 2 // the newest days are not ready yet

export interface Day {
  date: string
  calls: number
  website: number
  directions: number
  search: number
  maps: number
}

const iso = (d: Date) => d.toISOString().slice(0, 10)
const addDays = (s: string, n: number) => {
  const d = new Date(`${s}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return iso(d)
}
const todayIST = () => iso(new Date(Date.now() + 5.5 * 3600_000))
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)

export async function fetchDaily(token: string, location: string, start: string, end: string): Promise<Day[]> {
  const [sy, sm, sd] = start.split('-').map(Number)
  const [ey, em, ed] = end.split('-').map(Number)
  const q = new URLSearchParams()
  for (const m of METRICS) q.append('dailyMetrics', m)
  q.set('dailyRange.startDate.year', String(sy))
  q.set('dailyRange.startDate.month', String(sm))
  q.set('dailyRange.startDate.day', String(sd))
  q.set('dailyRange.endDate.year', String(ey))
  q.set('dailyRange.endDate.month', String(em))
  q.set('dailyRange.endDate.day', String(ed))
  const body = await gbp(token, `https://businessprofileperformance.googleapis.com/v1/${location}:fetchMultiDailyMetricsTimeSeries?${q}`)

  const days = new Map<string, Day>()
  for (let d = start; d <= end; d = addDays(d, 1)) days.set(d, { date: d, calls: 0, website: 0, directions: 0, search: 0, maps: 0 })
  const seen = new Set<string>()
  for (const group of body?.multiDailyMetricTimeSeries ?? []) {
    for (const series of group?.dailyMetricTimeSeries ?? []) {
      const metric = String(series?.dailyMetric ?? '')
      for (const v of series?.timeSeries?.datedValues ?? []) {
        const dt = v?.date
        if (!dt?.year) continue
        const key = `${dt.year}-${String(dt.month).padStart(2, '0')}-${String(dt.day).padStart(2, '0')}`
        const day = days.get(key)
        if (!day) continue
        const n = Number(v.value ?? 0) || 0
        if (v.value !== undefined) seen.add(key)
        if (metric === 'CALL_CLICKS') day.calls += n
        else if (metric === 'WEBSITE_CLICKS') day.website += n
        else if (metric === 'BUSINESS_DIRECTION_REQUESTS') day.directions += n
        else if (metric.includes('_SEARCH')) day.search += n
        else if (metric.includes('_MAPS')) day.maps += n
      }
    }
  }
  // Drop trailing days Google has not filled in yet
  const list = [...days.values()]
  while (list.length && !seen.has(list[list.length - 1].date)) list.pop()
  return list
}

const sum = (days: Day[], k: keyof Omit<Day, 'date'>) => days.reduce((a, d) => a + d[k], 0)
const totals = (days: Day[]) => ({
  calls: sum(days, 'calls'),
  website: sum(days, 'website'),
  directions: sum(days, 'directions'),
  search: sum(days, 'search'),
  maps: sum(days, 'maps'),
})

const PLACES = 'https://places.googleapis.com/v1'

/**
 * Photo of the top competitor. Taken from the Competition page data when it has it; otherwise looked up once
 * (Place Details by place ID, or a text search by name + address for older audits) and saved on the audit.
 */
async function competitorPhoto(admin: Any, audit: Any, top: Any): Promise<string> {
  const r = (audit.report ?? {}) as Any
  const same = (x: Any) => (top.placeId && x?.placeId === top.placeId) || String(x?.name ?? '').trim().toLowerCase() === String(top.name ?? '').trim().toLowerCase()
  const fromCompetition = ((audit.competition?.rows ?? []) as Any[]).find((x) => same(x) && x.photo)?.photo
  if (fromCompetition) return String(fromCompetition)
  if (r.competitorPhoto && same(r.competitorPhoto)) return String(r.competitorPhoto.url ?? '')
  const key = Deno.env.get('GOOGLE_PLACES_API_KEY')
  if (!key) return ''
  let url = ''
  try {
    let name = ''
    if (top.placeId) {
      const res = await fetch(`${PLACES}/places/${top.placeId}`, { headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'photos' } })
      const body = res.ok ? await res.json().catch(() => ({})) : {}
      name = body?.photos?.[0]?.name ?? ''
    } else {
      const res = await fetch(`${PLACES}/places:searchText`, {
        method: 'POST',
        headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'places.photos', 'Content-Type': 'application/json' },
        body: JSON.stringify({ textQuery: `${top.name} ${top.address ?? ''}`.trim(), pageSize: 1 }),
      })
      const body = res.ok ? await res.json().catch(() => ({})) : {}
      name = body?.places?.[0]?.photos?.[0]?.name ?? ''
    }
    if (name) {
      const res = await fetch(`${PLACES}/${name}/media?maxWidthPx=160&maxHeightPx=160&skipHttpRedirect=true`, { headers: { 'X-Goog-Api-Key': key } })
      const body = res.ok ? await res.json().catch(() => ({})) : {}
      url = String(body?.photoUri ?? '')
    }
  } catch {
    return ''
  }
  // Saved even when empty, so Google is asked only once per audit
  await admin
    .from('business_audits')
    .update({ report: { ...r, competitorPhoto: { placeId: top.placeId ?? null, name: top.name, url } } })
    .eq('id', audit.id)
  return url
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in required' }, 401)
  if (!(await isAgency(admin, user.id))) return json({ error: 'Reports are available to agency logins only for now' }, 403)
  const input = (await req.json().catch(() => ({}))) as { businessId?: string; months?: number }
  const businessId = input.businessId ?? ''
  if (!businessId) return json({ error: 'businessId is required' }, 400)
  if (!(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)
  const months = [1, 3, 6, 12].includes(Number(input.months)) ? Number(input.months) : 3

  const [{ data: b }, { data: audit }] = await Promise.all([
    admin.from('businesses').select('id, name, created_at').eq('id', businessId).maybeSingle(),
    admin.from('business_audits').select('id, created_at, report, competition').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ])
  if (!b) return json({ error: 'Business not found' }, 404)
  const r = (audit?.report ?? {}) as Any
  const top = Array.isArray(r.competitors) ? r.competitors[0] : null
  const auditInfo = audit
    ? {
        createdAt: audit.created_at,
        score: r.optimizationScore ?? null,
        competitor: top ? { name: top.name, address: top.address, rating: top.rating, reviews: top.reviews, photo: await competitorPhoto(admin, audit, top) } : null,
        market: r.market ? { people: r.market.people ?? null, monthly: r.market.monthly ?? null } : null,
      }
    : null

  try {
    const { token, conn } = await accessTokenFor(admin, businessId)
    if (!conn.location_name) return json({ connected: true, needsLocation: true, audit: auditInfo })

    const end = addDays(todayIST(), -LAG_DAYS)
    const periodDays = Math.round(months * 30.4)
    const curStart = addDays(end, -(periodDays - 1))
    const prevEnd = addDays(curStart, -1)
    const prevStart = addDays(prevEnd, -(periodDays - 1))
    const startedOn = String(b.created_at).slice(0, 10)
    const earliest = addDays(end, -MAX_HISTORY_DAYS)
    // Lifetime = since the business was added; added in the last 30 days (Google's data runs 2–3 days behind) →
    // the selected period instead, so the headline isn't 0 for a new business
    const lifetimeStart = startedOn > addDays(end, -30) ? curStart : startedOn < earliest ? earliest : startedOn
    const from = [prevStart, lifetimeStart].sort()[0] < earliest ? earliest : [prevStart, lifetimeStart].sort()[0]

    const days = await fetchDaily(token, conn.location_name, from, end)
    const lastDay = days.at(-1)?.date ?? end
    const inRange = (a: string, z: string) => days.filter((d) => d.date >= a && d.date <= z)
    const cur = inRange(curStart, lastDay)
    // Previous period is lined up day by day with the current one (same length)
    const prev = inRange(prevStart, addDays(prevStart, cur.length - 1))
    const life = totals(inRange(lifetimeStart, lastDay))

    return json({
      connected: true,
      location: conn.location_title ?? '',
      startedOn,
      lifetimeFrom: lifetimeStart,
      lifetime: { calls: life.calls, website: life.website, directions: life.directions },
      period: { start: curStart, end: lastDay, days: cur.length },
      previous: { start: prevStart, end: addDays(prevStart, Math.max(0, cur.length - 1)) },
      current: totals(cur),
      before: totals(prev),
      daily: cur.map((d, i) => ({ ...d, prev: prev[i] ?? null })),
      audit: auditInfo,
      daysSinceAudit: audit ? daysBetween(String(audit.created_at).slice(0, 10), todayIST()) : null,
    })
  } catch (e) {
    if (e instanceof GoogleDisconnected) return json({ connected: false, error: e.message, audit: auditInfo })
    const msg = e instanceof Error ? e.message : String(e)
    const hint = /has not been used|is disabled|SERVICE_DISABLED/i.test(msg) ? ' Enable "Business Profile Performance API" in Google Cloud.' : ''
    return json({ error: msg + hint, audit: auditInfo }, 500)
  }
})
