// src/components/site/SiteEditor.tsx
// Full-screen website editor: live preview (desktop / mobile), click "Edit …" on any section, then change it with AI
// ("describe the change", this section or the whole site) or directly (text, lists, photos from the library).
// Undo / Redo, template + colour, section order and visibility, SEO title and description. Saves automatically.
// Page picker: the home page, each menu item's own page (/about, /services …), each service's page (/services/<slug>)
// pages added here one at a time ("Add page": title, your own text, a photo, in the menu or not — /<slug>)
// the Policies page, services that are only in the Content Map (map:<slug>), and the blog (articles from blog_posts).
// The website also updates by itself (hosting live-sync): updates made while it is open here are merged before saving. When the menu pages' extra text is missing, it is written on open (site 'pages').
// Links clicked in the preview open the matching page here.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Check, Download, Eye, EyeOff, FilePlus2, Loader2, Monitor, Pencil, Redo2, Smartphone, Sparkles, Trash2, Undo2, X } from 'lucide-react'
import { Button, Checkbox, Input, Label, Textarea } from '../ui/primitives'
import { Modal } from '../ui/Modal'
import { useToast } from '../ui/Toast'
import { askAi } from '../../lib/ai'
import { db, invokeFn, isLive } from '../../lib/supabase'
import { NAV_DEFAULT, PAGE_SLUG, customSlug, renderSite, sectionForPath, serviceIndexForPath, serviceSlugs, type BlogArticle, type BlogCard, type ServicePage, type SitePage } from '../../lib/site/render'
import { THEMES, TEMPLATE_IDS } from '../../lib/site/themes'
import { SECTION_LABELS, needsPages, type Img, type CustomPage, type SectionId, type SiteContent, type TemplateId } from '../../lib/site/types'
import { writePageText } from '../../lib/site/write'
import { mergeLive } from '../../lib/site/live'
import { hasPolicies, OLD_POLICY_SLUG, policiesOf, POLICY_LABEL, POLICY_SLUG, policyTaken } from '../../lib/site/policy'
import { PolicyModal } from './PolicyModal'
import { editCard, serviceCards, serviceLinks, type MapPage } from '../../lib/site/services'
import { FieldEditor, ImagePicker } from './FieldEditor'
import { ServiceCardsEditor } from './ServiceCardsEditor'
import { cn } from '../../lib/utils'

type Target = SectionId | 'header' | 'footer'
// deno-lint-ignore no-explicit-any
type Any = any

function collectImgs(o: Any, out: Img[] = []): Img[] {
  if (Array.isArray(o)) o.forEach((v) => collectImgs(v, out))
  else if (o && typeof o === 'object') {
    if (typeof o.url === 'string' && 'alt' in o && !out.some((x) => x.url === o.url)) out.push({ url: o.url, alt: o.alt ?? '' })
    Object.values(o).forEach((v) => collectImgs(v, out))
  }
  return out
}

function partOf(c: SiteContent, t: Target): Any {
  if (t === 'header') return { name: c.brand.name, phone: c.brand.phone, logoUrl: c.brand.logoUrl, primary: c.brand.primary }
  if (t === 'footer') return { about: c.footer.about, email: c.brand.email, address: c.brand.address, hours: c.brand.hours, socials: c.brand.socials }
  return c[t]
}
function withPart(c: SiteContent, t: Target, v: Any): SiteContent {
  if (t === 'header') return { ...c, brand: { ...c.brand, name: v.name, phone: v.phone, logoUrl: v.logoUrl, primary: v.primary } }
  if (t === 'footer') return { ...c, footer: { about: v.about }, brand: { ...c.brand, email: v.email, address: v.address, hours: v.hours, socials: v.socials } }
  return { ...c, [t]: v }
}

