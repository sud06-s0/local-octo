// supabase/functions/_shared/difficultyScore.ts
// Local Maps difficulty: how far a business is from the 3 businesses that hold the Google Maps top 3 for a keyword
// in its area. Pure TypeScript (no Deno / network), so the scoring can be tested on its own (scripts/difficulty-tests.ts).
//   scan   = 9 Maps searches (3×3 grid over the scan radius), top 20 results each      → keywordResearch.ts
//   facts  = what the scan says about this business (rank, benchmark 3, competitors…)   → scanFacts()
//   result = points from 4 factors → Easy / Average / Hard, plus special cases and the "Why" sentence → scoreDifficulty()
// Facts are saved; the score is worked out each time the list is shown, from the business's current reviews, rating
// and categories and the current Rules & Logic values, so changing a cut-off needs no new scan and no code change.
// Keyword Planner / DataForSEO "competition" (Google Ads bidders) is never used here.

import type { Logic } from './logicSchema.ts'

export type KW = Logic['keywords']
export type DLevel = 'Easy' | 'Average' | 'Hard' | 'Fix category' | 'Unknown'

/** One business in one Maps result list. */
export interface ScanPlace {
  id: string
  name: string
  cat: string // primary type id, e.g. "pre_university_college"
  catName: string // its display name
  types: string[] // all place types (stands in for secondary categories)
  rating: number | null
  reviews: number | null
  lat: number | null
  lng: number | null
}
/** 9 result lists, row by row from the north-west; index 4 is the centre. */
export type ScanPoints = ScanPlace[][]

export interface Bench {
  id: string
  name: string
  rating: number | null
  reviews: number | null
  km: number | null
  catName: string
  top3At: number // grid points where it is in the top 3
}
export interface Facts {
  v: 2
  at: string
  points: number // grid points searched (9)
  ranks: number[] // the business's rank at each point; 21 = not in the top 20
  avgRank: number
  top3At: number // points where the business is in the top 3
  bench: Bench[]
  benchReviews: number | null
  benchRating: number | null
  topCat: string
  topCatName: string
  competitors: number // distinct businesses (not this one) whose primary type or any type = topCat
  businesses: number // distinct businesses found in the whole scan (not this one)
  cached?: boolean // came from another scan within the cache window
}
export interface Client {
  placeId: string
  lat: number | null
  lng: number | null
  reviews: number
  rating: number | null
  /** Places primary type + types, and Google Business Profile category names (primary + secondary). */
  typeIds: string[]
  categoryNames: string[]
}

const NOT_FOUND = 21
const r1 = (n: number) => Math.round(n * 10) / 10
const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const R = 6371
  const dLat = ((b.lat - a.lat) * Math.PI) / 180
  const dLng = ((b.lng - a.lng) * Math.PI) / 180
  const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

/** What the 9 result lists say about this business for one keyword. */
export function scanFacts(points: ScanPoints, client: Pick<Client, 'placeId' | 'lat' | 'lng'>): Facts {
  const ranks = points.map((list) => {
    const i = list.findIndex((x) => x.id === client.placeId)
    return i === -1 ? NOT_FOUND : i + 1
  })
  const avgRank = ranks.length ? ranks.reduce((a, b) => a + b, 0) / ranks.length : NOT_FOUND

  // Every other business: where it was seen, how often in the top 3, its average position
  const seen = new Map<string, { p: ScanPlace; top3: number; posSum: number; n: number }>()
  for (const list of points)
    list.forEach((x, i) => {
      if (x.id === client.placeId) return
      const e = seen.get(x.id) ?? { p: x, top3: 0, posSum: 0, n: 0 }
      if (i < 3) e.top3++
      e.posSum += i + 1
      e.n++
      // Keep the most complete copy of its details
      if (e.p.reviews == null && x.reviews != null) e.p = x
      seen.set(x.id, e)
    })
  // Benchmark: in the top 3 at the most points; ties → better average position, then more reviews
  const ranked = [...seen.values()].sort(
    (a, z) => z.top3 - a.top3 || a.posSum / a.n - z.posSum / z.n || Number(z.p.reviews ?? 0) - Number(a.p.reviews ?? 0),
  )
  const here = client.lat != null && client.lng != null ? { lat: client.lat, lng: client.lng } : null
  const bench: Bench[] = ranked.slice(0, 3).map((e) => ({
    id: e.p.id,
    name: e.p.name,
    rating: e.p.rating,
    reviews: e.p.reviews,
    km: here && e.p.lat != null && e.p.lng != null ? r1(km(here, { lat: e.p.lat, lng: e.p.lng })) : null,
    catName: e.p.catName,
    top3At: e.top3,
  }))
  const benchPlaces = ranked.slice(0, 3).map((e) => e.p)
  const avg = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x != null)
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null
  }
  // Category most common among the benchmark 3 (ties → the one held by the higher-placed business)
  const count = new Map<string, number>()
  for (const p of benchPlaces) if (p.cat) count.set(p.cat, (count.get(p.cat) ?? 0) + 1)
  let topCat = ''
  for (const p of benchPlaces) if (p.cat && (count.get(p.cat) ?? 0) > (count.get(topCat) ?? 0)) topCat = p.cat
  const topCatName = benchPlaces.find((p) => p.cat === topCat)?.catName ?? ''
  const competitors = topCat ? [...seen.values()].filter((e) => e.p.cat === topCat || e.p.types.includes(topCat)).length : 0

  return {
    v: 2,
    at: new Date().toISOString(),
    points: points.length,
    ranks,
    avgRank: r1(avgRank),
    top3At: ranks.filter((r) => r <= 3).length,
    bench,
    benchReviews: avg(benchPlaces.map((p) => p.reviews)),
    benchRating: avg(benchPlaces.map((p) => p.rating)),
    topCat,
    topCatName,
    competitors,
    businesses: seen.size,
  }
}

