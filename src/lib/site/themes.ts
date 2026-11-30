// src/lib/site/themes.ts
// The 5 website templates: colours, fonts and layout choices used by render.ts.

import type { TemplateId } from './types'

export interface Theme {
  id: TemplateId
  name: string
  blurb: string
  fonts: string // Google Fonts family query
  heading: string
  body: string
  bg: string
  alt: string // alternate section background
  surface: string // cards
  text: string
  muted: string
  primary: string
  onPrimary: string
  accent: string
  line: string
  radius: number
  heroLayout: 'split' | 'overlay' | 'centered' | 'stacked'
  headerStyle: 'light' | 'dark' | 'transparent'
  headingWeight: number
  eyebrowCase: 'upper' | 'none'
  shadow: string
  dark: boolean
}

export const THEMES: Record<TemplateId, Theme> = {
  warm: {
    id: 'warm',
    name: 'Warm Classic',
    blurb: 'Cream and earthy brown with serif headings. Calm and trustworthy, great for schools and clinics.',
    fonts: 'family=Libre+Baskerville:wght@400;700&family=Ubuntu:wght@400;500;700',
    heading: "'Libre Baskerville', Georgia, serif",
    body: "'Ubuntu', system-ui, sans-serif",
    bg: '#fdfaf3',
    alt: '#f8f1e6',
    surface: '#fffdf8',
    text: '#26301f',
    muted: '#626855',
    primary: '#8a4b23',
    onPrimary: '#ffffff',
    accent: '#3f5a3a',
    line: '#eadfcc',
    radius: 22,
    heroLayout: 'split',
    headerStyle: 'light',
    headingWeight: 700,
    eyebrowCase: 'upper',
    shadow: '0 10px 30px rgba(60,40,10,.08)',
    dark: false,
  },
  modern: {
    id: 'modern',
    name: 'Modern Clean',
    blurb: 'Crisp white with a bold blue accent and rounded cards. Clear and professional for any business.',
    fonts: 'family=Plus+Jakarta+Sans:wght@500;700;800&family=Inter:wght@400;500;600',
    heading: "'Plus Jakarta Sans', system-ui, sans-serif",
    body: "'Inter', system-ui, sans-serif",
    bg: '#ffffff',
    alt: '#f5f7fb',
    surface: '#ffffff',
    text: '#111827',
    muted: '#4b5563',
    primary: '#2563eb',
    onPrimary: '#ffffff',
    accent: '#0ea5e9',
    line: '#e5e7eb',
    radius: 16,
    heroLayout: 'split',
    headerStyle: 'light',
    headingWeight: 800,
    eyebrowCase: 'upper',
    shadow: '0 12px 32px rgba(17,24,39,.08)',
    dark: false,
  },
  bold: {
    id: 'bold',
    name: 'Bold Night',
    blurb: 'Dark, high-contrast with a bright yellow accent and a full-photo hero. Stands out for gyms, salons and restaurants.',
    fonts: 'family=Archivo:wght@500;700;900&family=Inter:wght@400;500;600',
    heading: "'Archivo', system-ui, sans-serif",
    body: "'Inter', system-ui, sans-serif",
    bg: '#0f1115',
    alt: '#151922',
    surface: '#1b2029',
    text: '#f4f4f5',
    muted: '#b4b8c2',
    primary: '#facc15',
    onPrimary: '#111111',
    accent: '#38bdf8',
    line: '#2a303b',
    radius: 14,
    heroLayout: 'overlay',
    headerStyle: 'dark',
    headingWeight: 900,
    eyebrowCase: 'upper',
    shadow: '0 12px 30px rgba(0,0,0,.35)',
    dark: true,
  },
  fresh: {
    id: 'fresh',
    name: 'Fresh Green',
    blurb: 'Light mint with friendly rounded type and a centred hero. Warm and welcoming for kids, nature and wellness.',
    fonts: 'family=Poppins:wght@500;600;700&family=Nunito:wght@400;600;700',
    heading: "'Poppins', system-ui, sans-serif",
    body: "'Nunito', system-ui, sans-serif",
    bg: '#f4fbf6',
    alt: '#e9f6ee',
    surface: '#ffffff',
    text: '#12321f',
    muted: '#4a6656',
    primary: '#15803d',
    onPrimary: '#ffffff',
    accent: '#f59e0b',
    line: '#d3eadb',
    radius: 28,
    heroLayout: 'centered',
    headerStyle: 'light',
    headingWeight: 700,
    eyebrowCase: 'none',
    shadow: '0 14px 34px rgba(21,128,61,.10)',
    dark: false,
  },
  elegant: {
    id: 'elegant',
    name: 'Minimal Elegant',
    blurb: 'Black, white and gold with large serif type and thin lines. Premium feel for boutiques, studios and consultants.',
    fonts: 'family=Playfair+Display:wght@500;700&family=Lato:wght@400;700',
    heading: "'Playfair Display', Georgia, serif",
    body: "'Lato', system-ui, sans-serif",
    bg: '#fbfaf7',
    alt: '#f3f1ec',
    surface: '#ffffff',
    text: '#141414',
    muted: '#5c5a55',
    primary: '#141414',
    onPrimary: '#ffffff',
    accent: '#b08d57',
    line: '#e4e0d7',
    radius: 4,
    heroLayout: 'stacked',
    headerStyle: 'light',
    headingWeight: 500,
    eyebrowCase: 'upper',
    shadow: 'none',
    dark: false,
  },
}

export const TEMPLATE_IDS = Object.keys(THEMES) as TemplateId[]
