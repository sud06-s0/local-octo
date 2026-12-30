// supabase/functions/_shared/onboarding.ts
// Onboarding, server side: what the onboarding function and the hourly planner share.
//   contentOpen     — may posts / videos / FAQs / blogs be made? Not while a new client's onboarding isn't finished.
//                     A business without an onboarding row (every client from before) is always open.
//   pagesNeeded     — Content Map rows whose website page isn't live yet: blogs about them wait (Google posts don't)
//   readLocation / copyOf — the Google profile, and the short copy the rules use
//   startChanges / runChanges — the approved changes go to Google in order: business name first, everything else once
//                     the new name is live. Each is sent → live, or rejected with Google's reason and a task.
//   followUp        — hourly: carries on with changes that are still waiting, and opens blogs for pages that went live
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { accessTokenFor, gbp, GoogleDisconnected } from './gbp.ts'
import { buildChanges, finalCategories, norm, type Approval, type Change, type OnbData, type ProfileCopy, sameHours, type Hour, WEEK, linkFor, phoneDigits, phoneKind, phoneLink } from './onboardingRules.ts'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export const INFO = 'https://mybusinessbusinessinformation.googleapis.com/v1'
const MASK = 'name,title,categories,serviceItems,regularHours,specialHours,moreHours,websiteUri,storefrontAddress,latlng,serviceArea,profile,phoneNumbers,openInfo,metadata'

export async function contentOpen(admin: SupabaseClient, businessId: string): Promise<boolean> {
  // Before the SQL is run there is no table: everything stays open, as before
  const { data, error } = await admin.from('onboardings').select('finished_at').eq('business_id', businessId).maybeSingle()
  return !!error || !data || !!data.finished_at
}
export const CONTENT_CLOSED = 'Finish onboarding first: content can be made after the client’s approval and the launch.'

/** Content Map rows waiting for their website page. */
export async function pagesNeeded(admin: SupabaseClient, businessId: string): Promise<Set<string>> {
  const { data, error } = await admin.from('content_map_rows').select('id').eq('business_id', businessId).eq('page_status', 'needed')
  return new Set(error ? [] : ((data ?? []) as Any[]).map((r) => String(r.id)))
}

/* ---------------- the Google profile ---------------- */

export async function location(admin: SupabaseClient, businessId: string) {
  try {
    const { token, conn } = await accessTokenFor(admin, businessId)
    return conn.location_name ? { token, name: String(conn.location_name) } : null
  } catch (e) {
    if (e instanceof GoogleDisconnected) return null
    throw e
  }
}
export const readLocation = (loc: { token: string; name: string }) => gbp(loc.token, `${INFO}/${loc.name}?readMask=${MASK}`) as Promise<Any>

const cats = (l: Any) => [l.categories?.primaryCategory, ...((l.categories?.additionalCategories ?? []) as Any[])].filter(Boolean) as Any[]
const typesOf = (l: Any) => {
  const m = new Map<string, { name: string; category: string }>()
  for (const c of cats(l)) for (const t of (c.serviceTypes ?? []) as Any[]) if (t.serviceTypeId) m.set(String(t.serviceTypeId), { name: String(t.displayName ?? ''), category: String(c.name) })
  return m
}
export function serviceLabel(x: Any, types: Map<string, { name: string; category: string }>): string {
  if (x.freeFormServiceItem) return String(x.freeFormServiceItem.label?.displayName ?? '')
  const id = String(x.structuredServiceItem?.serviceTypeId ?? '')
  return types.get(id)?.name ?? id.replace(/^job_type_id:/, '').replace(/_/g, ' ')
}
const hm = (t: Any) => `${String(t?.hours ?? 0).padStart(2, '0')}:${String(t?.minutes ?? 0).padStart(2, '0')}`

