// src/components/website/SpeedPanel.tsx
// "Mobile page speed" on the Website page: Check now runs Google's PageSpeed test (20–90 s) on its own, separate from
// the website check. While it runs, the steps of the test are shown with a timer; afterwards the result shows the
// score, each timing, a replay of how the page loaded on the test phone, the main-content element and what is slow.
import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, Circle, ExternalLink, Gauge, Loader2, Play, RefreshCw, Smartphone } from 'lucide-react'
import { Button, Card } from '../ui/primitives'
import { cn } from '../../lib/utils'

export interface SpeedMetric {
  id: string
  label: string
  value: string
  rating: 'good' | 'average' | 'poor' | 'unknown'
  hint: string
}
export interface SpeedFile {
  url: string
  type: string
  kb: number
  saving?: string
}
export interface SpeedReport {
  checkedAt: string
  url: string
  device: string
  performance: number | null
  seo: number | null
  lcp: string
  cls: string
  metrics?: SpeedMetric[]
  lcpElement?: { label: string; snippet: string } | null
  lcpPhases?: { phase: string; ms: number }[]
  issues?: { id: string; title: string; saving: string; savingMs: number; description: string; files: SpeedFile[] }[]
  heaviest?: SpeedFile[]
  pageKb?: number | null
  requests?: number | null
  filmstrip?: { ms: number; img: string }[]
}

// The order Google's test goes through. Shown against the timer while waiting — the test itself runs on Google's servers.
const STEPS: [number, string][] = [
  [0, 'Starting a test phone on Google’s servers (mid-range phone, slow 4G)'],
  [3, 'Opening the page'],
  [8, 'Measuring when the first content shows (FCP)'],
  [14, 'Measuring when the main content shows (LCP)'],
  [22, 'Checking scripts that freeze the page (TBT)'],
  [30, 'Checking how much the layout jumps (CLS)'],
  [38, 'Finding the slow and heavy files'],
  [50, 'Slow website — still waiting for Google’s result'],
]

const tone = {
  good: 'text-emerald-700 bg-emerald-50 ring-emerald-200',
  average: 'text-amber-700 bg-amber-50 ring-amber-200',
  poor: 'text-red-700 bg-red-50 ring-red-200',
  unknown: 'text-muted bg-canvas ring-line',
} as const
const dot = { good: 'bg-emerald-500', average: 'bg-amber-500', poor: 'bg-red-500', unknown: 'bg-line' } as const

