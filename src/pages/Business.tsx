// src/pages/Business.tsx
// Business page (agency only while in testing): header with rating and quick links, profile optimization (latest audit),
// setup score (checklist of our own settings), target keywords, notes to train the AI, important cities and the tracking area.
// Keywords, cities, notes and area are saved in businesses.profile_settings and used by posts, videos, the website builder
// and as the default keywords and area for audits.

import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { Check, ChevronDown, Copy, Link2, Loader2, MapPin, PencilLine, Plus, Settings, Sparkles, SquarePlus, X } from 'lucide-react'
import { Button, Card, Stars } from '../components/ui/primitives'
import { Gauge } from '../components/ui/Gauge'
import { PartMeters } from '../components/master/PartMeters'
import { Modal } from '../components/ui/Modal'
import { Dropdown, MenuItem } from '../components/layout/Dropdown'
import { BusinessDetailsForm, businessDetailsValid, type BusinessDetails } from '../components/BusinessDetailsForm'
import { AreaPicker, type AreaShape, type AreaUnit, type GeoResult, type LatLng } from '../components/audit/AreaPicker'
import { useStore } from '../store/AppStore'
import { useAuth } from '../store/AuthProvider'
import { useToast } from '../components/ui/Toast'
import { db, invokeFn } from '../lib/supabase'
import { loadSetup } from '../lib/setup'
import { TrainModal } from '../components/TrainModal'
import { areaLabel, type Training } from '../lib/training'
import { useReviewSlug } from '../components/ReviewSlugField'

export interface ProfileSettings {
  keywords: string[]
  keywordsLockedUntil?: string | null
  cities: string[]
  notes: string
  area: { lat: number; lng: number; areaKm: number; unit: AreaUnit; shape?: AreaShape } | null
  training?: Training
}
const EMPTY: ProfileSettings = { keywords: [], cities: [], notes: '', area: null }
const MAX_KEYWORDS = 50 // same as onboarding (up to 50 ticked)
const MAX_CITIES = 5
const KM_PER_MI = 1.609344
const SIZES_KM = [1, 2, 3, 5, 5.23, 8, 10, 15, 20, 30, 50]

const sizeLabel = (km: number, unit: AreaUnit) => {
  const v = unit === 'mi' ? km / KM_PER_MI : km
  const t = v < 10 ? (Math.round(v * 100) / 100).toString() : String(Math.round(v))
  return `${t}×${t} ${unit === 'mi' ? 'miles' : 'km'}`
}

function Chip({ text, onRemove }: { text: string; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-brand-50 px-2 py-1 text-sm text-brand-800">
      {text}
      <button onClick={onRemove} aria-label={`Remove ${text}`} className="text-brand-800/70 hover:text-brand-800">
        <X className="size-3.5" />
      </button>
    </span>
  )
}

