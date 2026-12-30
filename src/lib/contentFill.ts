// src/lib/contentFill.ts
// How full a service card of the Content Map is. A service gets its website page from 60% on. Used by the Content Map
// page (shows it, asks for what is missing) and by the hosting function (makes no page before that).
export const FILL_NEEDED = 60

interface FillItem {
  kind: string
  answer?: string | null
  photo_id?: string | null
}
/** 10 points each: 3 facts, 3 answered questions, 2 reviews (or other proof), 2 photos. missing = to reach 100%. */
export function fillOf(items: FillItem[]): { percent: number; missing: string[] } {
  const parts: [name: string, many: string, have: number, need: number][] = [
    ['fact', 'facts', items.filter((i) => i.kind === 'fact').length, 3],
    ['answered question', 'answered questions', items.filter((i) => i.kind === 'question' && !!i.answer?.trim()).length, 3],
    ['review', 'reviews', items.filter((i) => i.kind === 'proof' && !i.photo_id).length, 2],
    ['photo', 'photos', items.filter((i) => i.kind === 'proof' && !!i.photo_id).length, 2],
  ]
  return {
    percent: parts.reduce((n, [, , have, need]) => n + Math.min(have, need) * 10, 0),
    missing: parts.filter(([, , have, need]) => have < need).map(([one, many, have, need]) => `${need - have} ${need - have === 1 ? one : many}`),
  }
}
