// src/pages/Reports.tsx
// Performance report from Google Business Profile (agency only while in testing):
// lifetime lead actions, top competitor, views on Google (Search vs Maps), and calls / website clicks /
// direction requests compared with the period before. Data comes from the reports Edge Function.

import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ArrowDown, ArrowUp, ChevronDown, FileText, Globe, Loader2, MapPin, MousePointerClick, Navigation, Phone, Plus, Search, Star } from 'lucide-react'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Card, PageHeader } from '../components/ui/primitives'
import { RecentAutomations } from '../components/RecentAutomations'
import { useStore } from '../store/AppStore'
import { invokeFn } from '../lib/supabase'
import { cn } from '../lib/utils'
import { HeatmapAudits } from '../components/reports/HeatmapAudits'

interface Totals {
  calls: number
  website: number
  directions: number
  search: number
  maps: number
}
interface Day extends Totals {
  date: string
  prev: (Totals & { date: string }) | null
}
interface AuditInfo {
  createdAt: string
  score: number | null
  competitor: { name: string; address: string; rating: number | null; reviews: number | null; photo?: string } | null
  market: { people: number | null; monthly: number | null } | null
}
interface ReportData {
  connected: boolean
  needsLocation?: boolean
  error?: string
  location?: string
  startedOn?: string
  lifetimeFrom?: string
  lifetime?: { calls: number; website: number; directions: number }
  period?: { start: string; end: string; days: number }
  previous?: { start: string; end: string }
  current?: Totals
  before?: Totals
  daily?: Day[]
  audit: AuditInfo | null
  daysSinceAudit?: number | null
}

const PERIODS = [
  [1, 'Last 30 days'],
  [3, 'Last 3 months'],
  [6, 'Last 6 months'],
  [12, 'Last 12 months'],
] as const
const SECTIONS = [
  ['all', 'Reports'],
  ['performance', 'Performance'],
  ['actions', 'Completed actions'],
  ['heatmaps', 'Heatmap audits'],
] as const
type Section = (typeof SECTIONS)[number][0]
const AUDIT_EVERY_DAYS = 30
const PURPLE = '#8b3dff'
const BLACK = '#1c1530'

const n = (v: number) => v.toLocaleString('en-IN')
const dateLabel = (s: string, long = false) =>
  new Date(`${s}T00:00:00`).toLocaleDateString('en-US', long ? { day: 'numeric', month: 'long', year: 'numeric' } : { day: 'numeric', month: 'short' })
/** 12/11/26 (day/month/year) */
const shortDate = (s: string) => {
  const [y, m, d] = s.slice(0, 10).split('-')
  return `${d}/${m}/${y.slice(2)}`
}
const change = (now: number, before: number) => (before > 0 ? Math.round(((now - before) / before) * 100) : now > 0 ? 100 : 0)

/** Line colour that fades in and out at both ends of the chart (same look as the reference report). */
function Fade({ id, color }: { id: string; color: string }) {
  return (
    <linearGradient id={id} x1="0%" y1="0" x2="100%" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stopColor={color} stopOpacity={0.25} />
      <stop offset="12%" stopColor={color} stopOpacity={1} />
      <stop offset="88%" stopColor={color} stopOpacity={1} />
      <stop offset="100%" stopColor={color} stopOpacity={0.25} />
    </linearGradient>
  )
}

/** Light green "67% ↑" pill (red when down). */
function Change({ now, before }: { now: number; before: number }) {
  const c = change(now, before)
  const up = c >= 0
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-sm font-medium', up ? 'bg-emerald-50 text-emerald-600' : 'bg-red-50 text-red-600')}>
      {Math.abs(c)}%{up ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />}
    </span>
  )
}

