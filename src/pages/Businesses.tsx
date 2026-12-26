// src/pages/Businesses.tsx
// All businesses this login can open, as cards: logo (from post/video settings), Google rating, name, address and
// View details (switches to that business and opens its Business page). Search by name or address.
// Businesses added by clients through an invite link appear here: the list re-checks on open, when the tab is focused
// again and with Sync. One whose onboarding isn't done (profile_settings.setupPending) is marked New, listed first,
// and its button starts the onboarding (/setup).
// Add a business opens the same dialog as the top bar (TopBar listens for the 'lo:add-business' event).
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { Loader2, MapPin, Plus, RefreshCw, Search, Sparkles, X } from 'lucide-react'
import { Button, Card, Stars } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { useAuth } from '../store/AuthProvider'
import { useToast } from '../components/ui/Toast'
import { db } from '../lib/supabase'
import { cn } from '../lib/utils'

interface Row {
  id: string
  name: string
  address: string
  google_rating: number | null
  google_review_count: number | null
  post_settings: { logoUrl?: string } | null
  video_settings: { logoUrl?: string } | null
  profile_settings: { setupPending?: boolean; setupScreen?: number } | null
  created_at: string
}

export default function Businesses() {
  const { businesses, switchBusiness, refreshBusinesses } = useStore()
  const toast = useToast()
  const [syncing, setSyncing] = useState(false)
  const { isAgency, canOnboard, access } = useAuth()
  const navigate = useNavigate()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [q, setQ] = useState('')
  const [broken, setBroken] = useState<Set<string>>(new Set()) // logos that failed to load

  useEffect(() => {
    const ids = businesses.map((b) => b.id)
    if (!ids.length) return setRows([])
    db()
      .from('businesses')
      .select('id, name, address, google_rating, google_review_count, post_settings, video_settings, profile_settings, created_at')
      .in('id', ids)
      .order('name')
      .then(({ data }) => setRows((data ?? []) as Row[]))
  }, [businesses])

  // Businesses added since this page was loaded (e.g. a client finished an invite link): re-check on open and when
  // the tab comes back into focus
  const sync = async (manual = false) => {
    if (manual) setSyncing(true)
    try {
      const before = businesses.length
      const list = await refreshBusinesses()
      if (manual) toast(list.length > before ? `${list.length - before} new business${list.length - before === 1 ? '' : 'es'} added` : 'Up to date — no new businesses')
    } catch (e) {
      if (manual) toast(e instanceof Error ? e.message : 'Could not sync', 'error')
    } finally {
      if (manual) setSyncing(false)
    }
  }
  useEffect(() => {
    void sync()
    const onFocus = () => document.visibilityState === 'visible' && void sync()
    document.addEventListener('visibilitychange', onFocus)
    return () => document.removeEventListener('visibilitychange', onFocus)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Onboarding: the agency and "All businesses" logins; other client logins just open the business
  const pending = (r: Row) => canOnboard && r.profile_settings?.setupPending === true
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    return (rows ?? [])
      .filter((r) => !t || r.name.toLowerCase().includes(t) || (r.address ?? '').toLowerCase().includes(t))
      .sort((a, b) => Number(pending(b)) - Number(pending(a)) || (pending(a) ? b.created_at.localeCompare(a.created_at) : 0))
  }, [rows, q, canOnboard])

  const open = async (r: Row) => {
    await switchBusiness(r.id)
    // a new business starts its onboarding (agency); a client login without the Business screen goes to its Dashboard
    navigate(pending(r) ? '/setup' : isAgency || access('business') !== 'hide' ? '/business' : '/dashboard')
  }

  return (
    <div className="w-full">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[26px] font-medium tracking-tight text-ink">Businesses</h1>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" className="h-10 w-64 rounded-lg border border-line bg-white pl-9 pr-8 text-sm outline-none focus:border-brand-600" />
            {q && (
              <button type="button" onClick={() => setQ('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink">
                <X className="size-4" />
              </button>
            )}
          </div>
          <Button variant="outline" icon={syncing ? Loader2 : RefreshCw} disabled={syncing} onClick={() => sync(true)} title="Show businesses clients added through an invite link">
            Sync
          </Button>
          {isAgency && (
            <Button icon={Plus} onClick={() => window.dispatchEvent(new Event('lo:add-business'))}>
              Add a business
            </Button>
          )}
        </div>
      </div>

      {!rows ? (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="h-56 animate-pulse rounded-xl bg-white" />
          ))}
        </div>
      ) : !shown.length ? (
        <p className="py-10 text-center text-sm text-muted">{q ? 'No business matches that search.' : 'No businesses yet.'}</p>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
          {shown.map((r) => {
            const logo = broken.has(r.id) ? '' : r.post_settings?.logoUrl || r.video_settings?.logoUrl
            const rating = r.google_rating != null ? Number(r.google_rating) : null
            return (
              <Card key={r.id} className={cn('flex flex-col p-4', pending(r) && 'ring-2 ring-brand-300')}>
                {pending(r) && (
                  <span className="mb-3 inline-flex w-fit items-center gap-1 rounded-full bg-brand-100 px-2.5 py-1 text-sm font-semibold text-brand-900">
                    <Sparkles className="size-3.5" /> {(r.profile_settings?.setupScreen ?? 1) > 1 ? `Onboarding stopped at screen ${r.profile_settings!.setupScreen} of 9` : 'New — onboarding not done'}
                  </span>
                )}
                {/* Logos are often wide: a wide box so they stay readable; the first letter when there's none or it fails to load */}
                <div className={cn('flex h-14 items-center justify-center overflow-hidden border border-line bg-white', logo ? 'w-32 rounded-lg' : 'w-14 rounded-full')}>
                  {logo ? (
                    <img
                      src={logo}
                      alt={r.name}
                      className="size-full object-contain p-1.5"
                      onError={() => setBroken((cur) => new Set(cur).add(r.id))}
                    />
                  ) : (
                    <span className="text-lg font-semibold text-brand-700">{r.name.slice(0, 1)}</span>
                  )}
                </div>
                {rating != null ? (
                  <p className="mt-3 flex items-center gap-2 text-sm font-medium text-ink">
                    <Stars rating={rating} size={15} /> {rating.toFixed(1)}
                    {r.google_review_count != null && <span className="font-normal text-muted">({r.google_review_count})</span>}
                  </p>
                ) : (
                  <p className="mt-3 text-sm text-muted">No Google rating yet</p>
                )}
                <p className="mt-2 font-semibold text-ink">{r.name}</p>
                {r.address && (
                  <p className="mt-1 mb-4 flex gap-1.5 text-sm text-muted">
                    <MapPin className="mt-0.5 size-3.5 shrink-0" /> {r.address}
                  </p>
                )}
                <div className="mt-auto border-t border-line pt-3 text-right">
                  {pending(r) ? (
                    <button type="button" onClick={() => open(r)} className="mt-1 inline-flex items-center gap-1 rounded-lg bg-brand-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-800">
                      <Sparkles className="size-4" /> {(r.profile_settings?.setupScreen ?? 1) > 1 ? 'Continue onboarding' : 'Start onboarding'}
                    </button>
                  ) : (
                    <button type="button" onClick={() => open(r)} className="mt-1 text-sm font-medium text-brand-800 hover:underline">
                      View details
                    </button>
                  )}
                </div>
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}
