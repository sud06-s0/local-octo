// src/components/InviteLinks.tsx
// Agency: create a Google invite link (/invite/<id>) to send a business owner. When they sign in with Google and pick
// their profile, the business is added to this account already connected. Shows recent links and their status.

import { useEffect, useState } from 'react'
import { Check, Copy, Link2, Loader2, Trash2 } from 'lucide-react'
import { Button } from './ui/primitives'
import { invokeFn } from '../lib/supabase'
import { useToast } from './ui/Toast'
import { cn } from '../lib/utils'

interface Invite {
  id: string
  label: string
  created_at: string
  expires_at: string
  google_email: string | null
  used_at: string | null
  businesses: string[]
}

const linkFor = (id: string) => `${window.location.origin}/invite/${id}`
const fmt = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

export function InviteLinks({ onUsed }: { onUsed?: () => void }) {
  const toast = useToast()
  const [label, setLabel] = useState('')
  const [creating, setCreating] = useState(false)
  const [invites, setInvites] = useState<Invite[] | null>(null)
  const [copied, setCopied] = useState('')

  const load = () =>
    invokeFn<{ invites: Invite[] }>('gbp-invite', { action: 'list' })
      .then((r) => {
        setInvites((cur) => {
          if (cur && r.invites.some((i) => i.used_at && !cur.find((c) => c.id === i.id)?.used_at)) onUsed?.()
          return r.invites
        })
      })
      .catch(() => setInvites([]))

  useEffect(() => {
    void load()
    const t = window.setInterval(load, 15_000)
    return () => window.clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const copy = (id: string) =>
    navigator.clipboard.writeText(linkFor(id)).then(
      () => {
        setCopied(id)
        window.setTimeout(() => setCopied(''), 1500)
      },
      () => toast('Could not copy', 'error'),
    )

  const create = async () => {
    setCreating(true)
    try {
      const inv = await invokeFn<Invite>('gbp-invite', { action: 'create', label })
      setLabel('')
      await load()
      void copy(inv.id)
      toast('Invite link created and copied')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not create the link', 'error')
    } finally {
      setCreating(false)
    }
  }

  const status = (i: Invite) =>
    i.used_at
      ? { text: `Added: ${i.businesses.filter(Boolean).join(', ') || 'business'}`, cls: 'bg-emerald-50 text-emerald-800' }
      : new Date(i.expires_at) < new Date()
        ? { text: 'Expired', cls: 'bg-canvas text-muted' }
        : i.google_email
          ? { text: `Signed in (${i.google_email}), picking`, cls: 'bg-amber-50 text-amber-900' }
          : { text: `Waiting · expires ${fmt(i.expires_at)}`, cls: 'bg-brand-50 text-brand-800' }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        Send this link to the business owner. They sign in with the Google account that manages their Business Profile, pick the business, and it's added here already
        connected. Each link works once and expires in 30 days.
      </p>
      <div className="flex gap-2">
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Who is it for? (optional, e.g. Chiguru School)"
          className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-white px-3 text-sm"
        />
        <Button icon={creating ? Loader2 : Link2} disabled={creating} onClick={create}>
          Create link
        </Button>
      </div>
      {invites === null ? (
        <Loader2 className="size-5 animate-spin text-brand-700" />
      ) : (
        invites.length > 0 && (
          <ul className="max-h-64 divide-y divide-line overflow-auto rounded-lg ring-1 ring-line">
            {invites.map((i) => {
              const s = status(i)
              const open = !i.used_at && new Date(i.expires_at) > new Date()
              return (
                <li key={i.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-ink">{i.label || `Link from ${fmt(i.created_at)}`}</p>
                    <span className={cn('mt-0.5 inline-block max-w-full truncate rounded px-1.5 py-0.5 text-xs', s.cls)}>{s.text}</span>
                  </div>
                  {open && (
                    <button onClick={() => copy(i.id)} className="rounded-md p-1.5 text-muted hover:bg-canvas hover:text-ink" aria-label="Copy link" title="Copy link">
                      {copied === i.id ? <Check className="size-4 text-emerald-600" /> : <Copy className="size-4" />}
                    </button>
                  )}
                  <button
                    onClick={async () => {
                      await invokeFn('gbp-invite', { action: 'delete', id: i.id }).catch(() => null)
                      setInvites((cur) => cur?.filter((x) => x.id !== i.id) ?? null)
                    }}
                    className="rounded-md p-1.5 text-muted hover:bg-canvas hover:text-red-600"
                    aria-label="Delete link"
                    title="Delete link"
                  >
                    <Trash2 className="size-4" />
                  </button>
                </li>
              )
            })}
          </ul>
        )
      )}
    </div>
  )
}
