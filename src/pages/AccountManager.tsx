// src/pages/AccountManager.tsx
// Automation → Account Manager: which emails Local Octo sends about this business and to whom.
// Saved in businesses.account_manager; sent by the account-manager edge function (daily cron). "Me" is the email of
// whoever saves this page.
import { useEffect, useState } from 'react'
import { Loader2, Save, Send, X } from 'lucide-react'
import { Button } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { useAuth } from '../store/AuthProvider'
import { useToast } from '../components/ui/Toast'
import { db, invokeFn } from '../lib/supabase'
import { cn } from '../lib/utils'

type AlertKey = 'lowReviews' | 'greatReviews' | 'greatImages' | 'profileChange' | 'needImages' | 'weeklySummary'
interface Alert {
  on: boolean
  to: 'me' | 'people'
  emails: string[]
}
type ReportSection = 'performance' | 'reviews' | 'work' | 'ranking'
interface ReportCfg {
  on: boolean
  to: 'me' | 'people'
  emails: string[]
  subject: string
  intro: string
  sections: Record<ReportSection, boolean>
}
const REPORT_SECTIONS: [ReportSection, string][] = [
  ['performance', 'Google performance — profile views, calls, website clicks, direction requests'],
  ['reviews', 'Reviews — new Google reviews and their average rating'],
  ['work', 'Work done — posts, photos, videos, FAQs and review replies'],
  ['ranking', 'Ranking — average Google Maps position from the latest audit'],
]
interface Value {
  report: ReportCfg
  updates: { on: boolean; everyDays: number; ask: 'me' | 'other' | 'both'; askEmails: string[]; copy: 'nobody' | 'me' | 'other' | 'both'; copyEmails: string[] }
  alerts: Record<AlertKey, Alert>
}

const ALERTS: [AlertKey, string, string][] = [
  ['lowReviews', 'You’re not getting enough reviews', 'Fewer than 4 new Google reviews in 30 days (at most once a week)'],
  ['greatReviews', 'Doing great with reviews', '3 or more five-star reviews in a week'],
  ['greatImages', 'Doing great with image uploading', '5 or more photos uploaded in a week'],
  ['profileChange', 'A change was made to your profile', 'Name, phone, website, description, hours or category changed on Google (checked daily)'],
  ['needImages', 'Need to upload more images', 'No new photos in 30 days (at most once a week)'],
  ['weeklySummary', 'Weekly Summary of Automations', 'Posts, replies, videos, photos and new reviews from the last 7 days'],
]
const DEFAULTS: Value = {
  report: {
    on: true,
    to: 'me',
    emails: [],
    subject: 'Your monthly report',
    intro: 'Here is how your Google Business Profile did over the last 30 days.',
    sections: { performance: true, reviews: true, work: true, ranking: true },
  },
  updates: { on: true, everyDays: 10, ask: 'me', askEmails: [], copy: 'me', copyEmails: [] },
  alerts: Object.fromEntries(ALERTS.map(([k]) => [k, { on: true, to: 'me', emails: [] }])) as unknown as Record<AlertKey, Alert>,
}
const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)

