// src/lib/site/types.ts
// Content of a business website built by the site builder. Stored in business_sites.content (jsonb),
// rendered to a full HTML page by render.ts with one of the templates in themes.ts.

export type TemplateId = 'warm' | 'modern' | 'bold' | 'fresh' | 'elegant'
export type SectionId = 'hero' | 'about' | 'services' | 'gallery' | 'areas' | 'reviews' | 'faqs' | 'news' | 'contact'

export const SECTION_LABELS: Record<SectionId | 'header' | 'footer', string> = {
  header: 'Header',
  hero: 'Hero',
  about: 'About',
  services: 'Services',
  gallery: 'Gallery',
  areas: 'Service Areas',
  reviews: 'Reviews',
  faqs: 'FAQs',
  news: 'News',
  contact: 'Contact',
  footer: 'Footer',
}
export const DEFAULT_ORDER: SectionId[] = ['hero', 'about', 'services', 'gallery', 'areas', 'reviews', 'faqs', 'news', 'contact']

export interface Img {
  url: string
  alt: string
}

export interface SiteContent {
  version: 1
  template: TemplateId
  brand: {
    name: string
    category: string
    logoUrl: string
    phone: string
    email: string
    address: string
    city: string
    lat: number | null
    lng: number | null
    mapsUrl: string
    reviewUrl: string
    hours: { day: string; time: string }[]
    socials: { facebook: string; instagram: string; youtube: string }
    primary: string // '' = template colour
  }
  seo: { title: string; description: string }
  order: SectionId[]
  hidden: SectionId[]
  hero: { eyebrow: string; title: string; subtitle: string; ctaLabel: string; image: Img | null; badges: string[] }
  about: { eyebrow: string; title: string; paragraphs: string[]; image: Img | null }
  services: { eyebrow: string; title: string; subtitle: string; items: { title: string; text: string; image: Img | null }[] }
  gallery: { eyebrow: string; title: string; subtitle: string; images: Img[] }
  areas: { eyebrow: string; title: string; subtitle: string; image: Img | null; places: string[] }
  reviews: { eyebrow: string; title: string; subtitle: string; rating: number | null; count: number | null; items: { author: string; photo: string; rating: number; date: string; text: string }[] }
  faqs: { eyebrow: string; title: string; items: { q: string; a: string }[] }
  news: { eyebrow: string; title: string; subtitle: string; items: { date: string; title: string; text: string; image: Img | null; url: string }[] }
  contact: { eyebrow: string; title: string; subtitle: string; note: string }
  footer: { about: string }
}
