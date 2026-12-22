// src/types/index.ts

export type ContactStatus = 'pending' | 'sent' | 'clicked' | 'reviewed' | 'stopped'

export type Gender = 'male' | 'female' | ''

export interface Contact {
  id: string
  firstName: string
  lastName: string
  /** WhatsApp adds "Sir" (male) or "Ma'am" (female) after the first name */
  gender?: Gender
  email: string
  phone: string
  status: ContactStatus
  doNotContact: boolean
  requestsSent: number
  addedAt: string // ISO
  lastSentAt: string | null
  nextSendAt?: string | null // live mode: when the next request/follow-up is due
  /** manual send waiting: 'initial' (first message with photo) | 'follow_up' | '' */
  sendKind?: 'initial' | 'follow_up' | 'second' | ''
  /** WhatsApp quick-reply button the customer tapped */
  replyText?: string | null
}

export type NewContact = Pick<Contact, 'firstName' | 'lastName' | 'email' | 'phone' | 'gender' | 'doNotContact'> & {
  /** Save without scheduling any message (Add Contact → Don't send a message now) */
  noSend?: boolean
}

export type ReplySource = 'google' | 'app' | 'draft'

export interface ReviewReply {
  text: string
  source: ReplySource // google = replied directly on Google, app = sent from here, draft = waiting for approval
  at: string
}

export interface Review {
  id: string
  author: string
  avatarColor: string
  rating: 1 | 2 | 3 | 4 | 5
  text: string
  createdAt: string
  url: string
  reply?: ReviewReply
}

export type NotificationType = 'new_review' | 'low_rating' | 'link_clicked' | 'system'

export interface AppNotification {
  id: string
  type: NotificationType
  title: string
  body: string
  at: string
  read: boolean
}

/** An answer from the review page (review.localocto.com/review). Bad / Worse ones carry what to improve. */
export interface CustomerFeedback {
  id: string
  rating: 1 | 2 | 4 | 5
  text: string
  photoUrl: string | null
  createdAt: string
  name: string
  email: string
  phone: string
  /** Came from a review-request link (a known contact) rather than the shared link */
  fromContact: boolean
}

export interface WaTemplate {
  id: string
  kind: WaTemplateKind
  name: string
  language: string
  body: string
  status: WaTemplateStatus
  reason: string | null
  /** Category Meta gave it: marketing, utility or authentication */
  category: string | null
  createdAt: string
  /** Business it was made in (templates are a shared library for the agency) */
  businessId?: string
  businessName?: string
  /** The follow-up every business uses by default */
  isDefault?: boolean
  /** Photo template every business uses for its follow-ups (1st and 2nd, each with its own photo) */
  followUpPhoto?: boolean
  /** Photo template every business sends to old contacts (first message sent again) */
  resendPhoto?: boolean
  /** Quick-reply buttons and what each tap does */
  buttons?: WaButton[]
  /** Which value fills each {{n}}: first_name, review_link… */
  params?: string[]
}

export type WaButtonAction = 'review' | 'feedback' | 'second' | 'template' | 'none'
export interface WaButton {
  text: string
  action: WaButtonAction
  /** action 'template': the approved template to send */
  templateId?: string
}

export type WaTemplateKind = 'initial' | 'initial_image' | 'followup' | 'followup_image'
export type WaTemplateStatus = 'not_created' | 'pending' | 'approved' | 'rejected' | 'paused' | 'disabled' | 'failed'

/** A business's Custom Message submitted to Meta as a WhatsApp template */
/** Approval status of one of the 4 standard templates in WhatsApp Manager */
export interface WaStandardTemplate {
  kind: WaTemplateKind
  name: string
  status: WaTemplateStatus
  reason: string | null
  category: string | null
}

/** A Google search result for "Find your business on Google" */
/** Google Business Profile connection (OAuth) for the active business. */
export interface GoogleConnection {
  connected: boolean
  email: string
  locationTitle: string
  needsLocation: boolean
  lastSyncAt: string | null
}

