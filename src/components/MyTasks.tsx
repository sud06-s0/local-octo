// src/components/MyTasks.tsx
// Dashboard → My Tasks: what is waiting on you for the business selected at the top.
//   Approve Video        business_videos ready (waiting for approval) — due the next video day (Rules → Videos)
//   Approve Post         business_posts draft (waiting for approval)  — due its scheduled time
//   Approve Review Replies  AI reply drafts on Reviews                 — due today
//   Fix Website          failed rows in the last Website & AI SEO check — due today
//   Setup tasks          from the new onboarding (onboarding_tasks), ticked Done here
//   Write Offer          this month's offer (Rules → Offer day) while Automate Posting is on and none is written yet
// Review switches to that business and opens the page where it's done.
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { Loader2 } from 'lucide-react'
import { Card } from './ui/primitives'
import { useStore } from '../store/AppStore'
import { useAuth } from '../store/AuthProvider'
import { db, isLive } from '../lib/supabase'
import { mergeLogic, type LogicPatch } from '../lib/logic'
import { videoDays } from '../lib/plan'

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
interface Task {
  id: string
  due: Date
  businessId: string
  task: string
  to: string
  done?: string // onboarding task: ticked here when finished
}
const DAY = 86_400_000
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())

/** "Today", "in 4 days", "2 days ago" */
function dueText(d: Date) {
  const n = Math.round((startOfDay(d).getTime() - startOfDay(new Date()).getTime()) / DAY)
  if (n === 0) return 'Today'
  if (n === 1) return 'Tomorrow'
  if (n === -1) return 'Yesterday'
  return n > 0 ? `in ${n} days` : `${-n} days ago`
}

/** The business's next video day (shared plan, Rules → Videos a month) from today. */
function nextVideoDay(businessId: string, perMonth: number) {
  const now = startOfDay(new Date())
  for (let m = 0; m < 3; m++) {
    const y = now.getFullYear()
    const mo = now.getMonth() + m
    const first = new Date(y, mo, 1)
    for (const d of videoDays(businessId, first.getFullYear(), first.getMonth(), perMonth).sort((a, b) => a - b)) {
      const t = new Date(first.getFullYear(), first.getMonth(), d)
      if (t >= now) return t
    }
  }
  return now
}

function Logo({ url, name }: { url: string; name: string }) {
  const [bad, setBad] = useState(false)
  if (url && !bad) return <img src={url} alt="" onError={() => setBad(true)} className="size-9 shrink-0 rounded-md bg-white object-contain ring-1 ring-line" />
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('')
  return <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-brand-50 text-xs font-bold text-brand-800">{initials || '?'}</span>
}

