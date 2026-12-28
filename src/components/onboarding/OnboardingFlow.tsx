// src/components/onboarding/OnboardingFlow.tsx
// Onboarding of a new business (/setup): 9 screens, one at a time. Each opens when the one before is finished (rules in
// supabase/functions/_shared/onboardingRules.ts, checked again on the server). Everything is saved as you type and after
// every screen, so a dropped call loses nothing. Server: the onboarding function.
// A client from before this onboarding (data.old) has all screens open, filled with what is known; the list on top says
// what is still missing, and it can be filled in any order, over time.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, Loader2, Lock } from 'lucide-react'
import { Button } from '../ui/primitives'
import { db, invokeFn } from '../../lib/supabase'
import { cn } from '../../lib/utils'
import { furthest, missing, SCREENS, type OnbData, type Progress } from '../../../supabase/functions/_shared/onboardingRules'
import { Categories, Connect, Health, Services } from './ScreensStart'
import { ApprovalScreen, Areas, ContentMap, Keywords, Launch } from './ScreensFinish'
import type { Any, Ctx, View } from './ui'
import { usePlainToast } from './ui'

const progressOf = (v: View): Progress => ({ data: v.data, profile: v.profile, approval: v.approval, heatmaps: Object.keys(v.heatmaps), sent: v.sent, map: v.map })

export function OnboardingFlow({ bid, first }: { bid: string; first: View }) {
  const toast = usePlainToast()
  const [v, setV] = useState(first)
  const old = !!first.data.old
  const [at, setAt] = useState(() => (first.finished_at ? 8 : old ? Math.max(0, SCREENS.findIndex((s) => missing(s.id, progressOf(first), first.logic))) : first.screen))
  const [busy, setBusy] = useState('')
  const [saving, setSaving] = useState(false)
  const [logo, setLogo] = useState('')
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

  const state = progressOf(v)
  const gaps = SCREENS.map((s, i) => ({ i, label: s.label, why: old ? missing(s.id, state, v.logic) : '' })).filter((x) => x.why)
  const max = v.finished_at ? 8 : furthest(state, v.logic)
  const cur = Math.min(at, max)
  const why = missing(SCREENS[cur].id, state, v.logic)

  // The approval link: look for the client's answer while this screen is open
  const waiting = SCREENS[cur].id === 'approval' && !!v.approvalUrl && !v.approval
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
      if (!v.finished_at) await call('screen', { screen: n })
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

      <nav aria-label="Onboarding screens" className="overflow-x-auto rounded-xl border border-line bg-white p-2 shadow-sm">
        <ol className="flex min-w-[900px] gap-1">
          {SCREENS.map((s, i) => {
            const done = old ? !gaps.some((g) => g.i === i) : i < max || (i === 8 && !!v.finished_at)
            return (
              <li key={s.id} className="flex-1">
                <button
                  type="button"
                  disabled={i > max}
                  aria-current={i === cur ? 'step' : undefined}
                  onClick={() => go(i)}
                  className={cn(
                    'flex w-full items-center justify-center gap-1.5 rounded-lg px-1.5 py-2.5 text-[15px] font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed',
                    i === cur ? 'bg-brand-700 text-white' : i > max ? 'text-ink/50' : 'text-ink hover:bg-brand-50',
                  )}
                >
                  {i > max ? <Lock className="size-4" /> : done && i !== cur ? <Check className="size-4 text-emerald-700" /> : <span>{i + 1}</span>}
                  {s.label}
                </button>
              </li>
            )
          })}
        </ol>
      </nav>

      {old && (
        <section aria-label="What is still missing" className="rounded-xl border border-line bg-white p-5 shadow-sm">
          <p className="text-[18px] font-semibold text-ink">{gaps.length ? `${SCREENS.length - gaps.length} of ${SCREENS.length} parts are filled` : 'Everything is filled'}</p>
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
      {cur === 8 && <Launch c={c} />}

      <div className="sticky bottom-3 z-20 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-white px-4 py-3 shadow-lg">
        <Button variant="outline" size="lg" icon={ArrowLeft} disabled={cur === 0} onClick={() => go(cur - 1)}>
          Back
        </Button>
        <p className="min-w-0 flex-1 text-right text-[15px] font-medium text-ink">{!old && cur < 8 && (cur === 7 && why && v.profile ? 'Waiting for approval' : why)}</p>
        {cur < 8 && (
          <Button size="lg" icon={busy ? Loader2 : ArrowRight} disabled={(!!why && !old) || !!busy} onClick={() => go(cur + 1)}>
            Next: {SCREENS[cur + 1].label}
          </Button>
        )}
      </div>
    </div>
  )
}
