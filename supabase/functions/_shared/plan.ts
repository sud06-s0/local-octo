// supabase/functions/_shared/plan.ts
// The content plan — ONE place for which days each automation goes out. The automations (posts, image-seo, video,
// account-manager, planner) and the Calendar / My Tasks / Rules pages all use these functions with the live values
// from Rules & Logic (_shared/logicSchema.ts), so changing a rule changes everything at once.
//   Google post (+ social copies)  random 1–3 a week (Rules → Google posts)   — spread over the week, 11 AM
//   Photo upload                   1 a week (Rules → Photos)                  — the day after a post day, from noon
//   FAQ on website                 1 a week (Rules → Website FAQ)             — Thursday
//   Video                          3 a month (Rules → Videos)                 — spread over the month per business
//   Blog article                   2 a month (Rules → Website blog)           — the 10th and the 25th
//   Offer                          1 a month (Rules → Offer)                  — written by the agency, due the 5th
//   Monthly report email           1 a month (Rules → Monthly report)         — the 1st
//   Website report                 2 a month (Rules → Website report)         — check + email, the 1st and the 15th
//   Review reply / review request  straight away (replies within the hour; requests when sent)
// A day missed (an error, nothing ready) is made up later in the same week / month, so the totals always match.
// Days are India time (IST, UTC+5:30). Rules apply to every business.

export const IST_MS = 5.5 * 3600_000
export const POST_HOUR_IST = 11
export const DEFAULT_POSTS_PER_WEEK = 3
export const DEFAULT_PHOTOS_PER_WEEK = 3
export const FAQ_WEEKDAY = 4 // Thursday (0 = Sunday)
export const VIDEO_DAYS = [5, 20]
export const BLOG_DAYS = [10, 25]
export const REPORT_EVERY_DAYS = 30

/** Weekdays (0 = Sunday) for n a week, spread from Monday; shift moves them later (photos: 1 = the day after posts). */
export function weekdays(perWeek: number, shift = 0): number[] {
  const n = Math.min(7, Math.max(1, Math.round(perWeek) || 1))
  const fromMonday = [...new Set(Array.from({ length: n }, (_, i) => (Math.round((i * 7) / n) + shift) % 7))]
  return fromMonday.map((d) => (d + 1) % 7).sort((a, b) => a - b)
}

/** The India-time calendar date of an instant: { y, m (0-11), d, dow } */
export function istDate(t: Date) {
  const x = new Date(t.getTime() + IST_MS)
  return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), dow: x.getUTCDay(), hour: x.getUTCHours() }
}

/** An instant for an India-time date and hour. */
export function istAt(y: number, m: number, d: number, hour: number) {
  return new Date(Date.UTC(y, m, d, hour) - IST_MS)
}

/** The next `count` post times after `after`: on the plan's weekdays, at `hour` (default 11 AM) India time, starting the next day. */
export function postSlots(after: Date, perWeek: number, count: number, hour = POST_HOUR_IST): Date[] {
  const days = new Set(weekdays(perWeek))
  const out: Date[] = []
  const s = istDate(after)
  for (let i = 1; out.length < count && i < 400; i++) {
    const t = istAt(s.y, s.m, s.d + i, hour)
    if (days.has(istDate(t).dow)) out.push(t)
  }
  return out
}

/** Random-but-steady posts a week: each business gets its own number between min and max for each week
 *  (Monday–Sunday, India time). The same week always gives the same number, so writing ahead and the calendar agree. */
export function postsThisWeek(seed: string, weekStartUtcMs: number, min: number, max: number): number {
  const lo = Math.min(7, Math.max(1, Math.round(min) || 1))
  const hi = Math.min(7, Math.max(lo, Math.round(max) || lo))
  let h = 2166136261
  for (const ch of `${seed}|${weekStartUtcMs}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  return lo + ((h >>> 0) % (hi - lo + 1))
}

/** Monday 00:00 India time of the week an instant falls in (as a UTC ms timestamp). */
export function istWeekStart(t: Date): number {
  const s = istDate(t)
  const back = (s.dow + 6) % 7 // days since Monday
  return istAt(s.y, s.m, s.d - back, 0).getTime()
}

/** Post times with a different number each week (postsThisWeek), spread over that week's days, at `hour`, after `after`. */
export function postSlotsMixed(after: Date, count: number, hour: number, seed: string, min: number, max: number): Date[] {
  const out: Date[] = []
  const s = istDate(after)
  for (let i = 1; out.length < count && i < 400; i++) {
    const t = istAt(s.y, s.m, s.d + i, hour)
    const n = postsThisWeek(seed, istWeekStart(t), min, max)
    if (weekdays(n).includes(istDate(t).dow)) out.push(t)
  }
  return out
}

/** Photo upload day with a different number each week (own pattern, separate from posts), on the days after post days. */
export function isPhotoDayMixed(now: Date, seed: string, min: number, max: number) {
  const n = postsThisWeek(`${seed}|photos`, istWeekStart(now), min, max)
  return weekdays(n, 1).includes(istDate(now).dow)
}

/** Is today (India time) a photo-upload day? */
export function isPhotoDay(now: Date, perWeek: number) {
  return weekdays(perWeek, 1).includes(istDate(now).dow)
}

/** Days of the month (1-31) for n videos in that month, spread over it: one in each equal part, the exact day picked
 *  per business so they don't all match. Same business + month → same days. */
export function videoDays(seed: string, y: number, m: number, n: number): number[] {
  const len = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
  const k = Math.min(len, Math.max(1, Math.round(n) || 1))
  const out: number[] = []
  for (let i = 0; i < k; i++) {
    const from = Math.floor((i * len) / k) + 1
    const to = Math.floor(((i + 1) * len) / k)
    let h = 2166136261
    for (const ch of `${seed}|video|${y}-${m}|${i}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
    out.push(from + ((h >>> 0) % Math.max(1, to - from + 1)))
  }
  return out
}

/** Weekdays (0 = Sunday) the posts go out in the week starting `weekStartUtcMs` (random or fixed, from Rules). */
export function postWeekdays(seed: string, weekStartUtcMs: number, P: { weekMix: string; perWeek: number; minPerWeek: number; maxPerWeek: number }): number[] {
  return weekdays(P.weekMix === 'random' ? postsThisWeek(seed, weekStartUtcMs, P.minPerWeek, P.maxPerWeek) : P.perWeek)
}

/** Weekdays photo uploads are planned in that week (the day after post days). */
export function photoWeekdays(seed: string, weekStartUtcMs: number, P: { weekMix: string; perWeek: number; minPerWeek: number; maxPerWeek: number }): number[] {
  return weekdays(P.weekMix === 'random' ? postsThisWeek(`${seed}|photos`, weekStartUtcMs, P.minPerWeek, P.maxPerWeek) : P.perWeek, 1)
}

/** India-time month key "2026-12" of an instant. */
export function istMonthKey(t: Date): string {
  const s = istDate(t)
  return `${s.y}-${String(s.m + 1).padStart(2, '0')}`
}

/** UTC ms of the 1st of the India-time month an instant falls in (00:00 IST). */
export function istMonthStart(t: Date): number {
  const s = istDate(t)
  return istAt(s.y, s.m, 1, 0).getTime()
}
