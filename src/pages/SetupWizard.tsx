// src/pages/SetupWizard.tsx
// Onboarding for a newly added business (/setup): one step at a time, with the business header and a progress bar.
//  Configurations: 1 Logo → 2 Target keywords (3–8; at most 3 Hard and 5 Easy/Average; 8 recommended from city volume,
//    local difficulty and current rank — optimize keyword_ideas / keyword_more / keyword_city) → 3 Important cities → 4 Audit area (circle)
//  Optimize Profile: 5 Description with the chosen keywords → 6 Business categories → 7 Social profiles
//  Done: business added.
// Keywords, cities and area go to businesses.profile_settings (same as the Business page); the logo to post and video
// settings; description, categories and links are saved to Google through the optimize function.
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { CheckCircle2, ImagePlus, Loader2, MapPin, Plus, Sparkles, Trash2, X } from 'lucide-react'
import { Button, Card, Input, Stars, Textarea } from '../components/ui/primitives'
import { AreaPicker, type AreaUnit, type GeoResult, type LatLng } from '../components/audit/AreaPicker'
import { useStore } from '../store/AppStore'
import { useToast } from '../components/ui/Toast'
import { db, invokeFn } from '../lib/supabase'
import { uploadFile } from '../lib/storage'
import { cn } from '../lib/utils'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
interface CatsData {
  connected: boolean
  current?: { name: string; displayName: string }[]
  recommended?: { name: string; displayName: string }[]
}
type Level = 'Hard' | 'Average' | 'Easy' | 'Unknown'
interface Idea {
  keyword: string
  volume: number | null
  level: Level
  rank: number | null
  impressions: number | null
  why: string
  recommended: boolean
}
interface KwView {
  city: string
  cityLabel: string
  cityOptions: string[]
  keywords: Idea[]
  brand: { keyword: string; impressions: number }
  more: boolean
  volumeError: string
  checked: number
  total: number
}
const STEPS = ['logo', 'keywords', 'cities', 'area', 'description', 'categories', 'social', 'done'] as const
type Step = (typeof STEPS)[number]
const STAGE = (s: Step) => (['logo', 'keywords', 'cities', 'area'].includes(s) ? 0 : s === 'done' ? 2 : 1)
const MIN_KW = 3
const MAX_KW = 8
const MAX_HARD = 3
const MAX_EASY = 5
const MAX_CITIES = 3
const levelTone: Record<Level, string> = { Hard: 'text-red-700', Average: 'text-amber-700', Easy: 'text-emerald-700', Unknown: 'text-muted' }
const about = (n: number) => `about ${n.toLocaleString('en-IN')}`

function Ring({ value }: { value: number | null }) {
  const v = Math.max(0, Math.min(100, value ?? 0))
  const len = Math.PI * 80
  return (
    <div className="relative w-36 shrink-0">
      <svg viewBox="0 0 200 115" className="w-full">
        <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="rgba(255,255,255,.25)" strokeWidth="16" strokeLinecap="round" />
        {value != null && <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="#fbbf24" strokeWidth="16" strokeLinecap="round" strokeDasharray={`${(v / 100) * len} ${len}`} />}
      </svg>
      <p className="absolute inset-x-0 bottom-2 text-center text-2xl font-semibold text-amber-300">{value == null ? '—' : `${v}%`}</p>
    </div>
  )
}

