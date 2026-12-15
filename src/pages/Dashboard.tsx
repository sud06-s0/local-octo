// src/pages/Dashboard.tsx
import { useState } from 'react'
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
import { LINK_ORIGIN } from '../lib/links'
import { useReviewSlug } from '../components/ReviewSlugField'
import { BusinessDetailsModal } from '../components/BusinessOverview'

export default function Dashboard() {
  const { state, publicKey } = useStore()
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

  // 5-star reviews needed to lift the average to 4.9
  const ratingSum = avg * totalReviews
  const toNext = avg >= 4.9 ? null : Math.ceil((4.9 * totalReviews - ratingSum) / 0.1)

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
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
      <div className="min-w-0 space-y-6">
        {/* Recent work (the business header, performance and Review History are on the Reviews page) */}
        <RecentAutomations title="Recent work" />
        {/* What is waiting on you, across all businesses */}
        <MyTasks />
      </div>

      <BusinessDetailsModal open={detailsOpen} onClose={() => setDetailsOpen(false)} />

      {/* Google reviews summary */}
      <Card className="h-fit p-6">
        <h2 className="text-lg font-semibold">Google Reviews</h2>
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
        <div className="text-center">
          <p className="font-medium">{avg >= 4.8 ? 'Maintain Excellence' : 'Room to Grow'}</p>
          <p className="mt-1.5 text-xs text-muted">
            {avg >= 4.8 ? 'Keep getting 5-star reviews to maintain your perfect score!' : 'Send more review requests to lift your average rating.'}
          </p>
        </div>
        <div className="my-6 h-px bg-line" />

        <p className="text-center text-sm text-muted">
          {toNext === null ? `You're at ${avg.toFixed(1)} stars! 🎉` : `${toNext} more 5-star reviews to reach 4.9`}
        </p>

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
    </div>
    </>
  )
}
