// src/pages/Master.tsx
// Master dashboard (/master): every client with how far each part is. Only the owner's login (ops_owner) sees it.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { Loader2, RefreshCw, Search, SlidersHorizontal } from 'lucide-react'
import { Avatar, Button, Card, Input, PageHeader } from '../components/ui/primitives'
import { cn } from '../lib/utils'
import { errText, ops, type OverviewClient, type Section } from '../lib/ops'

type Cell = OverviewClient['sections'][number]
const late = (s: Cell) => s.due !== null && s.due < 0
/** Most urgent first: stuck, then late, then things to fix */
const urgency = (c: OverviewClient) => c.sections.reduce((n, s) => n + s.stuck * 100 + (late(s) ? 30 : 0) + s.flags, 0)

export function SectionState({ s }: { s: Cell }) {
  const full = s.total > 0 && s.done === s.total
  const note = s.stuck ? `${s.stuck} stuck` : late(s) ? `${-s.due!} day${s.due === -1 ? '' : 's'} late` : s.flags ? `${s.flags} to fix` : s.due !== null ? (s.due === 0 ? 'Due today' : `${s.due} day${s.due === 1 ? '' : 's'} left`) : ''
  return (
    <div className="w-[92px]">
      <p className={cn('text-[15px] font-semibold', full ? 'text-emerald-700' : 'text-ink')}>{s.total ? `${s.done} of ${s.total}` : '–'}</p>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-gray-200">
        <div className={cn('h-full rounded-full', full ? 'bg-emerald-600' : 'bg-brand-700')} style={{ width: `${s.total ? (s.done / s.total) * 100 : 0}%` }} />
      </div>
      <p className={cn('mt-1 h-5 text-sm font-medium', s.stuck || late(s) ? 'text-red-700' : s.flags ? 'text-amber-800' : 'text-muted')}>{note}</p>
    </div>
  )
}

export default function Master() {
  const [data, setData] = useState<{ sections: Section[]; clients: OverviewClient[] } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [find, setFind] = useState('')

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
    return (data?.clients ?? []).filter((c) => !q || c.name.toLowerCase().includes(q)).sort((a, b) => urgency(b) - urgency(a) || a.name.localeCompare(b.name))
  }, [data, find])

  return (
    <div className="mx-auto max-w-[1440px]">
      <PageHeader
        title="Master dashboard"
        subtitle="All clients, most urgent first. Only you can see this."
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
          <div className="relative mb-4 max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-3 size-4 text-muted" />
            <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search clients" aria-label="Search clients" className="pl-9" />
          </div>
          <Card className="overflow-x-auto p-0">
            <table className="w-full text-left">
              <thead className="border-b border-line bg-canvas">
                <tr className="text-sm font-semibold text-ink">
                  <th className="sticky left-0 z-10 min-w-[170px] bg-canvas px-4 py-3 sm:min-w-[216px]">Client</th>
                  {data.sections.map((s) => (
                    <th key={s.key} className="px-2.5 py-3 align-bottom">
                      {s.title}
                      {s.days ? <span className="block font-normal text-muted">in {s.days} day{s.days === 1 ? '' : 's'}</span> : null}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((c) => (
                  <tr key={c.id} className="group">
                    <td className="sticky left-0 z-10 bg-white px-4 py-3 group-hover:bg-canvas">
                      <Link to={`/master/${c.id}`} className="flex items-center gap-3 text-[16px] font-semibold text-ink hover:text-brand-800">
                        <span className="hidden sm:block">{c.logo ? <img src={c.logo} alt="" className="size-10 rounded-lg border border-line bg-white object-contain" /> : <Avatar name={c.name} />}</span>
                        {c.name}
                      </Link>
                    </td>
                    {c.sections.map((s) => (
                      <td key={s.key} className="px-2.5 py-3 group-hover:bg-canvas">
                        <Link to={`/master/${c.id}?part=${s.key}`} className="block rounded-md" aria-label={`${c.name}: ${data.sections.find((x) => x.key === s.key)?.title}`}>
                          <SectionState s={s} />
                        </Link>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {!rows.length && <p className="px-4 py-10 text-center text-[15px] text-muted">{find ? 'No client with this name' : 'No clients yet'}</p>}
          </Card>
        </>
      )}
    </div>
  )
}
