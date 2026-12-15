// src/lib/links.ts
// Links customers open (review link, QR code, photo upload page) use the short review domain, not the app's.
// VITE_LINK_ORIGIN overrides it (e.g. for local testing).

export const LINK_ORIGIN = (import.meta.env.VITE_LINK_ORIGIN as string | undefined)?.replace(/\/$/, '') || 'https://give-review.com'
export const LINK_HOST = LINK_ORIGIN.replace(/^https?:\/\//, '')
