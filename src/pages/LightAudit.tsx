// src/pages/LightAudit.tsx
// Public light audit (no login, outside the app): /light-audit — find any business on Google, pick up to 5 keywords and
// the area, Start Audit → where it ranks on a 7 × 7 grid per keyword, and the top competitors.
// /light-audit/<token> — a saved report (share link, Download PDF). Backend: light-audit function.
import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, CheckCircle2, Download, Link2, Loader2, MapPin, Plus, Search, Send, X, XCircle } from 'lucide-react'
import { AreaPickerView, type AreaUnit, type GeoResult, type LatLng } from '../components/audit/AreaPicker'
import { RankMap } from '../components/audit/RankMap'
import { contactUrl, fmtDate, WebsiteSection, type WebsiteReport } from '../components/audit/AuditReport'
import { Stars } from '../components/ui/primitives'
import { brand } from '../config/brand'
import { cn } from '../lib/utils'

const API = `${((import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '').trim()}/functions/v1/light-audit`
const KEY = ((import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ?? '').trim()
const MAX = 5
const DEFAULT_KM = 5.6 // 3.5 × 3.5 miles

async function api<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: KEY, Authorization: `Bearer ${KEY}` }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error ?? 'Something went wrong')
  return data as T
}

interface Biz {
  placeId: string
  name: string
  address: string
  lat: number
  lng: number
  category: string
  city: string
  rating: number | null
  reviewCount: number | null
}
interface Row {
  keyword: string
  size: number
  stepKm: number
  grid: number[]
  center: number
  average: number
  foundIn: number
  top3In: number
  points: number
  top?: { name: string; rating: number | null; reviews: number | null; rank: number }[]
}
interface LightCheck {
  key: string
  label: string
  status: 'ok' | 'warn' | 'fail'
  detail: string
  fix?: string
}
interface LightReport {
  version?: number
  score?: number
  scores?: { ranking: number; profile: number; reviews: number }
  summary?: string
  actions?: string[]
  checks?: LightCheck[]
  reviewsCompare?: { mine: number; rating: number | null; competitorsAverage: number; leader: number; latestDays: number | null }
  market?: { monthly: number; people: number; ticket: number }
  website?: WebsiteReport
  business: { name: string; address: string; category: string; rating: number | null; reviewCount: number | null; lat: number; lng: number }
  center: LatLng
  areaKm: number
  searchRank: number
  keywords: Row[]
  competitors: { name: string; address: string; rating: number | null; reviews: number | null; averageRank: number; keywords: number; totalKeywords: number }[]
}

