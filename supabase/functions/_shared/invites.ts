// supabase/functions/_shared/invites.ts
// Google invite links: turn the Google profiles a business owner picked into businesses in the agency's account.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { linkLocation, syncReviews, type GbpLocation } from './gbp.ts'

/** How long after signing in with Google the owner has to pick their profiles. */
export const PICK_WINDOW_MS = 60 * 60_000

export interface Invite {
  id: string
  created_by: string
  label: string
  expires_at: string
  google_email: string | null
  google_connected_at: string | null
  refresh_token: string | null
  used_at: string | null
  business_ids: string[]
}

export async function loadInvite(admin: SupabaseClient, id: string): Promise<Invite | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const { data } = await admin.from('gbp_invites').select('*').eq('id', id).maybeSingle()
  return (data as Invite | null) ?? null
}

export const inviteOpen = (inv: Invite) => !inv.used_at && new Date(inv.expires_at).getTime() > Date.now()
export const canPick = (inv: Invite) =>
  inviteOpen(inv) && !!inv.refresh_token && !!inv.google_connected_at && Date.now() - new Date(inv.google_connected_at).getTime() < PICK_WINDOW_MS

/**
 * Adds each picked location as a business owned by the invite's creator (or reconnects one they already have),
 * links Google, marks the invite used and starts pulling reviews.
 */
export async function finishInvite(admin: SupabaseClient, inv: Invite, picked: GbpLocation[]) {
  const ids: string[] = []
  const names: string[] = []
  // The agency's existing businesses with these Google locations: reconnect instead of duplicating
  const { data: mine } = await admin.from('business_members').select('business_id').eq('user_id', inv.created_by)
  const mineIds = (mine ?? []).map((m) => m.business_id as string)
  const { data: existing } = mineIds.length
    ? await admin.from('google_connections').select('business_id, location_name').in('business_id', mineIds)
    : { data: [] as { business_id: string; location_name: string | null }[] }

  for (const l of picked) {
    let businessId = (existing ?? []).find((c) => c.location_name === l.locationName)?.business_id as string | undefined
    if (!businessId) {
      const { data: b, error } = await admin
        .from('businesses')
        .insert({ name: l.title || 'New business', address: l.address || '', created_by: inv.created_by })
        .select('id, messaging')
        .single()
      if (error || !b) throw new Error(error?.message ?? 'Could not add the business')
      businessId = b.id as string
      await admin
        .from('businesses')
        .update({ messaging: { ...((b.messaging as Record<string, unknown>) ?? {}), businessName: l.title } })
        .eq('id', businessId)
      await admin.from('business_members').insert({ business_id: businessId, user_id: inv.created_by, role: 'owner' })
    }
    await admin.from('google_connections').upsert({
      business_id: businessId,
      google_email: inv.google_email,
      refresh_token: inv.refresh_token,
      account_name: null,
      location_name: null,
      location_title: '',
      connected_by: inv.created_by,
      connected_at: new Date().toISOString(),
      last_sync_at: null,
    })
    await linkLocation(admin, businessId, l)
    ids.push(businessId)
    names.push(l.title)
  }

  // The token now lives on each business's Google connection; the invite keeps only the record
  await admin.from('gbp_invites').update({ used_at: new Date().toISOString(), business_ids: ids, refresh_token: null }).eq('id', inv.id)

  // Pull reviews in the background so the businesses are ready when the agency opens them
  const work = Promise.all(ids.map((id) => syncReviews(admin, id).catch((e) => console.error('invite sync', id, String(e)))))
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime
  if (rt?.waitUntil) rt.waitUntil(work)
  return { ids, names }
}
