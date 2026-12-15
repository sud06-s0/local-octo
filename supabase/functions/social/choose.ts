// supabase/functions/social/choose.ts
// Use one of the login's pages / profiles for posting (shared by social and social-oauth).

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { Choice, Platform } from '../_shared/social.ts'

export async function chooseSocial(admin: SupabaseClient, businessId: string, p: Platform, id: string) {
  const { data: conn } = await admin.from('social_connections').select('id, choices').eq('business_id', businessId).eq('platform', p).maybeSingle()
  if (!conn) throw new Error('Not connected')
  const c = ((conn.choices ?? []) as Choice[]).find((x) => x.id === id)
  if (!c) throw new Error('That page is not on this login')
  const { error } = await admin
    .from('social_connections')
    .update({ page_id: c.id, page_name: c.name, page_token: c.token ?? null, ig_id: c.igId ?? null, ig_username: c.igUsername ?? '', picture: c.picture ?? '' })
    .eq('id', conn.id)
  if (error) throw new Error(error.message)
}
