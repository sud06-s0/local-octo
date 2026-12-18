// src/pages/Login.tsx
// Sign in: Continue with Google (no code needed), or email + password followed by a Google Authenticator code
// (pages/TwoStep.tsx). No public sign-up: logins are added by the agency (Settings → Users).
import { useEffect, useState, type FormEvent } from 'react'
import { CircleCheck, Mail, Star } from 'lucide-react'
import { Button, Input, Label } from '../components/ui/primitives'
import { useToast } from '../components/ui/Toast'
import { useAuth } from '../store/AuthProvider'
import { db } from '../lib/supabase'
import { brand } from '../config/brand'
import { isEmail } from '../lib/utils'

type Mode = 'signin' | 'signup' | 'forgot' | 'reset'

export default function Login() {
  const toast = useToast()
  const { recovering, clearRecovering } = useAuth()
  const [mode, setMode] = useState<Mode>(recovering ? 'reset' : 'signin')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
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
  const [sent, setSent] = useState('')

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const auth = db().auth
      if (mode === 'signin') {
        const { error } = await auth.signInWithPassword({ email, password })
        if (error) throw error
      } else if (mode === 'signup') {
        const { data, error } = await auth.signUp({
          email,
          password,
          options: { data: { full_name: name.trim() }, emailRedirectTo: window.location.origin + window.location.pathname },
        })
        if (error) throw error
        if (!data.session) setSent(`We sent a confirmation link to ${email}. Open it to finish signing up.`)
      } else if (mode === 'forgot') {
        const { error } = await auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + window.location.pathname })
        if (error) throw error
        setSent(`If ${email} has an account, a reset link is on its way.`)
      } else {
        const { error } = await auth.updateUser({ password })
        if (error) throw error
        clearRecovering()
        toast('Password updated')
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Something went wrong', 'error')
    } finally {
      setBusy(false)
    }
  }

  const valid =
    mode === 'reset'
      ? password.length >= 8
      : isEmail(email) && (mode === 'forgot' || (password.length >= (mode === 'signup' ? 8 : 1) && (mode !== 'signup' || name.trim())))

  const titles: Record<Mode, [string, string]> = {
    signin: ['Welcome back', 'Sign in to manage your local marketing'],
    signup: ['Create your account', 'Start collecting more 5-star reviews'],
    forgot: ['Reset your password', "We'll email you a reset link"],
    reset: ['Set a new password', 'Choose a password with at least 8 characters'],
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
          <h1 className="text-[26px] font-semibold tracking-tight">{titles[mode][0]}</h1>
          <p className="mt-1 text-muted">{titles[mode][1]}</p>

          {sent ? (
            <div className="mt-8 rounded-xl border border-brand-200 bg-brand-50 p-5">
              <Mail className="size-6 text-brand-800" />
              <p className="mt-3 text-[15px]">{sent}</p>
              <Button variant="outline" className="mt-4 w-full" onClick={() => { setSent(''); setMode('signin') }}>Back to sign in</Button>
            </div>
          ) : (
            <>
            {notice && <p className="mt-6 rounded-lg bg-amber-50 px-4 py-3 text-[15px] font-medium text-amber-900 ring-1 ring-amber-200">{notice}</p>}
            {mode === 'signin' && (
              <>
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
                <div className="my-6 flex items-center gap-3 text-sm text-muted">
                  <span className="h-px flex-1 bg-line" /> or sign in with email <span className="h-px flex-1 bg-line" />
                </div>
              </>
            )}
            <form onSubmit={submit} className={mode === 'signin' ? 'space-y-4' : 'mt-8 space-y-4'}>
              {mode === 'signup' && (
                <div>
                  <Label htmlFor="name">Full name</Label>
                  <Input id="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
              )}
              {mode !== 'reset' && (
                <div>
                  <Label htmlFor="email">Email</Label>
                  <Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                </div>
              )}
              {mode !== 'forgot' && (
                <div>
                  <div className="flex items-center justify-between">
                    <Label htmlFor="pw">{mode === 'reset' ? 'New password' : 'Password'}</Label>
                    {mode === 'signin' && (
                      <button type="button" onClick={() => setMode('forgot')} className="mb-2 text-sm font-medium text-brand-800 hover:underline">
                        Forgot?
                      </button>
                    )}
                  </div>
                  <Input
                    id="pw"
                    type="password"
                    autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  {mode !== 'signin' && <p className="mt-1 text-xs text-muted">At least 8 characters</p>}
                </div>
              )}
              <Button type="submit" size="lg" className="w-full" disabled={!valid || busy}>
                {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : mode === 'signup' ? 'Create account' : mode === 'forgot' ? 'Send reset link' : 'Update password'}
              </Button>
              {mode === 'signin' && <p className="text-center text-xs text-muted">With a password you'll also enter a code from Google Authenticator.</p>}
            </form>
            </>
          )}

          {!sent && mode !== 'reset' && (
            <p className="mt-6 text-center text-sm text-muted">
              {mode === 'signin' ? (
                <>No login yet? Ask your agency to add you.</>
              ) : (
                <>Already have an account? <button onClick={() => setMode('signin')} className="font-medium text-brand-800 hover:underline">Sign in</button></>
              )}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
