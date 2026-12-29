// src/pages/MasterAi.tsx
// Master dashboard → AI usage (/master/ai): today's AI use per client against its daily limits, more for today, and
// which work uses the most. Only the owner's login (ops_owner) sees it.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { ArrowLeft, Loader2, Plus, RefreshCw, Search, SlidersHorizontal } from 'lucide-react'
import { Button, Card, Input, Label, PageHeader } from '../components/ui/primitives'
import { Modal } from '../components/ui/Modal'
import { useToast } from '../components/ui/Toast'
import { cn } from '../lib/utils'
import { errText } from '../lib/ops'
import { type AiClient, type AiOverview, clientLevel, company, cost, grantMore, type Kind, level, loadAi, setLimits, usedOf, type UseRow } from '../lib/aiUsage'

const BAR = { ok: 'bg-brand-700', near: 'bg-amber-500', full: 'bg-red-600' }
const num = (n: number) => n.toLocaleString('en-IN')
const usd = (n: number) => (n && n < 0.01 ? 'under $0.01' : `$${n.toFixed(2)}`)
const count = (rows: UseRow[]) => rows.reduce((n, r) => n + r.calls - r.refused, 0)
const spent = (rows: UseRow[]) => rows.reduce((n, r) => n + (cost(r) ?? 0), 0)
const whole = (v: string) => Math.min(10000, Math.max(0, Math.round(Number(v)) || 0))

