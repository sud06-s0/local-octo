// src/pages/Integrations.tsx
// What each client connects themselves: their Google Business Profile. (Facebook, Instagram and LinkedIn are
// connected in Automate Posting → Social media.) WhatsApp, SMS and email go out through Local Octo's own accounts.

import { PageHeader } from '../components/ui/primitives'
import { GoogleConnectCard } from '../components/GoogleConnectCard'

export default function Integrations() {
  return (
    <div className="w-full">
      <PageHeader title="Integrations" subtitle="Connect Google Business Profile for reviews and posts" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <GoogleConnectCard />
      </div>
    </div>
  )
}
