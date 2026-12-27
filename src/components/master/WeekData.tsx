// src/components/master/WeekData.tsx
// Business steps → Weekly system check: only this week's data of a step (posts, blogs, videos), each Done, Pending or WIP.
//   Done = it is out · Pending = ready, not out yet · WIP = being made or waiting for approval · Failed = shown when there is one
import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Card } from '../ui/primitives'
import { db } from '../../lib/supabase'
import { istWeekStart } from '../../lib/plan'
import { cn } from '../../lib/utils'
import type { ClientBoard, StepStage } from '../../lib/ops'

type State = 'done' | 'pending' | 'wip' | 'failed'
interface Row {
  id: string
  title: string
  kind: string
  at: string | null
  state: State
  note?: string
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const WORD: Record<State, string> = { done: 'Done', pending: 'Pending', wip: 'WIP', failed: 'Failed' }
const NUMBER: Record<State, string> = { done: 'text-emerald-700', pending: 'text-ink', wip: 'text-amber-800', failed: 'text-red-700' }
const CHIP: Record<State, string> = { done: 'bg-emerald-50 text-emerald-700', pending: 'bg-gray-100 text-ink', wip: 'bg-amber-50 text-amber-800', failed: 'bg-red-50 text-red-700' }
const NETS = { facebook: 'Facebook', instagram: 'Instagram', linkedin: 'LinkedIn' } as const
type Net = keyof typeof NETS
const WEEK = 7 * 86_400_000
const short = (s: unknown, or: string) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return !t ? or : t.length > 110 ? `${t.slice(0, 110).trimEnd()}…` : t
}
const get = async (q: PromiseLike<{ data: Any; error: Any }>) => {
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return (data ?? []) as Any[]
}

