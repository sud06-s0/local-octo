// src/components/site/SiteBuilder.tsx
// "AI website" card on Website & AI SEO: pick one of 5 templates, build the site from the Google Business Profile,
// then open the editor. Rebuild replaces the content with a fresh build. Publish & the client's domain: HostingPanel.

import { useEffect, useRef, useState } from 'react'
import { Check, Download, LayoutTemplate, Loader2, PencilRuler, RefreshCw, Sparkles } from 'lucide-react'
import { Button, Card } from '../ui/primitives'
import { useToast } from '../ui/Toast'
import { askAi } from '../../lib/ai'
import { db, isLive } from '../../lib/supabase'
import { THEMES, TEMPLATE_IDS } from '../../lib/site/themes'
import { renderSite } from '../../lib/site/render'
import type { SiteContent, TemplateId } from '../../lib/site/types'
import { SiteEditor } from './SiteEditor'
import { HostingPanel } from './HostingPanel'
import { cn } from '../../lib/utils'

const fmt = (d: string) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

function Swatch({ id }: { id: TemplateId }) {
  const t = THEMES[id]
  return (
    <div className="overflow-hidden rounded-lg ring-1 ring-black/10" style={{ background: t.bg }} aria-hidden>
      <div className="flex items-center justify-between px-2.5 py-1.5" style={{ background: t.headerStyle === 'dark' ? '#0f1115' : t.surface, borderBottom: `1px solid ${t.line}` }}>
        <span className="h-1.5 w-10 rounded" style={{ background: t.text, opacity: 0.7 }} />
        <span className="h-3 w-8 rounded-full" style={{ background: t.primary }} />
      </div>
      {t.heroLayout === 'overlay' ? (
        <div className="relative h-20" style={{ background: `linear-gradient(90deg,#000c,#0004), linear-gradient(135deg,${t.accent},${t.primary})` }}>
          <div className="absolute bottom-3 left-3 space-y-1">
            <span className="block h-2.5 w-24 rounded" style={{ background: '#fff' }} />
            <span className="block h-2.5 w-16 rounded" style={{ background: '#fff' }} />
            <span className="block h-3 w-10 rounded" style={{ background: t.primary }} />
          </div>
        </div>
      ) : t.heroLayout === 'split' ? (
        <div className="flex h-20 items-center gap-2 px-2.5">
          <div className="flex-1 space-y-1">
            <span className="block h-2.5 w-full rounded" style={{ background: t.text }} />
            <span className="block h-2.5 w-3/4 rounded" style={{ background: t.text }} />
            <span className="block h-3 w-10 rounded-full" style={{ background: t.primary }} />
          </div>
          <span className="h-16 w-16 shrink-0" style={{ background: `linear-gradient(135deg,${t.accent},${t.primary})`, borderRadius: id === 'warm' ? '28px 6px 28px 6px' : t.radius / 2 }} />
        </div>
      ) : (
        <div className="flex h-20 flex-col items-center justify-center gap-1 px-2.5">
          {t.heroLayout === 'stacked' && <span className="h-6 w-full" style={{ background: `linear-gradient(135deg,${t.accent},${t.primary})` }} />}
          <span className="block h-2.5 w-28 rounded" style={{ background: t.text }} />
          <span className="block h-2 w-20 rounded" style={{ background: t.muted, opacity: 0.6 }} />
          <span className="block h-3 w-10 rounded-full" style={{ background: t.primary }} />
        </div>
      )}
    </div>
  )
}

