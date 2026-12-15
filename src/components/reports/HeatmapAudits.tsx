// src/components/reports/HeatmapAudits.tsx
// Reports → Heatmap audits: for each keyword, the first (baseline) audit's rank map next to the latest one,
// with average ranking, share of map points in the top 3, and the improvement. Read straight from business_audits.

import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { CalendarDays, Loader2 } from 'lucide-react'
import { Card } from '../ui/primitives'
import { db } from '../../lib/supabase'
import { cn } from '../../lib/utils'
import { RankGrid, RankMap } from '../audit/RankMap'
import type { KeywordRow, Report } from '../audit/AuditReport'

interface Saved {
  id: string
  created_at: string
  share_token: string | null
  report: Report
}
interface Side {
  at: string
  report: Report
  k: KeywordRow
  /** for clicking a dot: who ranks at that point */
  token: string | null
  index: number
}

/** Dec 9 2026 */
const fmtDate = (d: string) => {
  const t = new Date(d)
  return `${t.toLocaleDateString('en-US', { month: 'short' })} ${t.getDate()} ${t.getFullYear()}`
}
const avgOf = (k: KeywordRow) => Math.min(20, k.average)
const top3Pct = (k: KeywordRow) => {
  const n = k.points ?? k.grid.length
  return n ? Math.round((k.top3In / n) * 100) : 0
}
const mean = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, x) => a + x, 0) / xs.length) * 10) / 10 : null)
/** Lower rank is better, so a falling average is a positive improvement. */
const improvement = (from: number, to: number) => (from > 0 ? Math.round(((from - to) / from) * 1000) / 10 : 0)

function MapFor({ s, pins = true }: { s: Side; pins?: boolean }) {
  const r = s.report
  const hasLoc = r.business.lat != null && r.business.lng != null
  const lat = r.center?.lat ?? r.business.lat
  const lng = r.center?.lng ?? r.business.lng
  const moved = !!r.center && hasLoc && (Math.abs(r.center.lat - r.business.lat!) > 0.0005 || Math.abs(r.center.lng - r.business.lng!) > 0.0005)
  const size = s.k.size ?? 7
  if (lat == null || lng == null) return <div className="flex justify-center p-4"><RankGrid grid={s.k.grid} size={size} /></div>
  return (
    <RankMap
      lat={lat}
      lng={lng}
      size={size}
      stepKm={s.k.stepKm ?? 1}
      grid={s.k.grid}
      drill={pins && s.token ? { token: s.token, keywordIndex: s.index } : undefined}
      marker={pins && moved ? { lat: r.business.lat!, lng: r.business.lng! } : undefined}
      pins={pins}
      flush
      spread={0.72}
    />
  )
}

/** 20 → "20", 16.777 → "16.78" */
const avgText = (k: KeywordRow) => {
  const a = avgOf(k)
  return Number.isInteger(a) ? String(a) : a.toFixed(2)
}

function Stat({ label, value, divider }: { label: string; value: string; divider?: boolean }) {
  return (
    <div className={cn('text-right', divider && 'border-l border-line pl-4')}>
      <p className="text-sm text-ink/80">{label}</p>
      <p className="mt-1 font-semibold text-ink">{value}</p>
    </div>
  )
}

function Head({ left, children }: { left: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-line px-6 py-4">
      {left}
      <div className="flex gap-4">{children}</div>
    </div>
  )
}

