// src/components/master/PartMeters.tsx
// Business page: a metre for each part of the Master dashboard (share of steps done), for the business that's open.
// Content Map is left out: the page already has its own metre for it.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Card } from '../ui/primitives'
import { Gauge } from '../ui/Gauge'
import { cn } from '../../lib/utils'
import { errText, ops, type ClientBoard } from '../../lib/ops'
import { countPart, summary, TEXT } from './parts'

const COLORS = ['#9b30d9', '#7c3aed', '#d61fd6']
const WAIT = ['Onboarding', 'Activation', 'Growth', 'Optimisation', 'Communication', 'Weekly system check']

export function PartMeters({ businessId }: { businessId: string }) {
  const [board, setBoard] = useState<ClientBoard | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let off = false
    ops<ClientBoard>('client', { businessId })
      .then((b) => !off && setBoard(b))
      .catch((e) => !off && setError(errText(e)))
    return () => {
      off = true
    }
  }, [businessId])

  if (error) return <p className="rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200 md:col-span-full">Master dashboard metres: {error}</p>
  const parts = board ? board.sections.filter((s) => s.key !== 'content_map').map((s) => ({ key: s.key, title: s.title, count: countPart(board, s.key) })) : WAIT.map((title) => ({ key: title, title, count: null }))

  return parts.map(({ key, title, count }, i) => {
    const x = count && summary(count)
    return (
      <Card key={key} className="flex flex-col p-5">
        <p className="text-lg font-semibold text-ink">{title}</p>
        <p className="mt-1 text-muted">
          {!count ? 'Checking…' : !count.total ? 'No steps' : (
            <>
              {count.done} of {count.total} done
              {x && x.text !== 'Done' && !x.text.endsWith('to do') && <span className={cn('font-medium', TEXT[x.tone])}> · {x.text}</span>}
            </>
          )}
        </p>
        <div className="my-5">
          <Gauge value={count?.total ? Math.round((count.done / count.total) * 100) : null} color={COLORS[i % 3]} />
        </div>
        <Link aria-label={`See steps: ${title}`} to={`/master/${businessId}${count ? `?part=${key}` : ''}`} className="mx-auto mt-auto inline-flex h-11 w-full max-w-72 items-center justify-center rounded-lg border border-brand-700 font-medium text-brand-800 hover:bg-brand-50">
          See steps
        </Link>
      </Card>
    )
  })
}
