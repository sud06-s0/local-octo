// src/pages/SocialInvitePage.tsx
// Public social invite page: /connect/<id>. No login. The business owner connects their own Facebook (with the
// Instagram account linked to the Page) or LinkedIn, then picks which Page / profile to post to. Uses the social
// function's invite-* actions; Facebook / LinkedIn send them back here after signing in.

import { useEffect, useState } from 'react'
import { Camera, Check, Loader2, Play } from 'lucide-react'
import { brand } from '../config/brand'

const API = `${((import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '').trim()}/functions/v1/social`
const KEY = ((import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ?? '').trim()

type Status = 'loading' | 'open' | 'choose' | 'done' | 'expired' | 'missing'
interface Choice {
  id: string
  name: string
  picture: string
  igUsername: string
  kind: 'page' | 'profile'
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch(API, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error ?? 'Something went wrong')
  return data as T
}

export default function SocialInvitePage({ id }: { id: string }) {
  const [status, setStatus] = useState<Status>('loading')
  const [business, setBusiness] = useState('')
  const [platform, setPlatform] = useState<'meta' | 'linkedin' | 'youtube'>('meta')
  const [done, setDone] = useState({ pageName: '', igUsername: '' })
  const [choices, setChoices] = useState<Choice[] | null>(null)
  const [chosen, setChosen] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const name = platform === 'meta' ? 'Facebook' : platform === 'youtube' ? 'Google' : 'LinkedIn'

  const load = () =>
    call<{ business: string; platform: 'meta' | 'linkedin' | 'youtube'; status: Status; pageName: string; igUsername: string }>({ action: 'invite-info', id })
      .then((r) => {
        setBusiness(r.business)
        setPlatform(r.platform)
        setDone({ pageName: r.pageName, igUsername: r.igUsername })
        setStatus(r.status)
        if (r.status === 'choose')
          call<{ choices: Choice[] }>({ action: 'invite-choices', id })
            .then((c) => {
              setChoices(c.choices)
              setChosen(c.choices[0]?.id ?? '')
            })
            .catch((e) => setError(e.message))
      })
      .catch((e) => {
        setError(e.message)
        setStatus('missing')
      })

  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    if (q.get('social_status') === 'error') setError(q.get('social_message') || 'Sign-in failed')
    if (q.get('social')) window.history.replaceState(null, '', window.location.pathname)
    void load()
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    setBusy(true)
    setError('')
    try {
      const { url } = await call<{ url: string }>({ action: 'invite-start', id, returnUrl: `${window.location.origin}/connect/${id}` })
      window.location.href = url
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start sign-in')
      setBusy(false)
    }
  }
  const choose = async () => {
    setBusy(true)
    setError('')
    try {
      await call({ action: 'invite-choose', id, id2: chosen })
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save')
    } finally {
      setBusy(false)
    }
  }

  const mark =
    platform === 'meta' ? (
      <span className="flex gap-1.5">
        <span className="flex size-12 items-center justify-center rounded-xl bg-[#1877f2] text-2xl font-bold text-white">f</span>
        <span className="flex size-12 items-center justify-center rounded-xl bg-[#d62976] text-white">
          <Camera className="size-6" />
        </span>
      </span>
    ) : platform === 'youtube' ? (
      <span className="flex size-12 items-center justify-center rounded-xl bg-[#e62117] text-white">
        <Play className="size-6 fill-white" />
      </span>
    ) : (
      <span className="flex size-12 items-center justify-center rounded-xl bg-[#0a66c2] text-xl font-bold text-white">in</span>
    )

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-[#3b7ff0] to-[#5b2fd6] p-4">
      <div className="w-full max-w-md rounded-xl bg-white p-8 text-center shadow-xl">
        {status === 'loading' ? (
          <Loader2 className="mx-auto size-8 animate-spin text-brand-700" />
        ) : status === 'done' ? (
          <>
            <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-emerald-100">
              <Check className="size-8 text-emerald-700" />
            </span>
            <h1 className="mt-4 text-2xl font-bold text-ink">All set, thank you!</h1>
            <p className="mt-2 text-muted">
              {done.pageName ? <b className="text-ink">{done.pageName}</b> : `Your ${name}`}
              {done.igUsername ? ` and Instagram @${done.igUsername}` : ''} {done.igUsername ? 'are' : 'is'} now connected to {business || brand.appName}. You can close this page.
            </p>
          </>
        ) : status === 'expired' || status === 'missing' ? (
          <>
            <h1 className="text-2xl font-bold text-ink">This link isn't valid</h1>
            <p className="mt-2 text-muted">It may have expired or already been used. Ask for a new invite link.</p>
          </>
        ) : status === 'choose' ? (
          <>
            <h1 className="text-2xl font-bold text-ink">{platform === 'meta' ? 'Which Facebook Page?' : platform === 'youtube' ? 'Which YouTube channel?' : 'Post on LinkedIn as'}</h1>
            <p className="mt-2 text-sm text-muted">Pick where posts for {business} should go.</p>
            {!choices ? (
              <Loader2 className="mx-auto mt-6 size-6 animate-spin text-brand-700" />
            ) : (
              <ul className="mt-5 max-h-80 space-y-2 overflow-auto text-left">
                {choices.map((c) => (
                  <li key={c.id}>
                    <button onClick={() => setChosen(c.id)} className={`flex w-full items-center gap-3 rounded-lg p-3 text-left ring-1 transition ${chosen === c.id ? 'bg-brand-50 ring-brand-300' : 'ring-line hover:ring-brand-200'}`}>
                      {c.picture ? <img src={c.picture} alt="" className="size-9 rounded-full object-cover" referrerPolicy="no-referrer" /> : <span className="size-9 rounded-full bg-canvas ring-1 ring-line" />}
                      <span className="min-w-0">
                        <span className="block font-medium text-ink">{c.name}</span>
                        <span className="block text-sm text-muted">{platform === 'meta' ? (c.igUsername ? `Instagram: @${c.igUsername}` : 'No Instagram linked to this Page') : platform === 'youtube' ? 'YouTube channel' : c.kind === 'profile' ? 'Personal profile' : 'Company page'}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button onClick={choose} disabled={busy || !chosen} className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand-700 font-semibold text-white hover:bg-brand-800 disabled:opacity-60">
              {busy && <Loader2 className="size-4 animate-spin" />} Use this
            </button>
          </>
        ) : (
          <>
            <div className="flex justify-center">{mark}</div>
            <h1 className="mt-5 text-2xl font-bold text-ink">Connect {platform === 'meta' ? 'Facebook & Instagram' : platform === 'youtube' ? 'YouTube' : 'LinkedIn'}</h1>
            <p className="mt-2 text-muted">
              So {business || 'your business'}'s {platform === 'youtube' ? 'videos' : 'posts'} can also go to your {platform === 'meta' ? 'Facebook Page and the Instagram account linked to it' : platform === 'youtube' ? 'YouTube channel' : 'LinkedIn'}. You'll sign in on {name} and choose which {platform === 'meta' ? 'Page' : platform === 'youtube' ? 'channel' : 'profile or page'} to use.{platform === 'youtube' && ' Nothing is uploaded automatically: each video goes to YouTube only after its title, description and privacy are reviewed and the upload is confirmed.'}
            </p>
            <button onClick={start} disabled={busy} className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand-700 font-semibold text-white hover:bg-brand-800 disabled:opacity-60">
              {busy && <Loader2 className="size-4 animate-spin" />} Continue with {name}
            </button>
            <p className="mt-3 text-xs text-muted">You can remove access any time in your {name} settings.</p>
          </>
        )}
        {error && <p className="mt-4 text-sm font-medium text-red-700">{error}</p>}
      </div>
    </div>
  )
}
