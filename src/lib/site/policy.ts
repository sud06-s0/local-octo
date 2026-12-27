// src/lib/site/policy.ts
// The Policies page (/policies): empty until policies are added in the editor (Privacy policy, Refund policy, Terms …), all
// on this one page (content.policies). While it is empty it isn't shown on the website and has no footer link.
import type { SiteContent } from './types'

export interface Policy {
  title: string
  body: string
}
export const POLICY_SLUG = 'policies'
export const POLICY_LABEL = 'Policies'
/** The page's first address: leads to /policies */
export const OLD_POLICY_SLUG = 'privacy-policy'

export const policiesOf = (c: SiteContent): Policy[] => (c.policies ?? (c.policy?.body?.trim() ? [c.policy] : [])).filter((p) => p.title.trim() || p.body.trim())
/** A page the editor added has this address already */
export const policyTaken = (c: SiteContent) => (c.customPages ?? []).some((p) => p.slug === POLICY_SLUG)
/** Is there something to show on the website? */
export const hasPolicies = (c: SiteContent) => !policyTaken(c) && policiesOf(c).length > 0
