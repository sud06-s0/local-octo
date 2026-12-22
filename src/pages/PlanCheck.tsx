// src/pages/PlanCheck.tsx
// Plan vs done, shown on the agency page Automation health (pages/AutomationHealth.tsx), under the jobs and businesses. For the business picked at the top: what Rules & Logic planned and what
// actually went out, item by item — Google & social posts, photo uploads, videos, review replies, review requests,
// weekly FAQ, blog — each Done / Waiting / Missed / Failed / Still to come. Above it, whether the scheduled jobs
// (cron-job.org → edge functions) are running; below it, all businesses at a glance. Read-only (health function).
import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, CircleSlash, Clock3, ExternalLink, Loader2, RefreshCw, XCircle } from 'lucide-react'
import { Button, Card } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { invokeFn, isLive } from '../lib/supabase'
import { cn } from '../lib/utils'

type Status = 'ok' | 'warn' | 'bad' | 'off'
type ItemStatus = 'done' | 'waiting' | 'missed' | 'failed' | 'planned'
interface Job {
  job: string
  label: string
  every: number
  status: Status
  note: string
  lastRun: string | null
}
interface Item {
  when: string
  status: ItemStatus
  title: string
  detail?: string
  link?: string
}
interface Section {
  key: string
  title: string
  on: boolean
  rule: string
  summary: string
  items: Item[]
}
interface Plan {
  checkedAt: string
  jobs: Job[]
  business: { id: string; name: string; google: boolean }
  sections: Section[]
}
interface Biz {
  id: string
  name: string
  status: Status
  checks: { key: string; label: string; status: Status; value: string; rule: string }[]
}

const JOB_STYLE: Record<Status, { icon: typeof CheckCircle2; text: string; chip: string; word: string }> = {
  ok: { icon: CheckCircle2, text: 'text-emerald-700', chip: 'bg-emerald-50 text-emerald-800 ring-emerald-200', word: 'OK' },
  warn: { icon: AlertTriangle, text: 'text-amber-700', chip: 'bg-amber-50 text-amber-800 ring-amber-200', word: 'Behind plan' },
  bad: { icon: XCircle, text: 'text-red-700', chip: 'bg-red-50 text-red-800 ring-red-200', word: 'Needs action' },
  off: { icon: CircleSlash, text: 'text-gray-500', chip: 'bg-gray-50 text-gray-600 ring-gray-200', word: 'Off' },
}
const ITEM_STYLE: Record<ItemStatus, { icon: typeof CheckCircle2; chip: string; word: string }> = {
  done: { icon: CheckCircle2, chip: 'bg-emerald-50 text-emerald-800 ring-emerald-200', word: 'Done' },
  waiting: { icon: Clock3, chip: 'bg-amber-50 text-amber-800 ring-amber-200', word: 'Waiting' },
  missed: { icon: XCircle, chip: 'bg-red-50 text-red-800 ring-red-200', word: 'Missed' },
  failed: { icon: XCircle, chip: 'bg-red-50 text-red-800 ring-red-200', word: 'Failed' },
  planned: { icon: Clock3, chip: 'bg-gray-50 text-gray-700 ring-gray-200', word: 'Still to come' },
}

