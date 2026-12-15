// supabase/functions/_shared/social.ts
// Facebook Pages + Instagram (through Meta / Facebook Login) and LinkedIn (personal profile or company page):
// sign-in links, token exchange, the pages / profiles a login can post to, and posting.
// Secrets: META_APP_ID, META_APP_SECRET, LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET,
//          LINKEDIN_SCOPES (optional; default "openid profile w_member_social" = personal profile only;
//          once LinkedIn approves Community Management API use "w_member_social w_organization_social r_organization_admin"),
//          SOCIAL_REDIRECT_URI (optional; https://review.localocto.com/social/callback, which Vercel forwards to
//          social-oauth; default {SUPABASE_URL}/functions/v1/social-oauth). Register the same URI with Meta and LinkedIn.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { functionsUrl } from './supabase.ts'

// deno-lint-ignore no-explicit-any
type Any = any

export type Platform = 'meta' | 'linkedin'
export type Channel = 'facebook' | 'instagram' | 'linkedin'
export const CHANNELS: Channel[] = ['facebook', 'instagram', 'linkedin']
export const platformOf = (c: Channel): Platform => (c === 'linkedin' ? 'linkedin' : 'meta')

const GRAPH_VERSION = 'v25.0' // available until July 2028
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`
const LI_VERSION = '202609' // LinkedIn-Version header (YYYYMM); supported about a year
const META_SCOPES = 'pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,business_management'

export const socialRedirectUri = () => Deno.env.get('SOCIAL_REDIRECT_URI')?.trim() || `${functionsUrl()}/social-oauth`

function cfg(p: Platform) {
  const id = Deno.env.get(p === 'meta' ? 'META_APP_ID' : 'LINKEDIN_CLIENT_ID') ?? ''
  const secret = Deno.env.get(p === 'meta' ? 'META_APP_SECRET' : 'LINKEDIN_CLIENT_SECRET') ?? ''
  if (!id || !secret) throw new Error(p === 'meta' ? 'META_APP_ID / META_APP_SECRET are not set in Supabase secrets' : 'LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET are not set in Supabase secrets')
  return { id, secret }
}
const liScopes = () => Deno.env.get('LINKEDIN_SCOPES')?.trim() || 'openid profile w_member_social'

export function socialAuthUrl(p: Platform, state: string): string {
  const { id } = cfg(p)
  if (p === 'meta') {
    const q = new URLSearchParams({ client_id: id, redirect_uri: socialRedirectUri(), state, scope: META_SCOPES, response_type: 'code' })
    return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${q}`
  }
  const q = new URLSearchParams({ response_type: 'code', client_id: id, redirect_uri: socialRedirectUri(), state, scope: liScopes() })
  return `https://www.linkedin.com/oauth/v2/authorization?${q}`
}

/* ---------------- helpers ---------------- */

async function graph(path: string, init: RequestInit = {}): Promise<Any> {
  const res = await fetch(path.startsWith('http') ? path : `${GRAPH}${path}`, init)
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body?.error) throw new Error(`Facebook: ${body?.error?.error_user_msg || body?.error?.message || `error ${res.status}`}`)
  return body
}
const form = (o: Record<string, string>) => ({ method: 'POST', body: new URLSearchParams(o) })

function liHeaders(token: string, json = true): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    'LinkedIn-Version': LI_VERSION,
    'X-Restli-Protocol-Version': '2.0.0',
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  }
}
async function li(path: string, token: string, init: RequestInit = {}): Promise<{ body: Any; res: Response }> {
  const res = await fetch(path.startsWith('http') ? path : `https://api.linkedin.com${path}`, { ...init, headers: { ...liHeaders(token), ...(init.headers ?? {}) } })
  const text = await res.text()
  let body: Any = {}
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    body = { message: text.slice(0, 200) }
  }
  if (!res.ok) throw new Error(`LinkedIn: ${body?.message || `error ${res.status}`}`)
  return { body, res }
}

/** A page / profile a login can post to. Tokens stay on the server. */
export interface Choice {
  id: string // Facebook Page id, or LinkedIn author URN
  name: string
  picture?: string
  token?: string // Facebook Page token
  igId?: string
  igUsername?: string
  kind?: 'page' | 'profile'
}

