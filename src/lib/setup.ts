// src/lib/setup.ts
// Setup score: each area of the app compared with the settings we recommend. Used by the Suggested Settings page
// (Business → Review Setup) and the Setup score gauge on the Business page.
import { LINK_HOST } from './links'
import { db, invokeFn } from './supabase'
import type { Settings } from '../types'

export interface SetupItem {
  label: string
  /** current value, as shown */
  value: string
  /** true = matches the recommendation; null = shown for information only */
  ok: boolean | null
  /** what we recommend, shown when ok is false */
  recommended?: string
}
export interface SetupSection {
  key: string
  title: string
  /** where the edit icon goes */
  to: string
  items: SetupItem[]
  /** % of scored items that match */
  match: number
}

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const yes = (b: boolean | undefined) => (b ? 'On' : 'Off')
const VOICE_NAMES: Record<string, string> = {
  'en-IN-Chirp3-HD-Kore': 'Kore (female)',
  'en-IN-Chirp3-HD-Aoede': 'Aoede (female)',
  'en-IN-Chirp3-HD-Charon': 'Charon (male)',
  'en-IN-Chirp3-HD-Puck': 'Puck (male)',
}

export async function loadSetup(businessId: string, settings: Settings, google: { connected?: boolean; needsLocation?: boolean } | null) {
  const [b, photos, faqs, audits, posts, logins, slugRow] = await Promise.all([
    db().from('businesses').select('profile_settings, post_settings, video_settings, image_seo, upload_password, widget_seen').eq('id', businessId).maybeSingle(),
    db().from('business_photos').select('id', { count: 'exact', head: true }).eq('business_id', businessId),
    db().from('faqs').select('id', { count: 'exact', head: true }).eq('business_id', businessId),
    db().from('business_audits').select('id', { count: 'exact', head: true }).eq('business_id', businessId),
    db().from('business_posts').select('id', { count: 'exact', head: true }).eq('business_id', businessId),
    // Client logins (Settings → Users) that can open this business
    invokeFn<{ users: { email: string; businessIds: string[] }[] }>('client-login', { action: 'users' })
      .then((r) => r.users.filter((u) => u.businessIds.includes(businessId)).map((u) => u.email))
      .catch(() => null),
    // Separate, so a missing review_slug column (SQL not run) doesn't break the rest
    db().from('businesses').select('review_slug').eq('id', businessId).maybeSingle(),
  ])
  const slug = slugRow.error ? '' : String((slugRow.data as { review_slug?: string } | null)?.review_slug ?? '')
  const d = (b.data ?? {}) as Any
  const p = (d.profile_settings ?? {}) as Any
  const ps = (d.post_settings ?? {}) as Any
  const vs = (d.video_settings ?? {}) as Any
  const seo = (d.image_seo ?? {}) as Any
  const seen = (d.widget_seen ?? {}) as Any
  const m = settings.messaging
  const s = settings.scheduling
  const biz = settings.business
  const ch = m.channels ?? { whatsapp: true, sms: false, email: false }
  const keywords: string[] = Array.isArray(p.keywords) ? p.keywords : []
  const cities: string[] = Array.isArray(p.cities) ? p.cities : []
  const notes = String(p.notes ?? '').trim()
  // Train Local Octo notes / website data count too
  const tr = (p.training ?? {}) as { notes?: { area: string; text: string }[]; website?: string }
  const trainedCount = (tr.notes?.length ?? 0) + (notes ? 1 : 0) + (tr.website ? 1 : 0)

  const sections: Omit<SetupSection, 'match'>[] = [
    {
      key: 'google',
      title: 'Google & Review Link Settings',
      to: '/settings/integrations',
      items: [
        { label: 'Google Business Profile', value: google?.connected && !google.needsLocation ? 'Connected' : 'Not connected', ok: !!google?.connected && !google.needsLocation, recommended: 'Connected' },
        { label: 'Google review link', value: biz.reviewLink ? 'Added' : 'Missing', ok: !!biz.reviewLink, recommended: 'Added' },
        { label: 'Review link (business name)', value: slug ? `${LINK_HOST}/${slug}` : 'Not set', ok: !!slug, recommended: 'Set' },
      ],
    },
    {
      key: 'keywords',
      title: 'Target Keyword Settings',
      to: '/business?fix=keywords',
      items: [
        { label: 'Keywords', value: keywords.join(', ') || 'None', ok: keywords.length >= 5, recommended: 'At least 5' },
        { label: 'Target Cities', value: cities.join(', ') || 'None', ok: cities.length > 0, recommended: 'At least 1' },
        {
          label: 'Audit Size',
          value: p.area ? `${p.area.unit === 'mi' ? Math.round((p.area.areaKm / 1.609344) * 100) / 100 : p.area.areaKm} × ${p.area.unit === 'mi' ? Math.round((p.area.areaKm / 1.609344) * 100) / 100 : p.area.areaKm} ${p.area.unit === 'mi' ? 'miles' : 'km'}` : 'Not saved',
          ok: !!p.area,
          recommended: 'Tracking area saved',
        },
        { label: 'Ranking audit', value: audits.count ? `${audits.count} run` : 'Never run', ok: !!audits.count, recommended: 'Run at least once' },
      ],
    },
    {
      key: 'images',
      title: 'Upload Image Settings',
      to: '/automation/images',
      items: [
        { label: 'Photos uploaded', value: String(photos.count ?? 0), ok: (photos.count ?? 0) >= 10, recommended: 'At least 10' },
        { label: 'Link Password', value: d.upload_password ? '••••••••' : 'Not set', ok: !!d.upload_password, recommended: 'Set, so staff can upload from phones' },
        { label: 'Image SEO & geotags', value: seo.auto ? 'Automatic' : 'Manual', ok: !!seo.auto, recommended: 'Automatic' },
        { label: 'Upload photos to Google', value: yes(seo.uploadToGoogle), ok: !!seo.uploadToGoogle, recommended: 'On' },
      ],
    },
    {
      key: 'posts',
      title: 'Posts Settings',
      to: '/automation/posting',
      items: [
        { label: 'Frequency', value: (ps.frequency ?? 'trust') === 'trust' ? 'Trust Local Octo' : `${ps.perWeek ?? 2} per week`, ok: (ps.frequency ?? 'trust') === 'trust', recommended: 'Trust Local Octo' },
        { label: 'Image Source', value: (ps.imageSource ?? 'uploads_profile') === 'uploads_profile' ? 'Uploads + Google profile photos' : 'Uploads only', ok: (ps.imageSource ?? 'uploads_profile') === 'uploads_profile', recommended: 'Uploads + Google profile photos' },
        { label: 'Image Style', value: ({ raw: 'No branding', some: 'Brand some', all: 'Brand all' } as Any)[ps.imageStyle ?? 'some'], ok: (ps.imageStyle ?? 'some') !== 'raw', recommended: 'Brand some' },
        { label: 'CTAs Selected', value: (ps.ctas ?? ['Call Us Today!']).join(', ') || 'None', ok: (ps.ctas ?? ['Call Us Today!']).length > 0, recommended: 'At least 1' },
        { label: 'Logo', value: ps.logoUrl ? 'Uploaded' : 'Not uploaded', ok: !!ps.logoUrl, recommended: 'Uploaded' },
        { label: 'Approvals Required', value: ({ no: 'Fully automated', branded: 'Branded posts only', yes: 'Every post' } as Any)[ps.approval ?? 'no'], ok: (ps.approval ?? 'no') === 'no', recommended: 'Fully automated' },
        { label: 'Post reviews', value: ps.reviewPosts === false ? 'No' : 'Yes', ok: ps.reviewPosts !== false, recommended: 'Yes' },
        { label: 'Posts made', value: String(posts.count ?? 0), ok: null },
      ],
    },
    {
      key: 'reviews',
      title: 'Review Settings',
      to: '/messaging',
      items: [
        { label: 'Automatic review replies (all ratings)', value: settings.ai.autoPostPositive ? 'On — within 24 hours' : 'Approval required', ok: settings.ai.autoPostPositive, recommended: 'Fully automated' },
        { label: 'Review requests', value: s.active ? 'Running' : 'Paused', ok: s.active, recommended: 'Running' },
        { label: 'Channels', value: (['whatsapp', 'sms', 'email'] as const).filter((c) => ch[c]).map((c) => ({ whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email' })[c]).join(', ') || 'None', ok: ch.whatsapp, recommended: 'WhatsApp on' },
        { label: 'Photo Boost (photo with the customer’s name)', value: yes(m.personalizedImage), ok: m.personalizedImage, recommended: 'On' },
        { label: 'Follow-ups', value: m.followUpsEnabled ? `On · ${s.followUps}` : 'Off', ok: m.followUpsEnabled && s.followUps >= 1, recommended: 'On, at least 1' },
        { label: 'Suggested Reviews', value: 'On (keywords included)', ok: true },
        { label: 'Positive routing', value: 'Redirect to Google', ok: null },
        { label: 'Negative routing', value: 'Feedback form', ok: null },
      ],
    },
    {
      key: 'video',
      title: 'Video Settings',
      to: '/automation/videos',
      items: [
        { label: 'Approvals Required', value: vs.approval === 'no' ? 'No' : 'Yes', ok: null },
        { label: 'Format', value: vs.format === 'horizontal' ? 'Horizontal' : 'Vertical', ok: vs.format !== 'horizontal', recommended: 'Vertical' },
        { label: 'Text Overlay', value: yes(vs.textOverlay ?? true), ok: vs.textOverlay !== false, recommended: 'On' },
        { label: 'Image Effects', value: yes(vs.imageEffects ?? true), ok: vs.imageEffects !== false, recommended: 'On' },
        { label: 'Logo', value: vs.logoUrl || ps.logoUrl ? 'Uploaded' : 'Not uploaded', ok: !!(vs.logoUrl || ps.logoUrl), recommended: 'Uploaded' },
        { label: 'Logo Watermark', value: yes(vs.logoWatermark ?? true), ok: vs.logoWatermark !== false, recommended: 'On' },
        { label: 'Intro Logo Animation', value: yes(vs.introLogo ?? true), ok: vs.introLogo !== false, recommended: 'On' },
        { label: 'Background Music', value: !vs.musicTrackId ? 'None' : vs.musicTrackId === 'random' ? 'Trust Local Octo' : 'Chosen track', ok: !!vs.musicTrackId, recommended: 'Trust Local Octo' },
        { label: 'Publish to Google', value: yes(vs.publishTo?.gbp ?? true), ok: vs.publishTo?.gbp !== false, recommended: 'On' },
        { label: 'Voice', value: VOICE_NAMES[vs.voice ?? 'en-IN-Chirp3-HD-Kore'] ?? String(vs.voice), ok: null },
      ],
    },
    {
      key: 'faq',
      title: 'FAQ & Website Settings',
      to: '/automation/website',
      items: [
        { label: 'FAQs written', value: String(faqs.count ?? 0), ok: (faqs.count ?? 0) >= 5, recommended: 'At least 5' },
        { label: 'FAQ widget on the website', value: seen.faq ? 'Installed' : 'Not installed', ok: !!seen.faq, recommended: 'Installed' },
        { label: 'Reviews widget on the website', value: seen.reviews ? 'Installed' : 'Not installed', ok: !!seen.reviews, recommended: 'Installed' },
      ],
    },
    {
      key: 'account',
      title: 'Account Manager Settings',
      to: '/automation/account-manager',
      items:
        logins === null
          ? [{ label: 'Client logins', value: 'Only the agency can see this', ok: null }]
          : [{ label: 'Client logins for this business', value: logins.join(', ') || 'None', ok: logins.length > 0, recommended: 'At least 1 (Settings → Users)' }],
    },
    {
      key: 'train',
      title: 'Train Local Octo Settings',
      to: '/business?fix=notes',
      items: [
        {
          label: 'Training (notes, website data — used by every AI writer)',
          value: trainedCount ? `${tr.notes?.length ?? 0} note${tr.notes?.length === 1 ? '' : 's'}${notes ? ' + general note' : ''}${tr.website ? ' + website data' : ''}` : 'None',
          ok: trainedCount > 0,
          recommended: 'Website data and a few notes',
        },
      ],
    },
  ]

  const withMatch: SetupSection[] = sections.map((sec) => {
    const scored = sec.items.filter((i) => i.ok !== null)
    return { ...sec, match: scored.length ? Math.round((scored.filter((i) => i.ok).length / scored.length) * 100) : 100 }
  })
  const all = withMatch.flatMap((x) => x.items).filter((i) => i.ok !== null)
  const score = all.length ? Math.round((all.filter((i) => i.ok).length / all.length) * 1000) / 10 : 0
  return { sections: withMatch, score, done: all.filter((i) => i.ok).length, total: all.length }
}
