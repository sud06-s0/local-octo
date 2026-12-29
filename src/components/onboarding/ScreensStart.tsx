// src/components/onboarding/ScreensStart.tsx
// Onboarding screens 1–4: Connect, Health check, Categories, Services.
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ExternalLink, ImagePlus, Link2, Loader2, MapPin, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Button, Checkbox, Input } from '../ui/primitives'
import { openGooglePicker } from '../GoogleConnectFlow'
import { useStore } from '../../store/AppStore'
import { db } from '../../lib/supabase'
import { uploadFile } from '../../lib/storage'
import { cn } from '../../lib/utils'
import { catOn, clock, cores, healthItems, suggestName, type CatItem, type HealthData, type HealthKey, type SvcItem, dayHours, dayName, hoursProblem, sameHours, WEEK, type Hour } from '../../../supabase/functions/_shared/onboardingRules'
import { Choice, ColourTag, Note, Section, Table, Td, Th, Title, Working, type Any, type Ctx, plainMessage, usePlainToast } from './ui'

function Upload({ bid, name, label, onDone }: { bid: string; name: string; label: string; onDone: (url: string) => void }) {
  const toast = usePlainToast()
  const [busy, setBusy] = useState(false)
  return (
    <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-[#c9c9d6] bg-white px-4 text-[15px] font-medium text-ink hover:bg-canvas">
      {busy ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />} {label}
      <input
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (!f) return
          setBusy(true)
          try {
            onDone((await uploadFile(bid, `${name}-${Date.now()}.${(f.name.split('.').pop() || 'png').toLowerCase()}`, f, f.type)).url)
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Upload failed', 'error')
          } finally {
            setBusy(false)
          }
        }}
      />
    </label>
  )
}

/* ---------------- 1. Connect ---------------- */

