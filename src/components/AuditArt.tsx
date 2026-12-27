// src/components/AuditArt.tsx
// The picture at the top of each failing-check card in Optimisation → Profile audit (Business steps).
// Drawn here (SVG / JSX), one per check key: rating badges, a keyword gauge, post / video / photo / website illustrations.
import { AlertTriangle, CalendarDays, Camera, Clock, FileText, Image as ImageIcon, Newspaper, Play, Sparkles, Star, ToggleRight } from 'lucide-react'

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

/** Big number with a caption, next to an icon tile. */
function Count({ icon, value, sub, tile = 'bg-white/10' }: { icon: React.ReactNode; value: string; sub: string; tile?: string }) {
  return (
    <div className="flex items-center gap-4">
      <span className={`flex size-14 items-center justify-center rounded-2xl ${tile}`}>{icon}</span>
      <div className="text-left">
        <p className="text-3xl font-semibold" style={{ color: AMBER }}>
          {value || '0'}
        </p>
        <p className="text-xs text-white/70">{sub}</p>
      </div>
    </div>
  )
}

// Social profile tiles (simple letter marks, not the brands' logos)
const SOCIAL_TILES: Record<string, { mark: string; bg: string }> = {
  Facebook: { mark: 'f', bg: '#1877f2' },
  Instagram: { mark: 'IG', bg: 'linear-gradient(135deg,#f58529,#dd2a7b,#8134af)' },
  YouTube: { mark: '▶', bg: '#ff0000' },
  LinkedIn: { mark: 'in', bg: '#0a66c2' },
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
        <div className="w-60 rounded-lg bg-white p-2.5 text-left shadow">
          <div className="flex items-center gap-2">
            <span className="flex size-6 items-center justify-center rounded-full bg-violet-500 text-[10px] font-semibold text-white">R</span>
            <span className="flex">
              {[0, 1, 2, 3, 4].map((i) => (
                <Star key={i} className="size-3" style={{ color: AMBER }} fill="currentColor" strokeWidth={0} />
              ))}
            </span>
          </div>
          <span className="mt-1.5 block h-1.5 w-11/12 rounded bg-[#d9d9e3]" />
          <span className="mt-1 block h-1.5 w-2/3 rounded bg-[#d9d9e3]" />
          <div className="mt-2 flex items-center justify-between rounded-md border border-dashed border-rose-400 px-2 py-1">
            <span className="text-[10px] font-medium text-rose-500">No reply yet</span>
            <span className="rounded bg-[#1a73e8] px-1.5 py-0.5 text-[9px] font-semibold text-white">Reply</span>
          </div>
        </div>
      )
    case 'posts':
      return (
        <div className="flex items-center gap-4">
          <div className="w-40 overflow-hidden rounded-lg bg-white shadow">
            <div className="flex h-14 items-center justify-center bg-gradient-to-br from-sky-200 to-indigo-200">
              <ImageIcon className="size-6 text-indigo-500" />
            </div>
            <div className="space-y-1 p-2">
              <span className="block h-1.5 w-4/5 rounded bg-[#c9c9d6]" />
              <span className="block h-1.5 w-3/5 rounded bg-[#dcdce6]" />
              <span className="mt-1.5 inline-block rounded bg-[#1a73e8] px-2 py-0.5 text-[9px] font-semibold text-white">Learn more</span>
            </div>
          </div>
          <span className="flex size-10 items-center justify-center rounded-full bg-white/15">
            <Newspaper className="size-5 text-white" />
          </span>
        </div>
      )
    case 'videos':
      return (
        <div className="flex items-center gap-5">
          <span className="flex h-12 w-[4.25rem] items-center justify-center rounded-2xl bg-[#ff0000]">
            <Play className="ml-0.5 size-6 text-white" fill="currentColor" />
          </span>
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
        <div className="relative">
          <div className="grid w-44 grid-cols-3 gap-1 rounded-lg bg-white p-1.5 shadow">
            {['from-amber-200 to-orange-300', 'from-sky-200 to-blue-300', 'from-emerald-200 to-green-300', 'from-rose-200 to-pink-300', 'from-violet-200 to-purple-300', 'from-slate-200 to-slate-300'].map((g) => (
              <span key={g} className={`flex h-10 items-center justify-center rounded bg-gradient-to-br ${g}`}>
                <ImageIcon className="size-4 text-white/90" />
              </span>
            ))}
          </div>
          <span className="absolute -right-4 -bottom-3 flex size-10 items-center justify-center rounded-full border-4 border-[#1d2133] bg-emerald-500">
            <Camera className="size-4 text-white" />
          </span>
        </div>
      )
    case 'website':
      return (
        <div className="w-56 overflow-hidden rounded-lg bg-white shadow">
          <div className="flex items-center gap-1 bg-[#e8e8ef] px-2 py-1.5">
            {['#f87171', '#fbbf24', '#34d399'].map((c) => (
              <span key={c} className="size-2 rounded-full" style={{ background: c }} />
            ))}
            <span className="ml-2 h-2 flex-1 rounded bg-white" />
          </div>
          <div className="grid grid-cols-2 gap-1.5 p-2">
            <span className="flex h-12 flex-col items-center justify-center rounded border border-dashed border-rose-400 text-[10px] font-semibold text-ink/70">
              FAQs
              <span className="text-[9px] font-medium text-rose-500">missing</span>
            </span>
            <span className="flex h-12 flex-col items-center justify-center rounded border border-dashed border-rose-400 text-[10px] font-semibold text-ink/70">
              <span className="flex">
                {[0, 1, 2, 3, 4].map((i) => (
                  <Star key={i} className="size-2.5" style={{ color: AMBER }} fill="currentColor" strokeWidth={0} />
                ))}
              </span>
              Reviews
              <span className="text-[9px] font-medium text-rose-500">missing</span>
            </span>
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
    case 'review':
      return <Count icon={<CalendarDays className="size-7 text-white" />} value={value} sub={sub || 'days since the last review'} />
    case 'frequency':
      return <Count icon={<Star className="size-7" style={{ color: AMBER }} fill="currentColor" strokeWidth={0} />} value={`${value || 0}/5`} sub={sub || 'reviews in 30 days'} />
    case 'images':
      return <Count icon={<ImageIcon className="size-7 text-white" />} tile="bg-emerald-500" value={`${value || 0}/20`} sub={sub || 'images on Google'} />
    case 'gbpVideos':
      return <Count icon={<Play className="ml-0.5 size-7 text-white" fill="currentColor" />} tile="bg-[#ff0000]" value={`${value || 0}/3`} sub={sub || 'videos on Google'} />
    case 'waiting':
      return <Count icon={<Clock className="size-7 text-white" />} value="2+" sub="days waiting for approval" />
    case 'socials': {
      const missing = value.split(',').map((x) => x.trim())
      return (
        <div className="flex items-center gap-3">
          {Object.entries(SOCIAL_TILES).map(([name, t]) => {
            const off = missing.includes(name)
            return (
              <span key={name} className="flex flex-col items-center gap-1.5">
                <span className={`flex size-12 items-center justify-center rounded-xl text-base font-bold text-white ${off ? 'opacity-35 grayscale' : ''}`} style={{ background: t.bg }}>
                  {t.mark}
                </span>
                <span className={`text-[10px] font-medium ${off ? 'text-rose-300' : 'text-emerald-300'}`}>{off ? 'Not linked' : 'Linked'}</span>
              </span>
            )
          })}
        </div>
      )
    }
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
