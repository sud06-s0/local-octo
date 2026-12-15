// src/components/logic/LogicEditor.tsx
// Editing Rules & Logic (agency only): a scope switch (all businesses / only this business) and a form per group.
// "All businesses" saves into logic_settings 'global' (only values changed from the defaults are kept);
// "Only this business" saves into businesses.logic (only values that differ from the all-businesses value).

import { useEffect, useState } from 'react'
import { RotateCcw, Save } from 'lucide-react'
import { Button } from '../ui/primitives'
import { useToast } from '../ui/Toast'
import { db } from '../../lib/supabase'
import { DEFAULT_LOGIC, type Field, type Group, type LogicPatch, type LogicState } from '../../lib/logic'
import { cn } from '../../lib/utils'

export type Scope = 'all' | 'business'
type Vals = Record<string, string | number>
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const input = 'h-10 rounded-lg border border-line bg-white px-3 text-[15px] text-ink outline-none focus:border-brand-500 focus:ring-3 focus:ring-brand-100'

export function ScopeBar({ scope, onScope, businessName }: { scope: Scope; onScope: (s: Scope) => void; businessName: string }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-white p-3 pl-4">
      <span className="text-sm font-semibold text-ink">Changes apply to</span>
      <div className="flex rounded-lg border border-line p-0.5 text-sm font-medium" role="radiogroup" aria-label="Changes apply to">
        {(
          [
            ['all', 'All businesses'],
            ['business', `Only ${businessName || 'this business'}`],
          ] as const
        ).map(([v, l]) => (
          <button key={v} type="button" role="radio" aria-checked={scope === v} onClick={() => onScope(v)} className={cn('rounded-md px-3 py-1.5', scope === v ? 'bg-brand-700 text-white' : 'text-ink/70 hover:text-ink')}>
            {l}
          </button>
        ))}
      </div>
      <span className="text-sm text-ink/60">{scope === 'all' ? 'The default for every business (a business’s own changes still win).' : 'Only this business; everything else keeps the all-businesses value.'}</span>
    </div>
  )
}

/** Shows a value the way the form would (for "what's used now" text). */
export function show(f: Field, v: unknown): string {
  if (f.type === 'weekday') return WEEKDAYS[Number(v)] ?? String(v)
  if (f.type === 'select') return String(f.options?.find(([o]) => o === v)?.[1] ?? v)
  if (f.type === 'text') return String(v || '—')
  return `${Number(v).toLocaleString('en-IN')}${f.unit ? ` ${f.unit}` : ''}`
}

