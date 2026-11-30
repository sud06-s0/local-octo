// src/components/layout/Wordmark.tsx
// App wordmark for the sidebar: "Local" + logo (as the O) + "cto". Falls back to logo + app name.

import { brand } from '../../config/brand'

export function Wordmark({ className = '' }: { className?: string }) {
  const [before, after] = brand.wordmark
  if (!before && !after)
    return (
      <span className={`flex items-center gap-2 ${className}`}>
        <img src={brand.logoUrl} alt="" className="size-10 object-contain" />
        <span className="text-2xl font-bold tracking-tight text-ink">{brand.appName}</span>
      </span>
    )
  return (
    <span className={`flex items-center text-[38px] font-bold leading-none tracking-[-0.03em] text-[#1d1d27] ${className}`} aria-label={brand.appName}>
      <span>{before}</span>
      <img src={brand.logoUrl} alt="" className="mx-[1px] h-[1.05em] w-auto translate-y-[0.06em] object-contain" />
      <span>{after}</span>
    </span>
  )
}
