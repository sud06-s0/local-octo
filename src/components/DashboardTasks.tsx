// src/components/DashboardTasks.tsx
// Dashboard "Tasks": the 12 profile rules (optimize → tasks) — green tick when done, "Pending" with what to do and a link.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { CheckCircle2, CircleDashed, Clock, Loader2, RefreshCw } from 'lucide-react'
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

export function DashboardTasks() {
  const { activeBusinessId } = useStore()
  const [data, setData] = useState<{ tasks: Task[]; done: number; total: number } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [show, setShow] = useState<'pending' | 'all'>('pending')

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
  const pending = data?.tasks.filter((t) => t.done !== true) ?? []
  const list = show === 'pending' ? pending : (data?.tasks ?? [])

  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-medium">Tasks</h2>
          {data && (
            <p className="text-sm text-muted">
              {data.done} of {data.total} done · {pending.length} pending
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-line p-0.5 text-sm">
            {(['pending', 'all'] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setShow(v)}
                className={cn('rounded-md px-3 py-1', show === v ? 'bg-brand-50 font-medium text-brand-800' : 'text-muted hover:text-ink')}
              >
                {v === 'pending' ? 'Pending' : 'All'}
              </button>
            ))}
          </div>
          <button type="button" onClick={load} disabled={busy} className="rounded-lg p-2 text-muted hover:bg-canvas hover:text-ink" aria-label="Check again">
            <RefreshCw className={cn('size-4', busy && 'animate-spin')} />
          </button>
        </div>
      </div>

      {data && (
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-canvas">
          <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${(data.done / Math.max(1, data.total)) * 100}%` }} />
        </div>
      )}

      {error ? (
        <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{error}</p>
      ) : !data ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-muted">
          <Loader2 className="size-4 animate-spin text-brand-700" /> Checking your profile…
        </p>
      ) : !list.length ? (
        <p className="mt-4 flex items-center gap-2 text-sm font-medium text-emerald-700">
          <CheckCircle2 className="size-5" /> Everything is done — great work!
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-line">
          {list.map((t) => (
            <li key={t.key} className="flex items-start gap-3 py-3">
              {t.done === true ? (
                <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-600" />
              ) : t.done === false ? (
                <Clock className="mt-0.5 size-5 shrink-0 text-amber-500" />
              ) : (
                <CircleDashed className="mt-0.5 size-5 shrink-0 text-muted" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium text-ink">{t.title}</p>
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 text-[11px] font-semibold',
                      t.done === true ? 'bg-emerald-50 text-emerald-700' : t.done === false ? 'bg-amber-50 text-amber-700' : 'bg-canvas text-muted',
                    )}
                  >
                    {t.done === true ? 'Done' : t.done === false ? 'Pending' : 'Not checked'}
                  </span>
                </div>
                <p className="mt-0.5 text-sm text-muted">{t.status}</p>
                {t.done !== true && (
                  <p className="mt-1 text-sm text-ink/80">
                    {t.todo}{' '}
                    <Link to={t.link} className="font-medium text-brand-700 hover:underline">
                      Do it →
                    </Link>
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
