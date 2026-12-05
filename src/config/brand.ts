// src/config/brand.ts
// White-label settings. Colours live in src/index.css (@theme).
// Values marked TODO are placeholders — confirm before going live.

export const brand = {
  appName: 'Local Octo',
  shortName: 'LO',
  logoUrl: `${import.meta.env.BASE_URL}logo.png`, // main logo (public/logo.png); favicons are in public/ too
  wordmark: ['Local', 'cto'] as readonly string[], // sidebar wordmark: text before + logo (as the O) + text after; [] = logo + appName
  poweredBy: 'Local Octo',
  supportEmail: 'adarsh.k@localocto.com',
  auditContactUrl: '' as string, // "Get In Touch" on audit reports (WhatsApp/Calendly/site link); empty = email to supportEmail
  bookCallUrl: '' as string, // optional Calendly/Cal.com link; empty = in-app form
  sendWindow: { start: '9 AM', end: '7 PM' },
  followUpGapDays: 3, // default gap between messages; each business can change it (Contacts → Schedule Requests)
  // review requests per channel per business per month (also in the claim_due_contacts SQL and send.ts)
  monthlyLimits: { whatsapp: 500, sms: 100, email: 100 },
} as const