export default function Business({ only }: { only?: 'keywords' | 'train' }) {
  const { mode, activeBusinessId, state, google, updateSettings } = useStore()
  const toast = useToast()
  const navigate = useNavigate()
  const business = state.settings.business
  const [p, setP] = useState<ProfileSettings>(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [audit, setAudit] = useState<{ score: number | null } | null | undefined>(undefined)
  const [photoCount, setPhotoCount] = useState(0)
  const [logo, setLogo] = useState(false)
  const [location, setLocation] = useState<LatLng | null>(null)
  const [locating, setLocating] = useState(true)

  const [kwOpen, setKwOpen] = useState(false)
  const [kwDraft, setKwDraft] = useState('')
  const [suggesting, setSuggesting] = useState(false)
  const [ideas, setIdeas] = useState<string[] | null>(null)
  const [cityDraft, setCityDraft] = useState('')
  const [notesOpen, setNotesOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [details, setDetails] = useState<BusinessDetails>({ name: '', address: '', reviewLink: '', mapsUrl: '' })
  // Tracking area being edited (saved with the button)
  const [center, setCenter] = useState<LatLng | null>(null)
  const [areaKm, setAreaKm] = useState(5.23)
  const [unit, setUnit] = useState<AreaUnit>('mi')
  const [shape, setShape] = useState<AreaShape>('circle')
  const [savingArea, setSavingArea] = useState(false)
  // Content Map summary (null = loading)
  const [cmap, setCmap] = useState<{ rows: number; complete: number; facts: number; questions: number; proof: number; confirmed: boolean } | null>(null)
  useEffect(() => {
    if (mode !== 'live' || !activeBusinessId) return
    let off = false
    setCmap(null)
    Promise.all([
      db().from('content_map_rows').select('id, confirmed_at').eq('business_id', activeBusinessId),
      db().from('content_map_items').select('row_id, kind').eq('business_id', activeBusinessId),
    ]).then(([r, i]) => {
      if (off) return
      const rows = (r.data ?? []) as { id: string; confirmed_at: string | null }[]
      const items = (i.data ?? []) as { row_id: string; kind: string }[]
      const n = (k: string) => items.filter((x) => x.kind === k).length
      setCmap({
        rows: rows.length,
        complete: rows.filter((row) => ['fact', 'question', 'proof'].every((k) => items.some((x) => x.row_id === row.id && x.kind === k))).length,
        facts: n('fact'),
        questions: n('question'),
        proof: n('proof'),
        confirmed: rows.length > 0 && rows.every((row) => row.confirmed_at),
      })
    })
    return () => {
      off = true
    }
  }, [mode, activeBusinessId])

  useEffect(() => {
    if (mode !== 'live' || !activeBusinessId) return
    let off = false
    setLoaded(false)
    setLoadError('')
    setP(EMPTY)
    setAudit(undefined)
    setIdeas(null)
    setCenter(null)
    setLocation(null)
    setLocating(true)
    // These two ask Google / an edge function and can be slow: they fill in later, the page doesn't wait for them
    const place = invokeFn<{ lat: number | null; lng: number | null }>('audit', { action: 'center', businessId: activeBusinessId }).catch(() => ({ lat: null, lng: null }))
    // Same rating as the Profile optimization page
    const rating = invokeFn<{ score: number | null }>('optimize', { action: 'summary', businessId: activeBusinessId }).catch(() => ({ score: null }))
    Promise.all([
      db().from('businesses').select('profile_settings, post_settings').eq('id', activeBusinessId).maybeSingle(),
      db().from('business_audits').select('report').eq('business_id', activeBusinessId).order('created_at', { ascending: false }).limit(1),
      db().from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', activeBusinessId),
    ]).then(([b, a, ph]) => {
      if (off) return
      if (b.error) setLoadError(b.error.message.includes('profile_settings') ? 'Run the SQL for the business page first (20261203000001_business_profile.sql).' : b.error.message)
      const s = { ...EMPTY, ...((b.data?.profile_settings as Partial<ProfileSettings> | null) ?? {}) }
      setP(s)
      setLogo(!!(b.data?.post_settings as { logoUrl?: string } | null)?.logoUrl)
      const r = (a.data?.[0]?.report ?? null) as { optimizationScore?: number; scores?: { profileScore?: number } } | null
      setAudit(r ? { score: r.optimizationScore ?? r.scores?.profileScore ?? null } : null)
      void rating.then((x) => !off && x.score != null && setAudit({ score: x.score }))
      setPhotoCount(ph.count ?? 0)
      if (s.area) {
        setCenter({ lat: s.area.lat, lng: s.area.lng })
        setAreaKm(s.area.areaKm)
        setUnit(s.area.unit ?? 'mi')
        setShape(s.area.shape === 'square' ? 'square' : 'circle')
      }
      setLoaded(true)
      void place.then((loc) => {
        if (off) return
        const here = loc.lat != null && loc.lng != null ? { lat: loc.lat, lng: loc.lng } : null
        setLocation(here)
        setLocating(false)
        if (!s.area) setCenter((cur) => cur ?? here)
      })
    })
    return () => {
      off = true
    }
  }, [mode, activeBusinessId])

  // Train Local Octo: notes (incl. the older single note), website data, personality
  const trained =
    (p.training?.notes?.length ?? 0) + (p.notes.trim() ? 1 : 0) + (p.training?.website ? 1 : 0) + (Object.values(p.training?.personality ?? {}).some((v) => v !== 5) ? 1 : 0)

  const save = async (next: ProfileSettings, okMsg?: string) => {
    const prev = p
    setP(next)
    const { error } = await db().from('businesses').update({ profile_settings: next }).eq('id', activeBusinessId!)
    if (error) {
      setP(prev)
      toast(error.message.includes('profile_settings') ? 'Run the SQL for the business page first' : error.message, 'error')
      return false
    }
    if (okMsg) toast(okMsg)
    return true
  }

  // Approved in the new onboarding: locked for 90 days (the database keeps them too)
  const { isAgency, canWork } = useAuth()
  const kwLocked = !!p.keywordsLockedUntil && new Date(p.keywordsLockedUntil).getTime() > Date.now()
  const unlockKeywords = async () => {
    if (!window.confirm('Unlock the keywords before the 90 days are over?')) return
    try {
      await invokeFn('onboarding', { action: 'unlock', businessId: activeBusinessId })
      setP((cur) => ({ ...cur, keywordsLockedUntil: null }))
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not unlock', 'error')
    }
  }
  const addKeywords = (list: string[]) => {
    const out = [...p.keywords]
    for (const raw of list) {
      const k = raw.trim().replace(/\s+/g, ' ')
      if (k && !out.some((x) => x.toLowerCase() === k.toLowerCase()) && out.length < MAX_KEYWORDS) out.push(k)
    }
    if (out.length === p.keywords.length) return
    void save({ ...p, keywords: out })
  }
  const suggest = async () => {
    setSuggesting(true)
    try {
      const r = await invokeFn<{ keywords: string[] }>('audit', { action: 'suggest', businessId: activeBusinessId })
      const fresh = r.keywords.map((k) => k.toLowerCase()).filter((k) => !p.keywords.some((x) => x.toLowerCase() === k))
      setIdeas(fresh.slice(0, 15))
      if (!fresh.length) toast('No new keyword ideas found')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not get keyword ideas', 'error')
    } finally {
      setSuggesting(false)
    }
  }
  const addCity = () => {
    const c = cityDraft.trim()
    if (!c || p.cities.some((x) => x.toLowerCase() === c.toLowerCase())) return setCityDraft('')
    if (p.cities.length >= MAX_CITIES) return toast(`Up to ${MAX_CITIES} cities`)
    void save({ ...p, cities: [...p.cities, c] })
    setCityDraft('')
  }
  const geocode = async (query: string): Promise<GeoResult[]> => {
    try {
      const r = await invokeFn<{ results: GeoResult[] }>('audit', { action: 'geocode', businessId: activeBusinessId, query, center: center ?? location })
      return r.results
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Search failed', 'error')
      return []
    }
  }
  const areaChanged = !!center && (!p.area || p.area.lat !== center.lat || p.area.lng !== center.lng || p.area.areaKm !== areaKm || p.area.unit !== unit)

  const [reviewSlug] = useReviewSlug()
  // Setup score: our own settings that matter for results
  const checks = useMemo(
    () => [
      { label: 'Google Business Profile connected', done: !!google?.connected && !google.needsLocation, to: '/settings/integrations' },
      { label: 'Google review link added', done: !!business.reviewLink, action: 'details' as const },
      { label: 'Review link (business name) set', done: !!reviewSlug, action: 'details' as const },
      { label: 'At least 5 target keywords', done: p.keywords.length >= 5, action: 'keywords' as const },
      { label: 'Important city added', done: p.cities.length > 0, action: 'cities' as const },
      { label: 'Tracking area saved', done: !!p.area, action: 'area' as const },
      { label: 'Local Octo trained with notes', done: trained > 0, action: 'notes' as const },
      { label: 'Logo uploaded for posts and videos', done: logo, to: '/automation/posting' },
      { label: 'At least 10 photos uploaded', done: photoCount >= 10, to: '/automation/images' },
      { label: 'Ranking audit run', done: !!audit, to: '/audit' },
    ],
    [google, business.reviewLink, reviewSlug, p, logo, photoCount, audit],
  )
  // Same score as the Suggested Settings page (lib/setup.ts)
  const [setupScore, setSetupScore] = useState<number | null>(null)
  useEffect(() => {
    if (!activeBusinessId || mode !== 'live' || !loaded || only) return setSetupScore(null) // once, when the page's data is in
    loadSetup(activeBusinessId, state.settings, google)
      .then((r) => setSetupScore(r.score))
      .catch(() => setSetupScore(null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBusinessId, mode, google?.connected, loaded, p, logo, photoCount])
  // Edit links from Suggested Settings: /business?fix=keywords|notes|cities|area|details
  const [params, setParams] = useSearchParams()
  useEffect(() => {
    const f = params.get('fix')
    if (!f || !loaded) return
    setParams({}, { replace: true })
    const c = checks.find((x) => 'action' in x && x.action === f)
    if (c) fix(c)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, loaded])

  const openDetails = () => {
    setDetails({ name: business.name, address: business.address, reviewLink: business.reviewLink, mapsUrl: business.mapsUrl })
    setDetailsOpen(true)
  }
  const fix = (c: (typeof checks)[number]) => {
    if ('to' in c && c.to) return navigate(c.to)
    if (c.action === 'details') return openDetails()
    if (c.action === 'keywords') return setKwOpen(true)
    if (c.action === 'notes') {
      return setNotesOpen(true)
    }
    document.getElementById(c.action === 'cities' ? 'biz-cities' : 'biz-area')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  const copy = (text: string, what: string) => {
    navigator.clipboard.writeText(text).then(
      () => toast(`${what} copied`),
      () => toast('Could not copy', 'error'),
    )
  }

  if (mode !== 'live') return <Card className="p-8 text-center text-muted">The business page works once Supabase is connected.</Card>

  const trainCard = (
            <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
              <div className="max-w-2xl">
                <p className="text-lg font-semibold text-ink">Train Local Octo</p>
                <p className="mt-1 text-ink/75">
                  Local Octo learns about your business from your Google profile and reviews. Train it with notes for each kind of writing (posts, review replies, FAQs…),
                  your website data and a personality — used every time it writes for this business.
                </p>
                {trained > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {[...new Set((p.training?.notes ?? []).map((n) => n.area))].map((a) => (
                      <span key={a} className="rounded bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-800">
                        {areaLabel(a)}
                      </span>
                    ))}
                    {p.notes && <span className="rounded bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-800">All writing</span>}
                    {p.training?.website && <span className="rounded bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800">Website data</span>}
                    {Object.values(p.training?.personality ?? {}).some((v) => v !== 5) && <span className="rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900">Personality</span>}
                  </div>
                )}
              </div>
              <Button size="lg" icon={trained ? PencilLine : Sparkles} onClick={() => setNotesOpen(true)}>
                {trained ? 'Edit training' : 'Train Local Octo'}
              </Button>
            </Card>
  )
  const keywordCards = (
    <>
            <Card className="p-5">
              <p className="text-lg font-semibold text-ink">Target keywords</p>
              <p className="mt-1 text-muted">We track your rank for these keywords and use them in posts, videos and the website.</p>
              {kwLocked ? (
                <div className="mt-4 rounded-lg bg-sky-50 px-4 py-3 text-[15px] text-sky-950 ring-1 ring-sky-300">
                  The client approved these keywords. They are locked until {new Date(p.keywordsLockedUntil!).toLocaleDateString('en-IN', { dateStyle: 'medium' })}.
                  {isAgency && (
                    <button type="button" onClick={unlockKeywords} className="ml-2 font-semibold underline">
                      Unlock early
                    </button>
                  )}
                </div>
              ) : (
                <Button size="lg" className="mt-4 w-full" icon={Plus} onClick={() => setKwOpen(!kwOpen)}>
                  Add Keywords
                </Button>
              )}
              {kwOpen && !kwLocked && (
                <div className="mt-3 space-y-3 rounded-lg bg-canvas p-3 ring-1 ring-line">
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault()
                      addKeywords(kwDraft.split(','))
                      setKwDraft('')
                    }}
                  >
                    <input
                      value={kwDraft}
                      onChange={(e) => setKwDraft(e.target.value)}
                      placeholder="e.g. preschool near me"
                      className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-white px-3 text-sm"
                    />
                    <Button type="submit" disabled={!kwDraft.trim()}>
                      Add
                    </Button>
                  </form>
                  <Button variant="soft" size="sm" icon={suggesting ? Loader2 : Sparkles} disabled={suggesting} onClick={suggest}>
                    Suggest keywords
                  </Button>
                  {ideas && ideas.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {ideas.map((k) => (
                        <button
                          key={k}
                          onClick={() => {
                            addKeywords([k])
                            setIdeas(ideas.filter((x) => x !== k))
                          }}
                          className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 text-sm text-ink ring-1 ring-line hover:ring-brand-300"
                        >
                          <Plus className="size-3.5 text-brand-700" /> {k}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="mt-4 flex min-h-12 flex-wrap gap-2 rounded-lg p-2 ring-1 ring-line">
                {p.keywords.length ? (
                  p.keywords.map((k) => (kwLocked ? <span key={k} className="rounded-md bg-brand-50 px-2.5 py-1 text-sm text-brand-900">{k}</span> : <Chip key={k} text={k} onRemove={() => save({ ...p, keywords: p.keywords.filter((x) => x !== k) })} />))
                ) : (
                  <span className="px-1 py-1 text-sm text-muted">No keywords yet</span>
                )}
              </div>
              <p className="mt-2 text-xs text-muted">
                {p.keywords.length}/{MAX_KEYWORDS} keywords
              </p>
            </Card>

            <div id="biz-cities">
              <Card className="p-5">
                <p className="text-lg font-semibold text-ink">Important cities</p>
                <p className="mt-1 text-muted">City names are added to keywords and AI writing to make them stronger. We recommend no more than three cities.</p>
                <form
                  className="mt-4"
                  onSubmit={(e) => {
                    e.preventDefault()
                    addCity()
                  }}
                >
                  <input
                    value={cityDraft}
                    onChange={(e) => setCityDraft(e.target.value)}
                    placeholder="Add city and press Enter"
                    className="h-11 w-full rounded-lg border border-line bg-white px-3 text-sm"
                  />
                </form>
                <div className="mt-3 flex min-h-12 flex-wrap gap-2 rounded-lg p-2 ring-1 ring-line">
                  {p.cities.length ? (
                    p.cities.map((c) => <Chip key={c} text={c} onRemove={() => save({ ...p, cities: p.cities.filter((x) => x !== c) })} />)
                  ) : (
                    <span className="px-1 py-1 text-sm text-muted">No cities yet</span>
                  )}
                </div>
              </Card>
            </div>
    </>
  )
  const trainModal = (
      <TrainModal
        open={notesOpen}
        onClose={() => setNotesOpen(false)}
        training={p.training}
        legacyNotes={p.notes}
        onSave={(training, notes) => save({ ...p, training, notes }, 'Training saved')}
      />
  )
  // One piece of this page, inside a step (Business page → Onboarding / Activation)
  if (only)
    return (
      <div className="space-y-6">
        {loadError && <Card className="border-amber-200 bg-amber-50 p-4 text-[15px] text-amber-900">{loadError}</Card>}
        {!loaded ? <div className="flex h-40 items-center justify-center"><Loader2 className="size-7 animate-spin text-brand-700" /></div> : only === 'train' ? trainCard : keywordCards}
        {trainModal}
      </div>
    )

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="overflow-hidden rounded-xl bg-brand-700 text-white">
        <div className="flex flex-wrap items-start gap-4 border-b border-white/15 p-4 sm:p-5">
          <span className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-white">
            <MapPin className="size-8 text-brand-700" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-semibold">{business.name}</h1>
            <p className="mt-0.5 text-sm text-white/85">{business.address || 'No address added'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Dropdown
              align="right"
              trigger={() => (
                <button className="inline-flex h-10 items-center gap-2 rounded-lg bg-white/15 px-4 text-sm font-medium hover:bg-white/25">
                  <Link2 className="size-4" /> Get Links <ChevronDown className="size-4" />
                </button>
              )}
            >
              {(close) => (
                <>
                  {(
                    [
                      ['Google review link', business.reviewLink],
                      ['Google Maps link', business.mapsUrl],
                      ['Website', business.website],
                    ] as const
                  ).map(([label, url]) => (
                    <MenuItem
                      key={label}
                      onClick={() => {
                        close()
                        if (url) copy(url, label)
                        else openDetails()
                      }}
                    >
                      <Copy className="size-4 text-muted" />
                      <span className="flex-1">{label}</span>
                      {!url && <span className="text-xs text-muted">Add</span>}
                    </MenuItem>
                  ))}
                </>
              )}
            </Dropdown>
            <button onClick={openDetails} className="inline-flex h-10 items-center gap-2 rounded-lg bg-white/15 px-4 text-sm font-medium hover:bg-white/25">
              <Settings className="size-4" /> Settings
            </button>
            <Link to="/automation/posting" className="inline-flex h-10 items-center gap-2 rounded-lg bg-white/15 px-4 text-sm font-medium hover:bg-white/25">
              <SquarePlus className="size-4" /> Create Post
            </Link>
          </div>
        </div>
        <div className="flex items-center gap-3 px-5 py-4 text-sm">
          {business.googleRating != null ? (
            <>
              <Stars rating={business.googleRating} size={18} color="#fbbf24" />
              <span className="font-medium">{business.googleRating.toFixed(1)}/5</span>
              <span className="text-white/85">({business.googleReviewCount ?? 0} reviews)</span>
            </>
          ) : google?.connected && !google.needsLocation ? (
            // Connected, but Google sends no rating while the profile has no reviews
            <span className="text-white/85">No Google reviews yet</span>
          ) : (
            <span className="text-white/85">Connect Google to show the rating</span>
          )}
        </div>
      </div>

      {loadError && <Card className="border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{loadError}</Card>}

      {!loaded ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="size-7 animate-spin text-brand-700" />
        </div>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-6">
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              <Card className="flex flex-col p-5">
                <p className="text-lg font-semibold text-ink">Profile optimization</p>
                <p className="mt-1 text-muted">Fully optimize your profile to rank higher</p>
                <div className="my-5">
                  <Gauge value={audit?.score ?? null} color="#9b30d9" />
                </div>
                <Link to="/business/optimize" className="mx-auto mt-auto inline-flex h-11 w-full max-w-72 items-center justify-center rounded-lg border border-brand-700 font-medium text-brand-800 hover:bg-brand-50">
                  See Optimizations
                </Link>
                <Link to="/setup" className="mx-auto mt-2 text-sm font-medium text-brand-800 hover:underline">
                  Run onboarding steps
                </Link>
              </Card>
              <Card className="flex flex-col p-5">
                <p className="text-lg font-semibold text-ink">Content Map</p>
                <p className="mt-1 text-muted">Each keyword tied to a service, a page, areas, facts and customer questions</p>
                {/* How complete the map is: share of keyword rows with every field filled (0% when not set up) */}
                <div className="my-5">
                  <Gauge value={cmap === null ? null : cmap.rows ? Math.round((cmap.complete / cmap.rows) * 100) : 0} color="#7c3aed" />
                </div>
                <Link to="/business/content-map" className="mx-auto mt-auto inline-flex h-11 w-full max-w-72 items-center justify-center rounded-lg border border-brand-700 font-medium text-brand-800 hover:bg-brand-50">
                  {cmap?.rows ? 'Open Content Map' : 'Set up Content Map'}
                </Link>
              </Card>
              <Card className="flex flex-col p-5">
                <p className="text-lg font-semibold text-ink">Setup score</p>
                <p className="mt-1 text-muted">This shows if your settings match best practices</p>
                <div className="my-5">
                  <Gauge value={setupScore} color="#d61fd6" />
                </div>
                <button
                  onClick={() => navigate('/business/setup')}
                  className="mx-auto mt-auto inline-flex h-11 w-full max-w-72 items-center justify-center rounded-lg border border-brand-700 font-medium text-brand-800 hover:bg-brand-50"
                >
                  Review Setup
                </button>
              </Card>
              {/* The parts of the work (Master dashboard): the owner and employees (All businesses) */}
              {canWork && activeBusinessId && <PartMeters key={activeBusinessId} businessId={activeBusinessId} />}
            </div>

            {trainCard}

            <div id="biz-area">
              <Card className="p-5">
                <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-lg font-semibold text-ink">Tracking area</p>
                    <p className="mt-1 text-muted">Local Octo will audit your ranking position in the area selected below.</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={areaKm}
                      onChange={(e) => setAreaKm(Number(e.target.value))}
                      className="h-10 rounded-lg border border-line bg-white px-3 text-sm text-ink"
                      aria-label="Area size"
                    >
                      {/* A size set on the map sits in order among the standard ones */}
                      {[...new Set([...SIZES_KM, areaKm])].sort((x, y) => x - y).map((km) => (
                        <option key={km} value={km}>
                          {sizeLabel(km, unit)}
                        </option>
                      ))}
                    </select>
                    <Button
                      disabled={!areaChanged || savingArea}
                      icon={savingArea ? Loader2 : Check}
                      onClick={async () => {
                        setSavingArea(true)
                        await save({ ...p, area: { lat: center!.lat, lng: center!.lng, areaKm, unit, shape } }, 'Tracking area saved')
                        setSavingArea(false)
                      }}
                    >
                      {p.area && !areaChanged ? 'Saved' : 'Save area'}
                    </Button>
                  </div>
                </div>
                {center ? (
                  <AreaPicker center={center} onCenter={setCenter} areaKm={areaKm} onArea={setAreaKm} unit={unit} onUnit={setUnit} shape={shape} onShape={setShape} business={location} onSearch={geocode} />
                ) : (
                  <p className="text-sm text-muted">{locating ? 'Finding the business location…' : "The business location isn't known yet. Connect Google or add the address in Settings."}</p>
                )}
                <p className="mt-3 text-sm text-muted">New audits start from this area. Drag the map or search a place to move it.</p>
              </Card>
            </div>
          </div>

          <div className="min-w-0 space-y-6">
            {keywordCards}
          </div>
        </div>
      )}

      {/* Review setup */}

      {/* Train Local Octo */}
      {trainModal}

      {/* Business details */}
      <Modal
        open={detailsOpen}
        onClose={() => setDetailsOpen(false)}
        title="Business settings"
        footer={
          <>
            <Button variant="outline" onClick={() => setDetailsOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!businessDetailsValid(details)}
              onClick={async () => {
                await updateSettings('business', { name: details.name.trim(), address: details.address.trim(), reviewLink: details.reviewLink.trim(), mapsUrl: details.mapsUrl.trim() })
                setDetailsOpen(false)
                toast('Business details saved')
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <BusinessDetailsForm value={details} onChange={setDetails} />
      </Modal>
    </div>
  )
}
