// src/components/SocialConnect.tsx
// Facebook & Instagram (one Meta login: the Facebook Page and the Instagram account linked to it) and LinkedIn
// (personal profile, or a company page once LinkedIn approves it). Connect → sign in on Facebook / LinkedIn →
// back here; if the login has several pages, pick one. Used on Integrations; status is reused by Social Posts.

import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { Camera, Check, Copy, Link2, Loader2 } from 'lucide-react'
import { Badge, Button, Card } from './ui/primitives'
import { Modal } from './ui/Modal'
import { useToast } from './ui/Toast'
import { useStore } from '../store/AppStore'
import { invokeFn, isLive } from '../lib/supabase'
import { cn } from '../lib/utils'

export type Platform = 'meta' | 'linkedin'
export interface SocialAccount {
  connected: boolean
  accountName?: string
  needsChoice?: boolean
  pageName?: string
  igUsername?: string
  picture?: string
  expiresAt?: string | null
}
export type SocialStatus = Record<Platform, SocialAccount>
interface Choice {
  id: string
  name: string
  picture: string
  igUsername: string
  kind: 'page' | 'profile'
}

/** Small coloured tiles (plain letters / a camera, not the companies' logos). */
export function ChannelMark({ channel, className }: { channel: 'facebook' | 'instagram' | 'linkedin'; className?: string }) {
  const tone = channel === 'facebook' ? 'bg-[#1877f2]' : channel === 'instagram' ? 'bg-[#d62976]' : 'bg-[#0a66c2]'
  return (
    <span className={cn('inline-flex size-6 shrink-0 items-center justify-center rounded-md text-[13px] font-bold leading-none text-white', tone, className)} aria-hidden>
      {channel === 'facebook' ? 'f' : channel === 'instagram' ? <Camera className="size-3.5" strokeWidth={2.4} /> : 'in'}
    </span>
  )
}

export function useSocialStatus() {
  const { activeBusinessId } = useStore()
  const [status, setStatus] = useState<SocialStatus | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    if (!isLive || !activeBusinessId) return
    try {
      setStatus(await invokeFn<SocialStatus>('social', { action: 'status', businessId: activeBusinessId }))
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load social accounts')
    }
  }, [activeBusinessId])
  useEffect(() => {
    setStatus(null)
    load()
  }, [load])
  return { status, error, reload: load }
}

const NAME: Record<Platform, string> = { meta: 'Facebook', linkedin: 'LinkedIn' }

