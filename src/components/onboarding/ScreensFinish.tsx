// src/components/onboarding/ScreensFinish.tsx
// Onboarding screens 5–9: Keywords, Areas, Content map, Approval, Launch.
import { Fragment, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Check, CheckCircle2, ChevronDown, Copy, ExternalLink, Loader2, Plus, RefreshCw, Rocket, Send, X } from 'lucide-react'
import { Button, Checkbox, Input, Textarea } from '../ui/primitives'
import { useToast } from '../ui/Toast'
import { AreaPickerView, type GeoResult } from '../audit/AreaPicker'
import { RankMap, rankText } from '../audit/RankMap'
import { invokeFn } from '../../lib/supabase'
import { cn } from '../../lib/utils'
import { approvedCats, buildChanges, capsFor, cores, isNearMe, minNeeded, type AreaItem, type KwItem, type MapGroup } from '../../../supabase/functions/_shared/onboardingRules'
import { Ask, Choice, Note, rankLabel, Section, Table, Td, Th, Title, Working, type Ctx } from './ui'

/* ---------------- 5. Keywords ---------------- */

export function Keywords({ c }: { c: Ctx }) {
  const d = c.v.data.keywords
  const items = d?.items ?? []
  const core = cores(c.v.data)
  const caps = capsFor(core.length ? core : [{ id: '' } as never], c.v.logic)
  const [open, setOpen] = useState('')
  const [all, setAll] = useState<Record<string, boolean>>({})
  const [text, setText] = useState('')
  const [svc, setSvc] = useState('')
  const [reason, setReason] = useState('')
  const [ranking, setRanking] = useState('')
  const build = async () => {
    const r = await c.run('keywords')
    if (!r) return
    // One service at a time, so the call goes on while the rest loads
    for (const s of cores(r.data)) {
      setRanking(s.name)
      if (!(await c.run('rank', { serviceId: s.id }))) break
    }
    setRanking('')
  }
  useEffect(() => {
    if (!d?.built && !c.locked && !c.busy) void build()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d?.built])
  const put = (next: KwItem[]) => c.edit('keywords', { ...d, items: next })
  const toggle = (k: KwItem) => put(items.map((x) => (x.text === k.text ? { ...x, selected: !x.selected } : x)))
  const sel = items.filter((k) => k.selected)
  const checked = items.filter((k) => k.ranked && !k.failed)
  const review = [...new Set(sel.map((k) => k.otherCat).filter(Boolean))]
  return (
    <>
      <Title n={5} sub={`The best ${minNeeded(core, c.v.logic)} to ${c.v.logic.maxKeywords} searches to rank for. Score = business value × demand × chance of winning, highest 27.`}>
        Keywords
      </Title>
      <Ask q={['What do customers call this service in their own words?']} />
      {c.busy === 'keywords' || !d?.built ? (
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
          <Section
            title={`${sel.length} selected`}
            sub={`Searches per month in ${d.city || 'the city'}. Similar keywords can share one combined figure, so never add them together.`}
            right={
              <Button variant="outline" icon={RefreshCw} disabled={!!c.busy || !!ranking || c.locked} onClick={build}>
                Find again
              </Button>
            }
          >
            <div className="flex flex-wrap gap-2">
              {sel.map((k) => (
                <span key={k.text} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-900 px-3 py-1.5 text-[15px] font-medium text-white">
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
          {core.map((s) => {
            const list = items.filter((k) => k.serviceId === s.id)
            const top = all[s.id] ? list : list.filter((k, i) => i < 6 || k.selected || k.own)
            const n = list.filter((k) => k.selected).length
            return (
              <Section key={s.id} title={s.name} right={<span className={cn('text-[15px] font-semibold', n > caps[s.id] ? 'text-red-800' : 'text-ink')}>{n} of at most {caps[s.id]}</span>}>
                <Table min={820} head={<><Th className="w-[38%]">Keyword</Th><Th>Searches a month</Th><Th>Rank now</Th><Th>Score</Th><Th>Top 5</Th></>}>
                  {top.map((k) => (
                    <Fragment key={k.text}>
                      <tr className={cn(k.selected && 'bg-brand-50')}>
                        <Td>
                          <Checkbox checked={k.selected} onChange={() => !c.locked && !k.wrongKind && toggle(k)} label={<b className={cn(!k.selected && 'font-medium')}>{k.text}</b>} className={cn('items-start', k.wrongKind && 'opacity-60')} />
                          {k.wrongKind && <p className="mt-1 text-[14px] font-medium text-red-800">Rejected: the top results are a different kind of business</p>}
                          {isNearMe(k.text) && k.selected && <p className="mt-1 text-[14px] text-ink/75">For tracking only, never written into content</p>}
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
                          <span className="block text-[14px] text-ink/75">
                            {k.sV} × {k.sD} × {k.sC}
                            {!k.ranked || k.failed ? ' (incomplete)' : ''}
                          </span>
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
                </Table>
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
  const put = (next: AreaItem[]) => c.edit('areas', { ...d, items: next, audit })
  const setAudit = (x: Partial<NonNullable<typeof audit>>) => audit && !c.locked && c.edit('areas', { items, audit: { ...audit, ...x } })
  const { minAreas, maxAreas } = c.v.logic
  return (
    <>
      <Title n={6} sub={`Choose ${minAreas} to ${maxAreas} areas where current customers live. A whole city can’t be a target area.`}>
        Areas
      </Title>
      <Ask q={['Which areas do your current customers come from?']} />
      <Section title={`Target areas (${items.length} of ${maxAreas})`} sub="This is not Google’s service area field. That one only shows customers where the business travels to.">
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
          <Input className="max-w-sm" value={name} onChange={(e) => setName(e.target.value)} placeholder="Area, e.g. JP Nagar" aria-label="Area" />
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
              <button type="button" disabled={c.locked} onClick={() => put(items.filter((x) => x !== a))} aria-label={`Remove ${a.name}`} className="ml-auto rounded p-1.5 text-red-800 hover:bg-red-50">
                <X className="size-5" />
              </button>
            </li>
          ))}
        </ul>
      </Section>
      {audit && (
        <Section title="Ranking map area" sub="The first heatmap and later audits measure this area. Keep it the same so results stay comparable.">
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

type PageCheck = { url: string; match: 'match' | 'other' | 'unsure' | 'broken'; detail: string; home: boolean }
export function ContentMap({ c }: { c: Ctx }) {
  const toast = useToast()
  const d = c.v.data.map
  const groups = d?.groups ?? []
  const [checking, setChecking] = useState('')
  const [draft, setDraft] = useState<Record<string, string>>({})
  // Built when it's opened, and again when the keywords or areas behind it changed
  const words = (list: string[]) => [...list].sort().join('|')
  const areaNames = (c.v.data.areas?.items ?? []).map((a) => a.name)
  const old = words((c.v.data.keywords?.items ?? []).filter((k) => k.selected).map((k) => k.text)) !== words(groups.flatMap((g) => g.keywords)) || groups.some((g) => g.areas.some((a) => !areaNames.includes(a)))
  useEffect(() => {
    if ((!d?.built || old) && !c.locked && !c.busy) void c.run('map')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const put = (id: string, x: Partial<MapGroup>) => c.edit('map', { ...d, groups: groups.map((g) => (g.serviceId === id ? { ...g, ...x } : g)) })
  const check = async (g: MapGroup) => {
    const url = (draft[g.serviceId] ?? g.page).trim()
    if (!url) return
    setChecking(g.serviceId)
    try {
      const r = await c.ask<PageCheck>('page_check', { url })
      if (r.match === 'other' || r.match === 'broken') {
        put(g.serviceId, { page: '', pageStatus: 'build', pageNote: r.detail })
        toast(r.detail, 'error')
      } else put(g.serviceId, { page: r.url, pageStatus: 'live', pageNote: r.home ? 'This is the homepage. A page of its own works better.' : r.detail })
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not check the page', 'error')
    } finally {
      setChecking('')
    }
  }
  const cats = approvedCats(c.v.data)
  return (
    <>
      <Title n={7} sub="Each group of keywords gets one website page. No page yet? Google posts still go out; blogs about it wait until the page is live.">
        Content map
      </Title>
      <Ask q={['Which website page is for this branch, and who can edit it?']} />
      {c.busy === 'map' || !d?.built ? (
        <Section>
          <Working>Looking for the right page of the website for each service…</Working>
        </Section>
      ) : (
        <>
          {groups.map((g) => (
            <Section
              key={g.serviceId}
              title={g.service}
              right={
                <span className={cn('rounded-full px-3 py-1 text-[14px] font-semibold', g.pageStatus === 'live' ? 'bg-emerald-100 text-emerald-900' : g.pageStatus === 'build' ? 'bg-amber-100 text-amber-950' : 'bg-red-100 text-red-900')}>
                  {g.pageStatus === 'live' ? 'Page is live' : g.pageStatus === 'build' ? 'Page to build' : 'Choose a page'}
                </span>
              }
            >
              <dl className="grid gap-x-8 gap-y-4 md:grid-cols-2">
                <div className="md:col-span-2">
                  <dt className="text-[15px] font-semibold text-ink">Website page</dt>
                  <dd className="mt-1.5 flex flex-wrap items-center gap-2">
                    <Input className="min-w-64 flex-1" value={draft[g.serviceId] ?? g.page} disabled={c.locked} onChange={(e) => setDraft({ ...draft, [g.serviceId]: e.target.value })} placeholder="https://…" aria-label={`Page for ${g.service}`} />
                    <Button variant="outline" icon={checking === g.serviceId ? Loader2 : Check} disabled={!!checking || c.locked || !(draft[g.serviceId] ?? g.page).trim()} onClick={() => check(g)}>
                      Use this page
                    </Button>
                    <Button variant="outline" disabled={c.locked || g.pageStatus === 'build'} onClick={() => (put(g.serviceId, { page: '', pageStatus: 'build', pageNote: '' }), setDraft({ ...draft, [g.serviceId]: '' }))}>
                      No page, build one
                    </Button>
                  </dd>
                  {g.pageNote && <p className="mt-1.5 text-[15px] break-words text-ink/80">{g.pageNote}</p>}
                </div>
                <div>
                  <dt className="text-[15px] font-semibold text-ink">Keywords</dt>
                  <dd className="mt-1 text-[15px] text-ink">{g.keywords.join(', ')}</dd>
                </div>
                <div>
                  <dt className="text-[15px] font-semibold text-ink">Services</dt>
                  <dd className="mt-1 text-[15px] text-ink">{g.services.join(', ')}</dd>
                </div>
                <div>
                  <dt className="text-[15px] font-semibold text-ink">Google category</dt>
                  <dd className="mt-1">
                    <select value={g.category} disabled={c.locked} onChange={(e) => put(g.serviceId, { category: e.target.value })} aria-label={`Category for ${g.service}`} className="h-10 rounded-lg border border-line bg-white px-3 text-[15px]">
                      {cats.map((x) => (
                        <option key={x.name}>{x.name}</option>
                      ))}
                    </select>
                  </dd>
                </div>
                <div>
                  <dt className="text-[15px] font-semibold text-ink">Priority</dt>
                  <dd className="mt-1">
                    <Choice label={`${g.service} priority`} value={g.priority} disabled={c.locked} options={[['high', 'High'], ['normal', 'Normal']]} onChange={(priority) => put(g.serviceId, { priority })} />
                  </dd>
                </div>
                <div className="md:col-span-2">
                  <dt className="text-[15px] font-semibold text-ink">Target areas</dt>
                  <dd className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
                    {(c.v.data.areas?.items ?? []).map((a) => (
                      <Checkbox key={a.name} checked={g.areas.includes(a.name)} onChange={(on) => !c.locked && put(g.serviceId, { areas: on ? [...g.areas, a.name] : g.areas.filter((x) => x !== a.name) })} label={a.name} />
                    ))}
                  </dd>
                </div>
              </dl>
            </Section>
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

export function ApprovalScreen({ c }: { c: Ctx }) {
  const toast = useToast()
  const { v } = c
  const p = v.profile
  const t = v.data.text
  const [name, setName] = useState('')
  const [no, setNo] = useState<string[]>([])
  const [method, setMethod] = useState<'link' | 'call'>('link')
  useEffect(() => {
    if (p && !t && !c.locked && !c.busy) void c.run('text')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!p, !!t])
  if (!p) return <><Title n={8} sub="The client agrees to everything before anything goes to Google.">Approval</Title><Note>Connect Google on screen 1 first. Approval needs the real profile to show what changes.</Note></>
  const changes = buildChanges(v.data, p)
  const flip = (id: string) => setNo((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]))
  const tick = (id: string, label: string) => <Checkbox key={id} checked={!no.includes(id)} onChange={() => flip(id)} label={label} className="mr-5" />
  return (
    <>
      <Title n={8} sub="The client sees the keywords, areas and every profile change, before and after, and can reject single items.">
        Approval
      </Title>
      <Ask q={['Who approves changes and content from now on?']} />
      {v.approval ? (
        <Section title="Approved">
          <p className="flex items-start gap-2 text-[17px] text-ink">
            <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-emerald-700" />
            <span>
              <b>{v.approval.by}</b> approved {v.approval.approved.length} items {v.approval.how === 'link' ? 'with the private link' : 'on the call'} on {new Date(v.approval.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}.
            </span>
          </p>
          {v.approval.rejected.length > 0 && <p className="mt-3 text-[15px] text-ink">Rejected: {v.approval.rejected.map((x) => x.replace(/^(kw|area):/, '').replace(/^(cat|svc):(add|remove|main):?/, (_, a, b) => `${b} ${a === 'cat' ? 'category' : 'service'} `)).join(', ')}</p>}
          {!v.finished_at && !v.changes.length && (
            <Button variant="outline" className="mt-4" disabled={!!c.busy} onClick={() => window.confirm('Reopen? The client has to approve again.') && void c.run('reopen')}>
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
          {t?.description && (
            <Section title="Description" sub="Optional. Part of what the client approves.">
              <p className="text-[15px] font-semibold text-ink">Now</p>
              <p className="mt-1 text-[15px] whitespace-pre-line text-ink/85">{t.description.current || 'No description yet.'}</p>
              <Checkbox className="mt-4 font-semibold" checked={t.description.use} onChange={(use) => c.edit('text', { ...t, description: { ...t.description!, use } })} label="Change it to" />
              <Textarea className="mt-2 min-h-40" value={t.description.value} maxLength={750} disabled={!t.description.use} aria-label="New description" onChange={(e) => c.edit('text', { ...t, description: { ...t.description!, value: e.target.value } })} />
              <p className="text-right text-[14px] text-ink/75">{t.description.value.length}/750</p>
            </Section>
          )}
          {!!t?.links?.length && (
            <Section title="Social and booking links" sub="Optional.">
              <div className="grid gap-3 md:grid-cols-2">
                {t.links.map((l) => (
                  <label key={l.id} className="block text-[15px] font-medium text-ink">
                    {l.label}
                    <Input className="mt-1" type="url" value={l.value} placeholder="https://" onChange={(e) => c.edit('text', { ...t, links: t.links!.map((x) => (x.id === l.id ? { ...x, value: e.target.value } : x)) })} />
                  </label>
                ))}
              </div>
            </Section>
          )}
          <Section title={`Changes to the Google profile (${changes.length})`}>
            {changes.length ? (
              <Table min={620} head={<><Th>What</Th><Th>Before</Th><Th>After</Th></>}>
                {changes.map((x) => (
                  <tr key={x.id}>
                    <Td className="font-semibold">{x.label}</Td>
                    <Td className="max-w-sm whitespace-pre-line">{x.before}</Td>
                    <Td className="max-w-sm font-medium whitespace-pre-line">{x.after}</Td>
                  </tr>
                ))}
              </Table>
            ) : (
              <p className="text-[15px] text-ink">Nothing on the profile changes. The client approves the keywords and areas.</p>
            )}
          </Section>
          <Section title="How does the client approve?">
            <Choice label="How the client approves" value={method} options={[['link', 'Send a private link'], ['call', 'Approve now on the call']]} onChange={setMethod} />
            {method === 'link' ? (
              <div className="mt-4 space-y-3">
                {v.approvalUrl ? (
                  <>
                    <div className="flex flex-wrap gap-2">
                      <Input readOnly className="min-w-64 flex-1" value={v.approvalUrl} aria-label="Approval link" onFocus={(e) => e.target.select()} />
                      <Button icon={Copy} onClick={() => navigator.clipboard.writeText(v.approvalUrl).then(() => toast('Link copied'), () => toast('Select the link and copy it', 'error'))}>
                        Copy link
                      </Button>
                      <a href={`https://wa.me/?text=${encodeURIComponent(`Please check and approve your Google profile plan: ${v.approvalUrl}`)}`} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#c9c9d6] px-4 text-[15px] font-medium text-ink hover:bg-canvas">
                        <ExternalLink className="size-4" /> WhatsApp
                      </a>
                    </div>
                    <p className="flex items-center gap-2 text-[15px] text-ink">
                      <Loader2 className="size-4 animate-spin text-brand-700" /> Waiting for the client. This page updates by itself.
                    </p>
                  </>
                ) : (
                  <Button size="lg" icon={c.busy === 'approval_link' ? Loader2 : Send} disabled={!!c.busy} onClick={() => c.run('approval_link')}>
                    Create the approval link
                  </Button>
                )}
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                <p className="text-[15px] text-ink">Read each item to the client and untick what they reject.</p>
                <div>
                  <p className="font-semibold text-ink">Keywords</p>
                  {(v.data.keywords?.items ?? []).filter((k) => k.selected).map((k) => tick(`kw:${k.text}`, k.text))}
                </div>
                <div>
                  <p className="font-semibold text-ink">Target areas</p>
                  {(v.data.areas?.items ?? []).map((a) => tick(`area:${a.name}`, a.name))}
                </div>
                {changes.length > 0 && (
                  <div>
                    <p className="font-semibold text-ink">Profile changes</p>
                    {changes.map((x) => (
                      <div key={x.id}>{tick(x.id, `${x.label}: ${x.id.includes(':remove:') ? `remove ${x.before}` : x.after.length > 90 ? 'the new text above' : x.after}`)}</div>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-end gap-2">
                  <label className="text-[15px] font-medium text-ink">
                    Client’s name
                    <Input className="mt-1 block max-w-64" value={name} onChange={(e) => setName(e.target.value)} />
                  </label>
                  <Button size="lg" icon={c.busy === 'approve' ? Loader2 : Check} disabled={!!c.busy || name.trim().length < 2} onClick={() => c.run('approve', { name, rejected: no })}>
                    Save approval
                  </Button>
                </div>
              </div>
            )}
          </Section>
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
  const step = (n: number, done: boolean, title: string) => (
    <span className="flex items-center gap-3">
      <span className={cn('flex size-8 items-center justify-center rounded-full text-[15px] font-bold', done ? 'bg-emerald-700 text-white' : 'bg-brand-900 text-white')}>{done ? <Check className="size-5" /> : n}</span>
      {title}
    </span>
  )
  if (!v.approval) return <><Title n={9} sub="The first heatmap, then the approved changes.">Launch</Title><Note>The client has not approved yet.</Note></>
  return (
    <>
      <Title n={9} sub="The heatmap runs before any change, so every later rise or drop can be measured.">
        Launch
      </Title>
      <Section title={step(1, !left.length, 'First heatmap')} sub={`${kws.length - left.length} of ${kws.length} keywords saved. Run it while the business is open.`}>
        {closed && (
          <div className="mb-4 space-y-3">
            <Note>The business is closed now, and Google shows closed businesses lower. Run it during opening hours for a fair start.</Note>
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
              Run the first heatmap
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
                  <RankMap lat={h.lat} lng={h.lng} size={h.size} stepKm={h.stepKm} grid={h.grid} spread={0.62} />
                </div>
              )
            })}
        </div>
      </Section>
      <Section
        title={step(2, v.sent && !open, 'Changes on Google')}
        sub="Order: business name first, then categories and services once the new name is live. “Sent” does not mean “live”: Google reviews edits."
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
            {open && <p className="mt-3 text-[15px] text-ink">You can finish now. The rest is sent and checked by itself every hour.</p>}
          </>
        ) : v.sent ? (
          <p className="text-[15px] text-ink">Nothing on the profile changes.</p>
        ) : (
          <Button size="lg" icon={c.busy === 'send' ? Loader2 : Send} disabled={!!c.busy || left.length > 0} onClick={() => c.run('send')}>
            Send the approved changes to Google
          </Button>
        )}
      </Section>
      {v.finished_at ? (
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
        <Section title={step(3, false, 'Finish')} sub={`Creates the setup tasks, opens content and locks the keywords for ${v.logic.lockDays} days. Blogs about services without a page wait.`}>
          <Button size="lg" icon={c.busy === 'finish' ? Loader2 : CheckCircle2} disabled={!!c.busy || left.length > 0 || !v.sent} onClick={() => c.run('finish')}>
            Finish onboarding
          </Button>
        </Section>
      )}
    </>
  )
}