export default function MasterAi() {
  const toast = useToast()
  const [data, setData] = useState<AiOverview | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [find, setFind] = useState('')
  const [period, setPeriod] = useState<'today' | 'month'>('today')
  /** The open window: more for a client / the whole app (client null), or the standard limits */
  const [more, setMore] = useState<{ client: AiClient | null } | null>(null)
  const [limits, setLimitsOpen] = useState(false)

  const load = useCallback(async () => {
    setBusy(true)
    try {
      setData(await loadAi())
      setError('')
    } catch (e) {
      setError(errText(e))
    }
    setBusy(false)
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const save = async (done: string, ...jobs: (() => Promise<void>)[]) => {
    setBusy(true)
    try {
      for (const j of jobs) await j()
      toast(done)
      setMore(null)
      setLimitsOpen(false)
      await load()
    } catch (e) {
      toast(errText(e), 'error')
    }
    setBusy(false)
  }

  const today = useMemo(() => (data?.rows ?? []).filter((r) => r.today), [data])
  const rows = period === 'today' ? today : data?.rows ?? []
  const work = useMemo(() => {
    const m = new Map<string, UseRow[]>()
    for (const r of rows) m.set(r.work, [...(m.get(r.work) ?? []), r])
    return [...m].map(([name, l]) => ({ name, calls: count(l), cost: spent(l), refused: l.reduce((n, r) => n + r.refused, 0), failed: l.reduce((n, r) => n + r.failed, 0) })).sort((a, b) => b.calls - a.calls || b.refused - a.refused)
  }, [rows])

  const back = <Link to="/master" className="mb-4 inline-flex items-center gap-1.5 text-[15px] font-medium text-brand-800 hover:underline"><ArrowLeft className="size-4" /> All clients</Link>
  if (!data)
    return (
      <div className="mx-auto max-w-[1200px]">
        {back}
        {error ? <div className="rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</div> : <Card className="flex justify-center p-16"><Loader2 className="size-5 animate-spin text-muted" /></Card>}
      </div>
    )

  const s = data.settings
  const max = s.total + data.totalGrant
  const used = max - data.totalLeft
  const q = find.trim().toLowerCase()
  const share = (c: AiClient) => Math.max(...(['photo', 'text'] as Kind[]).map((k) => { const u = usedOf(c, s, k); return u.max ? u.used / u.max : 1 }))
  const month = (id: string) => data.rows.filter((r) => r.business === id)
  const clients = data.clients.filter((c) => !q || c.name.toLowerCase().includes(q)).sort((a, b) => share(b) - share(a) || count(month(b.id)) - count(month(a.id)) || a.name.localeCompare(b.name))
  const by = ['OpenAI', 'Groq', 'Gemini'].map((n) => [n, count(today.filter((r) => company(r.model) === n))] as const).filter(([, n]) => n).map(([n, c]) => `${n} ${num(c)}`).join(' · ')
  const most = Math.max(1, ...work.map((w) => w.calls))

  return (
    <div className="mx-auto max-w-[1200px]">
      {back}
      <PageHeader
        title="AI usage"
        subtitle="Limits start again at midnight, India time"
        actions={
          <>
            <Button variant="outline" icon={RefreshCw} onClick={load} disabled={busy}>Refresh</Button>
            <Button variant="outline" icon={SlidersHorizontal} onClick={() => setLimitsOpen(true)}>Daily limits</Button>
          </>
        }
      />
      {error && <div className="mb-4 rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</div>}
      {data.totalLeft <= 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-red-50 px-5 py-4 text-[16px] text-red-900 ring-1 ring-red-200">
          <span><b>The whole app’s limit for today is used up.</b> AI work has stopped for every client.</span>
          <Button size="sm" icon={Plus} onClick={() => setMore({ client: null })}>Add more</Button>
        </div>
      )}
      {data.paused.map((p) => (
        <div key={p.model} className="mb-4 rounded-xl bg-amber-50 px-5 py-4 text-[16px] text-amber-950 ring-1 ring-amber-200">
          <b>{company(p.model)} isn’t taking {/qwen/i.test(p.model) ? 'photos' : 'requests'} right now</b> (its limit is reached, or its credit or key needs a look). It is asked again at {new Date(p.until).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}.{company(p.model) === 'OpenAI' ? ' Groq does the work until then.' : ''}
        </div>
      ))}

      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        <Card className="px-5 py-4">
          <div className="flex items-start justify-between gap-2">
            <p className="text-[15px] text-ink">Whole app today</p>
            <button onClick={() => setMore({ client: null })} className="text-[15px] font-medium text-brand-800 hover:underline">Add more</button>
          </div>
          <p className="mt-1 text-[28px] font-semibold leading-tight text-ink">{num(used)} <span className="text-[17px] font-normal text-muted">of {num(max)} calls</span></p>
          <Bar used={used} max={max} label="Whole app" />
        </Card>
        <Card className="px-5 py-4">
          <p className="text-[15px] text-ink">Cost today, about</p>
          <p className="mt-1 text-[28px] font-semibold leading-tight text-ink">{usd(spent(today))}</p>
          <p className="mt-1 text-[15px] text-muted">{by || 'No calls yet'}</p>
        </Card>
        <Card className="px-5 py-4">
          <p className="text-[15px] text-ink">Cost this month, about</p>
          <p className="mt-1 text-[28px] font-semibold leading-tight text-ink">{usd(spent(data.rows))}</p>
          <p className="mt-1 text-[15px] text-muted">{num(count(data.rows))} calls</p>
        </Card>
      </div>

      <Card className="mb-6 overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
          <h2 className="text-[19px] font-semibold text-ink">Clients today</h2>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-3 size-4 text-muted" />
            <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search clients" aria-label="Search clients" className="pl-9" />
          </div>
        </div>
        <div className="divide-y divide-line">
          {clients.map((c) => {
            const l = clientLevel(c, s)
            const p = usedOf(c, s, 'photo')
            const t = usedOf(c, s, 'text')
            return (
              <div key={c.id} className="grid items-center gap-x-6 gap-y-3 px-5 py-4 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
                <div className="min-w-0">
                  <p className="text-[17px] font-semibold leading-snug text-ink">{c.name}</p>
                  <p className="text-[15px] text-muted">
                    {l !== 'ok' && <span className={cn('mr-2 rounded-md px-2 py-0.5 font-medium', l === 'full' ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900')}>{l === 'full' ? 'Limit reached' : 'Almost used up'}</span>}
                    About {usd(spent(month(c.id)))} this month
                  </p>
                </div>
                <Use name="Photos" used={p.used} max={p.max} extra={c.grantPhotos} />
                <Use name="Other AI work" used={t.used} max={t.max} extra={c.grantTexts} />
                <Button size="sm" variant={l === 'full' ? 'primary' : 'outline'} icon={Plus} onClick={() => setMore({ client: c })}>Grant more</Button>
              </div>
            )
          })}
          {!clients.length && <p className="px-5 py-10 text-center text-[15px] text-muted">No client with this name</p>}
        </div>
      </Card>

      <Card className="overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
          <h2 className="text-[19px] font-semibold text-ink">What uses the most</h2>
          <div className="flex rounded-lg border border-line p-0.5">
            {(['today', 'month'] as const).map((k) => (
              <button key={k} aria-pressed={period === k} onClick={() => setPeriod(k)} className={cn('rounded-md px-3 py-1.5 text-[15px] font-medium', period === k ? 'bg-brand-700 text-white' : 'text-ink hover:bg-canvas')}>{k === 'today' ? 'Today' : 'This month'}</button>
            ))}
          </div>
        </div>
        <div className="divide-y divide-line">
          {work.map((w) => (
            <div key={w.name} className="grid items-center gap-x-6 gap-y-1 px-5 py-3.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_170px]">
              <p className="text-[16px] font-medium text-ink">{w.name}</p>
              <div>
                <div className="h-2.5 rounded-full bg-canvas"><div className="h-full rounded-full bg-brand-700" style={{ width: `${(w.calls / most) * 100}%` }} /></div>
                {!!(w.refused || w.failed) && <p className="mt-1 text-sm text-muted">{[w.refused && `${num(w.refused)} turned away`, w.failed && `${num(w.failed)} failed`].filter(Boolean).join(' · ')}</p>}
              </div>
              <p className="text-[16px] text-ink sm:text-right">{num(w.calls)} calls · {usd(w.cost)}</p>
            </div>
          ))}
          {!work.length && <p className="px-5 py-10 text-center text-[15px] text-muted">No AI work {period === 'today' ? 'yet today' : 'this month'}</p>}
        </div>
      </Card>

      {more && <MoreModal key={more.client?.id ?? 'app'} client={more.client} s={s} busy={busy} onClose={() => setMore(null)} onSave={save} />}
      {limits && <LimitsModal s={s} busy={busy} onClose={() => setLimitsOpen(false)} onSave={save} />}
    </div>
  )
}

type Save = (done: string, ...jobs: (() => Promise<void>)[]) => void

function MoreModal({ client, s, busy, onClose, onSave }: { client: AiClient | null; s: AiOverview['settings']; busy: boolean; onClose: () => void; onSave: Save }) {
  const [always, setAlways] = useState(false)
  const [photos, setPhotos] = useState(client ? '30' : '')
  const [texts, setTexts] = useState(client ? '60' : '200')
  const pick = (v: boolean) => {
    setAlways(v)
    if (!client) return
    setPhotos(String(v ? client.ownPhotos ?? s.photos : 30))
    setTexts(String(v ? client.ownTexts ?? s.texts : 60))
  }
  const own = client && (client.ownPhotos != null || client.ownTexts != null)
  const submit = () => {
    const p = whole(photos)
    const t = whole(texts)
    if (!client) return onSave('Added for today', () => grantMore(null, 0, t))
    if (!always) return onSave('Added for today', () => grantMore(client.id, p, t))
    // The same as the standard: stays standard, so it follows when that changes
    onSave('New daily limit saved', () => setLimits(client.id, p === s.photos ? null : p, t === s.texts ? null : t))
  }
  return (
    <Modal
      open
      onClose={onClose}
      title={client ? client.name : 'More for the whole app'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || (!always && !whole(photos) && !whole(texts))} onClick={submit}>{busy ? 'Saving…' : always ? 'Save limit' : 'Add for today'}</Button>
        </>
      }
    >
      <div className="space-y-5">
        {client && (
          <div className="grid grid-cols-2 rounded-lg border border-line p-0.5">
            {[false, true].map((v) => (
              <button key={String(v)} aria-pressed={always === v} onClick={() => pick(v)} className={cn('rounded-md px-3 py-2 text-[15px] font-medium', always === v ? 'bg-brand-700 text-white' : 'text-ink hover:bg-canvas')}>{v ? 'Every day' : 'Only today'}</button>
            ))}
          </div>
        )}
        {client && <div><Label htmlFor="g-p">{always ? 'Photos a day' : 'Extra photos today'}</Label><Input id="g-p" type="number" min={0} max={10000} value={photos} onChange={(e) => setPhotos(e.target.value)} /></div>}
        <div><Label htmlFor="g-t">{!client ? 'Extra calls today' : always ? 'Other AI calls a day' : 'Extra other AI calls today'}</Label><Input id="g-t" type="number" min={0} max={10000} value={texts} onChange={(e) => setTexts(e.target.value)} /></div>
        {always && own && <button className="text-[15px] font-medium text-brand-800 hover:underline" disabled={busy} onClick={() => onSave('Standard limits again', () => setLimits(client!.id, null, null))}>Use the standard limits again ({s.photos} photos, {s.texts} other)</button>}
      </div>
    </Modal>
  )
}

function LimitsModal({ s, busy, onClose, onSave }: { s: AiOverview['settings']; busy: boolean; onClose: () => void; onSave: Save }) {
  const [v, setV] = useState({ photos: String(s.photos), texts: String(s.texts), total: String(s.total) })
  return (
    <Modal
      open
      onClose={onClose}
      title="Daily limits"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || Object.values(v).some((x) => x.trim() === '')} onClick={() => onSave('Limits saved', () => setLimits(null, whole(v.photos), whole(v.texts), whole(v.total)))}>{busy ? 'Saving…' : 'Save'}</Button>
        </>
      }
    >
      <div className="space-y-5">
        {([['photos', 'Photos, for each client'], ['texts', 'Other AI calls, for each client'], ['total', 'All AI calls, whole app']] as const).map(([k, label]) => (
          <div key={k}><Label htmlFor={`l-${k}`}>{label}</Label><Input id={`l-${k}`} type="number" min={0} max={10000} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>
        ))}
        <p className="text-[15px] text-ink">Onboarding is counted but never stopped.</p>
      </div>
    </Modal>
  )
}

function Bar({ used, max, label }: { used: number; max: number; label: string }) {
  return (
    <div className="mt-2 h-2 overflow-hidden rounded-full bg-canvas" role="progressbar" aria-label={label} aria-valuenow={used} aria-valuemin={0} aria-valuemax={max}>
      <div className={cn('h-full rounded-full', BAR[level(used, max)])} style={{ width: `${Math.min(100, max ? (used / max) * 100 : 100)}%` }} />
    </div>
  )
}
function Use({ name, used, max, extra }: { name: string; used: number; max: number; extra: number }) {
  return (
    <div>
      <p className="flex justify-between gap-2 text-[15px] text-ink"><span>{name}</span><span className="font-medium">{num(used)} of {num(max)}</span></p>
      <Bar used={used} max={max} label={name} />
      {!!extra && <p className="mt-1 text-sm text-muted">{num(extra)} extra today</p>}
    </div>
  )
}
