// src/App.tsx
import { Suspense } from 'react'
import { BrowserRouter, HashRouter, Navigate, Route, Routes } from 'react-router'
import { AppStoreProvider, useStore } from './store/AppStore'
import { AuthProvider, useAuth } from './store/AuthProvider'
import { isLive } from './lib/supabase'
import { lazyPage } from './lib/lazyPage'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ToastProvider } from './components/ui/Toast'
import { AppLayout } from './components/layout/AppLayout'
import ReviewPage from './pages/ReviewPage'
import { SCREENS, type ScreenId } from './lib/screens'
import { LINK_HOST } from './lib/links'
import { PART_STEP } from './lib/ops'
const Dashboard = lazyPage(() => import('./pages/Dashboard'))
const Contacts = lazyPage(() => import('./pages/Contacts'))
const Messaging = lazyPage(() => import('./pages/Messaging'))
const Reviews = lazyPage(() => import('./pages/Reviews'))
const ReviewHub = lazyPage(() => import('./pages/ReviewHub'))
const ReviewDashboard = lazyPage(() => import('./pages/ReviewDashboard'))
const Integrations = lazyPage(() => import('./pages/Integrations'))
const Audit = lazyPage(() => import('./pages/Audit'))
const AutomationHealth = lazyPage(() => import('./pages/AutomationHealth'))
const Website = lazyPage(() => import('./pages/Website'))
const Calendar = lazyPage(() => import('./pages/Calendar'))
const AccountManager = lazyPage(() => import('./pages/AccountManager'))
const AuditPublic = lazyPage(() => import('./pages/AuditPublic'))
const LightAudit = lazyPage(() => import('./pages/LightAudit'))
const Photos = lazyPage(() => import('./pages/Photos'))
const Automation = lazyPage(() => import('./pages/Automation'))
const Posting = lazyPage(() => import('./pages/Posting'))
const ContentRules = lazyPage(() => import('./pages/ContentRules'))
const Logic = lazyPage(() => import('./pages/Logic'))
const Videos = lazyPage(() => import('./pages/Videos'))
const Reports = lazyPage(() => import('./pages/Reports'))
const Business = lazyPage(() => import('./pages/Business'))
const BusinessSteps = lazyPage(() => import('./pages/BusinessSteps'))
const ContentMap = lazyPage(() => import('./pages/ContentMap'))
const SetupSettings = lazyPage(() => import('./pages/SetupSettings'))
const Setup = lazyPage(() => import('./pages/Setup'))
const ApprovalPage = lazyPage(() => import('./pages/ApprovalPage'))
const Businesses = lazyPage(() => import('./pages/Businesses'))
const Users = lazyPage(() => import('./pages/Users'))
const SettingsLayout = lazyPage(() => import('./pages/SettingsLayout'))
const SettingsLink = lazyPage(() => import('./pages/SettingsLink'))
const SettingsAudit = lazyPage(() => import('./pages/SettingsAudit'))
const Competition = lazyPage(() => import('./pages/Competition'))
const UploadPage = lazyPage(() => import('./pages/UploadPage'))
const InvitePage = lazyPage(() => import('./pages/InvitePage'))
const SocialInvitePage = lazyPage(() => import('./pages/SocialInvitePage'))
const Master = lazyPage(() => import('./pages/Master'))
const MasterClient = lazyPage(() => import('./pages/MasterClient'))
const MasterSettings = lazyPage(() => import('./pages/MasterSettings'))
const MasterAi = lazyPage(() => import('./pages/MasterAi'))
const NotFound = lazyPage(() => import('./pages/NotFound'))
const Login = lazyPage(() => import('./pages/Login'))
const TwoStep = lazyPage(() => import('./pages/TwoStep'))
const Onboarding = lazyPage(() => import('./pages/Onboarding'))

// Preview builds use hash URLs so they work from any static host without rewrites.
const Router = import.meta.env.MODE === 'preview' ? HashRouter : BrowserRouter

