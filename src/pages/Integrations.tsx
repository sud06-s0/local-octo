// src/pages/Integrations.tsx
// What each client connects themselves: their Google Business Profile, and the social accounts posts go to
// (Facebook & Instagram, LinkedIn). WhatsApp, SMS and email go out through Local Octo's own accounts.

import { PageHeader } from '../components/ui/primitives'
import { GoogleConnectCard } from '../components/GoogleConnectCard'
import { SocialConnectCards } from '../components/SocialConnect'

export default function Integrations() {
  return (
    <div className="w-full">
      <PageHeader title="Integrations" subtitle="Connect Google Business Profile for reviews and posts, and your social accounts to post there too" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <GoogleConnectCard />
        <SocialConnectCards />
      </div>
    </div>
  )
}
