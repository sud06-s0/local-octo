// src/pages/AddContacts.tsx
// Shown as the "Add Contacts" tab inside the Contacts page.
import { useRef, useState, type DragEvent } from 'react'
import { useNavigate } from 'react-router'
import { Download, FileText, Upload, UserPlus, X } from 'lucide-react'
import { Button, Card, Checkbox, Input, Label, Segmented, Toggle } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { invokeFn } from '../lib/supabase'
import { useToast } from '../components/ui/Toast'
import { cn, isEmail, isPhone, parseCsv } from '../lib/utils'
import type { NewContact } from '../types'

type Tab = 'single' | 'csv'

function SingleContactForm() {
  const { addContacts, mode, activeBusinessId, state, refreshContacts } = useStore()
  const toast = useToast()
  const empty: NewContact = { firstName: '', lastName: '', gender: '', email: '', phone: '', doNotContact: false, noSend: true }
  const [form, setForm] = useState<NewContact>(empty)
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)

  const phoneOk = !form.phone || isPhone(form.phone)
  const valid = form.firstName.trim() && !!form.phone.trim() && phoneOk

  const submit = async () => {
    setTouched(true)
    if (!valid || busy) return
    setBusy(true)
    try {
      // Send on: saved without a schedule, then the first message goes out instantly (follow-ups are scheduled after it)
      const sendNow = !form.noSend && mode === 'live'
      const res = await addContacts([{ ...form, noSend: form.noSend || sendNow, firstName: form.firstName.trim(), lastName: '', email: '', phone: form.phone.trim() }])
      if (res.cooldown) toast(`${form.firstName} was asked in the last 30 days — not sending again yet`)
      else if (res.invalid) toast('Check the WhatsApp number', 'error')
      else if (sendNow) {
        const kind = state.settings.messaging.personalizedImage ? 'second' : 'initial'
        try {
          const out = await invokeFn<{ results: { name: string; status: string; error?: string }[] }>('send-now', { businessId: activeBusinessId, phones: [form.phone.trim()], kind })
          const r = out.results[0]
          if (r?.status === 'sent') toast(`${form.firstName} ${res.updated ? 'updated' : 'added'} — first message sent`)
          else toast(`${form.firstName} ${res.updated ? 'updated' : 'added'}, but the message was not sent — ${r?.error ?? 'unknown error'}`, 'error')
        } catch (e) {
          toast(`${form.firstName} ${res.updated ? 'updated' : 'added'}, but the message was not sent — ${e instanceof Error ? e.message : 'error'}`, 'error')
        } finally {
          void refreshContacts()
        }
      } else toast(`${form.firstName} ${res.updated ? 'updated' : 'added'}${form.noSend ? ' — no message sent' : ' — review request scheduled'}`)
      setForm(empty)
      setTouched(false)
    } catch {
      /* error toast shown by the store */
    } finally {
      setBusy(false)
    }
  }

  const set = (k: keyof NewContact, v: string | boolean) => setForm((f) => ({ ...f, [k]: v }))

  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-semibold">Add Single Contact</h2>
      <p className="mt-0.5 text-[15px] text-muted">Manually enter contact details to add them to your list</p>

      <div className="mt-6 flex items-center justify-between gap-4 rounded-lg border border-line bg-canvas px-4 py-3">
        <div>
          <p className="text-[15px] font-medium">Send message now</p>
          <p className="text-sm text-muted">
            {form.noSend
              ? 'Off: the contact is saved, no message or follow-up. You can send later from the Contacts menu.'
              : 'On: the first message goes out and the follow-ups are scheduled as per your settings.'}
          </p>
        </div>
        <Toggle checked={!form.noSend} onChange={(v) => set('noSend', !v)} label="Send message now" />
      </div>

      <form
        className="mt-6 space-y-5"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div>
          <Label htmlFor="first" required>First Name</Label>
          <Input id="first" placeholder="Enter first name" value={form.firstName} onChange={(e) => set('firstName', e.target.value)} />
          {touched && !form.firstName.trim() && <p className="mt-1 text-xs text-red-600">First name is required</p>}
        </div>
        <div>
          <Label htmlFor="gender">Gender</Label>
          <select
            id="gender"
            value={form.gender ?? ''}
            onChange={(e) => set('gender', e.target.value)}
            className="h-10 w-full cursor-pointer rounded-lg border border-line bg-white px-3 text-[15px] text-ink outline-none transition focus:border-brand-500 focus:ring-3 focus:ring-brand-100"
          >
            <option value="">Not set</option>
            <option value="male">Male (Sir)</option>
            <option value="female">Female (Ma'am)</option>
          </select>
          {form.gender && (
            <p className="mt-1 text-xs text-muted">
              WhatsApp messages will say "{form.firstName.trim() || 'Name'} {form.gender === 'male' ? 'Sir' : "Ma'am"}"
            </p>
          )}
        </div>
        <div>
          <Label htmlFor="phone" required>WhatsApp Number</Label>
          <Input id="phone" type="tel" placeholder="Enter WhatsApp number" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
          {!phoneOk && <p className="mt-1 text-xs text-red-600">Enter a valid WhatsApp number with country code</p>}
          {touched && !form.phone.trim() && <p className="mt-1 text-xs text-red-600">WhatsApp number is required</p>}
        </div>

        <Button type="submit" size="lg" icon={UserPlus} className="w-full" disabled={!valid || busy}>
          {busy ? 'Adding…' : 'Add Contact'}
        </Button>
      </form>
    </Card>
  )
}

