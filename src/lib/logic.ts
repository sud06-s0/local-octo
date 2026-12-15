// src/lib/logic.ts
// Rules & Logic in the app: the same schema and defaults the edge functions use (supabase/functions/_shared/logicSchema.ts),
// plus a hook that loads the agency-wide changes (logic_settings 'global') and this business's own (businesses.logic).
// Agency only: for other logins the global row can't be read, so they see the defaults merged with the business's own.

import { useCallback, useEffect, useState } from 'react'
import { db } from './supabase'
import { activeStyles, DEFAULT_LOGIC, GROUPS, mergeLogic, STYLES, type Field, type Group, type GroupId, type Logic, type LogicPatch, type Style } from '../../supabase/functions/_shared/logicSchema'

export { activeStyles, DEFAULT_LOGIC, GROUPS, mergeLogic, STYLES }
export type { Field, Group, GroupId, Logic, LogicPatch, Style }

export interface LogicState {
  global: LogicPatch
  business: LogicPatch
  /** defaults ← global */
  base: Logic
  /** defaults ← global ← business (what this business actually uses) */
  merged: Logic
}

export function useLogic(businessId: string | null | undefined) {
  const [state, setState] = useState<LogicState | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    if (!businessId) return
    const [g, b] = await Promise.all([db().from('logic_settings').select('value').eq('id', 'global').maybeSingle(), db().from('businesses').select('logic').eq('id', businessId).maybeSingle()])
    if (g.error && /logic_settings/.test(g.error.message)) setError('Run the SQL for Rules & Logic first (20261215000006_logic.sql)')
    else setError('')
    const global = ((g.data?.value as LogicPatch) ?? {}) as LogicPatch
    const business = ((b.data as { logic?: LogicPatch } | null)?.logic ?? {}) as LogicPatch
    setState({ global, business, base: mergeLogic(global, null), merged: mergeLogic(global, business) })
  }, [businessId])
  useEffect(() => {
    setState(null)
    void load()
  }, [load])
  return { logic: state, error, reload: load }
}