/** The parts of the saved original that the rules read. place = city / area from Google Maps (often clearer). */
export function copyOf(l: Any, place: { city?: string; area?: string; lat?: number | null; lng?: number | null } = {}): ProfileCopy {
  const a = (l.storefrontAddress ?? {}) as Any
  const types = typesOf(l)
  return {
    title: String(l.title ?? ''),
    categories: cats(l).map((c) => ({ id: String(c.name), name: String(c.displayName ?? '') })),
    services: ((l.serviceItems ?? []) as Any[])
      .map((x) => {
        const id = x.structuredServiceItem?.serviceTypeId ? String(x.structuredServiceItem.serviceTypeId) : null
        const description = String(x.freeFormServiceItem?.label?.description ?? x.structuredServiceItem?.description ?? '')
        return { label: serviceLabel(x, types), description, serviceTypeId: id, categoryId: id ? (types.get(id)?.category ?? '') : String(x.freeFormServiceItem?.category ?? '') }
      })
      .filter((s) => s.label),
    website: String(l.websiteUri ?? ''),
    description: String(l.profile?.description ?? ''),
    address: [...((a.addressLines ?? []) as string[]), a.sublocality, a.locality, a.postalCode].filter(Boolean).join(', '),
    locality: place.city || String(a.locality ?? ''),
    area: place.area || String(a.sublocality ?? ''),
    pin: String(a.postalCode ?? ''),
    phone: String(l.phoneNumbers?.primaryPhone ?? ''),
    hours: ((l.regularHours?.periods ?? []) as Any[]).map((p) => ({ day: String(p.openDay ?? ''), open: hm(p.openTime), close: hm(p.closeTime) === '00:00' ? '24:00' : hm(p.closeTime) })),
    hasHolidayHours: ((l.specialHours?.specialHourPeriods ?? []) as Any[]).length > 0,
    lat: place.lat ?? l.latlng?.latitude ?? null,
    lng: place.lng ?? l.latlng?.longitude ?? null,
  }
}

/* ---------------- tasks ---------------- */

export async function addTasks(admin: SupabaseClient, businessId: string, list: { key: string; title: string; detail?: string; link?: string; days?: number }[]) {
  if (!list.length) return
  const { error } = await admin.from('onboarding_tasks').upsert(
    list.map((t) => ({ business_id: businessId, key: t.key.slice(0, 120), title: t.title.slice(0, 200), detail: (t.detail ?? '').slice(0, 1000), link: t.link ?? '/business', due_on: new Date(Date.now() + (t.days ?? 0) * 86_400_000).toISOString().slice(0, 10) })),
    { onConflict: 'business_id,key', ignoreDuplicates: true },
  )
  if (error) throw new Error(error.message)
}

/* ---------------- sending the approved changes ---------------- */

export interface ChangeRow {
  id: string
  field: string
  label: string
  old_value: string
  new_value: string
  payload: Any
  position: number
  status: 'waiting' | 'sent' | 'live' | 'rejected'
  reason: string
  sent_at: string | null
}
const ORDER: Change['group'][] = ['name', 'hours', 'categories', 'services', 'description', 'attributes', 'links', 'website']

