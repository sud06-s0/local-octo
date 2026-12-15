// src/pages/Dashboard.tsx
import { useEffect, useState } from 'react'
import { Copy, ExternalLink, Star } from 'lucide-react'
import { Button, Card, Stars } from '../components/ui/primitives'
import { GoogleG } from '../components/ui/BrandIcons'
import { useStore } from '../store/AppStore'
import { useAuth } from '../store/AuthProvider'
import { ReviewQrButton } from '../components/ReviewQr'
import { RecentAutomations } from '../components/RecentAutomations'
import { MyTasks } from '../components/MyTasks'
import { useToast } from '../components/ui/Toast'
import { copyText } from '../lib/utils'
import { db, isLive } from '../lib/supabase'
import { LINK_ORIGIN } from '../lib/links'
import { useReviewSlug } from '../components/ReviewSlugField'
import { BusinessDetailsModal } from '../components/BusinessOverview'

export default function Dashboard() {
  const { state, publicKey, activeBusinessId } = useStore()
  const { user } = useAuth()
  // Link to share / put in the QR code: the business-name link (give-review.com/<name>), else the short review link
  // once its code is set, else the long public link
  const [slug] = useReviewSlug()
  const shareLink = slug
    ? `${LINK_ORIGIN}/${slug}`
    : state.settings.business.shortCode
    ? `${LINK_ORIGIN}/r?t=${state.settings.business.shortCode}`
    : publicKey
      ? `${LINK_ORIGIN}/review?b=${publicKey}`
      : state.settings.business.reviewLink
  const toast = useToast()
  const { reviews, settings } = state
  const [detailsOpen, setDetailsOpen] = useState(false)

  // Google's own totals when imported (Places API), otherwise what's stored here
  const storedAvg = reviews.length ? reviews.reduce((n, r) => n + r.rating, 0) / reviews.length : 0
  const avg = settings.business.googleRating ?? storedAvg
  const totalReviews = settings.business.googleReviewCount ?? reviews.length

  // Google reviews left since the business was added (onboarded) to Local Octo
  const [since, setSince] = useState<{ from: string; count: number } | null>(null)
  useEffect(() => {
    setSince(null)
    if (!isLive || !activeBusinessId) return
    let off = false
    ;(async () => {
      const { data: b } = await db().from('businesses').select('created_at').eq('id', activeBusinessId).maybeSingle()
      const from = String((b as { created_at?: string } | null)?.created_at ?? '')
      if (!from) return
      const { count } = await db().from('reviews').select('id', { count: 'exact', head: true }).eq('business_id', activeBusinessId).gte('review_created_at', from)
      if (!off) setSince({ from, count: count ?? 0 })
    })().catch(() => null)
    return () => {
      off = true
    }
    // reviews.length: count again after a Google sync
  }, [activeBusinessId, reviews.length])

  return (
    <>
    <div className="relative mb-6 overflow-hidden rounded-xl bg-success px-6 py-7 text-white sm:px-8">
      <p className="text-[15px] text-white/90">
        Relax <span className="font-semibold text-white">{user.name.split(' ')[0] || 'there'}</span>
      </p>
      <p className="mt-1 text-[26px] font-semibold tracking-tight">We've got it covered!</p>
      <div className="pointer-events-none absolute right-6 top-1/2 hidden -translate-y-1/2 items-center gap-1 sm:flex" aria-hidden>
        {[0, 1, 2, 3, 4].map((i) => (
          <Star key={i} className="size-7 fill-amber-300 text-amber-300 drop-shadow" />
        ))}
      </div>
    </div>
    {/* Side by side when there is room (inside the Reviews menu), else the Google card first, then Recent work and My Tasks */}
    <div className="@container"><div className="grid gap-6 @4xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="min-w-0 space-y-6">
        {/* Recent work (the business header, performance and Review History are on the Reviews page) */}
        <RecentAutomations title="Recent work" />
        {/* What is waiting on you, across all businesses */}
        <MyTasks />
      </div>

      <BusinessDetailsModal open={detailsOpen} onClose={() => setDetailsOpen(false)} />

      {/* Google reviews summary */}
      <Card className="order-first h-fit p-6 @4xl:order-none">
        {/* Business name and address (centred) */}
        <div className="text-center">
          <h2 className="text-lg font-bold text-ink">{settings.business.name}</h2>
          {settings.business.address && <p className="mt-1 text-sm text-ink/70">{settings.business.address}</p>}
        </div>
        <div className="mt-8 flex flex-col items-center text-center">
          <span className="flex size-14 items-center justify-center rounded-full bg-canvas">
            <GoogleG className="size-7" />
          </span>
          <p className="mt-4">
            <span className="text-4xl font-bold">{avg.toFixed(1)}</span>
            <span className="ml-1 text-muted">/ 5</span>
          </p>
          <Stars rating={avg} size={24} className="mt-1" />
          <p className="mt-2 text-sm text-muted">{totalReviews} Google reviews</p>
        </div>

        <div className="my-6 h-px bg-line" />
        {/* New Google reviews since the business was added to Local Octo */}
        <div className="text-center">
          <p className="text-sm font-medium text-ink/75">Reviews added since onboarding</p>
          <p className="mt-1 text-4xl font-bold text-brand-800">{since ? since.count.toLocaleString('en-IN') : '—'}</p>
          {since && <p className="mt-1 text-sm text-muted">Since {new Date(since.from).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</p>}
        </div>

        <div className="mt-8 space-y-2.5">
          <a
            href={settings.business.mapsUrl}
            target="_blank"
            rel="noreferrer"
            className="flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-line bg-white text-sm font-medium hover:bg-canvas"
          >
            <ExternalLink className="size-4" /> View on Google Maps
          </a>
          <Button
            variant="outline"
            icon={Copy}
            className="w-full"
            onClick={async () => toast((await copyText(shareLink)) ? 'Review link copied' : 'Could not copy link', 'success')}
          >
            Copy Review Link
          </Button>
          <ReviewQrButton link={shareLink} onNeedShortLink={() => setDetailsOpen(true)} />
        </div>
      </Card>
    </div></div>
    </>
  )
}
