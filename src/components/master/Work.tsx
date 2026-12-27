// src/components/master/Work.tsx
// Business steps: the real work of each step, on the step itself. These are the app's own pages and forms, so whatever is
// done here is saved in the same place. What a login may open there still follows Settings → Users (Edit / View / Hide).
import { Suspense, useState, type ReactNode } from 'react'
import { ExternalLink, Loader2, Phone } from 'lucide-react'
import { Button, Card, Toggle } from '../ui/primitives'
import { ReviewLinkCard } from '../ReviewSlugField'
import { SocialControls, useSocialStatus, type Platform } from '../SocialConnect'
import { OwnWebsiteCard } from '../website/WebsiteChoice'
import { MyTasks } from '../MyTasks'
import { ContactFields } from './ClientCards'
import { MessageModal } from './MessageModal'
import { PendingList, type Act } from './PendingList'
import { useStore } from '../../store/AppStore'
import { useAuth } from '../../store/AuthProvider'
import { lazyPage } from '../../lib/lazyPage'
import { MESSAGE, type ClientBoard, type Contact, type Step, type StepStage } from '../../lib/ops'
import { SCREENS, type ScreenId } from '../../lib/screens'

const Setup = lazyPage(() => import('../../pages/Setup'))
const Business = lazyPage(() => import('../../pages/Business'))
const ProfileSteps = lazyPage(() => import('./ProfileSteps'))
const ContentMap = lazyPage(() => import('../../pages/ContentMap'))
const Website = lazyPage(() => import('../../pages/Website'))
const Photos = lazyPage(() => import('../../pages/Photos'))
const Posting = lazyPage(() => import('../../pages/Posting'))
const Videos = lazyPage(() => import('../../pages/Videos'))
const Calendar = lazyPage(() => import('../../pages/Calendar'))
const AccountManager = lazyPage(() => import('../../pages/AccountManager'))
const Automation = lazyPage(() => import('../../pages/Automation'))
const Audit = lazyPage(() => import('../../pages/Audit'))
const Reviews = lazyPage(() => import('../../pages/Reviews'))
const Contacts = lazyPage(() => import('../../pages/Contacts'))

const Spin = () => (
  <div className="flex h-48 items-center justify-center">
    <Loader2 className="size-7 animate-spin text-brand-700" />
  </div>
)
/** Shown as Settings → Users allows this login: hidden = a note, view = nothing can be changed */
function On({ screen, children }: { screen: ScreenId; children: ReactNode }) {
  const { access } = useAuth()
  const a = access(screen)
  if (a === 'hide') return <Card className="p-6 text-[16px] text-ink">This step needs <b>{SCREENS.find((s) => s.id === screen)?.label}</b>, which is hidden for your login. Ask the admin to allow it in Settings → Users.</Card>
  return <Suspense fallback={<Spin />}>{a === 'view' ? <fieldset disabled className="contents">{children}</fieldset> : children}</Suspense>
}

/** The whole onboarding, while it is running */
export const OnboardingWork = () => <On screen="business"><Setup /></On>

/** Optimisation → Profile audit: the rating and what is failing on Google */
export const ProfileAudit = () => <On screen="business"><ProfileSteps only={['checks']} /></On>

function Socials({ only }: { only?: Platform }) {
  const { status, error, reload } = useSocialStatus()
  const list = ([['meta', 'Facebook & Instagram'], ['linkedin', 'LinkedIn'], ['youtube', 'YouTube']] as [Platform, string][]).filter(([p]) => !only || p === only)
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {error && <p className="text-[15px] font-medium text-red-700 md:col-span-2">{error}</p>}
      {list.map(([p, name]) => (
        <Card key={p} className="p-5">
          <p className="text-[17px] font-semibold text-ink">{name}</p>
          <SocialControls platform={p} acc={status?.[p]} onChange={reload} handleReturn />
        </Card>
      ))}
    </div>
  )
}

function Switches() {
  const { state, updateSettings } = useStore()
  const { access } = useAuth()
  return (
    <Card className="px-5 py-2">
      <Automation only="switches" />
      <div className="flex min-h-14 items-center justify-between gap-3 border-t border-line py-2 text-[16px] font-medium text-ink">
        Review replies
        <Toggle checked={state.settings.ai.autoPostPositive} disabled={access('reviews') !== 'edit'} label="Automatic review replies" onChange={(v) => updateSettings('ai', { autoPostPositive: v })} />
      </div>
    </Card>
  )
}

function GoogleProfile() {
  const { state } = useStore()
  const b = state.settings.business
  const link = b.mapsUrl || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${b.name} ${b.address}`)}`
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3 p-5">
      <p className="text-[16px] text-ink">Open the live profile and check the name, category, photos, hours, services and website.</p>
      <a href={link} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-700 px-4 text-[15px] font-medium text-white hover:bg-brand-800">
        Open on Google <ExternalLink className="size-4" />
      </a>
    </Card>
  )
}

function Details({ board, saving, onSave }: { board: ClientBoard; saving: boolean; onSave: (c: Contact) => void }) {
  const [c, setC] = useState(board.contact)
  return (
    <Card className="max-w-xl p-5">
      <ContactFields value={c} onChange={setC} />
      <div className="mt-5 flex justify-end">
        <Button disabled={saving || JSON.stringify(c) === JSON.stringify(board.contact)} onClick={() => onSave(c)}>{saving ? 'Saving…' : 'Save'}</Button>
      </div>
    </Card>
  )
}

