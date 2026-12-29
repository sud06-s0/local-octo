// supabase/functions/video/index.ts
// Photo videos with voiceover (agency only while in testing). Signed-in POST bodies:
//   { action: 'describe', businessId }  -> looks at new photos with a vision model and saves notes on each
//   { action: 'plan', businessId }      -> picks photos (one theme, least used first), writes the script,
//                                          title and description with Groq, saves a 'draft' video
//   { action: 'render', videoId }       -> sends the video to the video-render service on Google Cloud Run
//   { action: 'approve', videoId }      -> approves it (nothing is uploaded anywhere)
//   { action: 'youtube', videoId, title, description, privacy: 'public'|'unlisted'|'private', confirm: true }
//                                       -> uploads ONE approved video to the business's YouTube channel. Only ever called
//                                          from the "Upload to YouTube" window, after the user has reviewed the title,
//                                          description and privacy and ticked the confirmation. YouTube is never part of
//                                          any automation (YouTube API Services Developer Policies: prior express consent per upload).
// Cron (cron-job.org, hourly, header x-cron-secret: <CRON_SECRET>): { action: 'cron' }
//   -> automatic videos (video_settings.auto): Rules → Videos a month (default 3), on the plan's days for each business
//      (_shared/plan.ts videoDays, India time, from 10 AM); a missed day is made up the next run, never more than the month's number
//      plans and renders one video if none was made in the last 7 days. Approval (video_settings.approval) still
//      applies after rendering. See _shared/plan.ts.
// Secrets: GROQ_API_KEY, VIDEO_RENDER_URL, VIDEO_RENDER_SECRET, CRON_SECRET (optional: GROQ_MODEL, GROQ_VISION_MODEL)

import { AiBusy, aiFetch, type AiFor, busyFrom } from '../_shared/aiUse.ts'
import { adminClient, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight, safeEqual } from '../_shared/http.ts'
import { istDate, istMonthStart, videoDays } from '../_shared/plan.ts'
import { uploadYoutube } from '../_shared/social.ts'
import { extraRules, loadLogic } from '../_shared/logic.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { recordCron } from '../_shared/cronLog.ts'
import { CONTENT_CLOSED, contentOpen } from '../_shared/onboarding.ts'
import { loadProfile, pickKeywords, profileLines, randomStart, rotate } from '../_shared/profile.ts'
import { BRIEF_RULES, briefLines, pickBriefs, recordUses, type Brief } from '../_shared/contentMap.ts'

// deno-lint-ignore no-explicit-any
type Any = any
const STUCK_MS = 16 * 60_000
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined

interface Notes {
  caption: string
  tags: string[]
  quality: number
  people: boolean
  usable: boolean
}
interface Photo {
  id: string
  url: string
  notes: Notes | null
  last_used_at: string | null
  created_at: string
}

const DESCRIBE_PER_CALL = 12

/* ---------------- Groq ---------------- */

async function groqChat(w: AiFor, model: string, content: Any, maxTokens: number, temperature: number): Promise<string> {
  try {
    const res = await aiFetch(w, {
        model,
        temperature,
        max_completion_tokens: maxTokens,
        ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
        messages: [{ role: 'user', content }],
      }, 30_000)
    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      if (res.status === 429) throw busyFrom(res, body)
      console.error('groq', model, res.status, JSON.stringify(body).slice(0, 300))
      return ''
    }
    return String(body?.choices?.[0]?.message?.content ?? '')
      .replace(/<think>[\s\S]*?<\/think>/g, '')
      .trim()
  } catch (e) {
    if (e instanceof AiBusy) throw e // the limit is used up: waits instead of going on without a text
    console.error('groq', model, String(e))
    return ''
  }
}

function parseJson(text: string): Any {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
}

/* ---------------- business context ---------------- */

