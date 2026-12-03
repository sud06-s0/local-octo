// src/components/photos/MoveToR2.tsx
// One-time move of a business's existing files (photos, SEO copies, post images, videos, logos) from Supabase Storage
// to Cloudflare R2. Hidden when nothing is left to move or R2 isn't set up.

import { useEffect, useState } from 'react'
import { CloudUpload, Loader2 } from 'lucide-react'
import { Button, Card } from '../ui/primitives'
import { invokeFn } from '../../lib/supabase'
import { useToast } from '../ui/Toast'

interface Status {
  enabled: boolean
  remaining: number
}

export function MoveToR2({ businessId, onMoved }: { businessId: string; onMoved?: () => void }) {
  const toast = useToast()
  const [status, setStatus] = useState<Status | null>(null)
  const [moving, setMoving] = useState(false)
  const [moved, setMoved] = useState(0)

  useEffect(() => {
    let off = false
    setStatus(null)
    invokeFn<Status>('storage', { action: 'migrate-status', businessId })
      .then((s) => !off && setStatus(s))
      .catch(() => !off && setStatus(null))
    return () => {
      off = true
    }
  }, [businessId])

  if (!status?.enabled || (!status.remaining && !moving)) return null

  const start = async () => {
    setMoving(true)
    setMoved(0)
    let total = 0
    let failedRounds = 0
    try {
      for (;;) {
        const r = await invokeFn<{ moved: number; failed: number; remaining: number }>('storage', { action: 'migrate', businessId })
        total += r.moved
        setMoved(total)
        setStatus({ enabled: true, remaining: r.remaining })
        if (!r.remaining) break
        if (!r.moved) {
          if (++failedRounds >= 2) {
            toast(`${r.remaining} files could not be moved. Check the storage function logs.`, 'error')
            break
          }
        } else failedRounds = 0
      }
      if (total) toast(`Moved ${total} files to Cloudflare`)
      onMoved?.()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Move failed', 'error')
    } finally {
      setMoving(false)
    }
  }

  return (
    <Card className="mb-6 flex flex-wrap items-center justify-between gap-3 border-amber-200 bg-amber-50 p-4">
      <div>
        <p className="font-medium text-ink">{status.remaining} files are still stored in Supabase</p>
        <p className="text-sm text-muted">
          {moving ? `Moving… ${moved} done` : 'Move them to Cloudflare to free Supabase space. Links on posts, widgets and the website are updated automatically.'}
        </p>
      </div>
      <Button icon={moving ? Loader2 : CloudUpload} disabled={moving} onClick={start}>
        {moving ? 'Moving…' : 'Move to Cloudflare'}
      </Button>
    </Card>
  )
}
