// src/pages/TwoStep.tsx
// 2-step sign-in for password logins: a 6-digit code from Google Authenticator (or any authenticator app).
// First time: scan the QR code and enter a code to finish setup. After that: enter the code at every password sign-in.
// Sign-ins with Google skip this (AuthProvider). Lost phone: the agency resets it (Settings → Users → Reset authenticator).
import { useEffect, useState, type FormEvent } from 'react'
import { KeyRound, Loader2, ShieldCheck } from 'lucide-react'
import { Button, Input, Label } from '../components/ui/primitives'
import { useToast } from '../components/ui/Toast'
import { useAuth } from '../store/AuthProvider'
import { supabase } from '../lib/supabase'
import { brand } from '../config/brand'

export default function TwoStep() {
  const { mfaStep, refreshMfa, signOut } = useAuth()
  const toast = useToast()
  const [factorId, setFactorId] = useState('')
  const [qr, setQr] = useState('')
  const [secret, setSecret] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!supabase || !mfaStep) return
    let off = false
    ;(async () => {
      const { data: f } = await supabase.auth.mfa.listFactors()
      if (mfaStep === 'verify') {
        const v = (f?.totp ?? []).find((x) => x.status === 'verified')
        if (!off && v) setFactorId(v.id)
        return
      }
      // First time: clear any half-finished setup, then start a new one (QR code + key)
      for (const x of (f?.all ?? []).filter((x) => x.status === 'unverified')) await supabase.auth.mfa.unenroll({ factorId: x.id })
      const { data, error: e } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: `${brand.appName} ${Date.now()}`, issuer: brand.appName })
      if (off) return
      if (e || !data) return setError(e?.message ?? 'Could not start the setup')
      setFactorId(data.id)
      setQr(data.totp.qr_code)
      setSecret(data.totp.secret)
    })().catch((e) => !off && setError(e instanceof Error ? e.message : 'Something went wrong'))
    return () => {
      off = true
    }
  }, [mfaStep])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!supabase || !factorId) return
    setBusy(true)
    setError('')
    const { error: err } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.trim() })
    if (err) {
      setBusy(false)
      setError(/invalid|expired/i.test(err.message) ? 'That code is wrong or expired. Enter the newest code from the app.' : err.message)
      return
    }
    if (mfaStep === 'enroll') toast('2-step sign-in is set up')
    await refreshMfa()
    setBusy(false)
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas px-5 py-12">
      <div className="w-full max-w-md rounded-2xl border border-line bg-white p-7 shadow-sm">
        <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-brand-50 text-brand-700">
          {mfaStep === 'enroll' ? <ShieldCheck className="size-6" /> : <KeyRound className="size-6" />}
        </div>
        <h1 className="text-[24px] font-semibold tracking-tight text-ink">{mfaStep === 'enroll' ? 'Set up 2-step sign-in' : 'Enter your code'}</h1>
        {mfaStep === 'enroll' ? (
          <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-[15px] text-ink/80">
            <li>Install <b>Google Authenticator</b> on your phone (Play Store / App Store).</li>
            <li>In the app, tap <b>+</b> → <b>Scan a QR code</b> and scan this code.</li>
            <li>Type the 6-digit code it shows.</li>
          </ol>
        ) : (
          <p className="mt-2 text-[15px] text-ink/80">Open Google Authenticator on your phone and type the 6-digit code for {brand.appName}.</p>
        )}

        {mfaStep === 'enroll' && (
          <div className="mt-5 flex flex-col items-center gap-3 rounded-xl border border-line bg-canvas p-4">
            {qr ? <img src={qr} alt="QR code for Google Authenticator" className="size-48 rounded-lg bg-white p-2" /> : <Loader2 className="my-16 size-8 animate-spin text-brand-700" />}
            {secret && (
              <p className="text-center text-sm text-ink/70">
                Can't scan? Enter this key in the app:
                <span className="mt-1 block break-all font-mono text-[15px] font-semibold text-ink">{secret}</span>
              </p>
            )}
          </div>
        )}

        <form onSubmit={submit} className="mt-5 space-y-3">
          <div>
            <Label htmlFor="code">6-digit code</Label>
            <Input
              id="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              className="text-center font-mono text-[22px] tracking-[0.4em]"
              autoFocus
            />
          </div>
          {error && <p className="text-sm font-medium text-red-700">{error}</p>}
          <Button type="submit" size="lg" className="w-full" disabled={code.length !== 6 || busy || !factorId}>
            {busy ? 'Checking…' : mfaStep === 'enroll' ? 'Finish setup' : 'Continue'}
          </Button>
        </form>

        <p className="mt-5 text-sm text-ink/65">Lost your phone? Ask your agency to reset your authenticator, then set it up again here.</p>
        <button type="button" onClick={() => void signOut()} className="mt-3 text-sm font-medium text-brand-800 hover:underline">
          Use a different account
        </button>
      </div>
    </div>
  )
}