/** Writes the change log from what was approved (once). Categories go as one change, services as one, links as one. */
export async function startChanges(admin: SupabaseClient, businessId: string, d: OnbData, p: ProfileCopy, approval: Approval) {
  const no = new Set(approval.rejected)
  const list = buildChanges(d, p).filter((c) => !no.has(c.id))
  const rows: Any[] = []
  for (const g of ORDER) {
    const mine = list.filter((c) => c.group === g)
    if (!mine.length) continue
    const row = (label: string, old_value: string, new_value: string, payload: Any) => rows.push({ business_id: businessId, field: g, label, old_value, new_value, payload, position: ORDER.indexOf(g) })
    if (g === 'name') row('Business name', mine[0].before, mine[0].after, { title: mine[0].after })
    if (g === 'hours') row('Opening hours', mine[0].before, mine[0].after, { hours: d.health?.newHours ?? [] })
    if (g === 'categories') {
      const next = finalCategories(d, p, approval.rejected)
      row('Categories', p.categories.map((c) => c.name).join(', '), next.map((c) => c.name).join(', '), { list: next })
    }
    if (g === 'services') {
      const items = d.services?.items ?? []
      const add = items.filter((s) => mine.some((c) => c.id === `svc:add:${norm(s.name)}`)).map((s) => ({ label: s.name, serviceTypeId: s.serviceTypeId ?? null, categoryId: s.categoryId, description: '' }))
      const texts = d.text?.services ?? []
      for (const a of add) a.description = texts.find((x) => norm(x.label) === norm(a.label))?.description ?? ''
      // New descriptions for services that are on Google already
      const describe = texts.filter((x) => mine.some((c) => c.id === `svc:text:${norm(x.label)}`)).map((x) => ({ label: x.label, description: x.description }))
      const remove = items.filter((s) => mine.some((c) => c.id === `svc:remove:${norm(s.name)}`)).map((s) => s.name)
      row('Services', remove.length ? `Remove: ${remove.join(', ')}` : '', [add.length ? `Add: ${add.map((a) => a.label).join(', ')}` : '', describe.length ? `New descriptions: ${describe.map((x) => x.label).join(', ')}` : ''].filter(Boolean).join(' · '), { add, remove, describe })
    }
    if (g === 'description') row('Description', p.description, mine[0].after, { text: mine[0].after })
    if (g === 'attributes') row('Attributes', mine.map((c) => `${c.label}: ${c.before}`).join(' · '), mine.map((c) => `${c.label}: ${c.after}`).join(' · '), { values: Object.fromEntries((d.text?.attributes ?? []).filter((a) => mine.some((c) => c.id === `attr:${a.id}`)).map((a) => [a.id, a.value])) })
    if (g === 'links') row('Links', mine.map((c) => `${c.label}: ${c.before}`).join(' · '), mine.map((c) => `${c.label}: ${c.after}`).join(' · '), { values: Object.fromEntries((d.text?.links ?? []).filter((l) => mine.some((c) => c.id === `link:${l.id}`)).map((l) => [l.id, linkFor(l)])) })
    if (g === 'website') row('Website link', p.website, mine[0].after, { url: mine[0].after })
  }
  if (rows.length) {
    const { error } = await admin.from('onboarding_changes').upsert(rows, { onConflict: 'business_id,field', ignoreDuplicates: true })
    if (error) throw new Error(error.message)
  }
}

