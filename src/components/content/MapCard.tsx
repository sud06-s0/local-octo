// src/components/content/MapCard.tsx
// One service of the content map: its keywords, services, Google category, priority and areas. The same card in the
// onboarding (screen 7) and on the Content Map page.
import type { ReactNode } from 'react'
import { Button, Checkbox } from '../ui/primitives'
import { Choice, Section } from '../onboarding/ui'

/** One service of the content map */
export function MapCard(p: {
  title: string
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
    <Section title={p.title} right={p.right}>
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
    <div className="mt-5 rounded-lg bg-amber-50 px-4 py-3 text-[15px] text-amber-950 ring-1 ring-amber-300">
      <p>
        No keyword is chosen for this service. Until you choose one or remove the service, posts and blogs still use the old one: <b>{was.join(', ')}</b>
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
