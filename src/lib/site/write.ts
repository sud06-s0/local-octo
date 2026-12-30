// src/lib/site/write.ts
// Writing the website's texts with AI, phase by phase (src/lib/ai.ts waits out the AI's limit per minute).
import { askAi } from '../ai'
import { mergePages, type PagesText, type SiteContent, type TemplateId } from './types'

type Step = (text: string) => void

/** Builds the content from Google and saves it (business_sites). */
export async function buildSite(businessId: string, template: TemplateId, onStep: Step) {
  const phase = <T>(text: string, body: Record<string, unknown>) => {
    onStep(text)
    return askAi<T>('site', { action: 'build', businessId, template, ...body }, (left) => onStep(left ? `Waiting for the AI’s limit per minute, goes on in ${left} s` : text))
  }
  const one = await phase<{ home?: unknown; content?: SiteContent }>('Step 1 of 2: writing the top, about and services', {})
  if (!one.content) await phase<{ content: SiteContent }>('Step 2 of 2: writing the other sections', { home: one.home })
}

/** The longer page text (page intros, more About). put = show and save it. Service pages come from the Content Map. */
export async function writePageText(businessId: string, get: () => SiteContent, put: (c: SiteContent) => void | Promise<void>, onStep: Step) {
  const step = 'Writing page text…'
  onStep(step)
  const { pages } = await askAi<{ pages: PagesText }>('site', { action: 'pages', businessId, content: get() }, (left) => onStep(left ? `Page text: AI limit per minute, goes on in ${left} s` : step))
  await put(mergePages(get(), pages))
}
