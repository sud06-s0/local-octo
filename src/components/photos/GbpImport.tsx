// src/components/photos/GbpImport.tsx
// Import photos that are already on the business's Google Business Profile into the photo library.
// Newest first, never the same photo twice; you choose how many per import.

import { useEffect, useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { Link } from 'react-router'
import { Button, Checkbox } from '../ui/primitives'
import { useToast } from '../ui/Toast'
import { functionsBase, supabase } from '../../lib/supabase'

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } }
  const res = await fetch(`${functionsBase}/photo-upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token ?? ''}` },
    body: JSON.stringify(body),
  })
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(out?.error ?? 'Request failed')
  return out as T
}

export function GbpImport({ businessId, onImported }: { businessId: string; onImported: () => void }) {
  const toast = useToast()
  const [info, setInfo] = useState<{ owner: number; customers: number; imported: number } | null>(null)
  const [error, setError] = useState('')
  const [limit, setLimit] = useState(10)
  const [customers, setCustomers] = useState(false)
  const [skipLogo, setSkipLogo] = useState(true)
  const [busy, setBusy] = useState(false)

  const loadInfo = () =>
    call<{ owner: number; customers: number; imported: number }>({ action: 'gbp-info', businessId })
      .then((i) => (setInfo(i), setError('')))
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not reach Google'))

  useEffect(() => {
    setInfo(null)
    setError('')
    void loadInfo()
  }, [businessId]) // eslint-disable-line react-hooks/exhaustive-deps

  const run = async () => {
    setBusy(true)
    try {
      const r = await call<{ imported: number; failed: number; remaining: number }>({ action: 'gbp-import', businessId, limit, customers, skipLogo })
      if (r.imported) onImported()
      toast(
        r.imported
          ? `Imported ${r.imported} photo${r.imported === 1 ? '' : 's'}${r.remaining ? ` · ${r.remaining} more available` : ''}${r.failed ? ` · ${r.failed} could not be copied` : ''}`
          : r.failed
            ? `${r.failed} photo${r.failed === 1 ? '' : 's'} could not be copied`
            : 'No new photos on the Google profile',
        r.imported ? 'success' : 'error',
      )
      void loadInfo()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Import failed', 'error')
    } finally {
      setBusy(false)
    }
  }

  if (error)
    return (
      <div className="rounded-lg bg-canvas p-4 text-sm text-muted ring-1 ring-line">
        {error}{' '}
        {/Integrations/.test(error) && (
          <Link to="/settings/integrations" className="font-medium text-brand-800 hover:underline">
            Open Integrations
          </Link>
        )}
      </div>
    )

  return (
    <div className="space-y-4">
      <p className="text-[15px] text-muted">
        Copy photos that are already on the Google Business Profile into this library. Newest first, and a photo is never imported twice.
      </p>
      {info ? (
        <div className="grid gap-3 sm:grid-cols-3">
          {(
            [
              ['Your photos on Google', info.owner],
              ['Customer photos on Google', info.customers],
              ['Already imported', info.imported],
            ] as const
          ).map(([label, n]) => (
            <div key={label} className="rounded-lg bg-canvas p-3 ring-1 ring-line">
              <p className="text-sm text-muted">{label}</p>
              <p className="text-2xl font-semibold text-ink">{n.toLocaleString('en-IN')}</p>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex h-20 items-center justify-center">
          <Loader2 className="size-5 animate-spin text-brand-700" />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <label className="flex items-center gap-2 text-[15px] text-ink">
          How many
          <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} className="rounded-lg border border-line bg-white px-3 py-2 text-sm">
            {[5, 10, 20, 30, 50].map((n) => (
              <option key={n} value={n}>
                {n} newest
              </option>
            ))}
          </select>
        </label>
        <Checkbox checked={customers} onChange={setCustomers} label="Include customer photos" />
        <Checkbox checked={skipLogo} onChange={setSkipLogo} label="Skip logo and profile picture" />
      </div>
      <div className="flex justify-end">
        <Button icon={busy ? Loader2 : Download} onClick={run} disabled={busy || !info}>
          {busy ? 'Importing…' : 'Import photos'}
        </Button>
      </div>
    </div>
  )
}
