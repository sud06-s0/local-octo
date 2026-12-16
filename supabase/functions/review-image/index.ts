// supabase/functions/review-image/index.ts
// Personalised image shown above the WhatsApp/email review request.
//   ?t=<contact token>                 -> business photo + "<FirstName>!"
//   ?t=<contact token>&f=1|2|r         -> the 1st / 2nd follow-up's / old contacts' photo + "<FirstName>!" (first-message photo if not set)
//   ?b=<business id>&n=<name>&s=<sig>  -> signed URL used by "Send Test Message"
// WhatsApp downloads this URL once when the message is sent.

import { adminClient } from '../_shared/supabase.ts'
import { verifyTestSignature } from '../_shared/reviewImage.ts'
import { renderReviewImage } from '../_shared/renderImage.ts'

Deno.serve(async (req) => {
  const url = new URL(req.url)
  const admin = adminClient()
  let photo: string | null = null
  let name = ''
  let gender: string | null = null

  const token = url.searchParams.get('t')
  if (token) {
    if (!/^[a-f0-9]{8,64}$/.test(token)) return new Response('Not found', { status: 404 })
    const { data } = await admin.from('contacts').select('first_name, gender, businesses(messaging)').eq('token', token).maybeSingle()
    if (!data) return new Response('Not found', { status: 404 })
    name = data.first_name
    const useTitle = (data.businesses as unknown as { messaging?: { useTitle?: boolean } })?.messaging?.useTitle !== false
    gender = useTitle ? ((data as { gender?: string }).gender ?? null) : null
    const m = (data.businesses as unknown as { messaging?: Record<string, string | null> })?.messaging ?? {}
    const f = url.searchParams.get('f')
    photo = (f === '1' || f === '2' ? m[`followUpImage${f}`] : f === 'r' ? m.resendImage : null) || m.imageDataUrl || null
  } else {
    const b = url.searchParams.get('b') ?? ''
    const n = url.searchParams.get('n') ?? ''
    const s = url.searchParams.get('s') ?? ''
    if (!/^[0-9a-f-]{36}$/.test(b) || !(await verifyTestSignature(b, n, s))) return new Response('Not found', { status: 404 })
    const { data } = await admin.from('businesses').select('messaging').eq('id', b).maybeSingle()
    if (!data) return new Response('Not found', { status: 404 })
    name = n
    photo = (data.messaging as { imageDataUrl?: string })?.imageDataUrl ?? null
  }

  try {
    const jpeg = await renderReviewImage(photo, name, gender)
    return new Response(new Blob([jpeg as Uint8Array<ArrayBuffer>]), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=300' } })
  } catch (e) {
    console.error('review-image failed', e)
    return new Response('Image error', { status: 500 })
  }
})