const HEADER_MAP: Record<string, keyof NewContact> = {
  first_name: 'firstName', firstname: 'firstName', first: 'firstName', name: 'firstName',
  last_name: 'lastName', lastname: 'lastName', last: 'lastName', surname: 'lastName',
  email: 'email', email_address: 'email', mail: 'email',
  phone: 'phone', phone_number: 'phone', mobile: 'phone', whatsapp: 'phone',
  gender: 'gender', sex: 'gender',
}

function CsvImport() {
  const { addContacts } = useStore()
  const toast = useToast()
  const navigate = useNavigate()
  const inputRef = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState('')
  const [rows, setRows] = useState<NewContact[]>([])
  const [invalid, setInvalid] = useState(0)
  const [consent, setConsent] = useState(false)
  const [drag, setDrag] = useState(false)
  const [busy, setBusy] = useState(false)

  const readFile = (file: File) => {
    if (!file.name.toLowerCase().endsWith('.csv')) return toast('Please choose a .csv file', 'error')
    const reader = new FileReader()
    reader.onload = () => {
      const table = parseCsv(String(reader.result ?? ''))
      if (table.length < 2) return toast('The file has no data rows', 'error')
      const headers = table[0].map((h) => HEADER_MAP[h.trim().toLowerCase().replace(/\s+/g, '_')])
      if (!headers.includes('firstName')) return toast('Could not find a first_name column', 'error')
      const parsed: NewContact[] = []
      let bad = 0
      for (const r of table.slice(1)) {
        const c: NewContact = { firstName: '', lastName: '', gender: '', email: '', phone: '', doNotContact: false }
        headers.forEach((key, i) => {
          const v = (r[i] ?? '').trim()
          if (key === 'gender') c.gender = /^(m|male)$/i.test(v) ? 'male' : /^(f|female)$/i.test(v) ? 'female' : ''
          else if (key && key !== 'doNotContact' && key !== 'noSend') c[key] = v
        })
        // "name" column with full name -> split
        if (!c.lastName && c.firstName.includes(' ')) {
          const [f, ...rest] = c.firstName.split(' ')
          c.firstName = f
          c.lastName = rest.join(' ')
        }
        const ok = c.firstName && ((c.email && isEmail(c.email)) || (c.phone && isPhone(c.phone)))
        if (ok) parsed.push(c)
        else bad++
      }
      setFileName(file.name)
      setRows(parsed)
      setInvalid(bad)
    }
    reader.readAsText(file)
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDrag(false)
    const f = e.dataTransfer.files[0]
    if (f) readFile(f)
  }

  const downloadTemplate = () => {
    const blob = new Blob(['first_name,last_name,gender,email,phone\nPriya,Raman,female,priya@example.com,+919845011223\n'], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'contacts-template.csv'
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const clear = () => {
    setRows([])
    setFileName('')
    setInvalid(0)
    setConsent(false)
    if (inputRef.current) inputRef.current.value = ''
  }

  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Import CSV</h2>
          <p className="mt-0.5 text-[15px] text-muted">Upload past or new customers in bulk</p>
        </div>
        <Button variant="outline" size="sm" icon={Download} onClick={downloadTemplate}>
          Template
        </Button>
      </div>

      {!fileName ? (
        <div
          onDragOver={(e) => { e.preventDefault(); setDrag(true) }}
          onDragLeave={() => setDrag(false)}
          onDrop={onDrop}
          onClick={() => inputRef.current?.click()}
          className={cn(
            'mt-6 flex cursor-pointer flex-col items-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition',
            drag ? 'border-brand-500 bg-brand-50' : 'border-line hover:border-brand-300 hover:bg-canvas',
          )}
        >
          <span className="flex size-12 items-center justify-center rounded-full bg-brand-50">
            <Upload className="size-5 text-brand-800" />
          </span>
          <p className="mt-3 font-medium">Drop your CSV here or click to browse</p>
          <p className="mt-1 text-sm text-muted">Columns: first_name, last_name, email, phone</p>
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          <div className="flex items-center gap-3 rounded-lg border border-line bg-canvas px-4 py-3">
            <FileText className="size-5 text-brand-800" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-medium">{fileName}</p>
              <p className="text-sm text-muted">
                {rows.length} ready to import{invalid > 0 && <span className="text-amber-700"> · {invalid} skipped (missing name or contact)</span>}
              </p>
            </div>
            <button onClick={clear} className="rounded-md p-1 text-muted hover:bg-white hover:text-ink" aria-label="Remove file">
              <X className="size-4" />
            </button>
          </div>

          {rows.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-line">
              <table className="w-full min-w-[480px] text-left text-sm">
                <thead className="bg-canvas text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">Name</th>
                    <th className="px-3 py-2 font-medium">Email</th>
                    <th className="px-3 py-2 font-medium">Phone</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 5).map((r, i) => (
                    <tr key={i} className="border-t border-line">
                      <td className="px-3 py-2">{r.firstName} {r.lastName}</td>
                      <td className="px-3 py-2 text-muted">{r.email || '—'}</td>
                      <td className="px-3 py-2 text-muted">{r.phone || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length > 5 && <p className="border-t border-line px-3 py-2 text-xs text-muted">+ {rows.length - 5} more</p>}
            </div>
          )}

          <div className="rounded-lg border border-line px-4 py-4">
            <Checkbox checked={consent} onChange={setConsent} label="I have the required consent to message these customers" />
          </div>
          <Button
            size="lg"
            className="w-full"
            icon={UserPlus}
            disabled={!consent || rows.length === 0 || busy}
            onClick={async () => {
              setBusy(true)
              try {
                const r = await addContacts(rows, 'csv')
                const parts = [`${r.added} added`]
                if (r.updated) parts.push(`${r.updated} updated`)
                if (r.cooldown) parts.push(`${r.cooldown} skipped (asked in last 30 days)`)
                if (r.invalid) parts.push(`${r.invalid} invalid`)
                toast(parts.join(' · '))
                clear()
                navigate('/contacts')
              } catch {
                /* error toast shown by the store */
              } finally {
                setBusy(false)
              }
            }}
          >
            {busy ? 'Importing…' : `Import ${rows.length} Contacts`}
          </Button>
        </div>
      )}
      <input ref={inputRef} type="file" accept=".csv,text/csv" hidden onChange={(e) => e.target.files?.[0] && readFile(e.target.files[0])} />
    </Card>
  )
}

/** "Add Contacts" tab on the Contacts page: single contact or CSV import. */
export function AddContactsPanel() {
  const [tab, setTab] = useState<Tab>('single')
  return (
    <div className="mx-auto max-w-[832px]">
      <p className="text-[16px] text-muted">Add contacts individually or import from a CSV file</p>

      <Segmented
        className="mt-4"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'single', label: 'Single Contact', icon: UserPlus },
          { value: 'csv', label: 'Import CSV', icon: FileText },
        ]}
      />

      <div className="mt-8">{tab === 'single' ? <SingleContactForm /> : <CsvImport />}</div>
    </div>
  )
}
