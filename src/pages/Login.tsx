// src/pages/Login.tsx
// Sign in with Google only. The agency adds each login's Google email in Settings → Users (no passwords, no public
// sign-up); a Google account that wasn't added gets "There is no login for that Google account".
import { useEffect, useState } from 'react'
import { CircleCheck, Star } from 'lucide-react'
import { useToast } from '../components/ui/Toast'
import { db } from '../lib/supabase'
import { brand } from '../config/brand'

export default function Login() {
  const toast = useToast()
  const [googleBusy, setGoogleBusy] = useState(false)
  const [notice, setNotice] = useState('')

  // Back from Google with an error (e.g. no login for that email): say so in plain words
  useEffect(() => {
    const q = new URLSearchParams(window.location.hash.replace(/^#/, '') || window.location.search)
    const why = q.get('error_description') || q.get('error')
    if (!why) return
    setNotice(
      /signup|not allowed|not found|user/i.test(why)
        ? 'There is no login for that Google account. Ask your agency to add your Gmail in Settings → Users, then try again.'
        : `Google sign-in didn't work: ${why.replace(/\+/g, ' ')}`,
    )
    history.replaceState(null, '', window.location.pathname)
  }, [])

  const google = async () => {
    setGoogleBusy(true)
    const { error } = await db().auth.signInWithOAuth({ provider: 'google', options: { redirectTo: window.location.origin, queryParams: { prompt: 'select_account' } } })
    if (error) {
      setGoogleBusy(false)
      toast(error.message, 'error')
    }
  }

  return (
    <div className="grid min-h-screen bg-canvas lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-brand-700 p-12 text-white lg:flex">
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-lg bg-white p-1"><img src={brand.logoUrl} alt="" className="size-full object-contain" /></span>
          <span className="text-lg font-semibold">{brand.appName}</span>
        </div>
        <div>
          <p className="max-w-md text-[34px] font-bold leading-tight">Rank higher on Google. On autopilot.</p>
          <ul className="mt-8 space-y-3 text-[16px] text-white/90">
            {[
              'Review requests on WhatsApp, SMS and email, with AI replies',
              'Google posts written, branded and published for you',
              'Photo SEO and geotags, plus AI videos with voiceover',
              'Ranking heatmaps, competitor tracking and monthly reports',
              'A mobile-friendly website built from your Google profile',
            ].map((t) => (
              <li key={t} className="flex items-start gap-2"><CircleCheck className="mt-0.5 size-5 shrink-0 text-brand-200" /> {t}</li>
            ))}
          </ul>
        </div>
        <div className="flex items-center gap-1 text-brand-100">
          {[1, 2, 3, 4, 5].map((i) => <Star key={i} className="size-5 text-amber-300" fill="currentColor" strokeWidth={0} />)}
          <span className="ml-2 text-sm">Built for local businesses</span>
        </div>
      </div>

      <div className="flex items-center justify-center px-5 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <img src={brand.logoUrl} alt="" className="size-10 object-contain" />
            <span className="text-lg font-semibold">{brand.appName}</span>
          </div>
          <h1 className="text-[26px] font-semibold tracking-tight">Welcome back</h1>
          <p className="mt-1 text-muted">Sign in with the Google account your agency added</p>
          {notice && <p className="mt-6 rounded-lg bg-amber-50 px-4 py-3 text-[15px] font-medium text-amber-900 ring-1 ring-amber-200">{notice}</p>}
          <button
            type="button"
            onClick={() => void google()}
            disabled={googleBusy}
            className="mt-8 flex h-12 w-full items-center justify-center gap-3 rounded-lg border border-line bg-white text-[16px] font-semibold text-ink shadow-sm hover:bg-canvas disabled:opacity-60"
          >
            <svg viewBox="0 0 48 48" className="size-5" aria-hidden="true">
              <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
              <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
              <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
              <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
            </svg>
            {googleBusy ? 'Opening Google…' : 'Continue with Google'}
          </button>
          <p className="mt-6 text-center text-sm text-muted">No login yet? Ask your agency to add your Gmail.</p>
        </div>
      </div>
    </div>
  )
}
