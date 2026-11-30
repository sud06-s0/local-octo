// src/components/layout/AppLayout.tsx
import { Suspense, useEffect, useState } from 'react'
import { Outlet, useLocation } from 'react-router'
import { Mail, X } from 'lucide-react'
import { Sidebar } from './Sidebar'
import { TopBar } from './TopBar'
import { ErrorBoundary } from '../ErrorBoundary'
import { GoogleConnectFlow } from '../GoogleConnectFlow'
import { Modal } from '../ui/Modal'
import { brand } from '../../config/brand'

export function AppLayout() {
  const [drawer, setDrawer] = useState(false)
  const [help, setHelp] = useState(false)
  const { pathname } = useLocation()

  useEffect(() => {
    setDrawer(false)
    window.scrollTo(0, 0)
  }, [pathname])

  return (
    <div className="min-h-screen bg-canvas print:bg-white">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[256px] border-r border-line bg-white lg:block print:hidden">
        <Sidebar onHelp={() => setHelp(true)} />
      </aside>

      {/* Mobile drawer */}
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 left-0 w-[86%] max-w-[300px] bg-white shadow-xl">
            <button onClick={() => setDrawer(false)} className="absolute right-3 top-6 z-10 rounded-lg p-1.5 hover:bg-black/5" aria-label="Close menu">
              <X className="size-5" />
            </button>
            <Sidebar onNavigate={() => setDrawer(false)} onHelp={() => (setDrawer(false), setHelp(true))} />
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
              <Outlet />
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
