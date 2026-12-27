// src/components/website/WebsiteCodes.tsx
// A client's own website: a code to paste for each page (About, Services, every service, Service areas, Latest updates,
// Contact, Policies, pages added in the editor) and for each widget (FAQ, Reviews, Gallery, Blog), each with a live
// demo. The pages show the business's website content (business_sites, same texts and hourly updates as a Local Octo
// website, not published anywhere); widget-data serves them, public/widget.js shows them.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, CheckCircle2, Copy, Loader2, Monitor, PencilRuler, Smartphone, Sparkles } from 'lucide-react'
import { Button, Card } from '../ui/primitives'
import { useToast } from '../ui/Toast'
import { db, functionsBase, invokeFn } from '../../lib/supabase'
import { pageCodes, pageOfCode, type PageCode } from '../../lib/site/pageCodes'
import { renderPart, type ServicePage } from '../../lib/site/render'
import type { MapPage } from '../../lib/site/services'
import { needsPages, type SiteContent } from '../../lib/site/types'
import { buildSite, writePageText } from '../../lib/site/write'
import { cn } from '../../lib/utils'
import { SiteEditor } from '../site/SiteEditor'
import { policiesOf, POLICY_SLUG } from '../../lib/site/policy'
import { PolicyModal } from '../site/PolicyModal'
import { CodeDemo } from './CodeDemo'
import { EnquiryInbox } from './EnquiryInbox'
import { WidgetStatus, widgetState, type WidgetRow } from './WidgetStatus'

const SITE = typeof window !== 'undefined' ? window.location.origin : ''
const WIDGETS = [
  { id: 'faq', label: 'FAQ' },
  { id: 'reviews', label: 'Reviews' },
  { id: 'gallery', label: 'Gallery' },
  { id: 'blog', label: 'Blog' },
] as const

function CopyLine({ label, text }: { label: string; text: string }) {
  const [done, setDone] = useState(false)
  if (!text) return null
  return (
    <div className="flex items-start justify-between gap-3 py-2">
      <p className="min-w-0 text-[15px] text-ink">
        <span className="block text-[13px] font-medium text-ink/70">{label}</span>
        {text}
      </p>
      <Button
        size="sm"
        variant="outline"
        icon={done ? Check : Copy}
        onClick={() =>
          navigator.clipboard
            .writeText(text)
            .then(() => setDone(true))
            .then(() => setTimeout(() => setDone(false), 1500))
            .catch(() => window.prompt('Copy', text))
        }
      >
        {done ? 'Copied' : 'Copy'}
      </Button>
    </div>
  )
}