/* ---------------- sign-in ---------------- */

export async function exchangeSocialCode(p: Platform, code: string) {
  const { id, secret } = cfg(p)
  if (p === 'meta') {
    const short = await graph(`/oauth/access_token?${new URLSearchParams({ client_id: id, client_secret: secret, redirect_uri: socialRedirectUri(), code })}`)
    const long = await graph(`/oauth/access_token?${new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: id, client_secret: secret, fb_exchange_token: short.access_token })}`)
    const token = String(long.access_token)
    const me = await graph(`/me?fields=name&access_token=${encodeURIComponent(token)}`).catch(() => ({}))
    const pages = await graph(`/me/accounts?fields=id,name,access_token,picture{url},instagram_business_account{id,username}&limit=100&access_token=${encodeURIComponent(token)}`)
    const choices: Choice[] = ((pages.data ?? []) as Any[]).map((pg) => ({
      id: String(pg.id),
      name: String(pg.name ?? ''),
      picture: pg.picture?.data?.url ?? '',
      token: String(pg.access_token ?? ''),
      igId: pg.instagram_business_account?.id ?? undefined,
      igUsername: pg.instagram_business_account?.username ?? undefined,
      kind: 'page',
    }))
    return {
      accountName: String(me.name ?? ''),
      token,
      expiresAt: long.expires_in ? new Date(Date.now() + Number(long.expires_in) * 1000).toISOString() : null,
      refreshToken: null as string | null,
      refreshExpiresAt: null as string | null,
      choices,
    }
  }

  const res = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: id, client_secret: secret, redirect_uri: socialRedirectUri() }),
  })
  const t = await res.json().catch(() => ({}))
  if (!res.ok || !t.access_token) throw new Error(`LinkedIn: ${t.error_description || t.error || `sign-in failed (${res.status})`}`)
  const token = String(t.access_token)
  return {
    token,
    expiresAt: t.expires_in ? new Date(Date.now() + Number(t.expires_in) * 1000).toISOString() : null,
    refreshToken: t.refresh_token ? String(t.refresh_token) : null,
    refreshExpiresAt: t.refresh_token_expires_in ? new Date(Date.now() + Number(t.refresh_token_expires_in) * 1000).toISOString() : null,
    ...(await linkedinChoices(token)),
  }
}

/** The member's own profile (needs openid profile) plus company pages they admin (needs r_organization_admin). */
async function linkedinChoices(token: string): Promise<{ accountName: string; choices: Choice[] }> {
  const choices: Choice[] = []
  let accountName = ''
  try {
    const res = await fetch('https://api.linkedin.com/v2/userinfo', { headers: { Authorization: `Bearer ${token}` } })
    if (res.ok) {
      const me = await res.json()
      accountName = String(me.name ?? '')
      if (me.sub) choices.push({ id: `urn:li:person:${me.sub}`, name: accountName || 'My profile', picture: me.picture ?? '', kind: 'profile' })
    }
  } catch {
    /* no openid scope */
  }
  if (/r_organization_admin/.test(liScopes())) {
    try {
      const { body } = await li('/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=50', token)
      for (const el of ((body.elements ?? []) as Any[]).slice(0, 20)) {
        const urn = String(el.organization ?? el.organizationTarget ?? '')
        const orgId = urn.split(':').pop()
        if (!orgId) continue
        const org = await li(`/rest/organizations/${orgId}`, token).then((r) => r.body).catch(() => null)
        choices.push({ id: `urn:li:organization:${orgId}`, name: String(org?.localizedName ?? `Company page ${orgId}`), kind: 'page' })
      }
    } catch (e) {
      console.error('linkedin orgs', String(e))
    }
  }
  return { accountName, choices }
}

