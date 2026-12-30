// src/pages/ContentRules.tsx
// Rules (sidebar, agency only): one page that says how every automation creates and posts content — Google posts,
// photos, videos, website FAQ / blog, review replies, social copies, reports — with this business's live settings
// (on/off, how often, which days, approval). Read-only; the rules here mirror the edge functions
// (posts, image-seo, video, planner, _shared/contentMap.ts, _shared/social.ts) and src/lib/plan.ts.

import { useEffect, useState } from 'react'
import { Pencil, X } from 'lucide-react'
import { GroupEditor, ScopeBar, type Scope } from '../components/logic/LogicEditor'
import { activeStyles, GROUPS, STYLES, useLogic, type GroupId, type Logic, type LogicState } from '../lib/logic'
import { Link } from 'react-router'
import { BadgePercent, CalendarClock, FileText, Globe, Sparkles, Film, Image as ImageIcon, Loader2, Mail, Map as MapIcon, MessageSquareReply, Newspaper, Share2, ShieldCheck } from 'lucide-react'
import { Button, Card } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { db } from '../lib/supabase'
import { weekdays } from '../lib/plan'
import { cn } from '../lib/utils'

type J = Record<string, unknown>
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const at = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`
const days = (ds: number[]) => ds.map((d) => DAY[d]).join(', ')
const nth = (n: number) => `${n}${n === 1 || n === 21 ? 'st' : n === 2 || n === 22 ? 'nd' : n === 3 || n === 23 ? 'rd' : 'th'}`

interface Live {
  posts: { on: boolean; perWeek: number; approval: string; reviewPosts: boolean; branded: boolean; source: string; social: string[] }
  photos: { seo: boolean; upload: boolean; perWeek: number }
  videos: { on: boolean; approval: boolean }
  faq: boolean
  blog: boolean
  replies: boolean
  report: boolean
  map: number
}

function Status({ on, children }: { on: boolean; children?: React.ReactNode }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-semibold ring-1', on ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-slate-100 text-slate-700 ring-slate-200')}>
      <span className={cn('size-2 rounded-full', on ? 'bg-emerald-500' : 'bg-slate-400')} />
      {children ?? (on ? 'On' : 'Off')}
    </span>
  )
}

/** One automation: header (icon, name, status, link), then When / What it uses / Rules. */
interface EditCtx {
  state: LogicState
  scope: Scope
  businessId: string
  onSaved: () => void
}

function Rule({ icon: Icon, title, status, to, when, uses, rules, edit, groups = [] }: { icon: typeof FileText; title: string; status: React.ReactNode; to?: string; when: React.ReactNode; uses: React.ReactNode; rules: React.ReactNode[]; edit?: EditCtx; groups?: GroupId[] }) {
  const [open, setOpen] = useState(false)
  return (
    <Card className="overflow-hidden p-0">
      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-canvas/60 px-5 py-4 sm:px-6">
        <span className="flex size-10 items-center justify-center rounded-lg bg-brand-700 text-white">
          <Icon className="size-5" />
        </span>
        <p className="flex-1 text-lg font-semibold text-ink">{title}</p>
        {status}
        {to && (
          <Link to={to} className="text-sm font-semibold text-brand-800 hover:underline">
            Settings →
          </Link>
        )}
        {edit && groups.length > 0 && (
          <Button size="sm" variant={open ? 'ghost' : 'outline'} icon={open ? X : Pencil} onClick={() => setOpen(!open)}>
            {open ? 'Close' : 'Edit rules'}
          </Button>
        )}
      </div>
      {open && edit && (
        <div className="space-y-6 border-b border-line bg-brand-50/30 px-5 py-5 sm:px-6">
          {groups.map((gid) => {
            const g = GROUPS.find((x) => x.id === gid)!
            return (
              <div key={gid}>
                {groups.length > 1 && <p className="mb-3 font-semibold text-ink">{g.title}</p>}
                <GroupEditor group={g} state={edit.state} scope={edit.scope} businessId={edit.businessId} onSaved={edit.onSaved} onClose={() => setOpen(false)} />
              </div>
            )
          })}
        </div>
      )}
      <div className="grid gap-5 px-5 py-5 sm:px-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.6fr)]">
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink/55">When</p>
          <div className="text-[15px] leading-relaxed text-ink">{when}</div>
        </div>
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink/55">What it uses</p>
          <div className="text-[15px] leading-relaxed text-ink">{uses}</div>
        </div>
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink/55">Rules</p>
          <ul className="space-y-1.5 text-[15px] leading-relaxed text-ink">
            {rules.map((r, i) => (
              <li key={i} className="flex gap-2">
                <span className="mt-2 size-1.5 shrink-0 rounded-full bg-brand-600" />
                <span>{r}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Card>
  )
}

export default function ContentRules() {
  const { activeBusinessId, businesses } = useStore()
  const [live, setLive] = useState<Live | null>(null)
  const { logic, error: logicError, reload } = useLogic(activeBusinessId)
  const [scope, setScope] = useState<Scope>('all')

  useEffect(() => {
    if (!activeBusinessId) return
    setLive(null)
    Promise.all([
      db().from('businesses').select('post_settings, image_seo, video_settings, widget_settings, ai, account_manager').eq('id', activeBusinessId).maybeSingle(),
      db().from('content_map_rows').select('id', { count: 'exact', head: true }).eq('business_id', activeBusinessId),
    ]).then(([b, m]) => {
      const d = (b.data ?? {}) as Record<string, J | null>
      const ps = (d.post_settings ?? {}) as J
      const im = (d.image_seo ?? {}) as J
      const vs = (d.video_settings ?? {}) as J
      const ws = (d.widget_settings ?? {}) as J
      const am = (d.account_manager ?? {}) as { me?: string; paused?: boolean; report?: { on?: boolean } }
      const to = (ps.publishTo ?? {}) as J
      setLive({
        posts: {
          on: ps.auto === true,
          perWeek: ps.frequency === 'custom' ? Math.min(7, Math.max(1, Number(ps.perWeek) || 0)) : 0, // 0 = the plan's (Rules & Logic)
          approval: String(ps.approval ?? 'no'),
          reviewPosts: ps.reviewPosts !== false,
          branded: ps.imageStyle !== 'raw',
          source: String(ps.imageSource ?? 'uploads_profile'),
          social: (['facebook', 'instagram', 'linkedin'] as const).filter((c) => to[c] === true).map((c) => c[0].toUpperCase() + c.slice(1)),
        },
        photos: { seo: im.auto === true, upload: im.uploadToGoogle === true, perWeek: Math.min(7, Math.max(0, Number(im.perWeek) || 0)) }, // 0 = the plan's
        videos: { on: vs.auto === true, approval: vs.approval !== false && vs.approval !== 'no' },
        faq: ws.autoFaq === true,
        blog: ws.autoBlog === true,
        replies: (d.ai as J | null)?.autoPostPositive === true,
        report: !!am.me && am.paused !== true && am.report?.on !== false,
        map: m.count ?? 0,
      })
    })
  }, [activeBusinessId])

  if (!live || !logic)
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="size-6 animate-spin text-brand-700" />
      </div>
    )

  const L: Logic = logic.merged
  // Rules apply to every business (one plan: _shared/plan.ts)
  const p = { ...live.posts, perWeek: L.posts.perWeek }
  const photoWeek = L.photos.perWeek
  const edit: EditCtx = { state: logic, scope, businessId: activeBusinessId!, onSaved: reload }
  const bizName = businesses.find((b) => b.id === activeBusinessId)?.name ?? ''
  const approvalText = p.approval === 'yes' ? 'Every post waits for your approval before it goes out.' : p.approval === 'branded' ? 'Posts with a branded image wait for approval; the rest go out by themselves.' : 'Posts go out by themselves (no approval).'

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[26px] font-medium tracking-tight text-ink">Rules</h1>
        <p className="mt-1 max-w-3xl text-[15px] text-ink/75">How Local Octo creates and posts everything for this business: when it runs, what it writes from and the rules it follows. Times are India time. Use <b>Edit rules</b> on a card to change it.</p>
      </div>
      {logicError && <p className="rounded-lg bg-amber-50 p-3 text-sm font-medium text-amber-900 ring-1 ring-amber-200">{logicError}</p>}
      <ScopeBar scope={scope} onScope={setScope} businessName={bizName} />

      <Rule
        icon={MapIcon}
        title="Rules for all written content"
        status={<Status on={live.map > 0}>{live.map ? `Content Map: ${live.map} keyword${live.map === 1 ? '' : 's'}` : 'No Content Map yet'}</Status>}
        to="/settings/logic"
        when="Every post, photo description, video script, FAQ, blog article, service page and review reply."
        uses={
          live.map
            ? 'The Content Map: one keyword at a time, with its Google service, area, a fact, a customer question or a review, and its page link.'
            : 'The chosen keywords, Google profile and reviews (the Content Map is used once it is set up).'
        }
        rules={[
          `Keywords take turns: the one with the fewest pieces in the last ${L.contentMap.windowDays} days goes next. High-priority keywords get about ${L.contentMap.highWeight}× as much.`,
          `Areas, angles (customer question, result, how it works, behind the scenes, who it is for, local, offer) and facts also take turns; an angle isn’t repeated within ${L.contentMap.angleMemory} pieces.`,
          'Only facts and reviews that were given are used — never invented prices, results, names or numbers.',
          'The service and the area are mentioned once each, where they read naturally — no keyword stuffing.',
          `A draft is written again if it is more than ${L.contentMap.overlapPct}% the same as recent content, or has a number it wasn’t given.`,
          ...(L.contentMap.instructions ? [<b key="x">Extra: {L.contentMap.instructions}</b>] : []),
        ]}
      />

      <Rule
        icon={FileText}
        title="Google posts"
        status={<Status on={p.on} />}
        to="/automation/posting"
        when={
          <>
            {L.posts.weekMix === 'random'
              ? `Random ${L.posts.minPerWeek}–${L.posts.maxPerWeek} a week (a different number each week), on Google and every connected social account, ${at(L.posts.hour)}.`
              : `${p.perWeek} a week — ${days(weekdays(p.perWeek))}, ${at(L.posts.hour)}.`}
            <br />
            About {L.posts.aheadWeeks} week{L.posts.aheadWeeks === 1 ? '' : 's'} of posts are kept written ahead.
          </>
        }
        uses={
          <>
            Photos from {p.source === 'uploads' ? 'your uploads' : 'your uploads and Google profile'}, least used first{p.reviewPosts ? `, plus good reviews as review posts (1 in every ${L.posts.reviewEvery})` : ''}.
            {p.branded ? ' Images get the logo and a call to action.' : ' Photos are posted as they are.'}
          </>
        }
        rules={[
          `${L.posts.minWords}–${L.posts.maxWords} words, 2–3 short paragraphs, simple Indian English, starting with a short hook.`,
          'Business name and city once; the post’s keyword word for word, once.',
          'No hashtags, emojis, phone numbers, or prices and facts that weren’t given. Ends with one short call to action.',
          'Each post has the button you chose, linked to the keyword’s page.',
          approvalText,
          ...(L.posts.instructions ? [<b key="x">Extra: {L.posts.instructions}</b>] : []),
        ]}
        edit={edit}
        groups={['posts']}
      />

      <Rule
        icon={ImageIcon}
        title="Photos (Image SEO & upload to Google)"
        status={
          <Status on={live.photos.seo || live.photos.upload}>
            {live.photos.seo ? 'SEO on' : 'SEO off'} · {live.photos.upload ? 'upload on' : 'upload off'}
          </Status>
        }
        to="/automation/image-seo"
        when={
          <>
            One uploaded photo a day is optimized (oldest first); by hand there is no limit.
            <br />
            {L.photos.weekMix === 'random'
              ? `Uploads: random ${L.photos.minPerWeek}–${L.photos.maxPerWeek} a week (a different number each week), one a day from ${at(L.photos.hour)}.`
              : `Uploads: ${photoWeek} a week — ${days(weekdays(photoWeek, 1))}, from ${at(L.photos.hour)}; a missed day is made up later that week.`}
          </>
        }
        uses="Your photo library (uploads, the upload link, Google photos) and the business location."
        rules={[
          'AI looks at each photo and writes a short, keyword-aware description.',
          'File name: business – city – what’s in the photo.',
          'The business location is written into the photo as a geotag.',
          'Uploads go oldest optimized photo first, with the description.',
          ...(L.photos.instructions ? [<b key="x">Extra: {L.photos.instructions}</b>] : []),
        ]}
        edit={edit}
        groups={['photos']}
      />

      <Rule
        icon={Film}
        title="Videos"
        status={<Status on={live.videos.on} />}
        to="/automation/videos"
        when={`${L.videos.perMonth} a month, spread over the month (the days differ per business), from ${at(L.videos.hour)}. A missed day is made up the next day, so the month always gets ${L.videos.perMonth}.`}
        uses="Photos on one theme, least used first, with notes on what each shows."
        rules={[
          'AI writes a voiceover line per photo, a title and a description.',
          'The video is made with voiceover and background music.',
          live.videos.approval ? 'Each video waits for your approval before it is used.' : 'Videos are used without approval.',
          ...(L.videos.instructions ? [<b key="x">Extra: {L.videos.instructions}</b>] : []),
        ]}
        edit={edit}
        groups={['videos']}
      />

      <Rule
        icon={Newspaper}
        title="Website: FAQ & blog"
        status={
          <Status on={live.faq || live.blog}>
            {live.faq ? 'FAQ on' : 'FAQ off'} · {live.blog ? 'blog on' : 'blog off'}
          </Status>
        }
        to="/automation/website"
        when={
          <>
            FAQ: 1 a week, {WEEKDAY[L.faq.weekday]}s from {at(L.faq.hour)} (skipped if one was added in the last {L.faq.minGapDays} days).
            <br />
            Blog: 2 a month, the {[L.blog.day1, L.blog.day2].map(nth).join(' and ')} from {at(L.blog.hour)} (retried up to 3 days).
          </>
        }
        uses="Answered customer questions and facts from the Content Map; keywords, Google profile, Train Local Octo notes and good reviews."
        rules={[
          'FAQ answers use only answers and facts the business gave.',
          'Each blog article targets a keyword no earlier article used, then the least-used one.',
          `Blog articles are ${L.blog.minWords}–${L.blog.maxWords} words with subheadings and a “Get in touch” ending.`,
          'Articles appear in the website Blog widget and on the hosted site; service pages are made when you click Sync with website in the Content Map.',
          ...(L.faq.instructions ? [<b key="f">FAQ extra: {L.faq.instructions}</b>] : []),
          ...(L.blog.instructions ? [<b key="b">Blog extra: {L.blog.instructions}</b>] : []),
        ]}
        edit={edit}
        groups={['faq', 'blog']}
      />

      <Rule
        icon={MessageSquareReply}
        title="Review replies"
        status={<Status on={live.replies} />}
        to="/reviews"
        when="Straight away — Google is checked every hour, so each new review is answered within about an hour."
        uses="The review, the matching Content Map keyword and your reply settings."
        rules={[
          `Every review without a reply from the last ${L.replies.lookbackDays} days gets an AI reply, whatever the rating.`,
          'Reviews you marked as ignored are skipped.',
          'Reviews are also synced from Google once a day even when this is off.',
          ...(L.replies.instructions ? [<b key="x">Extra: {L.replies.instructions}</b>] : []),
        ]}
        edit={edit}
        groups={['replies']}
      />

      <Rule
        icon={Sparkles}
        title="Review & reply styles"
        status={<Status on>{`${activeStyles(L).length} of ${STYLES.length} on`}</Status>}
        when="Every review draft on the review page and every reply to a review."
        uses={<>{activeStyles(L).map((x) => x.name).join(' · ')}</>}
        rules={[
          'Each new draft uses a different style from the last one for that business, so they take turns.',
          'The customer can tap “Write it differently” for another style; on Reviews you can pick a style for a reply.',
          'Review drafts talk only about what the customer ticked — never which service they used, results, numbers or names.',
          'Styles change tone and length only; they never invent a person, background or experience.',
        ]}
        edit={edit}
        groups={['styles']}
      />

      <Rule
        icon={Share2}
        title="Social posts (Facebook, Instagram, LinkedIn)"
        status={<Status on={p.social.length > 0}>{p.social.length ? `Copies to ${p.social.join(', ')}` : 'Off'}</Status>}
        to="/automation/posting"
        when="Right after each Google post goes out. Posts you schedule yourself go out within the hour after their time."
        uses="The Google post’s text, photo and button link."
        rules={['Same text and photo as the Google post; the link is added on Facebook and LinkedIn.', 'Instagram only gets posts with a photo (links aren’t clickable there).', 'Only connected accounts that are switched on in Automate Posting → Social media get the copy.']}
      />

      <Rule
        icon={BadgePercent}
        title="Offer"
        status={<Status on={p.on} />}
        to="/automation/posting"
        when={`1 a month — due the ${nth(L.offer.day)} (My Tasks and the Calendar show it until it is written), while Automate Posting is on.`}
        uses="What the agency writes: title, text, start and end dates, and an optional coupon, link and terms."
        rules={['Posted to Google as an Offer post, and copied to the connected social accounts.', 'Never written by the AI — no made-up discounts.', 'A photo from the library is added (the least used one).']}
        edit={edit}
        groups={['offer']}
      />

      <Rule
        icon={Mail}
        title="Monthly report & account manager emails"
        status={<Status on={live.report} />}
        to="/automation/account-manager"
        when={`Report email 1 a month, on the ${nth(L.report.day)} (sent on the next run if that day is missed); update requests and alerts as set in Account Manager.`}
        uses="Google performance, reviews, work done and ranking from the latest audit."
        rules={['Only the sections switched on are included.', 'Switching Account Manager off in the menu stops all its emails.']}
        edit={edit}
        groups={['report']}
      />

      <Rule
        icon={Globe}
        title="Website report"
        status={<Status on={live.faq || live.blog} />}
        to="/automation/website"
        when={`2 a month — the ${nth(L.website.day1)} and the ${nth(L.website.day2)}, while Website & AI SEO is on.`}
        uses="The Website & AI SEO check of the business website (the Google profile’s website link)."
        rules={['The check runs automatically and its result is emailed to the Monthly report people.', 'Issues to fix also show in My Tasks.']}
        edit={edit}
        groups={['website']}
      />

      <Card className="flex items-start gap-3 p-5">
        <ShieldCheck className="mt-0.5 size-5 shrink-0 text-emerald-700" />
        <p className="text-[15px] text-ink/80">
          <b className="text-ink">Never done automatically:</b> AI-generated images, made-up offers or prices, phone numbers in posts, or anything posted while its switch is off. See what is planned on the{' '}
          <Link to="/automation/calendar" className="inline-flex items-center gap-1 font-semibold text-brand-800 hover:underline">
            <CalendarClock className="size-4" /> Calendar
          </Link>
          .
        </p>
      </Card>
    </div>
  )
}
