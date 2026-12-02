// src/pages/Competition.tsx
// Competition (agency only while in testing), built from the latest audit by the competition function:
// competitor map, what's needed to reach the top 3, momentum (reviews gained since the previous audit)
// and the competitor comparison table.

import { Fragment, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ChevronRight, Globe, Loader2, MapPin, RefreshCw, Star } from 'lucide-react'
import { Badge, Button, Card, PageHeader } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { invokeFn } from '../lib/supabase'
import { cn } from '../lib/utils'
import { CompetitorMap } from '../components/competition/CompetitorMap'

interface Row {
  placeId: string
  you: boolean
  avgRank: number
  dotsFound: number
  dotsTop3: number
  name: string
  photo?: string
  address: string
  lat: number | null
  lng: number | null
  rating: number | null
  reviews: number
  category: string
  hoursToday: string
  hours?: { day: string; hours: string }[]
  categories?: string[]
  keywordRanks?: { keyword: string; rank: number }[]
  website: string
  mapsUrl: string
  status: string
}
interface Data {
  noAudit?: boolean
  error?: string
  auditAt: string
  keywords: string[]
  rows: Row[]
  compare: {
    top3: string[]
    rating: { you: number | null; top3: number | null }
    reviews: { you: number | null; top3: number | null }
    rank: { you: number | null; top3: number | null }
  }
  momentum: { since: string; rows: { placeId: string; name: string; you: boolean; gained: number }[] } | null
}

const fmtDate = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
const rankLabel = (r: number) => (r > 20 ? '20+' : r.toFixed(1))

const todayShort = () => new Date().toLocaleDateString('en-US', { weekday: 'short', timeZone: 'Asia/Kolkata' })

