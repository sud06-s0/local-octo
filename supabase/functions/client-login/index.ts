// supabase/functions/client-login/index.ts
// Agency only (Account settings → Client logins): create a client's login with a password the agency sets,
// and give it access to one of the agency's businesses. No email is sent; the agency shares the login details.
// Body: { businessId | newBusinessName, name, email, password }. newBusinessName creates the client's own business
// (agency = owner, client = member); the client then connects it with their Google login. An email that already
// has a client account just gets access.
// Logins made here are always client accounts (account_type 'client', business role 'member'): no agency rights.
// Passwords are kept encrypted (client_credentials) so the agency can see them again:
//   { action: 'passwords', businessId } → { passwords: { [userId]: string | null } }  (client logins of that business)
//   { action: 'reset', businessId, userId } → { password }  (new password, old one stops working)
// Settings → Users (all client logins across the agency's businesses, with screen permissions):
//   { action: 'users' } → { users: [{ id, email, full_name, businessIds, permissions, password }] }
//   { action: 'save-user', userId?, email, firstName, lastName, password?, businessIds, allBusinesses?, permissions } → { id, password? }
//     allBusinesses: every business now and every one added later (user_permissions.all_businesses + SQL trigger)
//   { action: 'remove-user', userId } → { ok }   removes access to all of this agency's businesses
//   { action: 'reset-mfa', userId } → { ok, removed }  lost phone: removes the login's Google Authenticator, so it sets
//     it up again at the next password sign-in (Google sign-in never needs it)
// Settings → Delete business:
//   { action: 'delete-business', businessId, name } → { ok, removedLogins }  deletes the business and everything in it
//   (reviews, contacts, posts, videos, photos and their files, audits, Google connection…). Client logins that only had
//   this business are deleted too. To bring it back, add it again and connect Google.

