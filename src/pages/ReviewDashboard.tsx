// src/pages/ReviewDashboard.tsx
// Reviews → Dashboard: last 30 days performance, review requests this month and Review History (no business name or
// address on top — the business picker already shows which business it is).
import { BusinessOverview } from '../components/BusinessOverview'

export default function ReviewDashboard() {
  return (
    <div className="w-full">
      <h1 className="mb-5 text-[26px] font-semibold tracking-tight">Dashboard</h1>
      <BusinessOverview header={false} />
    </div>
  )
}
