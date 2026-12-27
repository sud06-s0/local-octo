// supabase/functions/_shared/widgetCheck.ts
// Is a website widget on the client's page? Opens page_url and looks for <… data-localocto="<widget>" data-key="<key>">.
// Used by widget-check ("Check now") and planner (once a day). Results are stored in widget_connections.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

// deno-lint-ignore no-explicit-any
type Any = any

export const WIDGETS = ['faq', 'reviews', 'gallery', 'blog'] as const
/** faq … or 'page:<path>' = the code of one page (src/lib/site/pageCodes.ts) */
export type Widget = string
export const isWidget = (w: unknown): w is Widget => (WIDGETS as readonly string[]).includes(String(w)) || /^page:[a-z0-9][a-z0-9/-]{0,90}$/.test(String(w))

/** A public http(s) address (no localhost / private network addresses), or '' */
export function publicPageUrl(raw: unknown): string {
  let s = String(raw ?? '').trim()
  if (!s) return ''
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`
  try {
    const u = new URL(s)
    if (!/^https?:$/.test(u.protocol)) return ''
    const h = u.hostname.toLowerCase()
    if (!h.includes('.') || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return ''
    if (/^(\d+\.){3}\d+$/.test(h) && /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return ''
    if (h.startsWith('[')) return ''
    u.hash = ''
    return u.href.slice(0, 500)
  } catch {
    return ''
  }
}

/** Looks at the page's HTML. */
export async function inspectPage(url: string, widget: Widget, key: string) {
  let html = ''
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LocalOcto-WidgetCheck/1.0)', Accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(20_000) })
    if (!res.ok) return { status: 'unreachable', detail: `The page answered ${res.status}` }
    html = (await res.text()).slice(0, 3_000_000)
  } catch (e) {
    return { status: 'unreachable', detail: e instanceof Error && e.name === 'TimeoutError' ? 'The page took too long to open' : 'The page could not be opened' }
  }
  const tags = [...html.matchAll(/<[a-z][^>]*\bdata-localocto\s*=\s*["']?([a-z]+)["']?[^>]*>/gi)].map((m) => ({
    widget: m[1].toLowerCase() === 'page' ? `page:${(/\bdata-page\s*=\s*["']?([a-z0-9/-]+)/i.exec(m[0])?.[1] ?? '').toLowerCase()}` : m[1].toLowerCase(),
    key: (/\bdata-key\s*=\s*["']?([a-f0-9]+)/i.exec(m[0])?.[1] ?? '').toLowerCase(),
  }))
  if (tags.some((t) => t.widget === widget && t.key === key)) return { status: 'found', detail: null }
  if (tags.some((t) => t.widget === widget)) return { status: 'wrong_key', detail: 'The widget code on this page has a different business key — copy the code again from this business' }
  const others = [...new Set(tags.filter((t) => t.key === key).map((t) => t.widget))]
  let detail = others.length ? `Found the ${others.join(', ')} widget on this page, but not this one` : 'The widget code is not on this page'
  // Platforms where the code isn't in the page's HTML: the widget confirms itself when the page is opened
  if (/static\.parastorage\.com|wixstatic\.com|_wixCssImports|wix-warmup-data/i.test(html)) detail += ' — on Wix the code sits in a separate frame: open the page once and it confirms itself when it loads'
  else if (/<div id="(root|__next|app)"><\/div>|__NEXT_DATA__|\/_next\/static\//i.test(html)) detail += ' — this site is built in the browser: open the page once and it confirms itself when it loads'
  return { status: 'not_found', detail }
}

/** Checks one row and saves the result. */
export async function checkWidget(admin: SupabaseClient, businessId: string, widget: Widget, url: string, key: string) {
  const r = await inspectPage(url, widget, key)
  const now = new Date().toISOString()
  const patch: Any = { business_id: businessId, widget, page_url: url, check_status: r.status, check_detail: r.detail, checked_at: now, updated_at: now }
  if (r.status === 'found') patch.found_at = now
  await admin.from('widget_connections').upsert(patch, { onConflict: 'business_id,widget' })
  return r
}

/** Daily check (planner, hourly): rows with a page address not checked in the last 20 hours, a few per run. */
export async function checkWidgetsDaily(admin: SupabaseClient) {
  const before = new Date(Date.now() - 20 * 3_600_000).toISOString()
  const { data } = await admin
    .from('widget_connections')
    .select('business_id, widget, page_url, businesses(public_key)')
    .not('page_url', 'is', null)
    .or(`checked_at.is.null,checked_at.lt.${before}`)
    .limit(40)
  let found = 0
  let notFound = 0
  for (const row of (data ?? []) as Any[]) {
    const key = String(row.businesses?.public_key ?? '')
    if (!key) continue
    const r = await checkWidget(admin, row.business_id, row.widget, row.page_url, key).catch(() => ({ status: 'unreachable' }))
    if (r.status === 'found') found++
    else notFound++
  }
  return { checked: (data ?? []).length, found, notFound }
}

/** Connected = code found on the page in the last 2 days, or the widget loaded somewhere in the last 3 days */
export function isConnected(row: Any) {
  const now = Date.now()
  return (!!row.found_at && now - new Date(row.found_at).getTime() < 2 * 86_400_000) || (!!row.loaded_at && now - new Date(row.loaded_at).getTime() < 3 * 86_400_000)
}
