// src/components/ui/OptionCards.tsx
// Segmented choice cards: the chosen one is solid purple, the others solid grey, so the active choice stands out.

import { cn } from '../../lib/utils'

export function OptionCards<K extends string>({
  value,
  onChange,
  options,
  className,
}: {
  value: K
  onChange: (k: K) => void
  options: readonly (readonly [K, string, string?])[]
  className?: string
}) {
  return (
    <div className={cn('grid gap-2', options.length === 2 ? 'sm:grid-cols-2' : options.length === 4 ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3', className)} role="tablist">
      {options.map(([k, title, sub]) => {
        const on = value === k
        return (
          <button
            key={k}
            role="tab"
            aria-selected={on}
            onClick={() => onChange(k)}
            className={cn(
              'flex flex-col items-start justify-start gap-0.5 rounded-lg px-4 py-3.5 text-left transition',
              on ? 'bg-brand-700 text-white shadow-[0_2px_8px_rgba(155,48,217,0.35)]' : 'bg-[#dedee6] text-[#4a4a5c] hover:bg-[#d2d2dc]',
            )}
          >
            <span className="block font-medium">{title}</span>
            {sub && <span className={cn('block text-sm', on ? 'text-white/85' : 'text-[#5f5f72]')}>{sub}</span>}
          </button>
        )
      })}
    </div>
  )
}
