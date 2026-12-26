// supabase/functions/_shared/profile.ts
// Business page settings (businesses.profile_settings) used by the AI writers: target keywords, important cities, notes,
// and "Train Local Octo" (profile_settings.training): notes per area, a website summary and personality sliders.
// profileLines(profile, ...areas) adds them to a prompt — each writer passes its own area(s), so a note for Posts only
// reaches posts. Areas: see TRAINING_AREAS (same list in src/lib/training.ts).
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export const TRAINING_AREAS = {
  general: 'All writing',
  posts: 'Posts',
  review_replies: 'Review replies',
  faqs: 'FAQs',
  images: 'Images',
  service_descriptions: 'Service descriptions',
  suggested_reviews: 'Suggested reviews',
  video_narration: 'Video narration',
  video_description: 'Video description',
  website: 'Website',
  reports: 'Reports',
} as const
export type TrainingArea = keyof typeof TRAINING_AREAS

// Personality sliders 0–10 (5 = no preference); low / high describe the two ends
export const PERSONALITY = [
  { id: 'style', label: 'Writing style', low: 'organic and natural', high: 'SEO-optimised and keyword-rich' },
  { id: 'education', label: 'Reading level', low: 'very simple words a 5th-grader understands', high: 'advanced, expert vocabulary' },
  { id: 'elegance', label: 'Elegance', low: 'casual and friendly', high: 'refined and elegant' },
  { id: 'humor', label: 'Humor', low: 'serious', high: 'light-hearted with gentle humour' },
  { id: 'enthusiasm', label: 'Energy', low: 'calm and understated', high: 'energetic and enthusiastic' },
] as const

export interface Training {
  notes: { area: string; text: string }[]
  website: string
  personality: Record<string, number>
}

export interface Profile {
  keywords: string[]
  track?: string[] // "near me" keywords: rank tracking only, never written into content (new onboarding)
  cities: string[]
  notes: string
  training: Training
}

export async function loadProfile(admin: SupabaseClient, businessId: string): Promise<Profile> {
  const { data } = await admin.from('businesses').select('profile_settings').eq('id', businessId).maybeSingle()
  const p = (data?.profile_settings ?? {}) as Record<string, unknown>
  const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [])
  const t = (p.training ?? {}) as Record<string, unknown>
  const training: Training = {
    notes: (Array.isArray(t.notes) ? t.notes : [])
      .map((n) => ({ area: String((n as Record<string, unknown>)?.area ?? ''), text: String((n as Record<string, unknown>)?.text ?? '').trim().slice(0, 2000) }))
      .filter((n) => n.text),
    website: String(t.website ?? '').trim().slice(0, 4000),
    personality: Object.fromEntries(Object.entries((t.personality ?? {}) as Record<string, unknown>).map(([k, v]) => [k, Math.max(0, Math.min(10, Number(v)))]).filter(([, v]) => Number.isFinite(v))),
  }
  return { keywords: list(p.keywords), track: list(p.trackKeywords), cities: list(p.cities), notes: String(p.notes ?? '').trim().slice(0, 3000), training }
}

/** Website summary, personality and the owner's notes for these areas, as prompt lines ('' when none). */
export function trainingLines(profile: Profile, areas: TrainingArea[] = []): string {
  const t = profile.training
  const tone = PERSONALITY.map((x) => {
    const v = t.personality[x.id]
    if (v == null || v === 5) return ''
    const strong = v <= 2 || v >= 8
    return `${x.label}: ${strong ? 'very ' : 'somewhat '}${v < 5 ? x.low : x.high}`
  }).filter(Boolean)
  // 'general' notes go to every writer
  const notes = t.notes.filter((n) => n.area === 'general' || (areas as string[]).includes(n.area))
  return [
    t.website ? `About the business (summary of its website and profile — use these facts, never invent others): ${t.website.slice(0, 1800)}` : '',
    tone.length ? `Tone of voice: ${tone.join('; ')}.` : '',
    ...notes.map((n) => `Owner's instruction for ${TRAINING_AREAS[n.area as TrainingArea] ?? n.area} (follow it unless it breaks the rules above): ${n.text}`),
  ]
    .filter(Boolean)
    .join('\n')
}

/** Target keywords first, then the latest audit's keywords, no repeats. */
export function pickKeywords(profile: Profile, auditKeywords: string[] | null | undefined, max = 5): string[] {
  const out: string[] = []
  const only = new Set((profile.track ?? []).map((k) => k.toLowerCase()))
  for (const k of [...profile.keywords, ...(auditKeywords ?? []).filter((x) => !only.has(x.toLowerCase()))]) if (!out.some((x) => x.toLowerCase() === k.toLowerCase())) out.push(k)
  return out.slice(0, max)
}

/** n keywords from the list starting at `start` (wraps), so each output gets a different focus keyword. */
export function rotate(keywords: string[], start: number, n = 1): string[] {
  if (!keywords.length) return []
  const at = ((Math.floor(start) % keywords.length) + keywords.length) % keywords.length
  return Array.from({ length: Math.min(n, keywords.length) }, (_, i) => keywords[(at + i) % keywords.length])
}

/** A random starting point for rotate(). */
export const randomStart = () => Math.floor(Math.random() * 1000)

/** Extra prompt lines: cities, the business's notes, and its training for these areas ('' when there are none). */
export function profileLines(profile: Profile, ...areas: TrainingArea[]): string {
  return [
    profile.cities.length ? `Important cities to mention where natural: ${profile.cities.join(', ')}` : '',
    profile.notes ? `Notes from the business (follow these; they override anything above): ${profile.notes}` : '',
    trainingLines(profile, areas),
  ]
    .filter(Boolean)
    .join('\n')
}
