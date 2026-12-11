// src/pages/SetupSettings.tsx
// Suggested Settings (Business → Review Setup): every area's current settings next to what we recommend, with a
// "% Recommended settings match" per section and an edit icon that opens that setting. Data from lib/setup.ts.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ArrowLeft, CheckCircle2, ChevronDown, Loader2, PencilLine } from 'lucide-react'
import { Card } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { loadSetup, type SetupSection } from '../lib/setup'
import { cn } from '../lib/utils'

function Match({ value }: { value: number }) {
  if (value >= 100)
    return (
      <span className="flex items-center gap-1.5 text-sm text-ink">
        <CheckCircle2 className="size-5 fill-emerald-500 text-white" /> 100% Recommended settings match
      </span>
    )
  return (
    <span className="flex items-center gap-2 text-sm text-ink">
      <span className="h-1.5 w-20 overflow-hidden rounded-full bg-black/[0.08]">
        <span className="block h-full rounded-full bg-brand-600" style={{ width: `${value}%` }} />
      </span>
      {value}% Recommended settings match
    </span>
  )
}

function SectionCard({ s }: { s: SetupSection }) {
  const [open, setOpen] = useState(true)
  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" onClick={() => setOpen((o) => !o)} className="flex items-center gap-2 text-[16px] font-semibold text-ink" aria-expanded={open}>
          <ChevronDown className={cn('size-5 text-muted transition', !open && '-rotate-90')} /> {s.title}
        </button>
        <div className="flex items-center gap-3">
          <Match value={s.match} />
          <Link to={s.to} aria-label={`Edit ${s.title}`} className="rounded-md p-1 text-muted hover:bg-canvas hover:text-brand-800">
            <PencilLine className="size-4" />
          </Link>
        </div>
      </div>
      {open && (
        <div className="mt-4 grid gap-x-8 gap-y-5 border-t border-line pt-5 sm:grid-cols-2 lg:grid-cols-3">
          {s.items.map((i) => (
            <div key={i.label} className={cn(i.label === 'Keywords' && 'sm:col-span-2 lg:col-span-3')}>
              <p className="text-xs text-muted">{i.label}</p>
              <p className="mt-1 flex flex-wrap items-center gap-2 font-semibold text-ink">
                <span className={cn(i.ok === false && 'text-ink/60 line-through')}>{i.value}</span>
                {i.ok === false && i.recommended && <span className="rounded bg-brand-50 px-1.5 py-0.5 text-xs font-medium text-brand-800">{i.recommended}</span>}
              </p>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

export default function SetupSettings() {
  const { activeBusinessId, state, google } = useStore()
  const [data, setData] = useState<Awaited<ReturnType<typeof loadSetup>> | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!activeBusinessId) return
    setData(null)
    loadSetup(activeBusinessId, state.settings, google)
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the settings'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBusinessId, google?.connected])

  return (
    <div className="mx-auto max-w-6xl space-y-5 pb-16">
      <Link to="/business" className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-800 hover:underline">
        <ArrowLeft className="size-4" /> Business
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-ink">Suggested Settings</h1>
          <p className="mt-1 text-sm text-muted">Each area compared with the settings we recommend. Use the pencil to change one.</p>
        </div>
        {data && <p className="text-sm text-muted">Setup score <span className="ml-1 text-xl font-semibold text-brand-800">{data.score}%</span></p>}
      </div>
      {error && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{error}</p>}
      {!data && !error && (
        <p className="flex items-center gap-2 py-10 text-sm text-muted">
          <Loader2 className="size-4 animate-spin text-brand-700" /> Loading settings…
        </p>
      )}
      {data?.sections.map((s) => <SectionCard key={s.key} s={s} />)}
    </div>
  )
}
