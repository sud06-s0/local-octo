// src/components/onboarding/ScreensFinish.tsx
// Onboarding screens 5–9: Keywords, Areas, Content map, Approval, Launch.
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Check, CheckCircle2, ChevronDown, Copy, ExternalLink, Loader2, Plus, RefreshCw, Rocket, Send, X } from 'lucide-react'
import { Button, Checkbox, Input, Textarea, Toggle } from '../ui/primitives'
import { useToast } from '../ui/Toast'
import { AreaPickerView, type GeoResult } from '../audit/AreaPicker'
import { RankMap, rankText, type DrillResult } from '../audit/RankMap'
import { GreatWork } from '../GreatWork'
import { WebsiteQuestion, type WebsiteMode } from '../website/WebsiteChoice'
import { db, invokeFn } from '../../lib/supabase'
import { cn } from '../../lib/utils'
import { approvedCats, buildChanges, catKey, chosenServices, cores, isChopped, norm, type AreaItem, type KwItem, type MapGroup } from '../../../supabase/functions/_shared/onboardingRules'
import { groupKeywords } from '../../../supabase/functions/_shared/blogKeywords'
import { Choice, Note, rankLabel, Section, Table, Td, Th, Title, Working, type Ctx } from './ui'

/* ---------------- 5. Keywords ---------------- */

