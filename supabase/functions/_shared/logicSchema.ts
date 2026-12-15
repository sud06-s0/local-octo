// supabase/functions/_shared/logicSchema.ts
// Editable Rules & Logic: every number / switch / extra AI instruction the automations use, with its default.
// Plain TypeScript (no Deno or browser imports) so both the edge functions and the app use this one file:
//   functions: _shared/logic.ts loads it · app: src/lib/logic.ts imports it for the editor and the Calendar.
// Stored as logic_settings (id 'global', agency-wide) + businesses.logic (per-business override); only changed
// keys are stored, everything else falls back to DEFAULT_LOGIC. Agency only.

/** The 10 writing styles for review drafts (review page) and review replies. Tone, length and structure only —
 *  never an invented person, background or experience. Each can be switched off or reworded in Rules. */
export const STYLES = [
  { id: 'short', name: 'Short & simple', text: '1 or 2 short sentences. Plain, everyday words.' },
  { id: 'warm', name: 'Warm & friendly', text: 'Friendly and warm, 2 or 3 sentences, like talking to a friend.' },
  { id: 'detailed', name: 'Detailed', text: '3 or 4 sentences that go through each thing mentioned, one by one.' },
  { id: 'direct', name: 'Straight to the point', text: 'What was good, in 2 sentences. No fluff, no filler words.' },
  { id: 'enthusiastic', name: 'Enthusiastic', text: 'Upbeat and excited, 2 or 3 sentences, at most one exclamation mark.' },
  { id: 'formal', name: 'Calm & formal', text: 'Calm and polite, slightly formal, 2 or 3 sentences.' },
  { id: 'grateful', name: 'Grateful', text: 'Mostly about thanks and appreciation, 2 or 3 sentences.' },
  { id: 'practical', name: 'Practical', text: 'Matter-of-fact: what worked well and why that mattered, 2 or 3 sentences.' },
  { id: 'relaxed', name: 'Relaxed everyday', text: 'Casual and relaxed, short sentences, simple Indian English.' },
  { id: 'leadin', name: 'Leads with the best part', text: 'Opens with the thing liked most, then one line about the whole experience. 2 or 3 sentences.' },
] as const
const styleDefaults = Object.fromEntries(STYLES.flatMap((x) => [[x.id, 'on'], [`${x.id}Text`, x.text]])) as Record<string, string>

export const DEFAULT_LOGIC = {
  posts: { perWeek: 3, hour: 11, minWords: 90, maxWords: 160, aheadWeeks: 2, reviewEvery: 4, instructions: '' },
  photos: { perWeek: 3, hour: 12, instructions: '' },
  videos: { day1: 5, day2: 20, hour: 10, minGapDays: 7, instructions: '' },
  faq: { weekday: 4, hour: 10, minGapDays: 6, instructions: '' },
  blog: { day1: 10, day2: 25, hour: 10, minWords: 700, maxWords: 1000, instructions: '' },
  replies: { lookbackDays: 30, instructions: '' },
  contentMap: { windowDays: 30, highWeight: 2, angleMemory: 5, overlapPct: 60, instructions: '' },
  audit: { circleGrid: 9, squareGrid: 7, shape: 'circle', areaKm: 6, maxKeywords: 8 },
  competition: { top: 10 },
  styles: styleDefaults,
  keywords: {
    minPick: 3,
    maxPick: 8,
    recommendHard: 3,
    recommendEasy: 5,
    easyRank: 10,
    easyReviewPct: 50,
    easyMaxNearby: 10,
    hardReviewMultiple: 3,
    denseNearby: 10,
    hardVolume: 1000,
    nearbyKm: 3,
    quickWinFrom: 4,
    quickWinTo: 10,
  },
}
export type Logic = typeof DEFAULT_LOGIC
export type GroupId = keyof Logic
/** What is stored: only the changed keys of each group. */
export type LogicPatch = { [G in GroupId]?: Partial<Logic[G]> }

export interface Field {
  key: string
  label: string
  help?: string
  type: 'number' | 'weekday' | 'select' | 'text'
  min?: number
  max?: number
  step?: number
  unit?: string
  options?: [string | number, string][]
}
export interface Group {
  id: GroupId
  page: 'rules' | 'logic'
  title: string
  about: string
  fields: Field[]
}

const hour = (key: string, label: string): Field => ({ key, label, type: 'select', options: Array.from({ length: 16 }, (_, i) => [i + 6, `${((i + 6) % 12) || 12} ${i + 6 < 12 ? 'AM' : 'PM'}`]) })
const day = (key: string, label: string): Field => ({ key, label, type: 'number', min: 1, max: 28, unit: 'of the month' })
const notes = (help: string): Field => ({ key: 'instructions', label: 'Extra rules for the AI', help, type: 'text' })

