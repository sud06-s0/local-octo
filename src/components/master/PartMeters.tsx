// src/components/master/PartMeters.tsx
// Business page: a metre for each part of the Master dashboard (share of steps done), for the business that's open.
// Content Map is left out: the page already has its own metre for it.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Card } from '../ui/primitives'
import { Gauge } from '../ui/Gauge'
import { cn } from '../../lib/utils'
import { errText, ops, type ClientBoard } from '../../lib/ops'
import { countPart, summary, TEXT, type PartCount } from './parts'

const COLORS = ['#9b30d9', '#7c3aed', '#d61fd6']
/** Order of the boxes: these four, Content Map (order-2, Business page), weekly check, communication, Setup score (order-5) */
const FIRST = ['onboarding', 'activation', 'growth', 'optimisation']
const WAIT = Object.entries({ onboarding: 'Onboarding', activation: 'Activation', growth: 'Growth', optimisation: 'Optimisation', communication: 'Communication', weekly: 'Weekly system check' })

interface Part {
  key: string
  title: string
  count: PartCount | null
}
/** The numbers of the last visit (kept in this browser), shown at once while they are checked again */
const store = (id: string) => `lo.meters.${id}`
const lastSeen = (id: string): Part[] | null => {
  try {
    const v = JSON.parse(localStorage.getItem(store(id)) ?? 'null')
    return Array.isArray(v) && v.every((x) => x?.key && x.title && x.count) ? v : null
  } catch {
    return null
  }
}

export function PartMeters({ businessId }: { businessId: string }) {
  const [seen, setSeen] = useState<Part[] | null>(() => lastSeen(businessId))
  const [error, setError] = useState('')
  useEffect(() => {
    let off = false
    ops<ClientBoard>('client', { businessId })
      .then((b) => {
        if (off) return
        const now = b.sections.filter((s) => s.key !== 'content_map').map((s) => ({ key: s.key, title: s.title, count: countPart(b, s.key) }))
        setSeen(now)
        try {
          localStorage.setItem(store(businessId), JSON.stringify(now))
        } catch {
          /* no storage: loads normally next time */
        }
      })
      .catch((e) => !off && setError(errText(e)))
    return () => {
      off = true
    }
  }, [businessId])

  if (error) return <p className="rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200 order-1 sm:col-span-full">{error}</p>
  const parts: Part[] = seen ?? WAIT.map(([key, title]) => ({ key, title, count: null }))

  return parts.map(({ key, title, count }, i) => {
    const x = count && summary(count)
    return (
      <Card key={key} className={cn('flex flex-col p-5', FIRST.includes(key) ? 'order-1' : key === 'weekly' ? 'order-3' : 'order-4')}>
        <p className="text-lg font-semibold text-ink">{title}</p>
        <p className="mt-1 text-muted">
          {!count ? 'Checking…' : !count.total ? 'No steps' : (
            <>
              {Math.round((count.done / count.total) * 100)}%
              {x && x.text !== 'Done' && !x.text.endsWith('to do') && <span className={cn('font-medium', TEXT[x.tone])}> · {x.text}</span>}
            </>
          )}
        </p>
        <div className="my-5">
          <Gauge count={count?.total ? count : null} color={COLORS[i % 3]} />
        </div>
        <Link aria-label={`Open steps: ${title}`} to={`/business/steps/${key}`} className="mx-auto mt-auto inline-flex h-11 w-full max-w-72 items-center justify-center rounded-lg border border-brand-700 font-medium text-brand-800 hover:bg-brand-50">
          Open steps
        </Link>
      </Card>
    )
  })
}
