// supabase/functions/_shared/social.ts
// Facebook Pages + Instagram (through Meta / Facebook Login), LinkedIn (personal profile or company page) and
// YouTube (the business's channel; a video is uploaded only when the user confirms that one upload — never automatic): sign-in links, token exchange, the pages /
// profiles / channels a login can post to, and posting.
// YouTube uses the Google OAuth client (GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET, YouTube Data API v3
// enabled in the same Google Cloud project) with the same SOCIAL_REDIRECT_URI registered there.
// Secrets: META_APP_ID, META_APP_SECRET, LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET,
//          LINKEDIN_SCOPES (optional; the default below = what LinkedIn's Community Management API gives: company pages
//          and the person's own profile. That app has no openid; an app with only "Share on LinkedIn" needs
//          "openid profile w_member_social" here),
//          SOCIAL_REDIRECT_URI (optional; https://review.localocto.com/social/callback, which Vercel forwards to
//          social-oauth; default {SUPABASE_URL}/functions/v1/social-oauth). Register the same URI with Meta and LinkedIn.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { functionsUrl } from './supabase.ts'

// deno-lint-ignore no-explicit-any
type Any = any

export type Platform = 'meta' | 'linkedin' | 'youtube'
export type Channel = 'facebook' | 'instagram' | 'linkedin'
export const CHANNELS: Channel[] = ['facebook', 'instagram', 'linkedin']
export const platformOf = (c: Channel): Platform => (c === 'linkedin' ? 'linkedin' : 'meta')