/** LinkedIn tokens last about 60 days; refreshed when LinkedIn gave a refresh token. */
async function linkedinToken(admin: SupabaseClient, conn: Any): Promise<string> {
  const exp = conn.user_token_expires_at ? new Date(conn.user_token_expires_at).getTime() : Infinity
  if (exp - Date.now() > 24 * 3600_000) return conn.user_token
  if (!conn.refresh_token) {
    if (exp > Date.now()) return conn.user_token
    throw new Error('LinkedIn sign-in has expired. Connect LinkedIn again in Automate Posting → Social media.')
  }
  const { id, secret } = cfg('linkedin')
  const res = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: conn.refresh_token, client_id: id, client_secret: secret }),
  })
  const t = await res.json().catch(() => ({}))
  if (!res.ok || !t.access_token) throw new Error('LinkedIn sign-in has expired. Connect LinkedIn again in Automate Posting → Social media.')
  const patch: Any = { user_token: t.access_token, user_token_expires_at: t.expires_in ? new Date(Date.now() + t.expires_in * 1000).toISOString() : null }
  if (t.refresh_token) patch.refresh_token = t.refresh_token
  await admin.from('social_connections').update(patch).eq('id', conn.id)
  return String(t.access_token)
}

/* ---------------- posting ---------------- */

export interface Result {
  ok: boolean
  url?: string
  error?: string
  at: string
}

const withLink = (text: string, link: string) => (link && !text.includes(link) ? `${text.trim()}\n\n${link}` : text.trim())

async function postFacebook(conn: Any, text: string, link: string, image: string): Promise<string> {
  const token = conn.page_token
  if (image) {
    const r = await graph(`/${conn.page_id}/photos`, form({ url: image, message: withLink(text, link), access_token: token }))
    return `https://www.facebook.com/${r.post_id || r.id}`
  }
  const r = await graph(`/${conn.page_id}/feed`, form({ message: text.trim(), ...(link ? { link } : {}), access_token: token }))
  return `https://www.facebook.com/${r.id}`
}

async function postInstagram(conn: Any, text: string, image: string): Promise<string> {
  if (!conn.ig_id) throw new Error('No Instagram professional account is linked to this Facebook Page')
  if (!image) throw new Error('Instagram posts need a photo')
  const token = conn.page_token
  const c = await graph(`/${conn.ig_id}/media`, form({ image_url: image, caption: text.trim().slice(0, 2200), access_token: token }))
  // Wait for Instagram to fetch the photo
  for (let i = 0; i < 10; i++) {
    const s = await graph(`/${c.id}?fields=status_code&access_token=${encodeURIComponent(token)}`).catch(() => ({}))
    if (s.status_code === 'FINISHED') break
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error('Instagram could not use this photo (it needs a JPEG between 4:5 and 1.91:1)')
    await new Promise((r) => setTimeout(r, 2000))
  }
  const pub = await graph(`/${conn.ig_id}/media_publish`, form({ creation_id: c.id, access_token: token }))
  const m = await graph(`/${pub.id}?fields=permalink&access_token=${encodeURIComponent(token)}`).catch(() => ({}))
  return String(m.permalink || `https://www.instagram.com/${conn.ig_username}/`)
}

