// src/pages/BusinessSteps.tsx
// /business/steps/<part>/<step>: the work of one part (Onboarding, Activation, Growth…) for the business that's open, step by
// step, done right here. Every change is looked at again, so the step turns green here and on the Master dashboard.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Gauge, Loader2, PlayCircle, RefreshCw, X } from 'lucide-react'
import { Button, Card } from '../components/ui/primitives'
import { useToast } from '../components/ui/Toast'
import { DemoVideo } from '../components/master/DemoVideo'
import { LOOK, StageSelect } from '../components/master/parts'
import { OnboardingWork, ProfileAudit, Work } from '../components/master/Work'
import { useStore } from '../store/AppStore'
import { useAuth } from '../store/AuthProvider'
import { cn } from '../lib/utils'
import { byLine, dueLine, errText, finished, ops, workPath, type ClientBoard, type Step } from '../lib/ops'

/** The last look at each business, shown at once when the page opens again */
const seen = new Map<string, ClientBoard>()
/** Function calls that change something (the others only read) */
const CHANGES = /"action":"(save|add|delete|remove|reply|ignore|approve|offer|generate|publish|post|select|choose|disconnect|finish|send|reopen|run|blog|faqs|upload|sync|render|make|optimize|import|create|build|update|set)/

export default function BusinessSteps() {
  const { activeBusinessId } = useStore()
  return activeBusinessId ? <Steps key={activeBusinessId} id={activeBusinessId} /> : null
}

