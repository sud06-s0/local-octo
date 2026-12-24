// src/pages/AutomationHealth.tsx
// Agency only (sidebar + route): "Automation health" — is every automation running as Rules & Logic says?
// Reads the health edge function: scheduled jobs (each cron-job.org run is recorded in cron_runs) and, per business,
// a check for each automation that is switched on (posts, replies, photos, videos, FAQ, blog, review requests).
// Below: planned vs done, item by item, for the business picked at the top (or clicked in the table) — PlanCheck.
// Read-only: nothing is changed from here.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, CircleSlash, Loader2, RefreshCw, XCircle } from 'lucide-react'
import { Button, Card, PageHeader, Segmented } from '../components/ui/primitives'
import { invokeFn, isLive } from '../lib/supabase'
import { useStore } from '../store/AppStore'
import PlanCheck from './PlanCheck'
import { cn } from '../lib/utils'

type Status = 'ok' | 'warn' | 'bad' | 'off'
interface Job {
  job: string
  label: string
  what: string
  every: number
  status: Status
  note: string
  lastRun: string | null
  runs24h: number
  failed24h: number
}
interface Check {
  key: string
  label: string
  status: Status
  value: string
  rule: string
}
interface Biz {
  id: string
  name: string
  status: Status
  checks: Check[]
}
interface Health {
  checkedAt: string
  jobs: Job[]
  businesses: Biz[]
}

const COLUMNS = [
  { key: 'requests', label: 'Review requests' },
  { key: 'newlimit', label: 'New contacts / day' },
  { key: 'widgets', label: 'Website widgets' },
  { key: 'replies', label: 'Review replies' },
  { key: 'posts', label: 'Posts' },
  { key: 'photos', label: 'Photos' },
  { key: 'videos', label: 'Videos' },
  { key: 'faq', label: 'Weekly FAQ' },
  { key: 'blog', label: 'Blog' },
]

const STYLE: Record<Status, { icon: typeof CheckCircle2; text: string; chip: string; word: string }> = {
  ok: { icon: CheckCircle2, text: 'text-emerald-700', chip: 'bg-emerald-50 text-emerald-800 ring-emerald-200', word: 'OK' },
  warn: { icon: AlertTriangle, text: 'text-amber-700', chip: 'bg-amber-50 text-amber-800 ring-amber-200', word: 'Behind plan' },
  bad: { icon: XCircle, text: 'text-red-700', chip: 'bg-red-50 text-red-800 ring-red-200', word: 'Needs action' },
  off: { icon: CircleSlash, text: 'text-gray-500', chip: 'bg-gray-50 text-gray-600 ring-gray-200', word: 'Off' },
}

const every = (min: number) => (min >= 1440 ? 'Once a day' : min >= 60 ? 'Every hour' : `Every ${min} min`)
function ago(iso: string | null) {
  if (!iso) return 'Never'
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'Just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} days ago`
}

