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
const Dashboard = lazyPage(() => import('./pages/Dashboard'))
const Contacts = lazyPage(() => import('./pages/Contacts'))
const Messaging = lazyPage(() => import('./pages/Messaging'))
const Reviews = lazyPage(() => import('./pages/Reviews'))
const Integrations = lazyPage(() => import('./pages/Integrations'))
const Audit = lazyPage(() => import('./pages/Audit'))
const Website = lazyPage(() => import('./pages/Website'))
const AuditPublic = lazyPage(() => import('./pages/AuditPublic'))
const Photos = lazyPage(() => import('./pages/Photos'))
const Automation = lazyPage(() => import('./pages/Automation'))
const Posting = lazyPage(() => import('./pages/Posting'))
const ImageSeo = lazyPage(() => import('./pages/ImageSeo'))
const Videos = lazyPage(() => import('./pages/Videos'))
const Reports = lazyPage(() => import('./pages/Reports'))
const Business = lazyPage(() => import('./pages/Business'))
const Competition = lazyPage(() => import('./pages/Competition'))
const UploadPage = lazyPage(() => import('./pages/UploadPage'))
const InvitePage = lazyPage(() => import('./pages/InvitePage'))
const NotFound = lazyPage(() => import('./pages/NotFound'))
const Login = lazyPage(() => import('./pages/Login'))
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

function AgencyOnly({ children }: { children: React.ReactNode }) {
  const { isAgency, roleReady } = useAuth()
  if (!roleReady) return <FullPageSpinner />
  return isAgency ? <>{children}</> : <Navigate to="/dashboard" replace />
}

/** Live mode: sign-in -> create first business -> dashboard. Demo mode goes straight in. */
function Gate() {
  const { ready, signedIn, recovering } = useAuth()
  const { businesses, loading } = useStore()

  if (!ready) return <FullPageSpinner />
  if (isLive && (!signedIn || recovering)) return <Suspense fallback={<FullPageSpinner />}><Login /></Suspense>
  if (isLive && businesses.length === 0) return loading ? <FullPageSpinner /> : <Suspense fallback={<FullPageSpinner />}><Onboarding /></Suspense>

  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<Navigate to="/dashboard" replace />} />
        <Route path="dashboard" element={<Dashboard />} />
        <Route path="contacts" element={<Contacts />} />
        <Route path="add-contacts" element={<Navigate to="/contacts?tab=add" replace />} />
        <Route path="messaging" element={<Messaging />} />
        <Route path="request-scheduling" element={<Navigate to="/contacts?tab=schedule" replace />} />
        <Route path="reviews" element={<Reviews />} />
        <Route path="integrations" element={<Integrations />} />
        <Route path="audit" element={<AgencyOnly><Audit /></AgencyOnly>} />
        <Route path="automation" element={<AgencyOnly><Automation /></AgencyOnly>}>
          <Route index element={<Navigate to="images" replace />} />
          <Route path="images" element={<Photos />} />
          <Route path="image-seo" element={<ImageSeo />} />
          <Route path="posting" element={<Posting />} />
          <Route path="videos" element={<Videos />} />
          <Route path="website" element={<Website />} />
        </Route>
        <Route path="photos" element={<Navigate to="/automation/images" replace />} />
        <Route path="videos" element={<Navigate to="/automation/videos" replace />} />
        <Route path="website" element={<WebsiteRedirect />} />
        <Route path="business" element={<AgencyOnly><Business /></AgencyOnly>} />
        <Route path="reports" element={<AgencyOnly><Reports /></AgencyOnly>} />
        <Route path="competition" element={<AgencyOnly><Competition /></AgencyOnly>} />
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
  // Public audit report: /audit-report/<token>
  const audit = window.location.pathname.match(/\/audit-report\/([a-f0-9]{24})\/?$/)
  if (audit) {
    return (
      <Suspense fallback={<FullPageSpinner />}>
        <AuditPublic token={audit[1]} />
      </Suspense>
    )
  }
  // Public photo upload link: /upload/<public_key>
  const upload = window.location.pathname.match(/\/upload\/([a-f0-9]{24})\/?$/)
  if (upload) {
    return (
      <Suspense fallback={<FullPageSpinner />}>
        <UploadPage publicKey={upload[1]} />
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
