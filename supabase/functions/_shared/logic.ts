// supabase/functions/_shared/logic.ts
// Loads the editable Rules & Logic for a business: defaults ← agency-wide (logic_settings 'global') ← the
// business's own changes (businesses.logic). Before the SQL is run (no table / column), defaults are used.
// The global row is cached for a minute per function instance.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { mergeLogic, type Logic, type LogicPatch } from './logicSchema.ts'

export { activeStyles, DEFAULT_LOGIC, extraRules, mergeLogic, pickStyle, STYLES, type Logic, type Style } from './logicSchema.ts'

let cached: { at: number; value: LogicPatch } | null = null

export async function globalLogic(admin: SupabaseClient): Promise<LogicPatch> {
  if (cached && Date.now() - cached.at < 60_000) return cached.value
  const { data, error } = await admin.from('logic_settings').select('value').eq('id', 'global').maybeSingle()
  const value = (error ? {} : ((data?.value as LogicPatch) ?? {})) as LogicPatch
  cached = { at: Date.now(), value }
  return value
}

export async function loadLogic(admin: SupabaseClient, businessId?: string | null): Promise<Logic> {
  const g = await globalLogic(admin)
  if (!businessId) return mergeLogic(g, null)
  const { data, error } = await admin.from('businesses').select('logic').eq('id', businessId).maybeSingle()
  return mergeLogic(g, error ? null : ((data?.logic as LogicPatch) ?? null))
}