function Steps({ id }: { id: string }) {
  const { part = '', step = '' } = useParams()
  const { access } = useAuth()
  const canEdit = access('business') === 'edit'
  const navigate = useNavigate()
  const toast = useToast()
  const [board, setBoard] = useState<ClientBoard | null>(() => seen.get(id) ?? null)
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [demo, setDemo] = useState('') // the step whose demo video is open
  const alive = useRef(true)
  const turn = useRef(0)

  const load = useCallback(
    async (fresh = false) => {
      const n = ++turn.current
      setChecking(true)
      try {
        const b = await ops<ClientBoard>('client', { businessId: id, fresh })
        seen.set(id, b)
        if (alive.current && n === turn.current) (setBoard(b), setError(''))
      } catch (e) {
        if (alive.current && n === turn.current) setError(errText(e))
      }
      if (alive.current && n === turn.current) setChecking(false)
    },
    [id],
  )
  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
    }
  }, [load])

  // Something was saved in a step: look again a moment later
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    let fresh = false
    const on = (e: Event) => {
      const { url, body } = (e as CustomEvent<{ url: string; body: string }>).detail
      const path = url.split('?')[0]
      if (/\/functions\/v1\/ops$|\/rest\/v1\/rpc\//.test(path)) return
      const fn = path.split('/functions/v1/')[1]
      // Onboarding saves while you type: only a new screen, the approval and the finish count
      if (fn === 'onboarding' ? !/"action":"(screen|approve|send|finish|reopen)/.test(body) : fn && !CHANGES.test(body)) return
      if (fn === 'optimize' || /"action":"(send|finish)/.test(body)) fresh = true
      clearTimeout(timer)
      timer = setTimeout(() => (void load(fresh), (fresh = false)), 2500)
    }
    const done = () => void load(true)
    window.addEventListener('lo:work', on)
    window.addEventListener('lo:setup-done', done)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('lo:work', on)
      window.removeEventListener('lo:setup-done', done)
    }
  }, [load])

  const steps = board?.steps.filter((s) => s.section === part) ?? []
  const at = new Map(board?.stages.map((s) => [s.id, s]))
  const found = steps.findIndex((s) => (s.key ?? s.id) === step)
  // No step in the address: the first one that isn't finished, and it stays that one while the work goes on
  const first = steps.find((s) => !finished(at.get(s.id))) ?? steps[0]
  // Onboarding is one screen with its own tabs. Its other steps (social links, website decision…) only open from a link
  const flow = part === 'onboarding'
  const whole = flow && (!!board?.pending || (steps.length > 0 && (found < 0 || step === 'onb_call')))
  // Optimisation opens on the profile audit (rating + what is failing), the steps come after it
  const audit = part === 'optimisation' && (!step || step === 'audit')
  useEffect(() => {
    if (first && found < 0 && !whole && !audit) navigate(workPath(first), { replace: true })
  }, [first, found, whole, audit, navigate])

  if (!board)
    return (
      <>
        <Back />
        {error ? <div className="rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</div> : <Card className="flex items-center justify-center gap-3 p-16 text-[16px] text-muted"><Loader2 className="size-5 animate-spin" /> Opening the steps…</Card>}
      </>
    )

  const act = async (action: string, body: Record<string, unknown>, ok?: string) => {
    setSaving(true)
    try {
      await ops(action, { businessId: id, ...body })
      if (ok) toast(ok)
      await load()
      return true
    } catch (e) {
      toast(errText(e), 'error')
      return false
    } finally {
      setSaving(false)
    }
  }
  const s = steps[found]
  const call = steps.find((x) => x.key === 'onb_call') // its demo video is the one of the running onboarding
  const st = s && at.get(s.id)
  const next = steps[found + 1]
  const counted = steps.filter((x) => at.get(x.id)?.stage !== 'idle').length
  const done = steps.filter((x) => finished(at.get(x.id))).length
  const title = board.sections.find((x) => x.key === part)?.title

  return (
    <div>
      <Back />
      {error && <div className="mb-5 rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</div>}

      {whole ? (
        <>
          {call && (
            <Card className="mb-5 flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <p className="text-[21px] font-semibold text-ink">{title}</p>
              <DemoButton open={demo === call.id} onClick={() => setDemo(demo === call.id ? '' : call.id)} />
              {demo === call.id && <Demo step={call} />}
            </Card>
          )}
          <OnboardingWork />
        </>
      ) : !steps.length ? (
        <Card className="p-8 text-[16px] text-ink">{title ? 'There are no steps here.' : 'This part is switched off.'}</Card>
      ) : (
        <div className={cn('grid grid-cols-[minmax(0,1fr)] items-start gap-5', !flow && 'lg:grid-cols-[270px_minmax(0,1fr)]')}>
          {!flow && <Card className="min-w-0 overflow-hidden p-0 lg:sticky lg:top-[106px] lg:max-h-[calc(100vh-126px)] lg:overflow-y-auto">
            <p className="flex items-center justify-between border-b border-line px-4 py-3 text-[17px] font-semibold text-ink">
              {title} <span className="text-[15px] font-medium text-muted">{done}/{counted}</span>
            </p>
            <ol className="flex overflow-x-auto p-1.5 lg:block">
              {part === 'optimisation' && (
                <li className="shrink-0">
                  <Link to={AUDIT} aria-current={audit ? 'step' : undefined} className={cn('flex items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2.5 text-[15px] text-ink', audit ? 'bg-brand-100 font-semibold' : 'hover:bg-canvas')}>
                    <Gauge className="size-6 shrink-0 text-brand-700" /> Profile audit
                  </Link>
                </li>
              )}
              {steps.map((x, i) => {
                const y = at.get(x.id)!
                const ok = finished(y)
                const Icon = LOOK[y.stage].icon
                return (
                  <li key={x.id} className="shrink-0">
                    {x.grp && x.grp !== steps[i - 1]?.grp && <p className="hidden px-3 pb-1 pt-3 text-sm font-semibold text-muted lg:block">{x.grp}</p>}
                    <Link to={workPath(x)} aria-current={x.id === s?.id ? 'step' : undefined} className={cn('flex items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2.5 text-[15px] leading-snug text-ink lg:whitespace-normal', x.id === s?.id ? 'bg-brand-100 font-semibold' : ok ? 'bg-emerald-50/70 hover:bg-emerald-50 lg:my-0.5' : 'hover:bg-canvas')}>
                      {ok ? (
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white"><Check className="size-4" strokeWidth={3} /></span>
                      ) : y.stage === 'wip' || y.stage === 'stuck' ? (
                        <Icon className={cn('size-6 shrink-0', LOOK[y.stage].color)} />
                      ) : (
                        <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-full border text-sm font-semibold', y.stage === 'flag' ? 'border-amber-600 text-amber-800' : 'border-gray-400 text-ink')}>{i + 1}</span>
                      )}
                      <span className="min-w-0">
                        {x.title}
                        {dueLine(y) && <span className={cn('block text-sm font-normal', y.late ? 'font-medium text-red-700' : 'text-muted')}>{dueLine(y)}</span>}
                      </span>
                    </Link>
                  </li>
                )
              })}
            </ol>
          </Card>}

          {audit && (
            <div className="min-w-0">
              <ProfileAudit />
              {first && <div className="mt-6 flex justify-end"><Link to={workPath(first)} className={cn(linkBtn, 'border-brand-700 bg-brand-700 text-white hover:bg-brand-800')}>Next: {first.title} <ArrowRight className="size-4" /></Link></div>}
            </div>
          )}
          {s && st && (
            <div className="min-w-0">
              <Card className={cn('mb-5 flex flex-wrap items-center gap-3 px-5 py-4', finished(st) && 'border-emerald-300 bg-emerald-50')}>
                <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
                  <h1 className="flex items-center gap-2 text-[21px] font-semibold leading-snug text-ink">
                    {finished(st) && <CheckCircle2 className="size-6 shrink-0 text-emerald-600" />}
                    {s.grp && !/^(monthly|every|profile health|pending)/i.test(s.grp) ? `${s.grp}: ${s.title}` : s.title}
                  </h1>
                  {dueLine(st) && <p className={cn('mt-0.5 text-[15px]', st.late ? 'font-medium text-red-700' : 'text-ink/75')}>{dueLine(st)}</p>}
                  {(st.at || st.stage === 'flag') && <p className={cn('mt-0.5 text-[15px]', st.stage === 'flag' ? 'text-amber-800' : 'text-ink/75')}>{st.stage === 'flag' ? st.text : byLine(st)}</p>}
                </div>
                <DemoButton open={demo === s.id} onClick={() => setDemo(demo === s.id ? '' : s.id)} />
                <button type="button" onClick={() => load(true)} disabled={checking} aria-label="Check again" title="Check again" className="rounded-lg p-2 text-ink hover:bg-canvas disabled:opacity-50"><RefreshCw className={cn('size-5', checking && 'animate-spin')} /></button>
                <StageSelect step={s} stage={st} disabled={saving || !canEdit} onChange={(stage) => act('stage', { stepId: s.id, stage })} />
                {demo === s.id && <Demo step={s} />}
              </Card>

              <Work key={s.id} board={board} step={s} stage={st} saving={saving} onSaveContact={(contact) => act('client-save', { contact }, 'Saved')} onDone={() => load()} canEdit={canEdit} act={act} />

              <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
                {flow ? <Link to="/business/steps/onboarding" className={cn(linkBtn, 'border-line bg-white text-ink hover:bg-canvas')}><ArrowLeft className="size-4" /> Onboarding</Link> : found > 0 || part === 'optimisation' ? <Link to={found > 0 ? workPath(steps[found - 1]) : AUDIT} className={cn(linkBtn, 'border-line bg-white text-ink hover:bg-canvas')}><ArrowLeft className="size-4" /> Back</Link> : <span />}
                <div className="flex flex-wrap gap-2">
                  {!finished(st) && canEdit && s.key !== 'gro_pending' && (
                    <Button variant="outline" size="lg" icon={Check} disabled={saving} onClick={async () => (await act('stage', { stepId: s.id, stage: 'done' }, 'Marked done')) && !flow && next && navigate(workPath(next))}>
                      Mark done
                    </Button>
                  )}
                  {!flow && next && <Link to={workPath(next)} className={cn(linkBtn, 'border-brand-700 bg-brand-700 text-white hover:bg-brand-800')}>Next: {next.title} <ArrowRight className="size-4" /></Link>}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const AUDIT = '/business/steps/optimisation/audit'
const linkBtn = 'inline-flex h-11 items-center gap-2 rounded-lg border px-5 text-[15px] font-medium'

function Back() {
  return (
    <Link to="/business" className="mb-4 inline-flex items-center gap-1.5 text-[15px] font-medium text-brand-800 hover:underline">
      <ArrowLeft className="size-4" /> Business
    </Link>
  )
}

function DemoButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <Button variant="soft" icon={open ? X : PlayCircle} aria-expanded={open} onClick={onClick}>
      {open ? 'Hide demo video' : 'Show demo video'}
    </Button>
  )
}
/** Opens under the button. Added per step in Master settings. */
function Demo({ step }: { step: Step }) {
  const { isOwner } = useAuth()
  return (
    <div className="w-full space-y-4 border-t border-line pt-4">
      {step.video ? (
        <div className="max-w-4xl"><DemoVideo video={step.video} title={step.title} /></div>
      ) : (
        <p className="text-[16px] text-ink">
          No demo video added for this step yet.{' '}
          {isOwner && <Link to="/master/settings" className="font-medium text-brand-800 underline">Add it in Master settings</Link>}
        </p>
      )}
      {step.how && <p className="whitespace-pre-wrap text-[16px] leading-relaxed text-ink">{step.how}</p>}
    </div>
  )
}
