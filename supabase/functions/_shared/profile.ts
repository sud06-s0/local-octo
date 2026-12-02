// supabase/functions/_shared/profile.ts
// Business page settings (businesses.profile_settings) used by the AI writers: target keywords, important cities, notes.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export interface Profile {
  keywords: string[]
  cities: string[]
  notes: string
}

export async function loadProfile(admin: SupabaseClient, businessId: string): Promise<Profile> {
  const { data } = await admin.from('businesses').select('profile_settings').eq('id', businessId).maybeSingle()
  const p = (data?.profile_settings ?? {}) as Record<string, unknown>
  const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [])
  return { keywords: list(p.keywords), cities: list(p.cities), notes: String(p.notes ?? '').trim().slice(0, 3000) }
}

/** Target keywords first, then the latest audit's keywords, no repeats. */
export function pickKeywords(profile: Profile, auditKeywords: string[] | null | undefined, max = 5): string[] {
  const out: string[] = []
  for (const k of [...profile.keywords, ...(auditKeywords ?? [])]) if (!out.some((x) => x.toLowerCase() === k.toLowerCase())) out.push(k)
  return out.slice(0, max)
}

/** Extra prompt lines for cities and the business's own notes ('' when there are none). */
export function profileLines(profile: Profile): string {
  return [
    profile.cities.length ? `Important cities to mention where natural: ${profile.cities.join(', ')}` : '',
    profile.notes ? `Notes from the business (follow these; they override anything above): ${profile.notes}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}
