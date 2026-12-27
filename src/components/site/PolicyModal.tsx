// src/components/site/PolicyModal.tsx
// All policies of the website's Policies page in one place: add, edit, reorder, remove.
import { useState } from 'react'
import { ArrowUp, Plus, Trash2 } from 'lucide-react'
import { Button, Input, Label, Textarea } from '../ui/primitives'
import { Modal } from '../ui/Modal'
import type { Policy } from '../../lib/site/policy'

export function PolicyModal({ policies, onSave, onClose }: { policies: Policy[]; onSave: (p: Policy[]) => void | Promise<void>; onClose: () => void }) {
  const [list, setList] = useState<Policy[]>(policies.length ? policies : [{ title: '', body: '' }])
  const [error, setError] = useState('')
  const set = (k: number, p: Partial<Policy>) => {
    setError('')
    setList((l) => l.map((x, n) => (n === k ? { ...x, ...p } : x)))
  }
  const save = () => {
    const out = list.map((p) => ({ title: p.title.trim(), body: p.body.trim() })).filter((p) => p.title || p.body)
    if (out.some((p) => !p.title || !p.body)) return setError('Each policy needs a name and its text.')
    void onSave(out)
  }
  return (
    <Modal
      open
      onClose={onClose}
      title="Policies"
      size="lg"
      top
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save}>Save policies</Button>
        </>
      }
    >
      <div className="space-y-5">
        <p className="text-[15px] text-ink/80">All policies show on one page, in this order. A blank line starts a new paragraph, "## " makes a heading and "- " a bullet.</p>
        {list.map((p, k) => (
          <div key={k} className="space-y-3 rounded-xl border border-line p-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={`pol-t-${k}`}>Policy name</Label>
                <span className="flex gap-1">
                  {k > 0 && (
                    <button type="button" onClick={() => setList((l) => [...l.slice(0, k - 1), l[k], l[k - 1], ...l.slice(k + 1)])} className="rounded-md p-1.5 text-ink/70 hover:bg-canvas hover:text-ink" aria-label={`Move policy ${k + 1} up`}>
                      <ArrowUp className="size-4" />
                    </button>
                  )}
                  <button type="button" onClick={() => setList((l) => l.filter((_, n) => n !== k))} className="rounded-md p-1.5 text-ink/70 hover:bg-canvas hover:text-ink" aria-label={`Remove policy ${k + 1}`}>
                    <Trash2 className="size-4" />
                  </button>
                </span>
              </div>
              <Input id={`pol-t-${k}`} value={p.title} onChange={(e) => set(k, { title: e.target.value })} placeholder="e.g. Privacy policy, Refund policy, Terms and conditions" />
            </div>
            <div>
              <Label htmlFor={`pol-b-${k}`}>Text</Label>
              <Textarea id={`pol-b-${k}`} rows={8} value={p.body} onChange={(e) => set(k, { body: e.target.value })} placeholder="Paste the policy here" />
            </div>
          </div>
        ))}
        <Button variant="outline" icon={Plus} onClick={() => setList((l) => [...l, { title: '', body: '' }])}>
          Add another policy
        </Button>
        {error && <p className="text-[15px] font-medium text-red-700">{error}</p>}
      </div>
    </Modal>
  )
}
