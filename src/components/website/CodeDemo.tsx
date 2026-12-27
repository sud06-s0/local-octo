// src/components/website/CodeDemo.tsx
// Live demo of a page or widget code: the real widget.js inside a plain example website, at desktop or phone width.
// Pages get their content from the app straight away; widgets load theirs from widget-data like on a real website.
import { useEffect, useMemo, useRef, useState } from 'react'
import { functionsBase } from '../../lib/supabase'
import type { PagePart } from '../../lib/site/render'

const SITE = typeof window !== 'undefined' ? window.location.origin : ''
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
const HEIGHT = 640

export function CodeDemo({ name, widget, publicKey, part, phone }: { name: string; widget: string; publicKey: string; part?: PagePart; phone: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    if (!box.current) return
    const o = new ResizeObserver(([e]) => setW(e.contentRect.width))
    o.observe(box.current)
    return () => o.disconnect()
  }, [])
  const doc = useMemo(() => {
    const bar = (inner: string, css: string) => `<div style="background:#f1f2f4;color:#4a4f57;font:500 15px system-ui,sans-serif;padding:16px 24px;display:flex;gap:24px;align-items:center;${css}">${inner}</div>`
    const embed = part
      ? `<div id="demo"></div><script src="${SITE}/widget.js"></script><script>LocalOctoWidget.render(document.getElementById('demo'),'page',{part:${JSON.stringify(part).replace(/</g, '\\u003c')}},{demo:true})</script>`
      : `<div style="max-width:1180px;margin:0 auto;padding:40px 16px"><div data-localocto="${widget}" data-key="${publicKey}" data-demo></div></div><script src="${SITE}/widget.js" data-api="${functionsBase}/widget-data"></script>`
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#fff">${bar(`<b>${esc(name)}</b><span style="margin-left:auto">Their website’s own menu</span>`, 'border-bottom:1px solid #dcdfe4')}${embed}${bar('Their website’s own footer', 'border-top:1px solid #dcdfe4;justify-content:center')}</body></html>`
  }, [name, widget, publicKey, part])
  const width = phone ? 390 : 1280
  const scale = w ? Math.min(1, w / width) : 0
  return (
    <div ref={box} className="overflow-hidden rounded-xl border border-line bg-canvas" style={{ height: HEIGHT }}>
      {scale > 0 && (
        <iframe
          key={phone ? 'p' : 'd'}
          title={`Demo: ${name}`}
          srcDoc={doc}
          style={{ width, height: HEIGHT / scale, transform: `scale(${scale})`, transformOrigin: '0 0', border: 0, marginLeft: phone ? Math.max(0, (w - width * scale) / 2) : 0, background: '#fff' }}
        />
      )}
    </div>
  )
}
