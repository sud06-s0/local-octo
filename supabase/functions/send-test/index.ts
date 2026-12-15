// supabase/functions/send-test/index.ts
// "Send Test Message" button. Body: { businessId, to, channel } — `to` is a phone number or email,
// `channel` the Messaging tab it was sent from (whatsapp | sms | email); the test goes on that channel only.

import { adminClient, getUser, isMember } from '../_shared/supabase.ts'
import { deliver, type Messaging } from '../_shared/send.ts'
import { json, preflight } from '../_shared/http.ts'
import { testImageUrl } from '../_shared/reviewImage.ts'
import { approvedTemplates, defaultFollowUp } from '../_shared/waTemplates.ts'

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)

  const admin = adminClient()
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in required' }, 401)

  const { businessId, to, channel } = (await req.json().catch(() => ({}))) as { businessId?: string; to?: string; channel?: string }
  const only = channel === 'whatsapp' || channel === 'sms' || channel === 'email' ? channel : undefined
  if (!businessId || !to) return json({ error: 'businessId and to are required' }, 400)
  if (!(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)

  const { data: b } = await admin.from('businesses').select('name, review_link, public_key, messaging, country_code').eq('id', businessId).single()
  if (!b) return json({ error: 'Business not found' }, 404)
  if (!b.review_link) return json({ error: 'Add your Google review link first' }, 400)

  // Same emoji review page customers get (not the Google link directly)
  const appUrl = (Deno.env.get('APP_URL') || 'https://review.localocto.com').replace(/\/+$/, '')
  // Name link (give-review.com/<review_slug>) when it's set and REVIEW_PAGE_URL is the review domain
  const reviewBase = (Deno.env.get('REVIEW_PAGE_URL') || '').replace(/\/+$/, '')
  const { data: sl, error: slErr } = reviewBase ? await admin.from('businesses').select('review_slug').eq('id', businessId).maybeSingle() : { data: null, error: null }
  const slug = slErr ? '' : String(sl?.review_slug ?? '')
  const reviewPageLink = slug ? `${reviewBase}/${slug}` : b.public_key ? `${appUrl}/review?b=${b.public_key}` : b.review_link

  const isEmail = to.includes('@')
  let phone = ''
  if (!isEmail) {
    const digits = to.replace(/\D/g, '')
    phone = digits.length === 10 ? `${b.country_code}${digits}` : digits
  }
  const messaging = (b.messaging ?? {}) as Messaging
  // Same name as the Messaging preview: Owner First Name, else the signed-in user's name, else the business name
  const firstName =
    messaging.ownerFirstName?.trim().split(/\s+/)[0] ||
    (user.user_metadata?.full_name as string | undefined)?.trim().split(/\s+/)[0] ||
    messaging.businessName?.trim() ||
    b.name
  const imageUrl = messaging.personalizedImage ? await testImageUrl(businessId, firstName, messaging.imageDataUrl) : undefined

  const common = {
    admin,
    businessId,
    contactId: null,
    kind: 'test' as const,
    firstName,
    email: isEmail ? to.trim() : '',
    phone,
    businessName: messaging.businessName || b.name,
    messaging,
    link: reviewPageLink,
    // SMS keeps the DLT-approved format (public key link)
    smsLink: b.public_key ? `${appUrl}/review?b=${b.public_key}` : b.review_link,
    only,
  }
  // WhatsApp: first message (text), then the second message with the photo when Personalized Image is on.
  // If the first message has a button that sends the second message, wait for the tap instead.
  let result = await deliver(common)
  const first =
    only === 'whatsapp'
      ? messaging.waMode === 'custom'
        ? (await approvedTemplates(admin, businessId, { initial: messaging.waTemplateId, second: messaging.waSecondTemplateId, followup: messaging.waFollowUpTemplateId })).initial
        : await defaultFollowUp(admin, 'initial')
      : null
  const waitForTap = !!first?.buttons.some((b) => b.action === 'second')
  if (result.ok && imageUrl && only === 'whatsapp' && !waitForTap) {
    const second = await deliver({ ...common, imageUrl })
    if (!second.ok) result = { ...result, error: `Second message (photo): ${second.error ?? 'failed'}` }
  }

  return result.ok
    ? json({ ok: true, channel: (result.channels ?? [result.channel]).join(' + '), warning: result.error })
    : json({ ok: false, error: result.error }, 502)
})
