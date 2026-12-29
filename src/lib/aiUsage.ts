// src/lib/aiUsage.ts
// Master dashboard → AI usage: loading, limits, extra for today, and the approximate cost.
import { db } from './supabase'

export type Kind = 'photo' | 'text'
export interface UseRow {
  today: boolean
  business: string
  kind: Kind
  work: string
  model: string
  calls: number
  refused: number
  failed: number
  tin: number
  tout: number
}
export interface AiClient {
  id: string
  name: string
  photosLeft: number
  textsLeft: number
  /** Its own limits; null = the standard ones */
  ownPhotos: number | null
  ownTexts: number | null
  grantPhotos: number
  grantTexts: number
}
export interface AiOverview {
  today: string
  settings: { photos: number; texts: number; total: number }
  totalLeft: number
  totalGrant: number
  paused: { model: string; until: string }[]
  clients: AiClient[]
  rows: UseRow[]
}

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await db().rpc(name, args)
  if (error) throw new Error(/could not find the function/i.test(error.message) ? 'Run the SQL file 20261229000002_ai_usage.sql in Supabase first.' : error.message)
  return data as T
}
export const loadAi = () => rpc<AiOverview>('ai_overview')
/** business null: the standard limits and the whole app's */
export const setLimits = (business: string | null, photos: number | null, texts: number | null, total: number | null = null) => rpc<void>('ai_set_limits', { p_business: business, p_photos: photos, p_texts: texts, p_total: total })
/** More for today only; business null: for the whole app */
export const grantMore = (business: string | null, photos: number, texts: number) => rpc<void>('ai_grant', { p_business: business, p_photos: photos, p_texts: texts })

/** Dollars per million tokens [read, written] (December 2026) */
const PRICE: [RegExp, number, number][] = [
  [/gpt-6-luna/i, 0.1, 0.5],
  [/gpt-5\.4-mini/i, 0.75, 4.5],
  [/gpt-oss-120b/i, 0.33, 0.71],
  [/qwen3\.8-27b/i, 0.8, 4],
]
/** Which company answered */
export const company = (model: string) => (/gpt-oss|qwen/i.test(model) ? 'Groq' : /^gemini/i.test(model) ? 'Gemini' : 'OpenAI')
/** Approximate dollars; null when a model's price isn't known here */
export const cost = (r: Pick<UseRow, 'model' | 'tin' | 'tout'>): number | null => {
  const p = PRICE.find(([m]) => m.test(r.model))
  return p ? (r.tin * p[1] + r.tout * p[2]) / 1e6 : null
}
/** What a client has used today, of how much */
export const usedOf = (c: AiClient, s: AiOverview['settings'], k: Kind) => {
  const max = k === 'photo' ? (c.ownPhotos ?? s.photos) + c.grantPhotos : (c.ownTexts ?? s.texts) + c.grantTexts
  return { max, used: max - (k === 'photo' ? c.photosLeft : c.textsLeft) }
}
export type Level = 'ok' | 'near' | 'full'
export const level = (used: number, max: number): Level => (used >= max ? 'full' : used >= max * 0.8 ? 'near' : 'ok')
export const clientLevel = (c: AiClient, s: AiOverview['settings']): Level => {
  const l = (['photo', 'text'] as Kind[]).map((k) => { const u = usedOf(c, s, k); return level(u.used, u.max) })
  return l.includes('full') ? 'full' : l.includes('near') ? 'near' : 'ok'
}