/** Everything of this week for one business. codeWorks = our code was seen on their own website */
async function load(id: string, from: number, codeWorks: boolean): Promise<Record<string, Row[]>> {
  const a = new Date(from).toISOString()
  const z = new Date(from + WEEK).toISOString()
  const now = Date.now()
  const inWeek = (t: unknown) => !!t && String(new Date(String(t)).toISOString()) >= a && String(new Date(String(t)).toISOString()) < z
  const of = (t: string) => db().from(t)
  const [posts, social, videos, blogs, sites, biz] = await Promise.all([
    // Out this week, planned for this week, and older ones that still wait
    get(of('business_posts').select('id, status, summary, scheduled_for, published_at, error').eq('business_id', id).or(`and(published_at.gte.${a},published_at.lt.${z}),and(scheduled_for.lt.${z},status.in.(draft,scheduled,publishing)),and(scheduled_for.gte.${a},scheduled_for.lt.${z},status.eq.failed)`).order('scheduled_for').limit(200)),
    get(of('social_posts').select('id, status, text, channels, results, source_post_id, scheduled_for, published_at, created_at').eq('business_id', id).or(`and(published_at.gte.${a},published_at.lt.${z}),and(created_at.gte.${a},created_at.lt.${z}),and(scheduled_for.lt.${z},status.in.(draft,scheduled,publishing))`).order('created_at').limit(200)),
    get(of('business_videos').select('id, status, title, theme, youtube, error, created_at, updated_at').eq('business_id', id).or(`updated_at.gte.${a},status.in.(draft,rendering,ready,approved)`).order('created_at').limit(200)),
    get(of('blog_posts').select('id, title, published_at').eq('business_id', id).gte('published_at', a).lt('published_at', z).order('published_at').limit(100)),
    get(of('business_sites').select('published, live_synced_at').eq('business_id', id).limit(1)),
    get(of('businesses').select('post_settings, widget_settings').eq('id', id).limit(1)),
  ])
  const site = sites[0]
  const own = biz[0]?.widget_settings?.websiteMode === 'own'

  const gbp: Row[] = posts.map((p) => {
    const state: State = p.status === 'published' ? 'done' : p.status === 'failed' ? 'failed' : p.status === 'draft' ? 'wip' : 'pending'
    return { id: p.id, kind: 'GBP post', title: short(p.summary, 'Google post'), at: p.published_at ?? p.scheduled_for, state, note: state === 'wip' ? 'Waiting for approval' : state === 'failed' ? short(p.error, '') : state === 'pending' && p.scheduled_for && Date.parse(p.scheduled_for) < now - 3_600_000 ? 'Should be out already' : undefined }
  })
  const website: Row[] = posts
    .filter((p) => p.status !== 'failed')
    .map((p, i) => {
      const out = p.status === 'published'
      const shown = out && (own ? codeWorks : !!site?.published && !!site.live_synced_at && Date.parse(site.live_synced_at) >= Date.parse(p.published_at))
      return { ...gbp.find((x) => x.id === p.id)!, id: `w${i}`, kind: 'Website post', state: shown ? 'done' : p.status === 'draft' ? 'wip' : 'pending', note: out && !shown ? (own ? 'No code working on their website' : site?.published ? 'On Google, not on the website yet' : 'No published website') : p.status === 'draft' ? 'Waiting for approval' : undefined }
    })
  const net = (n: Net): Row[] => {
    const rows: Row[] = social
      .filter((s) => (s.channels ?? []).includes(n) || s.results?.[n])
      .filter((s) => inWeek(s.published_at) || inWeek(s.scheduled_for) || inWeek(s.created_at) || ['draft', 'scheduled', 'publishing'].includes(s.status))
      .map((s) => {
        const r = s.results?.[n]
        const state: State = r?.ok === true ? 'done' : r?.ok === false || s.status === 'failed' ? 'failed' : s.status === 'draft' ? 'wip' : 'pending'
        return { id: `${n}${s.id}`, kind: `${NETS[n]} post`, title: short(s.text, 'Post'), at: s.published_at ?? s.scheduled_for ?? s.created_at, state, note: state === 'failed' ? short(r?.error, '') : state === 'wip' ? 'Waiting for approval' : undefined }
      })
    // Social posts are copies of the Google posts: the ones that aren't out yet will follow
    if (biz[0]?.post_settings?.publishTo?.[n] === true) {
      const copied = new Set(social.map((s) => s.source_post_id))
      for (const p of posts) if (['draft', 'scheduled', 'publishing'].includes(p.status) && !copied.has(p.id)) rows.push({ ...gbp.find((x) => x.id === p.id)!, id: `${n}p${p.id}`, kind: `${NETS[n]} post` })
    }
    return rows
  }
  const video: Row[] = videos
    .filter((v) => v.status !== 'rejected' && (['draft', 'rendering', 'ready', 'approved'].includes(v.status) || inWeek(v.updated_at)))
    .map((v) => {
      const state: State = v.status === 'posted' ? 'done' : v.status === 'failed' ? 'failed' : v.status === 'approved' ? 'pending' : 'wip'
      return { id: v.id, kind: 'Video', title: short(v.title || v.theme, 'Video'), at: v.status === 'posted' ? v.updated_at : v.created_at, state, note: { draft: 'Script written', rendering: 'Being made', ready: 'Waiting for approval', approved: 'Approved, not posted yet', failed: short(v.error, '') }[v.status as string] }
    })
  const youtube: Row[] = videos
    .filter((v) => v.status !== 'rejected' && v.status !== 'failed' && (v.youtube ? inWeek(v.youtube.at) : v.status !== 'posted' || inWeek(v.updated_at)))
    .map((v) => {
      const state: State = v.youtube?.ok === true ? 'done' : v.youtube ? 'failed' : ['posted', 'approved'].includes(v.status) ? 'pending' : 'wip'
      return { id: `y${v.id}`, kind: 'YouTube video', title: short(v.title || v.theme, 'Video'), at: v.youtube?.at ?? v.created_at, state, note: state === 'pending' ? 'Not uploaded to YouTube yet' : state === 'failed' ? short(v.youtube?.error, '') : state === 'wip' ? video.find((x) => x.id === v.id)?.note : undefined }
    })
  const blog: Row[] = blogs.map((b) => ({ id: b.id, kind: 'Blog', title: short(b.title, 'Blog'), at: b.published_at, state: Date.parse(b.published_at) <= now ? 'done' : 'pending' }))
  const nets = { wk_facebook: net('facebook'), wk_instagram: net('instagram'), wk_linkedin: net('linkedin') }
  return { wk_website: website, wk_blog: blog, ...nets, wk_youtube: youtube, wk_gbp: gbp, wk_video: video, wk_calendar: [...gbp, ...Object.values(nets).flat(), ...video, ...blog] }
}