export default function AutomationHealth() {
  const { switchBusiness } = useStore()
  const [data, setData] = useState<Health | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [show, setShow] = useState<'issues' | 'all'>('issues')

  const load = useCallback(async () => {
    if (!isLive) return setError('Connect Supabase to see automation health.')
    setLoading(true)
    setError('')
    try {
      setData(await invokeFn<Health>('health', {}))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const jobsOk = data?.jobs.filter((j) => j.status === 'ok').length ?? 0
  const active = data?.businesses.filter((b) => b.status !== 'off') ?? []
  const bizOk = active.filter((b) => b.status === 'ok').length
  const issues = (data?.jobs.filter((j) => j.status === 'bad' || j.status === 'warn').length ?? 0) + active.reduce((n, b) => n + b.checks.filter((c) => c.status === 'bad' || c.status === 'warn').length, 0)
  const rows = useMemo(() => (show === 'all' ? (data?.businesses ?? []) : active.filter((b) => b.status === 'bad' || b.status === 'warn')), [data, show, active])

  return (
    <div className="mx-auto max-w-[1280px]">
      <PageHeader
        title="Automation health"
        subtitle="Checks that every automation runs on time and does what Rules & Logic says. Nothing is changed here."
        actions={
          <>
            {data && <span className="text-sm text-muted">Checked {ago(data.checkedAt)}</span>}
            <Button variant="outline" icon={loading ? Loader2 : RefreshCw} onClick={load} disabled={loading}>
              {loading ? 'Checking…' : 'Check again'}
            </Button>
          </>
        }
      />

      {error && <div className="mb-6 rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</div>}
      {!data && loading && (
        <Card className="flex items-center justify-center gap-3 p-16 text-[16px] text-muted">
          <Loader2 className="size-5 animate-spin" /> Checking every automation…
        </Card>
      )}

      {data && (
        <div className="space-y-8">
          {/* Summary */}
          <div className="grid gap-4 sm:grid-cols-3">
            <Tile label="Scheduled jobs" value={`${jobsOk} of ${data.jobs.length}`} sub="running on time" status={jobsOk === data.jobs.length ? 'ok' : 'bad'} />
            <Tile label="Businesses" value={`${bizOk} of ${active.length}`} sub="on track with the rules" status={!active.length ? 'off' : bizOk === active.length ? 'ok' : active.some((b) => b.status === 'bad') ? 'bad' : 'warn'} />
            <Tile label="Needs attention" value={String(issues)} sub={issues === 1 ? 'item' : 'items'} status={issues ? 'bad' : 'ok'} />
          </div>

          {/* Scheduled jobs */}
          <section>
            <h2 className="mb-1 text-[20px] font-semibold text-ink">Scheduled jobs</h2>
            <p className="mb-3 text-[15px] text-muted">cron-job.org calls these around the clock. Each run is recorded here.</p>
            <Card className="divide-y divide-line overflow-hidden p-0">
              {data.jobs.map((j) => {
                const S = STYLE[j.status]
                return (
                  <div key={j.job} className="grid items-center gap-x-6 gap-y-1 px-5 py-4 sm:grid-cols-[minmax(0,1.4fr)_120px_130px_minmax(0,1.6fr)_150px]">
                    <div className="flex min-w-0 items-start gap-3">
                      <S.icon className={cn('mt-0.5 size-5 shrink-0', S.text)} />
                      <div className="min-w-0">
                        <p className="text-[16px] font-semibold text-ink">{j.label}</p>
                        <p className="text-sm text-muted">{j.what}</p>
                      </div>
                    </div>
                    <p className="text-[15px] text-ink sm:pl-0 pl-8">{every(j.every)}</p>
                    <p className="text-[15px] text-ink pl-8 sm:pl-0">
                      <span className="text-muted sm:hidden">Last run: </span>
                      {ago(j.lastRun)}
                    </p>
                    <p className={cn('text-[15px] font-medium pl-8 sm:pl-0', S.text)}>{j.note}</p>
                    <p className="text-sm text-muted pl-8 sm:pl-0 sm:text-right">
                      24 h: {j.runs24h.toLocaleString()} runs
                      {j.failed24h ? <span className="font-semibold text-red-700"> · {j.failed24h} failed</span> : ' · 0 failed'}
                    </p>
                  </div>
                )
              })}
            </Card>
          </section>

          {/* Businesses */}
          <section>
            <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2 className="mb-1 text-[20px] font-semibold text-ink">Businesses</h2>
                <p className="text-[15px] text-muted">Each automation that is switched on, compared with Rules &amp; Logic. Hover a cell for the rule.</p>
              </div>
              <Segmented
                value={show}
                onChange={setShow}
                options={[
                  { value: 'issues', label: `Needs attention (${active.filter((b) => b.status === 'bad' || b.status === 'warn').length})` },
                  { value: 'all', label: `All (${data.businesses.length})` },
                ]}
              />
            </div>
            <Card className="overflow-x-auto p-0">
              {rows.length ? (
                <table className="w-full min-w-[1080px] text-left">
                  <thead>
                    <tr className="border-b border-line bg-canvas text-[13px] font-semibold uppercase tracking-wide text-muted">
                      <th className="px-5 py-3">Business</th>
                      {COLUMNS.map((c) => (
                        <th key={c.key} className="px-3 py-3">
                          {c.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {rows.map((b) => (
                      <tr key={b.id} className="align-top">
                        <td className="px-5 py-4">
                          <div className="flex items-center gap-2">
                            <span className={cn('size-2.5 shrink-0 rounded-full', b.status === 'ok' ? 'bg-emerald-500' : b.status === 'warn' ? 'bg-amber-500' : b.status === 'bad' ? 'bg-red-500' : 'bg-gray-300')} />
                            <button
                              type="button"
                              onClick={() => {
                                switchBusiness(b.id)
                                document.getElementById('plan-vs-done')?.scrollIntoView({ behavior: 'smooth' })
                              }}
                              className="text-left text-[15px] font-semibold text-ink hover:text-brand-700 hover:underline"
                              title="See planned vs done for this business"
                            >
                              {b.name}
                            </button>
                          </div>
                        </td>
                        {COLUMNS.map((col) => {
                          const c = b.checks.find((x) => x.key === col.key)
                          if (!c) return <td key={col.key} />
                          const S = STYLE[c.status]
                          return (
                            <td key={col.key} className="px-3 py-4" title={c.rule}>
                              <span className={cn('inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', S.chip)}>
                                <S.icon className="size-3.5" />
                                {S.word}
                              </span>
                              {c.status !== 'off' && <p className="mt-1.5 text-[13px] leading-snug text-ink">{c.value}</p>}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="flex items-center justify-center gap-2 p-12 text-[16px] font-medium text-emerald-700">
                  <CheckCircle2 className="size-5" /> Every business is on track.
                </div>
              )}
            </Card>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted">
              {(['ok', 'warn', 'bad', 'off'] as Status[]).map((s) => {
                const S = STYLE[s]
                return (
                  <span key={s} className="inline-flex items-center gap-1.5">
                    <S.icon className={cn('size-4', S.text)} />
                    <b className="font-semibold text-ink">{S.word}</b>
                    {s === 'ok' ? '— running as the rules say' : s === 'warn' ? '— fewer done than planned so far' : s === 'bad' ? '— failing, stuck or not connected' : '— switched off for this business'}
                  </span>
                )
              })}
            </div>
          </section>

          {/* Planned vs done, item by item, for the selected business */}
          <section id="plan-vs-done" className="scroll-mt-24">
            <PlanCheck embedded />
          </section>
        </div>
      )}
    </div>
  )
}

function Tile({ label, value, sub, status }: { label: string; value: string; sub: string; status: Status }) {
  const S = STYLE[status]
  return (
    <Card className="flex items-center gap-4 p-5">
      <span className={cn('grid size-12 shrink-0 place-items-center rounded-xl ring-1 ring-inset', S.chip)}>
        <S.icon className="size-6" />
      </span>
      <div>
        <p className="text-sm font-medium text-muted">{label}</p>
        <p className="text-[26px] font-semibold leading-tight text-ink">{value}</p>
        <p className="text-sm text-muted">{sub}</p>
      </div>
    </Card>
  )
}
