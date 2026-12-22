// supabase/functions/site-sync/index.ts
// Website connection: keeps a business's own website up to date (WordPress plugin "Local Octo Connector" or
// localocto.php on an HTML site) — blog articles as real pages, FAQ / reviews / gallery sections.
//  From the website (no login; the connection key is the secret):
//    POST { key, kind: 'wordpress'|'html', siteUrl, endpoint, version, report?, blogBase? }
//      -> 401 not_connected (no such key: disconnected, or the business was deleted)
//      -> { ok, paused: true } while updates are stopped in the app (the site keeps what it has)
//      -> { ok, business, posts[], sections{faq,reviews,gallery,blog}, syncEveryMinutes }
//    endpoint = the site's own address the app calls each hour (planner → pingSites) to start a sync.
//  From the app (signed in, member of the business): { action, businessId, ... }
//    status | create { kind } | set { enabled } | disconnect | sync_now
// Verify JWT: off.
import { adminClient, getUser, isMember } from '../_shared/supabase.ts'
import { json, preflight } from '../_shared/http.ts'
import { pingSite, syncPayload } from '../_shared/siteSync.ts'

// deno-lint-ignore no-explicit-any
type Any = any

const COLS = 'business_id, key, kind, enabled, site_url, endpoint, version, last_sync_at, last_result, last_ping_at, last_ping_error, created_at'

/** A public http(s) address (not a bare IP or localhost) */
function publicUrl(u: unknown): string | null {
  try {
    const x = new URL(String(u ?? ''))
    if (!/^https?:$/.test(x.protocol)) return null
    const h = x.hostname.toLowerCase()
    if (!h.includes('.') || /^[\d.]+$/.test(h) || h.includes(':') || h.endsWith('.local') || h === 'localhost') return null
    return x.href
  } catch {
    return null
  }
}

Deno.serve(async (req) => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = adminClient()
  const input = (await req.json().catch(() => ({}))) as Any

  // ---- From the website ----
  if (input.key && !input.action) {
    const key = String(input.key)
    if (!/^[a-f0-9]{40}$/.test(key)) return json({ error: 'not_connected' }, 401)
    const { data: c } = await admin.from('site_connections').select(COLS).eq('key', key).maybeSingle()
    if (!c) return json({ error: 'not_connected', message: 'This website is not connected to Local Octo (disconnected or removed).' }, 401)
    const patch: Any = {
      last_sync_at: new Date().toISOString(),
      kind: input.kind === 'html' ? 'html' : 'wordpress',
      version: String(input.version ?? '').slice(0, 20) || null,
    }
    const site = publicUrl(input.siteUrl)
    if (site) patch.site_url = site
    const ep = publicUrl(input.endpoint)
    if (ep) patch.endpoint = ep
    if (input.report && typeof input.report === 'object') {
      const r = input.report as Any
      // Only the counts and a short error: what the site did on its last sync
      patch.last_result = {
        created: Number(r.created) || 0,
        updated: Number(r.updated) || 0,
        removed: Number(r.removed) || 0,
        total: Number(r.total) || 0,
        sections: Array.isArray(r.sections) ? r.sections.map(String).slice(0, 20) : [],
        error: r.error ? String(r.error).slice(0, 300) : null,
        at: new Date().toISOString(),
      }
    }
    await admin.from('site_connections').update(patch).eq('business_id', (c as Any).business_id)
    if (!(c as Any).enabled) return json({ ok: true, paused: true, message: 'Updates are stopped in Local Octo.' })
    const base = typeof input.blogBase === 'string' && /^\/[a-z0-9/_-]{0,60}$/i.test(input.blogBase) ? input.blogBase.replace(/\/+$/, '') : '/blog'
    return json(await syncPayload(admin, (c as Any).business_id, base))
  }

  // ---- From the app ----
  const user = await getUser(req, admin)
  if (!user) return json({ error: 'Sign in again' }, 401)
  const businessId = String(input.businessId ?? '')
  if (!businessId || !(await isMember(admin, user.id, businessId))) return json({ error: 'Not allowed' }, 403)
  const row = async () => (await admin.from('site_connections').select(COLS).eq('business_id', businessId).maybeSingle()).data
  try {
    switch (input.action) {
      case 'status':
        return json({ connection: await row() })
      case 'create': {
        const cur = await row()
        if (cur) return json({ connection: cur })
        const bytes = crypto.getRandomValues(new Uint8Array(20))
        const key = [...bytes].map((x) => x.toString(16).padStart(2, '0')).join('')
        const { error } = await admin.from('site_connections').insert({ business_id: businessId, key, kind: input.kind === 'html' ? 'html' : 'wordpress' })
        if (error) throw new Error(error.message.includes('site_connections') ? 'Run the SQL for website connection first' : error.message)
        return json({ connection: await row() })
      }
      case 'set': {
        await admin.from('site_connections').update({ enabled: !!input.enabled }).eq('business_id', businessId)
        const c = await row()
        // Resumed: send the updates now
        if (c?.enabled && c.endpoint) await pingSite(admin, c as Any).catch(() => {})
        return json({ connection: await row() })
      }
      case 'disconnect':
        await admin.from('site_connections').delete().eq('business_id', businessId)
        return json({ connection: null })
      case 'sync_now': {
        const c = await row()
        if (!c) return json({ error: 'Not connected' }, 400)
        if (!c.enabled) return json({ error: 'Updates are stopped. Resume them first.' }, 400)
        if (!c.endpoint) return json({ error: 'The website hasn’t connected yet. Finish the setup on the website first.' }, 400)
        const r = await pingSite(admin, c as Any)
        if (!r.ok) return json({ error: `Couldn’t reach the website: ${r.error}` }, 400)
        return json({ connection: await row() })
      }
      default:
        return json({ error: 'Unknown action' }, 400)
    }
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})