export function Connect({ c, logo, onLogo }: { c: Ctx; logo: string; onLogo: (url: string) => void }) {
  const { google, connectGoogle } = useStore()
  const toast = usePlainToast()
  const p = c.v.profile
  const ready = !!google?.connected && !google.needsLocation
  // Google was just connected, or the location picked: copy the profile
  useEffect(() => {
    if (ready && !p && !c.locked) void c.run('connect')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, !!p])
  const saveLogo = async (url: string) => {
    // On top of the latest saved settings (switches flipped meanwhile stay as they are)
    const { data } = await db().from('businesses').select('post_settings, video_settings').eq('id', c.bid).maybeSingle()
    const { error } = await db()
      .from('businesses')
      .update({ post_settings: { ...((data?.post_settings as Any) ?? {}), logoUrl: url }, video_settings: { ...((data?.video_settings as Any) ?? {}), logoUrl: url } })
      .eq('id', c.bid)
    if (error) return toast(error.message, 'error')
    onLogo(url)
  }
  return (
    <>
      <Title n={1}>
        Connect
      </Title>
      <Section title="Google profile">
        {p ? (
          <div className="space-y-4">
            <div className="rounded-lg bg-canvas p-4">
              <p className="text-[18px] font-semibold text-ink">{p.title}</p>
              <p className="mt-1 text-[15px] text-ink/80">{p.address}</p>
              <p className="mt-1 text-[15px] text-ink/80">
                {p.categories.map((x) => x.name).join(', ') || 'No category'} · {p.services.length} services
              </p>
            </div>
            <Checkbox checked={!!c.v.data.connect?.ok} onChange={(ok) => !c.locked && c.edit('connect', { ...c.v.data.connect, ok })} label={<b>This is the right location</b>} className="text-[16px]" />
            {c.v.original_at && <p className="text-[14px] text-ink/70">Copy saved on {new Date(c.v.original_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}. It never changes.</p>}
          </div>
        ) : c.busy === 'connect' ? (
          <Working>Copying the Google profile…</Working>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {google?.connected ? (
                <Button size="lg" icon={MapPin} onClick={openGooglePicker}>
                  Choose the location
                </Button>
              ) : (
                <Button size="lg" icon={Link2} onClick={() => connectGoogle().catch((e) => toast(e instanceof Error ? e.message : 'Could not open Google', 'error'))}>
                  Connect Google
                </Button>
              )}
            </div>
            <p className="text-[15px] text-ink/80">The client signs in with the Google account that manages the business. If they are not next to you, share your screen or send them an invite link from Add a business.</p>
            <Checkbox
              checked={!!c.v.data.connect?.noAccess}
              onChange={(noAccess) => c.edit('connect', { ...c.v.data.connect, noAccess })}
              label="The client can’t give access now. Go on with screens 3 to 7 by hand; approval and launch stay closed until Google is connected."
              className="items-start"
            />
          </div>
        )}
      </Section>
      <Section title="Logo">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex h-24 w-48 items-center justify-center overflow-hidden rounded-lg border border-line bg-canvas p-2">{logo ? <img src={logo} alt="Logo" className="max-h-full max-w-full object-contain" /> : <ImagePlus className="size-8 text-muted" />}</div>
          <Upload bid={c.bid} name="logo" label={logo ? 'Change logo' : 'Upload logo'} onDone={saveLogo} />
        </div>
      </Section>
    </>
  )
}

/* ---------------- 2. Health check ---------------- */

const DECISIONS: ['fix' | 'confirm' | 'refused', string][] = [
  ['fix', 'Fix'],
  ['confirm', 'Client will confirm'],
  ['refused', 'Client refused'],
]
/** The week as Google shows it: 09:30–17:30, or Closed */
function WeekHours({ hours }: { hours: Hour[] }) {
  return (
    <dl className="mb-3 grid w-fit grid-cols-[auto_auto] gap-x-12 gap-y-1.5 text-[16px] text-ink">
      {WEEK.map((d) => (
        <Fragment key={d}>
          <dt>{dayName(d)}</dt>
          <dd className="font-medium">{dayHours(hours, d)}</dd>
        </Fragment>
      ))}
    </dl>
  )
}
/** Change the week, day by day. Midnight is typed as 00:00. */
function EditHours({ hours, onSave, onCancel }: { hours: Hour[]; onSave: (h: Hour[]) => void; onCancel: () => void }) {
  const [week, setWeek] = useState<Hour[][]>(() => WEEK.map((d) => hours.filter((h) => h.day === d).sort((a, b) => a.open.localeCompare(b.open))))
  const put = (n: number, list: Hour[]) => setWeek(week.map((x, i) => (i === n ? list : x)))
  const list = week.flat()
  const problem = hoursProblem(list)
  return (
    <div className="mb-3 space-y-3">
      <ul className="divide-y divide-line rounded-lg border border-line">
        {WEEK.map((d, n) => {
          const last = week.slice(0, n).reverse().find((x) => x.length) // opens like the day above
          return (
            <li key={d} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3">
              <Checkbox className="w-36 pt-2 font-medium" checked={week[n].length > 0} onChange={(on) => put(n, on ? (last ?? [{ day: d, open: '09:30', close: '17:30' }]).map((x) => ({ ...x, day: d })) : [])} label={dayName(d)} />
              {!week[n].length ? (
                <p className="pt-2 text-[15px] text-ink">Closed</p>
              ) : (
                <div className="space-y-2">
                  {week[n].map((x, i) => (
                    <div key={i} className="grid grid-cols-[8.5rem_auto_8.5rem_auto] items-center gap-2 max-sm:grid-cols-[7.5rem_auto_7.5rem_auto]">
                      <Input type="time" value={x.open} onChange={(e) => put(n, week[n].map((y, j) => (j === i ? { ...y, open: e.target.value } : y)))} aria-label={`${dayName(d)} opens`} />
                      <span className="text-ink">to</span>
                      <Input type="time" value={x.close === '24:00' ? '00:00' : x.close} onChange={(e) => put(n, week[n].map((y, j) => (j === i ? { ...y, close: e.target.value === '00:00' ? '24:00' : e.target.value } : y)))} aria-label={`${dayName(d)} closes`} />
                      {i > 0 && (
                        <button type="button" aria-label={`Remove ${dayName(d)} second time`} onClick={() => put(n, week[n].filter((_, j) => j !== i))} className="rounded p-1.5 text-red-700 hover:bg-red-50">
                          <Trash2 className="size-4" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {week[n].length > 0 && week[n].length < 3 && (
                <button type="button" onClick={() => put(n, [...week[n], { day: d, open: '', close: '' }])} className="mt-2 rounded px-1 text-[15px] font-medium text-brand-800 hover:underline">
                  Add another time
                </button>
              )}
            </li>
          )
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button icon={Check} disabled={!!problem} onClick={() => onSave(list)}>
          Save hours
        </Button>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        {problem && <p className="text-[15px] font-medium text-red-800">{problem}</p>}
      </div>
    </div>
  )
}

export function Health({ c }: { c: Ctx }) {
  const [editing, setEditing] = useState(false) // opening hours
  const p = c.v.profile
  const h: HealthData = c.v.data.health ?? {}
  const checked = h.reviewCount != null
  useEffect(() => {
    if (p && !checked && !c.locked) void c.run('health')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!p, checked])
  const [svc, setSvc] = useState('')
  const [till, setTill] = useState('18:00')
  const set = (x: Partial<HealthData>) => !c.locked && c.edit('health', { ...h, ...x })
  const decide = (k: HealthKey, x: Any) => set({ decisions: { ...h.decisions, [k]: { decision: '', note: '', ...h.decisions?.[k], ...x } } })
  const items = p ? healthItems(p, h, c.v.logic) : []
  return (
    <>
      <Title n={2}>
        Health check
      </Title>
      {!p ? (
        <Note>Connect Google to check the profile. You can go on and come back to this.</Note>
      ) : !checked ? (
        <Section>
          <Working>Checking the website, hours and reviews…</Working>
        </Section>
      ) : (
        items.map((i) => {
          const d = h.decisions?.[i.key]
          return (
            <Section key={i.key} title={i.label} right={i.colour === 'red' ? <ColourTag colour="red" /> : undefined}>
              {i.key === 'hours' && editing ? (
                <EditHours
                  hours={h.newHours ?? p.hours}
                  onCancel={() => setEditing(false)}
                  onSave={(list) => {
                    set({ newHours: sameHours(list, p.hours) ? null : list, hoursOk: true })
                    setEditing(false)
                  }}
                />
              ) : i.key === 'hours' ? (
                <>
                  {(h.newHours ?? p.hours).length > 0 ? <WeekHours hours={h.newHours ?? p.hours} /> : <p className="mb-3 text-[17px] font-medium text-ink">{i.value}</p>}
                  {!c.locked && (
                    <div className="mb-3 flex flex-wrap items-center gap-2">
                      <Button variant="outline" icon={Pencil} onClick={() => setEditing(true)}>
                        Change hours
                      </Button>
                      {h.newHours && (
                        <Button variant="outline" onClick={() => set({ newHours: null, hoursOk: false })}>
                          Undo
                        </Button>
                      )}
                    </div>
                  )}
                  {h.newHours && <p className="mb-3 text-[15px] font-medium text-brand-800">New hours: sent to Google after the client approves</p>}
                </>
              ) : (
                <p className="text-[17px] font-medium break-words text-ink">{i.value}</p>
              )}
              {/* Hours: the week and the tick below say it all, unless something is wrong */}
              {(i.key !== 'hours' || i.colour === 'red') && (
                <>
                  <p className="mt-1 text-[15px] text-ink/85">{i.note}</p>
                  {i.fix && (
                    <p className="mt-1 text-[15px] text-ink">
                      <b>Suggested:</b> {i.fix}
                    </p>
                  )}
                </>
              )}

              {i.key === 'website' && p.website && (
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <a href={/^https?:\/\//i.test(p.website) ? p.website : `https://${p.website}`} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#c9c9d6] px-4 text-[15px] font-medium text-ink hover:bg-canvas">
                    <ExternalLink className="size-4" /> Open the link
                  </a>
                  {!c.locked && (
                    <Button variant="outline" icon={c.busy === 'website' ? Loader2 : RefreshCw} disabled={!!c.busy} onClick={() => c.run('website')}>
                      {c.busy === 'website' ? 'Checking…' : 'Check again'}
                    </Button>
                  )}
                </div>
              )}
              {i.key === 'name' && (
                <div className="mt-4 space-y-3 rounded-lg bg-canvas p-4">
                  <p className="text-[15px] font-semibold text-ink">What does the signboard show?</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Choice label="Signboard" value={h.signboard} disabled={c.locked} options={[['same', 'The same name'], ['shorter', 'A shorter name']]} onChange={(signboard) => set({ signboard, ...(signboard === 'shorter' && !h.realName ? { realName: suggestName(p.title) } : {}) })} />
                    <Upload bid={c.bid} name="signboard" label={h.signboardPhoto ? 'Change photo' : 'Add signboard photo'} onDone={(signboardPhoto) => set({ signboardPhoto })} />
                    {h.signboardPhoto && <img src={h.signboardPhoto} alt="Signboard" className="h-14 rounded border border-line object-cover" />}
                  </div>
                  {h.signboard === 'shorter' && (
                    <>
                      <label className="block text-[15px] font-medium text-ink">
                        Name on the signboard
                        <Input className="mt-1 block max-w-lg" value={h.realName ?? ''} disabled={c.locked} onChange={(e) => set({ realName: e.target.value })} />
                      </label>
                      <Note tone="blue">
                        Rank can fall for the removed words, and Google may ask to verify the business again.
                      </Note>
                    </>
                  )}
                </div>
              )}
              {i.key === 'hours' && (
                <div className="mt-4 space-y-3 rounded-lg bg-canvas p-4">
                  {(h.newHours ?? p.hours).length > 0 && <Checkbox checked={!!h.hoursOk} onChange={(hoursOk) => set({ hoursOk })} label="The client confirmed these hours" />}
                  <p className="text-[15px] font-semibold text-ink">Services that run at other times</p>
                  {(h.serviceHours ?? []).map((s, n) => (
                    <p key={n} className="flex items-center gap-2 text-[15px] text-ink">
                      {s.service} until {clock(s.close)}
                      <button type="button" aria-label={`Remove ${s.service}`} disabled={c.locked} onClick={() => set({ serviceHours: h.serviceHours!.filter((_, m) => m !== n) })} className="rounded p-1 text-red-700 hover:bg-red-50">
                        <Trash2 className="size-4" />
                      </button>
                    </p>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    <Input className="max-w-xs" value={svc} onChange={(e) => setSvc(e.target.value)} placeholder="Service, e.g. Day care" aria-label="Service" />
                    <Input className="max-w-36" type="time" value={till} onChange={(e) => setTill(e.target.value)} aria-label="Runs until" />
                    <Button variant="outline" icon={Plus} disabled={!svc.trim() || !till || c.locked} onClick={() => (set({ serviceHours: [...(h.serviceHours ?? []), { service: svc.trim(), close: till }] }), setSvc(''))}>
                      Add
                    </Button>
                  </div>
                </div>
              )}
              {i.key === 'pin' && (
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  {p.lat != null && (
                    <a href={`https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#c9c9d6] px-4 text-[15px] font-medium text-ink hover:bg-canvas">
                      <MapPin className="size-4" /> Open the map
                    </a>
                  )}
                  <Choice label="Map pin" value={h.pin} disabled={c.locked} options={[['right', 'Pin is right'], ['wrong', 'Wrong place']]} onChange={(pin) => set({ pin })} />
                </div>
              )}

              {i.key !== 'reviews' && (i.colour === 'red' || (d?.decision && !(i.key === 'hours' && h.newHours) && !(i.key === 'website' && !h.newWebsite))) && (
                <div className="mt-4 space-y-2 border-t border-line pt-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <p className="text-[15px] font-semibold text-ink">Decision</p>
                    <Choice label={`${i.label} decision`} value={d?.decision} disabled={c.locked} options={DECISIONS} onChange={(decision) => decide(i.key, { decision })} />
                  </div>
                  {i.key === 'website' && d?.decision === 'fix' && (
                    <Input value={h.newWebsite ?? ''} disabled={c.locked} onChange={(e) => set({ newWebsite: e.target.value })} placeholder="New website link for Google (leave empty if the page still has to be built)" aria-label="New website link" />
                  )}
                  {d?.decision && <Input value={d.note} disabled={c.locked} onChange={(e) => decide(i.key, { note: e.target.value })} placeholder="Note" aria-label={`${i.label} note`} />}
                  {d?.by && <p className="text-[14px] text-ink/70">Decided by {d.by}</p>}
                </div>
              )}
            </Section>
          )
        })
      )}
    </>
  )
}

/* ---------------- 3. Categories ---------------- */

export function Categories({ c }: { c: Ctx }) {
  const d = c.v.data.categories
  const items = d?.items ?? []
  // For us, not for the screen: why nothing is suggested
  useEffect(() => {
    if (d?.why) console.warn('Categories:', d.why)
  }, [d?.why])
  const [q, setQ] = useState('')
  const [found, setFound] = useState<{ id: string; name: string }[] | string | null>(null)
  const put = (next: CatItem[]) => c.edit('categories', { ...d, items: next })
  const decide = (it: CatItem, decision: CatItem['decision']) =>
    put(
      items.map((x) =>
        x === it ? { ...x, decision } : decision === 'main' && x.decision === 'main' ? { ...x, decision: x.current ? 'keep' : 'add' } : x,
      ),
    )
  const same = (x: string, y: string) => x.trim().toLowerCase() === y.trim().toLowerCase()
  const addOne = (x: { id: string; name: string }) => {
    if (!x.id) setQ('')
    const have = items.find((i) => same(i.name, x.name))
    if (have) return catOn(have) ? undefined : decide(have, have.current ? 'keep' : 'add')
    put([...items, { ...x, main: false, current: false, suggested: false, reason: 'Added by you', usedBy: 0, of: 0, googleServices: 0, onProfile: 0, decision: 'add' }])
  }
  // Google's own list, while typing
  const latest = useRef('')
  const look = async (text: string) => {
    latest.current = text
    try {
      const { list } = await c.ask<{ list: { id: string; name: string }[] }>('category_find', { q: text })
      if (latest.current === text) setFound(list.length ? list : 'Google has no category with these words.')
    } catch (e) {
      if (latest.current === text) setFound(e instanceof Error ? plainMessage(e.message) : 'Google’s list did not open. Try again.')
    }
  }
  useEffect(() => {
    const text = q.trim()
    if (!c.v.profile || text.length < 3) {
      latest.current = ''
      setFound(null)
      return
    }
    const t = setTimeout(() => void look(text), 400)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])
  const working = c.busy === 'categories'
  return (
    <>
      <Title n={3}>
        Categories
      </Title>
      <Section title="The client’s own words">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[16px] font-medium text-ink">We are a</span>
          <Input className="max-w-md" value={d?.sentence ?? ''} disabled={c.locked} onChange={(e) => c.edit('categories', { items: [], ...d, sentence: e.target.value })} placeholder="e.g. Montessori preschool with day care" aria-label="We are a" />
          <Button icon={working ? Loader2 : RefreshCw} disabled={!!c.busy || c.locked} onClick={() => c.run('categories')}>
            {d?.built ? 'Check again' : 'Find categories'}
          </Button>
        </div>
      </Section>
      {working && (
        <Section>
          <Working>Reading the categories of the top competitors on Google Maps… (up to a minute)</Working>
        </Section>
      )}
      {!working && d?.built && (
        <Section title="Add a category">
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (!c.v.profile) return addOne({ id: '', name: q.trim() }) // checked against Google's list once it is connected
              void look(q.trim())
            }}
          >
            <Input className="max-w-md" value={q} disabled={c.locked} onChange={(e) => setQ(e.target.value)} placeholder="Type a category, e.g. day care" aria-label="Add a category" />
            {!c.v.profile && (
              <Button type="submit" variant="outline" icon={Plus} disabled={q.trim().length < 3 || c.locked}>
                Add
              </Button>
            )}
          </form>
          {found && (
            <div className="mt-3 flex flex-wrap gap-2">
              {typeof found === 'string' ? (
                <p className="text-[15px] text-ink">{found}</p>
              ) : (
                found.map((f) => (
                  <Button key={f.id} size="sm" variant="soft" icon={items.some((i) => catOn(i) && same(i.name, f.name)) ? Check : Plus} onClick={() => addOne(f)}>
                    {f.name}
                  </Button>
                ))
              )}
            </div>
          )}
        </Section>
      )}
      {!working && d?.built && (
        <Section title="Categories">
          {!items.some((x) => x.suggested) && (
            <div className="mb-4">
              <Note>No more suggestions. Type a category above to add one.</Note>
            </div>
          )}
          <Table min={900} head={<><Th>Category</Th><Th>Now</Th><Th>Reason</Th><Th>Competitors</Th><Th>Google services</Th><Th>Decision</Th></>}>
            {items.map((x) => (
              <tr key={x.name} className={cn(x.decision === 'main' && 'bg-brand-50', x.decision === 'remove' && 'opacity-70')}>
                <Td>
                  <b>{x.name}</b>
                  {x.suggestMain && <span className="mt-1 block text-[14px] font-semibold text-brand-800">Best as main</span>}
                </Td>
                <Td>{x.current ? (x.main ? 'Main' : 'Extra') : x.suggested ? 'Suggested' : 'Added'}</Td>
                <Td>
                  {x.reason}
                  {x.current && !x.main && x.onProfile === 0 && <span className="mt-1 block font-semibold text-ink">No services under it on the profile</span>}
                </Td>
                <Td>{x.of ? `${x.usedBy} of ${x.of}` : '–'}</Td>
                <Td>{x.current || x.suggested ? x.googleServices : '–'}</Td>
                <Td>
                  <Choice
                    label={`${x.name} decision`}
                    value={x.decision}
                    disabled={c.locked}
                    options={[['main', x.decision === 'main' ? 'Main' : 'Make main'], x.current ? ['keep', 'Keep'] : ['add', 'Add'], ['remove', x.current ? 'Remove' : 'Don’t add']]}
                    onChange={(v) => decide(x, v)}
                  />
                </Td>
              </tr>
            ))}
          </Table>
        </Section>
      )}
    </>
  )
}

/* ---------------- 4. Services ---------------- */

export function Services({ c }: { c: Ctx }) {
  const d = c.v.data.services
  const items = useMemo(() => d?.items ?? [], [d])
  const core = cores(c.v.data)
  const [own, setOwn] = useState('')
  const [open, setOpen] = useState<Record<string, boolean>>({}) // long lists of Google suggestions
  const working = c.busy === 'services'
  useEffect(() => {
    if ((!d?.built || d.stale) && !c.locked && !c.busy) void c.run('services')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d?.built, d?.stale])
  const put = (next: SvcItem[]) => c.edit('services', { ...d, items: next })
  const set = (id: string, x: Partial<SvcItem>) => put(items.map((s) => (s.id === id ? { ...s, ...x } : s)))
  const label = (s: SvcItem, l: SvcItem['label']) => {
    const parent = l === 'duplicate' ? (s.parent ?? (core.find((k) => k.id === s.mergeWith) ?? core.find((k) => k.id !== s.id))?.id) : undefined
    // A Core service that stops being Core lets go of its duplicates
    put(items.map((x) => (x.id === s.id ? { ...x, label: l, parent, on: true } : x.parent === s.id && l !== 'core' ? { ...x, parent: undefined, label: '' } : x)))
  }
  const cats = [...new Set(items.map((s) => s.category))]
  const SOURCE = { profile: 'On the profile', google: 'Suggested by Google', website: 'On the website', custom: 'Added by you' }
  const name = (id?: string) => items.find((s) => s.id === id)?.name
  const row = (s: SvcItem) => (
    <tr key={s.id} className={cn(s.on ? (s.label === 'core' ? 'bg-brand-50' : 'bg-white') : 'bg-[#f6f6f9]')}>
      <Td>
        <Checkbox checked={s.on} onChange={(on) => !c.locked && set(s.id, { on })} label={<b className={cn(!s.on && 'font-medium')}>{s.name}</b>} className="items-start" />
        {!s.on && s.source === 'profile' && <p className="mt-1 text-[14px] font-medium text-red-800">Will be removed from Google</p>}
        {s.on && s.mergeWith && s.label !== 'duplicate' && name(s.mergeWith) && <p className="mt-1 text-[14px] text-ink/80">Looks the same as “{name(s.mergeWith)}”</p>}
      </Td>
      <Td>{SOURCE[s.source]}</Td>
      <Td>
        {s.on && (
          <div className="space-y-2">
            <Choice label={`${s.name} label`} value={s.label} disabled={c.locked} options={[['core', 'Core'], ['duplicate', 'Duplicate'], ['feature', 'Feature']]} onChange={(l) => label(s, l)} />
            {s.label === 'duplicate' && (
              <label className="block text-[15px] text-ink">
                Same as{' '}
                <select value={s.parent ?? ''} disabled={c.locked} onChange={(e) => set(s.id, { parent: e.target.value })} className="ml-1 h-9 rounded-lg border border-[#c9c9d6] bg-white px-2">
                  <option value="">Choose…</option>
                  {core.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
      </Td>
    </tr>
  )
  return (
    <>
      <Title n={4}>
        Services
      </Title>
      {working || !d?.built ? (
        <Section>
          <Working>Collecting services from the profile, Google’s suggestions and the website…</Working>
        </Section>
      ) : (
        <>
          <Section title={`Core services (${core.length})`}>
            {!core.length ? (
              <p className="text-[15px] text-ink/80">None yet. Mark services as Core in the lists below.</p>
            ) : (
              <Table min={640} head={<><Th>Service</Th><Th>Value to the business</Th></>}>
                {core.map((s) => (
                  <tr key={s.id}>
                    <Td>
                      <b>{s.name}</b>
                      {items.some((x) => x.on && x.parent === s.id) && <p className="mt-0.5 text-[14px] text-ink/75">Also called: {items.filter((x) => x.on && x.parent === s.id).map((x) => x.name).join(', ')}</p>}
                    </Td>
                    <Td>
                      <Choice label={`${s.name} value`} value={s.value ? (String(s.value) as '1' | '2' | '3') : ''} disabled={c.locked} options={[['1', '1 Low'], ['2', '2 Medium'], ['3', '3 Highest']]} onChange={(v) => set(s.id, { value: Number(v) as 1 | 2 | 3 })} />
                    </Td>
                  </tr>
                ))}
              </Table>
            )}
          </Section>
          {cats.map((k) => {
            const all = items.filter((s) => s.category === k)
            const main = all.filter((s) => s.on || s.source !== 'google')
            const more = all.filter((s) => !s.on && s.source === 'google')
            return (
              <Section key={k} title={`${k} (${all.length})`}>
                <Table min={700} head={<><Th className="w-[42%]">Client offers it</Th><Th>Found</Th><Th>What it is</Th></>}>
                  {main.map(row)}
                  {(open[k] ? more : more.slice(0, main.length ? 4 : 10)).map(row)}
                </Table>
                {more.length > (main.length ? 4 : 10) && (
                  <Button variant="outline" className="mt-3" onClick={() => setOpen({ ...open, [k]: !open[k] })}>
                    {open[k] ? 'Show fewer' : `Show all ${more.length} Google suggestions`}
                  </Button>
                )}
              </Section>
            )
          })}
          <Section title="Add a service">
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                const n = own.trim()
                if (!n) return
                setOwn('')
                const same = items.find((s) => s.name.toLowerCase() === n.toLowerCase())
                if (same) return set(same.id, { on: true })
                const cat = (c.v.data.categories?.items ?? []).find((x) => x.decision === 'main')
                put([...items, { id: Math.random().toString(36).slice(2, 10), name: n, category: cat?.name ?? cats[0] ?? '', categoryId: cat?.id ?? '', serviceTypeId: null, source: 'custom', on: true, label: '' }])
              }}
            >
              <Input className="max-w-sm" value={own} onChange={(e) => setOwn(e.target.value)} placeholder="Service name" aria-label="Service name" />
              <Button type="submit" variant="outline" icon={Plus} disabled={!own.trim() || c.locked}>
                Add service
              </Button>
            </form>
          </Section>
        </>
      )}
    </>
  )
}
