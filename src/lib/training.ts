// src/lib/training.ts
// "Train Local Octo" data (businesses.profile_settings.training) — same areas / sliders as
// supabase/functions/_shared/profile.ts, where the AI writers read it.
export const TRAINING_AREAS = [
  { id: 'general', label: 'All writing' },
  { id: 'posts', label: 'Posts' },
  { id: 'review_replies', label: 'Review Replies' },
  { id: 'faqs', label: 'FAQs' },
  { id: 'images', label: 'Images' },
  { id: 'service_descriptions', label: 'Service Descriptions' },
  { id: 'suggested_reviews', label: 'Suggested Reviews' },
  { id: 'video_narration', label: 'Video Narration' },
  { id: 'video_description', label: 'Video Description' },
  { id: 'website', label: 'Website' },
  { id: 'reports', label: 'Reports' },
] as const

export const PERSONALITY = [
  { id: 'style', label: 'Writing Style', low: 'Organic', high: 'SEO Optimized' },
  { id: 'education', label: 'Education', low: '5th Grade', high: 'PhD' },
  { id: 'elegance', label: 'Elegance', low: 'Casual', high: 'Fancy' },
  { id: 'humor', label: 'Humor', low: 'Serious', high: 'Funny' },
  { id: 'enthusiasm', label: 'Energy', low: 'Calm', high: 'Energetic' },
] as const

export interface TrainingNote {
  id: string
  area: string
  text: string
  at: string
}
export interface Training {
  notes: TrainingNote[]
  website: string
  personality: Record<string, number>
}
export const EMPTY_TRAINING: Training = { notes: [], website: '', personality: {} }

export const areaLabel = (id: string) => TRAINING_AREAS.find((a) => a.id === id)?.label ?? id
