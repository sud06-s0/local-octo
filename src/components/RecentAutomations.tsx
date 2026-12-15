// src/components/RecentAutomations.tsx
// Dashboard "Recent automations": what the app has done for the business that's open, newest first —
// posts published, images uploaded to Google, videos posted, review replies posted, FAQs generated.
// Read straight from the tables (RLS keeps it to businesses you can open). "See details" opens that business's page.
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { Card } from './ui/primitives'
import { useStore } from '../store/AppStore'
import { db, isLive } from '../lib/supabase'

interface Item {
  id: string
  at: string
  text: string
  businessId: string
  to?: string
}

const SHOW = 10

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = Math.floor(h / 24)
  return `${d} day${d === 1 ? '' : 's'} ago`
}

/** `report` = the Reports page "Completed Actions" look: no card, two columns, every other row on white. */
export function RecentAutomations({ title = 'Recent Automations', report = false }: { title?: string; report?: boolean } = {}) {
  const { businesses, switchBusiness, activeBusinessId } = useStore()
  const navigate = useNavigate()
  const [items, setItems] = useState<Item[] | null>(null)
  const [more, setMore] = useState(false)
  const ids = activeBusinessId ? [activeBusinessId] : []
  const key = ids.join(',')

  useEffect(() => {
    if (!isLive || !ids.length) return setItems([])
    let off = false
    const name = new Map(businesses.map((b) => [b.id, b.name]))
    const n = (id: string) => name.get(id) ?? 'your business'
    ;(async () => {
      const [posts, photos, videos, replies, faqs] = await Promise.all([
        db().from('business_posts').select('id, business_id, published_at').in('business_id', ids).eq('status', 'published').not('published_at', 'is', null).order('published_at', { ascending: false }).limit(20),
        db().from('business_photos').select('id, business_id, gbp_uploaded_at').in('business_id', ids).neq('source', 'gbp').not('gbp_uploaded_at', 'is', null).order('gbp_uploaded_at', { ascending: false }).limit(20),
        db().from('business_videos').select('id, business_id, updated_at').in('business_id', ids).eq('status', 'posted').order('updated_at', { ascending: false }).limit(20),
        db().from('reviews').select('id, business_id, reply_at').in('business_id', ids).eq('reply_source', 'app').not('reply_at', 'is', null).order('reply_at', { ascending: false }).limit(20),
        db().from('faqs').select('id, business_id, created_at').in('business_id', ids).order('created_at', { ascending: false }).limit(60),
      ])
      const out: Item[] = []
      for (const r of posts.data ?? []) out.push({ id: `p${r.id}`, at: r.published_at, businessId: r.business_id, text: `Published a post to ${n(r.business_id)}'s Google Business Profile`, to: '/automation/posting' })
      for (const r of photos.data ?? []) out.push({ id: `i${r.id}`, at: r.gbp_uploaded_at, businessId: r.business_id, text: `Uploaded image for ${n(r.business_id)}`, to: '/automation/images' })
      for (const r of videos.data ?? []) out.push({ id: `v${r.id}`, at: r.updated_at, businessId: r.business_id, text: `Posted a video for ${n(r.business_id)}`, to: '/automation/videos' })
      for (const r of replies.data ?? []) out.push({ id: `r${r.id}`, at: r.reply_at, businessId: r.business_id, text: `Replied to a Google review for ${n(r.business_id)}`, to: '/reviews' })
      // FAQs are saved several at a time: one line per business per hour
      const seen = new Set<string>()
      for (const r of faqs.data ?? []) {
        const k = `${r.business_id}|${String(r.created_at).slice(0, 13)}`
        if (seen.has(k)) continue
        seen.add(k)
        out.push({ id: `f${k}`, at: r.created_at, businessId: r.business_id, text: `FAQs generated for ${n(r.business_id)}` })
      }
      out.sort((a, z) => z.at.localeCompare(a.at))
      if (!off) setItems(out.slice(0, 40))
    })().catch(() => !off && setItems([]))
    return () => {
      off = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  if (!isLive) return null
  const list = (items ?? []).slice(0, more ? 40 : SHOW)

  const Wrap = report ? 'section' : Card
  return (
    <Wrap className={report ? 'px-1' : 'p-5 sm:p-6'}>
      <h2 className={report ? 'text-xl font-semibold text-ink' : 'text-lg font-medium'}>{title}</h2>
      {!items ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-muted">
          <Loader2 className="size-4 animate-spin text-brand-700" /> Loading…
        </p>
      ) : !items.length ? (
        <p className="mt-3 text-sm text-muted">Nothing yet — posts, images, videos, replies and FAQs the app publishes will show here.</p>
      ) : (
        <>
          <div className={report ? 'mt-4 grid lg:grid-cols-2' : 'mt-4 grid gap-3 lg:grid-cols-2'}>
            {list.map((i, idx) => (
              <div
                key={i.id}
                className={
                  report
                    ? `flex items-start gap-3 px-3 py-3.5 ${Math.floor(idx / 2) % 2 ? 'lg:bg-white' : ''} ${idx % 2 ? 'max-lg:bg-white' : ''}`
                    : 'flex items-start gap-3 rounded-lg bg-canvas p-3'
                }
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-emerald-100">
                  <CheckCircle2 className="size-5 fill-emerald-500 text-white" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] text-ink/85">{i.text}</p>
                  <div className="mt-0.5 flex items-center justify-between gap-2">
                    {i.to ? (
                      <button
                        type="button"
                        className="text-xs font-medium text-brand-700 hover:underline"
                        onClick={() => {
                          switchBusiness(i.businessId)
                          navigate(i.to!)
                        }}
                      >
                        See details
                      </button>
                    ) : (
                      <span />
                    )}
                    <span className="shrink-0 text-xs text-muted">{ago(i.at)}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
          {items.length > SHOW && (
            <button type="button" onClick={() => setMore(!more)} className="mt-3 text-sm font-medium text-brand-700 hover:underline">
              {more ? 'Show less' : 'Show more'}
            </button>
          )}
        </>
      )}
    </Wrap>
  )
}
