// supabase/functions/social/index.ts
// Social accounts and posting. POST:
//   { action: 'status', businessId }                       → { meta, linkedin } (no tokens)
//   { action: 'connect', businessId, platform, returnUrl } → { url } sign-in link (Facebook / LinkedIn)
//   { action: 'choices', businessId, platform }            → pages / profiles this login can post to
//   { action: 'choose', businessId, platform, id }
//   { action: 'disconnect', businessId, platform }
//   { action: 'publish', postId }                          → send (or retry) a social post now
//   { action: 'cron' } with x-cron-secret                  → due scheduled posts (also run by the posts cron)
// Secrets: see _shared/social.ts, plus CRON_SECRET.

import { adminClient, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight, safeEqual } from '../_shared/http.ts'
import { signState } from '../_shared/gbp.ts'
import { publishDueSocial, publishSocial, socialAuthUrl, type Choice, type Platform } from '../_shared/social.ts'
import { chooseSocial } from './choose.ts'

// deno-lint-ignore no-explicit-any
type Any = any

const PLATFORMS: Platform[] = ['meta', 'linkedin']

function view(c: Any | undefined) {
  if (!c) return { connected: false }
  return {
    connected: true,
    accountName: c.account_name,
    needsChoice: !c.page_id,
    pageId: c.page_id,
    pageName: c.page_name,
    igUsername: c.ig_username || '',
    picture: c.picture || '',
    expiresAt: c.refresh_token ? null : c.user_token_expires_at, // only matters when it can't be refreshed
    connectedAt: c.connected_at,
  }
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const input = (await req.json().catch(() => ({}))) as { action?: string; businessId?: string; platform?: string; returnUrl?: string; id?: string; postId?: string }

  if (input.action === 'cron') {
    const given = req.headers.get('x-cron-secret') ?? new URL(req.url).searchParams.get('secret') ?? ''
    const secret = Deno.env.get('CRON_SECRET') ?? ''
    if (!secret || !safeEqual(given, secret)) return json({ error: 'Not allowed' }, 401)
    return json(await publishDueSocial(admin))
  }

  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in required' }, 401)

  try {
    if (input.action === 'publish') {
      const { data: p } = await admin.from('social_posts').select('business_id').eq('id', input.postId ?? '').maybeSingle()
      if (!p) return json({ error: 'Post not found' }, 404)
      if (!(await isMember(admin, user.id, p.business_id))) return json({ error: 'Not allowed' }, 403)
      const r = await publishSocial(admin, input.postId!)
      return r.error ? json({ error: r.error }, 400) : json(r)
    }

    const businessId = input.businessId ?? ''
    if (!businessId) return json({ error: 'businessId is required' }, 400)
    if (!(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)

    if (input.action === 'status') {
      const { data } = await admin.from('social_connections').select('*').eq('business_id', businessId)
      const by = new Map(((data ?? []) as Any[]).map((c) => [c.platform, c]))
      return json({ meta: view(by.get('meta')), linkedin: view(by.get('linkedin')) })
    }

    const p = input.platform as Platform
    if (!PLATFORMS.includes(p)) return json({ error: 'platform must be meta or linkedin' }, 400)

    if (input.action === 'connect') {
      if (!input.returnUrl) return json({ error: 'returnUrl is required' }, 400)
      const state = await signState({ b: businessId, u: user.id, r: input.returnUrl, e: Date.now() + 15 * 60_000, p })
      return json({ url: socialAuthUrl(p, state) })
    }
    if (input.action === 'choices') {
      const { data: c } = await admin.from('social_connections').select('choices, page_id').eq('business_id', businessId).eq('platform', p).maybeSingle()
      if (!c) return json({ error: 'Not connected' }, 400)
      return json({
        current: c.page_id,
        choices: ((c.choices ?? []) as Choice[]).map((x) => ({ id: x.id, name: x.name, picture: x.picture ?? '', igUsername: x.igUsername ?? '', kind: x.kind ?? 'page' })),
      })
    }
    if (input.action === 'choose') {
      await chooseSocial(admin, businessId, p, input.id ?? '')
      return json({ ok: true })
    }
    if (input.action === 'disconnect') {
      await admin.from('social_connections').delete().eq('business_id', businessId).eq('platform', p)
      return json({ ok: true })
    }
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    console.error(e)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})
