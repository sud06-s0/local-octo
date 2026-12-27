// src/components/layout/AppLayout.tsx
import { Suspense, useEffect, useState } from 'react'
import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router'
import { Mail, Sparkles, X } from 'lucide-react'
import { Sidebar } from './Sidebar'
import { TopBar } from './TopBar'
import { ErrorBoundary } from '../ErrorBoundary'
import { GoogleConnectFlow } from '../GoogleConnectFlow'
import { Modal } from '../ui/Modal'
import { brand } from '../../config/brand'
import { useStore } from '../../store/AppStore'
import { useAuth } from '../../store/AuthProvider'
import { db, isLive } from '../../lib/supabase'

// While a business's onboarding isn't finished (profile_settings.setupPending), only Dashboard and /setup open.
const OPEN_WHILE_SETUP = ['/dashboard', '/setup']
/** Pages that stay open too: the Master dashboard, and Onboarding on the Business page (the same onboarding) */
const staysOpen = (p: string) => p.startsWith('/master') || p.startsWith('/business/steps/onboarding')

export function AppLayout() {
  const [drawer, setDrawer] = useState(false)
  const [help, setHelp] = useState(false)
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const { activeBusinessId } = useStore()
  const [pending, setPending] = useState<{ id: string; on: boolean } | null>(null)

  // Browser tab title for the page that's open
  useEffect(() => {
    const titles: [string, string][] = [
      ['/automation/images', 'Upload Images'],
      ['/automation/posting', 'Automate Posting'],
      ['/settings/rules', 'Rules'],
      ['/settings/logic', 'Logic'],
      ['/automation/videos', 'Automate Videos'],
      ['/automation/website', 'Website & AI SEO'],
      ['/automation/account-manager', 'Account Manager'],
      ['/automation/calendar', 'Calendar'],
      ['/automation', 'Automation'],
      ['/business/optimize', 'Profile Optimization'],
      ['/business/content-map', 'Content Map'],
      ['/business/steps', 'Business steps'],
      ['/business', 'Business'],
      ['/businesses', 'Businesses'],
      ['/add-contacts', 'Add Contacts'],
      ['/contacts', 'Contacts'],
      ['/messaging', 'Messaging'],
      ['/reviews', 'Reviews'],
      ['/review-dashboard', 'Reviews · Dashboard'],
      ['/reports', 'Reports'],
      ['/competition', 'Competition'],
      ['/audit', 'Audit'],
      ['/settings/integrations', 'Integrations'],
      ['/settings', 'Settings'],
      ['/master', 'Master dashboard'],
      ['/setup', 'Setup'],
    ]
    const hit = titles.find(([p]) => pathname === p || pathname.startsWith(`${p}/`))
    document.title = `${brand.appName} | ${hit ? hit[1] : 'Dashboard'}`
  }, [pathname])

  // Onboarding: the agency, and client logins with "All businesses"
  const { canOnboard } = useAuth()
  // Is onboarding pending for the business that's open?
  useEffect(() => {
    if (!isLive || !activeBusinessId) return setPending(null)
    let off = false
    db()
      .from('businesses')
      .select('profile_settings')
      .eq('id', activeBusinessId)
      .maybeSingle()
      .then(({ data }) => {
        if (off) return
        const on = (data?.profile_settings as { setupPending?: boolean } | null)?.setupPending === true
        setPending({ id: activeBusinessId, on })
        if (on && canOnboard && !staysOpen(window.location.pathname)) navigate('/setup') // choosing a new business goes straight into its onboarding
        // Switched (from a business being onboarded) to one that's already onboarded: leave the Setup screen
        else if (!on && window.location.pathname.startsWith('/setup')) navigate('/dashboard')
      })
    return () => {
      off = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBusinessId])

  useEffect(() => {
    const done = () => setPending((p) => (p ? { ...p, on: false } : p))
    window.addEventListener('lo:setup-done', done)
    return () => window.removeEventListener('lo:setup-done', done)
  }, [])

  // Onboarding is done by the agency and "All businesses" logins; other client logins are never locked out of their screens
  const locked = canOnboard && !!pending?.on && pending.id === activeBusinessId

  useEffect(() => {
    setDrawer(false)
    window.scrollTo(0, 0)
  }, [pathname])

  return (
    <div className="min-h-screen bg-canvas print:bg-white">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[256px] border-r border-line bg-white lg:block print:hidden">
        <Sidebar locked={locked} onHelp={() => setHelp(true)} />
      </aside>

      {/* Mobile drawer */}
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 left-0 w-[86%] max-w-[300px] bg-white shadow-xl">
            <button onClick={() => setDrawer(false)} className="absolute right-3 top-6 z-10 rounded-lg p-1.5 hover:bg-black/5" aria-label="Close menu">
              <X className="size-5" />
            </button>
            <Sidebar locked={locked} onNavigate={() => setDrawer(false)} onHelp={() => (setDrawer(false), setHelp(true))} />
          </aside>
        </div>
      )}

      <GoogleConnectFlow />
      <main className="lg:pl-[256px] print:pl-0">
        <TopBar onMenu={() => setDrawer(true)} />
        <div className="mx-auto w-full max-w-[1680px] px-4 py-6 sm:px-6 lg:px-6 lg:py-8">
          <ErrorBoundary resetKey={pathname}>
            <Suspense
              fallback={
                <div className="flex h-64 items-center justify-center">
                  <span className="size-8 animate-spin rounded-full border-[3px] border-brand-100 border-t-brand-700" />
                </div>
              }
            >
              {locked && !OPEN_WHILE_SETUP.includes(pathname) && !staysOpen(pathname) ? (
                <Navigate to="/setup" replace />
              ) : (
                <>
                  {locked && pathname === '/dashboard' && (
                    <Link to="/setup" className="mb-6 flex items-center gap-3 rounded-xl border border-brand-200 bg-brand-50 p-4 text-brand-800 hover:bg-brand-100">
                      <Sparkles className="size-5 shrink-0" />
                      <span className="text-sm">
                        <span className="font-semibold">Finish onboarding to unlock everything.</span> The rest of the menu opens once the setup steps are done.
                      </span>
                    </Link>
                  )}
                  <Outlet />
                </>
              )}
            </Suspense>
          </ErrorBoundary>
        </div>
      </main>

      <Modal open={help} onClose={() => setHelp(false)} title="Need help?">
        <div className="space-y-3">
          <p className="text-[15px] text-muted">Our team usually replies within a few hours on business days.</p>
          <a href={`mailto:${brand.supportEmail}`} className="flex items-center gap-3 rounded-xl border border-line p-4 hover:bg-canvas">
            <Mail className="size-5 text-brand-800" />
            <span>
              <span className="block font-medium">Email support</span>
              <span className="text-sm text-muted">{brand.supportEmail}</span>
            </span>
          </a>
        </div>
      </Modal>

    </div>
  )
}
