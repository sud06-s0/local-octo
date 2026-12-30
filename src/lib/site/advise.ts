// src/lib/site/advise.ts
// Which Content Map services should NOT get a page of their own, and why. No AI: rules only, so nothing is written (and
// paid) for a page that would say the same as another one. Stricter than services.ts, which joins pages that are online:
// this is only advice, and "Create anyway" makes the page all the same.
import { SERVICE_KINDS, serviceWords } from '../../../supabase/functions/_shared/onboardingRules'
import { serviceLinks, type MapPage } from './services'
import type { SiteContent } from './types'

export interface Advice {
  reason: string
  /** Address of the page that covers it (null: a page still to be written) */
  uses: string | null
  /** The website's own service page covers it */
  card: boolean
  /** Name of that service on the website */
  title?: string
}
export interface AdviseRow {
  id: string
  service: string
  areas?: string[]
}

const SCHOOL = ['playgroup', 'preschool', 'kindergarten']
const AGE_WORDS = new Set('year years yrs old olds age ages aged kid kids child children baby babies month months little young small'.split(' '))
const LABEL: Record<string, string> = { playgroup: 'playgroup / toddler', preschool: 'nursery / preschool', kindergarten: 'kindergarten (LKG, UKG)' }

/** What a service is really about: its words without the business's name, places, ages and general words. */
function topicOf(name: string, brand: Set<string>, places: Set<string>): { key: string; age: string; about: string } {
  const all = serviceWords(name).filter((w) => SERVICE_KINDS.has(w) || (!brand.has(w) && !places.has(w)))
  // Every nursery is for children; yoga for children is another service than yoga
  const forKids = all.some((w) => SCHOOL.includes(w) || w === 'daycare')
  let words = forKids ? all.filter((w) => !AGE_WORDS.has(w)) : all
  if (!words.length) words = all
  let age = ''
  const stages = words.filter((w) => SCHOOL.includes(w))
  // "Preschool" is also the general word for the whole school: "UKG Preschool Program" is about UKG
  if (stages.length > 1) words = words.filter((w) => w !== 'preschool')
  else if (stages[0] === 'preschool') {
    const n = Number(name.match(/(\d+(?:\.\d+)?)\s*(?:\+|-|–|to\s*\d|years?|yrs?)/i)?.[1])
    if (n >= 1 && n <= 6) {
      const stage = n < 3 ? 'playgroup' : n < 4 ? 'preschool' : 'kindergarten'
      age = String(n)
      words = words.map((w) => (w === 'preschool' ? stage : w))
    }
  }
  words = [...new Set(words)].sort()
  return { key: words.join(' '), age, about: words.length === 1 ? LABEL[words[0]] ?? '' : '' }
}
/** A way of working, not something a customer books: "Play-Based Learning Program" */
const METHOD = /\b(play|activity|project|inquiry|experience|child)[\s-]*(based|led|centred|centered)\b/i

/** Rows that need no page of their own. pages: the ones there are (rowId = whose), as they will be after the sync. */
export function advise(c: SiteContent, itemSlugs: string[], rows: AdviseRow[], pages: (MapPage & { rowId: string })[]): Map<string, Advice> {
  const out = new Map<string, Advice>()
  const brand = new Set(serviceWords(c.brand?.name ?? ''))
  const places = new Set([c.brand?.city ?? '', ...(c.areas?.places ?? []), ...rows.flatMap((r) => r.areas ?? [])].flatMap((p) => serviceWords(p)))
  const topic = (s: string) => topicOf(s, brand, places)
  const { links, all } = serviceLinks(c, pages, itemSlugs)
  const online = all.flatMap((l) => [...new Set([l.title, l.map?.service ?? ''])].filter(Boolean).map((name) => ({ l, key: topic(name).key })))
  const chosen = new Map<string, string>() // topic → the row that gets the page
  for (const r of rows) {
    if (pages.some((p) => p.rowId === r.id)) continue
    const t = topic(r.service)
    const age = t.age && t.about ? ` Age ${t.age} is the ${t.about} group.` : ''
    const there = t.key ? online.find((x) => x.key === t.key)?.l : undefined
    if (there) {
      out.set(r.id, { reason: `Already on the website: “${there.title}” is the page for this.${age} A second page would say the same and compete with it on Google.`, uses: links.includes(there) ? there.href : null, card: !there.map, title: there.title })
      continue
    }
    const first = t.key ? chosen.get(t.key) : undefined
    if (first) {
      out.set(r.id, { reason: `Same service as “${first}”.${age} One page covers both; two alike would compete with each other on Google.`, uses: null, card: false })
      continue
    }
    if (METHOD.test(r.service)) {
      out.set(r.id, { reason: 'This is a way of teaching or working, not a service of its own. It fits better as a part of the other service pages.', uses: null, card: false })
      continue
    }
    if (t.key) chosen.set(t.key, r.service)
  }
  return out
}
