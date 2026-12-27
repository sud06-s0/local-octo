// src/pages/Master.tsx
// Master dashboard (/master): every client with how far each part is. Only the owner's login (ops_owner) sees it.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { Loader2, RefreshCw, Search, SlidersHorizontal } from 'lucide-react'
import { Button, Card, Input, PageHeader } from '../components/ui/primitives'
import { cn } from '../lib/utils'
import { CHIP, isLate, summary } from '../components/master/parts'
import { errText, ops, type OverviewClient, type Section } from '../lib/ops'

type Filter = 'all' | 'stuck' | 'late' | 'fix'
const has: Record<Filter, (c: OverviewClient) => boolean> = {
  all: () => true,
  stuck: (c) => c.sections.some((s) => s.stuck > 0),
  late: (c) => c.sections.some(isLate),
  fix: (c) => c.sections.some((s) => s.flags > 0),
}
/** Most urgent first: stuck, then late, then things to fix */
const urgency = (c: OverviewClient) => c.sections.reduce((n, s) => n + s.stuck * 100 + (isLate(s) ? 30 : 0) + s.flags, 0)

export default function Master() {
  const [data, setData] = useState<{ sections: Section[]; clients: OverviewClient[] } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [find, setFind] = useState('')
  const [filter, setFilter] = useState<Filter>('all')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setData(await ops('overview'))
    } catch (e) {
      setError(errText(e))
    }
    setLoading(false)
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const rows = useMemo(() => {
    const q = find.trim().toLowerCase()
    return (data?.clients ?? []).filter((c) => has[filter](c) && (!q || c.name.toLowerCase().includes(q))).sort((a, b) => urgency(b) - urgency(a) || a.name.localeCompare(b.name))
  }, [data, find, filter])

  return (
    <div className="mx-auto max-w-[1440px]">
      <PageHeader
        title="Master dashboard"
        actions={
          <>
            <Button variant="outline" icon={RefreshCw} onClick={load} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</Button>
            <Link to="/master/settings" className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-white px-4 text-sm font-medium text-ink hover:bg-canvas">
              <SlidersHorizontal className="size-4" /> Master settings
            </Link>
          </>
        }
      />
      {error && <div className="mb-6 rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</div>}
      {!data && loading && (
        <Card className="flex items-center justify-center gap-3 p-16 text-[16px] text-muted">
          <Loader2 className="size-5 animate-spin" /> Checking every client…
        </Card>
      )}
      {data && (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {([['all', 'All clients', ''], ['stuck', 'Stuck', 'text-red-700'], ['late', 'Late', 'text-red-700'], ['fix', 'Something to fix', 'text-amber-800']] as [Filter, string, string][]).map(([k, label, tone]) => {
              const n = data.clients.filter(has[k]).length
              return (
                <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)} className={cn('rounded-xl border bg-white px-5 py-4 text-left transition', filter === k ? 'border-brand-700 ring-1 ring-brand-700' : 'border-line hover:border-brand-300')}>
                  <span className={cn('block text-[28px] font-semibold leading-tight', n ? tone || 'text-ink' : 'text-ink')}>{n}</span>
                  <span className="text-[15px] text-ink">{label}</span>
                </button>
              )
            })}
          </div>
          <div className="relative mb-3 max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-3 size-4 text-muted" />
            <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search clients" aria-label="Search clients" className="pl-9" />
          </div>
          <Card className="overflow-x-auto p-0">
            <table className="w-full text-left">
              <thead className="border-b border-line">
                <tr className="text-[15px] text-muted">
                  <th className="sticky left-0 z-10 min-w-[160px] bg-white px-4 py-3 font-medium sm:min-w-[230px] sm:px-5">Client</th>
                  {data.sections.map((s) => <th key={s.key} className="px-2 py-3 font-medium"><span className="block px-2">{s.title}</span></th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((c) => (
                  <tr key={c.id} className="group">
                    <td className="sticky left-0 z-10 bg-white px-4 py-3.5 group-hover:bg-canvas sm:px-5">
                      <Link to={`/master/${c.id}`} className="block text-[16px] font-semibold leading-snug text-ink hover:text-brand-800">{c.name}</Link>
                    </td>
                    {c.sections.map((s) => {
                      const x = summary(s)
                      return (
                        <td key={s.key} className="px-2 py-3.5 group-hover:bg-canvas">
                          <Link to={`/master/${c.id}?part=${s.key}`} title={`${s.done} of ${s.total} done`} className={cn('inline-block whitespace-nowrap rounded-md px-2 py-1 text-[15px] font-medium hover:underline', CHIP[x.tone])}>{x.text}</Link>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            {!rows.length && <p className="px-4 py-10 text-center text-[15px] text-muted">{find ? 'No client with this name' : filter === 'all' ? 'No clients yet' : 'No clients here'}</p>}
          </Card>
        </>
      )}
    </div>
  )
}
