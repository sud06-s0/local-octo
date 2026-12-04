// src/components/messaging/ButtonsEditor.tsx
// Quick-reply buttons for a WhatsApp template (up to 3). Each tap can send the review link, send the private
// feedback link (and stop more review messages), or just record the answer on the contact.

import { Plus, X } from 'lucide-react'
import type { WaButton, WaButtonAction, WaTemplate } from '../../types'

export const ACTION_LABEL: Record<WaButtonAction, string> = {
  review: 'Send review link',
  feedback: 'Send private feedback link',
  second: 'Send second (photo) message',
  template: 'Send a template…',
  none: 'Just record the answer',
}
const KIND: Record<string, string> = { initial: 'First', initial_image: 'Photo', followup: 'Follow-up', followup_image: 'Follow-up photo' }

export const sameButtons = (a: WaButton[] = [], b: WaButton[] = []) => JSON.stringify(a) === JSON.stringify(b)

/** Buttons ready to save: labels trimmed, empty ones dropped. */
export const cleanButtons = (v: WaButton[]) =>
  v
    .map((b) => (b.action === 'template' ? { ...b, text: b.text.trim() } : { text: b.text.trim(), action: b.action }))
    .filter((b) => b.text)

/** A button that sends a template must have one picked. */
export const buttonsInvalid = (v: WaButton[]) => v.some((b) => !b.text.trim() || (b.action === 'template' && !b.templateId))

export function ButtonsEditor({ value, onChange, templates = [] }: { value: WaButton[]; onChange: (v: WaButton[]) => void; templates?: WaTemplate[] }) {
  const approved = templates.filter((t) => t.status === 'approved')
  const set = (i: number, patch: Partial<WaButton>) => onChange(value.map((b, j) => (j === i ? { ...b, ...patch } : b)))
  return (
    <div className="mt-4 rounded-xl p-4 ring-1 ring-line">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-ink">Quick reply buttons (optional)</p>
          <p className="text-xs text-muted">Up to 3 buttons under the message. Choose what happens when the customer taps each one.</p>
        </div>
        {value.length < 3 && (
          <button
            type="button"
            onClick={() => onChange([...value, { text: '', action: value.length === 0 ? 'review' : 'feedback' }])}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-brand-800 hover:bg-brand-50"
          >
            <Plus className="size-4" /> Add button
          </button>
        )}
      </div>
      {value.length > 0 && (
        <ul className="mt-3 space-y-2">
          {value.map((b, i) => (
            <li key={i} className="flex flex-wrap items-center gap-2">
              <input
                value={b.text}
                maxLength={25}
                onChange={(e) => set(i, { text: e.target.value })}
                placeholder={['Great', 'Okay', 'Not good'][i] ?? 'Button text'}
                className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-white px-3 text-sm"
                aria-label={`Button ${i + 1} text`}
              />
              <select
                value={b.action}
                onChange={(e) => set(i, { action: e.target.value as WaButtonAction })}
                className="h-10 rounded-lg border border-line bg-white px-2 text-sm"
                aria-label={`Button ${i + 1} action`}
              >
                {(Object.keys(ACTION_LABEL) as WaButtonAction[]).map((a) => (
                  <option key={a} value={a}>
                    {ACTION_LABEL[a]}
                  </option>
                ))}
              </select>
              <button type="button" onClick={() => onChange(value.filter((_, j) => j !== i))} className="rounded p-1.5 text-muted hover:text-red-700" aria-label="Remove button">
                <X className="size-4" />
              </button>
              {b.action === 'template' && (
                <select
                  value={b.templateId ?? ''}
                  onChange={(e) => set(i, { templateId: e.target.value })}
                  className="h-10 w-full rounded-lg border border-line bg-white px-2 text-sm"
                  aria-label={`Template for button ${i + 1}`}
                >
                  <option value="">Pick an approved template…</option>
                  {approved.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({KIND[t.kind] ?? t.kind}, {t.category ?? 'marketing'}): {t.body.slice(0, 60)}
                    </option>
                  ))}
                </select>
              )}
            </li>
          ))}
        </ul>
      )}
      {value.some((b) => !b.text.trim()) && <p className="mt-2 text-xs text-red-600">Give every button a label, or remove it.</p>}
      {value.some((b) => b.action === 'template' && !b.templateId) && <p className="mt-2 text-xs text-red-600">Pick the template to send.</p>}
      {value.some((b) => b.action === 'second') && (
        <p className="mt-2 text-xs text-muted">Each tap sends the second (photo) message with the review link. Test messages get the review link only.</p>
      )}
    </div>
  )
}
