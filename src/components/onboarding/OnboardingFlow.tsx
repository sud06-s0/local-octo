// src/components/onboarding/OnboardingFlow.tsx
// Onboarding of a new business (/setup): 10 tabs, one at a time (the 9 screens of the rules + Baseline audit before Launch). Each opens when the one before is finished (rules in
// supabase/functions/_shared/onboardingRules.ts, checked again on the server). Everything is saved as you type and after
// every screen, so a dropped call loses nothing. Server: the onboarding function.
// A client from before this onboarding (data.old) has all screens open, filled with what is known; the list on top says
// what is still missing, and it can be filled in any order, over time.
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Loader2 } from 'lucide-react'
import { Button } from '../ui/primitives'
import { db, invokeFn } from '../../lib/supabase'
import { cn } from '../../lib/utils'
import { furthest, missing, SCREENS, type OnbData, type OnbLogic, type Progress, type ScreenKey } from '../../../supabase/functions/_shared/onboardingRules'
import { Categories, Connect, Health, Services } from './ScreensStart'
import { ApprovalScreen, Areas, auditLeft, BaselineAudit, ContentMap, Keywords, Launch } from './ScreensFinish'
import type { Any, Ctx, View } from './ui'
import { Note, Title, usePlainToast, Working } from './ui'
import { useAuth } from '../../store/AuthProvider'

const FullAudit = lazy(() => import('../../pages/Audit'))
/** The tabs: the screens of the rules, with the baseline audit between Approval and Launch. The server knows 9 screens:
 *  the audit is saved there as the last one (8), like Launch. */
const AUDIT = 8
const LAUNCH = 9
const TABS: { id: ScreenKey | 'audit'; label: string }[] = [...SCREENS.slice(0, 8), { id: 'audit', label: 'Baseline audit' }, SCREENS[8]]
const auditOpen = (v: View) => !v.data.old && !v.finished_at && !v.sent && auditLeft(v).left.length > 0

const progressOf = (v: View): Progress => ({ data: v.data, profile: v.profile, approval: v.approval, heatmaps: Object.keys(v.heatmaps), sent: v.sent, map: v.map })
/** '' when a tab is finished, else what is missing */
function lacks(i: number, v: View, state: Progress, L: OnbLogic): string {
  const id = TABS[i].id
  if (id !== 'audit') return missing(id, state, L)
  if (v.data.old) return '' // these clients have their audits in Audit
  if (!v.approval) return 'The client has not approved yet'
  return auditOpen(v) ? 'Run the baseline audit' : ''
}

