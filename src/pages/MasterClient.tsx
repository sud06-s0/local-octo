// src/pages/MasterClient.tsx
// Master dashboard of one client (/master/<business id>): the steps of each part with stage, time, demo video and messages.
import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { ArrowLeft, CheckCircle2, ChevronDown, Loader2, Mail, MessageCircle, Pencil, Phone, PlayCircle, RefreshCw } from 'lucide-react'
import { Button, Card } from '../components/ui/primitives'
import { Modal } from '../components/ui/Modal'
import { useToast } from '../components/ui/Toast'
import { DemoVideo } from '../components/master/DemoVideo'
import { ClientDetails, Messages } from '../components/master/ClientCards'
import { countPart, LOOK, PartList, StageSelect, summary, TEXT } from '../components/master/parts'
import { MessageModal } from '../components/master/MessageModal'
import { useStore } from '../store/AppStore'
import { cn } from '../lib/utils'
import { byLine, dueLine, errText, finished, MESSAGE, ops, when, workPath, type ClientBoard, type Step } from '../lib/ops'


export default function MasterClient() {
  const { id = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const toast = useToast()
  const { switchBusiness } = useStore()
  const [board, setBoard] = useState<ClientBoard | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState('')
  const [demo, setDemo] = useState<Step | null>(null)
  const [message, setMessage] = useState<Step | null>(null)
  const [allDone, setAllDone] = useState(false)
  const [details, setDetails] = useState(false)
  const [showDone, setShowDone] = useState(false)

  const load = useCallback(
    async (fresh = false) => {
      setLoading(true)
      setError('')
      try {
        const b = await ops<ClientBoard>('client', { businessId: id, fresh })
        setBoard(b)
      } catch (e) {
        setError(errText(e))
      }
      setLoading(false)
    },
    [id],
  )
  useEffect(() => {
    void load()
  }, [load])

  if (!board)
    return (
      <div className="mx-auto max-w-[1100px]">
        <Back />
        {error ? <div className="rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</div> : <Card className="flex items-center justify-center gap-3 p-16 text-[16px] text-muted"><Loader2 className="size-5 animate-spin" /> Checking this client…</Card>}
      </div>
    )

  const at = new Map(board.stages.map((s) => [s.id, s]))
  const part = board.sections.find((s) => s.key === params.get('part')) ?? board.sections[0]
  const steps = board.steps.filter((s) => s.section === part?.key)
  const counted = steps.filter((s) => at.get(s.id)!.stage !== 'idle').length
  const open = steps.filter((s) => !finished(at.get(s.id)!))
  const closed = steps.filter((s) => finished(at.get(s.id)!))
  const act = async (key: string, action: string, body: Record<string, unknown>, done?: string) => {
    setSaving(key)
    try {
      await ops(action, { businessId: id, ...body })
      if (done) toast(done)
      await load()
      setDetails(false)
    } catch (e) {
      toast(errText(e), 'error')
    }
    setSaving('')
  }
  const go = (to: string) => {
    switchBusiness(id)
    navigate(to)
  }
  const phone = board.contact.phone.replace(/[^\d+]/g, '')

  const row = (s: Step, before: Step | undefined) => {
    const st = at.get(s.id)!
    const msg = s.key ? MESSAGE[s.key] : undefined
    const look = LOOK[st.stage]
    const Icon = look.icon
    return (
      <div key={s.id}>
        {s.grp && s.grp !== before?.grp && <h3 className="px-5 pb-1 pt-5 text-[15px] font-semibold text-muted">{s.grp}</h3>}
        <div className="flex flex-col gap-2.5 px-5 py-3.5 md:flex-row md:items-center md:gap-4">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <Icon className={cn('mt-0.5 size-5 shrink-0', look.color)} aria-hidden />
            <div className="min-w-0">
              <p className="text-[16px] font-medium leading-snug text-ink">{s.title}</p>
              {st.text && <p className="mt-0.5 text-[15px] leading-snug text-muted">{st.text}</p>}
              {dueLine(st) && <p className={cn('mt-0.5 text-[15px]', st.late ? 'font-medium text-red-700' : 'text-muted')}>{dueLine(st)}</p>}
              {st.at && <p className="mt-0.5 text-sm text-muted">{saving === s.id ? 'Saving…' : byLine(st)}</p>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1 pl-8 md:justify-end md:pl-0">
            {(s.video || s.how) && <Button size="sm" variant="ghost" icon={PlayCircle} className="!text-ink" onClick={() => setDemo(s)}>{s.video ? 'Demo' : 'How to'}</Button>}
            {(msg?.channel === 'email' || msg?.channel === 'whatsapp') && <Button size="sm" variant="ghost" icon={msg.channel === 'email' ? Mail : MessageCircle} className="!text-brand-800" onClick={() => setMessage(s)}>Send</Button>}
            {msg?.channel === 'call' && (phone ? <a href={`tel:${phone}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-brand-800 hover:bg-canvas"><Phone className="size-4" /> Call</a> : <Button size="sm" variant="ghost" icon={Phone} className="!text-brand-800" onClick={() => setDetails(true)}>Add phone</Button>)}
            {s.key === 'opt_citations' && <Button size="sm" variant="ghost" className="!text-brand-800" onClick={() => setDetails(true)}>Enter number</Button>}
            {s.key && !msg && <Button size="sm" variant="ghost" className="!text-brand-800" onClick={() => go(workPath(s))}>Open</Button>}
            <StageSelect step={s} stage={st} disabled={!!saving} onChange={(stage) => act(s.id, 'stage', { stepId: s.id, stage })} />
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-[1200px]">
      <Back />
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-[26px] font-semibold leading-tight tracking-tight text-ink">{board.name}</h1>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" icon={Pencil} onClick={() => setDetails(true)}>Client details</Button>
          <Button variant="outline" icon={RefreshCw} disabled={loading} title={board.googleAt ? `Google profile read ${when(board.googleAt)}` : undefined} onClick={() => load(true)}>{loading ? 'Checking…' : 'Check again'}</Button>
        </div>
      </div>
      {error && <div className="mb-6 rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</div>}

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:gap-6">
        <PartList
          active={part?.key}
          onPick={(key) => (setAllDone(false), setShowDone(false), setParams({ part: key }, { replace: true }))}
          parts={board.sections.map((s) => {
            const x = summary(countPart(board, s.key))
            return { key: s.key, title: s.title, note: <span className={TEXT[x.tone]}>{x.text}</span> }
          })}
        />
        <div className="min-w-0 flex-1 space-y-6">
          {part && (
            <Card className="overflow-hidden p-0">
              <div className="flex min-h-[68px] flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
                <h2 className="text-[20px] font-semibold text-ink">
                  {part.title}
                  <span className="ml-2.5 text-[15px] font-normal text-muted">
                    {closed.length} of {counted} done
                    {part.days && open.length > 0 && part.due !== null ? <span className={cn(part.due < 0 && 'font-medium text-red-700')}> · {part.due < 0 ? `${-part.due} day${part.due === -1 ? '' : 's'} late` : part.due === 0 ? 'due today' : `${part.due} day${part.due === 1 ? '' : 's'} left`}</span> : null}
                  </span>
                </h2>
                {open.length > 1 && !steps.some((s) => s.repeat === 'live') &&
                  (allDone ? (
                    <div className="flex items-center gap-2">
                      <span className="text-[15px] text-ink">Mark {open.length} steps done?</span>
                      <Button size="sm" disabled={!!saving} onClick={() => (setAllDone(false), act('all', 'section-done', { section: part.key }))}>Yes</Button>
                      <Button size="sm" variant="outline" onClick={() => setAllDone(false)}>No</Button>
                    </div>
                  ) : (
                    <Button size="sm" variant="ghost" className="!text-ink" disabled={!!saving} onClick={() => setAllDone(true)}>Mark all done</Button>
                  ))}
              </div>
              {steps.length === 0 && <p className="px-5 py-8 text-[15px] text-muted">No steps here. Add them in Master settings.</p>}
              {steps.length > 0 && !open.length && <p className="flex items-center gap-2.5 px-5 py-6 text-[16px] font-medium text-emerald-700"><CheckCircle2 className="size-5" /> Everything here is done</p>}
              <div className="divide-y divide-line">{open.map((s, i) => row(s, open[i - 1]))}</div>
              {closed.length > 0 && (
                <>
                  <button aria-expanded={showDone} onClick={() => setShowDone(!showDone)} className="flex w-full items-center gap-2 border-t border-line bg-canvas px-5 py-3 text-left text-[15px] font-medium text-ink hover:bg-gray-100">
                    <ChevronDown className={cn('size-4 transition-transform', !showDone && '-rotate-90')} /> {closed.length} done
                  </button>
                  {showDone && <div className="divide-y divide-line border-t border-line">{closed.map((s, i) => row(s, closed[i - 1]))}</div>}
                </>
              )}
            </Card>
          )}

          {part?.key === 'communication' && <Messages board={board} disabled={!!saving} onCancel={(id) => act(id, 'unschedule', { id }, 'Cancelled')} />}
        </div>
      </div>

      {details && <ClientDetails board={board} saving={!!saving} onClose={() => setDetails(false)} onSave={(contact) => act('contact', 'client-save', { contact }, 'Saved')} />}
      {demo && (
        <Modal open onClose={() => setDemo(null)} title={demo.title} size="lg">
          <div className="space-y-4">
            {demo.video && <DemoVideo video={demo.video} title={demo.title} />}
            {demo.how && <p className="whitespace-pre-wrap text-[16px] leading-relaxed text-ink">{demo.how}</p>}
          </div>
        </Modal>
      )}
      {message?.key && MESSAGE[message.key] && (
        <MessageModal board={board} step={message} kind={MESSAGE[message.key].kind} channel={MESSAGE[message.key].channel as 'email' | 'whatsapp'} onClose={() => setMessage(null)} onDone={() => (setMessage(null), void load())} />
      )}
    </div>
  )
}

function Back() {
  return (
    <Link to="/master" className="mb-4 inline-flex items-center gap-1.5 text-[15px] font-medium text-brand-800 hover:underline">
      <ArrowLeft className="size-4" /> All clients
    </Link>
  )
}