export const GROUPS: Group[] = [
  {
    id: 'styles',
    page: 'rules',
    title: 'Review & reply styles',
    about: 'Review drafts on the review page and replies to reviews take turns through these styles, so they don’t read alike. Tone and length only — never invented people or experiences.',
    fields: STYLES.flatMap((x): Field[] => [
      { key: x.id, label: x.name, type: 'select', options: [['on', 'On'], ['off', 'Off']] },
      { key: `${x.id}Text`, label: `${x.name} — how it sounds`, type: 'text' },
    ]),
  },
  {
    id: 'posts',
    page: 'rules',
    title: 'Google posts',
    about: 'How often posts go out and how they are written.',
    fields: [
      { key: 'perWeek', label: 'Posts a week', help: 'For businesses on the recommended plan (a business can still pick its own number in Automate Posting).', type: 'number', min: 1, max: 7 },
      hour('hour', 'Posting time'),
      { key: 'minWords', label: 'Shortest post', type: 'number', min: 40, max: 300, unit: 'words' },
      { key: 'maxWords', label: 'Longest post', type: 'number', min: 60, max: 300, unit: 'words' },
      { key: 'aheadWeeks', label: 'Write ahead', type: 'number', min: 1, max: 4, unit: 'weeks' },
      { key: 'reviewEvery', label: 'One review post in every', help: 'When review posts are on.', type: 'number', min: 2, max: 10, unit: 'posts' },
      notes('Added to every post’s instructions, e.g. “Always mention free parking”.'),
    ],
  },
  {
    id: 'photos',
    page: 'rules',
    title: 'Photos (Image SEO & upload)',
    about: 'Photo uploads to Google and how photo descriptions are written.',
    fields: [
      { key: 'perWeek', label: 'Uploads a week', help: 'Default when a business hasn’t picked its own.', type: 'number', min: 1, max: 7 },
      hour('hour', 'Upload from'),
      notes('Added when the AI describes a photo, e.g. “Name the treatment if you can see it”.'),
    ],
  },
  {
    id: 'videos',
    page: 'rules',
    title: 'Videos',
    about: 'When automatic videos are made and how the voiceover is written.',
    fields: [day('day1', 'First video day'), day('day2', 'Second video day'), hour('hour', 'From'), { key: 'minGapDays', label: 'At least', type: 'number', min: 1, max: 30, unit: 'days apart' }, notes('Added to the voiceover script instructions.')],
  },
  {
    id: 'faq',
    page: 'rules',
    title: 'Website FAQ',
    about: 'The weekly FAQ added to the website.',
    fields: [{ key: 'weekday', label: 'Day', type: 'weekday' }, hour('hour', 'From'), { key: 'minGapDays', label: 'Skip if one was added in the last', type: 'number', min: 1, max: 30, unit: 'days' }, notes('Added when a new FAQ is written.')],
  },
  {
    id: 'blog',
    page: 'rules',
    title: 'Website blog',
    about: 'The two blog articles a month.',
    fields: [day('day1', 'First article day'), day('day2', 'Second article day'), hour('hour', 'From'), { key: 'minWords', label: 'Shortest article', type: 'number', min: 300, max: 2500, unit: 'words' }, { key: 'maxWords', label: 'Longest article', type: 'number', min: 400, max: 3000, unit: 'words' }, notes('Added to every article’s instructions.')],
  },
  {
    id: 'replies',
    page: 'rules',
    title: 'Review replies',
    about: 'Automatic replies to Google reviews.',
    fields: [{ key: 'lookbackDays', label: 'Reply to reviews from the last', type: 'number', min: 1, max: 365, unit: 'days' }, notes('Added to every reply’s instructions, e.g. “Invite them back for the monsoon offer”.')],
  },
  {
    id: 'contentMap',
    page: 'logic',
    title: 'Content Map',
    about: 'How keywords, areas, angles and facts take turns, and when a draft is rewritten.',
    fields: [
      { key: 'windowDays', label: 'Count pieces over the last', help: 'The keyword with the fewest pieces in this window goes next.', type: 'number', min: 7, max: 90, unit: 'days' },
      { key: 'highWeight', label: 'High-priority keywords get', type: 'number', min: 1, max: 5, step: 0.5, unit: '× the content' },
      { key: 'angleMemory', label: 'Don’t repeat an angle within the last', type: 'number', min: 1, max: 7, unit: 'pieces' },
      { key: 'overlapPct', label: 'Rewrite a draft more than', help: 'the same as recent content.', type: 'number', min: 30, max: 95, unit: '% the same' },
      notes('Added to every piece written from the Content Map (posts, FAQs, videos, blog, pages, replies).'),
    ],
  },
  {
    id: 'audit',
    page: 'logic',
    title: 'Ranking audit',
    about: 'The rank map grid. More points = a finer map, but more Google searches per keyword.',
    fields: [
      { key: 'circleGrid', label: 'Circle grid', type: 'select', options: [[7, '7 × 7 (29 points)'], [9, '9 × 9 (49 points)'], [11, '11 × 11 (81 points)'], [13, '13 × 13 (113 points)']] },
      { key: 'squareGrid', label: 'Square grid', type: 'select', options: [[5, '5 × 5 (25 points)'], [7, '7 × 7 (49 points)'], [9, '9 × 9 (81 points)'], [11, '11 × 11 (121 points)'], [13, '13 × 13 (169 points)']] },
      { key: 'shape', label: 'Default shape', type: 'select', options: [['circle', 'Circle'], ['square', 'Square']] },
      { key: 'areaKm', label: 'Default area', type: 'number', min: 1, max: 100, step: 0.5, unit: 'km across' },
      { key: 'maxKeywords', label: 'Keywords per audit (most)', type: 'number', min: 3, max: 15 },
    ],
  },
  {
    id: 'competition',
    page: 'logic',
    title: 'Competition',
    about: 'Competitors are ranked by their average position across all keywords and map points of the latest audit.',
    fields: [{ key: 'top', label: 'Competitors to show', type: 'number', min: 3, max: 20 }],
  },
  {
    id: 'keywords',
    page: 'logic',
    title: 'Keyword research',
    about: 'How keywords are rated Easy / Average / Hard and how many can be picked in onboarding.',
    fields: [
      { key: 'minPick', label: 'Pick at least', type: 'number', min: 1, max: 10, unit: 'keywords' },
      { key: 'maxPick', label: 'Pick at most', type: 'number', min: 3, max: 20, unit: 'keywords' },
      { key: 'recommendEasy', label: 'Recommend Easy / Average', type: 'number', min: 0, max: 10 },
      { key: 'recommendHard', label: 'Recommend Hard', type: 'number', min: 0, max: 10 },
      { key: 'easyRank', label: 'Easy if already in the top', type: 'number', min: 1, max: 20 },
      { key: 'easyReviewPct', label: 'Easy if reviews are at least', help: 'of the top 3’s average (and few competitors nearby).', type: 'number', min: 10, max: 200, unit: '%' },
      { key: 'easyMaxNearby', label: '“Few competitors” means fewer than', type: 'number', min: 1, max: 50 },
      { key: 'nearbyKm', label: 'Nearby means within', type: 'number', min: 1, max: 20, unit: 'km' },
      { key: 'hardReviewMultiple', label: 'Hard if the top 3 have more than', type: 'number', min: 1, max: 20, unit: '× the reviews' },
      { key: 'denseNearby', label: 'Hard if competitors nearby are', type: 'number', min: 1, max: 50, unit: 'or more' },
      { key: 'hardVolume', label: 'Hard if searches a month are', type: 'number', min: 100, max: 100000, step: 100, unit: 'or more' },
      { key: 'quickWinFrom', label: 'Quick win from rank', type: 'number', min: 1, max: 20 },
      { key: 'quickWinTo', label: 'Quick win to rank', type: 'number', min: 1, max: 20 },
    ],
  },
]