/** LinkedIn "little text": reserved characters need a backslash; #words become hashtags. */
function littleText(s: string): string {
  return s
    .split(/(#[\p{L}\p{N}_]+)/u)
    .map((part) =>
      /^#[\p{L}\p{N}_]+$/u.test(part) ? `{hashtag|\\#|${part.slice(1)}}` : part.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => `\\${c}`),
    )
    .join('')
}

async function postLinkedin(admin: SupabaseClient, conn: Any, text: string, link: string, image: string): Promise<string> {
  const token = await linkedinToken(admin, conn)
  const author = conn.page_id
  const body: Any = {
    author,
    commentary: littleText(withLink(text, link)).slice(0, 2900),
    visibility: 'PUBLIC',
    distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: 'PUBLISHED',
    isReshareDisabledByAuthor: false,
  }
  if (image) {
    const init = await li('/rest/images?action=initializeUpload', token, { method: 'POST', body: JSON.stringify({ initializeUploadRequest: { owner: author } }) })
    const { uploadUrl, image: imageUrn } = init.body.value ?? {}
    const img = await fetch(image)
    if (!img.ok) throw new Error('Could not read the photo')
    const up = await fetch(uploadUrl, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: await img.arrayBuffer() })
    if (!up.ok) throw new Error(`LinkedIn: photo upload failed (${up.status})`)
    body.content = { media: { id: imageUrn, altText: text.slice(0, 120) } }
  }
  const { res } = await li('/rest/posts', token, { method: 'POST', body: JSON.stringify(body) })
  const urn = res.headers.get('x-restli-id') ?? ''
  return urn ? `https://www.linkedin.com/feed/update/${urn}/` : 'https://www.linkedin.com/feed/'
}

/**
 * Sends a social post to its channels. Channels that already went out are skipped, so this is also the retry.
 * Status: published (all), partial (some), failed (none).
 */
export async function publishSocial(admin: SupabaseClient, postId: string): Promise<{ ok: boolean; status: string; results: Record<string, Result>; error?: string }> {
  const { data: post } = await admin
    .from('social_posts')
    .update({ status: 'publishing', updated_at: new Date().toISOString() })
    .eq('id', postId)
    .in('status', ['draft', 'scheduled', 'failed', 'partial'])
    .select('*')
    .maybeSingle()
  if (!post) return { ok: false, status: '', results: {}, error: 'This post is already published or being published' }

  const { data: conns } = await admin.from('social_connections').select('*').eq('business_id', post.business_id)
  const byPlatform = new Map(((conns ?? []) as Any[]).map((c) => [c.platform, c]))
  const results: Record<string, Result> = { ...(post.results ?? {}) }
  for (const ch of (post.channels ?? []) as Channel[]) {
    if (results[ch]?.ok) continue
    const at = new Date().toISOString()
    const conn = byPlatform.get(platformOf(ch))
    try {
      if (!conn?.page_id) throw new Error(`${ch === 'linkedin' ? 'LinkedIn' : 'Facebook'} is not connected. Connect it in Automate Posting → Social media.`)
      const url =
        ch === 'facebook'
          ? await postFacebook(conn, post.text, post.link, post.image_url)
          : ch === 'instagram'
            ? await postInstagram(conn, post.text, post.image_url)
            : await postLinkedin(admin, conn, post.text, post.link, post.image_url)
      results[ch] = { ok: true, url, at }
    } catch (e) {
      results[ch] = { ok: false, error: (e instanceof Error ? e.message : String(e)).slice(0, 300), at }
    }
  }
  const chans = (post.channels ?? []) as string[]
  const good = chans.filter((c) => results[c]?.ok).length
  const status = good === chans.length && chans.length ? 'published' : good ? 'partial' : 'failed'
  await admin
    .from('social_posts')
    .update({ status, results, published_at: good ? (post.published_at ?? new Date().toISOString()) : post.published_at, updated_at: new Date().toISOString() })
    .eq('id', postId)
  return { ok: good > 0, status, results }
}

/** After a Google post goes out: copy it to the social accounts switched on in post settings. */
export async function copyGooglePost(admin: SupabaseClient, gp: Any): Promise<void> {
  const { data: b } = await admin.from('businesses').select('post_settings').eq('id', gp.business_id).maybeSingle()
  const to = ((b?.post_settings as Any)?.publishTo ?? {}) as Record<string, boolean>
  const channels = CHANNELS.filter((c) => to[c])
  if (!channels.length) return
  const { data: row, error } = await admin
    .from('social_posts')
    .insert({
      business_id: gp.business_id,
      text: gp.summary ?? '',
      link: gp.cta_type === 'CALL' ? '' : (gp.cta_url ?? ''),
      image_url: gp.image_url ?? '',
      channels,
      status: 'scheduled',
      scheduled_for: new Date().toISOString(),
      source_post_id: gp.id,
      created_by: gp.created_by ?? null,
    })
    .select('id')
    .single()
  if (error || !row) return console.error('social copy', error?.message)
  await publishSocial(admin, row.id)
}

/** Cron: scheduled social posts that are due (10 per run), and posts stuck in publishing go back. */
export async function publishDueSocial(admin: SupabaseClient) {
  await admin.from('social_posts').update({ status: 'scheduled' }).eq('status', 'publishing').lt('updated_at', new Date(Date.now() - 15 * 60_000).toISOString())
  const { data: due } = await admin.from('social_posts').select('id').eq('status', 'scheduled').lte('scheduled_for', new Date().toISOString()).order('scheduled_for').limit(10)
  let ok = 0
  for (const p of due ?? []) if ((await publishSocial(admin, p.id)).ok) ok++
  return { due: (due ?? []).length, ok }
}