export function WebsiteCodes({
  businessId,
  name,
  publicKey,
  rows,
  onRow,
  onEditWidget,
}: {
  businessId: string
  name: string
  publicKey: string
  rows: WidgetRow[]
  onRow: (r: WidgetRow) => void
  onEditWidget: (id: 'faq' | 'reviews' | 'gallery' | 'blog') => void
}) {
  const toast = useToast()
  const [content, setContent] = useState<SiteContent | null>(null)
  const [loading, setLoading] = useState(true)
  const [svc, setSvc] = useState<{ maps: MapPage[]; data: Record<string, ServicePage> }>({ maps: [], data: {} })
  const [step, setStep] = useState('')
  const [editing, setEditing] = useState(false)
  const [policyOpen, setPolicyOpen] = useState(false)
  const [phone, setPhone] = useState(false)
  const [siteFont, setSiteFont] = useState(false)
  const [picked, setPicked] = useState('faq') // a widget, or 'page:<path>'
  const [copied, setCopied] = useState(false)
  const contentRef = useRef<SiteContent | null>(null)
  contentRef.current = content

  const load = useCallback(async () => {
    const read = async () => {
      const { data } = await db().from('business_sites').select('content').eq('business_id', businessId).maybeSingle()
      const c = (data?.content as SiteContent | undefined) ?? null
      contentRef.current = c
      setContent(c)
      return c
    }
    const c = await read()
    setLoading(false)
    if (!c) return
    // Updates it from Google and the Content Map, and gives what the service pages add
    const r = await invokeFn<{ maps?: MapPage[]; data?: Record<string, ServicePage> }>('hosting', { action: 'service-data', businessId }).catch(() => null)
    if (r?.maps && r.data) setSvc({ maps: r.maps, data: r.data })
    await read()
  }, [businessId])
  useEffect(() => {
    void load()
    void db()
      .from('businesses')
      .select('widget_settings')
      .eq('id', businessId)
      .maybeSingle()
      .then(({ data }) => setSiteFont((data?.widget_settings as { pages?: { font?: string } } | null)?.pages?.font === 'site'))
  }, [load, businessId])

  const write = async () => {
    try {
      if (!contentRef.current) {
        await buildSite(businessId, 'modern', (t) => setStep(`${t}. Keep this page open.`))
        await load()
        setPicked('page:about')
      }
      const c = contentRef.current as SiteContent | null
      if (c && needsPages(c))
        await writePageText(
          businessId,
          () => contentRef.current!,
          async (next) => {
            contentRef.current = next
            setContent(next)
            const { error } = await db().from('business_sites').update({ content: next, updated_at: new Date().toISOString() }).eq('business_id', businessId)
            if (error) throw new Error(error.message)
          },
          setStep,
        )
      toast('Pages written: check each demo, then copy its code')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not write the pages', 'error')
    } finally {
      setStep('')
    }
  }

  const savePolicies = async (policies: { title: string; body: string }[]) => {
    // Fresh read: the hourly update may have changed the rest
    const { data } = await db().from('business_sites').select('content').eq('business_id', businessId).maybeSingle()
    const next = { ...((data?.content as SiteContent | undefined) ?? content!), policies }
    const { error } = await db().from('business_sites').update({ content: next, updated_at: new Date().toISOString() }).eq('business_id', businessId)
    if (error) return toast(error.message, 'error')
    setContent(next)
    setPolicyOpen(false)
    toast('Policies saved')
  }

  const saveFont = async (on: boolean) => {
    setSiteFont(on)
    // Fresh read so nothing else in widget_settings is lost
    const { data } = await db().from('businesses').select('widget_settings').eq('id', businessId).maybeSingle()
    const ws = (data?.widget_settings as Record<string, unknown>) ?? {}
    const { error } = await db().from('businesses').update({ widget_settings: { ...ws, pages: { ...((ws.pages as object) ?? {}), font: on ? 'site' : 'theme' } } }).eq('id', businessId)
    if (error) toast(error.message, 'error')
  }

  const codes = useMemo(() => (content ? pageCodes(content, svc.maps) : []), [content, svc.maps])
  const path = picked.startsWith('page:') ? picked.slice(5) : ''
  const code: PageCode | undefined = codes.find((c) => c.path === path)
  const part = useMemo(() => {
    if (!content || !code) return undefined
    const at = pageOfCode(content, svc.maps, code.path)
    if (!at) return undefined
    const page = at.link && at.page.kind === 'service' ? { ...at.page, page: svc.data[at.link.href] ?? null } : at.page
    // In the demo every link shows; on the website a link shows once the page it leads to has its code too
    const all = new Proxy({}, { get: () => '#', has: () => true }) as Record<string, string>
    return renderPart(content, { page, services: svc.maps, siteFont, links: all })
  }, [content, code, svc, siteFont])
  const widget = WIDGETS.find((x) => x.id === picked) ?? (code ? undefined : WIDGETS[0])
  const id = widget ? widget.id : `page:${code!.path}`
  const label = widget ? widget.label : code!.label
  const embed = `<div data-localocto="${widget ? widget.id : 'page'}"${widget ? '' : ` data-page="${code!.path}"`} data-key="${publicKey}"></div>\n<script src="${SITE}/widget.js" data-api="${functionsBase}/widget-data" async></script>`
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(embed)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      window.prompt('Copy this code', embed)
    }
  }

  const item = (key: string, text: string) => {
    const ok = widgetState(rows.find((r) => r.widget === key)).tone === 'ok'
    return (
      <button
        key={key}
        onClick={() => setPicked(key)}
        aria-pressed={id === key}
        className={cn('flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[15px]', id === key ? 'bg-brand-50 font-semibold text-brand-900' : 'text-ink hover:bg-canvas')}
      >
        <span className="min-w-0 truncate">{text}</span>
        {ok && <CheckCircle2 className="size-4 shrink-0 text-emerald-700" aria-label="On their website" />}
      </button>
    )
  }
  const group = (title: string, inner: React.ReactNode) => (
    <div>
      <p className="px-3 pb-1 text-[13px] font-semibold text-ink/70">{title}</p>
      {inner}
    </div>
  )
  const pages = codes.filter((c) => c.group === 'pages')
  const services = codes.filter((c) => c.group === 'services')

  if (editing && content)
    return (
      <SiteEditor
        businessId={businessId}
        initial={content}
        onClose={() => {
          setEditing(false)
          void load()
        }}
      />
    )

  return (
    <Card className="mb-6 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h2 className="text-lg font-semibold text-ink">Codes for their website</h2>
          <p className="mt-1 text-[15px] text-ink/80">Each page and widget has its own code. Pick one, check the live demo, then paste the code on their website. After that it updates by itself.</p>
        </div>
        {content && (
          <Button variant="outline" icon={PencilRuler} disabled={!!step} onClick={() => setEditing(true)}>
            Edit text and look
          </Button>
        )}
      </div>

      {!loading && (!content || needsPages(content) || step) && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-brand-50 p-4 ring-1 ring-brand-100">
          <p className="max-w-xl text-[15px] text-ink" role="status">
            {step || (content ? 'The longer page text is not written yet.' : 'The page codes need their text first. It is written from the Google profile, photos, reviews and Content Map.')}
          </p>
          <Button icon={step ? Loader2 : Sparkles} disabled={!!step} onClick={write}>
            {step ? 'Writing…' : content ? 'Write the page text' : 'Write the pages'}
          </Button>
        </div>
      )}

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-brand-700" />
        </div>
      ) : (
        <div className="mt-5 grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
          <nav className="space-y-4" aria-label="Codes">
            {pages.length > 0 && group('Pages', pages.map((c) => item(`page:${c.path}`, c.label)))}
            {services.length > 0 && group('Service pages', services.map((c) => item(`page:${c.path}`, c.label)))}
            {group('Widgets', WIDGETS.map((w) => item(w.id, w.label)))}
          </nav>

          <div className="min-w-0">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-[17px] font-semibold text-ink">{label}: live demo</h3>
              <div className="inline-flex rounded-lg border border-line p-0.5">
                {([false, true] as const).map((p) => (
                  <button key={String(p)} onClick={() => setPhone(p)} aria-pressed={phone === p} className={cn('flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[14px] font-medium', phone === p ? 'bg-brand-50 text-brand-900' : 'text-ink/70 hover:text-ink')}>
                    {p ? <Smartphone className="size-4" /> : <Monitor className="size-4" />}
                    {p ? 'Phone' : 'Desktop'}
                  </button>
                ))}
              </div>
            </div>
            {path === POLICY_SLUG && content && (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-brand-50 px-4 py-3 ring-1 ring-brand-100">
                <p className="text-[15px] text-ink">{policiesOf(content).length ? `${policiesOf(content).length} on this page` : 'This page is empty. Add your policies here.'}</p>
                <Button size="sm" icon={PencilRuler} disabled={!!step} onClick={() => setPolicyOpen(true)}>
                  {policiesOf(content).length ? 'Edit policies' : 'Add policies'}
                </Button>
              </div>
            )}
            <CodeDemo name={name} widget={id} publicKey={publicKey} part={part} phone={phone} />
            {widget ? (
              <button onClick={() => onEditWidget(widget.id)} className="mt-2 text-[14px] font-medium text-brand-800 hover:underline">
                Change its content and colours
              </button>
            ) : (
              <label className="mt-3 flex cursor-pointer items-center gap-2 text-[15px] text-ink">
                <input type="checkbox" checked={siteFont} onChange={(e) => void saveFont(e.target.checked)} className="size-4 accent-[var(--color-brand-700)]" />
                Use their website’s own font on all page codes
              </label>
            )}

            <div className="mt-5 border-t border-line pt-5">
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-[16px] font-semibold text-ink">Code</p>
                <Button icon={copied ? Check : Copy} onClick={copy}>
                  {copied ? 'Copied' : 'Copy code'}
                </Button>
              </div>
              <p className="mb-2 text-[15px] text-ink/80">
                {widget && widget.id !== 'blog' ? 'Paste it where the widget should show.' : `Create a page called “${label}” on their website, paste the code on it and add the page to the menu.`} Works on WordPress, Shopify, Wix and plain HTML.
              </p>
              <pre className="overflow-x-auto rounded-lg bg-canvas p-3 text-[13px] text-ink">{embed}</pre>
              {part && (
                <div className="mt-3 divide-y divide-line">
                  <CopyLine label="Google title (put it in the page’s settings)" text={part.title} />
                  <CopyLine label="Google description" text={part.description} />
                </div>
              )}
              <WidgetStatus key={id} businessId={businessId} widget={id} row={rows.find((r) => r.widget === id)} onChange={onRow} />
            </div>
            {policyOpen && content && <PolicyModal policies={policiesOf(content)} onClose={() => setPolicyOpen(false)} onSave={savePolicies} />}
            {path === 'contact' && <EnquiryInbox businessId={businessId} />}
          </div>
        </div>
      )}
    </Card>
  )
}
