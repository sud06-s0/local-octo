// supabase/functions/widget-check/index.ts
// Website widgets on the client's own website: are they connected? (signed in, member of the business)
//   { action: 'status', businessId }                       -> { rows: widget_connections rows }
//   { action: 'check', businessId, widget, pageUrl? }      -> saves the page address (if given), opens it and looks for
//                                                             the widget code with this business's key -> { row }
//   { action: 'forget', businessId, widget }               -> removes the page address and status for that widget
// The daily check runs in planner (_shared/widgetCheck.ts); widget-data records when a widget loads on a page.
import { adminClient, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { checkWidget, publicPageUrl, WIDGETS, type Widget } from '../_shared/widgetCheck.ts'

// deno-lint-ignore no-explicit-any
type Any = any

const COLS = 'widget, page_url, check_status, check_detail, checked_at, found_at, loaded_at, loaded_url'

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const input = (await req.json().catch(() => ({}))) as Any
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in again' }, 401)
  const businessId = String(input.businessId ?? '')
  if (!businessId || !(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)

  if (input.action === 'status') {
    const { data } = await admin.from('widget_connections').select(COLS).eq('business_id', businessId)
    return json({ rows: data ?? [] })
  }

  const widget = WIDGETS.find((w) => w === input.widget) as Widget | undefined
  if (!widget) return json({ error: 'Unknown widget' }, 400)

  if (input.action === 'forget') {
    await admin.from('widget_connections').update({ page_url: null, check_status: null, check_detail: null, checked_at: null, found_at: null, updated_at: new Date().toISOString() }).eq('business_id', businessId).eq('widget', widget)
    const { data } = await admin.from('widget_connections').select(COLS).eq('business_id', businessId).eq('widget', widget).maybeSingle()
    return json({ row: data })
  }

  if (input.action === 'check') {
    const { data: b } = await admin.from('businesses').select('public_key').eq('id', businessId).maybeSingle()
    const key = String(b?.public_key ?? '')
    if (!key) return json({ error: 'This business has no widget key yet' }, 400)
    let url = ''
    if (input.pageUrl !== undefined) {
      url = publicPageUrl(input.pageUrl)
      if (!url) return json({ error: 'Enter the full page address, e.g. https://www.example.com/faq' }, 400)
    } else {
      const { data: row } = await admin.from('widget_connections').select('page_url').eq('business_id', businessId).eq('widget', widget).maybeSingle()
      url = String(row?.page_url ?? '')
      if (!url) return json({ error: 'Enter the page address where the widget is placed' }, 400)
    }
    await checkWidget(admin, businessId, widget, url, key)
    const { data } = await admin.from('widget_connections').select(COLS).eq('business_id', businessId).eq('widget', widget).maybeSingle()
    return json({ row: data })
  }

  return json({ error: 'Unknown action' }, 400)
})