function FullPageSpinner() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas">
      <span className="size-9 animate-spin rounded-full border-[3px] border-brand-100 border-t-brand-700" />
    </div>
  )
}

/** Pages still in testing: agency logins only. Clients are sent to the dashboard. */
/** Old /website?tab=… links keep their tab */
function WebsiteRedirect() {
  return <Navigate to={`/automation/website${window.location.search}`} replace />
}

/**
 * Screen permission for the signed-in login (Settings → Users). Hidden screens send the user to the first screen
 * they can open; view-only screens are shown with every control disabled.
 */
function Screen({ id, children }: { id: ScreenId; children: React.ReactNode }) {
  const { access, roleReady } = useAuth()
  if (!roleReady) return <FullPageSpinner />
  const a = access(id)
  if (a === 'hide') {
    const first = SCREENS.find((s) => s.page !== false && access(s.id) !== 'hide')
    const to = first ? `/${first.id}` : '/no-access'
    return to === `/${id}` ? null : <Navigate to={to} replace />
  }
  if (a === 'view')
    return (
      <>
        <fieldset disabled className="contents">
          {children}
        </fieldset>
      </>
    )
  return <>{children}</>
}

/** /settings → the first tab this login can open */
function SettingsHome() {
  const { isAgency, access, roleReady } = useAuth()
  if (!roleReady) return <FullPageSpinner />
  const to = isAgency ? '/settings/users' : access('integrations') !== 'hide' ? '/settings/integrations' : '/dashboard'
  return <Navigate to={to} replace />
}

function AgencyOnly({ children }: { children: React.ReactNode }) {
  const { isAgency, roleReady } = useAuth()
  if (!roleReady) return <FullPageSpinner />
  return isAgency ? <>{children}</> : <Navigate to="/dashboard" replace />
}

/** Master dashboard: only the login in ops_owner */
function OwnerOnly({ children }: { children: React.ReactNode }) {
  const { isOwner, roleReady } = useAuth()
  if (!roleReady) return <FullPageSpinner />
  return isOwner ? <>{children}</> : <Navigate to="/dashboard" replace />
}

/** The Profile optimization page is gone: old links (emails, tasks) open the step where its part is now */
function OldOptimize() {
  const { canWork, access, roleReady } = useAuth()
  if (!roleReady) return <FullPageSpinner />
  const part = window.location.hash
  if (canWork) return <Navigate to={PART_STEP[part] ?? '/business/steps/optimisation'} replace />
  return <Navigate to={part === '#replies' && access('reviews') !== 'hide' ? '/reviews' : '/business'} replace />
}

/** The steps on the Business page: the owner and employees ("All businesses" logins) */
function Workers({ children }: { children: React.ReactNode }) {
  const { canWork } = useAuth()
  return canWork ? <>{children}</> : <Navigate to="/business" replace />
}

/** Businesses list: agency, and client logins that can open more than one business */
function AgencyOrMulti({ children }: { children: React.ReactNode }) {
  const { isAgency, roleReady } = useAuth()
  const { businesses } = useStore()
  if (!roleReady) return <FullPageSpinner />
  return isAgency || businesses.length > 1 ? <>{children}</> : <Navigate to="/dashboard" replace />
}

