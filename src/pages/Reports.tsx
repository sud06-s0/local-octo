// src/pages/Reports.tsx
// Performance report from Google Business Profile (agency only while in testing):
// lifetime lead actions, top competitor, views on Google (Search vs Maps), and calls / website clicks /
// direction requests compared with the period before. Data comes from the reports Edge Function.

import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ArrowDown, ArrowUp, ClipboardCheck, Download, Globe, IndianRupee, Loader2, MapPin, Navigation, Phone, Search, Star } from 'lucide-react'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Button, Card, PageHeader } from '../components/ui/primitives'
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
  competitor: { name: string; address: string; rating: number | null; reviews: number | null } | null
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

const VALUE_PER_ACTION = 50 // ₹ per call / website click / direction request (estimate)
const PERIODS = [
  [1, 'Last 30 days'],
  [3, 'Last 3 months'],
  [6, 'Last 6 months'],
  [12, 'Last 12 months'],
] as const
const PURPLE = '#8235ec'
const GREY = '#9a95a8'

const n = (v: number) => v.toLocaleString('en-IN')
const rupees = (v: number) => `₹${v.toLocaleString('en-IN')}`
const dateLabel = (s: string, long = false) =>
  new Date(`${s}T00:00:00`).toLocaleDateString('en-IN', long ? { day: 'numeric', month: 'long', year: 'numeric' } : { day: 'numeric', month: 'short' })
const change = (now: number, before: number) => (before > 0 ? Math.round(((now - before) / before) * 100) : now > 0 ? 100 : 0)

function Change({ now, before, className }: { now: number; before: number; className?: string }) {
  const c = change(now, before)
  const up = c >= 0
  return (
    <span
      className={cn(
        'inline-flex items-center gap-0.5 rounded-md px-2 py-1 text-sm font-medium',
        up ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' : 'bg-red-50 text-red-700 ring-1 ring-red-200',
        className,
      )}
    >
      {up ? '+' : ''}
      {c}%{up ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />}
    </span>
  )
}

