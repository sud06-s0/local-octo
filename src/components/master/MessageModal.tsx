// src/components/master/MessageModal.tsx
// Master dashboard: one message to a client. Email: send now or schedule. WhatsApp: opens WhatsApp with the text, or is
// scheduled with the message WhatsApp approved.
import { useEffect, useState } from 'react'
import { CalendarClock, Loader2, MessageCircle, Send } from 'lucide-react'
import { Button, Input, Label, Segmented, Textarea } from '../ui/primitives'
import { Modal } from '../ui/Modal'
import { useToast } from '../ui/Toast'
import { errText, KIND, ops, type ClientBoard, type MessageKind, type Step } from '../../lib/ops'

const WA_WORD: Record<string, string> = { approved: 'Approved', pending: 'Waiting for WhatsApp’s approval', rejected: 'Rejected by WhatsApp', not_created: 'Not sent for approval yet', off: 'WhatsApp is not set up' }
/** Tomorrow 10:00 on this computer's clock, for the date field */
const tomorrow = () => {
  const d = new Date(Date.now() + 86_400_000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T10:00`
}
const digits = (p: string) => {
  const d = p.replace(/\D/g, '').replace(/^0+/, '')
  return d.length === 10 ? `91${d}` : d
}

/** No onClose = shown on the page itself (Business steps), otherwise in a window */
export function MessageModal({ board, step, kind, channel, canApprove = true, onClose, onDone }: { board: ClientBoard; step: Step; kind: MessageKind; channel: 'email' | 'whatsapp'; canApprove?: boolean; onClose?: () => void; onDone: () => void }) {
  const toast = useToast()
  const wa = channel === 'whatsapp'
  const [mode, setMode] = useState<'now' | 'later'>('now')
  const [to, setTo] = useState(wa ? board.contact.phone : board.contact.email)
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [approvedText, setApprovedText] = useState('')
  const [status, setStatus] = useState('')
  const [at, setAt] = useState(tomorrow)
  const [repeat, setRepeat] = useState<'none' | 'week' | 'month'>(kind === 'weekly' ? 'week' : 'none')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [opened, setOpened] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let off = false
    ops<{ subject: string; body: string; whatsapp: string }>('draft', { businessId: board.id, kind })
      .then((d) => {
        if (off) return
        setSubject(d.subject)
        setBody(d.body)
        setApprovedText(d.whatsapp)
      })
      .catch((e) => !off && setError(errText(e)))
      .finally(() => !off && setLoading(false))
    if (wa) ops<Record<string, string>>('wa-status').then((s) => !off && setStatus(s[kind] ?? 'off')).catch(() => !off && setStatus('off'))
    return () => {
      off = true
    }
  }, [board.id, kind, wa])

  const run = async (action: string, extra: Record<string, unknown>, done: string) => {
    setBusy(true)
    setError('')
    try {
      await ops(action, { businessId: board.id, stepId: step.id, kind, channel, to, subject, body, ...extra })
      toast(done)
      if (!onClose) (setBusy(false), setOpened(false))
      onDone()
    } catch (e) {
      setError(errText(e))
      setBusy(false)
    }
  }
  const approve = async () => {
    setBusy(true)
    setError('')
    try {
      setStatus((await ops<Record<string, string>>('wa-submit'))[kind] ?? 'pending')
    } catch (e) {
      setError(errText(e))
    }
    setBusy(false)
  }
  const later = mode === 'later'
  // Repeating messages are written again each time
  const fixedText = later && (wa || repeat !== 'none')

  const buttons = (
        <>
          {onClose && <Button variant="outline" onClick={onClose}>Close</Button>}
          {later ? (
            <Button icon={CalendarClock} disabled={busy || loading || !to.trim() || !at || (wa && status !== 'approved')} onClick={() => run('schedule', { sendAt: new Date(at).toISOString(), repeat }, 'Scheduled')}>Schedule</Button>
          ) : wa ? (
            <>
              <Button
                variant={opened ? 'outline' : 'primary'}
                icon={MessageCircle}
                disabled={loading || digits(to).length < 11}
                onClick={() => {
                  window.open(`https://wa.me/${digits(to)}?text=${encodeURIComponent(body)}`, '_blank', 'noopener')
                  setOpened(true)
                }}
              >
                Open WhatsApp
              </Button>
              {opened && <Button disabled={busy} onClick={() => run('stage', { stage: 'done' }, 'Marked as sent')}>I sent it</Button>}
            </>
          ) : (
            <Button icon={busy ? Loader2 : Send} disabled={busy || loading || !to.trim() || !subject.trim() || !body.trim()} onClick={() => run('send', {}, 'Email sent')}>{busy ? 'Sending…' : 'Send now'}</Button>
          )}
        </>
  )
  const form = (
      <div className="space-y-5">
        <Segmented value={mode} onChange={setMode} options={[{ value: 'now', label: wa ? 'By hand' : 'Send now' }, { value: 'later', label: 'Schedule' }]} />
        {error && <p className="rounded-lg bg-red-50 px-4 py-3 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</p>}
        <div>
          <Label htmlFor="m-to">{wa ? 'WhatsApp number' : 'Email'}</Label>
          <Input id="m-to" value={to} onChange={(e) => setTo(e.target.value)} placeholder={wa ? '98765 43210' : 'client@example.com'} />
        </div>
        {later && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="m-at">Date and time</Label>
              <Input id="m-at" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
              <p className="mt-1.5 text-sm text-muted">It goes out within an hour of this time.</p>
            </div>
            <div>
              <Label htmlFor="m-rep">Repeat</Label>
              <select id="m-rep" value={repeat} onChange={(e) => setRepeat(e.target.value as typeof repeat)} className="h-10 w-full rounded-lg border border-line bg-white px-3 text-[15px] text-ink">
                <option value="none">Only once</option>
                <option value="week">Every week</option>
                <option value="month">Every month</option>
              </select>
            </div>
          </div>
        )}
        {later && wa && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line px-4 py-3">
            <p className="text-[15px] text-ink">
              WhatsApp approval: <span className="font-semibold">{status ? (WA_WORD[status] ?? status) : 'Checking…'}</span>
            </p>
            {status === 'not_created' && canApprove && <Button size="sm" variant="outline" disabled={busy} onClick={approve}>Send for approval</Button>}
          </div>
        )}
        {loading ? (
          <p className="flex items-center gap-2 py-6 text-[15px] text-muted"><Loader2 className="size-4 animate-spin" /> Writing the message…</p>
        ) : fixedText ? (
          <div>
            <Label>{wa ? 'Message' : 'Message with today’s numbers'}</Label>
            <p className="whitespace-pre-wrap rounded-lg bg-canvas px-4 py-3 text-[15px] leading-relaxed text-ink">{wa ? approvedText : body}</p>
            <p className="mt-1.5 text-sm text-muted">The numbers are updated each time it is sent.{repeat !== 'none' && (kind === 'reviews' || kind === 'photos') ? ' It is skipped when it isn’t needed.' : ''}</p>
          </div>
        ) : (
          <>
            {!wa && (
              <div>
                <Label htmlFor="m-sub">Subject</Label>
                <Input id="m-sub" value={subject} onChange={(e) => setSubject(e.target.value)} />
              </div>
            )}
            <div>
              <Label htmlFor="m-body">Message</Label>
              <Textarea id="m-body" rows={wa ? 8 : 12} value={body} onChange={(e) => setBody(e.target.value)} />
            </div>
          </>
        )}
      </div>
  )
  if (!onClose)
    return (
      <div>
        {form}
        <div className="mt-5 flex flex-wrap justify-end gap-2">{buttons}</div>
      </div>
    )
  return (
    <Modal open onClose={onClose} size="lg" title={`${KIND[kind]} · ${wa ? 'WhatsApp' : 'Email'}`} footer={buttons}>
      {form}
    </Modal>
  )
}
