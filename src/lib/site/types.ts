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
  src?: string
  added?: string
}
/** Set on items that update by themselves (live.ts): where it came from, and when it was added. */
interface Live {
  src?: string
  added?: string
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
  /** items = the website's own cards. After a Content Map sync the cards show the map's title, text and photo instead:
   *  cards = what was changed on them by hand (by page slug), cardOrder = their order when it was changed. */
  services: { eyebrow: string; title: string; subtitle: string; items: ServiceItem[]; cards?: Record<string, CardEdit>; cardOrder?: string[] }
  gallery: { eyebrow: string; title: string; subtitle: string; images: Img[] }
  areas: { eyebrow: string; title: string; subtitle: string; image: Img | null; places: string[] }
  reviews: { eyebrow: string; title: string; subtitle: string; rating: number | null; count: number | null; items: ({ author: string; photo: string; rating: number; date: string; text: string } & Live)[] }
  faqs: { eyebrow: string; title: string; items: ({ q: string; a: string } & Live)[] }
  news: { eyebrow: string; title: string; subtitle: string; items: ({ date: string; title: string; text: string; image: Img | null; url: string } & Live)[] }
  contact: { eyebrow: string; title: string; subtitle: string; note: string }
  footer: { about: string }
  /** Extra text for the menu pages (/about, /services …), so they say more than the home page. Written by AI. */
  pages?: { intro: Partial<Record<SectionId, string>>; aboutMore: string[] }
  /** Pages added one at a time in the editor, with the agency's own text, at /<slug>. */
  customPages?: CustomPage[]
  /** Links left out of the header menu / the footer (the pages still exist). Keys: a section id ('about' …),
   *  'svc-pages' (the service pages under Services), 'blog', 'page:<slug>' (footer only; the header uses inMenu),
   *  'svc-col' (the footer's Services column). */
  nav?: { hideHeader: string[]; hideFooter: string[] }
  /** The Policies page (policy.ts), empty until some are added */
  policies?: { title: string; body: string }[]
  /** One policy saved before there could be several */
  policy?: { title: string; body: string }
}

export interface CustomPage {
  slug: string
  title: string
  /** Text as given: paragraphs (blank line), "## " subheadings, "- " bullets */
  body: string
  image: Img | null
  inMenu: boolean
}

/** Changed by hand on a card that comes from the Content Map. A field that isn't here follows the map. */
export interface CardEdit {
  title?: string
  text?: string
  image?: Img | null
}

/** A service card. Its page comes from the Content Map (Sync with website); details = the page text of websites made
 *  before that, at /services/<slug>. A card with neither has no page yet. */
export interface ServiceItem {
  title: string
  text: string
  image: Img | null
  details?: { intro: string; sections: { heading: string; body: string }[]; faqs: { q: string; a: string }[] }
}

/** Extra page text written by the site function ('pages'), merged into the content (existing text is kept). */
export interface PagesText {
  pages?: { intro: Partial<Record<SectionId, string>>; aboutMore: string[] }
}
export function mergePages(c: SiteContent, p: PagesText): SiteContent {
  return {
    ...c,
    ...(p.pages
      ? {
          pages: {
            intro: { ...p.pages.intro, ...(c.pages?.intro ?? {}) },
            aboutMore: c.pages?.aboutMore?.length ? c.pages.aboutMore : p.pages.aboutMore,
          },
        }
      : {}),
  }
}
/** The menu pages' text is still missing. Service pages aren't written here: they come from the Content Map. */
export const needsPages = (c: SiteContent) => !c.pages
