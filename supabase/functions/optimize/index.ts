// supabase/functions/optimize/index.ts
// Profile optimization page (Business → See Optimizations). Body: { businessId, action, ... }
//  - summary                         → header, optimization rating and the audit cards that are failing (from our own data)
//  - description { refresh? }        → current Google description + an AI suggestion with the business's keywords (saved)
//  - save_description { text }       → updates the description on Google (and clears the saved service suggestions / service descriptions)
//  - services { refresh? } / save_services { remove, add } → Google services (current + up to 50 suggested, each with a
//    description: core services, each target keyword with the area, programmes from the description)
//  - service_descriptions { refresh? } / save_service_descriptions { items } → descriptions per service (suggested when empty)
//  - training_review { area, text } / training_website → Train Local Octo (tidy a note; summarise the website)
//  - website                         → { connected, google: website on the Google profile, saved: businesses.website }
//  - save_website { url, google? }   → saves it as the business's website (and on Google when google: true)
//  - tasks                           → dashboard task list (12 rules, done / pending with what to do)
//  - attributes                      → yes/no attributes and social/link attributes Google offers for this business, with values
//  - save_attributes { values }      → updates them on Google
//  - flags { refresh? }              → 1–3★ reviews that may break Google's review rules, with the reason (AI, saved per review)
//  - replies                         → unanswered reviews with an AI reply (saved as draft) that uses the business's keywords
//  - ignore_reply { reviewId } / ignore_all { reviewIds }
//  Onboarding: keyword_candidates { refresh? } (found keywords to review, no DataForSEO), keyword_submit { keywords, later, city } (ticked ≤50 checked now, later = rest for 10 more;
//    first 25: city volume, difficulty, rank, why; saved), keyword_ideas { city? } (the checked list), keyword_more { city? } (10 more),
//    keyword_city { city } (volume for another city), keyword_recheck { city? } (agency: new Maps scans) — see _shared/keywordResearch.ts; categories (current + recommended), save_categories { categories }
// Google calls use the business's Google connection (business.manage). Replies are approved with google-business → reply.

import { aiFetch, type AiFor } from '../_shared/aiUse.ts'
import { DESCRIPTION_AIM, isChopped, wholeSentences } from '../_shared/onboardingRules.ts'
import { findCategories } from '../_shared/onboarding.ts'
import { adminClient, canOnboard, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { accessTokenFor, gbp, GoogleDisconnected } from '../_shared/gbp.ts'
import { loadProfile, pickKeywords, profileLines, TRAINING_AREAS } from '../_shared/profile.ts'
import { draftReply } from '../_shared/replyAi.ts'
import { keywordCandidates, keywordCity, keywordIdeas, keywordMore, keywordRecheck, keywordSubmit } from '../_shared/keywordResearch.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const INFO = 'https://mybusinessbusinessinformation.googleapis.com/v1'
const DAY = 86_400_000
// The reasons Google lets you report a review for
const FLAG_REASONS = ['Off topic', 'Spam', 'Conflict of interest', 'Profanity', 'Bullying or harassment', 'Discrimination or hate speech', 'Personal information']

async function groq(w: AiFor, prompt: string, maxTokens: number, temperature = 0.5): Promise<string> {
  const model = Deno.env.get('GROQ_MODEL') || 'openai/gpt-oss-120b'
  const res = await aiFetch(w, {
      model,
      temperature,
      max_completion_tokens: maxTokens,
      ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
      messages: [{ role: 'user', content: prompt }],
    }, 40_000)
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error?.message ?? `Groq HTTP ${res.status}`)
  return String(body?.choices?.[0]?.message?.content ?? '').trim()
}