function ago(iso: string | null) {
  if (!iso) return 'never'
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} days ago`
}
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })

/** How a section is doing overall: anything missed/failed = needs action, waiting = behind, else OK. */
const sectionStatus = (s: Section): Status => (!s.on ? 'off' : s.items.some((i) => i.status === 'missed' || i.status === 'failed') ? 'bad' : s.items.some((i) => i.status === 'waiting') ? 'warn' : 'ok')

export default function PlanCheck({ embedded = false }: { embedded?: boolean }) {
  const { activeBusinessId } = useStore()
  const [plan, setPlan] = useState<Plan | null>(null)
  const [all, setAll] = useState<Biz[] | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadingAll, setLoadingAll] = useState(false)

  const load = useCallback(async () => {
    if (!isLive || !activeBusinessId) return
    setLoading(true)
    setError('')
    try {
      setPlan(await invokeFn<Plan>('health', { action: 'plan', businessId: activeBusinessId }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check')
    } finally {
      setLoading(false)
    }
  }, [activeBusinessId])
  useEffect(() => {
    setPlan(null)
    void load()
  }, [load])

  const loadAll = async () => {
    setLoadingAll(true)
    try {
      setAll((await invokeFn<{ businesses: Biz[] }>('health', {})).businesses)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check')
    } finally {
      setLoadingAll(false)
    }
  }

  return (
    <div className="space-y-6">
      <Card className="p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="text-[22px] font-semibold text-ink">Planned vs done: {plan?.business.name ?? '…'}</h2>
            <p className="mt-1 text-[15px] text-muted">
              Item by item: what Rules &amp; Logic planned and what actually went out. Change the business at the top, or click one in the table above.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            {plan && <span className="text-sm text-muted">Checked {ago(plan.checkedAt)}</span>}
            <Button variant="outline" icon={loading ? Loader2 : RefreshCw} onClick={load} disabled={loading}>
              {loading ? 'Checking…' : 'Check again'}
            </Button>
          </div>
        </div>

        {/* Scheduled jobs, compact (the health page shows them in full) */}
        {plan && !embedded && (
          <div className="mt-5 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {plan.jobs.map((j) => {
              const S = JOB_STYLE[j.status]
              return (
                <div key={j.job} className={cn('flex items-start gap-2.5 rounded-lg px-3 py-2.5 ring-1 ring-inset', S.chip)} title={j.note}>
                  <S.icon className="mt-0.5 size-4 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-[14px] font-semibold">{j.label}</p>
                    <p className="truncate text-[13px] opacity-90">{j.status === 'ok' ? `Ran ${ago(j.lastRun)}` : j.note}</p>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Card>

      {error && <div className="rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</div>}
      {!plan && loading && (
        <Card className="flex items-center justify-center gap-3 p-14 text-[16px] text-muted">
          <Loader2 className="size-5 animate-spin" /> Checking the plan…
        </Card>
      )}

      {plan?.sections.map((s) => {
        const st = sectionStatus(s)
        const S = JOB_STYLE[st]
        return (
          <Card key={s.key} className="overflow-hidden p-0">
            <div className="flex flex-col gap-2 border-b border-line bg-canvas px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-[18px] font-semibold text-ink">{s.title}</h3>
                  <span className={cn('inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', S.chip)}>
                    <S.icon className="size-3.5" />
                    {st === 'off' ? 'Switched off' : S.word}
                  </span>
                </div>
                <p className="mt-0.5 text-[14px] text-muted">Rule: {s.rule}</p>
              </div>
              {s.on && <p className="text-[14px] font-medium text-ink sm:text-right">{s.summary}</p>}
            </div>
            {s.on &&
              (s.items.length ? (
                <ul className="divide-y divide-line">
                  {s.items.map((i, k) => {
                    const I = ITEM_STYLE[i.status]
                    return (
                      <li key={k} className="grid gap-x-4 gap-y-1 px-6 py-3 sm:grid-cols-[190px_130px_minmax(0,1fr)]">
                        <span className="text-[14px] font-medium text-ink">{when(i.when)}</span>
                        <span>
                          <span className={cn('inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', I.chip)}>
                            <I.icon className="size-3.5" />
                            {I.word}
                          </span>
                        </span>
                        <div className="min-w-0">
                          <p className="text-[15px] font-medium text-ink">
                            {i.title}
                            {i.link && (
                              <a href={i.link} target="_blank" rel="noreferrer" className="ml-2 inline-flex items-center gap-1 text-[13px] font-medium text-brand-700 hover:underline">
                                Open <ExternalLink className="size-3.5" />
                              </a>
                            )}
                          </p>
                          {i.detail && <p className="mt-0.5 text-[14px] leading-snug text-muted">{i.detail}</p>}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="px-6 py-5 text-[15px] text-muted">Nothing in this period.</p>
              ))}
          </Card>
        )
      })}

      {/* All businesses at a glance (the health page has its own table) */}
      {plan && !embedded && (
        <Card className="p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-[18px] font-semibold text-ink">All businesses at a glance</h3>
              <p className="text-[14px] text-muted">One line per business: which automations are behind or need action.</p>
            </div>
            <Button variant="outline" icon={loadingAll ? Loader2 : RefreshCw} onClick={loadAll} disabled={loadingAll}>
              {all ? 'Check again' : 'Show all businesses'}
            </Button>
          </div>
          {all && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[980px] text-left">
                <thead>
                  <tr className="border-b border-line text-[12px] font-semibold uppercase tracking-wide text-muted">
                    <th className="py-2 pr-3">Business</th>
                    {['Review requests', 'New contacts / day', 'Review replies', 'Posts', 'Photos', 'Videos', 'Weekly FAQ', 'Blog'].map((h) => (
                      <th key={h} className="px-2 py-2">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {all.map((b) => (
                    <tr key={b.id} className="align-top">
                      <td className="py-3 pr-3 text-[14px] font-semibold text-ink">{b.name}</td>
                      {['requests', 'newlimit', 'replies', 'posts', 'photos', 'videos', 'faq', 'blog'].map((key) => {
                        const c = b.checks.find((x) => x.key === key)
                        if (!c) return <td key={key} />
                        const S = JOB_STYLE[c.status]
                        return (
                          <td key={key} className="px-2 py-3" title={c.rule}>
                            <span className={cn('inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', S.chip)}>
                              <S.icon className="size-3.5" />
                              {S.word}
                            </span>
                            {c.status !== 'off' && <p className="mt-1 text-[12px] leading-snug text-ink">{c.value}</p>}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  )
}
