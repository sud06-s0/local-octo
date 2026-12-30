// src/lib/readContacts.ts
// Photo or CSV → contacts, read by AI (contacts-read function, Groq). A photo is one part (a long screenshot several), a
// CSV 40 rows per part; parts are read one after the other so the names can be shown as they come in.
import type { ReadContact } from '../../supabase/functions/_shared/contactsRead'
import { askAi } from './ai'
import { parseCsv } from './utils'

export type { ReadContact }
export interface Part {
  label: string
  body: { image: string } | { header: string[]; rows: string[][] }
  /** For a photo with too many people for one answer: the same photo in halves */
  halves?: () => Part[]
}
export const MAX_PHOTOS = 10
export const MAX_ROWS = 1000
const PER_PART = 40
const SIDE = 1600 // px: small print stays readable, and the file well under Groq's 4 MB

export const digits = (s: string) => s.replace(/\D/g, '')
/** Enough digits to be a WhatsApp number (10, or with country code up to 15) */
export const phoneOk = (s: string) => digits(s).length >= 10 && digits(s).length <= 15
/** The same number with and without 0 or country code */
export const phoneKey = (s: string) => digits(s).slice(-10)

function cut(src: CanvasImageSource, w: number, y: number, h: number): string {
  const scale = Math.min(1, SIDE / Math.min(w, h), 2400 / Math.max(w, h))
  const c = document.createElement('canvas')
  c.width = Math.round(w * scale)
  c.height = Math.round(h * scale)
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.drawImage(src, 0, y, w, h, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', 0.85)
}
/** Pieces of a photo, top to bottom, that overlap a little so nobody is cut in two */
function pieces(src: CanvasImageSource, w: number, y: number, h: number, n: number, label: string, depth: number): Part[] {
  const step = h / n
  const over = n > 1 ? Math.min(step * 0.12, 160) : 0
  return [...Array(n).keys()].map((i) => {
    const top = Math.max(y, y + i * step - over)
    const height = Math.min(y + h, y + (i + 1) * step + over) - top
    return { label, body: { image: cut(src, w, top, height) }, halves: depth < 2 ? () => pieces(src, w, top, height, 2, label, depth + 1) : undefined }
  })
}
async function photoParts(file: File, label: string): Promise<Part[]> {
  const bmp = await createImageBitmap(file).catch(() => null)
  if (!bmp) throw new Error(`${file.name}: this photo can't be opened. Use a JPG or PNG.`)
  return pieces(bmp, bmp.width, 0, bmp.height, Math.max(1, Math.ceil(bmp.height / bmp.width / 2.4)), label, 0)
}
async function csvParts(file: File): Promise<{ parts: Part[]; left: number }> {
  const text = await file.text()
  // Saved from Excel in some countries: ; or tabs instead of commas
  const first = text.split(/\r?\n/, 1)[0] ?? ''
  const count = (c: string) => first.split(c).length
  const by = ['\t', ';'].find((c) => count(c) > count(','))
  const table = by ? text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split(by).map((x) => x.replace(/^"|"$/g, ''))) : parseCsv(text)
  const clean = table.map((r) => r.map((x) => x.replace(/^\uFEFF/, ''))).filter((r) => r.some((x) => x.trim()))
  // The first row is the column names, unless it has a phone number in it
  const named = clean.length > 0 && !clean[0].some((x) => phoneOk(x))
  const header = named ? clean[0] : []
  const all = named ? clean.slice(1) : clean
  if (!all.length) throw new Error(`${file.name}: the file has no rows`)
  const rows = all.slice(0, MAX_ROWS)
  const parts: Part[] = []
  for (let i = 0; i < rows.length; i += PER_PART) parts.push({ label: `${file.name}, rows ${i + 1}–${Math.min(i + PER_PART, rows.length)}`, body: { header, rows: rows.slice(i, i + PER_PART) } })
  return { parts, left: all.length - rows.length }
}
const isCsv = (f: File) => /\.csv$/i.test(f.name) || f.type === 'text/csv'

/** The chosen files as parts. notes: files that can't be read, or that have more than fits. */
export async function partsOf(files: File[]): Promise<{ parts: Part[]; notes: string[] }> {
  const parts: Part[] = []
  const notes: string[] = []
  const photos = files.filter((f) => !isCsv(f) && f.type.startsWith('image/'))
  for (const f of files) if (!isCsv(f) && !f.type.startsWith('image/')) notes.push(/\.xlsx?$/i.test(f.name) ? `${f.name}: save the Excel file as CSV first` : `${f.name}: only photos and CSV files`)
  if (photos.length > MAX_PHOTOS) notes.push(`Only the first ${MAX_PHOTOS} photos are read. Add the others after these.`)
  for (const [i, f] of photos.slice(0, MAX_PHOTOS).entries())
    try {
      parts.push(...(await photoParts(f, photos.length > 1 ? `photo ${i + 1} of ${Math.min(photos.length, MAX_PHOTOS)}` : 'the photo')))
    } catch (e) {
      notes.push(e instanceof Error ? e.message : `${f.name}: could not be opened`)
    }
  for (const f of files.filter(isCsv))
    try {
      const { parts: p, left } = await csvParts(f)
      parts.push(...p)
      if (left) notes.push(`${f.name}: only the first ${MAX_ROWS} rows are read, ${left} are left out. Put them in another file.`)
    } catch (e) {
      notes.push(e instanceof Error ? e.message : `${f.name}: could not be opened`)
    }
  return { parts, notes }
}

/** One part. A photo with too many people is read again in halves. */
export async function readPart(businessId: string, part: Part, onWait: (left: number) => void): Promise<ReadContact[]> {
  const r = await askAi<{ contacts?: ReadContact[]; tooLong?: boolean }>('contacts-read', { businessId, ...part.body }, onWait)
  if (!r.tooLong) return r.contacts ?? []
  const halves = part.halves?.()
  if (!halves) throw new Error('Too many people in one photo. Take it in smaller parts.')
  const out: ReadContact[] = []
  for (const h of halves) out.push(...(await readPart(businessId, h, onWait)))
  return out
}