/** Defaults ← agency-wide ← this business. Unknown keys are ignored; numbers are kept inside their limits. */
export function mergeLogic(global?: LogicPatch | null, business?: LogicPatch | null): Logic {
  const out = JSON.parse(JSON.stringify(DEFAULT_LOGIC)) as Logic
  for (const g of GROUPS) {
    const target = out[g.id] as Record<string, unknown>
    for (const src of [global?.[g.id], business?.[g.id]] as (Record<string, unknown> | undefined)[]) {
      if (!src) continue
      for (const f of g.fields) {
        if (!(f.key in src)) continue
        const v = src[f.key]
        if (f.type === 'text') target[f.key] = String(v ?? '').slice(0, 1500)
        else if (f.type === 'select' && f.options && !f.options.some(([o]) => o === v)) continue
        else if (typeof (DEFAULT_LOGIC[g.id] as Record<string, unknown>)[f.key] === 'number') {
          const n = Number(v)
          if (!Number.isFinite(n)) continue
          target[f.key] = Math.min(f.max ?? n, Math.max(f.min ?? n, n))
        } else target[f.key] = v
      }
    }
  }
  return out
}

export interface Style {
  id: string
  name: string
  text: string
}
/** The styles that are switched on (all of them if every one is off). */
export function activeStyles(L: Logic): Style[] {
  const st = L.styles as Record<string, string>
  const all = STYLES.map((x) => ({ id: x.id, name: x.name, text: String(st[`${x.id}Text`] || x.text) }))
  const on = all.filter((x) => st[x.id] !== 'off')
  return on.length ? on : all
}
/** A style other than `avoid` (random), e.g. different from the last one used. */
export function pickStyle(L: Logic, avoid: (string | null | undefined)[] = [], id?: string | null): Style {
  const list = activeStyles(L)
  const asked = id ? list.find((x) => x.id === id) : undefined
  if (asked) return asked
  const fresh = list.filter((x) => !avoid.includes(x.id))
  const from = fresh.length ? fresh : list
  return from[Math.floor(Math.random() * from.length)]
}

/** A text block for AI prompts: the agency's extra rules for this kind of content ('' when none). */
export function extraRules(...texts: (string | undefined)[]): string {
  const t = texts.map((x) => String(x ?? '').trim()).filter(Boolean)
  return t.length ? `\nAlso follow these rules from the agency:\n- ${t.join('\n- ')}` : ''
}