const fileName = (u: string) => {
  try {
    const x = new URL(u)
    const last = x.pathname.split('/').filter(Boolean).pop() ?? ''
    return `${x.hostname.replace(/^www\./, '')}${last ? ` · ${decodeURIComponent(last).slice(0, 48)}` : ''}`
  } catch {
    return u.slice(0, 60)
  }
}
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`

function ScoreRing({ value }: { value: number }) {
  const r = 42
  const c = 2 * Math.PI * r
  const color = value >= 90 ? '#059669' : value >= 50 ? '#d97706' : '#dc2626'
  return (
    <svg viewBox="0 0 100 100" className="size-28 shrink-0" role="img" aria-label={`Performance ${value} out of 100`}>
      <circle cx="50" cy="50" r={r} fill="none" stroke="#ececf2" strokeWidth="9" />
      <circle cx="50" cy="50" r={r} fill="none" stroke={color} strokeWidth="9" strokeLinecap="round" strokeDasharray={`${(value / 100) * c} ${c}`} transform="rotate(-90 50 50)" />
      <text x="50" y="56" textAnchor="middle" fontSize="26" fontWeight="700" fill={color}>
        {value}
      </text>
    </svg>
  )
}

/** Plays the test phone's screenshots in order, with the time each one was taken. */
function Filmstrip({ frames }: { frames: { ms: number; img: string }[] }) {
  const [i, setI] = useState(frames.length - 1)
  const [playing, setPlaying] = useState(false)
  const timer = useRef<ReturnType<typeof setInterval>>(undefined)
  const play = () => {
    clearInterval(timer.current)
    setI(0)
    setPlaying(true)
    let n = 0
    timer.current = setInterval(() => {
      n++
      if (n >= frames.length) {
        clearInterval(timer.current)
        setPlaying(false)
        return
      }
      setI(n)
    }, 450)
  }
  useEffect(() => {
    play()
    return () => clearInterval(timer.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frames])
  const f = frames[i]
  return (
    <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
      <div className="relative w-36 shrink-0 overflow-hidden rounded-2xl border-4 border-ink/80 bg-white">
        <img src={f.img} alt={`The page at ${secs(f.ms)}`} className="block w-full" />
        <span className="absolute bottom-1.5 left-1/2 -translate-x-1/2 rounded-full bg-ink/80 px-2 py-0.5 text-[11px] font-medium text-white">{secs(f.ms)}</span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium text-ink">How the page loaded on the test phone</p>
          <button type="button" onClick={play} disabled={playing} className="inline-flex items-center gap-1 text-xs font-medium text-brand-800 hover:underline disabled:opacity-50">
            <Play className="size-3.5" /> Replay
          </button>
        </div>
        <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1">
          {frames.map((x, n) => (
            <button key={n} type="button" onClick={() => (clearInterval(timer.current), setPlaying(false), setI(n))} className={cn('w-12 shrink-0 overflow-hidden rounded-md border-2', n === i ? 'border-brand-700' : 'border-transparent opacity-70 hover:opacity-100')}>
              <img src={x.img} alt="" className="block w-full" />
              <span className="block bg-canvas text-center text-[10px] text-muted">{secs(x.ms)}</span>
            </button>
          ))}
        </div>
        <p className="mt-1 text-xs text-muted">A blank screen for a long time means visitors are waiting with nothing to see.</p>
      </div>
    </div>
  )
}

export function SpeedPanel({ speed, running, error, onCheck, disabled }: { speed: SpeedReport | null; running: boolean; error: string; onCheck: () => void; disabled?: boolean }) {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!running) return setElapsed(0)
    const start = Date.now()
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 500)
    return () => clearInterval(t)
  }, [running])
  const current = STEPS.filter(([at]) => elapsed >= at).length - 1
  const detailed = !!speed?.metrics?.length

  return (
    <div id="page-speed" className="mb-8 scroll-mt-24">
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 text-[16px] font-semibold text-ink">
            <Smartphone className="size-5 text-brand-700" /> Mobile page speed
          </p>
          <p className="mt-0.5 text-sm text-muted">
            Google’s own phone test (PageSpeed Insights). Runs on its own because it takes up to a minute.
            {speed && !running && <> Last tested {new Date(speed.checkedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}.</>}
          </p>
        </div>
        <Button icon={running ? Loader2 : speed ? RefreshCw : Gauge} onClick={onCheck} disabled={running || disabled}>
          {running ? `Testing… ${elapsed}s` : speed ? 'Check again' : 'Check now'}
        </Button>
      </div>

      {running && (
        <ol className="mt-5 space-y-2.5 rounded-xl bg-canvas p-4">
          {STEPS.slice(0, Math.max(1, current + 1)).map(([, label], n) => (
            <li key={label} className={cn('flex items-center gap-2.5 text-sm', n === current ? 'font-medium text-ink' : 'text-muted')}>
              {n < current ? <CheckCircle2 className="size-4 text-emerald-600" /> : <Loader2 className="size-4 animate-spin text-brand-700" />}
              {label}
            </li>
          ))}
          {STEPS.slice(current + 1, current + 3).map(([, label]) => (
            <li key={label} className="flex items-center gap-2.5 text-sm text-muted/60">
              <Circle className="size-4" /> {label}
            </li>
          ))}
          <li className="pt-1 text-xs text-muted">Usually 20–60 seconds. You can stay on this page; the result is saved.</li>
        </ol>
      )}

      {error && !running && <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{error}</p>}

      {!running && !speed && !error && <p className="mt-4 text-sm text-muted">Not tested yet. Click Check now to see the score, what loads slowly and which files to fix.</p>}

      {!running && speed && (
        <div className="mt-5 space-y-6">
          <div className="flex flex-wrap items-center gap-5">
            {speed.performance != null && <ScoreRing value={speed.performance} />}
            <div className="min-w-0 flex-1">
              <p className="text-[15px] font-semibold text-ink">
                {speed.performance == null ? 'No score' : speed.performance >= 90 ? 'Fast on phones' : speed.performance >= 50 ? 'Needs work on phones' : 'Slow on phones'}
              </p>
              <p className="mt-0.5 text-sm text-muted">{speed.device}</p>
              <p className="mt-1 text-sm text-muted">
                {speed.pageKb != null && <>Page size {speed.pageKb >= 1024 ? `${(speed.pageKb / 1024).toFixed(1)} MB` : `${speed.pageKb} KB`}</>}
                {speed.requests != null && <> · {speed.requests} files loaded</>}
              </p>
              <a href={`https://pagespeed.web.dev/analysis?url=${encodeURIComponent(speed.url)}&form_factor=mobile`} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-brand-800 hover:underline">
                Full Google report <ExternalLink className="size-3" />
              </a>
            </div>
          </div>

          {detailed ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {speed.metrics!.map((m) => (
                  <div key={m.id} className={cn('rounded-xl p-3.5 ring-1', tone[m.rating])}>
                    <p className="flex items-center gap-1.5 text-xs font-medium">
                      <span className={cn('size-2 rounded-full', dot[m.rating])} /> {m.label}
                    </p>
                    <p className="mt-1 text-xl font-semibold">{m.value || '—'}</p>
                    <p className="mt-0.5 text-xs opacity-80">{m.hint}</p>
                  </div>
                ))}
              </div>

              {!!speed.filmstrip?.length && <Filmstrip frames={speed.filmstrip} />}

              {(speed.lcpElement || !!speed.lcpPhases?.length) && (
                <div className="rounded-xl border border-line p-4">
                  <p className="text-sm font-semibold text-ink">Main content (LCP){speed.lcp && <span className="font-normal text-muted"> · shows at {speed.lcp}</span>}</p>
                  {speed.lcpElement && (
                    <>
                      <p className="mt-1 text-sm text-ink">{speed.lcpElement.label || 'Element'}</p>
                      {speed.lcpElement.snippet && <pre className="mt-2 overflow-x-auto rounded-lg bg-canvas p-2.5 text-xs text-ink/80">{speed.lcpElement.snippet}</pre>}
                    </>
                  )}
                  {!!speed.lcpPhases?.length && (
                    <div className="mt-3 space-y-1.5">
                      {(() => {
                        const max = Math.max(...speed.lcpPhases!.map((p) => p.ms))
                        return speed.lcpPhases!.map((p) => (
                          <div key={p.phase} className="flex items-center gap-3 text-xs">
                            <span className="w-40 shrink-0 text-muted">{p.phase}</span>
                            <span className="h-2 flex-1 overflow-hidden rounded-full bg-canvas">
                              <span className="block h-full rounded-full bg-brand-600" style={{ width: `${Math.max(3, (p.ms / max) * 100)}%` }} />
                            </span>
                            <span className="w-16 shrink-0 text-right font-medium text-ink">{secs(p.ms)}</span>
                          </div>
                        ))
                      })()}
                    </div>
                  )}
                </div>
              )}

              {!!speed.issues?.length && (
                <div>
                  <p className="text-sm font-semibold text-ink">What is slowing it down</p>
                  <ul className="mt-2 divide-y divide-line rounded-xl border border-line">
                    {speed.issues!.map((x) => (
                      <li key={x.id} className="p-3.5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <p className="text-sm font-medium text-ink">{x.title}</p>
                          {x.saving && <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">{x.saving}</span>}
                        </div>
                        {x.description && <p className="mt-0.5 text-xs text-muted">{x.description}.</p>}
                        {!!x.files.length && (
                          <ul className="mt-2 space-y-1">
                            {x.files.map((f) => (
                              <li key={f.url} className="flex items-center justify-between gap-3 text-xs">
                                <a href={f.url} target="_blank" rel="noreferrer" title={f.url} className="min-w-0 truncate text-brand-800 hover:underline">
                                  {fileName(f.url)}
                                </a>
                                <span className="shrink-0 text-muted">
                                  {f.kb ? `${f.kb} KB` : ''}
                                  {f.saving ? ` · save ${f.saving}` : ''}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {!!speed.heaviest?.length && (
                <div>
                  <p className="text-sm font-semibold text-ink">Heaviest files</p>
                  <ul className="mt-2 divide-y divide-line rounded-xl border border-line text-xs">
                    {speed.heaviest!.map((f) => (
                      <li key={f.url} className="flex items-center justify-between gap-3 px-3.5 py-2">
                        <a href={f.url} target="_blank" rel="noreferrer" title={f.url} className="min-w-0 truncate text-brand-800 hover:underline">
                          {fileName(f.url)}
                        </a>
                        <span className="shrink-0 text-muted">
                          {f.type && <span className="mr-2">{f.type}</span>}
                          <span className="font-medium text-ink">{f.kb >= 1024 ? `${(f.kb / 1024).toFixed(1)} MB` : `${f.kb} KB`}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <p className="text-sm text-muted">This result is from before the detailed test. Click Check again to see what is slow and where.</p>
          )}
        </div>
      )}
    </Card>
    </div>
  )
}
