// src/pages/AddContacts.tsx
// Shown as the "Add Contacts" tab inside the Contacts page.
import { useState } from 'react'
import { ScanText, UserPlus } from 'lucide-react'
import { ImportContacts } from '../components/contacts/ImportContacts'
import { Button, Card, Input, Label, Segmented, Toggle } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { invokeFn } from '../lib/supabase'
import { useToast } from '../components/ui/Toast'
import { isPhone } from '../lib/utils'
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

/** "Add Contacts" tab on the Contacts page: single contact, or a photo / CSV read by AI. */
export function AddContactsPanel() {
  const [tab, setTab] = useState<Tab>('single')
  return (
    <div className="mx-auto max-w-[832px]">
      <p className="text-[16px] text-muted">Add contacts individually or let AI read them from a photo or CSV</p>

      <Segmented
        className="mt-4"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'single', label: 'Single Contact', icon: UserPlus },
          { value: 'csv', label: 'Photo or CSV', icon: ScanText },
        ]}
      />

      <div className="mt-8">{tab === 'single' ? <SingleContactForm /> : <ImportContacts />}</div>
    </div>
  )
}
