// src/pages/ApprovalPage.tsx
// The client's private approval page: /approve/<token>. No login. One simple page: keywords, target areas and every
// Google profile change, before and after. They can reject single items, then approve with their name.
import { useEffect, useState } from 'react'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { brand } from '../config/brand'
import { cn } from '../lib/utils'

const API = `${((import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '').trim()}/functions/v1/onboarding`
const KEY = ((import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ?? '').trim()
interface Sheet {
  business: string
  logo: string
  hash: string
  keywords: { id: string; text: string; service: string }[]
  areas: { id: string; text: string; km: number | null }[]
  changes: { id: string; label: string; before: string; after: string }[]
  approval: { by: string; at: string; rejected: string[] } | null
}
async function call(body: Record<string, unknown>): Promise<Sheet> {
  const res = await fetch(API, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error ?? 'Something went wrong')
  return data as Sheet
}

export default function ApprovalPage({ token }: { token: string }) {
  const [s, setS] = useState<Sheet | null>(null)
  const [error, setError] = useState('')
  const [no, setNo] = useState<string[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    document.title = 'Approve your Google profile plan'
    call({ action: 'approval_view', token }).then(setS).catch((e) => setError(e.message))
  }, [token])
  const out = s?.approval ? s.approval.rejected : no
  const flip = (id: string) => setNo((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]))
  const total = s ? s.keywords.length + s.areas.length + s.changes.length : 0

  const Pick = ({ id }: { id: string }) => {
    const off = out.includes(id)
    if (s?.approval) return <span className={cn('shrink-0 text-[15px] font-semibold', off ? 'text-red-800' : 'text-emerald-800')}>{off ? 'Rejected' : 'Approved'}</span>
    return (
      <button type="button" aria-pressed={off} onClick={() => flip(id)} className={cn('h-10 shrink-0 rounded-lg border px-4 text-[15px] font-medium', off ? 'border-red-700 bg-red-700 text-white' : 'border-[#c9c9d6] bg-white text-ink hover:bg-red-50')}>
        {off ? 'Rejected' : 'Reject'}
      </button>
    )
  }
  const card = 'rounded-xl border border-line bg-white p-5 sm:p-6'

  return (
    <div className="onboarding-theme min-h-screen bg-canvas px-4 py-8 text-ink sm:py-12">
      <main className="mx-auto max-w-2xl space-y-5">
        {!s ? (
          <p className="flex items-center justify-center gap-3 py-24 text-center text-[18px]">{error || <><Loader2 className="size-6 animate-spin text-brand-700" /> Opening…</>}</p>
        ) : (
          <>
            <header>
              {s.logo && <img src={s.logo} alt="" className="mb-4 h-16 max-w-48 object-contain" />}
              <h1 className="text-[28px] leading-tight font-semibold">{s.approval ? 'Thank you, this is approved' : 'Please check your Google profile plan'}</h1>
              <p className="mt-2 text-[18px]">{s.business}</p>
              {s.approval ? (
                <p className="mt-2 flex items-center gap-2 text-[17px]">
                  <CheckCircle2 className="size-6 text-emerald-700" /> By {s.approval.by} on {new Date(s.approval.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                </p>
              ) : (
                <p className="mt-2 text-[17px] text-ink/85">Reject anything that is wrong, then write your name and approve. Nothing changes on Google before that.</p>
              )}
            </header>

            <section className={card}>
              <h2 className="text-[20px] font-semibold">What people will find you for</h2>
              <ul className="mt-3 divide-y divide-line">
                {s.keywords.map((k) => (
                  <li key={k.id} className="flex items-center gap-3 py-3">
                    <span className={cn('min-w-0 flex-1 text-[17px]', out.includes(k.id) && 'line-through opacity-60')}>
                      <b>{k.text}</b>
                      <span className="block text-[15px] text-ink/80">{k.service}</span>
                    </span>
                    <Pick id={k.id} />
                  </li>
                ))}
              </ul>
            </section>

            <section className={card}>
              <h2 className="text-[20px] font-semibold">Areas we focus on</h2>
              <ul className="mt-3 divide-y divide-line">
                {s.areas.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 py-3">
                    <span className={cn('min-w-0 flex-1 text-[17px] font-semibold', out.includes(a.id) && 'line-through opacity-60')}>{a.text}</span>
                    <Pick id={a.id} />
                  </li>
                ))}
              </ul>
            </section>

            <section className={card}>
              <h2 className="text-[20px] font-semibold">Changes on your Google profile</h2>
              {!s.changes.length && <p className="mt-2 text-[17px]">Nothing on the profile changes.</p>}
              <ul className="mt-3 divide-y divide-line">
                {s.changes.map((x) => (
                  <li key={x.id} className="py-4">
                    <div className="flex items-center justify-between gap-3">
                      <b className="text-[17px]">{x.label}</b>
                      <Pick id={x.id} />
                    </div>
                    <div className={cn('mt-3 grid gap-2 text-[16px] sm:grid-cols-2', out.includes(x.id) && 'opacity-60')}>
                      <p className="rounded-lg bg-[#ececf3] p-3 whitespace-pre-line">
                        <span className="block text-[14px] font-semibold">Before</span>
                        {x.before}
                      </p>
                      <p className="rounded-lg bg-emerald-50 p-3 whitespace-pre-line ring-1 ring-emerald-300">
                        <span className="block text-[14px] font-semibold">After</span>
                        {x.after}
                      </p>
                    </div>
                    {x.id === 'name' && <p className="mt-3 text-[15px]">Good to know: your rank can fall for the words that are removed, and Google may ask you to verify the business again.</p>}
                  </li>
                ))}
              </ul>
            </section>

            {!s.approval && (
              <form
                className={card}
                onSubmit={async (e) => {
                  e.preventDefault()
                  setBusy(true)
                  setError('')
                  try {
                    setS(await call({ action: 'approval_submit', token, name, rejected: no, hash: s.hash }))
                    window.scrollTo({ top: 0, behavior: 'smooth' })
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Something went wrong')
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                <label className="block text-[17px] font-semibold">
                  Your name
                  <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required minLength={2} className="mt-2 h-12 w-full rounded-lg border border-[#c9c9d6] px-4 text-[17px] font-normal outline-none focus:border-brand-600 focus:ring-3 focus:ring-brand-100" />
                </label>
                {error && <p className="mt-3 rounded-lg bg-red-50 px-4 py-3 text-[16px] text-red-950 ring-1 ring-red-300">{error}</p>}
                <button type="submit" disabled={busy || name.trim().length < 2} className="mt-4 flex h-13 w-full items-center justify-center gap-2 rounded-lg bg-brand-700 text-[18px] font-semibold text-white hover:bg-brand-800 disabled:opacity-50">
                  {busy && <Loader2 className="size-5 animate-spin" />} {no.length ? `Approve ${total - no.length} of ${total} items` : 'Approve everything'}
                </button>
              </form>
            )}
            <p className="text-center text-[15px] text-ink/75">Prepared by {brand.appName}</p>
          </>
        )}
      </main>
    </div>
  )
}
