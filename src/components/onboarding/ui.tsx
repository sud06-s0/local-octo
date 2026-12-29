// src/components/onboarding/ui.tsx
// Onboarding: the shared state the 9 screens get, and the small pieces they are built from (large text, strong contrast).
import { createContext, useCallback, useContext, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, Loader2, XCircle } from 'lucide-react'
import { cn } from '../../lib/utils'
import { useToast } from '../ui/Toast'
import type { Approval, Colour, OnbData, OnbLogic, ProfileCopy } from '../../../supabase/functions/_shared/onboardingRules'

export type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export interface Heat {
  size: number
  stepKm: number
  grid: number[]
  center: number
  average: number
  foundIn: number
  top3In: number
  points: number
  lat: number
  lng: number
  at: string
  top: { name: string; rank: number; rating: number | null; reviews: number | null }[]
}
export interface ChangeView {
  id: string
  field: string
  label: string
  old_value: string
  new_value: string
  status: 'waiting' | 'sent' | 'live' | 'rejected'
  reason: string
}
export interface View {
  business_id: string
  manager_name: string
  screen: number
  started_at: string
  finished_at: string | null
  original_at: string | null
  data: OnbData & { place?: { name: string; address: string; city: string; area: string; lat: number | null; lng: number | null; website: string } | null }
  approval: Approval | null
  profile: ProfileCopy | null
  heatmaps: Record<string, Heat>
  changes: ChangeView[]
  sent: boolean
  map?: { rows: number; left: string[] } // old clients (data.old): rows in the Content Map, main services without one
  tasks: { id: string; title: string; detail: string; link: string; done_at: string | null }[]
  logic: OnbLogic
  approvalUrl: string
  closed?: boolean
}
type Section = 'connect' | 'health' | 'categories' | 'services' | 'keywords' | 'areas' | 'map' | 'text'
export interface Ctx {
  v: View
  bid: string
  failed: { action: string; message: string } | null // the last run that failed
  busy: string // the action that is running ('' = none)
  locked: boolean // approved or finished: nothing on screens 1–7 can be edited
  edit: <S extends Section>(s: S, value: NonNullable<OnbData[S]>) => void
  run: (action: string, extra?: Any) => Promise<View | null>
  go: (screen: number) => void // opens a screen (0–8)
  ask: <T>(action: string, extra?: Any) => Promise<T> // an answer that isn't the onboarding itself
}

/** A screen opened inside Approval has its heading there already */
export const Inline = createContext(false)
export function Title({ n, children }: { n: number; children: ReactNode }) {
  if (useContext(Inline)) return null
  return (
    <div>
      <h2 className="text-[24px] leading-tight font-semibold text-ink">
        {n}. {children}
      </h2>
    </div>
  )
}
export function Section({ title, sub, right, children, className }: { title?: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-xl border border-line bg-white p-5 shadow-sm sm:p-6', className)}>
      {(title || right) && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            {title && <h3 className="text-[18px] font-semibold text-ink">{title}</h3>}
            {sub && <p className="mt-0.5 text-[15px] text-ink/75">{sub}</p>}
          </div>
          {right}
        </div>
      )}
      {children}
    </section>
  )
}
export function Working({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-3 py-6 text-[16px] text-ink/80">
      <Loader2 className="size-5 shrink-0 animate-spin text-brand-700" /> {children}
    </p>
  )
}
/** Messages for the screen: what a client can't read (server and service errors) becomes one plain sentence; the original
 *  is in the browser console. */
const TECHNICAL = /DataForSEO|Groq|\bAPI\b|HTTP|SQL|JSON|supabase|function|column|relation|row-level|permission denied|token|undefined|null|fetch|non-2xx|status code|invalid field|timed? ?out|\bkey\b|migration/i
export function plainMessage(m: string): string {
  if (!TECHNICAL.test(m) && m.length <= 160) return m
  console.error('onboarding:', m)
  return 'That did not work. Please try again.'
}
export function usePlainToast(): ReturnType<typeof useToast> {
  const toast = useToast()
  return useCallback(((m, tone) => toast(tone === 'error' ? plainMessage(m) : m, tone)) as typeof toast, [toast])
}
/** A plain line. No warning colours: the client often watches these screens. */
export function Note({ tone = 'plain', children }: { tone?: 'plain' | 'red' | 'green' | 'blue'; children: ReactNode }) {
  const c = { plain: 'bg-canvas text-ink ring-line', red: 'bg-red-50 text-red-950 ring-red-300', green: 'bg-emerald-50 text-emerald-950 ring-emerald-300', blue: 'bg-sky-50 text-sky-950 ring-sky-300' }[tone]
  return <div className={cn('rounded-lg px-4 py-3 text-[15px] ring-1', c)}>{children}</div>
}
const COLOURS = {
  green: { icon: CheckCircle2, cls: 'bg-emerald-100 text-emerald-900', label: 'Good' },
  amber: { icon: AlertTriangle, cls: 'bg-amber-100 text-amber-950', label: 'Check' },
  red: { icon: XCircle, cls: 'bg-red-100 text-red-900', label: 'Problem' },
}
export function ColourTag({ colour }: { colour: Colour }) {
  const c = COLOURS[colour]
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[14px] font-semibold', c.cls)}>
      <c.icon className="size-4" /> {c.label}
    </span>
  )
}
/** A row of choices, one of them picked */
export function Choice<T extends string>({ value, options, onChange, disabled, label }: { value: T | '' | undefined; options: [T, string][]; onChange: (v: T) => void; disabled?: boolean; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap gap-1.5">
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          disabled={disabled}
          onClick={() => onChange(id)}
          className={cn(
            'min-h-9 rounded-lg border px-3 text-[15px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed',
            value === id ? 'border-brand-700 bg-brand-700 text-white' : 'border-[#c9c9d6] bg-white text-ink hover:bg-brand-50 disabled:opacity-60',
          )}
        >
          {text}
        </button>
      ))}
    </div>
  )
}
export const Th = ({ children, className }: { children?: ReactNode; className?: string }) => <th className={cn('px-3 py-3 text-left text-[14px] font-semibold text-ink', className)}>{children}</th>
export const Td = ({ children, className }: { children?: ReactNode; className?: string }) => <td className={cn('px-3 py-3 align-top text-[15px] text-ink', className)}>{children}</td>
export function Table({ head, children, min = 760 }: { head: ReactNode; children: ReactNode; min?: number }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className="w-full" style={{ minWidth: min }}>
        <thead className="bg-[#ececf3]">
          <tr>{head}</tr>
        </thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
    </div>
  )
}
export const rankLabel = (k: { rank: number | null; ranked: boolean; failed?: boolean }) => (k.failed ? 'Check failed' : !k.ranked ? 'Not checked' : k.rank == null ? 'Not in top 20' : `#${k.rank}`)
