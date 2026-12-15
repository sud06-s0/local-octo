// supabase/functions/ai-reply/index.ts
// Drafts a reply to a Google review. Body: { reviewId, style? }. Returns { text, style } — style = one of the 10
// review & reply styles (Rules); none given → a different one from the last reply.
// The prompt and AI provider live in _shared/replyAi.ts (also used by the Profile optimization page).
import { adminClient, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { draftReplyStyled } from '../_shared/replyAi.ts'

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)

  const admin = adminClient()
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in required' }, 401)

  const { reviewId, style } = (await req.json().catch(() => ({}))) as { reviewId?: string; style?: string }
  if (!reviewId) return json({ error: 'reviewId is required' }, 400)

  const { data: review } = await admin
    .from('reviews')
    .select('business_id, author, rating, text')
    .eq('id', reviewId)
    .maybeSingle()
  if (!review) return json({ error: 'Review not found' }, 404)
  if (!(await isMember(admin, user.id, review.business_id))) return json({ error: 'Not allowed' }, 403)

  try {
    return json(await draftReplyStyled(admin, review, style ? String(style).slice(0, 30) : null))
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
    return json({ error: timedOut ? 'AI took too long to answer (25 s). Please try again.' : e instanceof Error ? e.message : 'AI request failed' }, 502)
  }
})