const day = (t: string | number) => new Date(t).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })

export function WeekData({ board, stepKey, stage }: { board: ClientBoard; stepKey: string; stage: StepStage }) {
  const [all, setAll] = useState<Record<string, Row[]> | null>(null)
  const [error, setError] = useState('')
  const from = istWeekStart(new Date())
  // Read again whenever the page checks the business again
  useEffect(() => {
    let off = false
    const site = board.steps.find((s) => s.key === 'wk_website')
    load(board.id, from, board.stages.find((s) => s.id === site?.id)?.text !== 'No code working on their website')
      .then((x) => !off && (setAll(x), setError('')))
      .catch((e) => !off && setError(e instanceof Error ? e.message : 'Could not load'))
    return () => {
      off = true
    }
  }, [board, from])

  if (error) return <p className="rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</p>
  if (!all) return <Card className="flex h-40 items-center justify-center"><Loader2 className="size-7 animate-spin text-brand-700" /></Card>
  const rows = [...(all[stepKey] ?? [])].sort((x, y) => String(x.at ?? '').localeCompare(String(y.at ?? '')))
  const n = (s: State) => rows.filter((r) => r.state === s).length
  const boxes: State[] = n('failed') ? ['done', 'pending', 'wip', 'failed'] : ['done', 'pending', 'wip']

  return (
    <div className="space-y-5">
      {stage.text === 'Not connected' && <p className="rounded-xl bg-amber-50 px-5 py-4 text-[16px] font-medium text-amber-900 ring-1 ring-amber-200">This account is not connected, so nothing can be posted on it.</p>}
      <div className={cn('grid gap-4', boxes.length === 4 ? 'grid-cols-2 xl:grid-cols-4' : 'grid-cols-3')}>
        {boxes.map((s) => (
          <Card key={s} className="px-5 py-4">
            <p className={cn('text-[30px] font-semibold leading-tight', NUMBER[s])}>{n(s)}</p>
            <p className="text-[16px] font-medium text-ink">{WORD[s]}</p>
          </Card>
        ))}
      </div>
      <Card className="overflow-hidden p-0">
        <p className="px-5 py-4 text-[17px] font-semibold text-ink">
          This week <span className="ml-1 text-[15px] font-normal text-muted">{day(from)} to {day(from + WEEK - 1)}</span>
        </p>
        {!rows.length && <p className="border-t border-line px-5 py-6 text-[16px] text-muted">Nothing this week.</p>}
        {rows.map((r) => (
          <div key={r.id} className="flex items-start justify-between gap-4 border-t border-line px-5 py-3.5">
            <div className="min-w-0">
              <p className="break-words text-[16px] text-ink">{r.title}</p>
              <p className="mt-0.5 text-[15px] text-muted">{[stepKey === 'wk_calendar' && r.kind, r.at && day(r.at), r.note].filter(Boolean).join(' · ')}</p>
            </div>
            <span className={cn('shrink-0 rounded-md px-2.5 py-1 text-[15px] font-medium', CHIP[r.state])}>{WORD[r.state]}</span>
          </div>
        ))}
      </Card>
    </div>
  )
}
