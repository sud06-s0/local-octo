// supabase/functions/storage/index.ts
// Files on Cloudflare R2 (see _shared/storage.ts). Signed in, member of the business.
//   POST { action: 'sign', businessId, path, contentType } -> { mode: 'r2', uploadUrl, path, url } or { mode: 'supabase' }
//        path is relative to the business folder, e.g. "photos/abc.jpg"; the browser PUTs the file to uploadUrl.
//   POST { action: 'delete', businessId, paths } -> { ok }   (paths as saved in the database, either store)
//   POST { action: 'migrate-status', businessId } -> { remaining }   files still in Supabase Storage
//   POST { action: 'music-sign', name, contentType } (agency) -> { uploadUrl, path, url }   background music upload
//   POST { action: 'music-save', name, path, url, durationSec } (agency) -> { track }
//   POST { action: 'music-delete', id } (agency) -> { ok }
//   POST { action: 'migrate', businessId } (agency) -> { moved, remaining, failed }   moves up to ~25 files to R2 per call,
//        updates their links everywhere (photos, SEO copies, post images, videos, logos, website) and deletes the old copy.

import { adminClient, getUser, isAgency, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { getFile, isR2, putFile, r2Enabled, removeFiles, signUpload, publicUrl, R2_PREFIX } from '../_shared/storage.ts'

// deno-lint-ignore no-explicit-any
type Any = any
const BATCH = 25
const SUPA_MARK = '/storage/v1/object/public/business-assets/'

const cleanPath = (p: string) =>
  p
    .split('/')
    .map((s) => s.replace(/[^\w.\-]/g, '-'))
    .filter((s) => s && s !== '.' && s !== '..')
    .join('/')

/** Supabase public link -> storage path, or null for anything else. */
const supaPathOf = (url: string | null | undefined) => {
  const i = url?.indexOf(SUPA_MARK) ?? -1
  return i >= 0 ? decodeURIComponent(url!.slice(i + SUPA_MARK.length).split('?')[0]) : null
}

async function moveOne(admin: Any, path: string, contentType?: string) {
  const bytes = await getFile(admin, path)
  const type = contentType || (/\.png$/i.test(path) ? 'image/png' : /\.mp4$/i.test(path) ? 'video/mp4' : /\.webp$/i.test(path) ? 'image/webp' : 'image/jpeg')
  return await putFile(admin, path, bytes, type)
}

async function migrate(admin: Any, businessId: string, dryRun: boolean) {
  const [photos, posts, videos, biz, site] = await Promise.all([
    admin.from('business_photos').select('id, path, url, seo_path, seo_url').eq('business_id', businessId).limit(2000),
    admin.from('business_posts').select('id, image_path, image_url').eq('business_id', businessId).not('image_path', 'is', null).limit(2000),
    admin.from('business_videos').select('id, video_path, video_url').eq('business_id', businessId).not('video_path', 'is', null).limit(500),
    admin.from('businesses').select('post_settings, video_settings').eq('id', businessId).maybeSingle(),
    admin.from('business_sites').select('content').eq('business_id', businessId).maybeSingle(),
  ])
  type Job = { path: string; apply: (n: { path: string; url: string }) => Promise<void> }
  const jobs: Job[] = []
  const swaps: [string, string][] = [] // old url -> new url, for the website content and logos
  for (const p of photos.data ?? []) {
    if (p.path && !isR2(p.path))
      jobs.push({ path: p.path, apply: async (n) => void (await admin.from('business_photos').update({ path: n.path, url: n.url }).eq('id', p.id), swaps.push([p.url, n.url])) })
    if (p.seo_path && !isR2(p.seo_path))
      jobs.push({ path: p.seo_path, apply: async (n) => void (await admin.from('business_photos').update({ seo_path: n.path, seo_url: n.url }).eq('id', p.id), swaps.push([p.seo_url, n.url])) })
  }
  for (const p of posts.data ?? [])
    if (!isR2(p.image_path)) jobs.push({ path: p.image_path, apply: async (n) => void (await admin.from('business_posts').update({ image_path: n.path, image_url: n.url }).eq('id', p.id)) })
  for (const v of videos.data ?? [])
    if (!isR2(v.video_path)) jobs.push({ path: v.video_path, apply: async (n) => void (await admin.from('business_videos').update({ video_path: n.path, video_url: n.url }).eq('id', v.id)) })
  // Logos live only as links inside the settings
  for (const field of ['post_settings', 'video_settings'] as const) {
    const url = (biz.data?.[field] as Any)?.logoUrl as string | undefined
    const path = supaPathOf(url)
    if (path && !jobs.some((j) => j.path === path))
      jobs.push({
        path,
        apply: async (n) => {
          const { data: fresh } = await admin.from('businesses').select('post_settings, video_settings').eq('id', businessId).maybeSingle()
          const patch: Any = {}
          for (const f of ['post_settings', 'video_settings'] as const)
            if ((fresh?.[f] as Any)?.logoUrl === url) patch[f] = { ...(fresh[f] as Any), logoUrl: n.url }
          if (Object.keys(patch).length) await admin.from('businesses').update(patch).eq('id', businessId)
          swaps.push([url!, n.url])
        },
      })
  }
  if (dryRun) return { moved: 0, failed: 0, remaining: jobs.length }

  let moved = 0
  let failed = 0
  const done: string[] = []
  for (const job of jobs.slice(0, BATCH)) {
    try {
      const n = await moveOne(admin, job.path)
      await job.apply(n)
      done.push(job.path)
      moved++
    } catch (e) {
      console.error('migrate', job.path, String(e))
      failed++
    }
  }
  // Point the website at the new links
  if (swaps.length && site.data?.content) {
    let text = JSON.stringify(site.data.content)
    for (const [from, to] of swaps) if (from) text = text.split(from).join(to)
    await admin.from('business_sites').update({ content: JSON.parse(text) }).eq('business_id', businessId)
  }
  await removeFiles(admin, done)
  return { moved, failed, remaining: Math.max(0, jobs.length - moved) }
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  try {
    const admin = adminClient()
    const user = await getUser(req, admin)
    if (!user) return json({ error: 'Not signed in' }, 401)
    const input = await req.json().catch(() => ({}))

    // Background music library: agency-wide, not tied to a business
    if (String(input.action ?? '').startsWith('music-')) {
      if (!(await isAgency(admin, user.id))) return json({ error: 'Agency only' }, 403)
      if (input.action === 'music-sign') {
        if (!r2Enabled()) return json({ error: 'Cloudflare R2 is not set up yet' }, 400)
        const type = String(input.contentType ?? '')
        const ext = type === 'audio/mpeg' || type === 'audio/mp3' ? 'mp3' : type === 'audio/mp4' || type === 'audio/x-m4a' || type === 'audio/aac' ? 'm4a' : type === 'audio/wav' || type === 'audio/x-wav' ? 'wav' : ''
        if (!ext) return json({ error: 'Upload an MP3, M4A or WAV file' }, 400)
        const key = `music/${crypto.randomUUID()}.${ext}`
        return json({ uploadUrl: await signUpload(key), path: R2_PREFIX + key, url: publicUrl(key) })
      }
      if (input.action === 'music-save') {
        const path = String(input.path ?? '')
        if (!path.startsWith(R2_PREFIX + 'music/')) return json({ error: 'Bad path' }, 400)
        const { data, error } = await admin
          .from('music_tracks')
          .insert({ name: String(input.name ?? 'Track').trim().slice(0, 80) || 'Track', path, url: publicUrl(path.slice(R2_PREFIX.length)), duration_sec: Number(input.durationSec) || null, created_by: user.id })
          .select('id, name, url, duration_sec, created_at')
          .single()
        if (error) throw new Error(error.message)
        return json({ track: data })
      }
      if (input.action === 'music-delete') {
        const { data: t } = await admin.from('music_tracks').select('id, path').eq('id', String(input.id ?? '')).maybeSingle()
        if (t) {
          await removeFiles(admin, [t.path])
          await admin.from('music_tracks').delete().eq('id', t.id)
        }
        return json({ ok: true })
      }
      return json({ error: 'Unknown action' }, 400)
    }

    const businessId = String(input.businessId ?? '')
    if (!businessId || !(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)

    if (input.action === 'sign') {
      if (!r2Enabled()) return json({ mode: 'supabase' })
      const rel = cleanPath(String(input.path ?? ''))
      if (!rel) return json({ error: 'Missing path' }, 400)
      const key = `${businessId}/${rel}`
      return json({ mode: 'r2', uploadUrl: await signUpload(key), path: R2_PREFIX + key, url: publicUrl(key) })
    }

    if (input.action === 'delete') {
      const paths = ((input.paths ?? []) as unknown[]).map(String).filter(Boolean)
      // Only this business's files
      const own = paths.filter((p) => (isR2(p) ? p.slice(R2_PREFIX.length) : p).startsWith(`${businessId}/`))
      await removeFiles(admin, own)
      return json({ ok: true, deleted: own.length })
    }

    if (input.action === 'migrate-status') return json({ enabled: r2Enabled(), ...(await migrate(admin, businessId, true)) })

    if (input.action === 'migrate') {
      if (!(await isAgency(admin, user.id))) return json({ error: 'Agency only' }, 403)
      if (!r2Enabled()) return json({ error: 'Cloudflare R2 is not set up yet (add the R2 secrets in Supabase)' }, 400)
      return json(await migrate(admin, businessId, false))
    }
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    console.error('storage', e)
    return json({ error: e instanceof Error ? e.message : 'Storage error' }, 500)
  }
})