export interface GbpLocation {
  accountName: string
  locationName: string
  title: string
  address: string
  placeId: string | null
  reviewUrl: string | null
  mapsUrl: string | null
}

export interface Settings {
  business: {
    name: string
    address: string
    mapsUrl: string
    reviewLink: string
    /** short link code (5–6 letters/digits): links become give-review.com/r?t=<code>-<contact code> */
    shortCode?: string
    placeId: string
    phone: string
    website: string
    googleRating: number | null
    googleReviewCount: number | null
    googleSyncedAt: string | null
  }
  messaging: {
    mode: 'smart' | 'custom'
    ownerFirstName: string
    /** Front desk / reception person's name, used by {reception_name} */
    receptionName?: string
    businessName: string
    personalizedImage: boolean
    /** add Sir / Ma'am after the first name (by contact gender) on WhatsApp and the image; default on */
    useTitle?: boolean
    imageDataUrl: string | null
    customMessage: string
    customFollowUp: string
    /** WhatsApp: the standard templates, or the agency's own approved custom templates */
    waMode: 'standard' | 'custom'
    /** WhatsApp custom templates (agency writes and submits them for approval) */
    waMessage: string
    waFollowUp: string
    waTemplateName: string
    waFollowUpTemplateName: string
    /** WhatsApp category requested for the custom templates (default marketing) */
    waCategory?: 'marketing' | 'utility'
    /** Templates this business sends with, picked from the shared library (row ids). Empty = its own latest approved */
    waTemplateId?: string | null
    waFollowUpTemplateId?: string | null
    waFollowUpCategory?: 'marketing' | 'utility'
    /** WhatsApp second message: photo + text, sent one follow-up gap after the first (text-only) message */
    waSecondMessage?: string
    waSecondTemplateName?: string
    waSecondCategory?: 'marketing' | 'utility'
    /** quick-reply buttons for each custom WhatsApp template */
    waButtons?: WaButton[]
    waSecondButtons?: WaButton[]
    waFollowUpButtons?: WaButton[]
    waSecondTemplateId?: string | null
    /** photo message for contacts already added, sent again from Contacts (new contacts get waSecondTemplateId) */
    waResendTemplateId?: string | null
    /** Photos for the 1st and 2nd follow-up (customer's name drawn on them), used with the photo follow-up template */
    followUpImage1?: string | null
    followUpImage2?: string | null
    /** Photo for old contacts' photo message (first message sent again from Contacts) */
    resendImage?: string | null
    followUpsEnabled: boolean
    /** channels each review request goes out on; not saved yet = WhatsApp only */
    channels?: { whatsapp: boolean; sms: boolean; email: boolean }
    /** SMS: 'window' = only 10 AM–9 PM (default), 'now' = send straight away */
    smsTiming?: 'now' | 'window'
    /** Custom email template subjects ({first_name}, {business_name}); empty = default subject */
    emailSubject?: string
    emailFollowUpSubject?: string
  }
  scheduling: {
    active: boolean
    initialDelayIndex: number
    followUps: number
    /** Hours between messages (first → second → follow-ups); unset = brand.followUpGapDays days */
    followUpGapHours?: number
    /** false = only 9 AM–7 PM (default), true = send any time, straight away */
    sendAnytime?: boolean
    /** At most this many new contacts get their first automatic request per day; the rest wait. 0 / unset = no limit */
    dailyNewLimit?: number
  }
  ai: {
    autoPostPositive: boolean
    nickname: string
  }
  notifications: {
    emailNewReview: boolean
    emailLowRating: boolean
    whatsappLowRating: boolean
    weeklySummary: boolean
    lowRatingThreshold: 1 | 2 | 3
  }
}

export interface AppState {
  contacts: Contact[]
  reviews: Review[]
  notifications: AppNotification[]
  settings: Settings
}

/** Which Messaging photo an upload replaces */
export type MessageImageSlot = 'imageDataUrl' | 'followUpImage1' | 'followUpImage2' | 'resendImage'
