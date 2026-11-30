// src/lib/brandImage.ts
// Branded post image made in the browser: the photo (cropped to 4:3) with a white label at the bottom-left
// holding the logo and a call to action ("Call Us Today!"). Returns a JPEG blob.

function load(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`Could not load ${src}`))
    img.src = src
  })
}

export async function brandImage(photoUrl: string, text: string, logoUrl?: string): Promise<Blob> {
  const photo = await load(photoUrl)
  const logo = logoUrl ? await load(logoUrl).catch(() => null) : null
  const W = Math.min(1600, Math.max(800, photo.naturalWidth))
  const H = Math.round((W * 3) / 4)
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const g = c.getContext('2d')!

  // Photo, cover-cropped to 4:3
  const scale = Math.max(W / photo.naturalWidth, H / photo.naturalHeight)
  const pw = photo.naturalWidth * scale
  const ph = photo.naturalHeight * scale
  g.drawImage(photo, (W - pw) / 2, (H - ph) / 2, pw, ph)

  // Label
  const lh = Math.round(H * 0.13)
  const pad = Math.round(lh * 0.32)
  const fontSize = Math.round(lh * 0.46)
  g.font = `700 ${fontSize}px Inter, "Segoe UI", Arial, sans-serif`
  const tw = g.measureText(text).width
  const logoSize = logo ? Math.round(lh * 0.78) : 0
  const gap = logo ? Math.round(lh * 0.35) : 0
  const lw = Math.min(W * 0.9, pad + logoSize + gap + tw + pad * 1.4)
  const x = Math.round(W * 0.045)
  const y = H - lh - Math.round(H * 0.06)
  g.save()
  g.shadowColor = 'rgba(0,0,0,0.25)'
  g.shadowBlur = Math.round(lh * 0.25)
  g.shadowOffsetY = Math.round(lh * 0.06)
  g.fillStyle = '#ffffff'
  g.beginPath()
  g.roundRect(x, y, lw, lh, Math.round(lh * 0.18))
  g.fill()
  g.restore()
  if (logo) {
    const ls = Math.min(logoSize / logo.naturalWidth, logoSize / logo.naturalHeight)
    const w = logo.naturalWidth * ls
    const h = logo.naturalHeight * ls
    g.drawImage(logo, x + pad + (logoSize - w) / 2, y + (lh - h) / 2, w, h)
  }
  g.fillStyle = '#111111'
  g.textBaseline = 'middle'
  g.fillText(text, x + pad + logoSize + gap, y + lh / 2 + fontSize * 0.04, lw - pad * 2 - logoSize - gap)

  return await new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the image'))), 'image/jpeg', 0.9))
}
