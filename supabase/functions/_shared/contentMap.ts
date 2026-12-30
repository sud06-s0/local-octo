// supabase/functions/_shared/contentMap.ts
// Content Map → what the writers use (posts, FAQs, blog, videos, review replies, photo descriptions).
// Uses whatever the map has, piece by piece: a row's service, area, fact, proof, question, button link — each only when
// it is filled in. Anything missing falls back to the old way (the keyword list + Google profile); a business with no
// map keeps the old way completely (pickBriefs returns []).
//   pickBriefs  — rotation: the row with the fewest pieces in 30 days (high priority counts half), its least-recently
//                 used area, the next angle not in its last 5, the least-recently used fact / proof / answered question
//   briefLines  — the prompt lines for one brief + the shared writing rules
//   recordUses  — logs each piece (content_map_uses) and marks the fact / proof / question as used
//   matchRow    — review replies: the row whose service the review talks about
//   checkDraft  — "too similar to the last 90 days" and "a number that isn't in the map / profile"
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
import { loadLogic } from './logic.ts'
const DAY = 86_400_000

export type ContentKind = 'post' | 'faq' | 'blog' | 'video' | 'reply' | 'photo'
export interface MapRow {
  id: string
  keyword: string
  category: string
  gbp_service: string
  page_url: string
  target_areas: string[]
  priority: 'high' | 'normal'
  cta_label: string
  cta_url: string
}
export interface MapItem {
  id: string
  row_id: string
  kind: 'fact' | 'question' | 'proof'
  text: string
  answer: string
  photo_id?: string | null
  last_used_at: string | null
}
export interface ContentMap {
  rows: MapRow[]
  items: MapItem[]
}
export interface Brief {
  row: MapRow
  keyword: string
  service: string
  area: string
  angle: string
  fact: MapItem | null
  proof: MapItem | null
  question: MapItem | null // with an answer
  cta: { label: string; url: string } | null
  more: string[] // up to 3 other true facts of the service (posts and videos)
  photoIds: string[] // photos linked to this row (proof), used first
  rules: string // the agency's extra Content Map rules (Rules & Logic), '' when none
  overlap: number // rewrite a draft more than this share (0–1) the same as recent content
}

export const ANGLES = ['customer question', 'customer result', 'how it works', 'behind the scenes', 'who it is for', 'local', 'offer or season'] as const

export async function loadMap(admin: SupabaseClient, businessId: string): Promise<ContentMap | null> {
  const [{ data: rows }, { data: items }] = await Promise.all([
    admin.from('content_map_rows').select('id, keyword, category, gbp_service, page_url, target_areas, priority, cta_label, cta_url').eq('business_id', businessId).order('position'),
    admin.from('content_map_items').select('id, row_id, kind, text, answer, photo_id, last_used_at').eq('business_id', businessId),
  ])
  const list = ((rows ?? []) as MapRow[]).filter((r) => r.keyword?.trim())
  return list.length ? { rows: list, items: (items ?? []) as MapItem[] } : null
}

const leastUsed = (xs: MapItem[]) => [...xs].sort((a, b) => String(a.last_used_at ?? '').localeCompare(String(b.last_used_at ?? '')))[0] ?? null