function MetricCard({ icon: Icon, label, k, data }: { icon: typeof Phone; label: string; k: 'calls' | 'website' | 'directions'; data: ReportData }) {
  const now = data.current![k]
  const before = data.before![k]
  const c = change(now, before)
  const up = c >= 0
  const series = data.daily!.map((d) => ({ date: d.date, now: d[k], before: d.prev?.[k] ?? 0 }))
  return (
    <Card className="flex flex-col p-6 sm:p-8">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-3 font-semibold text-ink">
          <Icon className="size-6 text-ink/80" strokeWidth={1.6} />
          <span className="h-5 w-px bg-line" />
          {label}
        </span>
        <span className={cn('inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-sm font-medium text-white', up ? 'bg-[#8b3dff]' : 'bg-red-600')}>
          {Math.abs(c)}%{up ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />}
        </span>
      </div>
      <div className="mt-8 flex items-baseline justify-between gap-3">
        <p className="flex items-baseline gap-2 text-muted">
          <span className="text-3xl font-medium">{n(before)}</span>
          <span className="text-sm">Last period</span>
        </p>
        <p className="flex items-baseline gap-2 text-[#8b3dff]">
          <span className="text-3xl font-medium">{n(now)}</span>
          <span className="text-sm">This period</span>
        </p>
      </div>
      <div className="mt-6 h-28">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={series} margin={{ top: 4, right: 4, bottom: 4, left: 4 }}>
            <defs>
              <Fade id={`f-${k}-b`} color={BLACK} />
              <Fade id={`f-${k}-n`} color={PURPLE} />
            </defs>
            <XAxis dataKey="date" hide />
            <YAxis hide domain={[0, 'dataMax']} />
            <Tooltip labelFormatter={(l) => dateLabel(String(l), true)} formatter={(v, name) => [v as number, name === 'now' ? 'This period' : 'Last period']} />
            <Line type="linear" dataKey="now" stroke={`url(#f-${k}-n)`} strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line type="linear" dataKey="before" stroke={`url(#f-${k}-b)`} strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}

/** Competitor's Google photo; the first letter of the name if there is none or it fails to load. */
function CompetitorPhoto({ name, photo }: { name: string; photo?: string }) {
  const [broken, setBroken] = useState(false)
  return photo && !broken ? (
    <img src={photo} alt={name} onError={() => setBroken(true)} className="mt-5 size-14 rounded-full object-cover ring-1 ring-line" referrerPolicy="no-referrer" />
  ) : (
    <span className="mt-5 flex size-14 items-center justify-center rounded-full bg-canvas text-xl font-semibold text-ink/60 ring-1 ring-line">{name.trim().charAt(0).toUpperCase()}</span>
  )
}

/** Banner art: an original drawing of a score ring, a bar chart and sparkles. */
function BannerArt() {
  return (
    <svg viewBox="0 0 220 110" className="h-full w-auto" aria-hidden>
      <circle cx="62" cy="48" r="30" fill="none" stroke="#fff" strokeWidth="11" />
      <path d="M62 18 a30 30 0 0 1 29 22" fill="none" stroke="#1d4ed8" strokeWidth="11" />
      <path d="M91 40 a30 30 0 0 1 -6 28" fill="none" stroke="#1c1530" strokeWidth="11" />
      <circle cx="62" cy="48" r="14" fill="#22c55e" stroke="#fff" strokeWidth="3" />
      <path d="M55 48 l5 5 l9 -10" fill="none" stroke="#fff" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="120" y="22" width="78" height="76" rx="8" fill="#fff" />
      <rect x="132" y="66" width="10" height="20" rx="2" fill="#93c5fd" />
      <rect x="148" y="54" width="10" height="32" rx="2" fill="#3b82f6" />
      <rect x="164" y="42" width="10" height="44" rx="2" fill="#1d4ed8" />
      <rect x="180" y="34" width="10" height="52" rx="2" fill="#1c1530" />
      <path d="M132 40 l14 -6 l14 4 l22 -12" fill="none" stroke="#22c55e" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="104" cy="22" r="3" fill="#1d4ed8" />
      <circle cx="110" cy="32" r="2" fill="#1c1530" />
      <circle cx="100" cy="36" r="2.5" fill="#1d4ed8" />
      <path d="M24 92 h180" stroke="#1c1530" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

function Select<T extends string | number>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: readonly (readonly [T, string])[]; label: string }) {
  return (
    <span className="relative">
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange((typeof value === 'number' ? Number(e.target.value) : e.target.value) as T)}
        className="h-11 appearance-none rounded-lg border border-line bg-white pl-4 pr-10 text-sm text-ink/70"
      >
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-ink/60" />
    </span>
  )
}