function KeywordBlock({ keyword, base, last }: { keyword: string; base: Side; last: Side | null }) {
  const [open, setOpen] = useState(true)
  const change = last ? improvement(avgOf(base.k), avgOf(last.k)) : null
  return (
    <div>
      <div className="mb-5 flex items-center justify-between gap-3">
        <p className="text-ink">
          <span className="font-semibold">Keyword</span> <span className="ml-3 text-[#8b3dff]">{keyword}</span>
        </p>
        <button
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-label={open ? 'Hide' : 'Show'}
          className="flex size-8 items-center justify-center rounded-md border-2 border-[#8b3dff] text-[#8b3dff] hover:bg-brand-50 print:hidden"
        >
          <svg viewBox="0 0 10 6" className={cn('w-2.5 transition', !open && '-rotate-90')} aria-hidden>
            <path d="M0 0h10L5 6z" fill="currentColor" />
          </svg>
        </button>
      </div>
      {open && (
        <div className="grid gap-6 sm:px-3 lg:grid-cols-2">
          <div className="overflow-hidden rounded-xl border border-line bg-white">
            <Head
              left={
                <div>
                  <p className="text-sm text-ink/80">Baseline audit</p>
                  <p className="mt-1 flex items-center gap-1.5 font-semibold text-ink">
                    <CalendarDays className="size-4" /> {fmtDate(base.at)}
                  </p>
                </div>
              }
            >
              <Stat label="Average ranking" value={avgText(base.k)} />
              <Stat label="Top 3 placements" value={`${top3Pct(base.k)}%`} divider />
            </Head>
            <MapFor s={base} />
          </div>

          <div className="overflow-hidden rounded-xl border border-line bg-white">
            <Head
              left={
                <div>
                  <p className="text-sm text-ink/80">Improvement</p>
                  <p className={cn('mt-1 font-semibold', change == null ? 'text-ink' : change > 0 ? 'text-emerald-700' : change < 0 ? 'text-red-700' : 'text-ink')}>
                    {change == null ? '-%' : `${change > 0 ? '+' : ''}${change}%`}
                  </p>
                </div>
              }
            >
              <Stat label="Date" value={last ? fmtDate(last.at) : '-'} />
              <Stat label="Average ranking" value={last ? avgText(last.k) : '-'} divider />
              <Stat label="Top 3 placements" value={last ? `${top3Pct(last.k)}%` : '-%'} divider />
            </Head>
            {last ? (
              <MapFor s={last} />
            ) : (
              <div className="relative">
                <MapFor s={base} pins={false} />
                <div className="absolute inset-0 flex items-center justify-center bg-black/45 p-6 text-center">
                  <p className="text-xl font-semibold text-white">Your next heatmap audit will show up here</p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function HeatmapAudits({ businessId }: { businessId: string }) {
  const [audits, setAudits] = useState<Saved[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let off = false
    setAudits(null)
    setError('')
    db()
      .from('business_audits')
      .select('id, created_at, share_token, report')
      .eq('business_id', businessId)
      .order('created_at', { ascending: true })
      .limit(50)
      .then(({ data, error: e }) => {
        if (off) return
        if (e) return setError(e.message)
        setAudits(((data ?? []) as Saved[]).filter((a) => a.report?.keywords?.length))
      })
    return () => {
      off = true
    }
  }, [businessId])

  // Per keyword: the first audit that checked it, and the newest one after that
  const rows: { keyword: string; base: Side; last: Side | null }[] = []
  for (const a of audits ?? [])
    for (const [index, k] of a.report.keywords.entries()) {
      if (!k.grid?.length) continue
      const key = k.keyword.trim().toLowerCase()
      const found = rows.find((r) => r.keyword.toLowerCase() === key)
      const side = { at: a.created_at, report: a.report, k, token: a.share_token, index }
      if (!found) rows.push({ keyword: k.keyword, base: side, last: null })
      else found.last = side
    }
  const withLatest = rows.filter((r) => r.last)
  const baseAvg = mean(rows.map((r) => avgOf(r.base.k)))
  const latestAvg = mean(rows.map((r) => avgOf((r.last ?? r.base).k)))
  const totalChange = baseAvg != null && latestAvg != null && withLatest.length ? improvement(baseAvg, latestAvg) : 0

  return (
    <Card className="p-6 sm:p-8">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xl font-semibold text-ink">Heatmap Audits</p>
        {rows.length > 0 && (
          <p className="flex flex-wrap items-center gap-3 text-ink/70">
            <span className="font-semibold">Averages</span>
            <span className="rounded-lg bg-canvas px-4 py-1.5 text-ink/70">
              <b>Baseline:</b> {baseAvg?.toFixed(1)} <span className="mx-1 text-ink/40">|</span> <b>Latest:</b> {latestAvg?.toFixed(1)} <span className="mx-1 text-ink/40">|</span> <b>Change:</b>{' '}
              <span className={cn(totalChange > 0 && 'text-emerald-700', totalChange < 0 && 'text-red-700')}>
                {totalChange > 0 ? '+' : ''}
                {totalChange.toFixed(1)}%
              </span>
            </span>
          </p>
        )}
      </div>
      {error ? (
        <p className="text-sm text-red-700">{error}</p>
      ) : !audits ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-brand-700" />
        </div>
      ) : !rows.length ? (
        <div className="rounded-xl bg-canvas px-6 py-10 text-center text-muted ring-1 ring-line">
          No ranking audit yet.{' '}
          <Link to="/audit" className="font-medium text-brand-800 hover:underline">
            Run an audit
          </Link>{' '}
          to see your rank map for each keyword.
        </div>
      ) : (
        <div className="space-y-10">
          {rows.map((r) => (
            <KeywordBlock key={r.keyword} keyword={r.keyword} base={r.base} last={r.last} />
          ))}
          <p className="text-sm text-muted">Each dot is a Google Maps search from that spot. 20+ = not in the first 20 results. Click a dot to see who ranks there. Improvement compares the average ranking with the baseline audit.</p>
        </div>
      )}
    </Card>
  )
}
