// src/components/ui/Gauge.tsx
// Half-circle metre with "1 of 11 done" under the curve (Business page). null = not known yet (—).
export function Gauge({ count, color }: { count: { done: number; total: number } | null; color: string }) {
  const v = count?.total ? Math.max(0, Math.min(100, (count.done / count.total) * 100)) : 0
  const r = 80
  const len = Math.PI * r
  return (
    <div className="relative mx-auto w-56 max-w-full">
      <svg viewBox="0 0 200 115" className="w-full">
        <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="#efeff3" strokeWidth="16" strokeLinecap="round" />
        {count && (
          <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke={color} strokeWidth="16" strokeLinecap="round" strokeDasharray={`${(v / 100) * len} ${len}`} />
        )}
      </svg>
      <p className="absolute inset-x-0 bottom-3.5 text-center text-[17px] 2xl:text-[19px] font-semibold" style={{ color }}>
        {!count ? '—' : count.total ? `${count.done} of ${count.total} done` : 'Not set up'}
      </p>
    </div>
  )
}