const parseJson = (s: string): Any | null => {
  const a = s.search(/[[{]/)
  const z = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'))
  if (a < 0 || z <= a) return null
  try {
    return JSON.parse(s.slice(a, z + 1))
  } catch {
    return null
  }
}

/** Does the review text use this keyword? Whole phrase, or every word of 3+ letters in it. */
function usesKeyword(text: string, keyword: string) {
  const t = text.toLowerCase()
  const k = keyword.toLowerCase().trim()
  if (!k) return false
  if (t.includes(k)) return true
  const words = k.split(/\s+/).filter((w) => w.length >= 3)
  return words.length > 0 && words.every((w) => t.includes(w))
}

async function keywordsFor(admin: SupabaseClient, businessId: string) {
  const [profile, { data: audit }] = await Promise.all([
    loadProfile(admin, businessId),
    admin.from('business_audits').select('keywords, report').eq('business_id', businessId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ])
  return { profile, audit, keywords: pickKeywords(profile, audit?.keywords as string[] | null, 10) }
}

async function saveOptimize(admin: SupabaseClient, businessId: string, patch: Any) {
  const { data } = await admin.from('businesses').select('optimize').eq('id', businessId).maybeSingle()
  const next = { ...((data?.optimize as Any) ?? {}), ...patch }
  await admin.from('businesses').update({ optimize: next }).eq('id', businessId)
  return next
}

/** The Google location for this business, or null when Google is not connected. */
async function location(admin: SupabaseClient, businessId: string) {
  try {
    const { token, conn } = await accessTokenFor(admin, businessId)
    if (!conn.location_name) return null
    return { token, name: String(conn.location_name) }
  } catch (e) {
    if (e instanceof GoogleDisconnected) return null
    throw e
  }
}

/* ---------------- summary ---------------- */

async function summary(admin: SupabaseClient, businessId: string) {
  const now = Date.now()
  const since90 = new Date(now - 90 * DAY).toISOString()
  const [{ data: b }, { keywords, audit }, { data: reviews }, { data: posts }, { data: videos }, { data: photos }] = await Promise.all([
    admin.from('businesses').select('name, address, google_rating, google_review_count, post_settings, video_settings, widget_seen, optimize').eq('id', businessId).single(),
    keywordsFor(admin, businessId),
    admin.from('reviews').select('rating, text, review_created_at, reply_text, reply_source').eq('business_id', businessId).order('review_created_at', { ascending: false }).limit(1000),
    admin.from('business_posts').select('published_at').eq('business_id', businessId).eq('status', 'published').order('published_at', { ascending: false }).limit(1),
    admin.from('business_videos').select('updated_at').eq('business_id', businessId).eq('status', 'posted').order('updated_at', { ascending: false }).limit(1),
    admin.from('business_photos').select('created_at').eq('business_id', businessId).neq('source', 'gbp').order('created_at', { ascending: false }).limit(1),
  ])
  const all = reviews ?? []
  const rating = b?.google_rating != null ? Number(b.google_rating) : all.length ? all.reduce((a, r) => a + r.rating, 0) / all.length : null
  const recent = all.filter((r) => r.review_created_at >= since90)
  const recentAvg = recent.length ? recent.reduce((a, r) => a + r.rating, 0) / recent.length : null
  const recentText = recent.filter((r) => String(r.text).trim())
  const withKw = recentText.filter((r) => keywords.some((k) => usesKeyword(String(r.text), k))).length
  const kwPct = recentText.length ? (withKw / recentText.length) * 100 : null
  const unanswered = all.filter((r) => !r.reply_text || r.reply_source === 'draft').length
  const days = (iso?: string | null) => (iso ? Math.floor((now - new Date(iso).getTime()) / DAY) : null)
  const lastPost = days(posts?.[0]?.published_at)
  const lastVideo = days(videos?.[0]?.updated_at)
  const lastPhoto = days(photos?.[0]?.created_at)
  const seen = ((b?.widget_seen as Any) ?? {}) as Record<string, string>
  const missingWidgets = ['faq', 'reviews'].filter((w) => !seen[w] || now - new Date(seen[w]).getTime() > 30 * DAY)
  const fmt = (n: number) => (Math.round(n * 100) / 100).toString()

  // Every check; the page shows the failing ones as cards. pass: true / false / null (not enough data)
  const checks = [
    {
      key: 'rating',
      title: 'Overall Google Rating',
      pass: rating == null ? null : rating >= 4.6,
      value: rating != null ? `${fmt(rating)}/5` : '',
      sub: b?.google_review_count ? `${b.google_review_count} reviews` : '',
      text: rating == null ? '' : `Your overall Google rating is ${fmt(rating)}/5. You must get this above 4.6/5 to rank higher.`,
      link: { label: 'Go to Reviews', to: '/reviews' },
    },
    {
      key: 'keywords',
      title: 'Review Keywords',
      pass: kwPct == null || !keywords.length ? null : kwPct > 50,
      value: kwPct == null ? '' : `${fmt(kwPct)}%`,
      sub: 'of recent reviews use your keywords',
      text:
        kwPct == null
          ? ''
          : `Only ${fmt(kwPct)}% of your reviews had keywords in them in the past 3 months. More than 50% is considered excellent. Review requests now suggest a review that uses your keywords.`,
      link: { label: 'Go to Messaging', to: '/messaging' },
    },
    {
      key: 'recent',
      title: 'Recent Google Ratings',
      pass: recentAvg == null ? null : recentAvg >= 4.8,
      value: recentAvg != null ? `${fmt(recentAvg)}/5` : '',
      sub: `${recent.length} reviews`,
      text: recentAvg == null ? '' : `In the past 3 months your average Google review was ${fmt(recentAvg)}/5. The goal is a 5.0.`,
      link: { label: 'Go to Reviews', to: '/reviews' },
    },
    {
      key: 'replies',
      title: 'Review Replies',
      pass: all.length ? unanswered === 0 : null,
      value: `${unanswered}`,
      sub: 'reviews without a reply',
      text: `${unanswered} review${unanswered === 1 ? ' has' : 's have'} no reply. Google ranks businesses that reply to every review higher. Ready-made replies are below.`,
      link: { label: 'See replies below', to: '#replies' },
    },
    {
      key: 'posts',
      title: 'Google Posts',
      pass: lastPost != null && lastPost <= 7,
      value: lastPost == null ? 'None' : `${lastPost}d`,
      sub: 'since the last post',
      text: lastPost == null ? 'No post has been published to Google from here yet. Post at least once a week.' : `Your last Google post was ${lastPost} days ago. Post at least once a week.`,
      link: { label: 'Go to Posting', to: '/automation/posting' },
    },
    {
      key: 'videos',
      title: 'Videos',
      pass: lastVideo != null && lastVideo <= 15,
      value: lastVideo == null ? 'None' : `${lastVideo}d`,
      sub: 'since the last video',
      text: lastVideo == null ? 'You have not posted a video yet. We recommend a new video at least every 15 days.' : `Your last video was posted ${lastVideo} days ago. We recommend a new video at least every 15 days.`,
      link: { label: 'Go to Videos', to: '/automation/videos' },
    },
    {
      key: 'photos',
      title: 'New Photos',
      pass: lastPhoto != null && lastPhoto <= 30,
      value: lastPhoto == null ? 'None' : `${lastPhoto}d`,
      sub: 'since the last upload',
      text: lastPhoto == null ? 'No photos uploaded yet. Add new photos every month.' : `Your last photo upload was ${lastPhoto} days ago. Add new photos every month.`,
      link: { label: 'Go to Upload Images', to: '/automation/images' },
    },
    {
      key: 'website',
      title: 'Website Code',
      pass: missingWidgets.length === 0,
      value: '',
      sub: '',
      text: `You didn't install the following website widgets: ${missingWidgets.map((w) => (w === 'faq' ? 'FAQs' : 'Reviews')).join(', ')}. They keep people on your website longer, which is a strong ranking signal for Google.`,
      link: { label: 'Go to Website & AI SEO', to: '/automation/website' },
    },
  ]
  const opt = (b?.optimize as Any) ?? {}
  // Saved by the description and attribute steps when they last ran
  if (opt.descriptionOk != null) checks.push({ key: 'description', title: 'Business Description', pass: !!opt.descriptionOk, value: '', sub: '', text: 'Your Google description is missing or doesn’t use your keywords. Use the suggested description below.', link: { label: 'See below', to: '#description' } })
  if (opt.attributesPct != null)
    checks.push({ key: 'attributes', title: 'Attributes', pass: opt.attributesPct >= 50, value: `${opt.attributesPct}%`, sub: 'of attributes answered', text: `Only ${opt.attributesPct}% of the attributes Google offers are set. Turn on every one that applies.`, link: { label: 'See below', to: '#attributes' } })

  const known = checks.filter((c) => c.pass != null)
  const score = known.length ? Math.round((known.filter((c) => c.pass).length / known.length) * 100) : null
  const ps = (b?.post_settings as Any) ?? {}
  const vs = (b?.video_settings as Any) ?? {}
  return {
    business: {
      name: b?.name ?? '',
      address: b?.address ?? '',
      rating,
      reviewCount: b?.google_review_count ?? all.length,
      logoUrl: String(ps.logoUrl || vs.logoUrl || '') || null,
      category: String((audit?.report as Any)?.business?.category ?? ''),
    },
    keywords,
    score,
    failing: checks.filter((c) => c.pass === false),
    checks: checks.map(({ key, title, pass }) => ({ key, title, pass })),
  }
}

/* ---------------- dashboard tasks ---------------- */

const SOCIALS = [
  { id: 'url_facebook', name: 'Facebook' },
  { id: 'url_instagram', name: 'Instagram' },
  { id: 'url_youtube', name: 'YouTube' },
  { id: 'url_linkedin', name: 'LinkedIn' },
]

/**
 * The dashboard's task list: every rule with done / pending and what to do.
 * Rules: posts weekly, a video every 2 weeks, photos every 2 weeks, a review every week, 5+ reviews a month,
 * reviews with keywords (>50%), at most 5% unreplied, rating above 4.6, 20+ images and 3+ videos on Google,
 * Facebook / Instagram / YouTube / LinkedIn linked, nothing waiting on you for more than 2 days.
 */
async function tasks(admin: SupabaseClient, businessId: string) {
  const now = Date.now()
  const since90 = new Date(now - 90 * DAY).toISOString()
  const twoDaysAgo = new Date(now - 2 * DAY).toISOString()
  const [{ data: b }, { keywords }, { data: reviews }, { data: posts }, { data: videos }, { data: photos }, { count: postDrafts }, { count: videoReady }] = await Promise.all([
    admin.from('businesses').select('google_rating').eq('id', businessId).single(),
    keywordsFor(admin, businessId),
    admin.from('reviews').select('rating, text, review_created_at, reply_text, reply_source').eq('business_id', businessId).order('review_created_at', { ascending: false }).limit(1000),
    admin.from('business_posts').select('published_at').eq('business_id', businessId).eq('status', 'published').order('published_at', { ascending: false }).limit(1),
    admin.from('business_videos').select('updated_at').eq('business_id', businessId).eq('status', 'posted').order('updated_at', { ascending: false }).limit(1),
    admin.from('business_photos').select('created_at').eq('business_id', businessId).neq('source', 'gbp').order('created_at', { ascending: false }).limit(1),
    admin.from('business_posts').select('id', { count: 'exact', head: true }).eq('business_id', businessId).eq('status', 'draft').lt('created_at', twoDaysAgo),
    admin.from('business_videos').select('id', { count: 'exact', head: true }).eq('business_id', businessId).eq('status', 'ready').lt('updated_at', twoDaysAgo),
  ])
  const all = reviews ?? []
  const days = (iso?: string | null) => (iso ? Math.floor((now - new Date(iso).getTime()) / DAY) : null)
  const ago = (d: number | null, what: string) => (d == null ? `No ${what} yet` : d === 0 ? `Last ${what} today` : `Last ${what} ${d} day${d === 1 ? '' : 's'} ago`)
  const lastPost = days(posts?.[0]?.published_at)
  const lastVideo = days(videos?.[0]?.updated_at)
  const lastPhoto = days(photos?.[0]?.created_at)
  const lastReview = days(all[0]?.review_created_at)
  const month = all.filter((r) => now - new Date(r.review_created_at).getTime() <= 30 * DAY).length
  const recentText = all.filter((r) => r.review_created_at >= since90 && String(r.text).trim())
  const kwPct = recentText.length && keywords.length ? Math.round((recentText.filter((r) => keywords.some((k) => usesKeyword(String(r.text), k))).length / recentText.length) * 100) : null
  const unreplied = all.filter((r) => !r.reply_text || r.reply_source === 'draft')
  const unrepliedPct = all.length ? Math.round((unreplied.length / all.length) * 1000) / 10 : 0
  const rating = b?.google_rating != null ? Number(b.google_rating) : all.length ? all.reduce((a, r) => a + r.rating, 0) / all.length : null
  const oldReplyDrafts = all.filter((r) => r.reply_source === 'draft' && r.review_created_at < twoDaysAgo).length

  // From Google: photos / videos on the profile, social links
  let gPhotos: number | null = null
  let gVideos: number | null = null
  let socials: { name: string; linked: boolean }[] | null = null
  try {
    const { token, conn } = await accessTokenFor(admin, businessId)
    if (conn.location_name) {
      const [media, attrs] = await Promise.allSettled([
        conn.account_name
          ? (async () => {
              const items: Any[] = []
              let page = ''
              for (let i = 0; i < 10; i++) {
                const r = await gbp(token, `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}/media?pageSize=100${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`)
                items.push(...((r.mediaItems ?? []) as Any[]))
                page = r.nextPageToken ?? ''
                if (!page) break
              }
              return { mediaItems: items }
            })()
          : Promise.reject(new Error('no account')),
        gbp(token, `${INFO}/${conn.location_name}/attributes`),
      ])
      if (media.status === 'fulfilled') {
        const items = (media.value.mediaItems ?? []) as Any[]
        gVideos = items.filter((m) => m.mediaFormat === 'VIDEO').length
        gPhotos = items.filter((m) => m.mediaFormat !== 'VIDEO').length
      }
      if (attrs.status === 'fulfilled') {
        const set = new Set(((attrs.value.attributes ?? []) as Any[]).filter((a) => a.uriValues?.[0]?.uri).map((a) => String(a.name).split('/').pop()))
        socials = SOCIALS.map((x) => ({ name: x.name, linked: set.has(x.id) }))
      }
    }
  } catch {
    // Google not connected: those rules show as unknown
  }
  const missingSocials = socials?.filter((x) => !x.linked).map((x) => x.name) ?? []
  const waiting = (postDrafts ?? 0) + (videoReady ?? 0) + oldReplyDrafts
  const fmt = (n: number) => (Math.round(n * 100) / 100).toString()

  // done: true / false / null (can't tell yet)
  const list = [
    { key: 'keywords', title: 'Reviews with keywords', done: kwPct == null ? null : kwPct > 50, status: kwPct == null ? 'Not enough reviews or keywords yet' : `${kwPct}% of recent reviews use your keywords`, todo: 'Get more than half of new reviews to mention your keywords — review requests suggest a review that uses them.', link: '/messaging' },
    { key: 'post', title: 'A Google post every week', done: lastPost != null && lastPost <= 7, status: ago(lastPost, 'post'), todo: 'Publish a Google post — at least one a week.', link: '/automation/posting' },
    { key: 'video', title: 'A video every 2 weeks', done: lastVideo != null && lastVideo <= 14, status: ago(lastVideo, 'video'), todo: 'Post a new video — at least one every 2 weeks.', link: '/automation/videos' },
    { key: 'review', title: 'A new review every week', done: lastReview != null && lastReview <= 7, status: ago(lastReview, 'review'), todo: 'Send review requests so a new review comes in every week.', link: '/messaging' },
    { key: 'photo', title: 'New photos every 2 weeks', done: lastPhoto != null && lastPhoto <= 14, status: ago(lastPhoto, 'photo upload'), todo: 'Upload new photos — at least every 2 weeks.', link: '/automation/images' },
    { key: 'replies', title: 'Reply to reviews (under 5% unreplied)', done: all.length ? unrepliedPct <= 5 : null, status: all.length ? `${unreplied.length} of ${all.length} reviews without a reply (${unrepliedPct}%)` : 'No reviews yet', todo: 'Reply to the unanswered reviews — ready-made replies are on Profile optimization.', link: '/business/optimize#replies' },
    { key: 'rating', title: 'Overall Google rating above 4.6', done: rating == null ? null : rating > 4.6, status: rating == null ? 'No rating yet' : `Rating ${fmt(rating)}/5`, todo: 'Ask happy customers for reviews to lift the rating above 4.6.', link: '/messaging' },
    { key: 'frequency', title: '5 reviews a month', done: month >= 5, status: `${month} review${month === 1 ? '' : 's'} in the last 30 days`, todo: `Get ${Math.max(0, 5 - month)} more review${5 - month === 1 ? '' : 's'} this month — send review requests.`, link: '/messaging' },
    { key: 'images', title: 'More than 20 images on Google', done: gPhotos == null ? null : gPhotos > 20, status: gPhotos == null ? 'Connect Google to check' : `${gPhotos} images on Google`, todo: `Upload ${gPhotos == null ? 'more' : Math.max(1, 21 - gPhotos)} more image${gPhotos != null && 21 - gPhotos === 1 ? '' : 's'} to Google.`, link: '/automation/images' },
    { key: 'gbpVideos', title: 'At least 3 videos on Google', done: gVideos == null ? null : gVideos >= 3, status: gVideos == null ? 'Connect Google to check' : `${gVideos} video${gVideos === 1 ? '' : 's'} on Google`, todo: `Add ${gVideos == null ? 'more' : Math.max(1, 3 - gVideos)} more video${gVideos != null && 3 - gVideos === 1 ? '' : 's'} to Google.`, link: '/automation/videos' },
    { key: 'socials', title: 'Social profiles linked (Facebook, Instagram, YouTube, LinkedIn)', done: socials == null ? null : missingSocials.length === 0, status: socials == null ? 'Connect Google to check' : missingSocials.length ? `Not linked: ${missingSocials.join(', ')}` : 'All linked', todo: `Add the ${missingSocials.join(', ') || 'social'} link${missingSocials.length === 1 ? '' : 's'} to Google.`, link: '/business/optimize#social' },
    { key: 'waiting', title: 'Nothing waiting on you for more than 2 days', done: waiting === 0, status: waiting ? [postDrafts ? `${postDrafts} post${postDrafts === 1 ? '' : 's'} to approve` : '', videoReady ? `${videoReady} video${videoReady === 1 ? '' : 's'} to approve` : '', oldReplyDrafts ? `${oldReplyDrafts} repl${oldReplyDrafts === 1 ? 'y' : 'ies'} to approve` : ''].filter(Boolean).join(', ') + ' — over 2 days' : 'Nothing waiting', todo: 'Approve or reject what is waiting.', link: postDrafts ? '/automation/posting' : videoReady ? '/automation/videos' : '/business/optimize#replies' },
  ]
  return { tasks: list, done: list.filter((t) => t.done === true).length, total: list.length }
}

/* ---------------- description ---------------- */

async function description(admin: SupabaseClient, businessId: string, refresh: boolean) {
  const loc = await location(admin, businessId)
  if (!loc) return { connected: false }
  const l = await gbp(loc.token, `${INFO}/${loc.name}?readMask=title,profile,categories,serviceItems,storefrontAddress`)
  const current = String(l.profile?.description ?? '')
  const { profile, keywords } = await keywordsFor(admin, businessId)
  const { data: b } = await admin.from('businesses').select('optimize').eq('id', businessId).single()
  const opt = (b?.optimize as Any) ?? {}
  const ok = !!current && keywords.slice(0, 3).some((k) => usesKeyword(current, k))

  let suggested = String(opt.description?.text ?? '')
  // A saved text that an earlier version chopped at the limit is written again
  if (!suggested || refresh || isChopped(suggested)) {
    const cats = [l.categories?.primaryCategory?.displayName, ...((l.categories?.additionalCategories ?? []) as Any[]).map((c) => c.displayName)].filter(Boolean)
    const services = ((l.serviceItems ?? []) as Any[])
      .map((s) => s.freeFormServiceItem?.label?.displayName ?? s.structuredServiceItem?.description ?? '')
      .filter(Boolean)
      .slice(0, 30)
    const city = String(l.storefrontAddress?.locality ?? '')
    suggested = await groq(
        { admin, businessId, work: 'Google profile' },
      [
        `Write the Google Business Profile description for "${l.title}"${city ? ` in ${city}` : ''}.`,
        cats.length ? `Categories: ${cats.join(', ')}` : '',
        services.length ? `Services: ${services.join(', ')}` : '',
        current ? `Current description (keep its facts, improve it): ${current}` : '',
        keywords.length ? `Search keywords: ${keywords.join(', ')}` : '',
        profileLines(profile),
        `Rules: 85 to 105 words (550 to 690 characters), 2 or 3 short paragraphs, whole sentences, plain text. Include ${keywords.length ? `at least 3 of the search keywords word for word (start with "${keywords[0]}") and ` : ''}the city naturally.`,
        'Say what the business does, who it is for and why choose it. Only facts given above — no made-up awards, years, numbers or prices.',
        'Google does not allow links, phone numbers, emails, offers, ALL CAPS or emojis in the description. Reply with the description only.',
      ]
        .filter(Boolean)
        .join('\n'),
      1200,
      0.6,
    )
    const tidy = (x: string) => x.replace(/^["']|["']$/g, '').trim()
    suggested = tidy(suggested)
    if (suggested.length > DESCRIPTION_AIM) {
      // Too long: ask for a shorter one, and if it still is, keep only whole sentences
      const again = tidy(
        await groq(
        { admin, businessId, work: 'Google profile' },
          `This Google Business Profile description has ${suggested.length} characters, too many. Rewrite it in 75 to 90 words, at most 650 characters, 2 short paragraphs, whole sentences. Keep its facts${keywords.length ? `, the words "${keywords.slice(0, 3).join('", "')}" where they are used` : ''} and its wording, drop the least important details, add nothing. Reply with the description only.\n\n${suggested.slice(0, 3000)}`,
          1200,
          0.3,
        ).catch(() => ''),
      )
      suggested = wholeSentences(again.length >= 200 && again.length < suggested.length ? again : suggested, DESCRIPTION_AIM)
    }
    await saveOptimize(admin, businessId, { description: { text: suggested, at: new Date().toISOString() }, descriptionOk: ok })
  } else if (opt.descriptionOk !== ok) await saveOptimize(admin, businessId, { descriptionOk: ok })
  return { connected: true, current, suggested, keywords, ok }
}

/* ---------------- attributes ---------------- */

async function attributes(admin: SupabaseClient, businessId: string) {
  const loc = await location(admin, businessId)
  if (!loc) return { connected: false }
  const id = loc.name // locations/123
  const meta: Any[] = []
  let page = ''
  for (let i = 0; i < 5; i++) {
    // With parent set, Google rejects languageCode / regionCode / categoryName / showAll ("Request contains an invalid argument")
    const r = await gbp(loc.token, `${INFO}/attributes?parent=${id}&pageSize=200${page ? `&pageToken=${page}` : ''}`)
    meta.push(...((r.attributeMetadata ?? []) as Any[]))
    page = r.nextPageToken ?? ''
    if (!page) break
  }
  const cur = await gbp(loc.token, `${INFO}/${id}/attributes`)
  const values = new Map<string, Any>(((cur.attributes ?? []) as Any[]).map((a) => [String(a.name), a]))
  const usable = meta.filter((m) => !m.deprecated)
  const toggles = usable
    .filter((m) => m.valueType === 'BOOL')
    .map((m) => ({ id: String(m.parent), label: String(m.displayName ?? m.parent), group: String(m.groupDisplayName ?? ''), value: values.get(m.parent)?.values?.[0] ?? null }))
  const links = usable
    .filter((m) => m.valueType === 'URL')
    .map((m) => ({ id: String(m.parent), label: String(m.displayName ?? m.parent), value: String(values.get(m.parent)?.uriValues?.[0]?.uri ?? '') }))
  const answered = toggles.filter((t) => t.value != null).length + links.filter((l) => l.value).length
  const total = toggles.length + links.length
  await saveOptimize(admin, businessId, { attributesPct: total ? Math.round((answered / total) * 100) : null })
  return { connected: true, toggles, links }
}

async function saveAttributes(admin: SupabaseClient, businessId: string, input: Record<string, boolean | string | null>) {
  const loc = await location(admin, businessId)
  if (!loc) throw new Error('Connect Google first')
  const names = Object.keys(input).filter((k) => /^attributes\/[a-z0-9_]+$/i.test(k))
  if (!names.length) return { ok: true }
  const attrs = names
    .map((n) => {
      const v = input[n]
      if (typeof v === 'boolean') return { name: n, valueType: 'BOOL', values: [v] }
      const uri = String(v ?? '').trim()
      if (!uri) return null // left out of the list but in the mask = removed on Google
      return { name: n, valueType: 'URL', uriValues: [{ uri: /^https?:\/\//i.test(uri) ? uri : `https://${uri}` }] }
    })
    .filter(Boolean)
  await gbp(loc.token, `${INFO}/${loc.name}/attributes?attributeMask=${encodeURIComponent(names.join(','))}`, {
    method: 'PATCH',
    body: JSON.stringify({ name: `${loc.name}/attributes`, attributes: attrs }),
  })
  return { ok: true }
}

/* ---------------- reviews to flag ---------------- */

async function flags(admin: SupabaseClient, businessId: string, refresh: boolean) {
  const { data: b } = await admin.from('businesses').select('optimize, name').eq('id', businessId).single()
  const opt = (b?.optimize as Any) ?? {}
  const saved: Record<string, string> = refresh ? {} : ((opt.flags as Record<string, string>) ?? {})
  const { data: rows } = await admin
    .from('reviews')
    .select('id, author, author_photo_url, avatar_color, rating, text, review_created_at')
    .eq('business_id', businessId)
    .lte('rating', 3)
    .order('review_created_at', { ascending: false })
    .limit(150)
  const reviews = (rows ?? []).filter((r) => String(r.text).trim())
  const todo = reviews.filter((r) => !(r.id in saved)).slice(0, 60)
  for (let i = 0; i < todo.length; i += 15) {
    const batch = todo.slice(i, i + 15)
    const out = parseJson(
      await groq(
        { admin, businessId, work: 'Google profile' },
        `You check Google reviews of "${b?.name ?? 'a business'}" against Google's review content policy, to find reviews the owner can report for removal.
Reasons Google accepts: ${FLAG_REASONS.join('; ')}.
A review is NOT reportable just because it is negative, unfair or harsh about the service. Only choose a reason when the text clearly fits it: e.g. naming and insulting individual staff = Bullying or harassment; slurs or attacks on a group = Discrimination or hate speech; not about an experience with this business = Off topic; ads, links or repeated text = Spam; swearing = Profanity; phone numbers, addresses or other private details of a person = Personal information; written by a competitor or ex-employee = Conflict of interest.
Reviews:
${batch.map((r, n) => `${n + 1}. (${r.rating}★) ${String(r.text).replace(/\s+/g, ' ').slice(0, 700)}`).join('\n')}
Reply with JSON only: {"results": [{"n": 1, "reason": "one of the reasons above, or none"}]}`,
        1500,
        0.1,
      ),
    )
    const results = (out?.results ?? []) as Any[]
    batch.forEach((r, n) => {
      const hit = results.find((x) => Number(x.n) === n + 1)
      const reason = FLAG_REASONS.find((f) => f.toLowerCase() === String(hit?.reason ?? '').toLowerCase()) ?? ''
      saved[r.id] = reason
    })
  }
  if (todo.length || refresh) await saveOptimize(admin, businessId, { flags: saved })
  return {
    reviews: reviews.filter((r) => saved[r.id]).map((r) => ({ ...r, reason: saved[r.id] })),
    pending: reviews.filter((r) => !(r.id in saved)).length,
  }
}

/* ---------------- replies ---------------- */

async function replies(admin: SupabaseClient, businessId: string) {
  const { data: b } = await admin.from('businesses').select('optimize').eq('id', businessId).single()
  const ignored = new Set<string>(((b?.optimize as Any)?.ignoredReplies ?? []) as string[])
  const { data: rows } = await admin
    .from('reviews')
    .select('id, business_id, author, author_photo_url, avatar_color, rating, text, review_created_at, reply_text, reply_source')
    .eq('business_id', businessId)
    .or('reply_text.is.null,reply_source.eq.draft')
    .order('review_created_at', { ascending: false })
    .limit(100)
  const open = (rows ?? []).filter((r) => !ignored.has(r.id))
  // Write replies for the newest 5 without one (each AI call takes a few seconds); "Load more" calls again for the next 5
  const need = open.filter((r) => !r.reply_text).slice(0, 5)
  await Promise.all(
    need.map(async (r) => {
      try {
        const text = await draftReply(admin, r)
        await admin.from('reviews').update({ reply_text: text, reply_source: 'draft' }).eq('id', r.id)
        r.reply_text = text
        r.reply_source = 'draft'
      } catch (e) {
        console.error('optimize reply', r.id, String(e))
      }
    }),
  )
  return {
    reviews: open.filter((r) => r.reply_text).map(({ business_id: _b, reply_source: _s, ...r }) => r),
    waiting: open.filter((r) => !r.reply_text).length,
  }
}

/* ---------------- onboarding: categories ---------------- */

async function categories(admin: SupabaseClient, businessId: string) {
  const loc = await location(admin, businessId)
  if (!loc) return { connected: false }
  const l = await gbp(loc.token, `${INFO}/${loc.name}?readMask=title,categories,storefrontAddress,profile`)
  const cur = [l.categories?.primaryCategory, ...((l.categories?.additionalCategories ?? []) as Any[])].filter(Boolean).map((c: Any) => ({ name: String(c.name), displayName: String(c.displayName ?? c.name) }))
  const { keywords, profile } = await keywordsFor(admin, businessId)
  const out = parseJson(
    await groq(
        { admin, businessId, work: 'Google profile' },
      [
        `Business: "${l.title}". Current Google categories: ${cur.map((c) => c.displayName).join(', ') || 'none'}.`,
        l.profile?.description ? `About: ${String(l.profile.description).slice(0, 600)}` : '',
        keywords.length ? `Keywords it wants to rank for: ${keywords.join(', ')}` : '',
        profileLines(profile),
        'Suggest up to 6 Google Business Profile category names (as Google writes them, e.g. "Internet marketing service", "Marketing agency"), the best primary one first.',
        'Only categories that truly describe what the business is — fewer is better. Reply with a JSON array of strings only.',
      ]
        .filter(Boolean)
        .join('\n'),
      500,
      0.2,
    ),
  )
  const names = (Array.isArray(out) ? out : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 6)
  // Turn each name into a real Google category (categories/gcid:…)
  const region = String(l.storefrontAddress?.regionCode ?? 'IN')
  const found: { name: string; displayName: string }[] = []
  for (const n of names) {
    try {
      const list = await findCategories(loc.token, region, n)
      const hit = list.find((c) => c.name.toLowerCase() === n.toLowerCase()) ?? list[0]
      if (hit && !found.some((f) => f.name === hit.id)) found.push({ name: hit.id, displayName: hit.name })
    } catch (e) {
      console.error('category search', n, String(e))
      // skip names Google doesn't know
    }
  }
  // Keep the current primary first unless the AI's first pick differs and is a real category
  const recommended = found.length ? found : cur
  return { connected: true, current: cur, recommended }
}

async function saveCategories(admin: SupabaseClient, businessId: string, list: { name: string }[]) {
  const loc = await location(admin, businessId)
  if (!loc) throw new Error('Connect Google first')
  const clean = list.filter((c) => /^(categories\/)?gcid:/.test(String(c.name))).slice(0, 10)
  if (!clean.length) throw new Error('Choose at least one category')
  const [primary, ...rest] = clean
  await gbp(loc.token, `${INFO}/${loc.name}?updateMask=categories`, {
    method: 'PATCH',
    body: JSON.stringify({ categories: { primaryCategory: { name: primary.name }, additionalCategories: rest.map((c) => ({ name: c.name })) } }),
  })
  return { ok: true }
}

/* ---------------- services ---------------- */

/** How many services a profile should have on Google: the core services, programmes / features, and each target
 *  keyword with its area as a service of its own (e.g. "Montessori school in Jayanagar Bangalore"), each described. */
const SERVICES_TARGET = 50
const SERVICES_PER_RUN = 40

type SuggestedService = { label: string; description: string }
/** Saved suggestions: older ones were plain names. */
const asSuggested = (x: unknown): SuggestedService | null =>
  typeof x === 'string' ? (x.trim() ? { label: x.trim(), description: '' } : null) : x && typeof (x as Any).label === 'string' ? { label: String((x as Any).label).trim(), description: String((x as Any).description ?? '').trim() } : null

/** Current Google services (with names) and the services worth adding — with a description each — up to SERVICES_TARGET. */
async function services(admin: SupabaseClient, businessId: string, refresh = false) {
  const loc = await location(admin, businessId)
  if (!loc) return { connected: false }
  const l = await gbp(loc.token, `${INFO}/${loc.name}?readMask=title,categories,serviceItems,profile,storefrontAddress`)
  const cats = [l.categories?.primaryCategory, ...((l.categories?.additionalCategories ?? []) as Any[])].filter(Boolean) as Any[]
  const types = new Map<string, { id: string; name: string; category: string }>()
  for (const c of cats) for (const t of (c.serviceTypes ?? []) as Any[]) if (t.serviceTypeId) types.set(String(t.serviceTypeId), { id: String(t.serviceTypeId), name: String(t.displayName ?? ''), category: String(c.displayName ?? '') })
  const current = ((l.serviceItems ?? []) as Any[])
    .map((x) =>
      x.freeFormServiceItem
        ? { label: String(x.freeFormServiceItem.label?.displayName ?? ''), serviceTypeId: null as string | null }
        : { label: types.get(String(x.structuredServiceItem?.serviceTypeId ?? ''))?.name ?? String(x.structuredServiceItem?.serviceTypeId ?? ''), serviceTypeId: String(x.structuredServiceItem?.serviceTypeId ?? '') },
    )
    .filter((x) => x.label)
  const have = new Set(current.map((c) => c.label.toLowerCase()))

  const { data: b } = await admin.from('businesses').select('optimize').eq('id', businessId).single()
  const opt = (b?.optimize as Any) ?? {}
  let list: SuggestedService[] = (Array.isArray(opt.services?.suggested) ? opt.services.suggested : []).map(asSuggested).filter(Boolean) as SuggestedService[]
  // Old saved suggestions (names only, at most 8) are written again in the new form
  const old = list.length > 0 && list.every((x) => !x.description)
  const want = Math.min(SERVICES_PER_RUN, Math.max(0, SERVICES_TARGET - current.length))
  if ((!opt.services || refresh || old) && want > 0) {
    const { keywords, profile } = await keywordsFor(admin, businessId)
    const a = (l.storefrontAddress ?? {}) as Any
    const area = [a.sublocality, a.locality].filter(Boolean).join(', ')
    const out = parseJson(
      await groq(
        { admin, businessId, work: 'Google profile' },
        [
          `Business: "${l.title}"${area ? ` in ${area}` : ''}. Google categories: ${cats.map((c) => c.displayName).join(', ') || 'none'}.`,
          l.profile?.description ? `About: ${String(l.profile.description).slice(0, 750)}` : '',
          `Services on Google now (${current.length}): ${current.map((c) => c.label).join(', ') || 'none'}.`,
          `Google's own service names for these categories (only for wording): ${[...types.values()].map((t) => t.name).join(', ') || 'none'}.`,
          keywords.length ? `Target keywords: ${keywords.join(', ')}` : '',
          profileLines(profile),
          `Write ${want} Google Business Profile services this business offers that are not on Google yet, made of:`,
          '1) its core services (e.g. Preschool, Daycare, Kindergarten);',
          `2) each target keyword written as a service with the area or city${area ? ` (${area})` : ''}, in natural words — e.g. keyword "montessori school near me" → "Montessori School in Jayanagar Bangalore", "best preschool in hassan" → "Best Preschool in Hassan"; a few variations of each keyword are fine;`,
          '3) its programmes, features and steps that the description shows (e.g. Early Literacy and Numeracy Program, School Readiness Program, Admission Consultation, Campus Tour).',
          'Never add activities, classes, sports, music or extras that the description and keywords don’t show — on Google they would be false. Use Google’s names only when they match exactly what the business offers.',
          'Names: 2–7 words, Title Case, no duplicates, nothing already on Google. For each, a description: 1–2 sentences, at most 250 characters, what the customer gets there, using the service’s keyword naturally; no prices, phone numbers, links or made-up facts.',
          'Reply with a JSON array only: [{"name": "…", "description": "…"}] — [] if nothing is missing.',
        ]
          .filter(Boolean)
          .join('\n'),
        6000,
        0.3,
      ),
    )
    const seen = new Set(have)
    list = []
    for (const x of Array.isArray(out) ? out : []) {
      const label = String((x as Any)?.name ?? (x as Any)?.label ?? x ?? '').trim().slice(0, 120)
      if (!label || seen.has(label.toLowerCase())) continue
      seen.add(label.toLowerCase())
      list.push({ label, description: String((x as Any)?.description ?? '').trim().slice(0, SVC_DESC_MAX) })
      if (list.length >= want) break
    }
    await saveOptimize(admin, businessId, { services: { suggested: list, at: new Date().toISOString() } })
  }
  const byName = new Map([...types.values()].map((t) => [t.name.toLowerCase(), t.id]))
  const suggested = list.filter((n) => !have.has(n.label.toLowerCase())).map((n) => ({ ...n, serviceTypeId: byName.get(n.label.toLowerCase()) ?? null }))
  return { connected: true, current, suggested, target: SERVICES_TARGET, optimized: current.length >= SERVICES_TARGET || (current.length > 0 && suggested.length === 0) }
}

/** Remove services (by name) and add new ones; Google replaces the whole list. */
async function saveServices(admin: SupabaseClient, businessId: string, remove: string[], add: { label: string; serviceTypeId?: string | null; description?: string }[]) {
  const loc = await location(admin, businessId)
  if (!loc) throw new Error('Connect Google first')
  const l = await gbp(loc.token, `${INFO}/${loc.name}?readMask=categories,serviceItems`)
  const cats = [l.categories?.primaryCategory, ...((l.categories?.additionalCategories ?? []) as Any[])].filter(Boolean) as Any[]
  const names = new Map<string, string>()
  for (const c of cats) for (const t of (c.serviceTypes ?? []) as Any[]) if (t.serviceTypeId) names.set(String(t.serviceTypeId), String(t.displayName ?? ''))
  const label = (x: Any) => (x.freeFormServiceItem ? String(x.freeFormServiceItem.label?.displayName ?? '') : names.get(String(x.structuredServiceItem?.serviceTypeId ?? '')) ?? '')
  const gone = new Set(remove.map((r) => r.toLowerCase()))
  const items = ((l.serviceItems ?? []) as Any[]).filter((x) => !gone.has(label(x).toLowerCase()))
  const have = new Set(items.map((x) => label(x).toLowerCase()))
  const primary = String(l.categories?.primaryCategory?.name ?? '')
  for (const a of add) {
    const n = String(a.label ?? '').trim().slice(0, 140)
    if (!n || have.has(n.toLowerCase())) continue
    have.add(n.toLowerCase())
    const d = String(a.description ?? '').trim().slice(0, SVC_DESC_MAX)
    if (a.serviceTypeId && names.has(a.serviceTypeId)) items.push({ structuredServiceItem: { serviceTypeId: a.serviceTypeId, ...(d ? { description: d } : {}) } })
    else if (primary) items.push({ freeFormServiceItem: { category: primary, label: { displayName: n, ...(d ? { description: d } : {}), languageCode: 'en' } } })
  }
  await gbp(loc.token, `${INFO}/${loc.name}?updateMask=serviceItems`, { method: 'PATCH', body: JSON.stringify({ serviceItems: items }) })
  // Added ones leave the suggestions
  const { data: b } = await admin.from('businesses').select('optimize').eq('id', businessId).single()
  const sug = (((b?.optimize as Any)?.services?.suggested ?? []) as unknown[]).map(asSuggested).filter((n): n is SuggestedService => !!n && !have.has(n.label.toLowerCase()))
  await saveOptimize(admin, businessId, { services: { suggested: sug, at: new Date().toISOString() } })
  return { ok: true }
}

/* ---------------- service descriptions ---------------- */

const SVC_DESC_MAX = 300 // Google's limit for a service description

/** Every service with its description on Google, and a suggested one for those without (cached until refresh). */
async function serviceDescriptions(admin: SupabaseClient, businessId: string, refresh = false) {
  const loc = await location(admin, businessId)
  if (!loc) return { connected: false }
  const l = await gbp(loc.token, `${INFO}/${loc.name}?readMask=title,categories,serviceItems,profile,storefrontAddress`)
  const cats = [l.categories?.primaryCategory, ...((l.categories?.additionalCategories ?? []) as Any[])].filter(Boolean) as Any[]
  const names = new Map<string, string>()
  for (const c of cats) for (const t of (c.serviceTypes ?? []) as Any[]) if (t.serviceTypeId) names.set(String(t.serviceTypeId), String(t.displayName ?? ''))
  const items = ((l.serviceItems ?? []) as Any[])
    .map((x) =>
      x.freeFormServiceItem
        ? { label: String(x.freeFormServiceItem.label?.displayName ?? ''), description: String(x.freeFormServiceItem.label?.description ?? '') }
        : { label: names.get(String(x.structuredServiceItem?.serviceTypeId ?? '')) ?? '', description: String(x.structuredServiceItem?.description ?? '') },
    )
    .filter((x) => x.label)

  const { data: b } = await admin.from('businesses').select('optimize').eq('id', businessId).single()
  const cache = { ...(((b?.optimize as Any)?.serviceDesc ?? {}) as Record<string, string>) }
  const need = items.filter((x) => !x.description && (refresh || !cache[x.label]))
  if (need.length) {
    const { keywords, profile } = await keywordsFor(admin, businessId)
    const city = String(l.storefrontAddress?.locality ?? '')
    const out = parseJson(
      await groq(
        { admin, businessId, work: 'Google profile' },
        [
          `Business: "${l.title}"${city ? ` in ${city}` : ''}. Google categories: ${cats.map((c) => c.displayName).join(', ')}.`,
          l.profile?.description ? `About: ${String(l.profile.description).slice(0, 600)}` : '',
          keywords.length ? `Keywords it wants to rank for: ${keywords.join(', ')}` : '',
          profileLines(profile, 'service_descriptions'),
          `Write a Google Business Profile service description for each service below: 1–2 sentences, at most ${SVC_DESC_MAX - 50} characters, plain text, what the customer gets. Use one of the keywords where it fits naturally. No prices, phone numbers, links or made-up facts.`,
          'Reply with a JSON object {"service name": "description"} only.',
          JSON.stringify(need.map((x) => x.label)),
        ]
          .filter(Boolean)
          .join('\n'),
        2500,
        0.5,
      ),
    )
    if (out && typeof out === 'object' && !Array.isArray(out)) for (const [k, v] of Object.entries(out)) cache[k] = String(v).trim().slice(0, SVC_DESC_MAX)
    await saveOptimize(admin, businessId, { serviceDesc: cache })
  }
  const list = items.map((x) => ({ ...x, suggested: x.description ? '' : (cache[x.label] ?? '') }))
  return { connected: true, items: list, allDone: list.length > 0 && list.every((x) => x.description) }
}

/** Set descriptions by service name; other services are left as they are. */
async function saveServiceDescriptions(admin: SupabaseClient, businessId: string, edits: { label: string; description: string }[]) {
  const loc = await location(admin, businessId)
  if (!loc) throw new Error('Connect Google first')
  const l = await gbp(loc.token, `${INFO}/${loc.name}?readMask=categories,serviceItems`)
  const cats = [l.categories?.primaryCategory, ...((l.categories?.additionalCategories ?? []) as Any[])].filter(Boolean) as Any[]
  const names = new Map<string, string>()
  for (const c of cats) for (const t of (c.serviceTypes ?? []) as Any[]) if (t.serviceTypeId) names.set(String(t.serviceTypeId), String(t.displayName ?? ''))
  const want = new Map(edits.map((e) => [String(e.label).toLowerCase(), String(e.description ?? '').trim().slice(0, SVC_DESC_MAX)]))
  let changed = 0
  const items = ((l.serviceItems ?? []) as Any[]).map((x) => {
    const label = x.freeFormServiceItem ? String(x.freeFormServiceItem.label?.displayName ?? '') : names.get(String(x.structuredServiceItem?.serviceTypeId ?? '')) ?? ''
    const d = want.get(label.toLowerCase())
    if (d == null) return x
    changed++
    return x.freeFormServiceItem
      ? { ...x, freeFormServiceItem: { ...x.freeFormServiceItem, label: { ...x.freeFormServiceItem.label, description: d } } }
      : { ...x, structuredServiceItem: { ...x.structuredServiceItem, description: d } }
  })
  if (!changed) throw new Error('Those services are no longer on Google')
  await gbp(loc.token, `${INFO}/${loc.name}?updateMask=serviceItems`, { method: 'PATCH', body: JSON.stringify({ serviceItems: items }) })
  return { ok: true, changed }
}

/* ---------------- Train Local Octo ---------------- */

/** "Next" on a new note: the owner's words turned into a clear instruction for the AI writer of that area. */
async function trainingReview(admin: SupabaseClient, businessId: string, area: string, text: string) {
  const what = TRAINING_AREAS[area as keyof typeof TRAINING_AREAS] ?? 'all writing'
  const note = String(text ?? '').trim().slice(0, 2000)
  if (!note) throw new Error('Write the instruction first')
  const { data: b } = await admin.from('businesses').select('name').eq('id', businessId).single()
  const out = await groq(
        { admin, businessId, work: 'Google profile' },
    [
      `A business owner ("${b?.name ?? 'a local business'}") wrote this instruction for the AI that writes their ${what}:`,
      `<<<${note}>>>`,
      'Rewrite it as a clear, specific instruction the AI can follow: keep every fact and wish the owner gave, fix spelling and grammar, remove anything vague or contradictory, and keep it short (at most 5 sentences or bullet points).',
      'Do not add facts, offers or promises the owner did not give. Write it as instructions ("Always…", "Never…", "Mention…"). Reply with the instruction only.',
    ].join('\n'),
    600,
    0.3,
  )
  return { suggested: out.replace(/^["'<]+|["'>]+$/g, '').trim().slice(0, 2000) }
}

/** "Website Data": a factual summary of the business from its website (home page + a few inner pages) and Google profile. */
async function trainingWebsite(admin: SupabaseClient, businessId: string) {
  const { data: b } = await admin.from('businesses').select('name, address, website').eq('id', businessId).single()
  let url = String(b?.website ?? '')
  let about = ''
  const loc = await location(admin, businessId)
  if (loc) {
    const l = await gbp(loc.token, `${INFO}/${loc.name}?readMask=title,websiteUri,profile`).catch(() => null)
    if (l?.websiteUri) url = String(l.websiteUri)
    if (l?.profile?.description) about = String(l.profile.description)
  }
  const strip = (html: string) =>
    html
      .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&[a-z#0-9]+;/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const pages: string[] = []
  if (url) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (LocalOctoBot)' }, redirect: 'follow', signal: AbortSignal.timeout(10_000) })
      const html = (await res.text()).slice(0, 600_000)
      pages.push(strip(html).slice(0, 6000))
      // About / services / programs pages on the same site
      const base = new URL(res.url || url)
      const links = [...html.matchAll(/<a\s[^>]*href=["']([^"'#]+)["']/gi)]
        .map((m) => {
          try {
            return new URL(m[1], base)
          } catch {
            return null
          }
        })
        .filter((u): u is URL => !!u && u.host === base.host && /about|service|program|course|academic|facilit|treatment|menu|product|who-we-are|our-/i.test(u.pathname))
      for (const href of [...new Set(links.map((u) => u.href))].slice(0, 3)) {
        const r = await fetch(href, { headers: { 'User-Agent': 'Mozilla/5.0 (LocalOctoBot)' }, signal: AbortSignal.timeout(8000) }).catch(() => null)
        if (r?.ok) pages.push(strip((await r.text()).slice(0, 400_000)).slice(0, 4000))
      }
    } catch (e) {
      console.error('training website', url, String(e))
    }
  }
  if (!pages.length && !about) throw new Error(url ? `Could not read ${url}` : 'No website on the Google profile — add one there, or write the summary yourself')
  const summary = await groq(
        { admin, businessId, work: 'Google profile' },
    [
      `Summarise what this local business is, for an AI that will write its Google posts, review replies, FAQs and website. Business: "${b?.name}", ${b?.address ?? ''}.`,
      about ? `Google profile description: ${about.slice(0, 1200)}` : '',
      ...pages.map((t, i) => `Website page ${i + 1}: ${t}`),
      'Write 2 to 4 factual paragraphs (at most 2,500 characters): what it is and since when, where, who it serves, what it offers (programs / services / products), what makes it different, its approach or philosophy, and any facilities. Use only facts from the text above — no guesses, no prices unless stated, no marketing fluff. Plain text, no headings.',
    ]
      .filter(Boolean)
      .join('\n\n'),
    1500,
    0.2,
  )
  return { summary: summary.trim().slice(0, 4000), url }
}

/* ---------------- handler ---------------- */

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in required' }, 401)
  const input = (await req.json().catch(() => ({}))) as {
    businessId?: string
    action?: string
    refresh?: boolean
    text?: string
    values?: Record<string, boolean | string | null>
    reviewId?: string
    reviewIds?: string[]
    categories?: { name: string }[]
    remove?: string[]
    add?: { label: string; serviceTypeId?: string | null }[]
    items?: { label: string; description: string }[]
    area?: string
    text?: string
  }
  const businessId = input.businessId
  if (!businessId) return json({ error: 'businessId is required' }, 400)
  if (!(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)

  try {
    switch (input.action) {
      case 'summary':
        return json(await summary(admin, businessId))
      case 'description':
        return json(await description(admin, businessId, !!input.refresh))
      case 'website': {
        const { data: b } = await admin.from('businesses').select('website').eq('id', businessId).maybeSingle()
        const loc = await location(admin, businessId)
        let google = ''
        if (loc) google = String((await gbp(loc.token, `${INFO}/${loc.name}?readMask=websiteUri`).catch(() => ({})))?.websiteUri ?? '')
        return json({ connected: !!loc, google, saved: String(b?.website ?? '') })
      }
      case 'save_website': {
        let url = String(input.url ?? '').trim()
        if (!url) return json({ error: 'Add the website address' }, 400)
        if (!/^https?:\/\//i.test(url)) url = `https://${url}`
        try {
          const u = new URL(url)
          if (!u.hostname.includes('.')) throw new Error()
        } catch {
          return json({ error: 'That doesn’t look like a website address' }, 400)
        }
        await admin.from('businesses').update({ website: url }).eq('id', businessId)
        if (input.google) {
          const loc = await location(admin, businessId)
          if (!loc) return json({ error: 'Saved here. Connect Google to put it on the Google profile too.' }, 400)
          await gbp(loc.token, `${INFO}/${loc.name}?updateMask=websiteUri`, { method: 'PATCH', body: JSON.stringify({ websiteUri: url }) })
        }
        return json({ ok: true, url })
      }
      case 'save_description': {
        const text = String(input.text ?? '').trim()
        if (!text) return json({ error: 'The description is empty' }, 400)
        if (text.length > 750) return json({ error: 'Google allows 750 characters at most' }, 400)
        const loc = await location(admin, businessId)
        if (!loc) return json({ error: 'Connect Google first' }, 400)
        await gbp(loc.token, `${INFO}/${loc.name}?updateMask=profile.description`, { method: 'PATCH', body: JSON.stringify({ profile: { description: text } }) })
        const { keywords } = await keywordsFor(admin, businessId)
        // A new description changes what the business offers: the saved service suggestions and service descriptions are
        // cleared, so the next time those steps open they're written again from it
        await saveOptimize(admin, businessId, { descriptionOk: keywords.slice(0, 3).some((k) => usesKeyword(text, k)) || !keywords.length, services: null, serviceDesc: {} })
        return json({ ok: true })
      }
      case 'attributes':
        return json(await attributes(admin, businessId))
      case 'save_attributes':
        return json(await saveAttributes(admin, businessId, input.values ?? {}))
      case 'keyword_ideas':
        return json(await keywordIdeas(admin, businessId, input.city ? String(input.city) : undefined))
      case 'keyword_candidates':
        return json(await keywordCandidates(admin, businessId, !!input.refresh))
      case 'keyword_submit':
        return json(await keywordSubmit(admin, businessId, Array.isArray(input.keywords) ? input.keywords.map(String) : [], Array.isArray(input.later) ? input.later.map(String) : [], input.city ? String(input.city) : ''))
      case 'keyword_more':
        return json(await keywordMore(admin, businessId, input.city ? String(input.city) : undefined))
      case 'keyword_recheck':
        // New Maps scans (no cache) for the scored keywords — agency and "All businesses" logins only (onboarding), as it costs 9 Maps searches each
        if (!(await canOnboard(admin, user.id))) return json({ error: 'Only the agency can recalculate difficulty' }, 403)
        return json(await keywordRecheck(admin, businessId, input.city ? String(input.city) : undefined))
      case 'keyword_city':
        return json(await keywordCity(admin, businessId, String(input.city ?? '')))
      case 'training_review':
        return json(await trainingReview(admin, businessId, String(input.area ?? ''), String(input.text ?? '')))
      case 'training_website':
        return json(await trainingWebsite(admin, businessId))
      case 'tasks':
        return json(await tasks(admin, businessId))
      case 'services':
        return json(await services(admin, businessId, !!input.refresh))
      case 'save_services':
        return json(await saveServices(admin, businessId, (input.remove ?? []).map(String), Array.isArray(input.add) ? input.add : []))
      case 'service_descriptions':
        return json(await serviceDescriptions(admin, businessId, !!input.refresh))
      case 'save_service_descriptions':
        return json(await saveServiceDescriptions(admin, businessId, Array.isArray(input.items) ? input.items : []))
      case 'categories':
        return json(await categories(admin, businessId))
      case 'save_categories':
        return json(await saveCategories(admin, businessId, input.categories ?? []))
      case 'flags':
        return json(await flags(admin, businessId, !!input.refresh))
      case 'replies':
        return json(await replies(admin, businessId))
      case 'ignore_reply':
      case 'ignore_all': {
        const ids = (input.action === 'ignore_reply' ? [input.reviewId] : input.reviewIds ?? []).filter((x): x is string => typeof x === 'string')
        const { data: b } = await admin.from('businesses').select('optimize').eq('id', businessId).single()
        const cur = ((b?.optimize as Any)?.ignoredReplies ?? []) as string[]
        await saveOptimize(admin, businessId, { ignoredReplies: [...new Set([...cur, ...ids])].slice(-500) })
        return json({ ok: true })
      }
      default:
        return json({ error: 'Unknown action' }, 400)
    }
  } catch (e) {
    if (e instanceof GoogleDisconnected) return json({ error: e.message }, 400)
    console.error('optimize', input.action, String(e))
    return json({ error: e instanceof Error ? e.message : 'Something went wrong' }, 500)
  }
})