import { adminClient, getUser, isAgency, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { removeFiles } from '../_shared/storage.ts'

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)

  const admin = adminClient()
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in required' }, 401)
  if (!(await isAgency(admin, user.id))) return json({ error: 'Only agency accounts can create client logins' }, 403)

  const body = (await req.json().catch(() => ({}))) as {
    action?: string
    firstName?: string
    lastName?: string
    businessIds?: string[]
    permissions?: Record<string, string>
    allBusinesses?: boolean
    userId?: string
    businessId?: string
    newBusinessName?: string
    name?: string
    email?: string
    password?: string
  }

  // ---- Settings → Delete business ----
  if (body.action === 'delete-business') {
    const id = String(body.businessId ?? '')
    if (!id || !(await isMember(admin, user.id, id))) return json({ error: 'Not allowed' }, 403)
    const { data: b } = await admin.from('businesses').select('name').eq('id', id).maybeSingle()
    if (!b) return json({ error: 'Business not found' }, 404)
    // Typed name must match, so a business is never deleted by a stray click
    if (String(body.name ?? '').trim().toLowerCase() !== String(b.name).trim().toLowerCase()) return json({ error: 'The name does not match' }, 400)

    // Files kept outside the database (Cloudflare R2 / Supabase Storage): best effort
    const [{ data: photos }, { data: videos }, { data: posts }] = await Promise.all([
      admin.from('business_photos').select('path, seo_path').eq('business_id', id),
      admin.from('business_videos').select('video_path').eq('business_id', id),
      admin.from('business_posts').select('image_path').eq('business_id', id),
    ])
    const files = [...(photos ?? []).flatMap((p) => [p.path, p.seo_path]), ...(videos ?? []).map((v) => v.video_path), ...(posts ?? []).map((p) => p.image_path)].filter(Boolean) as string[]
    for (let i = 0; i < files.length; i += 100) {
      try {
        await removeFiles(admin, files.slice(i, i + 100))
      } catch (e) {
        console.error('delete-business files', String(e))
      }
    }

    // Client logins whose only business is this one
    const { data: members } = await admin.from('business_members').select('user_id').eq('business_id', id)
    const memberIds = (members ?? []).map((m) => m.user_id as string).filter((u) => u !== user.id)
    const { data: clients } = memberIds.length
      ? await admin.from('profiles').select('id').in('id', memberIds).eq('account_type', 'client').eq('is_platform_admin', false)
      : { data: [] }
    const orphans: string[] = []
    for (const c of clients ?? []) {
      const { count } = await admin.from('business_members').select('business_id', { count: 'exact', head: true }).eq('user_id', c.id).neq('business_id', id)
      if (!count) orphans.push(c.id as string)
    }

    // The business row; everything that belongs to it is deleted with it (on delete cascade)
    const { error } = await admin.from('businesses').delete().eq('id', id)
    if (error) return json({ error: error.message }, 500)
    for (const u of orphans) {
      const { error: e } = await admin.auth.admin.deleteUser(u)
      if (e) console.error('delete-business login', u, e.message)
    }
    return json({ ok: true, removedLogins: orphans.length })
  }

  // ---- Settings → Users ----
  if (body.action === 'users' || body.action === 'save-user' || body.action === 'remove-user' || body.action === 'reset-mfa') {
    // The agency's businesses = the ones this login sees in the app: its memberships, or every business for platform
    // admins (the database lets them read all, so the business list in Settings shows all of them)
    const [{ data: own }, { data: me }] = await Promise.all([
      admin.from('business_members').select('business_id').eq('user_id', user.id),
      admin.from('profiles').select('is_platform_admin').eq('id', user.id).maybeSingle(),
    ])
    const { data: everyBiz } = me?.is_platform_admin ? await admin.from('businesses').select('id') : { data: null }
    const myBiz = [...new Set([...(own ?? []).map((m) => m.business_id as string), ...(everyBiz ?? []).map((b) => b.id as string)])]

    if (body.action === 'users') {
      const { data: members } = myBiz.length ? await admin.from('business_members').select('business_id, user_id').in('business_id', myBiz) : { data: [] }
      const ids = [...new Set((members ?? []).map((m) => m.user_id as string))].filter((id) => id !== user.id)
      const { data: profiles } = ids.length
        ? await admin.from('profiles').select('id, email, full_name').in('id', ids).eq('account_type', 'client').eq('is_platform_admin', false)
        : { data: [] }
      const clientIds = (profiles ?? []).map((p) => p.id as string)
      const [{ data: perms }, { data: creds }] = clientIds.length
        ? await Promise.all([
            admin.from('user_permissions').select('user_id, permissions, all_businesses').in('user_id', clientIds),
            admin.from('client_credentials').select('user_id, password_enc').in('user_id', clientIds),
          ])
        : [{ data: [] }, { data: [] }]
      const users = await Promise.all(
        (profiles ?? []).map(async (p) => {
          const enc = (creds ?? []).find((c) => c.user_id === p.id)?.password_enc as string | undefined
          return {
            id: p.id,
            email: p.email,
            full_name: p.full_name ?? '',
            businessIds: (members ?? []).filter((m) => m.user_id === p.id).map((m) => m.business_id),
            permissions: (perms ?? []).find((x) => x.user_id === p.id)?.permissions ?? null,
            allBusinesses: !!(perms ?? []).find((x) => x.user_id === p.id)?.all_businesses,
            // 2-step (Google Authenticator) set up
            twoStep: await admin.auth.admin.mfa
              .listFactors({ userId: p.id as string })
              .then(({ data }) => (data?.factors ?? []).some((f) => f.status === 'verified'))
              .catch(() => false),
            password: enc ? await decrypt(enc).catch(() => null) : null,
          }
        }),
      )
      users.sort((a, b) => String(a.full_name || a.email).localeCompare(String(b.full_name || b.email)))
      return json({ users })
    }

    if (body.action === 'remove-user') {
      const target = String(body.userId ?? '')
      if (!target || target === user.id) return json({ error: 'Pick a user' }, 400)
      const { data: prof } = await admin.from('profiles').select('account_type, is_platform_admin').eq('id', target).maybeSingle()
      if (!prof || prof.account_type !== 'client' || prof.is_platform_admin) return json({ error: 'Only client logins can be removed here' }, 403)
      if (myBiz.length) await admin.from('business_members').delete().eq('user_id', target).in('business_id', myBiz)
      return json({ ok: true })
    }

    // Lost phone: remove the login's authenticator (client logins in this agency's businesses)
    if (body.action === 'reset-mfa') {
      const target = String(body.userId ?? '')
      if (!target) return json({ error: 'Pick a user' }, 400)
      const { data: prof } = await admin.from('profiles').select('account_type, is_platform_admin').eq('id', target).maybeSingle()
      if (!prof || prof.account_type !== 'client' || prof.is_platform_admin) return json({ error: 'Only client logins can be reset here' }, 403)
      const { count } = myBiz.length
        ? await admin.from('business_members').select('business_id', { count: 'exact', head: true }).eq('user_id', target).in('business_id', myBiz)
        : { count: 0 }
      if (!count) return json({ error: 'Not allowed' }, 403)
      const { data, error } = await admin.auth.admin.mfa.listFactors({ userId: target })
      if (error) return json({ error: error.message }, 500)
      let removed = 0
      for (const f of data?.factors ?? []) {
        const { error: e } = await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId: target })
        if (e) return json({ error: e.message }, 500)
        removed++
      }
      return json({ ok: true, removed })
    }

    // save-user
    const SCREENS = ['dashboard', 'business', 'contacts', 'messaging', 'automation', 'reviews', 'reports', 'competition', 'audit', 'integrations', 'photos']
    const permissions: Record<string, string> = {}
    for (const k of SCREENS) {
      const v = String(body.permissions?.[k] ?? 'hide')
      permissions[k] = ['edit', 'view', 'hide'].includes(v) ? v : 'hide'
    }
    // All businesses: every business of this agency now (and later ones via the SQL trigger, 20261216000002)
    const all = body.allBusinesses === true
    // All businesses = every business in the app (new ones are added by the SQL trigger, 20261217000003)
    const { data: everyOne } = all ? await admin.from('businesses').select('id') : { data: null }
    const wanted = all ? (everyOne ?? []).map((b) => b.id as string) : [...new Set((body.businessIds ?? []).map(String))].filter((id) => myBiz.includes(id))
    if (!wanted.length) return json({ error: 'Pick at least one business' }, 400)
    const fullName = `${String(body.firstName ?? '').trim()} ${String(body.lastName ?? '').trim()}`.trim().slice(0, 120)
    let target = String(body.userId ?? '')
    let newPassword: string | undefined

    if (target) {
      const { data: prof } = await admin.from('profiles').select('account_type, is_platform_admin').eq('id', target).maybeSingle()
      if (!prof || prof.account_type !== 'client' || prof.is_platform_admin) return json({ error: 'Only client logins can be edited here' }, 403)
      await admin.from('profiles').update({ full_name: fullName }).eq('id', target)
      await admin.auth.admin.updateUserById(target, { user_metadata: { full_name: fullName } })
    } else {
      const email = String(body.email ?? '').trim().toLowerCase()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'Enter a valid email' }, 400)
      const { data: existing } = await admin.from('profiles').select('id, account_type, is_platform_admin').ilike('email', email).maybeSingle()
      if (existing && (existing.account_type !== 'client' || existing.is_platform_admin)) return json({ error: 'This email is an agency account. Use a client email.' }, 400)
      if (existing) target = existing.id as string
      else {
        newPassword = String(body.password ?? '') || makePassword()
        if (newPassword.length < 8) return json({ error: 'Password must be at least 8 characters' }, 400)
        const { data, error } = await admin.auth.admin.createUser({ email, password: newPassword, email_confirm: true, user_metadata: { full_name: fullName } })
        if (error || !data.user) return json({ error: error?.message ?? 'Could not create the login' }, 400)
        target = data.user.id
        await savePassword(admin, target, newPassword, user.id)
        await admin.from('profiles').upsert({ id: target, email, full_name: fullName, account_type: 'client' }, { onConflict: 'id' })
      }
    }

    // Access: exactly the picked businesses among this agency's
    const { data: current } = all
      ? await admin.from('business_members').select('business_id').eq('user_id', target)
      : await admin.from('business_members').select('business_id').eq('user_id', target).in('business_id', myBiz)
    const have = (current ?? []).map((m) => m.business_id as string)
    const add = wanted.filter((id) => !have.includes(id))
    const drop = have.filter((id) => !wanted.includes(id))
    if (add.length) await admin.from('business_members').upsert(add.map((business_id) => ({ business_id, user_id: target, role: 'member' })), { onConflict: 'business_id,user_id', ignoreDuplicates: true })
    if (drop.length) await admin.from('business_members').delete().eq('user_id', target).in('business_id', drop)

    const { error: permError } = await admin.from('user_permissions').upsert({ user_id: target, permissions, all_businesses: all, updated_by: user.id, updated_at: new Date().toISOString() })
    if (permError)
      return json({ error: permError.message.includes('all_businesses') ? 'Run 20261216000002_all_businesses.sql in Supabase first' : permError.message.includes('user_permissions') ? 'Run the SQL for user permissions first' : permError.message }, 500)
    return json({ ok: true, id: target, password: newPassword })
  }

  // ---- show saved passwords / reset a password (client logins of one of the agency's businesses) ----
  if (body.action === 'passwords' || body.action === 'reset') {
    const bid = String(body.businessId ?? '')
    if (!bid || !(await isMember(admin, user.id, bid))) return json({ error: 'Pick one of your businesses' }, 403)
    const { data: members } = await admin.from('business_members').select('user_id').eq('business_id', bid)
    const ids = (members ?? []).map((m) => m.user_id as string)
    const { data: clients } = ids.length
      ? await admin.from('profiles').select('id').in('id', ids).eq('account_type', 'client').eq('is_platform_admin', false)
      : { data: [] }
    const clientIds = new Set((clients ?? []).map((c) => c.id as string))

    if (body.action === 'passwords') {
      const { data: rows } = clientIds.size ? await admin.from('client_credentials').select('user_id, password_enc').in('user_id', [...clientIds]) : { data: [] }
      const byId = new Map((rows ?? []).map((r) => [r.user_id as string, r.password_enc as string]))
      const passwords: Record<string, string | null> = {}
      for (const id of clientIds) {
        const enc = byId.get(id)
        passwords[id] = enc ? await decrypt(enc).catch(() => null) : null
      }
      return json({ passwords })
    }

    const target = String(body.userId ?? '')
    if (!clientIds.has(target)) return json({ error: 'This login is not a client of this business' }, 403)
    const fresh = makePassword()
    const { error } = await admin.auth.admin.updateUserById(target, { password: fresh })
    if (error) return json({ error: error.message }, 400)
    const saveErr = await savePassword(admin, target, fresh, user.id)
    if (saveErr) return json({ ok: true, password: fresh, warning: `Password changed, but not saved for later: ${saveErr}` })
    return json({ ok: true, password: fresh })
  }

  let businessId = String(body.businessId ?? '')
  const newBusinessName = String(body.newBusinessName ?? '').trim().slice(0, 120)
  const name = String(body.name ?? '').trim().slice(0, 120)
  const email = String(body.email ?? '').trim().toLowerCase()
  const password = String(body.password ?? '')
  if (!newBusinessName && (!businessId || !(await isMember(admin, user.id, businessId)))) return json({ error: 'Pick one of your businesses' }, 403)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'Enter a valid email' }, 400)

  // Existing account? Just give it access — but only if it is a client account (never an agency / admin one)
  const { data: existing } = await admin.from('profiles').select('id, account_type, is_platform_admin').ilike('email', email).maybeSingle()
  if (existing && (existing.account_type !== 'client' || existing.is_platform_admin)) {
    return json({ error: 'This email is an agency account. Client logins must use a client email.' }, 400)
  }
  let userId = existing?.id as string | undefined
  let created = false

  if (!userId) {
    if (password.length < 8) return json({ error: 'Password must be at least 8 characters' }, 400)
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true, // can sign in straight away, no confirmation email
      user_metadata: { full_name: name },
    })
    if (error || !data.user) return json({ error: error?.message ?? 'Could not create the login' }, 400)
    userId = data.user.id
    created = true
    await savePassword(admin, userId, password, user.id)
    // The profile row comes from the auth trigger; make sure it is a client account with the name filled in
    await admin.from('profiles').upsert({ id: userId, email, full_name: name, account_type: 'client' }, { onConflict: 'id' })
  }

  // New business for this client: same as "Add business" (agency is the owner), named by the agency
  if (newBusinessName) {
    const { data: biz, error: bizError } = await admin
      .from('businesses')
      .insert({ name: newBusinessName, created_by: user.id })
      .select('id, messaging')
      .single()
    if (bizError || !biz) return json({ error: `Login ${created ? 'created' : 'found'}, but the business could not be created` }, 500)
    businessId = biz.id as string
    // keep the default messaging settings, only fill in the business name (as create_business does)
    await admin.from('businesses').update({ messaging: { ...(biz.messaging ?? {}), businessName: newBusinessName } }).eq('id', businessId)
    await admin.from('business_members').insert({ business_id: businessId, user_id: user.id, role: 'owner' })
  }

  const { error: memberError } = await admin
    .from('business_members')
    .upsert({ business_id: businessId, user_id: userId, role: 'member' }, { onConflict: 'business_id,user_id', ignoreDuplicates: true })
  if (memberError) return json({ error: 'Login created, but could not give access to the business' }, 500)

  return json({ ok: true, created, businessId })
})

// ---------- password storage (AES-GCM; key derived from the service role key, which only Edge Functions have) ----------

/** 12 characters, no look-alikes, easy to read out. */
function makePassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  return [...crypto.getRandomValues(new Uint8Array(12))].map((b) => chars[b % chars.length]).join('')
}

let keyPromise: Promise<CryptoKey> | null = null
function key(): Promise<CryptoKey> {
  keyPromise ??= (async () => {
    const secret = Deno.env.get('CLIENT_PASSWORD_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
    const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`client-login:${secret}`))
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
  })()
  return keyPromise
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

async function encrypt(text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), new TextEncoder().encode(text)))
  return `${b64(iv)}.${b64(ct)}`
}

async function decrypt(enc: string): Promise<string> {
  const [iv, ct] = enc.split('.')
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await key(), unb64(ct))
  return new TextDecoder().decode(pt)
}

/** Saves the encrypted password; returns an error message when it couldn't be saved (e.g. table missing). */
async function savePassword(admin: ReturnType<typeof adminClient>, userId: string, password: string, by: string): Promise<string | null> {
  const { error } = await admin
    .from('client_credentials')
    .upsert({ user_id: userId, password_enc: await encrypt(password), updated_by: by, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
  return error ? error.message : null
}