export async function loadChanges(admin: SupabaseClient, businessId: string): Promise<ChangeRow[]> {
  const { data } = await admin.from('onboarding_changes').select('id, field, label, old_value, new_value, payload, position, status, reason, sent_at').eq('business_id', businessId).order('position')
  return (data ?? []) as ChangeRow[]
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|')
/** Does the Google profile show this change now? */
export function isLive(r: Pick<ChangeRow, 'field' | 'payload'>, l: Any, links: Any[] = []): boolean {
  if (r.field === 'name') return String(l.title ?? '') === r.payload.title
  if (r.field === 'hours') return sameHours(copyOf(l).hours, r.payload.hours as Hour[])
  if (r.field === 'categories') {
    const now = cats(l).map((c) => String(c.name))
    const want = (r.payload.list as Any[]).map((c) => String(c.id))
    return now[0] === want[0] && sameSet(now, want)
  }
  if (r.field === 'services') {
    const types = typesOf(l)
    const have = new Set(((l.serviceItems ?? []) as Any[]).map((x) => norm(serviceLabel(x, types))))
    const ids = new Set(((l.serviceItems ?? []) as Any[]).map((x) => String(x.structuredServiceItem?.serviceTypeId ?? '')))
    return (r.payload.add as Any[]).every((a) => have.has(norm(a.label)) || (a.serviceTypeId && ids.has(a.serviceTypeId))) && (r.payload.remove as string[]).every((x) => !have.has(norm(x))) && ((r.payload.describe ?? []) as Any[]).every((d) => ((l.serviceItems ?? []) as Any[]).some((x) => norm(serviceLabel(x, types)) === norm(d.label) && String(x.freeFormServiceItem?.label?.description ?? x.structuredServiceItem?.description ?? '').trim() === String(d.description).trim().slice(0, 300)))
  }
  if (r.field === 'description') return String(l.profile?.description ?? '').trim() === String(r.payload.text).trim()
  if (r.field === 'website') return String(l.websiteUri ?? '').replace(/\/$/, '') === String(r.payload.url).replace(/\/$/, '')
  if (r.field === 'attributes') {
    const now = new Map(links.map((a) => [String(a.name), a.values?.[0]]))
    return Object.entries(r.payload.values as Record<string, boolean>).every(([k, v]) => now.get(k) === v)
  }
  if (r.field === 'links') {
    const now = new Map(links.map((a) => [String(a.name), String(a.uriValues?.[0]?.uri ?? '')]))
    return Object.entries(r.payload.values as Record<string, string>).every(([k, v]) => (now.get(k) ?? '').replace(/\/$/, '') === uriOf(k, v).replace(/\/$/, '') || (!!phoneKind(k) && !!v && /^(sms:|https?:\/\/(wa\.me|api\.whatsapp\.com)\/)/i.test(now.get(k) ?? '') && phoneDigits(now.get(k) ?? '') === phoneDigits(v)))
  }
  return false
}
const withHttp = (u: string) => (u && !/^https?:\/\//i.test(u) ? `https://${u}` : u)
/** A link the way Google takes it; WhatsApp and text numbers approved as plain numbers too. */
const uriOf = (id: string, v: string) => {
  const kind = phoneKind(id)
  return kind ? phoneLink(kind, v, v) ?? v : withHttp(v)
}

type Cat = { id: string; name: string }
const toCats = (r: Any): Cat[] => ((r.categories ?? []) as Any[]).map((c) => ({ id: String(c.name), name: String(c.displayName ?? '') })).filter((c) => c.name)
// How this Google API takes a name with spaces isn't documented, so the first form it accepts is kept
const FORMS = [(q: string) => `displayName=${q}`, (q: string) => `displayName="${q}"`]
let form = 0
const lists = new Map<string, Promise<Cat[]>>()
/** Google's whole category list for a country (about 40 pages), kept while the function is warm. */
function allCategories(token: string, region: string): Promise<Cat[]> {
  const have = lists.get(region)
  if (have) return have
  const load = (async () => {
    const out: Cat[] = []
    let page = ''
    for (let i = 0; i < 80; i++) {
      const r = await gbp(token, `${INFO}/categories?regionCode=${region}&languageCode=en&view=BASIC&pageSize=100${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`)
      out.push(...toCats(r))
      page = String(r.nextPageToken ?? '')
      if (!page) break
    }
    return out
  })()
  lists.set(region, load)
  load.catch(() => lists.delete(region))
  return load
}
/** Google's official categories whose name starts with these words (Google only matches the start of a name). */
export async function findCategories(token: string, region: string, text: string): Promise<Cat[]> {
  const q = text.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!q) return []
  for (; form < FORMS.length; form++) {
    try {
      return toCats(await gbp(token, `${INFO}/categories?regionCode=${region}&languageCode=en&view=BASIC&pageSize=30&filter=${encodeURIComponent(FORMS[form](q))}`))
    } catch (e) {
      if (!/invalid argument/i.test(String(e))) throw e
    }
  }
  const k = ` ${norm(q)}`
  return (await allCategories(token, region)).filter((c) => ` ${norm(c.name)}`.includes(k)).slice(0, 30)
}

/** An approved category added by hand (before Google access) gets its official id here. */
export async function officialCategory(token: string, region: string, name: string): Promise<Cat | null> {
  return (await findCategories(token, region, name)).find((c) => norm(c.name) === norm(name)) ?? null
}

async function send(loc: { token: string; name: string }, r: ChangeRow, l: Any) {
  const patch = (mask: string, body: Any) => gbp(loc.token, `${INFO}/${loc.name}?updateMask=${mask}`, { method: 'PATCH', body: JSON.stringify(body) })
  if (r.field === 'name') await patch('title', { title: r.payload.title })
  if (r.field === 'hours') {
    const time = (t: string) => ({ hours: Number(t.slice(0, 2)), minutes: Number(t.slice(3)) })
    // Closing after midnight: the next day
    const periods = (r.payload.hours as Hour[]).map((x) => ({ openDay: x.day, openTime: time(x.open), closeDay: x.close < x.open ? WEEK[(WEEK.indexOf(x.day) + 1) % 7] : x.day, closeTime: time(x.close) }))
    await patch('regularHours', { regularHours: { periods } })
  }
  if (r.field === 'categories') {
    const list = r.payload.list as { id: string; name: string }[]
    for (const c of list) {
      if (c.id) continue
      const o = await officialCategory(loc.token, String(l.storefrontAddress?.regionCode ?? 'IN'), c.name)
      if (!o) throw new Error(`“${c.name}” is not in Google’s category list`)
      c.id = o.id
    }
    await patch('categories', { categories: { primaryCategory: { name: list[0].id }, additionalCategories: list.slice(1).map((c) => ({ name: c.id })) } })
  }
  if (r.field === 'services') {
    const types = typesOf(l)
    const gone = new Set((r.payload.remove as string[]).map(norm))
    const items = ((l.serviceItems ?? []) as Any[]).filter((x) => !gone.has(norm(serviceLabel(x, types))))
    const have = new Set(items.map((x) => norm(serviceLabel(x, types))))
    for (const d of (r.payload.describe ?? []) as Any[]) {
      const x = items.find((i) => norm(serviceLabel(i, types)) === norm(d.label))
      const description = String(d.description ?? '').trim().slice(0, 300)
      if (x?.freeFormServiceItem) x.freeFormServiceItem.label = { ...x.freeFormServiceItem.label, description }
      else if (x?.structuredServiceItem) x.structuredServiceItem.description = description
    }
    const catIds = cats(l).map((c) => String(c.name))
    for (const a of r.payload.add as Any[]) {
      if (have.has(norm(a.label))) continue
      const d = String(a.description ?? '').trim().slice(0, 300)
      const about = d ? { description: d } : {}
      if (a.serviceTypeId && types.has(a.serviceTypeId)) items.push({ structuredServiceItem: { serviceTypeId: a.serviceTypeId, ...about } })
      else items.push({ freeFormServiceItem: { category: catIds.includes(a.categoryId) ? a.categoryId : catIds[0], label: { displayName: String(a.label).slice(0, 120), ...about, languageCode: 'en' } } })
    }
    await patch('serviceItems', { serviceItems: items })
  }
  if (r.field === 'description') await patch('profile.description', { profile: { description: r.payload.text } })
  if (r.field === 'website') await patch('websiteUri', { websiteUri: r.payload.url })
  if (r.field === 'attributes') {
    const values = r.payload.values as Record<string, boolean>
    const names = Object.keys(values).filter((k) => /^attributes\/[a-z0-9_]+$/i.test(k))
    await gbp(loc.token, `${INFO}/${loc.name}/attributes?attributeMask=${encodeURIComponent(names.join(','))}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: `${loc.name}/attributes`, attributes: names.map((n) => ({ name: n, valueType: 'BOOL', values: [values[n]] })) }),
    })
  }
  if (r.field === 'links') {
    const values = r.payload.values as Record<string, string>
    const names = Object.keys(values).filter((k) => /^attributes\/[a-z0-9_]+$/i.test(k))
    await gbp(loc.token, `${INFO}/${loc.name}/attributes?attributeMask=${encodeURIComponent(names.join(','))}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: `${loc.name}/attributes`, attributes: names.filter((n) => values[n]).map((n) => ({ name: n, valueType: 'URL', uriValues: [{ uri: uriOf(n, values[n]) }] })) }),
    })
  }
}