/** Points for the bracket x falls in. strictFirst: the first bracket is "under" the cut (else "at or under"). */
export function step(x: number, cuts: number[], points: number[], strictFirst = false) {
  for (let i = 0; i < cuts.length; i++) if (i === 0 && strictFirst ? x < cuts[i] : x <= cuts[i]) return points[i]
  return points[cuts.length]
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
export function isBestQuery(keyword: string, K: KW) {
  const k = ` ${norm(keyword)} `
  return String(K.bestWords || '')
    .split(',')
    .map(norm)
    .filter(Boolean)
    .some((w) => k.includes(` ${w} `))
}
/** The business's primary or secondary categories include the benchmark's category. */
export function categoryMatches(f: Facts, c: Client) {
  if (!f.topCat) return true // nothing to compare with
  if (c.typeIds.includes(f.topCat)) return true
  const want = norm(f.topCatName)
  return !!want && c.categoryNames.some((n) => norm(n) === want)
}

export interface Result {
  level: DLevel
  score: number | null
  badge?: 'winning' | 'low'
  why: string
  factors: { review: number; rating: number; competition: number; rank: number }
  ratio: number | null
  gap: number | null
}

export function scoreDifficulty(keyword: string, f: Facts | undefined, c: Client, K: KW): Result {
  const none = { review: 0, rating: 0, competition: 0, rank: 0 }
  if (!f) return { level: 'Unknown', score: null, why: '', factors: none, ratio: null, gap: null }
  const ratio = f.benchReviews == null ? null : f.benchReviews / Math.max(c.reviews, 1)
  const gap = f.benchRating == null || c.rating == null ? null : f.benchRating - c.rating
  const best = isBestQuery(keyword, K)

  // Special cases, checked before the score
  if (!categoryMatches(f, c))
    return { level: 'Fix category', score: null, why: `The top 3 are listed as “${f.topCatName}”. Add that category to the Google profile before this keyword can rank well.`, factors: none, ratio, gap }
  if (f.businesses < K.minBusinesses) return { level: 'Easy', score: 0, badge: 'low', why: 'Nothing to beat: fewer than 3 businesses show up for this search.', factors: none, ratio, gap }
  if (f.top3At >= K.winningPoints)
    return { level: 'Easy', score: 0, badge: 'winning', why: `You're already in the top 3 at ${f.top3At} of ${f.points} points. Keep tracking it.`, factors: none, ratio, gap }

  const review = ratio == null ? 0 : step(ratio, [K.reviewCut1, K.reviewCut2, K.reviewCut3], [K.reviewPts0, K.reviewPts1, K.reviewPts2, K.reviewPts3], true)
  let rating = gap == null ? 0 : step(r1(gap), [K.ratingCut1, K.ratingCut2], [K.ratingPts0, K.ratingPts1, K.ratingPts2])
  if (best) rating *= K.bestMultiplier
  const competition = step(f.competitors, [K.compCut1, K.compCut2], [K.compPts0, K.compPts1, K.compPts2], true)
  const rank = step(f.avgRank, [K.rankCut1, K.rankCut2, K.rankCut3], [K.rankPts0, K.rankPts1, K.rankPts2, K.rankPts3])
  const score = Math.min(100, Math.max(0, review + rating + competition + rank))
  const level: DLevel = score < K.averageFrom ? 'Easy' : score < K.hardFrom ? 'Average' : 'Hard'

  // "Why": the factor that moved the score most (largest points either way; ties in this order)
  const factors = { review, rating, competition, rank }
  const order = ['review', 'rating', 'competition', 'rank'] as const
  let top: (typeof order)[number] = order[0]
  for (const k of order) if (Math.abs(factors[k]) > Math.abs(factors[top])) top = k
  if (factors[top] === 0) top = 'rank'
  const x1 = (n: number) => (Math.round(n * 10) / 10).toLocaleString('en-IN')
  let why = ''
  if (top === 'review' && ratio != null) why = `The top 3 have about ${x1(ratio)}× your reviews.`
  else if (top === 'rating' && gap != null) why = `The top 3 average ${x1(f.benchRating!)}★, you're ${x1(c.rating!)}★.${best ? " Searches with 'best' favour higher ratings." : ''}`
  else if (top === 'competition') why = `${f.competitors} businesses compete for this near you.`
  else if (rank > 0 || f.avgRank > K.rankCut3) why = "You're not in the top 20 yet in most of your area."
  else why = `You already rank around #${Math.round(f.avgRank)}.`
  return { level, score, why, factors, ratio, gap }
}
