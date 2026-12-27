// src/pages/MasterSettings.tsx
// Master dashboard settings (/master/settings): one list for every client. Steps and parts can be moved, switched off, added,
// renamed and deleted; each step can have a demo video.
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ArrowDown, ArrowLeft, ArrowUp, Loader2, Pencil, Plus, Trash2, Video } from 'lucide-react'
import { Button, Card, Input, Label, PageHeader, Textarea, Toggle } from '../components/ui/primitives'
import { Modal } from '../components/ui/Modal'
import { useToast } from '../components/ui/Toast'
import { PartList } from '../components/master/parts'
import { DemoVideo } from '../components/master/DemoVideo'
import { cn } from '../lib/utils'
import { DEADLINE, errText, ops, REPEAT, videoSource, WEEKDAYS, type MasterList, type Repeat, type Section, type Step } from '../lib/ops'

type Draft = Omit<Step, 'id' | 'position'> & { id?: string }
const field = 'h-10 w-full rounded-lg border border-line bg-white px-3 text-[15px] text-ink disabled:bg-canvas'
const swap = <T,>(l: T[], i: number, by: 1 | -1) => {
  const n = [...l]
  ;[n[i], n[i + by]] = [n[i + by], n[i]]
  return n
}

export default function MasterSettings() {
  const toast = useToast()
  const [data, setData] = useState<MasterList | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [part, setPart] = useState('')
  const [step, setStep] = useState<Draft | null>(null)
  const [section, setSection] = useState<Section | null>(null)
  const [remove, setRemove] = useState<Step | null>(null)

  const load = useCallback(() => ops<MasterList>('master').then(setData).catch((e) => setError(errText(e))), [])
  useEffect(() => {
    void load()
  }, [load])

  /** Shows the change at once; the saved list comes back when something goes wrong */
  const save = async (next: MasterList | null, action: string, body: Record<string, unknown>, close?: () => void) => {
    if (next) setData(next)
    setBusy(true)
    try {
      const r = await ops<Partial<MasterList>>(action, body)
      if (r.steps && r.sections) setData(r as MasterList)
      close?.()
    } catch (e) {
      toast(errText(e), 'error')
      if (next) void load()
    }
    setBusy(false)
  }

  if (!data) return <div className="mx-auto max-w-[1200px]"><Back />{error ? <div className="rounded-xl bg-red-50 px-5 py-4 text-[15px] font-medium text-red-800 ring-1 ring-red-200">{error}</div> : <Card className="flex justify-center p-16"><Loader2 className="size-6 animate-spin text-muted" /></Card>}</div>

  const move = (list: Step[], i: number, by: 1 | -1) => {
    const mine = swap(list, i, by).map((s, n) => ({ ...s, position: n + 1 }))
    void save({ ...data, steps: [...data.steps.filter((s) => s.section !== list[0].section), ...mine] }, 'order', { ids: mine.map((s) => s.id) })
  }
  const sec = data.sections.find((x) => x.key === part) ?? data.sections[0]
  const si = data.sections.indexOf(sec)
  const list = data.steps.filter((x) => x.section === sec.key)
  const badVideo = !!step?.video.trim() && !videoSource(step.video)

  return (
    <div className="mx-auto max-w-[1200px]">
      <Back />
      <PageHeader title="Master settings" subtitle="One list for every client" />
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:gap-6">
        <PartList active={sec.key} onPick={setPart} parts={data.sections.map((x) => ({ key: x.key, title: x.title, off: !x.enabled, note: <span className="text-muted">{x.enabled ? data.steps.filter((t) => t.section === x.key).length : 'Off'}</span> }))} />
        <div className="min-w-0 flex-1">
          <Card className="overflow-hidden p-0">
            <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3.5">
              <Move first={si === 0} last={si === data.sections.length - 1} busy={busy} name={sec.title} on={(by) => { const next = swap(data.sections, si, by); void save({ ...data, sections: next }, 'section-order', { keys: next.map((s) => s.key) }) }} />
              <h2 className={cn('min-w-0 flex-1 text-[19px] font-semibold', sec.enabled ? 'text-ink' : 'text-muted')}>
                {sec.title}
                {sec.days ? <span className="ml-2 text-[15px] font-normal text-muted">finish in {sec.days} day{sec.days === 1 ? '' : 's'}</span> : null}
              </h2>
              <Button size="sm" variant="outline" icon={Pencil} onClick={() => setSection(sec)}>Edit</Button>
              <Toggle checked={sec.enabled} disabled={busy} label={`${sec.title} on or off`} onChange={(enabled) => save({ ...data, sections: data.sections.map((s) => (s.key === sec.key ? { ...s, enabled } : s)) }, 'section-save', { section: { ...sec, enabled } })} />
            </div>
            <div className="divide-y divide-line">
              {list.map((s, i) => (
                <div key={s.id} className="flex items-center gap-3 px-4 py-3">
                  <Move first={i === 0} last={i === list.length - 1} busy={busy} name={s.title} on={(by) => move(list, i, by)} />
                  <div className="min-w-0 flex-1">
                    <p className={cn('text-[16px] font-medium', s.enabled ? 'text-ink' : 'text-muted line-through')}>{s.title}</p>
                    <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
                      {[s.grp !== s.title && !/^(every|monthly)/i.test(s.grp) && s.grp, s.key === 'gro_pending' ? 'List filled by hand' : REPEAT[s.repeat], s.deadline ? DEADLINE[s.repeat]?.text(s.deadline) : ''].filter(Boolean).join(' · ')}
                      {s.video && <span className="inline-flex items-center gap-1 font-medium text-brand-800"><Video className="size-3.5" /> Demo video</span>}
                    </p>
                  </div>
                  <button onClick={() => setStep(s)} aria-label={`Edit ${s.title}`} className="rounded-lg p-2 text-ink hover:bg-canvas"><Pencil className="size-4" /></button>
                  <button onClick={() => setRemove(s)} aria-label={`Delete ${s.title}`} className="rounded-lg p-2 text-red-700 hover:bg-red-50"><Trash2 className="size-4" /></button>
                  <Toggle checked={s.enabled} disabled={busy} label={`${s.title} on or off`} onChange={(enabled) => save({ ...data, steps: data.steps.map((x) => (x.id === s.id ? { ...x, enabled } : x)) }, 'step-save', { step: { ...s, enabled } })} />
                </div>
              ))}
            </div>
            <div className="border-t border-line px-4 py-3">
              <Button size="sm" variant="soft" icon={Plus} onClick={() => setStep({ key: null, section: sec.key, grp: list[list.length - 1]?.grp ?? '', title: '', enabled: true, repeat: sec.key === 'weekly' ? 'week' : 'once', video: '', how: '' })}>Add step</Button>
            </div>
          </Card>
        </div>
      </div>

      {step && (
        <Modal
          open
          size="lg"
          onClose={() => setStep(null)}
          title={step.id ? 'Edit step' : 'Add step'}
          footer={
            <>
              <Button variant="outline" onClick={() => setStep(null)}>Cancel</Button>
              <Button disabled={busy || !step.title.trim() || badVideo} onClick={() => save(null, 'step-save', { step }, () => setStep(null))}>{busy ? 'Saving…' : 'Save'}</Button>
            </>
          }
        >
          <div className="space-y-5">
            <div><Label htmlFor="s-title" required>Name</Label><Input id="s-title" value={step.title} maxLength={120} onChange={(e) => setStep({ ...step, title: e.target.value })} /></div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="s-rep">How often</Label>
                <select id="s-rep" className={field} value={step.repeat} disabled={!!step.key} onChange={(e) => setStep({ ...step, repeat: e.target.value as Repeat })}>
                  {(Object.keys(REPEAT) as Repeat[]).filter((r) => r !== 'live' || step.repeat === 'live').map((r) => <option key={r} value={r}>{REPEAT[r]}</option>)}
                </select>
              </div>
              <div><Label htmlFor="s-grp">Heading above it (optional)</Label><Input id="s-grp" value={step.grp} maxLength={60} onChange={(e) => setStep({ ...step, grp: e.target.value })} /></div>
            </div>
            {['growth', 'weekly', 'communication'].includes(step.section) && DEADLINE[step.repeat] && (
              <div>
                <Label htmlFor="s-due">{DEADLINE[step.repeat]!.label}</Label>
                {step.repeat === 'week' ? (
                  <select id="s-due" className={field} value={step.deadline ?? ''} onChange={(e) => setStep({ ...step, deadline: e.target.value ? Number(e.target.value) : null })}>
                    <option value="">No deadline</option>
                    {WEEKDAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
                  </select>
                ) : (
                  <Input id="s-due" type="number" min={1} max={DEADLINE[step.repeat]!.max} value={step.deadline ?? ''} placeholder="No deadline" onChange={(e) => setStep({ ...step, deadline: e.target.value ? Number(e.target.value) : null })} />
                )}
              </div>
            )}
            <div>
              <Label htmlFor="s-video">Demo video</Label>
              <Textarea id="s-video" rows={2} value={step.video} placeholder="Paste a video link or embed code" onChange={(e) => setStep({ ...step, video: e.target.value })} />
              {step.video.trim() && <div className="mt-3"><DemoVideo video={step.video} title={step.title} /></div>}
            </div>
            <div><Label htmlFor="s-how">Instructions (optional)</Label><Textarea id="s-how" rows={4} value={step.how} maxLength={3000} onChange={(e) => setStep({ ...step, how: e.target.value })} /></div>
          </div>
        </Modal>
      )}
      {section && (
        <Modal
          open
          onClose={() => setSection(null)}
          title="Edit part"
          footer={
            <>
              <Button variant="outline" onClick={() => setSection(null)}>Cancel</Button>
              <Button disabled={busy || !section.title.trim()} onClick={() => save(null, 'section-save', { section }, () => setSection(null))}>{busy ? 'Saving…' : 'Save'}</Button>
            </>
          }
        >
          <div className="space-y-5">
            <div><Label htmlFor="p-title" required>Name</Label><Input id="p-title" value={section.title} maxLength={60} onChange={(e) => setSection({ ...section, title: e.target.value })} /></div>
            <div><Label htmlFor="p-days">Finish in days (empty = no limit)</Label><Input id="p-days" type="number" min={1} max={365} value={section.days ?? ''} onChange={(e) => setSection({ ...section, days: e.target.value ? Number(e.target.value) : null })} /></div>
          </div>
        </Modal>
      )}
      {remove && (
        <Modal
          open
          onClose={() => setRemove(null)}
          title="Delete this step?"
          footer={
            <>
              <Button variant="outline" onClick={() => setRemove(null)}>Cancel</Button>
              <Button variant="danger" disabled={busy} onClick={() => save(null, 'step-delete', { id: remove.id }, () => setRemove(null))}>Delete</Button>
            </>
          }
        >
          <p className="text-[16px] text-ink"><span className="font-semibold">{remove.title}</span> is removed from every client. To hide it for now, switch it off instead.</p>
        </Modal>
      )}
    </div>
  )
}

function Move({ first, last, busy, name, on }: { first: boolean; last: boolean; busy: boolean; name: string; on: (by: 1 | -1) => void }) {
  const cls = 'rounded-md p-1 text-ink hover:bg-brand-50 disabled:opacity-25'
  return (
    <span className="flex shrink-0 flex-col">
      <button className={cls} disabled={first || busy} aria-label={`Move ${name} up`} onClick={() => on(-1)}><ArrowUp className="size-4" /></button>
      <button className={cls} disabled={last || busy} aria-label={`Move ${name} down`} onClick={() => on(1)}><ArrowDown className="size-4" /></button>
    </span>
  )
}
function Back() {
  return (
    <Link to="/master" className="mb-4 inline-flex items-center gap-1.5 text-[15px] font-medium text-brand-800 hover:underline">
      <ArrowLeft className="size-4" /> All clients
    </Link>
  )
}