/** "Invite link": a link for the business owner to connect their own Facebook & Instagram or LinkedIn (valid 7 days). */
export function SocialInviteButton({ platform, className }: { platform: Platform; className?: string }) {
  const { activeBusinessId } = useStore()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [link, setLink] = useState('')
  const [copied, setCopied] = useState(false)
  const make = async () => {
    setBusy(true)
    try {
      const r = await invokeFn<{ id: string }>('social', { action: 'invite', businessId: activeBusinessId, platform })
      const url = `${window.location.origin}/connect/${r.id}`
      setLink(url)
      await navigator.clipboard?.writeText(url).then(() => setCopied(true), () => null)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not make the link', 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button size="sm" variant="outline" icon={busy ? Loader2 : Link2} disabled={busy || !activeBusinessId} onClick={make} className={className}>
        Invite link
      </Button>
      <Modal
        open={!!link}
        onClose={() => (setLink(''), setCopied(false))}
        title={`${platform === 'meta' ? 'Facebook & Instagram' : 'LinkedIn'} invite link`}
        footer={<Button onClick={() => (setLink(''), setCopied(false))}>Done</Button>}
      >
        <p className="text-[15px] text-ink/80">Send this to the business owner. They open it, sign in to {NAME[platform]} and pick the {platform === 'meta' ? 'Page' : 'profile or page'} — no Local Octo login needed. It works for 7 days, once.</p>
        <div className="mt-4 flex gap-2">
          <input readOnly value={link} onFocus={(e) => e.target.select()} className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-canvas px-3 text-sm text-ink" />
          <Button
            icon={copied ? Check : Copy}
            onClick={() => navigator.clipboard?.writeText(link).then(() => setCopied(true), () => toast('Copy the link from the box', 'error'))}
          >
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
      </Modal>
    </>
  )
}

function Picker({ platform, open, onClose, onDone }: { platform: Platform; open: boolean; onClose: () => void; onDone: () => void }) {
  const { activeBusinessId } = useStore()
  const toast = useToast()
  const [list, setList] = useState<Choice[] | null>(null)
  const [chosen, setChosen] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!open || !activeBusinessId) return
    setList(null)
    invokeFn<{ current: string | null; choices: Choice[] }>('social', { action: 'choices', businessId: activeBusinessId, platform })
      .then((r) => {
        setList(r.choices)
        setChosen(r.current ?? r.choices[0]?.id ?? '')
      })
      .catch((e) => {
        toast(e instanceof Error ? e.message : 'Could not load', 'error')
        onClose()
      })
  }, [open, activeBusinessId, platform, toast, onClose])
  const save = async () => {
    setSaving(true)
    try {
      await invokeFn('social', { action: 'choose', businessId: activeBusinessId, platform, id: chosen })
      toast(`${NAME[platform]} linked`)
      onDone()
      onClose()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save', 'error')
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={platform === 'meta' ? 'Which Facebook Page?' : 'Post on LinkedIn as'}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={!chosen || saving}>{saving ? 'Saving…' : 'Use this'}</Button>
        </>
      }
    >
      {!list ? (
        <div className="flex h-24 items-center justify-center"><Loader2 className="size-6 animate-spin text-brand-700" /></div>
      ) : (
        <div className="max-h-80 space-y-2 overflow-y-auto">
          {list.map((c) => (
            <label key={c.id} className={cn('flex cursor-pointer items-center gap-3 rounded-lg border p-3', chosen === c.id ? 'border-brand-700 bg-brand-50' : 'border-line hover:bg-canvas')}>
              <input type="radio" name="social-choice" className="accent-brand-700" checked={chosen === c.id} onChange={() => setChosen(c.id)} />
              {c.picture ? <img src={c.picture} alt="" className="size-9 rounded-full object-cover" referrerPolicy="no-referrer" /> : <span className="size-9 rounded-full bg-canvas ring-1 ring-line" />}
              <span className="min-w-0">
                <span className="block font-medium text-ink">{c.name}</span>
                <span className="block text-sm text-muted">
                  {platform === 'meta' ? (c.igUsername ? `Instagram: @${c.igUsername}` : 'No Instagram account linked to this Page') : c.kind === 'profile' ? 'Personal profile' : 'Company page'}
                </span>
              </span>
            </label>
          ))}
        </div>
      )}
    </Modal>
  )
}

