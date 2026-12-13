// src/pages/InvitePage.tsx
// Public Google invite page: /invite/<id>. No login. The business owner clicks Continue with Google, allows access to
// their Business Profile, and (if the account manages several) picks which businesses to add to the agency's account.
// If whoever finishes it is also signed in to the app with access to the new business (e.g. the agency adding it
// themselves), it opens that business's onboarding steps (/setup) instead of the "All set" page, unless it has keywords already.

import { useEffect, useState } from 'react'
import { Check, Loader2, MapPin } from 'lucide-react'
import { brand } from '../config/brand'
import { db, isLive } from '../lib/supabase'
import { storage } from '../lib/utils'

const API = `${((import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '').trim()}/functions/v1/gbp-invite`
const KEY = ((import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ?? '').trim()

interface Loc {
  accountName: string
  locationName: string
  title: string
  address: string
}
type Status = 'loading' | 'open' | 'pick' | 'done' | 'expired' | 'missing'

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch(API, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error ?? 'Something went wrong')
  return data as T
}

function GoogleG() {
  return (
    <svg viewBox="0 0 48 48" className="size-5" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  )
}

export default function InvitePage({ id }: { id: string }) {
  const [status, setStatus] = useState<Status>('loading')
  const [agency, setAgency] = useState<string>(brand.appName)
  const [names, setNames] = useState<string[]>([])
  const [locs, setLocs] = useState<Loc[] | null>(null)
  const [email, setEmail] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // Signed in to the app and a member of the new business → go straight to its onboarding steps
  const openSetup = async (ids: string[] | undefined) => {
    if (!isLive || !ids?.length) return
    try {
      const { data: sess } = await db().auth.getSession()
      if (!sess.session) return
      const { data } = await db().from('businesses').select('id, profile_settings').in('id', ids)
      const target = (data ?? []).find((b) => !(b.profile_settings as { keywords?: string[] } | null)?.keywords?.length)
      if (!target) return
      storage.set('lo-active-business', target.id)
      window.location.replace('/setup')
    } catch {
      /* stay on the "All set" page */
    }
  }

  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    if (q.get('google') === 'error') setError(q.get('google_message') || 'Google sign-in failed')
    // Clean the URL so a refresh doesn't repeat the message
    if (q.get('google')) window.history.replaceState(null, '', window.location.pathname)
    call<{ status: Status; agency: string; names?: string[]; ids?: string[] }>({ action: 'info', id })
      .then((r) => {
        if (r.status === 'done') void openSetup(r.ids)
        setAgency(r.agency || brand.appName)
        setNames(r.names ?? [])
        setStatus(r.status)
        if (r.status === 'pick')
          call<{ email: string; locations: Loc[] }>({ action: 'locations', id })
            .then((l) => {
              setLocs(l.locations)
              setEmail(l.email)
              if (l.locations.length === 1) setPicked(new Set([l.locations[0].locationName]))
            })
            .catch((e) => setError(e.message))
      })
      .catch((e) => {
        setError(e.message)
        setStatus('missing')
      })
  }, [id])

  const start = async () => {
    setBusy(true)
    setError('')
    try {
      const { url } = await call<{ url: string }>({ action: 'start', id, returnUrl: `${window.location.origin}/invite/${id}` })
      window.location.href = url
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start Google sign-in')
      setBusy(false)
    }
  }

  const finish = async () => {
    setBusy(true)
    setError('')
    try {
      const chosen = (locs ?? []).filter((l) => picked.has(l.locationName)).map(({ accountName, locationName }) => ({ accountName, locationName }))
      const r = await call<{ names: string[]; ids?: string[] }>({ action: 'finish', id, locations: chosen })
      setNames(r.names)
      setStatus('done')
      void openSetup(r.ids)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not finish')
    } finally {
      setBusy(false)
    }
  }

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
              {names.length ? names.join(', ') : 'Your business'} {names.length > 1 ? 'are' : 'is'} now connected to {agency}. You can close this page.
            </p>
          </>
        ) : status === 'expired' || status === 'missing' ? (
          <>
            <h1 className="text-2xl font-bold text-ink">This link isn't valid</h1>
            <p className="mt-2 text-muted">It may have expired or been removed. Ask {agency} for a new invite link.</p>
          </>
        ) : status === 'pick' ? (
          <>
            <h1 className="text-2xl font-bold text-ink">Choose your business</h1>
            <p className="mt-2 text-sm text-muted">{email ? `Signed in as ${email}. ` : ''}Pick the profiles {agency} should manage.</p>
            {!locs ? (
              <Loader2 className="mx-auto mt-6 size-6 animate-spin text-brand-700" />
            ) : (
              <ul className="mt-5 max-h-80 space-y-2 overflow-auto text-left">
                {locs.map((l) => {
                  const on = picked.has(l.locationName)
                  return (
                    <li key={l.locationName}>
                      <button
                        onClick={() => {
                          const next = new Set(picked)
                          if (on) next.delete(l.locationName)
                          else next.add(l.locationName)
                          setPicked(next)
                        }}
                        className={`flex w-full items-start gap-3 rounded-lg p-3 text-left ring-1 transition ${on ? 'bg-brand-50 ring-brand-300' : 'ring-line hover:ring-brand-200'}`}
                      >
                        <span className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded border ${on ? 'border-brand-700 bg-brand-700 text-white' : 'border-line bg-white'}`}>
                          {on && <Check className="size-3.5" />}
                        </span>
                        <span className="min-w-0">
                          <span className="block font-medium text-ink">{l.title}</span>
                          {l.address && (
                            <span className="mt-0.5 flex items-start gap-1 text-sm text-muted">
                              <MapPin className="mt-0.5 size-3.5 shrink-0" /> {l.address}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
            <button
              onClick={finish}
              disabled={busy || !picked.size}
              className="mt-6 inline-flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-brand-700 font-medium text-white hover:bg-brand-800 disabled:opacity-50"
            >
              {busy && <Loader2 className="size-4 animate-spin" />} Connect {picked.size > 1 ? `${picked.size} businesses` : 'business'}
            </button>
          </>
        ) : (
          <>
            <h1 className="text-[28px] font-bold leading-tight text-ink">Invite {agency} to manage your Google Business Profile</h1>
            <p className="mt-3 text-sm text-muted">Sign in with the Google account that manages your business on Google Maps and allow access.</p>
            <button
              onClick={start}
              disabled={busy}
              className="mt-7 inline-flex h-12 w-full items-center justify-center gap-3 rounded-lg bg-brand-700 font-medium text-white hover:bg-brand-800 disabled:opacity-60"
            >
              {busy ? <Loader2 className="size-5 animate-spin" /> : <span className="rounded-full bg-white p-0.5"><GoogleG /></span>} Continue with Google
            </button>
          </>
        )}
        {error && <p className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      </div>
    </div>
  )
}
