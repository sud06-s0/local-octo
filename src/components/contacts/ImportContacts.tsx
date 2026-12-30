// src/components/contacts/ImportContacts.tsx
// Contacts → Add Contacts → Photo or CSV. AI (Groq) reads first name, gender and phone number; the people show one by
// one under a progress bar. Then what is missing is asked for: without a name a contact is saved but gets no message,
// without a number it is left out. Nothing is saved before Submit, which asks "Send now" (off: only saved, sent later from
// All Contacts; on: the first messages go out right away, like "Send first message" there).
import { useEffect, useRef, useState, type DragEvent } from 'react'
import { useNavigate } from 'react-router'
import { AlertCircle, Download, Loader2, RefreshCw, ScanText, Trash2, UserPlus, X } from 'lucide-react'
import { Button, Card, Checkbox, Input, Toggle } from '../ui/primitives'
import { Modal } from '../ui/Modal'
import { useToast } from '../ui/Toast'
import { useStore } from '../../store/AppStore'
import { brand } from '../../config/brand'
import { db, invokeFn } from '../../lib/supabase'
import { cn } from '../../lib/utils'
import { partsOf, phoneKey, phoneOk, readPart, type Part, type ReadContact } from '../../lib/readContacts'
import type { Gender } from '../../types'

interface Person extends ReadContact {
  id: number
}
const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function ImportContacts() {
  const { addContacts, mode, activeBusinessId, refreshContacts, state, requestsThisMonth } = useStore()
  const toast = useToast()
  const navigate = useNavigate()
  const input = useRef<HTMLInputElement>(null)
  const [drag, setDrag] = useState(false)
  const [stage, setStage] = useState<'choose' | 'reading' | 'check'>('choose')
  const [people, setPeople] = useState<Person[]>([])
  const [progress, setProgress] = useState({ done: 0, total: 0, label: '', wait: 0 })
  const [notes, setNotes] = useState<string[]>([])
  const [failed, setFailed] = useState<Part[]>([])
  /** People something was missing for when the reading ended: they stay on top while it is typed in */
  const [asked, setAsked] = useState<Set<number>>(new Set())
  const [send, setSend] = useState(false)
  const [consent, setConsent] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState<{ done: number; total: number } | null>(null)
  const run = useRef(0) // another run (or leaving the page) ends the one before
  const list = useRef<Person[]>([])
  const nextId = useRef(1)
  const end = useRef<HTMLDivElement>(null)

  const reset = () => {
    run.current++
    list.current = []
    setPeople([])
    setNotes([])
    setFailed([])
    setAsked(new Set())
    setSend(false)
    setConsent(false)
    setConfirm(false)
    setStage('choose')
    if (input.current) input.current.value = ''
  }
  // Another business chosen: these people are not its customers
  useEffect(() => {
    reset()
    return () => void run.current++
  }, [activeBusinessId]) // eslint-disable-line react-hooks/exhaustive-deps

  const put = (next: Person[]) => {
    list.current = next
    setPeople(next)
  }
  /** Shows one more person. The same number twice (photos that overlap): once, with what each of them had. */
  const add = (c: ReadContact) => {
    const key = phoneOk(c.phone) ? phoneKey(c.phone) : ''
    const there = key ? list.current.find((p) => phoneOk(p.phone) && phoneKey(p.phone) === key) : undefined
    if (!there) return put([...list.current, { ...c, id: nextId.current++ }])
    put(list.current.map((p) => (p === there ? { ...p, name: p.name || c.name, ...(p.gender && !(p.guessed && c.gender && !c.guessed) ? {} : { gender: c.gender, guessed: c.guessed }) } : p)))
  }

  const read = async (parts: Part[]) => {
    if (!activeBusinessId) return
    const me = ++run.current
    const on = () => run.current === me
    const bad: Part[] = []
    const why: string[] = []
    setFailed([])
    setStage('reading')
    for (const [i, part] of parts.entries()) {
      setProgress({ done: i, total: parts.length, label: part.label, wait: 0 })
      try {
        const found = await readPart(activeBusinessId, part, (wait) => on() && setProgress((p) => ({ ...p, wait })))
        if (!on()) return
        for (const c of found) {
          add(c)
          end.current?.scrollIntoView({ block: 'nearest' })
          await new Promise((r) => setTimeout(r, 90)) // one by one
          if (!on()) return
        }
      } catch (e) {
        if (!on()) return
        bad.push(part)
        why.push(`${part.label.charAt(0).toUpperCase()}${part.label.slice(1)}: ${e instanceof Error ? e.message : 'could not be read'}`)
      }
      setProgress({ done: i + 1, total: parts.length, label: part.label, wait: 0 })
    }
    setFailed(bad)
    setNotes((n) => [...n, ...new Set(why)])
    setAsked(new Set(list.current.filter((p) => !p.name.trim() || !phoneOk(p.phone)).map((p) => p.id)))
    setStage('check')
  }

  const choose = async (files: File[]) => {
    if (!files.length) return
    if (mode !== 'live') return toast('Works once Supabase is connected')
    reset()
    const me = run.current
    setStage('reading')
    setProgress({ done: 0, total: 0, label: '', wait: 0 })
    const { parts, notes: said } = await partsOf(files)
    if (run.current !== me) return
    if (!parts.length) {
      setStage('choose')
      return toast(said[0] ?? 'Choose a photo or CSV file', 'error')
    }
    setNotes(said)
    await read(parts)
  }

  const change = (id: number, patch: Partial<Person>) => put(list.current.map((p) => (p.id === id ? { ...p, ...patch } : p)))
  const drop = (id: number) => put(list.current.filter((p) => p.id !== id))

  const noNumber = people.filter((p) => !phoneOk(p.phone))
  const noName = people.filter((p) => phoneOk(p.phone) && !p.name.trim())
  const ready = people.filter((p) => phoneOk(p.phone) && p.name.trim())
  const saving = ready.length + noName.length
  const missing = noName.length + noNumber.length > 0
  const onTop = people.filter((p) => asked.has(p.id))
  const others = people.filter((p) => !asked.has(p.id))

  // Who gets a message with "Send now": not those asked in the last 30 days, who left a review or said no, and no more
  // than the month has room for (the most open channel that is on)
  const known = new Map(state.contacts.filter((c) => c.phone).map((c) => [phoneKey(c.phone), c]))
  const canGet = ready.filter((p) => {
    const c = known.get(phoneKey(p.phone))
    return !c || (!c.doNotContact && c.status !== 'reviewed' && !(c.lastSentAt && Date.now() - new Date(c.lastSentAt).getTime() < 30 * 86_400_000))
  })
  const on = state.settings.messaging.channels ?? { whatsapp: true, sms: false, email: false }
  const room = Math.max(0, ...(['whatsapp', 'sms', 'email'] as const).filter((ch) => on[ch]).map((ch) => brand.monthlyLimits[ch] - requestsThisMonth[ch]))
  const toSend = canGet.slice(0, room)

  const sendFirst = async (phones: string[]) => {
    let sent = 0
    const errors: string[] = []
    const kind = state.settings.messaging.personalizedImage ? 'second' : 'initial'
    setSending({ done: 0, total: phones.length })
    for (let i = 0; i < phones.length; i += 10) {
      try {
        const r = await invokeFn<{ results: { status: string; error?: string }[] }>('send-now', { businessId: activeBusinessId, phones: phones.slice(i, i + 10), kind })
        sent += r.results.filter((x) => x.status === 'sent').length
        errors.push(...r.results.filter((x) => x.status !== 'sent').map((x) => x.error ?? 'unknown error'))
      } catch (e) {
        // Not tried again: some of these may have gone out
        errors.push(e instanceof Error ? e.message : 'unknown error')
        break
      }
      setSending({ done: Math.min(i + 10, phones.length), total: phones.length })
    }
    setSending(null)
    if (sent) toast(`First message sent to ${s(sent, 'contact')}`)
    if (sent < phones.length) toast(`${phones.length - sent} saved but not sent: ${[...new Set(errors)].slice(0, 2).join(' · ')}`, 'error')
  }

  const submit = async () => {
    const phones = send ? toSend.map((p) => p.phone.trim()) : []
    setConfirm(false)
    setBusy(true)
    const sum = { added: 0, updated: 0, cooldown: 0, invalid: 0 }
    const count = (r: typeof sum) => (Object.keys(sum) as (keyof typeof sum)[]).forEach((k) => (sum[k] += Number(r[k]) || 0))
    try {
      // Without a name first: if that can't be saved yet, nothing is saved twice on the next try
      if (noName.length) {
        const { data, error } = await db().rpc('add_contacts_no_name', { p_business: activeBusinessId, p_contacts: noName.map((p) => ({ phone: p.phone, gender: p.gender })), p_consent: true })
        if (error) throw new Error(/add_contacts_no_name/.test(error.message) ? 'Contacts without a name can be saved once 20261230000001_contacts_without_name.sql has been run in Supabase' : error.message)
        count(data as typeof sum)
      }
      if (ready.length) count(await addContacts(ready.map((p) => ({ firstName: p.name.trim(), lastName: '', gender: p.gender, email: '', phone: p.phone.trim(), doNotContact: false, noSend: true })), 'csv'))
      else void refreshContacts()
      toast([`${sum.added} added`, sum.updated && `${sum.updated} updated`, sum.cooldown && `${sum.cooldown} asked in the last 30 days`, sum.invalid && `${sum.invalid} not saved`, noNumber.length && `${noNumber.length} without a number left out`].filter(Boolean).join(' · '))
      if (phones.length) {
        await sendFirst(phones)
        void refreshContacts()
      }
      reset()
      navigate('/contacts')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save the contacts', 'error')
    } finally {
      setBusy(false)
    }
  }

  const template = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob(['first_name,gender,phone\nPriya,female,+919845011223\n'], { type: 'text/csv' }))
    a.download = 'contacts-template.csv'
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const row = (p: Person, n: number) => {
    const nameMissing = !p.name.trim()
    const phoneMissing = !phoneOk(p.phone)
    return (
      <li key={p.id} className={cn('grid grid-cols-[28px_minmax(0,1fr)_40px] gap-2 px-3 py-3 sm:grid-cols-[28px_minmax(0,1fr)_150px_minmax(0,1fr)_40px] sm:items-start', (nameMissing || phoneMissing) && 'bg-amber-50')}>
        <span className="pt-2 text-[15px] text-ink/70">{n}</span>
        <div className="min-w-0">
          <Input aria-label={`First name of contact ${n}`} placeholder="First name?" value={p.name} maxLength={40} disabled={busy} onChange={(e) => change(p.id, { name: e.target.value })} className={cn(nameMissing && 'border-amber-500')} />
          {nameMissing && <p className="mt-1 text-sm font-medium text-amber-900">No name: gets no message</p>}
        </div>
        <button type="button" onClick={() => drop(p.id)} disabled={busy} aria-label={`Remove contact ${n}`} className="flex size-10 items-center justify-center rounded-lg text-ink/60 hover:bg-red-50 hover:text-red-700 sm:order-last">
          <Trash2 className="size-4" />
        </button>
        <div className="col-start-2 sm:col-start-auto">
          <select aria-label={`Gender of contact ${n}`} value={p.gender} disabled={busy} onChange={(e) => change(p.id, { gender: e.target.value as Gender, guessed: false })} className="h-10 w-full cursor-pointer rounded-lg border border-line bg-white px-3 text-[15px] text-ink outline-none focus:border-brand-500">
            <option value="">Not set</option>
            <option value="male">Male</option>
            <option value="female">Female</option>
          </select>
          {p.guessed && <p className="mt-1 text-sm text-ink/70">Assumed</p>}
        </div>
        <div className="col-start-2 min-w-0 sm:col-start-auto">
          <Input type="tel" aria-label={`WhatsApp number of contact ${n}`} placeholder="WhatsApp number?" value={p.phone} maxLength={20} disabled={busy} onChange={(e) => change(p.id, { phone: e.target.value })} className={cn(phoneMissing && 'border-amber-500')} />
          {phoneMissing && <p className="mt-1 text-sm font-medium text-amber-900">{p.phone.trim() ? 'Check the number: it needs 10 digits' : 'No number: will be left out'}</p>}
        </div>
      </li>
    )
  }

  const percent = progress.total ? Math.round((progress.done / progress.total) * 100) : 0

  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Photo or CSV</h2>
          <p className="mt-0.5 text-[15px] text-ink/70">AI picks the first name, gender and WhatsApp number of each person</p>
        </div>
        {stage === 'choose' ? (
          <Button variant="outline" size="sm" icon={Download} onClick={template}>
            CSV template
          </Button>
        ) : (
          <Button variant="outline" size="sm" icon={X} onClick={reset} disabled={busy}>
            {stage === 'reading' ? 'Stop' : 'Start again'}
          </Button>
        )}
      </div>

      {stage === 'choose' && (
        <button
          type="button"
          onDragOver={(e: DragEvent) => { e.preventDefault(); setDrag(true) }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e: DragEvent) => { e.preventDefault(); setDrag(false); void choose([...e.dataTransfer.files]) }}
          onClick={() => input.current?.click()}
          className={cn('mt-6 flex w-full cursor-pointer flex-col items-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition', drag ? 'border-brand-500 bg-brand-50' : 'border-line hover:border-brand-300 hover:bg-canvas')}
        >
          <span className="flex size-12 items-center justify-center rounded-full bg-brand-50">
            <ScanText className="size-6 text-brand-800" />
          </span>
          <span className="mt-3 text-[17px] font-semibold text-ink">Drop photos or a CSV here, or click to browse</span>
          <span className="mt-1 text-[15px] text-ink/70">Contact list screenshots, registers, visiting cards · up to 10 photos</span>
        </button>
      )}

      {stage === 'reading' && (
        <div className="mt-6" role="status">
          <div className="flex items-center justify-between gap-3 text-[15px] font-medium text-ink">
            <span className="flex min-w-0 items-center gap-2">
              <Loader2 className="size-4 shrink-0 animate-spin text-brand-700" />
              <span className="truncate">{progress.wait ? `The AI goes on in ${progress.wait} s` : progress.label ? `Reading ${progress.label}…` : 'Opening the files…'}</span>
            </span>
            <span className="shrink-0">{percent}% · {s(people.length, 'contact')}</span>
          </div>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-line">
            <div className="h-full rounded-full bg-brand-600 transition-all duration-500" style={{ width: `${Math.max(4, percent)}%` }} />
          </div>
          {people.length > 0 && (
            <ul className="mt-4 max-h-[420px] divide-y divide-line overflow-y-auto rounded-xl border border-line">
              {people.map((p, i) => (
                <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-[15px] text-ink">
                  <span className="w-7 text-ink/60">{i + 1}</span>
                  <span className={cn('min-w-0 flex-1 truncate font-semibold', !p.name && 'text-amber-800')}>{p.name || 'No name'}</span>
                  <span className="w-16">{p.gender === 'male' ? 'Male' : p.gender === 'female' ? 'Female' : '—'}</span>
                  <span className={cn('w-40 text-right', !phoneOk(p.phone) && 'text-amber-800')}>{p.phone || 'No number'}</span>
                </li>
              ))}
              <div ref={end} />
            </ul>
          )}
        </div>
      )}

      {stage === 'check' && (
        <div className="mt-6 space-y-5">
          {notes.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-[15px] text-amber-950">
              {notes.map((n) => (
                <p key={n}>{n}</p>
              ))}
              {failed.length > 0 && (
                <Button size="sm" variant="outline" icon={RefreshCw} className="mt-3" onClick={() => { setNotes([]); void read(failed) }}>
                  Read {failed.length === 1 ? 'it' : `these ${failed.length}`} again
                </Button>
              )}
            </div>
          )}

          {!people.length ? (
            <p className="rounded-xl border border-dashed border-line px-4 py-10 text-center text-[16px] text-ink/75">No contacts found. Try a clearer photo.</p>
          ) : (
            <>
              {onTop.length > 0 && (
                <section>
                  <h3 className="flex items-center gap-2 text-[17px] font-semibold text-ink">
                    <AlertCircle className="size-5 text-amber-700" /> Please fill in what's missing ({onTop.length})
                  </h3>
                  <ul className="mt-3 divide-y divide-line overflow-hidden rounded-xl border border-amber-300">{onTop.map((p, i) => row(p, i + 1))}</ul>
                </section>
              )}
              {others.length > 0 && (
                <section>
                  <h3 className="text-[17px] font-semibold text-ink">{onTop.length ? 'Complete' : 'Contacts'} ({others.length})</h3>
                  <ul className="mt-3 max-h-[520px] divide-y divide-line overflow-y-auto rounded-xl border border-line">{others.map((p, i) => row(p, onTop.length + i + 1))}</ul>
                </section>
              )}

              <div className="rounded-xl border border-line px-4 py-4">
                <Checkbox checked={consent} onChange={setConsent} label="I have the required consent to message these customers" />
              </div>
              <Button size="lg" className="w-full" icon={busy ? Loader2 : UserPlus} disabled={!consent || !saving || busy} onClick={() => { setSend(false); setConfirm(true) }}>
                {sending ? `Sending ${sending.done} of ${sending.total}… keep this page open` : busy ? 'Saving…' : saving ? `Submit ${s(saving, 'contact')}` : 'Add a number first'}
              </Button>
            </>
          )}
        </div>
      )}

      <Modal
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`Submit ${s(saving, 'contact')}?`}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirm(false)}>{missing ? 'Fill them in' : 'Back'}</Button>
            <Button icon={UserPlus} onClick={() => void submit()}>{send && toSend.length ? `Submit and send ${toSend.length}` : missing ? 'Submit without them' : 'Submit'}</Button>
          </>
        }
      >
        {missing && (
          <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-[16px] text-amber-950">
            <p className="font-semibold">Some details are missing</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {noName.length > 0 && <li>{s(noName.length, 'contact')} without a name: saved, but {noName.length === 1 ? 'gets' : 'get'} no message</li>}
              {noNumber.length > 0 && <li>{s(noNumber.length, 'contact')} without a full number: left out</li>}
            </ul>
          </div>
        )}
        <div className="flex items-center justify-between gap-4 rounded-xl border border-line bg-canvas px-4 py-4">
          <div>
            <p className="text-[17px] font-semibold text-ink">Send now</p>
            <p className="mt-0.5 text-[15px] text-ink/75">
              {!send
                ? 'Off: only saved, no message goes out. Send later from All Contacts.'
                : toSend.length
                  ? `On: the first message goes to ${s(toSend.length, 'contact')} right after Submit.`
                  : room
                    ? 'Nobody to send to: no name, or asked in the last 30 days.'
                    : "This month's messages are used up: the contacts are only saved."}
              {send && toSend.length > 0 && canGet.length > toSend.length && ` ${canGet.length - toSend.length} more are only saved (monthly limit).`}
            </p>
          </div>
          <Toggle checked={send} onChange={setSend} label="Send now" />
        </div>
      </Modal>

      <input ref={input} type="file" accept="image/*,.csv,text/csv" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void choose(f) }} />
    </Card>
  )
}