function Shell({ children, actions }: { children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-gradient-to-b from-[#f3f0ff] to-white print:bg-white">
      <header className="border-b border-line/70 bg-white/80 backdrop-blur print:border-0">
        <div className="mx-auto flex max-w-[1000px] items-center justify-between gap-3 px-5 py-4">
          <a href="/light-audit" className="flex items-center gap-2">
            <img src={brand.logoUrl} alt="" className="size-9 object-contain" />
            <span className="text-lg font-semibold text-ink">{brand.appName}</span>
          </a>
          {actions}
        </div>
      </header>
      <main className="mx-auto max-w-[1000px] px-5 py-10">{children}</main>
    </div>
  )
}

function Step({ n, title, children, dim }: { n: number; title: string; children: React.ReactNode; dim?: boolean }) {
  return (
    <section className="mb-9">
      <h2 className="mb-3 flex items-center gap-2.5 text-[19px] font-semibold text-ink">
        <span className="grid size-7 place-items-center rounded-full bg-brand-700 text-sm font-bold text-white">{n}</span>
        {title}
      </h2>
      <div className={cn('rounded-2xl bg-white p-6 shadow-sm ring-1 ring-line transition', dim && 'pointer-events-none opacity-40 blur-[1px]')}>{children}</div>
    </section>
  )
}

export default function LightAudit({ token }: { token?: string }) {
  if (token) return <SavedReport token={token} />
  return <AuditForm />
}

/* ---------------- the form ---------------- */

function AuditForm() {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<{ placeId: string; name: string; address: string }[]>([])
  const [open, setOpen] = useState(false)
  const [searching, setSearching] = useState(false)
  const [biz, setBiz] = useState<Biz | null>(null)
  const [ideas, setIdeas] = useState<string[]>([])
  // Monthly Google searches per idea (DataForSEO, for the business's city)
  const [volumes, setVolumes] = useState<Record<string, number | null>>({})
  const [volumeFor, setVolumeFor] = useState('')
  const [loadingBiz, setLoadingBiz] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [custom, setCustom] = useState('')
  const [center, setCenter] = useState<LatLng>({ lat: 12.9716, lng: 77.5946 })
  const [areaKm, setAreaKm] = useState(DEFAULT_KM)
  const [unit, setUnit] = useState<AreaUnit>('mi')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    document.title = `Audit Your Business — ${brand.appName}`
  }, [])

  // Business dropdown (Google), as you type
  const onType = (v: string) => {
    setQuery(v)
    setOpen(true)
    window.clearTimeout(timer.current)
    if (v.trim().length < 3) return setResults([])
    timer.current = window.setTimeout(async () => {
      setSearching(true)
      try {
        setResults((await api<{ results: typeof results }>({ action: 'search', query: v })).results)
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Search failed')
      } finally {
        setSearching(false)
      }
    }, 350)
  }
  const pick = async (r: { placeId: string; name: string; address: string }) => {
    setOpen(false)
    setQuery(r.name)
    setLoadingBiz(true)
    setError('')
    setPicked([])
    try {
      const d = await api<{ business: Biz; keywords: { keyword: string; volume: number | null }[]; volumeFor?: string }>({ action: 'details', placeId: r.placeId })
      setBiz(d.business)
      setIdeas(d.keywords.map((k) => k.keyword))
      setVolumes(Object.fromEntries(d.keywords.map((k) => [k.keyword, k.volume])))
      setVolumeFor(d.volumeFor ?? '')
      if (Number.isFinite(d.business.lat)) setCenter({ lat: d.business.lat, lng: d.business.lng })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the business')
    } finally {
      setLoadingBiz(false)
    }
  }
  const toggle = (k: string) => setPicked((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : cur.length >= MAX ? cur : [...cur, k]))
  const addCustom = () => {
    const k = custom.trim().replace(/\s+/g, ' ')
    if (!k) return
    if (!ideas.some((x) => x.toLowerCase() === k.toLowerCase())) setIdeas((cur) => [...cur, k])
    if (!picked.some((x) => x.toLowerCase() === k.toLowerCase()) && picked.length < MAX) setPicked((cur) => [...cur, k])
    setCustom('')
  }
  const start = async () => {
    if (!biz || !picked.length) return
    setRunning(true)
    setError('')
    try {
      const r = await api<{ token: string }>({ action: 'run', placeId: biz.placeId, keywords: picked, center, areaKm })
      window.location.href = `/light-audit/${r.token}`
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The audit failed')
      setRunning(false)
    }
  }

  return (
    <Shell>
      <div className="mb-10 text-center">
        <h1 className="text-[40px] font-bold tracking-tight text-ink">Audit Your Business</h1>
        <p className="mt-2 text-[17px] text-muted">See where the business ranks on Google Maps, street by street, for the searches that matter.</p>
      </div>

      <Step n={1} title="Find Business">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted" />
          <input
            value={query}
            onChange={(e) => onType(e.target.value)}
            onFocus={() => results.length && setOpen(true)}
            placeholder="Search for your business…"
            className="h-13 w-full rounded-xl border border-line bg-white pr-10 pl-12 text-[16px] text-ink outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
          />
          {(searching || loadingBiz) && <Loader2 className="absolute top-1/2 right-4 size-5 -translate-y-1/2 animate-spin text-brand-700" />}
          {open && results.length > 0 && (
            <ul className="absolute z-20 mt-2 w-full overflow-hidden rounded-xl bg-white shadow-xl ring-1 ring-line">
              {results.map((r) => (
                <li key={r.placeId}>
                  <button type="button" onClick={() => pick(r)} className="block w-full border-b border-line px-4 py-3 text-left last:border-0 hover:bg-brand-50">
                    <span className="block text-[15px] font-semibold text-ink">{r.name}</span>
                    <span className="block text-[13px] text-muted">{r.address}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {biz && (
          <p className="mt-3 flex items-start gap-1.5 text-[14px] text-muted">
            <MapPin className="mt-0.5 size-4 shrink-0 text-brand-700" />
            <span>
              <b className="text-ink">{biz.name}</b>, {biz.address}
              {biz.rating != null && (
                <span className="ml-2 inline-flex items-center gap-1 align-middle">
                  <Stars rating={biz.rating} size={13} /> {biz.rating.toFixed(1)} ({biz.reviewCount ?? 0})
                </span>
              )}
            </span>
          </p>
        )}
      </Step>

      <Step n={2} title="Select Keywords" dim={!biz}>
        <p className="text-[15px] text-muted">Choose up to {MAX} keywords to audit.</p>
        {biz?.category && (
          <p className="mt-1 text-[15px] text-muted">
            These keyword suggestions are for a <b className="text-ink">{biz.category}</b>
            {volumeFor && (
              <>
                {' '}
                · most searched first, with Google searches a month in <b className="text-ink">{volumeFor}</b>
              </>
            )}
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {ideas.map((k) => {
            const on = picked.includes(k)
            return (
              <button
                key={k}
                type="button"
                onClick={() => toggle(k)}
                disabled={!on && picked.length >= MAX}
                className={cn(
                  'inline-flex items-center gap-1 rounded-lg px-3 py-2 text-[14px] font-medium transition',
                  on ? 'bg-brand-700 text-white shadow-sm' : 'bg-[#eef0f4] text-ink/80 hover:bg-brand-50 disabled:opacity-40',
                )}
              >
                {on ? <Check className="size-4" /> : <Plus className="size-4" />}
                {k}
                {volumes[k] != null && <span className={cn('ml-1 rounded px-1.5 text-[12px] font-semibold', on ? 'bg-white/20 text-white' : 'bg-white text-brand-800')}>{volumes[k]!.toLocaleString('en-IN')}/mo</span>}
              </button>
            )
          })}
          <span className="inline-flex items-center gap-1 rounded-lg border border-dashed border-brand-400 px-2 py-1">
            <Plus className="size-4 text-brand-700" />
            <input
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addCustom()}
              placeholder="Add Custom"
              className="w-36 bg-transparent py-1 text-[14px] text-ink outline-none placeholder:text-brand-700"
            />
            <button type="button" onClick={addCustom} className="px-1 text-[13px] font-semibold text-brand-700 hover:underline">
              Add
            </button>
          </span>
        </div>
        <div className="mt-5 rounded-xl p-5 ring-1 ring-line">
          <div className="flex items-center justify-between">
            <p className="text-[15px] font-semibold text-ink">Selected Keywords</p>
            <p className="text-[15px] font-semibold text-brand-700">
              {picked.length} / {MAX}
            </p>
          </div>
          {picked.length ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {picked.map((k) => (
                <span key={k} className="inline-flex items-center gap-1.5 rounded-md bg-brand-700 px-3 py-1.5 text-[13px] font-semibold text-white">
                  {k}
                  <button type="button" onClick={() => toggle(k)} aria-label={`Remove ${k}`}>
                    <X className="size-3.5" />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-[14px] text-muted">Select up to {MAX} keywords to continue.</p>
          )}
        </div>
      </Step>

      {/* Opens once at least one keyword is picked */}
      <Step n={3} title="Location & Radius" dim={!biz || !picked.length}>
        <AreaPickerView
          center={center}
          onCenter={setCenter}
          areaKm={areaKm}
          onArea={setAreaKm}
          unit={unit}
          onUnit={setUnit}
          business={biz && Number.isFinite(biz.lat) ? { lat: biz.lat, lng: biz.lng } : null}
          onSearch={async (q) => (await api<{ results: GeoResult[] }>({ action: 'geocode', query: q, center })).results}
          shape="square"
          grids={{ circle: 9, square: 7 }}
          disabled={running}
        />
      </Step>

      {error && <p className="mb-4 rounded-xl bg-red-50 px-4 py-3 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</p>}
      <button
        type="button"
        onClick={start}
        disabled={!biz || !picked.length || running}
        className="flex h-14 w-full items-center justify-center gap-2 rounded-xl bg-brand-700 text-[17px] font-semibold text-white shadow-lg shadow-brand-700/25 hover:bg-brand-800 disabled:opacity-50"
      >
        {running ? (
          <>
            <Loader2 className="size-5 animate-spin" /> Checking {picked.length * 49} spots on Google Maps… about {Math.max(20, picked.length * 12)} seconds
          </>
        ) : (
          'Start Audit'
        )}
      </button>
    </Shell>
  )
}

/* ---------------- the report ---------------- */

function SavedReport({ token }: { token: string }) {
  const [data, setData] = useState<{ createdAt: string; report: LightReport } | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    api<{ createdAt: string; report: LightReport }>({ action: 'get', token })
      .then((d) => {
        setData(d)
        document.title = `${d.report.business.name} — Google Maps ranking — ${brand.appName}`
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Report not found'))
  }, [token])
  const share = () => navigator.clipboard.writeText(window.location.href).then(() => {
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  })

  return (
    <Shell
      actions={
        data && (
          <div className="flex gap-2 print:hidden">
            <button onClick={share} className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-white px-3 text-[14px] font-medium hover:bg-canvas">
              {copied ? <Check className="size-4 text-emerald-700" /> : <Link2 className="size-4" />} {copied ? 'Copied' : 'Copy link'}
            </button>
            <button onClick={() => window.print()} className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-white px-3 text-[14px] font-medium hover:bg-canvas">
              <Download className="size-4" /> Download PDF
            </button>
          </div>
        )
      }
    >
      {error ? (
        <p className="py-20 text-center text-[16px] text-muted">{error}</p>
      ) : !data ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="size-8 animate-spin text-brand-700" />
        </div>
      ) : (
        <Report r={data.report} createdAt={data.createdAt} token={token} />
      )}
    </Shell>
  )
}

const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`
const scoreTone = (n: number) => (n >= 75 ? 'text-emerald-700' : n >= 50 ? 'text-amber-700' : 'text-red-600')
const STATUS = {
  ok: { icon: CheckCircle2, cls: 'text-emerald-700' },
  warn: { icon: AlertTriangle, cls: 'text-amber-600' },
  fail: { icon: XCircle, cls: 'text-red-600' },
}

function Card({ title, sub, children, right }: { title: string; sub?: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="break-inside-avoid rounded-2xl bg-white p-7 shadow-sm ring-1 ring-line">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-[20px] font-semibold text-ink">{title}</h2>
          {sub && <p className="mt-1 text-[15px] text-muted">{sub}</p>}
        </div>
        {right}
      </div>
      <div className="mt-5">{children}</div>
    </section>
  )
}

function Ring({ value }: { value: number }) {
  const c = 2 * Math.PI * 44
  return (
    <div className="relative size-[120px]">
      <svg viewBox="0 0 100 100" className="size-full -rotate-90">
        <circle cx="50" cy="50" r="44" fill="none" stroke="#ece9f7" strokeWidth="9" />
        <circle cx="50" cy="50" r="44" fill="none" stroke="currentColor" strokeWidth="9" strokeLinecap="round" strokeDasharray={`${(value / 100) * c} ${c}`} className={scoreTone(value)} />
      </svg>
      <span className={cn('absolute inset-0 grid place-items-center text-[32px] font-bold', scoreTone(value))}>{value}</span>
    </div>
  )
}

const tone = (avg: number) => (avg <= 3 ? 'text-emerald-700' : avg <= 10 ? 'text-amber-700' : 'text-red-600')
const rank = (v: number) => (v > 20 ? '20+' : String(v))

function Report({ r, createdAt, token }: { r: LightReport; createdAt: string; token: string }) {
  const b = r.business
  const km = r.areaKm
  const mi = Math.round((km / 1.609344) * 10) / 10
  const moved = Math.abs(r.center.lat - b.lat) > 0.0005 || Math.abs(r.center.lng - b.lng) > 0.0005
  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-white p-7 shadow-sm ring-1 ring-line">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-[14px] text-muted">Google Maps ranking · {fmtDate(createdAt)}</p>
            <h1 className="mt-1 text-[28px] font-bold text-ink">{b.name}</h1>
            {b.category && <p className="text-[15px] text-muted">{b.category}</p>}
            {b.rating != null && (
              <p className="mt-2 flex items-center gap-2 text-[15px]">
                <b>{b.rating.toFixed(1)}</b> <Stars rating={b.rating} /> <span className="text-muted">{b.reviewCount ?? 0} reviews</span>
              </p>
            )}
            <p className="mt-2 flex items-start gap-1.5 text-[14px] text-muted">
              <MapPin className="mt-0.5 size-4 shrink-0" />
              {b.address}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-4">
            {r.score != null && (
              <div className="text-center">
                <Ring value={r.score} />
                <p className="mt-1 text-[13px] font-semibold text-muted">Visibility score</p>
              </div>
            )}
            <div className="rounded-2xl bg-[#f6f4ff] px-7 py-5 text-center ring-1 ring-brand-100">
              <p className="text-[13px] font-semibold tracking-wide text-muted uppercase">Average rank</p>
              <p className={cn('text-[44px] leading-tight font-bold', tone(r.searchRank))}>{r.searchRank > 20 ? '20+' : r.searchRank}</p>
              <p className="text-[13px] text-muted">across {r.keywords.length} keyword{r.keywords.length === 1 ? '' : 's'}</p>
            </div>
          </div>
        </div>
        {r.scores && (
          <div className="mt-6 grid gap-3 sm:grid-cols-3">
            {(
              [
                ['Ranking on Maps', r.scores.ranking],
                ['Profile', r.scores.profile],
                ['Reviews', r.scores.reviews],
              ] as const
            ).map(([label, v]) => (
              <div key={label} className="rounded-xl bg-canvas px-4 py-3">
                <div className="flex items-center justify-between text-[14px]">
                  <span className="font-medium text-ink">{label}</span>
                  <b className={scoreTone(v)}>{v}/100</b>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-[#e6e3f2]">
                  <div className={cn('h-full rounded-full', v >= 75 ? 'bg-emerald-600' : v >= 50 ? 'bg-amber-500' : 'bg-red-500')} style={{ width: `${v}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {(r.summary || r.actions?.length) && (
        <Card title="Summary">
          {r.summary && <p className="text-[16px] leading-relaxed text-ink">{r.summary}</p>}
          {!!r.actions?.length && (
            <>
              <p className="mt-5 text-[15px] font-semibold text-ink">Top things to fix</p>
              <ol className="mt-2 space-y-2">
                {r.actions.map((a, i) => (
                  <li key={i} className="flex gap-3 text-[15px] text-ink">
                    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-brand-700 text-[13px] font-bold text-white">{i + 1}</span>
                    {a}
                  </li>
                ))}
              </ol>
            </>
          )}
        </Card>
      )}

      {!!r.checks?.length && (
        <Card
          title="Google profile check"
          sub="What Google shows publicly for this business."
          right={<span className="shrink-0 text-[15px] font-semibold text-muted">{r.checks.filter((c) => c.status === 'ok').length} of {r.checks.length} OK</span>}
        >
          <ul className="divide-y divide-line">
            {r.checks.map((c) => {
              const S = STATUS[c.status]
              return (
                <li key={c.key} className="flex gap-3 py-3.5">
                  <S.icon className={cn('mt-0.5 size-5 shrink-0', S.cls)} />
                  <div className="min-w-0">
                    <p className="text-[15px] font-semibold text-ink">{c.label}</p>
                    <p className="text-[14px] text-muted">{c.detail}</p>
                    {c.fix && c.status !== 'ok' && <p className="mt-1 text-[14px] font-medium text-brand-800">→ {c.fix}</p>}
                  </div>
                </li>
              )
            })}
          </ul>
        </Card>
      )}

      {r.reviewsCompare && r.competitors.length > 0 && (
        <Card title="Reviews vs competitors" sub="Reviews and rating are among the strongest signals for ranking on Google Maps.">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-[15px]">
              <thead>
                <tr className="border-b border-line text-[13px] font-semibold tracking-wide text-muted uppercase">
                  <th className="py-2 pr-3">Business</th>
                  <th className="px-3 py-2">Rating</th>
                  <th className="px-3 py-2">Reviews</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                <tr className="bg-brand-50/60">
                  <td className="py-3 pr-3 font-semibold text-ink">{b.name} (you)</td>
                  <td className="px-3 py-3">{b.rating != null ? `★ ${b.rating.toFixed(1)}` : '—'}</td>
                  <td className="px-3 py-3 font-semibold">{(b.reviewCount ?? 0).toLocaleString('en-IN')}</td>
                </tr>
                {r.competitors.map((c, i) => (
                  <tr key={c.name + i}>
                    <td className="py-3 pr-3 text-ink">{c.name}</td>
                    <td className="px-3 py-3">{c.rating != null ? `★ ${c.rating.toFixed(1)}` : '—'}</td>
                    <td className="px-3 py-3">{(c.reviews ?? 0).toLocaleString('en-IN')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {r.reviewsCompare.competitorsAverage > r.reviewsCompare.mine && (
            <p className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-[15px] text-amber-900 ring-1 ring-amber-200">
              About <b>{(r.reviewsCompare.competitorsAverage - r.reviewsCompare.mine).toLocaleString('en-IN')} more reviews</b> to match the competitors’ average ({r.reviewsCompare.competitorsAverage.toLocaleString('en-IN')}).
            </p>
          )}
        </Card>
      )}

      <section className="rounded-2xl bg-white p-7 shadow-sm ring-1 ring-line">
        <h2 className="text-[20px] font-semibold text-ink">Where the business shows up on Google Maps</h2>
        <p className="mt-1 text-[15px] text-muted">
          Each dot is a spot in a {mi} × {mi} mile area ({Math.round(km * 10) / 10} km): the number is the position people see there. Green = top 3, red = hard to find.
          {moved ? ' Black pin = the business.' : ''}
        </p>
        <div className="mt-6 grid gap-10">
          {r.keywords.map((k, i) => (
            <div key={k.keyword} className="min-w-0 break-inside-avoid">
              <p className="mb-1 truncate text-[17px] font-semibold text-ink" title={k.keyword}>
                {k.keyword}
              </p>
              <p className="mb-3 text-[14px] text-muted">
                Average <b className={tone(k.average)}>{rank(k.average)}</b> · in the top 3 at {k.top3In} of {k.points} spots · found at {k.foundIn} of {k.points}
              </p>
              <RankMap lat={r.center.lat} lng={r.center.lng} size={k.size} stepKm={k.stepKm} grid={k.grid} spread={0.62} drill={{ token, keywordIndex: i }} marker={moved ? { lat: b.lat, lng: b.lng } : undefined} />
              {k.top && (
                <div className="mt-3 rounded-xl bg-canvas px-4 py-3 text-[14px]">
                  <p className="mb-1 font-semibold text-ink">
                    At the centre: {b.name.split(' ').slice(0, 4).join(' ')} is <span className={tone(k.center)}>#{rank(k.center)}</span>
                  </p>
                  {k.top.map((t) => (
                    <p key={t.rank} className="truncate text-muted">
                      #{t.rank} {t.name}
                      {t.rating != null && ` · ★ ${t.rating.toFixed(1)} (${t.reviews ?? 0})`}
                    </p>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-2xl bg-white p-7 shadow-sm ring-1 ring-line">
        <h2 className="text-[20px] font-semibold text-ink">Top competitors</h2>
        <p className="mt-1 text-[15px] text-muted">The businesses that show up most, and highest, for these searches.</p>
        {r.competitors.length ? (
          <ol className="mt-4 divide-y divide-line">
            {r.competitors.map((c, i) => (
              <li key={c.name + i} className="flex items-center gap-4 py-3.5">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-50 text-[15px] font-bold text-brand-800">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[16px] font-semibold text-ink">{c.name}</p>
                  <p className="truncate text-[13px] text-muted">{c.address}</p>
                </div>
                {c.rating != null && (
                  <span className="hidden items-center gap-1 text-[14px] text-ink sm:inline-flex">
                    <Stars rating={c.rating} size={13} /> {c.rating.toFixed(1)} <span className="text-muted">({c.reviews ?? 0})</span>
                  </span>
                )}
                <span className="shrink-0 text-right text-[14px]">
                  <b className="text-ink">#{c.averageRank}</b>
                  <span className="block text-[12px] text-muted">
                    in {c.keywords} of {c.totalKeywords}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-3 text-[15px] text-muted">No competitors found for these keywords.</p>
        )}
      </section>

      {r.website && <WebsiteSection w={r.website} business={b.name} />}

      {r.market && (
        <Card title="Monthly market opportunity" sub="Estimated spend on this type of business within 30 minutes, each month.">
          <p className="text-[36px] font-bold text-brand-800">{inr(r.market.monthly)}</p>
          <p className="mt-1 text-[15px] text-muted">
            About {r.market.people.toLocaleString('en-IN')} people a month, spending roughly {inr(r.market.ticket)} each time. The businesses in the top 3 on Google Maps get most of them.
          </p>
        </Card>
      )}

      <section className="rounded-2xl bg-brand-700 p-7 text-white shadow-sm print:bg-white print:text-ink print:ring-1 print:ring-line">
        <h2 className="text-[22px] font-bold">Want to rank higher on Google Maps?</h2>
        <p className="mt-1 text-[16px] text-white/85 print:text-muted">We optimize your Google Business Profile, get you more reviews and keep it active — so more people near you find you first.</p>
        <div className="mt-5 flex flex-wrap gap-3 print:hidden">
          <a href={contactUrl(b.name)} target="_blank" rel="noreferrer" className="inline-flex h-11 items-center gap-2 rounded-lg bg-white px-5 text-[15px] font-semibold text-brand-800 hover:bg-brand-50">
            <Send className="size-4" /> Get In Touch
          </a>
          <a href="/light-audit" className="inline-flex h-11 items-center rounded-lg px-4 text-[15px] font-medium text-white ring-1 ring-white/50 hover:bg-white/10">
            Audit another business
          </a>
        </div>
      </section>
    </div>
  )
}