export function OnboardingFlow({ bid, first }: { bid: string; first: View }) {
  const toast = usePlainToast()
  const [v, setV] = useState(first)
  const old = !!first.data.old
  const [at, setAt] = useState(() => (first.finished_at ? LAUNCH : old ? Math.max(0, TABS.findIndex((_, i) => lacks(i, first, progressOf(first), first.logic))) : first.screen < 8 ? first.screen : auditOpen(first) ? AUDIT : LAUNCH))
  const [busy, setBusy] = useState('')
  const [saving, setSaving] = useState(false)
  const [logo, setLogo] = useState('')
  const [audited, setAudited] = useState(false) // old clients: is there an audit?
  const dirty = useRef(new Map<keyof OnbData, unknown>())
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const chain = useRef<Promise<unknown>>(Promise.resolve())

  useEffect(() => {
    db()
      .from('businesses')
      .select('post_settings, video_settings')
      .eq('id', bid)
      .maybeSingle()
      .then(({ data }) => setLogo(String((data?.post_settings as Any)?.logoUrl || (data?.video_settings as Any)?.logoUrl || '')))
  }, [bid])

  useEffect(() => {
    if (!old) return
    db()
      .from('business_audits')
      .select('id', { count: 'exact', head: true })
      .eq('business_id', bid)
      .then(({ count }) => setAudited(!!count))
  }, [bid, old])

  /** One request at a time; what was typed meanwhile stays on top of the answer. */
  const call = useCallback(
    (action: string, extra: Any = {}) => {
      const p = chain.current.then(async () => {
        const r = await invokeFn<View>('onboarding', { action, businessId: bid, ...extra })
        setV({ ...r, data: { ...r.data, ...Object.fromEntries(dirty.current) } })
        return r
      })
      chain.current = p.catch(() => {})
      return p
    },
    [bid],
  )
  const flush = useCallback(async () => {
    clearTimeout(timer.current)
    const list = [...dirty.current]
    if (!list.length) return void (await chain.current)
    setSaving(true)
    try {
      for (const [section, value] of list) {
        await call('save', { section, value })
        if (dirty.current.get(section) === value) dirty.current.delete(section)
      }
    } finally {
      setSaving(false)
    }
  }, [call])
  const later = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => flush().catch((e) => toast(e instanceof Error ? e.message : 'Could not save', 'error')), 900)
  }, [flush, toast])
  useEffect(() => () => void (dirty.current.size && flush().catch(() => {})), [flush])

  const [failed, setFailed] = useState<Ctx['failed']>(null)
  const run: Ctx['run'] = async (action, extra) => {
    setBusy(action)
    setFailed(null)
    try {
      await flush()
      const r = await call(action, extra)
      if (action === 'finish' && r.finished_at) window.dispatchEvent(new Event('lo:setup-done'))
      return r
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Something went wrong'
      setFailed({ action, message })
      toast(message, 'error')
      return null
    } finally {
      setBusy('')
    }
  }
  const locked = !!v.approval || !!v.finished_at
  const c: Ctx = {
    v,
    bid,
    busy,
    failed,
    locked,
    edit: (s, value) => {
      if (locked) return
      dirty.current.set(s, value)
      setV((cur) => ({ ...cur, data: { ...cur.data, [s]: value } }))
      later()
    },
    run,
    go: (n) => void go(n),
    ask: (action, extra) => invokeFn('onboarding', { action, businessId: bid, ...extra }),
  }

  const { access } = useAuth()
  const state = progressOf(v)
  const gaps = TABS.map((s, i) => ({ i, label: s.label, why: old ? lacks(i, v, state, v.logic) : '' })).filter((x) => x.why)
  const far = furthest(state, v.logic)
  const max = v.finished_at ? LAUNCH : far < 8 ? far : auditOpen(v) ? AUDIT : LAUNCH
  // Approval edits the earlier parts in place: once it is open it stays open, also while a part is not complete for a moment
  const [stay, setStay] = useState(false)
  const cur = at === 7 && stay && !v.finished_at ? 7 : Math.min(at, max)
  useEffect(() => setStay(cur === 7), [cur])
  const why = lacks(cur, v, state, v.logic)

  // Narrow screens: keep the open tab in view
  const bar = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = bar.current?.querySelector<HTMLElement>('[aria-current="step"]')?.closest('li')
    if (el && bar.current) bar.current.scrollTo({ left: el.offsetLeft - bar.current.clientWidth / 2 + el.clientWidth / 2, behavior: 'smooth' })
  }, [cur])

  // The approval link: look for the client's answer while this screen is open
  const waiting = TABS[cur].id === 'approval' && !!v.approvalUrl && !v.approval
  useEffect(() => {
    if (!waiting) return
    const t = setInterval(() => document.visibilityState === 'visible' && !dirty.current.size && call('get').catch(() => {}), 15_000)
    return () => clearInterval(t)
  }, [waiting, call])

  async function go(n: number) {
    setAt(n)
    window.scrollTo({ top: 0, behavior: 'smooth' })
    try {
      await flush()
      if (!v.finished_at) await call('screen', { screen: Math.min(n, 8) })
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save', 'error')
    }
  }

  return (
    <div className="onboarding-theme mx-auto max-w-6xl space-y-5 pb-28">
      <header className="flex flex-wrap items-center gap-4 onboarding-gradient rounded-xl px-5 py-4 text-white">
        {logo && <img src={logo} alt="" className="h-14 max-w-36 rounded-lg bg-white object-contain p-1.5" />}
        <div className="min-w-0 flex-1">
          <h1 className="text-[20px] font-semibold">{v.profile?.title ?? v.data.place?.name ?? 'New business'}</h1>
          <p className="text-[15px] font-medium text-white">{v.profile?.address ?? v.data.place?.address}</p>
        </div>
        <p className="rounded-lg bg-white px-3 py-1.5 text-[15px] font-medium text-ink">
          {saving ? 'Saving…' : 'Saved'}
          {v.manager_name && ` · Started by ${v.manager_name}`}
        </p>
      </header>

      <nav aria-label="Onboarding screens" ref={bar} className="sticky top-[72px] z-20 overflow-x-auto rounded-xl border border-line bg-white px-2 py-3 shadow-sm lg:top-[90px]">
        <ol className="grid min-w-[880px] grid-cols-10">
          {TABS.map((s, i) => {
            const done = old ? (i === AUDIT ? audited : !gaps.some((g) => g.i === i)) : i < max || (i === LAUNCH && !!v.finished_at)
            const here = i === cur
            return (
              <li key={s.id} className="relative">
                {i > 0 && <span aria-hidden className="absolute top-4 right-1/2 left-[-50%] mx-[22px] h-px bg-gray-300" />}
                <button
                  type="button"
                  disabled={i > max}
                  aria-current={here ? 'step' : undefined}
                  onClick={() => go(i)}
                  className="group relative flex w-full flex-col items-center gap-1.5 rounded-lg focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed"
                >
                  <span
                    className={cn(
                      'flex size-8 items-center justify-center rounded-full border text-[15px] font-semibold transition-colors',
                      here ? 'border-brand-700 bg-brand-700 text-white' : done ? 'border-emerald-700 bg-emerald-700 text-white' : i > max ? 'border-gray-300 bg-white text-ink/50' : 'border-gray-400 bg-white text-ink group-hover:border-brand-700',
                    )}
                  >
                    {i + 1}
                  </span>
                  <span className={cn('text-[14px] leading-tight whitespace-nowrap', here ? 'font-semibold text-brand-800' : i > max ? 'font-medium text-ink/50' : 'font-medium text-ink group-hover:text-brand-800')}>
                    {s.label}
                    {done && <span className="sr-only"> (done)</span>}
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
      </nav>

      {old && (
        <section aria-label="What is still missing" className="rounded-xl border border-line bg-white p-5 shadow-sm">
          <p className="text-[18px] font-semibold text-ink">{gaps.length ? `${gaps.length} part${gaps.length === 1 ? '' : 's'} left to fill` : 'Everything is filled'}</p>
          {gaps.length > 0 && (
            <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
              {gaps.map((g) => (
                <li key={g.i}>
                  <button type="button" onClick={() => go(g.i)} className={cn('flex w-full flex-wrap items-center gap-x-4 gap-y-0.5 px-4 py-3 text-left text-[15px] text-ink hover:bg-brand-50', g.i === cur && 'bg-brand-50')}>
                    <b className="w-32 shrink-0">{g.label}</b>
                    <span className="min-w-0 flex-1">{g.why}</span>
                    <ArrowRight className="size-4 shrink-0 text-brand-700" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {locked && !v.finished_at && cur < 7 && <p className="rounded-lg bg-sky-50 px-4 py-3 text-[15px] text-sky-950 ring-1 ring-sky-300">This is approved, so it can’t be edited. Reopen it on the Approval screen to change something.</p>}

      {cur === 0 && <Connect c={c} logo={logo} onLogo={setLogo} />}
      {cur === 1 && <Health c={c} />}
      {cur === 2 && <Categories c={c} />}
      {cur === 3 && <Services c={c} />}
      {cur === 4 && <Keywords c={c} />}
      {cur === 5 && <Areas c={c} />}
      {cur === 6 && <ContentMap c={c} />}
      {cur === 7 && <ApprovalScreen c={c} />}
      {cur === AUDIT &&
        (!old ? (
          <BaselineAudit c={c} />
        ) : access('audit') === 'hide' ? (
          <><Title n={9}>Baseline audit</Title><Note>Audit is hidden for your login.</Note></>
        ) : (
          <><Title n={9}>Baseline audit</Title><Suspense fallback={<Working>Opening the audit…</Working>}><FullAudit /></Suspense></>
        ))}
      {cur === LAUNCH && <Launch c={c} />}

      <div className="sticky bottom-3 z-20 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-white px-4 py-3 shadow-lg">
        <Button variant="outline" size="lg" icon={ArrowLeft} disabled={cur === 0} onClick={() => go(cur - 1)}>
          Back
        </Button>
        <p className="min-w-0 flex-1 text-right text-[15px] font-medium text-ink">{!old && (cur === 7 && why && v.profile ? 'Waiting for approval' : why)}</p>
        {cur < LAUNCH && (
          <Button size="lg" icon={busy ? Loader2 : ArrowRight} disabled={(!!why && !old) || !!busy} onClick={() => go(cur + 1)}>
            Next: {TABS[cur + 1].label}
          </Button>
        )}
      </div>
    </div>
  )
}
