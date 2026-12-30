// supabase/functions/_shared/contactsRead.ts
// What the AI read from a photo or CSV (contacts-read), checked: a number that isn't in the CSV row word for word is
// dropped, and a row the AI left out still comes with its number. Pure functions.
export interface ReadContact {
  name: string
  gender: 'male' | 'female' | ''
  /** The gender was assumed from the name */
  guessed: boolean
  phone: string
}
const digits = (s: string) => s.replace(/\D/g, '')
const nameOf = (v: unknown) => {
  const n = String(v ?? '')
    .replace(/^\s*(mr|mrs|ms|miss|dr|shri|smt|sri|prof)\b\.?\s*/i, '')
    .replace(/[^\p{L}\p{M}'’ -]/gu, '')
    .trim()
    .split(/\s+/)[0]
    .slice(0, 40)
  if (/^(unknown|na|none|null|nil|name)$/i.test(n)) return ''
  return n && (n === n.toLowerCase() || n === n.toUpperCase()) ? n.charAt(0).toUpperCase() + n.slice(1).toLowerCase() : n
}
const genderOf = (v: unknown): ReadContact['gender'] => (/^m/i.test(String(v ?? '')) ? 'male' : /^f/i.test(String(v ?? '')) ? 'female' : '')
const phoneOf = (v: unknown) => String(v ?? '').replace(/[^\d+ ]/g, '').trim().slice(0, 20)
const one = (name: unknown, gender: unknown, guessed: unknown, phone: unknown): ReadContact => {
  const n = nameOf(name)
  // Assumed from a name that isn't there: not known
  const g = n || Number(guessed) === 0 ? genderOf(gender) : ''
  return { name: n, gender: g, guessed: !!g && Number(guessed) !== 0, phone: phoneOf(phone) }
}

export function cleanPhoto(people: unknown[]): ReadContact[] {
  return people.filter(Array.isArray).map((p) => one(p[0], p[1], p[2], p[3])).filter((c) => c.name || digits(c.phone).length >= 5)
}

/** A phone number in a cell: 10 to 15 digits. Excel's 9.84E+09 has lost its last digits. */
const inCell = (cell: string) => (/\d[.,]?\d*e\+?\d/i.test(cell) ? '' : digits(cell))
const PHONE = /(?:\+?\d[\s-]?){10,15}/

export function cleanCsv(people: unknown[], rows: string[][]): ReadContact[] {
  const byRow = new Map<number, ReadContact>()
  for (const p of people) {
    if (!Array.isArray(p)) continue
    const row = Number(p[0])
    if (!rows[row - 1] || byRow.has(row)) continue
    const c = one(p[1], p[2], p[3], p[4])
    const cells = rows[row - 1]
    if (digits(c.phone) && !cells.some((x) => inCell(x).includes(digits(c.phone)))) c.phone = ''
    // In English letters, but not in the row: made up
    const text = cells.join(' ').toLowerCase()
    if (c.name && !/[^\x00-\x7f]/.test(text) && !text.includes(c.name.toLowerCase())) Object.assign(c, { name: '' }, c.guessed ? { gender: '', guessed: false } : {})
    byRow.set(row, c)
  }
  return rows.flatMap((cells, i) => {
    const c = byRow.get(i + 1) ?? { name: '', gender: '' as const, guessed: false, phone: '' }
    if (digits(c.phone).length < 10) {
      const cell = cells.find((x) => inCell(x).length >= 10 && PHONE.test(x))
      if (cell) c.phone = cell.match(PHONE)![0].trim()
    }
    return c.name || c.phone ? [c] : []
  })
}