export function MyTasks() {
  const { businesses, activeBusinessId, switchBusiness } = useStore()
  const { access } = useAuth()
  const canOffer = access('automation') === 'edit' // the Offer form needs Edit on Automation
  const navigate = useNavigate()
  const [tasks, setTasks] = useState<Task[] | null>(null)
  const [logos, setLogos] = useState<Map<string, string>>(new Map())
  // Only the business selected at the top (switching business shows that business's tasks)
  const ids = activeBusinessId ? [activeBusinessId] : []
  const key = ids.join(',')

  useEffect(() => {
    if (!isLive || !ids.length) return setTasks([])
    let off = false
    ;(async () => {
      const [videos, posts, drafts, biz, global, offers, setup] = await Promise.all([
        db().from('business_videos').select('id, business_id, created_at').in('business_id', ids).eq('status', 'ready').limit(200),
        db().from('business_posts').select('id, business_id, scheduled_for, created_at').in('business_id', ids).eq('status', 'draft').limit(200),
        db().from('reviews').select('business_id').in('business_id', ids).eq('reply_source', 'draft').limit(2000),
        db().from('businesses').select('id, post_settings, video_settings, site_check, logic').in('id', ids),
        db().from('logic_settings').select('value').eq('id', 'global').maybeSingle(),
        db().from('business_posts').select('business_id').in('business_id', ids).eq('kind', 'offer').gte('scheduled_for', new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString()).limit(50),
        db().from('onboarding_tasks').select('id, business_id, title, link, due_on').in('business_id', ids).is('done_at', null).limit(100),
      ])
      const out: Task[] = []
      const bizRows = (biz.data ?? []) as Any[]
      const byId = new Map(bizRows.map((b) => [String(b.id), b]))

      for (const v of (videos.data ?? []) as Any[]) {
        const L = mergeLogic((global.data?.value ?? null) as LogicPatch | null, (byId.get(v.business_id)?.logic ?? null) as LogicPatch | null)
        out.push({ id: `v${v.id}`, due: nextVideoDay(v.business_id, L.videos.perMonth), businessId: v.business_id, task: 'Approve Video', to: '/automation/videos' })
      }
      for (const p of (posts.data ?? []) as Any[]) out.push({ id: `p${p.id}`, due: new Date(p.scheduled_for ?? p.created_at), businessId: p.business_id, task: 'Approve Post', to: '/automation/posting' })
      const draftCount = new Map<string, number>()
      for (const r of (drafts.data ?? []) as Any[]) draftCount.set(r.business_id, (draftCount.get(r.business_id) ?? 0) + 1)
      for (const [bid, n] of draftCount) out.push({ id: `r${bid}`, due: new Date(), businessId: bid, task: `Approve Review Replies (${n})`, to: '/reviews' })
      // This month's offer (1 a month, written by the agency) — from the Offer day, while Automate Posting is on
      const offered = new Set(((offers.data ?? []) as Any[]).map((o) => String(o.business_id)))
      for (const b of bizRows) {
        if (!canOffer || b.post_settings?.auto !== true || offered.has(String(b.id))) continue
        const L = mergeLogic((global.data?.value ?? null) as LogicPatch | null, (b.logic ?? null) as LogicPatch | null)
        const now = new Date()
        const due = new Date(now.getFullYear(), now.getMonth(), L.offer.day)
        out.push({ id: `o${b.id}`, due, businessId: b.id, task: 'Write this month’s Offer', to: '/automation/posting?offer=1' })
      }
      for (const b of bizRows) {
        const rows = ((b.site_check?.report?.rows ?? []) as Any[]).filter((r) => r.status === 'fail')
        if (rows.length) out.push({ id: `w${b.id}`, due: new Date(), businessId: b.id, task: `Fix Website (${rows.length} issue${rows.length === 1 ? '' : 's'})`, to: '/automation/website' })
      }
      for (const t of (setup.data ?? []) as Any[]) out.push({ id: `s${t.id}`, due: new Date(`${t.due_on}T12:00:00`), businessId: t.business_id, task: t.title, to: t.link, done: t.id })
      out.sort((a, z) => a.due.getTime() - z.due.getTime())
      if (off) return
      setLogos(new Map(bizRows.map((b) => [String(b.id), String(b.post_settings?.logoUrl || b.video_settings?.logoUrl || '')])))
      setTasks(out)
    })().catch(() => !off && setTasks([]))
    return () => {
      off = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  if (!isLive) return null
  const name = (id: string) => businesses.find((b) => b.id === id)?.name ?? 'Business'

  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-medium">My Tasks</h2>
      {!tasks ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-muted">
          <Loader2 className="size-4 animate-spin text-brand-700" /> Loading…
        </p>
      ) : !tasks.length ? (
        <p className="mt-3 text-[15px] text-muted">Nothing waiting on you. Videos and posts to approve, AI review replies and website fixes show here.</p>
      ) : (
        <div className="mt-4 overflow-x-auto rounded-lg">
          <table className="w-full min-w-[640px] text-[15px]">
            <thead className="bg-[#f1f1f5] text-left text-ink/75">
              <tr>
                <th className="px-4 py-3 font-medium">Due Date</th>
                <th className="px-4 py-3 font-medium">Businesses</th>
                <th className="px-4 py-3 font-medium">Task</th>
                <th className="px-4 py-3 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((t, i) => {
                const late = startOfDay(t.due) < startOfDay(new Date())
                return (
                  <tr key={t.id} className={i % 2 ? 'bg-canvas' : 'bg-white'}>
                    <td className={late ? 'px-4 py-3 font-medium text-red-700' : 'px-4 py-3 text-ink/80'}>{dueText(t.due)}</td>
                    <td className="px-4 py-3">
                      <span className="flex items-center gap-3 font-medium text-ink">
                        <Logo url={logos.get(t.businessId) ?? ''} name={name(t.businessId)} />
                        {name(t.businessId)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-ink/80">{t.task}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {t.done && (
                        <button
                          type="button"
                          onClick={async () => {
                            const { error } = await db().from('onboarding_tasks').update({ done_at: new Date().toISOString() }).eq('id', t.done!)
                            if (!error) setTasks((cur) => (cur ?? []).filter((x) => x.id !== t.id))
                          }}
                          className="mr-2 rounded-lg border border-line px-4 py-1.5 text-sm font-medium text-ink hover:bg-canvas"
                        >
                          Done
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          switchBusiness(t.businessId)
                          navigate(t.to)
                        }}
                        className="rounded-lg border border-brand-300 px-5 py-1.5 text-sm font-medium text-brand-800 hover:bg-brand-50"
                      >
                        Review
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
