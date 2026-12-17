// supabase/functions/social-oauth/index.ts
// Redirect URI for "Connect Facebook & Instagram" and "Connect LinkedIn" (register the same URI with Meta and LinkedIn:
// SOCIAL_REDIRECT_URI, or {SUPABASE_URL}/functions/v1/social-oauth). The platform travels in the signed state.
// Saves the login and the pages / profiles it can post to. One choice → used straight away; several → the app asks.
// Back to the app with ?social=<platform>&social_status=connected | choose | error.

import { adminClient } from '../_shared/supabase.ts'
import { verifyState } from '../_shared/gbp.ts'
import { exchangeSocialCode, type Choice, type Platform } from '../_shared/social.ts'
import { chooseSocial } from '../social/choose.ts'

function back(returnUrl: string, platform: string, status: string, message = '') {
  let url: URL
  try {
    url = new URL(returnUrl)
  } catch {
    return new Response(message || status, { status: 400 })
  }
  url.searchParams.set('social', platform)
  url.searchParams.set('social_status', status)
  if (message) url.searchParams.set('social_message', message.slice(0, 200))
  return new Response(null, { status: 302, headers: { Location: url.toString() } })
}

Deno.serve(async (req) => {
  const q = new URL(req.url).searchParams
  const state = await verifyState(q.get('state') ?? '')
  if (!state || !['meta', 'linkedin', 'youtube'].includes(String(state.p))) return new Response('This sign-in link has expired. Go back to the app and click Connect again.', { status: 400 })
  const p = state.p as Platform
  const name = p === 'meta' ? 'Facebook' : p === 'youtube' ? 'YouTube' : 'LinkedIn'
  if (q.get('error')) return back(state.r, p, 'error', /denied|cancel/i.test(q.get('error')! + (q.get('error_reason') ?? '')) ? `${name} access was not allowed` : q.get('error_description') || q.get('error')!)
  const code = q.get('code')
  if (!code) return back(state.r, p, 'error', `${name} did not return a code`)

  const admin = adminClient()
  try {
    const got = await exchangeSocialCode(p, code)
    if (!got.choices.length)
      return back(state.r, p, 'error', p === 'meta'
          ? 'No Facebook Page found on this login. Sign in with an account that manages the business Page and tick the Page when Facebook asks.'
          : p === 'youtube'
            ? 'This Google account has no YouTube channel. Sign in again and pick the account (or brand account) that owns the channel.'
            : 'Nothing on this LinkedIn login can be posted to')
    const { error } = await admin.from('social_connections').upsert(
      {
        business_id: state.b,
        platform: p,
        account_name: got.accountName,
        user_token: got.token,
        user_token_expires_at: got.expiresAt,
        refresh_token: got.refreshToken,
        refresh_expires_at: got.refreshExpiresAt,
        choices: got.choices,
        page_id: null,
        page_name: '',
        page_token: null,
        ig_id: null,
        ig_username: '',
        picture: '',
        connected_by: state.u || null,
        connected_at: new Date().toISOString(),
      },
      { onConflict: 'business_id,platform' },
    )
    if (error) throw new Error(error.message)
    if (got.choices.length === 1) {
      await chooseSocial(admin, state.b, p, (got.choices[0] as Choice).id)
      // From an invite link: that link is now used
      if (state.i) await admin.from('social_invites').update({ used_at: new Date().toISOString() }).eq('id', state.i)
      return back(state.r, p, 'connected')
    }
    return back(state.r, p, 'choose')
  } catch (e) {
    return back(state.r, p, 'error', e instanceof Error ? e.message : `${name} sign-in failed`)
  }
})