/** Checks what was sent, then sends what may go now. Nothing else goes while a new business name isn't live. */
export async function runChanges(admin: SupabaseClient, businessId: string): Promise<ChangeRow[]> {
  const rows = await loadChanges(admin, businessId)
  if (!rows.some((r) => r.status === 'waiting' || r.status === 'sent')) return rows
  const loc = await location(admin, businessId)
  if (!loc) throw new GoogleDisconnected('Google Business Profile is not connected')
  let l = await readLocation(loc)
  const set = async (r: ChangeRow, p: Partial<ChangeRow>) => {
    Object.assign(r, p)
    await admin.from('onboarding_changes').update({ ...p, payload: r.payload, checked_at: new Date().toISOString() }).eq('id', r.id)
  }
  const reject = async (r: ChangeRow, reason: string) => {
    await set(r, { status: 'rejected', reason })
    await addTasks(admin, businessId, [{ key: `rejected:${r.field}`, title: `Google did not accept: ${r.label}`, detail: `Wanted: ${r.new_value}. Kept: ${r.old_value || 'as it was'}.${reason ? ` Google’s reason: ${reason}` : ''}`, link: '/setup' }])
  }
  const linksNow = async () => (rows.some((r) => (r.field === 'links' || r.field === 'attributes') && r.status !== 'live') ? (((await gbp(loc.token, `${INFO}/${loc.name}/attributes`).catch(() => ({}))) as Any).attributes ?? []) : [])
  let links = await linksNow()
  const check = async () => {
    for (const r of rows.filter((x) => x.status === 'sent')) {
      const live = isLive(r, l, links)
      if (live && !l.metadata?.hasPendingEdits) await set(r, { status: 'live' })
      // Not shown and nothing under review any more, a while after sending: Google turned it down
      else if (!live && !l.metadata?.hasPendingEdits && Date.now() - new Date(r.sent_at ?? 0).getTime() > 30 * 60_000) await reject(r, '')
      else await set(r, {})
    }
  }
  await check()
  const name = rows.find((r) => r.field === 'name')
  let sent = 0
  for (const r of rows) {
    if (r.status !== 'waiting') continue
    // Categories, services and the rest wait until the new name is live (a rejected name doesn't hold them up)
    if (r !== name && name && name.status !== 'live' && name.status !== 'rejected') continue
    // Services go after the categories are in place: their service types belong to them
    try {
      if (r.field === 'services' && sent) l = await readLocation(loc)
      await send(loc, r, l)
      sent++
      await set(r, { status: 'sent', sent_at: new Date().toISOString(), reason: '' })
    } catch (e) {
      await reject(r, e instanceof Error ? e.message : String(e))
    }
  }
  if (sent) {
    l = await readLocation(loc)
    links = await linksNow()
    await check()
  }
  return rows
}

