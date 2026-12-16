// supabase/functions/_shared/plan.ts
// The content plan: which days each automation goes out (same rules in src/lib/plan.ts for the Calendar).
//   Google post      3 a week (post_settings.perWeek)  — Mon, Wed, Sat at 11 AM India time
//   Photo upload     3 a week (image_seo.perWeek)      — the day after each post day: Tue, Thu, Sun
//   FAQ on website   1 a week                          — Thursday
//   Video            2 a month                         — the 5th and the 20th
//   Blog article     2 a month                         — the 10th and the 25th (website Blog widget)
//   Report email     every 30 days                     — from the last one sent
//   Review reply     within 24 hours of each review (when automatic replies are on)
// Days are India time (IST, UTC+5:30). These are the defaults; the live values come from Rules & Logic
// (_shared/logicSchema.ts), which the functions pass in.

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
