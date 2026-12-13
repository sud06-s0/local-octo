// src/components/AuditArt.tsx
// The picture at the top of each failing-check card on Profile optimization (/business/optimize).
// Drawn here (SVG / JSX), one per check key: rating badges, a keyword gauge, post / video / photo / website illustrations.
import { AlertTriangle, Camera, Code2, FileText, Image as ImageIcon, MessageSquareReply, Newspaper, Play, Sparkles, Star, ToggleRight } from 'lucide-react'

const AMBER = '#fbbf24'

function RatingBadge({ value, sub }: { value: string; sub: string }) {
  const n = parseFloat(value)
  return (
    <div className="rounded-lg bg-white/10 px-4 py-2 text-center">
      <div className="flex items-center gap-1.5">
        <span className="flex">
          {[0, 1, 2, 3, 4].map((i) => {
            const fill = Math.max(0, Math.min(1, (Number.isFinite(n) ? n : 0) - i))
            return (
              <span key={i} className="relative size-5">
                <Star className="absolute inset-0 size-5 text-white/30" fill="currentColor" strokeWidth={0} />
                <span className="absolute inset-0 overflow-hidden" style={{ width: `${fill * 100}%` }}>
                  <Star className="size-5" style={{ color: AMBER }} fill="currentColor" strokeWidth={0} />
                </span>
              </span>
            )
          })}
        </span>
        <span className="text-base font-medium text-white">{value}</span>
      </div>
      {sub && <p className="mt-0.5 text-sm text-white/60">({sub})</p>}
    </div>
  )
}

/** Semicircle gauge 0–100 with a needle at the value. */
function Gauge({ pct }: { pct: number }) {
  const v = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0))
  const cx = 70
  const cy = 62
  const r = 46
  const at = (p: number, rad = r) => {
    const a = Math.PI * (1 - p / 100)
    return [cx + rad * Math.cos(a), cy - rad * Math.sin(a)]
  }
  // Three green segments with small gaps
  const seg = (from: number, to: number) => {
    const [x1, y1] = at(from)
    const [x2, y2] = at(to)
    return `M ${x1} ${y1} A ${r} ${r} 0 0 1 ${x2} ${y2}`
  }
  const [nx, ny] = at(v, r - 8)
  return (
    <svg viewBox="0 0 140 82" className="h-28 w-auto">
      {[
        [1, 32],
        [34, 66],
        [68, 99],
      ].map(([a, b]) => (
        <path key={a} d={seg(a, b)} fill="none" stroke="#10b981" strokeWidth="14" strokeLinecap="round" />
      ))}
      <line x1={cx} y1={cy} x2={nx} y2={ny} stroke="#b45309" strokeWidth="4" strokeLinecap="round" />
      <line x1={cx} y1={cy} x2={cx + (cx - nx) * 0.35} y2={cy + (cy - ny) * 0.35} stroke="#b45309" strokeWidth="4" strokeLinecap="round" />
      <circle cx={cx} cy={cy} r="9" fill="#1d2133" stroke={AMBER} strokeWidth="3" />
      <circle cx={cx} cy={cy} r="3" fill={AMBER} />
      <text x={cx - r - 4} y={cy + 16} fill="#fff" fontSize="9" textAnchor="middle">
        0
      </text>
      <text x={cx + r + 4} y={cy + 16} fill="#fff" fontSize="9" textAnchor="middle">
        100
      </text>
    </svg>
  )
}

