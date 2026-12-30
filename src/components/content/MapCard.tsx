// src/components/content/MapCard.tsx
// One service of the content map: its keywords, services, Google category, priority and areas. The same card in the
// onboarding (screen 7) and on the Content Map page.
import { useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '../../lib/utils'
import { Button, Checkbox } from '../ui/primitives'
import { Choice, Section } from '../onboarding/ui'

/** A service folded to its name, keywords and a short summary; the arrow opens everything below. */
export function FoldCard({ name, keywords, summary, startOpen = false, children }: { name: string; keywords: string[]; summary: ReactNode; startOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen)
  return (
    <section className="rounded-xl border border-line bg-white shadow-sm">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`${name}: ${open ? 'hide' : 'show'} details`} className={cn('flex w-full items-start gap-3 px-5 py-4 text-left hover:bg-canvas', open ? 'rounded-t-xl border-b border-line' : 'rounded-xl')}>
        <ChevronDown className={cn('mt-0.5 size-6 shrink-0 text-ink transition', !open && '-rotate-90')} />
        <span className="min-w-0 flex-1">
          <span className="block text-[18px] font-semibold text-ink">{name}</span>
          <span className="mt-0.5 block text-[15px] break-words text-ink">
            <b className="font-semibold">Keywords:</b> {keywords.join(', ') || 'None chosen'}
          </span>
          <span className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[15px] text-ink">{summary}</span>
        </span>
      </button>
      {/* Stays in place when folded, so nothing typed is lost */}
      <div hidden={!open}>{children}</div>
    </section>
  )
}
/** The summary in the onboarding */
export const mapSummary = (category: string, priority: string, areas: number) => (
  <>
    <span>{category || 'No category yet'}</span>
    <span><b>{priority === 'high' ? 'High' : 'Normal'}</b> priority</span>
    <span><b>{areas}</b> area{areas === 1 ? '' : 's'}</span>
  </>
)

/** One service of the content map: what the arrow of its FoldCard opens */
export function MapCard(p: {
  title: string // the service, for screen readers: FoldCard shows it
  keywords: string[]
  services: string[]
  category: string
  categories: string[]
  priority: 'high' | 'normal'
  areas: string[]
  picked: string[]
  locked: boolean
  onCategory: (x: string) => void
  onPriority: (x: 'high' | 'normal') => void
  onArea: (area: string, on: boolean) => void
  right?: ReactNode // next to the title
  addArea?: ReactNode // under the areas
  children?: ReactNode // more of this service, under its details
}) {
  return (
    <Section title="Details" right={p.right} className="rounded-t-none border-0 shadow-none">
      <dl className="grid gap-x-8 gap-y-4 md:grid-cols-2">
        <div>
          <dt className="text-[15px] font-semibold text-ink">Keywords</dt>
          <dd className="mt-1 text-[15px] break-words text-ink">{p.keywords.join(', ') || 'None chosen'}</dd>
        </div>
        <div>
          <dt className="text-[15px] font-semibold text-ink">Services</dt>
          <dd className="mt-1 text-[15px] text-ink">{p.services.join(', ') || 'Not set'}</dd>
        </div>
        <div>
          <dt className="text-[15px] font-semibold text-ink">Google category</dt>
          <dd className="mt-1">
            <select value={p.category} disabled={p.locked} onChange={(e) => p.onCategory(e.target.value)} aria-label={`Category for ${p.title}`} className="h-10 max-w-full rounded-lg border border-line bg-white px-3 text-[15px]">
              {p.categories.map((x) => (
                <option key={x} value={x}>
                  {x || 'Choose…'}
                </option>
              ))}
            </select>
          </dd>
        </div>
        <div>
          <dt className="text-[15px] font-semibold text-ink">Priority</dt>
          <dd className="mt-1">
            <Choice label={`${p.title} priority`} value={p.priority} disabled={p.locked} options={[['high', 'High'], ['normal', 'Normal']]} onChange={p.onPriority} />
          </dd>
        </div>
        <div className="md:col-span-2">
          <dt className="text-[15px] font-semibold text-ink">Target areas</dt>
          <dd className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
            {p.areas.map((a) => (
              <Checkbox key={a} checked={p.picked.includes(a)} onChange={(on) => !p.locked && p.onArea(a, on)} label={a} />
            ))}
          </dd>
          {p.addArea}
        </div>
      </dl>
      {p.children}
    </Section>
  )
}
/** A service that is in the map from before, but has no chosen keyword any more */
export function NoKeyword({ was, onRemove, children }: { was: string[]; onRemove?: () => void; children?: ReactNode }) {
  return (
    <div className="mt-5 rounded-lg bg-canvas px-4 py-3 text-[15px] text-ink ring-1 ring-line">
      <p>
        No keyword chosen for this service yet. Used until then: <b>{was.join(', ')}</b>
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {children}
        {onRemove && (
          <Button variant="outline" onClick={() => window.confirm('Remove this service from the content map? Its facts, questions and proof are deleted, and its page on a Local Octo website too.') && onRemove()}>
            Remove from the map
          </Button>
        )}
      </div>
    </div>
  )
}
