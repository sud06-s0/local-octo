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
const styleDefaults = {
  ...(Object.fromEntries(STYLES.flatMap((x) => [[x.id, 'on'], [`${x.id}Text`, x.text]])) as Record<string, string | number>),
  // Typing slips in review drafts on the review page (see _shared/slips.ts)
  slipsMin: 1,
  slipsMax: 3,
} as Record<string, string | number>

export const DEFAULT_LOGIC = {
  posts: { perWeek: 3, weekMix: 'random', minPerWeek: 1, maxPerWeek: 3, hour: 11, minWords: 90, maxWords: 160, aheadWeeks: 2, reviewEvery: 4, instructions: '' },
  photos: { perWeek: 1, weekMix: 'fixed', minPerWeek: 1, maxPerWeek: 3, hour: 12, optimizeBatch: 3, optimizeEverySec: 30, instructions: '' },
  videos: { perMonth: 3, hour: 10, instructions: '' },
  offer: { day: 5, hour: 10 },
  report: { day: 1, hour: 10 },
  website: { day1: 1, day2: 15, hour: 9 },
  faq: { weekday: 4, hour: 10, minGapDays: 6, instructions: '' },
  blog: { day1: 10, day2: 25, hour: 10, minWords: 700, maxWords: 1000, instructions: '' },
  replies: { lookbackDays: 30, instructions: '' },
  contentMap: { windowDays: 30, highWeight: 2, angleMemory: 5, overlapPct: 60, instructions: '' },
  audit: { circleGrid: 9, squareGrid: 7, shape: 'circle', areaKm: 6, maxKeywords: 8 },
  competition: { top: 10 },
  onboarding: { minKeywords: 5, maxKeywords: 8, capMany: 2, capManyTop: 3, capTwo: 4, capOne: 5, winRank: 10, midRank: 20, minReviews: 10, reviewDays: 14, suggestCats: 12, minAreas: 3, maxAreas: 15, lockDays: 90, grid: 5 },
  styles: styleDefaults,
  keywords: {
    minPick: 3,
    maxPick: 8,
    recommendHard: 3,
    recommendEasy: 5,
    quickWinFrom: 4,
    quickWinTo: 10,
    // Local Maps difficulty (see _shared/difficultyScore.ts): a 3×3 Maps scan per keyword, 4 factors added up
    scanRadiusKm: 5,
    shortlist: 15,
    cacheDays: 7,
    reviewCut1: 1,
    reviewCut2: 2,
    reviewCut3: 4,
    reviewPts0: 0,
    reviewPts1: 15,
    reviewPts2: 30,
    reviewPts3: 40,
    ratingCut1: 0,
    ratingCut2: 0.3,
    ratingPts0: 0,
    ratingPts1: 10,
    ratingPts2: 20,
    bestMultiplier: 2,
    bestWords: 'best, top, top rated, good',
    compCut1: 5,
    compCut2: 15,
    compPts0: 0,
    compPts1: 10,
    compPts2: 20,
    rankCut1: 3,
    rankCut2: 10,
    rankCut3: 20,
    rankPts0: -20,
    rankPts1: -10,
    rankPts2: 0,
    rankPts3: 20,
    averageFrom: 30,
    hardFrom: 60,
    winningPoints: 7,
    minBusinesses: 3,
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
    fields: [
      { key: 'slipsMin', label: 'Review drafts: typing slips, at least', help: 'Small spelling or punctuation slips so drafts read like a person typed them. Never in the business name or the ticked words. 0 = none.', type: 'number', min: 0, max: 5 },
      { key: 'slipsMax', label: 'Review drafts: typing slips, at most', type: 'number', min: 0, max: 5 },
      ...STYLES.flatMap((x): Field[] => [
        { key: x.id, label: x.name, type: 'select', options: [['on', 'On'], ['off', 'Off']] },
        { key: `${x.id}Text`, label: `${x.name} — how it sounds`, type: 'text' },
      ]),
    ],
  },
  {
    id: 'posts',
    page: 'rules',
    title: 'Google posts',
    about: 'How often posts go out and how they are written.',
    fields: [
      {
        key: 'weekMix',
        label: 'Posts each week',
        help: 'Random: every week a different number between the two below (e.g. 3, then 1, then 2), on Google and every connected social account, once automatic posting is on. Applies to every business.',
        type: 'select',
        options: [['random', 'Random each week'], ['fixed', 'Same number every week']],
      },
      { key: 'minPerWeek', label: 'Random: fewest a week', type: 'number', min: 1, max: 7 },
      { key: 'maxPerWeek', label: 'Random: most a week', type: 'number', min: 1, max: 7 },
      { key: 'perWeek', label: 'Same number: posts a week', help: 'When "Same number every week" is picked.', type: 'number', min: 1, max: 7 },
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
      {
        key: 'weekMix',
        label: 'Uploads each week',
        help: 'Random: every week a different number between the two below. Same number: exactly that many every week (a missed day is made up later that week). Applies to every business.',
        type: 'select',
        options: [['random', 'Random each week'], ['fixed', 'Same number every week']],
      },
      { key: 'minPerWeek', label: 'Random: fewest a week', type: 'number', min: 1, max: 7 },
      { key: 'maxPerWeek', label: 'Random: most a week', type: 'number', min: 1, max: 7 },
      { key: 'perWeek', label: 'Same number: uploads a week', help: 'When "Same number every week" is picked.', type: 'number', min: 1, max: 7 },
      hour('hour', 'Upload from'),
      {
        key: 'optimizeBatch',
        label: 'Automatic optimizing: photos at a time',
        help: 'With "optimize them for me" on, this many new photos (across all businesses, oldest first) are optimized together. Applies to every business.',
        type: 'number',
        min: 1,
        max: 5,
      },
      {
        key: 'optimizeEverySec',
        label: 'Automatic optimizing: every (seconds)',
        help: 'Time between two batches. The image-seo cron runs every minute and does as many batches as fit in that minute (30 → 2 batches a minute).',
        type: 'number',
        min: 15,
        max: 60,
      },
      notes('Added when the AI describes a photo, e.g. “Name the treatment if you can see it”.'),
    ],
  },
  {
    id: 'videos',
    page: 'rules',
    title: 'Videos',
    about: 'When automatic videos are made and how the voiceover is written.',
    fields: [
      { key: 'perMonth', label: 'Videos a month', help: 'The engine spreads them over the month (a different day pattern for each business). A missed day is made up the next day, so the month always gets this many.', type: 'number', min: 1, max: 8 },
      hour('hour', 'From'),
      notes('Added to the voiceover script instructions.'),
    ],
  },
  {
    id: 'offer',
    page: 'rules',
    title: 'Offer',
    about: 'One offer post a month on Google (and the connected social accounts). The agency writes it — the app never makes up a discount. Until it is written, My Tasks and the Calendar show "Write this month’s offer" from this day.',
    fields: [day('day', 'Offer due on'), hour('hour', 'From')],
  },
  {
    id: 'report',
    page: 'rules',
    title: 'Monthly report',
    about: 'One report email a month (Account Manager → Monthly report), to the people set there.',
    fields: [day('day', 'Sent on'), hour('hour', 'From')],
  },
  {
    id: 'website',
    page: 'rules',
    title: 'Website report',
    about: 'Twice a month: the Website & AI SEO check runs and the result is emailed to the business (the Monthly report people). When Website & AI SEO is on.',
    fields: [day('day1', 'First check day'), day('day2', 'Second check day'), hour('hour', 'From')],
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
    id: 'onboarding',
    page: 'logic',
    title: 'Onboarding',
    about: 'Limits and scores of the 9-screen onboarding. Keyword score = business value × demand × chance of winning (1–3 each, highest 27).',
    fields: [
      { key: 'minKeywords', label: 'Keywords: at least', type: 'number', min: 1, max: 10 },
      { key: 'maxKeywords', label: 'Keywords ticked by the app: at most', type: 'number', min: 3, max: 15 },
      { key: 'capOne', label: '1 Core service: keywords ticked by the app', type: 'number', min: 1, max: 15 },
      { key: 'capTwo', label: '2 Core services: ticked by the app for each', type: 'number', min: 1, max: 10 },
      { key: 'capMany', label: '3 or more Core services: ticked by the app for each', type: 'number', min: 1, max: 10 },
      { key: 'capManyTop', label: '3 or more: ticked for the most valuable service', type: 'number', min: 1, max: 10 },
      { key: 'winRank', label: 'Chance of winning 3 points: rank up to', type: 'number', min: 1, max: 20 },
      { key: 'midRank', label: 'Chance of winning 2 points: rank up to', type: 'number', min: 1, max: 20 },
      { key: 'minReviews', label: 'Health check: red under', type: 'number', min: 0, max: 100, unit: 'reviews' },
      { key: 'reviewDays', label: 'Health check: a new review within', type: 'number', min: 1, max: 90, unit: 'days' },
      { key: 'suggestCats', label: 'Suggest categories: at most', type: 'number', min: 0, max: 20 },
      { key: 'minAreas', label: 'Target areas: at least', type: 'number', min: 1, max: 10 },
      { key: 'maxAreas', label: 'Target areas: at most', type: 'number', min: 1, max: 30 },
      { key: 'lockDays', label: 'Lock the approved keywords for', type: 'number', min: 0, max: 365, unit: 'days' },
      { key: 'grid', label: 'First heatmap', type: 'select', options: [[5, '5 × 5 (25 points)'], [7, '7 × 7 (49 points)'], [9, '9 × 9 (81 points)']] },
    ],
  },
  {
    id: 'keywords',
    page: 'logic',
    title: 'Keyword research',
    about: 'Local Maps difficulty: a 3×3 Google Maps scan per keyword compares the business with the 3 businesses that hold the top 3 most often. Review gap + rating gap + competition + where it ranks now = points; the points decide Easy / Average / Hard.',
    fields: [
      { key: 'minPick', label: 'Pick at least', type: 'number', min: 1, max: 10, unit: 'keywords' },
      { key: 'maxPick', label: 'Pick at most', type: 'number', min: 3, max: 20, unit: 'keywords' },
      { key: 'recommendEasy', label: 'Recommend Easy / Average', type: 'number', min: 0, max: 10 },
      { key: 'recommendHard', label: 'Recommend Hard', type: 'number', min: 0, max: 10 },
      { key: 'quickWinFrom', label: 'Quick win from rank', type: 'number', min: 1, max: 20 },
      { key: 'quickWinTo', label: 'Quick win to rank', type: 'number', min: 1, max: 20 },
      { key: 'scanRadiusKm', label: 'Scan radius', help: '3×3 grid of Maps searches over this distance from the business.', type: 'number', min: 1, max: 30, unit: 'km' },
      { key: 'shortlist', label: 'Score at most', help: 'Highest search volume first; the rest wait for “Show more”. Each costs 9 Maps searches.', type: 'number', min: 1, max: 50, unit: 'keywords' },
      { key: 'cacheDays', label: 'Reuse a scan for', help: 'Same keyword, city and area (any business).', type: 'number', min: 0, max: 30, unit: 'days' },
      { key: 'reviewCut1', label: 'Review gap: no points under', help: 'Top 3’s average reviews ÷ this business’s reviews.', type: 'number', min: 0, max: 50, step: 0.1, unit: '×' },
      { key: 'reviewCut2', label: 'Review gap: 2nd step up to', type: 'number', min: 0, max: 50, step: 0.1, unit: '×' },
      { key: 'reviewCut3', label: 'Review gap: 3rd step up to', type: 'number', min: 0, max: 100, step: 0.1, unit: '×' },
      { key: 'reviewPts0', label: 'Review gap points: under the 1st cut', type: 'number', min: -100, max: 100 },
      { key: 'reviewPts1', label: 'Review gap points: 2nd step', type: 'number', min: -100, max: 100 },
      { key: 'reviewPts2', label: 'Review gap points: 3rd step', type: 'number', min: -100, max: 100 },
      { key: 'reviewPts3', label: 'Review gap points: above the 3rd cut', type: 'number', min: -100, max: 100 },
      { key: 'ratingCut1', label: 'Rating gap: no points at or under', help: 'Top 3’s average rating − this business’s rating.', type: 'number', min: -5, max: 5, step: 0.1, unit: '★' },
      { key: 'ratingCut2', label: 'Rating gap: 2nd step up to', type: 'number', min: -5, max: 5, step: 0.1, unit: '★' },
      { key: 'ratingPts0', label: 'Rating gap points: at or under the 1st cut', type: 'number', min: -100, max: 100 },
      { key: 'ratingPts1', label: 'Rating gap points: 2nd step', type: 'number', min: -100, max: 100 },
      { key: 'ratingPts2', label: 'Rating gap points: above the 2nd cut', type: 'number', min: -100, max: 100 },
      { key: 'bestMultiplier', label: 'Rating gap points for “best” searches', type: 'number', min: 1, max: 5, step: 0.5, unit: '×' },
      { key: 'bestWords', label: '“Best” searches contain', help: 'Comma-separated words or phrases.', type: 'text' },
      { key: 'compCut1', label: 'Competition: no points under', help: 'Businesses in the top 3’s category found anywhere in the scan.', type: 'number', min: 0, max: 200, unit: 'businesses' },
      { key: 'compCut2', label: 'Competition: 2nd step up to', type: 'number', min: 0, max: 200, unit: 'businesses' },
      { key: 'compPts0', label: 'Competition points: under the 1st cut', type: 'number', min: -100, max: 100 },
      { key: 'compPts1', label: 'Competition points: 2nd step', type: 'number', min: -100, max: 100 },
      { key: 'compPts2', label: 'Competition points: above the 2nd cut', type: 'number', min: -100, max: 100 },
      { key: 'rankCut1', label: 'Rank now: best step at or better than', help: 'Average rank over the 9 points (not in the top 20 = 21).', type: 'number', min: 1, max: 21, step: 0.5 },
      { key: 'rankCut2', label: 'Rank now: 2nd step up to', type: 'number', min: 1, max: 21, step: 0.5 },
      { key: 'rankCut3', label: 'Rank now: 3rd step up to', type: 'number', min: 1, max: 21, step: 0.5 },
      { key: 'rankPts0', label: 'Rank points: best step', type: 'number', min: -100, max: 100 },
      { key: 'rankPts1', label: 'Rank points: 2nd step', type: 'number', min: -100, max: 100 },
      { key: 'rankPts2', label: 'Rank points: 3rd step', type: 'number', min: -100, max: 100 },
      { key: 'rankPts3', label: 'Rank points: worse than the 3rd cut', type: 'number', min: -100, max: 100 },
      { key: 'averageFrom', label: 'Average from', help: 'Points are kept between 0 and 100. Below this = Easy.', type: 'number', min: 1, max: 100, unit: 'points' },
      { key: 'hardFrom', label: 'Hard from', type: 'number', min: 1, max: 100, unit: 'points' },
      { key: 'winningPoints', label: '“Already winning” when top 3 at', type: 'number', min: 1, max: 9, unit: 'of 9 points' },
      { key: 'minBusinesses', label: '“Nothing to beat” when fewer than', type: 'number', min: 1, max: 20, unit: 'businesses found' },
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