async function context(admin: SupabaseClient, businessId: string) {
  const [{ data: b }, { data: audit }, { data: reviews }, profile, logic] = await Promise.all([
    admin.from('businesses').select('id, name, address, video_settings').eq('id', businessId).maybeSingle(),
    admin.from('business_audits').select('keywords, report').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    admin.from('reviews').select('text, rating').eq('business_id', businessId).gte('rating', 5).neq('text', '').order('review_created_at', { ascending: false }).limit(6),
    loadProfile(admin, businessId),
    loadLogic(admin, businessId),
  ])
  if (!b) throw new Error('Business not found')
  const rb = (audit?.report as Any)?.business ?? {}
  return {
    business: b,
    rules: extraRules(logic.videos.instructions),
    name: String(rb.name || b.name || ''),
    address: String(rb.address || b.address || ''),
    category: String(rb.category || ''),
    keywords: pickKeywords(profile, audit?.keywords as string[] | null, 10),
    extra: profileLines(profile, 'video_narration', 'video_description'),
    reviews: (reviews ?? []).map((r: Any) => String(r.text).replace(/\s+/g, ' ').slice(0, 220)),
    settings: (b.video_settings ?? {}) as Record<string, Any>,
  }
}

/* ---------------- describe photos ---------------- */

async function describeOne(w: AiFor, p: Photo, name: string, category: string): Promise<Notes> {
  const model = Deno.env.get('GROQ_VISION_MODEL') || 'qwen/qwen3.8-27b'
  const prompt = `This photo was uploaded by "${name}"${category ? ` (${category})` : ''} for its Google Business Profile video.
Reply with JSON only, no other text:
{"caption": "one short sentence saying what is visible, concrete and factual",
 "tags": ["up to 4 lowercase single words for the subject, e.g. building, classroom, lab, students, staff, event, sports, food, interior, exterior, team, product, award"],
 "quality": 1-5 (5 = sharp, well lit, well framed; 1 = blurry or very dark),
 "people": true or false,
 "usable": false if it is blurry, a screenshot, mostly text or a document, a meme, or not suitable for a business video; otherwise true}`
  const text = await groqChat(w, model, [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: p.url } }], 400, 0.2)
  const j = parseJson(text) ?? {}
  return {
    caption: String(j.caption ?? '').slice(0, 200),
    tags: (Array.isArray(j.tags) ? j.tags : []).map((t: Any) => String(t).toLowerCase().trim()).filter(Boolean).slice(0, 4),
    quality: Math.min(5, Math.max(1, Number(j.quality) || 3)),
    people: Boolean(j.people),
    usable: j.usable !== false,
  }
}

async function describeNew(admin: SupabaseClient, businessId: string, name: string, category: string) {
  const { data } = await admin
    .from('business_photos')
    .select('id, url, notes, last_used_at, created_at')
    .eq('business_id', businessId)
    .is('notes', null)
    .order('created_at', { ascending: false })
    .limit(DESCRIBE_PER_CALL)
  const todo = (data ?? []) as Photo[]
  let done = 0
  let stopped = false
  for (let i = 0; i < todo.length && !stopped; i += 4) {
    await Promise.all(
      todo.slice(i, i + 4).map(async (p) => {
        const notes = await describeOne({ admin, businessId, work: 'Photos for videos' }, p, name, category).catch((e) => {
          if (!(e instanceof AiBusy)) throw e
          return null
        })
        // The AI limit is used up: these photos stay waiting for another day
        if (!notes) {
          stopped = true
          return
        }
        // A failed vision call leaves an empty caption: still mark it so it isn't retried forever
        await admin.from('business_photos').update({ notes }).eq('id', p.id)
        done++
      }),
    )
  }
  const { count } = await admin.from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', businessId).is('notes', null)
  return { described: done, remaining: count ?? 0 }
}

/* ---------------- pick photos ---------------- */

