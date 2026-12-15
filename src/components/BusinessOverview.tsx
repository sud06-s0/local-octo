// src/components/BusinessOverview.tsx
// The business header (name, address, last 30 days performance, review requests this month) and the Review History
// chart — shown on the Reviews page. BusinessDetailsModal (edit name, address, review links, review link name) is
// shared with the Dashboard (Copy Review Link / QR code).
import { useEffect, useMemo, useState } from 'react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ChartColumn, Mail, MapPin, MousePointerClick, Pencil, SquarePen, Star, UserPlus, type LucideIcon } from 'lucide-react'
import { Button, Card, EmptyState, LabeledDivider, UnderlineHeading } from './ui/primitives'
import { useStore } from '../store/AppStore'
import { Modal } from './ui/Modal'
import { BusinessDetailsForm, businessDetailsValid, type BusinessDetails } from './BusinessDetailsForm'
import { GoogleLinkBox } from './GoogleConnectCard'
import { useToast } from './ui/Toast'
import { cn } from '../lib/utils'
import { brand } from '../config/brand'
import { ReviewSlugField, savePendingReviewSlug } from './ReviewSlugField'

type Range = '7d' | '30d' | 'all'
const DAY = 86_400_000

function withinDays(iso: string | null, days: number) {
  return !!iso && Date.now() - new Date(iso).getTime() <= days * DAY
}

function StatTile({ label, value, icon: Icon }: { label: string; value: number; icon: LucideIcon }) {
  return (
    <div className="rounded-lg bg-canvas p-4">
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-ink/80">{label}</span>
        <Icon className="size-4 shrink-0 text-brand-600" />
      </div>
      <p className="mt-3 text-[22px] font-semibold text-ink">{value}</p>
    </div>
  )
}

