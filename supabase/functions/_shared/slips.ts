// supabase/functions/_shared/slips.ts
// Small typing slips for review drafts on the review page, so drafts read like a person typed them on a phone:
// between `min` and `max` (Rules → Review & reply styles, default 1–3) of: a missed comma, a missing apostrophe
// (I'm → Im), two letters swapped, a doubled letter, a lower-case sentence start, a missing final full stop.
// Never inside the business name or the words the customer ticked (they matter for search), never in words under
// 5 letters, at most one slip per word. Pure TypeScript (no Deno), so it can be tested on its own.

type Rand = () => number

const pick = <T,>(xs: T[], r: Rand) => xs[Math.floor(r() * xs.length)]

export function addSlips(text: string, opts: { min: number; max: number; protect?: string[] }, r: Rand = Math.random): string {
  const max = Math.max(0, Math.floor(opts.max))
  const min = Math.min(max, Math.max(0, Math.floor(opts.min)))
  if (!max || !text.trim()) return text
  let want = min + Math.floor(r() * (max - min + 1))
  if (!want) return text

  // Words that must stay exact
  const guarded = new Set(
    (opts.protect ?? [])
      .join(' ')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean),
  )
  // Tokens: words and everything between them
  const parts = text.split(/(\b[A-Za-z']+\b)/)
  const used = new Set<number>()
  const isWord = (i: number) => i % 2 === 1
  const word = (i: number) => parts[i]
  const free = (i: number) => isWord(i) && !used.has(i) && !guarded.has(word(i).toLowerCase().replace(/'/g, ''))

  type Slip = () => boolean
  const slips: Slip[] = [
    // Missed comma
    () => {
      const at = parts.map((p, i) => (!isWord(i) && /,\s/.test(p) ? i : -1)).filter((i) => i >= 0 && !used.has(i))
      if (!at.length) return false
      const i = pick(at, r)
      parts[i] = parts[i].replace(/,(\s)/, '$1')
      used.add(i)
      return true
    },
    // Missing apostrophe
    () => {
      const at = parts.map((_, i) => (free(i) && /^[A-Za-z]+'[a-z]{1,2}$/.test(word(i)) ? i : -1)).filter((i) => i >= 0)
      if (!at.length) return false
      const i = pick(at, r)
      parts[i] = parts[i].replace("'", '')
      used.add(i)
      return true
    },
    // Two letters swapped inside a word
    () => {
      const at = parts.map((_, i) => (free(i) && /^[a-z]{5,}$/.test(word(i)) ? i : -1)).filter((i) => i >= 0)
      if (!at.length) return false
      const i = pick(at, r)
      const w = parts[i]
      const k = 1 + Math.floor(r() * (w.length - 3)) // never the first or last letter
      if (w[k] === w[k + 1]) return false
      parts[i] = w.slice(0, k) + w[k + 1] + w[k] + w.slice(k + 2)
      used.add(i)
      return true
    },
    // Doubled letter
    () => {
      const at = parts.map((_, i) => (free(i) && /^[a-z]{5,}$/.test(word(i)) ? i : -1)).filter((i) => i >= 0)
      if (!at.length) return false
      const i = pick(at, r)
      const w = parts[i]
      const k = 1 + Math.floor(r() * (w.length - 2))
      parts[i] = w.slice(0, k) + w[k] + w.slice(k)
      used.add(i)
      return true
    },
    // Lower-case start of a sentence (not the first one)
    () => {
      const at = parts
        .map((_, i) => (free(i) && i > 1 && /[.!?]\s+$/.test(parts[i - 1]) && /^[A-Z][a-z]+$/.test(word(i)) && word(i) !== 'I' ? i : -1))
        .filter((i) => i >= 0)
      if (!at.length) return false
      const i = pick(at, r)
      parts[i] = parts[i][0].toLowerCase() + parts[i].slice(1)
      used.add(i)
      return true
    },
    // No full stop at the end
    () => {
      const last = parts.length - 1
      if (used.has(last) || !/\.\s*$/.test(parts[last])) return false
      parts[last] = parts[last].replace(/\.(\s*)$/, '$1')
      used.add(last)
      return true
    },
  ]

  // Try different kinds of slip until enough are made (each kind at most once, so they don't pile up)
  const order = [...slips].sort(() => r() - 0.5)
  for (const s of order) {
    if (!want) break
    if (s()) want--
  }
  return parts.join('')
}
