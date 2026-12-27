// supabase/functions/_shared/chosenAreas.ts
// The service areas chosen in onboarding (without the ones the client said no to), for the website. [] when there are none.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export async function chosenAreas(admin: SupabaseClient, businessId: string): Promise<string[]> {
  const { data, error } = await admin.from('onboardings').select('data, approval').eq('business_id', businessId).maybeSingle()
  if (error) throw new Error(error.message)
  const no = new Set<string>(((data?.approval as Any)?.rejected ?? []) as string[])
  const names = (((data?.data as Any)?.areas?.items ?? []) as Any[]).map((a) => String(a.name ?? '')).filter((n) => n.trim() && !no.has(`area:${n}`))
  return [...new Set(names.map((n) => n.trim()))]
}