function Tile({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <span className={`flex size-14 items-center justify-center rounded-2xl ${className}`}>{children}</span>
}

export function AuditArt({ k, value, sub }: { k: string; value: string; sub: string }) {
  switch (k) {
    case 'rating':
    case 'recent':
      return value ? <RatingBadge value={value} sub={sub} /> : <AlertTriangle className="size-9 text-amber-300" />
    case 'keywords':
      return <Gauge pct={parseFloat(value)} />
    case 'replies':
      return (
        <div className="flex items-center gap-4">
          <Tile className="bg-white/10">
            <MessageSquareReply className="size-7 text-white" />
          </Tile>
          <div className="text-left">
            <p className="text-3xl font-semibold" style={{ color: AMBER }}>
              {value}
            </p>
            <p className="text-xs text-white/60">{sub}</p>
          </div>
        </div>
      )
    case 'posts':
      return (
        <div className="flex items-center gap-4">
          <Tile className="bg-[#4285f4]">
            <Newspaper className="size-7 text-white" />
          </Tile>
          <Sparkles className="size-5 text-white/70" />
          <div className="w-24 space-y-1.5 rounded-lg bg-white/10 p-2">
            <span className="block h-8 rounded bg-white/20" />
            <span className="block h-1.5 w-4/5 rounded bg-white/40" />
            <span className="block h-1.5 w-3/5 rounded bg-white/25" />
          </div>
        </div>
      )
    case 'videos':
      return (
        <div className="flex items-center gap-5">
          <Tile className="rounded-full bg-[#ef1c25]">
            <Play className="ml-0.5 size-7 text-white" fill="currentColor" />
          </Tile>
          <span className="flex size-9 items-center justify-center rounded-full bg-white/15">
            <Sparkles className="size-5 text-white" />
          </span>
          <span className="flex size-[4.5rem] items-center justify-center rounded-full bg-white/15">
            <Play className="ml-1 size-9 text-white" fill="currentColor" />
          </span>
        </div>
      )
    case 'photos':
      return (
        <div className="flex items-end gap-3">
          <Tile className="-rotate-6 bg-white/10">
            <ImageIcon className="size-7 text-white/80" />
          </Tile>
          <Tile className="bg-emerald-500">
            <Camera className="size-7 text-white" />
          </Tile>
          <Tile className="rotate-6 bg-white/10">
            <ImageIcon className="size-7 text-white/80" />
          </Tile>
        </div>
      )
    case 'website':
      return (
        <div className="w-44 overflow-hidden rounded-lg bg-white">
          <div className="flex gap-1 bg-[#e8e8ef] px-2 py-1.5">
            {['#f87171', '#fbbf24', '#34d399'].map((c) => (
              <span key={c} className="size-2 rounded-full" style={{ background: c }} />
            ))}
          </div>
          <div className="flex items-center gap-2 p-2.5">
            <Code2 className="size-6 text-brand-700" />
            <div className="flex-1 space-y-1.5">
              <span className="block h-1.5 rounded bg-[#d9d9e3]" />
              <span className="block h-1.5 w-3/4 rounded bg-[#d9d9e3]" />
              <span className="block h-1.5 w-1/2 rounded bg-amber-300" />
            </div>
          </div>
        </div>
      )
    case 'description':
      return (
        <div className="flex items-center gap-4">
          <Tile className="bg-white/10">
            <FileText className="size-7 text-white" />
          </Tile>
          <div className="w-28 space-y-1.5">
            <span className="block h-1.5 rounded bg-white/50" />
            <span className="block h-1.5 rounded bg-white/30" />
            <span className="block h-1.5 w-2/3 rounded bg-amber-300" />
          </div>
        </div>
      )
    case 'attributes':
      return (
        <div className="flex items-center gap-4">
          <Tile className="bg-white/10">
            <ToggleRight className="size-8 text-emerald-400" />
          </Tile>
          <div className="text-left">
            <p className="text-3xl font-semibold" style={{ color: AMBER }}>
              {value}
            </p>
            <p className="text-xs text-white/60">{sub}</p>
          </div>
        </div>
      )
    default:
      return value ? (
        <div className="text-center">
          <p className="text-3xl font-semibold" style={{ color: AMBER }}>
            {value}
          </p>
          {sub && <p className="mt-1 text-xs text-white/70">{sub}</p>}
        </div>
      ) : (
        <AlertTriangle className="size-9 text-amber-300" />
      )
  }
}