/** n briefs for this kind of content, in rotation. [] when the business has no map. */
export async function pickBriefs(admin: SupabaseClient, businessId: string, kind: ContentKind, n: number, map?: ContentMap | null): Promise<Brief[]> {
  const m = map === undefined ? await loadMap(admin, businessId) : map
  if (!m || n <= 0) return []
  const L = (await loadLogic(admin, businessId)).contentMap
  const { data: usesRaw } = await admin.from('content_map_uses').select('row_id, area, angle, created_at').eq('business_id', businessId).neq('kind', 'reply').gte('created_at', new Date(Date.now() - 90 * DAY).toISOString()).order('created_at', { ascending: false }).limit(1000)
  const uses = (usesRaw ?? []) as { row_id: string; area: string; angle: string; created_at: string }[]
  const out: Brief[] = []
  const factTaken = new Set<string>()
  const proofTaken = new Set<string>()
  for (let k = 0; k < n; k++) {
    // Row: fewest pieces in the last windowDays (high priority counts 1/highWeight), then the one used longest ago
    const since = Date.now() - L.windowDays * DAY
    const score = (r: MapRow) => uses.filter((u) => u.row_id === r.id && new Date(u.created_at).getTime() >= since).length * (r.priority === 'high' ? 1 / L.highWeight : 1)
    const lastAt = (r: MapRow) => uses.find((u) => u.row_id === r.id)?.created_at ?? ''
    const row = [...m.rows].sort((a, b) => score(a) - score(b) || lastAt(a).localeCompare(lastAt(b)))[0]
    const its = m.items.filter((i) => i.row_id === row.id)
    const rowUses = uses.filter((u) => u.row_id === row.id)
    // Area: used least recently (never used first)
    const areas = row.target_areas ?? []
    const area = [...areas].sort((a, b) => (rowUses.find((u) => u.area === a)?.created_at ?? '').localeCompare(rowUses.find((u) => u.area === b)?.created_at ?? ''))[0] ?? ''
    // Angle: next one not in this row's last 5 that this row has material for
    const facts = its.filter((i) => i.kind === 'fact' && !factTaken.has(i.id))
    const proofs = its.filter((i) => i.kind === 'proof' && !i.photo_id && !proofTaken.has(i.id))
    const photoIds = its.filter((i) => i.kind === 'proof' && i.photo_id).map((i) => String(i.photo_id))
    const answered = its.filter((i) => i.kind === 'question' && i.answer?.trim())
    const can = (a: string) =>
      a === 'customer question' ? answered.length > 0 : a === 'customer result' ? proofs.length > 0 : a === 'local' ? !!area : a === 'offer or season' ? facts.some((f) => /offer|discount|free|festival|season|%/i.test(f.text)) : true
    const recent = rowUses.slice(0, L.angleMemory).map((u) => u.angle)
    const angle = ANGLES.find((a) => can(a) && !recent.includes(a)) ?? ANGLES.find(can) ?? 'how it works'
    const fact = leastUsed(facts)
    const proof = angle === 'customer result' || kind !== 'reply' ? leastUsed(proofs) : null
    const question = angle === 'customer question' || kind === 'faq' ? leastUsed(answered) : null
    const more = kind === 'post' || kind === 'video' ? [...its].filter((i) => i.kind === 'fact' && i.id !== fact?.id).sort((a, b) => String(a.last_used_at ?? '').localeCompare(String(b.last_used_at ?? ''))).slice(0, 3).map((i) => i.text) : []
    if (fact) factTaken.add(fact.id)
    if (proof) proofTaken.add(proof.id)
    out.push({
      row,
      keyword: row.keyword,
      service: row.gbp_service || row.keyword,
      area,
      angle,
      fact,
      proof,
      question,
      more,
      cta: row.cta_url ? { label: row.cta_label || 'Learn more', url: row.cta_url } : row.page_url ? { label: row.cta_label || 'Learn more', url: row.page_url } : null,
      photoIds,
      rules: L.instructions.trim(),
      overlap: L.overlapPct / 100,
    })
    // Count this pick so the next brief in the same batch moves on
    uses.unshift({ row_id: row.id, area, angle, created_at: new Date().toISOString() })
  }
  return out
}

