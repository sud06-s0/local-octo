// src/components/website/EnquiryInbox.tsx
// Contact form on a client's own website (page codes): where its enquiries are emailed, and the latest ones.
import { useEffect, useState } from 'react'
import { Loader2, Mail, Save } from 'lucide-react'
import { Button, Input } from '../ui/primitives'
import { useToast } from '../ui/Toast'
import { db, invokeFn } from '../../lib/supabase'

interface Enquiry {
  id: string
  name: string
  phone: string
  message: string
  created_at: string
}

export function EnquiryInbox({ businessId }: { businessId: string }) {
  const toast = useToast()
  const [saved, setSaved] = useState('')
  const [emails, setEmails] = useState('')
  const [list, setList] = useState<Enquiry[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let off = false
    void Promise.all([
      db().from('business_sites').select('enquiry_emails').eq('business_id', businessId).maybeSingle(),
      db().from('site_enquiries').select('id, name, phone, message, created_at').eq('business_id', businessId).order('created_at', { ascending: false }).limit(10),
    ]).then(([s, e]) => {
      if (off) return
      const text = ((s.data?.enquiry_emails ?? []) as string[]).join(', ')
      setSaved(text)
      setEmails(text)
      setList((e.data ?? []) as Enquiry[])
    })
    return () => {
      off = true
    }
  }, [businessId])

  const save = async () => {
    setBusy(true)
    try {
      const r = await invokeFn<{ emails: string[] }>('hosting', { action: 'enquiry-emails', businessId, emails: emails.split(/[\s,;]+/).filter(Boolean) })
      setSaved(r.emails.join(', '))
      setEmails(r.emails.join(', '))
      toast(r.emails.length ? 'Enquiries will be emailed there' : 'No email set: enquiries are only saved here')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-5 border-t border-line pt-5">
      <p className="flex items-center gap-2 text-[16px] font-semibold text-ink">
        <Mail className="size-5 text-brand-700" /> Contact form enquiries
      </p>
      <p className="mt-1 text-[15px] text-ink/80">The form on the Contact page and on every service page sends enquiries here. Email them to (up to 5, with commas):</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Input value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="owner@theirbusiness.com" aria-label="Enquiry emails" className="max-w-md" />
        <Button icon={busy ? Loader2 : Save} disabled={busy || emails.trim() === saved} onClick={save}>
          Save
        </Button>
      </div>
      {!saved && <p className="mt-2 text-[14px] font-medium text-amber-800">No email set yet: enquiries are only saved here.</p>}
      {list.length > 0 && (
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
          {list.map((q) => (
            <li key={q.id} className="px-3 py-2 text-[15px] text-ink">
              <b>{q.name}</b> · {q.phone} · {new Date(q.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
              {q.message && <p className="text-ink/80">{q.message}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
