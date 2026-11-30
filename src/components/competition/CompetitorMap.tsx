// src/components/competition/CompetitorMap.tsx
// Where competitors are: numbered pins (by average keyword rank) and this business, on a Google map
// (Map Tiles API, same tile session as the audit maps) or OpenStreetMap if no Google key is set.

import { useEffect, useRef, useState } from 'react'
import { cn } from '../../lib/utils'
import { MapCredit, tileSrc, useTileSession, world } from '../audit/RankMap'

// Fixed height, width follows the card (measured), so the map never gets too tall on wide screens
const HEIGHT = { phone: 240, desktop: 300 }

export interface MapPin {
  lat: number
  lng: number
  label: string
  name: string
  you?: boolean
}

export function CompetitorMap({ pins }: { pins: MapPin[] }) {
  const gSession = useTileSession()
  const [hover, setHover] = useState<number | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const [W, setW] = useState(1000)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const H = W < 640 ? HEIGHT.phone : HEIGHT.desktop
  if (!pins.length) return null

  // Fit every pin with a margin
  const lats = pins.map((p) => p.lat)
  const lngs = pins.map((p) => p.lng)
  const cLat = (Math.min(...lats) + Math.max(...lats)) / 2
  const cLng = (Math.min(...lngs) + Math.max(...lngs)) / 2
  const a = world(Math.max(...lats), Math.min(...lngs), 0)
  const b = world(Math.min(...lats), Math.max(...lngs), 0)
  const spanX = Math.max(b.x - a.x, 1e-6)
  const spanY = Math.max(b.y - a.y, 1e-6)
  const fit = Math.min((W * 0.8) / spanX, (H * 0.72) / spanY)
  const z = Math.max(5, Math.min(16, Math.floor(Math.log2(fit))))
  const c = world(cLat, cLng, z)
  const left = c.x - W / 2
  const top = c.y - H / 2
  const tiles: { x: number; y: number }[] = []
  for (let tx = Math.floor(left / 256); tx <= Math.floor((left + W) / 256); tx++)
    for (let ty = Math.floor(top / 256); ty <= Math.floor((top + H) / 256); ty++) tiles.push({ x: tx, y: ty })
  const px = (v: number) => `${(v / W) * 100}%`
  const py = (v: number) => `${(v / H) * 100}%`

  return (
    <div ref={box} className="relative w-full overflow-hidden rounded-xl border border-line bg-[#eef0f3]" style={{ height: H }}>
      {gSession !== undefined &&
        tiles.map((t) => (
          <img
            key={`${t.x}-${t.y}`}
            src={tileSrc(gSession, z, t.x, t.y)}
            alt=""
            loading="lazy"
            className="absolute max-w-none"
            style={{ left: px(t.x * 256 - left), top: py(t.y * 256 - top), width: px(256.5), height: py(256.5) }}
          />
        ))}
      {pins.map((p, i) => {
        const w = world(p.lat, p.lng, z)
        const showName = p.you || hover === i
        return (
          <div
            key={i}
            className={cn('pointer-events-none absolute -translate-x-1/2 -translate-y-full', p.you || hover === i ? 'z-20' : 'z-10')}
            style={{ left: px(w.x - left), top: py(w.y - top) }}
          >
            <div className="flex flex-col items-center">
              {showName && <span className="pointer-events-none mb-1 max-w-[180px] truncate rounded-md bg-white px-2 py-0.5 text-xs font-medium text-ink shadow">{p.name}</span>}
              <span
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                className={cn(
                  'pointer-events-auto flex size-7 cursor-default items-center justify-center rounded-full text-xs font-bold text-white shadow-md ring-2 ring-white',
                  p.you ? 'bg-brand-700' : 'bg-red-700',
                )}
                title={p.name}
              >
                {p.label}
              </span>
              <span className={cn('-mt-1 size-2 rotate-45', p.you ? 'bg-brand-700' : 'bg-red-700')} />
            </div>
          </div>
        )
      })}
      <MapCredit gSession={gSession} />
    </div>
  )
}
