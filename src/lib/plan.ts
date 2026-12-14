// src/lib/plan.ts
// The content plan for the Calendar — same rules as supabase/functions/_shared/plan.ts (where the automations run):
//   Google post 3 a week (Mon, Wed, Sat 11 AM) · Photo upload 3 a week (Tue, Thu, Sun) · FAQ 1 a week (Thu)
//   Video 2 a month (5th, 20th) · Report email every 30 days · Website page 2 a month (10th, 25th; not built yet)
//   Review reply within 24 hours of each review.
export const DEFAULT_POSTS_PER_WEEK = 3
export const DEFAULT_PHOTOS_PER_WEEK = 3
export const FAQ_WEEKDAY = 4
export const VIDEO_DAYS = [5, 20]
export const WEBSITE_PAGE_DAYS = [10, 25]
export const REPORT_EVERY_DAYS = 30

export function weekdays(perWeek: number, shift = 0): number[] {
  const n = Math.min(7, Math.max(1, Math.round(perWeek) || 1))
  const fromMonday = [...new Set(Array.from({ length: n }, (_, i) => (Math.round((i * 7) / n) + shift) % 7))]
  return fromMonday.map((d) => (d + 1) % 7).sort((a, b) => a - b)
}
