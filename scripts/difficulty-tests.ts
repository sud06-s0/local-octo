// scripts/difficulty-tests.ts
// Spec test cases A–G for Local Maps difficulty, with fixed sample data. Run:
//   npx esbuild scripts/difficulty-tests.ts --bundle --platform=node --outfile=/tmp/dt.mjs --format=esm && node /tmp/dt.mjs
import { DEFAULT_LOGIC } from '../supabase/functions/_shared/logicSchema.ts'
import { scanFacts, scoreDifficulty, type Client, type Facts, type ScanPlace } from '../supabase/functions/_shared/difficultyScore.ts'
import { scanCacheKey, getScan } from '../supabase/functions/_shared/mapsScan.ts'

const K = { ...DEFAULT_LOGIC.keywords }
// Facts as the spec states them (benchmark averages, competitors, average rank)
const facts = (o: Partial<Facts>): Facts => ({ v: 2, at: '', points: 9, ranks: [], avgRank: 21, top3At: 0, bench: [], benchReviews: null, benchRating: null, topCat: 'college', topCatName: 'College', competitors: 0, businesses: 30, ...o })
const client = (o: Partial<Client>): Client => ({ placeId: 'me', lat: 14.46, lng: 75.92, reviews: 0, rating: null, typeIds: ['college'], categoryNames: ['College'], ...o })

const rows: [string, string, string, string][] = []
const show = (id: string, name: string, kw: string, f: Facts, c: Client, expected: string, k = K) => {
  const r = scoreDifficulty(kw, f, c, k)
  const parts = `${r.factors.review} + ${r.factors.rating} + ${r.factors.competition} + ${r.factors.rank}`
  const got = r.score == null ? `${r.level} (no score)` : `${parts} = ${r.score} → ${r.level}${r.badge ? ` · ${r.badge}` : ''}`
  rows.push([id, name, `${got} · why: ${r.why}`, expected])
}

// A: already winning (avg rank 2.4; top 3 at 6 of 9 points, so no badge)
show('A', 'Already winning', 'pu college', facts({ benchReviews: 300, benchRating: 4.8, competitors: 12, avgRank: 2.4, top3At: 6 }), client({ reviews: 200, rating: 4.6 }), '15 + 10 + 10 − 20 = 15 → Easy')
show('A2', 'Already winning, top 3 at 7 points', 'pu college', facts({ benchReviews: 300, benchRating: 4.8, competitors: 12, avgRank: 2.4, top3At: 7 }), client({ reviews: 200, rating: 4.6 }), 'Easy · Already winning')
// B: same client, "best" keyword
// The spec's B says 4.9★ against the same client's 4.6★ but calls the gap 0.5; 4.9 − 4.6 is 0.3. Both are run.
const B = facts({ benchReviews: 300, benchRating: 4.9, competitors: 12, avgRank: 12 })
show('B', '"best" keyword, as written (4.9 vs 4.6 = gap 0.3)', 'best pu college in davangere', B, client({ reviews: 200, rating: 4.6 }), 'spec says 65 → Hard (but its gap of 0.5 doesn’t match 4.9 − 4.6)')
show('B2', '"best" keyword, gap 0.5 (client 4.4★)', 'best pu college in davangere', B, client({ reviews: 200, rating: 4.4 }), '15 + 40 + 10 + 0 = 65 → Hard, why rating gap')
// C: new business
const C = facts({ benchReviews: 250, benchRating: 4.8, competitors: 20, avgRank: 21 })
show('C', 'New business', 'pu college', C, client({ reviews: 5, rating: 5.0 }), '40 + 0 + 20 + 20 = 80 → Hard, why review gap')
// D: wrong category
show('D', 'Wrong category', 'pu college', facts({ benchReviews: 250, benchRating: 4.8, competitors: 20, avgRank: 21 }), client({ reviews: 5, rating: 5, typeIds: ['school', 'educational_institution'], categoryNames: ['Educational institution'] }), 'Fix category first (no score)')
// E: ads competition is not an input at all — Keyword Planner "LOW" can't change the result
show('E', 'Ads data ignored (competition LOW)', 'pu college', C, client({ reviews: 5, rating: 5.0 }), 'Still Hard')
// F: Hard cut-off 60 → 70
show('F', 'Settings: Hard from 70 (test B2)', 'best pu college in davangere', B, client({ reviews: 200, rating: 4.4 }), 'Test B becomes Average', { ...K, hardFrom: 70 })

// Scan facts from real-shaped result lists (benchmark = most often in the top 3)
const P = (id: string, cat: string, reviews: number, rating: number): ScanPlace => ({ id, name: id.toUpperCase(), cat, catName: cat, types: [cat], rating, reviews, lat: 14.46, lng: 75.93 })
const list = (...ids: string[]) => ids.map((i) => P(i, i === 'x' ? 'school' : 'college', i === 'a' ? 300 : 100, 4.8))
const pts = Array.from({ length: 9 }, (_, i) => (i < 5 ? list('a', 'b', 'me', 'c', 'x') : list('c', 'a', 'd', 'me')))
const f = scanFacts(pts, { placeId: 'me', lat: 14.46, lng: 75.92 })
rows.push(['scan', 'Facts from 9 lists', `ranks ${f.ranks.join(',')} avg ${f.avgRank}, top 3 at ${f.top3At}, bench ${f.bench.map((b) => `${b.name}(${b.top3At})`).join(' ')}, topCat ${f.topCat}, competitors ${f.competitors}`, 'bench A,B,C; competitors 4'])

// G: cache — second client in the same area within 7 days gets the saved scan, no Maps calls
let mapsCalls = 0
const store = new Map<string, { created_at: string; points: unknown }>()
const fakeAdmin = {
  from: () => {
    const q: Record<string, unknown> = {}
    const api = {
      select: () => api,
      eq: (_c: string, v: string) => ((q.key = v), api),
      gte: () => api,
      maybeSingle: async () => ({ data: store.get(q.key as string) ?? null }),
      upsert: async (row: { key: string; points: unknown }) => (store.set(row.key, { created_at: new Date().toISOString(), points: row.points }), { error: null }),
    }
    return api
  },
}
const search = async () => (mapsCalls++, [] as ScanPlace[])
const g1 = await getScan(fakeAdmin as never, 'pu college', 'Davangere', 14.4644, 75.9218, 5, 7, false, search)
const calls1 = mapsCalls
const g2 = await getScan(fakeAdmin as never, 'pu college', 'Davangere', 14.4612, 75.9241, 5, 7, false, search)
rows.push(['G', 'Cache (2nd client nearby)', `1st: ${calls1} Maps searches, cached=${g1.cached}; 2nd: ${mapsCalls - calls1} searches, cached=${g2.cached}; key ${scanCacheKey('pu college', 'Davangere', 14.4612, 75.9241, 5)}`, 'No new scan'])

for (const [id, name, got, exp] of rows) console.log(`${id.padEnd(5)}${name}\n     got:      ${got}\n     expected: ${exp}\n`)
