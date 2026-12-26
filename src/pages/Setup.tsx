// src/pages/Setup.tsx
// /setup: the 9-screen onboarding for a new business. Businesses onboarded before it keep the earlier setup steps
// (SetupWizard) with everything they have. If the onboarding function or its SQL isn't deployed yet, the earlier steps
// open too, so onboarding never stops.
import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import SetupWizard from './SetupWizard'
import { OnboardingFlow } from '../components/onboarding/OnboardingFlow'
import { Button } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { useAuth } from '../store/AuthProvider'
import { db, invokeFn } from '../lib/supabase'
import type { View } from '../components/onboarding/ui'

export default function Setup() {
  const { activeBusinessId: bid } = useStore()
  const { canOnboard } = useAuth()
  const [r, setR] = useState<{ bid: string; view: View | null; error?: string } | null>(null)
  const [again, setAgain] = useState(0)
  useEffect(() => {
    if (!bid || !canOnboard) return
    let off = false
    invokeFn<View | { old: true }>('onboarding', { action: 'get', businessId: bid })
      .then((x) => !off && setR({ bid, view: 'old' in x ? null : x }))
      .catch(async (e) => {
        const m = e instanceof Error ? e.message : ''
        let old = /Run the SQL|non-2xx/i.test(m)
        if (/Failed to send/i.test(m)) {
          // Not deployed yet, or only the internet dropped: a client already in the new onboarding never falls back
          const { data } = await db().from('businesses').select('profile_settings').eq('id', bid).maybeSingle()
          old = !!data && !(data.profile_settings as { setupScreen?: number } | null)?.setupScreen
        }
        if (!off) setR({ bid, view: null, error: old ? undefined : m || 'Could not open onboarding' })
      })
    return () => {
      off = true
    }
  }, [bid, canOnboard, again])

  if (!canOnboard) return <SetupWizard />
  if (!r || r.bid !== bid)
    return (
      <p className="flex h-64 items-center justify-center gap-3 text-[16px] text-ink/80">
        <Loader2 className="size-6 animate-spin text-brand-700" /> Opening onboarding…
      </p>
    )
  if (r.error)
    return (
      <div className="mx-auto max-w-lg py-16 text-center">
        <p className="text-[17px] text-ink">{r.error}</p>
        <Button className="mt-4" onClick={() => (setR(null), setAgain((n) => n + 1))}>
          Try again
        </Button>
      </div>
    )
  return r.view ? <OnboardingFlow key={bid} bid={bid} first={r.view} /> : <SetupWizard />
}
