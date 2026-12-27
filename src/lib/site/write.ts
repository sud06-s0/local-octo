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

/** The longer page text (services, page intros, more About), a few services at a time. put = show and save each part. */
export async function writePageText(businessId: string, get: () => SiteContent, put: (c: SiteContent) => void | Promise<void>, onStep: Step) {
  const total = Math.max(1, Math.ceil(get().services.items.filter((x) => !x.details?.intro).length / 2) + 1)
  const skip: string[] = []
  for (let n = 1; n <= 20; n++) {
    const at = `${Math.min(n, total)} of ${total}`
    const step = `Writing page text ${at}…`
    onStep(step)
    const { pages } = await askAi<{ pages: PagesText & { tried?: string[]; more?: boolean } }>('site', { action: 'pages', businessId, content: get(), skip }, (left) => onStep(left ? `Page text ${at}: AI limit per minute, goes on in ${left} s` : step))
    await put(mergePages(get(), pages))
    skip.push(...(pages.tried ?? []))
    if (!pages.more) break
  }
}
