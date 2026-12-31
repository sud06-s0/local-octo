// src/components/site/ServiceCardsEditor.tsx
// "Edit yourself" of the Services section once the website is synced from the Content Map: the cards as the website shows
// them. What is changed here stays after the next sync; everything else keeps following the Content Map.

import { ArrowDown, ArrowUp } from 'lucide-react'
import { editCard, serviceCards, type ServiceLink } from '../../lib/site/services'
import type { Img, SiteContent } from '../../lib/site/types'
import { FieldEditor } from './FieldEditor'

export function ServiceCardsEditor({ content, links, library, onChange }: { content: SiteContent; links: ServiceLink[]; library: Img[]; onChange: (c: SiteContent) => void }) {
  const { eyebrow, title, subtitle, cards: edits } = content.services
  const cards = serviceCards(content, links)
  const move = (k: number, d: number) => {
    const order = cards.map((l) => l.map?.slug ?? '')
    ;[order[k], order[k + d]] = [order[k + d], order[k]]
    onChange({ ...content, services: { ...content.services, cardOrder: order } })
  }
  const follow = (slug: string) => {
    const { [slug]: _old, ...rest } = edits ?? {}
    onChange({ ...content, services: { ...content.services, cards: rest } })
  }
  return (
    <div className="space-y-3">
      <FieldEditor value={{ eyebrow, title, subtitle }} library={library} onChange={(v) => onChange({ ...content, services: { ...content.services, ...v } })} />
      <div>
        <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">Service cards</p>
        <p className="mb-2 text-sm text-muted">They come from the Content Map. What you change here stays after a sync. Add or remove services in the Content Map.</p>
        <div className="space-y-2">
          {cards.map((l, k) => {
            const slug = l.map?.slug
            if (!slug) return null
            const edit = edits?.[slug]
            return (
              <div key={slug} className="rounded-lg border border-line bg-canvas/60 p-2.5">
                <div className="flex items-start gap-1.5">
                  <div className="min-w-0 flex-1">
                    <FieldEditor
                      value={{ title: edit?.title ?? l.title, text: l.text, image: l.image }}
                      library={library}
                      onChange={(v) => onChange(editCard(content, links, slug, v))}
                    />
                    {edit && (
                      <button type="button" onClick={() => follow(slug)} className="mt-2 text-sm font-medium text-brand-800 hover:underline">
                        Use the Content Map's text and photo again
                      </button>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-col">
                    <button type="button" disabled={k === 0} onClick={() => move(k, -1)} aria-label="Move up" className="rounded p-1 text-muted hover:text-ink disabled:opacity-30">
                      <ArrowUp className="size-3.5" />
                    </button>
                    <button type="button" disabled={k === cards.length - 1} onClick={() => move(k, 1)} aria-label="Move down" className="rounded p-1 text-muted hover:text-ink disabled:opacity-30">
                      <ArrowDown className="size-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