function MetricCard({ icon: Icon, label, k, data }: { icon: typeof Phone; label: string; k: 'calls' | 'website' | 'directions'; data: ReportData }) {
  const now = data.current![k]
  const before = data.before![k]
  const series = data.daily!.map((d) => ({ date: d.date, now: d[k], before: d.prev?.[k] ?? null }))
  return (
    <Card className="p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-medium text-ink">
          <Icon className="size-4 text-brand-700" /> {label}
        </span>
        <Change now={now} before={before} />
      </div>
      <div className="flex items-end justify-between gap-3">
        <div>
          <p className="text-2xl font-semibold text-muted">{n(before)}</p>
          <p className="text-xs text-muted">Last period</p>
        </div>
        <div className="text-right">
          <p className="text-2xl font-semibold text-brand-700">{n(now)}</p>
          <p className="text-xs text-brand-700">This period</p>
        </div>
      </div>
      <div className="mt-3 h-24">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={series} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
            <Line type="monotone" dataKey="before" stroke={GREY} strokeWidth={1.5} dot={false} isAnimationActive={false} />
            <Line type="monotone" dataKey="now" stroke={PURPLE} strokeWidth={2} dot={false} isAnimationActive={false} />
            <Tooltip labelFormatter={(l) => dateLabel(String(l))} formatter={(v, name) => [v as number, name === 'now' ? 'This period' : 'Last period']} />
            <XAxis dataKey="date" hide />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}

export default function Reports() {
  const { mode, activeBusinessId } = useStore()
  const [months, setMonths] = useState<number>(3)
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
  const lifeTotal = data?.lifetime ? data.lifetime.calls + data.lifetime.website + data.lifetime.directions : 0
  const audit = data?.audit

  return (
    <div className="w-full">
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <PageHeader title="Reports" subtitle="How the business is doing on Google Search and Maps." />
        <div className="flex shrink-0 gap-2 print:hidden">
          <select value={months} onChange={(e) => setMonths(Number(e.target.value))} className="h-10 rounded-lg border border-line bg-white px-3 text-sm text-ink">
            {PERIODS.map(([m, label]) => (
              <option key={m} value={m}>
                {label}
              </option>
            ))}
          </select>
          <Button variant="outline" icon={Download} onClick={() => window.print()} disabled={!ready}>
            PDF
          </Button>
        </div>
      </div>

      {/* Latest audit */}
      <Card className="mb-6 flex flex-col gap-3 bg-brand-700 p-5 text-white sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <ClipboardCheck className="size-7 shrink-0" />
          {audit ? (
            <p className="text-lg font-semibold">
              Last ranking audit {data?.daysSinceAudit === 0 ? 'today' : `${data?.daysSinceAudit} day${data?.daysSinceAudit === 1 ? '' : 's'} ago`}
              {audit.score !== null && <span className="font-normal text-white/85"> · Optimization score {audit.score}</span>}
            </p>
          ) : (
            <p className="text-lg font-semibold">No ranking audit yet</p>
          )}
        </div>
        <Link to="/audit" className="inline-flex h-10 items-center justify-center rounded-lg bg-white px-4 text-sm font-medium text-brand-800 hover:bg-brand-50 print:hidden">
          {audit ? 'Open audit' : 'Run an audit'}
        </Link>
      </Card>

      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="size-7 animate-spin text-brand-700" />
        </div>
      ) : error || data?.error ? (
        <Card className="p-8 text-center">
          <p className="font-medium text-ink">{data && !data.connected ? 'Google Business Profile is not connected' : 'Could not load the report'}</p>
          <p className="mt-1 text-sm text-muted">{error || data?.error}</p>
          {data && !data.connected && (
            <Link to="/integrations" className="mt-3 inline-block text-sm font-medium text-brand-800 hover:underline">
              Connect Google in Integrations
            </Link>
          )}
        </Card>
      ) : data?.needsLocation ? (
        <Card className="p-8 text-center text-muted">
          Choose which Google business to use in{' '}
          <Link to="/integrations" className="font-medium text-brand-800 hover:underline">
            Integrations
          </Link>
          .
        </Card>
      ) : ready ? (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Card className="grid gap-4 p-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <div className="flex flex-col justify-between gap-4">
                <p className="text-lg font-semibold text-ink">Lead actions since {dateLabel(data.lifetimeFrom!, true)}</p>
                <p className="text-5xl font-bold text-ink">{n(lifeTotal)}</p>
                <span className="inline-flex w-fit items-center gap-1.5 rounded-lg bg-emerald-50 px-3 py-1.5 text-sm font-medium text-emerald-700">
                  <IndianRupee className="size-4" /> Est. value {rupees(lifeTotal * VALUE_PER_ACTION)}
                </span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {(
                  [
                    [Phone, 'Calls', data.lifetime!.calls],
                    [Navigation, 'Direction requests', data.lifetime!.directions],
                    [Globe, 'Website clicks', data.lifetime!.website],
                  ] as const
                ).map(([Icon, label, v], i) => (
                  <div key={label} className={cn('rounded-xl bg-canvas p-4 ring-1 ring-line', i === 2 && 'sm:col-span-2')}>
                    <Icon className="mb-2 size-5 text-brand-700" />
                    <p className="text-sm text-muted">{label}</p>
                    <p className="text-3xl font-bold text-ink">{n(v)}</p>
                  </div>
                ))}
              </div>
            </Card>

            <Card className="p-5">
              <p className="mb-3 text-lg font-semibold text-ink">Top competitor</p>
              {audit?.competitor ? (
                <>
                  <p className="font-semibold text-ink">{audit.competitor.name}</p>
                  {audit.competitor.address && (
                    <p className="mt-1 flex gap-1.5 text-sm text-muted">
                      <MapPin className="mt-0.5 size-4 shrink-0" /> {audit.competitor.address}
                    </p>
                  )}
                  {audit.competitor.rating !== null && (
                    <p className="mt-2 flex items-center gap-1.5 text-sm text-ink">
                      <Star className="size-4 fill-amber-400 text-amber-400" /> {audit.competitor.rating} · {n(audit.competitor.reviews ?? 0)} Google reviews
                    </p>
                  )}
                  {audit.market?.people ? (
                    <p className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
                      About {n(audit.market.people)} people search for this type of business nearby each month
                      {audit.market.monthly ? <>, worth an estimated {rupees(audit.market.monthly)} a month</> : null}.
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="text-sm text-muted">
                  Run a{' '}
                  <Link to="/audit" className="font-medium text-brand-800 hover:underline">
                    ranking audit
                  </Link>{' '}
                  to see who you compete with.
                </p>
              )}
            </Card>
          </div>

          <Card className="p-5">
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-lg font-semibold text-ink">Views on Google</p>
              <p className="text-sm text-muted">
                {dateLabel(data.period!.start, true)} – {dateLabel(data.period!.end, true)}
              </p>
            </div>
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_260px]">
              <div className="h-72 min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data.daily} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
                    <CartesianGrid stroke="#f1edf9" vertical={false} />
                    <XAxis dataKey="date" tickFormatter={(d) => dateLabel(String(d))} tick={{ fontSize: 12, fill: '#625b78' }} tickLine={false} axisLine={false} minTickGap={40} />
                    <YAxis tick={{ fontSize: 12, fill: '#625b78' }} tickLine={false} axisLine={false} allowDecimals={false} />
                    <Tooltip labelFormatter={(l) => dateLabel(String(l), true)} formatter={(v, name) => [v as number, name === 'search' ? 'Google Search' : 'Google Maps']} />
                    <Line type="monotone" dataKey="search" stroke={PURPLE} strokeWidth={2} dot={false} isAnimationActive={false} />
                    <Line type="monotone" dataKey="maps" stroke="#1c1530" strokeWidth={2} dot={false} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
                <div className="mt-2 flex gap-4 text-xs text-muted">
                  <span className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-full" style={{ background: PURPLE }} /> Google Search
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-full bg-ink" /> Google Maps
                  </span>
                </div>
              </div>
              <div className="grid gap-3">
                {(
                  [
                    [Search, 'Search views', 'search', 'bg-brand-50'],
                    [MapPin, 'Maps views', 'maps', 'bg-canvas'],
                  ] as const
                ).map(([Icon, label, k, bg]) => (
                  <div key={k} className={cn('rounded-xl p-4 ring-1 ring-line', bg)}>
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium text-ink">{label}</span>
                      <span className="text-3xl font-bold text-ink">{n(data.current![k])}</span>
                    </div>
                    <div className="mt-3 flex items-center justify-between border-t border-line pt-3">
                      <Icon className="size-5 text-brand-700" />
                      <Change now={data.current![k]} before={data.before![k]} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </Card>

          <div className="grid gap-6 md:grid-cols-3">
            <MetricCard icon={Phone} label="Phone calls" k="calls" data={data} />
            <MetricCard icon={Globe} label="Website clicks" k="website" data={data} />
            <MetricCard icon={Navigation} label="Direction requests" k="directions" data={data} />
          </div>
          <p className="text-xs text-muted">
            Compared with {dateLabel(data.previous!.start, true)} – {dateLabel(data.previous!.end, true)}. Google shows the newest 2–3 days with a delay. Est. value counts ₹{VALUE_PER_ACTION} per call,
            website click or direction request.
          </p>
        </div>
      ) : null}

      {mode === 'live' && activeBusinessId && (
        <div className="mt-6">
          <HeatmapAudits businessId={activeBusinessId} />
        </div>
      )}
    </div>
  )
}