export function pickPhotos(photos: Photo[], count: number): { theme: string; picked: Photo[] } {
  const usable = photos.filter((p) => p.notes?.usable !== false && (p.notes?.quality ?? 3) >= 2)
  const fresh = (p: Photo) => !p.last_used_at
  const order = (a: Photo, b: Photo) =>
    Number(fresh(b)) - Number(fresh(a)) ||
    String(a.last_used_at ?? '').localeCompare(String(b.last_used_at ?? '')) ||
    (b.notes?.quality ?? 3) - (a.notes?.quality ?? 3)

  // Theme = the tag with the most unused photos (at least 3), so each video is about one thing
  const counts = new Map<string, number>()
  for (const p of usable) if (fresh(p)) for (const t of p.notes?.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1)
  const theme = [...counts.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''

  const inTheme = theme ? usable.filter((p) => p.notes?.tags.includes(theme)).sort(order) : []
  const picked = inTheme.slice(0, count)
  for (const p of [...usable].sort(order)) {
    if (picked.length >= count) break
    if (!picked.includes(p)) picked.push(p)
  }
  return { theme, picked }
}

/* ---------------- script ---------------- */

async function writeScript(w: AiFor, ctx: Awaited<ReturnType<typeof context>>, picked: Photo[], theme: string, brief: Brief | null = null) {
  const n = picked.length
  const scenes = picked.map((p, i) => `${i + 1}. ${p.notes?.caption || 'photo of the business'}`).join('\n')
  // This video's focus keyword(s): the Content Map row's keyword when there is a map, else the business's keywords in turn
  const focus = brief ? [brief.keyword] : rotate(ctx.keywords, randomStart(), 2)
  const mapBlock = brief
    ? `\nThis video is written from the business's Content Map:\n${briefLines(brief)}\n- ${BRIEF_RULES}\n- The voiceover names the SERVICE once and the AREA once.${brief.cta ? ` The last line invites people to "${brief.cta.label}".` : ''}\n`
    : ''
  const prompt = `Write the voiceover for a ${n * 6}-second photo slideshow video for a Google Business Profile.
Business: ${ctx.name}
Category: ${ctx.category || 'local business'}
Address: ${ctx.address}
Search keywords to use naturally: ${ctx.keywords.join(', ') || '(none)'}
${ctx.extra ? ctx.extra + '\n' : ''}${theme ? `Theme of these photos: ${theme}\n` : ''}What customers say: ${ctx.reviews.slice(0, 3).join(' | ') || '(no reviews)'}
${mapBlock}
The video shows these photos in this order:
${scenes}

Rules:
- Exactly ${n} voiceover lines, one per photo, in the same order. Each line 10 to 18 words and about what that photo shows.
- Line 1 names the business and the city. The last line is a short call to action (visit, call or enquire).
- Warm, simple Indian English that sounds natural when read aloud. No emojis, no hashtags, no prices, no facts that are not given above.
${focus.length ? `- Focus keyword: "${focus[0]}". The title MUST contain it word for word, and one voiceover line should say it naturally.\n` : ''}- Title: under 70 characters, like "${ctx.name}: ${focus[0] || ctx.category || 'Highlights'}".
- Description: 90 to 160 words for the Google video${focus.length ? `, MUST include ${focus.map((k) => `"${k}"`).join(' and ')} word for word in natural sentences` : ''}, ending with a short "Why choose ${ctx.name}?" list of 3 to 5 lines starting with "• ".

${ctx.rules ? ctx.rules + '\n\n' : ''}Reply with JSON only: {"title": "...", "description": "...", "lines": ["...", "..."]}`
  const model = Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
  const j = parseJson(await groqChat(w, model, prompt, 1800, 0.6)) ?? {}
  const lines: string[] = Array.isArray(j.lines) ? j.lines.map((l: Any) => String(l).trim()) : []
  const fallback = (i: number) =>
    i === 0
      ? `Welcome to ${ctx.name}.`
      : i === n - 1
        ? `Visit ${ctx.name} or call us today.`
        : picked[i].notes?.caption || ''
  return {
    title: String(j.title || `${ctx.name}: ${focus[0] || ctx.category || 'Highlights'}`).slice(0, 100),
    description: String(j.description || '').slice(0, 1500),
    lines: picked.map((_, i) => (lines[i] || fallback(i)).slice(0, 220)),
  }
}

/* ---------------- render ---------------- */

async function sendToRenderer(admin: SupabaseClient, videoId: string) {
  const url = (Deno.env.get('VIDEO_RENDER_URL') ?? '').replace(/\/+$/, '')
  const secret = Deno.env.get('VIDEO_RENDER_SECRET') ?? ''
  try {
    const res = await fetch(`${url}/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ videoId }),
      signal: AbortSignal.timeout(380_000),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      // The renderer marks the row failed itself; this covers errors before it reached the row (wrong secret, etc.)
      await admin
        .from('business_videos')
        .update({ status: 'failed', error: String(body?.error ?? `Renderer returned ${res.status}`), updated_at: new Date().toISOString() })
        .eq('id', videoId)
        .eq('status', 'rendering')
    }
  } catch (e) {
    await admin.from('business_videos').update({ status: 'failed', error: `Renderer unreachable: ${String(e)}`.slice(0, 500), updated_at: new Date().toISOString() }).eq('id', videoId).eq('status', 'rendering')
  }
}

/* ---------------- plan + render (used by the app and by the cron) ---------------- */

async function startRender(admin: SupabaseClient, videoId: string, music?: string) {
  const { data: b0 } = await admin.from('business_videos').select('business_id').eq('id', videoId).maybeSingle()
  const { data: b } = await admin.from('businesses').select('video_settings').eq('id', b0?.business_id ?? '').maybeSingle()
  const settings: Record<string, Any> = { ...((b?.video_settings as Record<string, Any>) ?? {}) }
  // Background music: this video's choice (if given) else the business default; 'random' picks from the library
  const choice = String(music ?? settings.musicTrackId ?? '')
  delete settings.musicUrl
  if (choice) {
    const { data: tracks } = await admin.from('music_tracks').select('id, url')
    const list = (tracks ?? []) as { id: string; url: string }[]
    const track = choice === 'random' ? list[Math.floor(Math.random() * list.length)] : list.find((t) => t.id === choice)
    if (track) settings.musicUrl = track.url
  }
  await admin.from('business_videos').update({ status: 'rendering', error: null, settings, updated_at: new Date().toISOString() }).eq('id', videoId)
  const job = sendToRenderer(admin, videoId)
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(job)
  else await job
}

async function planVideo(admin: SupabaseClient, businessId: string, userId: string | null) {
  if (!(await contentOpen(admin, businessId))) throw new Error(CONTENT_CLOSED) // new client, onboarding not finished
  const ctx = await context(admin, businessId)
  await describeNew(admin, businessId, ctx.name, ctx.category)
  const { data } = await admin.from('business_photos').select('id, url, notes, last_used_at, created_at').eq('business_id', businessId).order('created_at', { ascending: false }).limit(400)
  const count = Math.min(8, Math.max(3, Number(ctx.settings.photosPerVideo) || 5))
  // Content Map: the next row in rotation; photos that show its service go first
  const brief = (await pickBriefs(admin, businessId, 'video', 1).catch(() => [] as Brief[]))[0] ?? null
  const all = (data ?? []) as Photo[]
  let { theme, picked } = pickPhotos(all, count)
  if (brief) {
    const ws = brief.service.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4).map((w) => w.replace(/(ing|ers|er|s)$/, ''))
    const shows = (p: Photo) => ws.some((w) => `${p.notes?.caption ?? ''} ${(p.notes?.tags ?? []).join(' ')}`.toLowerCase().includes(w))
    const own = pickPhotos(all.filter((p) => brief.photoIds.includes(p.id) || shows(p)), count)
    if (own.picked.length >= 2) {
      theme = brief.service
      picked = [...own.picked, ...picked.filter((p) => !own.picked.includes(p))].slice(0, count)
    }
  }
  if (picked.length < 2) throw new Error('Upload at least 2 good photos first.')
  const script = await writeScript({ admin, businessId, work: 'Videos' }, ctx, picked, theme, brief)
  const { data: row, error } = await admin
    .from('business_videos')
    .insert({
      business_id: businessId,
      status: 'draft',
      theme,
      title: script.title,
      description: script.description,
      scenes: picked.map((p, i) => ({ photoId: p.id, url: p.url, text: script.lines[i] })),
      settings: ctx.settings,
      created_by: userId,
    })
    .select('*')
    .single()
  if (error) throw new Error(error.message)
  await admin.from('business_photos').update({ last_used_at: new Date().toISOString() }).in('id', picked.map((p) => p.id))
  if (brief) await recordUses(admin, businessId, 'video', [brief], [row.id]).catch(() => null)
  return row
}

/* ---------------- handler ---------------- */

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const input = (await req.json().catch(() => ({}))) as { action?: string; businessId?: string; videoId?: string; music?: string; title?: string; description?: string; privacy?: string; confirm?: boolean }

  // Automatic videos: Rules → Videos a month, on each business's plan days; made up later in the month when missed
  if (input.action === 'cron') {
    const given = req.headers.get('x-cron-secret') ?? new URL(req.url).searchParams.get('secret') ?? ''
    const secret = Deno.env.get('CRON_SECRET') ?? ''
    if (!secret || !safeEqual(given, secret)) return json({ error: 'Not allowed' }, 401)
    // Recorded for Automation health; replies at once (writing a video's script can take longer than cron-job.org waits)
    const work = recordCron(admin, 'video', () => autoVideos(admin))
    const logged = work.then((r) => console.log('cron', JSON.stringify(r))).catch((e) => console.error('cron', String(e)))
    if (typeof EdgeRuntime !== 'undefined') {
      EdgeRuntime.waitUntil(logged)
      return json({ started: true }, 202)
    }
    return json(await work)
  }

  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in required' }, 401)
  // Client logins with access to this screen can use it too (business membership is checked below)

  try {
    if (input.action === 'render') {
      const { data: v } = await admin.from('business_videos').select('id, business_id, status, updated_at').eq('id', input.videoId ?? '').maybeSingle()
      if (!v) return json({ error: 'Video not found' }, 404)
      if (!(await isMember(admin, user.id, v.business_id))) return json({ error: 'Not allowed' }, 403)
      // A render older than the Cloud Run time limit (15 min) was cut off, so it can be started again
      const stuck = v.status === 'rendering' && Date.now() - new Date(v.updated_at).getTime() > STUCK_MS
      if ((v.status === 'rendering' && !stuck) || v.status === 'posted') return json({ error: `This video is ${v.status}` }, 409)
      if (!Deno.env.get('VIDEO_RENDER_URL') || !Deno.env.get('VIDEO_RENDER_SECRET')) return json({ error: 'VIDEO_RENDER_URL / VIDEO_RENDER_SECRET are not set in Supabase secrets' }, 500)
      await startRender(admin, v.id, input.music)
      return json({ ok: true, status: 'rendering' })
    }

    // Approve: only approves. 'youtube': one user-confirmed upload of one approved video.
    if (input.action === 'approve' || input.action === 'youtube') {
      const { data: v } = await admin.from('business_videos').select('id, business_id, status, title, description, video_url, youtube').eq('id', input.videoId ?? '').maybeSingle()
      if (!v) return json({ error: 'Video not found' }, 404)
      if (!(await isMember(admin, user.id, v.business_id))) return json({ error: 'Not allowed' }, 403)
      if (input.action === 'approve' && v.status !== 'ready') return json({ error: `This video is ${v.status}` }, 409)
      if (input.action === 'youtube' && v.status !== 'approved') return json({ error: 'Only an approved video can be uploaded' }, 409)
      if (input.action === 'approve') await admin.from('business_videos').update({ status: 'approved', updated_at: new Date().toISOString() }).eq('id', v.id)
      if (input.action === 'youtube') {
        if (input.confirm !== true) return json({ error: 'Confirm the upload first' }, 400)
        if ((v.youtube as Any)?.ok) return json({ error: 'This video is already on YouTube' }, 409)
        const title = String(input.title ?? '').trim()
        if (!title) return json({ error: 'Add a title' }, 400)
        const privacy = (['public', 'unlisted', 'private'].includes(input.privacy ?? '') ? input.privacy : 'private') as 'public' | 'unlisted' | 'private'
        const description = String(input.description ?? '')
        const at = new Date().toISOString()
        try {
          if (!v.video_url) throw new Error('This video has no file yet')
          const url = await uploadYoutube(admin, v.business_id, { title, description, videoUrl: v.video_url, privacy })
          await admin.from('business_videos').update({ status: 'posted', youtube: { ok: true, url, at, privacy, by: user.id }, updated_at: at }).eq('id', v.id)
        } catch (e) {
          const error = (e instanceof Error ? e.message : String(e)).slice(0, 300)
          console.error('youtube', v.id, error)
          const { error: dbErr } = await admin.from('business_videos').update({ youtube: { ok: false, error, at } }).eq('id', v.id)
          if (dbErr) return json({ error: 'Run supabase/migrations/20261217000004_youtube.sql first' }, 500)
        }
      }
      const { data: after } = await admin.from('business_videos').select('*').eq('id', v.id).single()
      return json({ video: after })
    }

    const businessId = input.businessId ?? ''
    if (!businessId) return json({ error: 'businessId is required' }, 400)
    if (!(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)
    const ctx = await context(admin, businessId)

    if (input.action === 'describe') return json(await describeNew(admin, businessId, ctx.name, ctx.category))

    if (input.action === 'plan') {
      try {
        return json({ video: await planVideo(admin, businessId, user.id) })
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (msg.startsWith('Upload at least')) return json({ error: msg }, 400)
        throw e
      }
    }

    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    console.error(e)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})

/** Automatic videos: Rules → Videos a month, on each business's plan days (a couple per run). */
async function autoVideos(admin: SupabaseClient) {
  // Videos a month and the hour come from Rules & Logic (default 3 a month from 10 AM)
  const now = new Date()
  const today = istDate(now)
  const { data: biz } = await admin.from('businesses').select('id').eq('video_settings->>auto', 'true').limit(200)
  let made = 0
  for (const b of biz ?? []) {
    if (made >= 2) break // a couple per run; the next hourly run picks up the rest
    const V = (await loadLogic(admin, b.id)).videos
    // Plan days up to now (today counts from the hour); videos made this month (any) must not pass that
    const dueSoFar = videoDays(b.id, today.y, today.m, V.perMonth).filter((d) => d < today.d || (d === today.d && today.hour >= V.hour)).length
    if (!dueSoFar) continue
    const { count } = await admin.from('business_videos').select('id', { count: 'exact', head: true }).eq('business_id', b.id).gte('created_at', new Date(istMonthStart(now)).toISOString())
    if ((count ?? 0) >= dueSoFar) continue
    // At most one a day per business
    const { count: todayCount } = await admin.from('business_videos').select('id', { count: 'exact', head: true }).eq('business_id', b.id).gte('created_at', new Date(Date.now() - 20 * 3_600_000).toISOString())
    if (todayCount) continue
    try {
      const v = await planVideo(admin, b.id, null)
      if (Deno.env.get('VIDEO_RENDER_URL') && Deno.env.get('VIDEO_RENDER_SECRET')) await startRender(admin, v.id)
      made++
    } catch (e) {
      console.error('auto video', b.id, String(e))
    }
  }
  return { made }
}
