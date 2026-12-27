// src/components/master/MessageData.tsx
// Business steps → Communication: the data of one step (email, WhatsApp or call) for this week or month. A message is written
// in a window from here; calls are made by hand.
//   Done = sent, or marked done · Pending = scheduled, or not sent yet · WIP = being sent, or set to WIP / Stuck
import { useState, type ReactNode } from 'react'
import { Mail, MessageCircle } from 'lucide-react'
import { Button, Card } from '../ui/primitives'
import { MessageModal } from './MessageModal'
import { day, StatusBoard, type BoardRow } from './StatusBoard'
import type { Act } from './PendingList'
import { istWeekStart } from '../../lib/plan'
import { byLine, KIND, MESSAGE, when, type ClientBoard, type Step, type StepStage } from '../../lib/ops'

export function MessageData({ board, step, stage, saving, canEdit, canApprove, act, onDone, call }: { board: ClientBoard; step: Step; stage: StepStage; saving: boolean; canEdit: boolean; canApprove: boolean; act: Act; onDone: () => void; call: ReactNode }) {
  const [write, setWrite] = useState(false)
  const { kind, channel } = MESSAGE[step.key!]
  const weekly = step.repeat === 'week'
  const now = new Date()
  const from = weekly ? istWeekStart(now) : new Date(now.getFullYear(), now.getMonth(), 1).getTime()
  const to = weekly ? from + 7 * 86_400_000 : new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime()

  const rows: BoardRow[] = board.messages
    .filter((m) => (m.step_id ? m.step_id === step.id : m.kind === kind && m.channel === channel))
    .filter((m) => m.status !== 'skipped' && (m.status === 'scheduled' || Date.parse(m.sent_at ?? m.send_at) >= from))
    .map((m) => ({
      id: m.id,
      title: m.subject || KIND[m.kind],
      at: m.sent_at ?? m.send_at,
      state: m.status === 'sent' ? 'done' : m.status === 'failed' ? 'failed' : m.status === 'sending' ? 'wip' : 'pending',
      note: [`${m.status === 'sent' ? 'Sent' : m.status === 'failed' ? 'Tried' : 'Goes out'} ${when(m.sent_at ?? m.send_at)}`, m.recipient, m.repeat !== 'none' && `every ${m.repeat}`, m.status === 'failed' && m.error].filter(Boolean).join(' · '),
      action: m.status === 'scheduled' && canEdit ? <Button size="sm" variant="danger" disabled={saving} onClick={() => act('unschedule', { id: m.id }, 'Cancelled')}>Cancel</Button> : undefined,
    }))
  // Nothing in the list says how it stands: the step itself does (calls, WhatsApp by hand, not sent yet)
  if (!rows.some((r) => r.state !== 'failed') && stage.stage !== 'ok') {
    const state = stage.stage === 'done' ? 'done' : stage.stage === 'wip' || stage.stage === 'stuck' ? 'wip' : 'pending'
    const word = channel === 'call' ? 'called' : 'sent'
    rows.push({ id: 'step', title: `${step.title}`, at: stage.at, state, note: state === 'done' ? `Marked done ${byLine(stage)}` : [stage.stage === 'stuck' ? 'Stuck' : state === 'wip' ? 'In progress' : `Not ${word} yet`, stage.text && !stage.text.startsWith('Not sent') && stage.text].filter(Boolean).join(' · ') })
  }

  return (
    <div className="space-y-5">
      {stage.stage === 'ok' && <p className="rounded-xl bg-emerald-50 px-5 py-4 text-[16px] font-medium text-emerald-800 ring-1 ring-emerald-200">{stage.text}</p>}
      <StatusBoard rows={rows} title={weekly ? 'This week' : 'This month'} sub={`${day(from)} to ${day(to - 1)}`} empty={channel === 'call' ? 'No call needed.' : 'Nothing sent or scheduled.'} />
      {channel === 'call' ? (
        call
      ) : (
        canEdit && (
          <Card className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <p className="text-[16px] text-ink">Send it now or schedule it.</p>
            <Button icon={channel === 'email' ? Mail : MessageCircle} onClick={() => setWrite(true)}>{channel === 'email' ? 'Write email' : 'Write WhatsApp message'}</Button>
          </Card>
        )
      )}
      {write && channel !== 'call' && <MessageModal board={board} step={step} kind={kind} channel={channel} canApprove={canApprove} onClose={() => setWrite(false)} onDone={() => (setWrite(false), onDone())} />}
    </div>
  )
}
