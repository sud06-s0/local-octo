// src/pages/SettingsAudit.tsx
// Settings → Audit (agency): the light audit link on top, then every business it was run for, newest first. A business
// audited more than once is one row, with its earlier reports under it. Read from light_audits (SQL 20261228000005).
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Copy, ExternalLink, Loader2, RefreshCw, Search } from 'lucide-react'
import { Button, Card, Input } from '../components/ui/primitives'
import { useToast } from '../components/ui/Toast'
import { db } from '../lib/supabase'
import { cn } from '../lib/utils'

interface Row {
  id: string
  share_token: string
  place_id: string
  name: string
  keywords: string[]
  created_at: string
  address: string | null
  category: string | null
  score: number | null
  rank: number | null
}
const LINK = `${window.location.origin}/light-audit`
const report = (r: Row) => `${LINK}/${r.share_token}`
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const btn = 'inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-white px-4 text-[15px] font-medium text-ink hover:bg-canvas'

export default function SettingsAudit() {
  const toast = useToast()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [error, setError] = useState('')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState('')
  const load = useCallback(async () => {
    const { data, error: e } = await db()
      .from('light_audits')
      .select('id, share_token, place_id, name, keywords, created_at, address:report->business->>address, category:report->business->>category, score:report->score, rank:report->searchRank')
      .order('created_at', { ascending: false })
      .limit(1000)
    setError(e ? (/permission denied/i.test(e.message) ? 'Run the SQL 20261228000005_light_audit_list.sql in Supabase first.' : e.message) : '')
    setRows((data as unknown as Row[] | null) ?? [])
  }, [])
  useEffect(() => void load(), [load])

  // One entry per business: its newest audit, then the earlier ones
  const list = useMemo(() => {
    const by = new Map<string, Row[]>()
    for (const r of rows ?? []) by.set(r.place_id, [...(by.get(r.place_id) ?? []), r])
    const t = q.trim().toLowerCase()
    return [...by.values()].filter(([r]) => !t || `${r.name} ${r.address ?? ''}`.toLowerCase().includes(t))
  }, [rows, q])
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast('Link copied'), () => toast('Select the link and copy it', 'error'))

  return (
    <div className="space-y-5">
      <Card className="p-6">
        <p className="text-lg font-semibold text-ink">Light audit link</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Input readOnly className="min-w-56 flex-1" value={LINK} aria-label="Light audit link" onFocus={(e) => e.target.select()} />
          <Button variant="outline" icon={Copy} onClick={() => copy(LINK)}>
            Copy
          </Button>
          <a href={LINK} target="_blank" rel="noreferrer" className={btn}>
            <ExternalLink className="size-4" /> Open
          </a>
        </div>
      </Card>

      <Card className="p-0">
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-6 py-4">
          <p className="flex-1 text-lg font-semibold text-ink">Audited businesses{rows && !error ? ` (${list.length})` : ''}</p>
          {!!rows?.length && (
            <div className="relative max-sm:order-last max-sm:w-full">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
              <Input className="w-full pl-9 sm:w-72" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or address" aria-label="Search audits" />
            </div>
          )}
          <button type="button" onClick={() => void load()} aria-label="Refresh" className="rounded-lg p-2 text-ink hover:bg-canvas">
            <RefreshCw className="size-5" />
          </button>
        </div>
        {!rows ? (
          <div className="flex h-40 items-center justify-center">
            <Loader2 className="size-7 animate-spin text-brand-700" />
          </div>
        ) : error ? (
          <p className="px-6 py-8 text-[16px] font-medium text-red-700">{error}</p>
        ) : !list.length ? (
          <p className="px-6 py-8 text-[16px] text-ink">{rows.length ? 'No business found.' : 'No light audits yet.'}</p>
        ) : (
          <ul className="divide-y divide-line">
            {list.map(([r, ...old]) => (
              <li key={r.place_id} className="px-6 py-4">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                  <div className="min-w-0 basis-full lg:flex-1 lg:basis-0">
                    <p className="text-[17px] font-semibold text-ink">{r.name}</p>
                    <p className="text-[15px] text-ink/80">{[r.category, r.address].filter(Boolean).join(' · ')}</p>
                    <p className="mt-1 text-[15px] text-ink/80">{r.keywords.join(', ')}</p>
                    <p className="mt-1 text-sm text-muted">
                      {when(r.created_at)}
                      {old.length > 0 && (
                        <button type="button" aria-expanded={open === r.place_id} onClick={() => setOpen(open === r.place_id ? '' : r.place_id)} className="ml-3 font-medium text-brand-800 hover:underline">
                          {old.length} earlier audit{old.length === 1 ? '' : 's'}
                        </button>
                      )}
                    </p>
                  </div>
                  {r.score != null && <Figure label="Score" value={String(r.score)} tone={r.score >= 75 ? 'text-emerald-700' : r.score >= 50 ? 'text-amber-700' : 'text-red-600'} />}
                  {r.rank != null && <Figure label="Average rank" value={r.rank > 20 ? '20+' : String(r.rank)} tone={r.rank <= 3 ? 'text-emerald-700' : r.rank <= 10 ? 'text-amber-700' : 'text-red-600'} />}
                  <div className="flex gap-2">
                    <Button variant="outline" icon={Copy} onClick={() => copy(report(r))}>
                      Copy link
                    </Button>
                    <a href={report(r)} target="_blank" rel="noreferrer" className={btn}>
                      <ExternalLink className="size-4" /> Report
                    </a>
                  </div>
                </div>
                {open === r.place_id && (
                  <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
                    {old.map((x) => (
                      <li key={x.id} className="flex flex-wrap items-center gap-x-5 gap-y-1 px-4 py-2.5 text-[15px] text-ink">
                        <span className="min-w-0 flex-1">{when(x.created_at)}</span>
                        {x.score != null && <span>Score {x.score}</span>}
                        <a href={report(x)} target="_blank" rel="noreferrer" className="font-medium text-brand-800 hover:underline">
                          Report
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}

const Figure = ({ label, value, tone }: { label: string; value: string; tone: string }) => (
  <div className="w-24">
    <p className={cn('text-2xl font-semibold', tone)}>{value}</p>
    <p className="text-sm text-ink/80">{label}</p>
  </div>
)