/** Live mode: sign-in -> create first business -> dashboard. Demo mode goes straight in. */
function Gate() {
  const { ready, signedIn, recovering, mfaStep } = useAuth()
  const { businesses, loading } = useStore()

  if (!ready) return <FullPageSpinner />
  // Password sign-in: Google Authenticator code (set up the first time) before anything opens
  if (isLive && mfaStep) return <Suspense fallback={<FullPageSpinner />}><TwoStep /></Suspense>
  if (isLive && (!signedIn || recovering)) return <Suspense fallback={<FullPageSpinner />}><Login /></Suspense>
  if (isLive && businesses.length === 0) return loading ? <FullPageSpinner /> : <Suspense fallback={<FullPageSpinner />}><Onboarding /></Suspense>

  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<Navigate to="/dashboard" replace />} />
        <Route path="dashboard" element={<Screen id="dashboard"><Dashboard /></Screen>} />
        {/* Reviews hub: Reviews, Contacts, Messaging with their own menu (pages keep their addresses) */}
        <Route element={<ReviewHub />}>
          <Route path="review-dashboard" element={<Screen id="reviews"><ReviewDashboard /></Screen>} />
          <Route path="reviews" element={<Screen id="reviews"><Reviews /></Screen>} />
          <Route path="contacts" element={<Screen id="contacts"><Contacts /></Screen>} />
          <Route path="messaging" element={<Screen id="messaging"><Messaging /></Screen>} />
        </Route>
        <Route path="add-contacts" element={<Navigate to="/contacts?tab=add" replace />} />
        <Route path="request-scheduling" element={<Navigate to="/contacts?tab=schedule" replace />} />
        <Route path="integrations" element={<Navigate to="/settings/integrations" replace />} />
        <Route path="audit" element={<Screen id="audit"><Audit /></Screen>} />
        <Route path="health" element={<Screen id="health"><AutomationHealth /></Screen>} />
        <Route path="automation" element={<Screen id="automation"><Automation /></Screen>}>
          <Route index element={<Navigate to="images" replace />} />
          <Route path="images" element={<Photos />} />
          <Route path="image-seo" element={<Navigate to="/automation/images" replace />} />
          <Route path="posting" element={<Posting />} />
          <Route path="social" element={<Navigate to="/automation/posting" replace />} />
          {/* Old addresses: Rules and Logic are now tabs in Settings */}
          <Route path="rules" element={<Navigate to="/settings/rules" replace />} />
          <Route path="logic" element={<Navigate to="/settings/logic" replace />} />
          <Route path="videos" element={<Videos />} />
          <Route path="website" element={<Website />} />
          <Route path="account-manager" element={<AccountManager />} />
          <Route path="calendar" element={<Calendar />} />
          <Route path="check" element={<Navigate to="/health" replace />} />
        </Route>
        <Route path="photos" element={<Navigate to="/automation/images" replace />} />
        <Route path="videos" element={<Navigate to="/automation/videos" replace />} />
        <Route path="website" element={<WebsiteRedirect />} />
        <Route path="businesses" element={<AgencyOrMulti><Businesses /></AgencyOrMulti>} />
        <Route path="rules" element={<Navigate to="/settings/rules" replace />} />
        <Route path="logic" element={<Navigate to="/settings/logic" replace />} />
        <Route path="business" element={<Screen id="business"><Business /></Screen>} />
        <Route path="business/steps/:part/:step?" element={<Screen id="business"><Workers><BusinessSteps /></Workers></Screen>} />
        <Route path="business/optimize" element={<OldOptimize />} />
        <Route path="business/content-map" element={<Screen id="business"><ContentMap /></Screen>} />
        <Route path="business/setup" element={<Screen id="business"><SetupSettings /></Screen>} />
        <Route path="setup" element={<Screen id="business"><Setup /></Screen>} />
        <Route path="reports" element={<Screen id="reports"><Reports /></Screen>} />
        <Route path="competition" element={<Screen id="competition"><Competition /></Screen>} />
        {/* Settings: tabs Users, Integrations, Rules, Logic */}
        <Route path="settings" element={<SettingsLayout />}>
          <Route index element={<SettingsHome />} />
          <Route path="users" element={<AgencyOnly><Users /></AgencyOnly>} />
          <Route path="business" element={<AgencyOnly><Users view="business" /></AgencyOnly>} />
          <Route path="link" element={<AgencyOnly><SettingsLink /></AgencyOnly>} />
          <Route path="audit" element={<AgencyOnly><SettingsAudit /></AgencyOnly>} />
          <Route path="integrations" element={<Screen id="integrations"><Integrations /></Screen>} />
          <Route path="rules" element={<AgencyOnly><ContentRules /></AgencyOnly>} />
          <Route path="logic" element={<AgencyOnly><Logic /></AgencyOnly>} />
        </Route>
        <Route path="master" element={<OwnerOnly><Master /></OwnerOnly>} />
        <Route path="master/ai" element={<OwnerOnly><MasterAi /></OwnerOnly>} />
        <Route path="master/settings" element={<OwnerOnly><MasterSettings /></OwnerOnly>} />
        <Route path="master/:id" element={<OwnerOnly><MasterClient /></OwnerOnly>} />
        <Route path="no-access" element={<div className="p-10 text-center text-muted">You don't have access to any screens yet.</div>} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}

export default function App() {
  // Public review page: no login, no app shell
  if (window.location.pathname.replace(/\/+$/, '').endsWith('/review')) {
    return <ReviewPage />
  }
  // Review link with the business name on the review domain: give-review.com/<name> or /<name>/<contact code>
  if (window.location.hostname === LINK_HOST && /^\/[a-z0-9_-]{1,60}(\/[a-z0-9]{4})?\/?$/i.test(window.location.pathname) && !/^\/(r|review|upload|connect|invite|audit-report|light-audit|approve|login|assets)(\/|$)/i.test(window.location.pathname)) {
    return <ReviewPage />
  }
  // Public light audit (no login, outside the app): /light-audit, and a saved report /light-audit/<token>
  const light = window.location.pathname.match(/^\/light-audit(?:\/([a-f0-9]{24}))?\/?$/)
  if (light) {
    return (
      <Suspense fallback={<FullPageSpinner />}>
        <LightAudit token={light[1]} />
      </Suspense>
    )
  }
  // The client's onboarding approval page: /approve/<token>
  const approve = window.location.pathname.match(/^\/approve\/([a-f0-9]{48})\/?$/)
  if (approve) {
    return (
      <Suspense fallback={<FullPageSpinner />}>
        <ApprovalPage token={approve[1]} />
      </Suspense>
    )
  }
  // Public audit report: /audit-report/<token>
  const audit = window.location.pathname.match(/\/audit-report\/([a-f0-9]{24})\/?$/)
  if (audit) {
    return (
      <Suspense fallback={<FullPageSpinner />}>
        <AuditPublic token={audit[1]} />
      </Suspense>
    )
  }
  // Public photo upload link: /upload/<review link name>, or /upload/<public_key> (older links)
  const upload = window.location.pathname.match(/\/upload\/([a-z0-9_-]{1,60})\/?$/i)
  if (upload) {
    return (
      <Suspense fallback={<FullPageSpinner />}>
        <UploadPage publicKey={upload[1].toLowerCase()} />
      </Suspense>
    )
  }
  // Public Google invite link: /invite/<id>
  const invite = window.location.pathname.match(/\/invite\/([0-9a-f-]{36})\/?$/i)
  if (invite) {
    return (
      <Suspense fallback={<FullPageSpinner />}>
        <InvitePage id={invite[1]} />
      </Suspense>
    )
  }
  // Public social invite link: /connect/<id> (Facebook & Instagram or LinkedIn)
  const socialInvite = window.location.pathname.match(/\/connect\/([0-9a-f-]{36})\/?$/i)
  if (socialInvite) {
    return (
      <Suspense fallback={<FullPageSpinner />}>
        <SocialInvitePage id={socialInvite[1]} />
      </Suspense>
    )
  }
  return (
    <ToastProvider>
      <AuthProvider>
        <AppStoreProvider>
          <Router>
            <ErrorBoundary>
              <Gate />
            </ErrorBoundary>
          </Router>
        </AppStoreProvider>
      </AuthProvider>
    </ToastProvider>
  )
}
