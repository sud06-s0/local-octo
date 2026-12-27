// src/components/master/StatusBoard.tsx
// Business steps: the data of a step (Weekly system check, Communication): how many are Done, Pending and WIP, and the list.
import type { ReactNode } from 'react'
import { Card } from '../ui/primitives'
import { cn } from '../../lib/utils'

export type State = 'done' | 'pending' | 'wip' | 'failed'
export interface BoardRow {
  id: string
  title: string
  at: string | null
  state: State
  note?: string
  /** A button at the end of the row */
  action?: ReactNode
}
const WORD: Record<State, string> = { done: 'Done', pending: 'Pending', wip: 'WIP', failed: 'Failed' }
const NUMBER: Record<State, string> = { done: 'text-emerald-700', pending: 'text-ink', wip: 'text-amber-800', failed: 'text-red-700' }
const CHIP: Record<State, string> = { done: 'bg-emerald-50 text-emerald-700', pending: 'bg-gray-100 text-ink', wip: 'bg-amber-50 text-amber-800', failed: 'bg-red-50 text-red-700' }
export const day = (t: string | number) => new Date(t).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })

export function StatusBoard({ rows: all, title, sub, empty }: { rows: BoardRow[]; title: string; sub: string; empty: string }) {
  const rows = [...all].sort((x, y) => String(x.at ?? '').localeCompare(String(y.at ?? '')))
  const n = (s: State) => rows.filter((r) => r.state === s).length
  // Failed shows only when something failed
  const boxes: State[] = n('failed') ? ['done', 'pending', 'wip', 'failed'] : ['done', 'pending', 'wip']
  return (
    <>
      <div className={cn('grid gap-4', boxes.length === 4 ? 'grid-cols-2 xl:grid-cols-4' : 'grid-cols-3')}>
        {boxes.map((s) => (
          <Card key={s} className="px-5 py-4">
            <p className={cn('text-[30px] font-semibold leading-tight', NUMBER[s])}>{n(s)}</p>
            <p className="text-[16px] font-medium text-ink">{WORD[s]}</p>
          </Card>
        ))}
      </div>
      <Card className="overflow-hidden p-0">
        <p className="px-5 py-4 text-[17px] font-semibold text-ink">
          {title} <span className="ml-1 text-[15px] font-normal text-muted">{sub}</span>
        </p>
        {!rows.length && <p className="border-t border-line px-5 py-6 text-[16px] text-muted">{empty}</p>}
        {rows.map((r) => (
          <div key={r.id} className="flex items-start justify-between gap-4 border-t border-line px-5 py-3.5">
            <div className="min-w-0">
              <p className="break-words text-[16px] text-ink">{r.title}</p>
              {r.note && <p className="mt-0.5 break-words text-[15px] text-muted">{r.note}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {r.action}
              <span className={cn('rounded-md px-2.5 py-1 text-[15px] font-medium', CHIP[r.state])}>{WORD[r.state]}</span>
            </div>
          </div>
        ))}
      </Card>
    </>
  )
}
