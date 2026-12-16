// src/pages/SettingsLink.tsx
// Settings → Link: the review link for the business picked at the top (give-review.com/<name>), with Copy. The name is
// set once here and then fixed for good (SQL 20261216000001).
import { ReviewLinkCard } from '../components/ReviewSlugField'

export default function SettingsLink() {
  return (
    <div className="space-y-4">
      <p className="text-muted">The review link for the business picked at the top. It's also the QR code and the photo upload link.</p>
      <ReviewLinkCard className="p-6" />
    </div>
  )
}
