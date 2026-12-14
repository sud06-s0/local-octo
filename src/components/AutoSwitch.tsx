// src/components/AutoSwitch.tsx
// An automation on/off switch that saves the moment it's flipped (one field inside a businesses jsonb column),
// e.g. automatic videos (video_settings.auto) or the weekly FAQ (widget_settings.autoFaq). Shown on the Calendar.
import { useEffect, useState } from 'react'
import { db } from '../lib/supabase'
import { useToast } from './ui/Toast'

export function AutoSwitch({
  businessId,
  column,
  field,
  title,
  on: onText,
  off: offText,
}: {
  businessId: string
  column: 'video_settings' | 'widget_settings'
  field: string
  title: string
  on: string
  off: string
}) {
  const toast = useToast()
  const [value, setValue] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setValue(null)
    db()
      .from('businesses')
      .select(column)
      .eq('id', businessId)
      .maybeSingle()
      .then(({ data }) => setValue(((data as Record<string, Record<string, unknown>> | null)?.[column]?.[field] ?? false) === true))
  }, [businessId, column, field])

  const flip = async (next: boolean) => {
    setBusy(true)
    setValue(next)
    const { data, error: readErr } = await db().from('businesses').select(column).eq('id', businessId).maybeSingle()
    const cur = ((data as Record<string, Record<string, unknown>> | null)?.[column] ?? {}) as Record<string, unknown>
    const { error } = readErr ? { error: readErr } : await db().from('businesses').update({ [column]: { ...cur, [field]: next } }).eq('id', businessId)
    setBusy(false)
    if (error) {
      setValue(!next)
      return toast(error.message, 'error')
    }
    toast(`${title}: ${next ? 'on' : 'off'}`)
  }

  return (
    <label className="mb-6 flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-line bg-white p-4 shadow-[0_1px_3px_rgba(16,24,40,0.05)]">
      <span>
        <span className="block font-semibold text-ink">{title}</span>
        <span className="mt-0.5 block text-sm text-ink/75">
          {value ? onText : offText} <span className="text-ink/60">Saves as soon as you switch it.</span>
        </span>
      </span>
      <input type="checkbox" role="switch" checked={!!value} disabled={busy || value === null} onChange={(e) => flip(e.target.checked)} className="peer sr-only" />
      <span className="relative mt-1 h-6 w-11 shrink-0 rounded-full bg-[#d4d4dd] transition-colors peer-checked:bg-brand-700 peer-disabled:opacity-60 after:absolute after:top-0.5 after:left-0.5 after:size-5 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-5" />
    </label>
  )
}