export function SiteBuilder({ businessId }: { businessId: string }) {
  const toast = useToast()
  const [site, setSite] = useState<{ content: SiteContent; built_at: string; updated_at: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [template, setTemplate] = useState<TemplateId>('warm')
  const [building, setBuilding] = useState(false)
  const [phase, setPhase] = useState('') // what the AI is doing now
  const [editing, setEditing] = useState(false)
  const [picking, setPicking] = useState(false)

  const load = async () => {
    const { data, error } = await db().from('business_sites').select('content, built_at, updated_at').eq('business_id', businessId).maybeSingle()
    if (error && !error.message.includes('business_sites')) toast(error.message, 'error')
    setSite(data as typeof site)
    if (data?.content?.template) setTemplate(data.content.template)
    setLoading(false)
  }
  useEffect(() => {
    setLoading(true)
    setSite(null)
    void load()
  }, [businessId]) // eslint-disable-line react-hooks/exhaustive-deps

  // Up to 4 service articles (one per website service), written once in the background after the site is built
  // (or the first time the editor opens for a site built before this existed). The function skips done ones.
  const blogsRunning = useRef(false)
  const writeServiceBlogs = async () => {
    if (blogsRunning.current || !isLive) return
    blogsRunning.current = true
    try {
      for (let i = 0; i < 4; i++) {
        const r = await askAi<{ done?: boolean; post?: { title: string }; left?: number }>('site', { action: 'service-blog', businessId })
        if (r.done || !r.post) break
        toast(`Blog article written: ${r.post.title}`)
        if (!r.left) break
      }
    } catch (e) {
      toast(e instanceof Error ? `Service articles: ${e.message}` : 'Could not write the service articles', 'error')
    } finally {
      blogsRunning.current = false
    }
  }
  useEffect(() => {
    if (editing) void writeServiceBlogs()
  }, [editing]) // eslint-disable-line react-hooks/exhaustive-deps

  const build = async () => {
    if (site && !window.confirm('Build again from Google? This replaces the current website content (your edits will be lost).')) return
    setBuilding(true)
    try {
      const wait = (text: string) => (left: number) => setPhase(left ? `Waiting for the AI’s limit per minute, goes on in ${left} s` : text)
      // In phases, because the AI may write only so much a minute; the longer page text follows in the editor
      setPhase('Step 1 of 2: writing the top, about and services')
      const one = await askAi<{ home?: unknown; content?: SiteContent }>('site', { action: 'build', businessId, template }, wait('Step 1 of 2: writing the top, about and services'))
      if (!one.content) {
        setPhase('Step 2 of 2: writing the other sections')
        await askAi<{ content: SiteContent }>('site', { action: 'build', businessId, template, home: one.home }, wait('Step 2 of 2: writing the other sections'))
      }
      await load()
      setPicking(false)
      setEditing(true)
      toast('Website built — check it and make any changes')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not build the website', 'error')
    } finally {
      setBuilding(false)
      setPhase('')
    }
  }

  const download = () => {
    if (!site) return
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([renderSite(site.content)], { type: 'text/html' }))
    a.download = 'index.html'
    a.click()
  }

  return (
    <Card className="mb-6 p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 font-medium text-ink">
            <LayoutTemplate className="size-5 text-brand-700" /> AI website
          </p>
          <p className="text-sm text-muted">A complete, mobile-friendly website built from the Google Business Profile — photos, services, hours, reviews and posts — ready to edit.</p>
        </div>
        {site && !picking && (
          <div className="flex flex-wrap gap-2">
            <Button icon={PencilRuler} onClick={() => setEditing(true)}>
              Open editor
            </Button>
            <Button variant="outline" icon={Download} onClick={download}>
              HTML
            </Button>
            <Button variant="outline" icon={RefreshCw} onClick={() => setPicking(true)}>
              Rebuild
            </Button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="flex h-24 items-center justify-center">
          <Loader2 className="size-5 animate-spin text-brand-700" />
        </div>
      ) : site && !picking ? (
        <p className="text-sm text-muted">
          Template <b className="text-ink">{THEMES[site.content.template]?.name}</b> · built {fmt(site.built_at)} · last edited {fmt(site.updated_at)}
          <br />
          Gallery, Reviews, News, FAQs and the service pages update by themselves every hour from Google and the Content Map. What you edited or deleted stays that way.
        </p>
      ) : (
        <>
          <p className="mb-3 text-sm font-medium text-ink">Choose a template</p>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {TEMPLATE_IDS.map((id) => (
              <button
                key={id}
                onClick={() => setTemplate(id)}
                className={cn('rounded-xl p-2.5 text-left ring-1 transition', template === id ? 'bg-brand-50 ring-2 ring-brand-600' : 'ring-line hover:ring-brand-300')}
              >
                <Swatch id={id} />
                <p className="mt-2 flex items-center gap-1 text-sm font-semibold text-ink">
                  {THEMES[id].name} {template === id && <Check className="size-4 text-brand-700" />}
                </p>
                <p className="mt-0.5 text-xs leading-snug text-muted">{THEMES[id].blurb}</p>
              </button>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            {site && (
              <Button variant="outline" onClick={() => setPicking(false)} disabled={building}>
                Cancel
              </Button>
            )}
            <Button icon={building ? Loader2 : Sparkles} onClick={build} disabled={building}>
              {building ? 'Building the website…' : site ? 'Rebuild website' : 'Build website'}
            </Button>
          </div>
          {building && phase && <p className="mt-2 text-right text-sm font-medium text-ink">{phase}. Keep this page open.</p>}
          <p className="mt-2 text-right text-xs text-muted">You can switch templates any time in the editor without rebuilding.</p>
        </>
      )}

      {site && !picking && !loading && <HostingPanel businessId={businessId} />}

      {editing && site && (
        <SiteEditor
          businessId={businessId}
          initial={site.content}
          onClose={() => {
            setEditing(false)
            void load()
          }}
        />
      )}
    </Card>
  )
}
