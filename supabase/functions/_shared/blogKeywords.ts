// supabase/functions/_shared/blogKeywords.ts
// The keywords of one service, for its blog articles. Plain functions, no database.
import { isNearMe, norm, serviceWords } from './onboardingRules.ts'

interface R {
  id: string
  keyword: string
  gbp_service: string
}
/** Every keyword of this row's service. saved = the row's own list; when it has none (maps made before the list existed):
 *  the chosen keywords that name this service and no other row's service better. */
export function groupKeywords(row: R, rows: R[], saved: string[], chosen: string[]): string[] {
  const list = saved.length ? saved : chosen.filter((k) => bestRow(k, rows)?.id === row.id)
  const out: string[] = []
  for (const k of [row.keyword, ...list]) if (k?.trim() && !out.some((x) => norm(x) === norm(k))) out.push(k.trim())
  return out
}
function bestRow(keyword: string, rows: R[]): R | null {
  const k = serviceWords(keyword)
  let best: R | null = null
  let share = 0
  for (const r of rows) {
    const w = serviceWords(r.gbp_service || r.keyword)
    const s = w.length ? w.filter((x) => k.includes(x)).length / w.length : 0
    if (s > share) {
      best = r
      share = s
    }
  }
  return share > 0.5 ? best : null
}
/** As written in an article: nobody writes "near me", so those keep only the service words ("dentist near me" → "dentist"). */
export function writtenKeywords(list: string[]): string[] {
  const out: string[] = []
  for (const k of list) {
    const t = (isNearMe(k) ? k.replace(/\bnear ?(me|by)\b/gi, ' ') : k).replace(/\s+/g, ' ').trim()
    if (t && !out.some((x) => norm(x) === norm(t))) out.push(t)
  }
  return out
}
const SMALL = '(?: (?:in|at|for|of|the|a|and|to|near))?'
/** The keywords an article doesn't contain (a small word in between is fine: "dentist in Indiranagar"). */
export function missingKeywords(text: string, keywords: string[]): string[] {
  const t = ` ${norm(text)} `
  return keywords.filter((k) => {
    const w = norm(k).split(' ').filter(Boolean)
    return w.length > 0 && !new RegExp(` ${w.join(`${SMALL} `)}s? `, 'u').test(t)
  })
}
