// src/pages/Master.tsx
// Master dashboard (/master): every client with how far each part is. Only the owner's login (ops_owner) sees it.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { ChevronRight, Loader2, RefreshCw, Search, SlidersHorizontal, Sparkles } from 'lucide-react'
import { Avatar, Button, Card, Input, PageHeader } from '../components/ui/primitives'
import { cn } from '../lib/utils'
import { CHIP, isLate, summary } from '../components/master/parts'
import { errText, ops, type OverviewClient, type Section } from '../lib/ops'
import { type AiOverview, clientLevel, loadAi } from '../lib/aiUsage'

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

  const [ai, setAi] = useState<AiOverview | null>(null)

  const load = useCallback(async () => {
    void loadAi().then(setAi, () => setAi(null)) // before its SQL is run: no AI notice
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
            <Link to="/master/ai" className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-white px-4 text-sm font-medium text-ink hover:bg-canvas">
              <Sparkles className="size-4" /> AI usage
            </Link>
            <Link to="/master/settings" className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-white px-4 text-sm font-medium text-ink hover:bg-canvas">
              <SlidersHorizontal className="size-4" /> Master settings
            </Link>
          </>
        }
      />
      {error && <div className="mb-6 rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</div>}
      <AiNotice ai={ai} />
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
          <div className="relative mb-4 max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-3 size-4 text-muted" />
            <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search clients" aria-label="Search clients" className="pl-9" />
          </div>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {rows.map((c) => (
              <Card key={c.id} className="overflow-hidden border-line p-0">
                <Link to={`/master/${c.id}`} className="group flex min-h-[76px] items-center gap-3 border-b border-line px-5 py-3.5 hover:bg-canvas">
                  {c.logo ? <img src={c.logo} alt="" className="size-10 shrink-0 rounded-lg border border-line bg-white object-contain" /> : <span className="shrink-0"><Avatar name={c.name} /></span>}
                  <span title={c.name} className="line-clamp-2 min-w-0 flex-1 text-[17px] font-semibold leading-snug text-ink group-hover:text-brand-800">{c.name}</span>
                  <ChevronRight className="size-5 shrink-0 text-muted" />
                </Link>
                <div className="px-3 py-2">
                  {c.sections.map((s) => {
                    const x = summary(s)
                    return (
                      <Link key={s.key} to={`/master/${c.id}?part=${s.key}`} title={`${s.done} of ${s.total} done`} className="flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-[16px] text-ink hover:bg-canvas">
                        {data.sections.find((d) => d.key === s.key)?.title}
                        <span className={cn('whitespace-nowrap rounded-md px-2 py-0.5 text-[15px] font-medium', CHIP[x.tone])}>{x.text}</span>
                      </Link>
                    )
                  })}
                </div>
              </Card>
            ))}
          </div>
          {!rows.length && <Card className="px-4 py-10 text-center text-[15px] text-muted">{find ? 'No client with this name' : filter === 'all' ? 'No clients yet' : 'No clients here'}</Card>}
        </>
      )}
    </div>
  )
}

/** Clients whose AI limit for today is used up, or nearly */
function AiNotice({ ai }: { ai: AiOverview | null }) {
  if (!ai) return null
  const of = (l: string) => ai.clients.filter((c) => clientLevel(c, ai.settings) === l).map((c) => c.name)
  const full = of('full')
  const near = of('near')
  const all = ai.totalLeft <= 0
  if (!all && !full.length && !near.length) return null
  const red = all || !!full.length
  const names = (l: string[]) => (l.length > 3 ? `${l.slice(0, 3).join(', ')} and ${l.length - 3} more` : l.join(', '))
  return (
    <Link to="/master/ai" className={cn('mb-6 flex items-center justify-between gap-3 rounded-xl px-5 py-4 text-[16px] ring-1', red ? 'bg-red-50 text-red-900 ring-red-200' : 'bg-amber-50 text-amber-950 ring-amber-200')}>
      <span>
        {all ? <b>Today’s AI limit for the whole app is used up.</b> : (
          <>
            {!!full.length && <span className="block"><b>AI limit reached today:</b> {names(full)}</span>}
            {!!near.length && <span className="block"><b>AI almost used up today:</b> {names(near)}</span>}
          </>
        )}
      </span>
      <ChevronRight className="size-5 shrink-0" />
    </Link>
  )
}
