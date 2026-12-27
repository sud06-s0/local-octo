// src/components/master/PendingList.tsx
// Business steps → Growth → Pending from client: what the client still has to send. Starts empty; everything is added by hand.
import { useState } from 'react'
import { Check, Plus, Trash2, Undo2 } from 'lucide-react'
import { Button, Card, Input, Label } from '../ui/primitives'
import { cn } from '../../lib/utils'
import type { ClientBoard, PendingItem } from '../../lib/ops'

export type Act = (action: string, body: Record<string, unknown>, ok?: string) => Promise<boolean>
const day = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
const today = () => new Date().toLocaleDateString('en-CA') // YYYY-MM-DD

export function PendingList({ board, canEdit, saving, act }: { board: ClientBoard; canEdit: boolean; saving: boolean; act: Act }) {
  const [title, setTitle] = useState('')
  const [due, setDue] = useState('')
  const items = board.items ?? []
  const open = items.filter((x) => !x.done_at)
  const done = items.filter((x) => x.done_at).sort((a, b) => b.done_at!.localeCompare(a.done_at!)).slice(0, 20)

  const add = async () => {
    if (title.trim() && (await act('pending-add', { title, due }, 'Added'))) (setTitle(''), setDue(''))
  }
  const row = (x: PendingItem) => {
    const late = !x.done_at && !!x.due_on && x.due_on < today()
    return (
      <div key={x.id} className="flex flex-wrap items-center gap-3 border-t border-line px-5 py-3.5">
        <div className="min-w-0 flex-1">
          <p className={cn('break-words text-[16px] font-medium', x.done_at ? 'text-muted' : 'text-ink')}>{x.title}</p>
          <p className={cn('text-[15px]', late ? 'font-medium text-red-700' : 'text-muted')}>
            {x.done_at ? `Received ${day(new Date(x.done_at).toLocaleDateString('en-CA'))}` : x.due_on ? `${late ? 'Late, due' : 'Due'} ${day(x.due_on)}` : 'No deadline'}
            {x.added_by && <span className="font-normal text-muted"> · added by {x.added_by}</span>}
          </p>
        </div>
        {canEdit && (
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="outline" icon={x.done_at ? Undo2 : Check} disabled={saving} onClick={() => act('pending-done', { id: x.id, done: !x.done_at })}>{x.done_at ? 'Not received' : 'Received'}</Button>
            <button type="button" disabled={saving} aria-label={`Delete ${x.title}`} onClick={() => act('pending-delete', { id: x.id }, 'Deleted')} className="rounded-lg p-2 text-red-700 hover:bg-red-50 disabled:opacity-50"><Trash2 className="size-4" /></button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {canEdit && (
        <Card className="p-5">
          <form className="grid items-end gap-4 sm:grid-cols-[minmax(0,1fr)_180px_auto]" onSubmit={(e) => (e.preventDefault(), void add())}>
            <div><Label htmlFor="w-title">What is pending from the client?</Label><Input id="w-title" value={title} maxLength={200} placeholder="e.g. New photos of the clinic" onChange={(e) => setTitle(e.target.value)} /></div>
            <div><Label htmlFor="w-due">Deadline</Label><Input id="w-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></div>
            <Button type="submit" icon={Plus} disabled={saving || !title.trim()}>Add</Button>
          </form>
        </Card>
      )}
      <Card className="overflow-hidden p-0">
        <p className="px-5 py-4 text-[17px] font-semibold text-ink">Pending{open.length ? ` (${open.length})` : ''}</p>
        {open.length ? open.map(row) : <p className="border-t border-line px-5 py-6 text-[16px] text-muted">Nothing added yet.</p>}
      </Card>
      {done.length > 0 && (
        <Card className="overflow-hidden p-0">
          <p className="px-5 py-4 text-[17px] font-semibold text-ink">Received</p>
          {done.map(row)}
        </Card>
      )}
    </div>
  )
}
