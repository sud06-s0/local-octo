// supabase/functions/gbp-invite/index.ts
// Google invite links (/invite/<id>). POST JSON { action, ... }.
// Agency (signed in):
//   create { label }  -> { id }          list -> { invites }          delete { id } -> { ok }
// Public (the business owner, no login; the invite id is the key):
//   info { id }                -> { status: 'open' | 'pick' | 'done' | 'expired' | 'missing', agency, names? }
//   start { id, returnUrl }    -> { url }  Google sign-in; Google comes back to google-oauth, then to returnUrl
//   locations { id }           -> { locations }  after Google sign-in, when the account has several profiles
//   finish { id, locations: [{ accountName, locationName }] } -> { names, ids }

import { adminClient, getUser, isAgency } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { authUrl, listLocations, oauthConfig } from '../_shared/gbp.ts'
import { canPick, finishInvite, inviteOpen, loadInvite } from '../_shared/invites.ts'

// deno-lint-ignore no-explicit-any
type Any = any
const brandName = () => Deno.env.get('BRAND_NAME')?.trim() || 'Local Octo'

async function freshToken(refreshToken: string) {
  const { clientId, clientSecret } = oauthConfig()
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token' }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error('Google access expired. Click Continue with Google again.')
  return body.access_token as string
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const input = (await req.json().catch(() => ({}))) as Any
  const action = String(input.action ?? '')

  try {
    /* ---------- agency ---------- */
    if (action === 'create' || action === 'list' || action === 'delete') {
      const user = await getUser(req, admin)
      if (!user) return json({ error: 'Sign in required' }, 401)
      if (!(await isAgency(admin, user.id))) return json({ error: 'Agency only' }, 403)

      if (action === 'create') {
        const { data, error } = await admin
          .from('gbp_invites')
          .insert({ created_by: user.id, label: String(input.label ?? '').trim().slice(0, 80) })
          .select('id, label, created_at, expires_at')
          .single()
        if (error) throw new Error(error.message)
        return json(data)
      }
      if (action === 'list') {
        const { data } = await admin
          .from('gbp_invites')
          .select('id, label, created_at, expires_at, google_email, used_at, business_ids')
          .eq('created_by', user.id)
          .order('created_at', { ascending: false })
          .limit(30)
        const ids = [...new Set((data ?? []).flatMap((i) => i.business_ids ?? []))]
        const { data: biz } = ids.length ? await admin.from('businesses').select('id, name').in('id', ids) : { data: [] as Any[] }
        const nameOf = new Map((biz ?? []).map((b: Any) => [b.id, b.name]))
        return json({ invites: (data ?? []).map((i) => ({ ...i, businesses: (i.business_ids ?? []).map((id: string) => nameOf.get(id) ?? '') })) })
      }
      await admin.from('gbp_invites').delete().eq('id', String(input.id ?? '')).eq('created_by', user.id)
      return json({ ok: true })
    }

    /* ---------- public ---------- */
    const inv = await loadInvite(admin, String(input.id ?? ''))
    if (!inv) return json({ status: 'missing', agency: brandName() })

    if (action === 'info') {
      if (inv.used_at) {
        const { data: biz } = inv.business_ids.length ? await admin.from('businesses').select('id, name').in('id', inv.business_ids) : { data: [] as Any[] }
        return json({ status: 'done', agency: brandName(), names: (biz ?? []).map((b: Any) => b.name), ids: (biz ?? []).map((b: Any) => b.id) })
      }
      if (!inviteOpen(inv)) return json({ status: 'expired', agency: brandName() })
      return json({ status: canPick(inv) ? 'pick' : 'open', agency: brandName(), email: canPick(inv) ? inv.google_email : undefined })
    }

    if (!inviteOpen(inv)) return json({ error: inv.used_at ? 'This invite link was already used' : 'This invite link has expired' }, 410)

    if (action === 'start') {
      const returnUrl = String(input.returnUrl ?? '')
      if (!/^https?:\/\//.test(returnUrl)) return json({ error: 'returnUrl is required' }, 400)
      return json({ url: await authUrl({ b: '', u: '', i: inv.id, r: returnUrl, e: Date.now() + 15 * 60_000 }) })
    }

    if (!canPick(inv)) return json({ error: 'Sign in with Google first' }, 400)
    const token = await freshToken(inv.refresh_token!)
    const all = await listLocations(token)

    if (action === 'locations') return json({ email: inv.google_email, locations: all.map(({ accountName, locationName, title, address }) => ({ accountName, locationName, title, address })) })

    if (action === 'finish') {
      const want = ((input.locations ?? []) as Any[]).map((l) => `${l?.accountName}|${l?.locationName}`)
      const picked = all.filter((l) => want.includes(`${l.accountName}|${l.locationName}`))
      if (!picked.length) return json({ error: 'Pick at least one business' }, 400)
      if (picked.length > 25) return json({ error: 'Pick up to 25 businesses at a time' }, 400)
      const { ids, names } = await finishInvite(admin, inv, picked)
      return json({ ok: true, names, ids })
    }
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    console.error('gbp-invite', e)
    return json({ error: e instanceof Error ? e.message : 'Something went wrong' }, 500)
  }
})