function Details({ r }: { r: Row }) {
  const today = todayShort()
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_260px_260px]">
      <div>
        <div className="mb-3 flex items-center gap-2">
          <p className="font-medium text-ink">Keyword rankings</p>
          <span className="rounded-md bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-800">avg {rankLabel(r.avgRank)}</span>
        </div>
        {r.keywordRanks?.length ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {r.keywordRanks.map((k) => (
              <div key={k.keyword} className="flex items-center justify-between gap-3 rounded-lg bg-white px-3 py-2 ring-1 ring-line">
                <span className="truncate text-ink" title={k.keyword}>{k.keyword}</span>
                {k.rank > 20 ? (
                  <span className="shrink-0 rounded-md bg-red-50 px-1.5 py-0.5 text-xs font-medium text-red-700">20+</span>
                ) : (
                  <span className="shrink-0 font-medium text-ink">#{Math.round(k.rank)}</span>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-muted">Click Refresh details to load keyword rankings.</p>
        )}
      </div>
      <div>
        <p className="mb-3 font-medium text-ink">All categories</p>
        <div className="flex flex-wrap gap-2">
          {(r.categories?.length ? r.categories : r.category ? [r.category] : []).map((c, i) => (
            <span key={c} className={cn('rounded-lg px-2.5 py-1 ring-1', i === 0 ? 'bg-brand-50 text-brand-800 ring-brand-100' : 'bg-white text-ink ring-line')}>
              {c}
            </span>
          ))}
          {!r.categories?.length && !r.category && <span className="text-muted">—</span>}
        </div>
      </div>
      <div>
        <p className="mb-3 font-medium text-ink">Open hours</p>
        {r.hours?.length ? (
          <div className="space-y-0.5">
            {r.hours.map((h) => (
              <div key={h.day} className={cn('flex justify-between gap-3 rounded-md px-2 py-1', h.day === today && 'bg-white font-medium ring-1 ring-line')}>
                <span className="text-ink">{h.day}</span>
                <span className="text-right text-ink">{h.hours}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-muted">Not listed</p>
        )}
      </div>
      <p className="text-sm text-muted lg:col-span-3">
        {r.address} · Shows up in {r.dotsFound} map searches across the audit area, in the top 3 in {r.dotsTop3}.
      </p>
    </div>
  )
}

function Thumb({ src, name }: { src?: string; name: string }) {
  const [broken, setBroken] = useState(false)
  if (src && !broken) return <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="size-10 shrink-0 rounded-full object-cover ring-1 ring-line" />
  return <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-sm font-semibold text-brand-800 ring-1 ring-brand-100">{name.trim().charAt(0).toUpperCase() || '?'}</span>
}

function CompareCard({ title, you, top3, better, format }: { title: string; you: number | null; top3: number | null; better: 'higher' | 'lower'; format: (v: number) => string }) {
  if (you === null || top3 === null)
    return (
      <div className="rounded-xl bg-canvas p-4 ring-1 ring-line">
        <p className="font-medium text-ink">{title}</p>
        <p className="mt-2 text-sm text-muted">Not enough data</p>
      </div>
    )
  const gap = better === 'higher' ? top3 - you : you - top3
  const matched = gap <= 0
  const ratio = better === 'higher' ? (top3 > 0 ? you / top3 : 1) : you > 0 ? top3 / you : 1
  return (
    <div className="rounded-xl bg-canvas p-4 ring-1 ring-line">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium text-ink">{title}</p>
        <span className="rounded-md bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-800">Top 3 avg. {format(top3)}</span>
      </div>
      <div className="mt-3 flex items-center gap-2">
        <span className="text-2xl font-bold text-ink">{format(you)}</span>
        {matched ? <Badge tone="green">Matched</Badge> : <Badge tone="red">Behind by {format(Math.round(gap * 10) / 10)}</Badge>}
      </div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-gray-200">
        <div className={cn('h-full rounded-full', matched ? 'bg-brand-700' : 'bg-orange-500')} style={{ width: `${Math.max(4, Math.min(100, ratio * 100))}%` }} />
      </div>
    </div>
  )
}

export default function Competition() {
  const { mode, activeBusinessId } = useStore()
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const load = async (refresh = false) => {
    if (!activeBusinessId) return
    refresh ? setRefreshing(true) : setLoading(true)
    setError('')
    try {
      setData(await invokeFn<Data>('competition', { businessId: activeBusinessId, refresh }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load competitors')
      setData(null)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }

  useEffect(() => {
    if (mode !== 'live') return setLoading(false)
    void load()
  }, [mode, activeBusinessId]) // eslint-disable-line react-hooks/exhaustive-deps

  if (mode !== 'live') {
    return (
      <div className="w-full">
        <PageHeader title="Competition" subtitle="Works once Supabase is connected" />
      </div>
    )
  }

  const rows = data?.rows ?? []
  const competitors = rows.filter((r) => !r.you)
  const pins = rows
    .filter((r) => r.lat !== null && r.lng !== null)
    .map((r) => ({ lat: r.lat!, lng: r.lng!, name: r.name, you: r.you, label: r.you ? '★' : String(competitors.indexOf(r) + 1) }))
  const maxGain = Math.max(1, ...(data?.momentum?.rows ?? []).map((r) => r.gained))

  return (
    <div className="w-full">
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <PageHeader
          title="Competition"
          subtitle={data?.auditAt ? `From the ranking audit on ${fmtDate(data.auditAt)}${data.keywords?.length ? ` · ${data.keywords.join(', ')}` : ''}` : 'Who you compete with on Google Maps.'}
        />
        {data?.rows && (
          <Button variant="outline" size="sm" icon={refreshing ? Loader2 : RefreshCw} onClick={() => load(true)} disabled={refreshing} className="shrink-0">
            Refresh details
          </Button>
        )}
      </div>

      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="size-7 animate-spin text-brand-700" />
        </div>
      ) : error ? (
        <Card className="p-8 text-center">
          <p className="font-medium text-ink">Could not load competitors</p>
          <p className="mt-1 text-sm text-muted">{error}</p>
        </Card>
      ) : data?.noAudit ? (
        <Card className="p-10 text-center">
          <p className="font-medium text-ink">No ranking audit yet</p>
          <p className="mt-1 text-sm text-muted">Competitors are worked out from the audit's map search.</p>
          <Link to="/audit" className="mt-3 inline-block font-medium text-brand-800 hover:underline">
            Run an audit
          </Link>
        </Card>
      ) : data ? (
        <div className="space-y-6">
          <Card className="p-5">
            <p className="mb-4 text-lg font-semibold text-ink">Where your competitors are located</p>
            <CompetitorMap pins={pins} />
            <p className="mt-2 text-xs text-muted">Numbers are the order in the comparison below (1 = strongest). ★ is you. Hover a pin for the name.</p>
          </Card>

          <Card className="p-5">
            <p className="text-lg font-semibold text-ink">What's needed to rank in the top 3</p>
            <p className="mb-4 text-sm text-muted">
              {data.compare.top3.length ? `Compared with ${data.compare.top3.join(', ')} — the businesses ranking best for your keywords across the audit area.` : 'Not enough competitors found.'}
            </p>
            <div className="grid gap-4 md:grid-cols-3">
              <CompareCard title="Google rating" you={data.compare.rating.you} top3={data.compare.rating.top3} better="higher" format={(v) => v.toFixed(1)} />
              <CompareCard title="Reviews" you={data.compare.reviews.you} top3={data.compare.reviews.top3} better="higher" format={(v) => Math.round(v).toLocaleString('en-IN')} />
              <CompareCard title="Avg. keyword rank" you={data.compare.rank.you} top3={data.compare.rank.top3} better="lower" format={(v) => rankLabel(v)} />
            </div>
          </Card>

          <Card className="p-5">
            <p className="text-lg font-semibold text-ink">Momentum</p>
            <p className="mb-4 text-sm text-muted">Who's gaining reviews fastest — and how you compare.</p>
            {data.momentum?.rows.length ? (
              <>
                <p className="mb-3 text-sm text-muted">Reviews gained since the audit on {fmtDate(data.momentum.since)}</p>
                <div className="space-y-2">
                  {data.momentum.rows.map((r) => (
                    <div key={r.placeId} className="grid grid-cols-[minmax(0,220px)_1fr_48px] items-center gap-3 text-sm">
                      <span className={cn('truncate', r.you ? 'font-semibold text-brand-800' : 'text-ink')}>{r.you ? `${r.name} (you)` : r.name}</span>
                      <div className="h-2.5 overflow-hidden rounded-full bg-gray-100">
                        <div className={cn('h-full rounded-full', r.you ? 'bg-brand-700' : 'bg-gray-400')} style={{ width: `${Math.max(2, (Math.max(0, r.gained) / maxGain) * 100)}%` }} />
                      </div>
                      <span className="text-right font-medium text-ink">{r.gained > 0 ? `+${r.gained}` : r.gained}</span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="rounded-xl bg-canvas px-6 py-10 text-center text-sm text-muted ring-1 ring-line">This section appears after the next audit, comparing it with this one.</div>
            )}
          </Card>

          <Card className="p-5">
            <p className="text-lg font-semibold text-ink">Competitor comparison</p>
            <p className="mb-4 text-sm text-muted">Businesses competing for the same local keywords, by average rank over every map point and keyword (not found = 21).</p>
            <div className="overflow-x-auto rounded-xl ring-1 ring-line">
              <table className="w-full min-w-[860px] text-sm">
                <thead className="bg-canvas text-left text-xs font-medium text-muted">
                  <tr>
                    <th className="px-4 py-3">Avg. keyword rank</th>
                    <th className="px-4 py-3">Business</th>
                    <th className="px-4 py-3">Primary category</th>
                    <th className="px-4 py-3">Reviews</th>
                    <th className="px-4 py-3">Hours today</th>
                    <th className="px-4 py-3">Links</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <Fragment key={r.placeId}>
                      <tr className={cn('border-t border-line', r.you ? 'bg-amber-50/70' : open === r.placeId && 'bg-brand-50/40')}>
                        <td className="px-4 py-3">
                          <button onClick={() => setOpen(open === r.placeId ? null : r.placeId)} className="flex items-center gap-2 font-medium text-ink" aria-expanded={open === r.placeId}>
                            <ChevronRight className={cn('size-4 text-muted transition', open === r.placeId && 'rotate-90')} />
                            {rankLabel(r.avgRank)}
                          </button>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                          <Thumb src={r.photo} name={r.name} />
                          <div className="min-w-0">
                          <p className="max-w-[300px] truncate font-medium text-ink" title={r.name}>
                            {r.name}
                            {r.you && <span className="ml-1 text-brand-800">(you)</span>}
                          </p>
                          {r.rating !== null && (
                            <p className="flex items-center gap-1 text-muted">
                              <Star className="size-3.5 fill-amber-400 text-amber-400" /> {r.rating}
                            </p>
                          )}
                          </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-ink">{r.category || '—'}</td>
                        <td className="px-4 py-3 text-ink">{r.reviews.toLocaleString('en-IN')}</td>
                        <td className="px-4 py-3 text-ink">{r.status === 'CLOSED_PERMANENTLY' ? 'Closed permanently' : r.hoursToday || '—'}</td>
                        <td className="px-4 py-3">
                          <div className="flex gap-1.5">
                            {r.website ? (
                              <a href={r.website} target="_blank" rel="noreferrer" aria-label="Website" className="rounded-lg p-1.5 text-ink ring-1 ring-line hover:bg-canvas">
                                <Globe className="size-4" />
                              </a>
                            ) : (
                              <span className="rounded-lg p-1.5 text-gray-300 ring-1 ring-line" title="No website">
                                <Globe className="size-4" />
                              </span>
                            )}
                            {r.mapsUrl && (
                              <a href={r.mapsUrl} target="_blank" rel="noreferrer" aria-label="Google Maps" className="rounded-lg p-1.5 text-ink ring-1 ring-line hover:bg-canvas">
                                <MapPin className="size-4" />
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                      {open === r.placeId && (
                        <tr className={cn('border-t border-line', r.you ? 'bg-amber-50/70' : 'bg-brand-50/40')}>
                          <td colSpan={6} className="px-4 py-4">
                            <Details r={r} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  )
}