/** Email box: type an address and press Enter or comma; chips below. */
function Emails({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState('')
  const toast = useToast()
  const add = () => {
    const e = draft.trim().replace(/,$/, '').toLowerCase()
    if (!e) return
    if (!emailOk(e)) return toast('Enter a valid email', 'error')
    if (!value.includes(e)) onChange([...value, e])
    setDraft('')
  }
  return (
    <div className="mt-2 space-y-2">
      <input
        type="email"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ',') && (e.preventDefault(), add())}
        onBlur={add}
        placeholder="person@email.com"
        className="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm outline-none focus:border-brand-600"
      />
      {!!value.length && (
        <div className="flex min-h-10 flex-wrap gap-1.5 rounded-lg border border-line bg-white p-2">
          {value.map((e) => (
            <span key={e} className="inline-flex items-center gap-1 rounded bg-brand-50 px-2 py-0.5 text-xs text-brand-800">
              {e}
              <button type="button" onClick={() => onChange(value.filter((x) => x !== e))} aria-label={`Remove ${e}`}>
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

function Radio({ name, checked, onChange, children }: { name: string; checked: boolean; onChange: () => void; children: React.ReactNode }) {
  return (
    <label className={cn('flex cursor-pointer items-center gap-2.5 py-1 text-[15px]', checked ? 'font-medium text-ink' : 'text-ink/80')}>
      <input type="radio" name={name} checked={checked} onChange={onChange} className="size-4 accent-brand-700" />
      {children}
    </label>
  )
}

export default function AccountManager() {
  const { activeBusinessId } = useStore()
  const { user } = useAuth()
  const toast = useToast()
  const [v, setV] = useState<Value | null>(null)
  const [saved, setSaved] = useState('')
  const [stored, setStored] = useState(true) // false: never saved for this business, so nothing is emailed yet
  const [busy, setBusy] = useState<'' | 'save' | 'test'>('')
  const me = user.email

  useEffect(() => {
    if (!activeBusinessId) return
    setV(null)
    db()
      .from('businesses')
      .select('account_manager')
      .eq('id', activeBusinessId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) toast(error.message.includes('account_manager') ? 'Run the SQL for Account Manager first' : error.message, 'error')
        const s = (data?.account_manager ?? {}) as Partial<Value>
        const next: Value = {
          report: { ...DEFAULTS.report, ...(s.report ?? {}), sections: { ...DEFAULTS.report.sections, ...(s.report?.sections ?? {}) } },
          updates: { ...DEFAULTS.updates, ...(s.updates ?? {}) },
          alerts: Object.fromEntries(ALERTS.map(([k]) => [k, { ...DEFAULTS.alerts[k], ...(s.alerts?.[k] ?? {}) }])) as unknown as Record<AlertKey, Alert>,
        }
        setV(next)
        const has = !!(data?.account_manager as { me?: string } | null)?.me
        setStored(has)
        setSaved(has ? JSON.stringify(next) : '') // never saved: Save stays enabled for the recommended settings
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBusinessId])

  const save = async () => {
    if (!v || !activeBusinessId) return
    const needs = [
      v.updates.on && v.updates.ask !== 'me' && !v.updates.askEmails.length && 'who to ask',
      v.updates.on && (v.updates.copy === 'other' || v.updates.copy === 'both') && !v.updates.copyEmails.length && 'who gets a copy',
      ...ALERTS.filter(([k]) => v.alerts[k].on && v.alerts[k].to === 'people' && !v.alerts[k].emails.length).map(([, t]) => t),
      v.report.on && v.report.to === 'people' && !v.report.emails.length && 'Monthly report',
    ].filter(Boolean)
    if (needs.length) return toast(`Add an email for: ${needs.join(', ')}`, 'error')
    setBusy('save')
    try {
      const { data } = await db().from('businesses').select('account_manager').eq('id', activeBusinessId).maybeSingle()
      // Keep what the sender records (last sent, profile snapshot)
      const { error } = await db()
        .from('businesses')
        .update({ account_manager: { ...((data?.account_manager as object) ?? {}), ...v, me } })
        .eq('id', activeBusinessId)
      if (error) throw new Error(error.message)
      setSaved(JSON.stringify(v))
      setStored(true)
      toast('Saved')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save', 'error')
    } finally {
      setBusy('')
    }
  }

  const test = async () => {
    setBusy('test')
    try {
      const r = await invokeFn<{ sent: string[] }>('account-manager', { businessId: activeBusinessId })
      toast(r.sent.length ? `Sent ${r.sent.length} test email${r.sent.length === 1 ? '' : 's'}` : 'Nothing to send — switch an email on and save first')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not send', 'error')
    } finally {
      setBusy('')
    }
  }

  if (!v)
    return (
      <div className="flex h-60 items-center justify-center rounded-xl bg-white">
        <Loader2 className="size-6 animate-spin text-brand-700" />
      </div>
    )
  const set = (patch: Partial<Value>) => setV({ ...v, ...patch })
  const setU = (patch: Partial<Value['updates']>) => set({ updates: { ...v.updates, ...patch } })
  const setR = (patch: Partial<ReportCfg>) => set({ report: { ...v.report, ...patch } })
  const setA = (k: AlertKey, patch: Partial<Alert>) => set({ alerts: { ...v.alerts, [k]: { ...v.alerts[k], ...patch } } })
  const dirty = JSON.stringify(v) !== saved
  const box = 'rounded-xl border border-sky-100 bg-sky-50/60 p-5'

  return (
    <div className="rounded-xl border border-black/[0.04] bg-white p-5 shadow-[0_1px_3px_rgba(16,24,40,0.05)] sm:p-7">
      <p className="text-lg font-semibold text-ink">I’ll be the best Account Manager you’ve ever had!</p>
      <p className="mt-1.5 text-sm text-muted">
        To keep this business on track, Local Octo emails you or someone on your team when it needs something, and only when it’s important.
      </p>
      {!stored && (
        <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <b>Not switched on yet.</b> These are the recommended settings — nothing is emailed for this business until you click Save.
        </div>
      )}
      <p className="mt-6 text-[17px] font-semibold text-ink">I’ll email you when:</p>

      <div className="mt-4 space-y-5">
        <div className={box}>
          <label className="flex items-center gap-2.5 text-[17px] font-semibold text-ink">
            <input type="checkbox" checked={v.updates.on} onChange={(e) => setU({ on: e.target.checked })} className="size-4 accent-brand-700" />
            I want to know if there’s anything new in your business to post about
          </label>
          {v.updates.on && (
            <>
              <p className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4 text-[15px] text-muted">
                I’ll ask you for updates every
                <input
                  type="number"
                  min={1}
                  max={90}
                  value={v.updates.everyDays}
                  onChange={(e) => setU({ everyDays: Math.min(90, Math.max(1, Number(e.target.value) || 1)) })}
                  className="h-10 w-16 rounded-lg border border-line bg-white px-2 text-center text-ink"
                  aria-label="Days between update emails"
                />
                days
              </p>
              <div className="mt-4 grid gap-5 border-t border-line pt-4 md:grid-cols-2">
                <div>
                  <p className="font-semibold text-ink">Who should I ask?</p>
                  <div className="mt-2 rounded-lg border border-dashed border-line bg-white/60 p-3">
                    <Radio name="ask" checked={v.updates.ask === 'me'} onChange={() => setU({ ask: 'me' })}>Me ({me})</Radio>
                    <Radio name="ask" checked={v.updates.ask === 'other'} onChange={() => setU({ ask: 'other' })}>A different email</Radio>
                    <Radio name="ask" checked={v.updates.ask === 'both'} onChange={() => setU({ ask: 'both' })}>Me and another email address</Radio>
                    {v.updates.ask !== 'me' && <Emails value={v.updates.askEmails} onChange={(askEmails) => setU({ askEmails })} />}
                  </div>
                </div>
                <div>
                  <p className="font-semibold text-ink">Who should receive a copy of the response?</p>
                  <div className="mt-2 rounded-lg border border-dashed border-line bg-white/60 p-3">
                    <Radio name="copy" checked={v.updates.copy === 'nobody'} onChange={() => setU({ copy: 'nobody' })}>Nobody</Radio>
                    <Radio name="copy" checked={v.updates.copy === 'me'} onChange={() => setU({ copy: 'me' })}>Me ({me})</Radio>
                    <Radio name="copy" checked={v.updates.copy === 'other'} onChange={() => setU({ copy: 'other' })}>A different email</Radio>
                    <Radio name="copy" checked={v.updates.copy === 'both'} onChange={() => setU({ copy: 'both' })}>Me and another email address</Radio>
                    {(v.updates.copy === 'other' || v.updates.copy === 'both') && <Emails value={v.updates.copyEmails} onChange={(copyEmails) => setU({ copyEmails })} />}
                  </div>
                  <p className="mt-1.5 text-xs text-muted">Replies to the update email go to these people.</p>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Monthly report (the plan: every 30 days) */}
        <div className={box}>
          <label className="flex items-center gap-2.5 text-[17px] font-semibold text-ink">
            <input type="checkbox" checked={v.report.on} onChange={(e) => setR({ on: e.target.checked })} className="size-4 accent-brand-700" />
            Monthly report
          </label>
          <p className="ml-6.5 mt-0.5 pl-0.5 text-xs text-muted">Emailed every 30 days. Choose what it says and which sections go in. It shows on the Calendar.</p>
          {v.report.on && (
            <div className="mt-3 space-y-4 border-t border-line pt-3">
              <div>
                <p className="font-semibold text-ink">Who should get it?</p>
                <div className="mt-1">
                  <Radio name="report" checked={v.report.to === 'me'} onChange={() => setR({ to: 'me' })}>Me ({me})</Radio>
                  <Radio name="report" checked={v.report.to === 'people'} onChange={() => setR({ to: 'people' })}>Multiple people (e.g. the client)</Radio>
                  {v.report.to === 'people' && <Emails value={v.report.emails} onChange={(emails) => setR({ emails })} />}
                </div>
              </div>
              <label className="block">
                <span className="font-semibold text-ink">Subject</span>
                <input value={v.report.subject} onChange={(e) => setR({ subject: e.target.value.slice(0, 120) })} className="mt-1 h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink" />
              </label>
              <label className="block">
                <span className="font-semibold text-ink">Opening lines</span>
                <textarea value={v.report.intro} onChange={(e) => setR({ intro: e.target.value.slice(0, 1000) })} rows={3} className="mt-1 w-full rounded-lg border border-line bg-white p-3 text-sm text-ink" />
              </label>
              <div>
                <p className="font-semibold text-ink">What goes in</p>
                <div className="mt-1 space-y-1.5">
                  {REPORT_SECTIONS.map(([k, label]) => (
                    <label key={k} className="flex cursor-pointer items-start gap-2.5 text-sm text-ink">
                      <input type="checkbox" checked={v.report.sections[k]} onChange={(e) => setR({ sections: { ...v.report.sections, [k]: e.target.checked } })} className="mt-0.5 size-4 accent-brand-700" />
                      {label}
                    </label>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {ALERTS.map(([k, title, hint]) => {
          const a = v.alerts[k]
          return (
            <div key={k} className={box}>
              <label className="flex items-center gap-2.5 text-[17px] font-semibold text-ink">
                <input type="checkbox" checked={a.on} onChange={(e) => setA(k, { on: e.target.checked })} className="size-4 accent-brand-700" />
                {title}
              </label>
              <p className="ml-6.5 mt-0.5 pl-0.5 text-xs text-muted">{hint}</p>
              {a.on && (
                <div className="mt-3 border-t border-line pt-3">
                  <p className="font-semibold text-ink">Who should this alert go to?</p>
                  <div className="mt-1">
                    <Radio name={k} checked={a.to === 'me'} onChange={() => setA(k, { to: 'me' })}>Me ({me})</Radio>
                    <Radio name={k} checked={a.to === 'people'} onChange={() => setA(k, { to: 'people' })}>Multiple people</Radio>
                    {a.to === 'people' && <Emails value={a.emails} onChange={(emails) => setA(k, { emails })} />}
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>

      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button variant="outline" icon={busy === 'test' ? Loader2 : Send} onClick={test} disabled={!!busy || dirty}>
          Send test emails
        </Button>
        <Button icon={busy === 'save' ? Loader2 : Save} onClick={save} disabled={!!busy || !dirty}>
          Save
        </Button>
      </div>
    </div>
  )
}