/** Edit business details (Google link, name, address, review links, review link name). */
export function BusinessDetailsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { state, updateSettings, activeBusinessId } = useStore()
  const toast = useToast()
  const b = state.settings.business
  const [details, setDetails] = useState<BusinessDetails>(b)
  // Fresh values each time it opens; linking a Google business while it's open fills its details too
  useEffect(() => {
    if (open) setDetails(b)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, b.placeId, b.reviewLink, b.mapsUrl, b.address, b.name])
  const setDetailsOpen = (v: boolean) => !v && onClose()
  const detailsOpen = open
  return (
      <Modal
        open={detailsOpen}
        onClose={() => setDetailsOpen(false)}
        title="Business details"
        footer={
          <>
            <Button variant="outline" onClick={() => setDetailsOpen(false)}>Cancel</Button>
            <Button
              disabled={!businessDetailsValid(details)}
              onClick={async () => {
                await updateSettings('business', {
                  name: details.name.trim(),
                  address: details.address.trim(),
                  reviewLink: details.reviewLink.trim(),
                  mapsUrl: details.mapsUrl.trim(),
                })
                // The review link name typed in the dialog is saved too (not only with its own Set button)
                const slugErr = await savePendingReviewSlug(activeBusinessId)
                if (slugErr) return toast(slugErr, 'error')
                setDetailsOpen(false)
                toast('Business details saved')
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <BusinessDetailsForm value={details} onChange={setDetails} top={<GoogleLinkBox />} />
        <ReviewSlugField />
      </Modal>
  )
}

/** Business header + last 30 days performance + review requests this month, and the Review History chart. */
export function BusinessOverview() {
  const { state, requestsThisMonth } = useStore()
  const { reviews, contacts, settings } = state
  const [range, setRange] = useState<Range>('30d')
  const [detailsOpen, setDetailsOpen] = useState(false)

  const stats = useMemo(
    () => ({
      newReviews: reviews.filter((r) => withinDays(r.createdAt, 30)).length,
      updated: 0, // TODO: from Google Business Profile API (edited reviews)
      clicks: contacts.filter((c) => (c.status === 'clicked' || c.status === 'reviewed') && withinDays(c.lastSentAt, 30)).length,
      requests: contacts.filter((c) => withinDays(c.lastSentAt, 30)).reduce((n, c) => n + c.requestsSent, 0),
      added: contacts.filter((c) => withinDays(c.addedAt, 30)).length,
    }),
    [reviews, contacts],
  )

  const chartData = useMemo(() => {
    const days = range === '7d' ? 7 : range === '30d' ? 30 : null
    const inRange = reviews.filter((r) => (days ? withinDays(r.createdAt, days) : true))
    const dayKey = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
    if (days) {
      // Every day of the range, with the running total of new reviews (0 on days before the first one)
      if (!inRange.length) return []
      const perDay = new Map<string, number>()
      for (const r of inRange) perDay.set(dayKey(new Date(r.createdAt)), (perDay.get(dayKey(new Date(r.createdAt))) ?? 0) + 1)
      const out: { label: string; count: number }[] = []
      let total = 0
      for (let i = days - 1; i >= 0; i--) {
        const d = new Date(Date.now() - i * 86_400_000)
        total += perDay.get(dayKey(d)) ?? 0
        out.push({ label: dayKey(d), count: total })
      }
      return out
    }
    if (inRange.length < 2) return []
    // All time: by month
    const buckets = new Map<string, number>()
    const sorted = [...inRange].sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt))
    let total = 0
    for (const r of sorted) {
      total += 1
      buckets.set(new Date(r.createdAt).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }), total)
    }
    return [...buckets.entries()].map(([label, count]) => ({ label, count }))
  }, [reviews, range])

  return (
    <div className="space-y-6">
        {/* Business + performance */}
        <Card className="@container p-5 sm:p-7">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-[28px] font-semibold tracking-tight sm:text-[30px]">
              <UnderlineHeading>{settings.business.name}</UnderlineHeading>
            </h1>
            <button
              onClick={() => setDetailsOpen(true)}
              className="rounded-md p-1.5 text-muted hover:bg-canvas hover:text-ink"
              aria-label="Edit business details"
            >
              <Pencil className="size-4" />
            </button>
          </div>
          <p className="mt-3 flex items-start gap-2 text-[16px] text-ink/85">
            <MapPin className="mt-0.5 size-5 shrink-0" strokeWidth={1.75} />
            {settings.business.address || <span className="text-muted">Add your address</span>}
          </p>
          {!settings.business.reviewLink && (
            <div className="mt-4 space-y-2">
              {/* New business (e.g. made for a client): connect it with the Google login that manages it */}
              <p className="text-sm text-amber-800">
                <b>Connect your Google business to get started</b> — review requests are on hold until it's linked.
              </p>
              <GoogleLinkBox />
            </div>
          )}

          <div className="mt-7">
            <LabeledDivider label="Last 30 Days Performance" />
          </div>
          <div className="mt-5 grid grid-cols-2 gap-3 @lg:grid-cols-3 @3xl:grid-cols-5">
            <StatTile label="New Reviews" value={stats.newReviews} icon={Star} />
            <StatTile label="Updated Reviews" value={stats.updated} icon={SquarePen} />
            <StatTile label="Link Clicks" value={stats.clicks} icon={MousePointerClick} />
            <StatTile label="Requests Sent" value={stats.requests} icon={Mail} />
            <StatTile label="Contacts Added" value={stats.added} icon={UserPlus} />
          </div>

          {/* Monthly review-request allowance per channel: WhatsApp 500, SMS and Email 100 (first messages + follow-ups) */}
          {(() => {
            const limits = brand.monthlyLimits
            const month = new Date().toLocaleString('en-IN', { month: 'long' })
            const onCh = state.settings.messaging.channels ?? { whatsapp: true, sms: false, email: false }
            // Only the channels that are turned on
            const rows = (
              [
                { key: 'whatsapp', label: 'WhatsApp' },
                { key: 'sms', label: 'SMS' },
                { key: 'email', label: 'Email' },
              ] as const
            ).filter(({ key }) => onCh[key])
            if (rows.length === 0) return null
            return (
              <div className="mt-5 rounded-xl border border-line bg-canvas/60 p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-[15px] font-medium">Review requests this month</p>
                  <p className="text-xs text-muted">{rows.map(({ key, label }) => `${label} ${limits[key]}`).join(', ')} · first messages and follow-ups count · resets on the 1st</p>
                </div>
                <div className="mt-3 space-y-3">
                  {rows.map(({ key, label }) => {
                    const sent = requestsThisMonth[key]
                    const limit = limits[key]
                    const used = Math.min(sent, limit)
                    const full = sent >= limit
                    return (
                      <div key={key}>
                        <div className="flex items-baseline justify-between gap-2 text-sm">
                          <span className="font-medium">{label}</span>
                          <span>
                            <span className={cn('text-lg font-semibold', full ? 'text-amber-700' : 'text-brand-800')}>{used}</span>
                            <span className="text-muted"> of {limit}</span>
                          </span>
                        </div>
                        <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-black/[0.06]" role="progressbar" aria-valuenow={used} aria-valuemin={0} aria-valuemax={limit} aria-label={`${label} requests this month`}>
                          <div className={cn('h-full rounded-full transition-all', full ? 'bg-amber-500' : 'bg-brand-700')} style={{ width: `${(used / limit) * 100}%` }} />
                        </div>
                        {full && <p className="mt-1 text-xs text-amber-800">All {limit} used for {month}. {label} waits until the 1st; other channels still go out.</p>}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })()}
        </Card>

        {/* Review history */}
        <Card className="p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-medium">Review History</h2>
            <div className="flex items-center gap-1">
              {(['7d', '30d', 'all'] as Range[]).map((r) => (
                <button
                  key={r}
                  onClick={() => setRange(r)}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-sm transition',
                    range === r ? 'bg-brand-700 font-medium text-white' : 'text-muted hover:bg-canvas hover:text-ink',
                  )}
                >
                  {r === 'all' ? 'All' : r}
                </button>
              ))}
            </div>
          </div>

          {chartData.length === 0 ? (
            <EmptyState icon={ChartColumn} title="Not enough data yet" body="Keep collecting reviews to see trends over time" />
          ) : (
            <div className="mt-6 h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ left: -20, right: 8, top: 8 }}>
                  <defs>
                    <linearGradient id="loArea" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#9a4dff" stopOpacity={0.18} />
                      <stop offset="100%" stopColor="#9a4dff" stopOpacity={0.18} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="#f1edf9" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#625b78' }} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={24} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#625b78' }} tickLine={false} axisLine={false} />
                  <Tooltip
                    contentStyle={{ borderRadius: 10, border: '1px solid #e9e5f2', fontSize: 13 }}
                    formatter={(v) => [v, range === 'all' ? 'Total reviews' : 'New reviews so far']}
                  />
                  <Area type="stepAfter" dataKey="count" stroke="#9a4dff" strokeWidth={2.5} fill="url(#loArea)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
      <BusinessDetailsModal open={detailsOpen} onClose={() => setDetailsOpen(false)} />
    </div>
  )
}
