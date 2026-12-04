// src/components/messaging/ButtonsEditor.tsx
// Quick-reply buttons for a WhatsApp template (up to 3). Each tap can send the review link, send the private
// feedback link (and stop more review messages), or just record the answer on the contact.

import { Plus, X } from 'lucide-react'
import type { WaButton, WaButtonAction } from '../../types'

export const ACTION_LABEL: Record<WaButtonAction, string> = {
  review: 'Send review link',
  feedback: 'Send private feedback link',
  none: 'Just record the answer',
}

export const sameButtons = (a: WaButton[] = [], b: WaButton[] = []) => JSON.stringify(a) === JSON.stringify(b)

/** Buttons ready to save: labels trimmed, empty ones dropped. */
export const cleanButtons = (v: WaButton[]) => v.map((b) => ({ ...b, text: b.text.trim() })).filter((b) => b.text)

export function ButtonsEditor({ value, onChange }: { value: WaButton[]; onChange: (v: WaButton[]) => void }) {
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
            </li>
          ))}
        </ul>
      )}
      {value.some((b) => !b.text.trim()) && <p className="mt-2 text-xs text-red-600">Give every button a label, or remove it.</p>}
    </div>
  )
}