function AccountCard({ platform, acc, onChange }: { platform: Platform; acc: SocialAccount | undefined; onChange: () => void }) {
  const { activeBusinessId } = useStore()
  const toast = useToast()
  const [busy, setBusy] = useState('')
  const [picking, setPicking] = useState(false)
  const [params, setParams] = useSearchParams()

  // Back from Facebook / LinkedIn
  useEffect(() => {
    if (params.get('social') !== platform) return
    const st = params.get('social_status')
    if (st === 'connected') toast(`${NAME[platform]} connected`)
    else if (st === 'choose') setPicking(true)
    else if (st === 'error') toast(params.get('social_message') || `${NAME[platform]} sign-in failed`, 'error')
    const next = new URLSearchParams(params)
    for (const k of ['social', 'social_status', 'social_message']) next.delete(k)
    setParams(next, { replace: true })
    onChange()
  }, [params, platform, setParams, toast, onChange])

  const connect = async () => {
    setBusy('connect')
    try {
      const returnUrl = `${window.location.origin}/integrations`
      const r = await invokeFn<{ url: string }>('social', { action: 'connect', businessId: activeBusinessId, platform, returnUrl })
      window.location.href = r.url
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not start sign-in', 'error')
      setBusy('')
    }
  }
  const disconnect = async () => {
    setBusy('disconnect')
    try {
      await invokeFn('social', { action: 'disconnect', businessId: activeBusinessId, platform })
      toast(`${NAME[platform]} disconnected`)
      onChange()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not disconnect', 'error')
    } finally {
      setBusy('')
    }
  }

  const ready = acc?.connected && !acc.needsChoice
  const expiring = ready && acc?.expiresAt && new Date(acc.expiresAt).getTime() - Date.now() < 7 * 86400_000
  return (
    <Card className="flex flex-col p-5">
      <div className="flex items-start justify-between gap-3">
        <span className="flex gap-1.5">
          {platform === 'meta' ? (
            <>
              <ChannelMark channel="facebook" className="size-10 text-lg" />
              <ChannelMark channel="instagram" className="size-10" />
            </>
          ) : (
            <ChannelMark channel="linkedin" className="size-10 text-base" />
          )}
        </span>
        {!acc ? null : ready ? <Badge tone={expiring ? 'amber' : 'green'}>{expiring ? 'Reconnect soon' : 'Connected'}</Badge> : acc.connected ? <Badge tone="amber">Choose page</Badge> : <Badge tone="gray">Not connected</Badge>}
      </div>
      <p className="mt-4 text-[16px] font-semibold">{platform === 'meta' ? 'Facebook & Instagram' : 'LinkedIn'}</p>
      <p className="mt-1 flex-1 text-sm text-muted">
        {!acc ? (
          'Loading…'
        ) : ready ? (
          <>
            <span className="font-medium text-ink">{acc.pageName}</span>
            {platform === 'meta' && <span className="block">{acc.igUsername ? `Instagram: @${acc.igUsername}` : 'No Instagram account linked to this Page'}</span>}
            {acc.accountName && <span className="block text-xs">Signed in as {acc.accountName}</span>}
            {acc.expiresAt && <span className="block text-xs">Sign-in lasts until {new Date(acc.expiresAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</span>}
          </>
        ) : acc.connected ? (
          `Signed in as ${acc.accountName || 'you'}. Pick where to post.`
        ) : platform === 'meta' ? (
          'Post to your Facebook Page and the Instagram professional account linked to it'
        ) : (
          'Post to your LinkedIn profile or company page'
        )}
      </p>
      {acc && !acc.connected && (
        <div className="mt-4 flex gap-2">
          <Button className="flex-1" size="sm" disabled={!!busy || !activeBusinessId} onClick={connect}>
            {busy === 'connect' ? `Opening ${NAME[platform]}…` : `Connect ${NAME[platform]}`}
          </Button>
          <SocialInviteButton platform={platform} />
        </div>
      )}
      {acc?.connected && (
        <div className="mt-4 flex gap-2">
          {!ready ? (
            <Button className="flex-1" size="sm" disabled={!!busy} onClick={() => setPicking(true)}>Choose page</Button>
          ) : (
            <Button className="flex-1" size="sm" variant="outline" disabled={!!busy} onClick={() => setPicking(true)}>Change</Button>
          )}
          <Button size="sm" variant="outline" disabled={!!busy} onClick={connect}>{expiring ? 'Reconnect' : 'Sign in again'}</Button>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={disconnect}>{busy === 'disconnect' ? '…' : 'Disconnect'}</Button>
        </div>
      )}
      {acc?.connected && (
        <div className="mt-2 flex justify-end">
          <SocialInviteButton platform={platform} />
        </div>
      )}
      <Picker platform={platform} open={picking} onClose={() => setPicking(false)} onDone={onChange} />
    </Card>
  )
}

/** Integrations page cards */
export function SocialConnectCards() {
  const { status, error, reload } = useSocialStatus()
  return (
    <>
      <AccountCard platform="meta" acc={status?.meta ?? (error ? { connected: false } : undefined)} onChange={reload} />
      <AccountCard platform="linkedin" acc={status?.linkedin ?? (error ? { connected: false } : undefined)} onChange={reload} />
    </>
  )
}