export default function Reports() {
  const { mode, activeBusinessId } = useStore()
  const [months, setMonths] = useState<number>(3)
  const [section, setSection] = useState<Section>('all')
  const [data, setData] = useState<ReportData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (mode !== 'live' || !activeBusinessId) return setLoading(false)
    let off = false
    setLoading(true)
    setError('')
    invokeFn<ReportData>('reports', { businessId: activeBusinessId, months })
      .then((d) => !off && setData(d))
      .catch((e) => !off && (setError(e instanceof Error ? e.message : 'Could not load the report'), setData(null)))
      .finally(() => !off && setLoading(false))
    return () => {
      off = true
    }
  }, [mode, activeBusinessId, months])

  if (mode !== 'live') {
    return (
      <div className="w-full">
        <PageHeader title="Reports" subtitle="Works once Supabase is connected" />
      </div>
    )
  }

  const ready = data?.connected && data.current && data.daily
  const audit = data?.audit
  const lifetime = data?.lifetime
  const lifeTotal = lifetime ? lifetime.calls + lifetime.website + lifetime.directions : 0
  const daysLeft = data?.daysSinceAudit != null ? Math.max(0, AUDIT_EVERY_DAYS - data.daysSinceAudit) : null
  const show = (s: Section) => section === 'all' || section === s
  const first = data?.daily?.[0]?.date
  const last = data?.daily?.[data.daily.length - 1]?.date
  const top = Math.max(1, ...(data?.daily ?? []).flatMap((d) => [d.search, d.maps]))
  const yMax = Math.ceil(top / 10) * 10
  const extra = data?.current && data.before && (data.current.directions > 0 || data.before.directions > 0)

  return (
    <div className="w-full">
      <h1 className="mb-6 text-2xl font-semibold text-ink">Reports</h1>

      {/* Next ranking audit */}
      <div className="relative mb-6 flex h-28 items-center overflow-hidden rounded-xl bg-[#2fd27a] px-6 sm:h-32 sm:px-8">
        <p className="relative z-10 text-xl font-semibold text-white sm:text-2xl">
          {!audit
            ? 'Run your first ranking audit!'
            : daysLeft === 0
              ? 'Your next ranking audit is due today!'
              : `${daysLeft} day${daysLeft === 1 ? '' : 's'} until your next ranking audit!`}
        </p>
        {(!audit || daysLeft === 0) && (
          <Link to="/audit" className="relative z-10 ml-4 inline-flex h-10 items-center rounded-lg bg-white px-4 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 print:hidden">
            Run audit
          </Link>
        )}
        <div className="absolute bottom-0 right-4 top-2 hidden sm:block">
          <BannerArt />
        </div>
      </div>

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xl font-semibold text-ink">Performance Reports</p>
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          <Select label="Show" value={section} onChange={setSection} options={SECTIONS} />
          <Select label="Period" value={months} onChange={setMonths} options={PERIODS} />
          <span className="mx-1 hidden h-8 w-px bg-line sm:block" />
          <button
            type="button"
            onClick={() => window.print()}
            disabled={!ready}
            className="inline-flex h-11 items-center gap-2 rounded-lg border border-[#8b3dff] bg-white px-4 text-sm font-medium text-[#8b3dff] hover:bg-brand-50 disabled:opacity-50"
          >
            <Plus className="size-4" /> Create Report
          </button>
          <Link to="/audit" title="Open ranking audit" aria-label="Open ranking audit" className="inline-flex size-11 items-center justify-center rounded-lg bg-[#1a7cf5] text-white hover:bg-[#1667d1]">
            <FileText className="size-5" />
          </Link>
        </div>
      </div>

      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="size-7 animate-spin text-brand-700" />
        </div>
      ) : error || data?.error ? (
        <Card className="p-8 text-center">
          <p className="font-medium text-ink">{data && !data.connected ? 'Google Business Profile is not connected' : 'Could not load the report'}</p>
          <p className="mt-1 text-sm text-muted">{error || data?.error}</p>
          {data && !data.connected && (
            <Link to="/settings/integrations" className="mt-3 inline-block text-sm font-medium text-brand-800 hover:underline">
              Connect Google in Integrations
            </Link>
          )}
        </Card>
      ) : data?.needsLocation ? (
        <Card className="p-8 text-center text-muted">
          Choose which Google business to use in{' '}
          <Link to="/settings/integrations" className="font-medium text-brand-800 hover:underline">
            Integrations
          </Link>
          .
        </Card>
      ) : ready && show('performance') ? (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            {/* Lead actions */}
            <Card className="grid gap-5 p-6 sm:grid-cols-[minmax(0,1fr)_minmax(0,2.6fr)]">
              <div className="flex flex-col justify-between gap-6">
                <p className="text-xl font-semibold leading-snug text-ink">Lead actions since you started on {shortDate(data.lifetimeFrom!)}:</p>
                <p className="text-5xl font-bold text-ink">{n(lifeTotal)}</p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-xl border border-line bg-canvas p-5 shadow-sm">
                  <Phone className="size-6 fill-sky-500 text-sky-500" strokeWidth={1.5} />
                  <p className="mt-3 text-ink/75">Lifetime calls</p>
                  <p className="mt-1 text-3xl font-bold text-ink">{n(lifetime!.calls)}</p>
                </div>
                <div className="rounded-xl border border-line bg-canvas p-5 shadow-sm">
                  <Navigation className="size-6 text-sky-500" strokeWidth={2} />
                  <p className="mt-3 text-ink/75">Lifetime direction requests</p>
                  <p className="mt-1 text-3xl font-bold text-ink">{n(lifetime!.directions)}</p>
                </div>
                <div className="flex items-start justify-between gap-3 rounded-xl border border-line bg-canvas p-5 shadow-sm sm:col-span-2">
                  <div>
                    <Globe className="size-6 text-[#8b3dff]" strokeWidth={2} />
                    <p className="mt-3 text-ink/75">Lifetime website clicks</p>
                  </div>
                  <p className="pt-8 text-3xl font-bold text-ink">{n(lifetime!.website)}</p>
                </div>
              </div>
            </Card>

            {/* Top competitor */}
            <Card className="p-6">
              <p className="text-xl font-semibold text-ink">Top Competitor</p>
              {audit?.competitor ? (
                <>
                  <CompetitorPhoto name={audit.competitor.name} photo={audit.competitor.photo} />
                  <p className="mt-5 text-lg font-semibold text-ink">{audit.competitor.name}</p>
                  {audit.competitor.address && <p className="mt-1 text-ink/70">{audit.competitor.address}</p>}
                  {audit.competitor.rating !== null && (
                    <>
                      <p className="mt-4 flex gap-1" aria-label={`${audit.competitor.rating} stars`}>
                        {[1, 2, 3, 4, 5].map((i) => (
                          <Star key={i} className={cn('size-5', i <= Math.round(audit.competitor!.rating!) ? 'fill-amber-400 text-amber-400' : 'text-ink/30')} />
                        ))}
                      </p>
                      <p className="mt-1 text-ink/70">{n(audit.competitor.reviews ?? 0)} Google Reviews</p>
                    </>
                  )}
                </>
              ) : (
                <p className="mt-3 text-muted">
                  Run a{' '}
                  <Link to="/audit" className="font-medium text-brand-800 hover:underline">
                    ranking audit
                  </Link>{' '}
                  to see who you compete with.
                </p>
              )}
            </Card>
          </div>

          {/* Views on Google */}
          <Card className="p-6 sm:p-8">
            <p className="font-semibold text-ink">Views on Google</p>
            <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_260px] lg:items-center">
              <div className="min-w-0">
                <div className="mb-1 flex gap-4 text-sm text-muted">
                  <span className="flex items-center gap-1.5">
                    <span className="size-3 rounded-full bg-[#e2d4fb]" /> Google Search
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="size-3 rounded-full border-[3px] border-ink/40" /> Google Maps
                  </span>
                </div>
                <div className="h-80">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={data.daily} margin={{ top: 8, right: 48, bottom: 0, left: -24 }}>
                      <defs>
                        <Fade id="f-search" color={PURPLE} />
                        <Fade id="f-maps" color={BLACK} />
                      </defs>
                      <CartesianGrid stroke="#e5e3ea" strokeDasharray="6 6" vertical={false} />
                      <XAxis
                        dataKey="date"
                        ticks={first && last ? [first, last] : undefined}
                        interval={0}
                        tickFormatter={(d) => dateLabel(String(d), true)}
                        tick={{ fontSize: 13, fill: '#625b78' }}
                        tickLine={false}
                        axisLine={false}
                        padding={{ left: 40, right: 40 }}
                      />
                      <YAxis domain={[0, yMax]} ticks={[0, yMax / 2, yMax]} tick={{ fontSize: 13, fill: '#625b78' }} tickLine={false} axisLine={false} allowDecimals={false} />
                      <Tooltip labelFormatter={(l) => dateLabel(String(l), true)} formatter={(v, name) => [v as number, name === 'search' ? 'Google Search' : 'Google Maps']} />
                      <Line type="linear" dataKey="maps" stroke="url(#f-maps)" strokeWidth={2.5} dot={false} isAnimationActive={false} />
                      <Line type="linear" dataKey="search" stroke="url(#f-search)" strokeWidth={2.5} dot={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
              <div className="grid gap-4">
                <div className="rounded-xl bg-sky-50 p-6">
                  <div className="flex items-center justify-between gap-3 border-b border-line pb-3">
                    <span className="text-[#8b3dff]">
                      Search
                      <br />
                      views
                    </span>
                    <span className="text-4xl font-bold text-[#5b3fd6]">{n(data.current!.search)}</span>
                  </div>
                  <div className="mt-3 flex items-center justify-between">
                    <Search className="size-8 text-sky-600" strokeWidth={2.5} />
                    <Change now={data.current!.search} before={data.before!.search} />
                  </div>
                </div>
                <div className="rounded-xl bg-canvas p-6">
                  <div className="flex items-center justify-between gap-3 border-b border-line pb-3">
                    <span className="text-ink">
                      Maps
                      <br />
                      views
                    </span>
                    <span className="text-4xl font-bold text-ink">{n(data.current!.maps)}</span>
                  </div>
                  <div className="mt-3 flex items-center justify-between">
                    <MapPin className="size-8 fill-emerald-500 text-white" strokeWidth={1.5} />
                    <Change now={data.current!.maps} before={data.before!.maps} />
                  </div>
                </div>
              </div>
            </div>
          </Card>

          <div className="grid gap-6 md:grid-cols-3">
            <MetricCard icon={Phone} label="Phone Calls" k="calls" data={data} />
            <MetricCard icon={MousePointerClick} label="Website clicks" k="website" data={data} />
            {extra && <MetricCard icon={Navigation} label="Direction requests" k="directions" data={data} />}
          </div>
          <p className="text-sm text-muted">
            Compared with {dateLabel(data.previous!.start, true)} – {dateLabel(data.previous!.end, true)}. Google shows the newest 2–3 days with a delay.
          </p>
        </div>
      ) : null}

      {show('actions') && (
        <div className="mt-8">
          <RecentAutomations title="Completed Actions" report />
        </div>
      )}

      {show('heatmaps') && activeBusinessId && (
        <div className="mt-8">
          <HeatmapAudits businessId={activeBusinessId} />
        </div>
      )}
    </div>
  )
}