/** The prompt block for one brief (only what the map has). */
export function briefLines(b: Brief): string {
  return [
    `SERVICE: ${b.service}`,
    b.area ? `AREA: ${b.area}` : '',
    `ANGLE: ${b.angle}`,
    b.fact ? `FACT (true, use it): ${b.fact.text}` : '',
    b.more.length ? `OTHER TRUE FACTS (background; use one only if it fits the ANGLE): ${b.more.join(' | ')}` : '',
    b.proof ? `PROOF (real, use it in your own words): ${b.proof.text}` : '',
    b.question ? `CUSTOMER QUESTION: ${b.question.text}\nANSWER (from the business): ${b.question.answer}` : '',
    b.rules ? `EXTRA RULES (from the agency): ${b.rules}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/** Writing rules that go with every brief. */
export const BRIEF_RULES = [
  'Use only the facts and proof given. Never invent prices, results, names, numbers or offers.',
  'Mention the SERVICE once and the AREA once, where they read naturally. Do not repeat the search keyword phrase again and again.',
  'Write for a customer in that area deciding whether to choose this business, not for Google.',
  'Follow the ANGLE.',
].join('\n- ')

export async function recordUses(admin: SupabaseClient, businessId: string, kind: ContentKind, briefs: (Brief | null)[], refs: (string | null)[] = []) {
  const rows = briefs
    .map((b, i) => (b ? { business_id: businessId, row_id: b.row.id, kind, area: b.area, angle: b.angle, fact_id: b.fact?.id ?? null, proof_id: b.proof?.id ?? null, ref_id: refs[i] ?? null } : null))
    .filter(Boolean)
  if (!rows.length) return
  await admin.from('content_map_uses').insert(rows)
  const used = [...new Set(briefs.flatMap((b) => (b ? [b.fact?.id, b.proof?.id, b.question?.id] : [])).filter(Boolean) as string[])]
  if (used.length) await admin.from('content_map_items').update({ last_used_at: new Date().toISOString() }).in('id', used)
}

const STOP = new Set(['in', 'near', 'me', 'the', 'and', 'for', 'best', 'top', 'of', 'a', 'to', 'with', 'service', 'services', 'center', 'centre', 'shop', 'company', 'your', 'our'])
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w))
const stem = (w: string) => w.replace(/(ing|ers|er|s)$/, '')

/** Review replies: the row whose service (or keyword words, minus area words) the review mentions most. */
export function matchRow(m: ContentMap | null, text: string): MapRow | null {
  if (!m || !text.trim()) return null
  const review = new Set(words(text).map(stem))
  let best: MapRow | null = null
  let bestHits = 0
  for (const r of m.rows) {
    const areaWords = new Set((r.target_areas ?? []).flatMap(words).map(stem))
    const ws = [...new Set([...words(r.gbp_service), ...words(r.keyword)].map(stem))].filter((w) => !areaWords.has(w) && w.length >= 4)
    const hits = ws.filter((w) => review.has(w)).length
    if (hits > bestHits) {
      best = r
      bestHits = hits
    }
  }
  return best
}

/** Share of a text's words that also appear in another text (0–1). */
function overlap(a: string, b: string) {
  const A = new Set(a.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2))
  const B = new Set(b.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2))
  if (!A.size) return 0
  let same = 0
  for (const w of A) if (B.has(w)) same++
  return same / A.size
}
// "9.30 am" is the same time as "9:30 am", and the full stop after "2 to 5." isn't part of the number
const numbers = (s: string) => [...s.replace(/(\d)\.(\d\d)(?=\s?[ap]\.?m)/gi, '$1:$2').matchAll(/(?:₹|rs\.?\s?)?\d+(?:[.,]\d+)*\s?(?:%|kg|km|years?|yrs?|months?|days?|hours?|hrs?|am|pm|lakh|k)?/gi)].map((m) => m[0].replace(/[\s,]/g, '').toLowerCase())
/** The numbers in a text that aren't in what it was given (this year, next year and 0–3 are fine). */
export function inventedNumbers(text: string, allowed: string): string[] {
  const y = new Date().getFullYear()
  const ok = new Set([...numbers(allowed), String(y), String(y + 1)])
  const bare = (n: string) => n.replace(/^rs\./, '').replace(/[^\d.]/g, '')
  const okBare = new Set([...ok].map(bare))
  return [...new Set(numbers(text).filter((n) => !ok.has(n) && !okBare.has(bare(n)) && Number(bare(n)) > 3))]
}

/** 'ok', 'similar' (over `limit` — default 60% — the same words as a recent piece) or 'invented' (a number that isn't in what it was given). */
export function checkDraft(text: string, allowed: string, recent: string[], limit = 0.6): 'ok' | 'similar' | 'invented' {
  if (recent.some((r) => overlap(text, r) > limit)) return 'similar'
  if (inventedNumbers(text, allowed).length) return 'invented'
  return 'ok'
}