const GRAPH_VERSION = 'v25.0' // available until July 2028
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`
const LI_VERSION = '202609' // LinkedIn-Version header (YYYYMM); supported about a year
const META_SCOPES = 'pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,business_management'

export const socialRedirectUri = () => Deno.env.get('SOCIAL_REDIRECT_URI')?.trim() || `${functionsUrl()}/social-oauth`

const ENV: Record<Platform, [string, string]> = {
  meta: ['META_APP_ID', 'META_APP_SECRET'],
  linkedin: ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
  youtube: ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET'],
}
function cfg(p: Platform) {
  const [a, b] = ENV[p]
  const id = Deno.env.get(a) ?? ''
  const secret = Deno.env.get(b) ?? ''
  if (!id || !secret) throw new Error(`${a} / ${b} are not set in Supabase secrets`)
  return { id, secret }
}
const YT_SCOPES = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly'
const liScopes = () => Deno.env.get('LINKEDIN_SCOPES')?.trim() || 'r_basicprofile w_member_social w_organization_social rw_organization_admin'

export function socialAuthUrl(p: Platform, state: string): string {
  const { id } = cfg(p)
  if (p === 'meta') {
    const q = new URLSearchParams({ client_id: id, redirect_uri: socialRedirectUri(), state, scope: META_SCOPES, response_type: 'code' })
    return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${q}`
  }
  if (p === 'youtube') {
    const q = new URLSearchParams({ client_id: id, redirect_uri: socialRedirectUri(), state, scope: YT_SCOPES, response_type: 'code', access_type: 'offline', prompt: 'consent select_account' })
    return `https://accounts.google.com/o/oauth2/v2/auth?${q}`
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

  if (p === 'youtube') {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: id, client_secret: secret, redirect_uri: socialRedirectUri() }),
    })
    const t = await r.json().catch(() => ({}))
    if (!r.ok || !t.access_token) throw new Error(`Google: ${t.error_description || t.error || `sign-in failed (${r.status})`}`)
    const token = String(t.access_token)
    const ch = await yt('/channels?part=snippet&mine=true', token)
    const choices: Choice[] = ((ch.items ?? []) as Any[]).map((c) => ({
      id: String(c.id),
      name: String(c.snippet?.title ?? 'YouTube channel'),
      picture: c.snippet?.thumbnails?.default?.url ?? '',
      kind: 'page',
    }))
    return {
      accountName: choices[0]?.name ?? '',
      token,
      expiresAt: t.expires_in ? new Date(Date.now() + Number(t.expires_in) * 1000).toISOString() : null,
      refreshToken: t.refresh_token ? String(t.refresh_token) : null,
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

/** The member's own profile (openid profile, or r_basicprofile) plus company pages they admin (rw_ or r_organization_admin). */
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
  if (!choices.length && /r_basicprofile/.test(liScopes())) {
    try {
      const res = await fetch('https://api.linkedin.com/v2/me', { headers: { Authorization: `Bearer ${token}` } })
      const me = (await res.json().catch(() => ({}))) as Any
      if (!res.ok) throw new Error(`${res.status} ${me.message ?? ''}`)
      accountName = [me.localizedFirstName, me.localizedLastName].filter(Boolean).join(' ')
      if (me.id) choices.push({ id: `urn:li:person:${me.id}`, name: accountName || 'My profile', picture: '', kind: 'profile' })
    } catch (e) {
      console.error('linkedin profile', String(e))
    }
  }
  if (/\brw?_organization_admin\b/.test(liScopes())) {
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

/* ---------------- YouTube ---------------- */

async function yt(path: string, token: string, init: RequestInit = {}): Promise<Any> {
  const res = await fetch(`https://www.googleapis.com/youtube/v3${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`YouTube: ${body?.error?.message || `error ${res.status}`}`)
  return body
}

/** Google access tokens last an hour; refreshed with the refresh token. */
async function youtubeToken(admin: SupabaseClient, conn: Any): Promise<string> {
  const exp = conn.user_token_expires_at ? new Date(conn.user_token_expires_at).getTime() : 0
  if (exp - Date.now() > 5 * 60_000) return conn.user_token
  if (!conn.refresh_token) throw new Error('YouTube sign-in has expired. Connect YouTube again in Video settings.')
  const { id, secret } = cfg('youtube')
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: conn.refresh_token, client_id: id, client_secret: secret }),
  })
  const t = await r.json().catch(() => ({}))
  if (!r.ok || !t.access_token) throw new Error('YouTube sign-in has expired. Connect YouTube again in Video settings.')
  await admin
    .from('social_connections')
    .update({ user_token: t.access_token, user_token_expires_at: new Date(Date.now() + Number(t.expires_in ?? 3600) * 1000).toISOString() })
    .eq('id', conn.id)
  return String(t.access_token)
}

/**
 * Uploads one rendered video to the business's YouTube channel (resumable upload), with the title, description and
 * privacy the user confirmed in the "Upload to YouTube" window.
 * Returns the watch URL.
 */
export async function uploadYoutube(admin: SupabaseClient, businessId: string, v: { title: string; description: string; videoUrl: string; privacy: 'public' | 'unlisted' | 'private' }): Promise<string> {
  const { data: conn } = await admin.from('social_connections').select('*').eq('business_id', businessId).eq('platform', 'youtube').maybeSingle()
  if (!conn?.page_id) throw new Error('YouTube is not connected. Connect it in Videos → Video settings.')
  const token = await youtubeToken(admin, conn)
  const file = await fetch(v.videoUrl)
  if (!file.ok) throw new Error(`Could not read the video file (${file.status})`)
  const bytes = await file.arrayBuffer()
  const meta = {
    snippet: {
      title: (v.title || 'Video').replace(/[<>]/g, '').slice(0, 100),
      description: (v.description || '').replace(/[<>]/g, '').slice(0, 4900),
      categoryId: '22',
    },
    status: { privacyStatus: v.privacy, selfDeclaredMadeForKids: false },
  }
  const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': 'video/mp4',
      'X-Upload-Content-Length': String(bytes.byteLength),
    },
    body: JSON.stringify(meta),
  })
  if (!init.ok) {
    const b = await init.json().catch(() => ({}))
    throw new Error(`YouTube: ${b?.error?.message || `upload could not start (${init.status})`}`)
  }
  const at = init.headers.get('location')
  if (!at) throw new Error('YouTube did not give an upload address')
  const up = await fetch(at, { method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, body: bytes })
  const done = await up.json().catch(() => ({}))
  if (!up.ok || !done.id) throw new Error(`YouTube: ${done?.error?.message || `upload failed (${up.status})`}`)
  return `https://www.youtube.com/watch?v=${done.id}`
}