export default function SetupWizard() {
  const { activeBusinessId: bid, google, connectGoogle } = useStore()
  const toast = useToast()
  const navigate = useNavigate()
  const [step, setStep] = useState<Step>('logo')
  const [busy, setBusy] = useState(false)
  const [head, setHead] = useState<{ name: string; address: string; rating: number | null; reviewCount: number; score: number | null } | null>(null)
  const [settings, setSettings] = useState<{ profile: Any; post: Any; video: Any } | null>(null)

  // Step data
  const [logo, setLogo] = useState('')
  const [ideas, setIdeas] = useState<Idea[] | null>(null)
  const [ideasError, setIdeasError] = useState('')
  const [kw, setKw] = useState<Omit<KwView, 'keywords'> | null>(null)
  const [kwBusy, setKwBusy] = useState<'' | 'more' | 'city'>('')
  const [newCity, setNewCity] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [ownKw, setOwnKw] = useState('')
  const [cities, setCities] = useState<string[]>([])
  const [cityDraft, setCityDraft] = useState('')
  const [location, setLocation] = useState<LatLng | null>(null)
  const [center, setCenter] = useState<LatLng | null>(null)
  const [areaKm, setAreaKm] = useState(10.46)
  const [unit, setUnit] = useState<AreaUnit>('mi')
  const [desc, setDesc] = useState<{ connected: boolean; current?: string; suggested?: string } | null>(null)
  const [descText, setDescText] = useState('')
  const [cats, setCats] = useState<CatsData | null>(null)
  const [catList, setCatList] = useState<{ name: string; displayName: string }[]>([])
  const [links, setLinks] = useState<{ id: string; label: string; value: string }[] | null>(null)
  const [linkEdits, setLinkEdits] = useState<Record<string, string>>({})
  const [stepError, setStepError] = useState('')

  const call = <T,>(action: string, extra: Any = {}) => invokeFn<T>('optimize', { businessId: bid, action, ...extra })
  const googleReady = !!google?.connected && !google.needsLocation

  // Load what is already saved
  useEffect(() => {
    if (!bid) return
    setStep('logo')
    call<{ business: Any; score: number | null }>('summary')
      .then((s) => setHead({ ...s.business, score: s.score } as never))
      .catch(() => {})
    db()
      .from('businesses')
      .select('profile_settings, post_settings, video_settings')
      .eq('id', bid)
      .maybeSingle()
      .then(({ data }) => {
        const profile = (data?.profile_settings ?? {}) as Any
        setSettings({ profile, post: (data?.post_settings ?? {}) as Any, video: (data?.video_settings ?? {}) as Any })
        setLogo(String((data?.post_settings as Any)?.logoUrl || (data?.video_settings as Any)?.logoUrl || ''))
        setPicked(Array.isArray(profile.keywords) ? profile.keywords.slice(0, MAX_KW) : [])
        setCities(Array.isArray(profile.cities) ? profile.cities : [])
        if (profile.area) {
          setCenter({ lat: profile.area.lat, lng: profile.area.lng })
          setAreaKm(profile.area.areaKm)
          setUnit(profile.area.unit ?? 'mi')
        }
      })
    invokeFn<{ lat: number | null; lng: number | null }>('audit', { action: 'center', businessId: bid })
      .then((c) => {
        if (c.lat != null && c.lng != null) {
          setLocation({ lat: c.lat, lng: c.lng })
          setCenter((x) => x ?? { lat: c.lat!, lng: c.lng! })
        }
      })
      .catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bid])

  // Lazy loads per step
  useEffect(() => {
    if (!bid) return
    setStepError('')
    if (step === 'keywords' && !ideas)
      call<KwView>('keyword_ideas')
        .then((r) => {
          showKw(r)
          // Nothing chosen yet → start with the recommended 8
          setPicked((p) => (p.length ? p : r.keywords.filter((k) => k.recommended).map((k) => k.keyword).slice(0, MAX_KW)))
        })
        .catch((e) => {
          setIdeas([])
          setIdeasError(e instanceof Error ? e.message : 'Could not load ideas')
        })
    if (step === 'description' && !desc && googleReady)
      call<{ connected: boolean; current?: string; suggested?: string }>('description', { refresh: true })
        .then((d) => {
          setDesc(d)
          setDescText(d.suggested ?? '')
        })
        .catch((e) => setStepError(e instanceof Error ? e.message : 'Could not write a description'))
    if (step === 'categories' && !cats && googleReady)
      call<CatsData>('categories')
        .then((c) => {
          setCats(c)
          setCatList(c.recommended ?? [])
        })
        .catch((e) => setStepError(e instanceof Error ? e.message : 'Could not load categories'))
    if (step === 'social' && !links && googleReady)
      call<{ connected: boolean; links?: { id: string; label: string; value: string }[] }>('attributes')
        .then((a) => setLinks(a.links ?? []))
        .catch((e) => setStepError(e instanceof Error ? e.message : 'Could not load links'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, bid, googleReady])

  const saveProfile = async (patch: Any) => {
    const next = { ...(settings?.profile ?? {}), ...patch }
    const { error } = await db().from('businesses').update({ profile_settings: next }).eq('id', bid!)
    if (error) throw new Error(error.message)
    setSettings((s) => (s ? { ...s, profile: next } : s))
  }

  // Reaching the last step (Approve & finish, or Skip on links) finishes onboarding: the rest of the app opens
  useEffect(() => {
    if (step !== 'done' || !bid || !settings) return
    if ((settings.profile as { setupPending?: boolean } | undefined)?.setupPending === false) return
    saveProfile({ setupPending: false })
      .then(() => window.dispatchEvent(new Event('lo:setup-done')))
      .catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, bid, !!settings])

  // Keyword research view (own added keywords stay in the list)
  const showKw = (r: KwView) => {
    const { keywords, ...rest } = r
    setKw(rest)
    setIdeasError(r.volumeError || '')
    setIdeas((cur) => [...keywords, ...(cur ?? []).filter((i) => i.level === 'Unknown' && !i.volume && !keywords.some((k) => k.keyword === i.keyword) && picked.includes(i.keyword))])
  }
  const kwAction = async (action: string, extra: Any, mode: 'more' | 'city') => {
    setKwBusy(mode)
    try {
      showKw(await call<KwView>(action, extra))
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not load keywords', 'error')
    } finally {
      setKwBusy('')
    }
  }

  // Keyword rules
  const levelOf = (k: string): Level => ideas?.find((i) => i.keyword === k)?.level ?? 'Unknown'
  const hard = picked.filter((k) => levelOf(k) === 'Hard').length
  const easy = picked.length - hard
  const canPick = (k: string) => {
    if (picked.includes(k)) return true
    if (picked.length >= MAX_KW) return false
    return levelOf(k) === 'Hard' ? hard < MAX_HARD : easy < MAX_EASY
  }
  const togglePick = (k: string) => {
    if (picked.includes(k)) return setPicked(picked.filter((x) => x !== k))
    if (!canPick(k)) return toast(picked.length >= MAX_KW ? `Up to ${MAX_KW} keywords` : levelOf(k) === 'Hard' ? `Up to ${MAX_HARD} Hard keywords` : `Up to ${MAX_EASY} Easy or Average keywords`, 'error')
    setPicked([...picked, k])
  }
  const addOwn = () => {
    const k = ownKw.trim().toLowerCase()
    if (!k) return
    if (!ideas?.some((i) => i.keyword === k)) setIdeas([{ keyword: k, volume: null, level: 'Unknown', rank: null, impressions: null, why: 'Added by you', recommended: false }, ...(ideas ?? [])])
    setOwnKw('')
    if (!picked.includes(k)) {
      if (picked.length >= MAX_KW || easy >= MAX_EASY) toast('Added to the list — remove one to select it', 'error')
      else setPicked([...picked, k])
    }
  }

  const geocode = async (query: string): Promise<GeoResult[]> => {
    try {
      const r = await invokeFn<{ results: GeoResult[] }>('audit', { action: 'geocode', businessId: bid, query, center: center ?? location })
      return r.results
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Search failed', 'error')
      return []
    }
  }

  const next = async () => {
    if (!bid) return
    setBusy(true)
    try {
      if (step === 'logo') {
        if (logo) {
          await db()
            .from('businesses')
            .update({ post_settings: { ...(settings?.post ?? {}), logoUrl: logo }, video_settings: { ...(settings?.video ?? {}), logoUrl: logo } })
            .eq('id', bid)
          toast('I love your logo!')
        }
      }
      if (step === 'keywords') {
        if (picked.length < MIN_KW) throw new Error(`Pick at least ${MIN_KW} keywords`)
        await saveProfile({ keywords: picked })
      }
      if (step === 'cities') await saveProfile({ cities })
      if (step === 'area' && center) await saveProfile({ area: { lat: center.lat, lng: center.lng, areaKm, unit } })
      if (step === 'description' && desc?.connected && descText.trim() && descText.trim() !== (desc.current ?? '').trim()) {
        await call('save_description', { text: descText.trim() })
        toast('Description updated on Google')
      }
      if (step === 'categories' && cats?.connected && catList.length) {
        const same = JSON.stringify(catList.map((c) => c.name)) === JSON.stringify((cats.current ?? []).map((c) => c.name))
        if (!same) {
          await call('save_categories', { categories: catList })
          toast('Categories updated on Google')
        }
      }
      if (step === 'social' && Object.keys(linkEdits).length) {
        await call('save_attributes', { values: linkEdits })
        toast('Links saved to Google')
      }
      const i = STEPS.indexOf(step)
      setStep(STEPS[Math.min(STEPS.length - 1, i + 1)])
      window.scrollTo({ top: 0, behavior: 'smooth' })
      if (STEPS[i + 1] === 'done') call<{ score: number | null }>('summary').then((s) => setHead((h) => (h ? { ...h, score: s.score } : h))).catch(() => {})
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save', 'error')
    } finally {
      setBusy(false)
    }
  }
  const back = () => setStep(STEPS[Math.max(0, STEPS.indexOf(step) - 1)])

  const stage = STAGE(step)
  const stepPct = useMemo(() => {
    const groups = [['logo', 'keywords', 'cities', 'area'], ['description', 'categories', 'social'], ['done']]
    return groups.map((g, gi) => (gi < stage ? 100 : gi > stage ? 0 : Math.round((g.indexOf(step) / g.length) * 100)))
  }, [stage, step])
  const overall = Math.round((STEPS.indexOf(step) / (STEPS.length - 1)) * 100)

  const needGoogle = (
    <div className="rounded-lg bg-amber-50 p-4 text-sm text-amber-800">
      Connect the business’s Google profile to do this step.{' '}
      <button type="button" onClick={() => connectGoogle?.()} className="font-semibold underline">
        Connect Google
      </button>{' '}
      or skip it for now.
    </div>
  )

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-16">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-5 rounded-2xl bg-brand-700 p-5 text-white">
        <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white p-1.5">
          {logo ? <img src={logo} alt="" className="max-h-full max-w-full object-contain" /> : <MapPin className="size-10 text-brand-700" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xl font-semibold">{head?.name ?? '…'}</p>
          <p className="mt-0.5 text-sm text-white/80">{head?.address}</p>
          {head?.rating != null && (
            <span className="mt-2 inline-flex items-center gap-2 rounded-md bg-blue-700 px-2.5 py-1 text-sm font-semibold">
              <Stars rating={head.rating} size={14} /> {Math.round(head.rating * 10) / 10}/5 <span className="font-normal text-white/80">({head.reviewCount} Reviews)</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-4 sm:border-l sm:border-white/30 sm:pl-6">
          <div>
            <p className="text-lg font-semibold">Optimization rating</p>
            <p className="max-w-40 text-sm text-white/80">Fully optimize your profile to rank higher</p>
          </div>
          <Ring value={head?.score ?? null} />
        </div>
      </div>

      {/* Progress */}
      <div className="flex flex-wrap items-center gap-5 rounded-2xl bg-brand-700 px-5 py-6 text-white">
        {['Configurations', 'Optimize Profile', 'Automate Everything'].map((label, i) => (
          <div key={label} className="min-w-40 flex-1">
            <p className="flex items-center gap-2 text-sm font-medium">
              {i < stage ? <CheckCircle2 className="size-4 text-emerald-300" /> : <span className={cn('size-3 rounded-full border-2', i === stage ? 'border-white bg-white' : 'border-white/40')} />}
              {label}
            </p>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/20">
              <div className={cn('h-full rounded-full', i < stage ? 'bg-emerald-400' : 'bg-white')} style={{ width: `${stepPct[i]}%` }} />
            </div>
          </div>
        ))}
        <p className="text-xl font-semibold">{overall}%</p>
      </div>

      <Card className="p-5 sm:p-7">
        {step === 'logo' && (
          <>
            <p className="text-lg font-semibold text-ink">Logo</p>
            <p className="mt-1 text-sm text-muted">We recommend a rectangular logo with a transparent background, no white text, in PNG format. You can update this later.</p>
            <div className="mt-4 rounded-xl border border-line p-4">
              <div className="flex h-44 items-center justify-center rounded-lg bg-canvas">
                {logo ? <img src={logo} alt="Logo" className="max-h-40 max-w-[80%] object-contain" /> : <ImagePlus className="size-9 text-muted" />}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <label className="flex h-10 cursor-pointer items-center justify-center rounded-lg border border-line text-sm font-medium hover:bg-canvas">
                  {busy ? <Loader2 className="size-4 animate-spin" /> : logo ? 'Change' : 'Upload logo'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0]
                      if (!f || !bid) return
                      setBusy(true)
                      try {
                        const ext = (f.name.split('.').pop() || 'png').toLowerCase()
                        setLogo((await uploadFile(bid, `logo-${Date.now()}.${ext}`, f, f.type)).url)
                      } catch (err) {
                        toast(err instanceof Error ? err.message : 'Upload failed', 'error')
                      } finally {
                        setBusy(false)
                        e.target.value = ''
                      }
                    }}
                  />
                </label>
                <button type="button" onClick={() => setLogo('')} disabled={!logo} className="h-10 rounded-lg border border-line text-sm font-medium hover:bg-canvas disabled:opacity-50">
                  Remove
                </button>
              </div>
            </div>
          </>
        )}

        {step === 'keywords' && (
          <>
            <p className="text-lg font-semibold text-ink">Target keywords</p>
            <p className="mt-1 text-sm text-muted">
              Pick 3 to 8 keywords to rank for: at most {MAX_HARD} Hard and {MAX_EASY} Easy or Average. The 8 recommended ones are ticked — main category, services and quick wins.
            </p>
            <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
              <p className="font-semibold text-ink">
                {picked.length} selected · {hard}/{MAX_HARD} Hard · {easy}/{MAX_EASY} Easy or Average
              </p>
              {kw && (
                <div className="flex flex-wrap items-center gap-2">
                  <label className="text-sm text-muted" htmlFor="kw-city">
                    Searches in
                  </label>
                  <select
                    id="kw-city"
                    value={kw.city}
                    disabled={!!kwBusy}
                    onChange={(e) => kwAction('keyword_ideas', { city: e.target.value }, 'city')}
                    className="h-9 rounded-lg border border-line bg-white px-2 text-sm"
                  >
                    {kw.cityOptions.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <Input value={newCity} onChange={(e) => setNewCity(e.target.value)} placeholder="Another city" className="h-9 w-36" />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!newCity.trim() || !!kwBusy}
                    onClick={() => {
                      const c = newCity.trim()
                      setNewCity('')
                      void kwAction('keyword_city', { city: c }, 'city')
                    }}
                  >
                    Add city
                  </Button>
                  {kwBusy === 'city' && <Loader2 className="size-4 animate-spin text-brand-700" />}
                </div>
              )}
            </div>
            {!ideas ? (
              <p className="flex items-center gap-2 py-8 text-sm text-muted">
                <Loader2 className="size-4 animate-spin text-brand-700" /> Finding keywords, checking searches in your city and how hard each one is on Google Maps… (about a minute the first time)
              </p>
            ) : (
              <div className="mt-3 max-h-[30rem] overflow-auto rounded-xl border border-line">
                <table className="w-full min-w-[760px] text-sm">
                  <thead className="sticky top-0 bg-[#f1f1f5] text-left text-[#5b5b6e]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Keyword</th>
                      <th className="px-4 py-2.5 font-medium" title="Google searches a month across the whole city (DataForSEO). Neighbourhood figures aren't available.">
                        Searches/month in {kw?.cityLabel ?? 'your city'}
                      </th>
                      <th className="px-4 py-2.5 font-medium" title="From the top 3 Google Maps results near you: their reviews and category, and how many similar businesses are within 3 km">
                        Difficulty
                      </th>
                      <th className="px-4 py-2.5 font-medium" title="Your Google Maps position for it now (latest audit, else a Maps search from your location)">
                        Your rank now
                      </th>
                      <th className="px-4 py-2.5 font-medium">Why suggested</th>
                      <th className="px-4 py-2.5 font-medium" title="Monthly times your profile was shown for this exact search (Google, last 3 months). Not search volume.">
                        Searches that showed your profile
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...ideas].sort((a, z) => Number(picked.includes(z.keyword)) - Number(picked.includes(a.keyword))).map((i) => {
                      const on = picked.includes(i.keyword)
                      const blocked = !on && !canPick(i.keyword)
                      return (
                        <tr key={i.keyword} className={cn('border-t border-line', on && 'bg-brand-50/70', blocked && 'opacity-50')}>
                          <td className="px-4 py-2.5">
                            <label className="flex cursor-pointer items-center gap-2.5 font-medium text-ink">
                              <input type="checkbox" checked={on} onChange={() => togglePick(i.keyword)} className="size-4 accent-brand-700" />
                              {i.keyword}
                              {i.recommended && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">Recommended</span>}
                            </label>
                          </td>
                          <td className="px-4 py-2.5 text-ink/80">{i.volume ? about(i.volume) : '—'}</td>
                          <td className={cn('px-4 py-2.5 font-medium', levelTone[i.level])}>{i.level === 'Unknown' ? '—' : i.level}</td>
                          <td className="px-4 py-2.5 text-ink/80">{i.rank != null ? `#${i.rank}` : i.level === 'Unknown' ? '—' : '20+'}</td>
                          <td className="px-4 py-2.5 text-muted">{i.why}</td>
                          <td className="px-4 py-2.5 text-ink/80">{i.impressions != null ? i.impressions.toLocaleString('en-IN') : '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {kw && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <p>
                  Search numbers are for the whole of {kw.cityLabel}: Google decides location from where people are, so there's no neighbourhood volume — any area figure is an estimate.
                  {kw.brand.impressions > 0 && ` Searches for your own name ("${kw.brand.keyword}") showed your profile about ${kw.brand.impressions.toLocaleString('en-IN')} times a month — you'll rank for those anyway.`}
                </p>
                {kw.more && (
                  <Button size="sm" variant="outline" icon={kwBusy === 'more' ? Loader2 : Plus} disabled={!!kwBusy} onClick={() => kwAction('keyword_more', { city: kw.city }, 'more')}>
                    {kwBusy === 'more' ? 'Checking 10 more…' : 'Show 10 more keywords'}
                  </Button>
                )}
              </div>
            )}
            {ideasError && <p className="mt-2 text-sm text-amber-700">{ideasError}</p>}
            <p className="mt-5 font-semibold text-ink">Or, add your own keywords:</p>
            <div className="mt-2 flex gap-2">
              <Input value={ownKw} onChange={(e) => setOwnKw(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addOwn()} placeholder="Add keyword" className="max-w-sm" />
              <Button icon={Plus} onClick={addOwn}>
                Add keyword
              </Button>
            </div>
          </>
        )}

        {step === 'cities' && (
          <>
            <p className="text-lg font-semibold text-ink">Important cities</p>
            <p className="mt-1 text-sm text-muted">City names are added to keywords to make them more powerful. Add the most important cities to target — no more than {MAX_CITIES} if possible.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              {cities.map((c) => (
                <span key={c} className="inline-flex items-center gap-1.5 rounded-md bg-brand-50 px-2.5 py-1 text-sm text-brand-800">
                  {c}
                  <button type="button" onClick={() => setCities(cities.filter((x) => x !== c))} aria-label={`Remove ${c}`}>
                    <X className="size-3.5" />
                  </button>
                </span>
              ))}
            </div>
            <div className="mt-3 flex max-w-md gap-2">
              <Input
                value={cityDraft}
                onChange={(e) => setCityDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return
                  const c = cityDraft.trim()
                  if (c && !cities.includes(c) && cities.length < MAX_CITIES) setCities([...cities, c])
                  setCityDraft('')
                }}
                placeholder="e.g. Davangere"
              />
              <Button
                variant="soft"
                icon={Plus}
                disabled={cities.length >= MAX_CITIES}
                onClick={() => {
                  const c = cityDraft.trim()
                  if (c && !cities.includes(c)) setCities([...cities, c])
                  setCityDraft('')
                }}
              >
                Add city
              </Button>
            </div>
          </>
        )}

        {step === 'area' && (
          <>
            <p className="text-lg font-semibold text-ink">Select the area you’d like to audit</p>
            <p className="mt-1 mb-4 text-sm text-muted">Your ranking is checked across this circle for each keyword. Keep it as small as possible while still covering your target cities. Once set, avoid changing it so results stay comparable.</p>
            {center ? (
              <AreaPicker center={center} onCenter={setCenter} areaKm={areaKm} onArea={setAreaKm} unit={unit} onUnit={setUnit} business={location} onSearch={geocode} />
            ) : (
              <p className="text-sm text-muted">The business location isn’t known yet. Connect Google or add the address, then set the area on the Business page.</p>
            )}
          </>
        )}

        {step === 'description' && (
          <>
            <p className="text-lg font-semibold text-ink">Business description</p>
            <p className="mt-1 text-sm text-muted">A suggested description using the keywords you picked.</p>
            {!googleReady ? (
              <div className="mt-4">{needGoogle}</div>
            ) : stepError ? (
              <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{stepError}</p>
            ) : !desc ? (
              <p className="flex items-center gap-2 py-8 text-sm text-muted">
                <Loader2 className="size-4 animate-spin text-brand-700" /> Writing a description with your keywords…
              </p>
            ) : (
              <div className="mt-4 space-y-4">
                <div>
                  <p className="font-semibold text-ink">Your current description</p>
                  <p className="mt-2 whitespace-pre-line rounded-lg bg-canvas p-3 text-sm text-ink/80">{desc.current || 'No description yet.'}</p>
                </div>
                <div className="rounded-xl bg-brand-50/60 p-4">
                  <p className="flex items-center gap-1.5 font-semibold text-ink">
                    <Sparkles className="size-4 text-brand-700" /> Recommended description
                  </p>
                  <Textarea className="mt-2 min-h-40 bg-white" value={descText} maxLength={750} onChange={(e) => setDescText(e.target.value)} />
                  <p className="mt-1 text-right text-xs text-muted">{descText.length}/750 · saved to Google when you continue</p>
                </div>
              </div>
            )}
          </>
        )}

        {step === 'categories' && (
          <>
            <p className="text-lg font-semibold text-ink">Business categories</p>
            <p className="mt-1 rounded-lg bg-sky-50 p-3 text-sm text-ink/80">
              Less is more. Choose categories that describe what the business is, not everything it does. The primary category is a major ranking signal — loosely related ones can hurt.
            </p>
            {!googleReady ? (
              <div className="mt-4">{needGoogle}</div>
            ) : stepError ? (
              <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{stepError}</p>
            ) : !cats ? (
              <p className="flex items-center gap-2 py-8 text-sm text-muted">
                <Loader2 className="size-4 animate-spin text-brand-700" /> Finding the right categories…
              </p>
            ) : (
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-line">
                  <p className="border-b border-line px-4 py-2.5 text-sm font-medium text-muted">Current business categories</p>
                  {(cats.current ?? []).map((c, i) => (
                    <p key={c.name} className="flex items-center justify-between border-b border-line px-4 py-2.5 text-sm last:border-b-0">
                      {c.displayName}
                      <span className={cn('rounded px-1.5 py-0.5 text-xs', i === 0 ? 'bg-blue-50 text-blue-700' : 'text-muted')}>{i === 0 ? 'Primary' : 'Secondary'}</span>
                    </p>
                  ))}
                </div>
                <div className="rounded-xl border border-brand-200 bg-brand-50/40">
                  <p className="border-b border-line px-4 py-2.5 text-sm font-medium text-muted">Recommended business categories</p>
                  {catList.map((c, i) => (
                    <p key={c.name} className="flex items-center gap-2 border-b border-line px-4 py-2.5 text-sm last:border-b-0">
                      <span className="flex-1">{c.displayName}</span>
                      {i > 0 && (
                        <button type="button" onClick={() => setCatList([c, ...catList.filter((x) => x.name !== c.name)])} className="text-xs text-brand-800 hover:underline">
                          Make primary
                        </button>
                      )}
                      <span className={cn('rounded px-1.5 py-0.5 text-xs', i === 0 ? 'bg-blue-50 text-blue-700' : 'text-muted')}>{i === 0 ? 'Primary' : 'Secondary'}</span>
                      <button type="button" onClick={() => setCatList(catList.filter((x) => x.name !== c.name))} disabled={catList.length === 1} aria-label={`Remove ${c.displayName}`} className="text-red-500 disabled:opacity-30">
                        <Trash2 className="size-4" />
                      </button>
                    </p>
                  ))}
                  <button type="button" onClick={() => setCatList(cats.recommended ?? [])} className="px-4 py-2 text-xs text-muted hover:text-ink">
                    Undo changes
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {step === 'social' && (
          <>
            <p className="text-lg font-semibold text-ink">Social profiles</p>
            <p className="mt-1 text-sm text-muted">Share the business’s social and booking links with Google to help complete the profile.</p>
            {!googleReady ? (
              <div className="mt-4">{needGoogle}</div>
            ) : stepError ? (
              <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{stepError}</p>
            ) : !links ? (
              <p className="flex items-center gap-2 py-8 text-sm text-muted">
                <Loader2 className="size-4 animate-spin text-brand-700" /> Loading links from Google…
              </p>
            ) : (
              <div className="mt-4 space-y-2.5">
                {links.map((l) => (
                  <div key={l.id} className="grid items-center gap-2 sm:grid-cols-[12rem_1fr]">
                    <span className="rounded-lg border border-line px-3 py-2 text-sm font-medium text-ink">{l.label}</span>
                    <input
                      type="url"
                      value={l.id in linkEdits ? linkEdits[l.id] : l.value}
                      onChange={(e) => setLinkEdits((x) => ({ ...x, [l.id]: e.target.value }))}
                      placeholder="https://"
                      className="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm outline-none focus:border-brand-600"
                    />
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {step === 'done' && (
          <div className="py-8 text-center">
            <CheckCircle2 className="mx-auto size-14 text-emerald-500" />
            <p className="mt-3 text-xl font-semibold text-ink">{head?.name} is added and set up</p>
            <p className="mx-auto mt-1 max-w-lg text-sm text-muted">Keywords, cities, audit area and the Google profile are ready. Next, turn on the automations and run the first ranking audit.</p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Button variant="outline" onClick={() => navigate('/audit')}>
                Run first audit
              </Button>
              <Button variant="outline" onClick={() => navigate('/automation')}>
                Set up automations
              </Button>
              <Button onClick={() => navigate('/business')}>Go to Business</Button>
            </div>
          </div>
        )}
      </Card>

      {step !== 'done' && (
        <div className="flex justify-center gap-3">
          {step !== 'logo' && (
            <Button variant="outline" onClick={back} disabled={busy}>
              Go Back
            </Button>
          )}
          {['description', 'categories', 'social'].includes(step) && (
            <Button variant="ghost" onClick={() => setStep(STEPS[STEPS.indexOf(step) + 1])} disabled={busy}>
              Skip
            </Button>
          )}
          <Button icon={busy ? Loader2 : undefined} onClick={next} disabled={busy || (step === 'keywords' && picked.length < MIN_KW)}>
            {step === 'social' ? 'Approve & finish' : 'Continue'}
          </Button>
        </div>
      )}
      {step === 'keywords' && picked.length < MIN_KW && <p className="text-center text-xs text-muted">Pick at least {MIN_KW} keywords to continue.</p>}
      <p className="text-center text-xs text-muted">
        You can change all of this later on the <Link to="/business" className="text-brand-800 hover:underline">Business</Link> page.
      </p>
    </div>
  )
}
