// src/components/ui/Gauge.tsx
// Half-circle metre with the percentage in it (Business page). null = not known yet (—).
export function Gauge({ value, color }: { value: number | null; color: string }) {
  const v = Math.max(0, Math.min(100, value ?? 0))
  const r = 80
  const len = Math.PI * r
  return (
    <div className="relative mx-auto w-56 max-w-full">
      <svg viewBox="0 0 200 115" className="w-full">
        <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="#efeff3" strokeWidth="16" strokeLinecap="round" />
        {value != null && (
          <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke={color} strokeWidth="16" strokeLinecap="round" strokeDasharray={`${(v / 100) * len} ${len}`} />
        )}
      </svg>
      <p className="absolute inset-x-0 bottom-3 text-center text-3xl font-semibold" style={{ color }}>
        {value == null ? '—' : `${Math.round(v * 10) / 10}%`}
      </p>
    </div>
  )
}