export function SiteEditor({ businessId, initial, onClose }: { businessId: string; initial: SiteContent; onClose: () => void }) {
  const toast = useToast()
  const [content, setContent] = useState<SiteContent>(initial)
  const [past, setPast] = useState<SiteContent[]>([])
  const [future, setFuture] = useState<SiteContent[]>([])
  const [selected, setSelected] = useState<Target | null>(null)
  const [tab, setTab] = useState<'ai' | 'edit'>('ai')
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop')
  const [ai, setAi] = useState('')
  const [scope, setScope] = useState<'section' | 'all'>('section')
  const [aiBusy, setAiBusy] = useState(false)
  const [aiStep, setAiStep] = useState('')
  const [save, setSave] = useState<'saved' | 'saving' | 'error'>('saved')
  const [library, setLibrary] = useState<Img[]>([])
  const frame = useRef<HTMLIFrameElement>(null)
  const scrollY = useRef(0)
  const saveTimer = useRef<number | undefined>(undefined)
  // Which page the preview shows: 'home', a section id (its own page), 'blog' or 'post:<slug>'
  const [view, setView] = useState<string>('home')
  const [posts, setPosts] = useState<(BlogArticle & BlogCard)[]>([])
  useEffect(() => {
    if (!isLive) return
    db()
      .from('blog_posts')
      .select('slug, title, meta_description, excerpt, body, image_url, published_at')
      .eq('business_id', businessId)
      .order('published_at', { ascending: false })
      .limit(30)
      .then(({ data }) => setPosts((data ?? []) as (BlogArticle & BlogCard)[]))
  }, [businessId, view]) // fresh list when a page is opened (service articles are written in the background)
  // Service pages: what the Content Map, photos and reviews add to them (by address)
  const [svc, setSvc] = useState<{ maps: MapPage[]; data: Record<string, ServicePage> }>({ maps: [], data: {} })
  const [svcState, setSvcState] = useState<'loading' | 'ready' | 'failed'>(isLive ? 'loading' : 'ready')
  const links = useMemo(() => serviceCards(content, serviceLinks(content, svc.maps, serviceSlugs(content)).links), [content, svc.maps])
  // Synced from the Content Map: the cards are the map's, with what was changed on them here
  const synced = links.some((l) => l.map?.synced)
  const pageFor = useCallback(
    (v: string): SitePage => {
      if (v === 'blog') return { kind: 'blog', posts }
      if (v.startsWith('post:')) {
        const p = posts.find((x) => x.slug === v.slice(5))
        return p ? { kind: 'post', post: p } : { kind: 'blog', posts }
      }
      if (v.startsWith('page:')) {
        const slug = v.slice(5)
        return (content.customPages ?? []).some((p) => p.slug === slug) ? { kind: 'custom', slug } : { kind: 'home' }
      }
      if (v.startsWith('svc:')) {
        const i = Number(v.slice(4))
        const l = links.find((x) => x.index === i)
        return l ? { kind: 'service', index: i, page: svc.data[l.href] ?? null } : { kind: 'section', id: 'services' }
      }
      if (v.startsWith('map:')) {
        const l = links.find((x) => x.index < 0 && x.href === `/${v.slice(4)}`)
        return l ? { kind: 'service', index: -1, page: svc.data[l.href] ?? null } : { kind: 'section', id: 'services' }
      }
      if (v === 'policy') return { kind: 'policy' }
      if (v !== 'home' && v in PAGE_SLUG) return { kind: 'section', id: v as SectionId }
      return { kind: 'home' }
    },
    [posts, links, svc.data, content.customPages],
  )

  // Opening the editor updates the website from Google and the app (hosting 'service-data'); then those updates are shown
  const [updating, setUpdating] = useState(isLive)
  useEffect(() => {
    if (!isLive) return
    invokeFn<{ maps?: MapPage[]; data?: Record<string, ServicePage> }>('hosting', { action: 'service-data', businessId })
      .then((r) => {
        if (!r.maps || !r.data) throw new Error('No service data')
        setSvc({ maps: r.maps, data: r.data })
        setSvcState('ready')
      })
      .catch(() => setSvcState('failed')) // the preview then shows the website's own text only
      .then(() => db().from('business_sites').select('content, live_synced_at').eq('business_id', businessId).maybeSingle())
      .then(({ data }) => {
        if (!data || data.live_synced_at === syncedAt.current) return
        const server = data.content as SiteContent
        const base = baseRef.current
        if (JSON.stringify(server) !== JSON.stringify(base)) {
          setContent((c) => mergeLive(c, base, server))
          setPast((p) => p.map((c) => mergeLive(c, base, server)))
        }
        baseRef.current = server
        syncedAt.current = data.live_synced_at
      })
      .finally(() => setUpdating(false))
  }, [businessId])

  // Photo library for the image picker
  useEffect(() => {
    if (!isLive) return
    db()
      .from('business_photos')
      .select('url, seo_url, seo_description')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(120)
      .then(({ data }) => {
        const lib = (data ?? []).map((p: Any) => ({ url: p.seo_url || p.url, alt: p.seo_description || '' }))
        setLibrary(lib)
      })
  }, [businessId])
  const allImages = useMemo(() => {
    const out = [...library]
    for (const i of collectImgs(content)) if (!out.some((x) => x.url === i.url)) out.push(i)
    return out
  }, [library, content])

  const contentRef = useRef(content)
  contentRef.current = content
  // The saved website this editor started from, and when it last updated by itself (undefined = not known yet)
  const baseRef = useRef<SiteContent>(initial)
  const syncedAt = useRef<string | null | undefined>(undefined)
  const persist = useCallback(
    (next: SiteContent) => {
      window.clearTimeout(saveTimer.current)
      if (!isLive) return
      setSave('saving')
      saveTimer.current = window.setTimeout(async () => {
        // Updated by itself since it was opened here? Take those updates along
        const { data: now } = await db().from('business_sites').select('content, live_synced_at').eq('business_id', businessId).maybeSingle()
        if (now && now.live_synced_at !== syncedAt.current) {
          const server = now.content as SiteContent
          next = mergeLive(next, baseRef.current, server)
          // Typed on in the meantime: the next save carries both
          const latest = contentRef.current
          const base = baseRef.current
          setContent(mergeLive(latest, base, server))
          // Undo must not take the updates out again
          setPast((p) => p.map((c) => mergeLive(c, base, server)))
          setFuture((f) => f.map((c) => mergeLive(c, base, server)))
          baseRef.current = server
          syncedAt.current = now.live_synced_at
        }
        const { error } = await db().from('business_sites').update({ content: next, template: next.template, updated_at: new Date().toISOString() }).eq('business_id', businessId)
        if (!error) baseRef.current = next // what is saved now
        setSave(error ? 'error' : 'saved')
        if (error) toast(error.message, 'error')
      }, 700)
    },
    [businessId, toast],
  )

  // The menu pages' extra text (page intros, more About text): written once if missing
  const pagesRan = useRef(false)
  const [writingPages, setWritingPages] = useState(false)
  const [pagesStep, setPagesStep] = useState('')
  useEffect(() => {
    if (!isLive || pagesRan.current || !needsPages(initial)) return
    pagesRan.current = true
    setWritingPages(true)
    // Each part shows and is saved as soon as it is written
    writePageText(
      businessId,
      () => contentRef.current,
      (next) => {
        contentRef.current = next
        setContent(next)
        persist(next)
      },
      setPagesStep,
    )
      .then(() => toast('Page text written'))
      .catch((e) => toast(e instanceof Error ? `Page text: ${e.message}` : 'Could not write the page text', 'error'))
      .finally(() => setWritingPages(false))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Pages added here: the Content Map pages' addresses are taken too
  const [mapSlugs, setMapSlugs] = useState<string[]>([])
  useEffect(() => {
    if (!isLive) return
    db()
      .from('site_pages')
      .select('slug')
      .eq('business_id', businessId)
      .then(({ data }) => setMapSlugs((data ?? []).map((r: Any) => String(r.slug))))
  }, [businessId])
  const [policyOpen, setPolicyOpen] = useState(false)
  const [pageForm, setPageForm] = useState<(Omit<CustomPage, 'slug'> & { slug: string | null }) | null>(null)

  const change = useCallback(
    (next: SiteContent) => {
      setPast((p) => [...p.slice(-39), content])
      setFuture([])
      setContent(next)
      persist(next)
    },
    [content, persist],
  )
  const undo = () => {
    if (!past.length) return
    const prev = past[past.length - 1]
    setPast(past.slice(0, -1))
    setFuture([content, ...future])
    setContent(prev)
    persist(prev)
  }
  const redo = () => {
    if (!future.length) return
    const [next, ...rest] = future
    setFuture(rest)
    setPast([...past, content])
    setContent(next)
    persist(next)
  }

  // Preview HTML (debounced while typing)
  const [html, setHtml] = useState(() => renderSite(initial, { editable: true }))
  useEffect(() => {
    const t = window.setTimeout(() => setHtml(renderSite(content, { editable: true, page: pageFor(view), hasBlog: posts.length > 0, posts, services: svc.maps })), 250)
    return () => window.clearTimeout(t)
  }, [content, view, posts, pageFor, svc.maps])
  // A new page opens at the top
  useEffect(() => {
    scrollY.current = 0
  }, [view])

  const linksRef = useRef(links)
  linksRef.current = links
  // Messages from the preview: a section's "Edit" button was clicked
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return
      // A link in the preview: open that page
      if (e.data?.lo === 'nav') {
        const h = String(e.data.href ?? '').split('#')[0]
        const sec = sectionForPath(h)
        if (h === '/' || h === '') setView('home')
        else if (h.replace(/\/$/, '') === '/blog') setView('blog')
        else if (h.startsWith('/blog/')) setView(`post:${h.slice(6).replace(/\/$/, '')}`)
        else if ((contentRef.current.customPages ?? []).some((p) => `/${p.slug}` === h.replace(/\/$/, ''))) setView(`page:${h.replace(/^\/|\/$/g, '')}`)
        else if (serviceIndexForPath(contentRef.current, h) >= 0) setView(`svc:${serviceIndexForPath(contentRef.current, h)}`)
        else if (sec) setView(sec)
        else if ([`/${POLICY_SLUG}`, `/${OLD_POLICY_SLUG}`].includes(h.replace(/\/$/, '')) && !policyTaken(contentRef.current)) setView('policy')
        else {
          const l = linksRef.current.find((x) => x.href === h.replace(/\/$/, ''))
          if (l) setView(l.index >= 0 ? `svc:${l.index}` : `map:${l.href.slice(1)}`)
        }
        return
      }
      if (e.data?.lo !== 'select') return
      setSelected(e.data.section as Target)
      setScope('section')
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [])
  const highlight = useCallback((section: Target | null, scroll: boolean) => {
    frame.current?.contentWindow?.postMessage({ lo: 'highlight', section, scroll }, '*')
  }, [])
  useEffect(() => highlight(selected, false), [selected, highlight])

  const onLoad = () => {
    const w = frame.current?.contentWindow
    if (!w) return
    w.scrollTo(0, scrollY.current)
    w.addEventListener('scroll', () => (scrollY.current = w.scrollY), { passive: true })
    highlight(selected, false)
  }

  // Synced service cards: the AI gets what the cards show, and its changes are saved on those cards
  const mapLinks = (c: SiteContent) => serviceLinks(c, svc.maps, serviceSlugs(c)).links
  const cardsForAi = (c: SiteContent): SiteContent => {
    const { cards: _c, cardOrder: _o, ...head } = c.services
    return { ...c, services: { ...head, items: serviceCards(c, mapLinks(c)).map((l) => ({ slug: l.map?.slug, title: l.title, text: l.text, image: l.image })) } }
  }
  const cardsFromAi = (cur: SiteContent, sent: SiteContent, got: SiteContent): SiteContent['services'] => {
    const was = sent.services.items as Any[]
    const now = got.services.items as Any[]
    let next = cur
    for (const n of now) {
      const o = was.find((x) => x.slug && x.slug === n.slug)
      if (!o) continue
      const change = Object.fromEntries((['title', 'text', 'image'] as const).filter((k) => JSON.stringify(n[k]) !== JSON.stringify(o[k])).map((k) => [k, n[k]]))
      if (Object.keys(change).length) next = editCard(next, mapLinks(next), o.slug, change)
    }
    const { items: _i, cards: _c, cardOrder: _o, ...head } = got.services
    const order = now.map((x) => x.slug).filter(Boolean) as string[]
    const before = was.map((x) => x.slug) as string[]
    if (now.length !== was.length || order.length !== now.length) toast('Services are added and removed in the Content Map', 'error')
    return { ...next.services, ...head, ...(order.length === before.length && order.join() !== before.join() ? { cardOrder: order } : {}) }
  }

  const runAi = async () => {
    const instruction = ai.trim()
    if (!instruction) return
    setAiBusy(true)
    try {
      const target = scope === 'all' || !selected ? 'all' : selected
      const before = contentRef.current
      // Only what the AI changed goes in, so your own edits in the meantime stay
      const take = (sent: SiteContent, got: SiteContent) => {
        const cur = contentRef.current as Any
        const next = { ...cur }
        for (const k of Object.keys(got) as (keyof SiteContent)[]) if (JSON.stringify(got[k]) !== JSON.stringify(sent[k])) next[k] = k === 'services' && synced ? cardsFromAi(cur, sent, got) : got[k]
        contentRef.current = next
        setContent(next)
        persist(next)
      }
      const ask = async (t: string, label: string) => {
        setAiStep(label)
        const sent = synced ? cardsForAi(contentRef.current) : contentRef.current
        const r = await askAi<{ content: SiteContent; targets?: string[] }>('site', { action: 'edit', businessId, target: t, instruction, content: sent }, (left) => setAiStep(left ? `AI limit per minute, goes on in ${left} s` : label))
        take(sent, r.content)
        return r.targets ?? []
      }
      setPast((p) => [...p.slice(-39), before]) // one Undo for the whole change
      setFuture([])
      const parts = await ask(target, 'Updating…')
      // The whole site: part by part, each shown as soon as it is ready
      for (const [n, t] of parts.entries()) await ask(t, `Updating part ${n + 1} of ${parts.length}…`)
      setAi('')
      toast(target === 'all' ? 'Whole site updated' : `${SECTION_LABELS[target]} updated`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not update', 'error')
    } finally {
      setAiBusy(false)
      setAiStep('')
    }
  }

  const download = () => {
    const blob = new Blob([renderSite(content)], { type: 'text/html' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'index.html'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || (e.target as HTMLElement)?.closest('input,textarea')) return
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) (e.preventDefault(), undo())
      if (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey)) (e.preventDefault(), redo())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const moveSection = (id: SectionId, d: number) => {
    const order = [...content.order]
    const i = order.indexOf(id)
    const j = i + d
    if (j < 0 || j >= order.length) return
    ;[order[i], order[j]] = [order[j], order[i]]
    change({ ...content, order })
  }
  const toggleSection = (id: SectionId) => change({ ...content, hidden: content.hidden.includes(id) ? content.hidden.filter((x) => x !== id) : [...content.hidden, id] })

  const sectionName = selected ? SECTION_LABELS[selected] : ''

  // Pages added here
  const currentCustom = view.startsWith('page:') ? (content.customPages ?? []).find((p) => p.slug === view.slice(5)) : undefined
  const savePage = () => {
    if (!pageForm) return
    const title = pageForm.title.trim()
    if (!title) return toast('Give the page a title', 'error')
    const list = content.customPages ?? []
    const page: CustomPage = { slug: '', title, body: pageForm.body.trim(), image: pageForm.image, inMenu: pageForm.inMenu }
    if (pageForm.slug) {
      // Same address after an edit, so links keep working
      page.slug = pageForm.slug
      change({ ...content, customPages: list.map((p) => (p.slug === pageForm.slug ? page : p)) })
    } else {
      page.slug = customSlug(title, [...list.map((p) => p.slug), ...mapSlugs])
      change({ ...content, customPages: [...list, page] })
      toast(`Page added: /${page.slug}`)
    }
    setPageForm(null)
    setView(`page:${page.slug}`)
  }
  // Menu & footer: which links the header and the footer show (pages stay either way)
  const navCfg = content.nav ?? NAV_DEFAULT
  const setNav = (where: 'hideHeader' | 'hideFooter', key: string, show: boolean) => {
    const list = navCfg[where].filter((k) => k !== key)
    change({ ...content, nav: { ...navCfg, [where]: show ? list : [...list, key] } })
  }
  const menuRows: { key: string; label: string; header: boolean | null; footer: boolean | null; setHeader?: (v: boolean) => void }[] = [
    ...content.order
      .filter((id) => id !== 'hero' && !content.hidden.includes(id))
      .map((id) => ({ key: id, label: SECTION_LABELS[id], header: !navCfg.hideHeader.includes(id), footer: !navCfg.hideFooter.includes(id) })),
    ...(!content.hidden.includes('services') && links.length
      ? [{ key: 'svc-pages', label: `Service pages (${links.length})`, header: !navCfg.hideHeader.includes('svc-pages'), footer: !navCfg.hideFooter.includes('svc-pages') }]
      : []),
    ...(content.customPages ?? []).map((p) => ({
      key: `page:${p.slug}`,
      label: p.title,
      header: p.inMenu,
      footer: !navCfg.hideFooter.includes(`page:${p.slug}`),
      setHeader: (v: boolean) => change({ ...content, customPages: (content.customPages ?? []).map((x) => (x.slug === p.slug ? { ...x, inMenu: v } : x)) }),
    })),
    ...(posts.length ? [{ key: 'blog', label: 'Blog', header: !navCfg.hideHeader.includes('blog'), footer: !navCfg.hideFooter.includes('blog') }] : []),
    ...(hasPolicies(content) ? [{ key: 'policy', label: POLICY_LABEL, header: null, footer: !navCfg.hideFooter.includes('policy') }] : []),
    ...(mapSlugs.length ? [{ key: 'svc-col', label: 'Services with a Content Map page (Services column)', header: null, footer: !navCfg.hideFooter.includes('svc-col') }] : []),
  ]
  const menuBlock = (
    <div>
      <p className="mb-1 text-sm font-medium text-ink">Menu &amp; footer</p>
      <p className="mb-2 text-xs text-muted">Untick to take a link out of the header menu or the footer. The page itself stays.</p>
      <div className="divide-y divide-line rounded-lg ring-1 ring-line">
        <div className="flex items-center gap-2 bg-canvas px-3 py-1.5 text-xs font-semibold text-muted">
          <span className="flex-1">Page</span>
          <span className="w-14 text-center">Header</span>
          <span className="w-14 text-center">Footer</span>
        </div>
        {menuRows.map((r) => (
          <div key={r.key} className="flex items-center gap-2 px-3 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate text-ink">{r.label}</span>
            {(['header', 'footer'] as const).map((w) => (
              <span key={w} className="flex w-14 justify-center">
                {r[w] === null ? (
                  <span className="text-xs text-muted">—</span>
                ) : (
                  <input
                    type="checkbox"
                    aria-label={`${r.label} in the ${w}`}
                    checked={!!r[w]}
                    onChange={(e) => (w === 'header' && r.setHeader ? r.setHeader(e.target.checked) : setNav(w === 'header' ? 'hideHeader' : 'hideFooter', r.key, e.target.checked))}
                    className="size-4 accent-brand-700"
                  />
                )}
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
  const deletePage = (slug: string) => {
    if (!window.confirm('Delete this page? Undo brings it back.')) return
    change({ ...content, customPages: (content.customPages ?? []).filter((p) => p.slug !== slug) })
    setView('home')
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#1d1d27]/70 backdrop-blur-sm">
      {/* Top bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-white px-3 py-2 sm:px-4">
        <span className="flex gap-1.5 pr-1" aria-hidden>
          <span className="size-3 rounded-full bg-red-400" />
          <span className="size-3 rounded-full bg-amber-400" />
          <span className="size-3 rounded-full bg-emerald-400" />
        </span>
        <span className="min-w-0 max-w-[260px] truncate rounded-lg bg-canvas px-3 py-1.5 text-sm font-medium text-ink">{content.brand.name}</span>
        <span className="rounded-md bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700 ring-1 ring-amber-200">Draft · not published</span>
        {/* Page picker */}
        <select
          value={view}
          onChange={(e) => setView(e.target.value)}
          aria-label="Page"
          className="h-9 rounded-lg border border-line bg-white px-2.5 text-sm font-medium text-ink"
        >
          <option value="home">Page: Home</option>
          {content.order
            .filter((id) => id !== 'hero' && !content.hidden.includes(id))
            .map((id) => (
              <option key={id} value={id}>
                Page: {SECTION_LABELS[id]} (/{PAGE_SLUG[id as keyof typeof PAGE_SLUG]})
              </option>
            ))}
          {!content.hidden.includes('services') &&
            links.filter((l) => l.index >= 0).map((l) => (
              <option key={`svc:${l.index}`} value={`svc:${l.index}`}>
                Service: {l.title} ({l.href})
              </option>
            ))}
          {links
            .filter((l) => l.index < 0)
            .map((l) => (
              <option key={l.href} value={`map:${l.href.slice(1)}`}>
                Service: {l.title} ({l.href}) · from the Content Map
              </option>
            ))}
          {!policyTaken(content) && <option value="policy">Page: {POLICY_LABEL} (/{POLICY_SLUG}){hasPolicies(content) ? '' : ' · empty, not shown yet'}</option>}
          {(content.customPages ?? []).map((p) => (
            <option key={`page:${p.slug}`} value={`page:${p.slug}`}>
              Page: {p.title} (/{p.slug})
            </option>
          ))}
          {posts.length > 0 && <option value="blog">Page: Blog ({posts.length})</option>}
          {posts.map((p) => (
            <option key={p.slug} value={`post:${p.slug}`}>
              Article: {p.title}
            </option>
          ))}
        </select>
        <Button variant="outline" size="sm" icon={FilePlus2} onClick={() => setPageForm({ slug: null, title: '', body: '', image: null, inMenu: true })}>
          Add page
        </Button>
        {view === 'policy' && (
          <Button variant="outline" size="sm" icon={Pencil} onClick={() => setPolicyOpen(true)}>
            {policiesOf(content).length ? 'Edit policies' : 'Add policies'}
          </Button>
        )}
        {currentCustom && (
          <>
            <Button variant="outline" size="sm" icon={Pencil} onClick={() => setPageForm({ ...currentCustom })}>
              Edit page
            </Button>
            <Button variant="outline" size="sm" icon={Trash2} onClick={() => deletePage(currentCustom.slug)}>
              Delete
            </Button>
          </>
        )}
        {updating && (
          <span className="flex items-center gap-1.5 text-xs font-medium text-muted">
            <Loader2 className="size-3.5 animate-spin" /> Checking for updates…
          </span>
        )}
        {writingPages && (
          <span className="flex items-center gap-1.5 text-xs font-medium text-muted">
            <Loader2 className="size-3.5 animate-spin" /> {pagesStep}
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <div className="flex rounded-lg bg-canvas p-0.5 ring-1 ring-line">
            <button onClick={() => setDevice('desktop')} aria-label="Desktop" className={cn('rounded-md p-1.5', device === 'desktop' ? 'bg-white text-brand-700 shadow-sm' : 'text-muted')}>
              <Monitor className="size-4" />
            </button>
            <button onClick={() => setDevice('mobile')} aria-label="Mobile" className={cn('rounded-md p-1.5', device === 'mobile' ? 'bg-white text-brand-700 shadow-sm' : 'text-muted')}>
              <Smartphone className="size-4" />
            </button>
          </div>
          <Button variant="outline" size="sm" icon={Undo2} onClick={undo} disabled={!past.length}>
            Undo
          </Button>
          <Button variant="outline" size="sm" icon={Redo2} onClick={redo} disabled={!future.length}>
            Redo
          </Button>
          <Button variant="outline" size="sm" icon={Download} onClick={download}>
            HTML
          </Button>
          <span className="flex items-center gap-1 px-1 text-xs text-muted">
            {save === 'saving' ? <Loader2 className="size-3.5 animate-spin" /> : save === 'saved' ? <Check className="size-3.5 text-emerald-600" /> : null}
            {save === 'saving' ? 'Saving' : save === 'saved' ? 'Saved' : 'Not saved'}
          </span>
          <button onClick={onClose} aria-label="Close editor" className="rounded-lg p-2 text-muted ring-1 ring-line hover:bg-canvas hover:text-ink">
            <X className="size-4" />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Preview */}
        <div className="flex min-h-[45vh] min-w-0 flex-1 justify-center overflow-hidden bg-[#e9e9ef] p-2 sm:p-4">
          <iframe
            ref={frame}
            title="Website preview"
            srcDoc={html}
            onLoad={onLoad}
            className={cn('h-full rounded-lg bg-white shadow-xl transition-all', device === 'mobile' ? 'w-[390px] max-w-full' : 'w-full')}
          />
        </div>

        {/* Side panel */}
        <aside className="flex max-h-[55vh] w-full shrink-0 flex-col border-l border-line bg-white lg:max-h-none lg:w-[400px]">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <p className="font-semibold text-ink">{selected ? `Editing ${sectionName}` : 'Whole site'}</p>
            {selected && (
              <button onClick={() => setSelected(null)} className="text-sm font-medium text-brand-800 hover:underline">
                Whole site
              </button>
            )}
          </div>

          {selected && (
            <div className="flex gap-1 border-b border-line px-4 py-2">
              {(['ai', 'edit'] as const).map((t) => (
                <button key={t} onClick={() => setTab(t)} className={cn('rounded-lg px-3 py-1.5 text-sm font-medium', tab === t ? 'bg-brand-50 text-brand-800' : 'text-muted hover:text-ink')}>
                  {t === 'ai' ? 'Change with AI' : 'Edit yourself'}
                </button>
              ))}
            </div>
          )}

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
            {(!selected || tab === 'ai') && (
              <div className="rounded-xl border border-brand-100 bg-brand-50/50 p-3">
                {selected && (
                  <div className="mb-2 flex gap-1">
                    {(['section', 'all'] as const).map((s) => (
                      <button key={s} onClick={() => setScope(s)} className={cn('rounded-md px-2.5 py-1 text-xs font-medium', scope === s ? 'bg-white text-ink shadow-sm ring-1 ring-line' : 'text-muted')}>
                        {s === 'section' ? `${sectionName} section` : 'Whole site'}
                      </button>
                    ))}
                  </div>
                )}
                <p className="mb-1.5 text-sm font-medium text-ink">What would you like to change?</p>
                <textarea
                  value={ai}
                  onChange={(e) => setAi(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && runAi()}
                  rows={3}
                  placeholder={selected && scope === 'section' ? `e.g. make the ${sectionName.toLowerCase()} shorter and friendlier` : 'e.g. warmer tone everywhere, use a green colour'}
                  className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm outline-none focus:border-brand-500"
                />
                <div className="mt-2 flex justify-end">
                  <Button size="sm" icon={aiBusy ? Loader2 : Sparkles} onClick={runAi} disabled={aiBusy || !ai.trim()}>
                    {aiBusy ? aiStep || 'Updating…' : selected && scope === 'section' ? `Update ${sectionName}` : 'Update whole site'}
                  </Button>
                </div>
              </div>
            )}

            {selected && tab === 'edit' && (
              <>
                {selected === 'services' && svcState === 'loading' ? (
                  <p className="flex items-center gap-1.5 text-sm text-muted">
                    <Loader2 className="size-4 animate-spin" /> Loading the service cards…
                  </p>
                ) : selected === 'services' && svcState === 'failed' ? (
                  <p className="text-sm text-red-700">The service cards could not be loaded. Close the editor and open it again.</p>
                ) : selected === 'services' && synced ? (
                  <ServiceCardsEditor content={content} links={serviceLinks(content, svc.maps, serviceSlugs(content)).links} library={allImages} onChange={change} />
                ) : (
                  <FieldEditor value={partOf(content, selected)} library={allImages} onChange={(v) => change(withPart(content, selected, v))} />
                )}
                {(selected === 'header' || selected === 'footer') && menuBlock}
                {selected !== 'header' && selected !== 'footer' && (
                  <button onClick={() => toggleSection(selected)} className="inline-flex items-center gap-1.5 text-sm font-medium text-muted hover:text-ink">
                    {content.hidden.includes(selected) ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
                    {content.hidden.includes(selected) ? 'Show this section' : 'Hide this section'}
                  </button>
                )}
              </>
            )}

            {!selected && (
              <>
                <div>
                  <p className="mb-2 text-sm font-medium text-ink">Template</p>
                  <div className="grid grid-cols-1 gap-1.5">
                    {TEMPLATE_IDS.map((id) => {
                      const th = THEMES[id]
                      return (
                        <button
                          key={id}
                          onClick={() => id !== content.template && change({ ...content, template: id as TemplateId })}
                          className={cn('flex items-center gap-3 rounded-lg px-3 py-2 text-left ring-1', content.template === id ? 'bg-brand-50 ring-brand-300' : 'ring-line hover:bg-canvas')}
                        >
                          <span className="flex shrink-0 overflow-hidden rounded-md ring-1 ring-black/10">
                            {[th.bg, th.primary, th.accent].map((c) => (
                              <span key={c} className="h-6 w-4" style={{ background: c }} />
                            ))}
                          </span>
                          <span className="text-sm font-medium text-ink">{th.name}</span>
                          {content.template === id && <Check className="ml-auto size-4 text-brand-700" />}
                        </button>
                      )
                    })}
                  </div>
                </div>
                <div>
                  <p className="mb-1.5 text-sm font-medium text-ink">Main colour</p>
                  <FieldEditor value={content.brand.primary || THEMES[content.template].primary} k="primary" library={allImages} onChange={(v) => change({ ...content, brand: { ...content.brand, primary: v } })} />
                </div>
                <div>
                  <p className="mb-2 text-sm font-medium text-ink">Sections</p>
                  <div className="divide-y divide-line rounded-lg ring-1 ring-line">
                    {content.order.map((id, i) => (
                      <div key={id} className="flex items-center gap-2 px-3 py-2 text-sm">
                        <button
                          onClick={() => {
                            setSelected(id)
                            setTab('edit')
                            highlight(id, true)
                          }}
                          className={cn('flex-1 text-left hover:text-brand-800', content.hidden.includes(id) ? 'text-muted line-through' : 'text-ink')}
                        >
                          {SECTION_LABELS[id]}
                        </button>
                        <button onClick={() => moveSection(id, -1)} disabled={i === 0} aria-label="Move up" className="rounded p-1 text-muted hover:text-ink disabled:opacity-30">
                          <ArrowUp className="size-3.5" />
                        </button>
                        <button onClick={() => moveSection(id, 1)} disabled={i === content.order.length - 1} aria-label="Move down" className="rounded p-1 text-muted hover:text-ink disabled:opacity-30">
                          <ArrowDown className="size-3.5" />
                        </button>
                        <button onClick={() => toggleSection(id)} aria-label={content.hidden.includes(id) ? 'Show' : 'Hide'} className="rounded p-1 text-muted hover:text-ink">
                          {content.hidden.includes(id) ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
                {menuBlock}
                <div>
                  <p className="mb-2 text-sm font-medium text-ink">Google search result</p>
                  <FieldEditor value={content.seo} library={allImages} onChange={(v) => change({ ...content, seo: v })} />
                </div>
                <p className="text-xs text-muted">Tip: hover the preview and click a section's Edit button to change just that part.</p>
              </>
            )}
          </div>
        </aside>
      </div>

      {/* Add / edit a page with your own text */}
      <Modal
        open={!!pageForm}
        onClose={() => setPageForm(null)}
        title={pageForm?.slug ? 'Edit page' : 'Add a page'}
        size="lg"
        top
        footer={
          <>
            <Button variant="outline" onClick={() => setPageForm(null)}>
              Cancel
            </Button>
            <Button onClick={savePage}>{pageForm?.slug ? 'Save page' : 'Add page'}</Button>
          </>
        }
      >
        {pageForm && (
          <div className="space-y-4">
            <div>
              <Label htmlFor="pg-title" required>
                Page title
              </Label>
              <Input id="pg-title" value={pageForm.title} onChange={(e) => setPageForm({ ...pageForm, title: e.target.value })} placeholder="e.g. Admissions 2027" />
              <p className="mt-1 text-xs text-muted">
                Address: /{pageForm.slug ?? (pageForm.title.trim() ? customSlug(pageForm.title, [...(content.customPages ?? []).map((p) => p.slug), ...mapSlugs]) : '…')}
                {pageForm.slug ? ' (stays the same)' : ''}
              </p>
            </div>
            <div>
              <Label htmlFor="pg-body">Page text</Label>
              <Textarea id="pg-body" rows={12} value={pageForm.body} onChange={(e) => setPageForm({ ...pageForm, body: e.target.value })} placeholder={'Paste your text.\n\nA blank line starts a new paragraph.\n## A line like this becomes a heading\n- A line like this becomes a bullet point\n1. A line like this becomes a numbered point'} />
              <p className="mt-1 text-xs text-muted">Shown exactly as you write it, line breaks included. Blank line = new paragraph, "## " = heading, "- " = bullet, "1. " = numbered point (each on its own line).</p>
            </div>
            <div>
              <Label>Photo (optional)</Label>
              <ImagePicker value={pageForm.image} library={allImages} onChange={(v) => setPageForm({ ...pageForm, image: v ? { ...v, alt: v.alt || pageForm.title } : null })} />
            </div>
            <Checkbox checked={pageForm.inMenu} onChange={(v) => setPageForm({ ...pageForm, inMenu: v })} label="Show in the top menu (it's always in the footer links)" />
          </div>
        )}
      </Modal>
      {policyOpen && (
        <PolicyModal
          policies={policiesOf(content)}
          onClose={() => setPolicyOpen(false)}
          onSave={(policies) => {
            change({ ...content, policies })
            setPolicyOpen(false)
          }}
        />
      )}
    </div>
  )
}
