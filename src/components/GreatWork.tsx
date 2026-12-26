// src/components/GreatWork.tsx
// Green "Great work – … already optimized!" banner (or a full title) for a finished step on Profile optimization, with an optional
// outlined "Edit …" button that opens the step's editor. The picture on the right is drawn here (laptop, stars, check).
// children: details in a white box under the title (onboarding approval).
import type { ReactNode } from 'react'

export function GreatWork({ text, title, edit, onEdit, children }: { text?: string; title?: string; edit?: string; onEdit?: () => void; children?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 overflow-hidden rounded-lg bg-[#00c97a] px-6 py-6 sm:px-12">
      <div className={children ? 'min-w-0 flex-1' : undefined}>
        <p className="text-xl font-semibold text-white sm:text-2xl">{title ?? `Great work - ${text}`}</p>
        {children && <div className="mt-4 rounded-lg bg-white px-4 py-3 text-[16px] text-ink">{children}</div>}
        {edit && onEdit && (
          <button type="button" onClick={onEdit} className="mt-4 rounded-md border-2 border-white px-4 py-2 text-base font-medium text-white hover:bg-white/10">
            {edit}
          </button>
        )}
      </div>
      <svg viewBox="0 0 190 120" className="hidden h-28 w-auto shrink-0 sm:block" aria-hidden="true">
        {/* sparkles */}
        <path d="M128 10 l3 7 7 3 -7 3 -3 7 -3 -7 -7 -3 7 -3z" fill="#2563eb" />
        <path d="M146 24 l2 4 4 2 -4 2 -2 4 -2 -4 -4 -2 4 -2z" fill="#60a5fa" />
        {/* stars */}
        {[0, 1, 2, 3, 4].map((i) => (
          <path
            key={i}
            transform={`translate(${10 + i * 15} 52) scale(.55)`}
            d="M12 1.5l3.1 6.6 7.2.9-5.3 5 1.4 7.1L12 17.6 5.6 21.1 7 14l-5.3-5 7.2-.9z"
            fill="#fbbf24"
            stroke="#111827"
            strokeWidth="1.4"
          />
        ))}
        {/* laptop */}
        <path d="M70 70 h70 l-10 42 h-70z" fill="#111827" />
        <path d="M52 112 h96 v4 h-96z" fill="#111827" />
        <path d="M96 86 l4 5 -4 5 -4 -5z" fill="#fff" />
        {/* check badge */}
        <circle cx="160" cy="62" r="20" fill="#1d4ed8" />
        <path d="M150 62 l7 7 13 -14" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  )
}
