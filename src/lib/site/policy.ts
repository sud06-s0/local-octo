// src/lib/site/policy.ts
// The Privacy policy page (/privacy-policy) of every Local Octo website. The standard text says only what these websites
// really do (contact form, calls, Google map); it can be replaced in the editor (content.policy).
import type { SiteContent } from './types'

export const POLICY_SLUG = 'privacy-policy'
/** The site already has its own privacy page, added in the editor. */
const ownPage = (c: SiteContent) => (c.customPages ?? []).some((p) => /privacy/i.test(p.slug) || /privacy/i.test(p.title))

/** ownSite: the page is on the client's own website, where we only provide parts (page codes). */
export function standardPolicy(c: SiteContent, ownSite = false): string {
  const b = c.brand
  const reach = [b.phone && `call ${b.phone}`, b.email && `write to ${b.email}`, b.address && `visit us at ${b.address}`].filter(Boolean).join(', or ')
  return `This page explains what ${b.name} does with the details you share on this website.

## What we collect
When you fill in the contact form, we receive your name, phone number, email address (if you give it) and your message, and which page you sent it from. If you call us from the website, we receive your phone number as with any call.

## Why we collect it
We use these details to reply to you and to help with the service you asked about.

## Who can see it
- The team at ${b.name} that handles enquiries.
${ownSite ? '- Local Octo, which provides the contact form and parts of this website. It stores the enquiry and sends it to us by email.' : '- Local Octo, the company that runs this website for us. It stores the enquiry and sends it to us by email.'}
- The hosting services that deliver this website. Like any website, they process technical details such as your IP address and browser to show the pages and keep them safe.

## Google content on this website
The map loads from Google when you tap it. Some photos and customer reviews come from our Google Business Profile. Fonts load from Google Fonts. Google's own privacy policy applies to these.

## Your details, your choice
You can ask us what details we hold about you, ask us to correct them, or ask us to delete them.${reach ? ` To do so, ${reach}.` : ''}

## Changes
If this policy changes, the new version is shown on this page.`
}

/** The policy page to show, or null when the site has its own. */
export function policyOf(c: SiteContent, ownSite = false): { title: string; body: string } | null {
  if (ownPage(c)) return null
  return { title: c.policy?.title?.trim() || 'Privacy policy', body: c.policy?.body?.trim() || standardPolicy(c, ownSite) }
}