export function Keywords({ c }: { c: Ctx }) {
  const d = c.v.data.keywords
  const items = d?.items ?? []
  const core = cores(c.v.data)
  const [open, setOpen] = useState('')
  const [all, setAll] = useState<Record<string, boolean>>({})
  const [text, setText] = useState('')
  const [svc, setSvc] = useState('')
  const [reason, setReason] = useState('')
  const [ranking, setRanking] = useState('')
  const google = c.v.profile?.locality || c.v.data.place?.city || ''
  const saved = d?.cityName || google
  const [city, setCity] = useState(saved)
  const build = async () => {
    const r = await c.run('keywords', { city: city.trim() || google })
    if (!r) return
    setCity(r.data.keywords?.cityName || google)
    // One service at a time, so the call goes on while the rest loads
    for (const s of cores(r.data)) {
      setRanking(s.name)
      if (!(await c.run('rank', { serviceId: s.id }))) break
    }
    setRanking('')
  }
  useEffect(() => {
    if (!d?.built && !c.locked && !c.busy && core.length) void build()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d?.built])
  const put = (next: KwItem[]) => c.edit('keywords', { ...d, items: next })
  const toggle = (k: KwItem) => put(items.map((x) => (x.text === k.text ? { ...x, selected: !x.selected } : x)))
  const sel = items.filter((k) => k.selected)
  const checked = items.filter((k) => k.ranked && !k.failed)
  const old = !!c.v.data.old
  const loose = old ? sel.filter((k) => !k.serviceId) : [] // in use already, service not known
  const approved = new Set(approvedCats(c.v.data).map((x) => catKey(x.name)))
  const review = [...new Set(sel.map((k) => k.otherCat).filter((x) => x && !approved.has(catKey(x))))]
  return (
    <>
      <Title n={5}>
        Keywords
      </Title>
      {!core.length && !d?.built ? (
        <Note>Mark at least one service as Core on screen 4 first.</Note>
      ) : c.busy === 'keywords' || !d?.built ? (
        <Section>
          <Working>Finding searches and how often people make them in the city…</Working>
        </Section>
      ) : (
        <>
          {ranking && (
            <Section>
              <Working>Checking Google Maps for {ranking}… You can keep talking.</Working>
            </Section>
          )}
          {d.stale && <Note>Categories or services changed after these keywords were found. Find them again so they match.</Note>}
          {d.volumeError && <Note>Search volume is not available right now ({d.volumeError}). Scores are incomplete.</Note>}
          {items.some((k) => k.failed) && <Note>Google Maps could not be checked for some keywords, so their score is incomplete. You can go on, or find the keywords again.</Note>}
          {!ranking && checked.length > 0 && checked.every((k) => k.rank == null) && <Note tone="red">This business is not in the top 20 for any keyword. Go back to Categories and check the main one, then check the name and address.</Note>}
          {review.length > 0 && <Note>Review categories: most top results for a chosen keyword are “{review.join('”, “')}”, which is not approved on screen 3.</Note>}
          <Section title="City">
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                void build()
              }}
            >
              <Input className="max-w-xs" value={city} disabled={c.locked} onChange={(e) => setCity(e.target.value)} placeholder="City, e.g. Bengaluru" aria-label="City" />
              {!!city.trim() && city.trim().toLowerCase() !== saved.toLowerCase() && (
                <Button type="submit" disabled={!!c.busy || !!ranking || c.locked}>
                  Find keywords for {city.trim()}
                </Button>
              )}
            </form>
          </Section>
          <Section
            title={`${sel.length} selected`}
            right={
              <Button variant="outline" icon={RefreshCw} disabled={!!c.busy || !!ranking || c.locked || !core.length} onClick={build}>
                {old ? 'Find more keywords' : 'Find again'}
              </Button>
            }
          >
            <div className="flex flex-wrap gap-2">
              {sel.map((k) => (
                <span key={k.text} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-700 px-3 py-1.5 text-[15px] font-medium text-white">
                  {k.text}
                  {!c.locked && (
                    <button type="button" onClick={() => toggle(k)} aria-label={`Remove ${k.text}`} className="rounded p-0.5 hover:bg-white/20">
                      <X className="size-4" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          </Section>
          {loose.length > 0 && core.length > 0 && (
            <Section title="Which service is each keyword for?">
              <ul className="divide-y divide-line rounded-lg border border-line">
                {loose.map((k) => (
                  <li key={k.text} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                    <b className="text-[16px] text-ink">{k.text}</b>
                    <select value="" disabled={c.locked} onChange={(e) => put(items.map((x) => (x.text === k.text ? { ...x, serviceId: e.target.value } : x)))} aria-label={`Service of ${k.text}`} className="h-10 rounded-lg border border-[#c9c9d6] bg-white px-3 text-[15px]">
                      <option value="">Choose…</option>
                      {core.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {core.map((s) => {
            const list = items.filter((k) => k.serviceId === s.id)
            const top = all[s.id] ? list : list.filter((k, i) => i < 6 || k.selected || k.own)
            const n = list.filter((k) => k.selected).length
            return (
              <Section key={s.id} title={s.name} right={<span className="text-[15px] font-semibold text-ink">{n} selected</span>}>
                {!list.length && <p className="text-[15px] text-ink">No keyword yet.</p>}
                {list.length > 0 && <Table min={820} head={<><Th className="w-[38%]">Keyword</Th><Th>Searches a month</Th><Th>Rank now</Th><Th>Score</Th><Th>Top 5</Th></>}>
                  {top.map((k) => (
                    <Fragment key={k.text}>
                      <tr className={cn(k.selected && 'bg-brand-50')}>
                        <Td>
                          <Checkbox checked={k.selected} onChange={() => !c.locked && !k.wrongKind && toggle(k)} label={<b className={cn(!k.selected && 'font-medium')}>{k.text}</b>} className={cn('items-start', k.wrongKind && 'opacity-60')} />
                          {k.wrongKind && <p className="mt-1 text-[14px] font-medium text-red-800">Rejected: the top results are a different kind of business</p>}
                          {(k.found != null || k.low) && <p className="mt-1 text-[14px] text-ink/75">People already find the business with it{k.low ? ' (low)' : `, about ${k.found} times a month`}</p>}
                          {k.selected && !k.auto && <Input className="mt-2 max-w-xs" value={k.reason ?? ''} disabled={c.locked} onChange={(e) => put(items.map((x) => (x.text === k.text ? { ...x, reason: e.target.value } : x)))} placeholder="Why this one? (needed)" aria-label={`Reason for ${k.text}`} />}
                        </Td>
                        <Td>
                          {k.volume ? k.volume.toLocaleString('en-IN') : 'No data'}
                          {k.same && <span className="block text-[14px] text-ink/75">Same figure as another</span>}
                        </Td>
                        <Td>{rankLabel(k)}</Td>
                        <Td>
                          <b className="text-[17px]">{k.total}</b>
                          {(!k.ranked || k.failed) && <span className="block text-[14px] text-ink/75">Incomplete</span>}
                        </Td>
                        <Td>
                          {k.rivals?.length ? (
                            <button type="button" aria-expanded={open === k.text} onClick={() => setOpen(open === k.text ? '' : k.text)} className="inline-flex items-center gap-1 rounded px-2 py-1 font-semibold text-brand-800 hover:bg-brand-100">
                              Show <ChevronDown className={cn('size-4 transition', open === k.text && 'rotate-180')} />
                            </button>
                          ) : (
                            '–'
                          )}
                        </Td>
                      </tr>
                      {open === k.text && (
                        <tr>
                          <td colSpan={5} className="bg-canvas px-4 py-4">
                            <p className="mb-2 text-[15px] font-semibold text-ink">Top competitors for “{k.text}”</p>
                            <ul className="space-y-2">
                              {k.rivals!.map((r) => (
                                <li key={r.pos + r.name} className="rounded-lg bg-white px-4 py-3 text-[15px] text-ink ring-1 ring-line">
                                  <b>
                                    #{r.pos} {r.name}
                                  </b>
                                  <span className="block text-ink/85">
                                    {r.category || 'No category'} · {r.rating != null ? `${r.rating}★` : 'No rating'} · {r.reviews ?? 0} reviews{r.hours && ` · ${r.hours}`}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </Table>}
                {list.length > top.length || all[s.id] ? (
                  <Button variant="outline" className="mt-3" onClick={() => setAll({ ...all, [s.id]: !all[s.id] })}>
                    {all[s.id] ? 'Show fewer' : `Show all ${list.length}`}
                  </Button>
                ) : null}
              </Section>
            )
          })}
          <Section title="Add the client’s own words">
            <form
              className="flex flex-wrap gap-2"
              onSubmit={async (e) => {
                e.preventDefault()
                if (await c.run('keyword_add', { text, serviceId: svc || core[0]?.id, reason })) {
                  setText('')
                  setReason('')
                }
              }}
            >
              <Input className="max-w-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder="Keyword" aria-label="Keyword" />
              <select value={svc || core[0]?.id} onChange={(e) => setSvc(e.target.value)} aria-label="Service" className="h-10 rounded-lg border border-line bg-white px-3 text-[15px]">
                {core.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <Input className="max-w-xs" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Short reason" aria-label="Reason" />
              <Button type="submit" variant="outline" icon={c.busy === 'keyword_add' ? Loader2 : Plus} disabled={!text.trim() || !!c.busy || c.locked}>
                Add and check
              </Button>
            </form>
          </Section>
        </>
      )}
    </>
  )
}

/* ---------------- 6. Areas ---------------- */

/** Takes areas out of every Content Map row; '' = done, else why not */
async function dropAreas(businessId: string, names: string[]): Promise<string> {
  if (!names.length) return ''
  const gone = new Set(names.map(norm))
  const { data, error } = await db().from('content_map_rows').select('id, target_areas').eq('business_id', businessId)
  if (error) return error.message
  const change = ((data ?? []) as { id: string; target_areas: string[] | null }[]).filter((x) => x.target_areas?.some((a) => gone.has(norm(a))))
  const done = await Promise.all(change.map((x) => db().from('content_map_rows').update({ target_areas: x.target_areas!.filter((a) => !gone.has(norm(a))), updated_at: new Date().toISOString() }).eq('id', x.id)))
  return done.find((x) => x.error)?.error?.message ?? ''
}
/** Old clients: areas the Content Map had that were deleted on the Areas screen (nothing before that list is confirmed) */
function deletedAreas(d: Ctx['v']['data']): string[] {
  const has = new Set((d.areas?.items ?? []).map((a) => norm(a.name)))
  const known = (d.foundAreas ?? []).map((a) => a.name)
  return known.some((a) => has.has(norm(a))) ? known.filter((a) => !has.has(norm(a))) : []
}
export function Areas({ c }: { c: Ctx }) {
  const toast = useToast()
  const d = c.v.data.areas
  const items = d?.items ?? []
  const p = c.v.profile
  const pl = c.v.data.place
  const at = p?.lat != null && p.lng != null ? { lat: p.lat, lng: p.lng } : pl?.lat != null && pl.lng != null ? { lat: pl.lat, lng: pl.lng } : null
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const audit = d?.audit ?? (at ? { ...at, areaKm: 6, unit: 'km' as const, shape: 'square' as const } : undefined)
  // Old clients keep the ranking map they have until someone moves it here
  const put = (next: AreaItem[]) => c.edit('areas', { ...d, items: next, audit: c.v.data.old ? d?.audit : audit })
  // Offered until they are used. After that the list below is the one to edit, so a removed area doesn't come back here
  const [no, setNo] = useState<string[]>([])
  const known = c.v.data.foundAreas ?? []
  const used = known.some((a) => items.some((x) => norm(x.name) === norm(a.name)))
  const found = used ? [] : known.filter((a) => !no.includes(a.name))
  // Old clients: an area that is deleted here goes out of their Content Map too (a new client's map is built from this list)
  const unmap = async (names: string[]) => {
    const bad = c.v.data.old ? await dropAreas(c.bid, names) : ''
    if (bad) toast(`Not removed from the content map: ${bad}`, 'error')
  }
  const setAudit = (x: Partial<NonNullable<typeof audit>>) => audit && !c.locked && c.edit('areas', { items, audit: { ...audit, ...x } })
  const { maxAreas } = c.v.logic
  return (
    <>
      <Title n={6}>
        Areas
      </Title>
      {found.length > 0 && !c.locked && (
        <Section title="Areas already in your content map">
          <ul className="flex flex-wrap gap-2">
            {found.map((a) => (
              <li key={a.name} className="inline-flex items-center gap-1 rounded-lg border border-line bg-canvas py-1 pr-1 pl-3 text-[16px] text-ink">
                {a.name}
                <button type="button" onClick={() => setNo([...no, a.name])} aria-label={`Remove ${a.name}`} className="rounded p-1.5 text-red-800 hover:bg-red-50">
                  <X className="size-4" />
                </button>
              </li>
            ))}
          </ul>
          <Button className="mt-4" icon={Check} onClick={() => {
              put([...items, ...found].slice(0, maxAreas))
              void unmap(no.filter((n) => !items.some((x) => norm(x.name) === norm(n))))
            }}>
            Use these areas
          </Button>
          <p className="mt-2 text-[15px] text-ink/80">A Local Octo website shows these areas too.</p>
        </Section>
      )}
      <Section title={`Target areas (${items.length})`}>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={async (e) => {
            e.preventDefault()
            setBusy(true)
            try {
              const a = await c.ask<AreaItem>('area_find', { name })
              put([...items, a])
              setName('')
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Could not find it', 'error')
            } finally {
              setBusy(false)
            }
          }}
        >
          <Input className="max-w-sm" value={name} onChange={(e) => setName(e.target.value)} placeholder="Area or city, e.g. JP Nagar" aria-label="Area" />
          <Button type="submit" icon={busy ? Loader2 : Plus} disabled={!name.trim() || busy || c.locked || items.length >= maxAreas}>
            Add area
          </Button>
        </form>
        <ul className="mt-4 divide-y divide-line rounded-lg border border-line">
          {!items.length && <li className="px-4 py-3 text-[15px] text-ink/80">No areas yet.</li>}
          {items.map((a) => (
            <li key={a.name} className="flex items-center gap-3 px-4 py-3">
              <b className="text-[16px] text-ink">{a.name}</b>
              <span className={cn('text-[15px]', (a.km ?? 0) > 15 ? 'font-semibold text-amber-900' : 'text-ink/80')}>{a.km == null ? 'Distance not known' : `${a.km} km away`}</span>
              <button type="button" disabled={c.locked} onClick={() => {
                put(items.filter((x) => x !== a))
                void unmap([a.name])
              }} aria-label={`Remove ${a.name}`} className="ml-auto rounded p-1.5 text-red-800 hover:bg-red-50">
                <X className="size-5" />
              </button>
            </li>
          ))}
        </ul>
      </Section>
      {audit && (
        <Section title="Ranking map area">
          <AreaPickerView
            grids={{ circle: Number(c.v.logic.grid), square: Number(c.v.logic.grid) }}
            center={{ lat: audit.lat, lng: audit.lng }}
            onCenter={(x) => setAudit({ lat: x.lat, lng: x.lng })}
            areaKm={audit.areaKm}
            onArea={(areaKm) => setAudit({ areaKm })}
            unit={audit.unit}
            onUnit={(unit) => setAudit({ unit })}
            shape={audit.shape}
            onShape={(shape) => setAudit({ shape })}
            business={at}
            disabled={c.locked}
            onSearch={(query) => invokeFn<{ results: GeoResult[] }>('audit', { action: 'geocode', businessId: c.bid, query, center: at }).then((r) => r.results).catch(() => [])}
          />
        </Section>
      )}
    </>
  )
}

/* ---------------- 7. Content map ---------------- */

interface OldRow {
  id: string
  keyword: string
  keywords?: string[] | null
  category: string
  gbp_service: string
  target_areas: string[] | null
  priority: 'high' | 'normal'
}
/** Old clients: the same cards, one per service, from the Content Map rows they have. A change is saved in those rows. */
function OldMap({ c }: { c: Ctx }) {
  const toast = useToast()
  const left = c.v.map?.left ?? []
  const [rows, setRows] = useState<OldRow[] | null>(null)
  const [areas, setAreas] = useState<string[]>([])
  const count = c.v.map?.rows ?? 0
  useEffect(() => {
    let off = false
    db()
      .from('content_map_rows')
      .select('id, keyword, keywords, category, gbp_service, target_areas, priority')
      .eq('business_id', c.bid)
      .order('position')
      .then(({ data, error }) => {
        if (off) return
        if (error) toast(error.message, 'error')
        // The list on the Areas screen counts: what was deleted there isn't in the map either
        const deleted = deletedAreas(c.v.data)
        const gone = new Set(deleted.map(norm))
        const stale = ((data ?? []) as OldRow[]).some((r) => r.target_areas?.some((a) => gone.has(norm(a))))
        const list = ((data ?? []) as OldRow[]).map((r) => ({ ...r, target_areas: (r.target_areas ?? []).filter((a) => !gone.has(norm(a))) }))
        if (stale) void dropAreas(c.bid, deleted).then((bad) => bad && toast(bad, 'error'))
        setRows(list)
        // Every area that can be ticked: the chosen ones and those already in the map
        const seen = new Set<string>()
        setAreas([...(c.v.data.areas?.items ?? []).map((a) => a.name), ...list.flatMap((r) => r.target_areas ?? [])].filter((a) => !seen.has(norm(a)) && seen.add(norm(a))))
      })
    return () => {
      off = true
    }
  }, [c.bid, count]) // eslint-disable-line react-hooks/exhaustive-deps
  // One card per Core service, its duplicates included, like for a new client
  const services = (c.v.data.services?.items ?? []).filter((s) => s.on)
  const coreOf = (name: string) => {
    const s = services.find((x) => norm(x.name) === norm(name))
    return s?.label === 'duplicate' ? (services.find((x) => x.id === s.parent)?.name ?? name) : name
  }
  const groups = new Map<string, OldRow[]>()
  for (const r of rows ?? []) {
    const k = norm(coreOf(r.gbp_service)) || r.id
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  // The chosen keywords: under the service picked on screen 5, else the row it names best (the same rule blogs use)
  const chosen = (c.v.data.keywords?.items ?? []).filter((k) => k.selected)
  const mapped = (rows ?? []).map((r) => ({ id: r.id, keyword: r.keyword, gbp_service: r.gbp_service }))
  const place = new Map<string, string>() // keyword → card
  for (const k of chosen) {
    const own = norm(services.find((s) => s.id === k.serviceId)?.name ?? '')
    const row = mapped.find((r) => groupKeywords(r, mapped, [], [k.text]).length > 1 || norm(r.keyword) === norm(k.text))
    const card = own && groups.has(own) ? own : [...groups].find(([, list]) => list.some((r) => r.id === row?.id))?.[0]
    if (card) place.set(k.text, card)
  }
  const unplaced = rows ? chosen.filter((k) => !place.has(k.text)) : []
  const loose = unplaced.filter((k) => !services.some((s) => s.id === k.serviceId))
  // The service is known, but it isn't in the map: only "near me" keywords, and those are only tracked
  const waiting = services.map((s) => ({ name: s.name, keywords: unplaced.filter((k) => k.serviceId === s.id).map((k) => k.text) })).filter((s) => s.keywords.length && !left.some((n) => norm(n) === norm(s.name)))
  const save = async (mine: OldRow[], change: (r: OldRow) => Partial<OldRow>) => {
    const before = rows
    const next = new Map(mine.map((r) => [r.id, change(r)]))
    setRows((cur) => (cur ?? []).map((r) => (next.has(r.id) ? { ...r, ...next.get(r.id) } : r)))
    const done = await Promise.all([...next].map(([id, patch]) => db().from('content_map_rows').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id)))
    const bad = done.find((x) => x.error)
    if (bad?.error) {
      setRows(before)
      toast(bad.error.message, 'error')
    }
  }
  const cats = approvedCats(c.v.data).map((x) => x.name)
  return (
    <>
      <Title n={7}>Content map</Title>
      {left.length > 0 && (
        <Section title="Not in the content map yet">
          <p className="text-[16px] text-ink">{left.join(', ')}</p>
          <Button className="mt-4" icon={c.busy === 'map_add' ? Loader2 : Plus} disabled={!!c.busy || c.locked} onClick={() => c.run('map_add')}>
            Add {left.length === 1 ? 'it' : 'them'} with {left.length === 1 ? 'its' : 'their'} keywords
          </Button>
        </Section>
      )}
      {!rows ? (
        <Section>
          <Working>Opening the content map…</Working>
        </Section>
      ) : !rows.length && !left.length ? (
        <Note>The content map is empty. Mark the core services on screen 4 and choose their keywords on screen 5 first.</Note>
      ) : (
        [...groups].map(([key, mine]) => {
          const seen = new Set<string>()
          const words = mine.flatMap((r) => [r.keyword, ...(r.keywords ?? [])]).concat(chosen.filter((k) => place.get(k.text) === key).map((k) => k.text)).filter((k) => norm(k) && !seen.has(norm(k)) && seen.add(norm(k)))
          const core = services.find((s) => norm(s.name) === key)
          const name = core?.name ?? (mine[0].gbp_service || mine[0].keyword)
          const names = [name, ...mine.map((r) => r.gbp_service), ...services.filter((s) => core && s.label === 'duplicate' && s.parent === core.id).map((s) => s.name)]
          const category = mine.find((r) => r.category)?.category ?? ''
          const has = (r: OldRow, a: string) => (r.target_areas ?? []).some((x) => norm(x) === norm(a))
          return (
            <MapCard
              key={key}
              title={name}
              keywords={words}
              services={mine[0].gbp_service ? names.filter((n, i) => n && names.findIndex((x) => norm(x) === norm(n)) === i) : []}
              category={category}
              categories={[...(cats.includes(category) ? [] : [category]), ...cats]}
              priority={mine.some((r) => r.priority === 'high') ? 'high' : 'normal'}
              areas={areas}
              picked={areas.filter((a) => mine.some((r) => has(r, a)))}
              locked={c.locked}
              onCategory={(x) => void save(mine, () => ({ category: x }))}
              onPriority={(priority) => void save(mine, () => ({ priority }))}
              onArea={(a, on) => void save(mine, (r) => ({ target_areas: on ? (has(r, a) ? (r.target_areas ?? []) : [...(r.target_areas ?? []), a]) : (r.target_areas ?? []).filter((x) => norm(x) !== norm(a)) }))}
            />
          )
        })
      )}
      {waiting.map((s) => (
        <Section key={s.name} title={s.name}>
          <p className="text-[15px] font-semibold text-ink">Keywords</p>
          <p className="mt-1 text-[15px] text-ink">{s.keywords.join(', ')}</p>
          <p className="mt-3 text-[16px] text-ink">Not in the content map yet. It needs one keyword without “near me”.</p>
          <Button className="mt-4" variant="outline" onClick={() => c.go(4)}>
            Choose a keyword
          </Button>
        </Section>
      ))}
      {!!rows?.length && loose.length > 0 && (
        <Section title="Keywords without a service">
          <p className="text-[16px] text-ink">{loose.map((k) => k.text).join(', ')}</p>
          <Button className="mt-4" variant="outline" onClick={() => c.go(4)}>
            Choose the service
          </Button>
        </Section>
      )}
      {!!rows?.length && (
        <Link to="/business/content-map" className="inline-flex items-center gap-2 text-[15px] font-semibold text-brand-800 hover:underline">
          <ExternalLink className="size-4" /> Facts, questions and proof
        </Link>
      )}
    </>
  )
}
/** One service of the content map */
function MapCard(p: {
  title: string
  keywords: string[]
  services: string[]
  category: string
  categories: string[]
  priority: 'high' | 'normal'
  areas: string[]
  picked: string[]
  locked: boolean
  onCategory: (x: string) => void
  onPriority: (x: 'high' | 'normal') => void
  onArea: (area: string, on: boolean) => void
}) {
  return (
    <Section title={p.title}>
      <dl className="grid gap-x-8 gap-y-4 md:grid-cols-2">
        <div>
          <dt className="text-[15px] font-semibold text-ink">Keywords</dt>
          <dd className="mt-1 text-[15px] text-ink">{p.keywords.join(', ')}</dd>
        </div>
        <div>
          <dt className="text-[15px] font-semibold text-ink">Services</dt>
          <dd className="mt-1 text-[15px] text-ink">{p.services.join(', ') || 'Not set'}</dd>
        </div>
        <div>
          <dt className="text-[15px] font-semibold text-ink">Google category</dt>
          <dd className="mt-1">
            <select value={p.category} disabled={p.locked} onChange={(e) => p.onCategory(e.target.value)} aria-label={`Category for ${p.title}`} className="h-10 max-w-full rounded-lg border border-line bg-white px-3 text-[15px]">
              {p.categories.map((x) => (
                <option key={x} value={x}>
                  {x || 'Choose…'}
                </option>
              ))}
            </select>
          </dd>
        </div>
        <div>
          <dt className="text-[15px] font-semibold text-ink">Priority</dt>
          <dd className="mt-1">
            <Choice label={`${p.title} priority`} value={p.priority} disabled={p.locked} options={[['high', 'High'], ['normal', 'Normal']]} onChange={p.onPriority} />
          </dd>
        </div>
        <div className="md:col-span-2">
          <dt className="text-[15px] font-semibold text-ink">Target areas</dt>
          <dd className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
            {p.areas.map((a) => (
              <Checkbox key={a} checked={p.picked.includes(a)} onChange={(on) => !p.locked && p.onArea(a, on)} label={a} />
            ))}
          </dd>
        </div>
      </dl>
    </Section>
  )
}
export const ContentMap = ({ c }: { c: Ctx }) => (c.v.data.old ? <OldMap c={c} /> : <NewMap c={c} />)
function NewMap({ c }: { c: Ctx }) {
  const d = c.v.data.map
  const groups = d?.groups ?? []
  // Built when it's opened, and again when the keywords or areas behind it changed
  const words = (list: string[]) => [...list].sort().join('|')
  const areaNames = (c.v.data.areas?.items ?? []).map((a) => a.name)
  const old = words((c.v.data.keywords?.items ?? []).filter((k) => k.selected).map((k) => k.text)) !== words(groups.flatMap((g) => g.keywords)) || groups.some((g) => g.areas.some((a) => !areaNames.includes(a)))
  useEffect(() => {
    if ((!d?.built || old) && !c.locked && !c.busy) void c.run('map')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const put = (id: string, x: Partial<MapGroup>) => c.edit('map', { ...d, groups: groups.map((g) => (g.serviceId === id ? { ...g, ...x } : g)) })
  const cats = approvedCats(c.v.data)
  return (
    <>
      <Title n={7}>
        Content map
      </Title>
      {c.busy === 'map' || !d?.built ? (
        <Section>
          <Working>Building the content map…</Working>
        </Section>
      ) : (
        <>
          {groups.map((g) => (
            <MapCard
              key={g.serviceId}
              title={g.service}
              keywords={g.keywords}
              services={g.services}
              category={g.category}
              categories={cats.map((x) => x.name)}
              priority={g.priority}
              areas={(c.v.data.areas?.items ?? []).map((a) => a.name)}
              picked={g.areas}
              locked={c.locked}
              onCategory={(category) => put(g.serviceId, { category })}
              onPriority={(priority) => put(g.serviceId, { priority })}
              onArea={(a, on) => put(g.serviceId, { areas: on ? [...g.areas, a] : g.areas.filter((x) => x !== a) })}
            />
          ))}
          <Button variant="outline" icon={RefreshCw} disabled={!!c.busy || c.locked} onClick={() => c.run('map')}>
            Build the map again
          </Button>
        </>
      )}
    </>
  )
}

/* ---------------- 8. Approval ---------------- */

/** A finished part, like on Profile optimization: heading, what is in it, green banner with its Edit button */
function Done({ title, text, edit, onEdit, children }: { title: string; text: string; edit: string; onEdit: () => void; children: ReactNode }) {
  return (
    <Section title={title}>
      <div className="-mt-3 mb-4 space-y-1 text-[16px] leading-relaxed text-ink/90">{children}</div>
      <GreatWork text={text} edit={edit} onEdit={onEdit} />
    </Section>
  )
}
export function ApprovalScreen({ c }: { c: Ctx }) {
  const toast = useToast()
  const { v } = c
  const p = v.profile
  const t = v.data.text
  const [editing, setEditing] = useState<'' | 'description' | 'links'>('')
  // Local Octo website or their own: the same answer as on Website & AI SEO (widget_settings.websiteMode)
  const [site, setSite] = useState<WebsiteMode | null | undefined>(undefined) // undefined = loading
  const [siteBusy, setSiteBusy] = useState<WebsiteMode | null>(null)
  useEffect(() => {
    let off = false
    Promise.all([
      db().from('businesses').select('widget_settings').eq('id', c.bid).maybeSingle(),
      db().from('business_sites').select('business_id').eq('business_id', c.bid).maybeSingle(),
    ]).then(([b, built]) => {
      if (off) return
      const m = (b.data?.widget_settings as Record<string, unknown> | null)?.websiteMode
      setSite(m === 'own' || m === 'localocto' ? m : built.data ? 'localocto' : null)
    }, () => !off && setSite(null))
    return () => {
      off = true
    }
  }, [c.bid])
  const pickSite = async (m: WebsiteMode) => {
    setSiteBusy(m)
    // The other widget settings stay as they are
    const { data, error: e1 } = await db().from('businesses').select('widget_settings').eq('id', c.bid).maybeSingle()
    const { error } = e1 ? { error: e1 } : await db().from('businesses').update({ widget_settings: { ...((data?.widget_settings as Record<string, unknown>) ?? {}), websiteMode: m } }).eq('id', c.bid)
    setSiteBusy(null)
    if (error) return toast(error.message, 'error')
    setSite(m)
  }
  useEffect(() => {
    // Written when the screen opens; a text an earlier version chopped at the limit is written again
    if (p && (!t || isChopped(t.description?.value ?? '')) && !c.locked && !c.busy) void c.run('text')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!p, !!t])
  // Service descriptions and attributes, once the description is there; again when a chosen service has none yet
  const tried = useRef('')
  const chosen = p ? chosenServices(v.data, p) : []
  const textOf = (label: string) => t?.services?.find((x) => norm(x.label) === norm(label))
  const missingText = t?.services ? chosen.filter((x) => !textOf(x.label)).map((x) => x.label).join('|') : ''
  const need = !!p && !!t && (!t.services || !!missingText)
  useEffect(() => {
    const key = missingText || 'first'
    if (!need || c.locked || c.busy || tried.current === key) return
    tried.current = key
    void c.run('extras')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [need, missingText, c.busy, c.locked])
  if (!p) return <><Title n={8}>Approval</Title><Note>Connect Google on screen 1 first. Approval needs the real profile to show what changes.</Note></>
  const changes = buildChanges(v.data, p)
  const of = (g: string) => changes.filter((x) => x.group === g)
  const adding = (g: string) => of(g).filter((x) => x.id.includes(':add:')).map((x) => x.after.split('\n')[0].replace(/^Add /, '')).join(', ')
  const removing = (g: string) => of(g).filter((x) => x.id.includes(':remove:')).map((x) => x.before).join(', ')
  const main = changes.find((x) => x.id === 'cat:main')
  const kws = (v.data.keywords?.items ?? []).filter((k) => k.selected).map((k) => k.text)
  const areas = (v.data.areas?.items ?? []).map((x) => x.name)
  const n = (k: number, one: string, many: string) => (k === 1 ? `1 ${one} is` : `${k} ${many} are`)
  const links = (t?.links ?? []).filter((l) => l.value.trim())
  const picks = chosen.map((x) => ({ ...x, description: textOf(x.label)?.description ?? '' }))
  const attrs = t?.attributes ?? []
  const editText = (x: Partial<NonNullable<typeof t>>) => t && c.edit('text', { ...t, ...x })
  const lines = (g: string) => (
    <>
      {adding(g) && <p><b>Adding to Google:</b> {adding(g)}</p>}
      {g === 'services' && of(g).some((x) => x.id.startsWith('svc:text:')) && <p><b>New descriptions:</b> {of(g).filter((x) => x.id.startsWith('svc:text:')).length}</p>}
      {removing(g) && <p className="text-red-800"><b>Removing from Google:</b> {removing(g)}</p>}
    </>
  )
  return (
    <>
      <Title n={8}>
        Approval
      </Title>
      {v.approval ? (
        <Section title="Approved">
          <p className="flex items-start gap-2 text-[17px] text-ink">
            <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-emerald-700" />
            <span>
              {v.approval.how === 'link' && <><b>{v.approval.by}</b> approved with the private link. </>}
              <b>{v.approval.approved.length} items</b> approved on {new Date(v.approval.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}.
            </span>
          </p>
          {v.approval.rejected.length > 0 && <p className="mt-3 text-[15px] text-ink">Rejected: {v.approval.rejected.map((x) => (x.startsWith('attr:') ? (attrs.find((y) => `attr:${y.id}` === x)?.label ?? 'attribute') : x).replace(/^(kw|area):/, '').replace(/^(cat|svc):(add|remove|main|text):?/, (_, a, b) => `${b} ${a === 'cat' ? 'category' : 'service'} `)).join(', ')}</p>}
          {!v.finished_at && !v.changes.length && (
            <Button variant="outline" className="mt-4" disabled={!!c.busy} onClick={() => window.confirm('Reopen? It has to be approved again.') && void c.run('reopen')}>
              Change something (needs a new approval)
            </Button>
          )}
        </Section>
      ) : (
        <>
          {c.busy === 'text' && (
            <Section>
              <Working>Writing a description and loading the profile links…</Working>
            </Section>
          )}
          <Done title="Business details" text="your business details are checked!" edit="Edit Details" onEdit={() => c.go(1)}>
            {of('name').length ? <p><b>Business name:</b> {p.title} → {of('name')[0].after}</p> : <p>{p.title}</p>}
            {of('website').map((x) => <p key={x.id}><b>Website link:</b> {x.before} → {x.after}</p>)}
            {of('hours').map((x) => <div key={x.id}><b>New opening hours</b><p className="whitespace-pre-line">{x.after}</p></div>)}
          </Done>
          <Done title="Categories" text="your categories are ready!" edit="Edit Categories" onEdit={() => c.go(2)}>
            <p>{approvedCats(v.data).map((x) => x.name).join(', ')}</p>
            {main && <p><b>Main category:</b> {main.before} → {main.after}</p>}
            {lines('categories')}
          </Done>
          <Done title="Services" text="your services are ready!" edit="Edit Services" onEdit={() => c.go(3)}>
            <p>{cores(v.data).map((x) => x.name).join(', ')}</p>
            {lines('services')}
          </Done>
          {c.busy === 'extras' && !t?.services && (
            <Section title="Service descriptions">
              <Working>Writing a description for each chosen service and loading the attributes…</Working>
            </Section>
          )}
          {t && !t.services && c.busy !== 'extras' && (
            <Section title="Service descriptions and attributes">
              <Note>
                {c.failed?.action !== 'extras'
                  ? 'Not loaded yet.'
                  : /unknown action/i.test(c.failed.message)
                    ? 'The old onboarding function is still in Supabase. Replace it with supabase/dashboard/onboarding/index.ts, then press “Load again”.'
                    : `Could not load: ${c.failed.message}`}
              </Note>
              <Button className="mt-4" icon={RefreshCw} disabled={!!c.busy} onClick={() => c.run('extras')}>
                Load again
              </Button>
            </Section>
          )}
          {t?.services && !attrs.length && (
            <Section title="Attributes">
              <p className="text-[15px] text-ink">Google sent no yes/no attributes for this business. </p>
            </Section>
          )}
          {t?.services &&
            (t.servicesDone ? (
              <Done title="Service descriptions" text="your service descriptions are ready!" edit="Edit Service Descriptions" onEdit={() => editText({ servicesDone: false })}>
                <p>{picks.map((x) => x.label).join(', ')}</p>
              </Done>
            ) : (
              <Section
                title="Service descriptions"
                right={
                  picks.some((x) => !x.current) && (
                    <Button variant="outline" icon={c.busy === 'extras' ? Loader2 : RefreshCw} disabled={!!c.busy} onClick={() => c.run('extras', { again: true })}>
                      Write again
                    </Button>
                  )
                }
              >
                <ul className="divide-y divide-line rounded-lg border border-line">
                  {picks.map((x) => (
                    <li key={x.label} className="px-4 py-3">
                      <label className="block text-[16px] font-semibold text-ink">
                        {x.label}
                        <Textarea
                          className="mt-1.5 min-h-16 font-normal"
                          rows={2}
                          maxLength={300}
                          value={x.description}
                          onChange={(e) => editText({ services: [...(t.services ?? []).filter((y) => norm(y.label) !== norm(x.label)), { label: x.label, description: e.target.value }] })}
                        />
                      </label>
                    </li>
                  ))}
                </ul>
                <Button className="mt-4" icon={Check} onClick={() => editText({ servicesDone: true })}>
                  Done
                </Button>
              </Section>
            ))}
          {attrs.length > 0 &&
            (t?.attributesDone ? (
              <Done title="Attributes" text="your attributes are ready!" edit="Edit Attributes" onEdit={() => editText({ attributesDone: false })}>
                <p>{attrs.filter((x) => x.value).map((x) => x.label).join(', ') || 'None turned on.'}</p>
                {of('attributes').length > 0 && <p><b>Changing on Google:</b> {of('attributes').map((x) => `${x.label}: ${x.after}`).join(', ')}</p>}
              </Done>
            ) : (
              <Section title="Attributes">
                <div className="grid gap-x-6 gap-y-4 rounded-xl bg-canvas p-4 sm:grid-cols-2 lg:grid-cols-3">
                  {attrs.map((x) => (
                    <div key={x.id} className="flex items-center gap-3">
                      {/* Turned off again = back to what Google has; a No is only sent for something that is Yes there now */}
                      <Toggle checked={!!x.value} label={x.label} onChange={(on) => editText({ attributes: attrs.map((y) => (y === x ? { ...y, value: on ? true : y.current == null ? null : false } : y)) })} />
                      <span className="text-[15px] text-ink">
                        {x.label}
                        {x.group && <span className="block text-[14px] text-ink/75">{x.group}</span>}
                      </span>
                    </div>
                  ))}
                </div>
                <Button className="mt-4" icon={Check} onClick={() => editText({ attributesDone: true })}>
                  Done
                </Button>
              </Section>
            ))}
          <Done title="Keywords" text={`${n(kws.length, 'keyword', 'keywords')} ready!`} edit="Edit Keywords" onEdit={() => c.go(4)}>
            <p>{kws.join(', ')}</p>
          </Done>
          <Done title="Target areas" text={`${n(areas.length, 'target area', 'target areas')} ready!`} edit="Edit Areas" onEdit={() => c.go(5)}>
            <p>{areas.join(', ')}</p>
          </Done>
          {t?.description &&
            (editing === 'description' ? (
              <Section title="Business description">
                <p className="text-[15px] font-semibold text-ink">Now</p>
                <p className="mt-1 text-[15px] whitespace-pre-line text-ink/85">{t.description.current || 'No description yet.'}</p>
                <Checkbox className="mt-4 font-semibold" checked={t.description.use} onChange={(use) => c.edit('text', { ...t, description: { ...t.description!, use } })} label="Change it to" />
                <Textarea className="mt-2 min-h-40" value={t.description.value} maxLength={750} disabled={!t.description.use} aria-label="New description" onChange={(e) => c.edit('text', { ...t, description: { ...t.description!, value: e.target.value } })} />
                <p className="text-right text-[14px] text-ink/75">{t.description.value.length}/750</p>
                <Button icon={Check} onClick={() => setEditing('')}>
                  Done
                </Button>
              </Section>
            ) : (
              <Done title="Business description" text={of('description').length ? 'your new description is ready!' : 'your business description is ready!'} edit="Edit Description" onEdit={() => setEditing('description')}>
                <p className="whitespace-pre-line">{of('description')[0]?.after ?? (t.description.current || 'No description yet.')}</p>
              </Done>
            ))}
          {!!t?.links?.length &&
            (editing === 'links' ? (
              <Section title="Social and booking links">
                <div className="grid gap-3 md:grid-cols-2">
                  {t.links.map((l) => (
                    <label key={l.id} className="block text-[15px] font-medium text-ink">
                      {l.label}
                      <Input className="mt-1" type="url" value={l.value} placeholder="https://" onChange={(e) => c.edit('text', { ...t, links: t.links!.map((x) => (x.id === l.id ? { ...x, value: e.target.value } : x)) })} />
                    </label>
                  ))}
                </div>
                <Button className="mt-4" icon={Check} onClick={() => setEditing('')}>
                  Done
                </Button>
              </Section>
            ) : links.length || of('links').length ? (
              <Done title="Social and booking links" text="your links are ready!" edit="Edit Links" onEdit={() => setEditing('links')}>
                {links.map((l) => <p key={l.id} className="break-words"><b>{l.label}:</b> {l.value}</p>)}
                {of('links').filter((x) => x.after === 'Remove').map((x) => <p key={x.id} className="text-red-800"><b>Removing from Google:</b> {x.label}</p>)}
              </Done>
            ) : (
              <Section title="Social and booking links" right={<Button variant="outline" icon={Plus} onClick={() => setEditing('links')}>Add links</Button>} >
                <p className="text-[15px] text-ink">No links yet.</p>
              </Section>
            ))}
          {site === null ? (
            <WebsiteQuestion busy={siteBusy} onPick={pickSite} />
          ) : (
            site && (
              <Done title="Website" text="your website choice is saved!" edit="Edit Website" onEdit={() => setSite(null)}>
                <p>{site === 'own' ? 'Their own website' : 'Local Octo website'}</p>
              </Done>
            )
          )}
          {v.data.old && !changes.length ? (
            <Section title="Approval">
              <p className="text-[16px] text-ink">Nothing on Google changes, so there is nothing to approve.</p>
            </Section>
          ) : (
          <Section title="Approval">
            <div className="flex flex-wrap gap-3">
              <Button size="lg" icon={c.busy === 'approve' ? Loader2 : Check} disabled={!!c.busy || !t || (!site && !v.data.old)} onClick={async () => (await c.run('approve', { name: 'The client', rejected: [] }))?.approval && c.go(8)}>
                Approve
              </Button>
              {!v.approvalUrl && (
                <Button size="lg" variant="outline" icon={c.busy === 'approval_link' ? Loader2 : Send} disabled={!!c.busy || !t} onClick={() => c.run('approval_link')}>
                  Send a private link
                </Button>
              )}
            </div>
            {site === null && !v.data.old && <p className="mt-3 text-[15px] font-medium text-ink">Choose the website first.</p>}
            {v.approvalUrl && (
              <div className="mt-4 space-y-3">
                <div className="flex flex-wrap gap-2">
                  <Input readOnly className="min-w-64 flex-1" value={v.approvalUrl} aria-label="Approval link" onFocus={(e) => e.target.select()} />
                  <Button variant="outline" icon={Copy} onClick={() => navigator.clipboard.writeText(v.approvalUrl).then(() => toast('Link copied'), () => toast('Select the link and copy it', 'error'))}>
                    Copy link
                  </Button>
                  <a href={`https://wa.me/?text=${encodeURIComponent(`Please check and approve your Google profile plan: ${v.approvalUrl}`)}`} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#c9c9d6] px-4 text-[15px] font-medium text-ink hover:bg-canvas">
                    <ExternalLink className="size-4" /> WhatsApp
                  </a>
                </div>
                <p className="flex items-center gap-2 text-[15px] text-ink">
                  <Loader2 className="size-4 animate-spin text-brand-700" /> Waiting for the client. This page updates by itself.
                </p>
              </div>
            )}
          </Section>
          )}
        </>
      )}
    </>
  )
}

/* ---------------- 9. Launch ---------------- */

const STATUS = {
  waiting: ['Waiting', 'bg-[#ececf3] text-ink'],
  sent: ['Sent, Google is reviewing', 'bg-sky-100 text-sky-950'],
  live: ['Live', 'bg-emerald-100 text-emerald-900'],
  rejected: ['Rejected', 'bg-red-100 text-red-900'],
} as const
export function Launch({ c }: { c: Ctx }) {
  const { v } = c
  const [now, setNow] = useState('')
  const [closed, setClosed] = useState(false)
  const kws = (v.data.keywords?.items ?? []).filter((k) => k.selected && !v.approval?.rejected.includes(`kw:${k.text}`)).map((k) => k.text)
  const left = kws.filter((k) => !v.heatmaps[k])
  const open = v.changes.some((x) => x.status === 'waiting' || x.status === 'sent')
  const heat = async (force: boolean) => {
    setClosed(false)
    for (const k of left) {
      setNow(k)
      const r = await c.run('heatmap', { keyword: k, force })
      if (!r) break
      if (r.closed) {
        setClosed(true)
        break
      }
    }
    setNow('')
  }
  // One clicked dot = one lookup, also when it is clicked again while it loads
  const loading = useRef(new Map<string, Promise<DrillResult>>())
  const dot = (keyword: string, i: number) => {
    const key = `${keyword}:${i}`
    const p = loading.current.get(key) ?? c.ask<DrillResult>('dot', { keyword, i }).finally(() => loading.current.delete(key))
    loading.current.set(key, p)
    return p
  }
  const step = (n: number, done: boolean, title: string) => (
    <span className="flex items-center gap-3">
      <span className={cn('flex size-8 items-center justify-center rounded-full text-[15px] font-bold', done ? 'bg-emerald-700 text-white' : 'bg-brand-700 text-white')}>{done ? <Check className="size-5" /> : n}</span>
      {title}
    </span>
  )
  // The baseline audit (one heatmap per approved keyword) starts by itself after the approval
  const started = useRef(false)
  const old = !!v.data.old // was launched long ago: only new changes go to Google
  const start = !old && !!v.approval && !v.finished_at && !v.sent && left.length > 0
  useEffect(() => {
    if (!start || started.current || c.busy) return
    started.current = true
    void heat(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, c.busy])
  if (!v.approval && !(old && v.changes.length)) return <><Title n={9}>Launch</Title>{old ? <Section><p className="text-[16px] text-ink">This client is live already. Changes for Google show here after they are approved.</p></Section> : <Note>Not approved yet.</Note>}</>
  return (
    <>
      <Title n={9}>
        Launch
      </Title>
      {!old && <Section title={step(1, !left.length, 'Baseline audit')} sub={`${kws.length - left.length} of ${kws.length} keywords`}>
        {closed && (
          <div className="mb-4 space-y-3">
            <Note>The business is closed now, and Google shows closed businesses lower.</Note>
            <Button variant="outline" onClick={() => heat(true)}>
              Run it anyway
            </Button>
          </div>
        )}
        {left.length > 0 &&
          (now ? (
            <Working>Checking “{now}”…</Working>
          ) : (
            <Button size="lg" icon={Rocket} disabled={!!c.busy} onClick={() => heat(false)}>
              Run the baseline audit
            </Button>
          ))}
        <div className="grid gap-6 xl:grid-cols-2">
          {kws
            .filter((k) => v.heatmaps[k])
            .map((k) => {
              const h = v.heatmaps[k]
              return (
                <div key={k}>
                  <p className="text-[17px] font-semibold text-ink">{k}</p>
                  <p className="mb-2 text-[15px] text-ink/80">
                    Average {h.average > 20 ? '20+' : h.average} · #{rankText(h.center)} at the centre · found at {h.foundIn} of {h.points} spots
                  </p>
                  <RankMap lat={h.lat} lng={h.lng} size={h.size} stepKm={h.stepKm} grid={h.grid} spread={0.62} drill={{ id: `${c.bid}:${k}:${h.at ?? ''}`, load: (i) => dot(k, i) }} />
                </div>
              )
            })}
        </div>
      </Section>}
      {(old || !left.length || v.sent) && (
        <>
          <Section
            title={step(old ? 1 : 2, old ? !open && !(v.approval && !v.sent) : v.sent && !open, 'Changes on Google')}
            right={
              v.changes.length > 0 && open ? (
                <Button variant="outline" icon={c.busy === 'status' ? Loader2 : RefreshCw} disabled={!!c.busy} onClick={() => c.run('status')}>
                  Check now
                </Button>
              ) : undefined
            }
          >
            {v.changes.length ? (
              <>
                <Table min={760} head={<><Th>Change</Th><Th>Old</Th><Th>New</Th><Th>Status</Th></>}>
                  {v.changes.map((x) => (
                    <tr key={x.id}>
                      <Td className="font-semibold">{x.label}</Td>
                      <Td className="max-w-xs whitespace-pre-line">{x.old_value || '–'}</Td>
                      <Td className="max-w-xs whitespace-pre-line">{x.new_value || '–'}</Td>
                      <Td>
                        <span className={cn('inline-block rounded-full px-3 py-1 text-[14px] font-semibold', STATUS[x.status][1])}>{STATUS[x.status][0]}</span>
                        {x.reason && <p className="mt-1 text-[14px] text-red-900">{x.reason}</p>}
                      </Td>
                    </tr>
                  ))}
                </Table>
                {open && <p className="mt-3 text-[15px] text-ink">{old ? '' : 'You can finish now. '}The rest is sent and checked by itself every hour.</p>}
              </>
            ) : v.sent ? (
              <p className="text-[15px] text-ink">Nothing on the profile changes.</p>
            ) : (
              <Button size="lg" icon={c.busy === 'send' ? Loader2 : Send} disabled={!!c.busy || (left.length > 0 && !old)} onClick={() => c.run('send')}>
                Send the approved changes to Google
              </Button>
            )}
          </Section>
          {old ? null : v.finished_at ? (
            <Section title={step(3, true, 'Onboarding is finished')}>
              <p className="text-[16px] text-ink">Content can be made now. Turn on the automations you want for this client.</p>
              {v.tasks.length > 0 && (
                <>
                  <p className="mt-4 text-[16px] font-semibold text-ink">Setup tasks (also in Dashboard → My Tasks)</p>
                  <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
                    {v.tasks.map((t) => (
                      <li key={t.id} className="px-4 py-3">
                        <Link to={t.link} className={cn('text-[16px] font-medium text-brand-800 hover:underline', t.done_at && 'text-ink/60 line-through')}>
                          {t.title}
                        </Link>
                        {t.detail && <p className="text-[15px] text-ink/80">{t.detail}</p>}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className="mt-5 flex flex-wrap gap-3">
                <Link to="/automation" className="inline-flex h-11 items-center rounded-lg bg-brand-700 px-5 text-[15px] font-medium text-white hover:bg-brand-800">
                  Set up automations
                </Link>
                <Link to="/business" className="inline-flex h-11 items-center rounded-lg border border-line px-5 text-[15px] font-medium text-ink hover:bg-canvas">
                  Go to Business
                </Link>
              </div>
            </Section>
          ) : (
            <Section title={step(3, false, 'Finish')} sub={`Locks the keywords for ${v.logic.lockDays} days.`}>
              <Button size="lg" icon={c.busy === 'finish' ? Loader2 : CheckCircle2} disabled={!!c.busy || left.length > 0 || !v.sent} onClick={() => c.run('finish')}>
                Finish onboarding
              </Button>
            </Section>
          )}
        </>
      )}
    </>
  )
}