function Call({ board, stage, saving, onSave }: { board: ClientBoard; stage: StepStage; saving: boolean; onSave: (c: Contact) => void }) {
  const phone = board.contact.phone.replace(/[^\d+]/g, '')
  if (!phone) return <Details board={board} saving={saving} onSave={onSave} />
  return (
    <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
      <div>
        <p className="text-[18px] font-semibold text-ink">{board.contact.name || board.name}</p>
        <p className="text-[17px] text-ink">{board.contact.phone}</p>
        {stage.text && <p className="mt-1 text-[15px] text-muted">{stage.text}</p>}
      </div>
      <a href={`tel:${phone}`} className="inline-flex h-11 items-center gap-2 rounded-lg bg-brand-700 px-5 text-[16px] font-medium text-white hover:bg-brand-800">
        <Phone className="size-5" /> Call
      </a>
    </Card>
  )
}

export function Work({ board, step, stage, saving, canEdit, act, onSaveContact, onDone }: { board: ClientBoard; step: Step; stage: StepStage; saving: boolean; canEdit: boolean; act: Act; onSaveContact: (c: Contact) => void; onDone: () => void }) {
  const { activeBusinessId: bid } = useStore()
  const { isOwner } = useAuth()
  const key = step.key ?? ''
  const profile = (...only: string[]) => <On screen="business"><ProfileSteps only={only} /></On>
  const msg = MESSAGE[key]
  if (msg?.channel === 'call') return <Call key={board.contact.phone} board={board} stage={stage} saving={saving} onSave={onSaveContact} />
  if (msg) return <Card className="p-5"><MessageModal key={`${key}${board.contact.email}${board.contact.phone}`} board={board} step={step} kind={msg.kind} channel={msg.channel as 'email' | 'whatsapp'} canApprove={isOwner} onDone={onDone} /></Card>

  switch (key) {
    case 'onb_call':
      return <OnboardingWork />
    case 'onb_keywords':
      return <On screen="business"><Business only="keywords" /></On>
    case 'onb_description':
      return profile('description')
    case 'onb_categories':
      return profile('categories')
    case 'onb_services':
      return profile('services', 'service-descriptions')
    case 'onb_attributes':
      return profile('attributes')
    case 'onb_socials':
      return profile('social')
    case 'onb_audit':
    case 'gro_heatmap':
      return <On screen="audit"><Audit /></On>
    case 'onb_website':
    case 'act_website':
    case 'wk_website':
      return <On screen="automation"><Website /></On>
    case 'wk_blog':
      return <On screen="automation"><Website only="blog" /></On>
    case 'opt_website':
      return <On screen="business">{bid && <OwnWebsiteCard businessId={bid} onSaved={onDone} />}</On>
    case 'act_google':
      return <On screen="business"><GoogleProfile /></On>
    case 'act_map':
    case 'gro_map':
    case 'map_services':
    case 'map_filled':
    case 'map_confirmed':
      return <On screen="business"><ContentMap /></On>
    case 'act_photos':
    case 'gro_photos':
    case 'opt_photos':
    case 'opt_images':
      return <On screen="automation"><Photos /></On>
    case 'act_socials':
      return <On screen="automation"><Socials /></On>
    case 'opt_instagram':
    case 'opt_facebook':
      return <On screen="automation"><Socials only="meta" /></On>
    case 'opt_linkedin':
      return <On screen="automation"><Socials only="linkedin" /></On>
    case 'opt_youtube':
      return <On screen="automation"><Socials only="youtube" /></On>
    case 'act_automation':
      return <On screen="automation"><Switches /></On>
    case 'act_posts':
    case 'opt_post':
    case 'wk_gbp':
    case 'wk_facebook':
    case 'wk_instagram':
    case 'wk_linkedin':
      return <On screen="automation"><Posting /></On>
    case 'gro_offer':
      return <On screen="automation"><Posting only="offer" /></On>
    case 'opt_video':
    case 'opt_videos':
    case 'wk_video':
    case 'wk_youtube':
      return <On screen="automation"><Videos /></On>
    case 'wk_calendar':
      return <On screen="automation"><Calendar /></On>
    case 'act_mail':
      return <On screen="automation"><AccountManager /></On>
    case 'act_train':
      return <On screen="business"><Business only="train" /></On>
    case 'onb_replies':
      return <On screen="reviews"><Reviews /></On>
    case 'act_reply':
      return (
        <On screen="reviews">
          <ReviewLinkCard className="mb-6 p-5" />
          <Reviews />
        </On>
      )
    case 'act_tutorial':
      return <On screen="contacts"><ReviewLinkCard className="mb-6 p-5" /><Contacts /></On>
    case 'opt_unreplied':
      return <On screen="reviews"><ProfileSteps only={['replies', 'flags']} /></On>
    case 'opt_keywords':
    case 'opt_review':
    case 'opt_rating':
    case 'opt_frequency':
      return <On screen="contacts"><Contacts /></On>
    case 'gro_pending':
      return <PendingList board={board} canEdit={canEdit} saving={saving} act={act} />
    case 'opt_tasks':
      return <On screen="dashboard"><MyTasks /></On>
    case 'opt_citations':
      return <Details key={JSON.stringify(board.contact)} board={board} saving={saving} onSave={onSaveContact} />
  }
  return null
}
