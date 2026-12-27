// src/pages/MasterClient.tsx
// Master dashboard of one client (/master/<business id>): the steps of each part with stage, time, demo video and messages.
import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { ArrowLeft, CheckCircle2, ExternalLink, Loader2, Mail, MessageCircle, Phone, PlayCircle, RefreshCw } from 'lucide-react'
import { Avatar, Button, Card, Input, Label } from '../components/ui/primitives'
import { Modal } from '../components/ui/Modal'
import { useToast } from '../components/ui/Toast'
import { DemoVideo } from '../components/master/DemoVideo'
import { MessageModal } from '../components/master/MessageModal'
import { useStore } from '../store/AppStore'
import { cn } from '../lib/utils'
import { errText, KIND, MESSAGE, ops, REPEAT, when, type ClientBoard, type Contact, type Step, type StepStage } from '../lib/ops'

const TONE: Record<StepStage['stage'], string> = {
  todo: 'border-line bg-white text-ink',
  wip: 'border-amber-300 bg-amber-50 text-amber-900',
  stuck: 'border-red-300 bg-red-50 text-red-800',
  done: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  ok: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  flag: 'border-red-300 bg-red-50 text-red-800',
}
const finished = (s: StepStage) => s.stage === 'done' || s.stage === 'ok'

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
  const [contact, setContact] = useState<Contact>({ name: '', email: '', phone: '', citations: null })
  const [allDone, setAllDone] = useState(false)

  const load = useCallback(
    async (fresh = false) => {
      setLoading(true)
      setError('')
      try {
        const b = await ops<ClientBoard>('client', { businessId: id, fresh })
        setBoard(b)
        setContact(b.contact)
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
  const open = steps.filter((s) => !finished(at.get(s.id)!))
  const act = async (key: string, action: string, body: Record<string, unknown>, done?: string) => {
    setSaving(key)
    try {
      await ops(action, { businessId: id, ...body })
      if (done) toast(done)
      await load()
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
  const waiting = board.messages.filter((m) => m.status === 'scheduled')
  const past = board.messages.filter((m) => m.status !== 'scheduled').slice(0, 10)

  return (
    <div className="mx-auto max-w-[1100px]">
      <Back />
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          {board.logo ? <img src={board.logo} alt="" className="size-14 rounded-xl border border-line bg-white object-contain" /> : <Avatar name={board.name} size={56} />}
          <div>
            <h1 className="text-[26px] font-medium leading-tight tracking-tight text-ink">{board.name}</h1>
            <p className="mt-0.5 text-[15px] text-muted">Added {new Date(board.added).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}{board.googleAt ? ` · Google read ${when(board.googleAt)}` : ''}</p>
          </div>
        </div>
        <Button variant="outline" icon={loading ? Loader2 : RefreshCw} disabled={loading} onClick={() => load(true)}>{loading ? 'Checking…' : 'Check again'}</Button>
      </div>
      {error && <div className="mb-6 rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</div>}

      <div className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7" role="tablist" aria-label="Parts">
        {board.sections.map((s) => {
          const mine = board.stages.filter((x) => board.steps.find((t) => t.id === x.id)?.section === s.key)
          const done = mine.filter(finished).length
          const stuck = mine.filter((x) => x.stage === 'stuck').length
          const on = s.key === part?.key
          const isLate = s.due !== null && s.due < 0 && done < mine.length
          return (
            <button key={s.key} role="tab" aria-selected={on} onClick={() => (setAllDone(false), setParams({ part: s.key }, { replace: true }))} className={cn('rounded-xl border px-3 py-3 text-left transition', on ? 'border-brand-700 bg-brand-100' : 'border-line bg-white hover:border-brand-300')}>
              <span className="block text-[15px] font-semibold leading-snug text-ink">{s.title}</span>
              <span className={cn('mt-1 block text-sm font-medium', stuck || isLate ? 'text-red-700' : done === mine.length ? 'text-emerald-700' : 'text-muted')}>{done} of {mine.length}{stuck ? ` · ${stuck} stuck` : isLate ? ' · late' : ''}</span>
            </button>
          )
        })}
      </div>

      {part && (
        <Card className="mb-8 overflow-hidden p-0">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-canvas px-5 py-4">
            <div>
              <h2 className="text-[20px] font-semibold text-ink">{part.title}</h2>
              {part.days && open.length > 0 && part.due !== null ? <p className={cn('text-[15px]', part.due < 0 ? 'font-medium text-red-700' : 'text-muted')}>To finish in {part.days} day{part.days === 1 ? '' : 's'} · {part.due < 0 ? `${-part.due} day${part.due === -1 ? '' : 's'} late` : part.due === 0 ? 'due today' : `${part.due} left`}</p> : null}
            </div>
            {open.length > 1 && !steps.some((s) => s.repeat === 'live') &&
              (allDone ? (
                <div className="flex items-center gap-2">
                  <span className="text-[15px] text-ink">Mark {open.length} steps done?</span>
                  <Button size="sm" disabled={!!saving} onClick={() => (setAllDone(false), act('all', 'section-done', { section: part.key }))}>Yes</Button>
                  <Button size="sm" variant="outline" onClick={() => setAllDone(false)}>No</Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" icon={CheckCircle2} disabled={!!saving} onClick={() => setAllDone(true)}>Mark all done</Button>
              ))}
          </div>
          {steps.length === 0 && <p className="px-5 py-8 text-[15px] text-muted">No steps here. Add them in Master settings.</p>}
          {steps.map((s, i) => {
            const st = at.get(s.id)!
            const msg = s.key ? MESSAGE[s.key] : undefined
            const live = s.repeat === 'live'
            return (
              <div key={s.id}>
                {s.grp && s.grp !== steps[i - 1]?.grp && <h3 className="border-t border-line bg-canvas px-5 py-2.5 text-[15px] font-semibold text-ink first:border-t-0">{s.grp}</h3>}
                <div className={cn('flex flex-col gap-3 px-5 py-4 md:flex-row md:items-center', i > 0 && 'border-t border-line')}>
                  <div className="min-w-0 flex-1">
                    <p className="text-[16px] font-medium text-ink">
                      {s.title}
                      {!live && s.repeat !== 'once' && !(s.grp && /every|month/i.test(s.grp)) && <span className="ml-2 text-sm font-normal text-muted">{REPEAT[s.repeat]}</span>}
                    </p>
                    {st.text && <p className={cn('mt-0.5 text-[15px]', st.stage === 'flag' ? 'text-red-700' : 'text-muted')}>{st.text}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {(s.video || s.how) && <Button size="sm" variant="soft" icon={PlayCircle} onClick={() => setDemo(s)}>{s.video ? 'Demo' : 'How to'}</Button>}
                    {msg && (msg.channel === 'email' || msg.channel === 'whatsapp') && <Button size="sm" variant="outline" icon={msg.channel === 'email' ? Mail : MessageCircle} onClick={() => setMessage(s)}>Send or schedule</Button>}
                    {msg?.channel === 'call' && (phone ? <a href={`tel:${phone}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-white px-3 text-sm font-medium text-ink hover:bg-canvas"><Phone className="size-4" /> Call</a> : <span className="text-sm text-muted">Add the phone number below</span>)}
                    {st.to && <Button size="sm" variant="outline" icon={ExternalLink} onClick={() => go(st.to)}>Open</Button>}
                    <div className="w-[176px]">
                      {st.stage === 'ok' ? (
                        <p className={cn('flex h-9 items-center justify-center gap-1.5 rounded-lg border text-[15px] font-semibold', TONE.ok)}><CheckCircle2 className="size-4" /> OK</p>
                      ) : (
                        <select
                          aria-label={`Stage of ${s.title}`}
                          value={st.stage}
                          disabled={!!saving}
                          onChange={(e) => act(s.id, 'stage', { stepId: s.id, stage: e.target.value })}
                          className={cn('h-9 w-full rounded-lg border px-2.5 text-[15px] font-semibold disabled:opacity-60', TONE[st.stage])}
                        >
                          {st.stage === 'flag' && <option value="flag">Needs fixing</option>}
                          {!live && <option value="todo">Not started</option>}
                          <option value="wip">WIP</option>
                          <option value="stuck">Stuck</option>
                          <option value="done">Done</option>
                          {s.key && st.by === 'you' && <option value="system">Let the system check</option>}
                        </select>
                      )}
                      {st.at && <p className="mt-1 text-center text-sm text-muted">{saving === s.id ? 'Saving…' : `${when(st.at)} · ${st.by === 'auto' ? 'system' : 'you'}`}</p>}
                    </div>
                  </div>
                </div>
              </div>
            )
          })}
        </Card>
      )}

      {part?.key === 'communication' && board.messages.length > 0 && (
        <Card className="mb-8 overflow-hidden p-0">
          <h2 className="border-b border-line bg-canvas px-5 py-4 text-[20px] font-semibold text-ink">Messages</h2>
          <div className="divide-y divide-line">
            {[...waiting, ...past].map((m) => (
              <div key={m.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0">
                  <p className="text-[16px] font-medium text-ink">{KIND[m.kind]} · {m.channel === 'email' ? 'Email' : 'WhatsApp'}</p>
                  <p className="break-words text-[15px] text-muted">{m.recipient}{m.repeat !== 'none' ? ` · every ${m.repeat}` : ''}</p>
                  {m.error && <p className={cn('text-[15px]', m.status === 'failed' ? 'text-red-700' : 'text-muted')}>{m.error}</p>}
                </div>
                <div className="flex items-center gap-3">
                  <span className={cn('text-[15px] font-medium', m.status === 'failed' ? 'text-red-700' : m.status === 'sent' ? 'text-emerald-700' : 'text-ink')}>
                    {m.status === 'scheduled' ? 'Goes out' : m.status === 'sent' ? 'Sent' : m.status === 'skipped' ? 'Skipped' : m.status === 'failed' ? 'Failed' : 'Sending'} {when(m.sent_at ?? m.send_at)}
                  </span>
                  {m.status === 'scheduled' && <Button size="sm" variant="danger" disabled={!!saving} onClick={() => act(m.id, 'unschedule', { id: m.id }, 'Cancelled')}>Cancel</Button>}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card className="p-5">
        <h2 className="mb-4 text-[20px] font-semibold text-ink">Client details</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div><Label htmlFor="c-name">Contact name</Label><Input id="c-name" value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} /></div>
          <div><Label htmlFor="c-email">Email</Label><Input id="c-email" value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} /></div>
          <div><Label htmlFor="c-phone">Phone / WhatsApp</Label><Input id="c-phone" inputMode="tel" value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} /></div>
          <div><Label htmlFor="c-cit">Citations</Label><Input id="c-cit" type="number" min={0} value={contact.citations ?? ''} onChange={(e) => setContact({ ...contact, citations: e.target.value === '' ? null : Number(e.target.value) })} /></div>
        </div>
        <div className="mt-4 flex justify-end">
          <Button disabled={!!saving || JSON.stringify(contact) === JSON.stringify(board.contact)} onClick={() => act('contact', 'client-save', { contact }, 'Saved')}>{saving === 'contact' ? 'Saving…' : 'Save'}</Button>
        </div>
      </Card>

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
