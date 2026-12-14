// src/components/DashboardTasks.tsx
// Dashboard "Tasks": the 12 profile rules (optimize → tasks), grouped into sections (Reviews, Posting, On Google,
// Waiting on you). Tabs focus one section; each task is its own tile — done (green tick) or pending with what to do.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ArrowRight, CheckCircle2, CircleDashed, Clock, Loader2, RefreshCw } from 'lucide-react'
import { Card } from './ui/primitives'
import { useStore } from '../store/AppStore'
import { invokeFn, isLive } from '../lib/supabase'
import { cn } from '../lib/utils'

interface Task {
  key: string
  title: string
  done: boolean | null
  status: string
  todo: string
  link: string
}

const SECTIONS = [
  { id: 'reviews', label: 'Reviews', keys: ['review', 'frequency', 'rating', 'replies', 'keywords'] },
  { id: 'posting', label: 'Posting', keys: ['post', 'video', 'photo'] },
  { id: 'google', label: 'On Google', keys: ['images', 'gbpVideos', 'socials'] },
  { id: 'waiting', label: 'Waiting on you', keys: ['waiting'] },
] as const

function TaskTile({ t }: { t: Task }) {
  const done = t.done === true
  const unknown = t.done == null
  return (
    <div
      className={cn(
        'flex flex-col rounded-xl border p-4',
        done ? 'border-emerald-200 bg-emerald-50/60' : unknown ? 'border-line bg-white' : 'border-amber-300 bg-white',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-[15px] font-semibold leading-snug text-ink">{t.title}</p>
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold',
            done ? 'bg-emerald-600 text-white' : unknown ? 'bg-[#e9e9ef] text-ink/80' : 'bg-amber-100 text-amber-900',
          )}
        >
          {done ? <CheckCircle2 className="size-3.5" /> : unknown ? <CircleDashed className="size-3.5" /> : <Clock className="size-3.5" />}
          {done ? 'Done' : unknown ? 'Not checked' : 'Pending'}
        </span>
      </div>
      <p className={cn('mt-2 text-sm font-medium', done ? 'text-emerald-900' : 'text-ink/85')}>{t.status}</p>
      {!done && (
        <>
          <p className="mt-2 flex-1 text-sm leading-relaxed text-ink/75">{t.todo}</p>
          <Link
            to={t.link}
            className="mt-3 inline-flex w-fit items-center gap-1.5 rounded-lg bg-brand-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-800"
          >
            Do it <ArrowRight className="size-4" />
          </Link>
        </>
      )}
    </div>
  )
}

export function DashboardTasks() {
  const { activeBusinessId } = useStore()
  const [data, setData] = useState<{ tasks: Task[]; done: number; total: number } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<string>('all')
  const [hideDone, setHideDone] = useState(true)

  const load = () => {
    if (!isLive || !activeBusinessId) return
    setBusy(true)
    setError('')
    invokeFn<{ tasks: Task[]; done: number; total: number }>('optimize', { businessId: activeBusinessId, action: 'tasks' })
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load tasks'))
      .finally(() => setBusy(false))
  }
  useEffect(() => {
    setData(null)
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBusinessId])

  if (!isLive) return null
  const byKey = new Map((data?.tasks ?? []).map((t) => [t.key, t]))
  const sections = SECTIONS.map((s) => {
    const tasks = s.keys.map((k) => byKey.get(k)).filter(Boolean) as Task[]
    return { ...s, tasks, pending: tasks.filter((t) => t.done !== true).length }
  })
  const shown = sections.filter((s) => tab === 'all' || s.id === tab)

  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-ink">Tasks</h2>
          {data && (
            <p className="mt-0.5 text-sm text-ink/75">
              <span className="font-semibold text-emerald-700">{data.done} done</span> · <span className="font-semibold text-amber-800">{data.total - data.done} pending</span> of {data.total}
            </p>
          )}
        </div>
        <div className="flex items-center gap-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink/80">
            <input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} className="size-4 accent-brand-700" />
            Hide done
          </label>
          <button type="button" onClick={load} disabled={busy} className="rounded-lg border border-line p-2 text-ink/70 hover:bg-canvas hover:text-ink" aria-label="Check again">
            <RefreshCw className={cn('size-4', busy && 'animate-spin')} />
          </button>
        </div>
      </div>

      {data && (
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-[#e9e9ef]">
          <div className="h-full rounded-full bg-emerald-600 transition-all" style={{ width: `${(data.done / Math.max(1, data.total)) * 100}%` }} />
        </div>
      )}

      {/* Section tabs: focus on one area */}
      {data && (
        <div className="mt-4 flex flex-wrap gap-2" role="tablist">
          {[{ id: 'all', label: 'All', pending: sections.reduce((a, s) => a + s.pending, 0) }, ...sections].map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={tab === s.id}
              onClick={() => setTab(s.id)}
              className={cn(
                'inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-medium',
                tab === s.id ? 'border-brand-700 bg-brand-700 text-white' : 'border-line bg-white text-ink/80 hover:border-brand-300',
              )}
            >
              {s.label}
              <span className={cn('rounded-full px-1.5 text-xs font-semibold', tab === s.id ? 'bg-white/20 text-white' : s.pending ? 'bg-amber-100 text-amber-900' : 'bg-emerald-100 text-emerald-800')}>
                {s.pending ? s.pending : '✓'}
              </span>
            </button>
          ))}
        </div>
      )}

      {error ? (
        <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{error}</p>
      ) : !data ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-ink/75">
          <Loader2 className="size-4 animate-spin text-brand-700" /> Checking your profile…
        </p>
      ) : (
        <div className="mt-5 space-y-6">
          {shown.map((s) => {
            const tasks = hideDone ? s.tasks.filter((t) => t.done !== true) : s.tasks
            return (
              <section key={s.id} aria-label={s.label}>
                <div className="flex items-center justify-between gap-2 border-b border-line pb-2">
                  <h3 className="text-base font-semibold text-ink">{s.label}</h3>
                  <span className="text-sm text-ink/70">
                    {s.tasks.length - s.pending} of {s.tasks.length} done
                  </span>
                </div>
                {!tasks.length ? (
                  <p className="mt-3 flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800">
                    <CheckCircle2 className="size-4" /> All done here
                  </p>
                ) : (
                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                    {tasks.map((t) => (
                      <TaskTile key={t.key} t={t} />
                    ))}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}
    </Card>
  )
}
