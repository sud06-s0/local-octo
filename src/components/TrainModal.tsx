// src/components/TrainModal.tsx
// "Train Local Octo" (Business page): per-business training the AI writers use (profile_settings.training).
//  - New Note: pick what it's for (Posts, Review Replies, FAQs…), write it, "Next" lets the AI tidy it, Save adds it.
//    Saved notes are listed under the form (delete any).
//  - Website Data: a summary of the business from its website + Google profile ("Summarise my website"), editable.
//  - Personality: sliders (writing style, education, elegance, humour, energy).
//  - Import Training Notes: copy the notes from another business you can open.
// Everything is saved with Save; the AI functions read it via _shared/profile.ts.
import { useEffect, useState } from 'react'
import { Download, FileText, Globe, Loader2, Palette, Save, Sparkles, Trash2, X } from 'lucide-react'
import { Button } from './ui/primitives'
import { useStore } from '../store/AppStore'
import { db, invokeFn } from '../lib/supabase'
import { useToast } from './ui/Toast'
import { cn } from '../lib/utils'
import { EMPTY_TRAINING, PERSONALITY, TRAINING_AREAS, areaLabel, type Training } from '../lib/training'

type Tab = 'note' | 'website' | 'personality'

export function TrainModal({
  open,
  onClose,
  training,
  legacyNotes,
  onSave,
}: {
  open: boolean
  onClose: () => void
  training: Training | undefined
  legacyNotes: string
  onSave: (t: Training, legacyNotes: string) => Promise<boolean>
}) {
  const { activeBusinessId, businesses } = useStore()
  const toast = useToast()
  const [tab, setTab] = useState<Tab>('note')
  const [t, setT] = useState<Training>(EMPTY_TRAINING)
  const [legacy, setLegacy] = useState('')
  const [area, setArea] = useState<string>('posts')
  const [text, setText] = useState('')
  const [suggested, setSuggested] = useState('')
  const [busy, setBusy] = useState<'' | 'next' | 'website' | 'save' | 'import'>('')
  const [importOpen, setImportOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    setT({ ...EMPTY_TRAINING, ...(training ?? {}), notes: training?.notes ?? [], personality: training?.personality ?? {} })
    setLegacy(legacyNotes)
    setTab('note')
    setText('')
    setSuggested('')
    setImportOpen(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (!open) return null
  const call = <T,>(action: string, extra: Record<string, unknown> = {}) => invokeFn<T>('optimize', { businessId: activeBusinessId, action, ...extra })

  const next = async () => {
    if (!text.trim()) return toast('Write the instruction first')
    setBusy('next')
    try {
      const r = await call<{ suggested: string }>('training_review', { area, text })
      setSuggested(r.suggested)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not check the note', 'error')
    } finally {
      setBusy('')
    }
  }
  const addNote = (body: string) => {
    const v = body.trim().slice(0, 2000)
    if (!v) return
    setT((x) => ({ ...x, notes: [...x.notes, { id: crypto.randomUUID(), area, text: v, at: new Date().toISOString() }] }))
    setText('')
    setSuggested('')
    toast(`Note added for ${areaLabel(area)} — Save to keep it`)
  }
  const summarise = async () => {
    setBusy('website')
    try {
      const r = await call<{ summary: string }>('training_website')
      setT((x) => ({ ...x, website: r.summary }))
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not read the website', 'error')
    } finally {
      setBusy('')
    }
  }
  const importFrom = async (id: string) => {
    setBusy('import')
    try {
      const { data, error } = await db().from('businesses').select('profile_settings').eq('id', id).maybeSingle()
      if (error) throw error
      const other = ((data?.profile_settings as { training?: Training } | null)?.training?.notes ?? []).filter((n) => n?.text)
      if (!other.length) return toast('That business has no training notes')
      setT((x) => {
        const have = new Set(x.notes.map((n) => `${n.area}|${n.text}`))
        const add = other.filter((n) => !have.has(`${n.area}|${n.text}`)).map((n) => ({ ...n, id: crypto.randomUUID() }))
        toast(`${add.length} note${add.length === 1 ? '' : 's'} imported — Save to keep them`)
        return { ...x, notes: [...x.notes, ...add] }
      })
      setImportOpen(false)
      setTab('note')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not import', 'error')
    } finally {
      setBusy('')
    }
  }
  const save = async () => {
    setBusy('save')
    const ok = await onSave(t, legacy)
    setBusy('')
    if (ok) onClose()
  }

  const tabs: { id: Tab; label: string; icon: typeof FileText }[] = [
    { id: 'note', label: 'New Note', icon: FileText },
    { id: 'website', label: 'Website Data', icon: Globe },
    { id: 'personality', label: 'Personality', icon: Palette },
  ]
  const others = businesses.filter((b) => b.id !== activeBusinessId)

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="dialog" aria-modal aria-label="Train Local Octo">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl sm:rounded-2xl">
        {/* Header */}
        <div className="flex items-start gap-3 bg-brand-700 px-5 py-4 text-white">
          <Sparkles className="mt-0.5 size-7 shrink-0" />
          <div className="flex-1">
            <p className="text-lg font-semibold">Train Local Octo</p>
            <p className="text-sm text-white/90">Notes, website data and personality for this business — used every time the AI writes for it.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 hover:bg-white/15" aria-label="Close">
            <X className="size-5" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          {/* Tabs */}
          <nav className="flex shrink-0 gap-1 border-b border-line bg-canvas p-2 sm:w-48 sm:flex-col sm:border-r sm:border-b-0">
            {tabs.map((x) => (
              <button
                key={x.id}
                type="button"
                onClick={() => setTab(x.id)}
                className={cn('flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm font-medium', tab === x.id ? 'bg-brand-50 text-brand-800' : 'text-ink/80 hover:bg-white')}
              >
                <x.icon className="size-4" /> {x.label}
              </button>
            ))}
          </nav>

          {/* Body */}
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {tab === 'note' && (
              <>
                <p className="font-medium text-ink">What is this training note for?</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {TRAINING_AREAS.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => setArea(a.id)}
                      className={cn('rounded-lg px-3 py-1.5 text-sm', area === a.id ? 'bg-brand-50 font-medium text-brand-800 ring-1 ring-brand-300' : 'bg-canvas text-ink/85 hover:bg-[#ececf2]')}
                    >
                      {a.label}
                    </button>
                  ))}
                </div>
                <p className="mt-5 font-medium text-ink">
                  What do you want done differently for {areaLabel(area).toLowerCase()}? Click Next and the AI will tidy it into a clear instruction.
                </p>
                <div className="relative mt-2">
                  <textarea
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    rows={6}
                    maxLength={2000}
                    placeholder="Enter training instructions… e.g. Always mention our free trial class. Never mention fees."
                    className="w-full rounded-lg border border-line p-3 pb-14 text-sm text-ink"
                  />
                  <div className="absolute right-3 bottom-4 flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => addNote(text)} disabled={!text.trim() || !!busy}>
                      Add as written
                    </Button>
                    <Button size="sm" variant="outline" icon={busy === 'next' ? Loader2 : Sparkles} onClick={next} disabled={!text.trim() || !!busy}>
                      Next
                    </Button>
                  </div>
                </div>
                {suggested && (
                  <div className="mt-3 rounded-lg border border-brand-200 bg-brand-50/60 p-3">
                    <p className="flex items-center gap-1.5 text-sm font-semibold text-brand-900">
                      <Sparkles className="size-4" /> Suggested instruction — edit it, then add it
                    </p>
                    <textarea value={suggested} onChange={(e) => setSuggested(e.target.value)} rows={4} className="mt-2 w-full rounded-lg border border-line bg-white p-3 text-sm text-ink" />
                    <div className="mt-2 flex justify-end">
                      <Button size="sm" onClick={() => addNote(suggested)}>
                        Add this note
                      </Button>
                    </div>
                  </div>
                )}

                {/* Saved notes */}
                <p className="mt-6 font-medium text-ink">Training notes ({t.notes.length + (legacy ? 1 : 0)})</p>
                {!t.notes.length && !legacy ? (
                  <p className="mt-1 text-sm text-ink/70">No notes yet.</p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {legacy && (
                      <li className="flex items-start gap-3 rounded-lg border border-line p-3">
                        <span className="shrink-0 rounded bg-canvas px-2 py-0.5 text-xs font-semibold text-ink/80">All writing</span>
                        <p className="flex-1 whitespace-pre-line text-sm text-ink/85">{legacy}</p>
                        <button type="button" onClick={() => setLegacy('')} className="text-ink/60 hover:text-red-600" aria-label="Delete note">
                          <Trash2 className="size-4" />
                        </button>
                      </li>
                    )}
                    {t.notes.map((n) => (
                      <li key={n.id} className="flex items-start gap-3 rounded-lg border border-line p-3">
                        <span className="shrink-0 rounded bg-brand-50 px-2 py-0.5 text-xs font-semibold text-brand-800">{areaLabel(n.area)}</span>
                        <p className="flex-1 whitespace-pre-line text-sm text-ink/85">{n.text}</p>
                        <button type="button" onClick={() => setT((x) => ({ ...x, notes: x.notes.filter((y) => y.id !== n.id) }))} className="text-ink/60 hover:text-red-600" aria-label="Delete note">
                          <Trash2 className="size-4" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}

            {tab === 'website' && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium text-ink">Below is your business data in a summarized form. The AI uses it as facts for everything it writes.</p>
                  <Button size="sm" variant="outline" icon={busy === 'website' ? Loader2 : Globe} onClick={summarise} disabled={!!busy}>
                    {t.website ? 'Summarize again' : 'Summarize my website'}
                  </Button>
                </div>
                <textarea
                  value={t.website}
                  onChange={(e) => setT((x) => ({ ...x, website: e.target.value.slice(0, 4000) }))}
                  rows={14}
                  placeholder={busy === 'website' ? 'Reading the website…' : 'Click "Summarize my website", or write what the business is, who it serves, what it offers and what makes it different.'}
                  className="mt-3 w-full rounded-lg border border-dashed border-brand-300 p-3 text-sm leading-relaxed text-ink"
                />
                <p className="mt-1 text-right text-xs text-ink/60">{t.website.length}/4000</p>
              </>
            )}

            {tab === 'personality' && (
              <>
                <p className="font-medium text-ink">Set Local Octo's personality</p>
                <div className="mt-3 space-y-3">
                  {PERSONALITY.map((x) => {
                    const v = t.personality[x.id] ?? 5
                    return (
                      <div key={x.id} className="rounded-lg bg-brand-50/70 p-4">
                        <div className="flex items-center justify-between">
                          <p className="font-medium text-ink">{x.label}</p>
                          {v !== 5 && (
                            <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => setT((y) => ({ ...y, personality: { ...y.personality, [x.id]: 5 } }))}>
                              Reset
                            </button>
                          )}
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={10}
                          value={v}
                          onChange={(e) => setT((y) => ({ ...y, personality: { ...y.personality, [x.id]: Number(e.target.value) } }))}
                          className="mt-3 w-full accent-brand-700"
                          aria-label={x.label}
                        />
                        <div className="mt-1 flex justify-between text-xs text-ink/70">
                          <span>{x.low}</span>
                          <span>{x.high}</span>
                        </div>
                      </div>
                    )
                  })}
                </div>
                <p className="mt-3 text-xs text-ink/70">The middle means no preference. Google's rules (no emojis in descriptions, etc.) still apply.</p>
              </>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-4">
          <div className="relative">
            <button
              type="button"
              onClick={() => setImportOpen(!importOpen)}
              disabled={!others.length}
              className="flex items-center gap-2 text-sm font-medium text-ink/75 hover:text-ink disabled:opacity-50"
            >
              <Download className="size-4" /> Import Training Notes
            </button>
            {importOpen && (
              <div className="absolute bottom-8 left-0 z-10 max-h-64 w-72 overflow-y-auto rounded-lg border border-line bg-white p-1 shadow-lg">
                <p className="px-3 py-2 text-xs text-ink/70">Copy the notes from:</p>
                {others.map((b) => (
                  <button key={b.id} type="button" disabled={busy === 'import'} onClick={() => importFrom(b.id)} className="block w-full rounded-md px-3 py-2 text-left text-sm text-ink hover:bg-canvas">
                    {b.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button icon={busy === 'save' ? Loader2 : Save} onClick={save} disabled={!!busy}>
              {tab === 'personality' ? 'Save & Apply' : 'Save'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