/* ---------------- hourly ---------------- */

/** Does this page open (and isn't just the homepage)? */
export async function pageOpens(url: string): Promise<boolean> {
  try {
    const u = new URL(url)
    if (!/^https?:$/.test(u.protocol) || u.pathname.replace(/\/+$/, '') === '') return false
    const res = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LocalOcto/1.0)' }, redirect: 'follow', signal: AbortSignal.timeout(12_000) })
    // Sent to the homepage = the page doesn't exist
    return res.ok && new URL(res.url || url).pathname.replace(/\/+$/, '') !== ''
  } catch {
    return false
  }
}

export async function followUp(admin: SupabaseClient) {
  const { data: open } = await admin.from('onboarding_changes').select('business_id').in('status', ['waiting', 'sent']).limit(500)
  const ids = [...new Set(((open ?? []) as Any[]).map((r) => String(r.business_id)))].slice(0, 15)
  for (const id of ids) await runChanges(admin, id).catch((e) => console.error('onboarding changes', id, String(e)))
  // Pages that went live: their blogs open by themselves
  const { data: rows } = await admin.from('content_map_rows').select('id, business_id, keyword, page_url').eq('page_status', 'needed').neq('page_url', '').limit(60)
  let opened = 0
  for (const r of (rows ?? []) as Any[]) {
    if (!(await pageOpens(String(r.page_url)))) continue
    await admin.from('content_map_rows').update({ page_status: 'live', updated_at: new Date().toISOString() }).eq('id', r.id)
    await admin.from('onboarding_tasks').update({ done_at: new Date().toISOString() }).eq('business_id', r.business_id).eq('key', `page:${r.id}`).is('done_at', null)
    opened++
  }
  return { checked: ids.length, opened }
}