export function GroupEditor({ group, state, scope, businessId, onSaved, onClose }: { group: Group; state: LogicState; scope: Scope; businessId: string; onSaved: () => void; onClose: () => void }) {
  const toast = useToast()
  const gid = group.id
  const shown = () => ({ ...((scope === 'all' ? state.base : state.merged)[gid] as Vals) })
  const [v, setV] = useState<Vals>(shown)
  const [busy, setBusy] = useState(false)
  useEffect(() => setV(shown()), [scope, state]) // eslint-disable-line react-hooks/exhaustive-deps

  const defaults = DEFAULT_LOGIC[gid] as Vals
  const baseVals = state.base[gid] as Vals
  const own = (state.business[gid] ?? {}) as Vals
  const glob = (state.global[gid] ?? {}) as Vals
  // What a field falls back to when reset in this scope
  const fallback = (k: string) => (scope === 'all' ? defaults[k] : baseVals[k])
  const changed = (k: string) => (scope === 'all' ? k in glob : k in own)

  const save = async () => {
    const n = (k: string) => Number(v[k])
    if ('minWords' in v && n('minWords') > n('maxWords')) return toast('The shortest can’t be longer than the longest', 'error')
    if ('quickWinFrom' in v && n('quickWinFrom') > n('quickWinTo')) return toast('Quick win “from” must be lower than “to”', 'error')
    if ('slipsMin' in v && n('slipsMin') > n('slipsMax')) return toast('Typing slips: “at least” can’t be more than “at most”', 'error')
    if ('minPick' in v && n('minPick') > n('maxPick')) return toast('“Pick at least” can’t be more than “Pick at most”', 'error')
    if ('averageFrom' in v && n('averageFrom') >= n('hardFrom')) return toast('“Average from” must be lower than “Hard from”', 'error')
    if ('reviewCut1' in v && !(n('reviewCut1') <= n('reviewCut2') && n('reviewCut2') <= n('reviewCut3'))) return toast('Review gap steps must go up', 'error')
    if ('ratingCut1' in v && n('ratingCut1') > n('ratingCut2')) return toast('Rating gap steps must go up', 'error')
    if ('compCut1' in v && n('compCut1') > n('compCut2')) return toast('Competition steps must go up', 'error')
    if ('rankCut1' in v && !(n('rankCut1') <= n('rankCut2') && n('rankCut2') <= n('rankCut3'))) return toast('Rank steps must go up', 'error')
    setBusy(true)
    try {
      const patch: Vals = {}
      for (const f of group.fields) {
        const raw = v[f.key]
        const val = f.type === 'number' || (f.type === 'weekday') || (f.type === 'select' && typeof defaults[f.key] === 'number') ? Number(raw) : f.type === 'text' ? String(raw ?? '').trim() : raw
        if (val !== fallback(f.key)) patch[f.key] = val
      }
      // Read again and change only this group, so other groups saved meanwhile are kept
      if (scope === 'all') {
        const { data, error: e1 } = await db().from('logic_settings').select('value').eq('id', 'global').maybeSingle()
        if (e1) throw new Error(e1.message)
        const cur = { ...((data?.value as LogicPatch) ?? {}) } as Record<string, Vals>
        if (Object.keys(patch).length) cur[gid] = patch
        else delete cur[gid]
        const { error } = await db().from('logic_settings').update({ value: cur, updated_at: new Date().toISOString() }).eq('id', 'global')
        if (error) throw new Error(error.message)
      } else {
        const { data, error: e1 } = await db().from('businesses').select('logic').eq('id', businessId).maybeSingle()
        if (e1) throw new Error(e1.message)
        const cur = { ...(((data as { logic?: LogicPatch } | null)?.logic as LogicPatch) ?? {}) } as Record<string, Vals>
        if (Object.keys(patch).length) cur[gid] = patch
        else delete cur[gid]
        const { error } = await db().from('businesses').update({ logic: cur }).eq('id', businessId)
        if (error) throw new Error(error.message)
      }
      toast(`${group.title} saved for ${scope === 'all' ? 'all businesses' : 'this business'}`)
      onSaved()
      onClose()
    } catch (e) {
      toast(e instanceof Error ? (/logic/.test(e.message) && /exist|column|relation/.test(e.message) ? 'Run the SQL for Rules & Logic first (20261215000006_logic.sql)' : e.message) : 'Could not save', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
        {group.fields.map((f) => {
          const val = v[f.key]
          const set = (x: string | number) => setV({ ...v, [f.key]: x })
          return (
            <div key={f.key} className={cn(f.type === 'text' && 'md:col-span-2')}>
              <div className="mb-1.5 flex items-baseline justify-between gap-2">
                <label htmlFor={`lg-${gid}-${f.key}`} className="text-sm font-medium text-ink">
                  {f.label}
                </label>
                {changed(f.key) && (
                  <button type="button" onClick={() => set(fallback(f.key))} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-800 hover:underline" title={`Back to ${show(f, fallback(f.key))}`}>
                    <RotateCcw className="size-3" /> {scope === 'all' ? 'Default' : 'Use all-businesses value'}
                  </button>
                )}
              </div>
              {f.type === 'text' ? (
                <textarea
                  id={`lg-${gid}-${f.key}`}
                  value={String(val ?? '')}
                  onChange={(e) => set(e.target.value)}
                  rows={3}
                  maxLength={1500}
                  placeholder="Write each rule on its own line. Leave empty for none."
                  className="w-full rounded-lg border border-line bg-white px-3 py-2.5 text-[15px] text-ink outline-none focus:border-brand-500 focus:ring-3 focus:ring-brand-100"
                />
              ) : f.type === 'weekday' ? (
                <select id={`lg-${gid}-${f.key}`} value={Number(val)} onChange={(e) => set(Number(e.target.value))} className={cn(input, 'w-full')}>
                  {WEEKDAYS.map((d, i) => (
                    <option key={d} value={i}>
                      {d}
                    </option>
                  ))}
                </select>
              ) : f.type === 'select' ? (
                <select id={`lg-${gid}-${f.key}`} value={String(val)} onChange={(e) => set(typeof defaults[f.key] === 'number' ? Number(e.target.value) : e.target.value)} className={cn(input, 'w-full')}>
                  {f.options!.map(([o, l]) => (
                    <option key={String(o)} value={String(o)}>
                      {l}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="flex items-center gap-2">
                  <input id={`lg-${gid}-${f.key}`} type="number" value={val} min={f.min} max={f.max} step={f.step ?? 1} onChange={(e) => set(e.target.value === '' ? '' : Number(e.target.value))} className={cn(input, 'w-32')} />
                  {f.unit && <span className="text-sm text-ink/70">{f.unit}</span>}
                </div>
              )}
              {f.help && <p className="mt-1 text-xs text-ink/60">{f.help}</p>}
            </div>
          )
        })}
      </div>
      <div className="flex justify-end gap-2 border-t border-line pt-4">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button icon={Save} onClick={save} disabled={busy}>
          {busy ? 'Saving…' : scope === 'all' ? 'Save for all businesses' : 'Save for this business'}
        </Button>
      </div>
    </div>
  )
}
