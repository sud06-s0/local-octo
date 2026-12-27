// src/components/master/ClientCards.tsx
// Master dashboard and Business steps: a client's contact details, and the messages sent or scheduled to them.
import { useState } from 'react'
import { Button, Card, Input, Label } from '../ui/primitives'
import { Modal } from '../ui/Modal'
import { cn } from '../../lib/utils'
import { KIND, when, type ClientBoard, type Contact } from '../../lib/ops'

export function Messages({ board, disabled, onCancel }: { board: ClientBoard; disabled: boolean; onCancel: (id: string) => void }) {
  const waiting = board.messages.filter((m) => m.status === 'scheduled')
  const past = board.messages.filter((m) => m.status !== 'scheduled').slice(0, 10)
  if (!board.messages.length) return null
  return (
            <Card className="overflow-hidden p-0">
              <h2 className="border-b border-line px-5 py-4 text-[20px] font-semibold text-ink">Messages</h2>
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
                      {m.status === 'scheduled' && <Button size="sm" variant="danger" disabled={disabled} onClick={() => onCancel(m.id)}>Cancel</Button>}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
  )
}

export function ContactFields({ value, onChange }: { value: Contact; onChange: (c: Contact) => void }) {
  return (
    <div className="space-y-4">
      <div><Label htmlFor="c-name">Contact name</Label><Input id="c-name" value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} /></div>
      <div><Label htmlFor="c-email">Email</Label><Input id="c-email" value={value.email} onChange={(e) => onChange({ ...value, email: e.target.value })} /></div>
      <div><Label htmlFor="c-phone">Phone / WhatsApp</Label><Input id="c-phone" inputMode="tel" value={value.phone} onChange={(e) => onChange({ ...value, phone: e.target.value })} /></div>
      <div><Label htmlFor="c-cit">Citations</Label><Input id="c-cit" type="number" min={0} value={value.citations ?? ''} onChange={(e) => onChange({ ...value, citations: e.target.value === '' ? null : Number(e.target.value) })} /></div>
    </div>
  )
}
export function ClientDetails({ board, saving, onClose, onSave }: { board: ClientBoard; saving: boolean; onClose: () => void; onSave: (c: Contact) => void }) {
  const [contact, setContact] = useState(board.contact)
  return (
    <Modal
      open
      onClose={onClose}
      title="Client details"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={saving || JSON.stringify(contact) === JSON.stringify(board.contact)} onClick={() => onSave(contact)}>{saving ? 'Saving…' : 'Save'}</Button>
        </>
      }
    >
      <ContactFields value={contact} onChange={setContact} />
    </Modal>
  )
}
