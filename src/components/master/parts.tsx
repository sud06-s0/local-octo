// src/components/master/parts.tsx
// Master dashboard: how a part (Onboarding, Growth…) is summed up in a few words, and the list of parts beside a page.
import { useEffect, useRef, type ReactNode } from 'react'
import { CheckCircle2, Circle, CircleAlert, Clock, OctagonAlert, type LucideIcon } from 'lucide-react'
import { cn } from '../../lib/utils'
import type { ClientBoard, Step, StepStage } from '../../lib/ops'

export interface PartCount {
  total: number
  done: number
  flags: number
  stuck: number
  /** Steps past their own deadline */
  late?: number
  due: number | null
}
/** Counts the steps of one part of a client */
export function countPart(b: ClientBoard, key: string): PartCount {
  const ids = new Set(b.steps.filter((s) => s.section === key).map((s) => s.id))
  const mine = b.stages.filter((s) => ids.has(s.id) && s.stage !== 'idle')
  const n = (...stages: string[]) => mine.filter((x) => stages.includes(x.stage)).length
  return { total: mine.length, done: n('done', 'ok'), flags: n('flag'), stuck: n('stuck'), late: mine.filter((x) => x.late).length, due: b.sections.find((s) => s.key === key)?.due ?? null }
}
export type Tone = 'red' | 'amber' | 'green' | 'plain'
const partLate = (s: PartCount) => s.due !== null && s.due < 0 && s.done < s.total
export const isLate = (s: PartCount) => partLate(s) || !!s.late

/** The one thing to know about a part, most important first */
export function summary(s: PartCount): { tone: Tone; text: string } {
  if (!s.total) return { tone: 'plain', text: '–' }
  if (s.done === s.total) return { tone: 'green', text: 'Done' }
  if (s.stuck) return { tone: 'red', text: `${s.stuck} stuck` }
  if (s.late && !partLate(s)) return { tone: 'red', text: `${s.late} late` }
  if (partLate(s)) return { tone: 'red', text: `${-s.due!} day${s.due === -1 ? '' : 's'} late` }
  if (s.flags) return { tone: 'amber', text: `${s.flags} to fix` }
  return { tone: 'plain', text: `${s.total - s.done} to do` }
}
export const TEXT: Record<Tone, string> = { red: 'text-red-700', amber: 'text-amber-800', green: 'text-emerald-700', plain: 'text-ink' }
export const CHIP: Record<Tone, string> = { red: 'bg-red-50 text-red-700', amber: 'bg-amber-50 text-amber-800', green: 'bg-emerald-50 text-emerald-700', plain: 'text-ink' }

/** Parts beside the page (a row to swipe on phones) */
export function PartList({ parts, active, onPick }: { parts: { key: string; title: string; note: ReactNode; off?: boolean }[]; active?: string; onPick: (key: string) => void }) {
  // On a phone the open part is brought into view
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = row.current?.querySelector<HTMLElement>('[aria-selected=true]')
    if (el && row.current) row.current.scrollLeft = el.offsetLeft - row.current.offsetLeft - 16
  }, [active])
  return (
    <div ref={row} role="tablist" aria-label="Parts" className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0 lg:w-[272px] lg:shrink-0 lg:flex-col lg:overflow-visible">
      {parts.map((p) => (
        <button
          key={p.key}
          role="tab"
          aria-selected={p.key === active}
          onClick={() => onPick(p.key)}
          className={cn('flex shrink-0 items-center justify-between gap-3 whitespace-nowrap rounded-lg px-3.5 py-2.5 text-left text-[16px] transition-colors', p.key === active ? 'bg-white font-semibold text-ink shadow-sm ring-1 ring-line' : 'text-ink hover:bg-white', p.off && 'opacity-60')}
        >
          {p.title}
          <span className="text-[15px] font-medium">{p.note}</span>
        </button>
      ))}
    </div>
  )
}

/** Icon and colours of a stage */
export const LOOK: Record<StepStage['stage'], { icon: LucideIcon; color: string; select: string }> = {
  idle: { icon: Circle, color: 'text-gray-400', select: 'border-line text-ink' },
  todo: { icon: Circle, color: 'text-gray-400', select: 'border-line text-ink' },
  wip: { icon: Clock, color: 'text-amber-700', select: 'border-amber-300 text-amber-800' },
  stuck: { icon: OctagonAlert, color: 'text-red-700', select: 'border-red-300 text-red-700' },
  flag: { icon: CircleAlert, color: 'text-amber-700', select: 'border-line text-ink' },
  done: { icon: CheckCircle2, color: 'text-emerald-600', select: 'border-line text-ink' },
  ok: { icon: CheckCircle2, color: 'text-emerald-600', select: 'border-line text-ink' },
}

/** Done / WIP / Stuck of one step */
export function StageSelect({ step, stage, disabled, onChange }: { step: Step; stage: StepStage; disabled: boolean; onChange: (stage: string) => void }) {
  if (step.key === 'gro_pending') return null // follows its list
  if (stage.stage === 'ok') return <span className="w-[136px] px-3 text-[15px] font-medium text-emerald-700">OK</span>
  return (
    <select
      aria-label={`Stage of ${step.title}`}
      value={stage.stage}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className={cn('h-9 w-[136px] rounded-lg border bg-white px-2 text-[15px] font-medium disabled:opacity-60', LOOK[stage.stage].select)}
    >
      {stage.stage === 'flag' && <option value="flag">To fix</option>}
      {step.repeat !== 'live' && <option value="todo">Not started</option>}
      <option value="wip">WIP</option>
      <option value="stuck">Stuck</option>
      <option value="done">Done</option>
      {step.key && stage.by === 'you' && <option value="system">Let the system check</option>}
    </select>
  )
}
