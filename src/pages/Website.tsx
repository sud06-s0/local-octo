// src/pages/Website.tsx
// First (no website built here yet): Local Octo website or their own (components/website/WebsiteChoice.tsx).
// Website & AI SEO check (website link + Check now) and the website widgets for the selected business: FAQ, Reviews, Gallery
// and Blog (2 AI articles a month from the chosen keywords + Google profile when automatic; table blog_posts).
// Each has Content and Styling, a live preview (rendered by public/widget.js, same as on the client's site) and the embed code.

import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ArrowDown, ArrowUp, Check, ChevronDown, Copy, ExternalLink, Loader2, Pencil, Plus, RefreshCw, Save, Search, Sparkles, Trash2, X } from 'lucide-react'
import { WebsiteSection, fmtDate, type WebsiteReport } from '../components/audit/AuditReport'
import { SpeedPanel, type SpeedReport } from '../components/website/SpeedPanel'
import { Button, Card, Input, PageHeader } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { useAuth } from '../store/AuthProvider'
import { useToast } from '../components/ui/Toast'
import { askAi } from '../lib/ai'
import { db, functionsBase, invokeFn } from '../lib/supabase'
import { AutoSwitch } from '../components/AutoSwitch'
import { withMapFaqs } from '../lib/site/live'
import { cn } from '../lib/utils'
import { SiteBuilder } from '../components/site/SiteBuilder'
import { OptionCards } from '../components/ui/OptionCards'
import { OwnWebsiteCard, WebsiteQuestion, type WebsiteMode } from '../components/website/WebsiteChoice'
import { WebsiteCodes } from '../components/website/WebsiteCodes'
import { WidgetStatus, widgetState, type WidgetRow } from '../components/website/WidgetStatus'

type WidgetType = 'faq' | 'reviews' | 'gallery' | 'blog'
export interface BlogPost {
  id: string
  slug: string
  title: string
  meta_description: string
  excerpt: string
  body: string
  keyword: string
  image_url: string | null
  published_at: string
  auto: boolean
}
const BLOG_COLS = 'id, slug, title, meta_description, excerpt, body, keyword, image_url, published_at, auto'
interface Faq {
  id: string
  question: string
  answer: string
  position: number
}
type Settings = Record<string, string | number | boolean>
interface LoWidget {
  render: (el: HTMLElement, type: WidgetType, data: unknown, opts?: { onOpen?: (slug: string) => void; link?: (slug: string) => string }) => void
  defaults: Record<WidgetType, Settings>
}
declare global {
  interface Window {
    LocalOctoWidget?: LoWidget
  }
}

const SITE = typeof window !== 'undefined' ? window.location.origin : ''

/** Loads public/widget.js once (it powers the live preview, same code as on the client's website). */
function useWidgetScript() {
  const [ready, setReady] = useState(!!window.LocalOctoWidget)
  useEffect(() => {
    if (window.LocalOctoWidget) return setReady(true)
    const s = document.createElement('script')
    s.src = '/widget.js'
    s.async = true
    s.onload = () => setReady(!!window.LocalOctoWidget)
    document.head.appendChild(s)
  }, [])
  return ready
}

export default function Website() {
  const { mode, activeBusinessId, publicKey, state } = useStore()
  const { isAgency } = useAuth()
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const tabParam = params.get('tab')
  // Website built here (a business_sites row, live or still a draft): FAQs and articles show on it, so the widgets
  // (Reviews / Gallery, styling, preview and embed code) are hidden — only the FAQ and Blog content stays
  const [siteBuilt, setSiteBuilt] = useState(false)
  const [sitePublished, setSitePublished] = useState(false)
  // No website built here yet: first ask Local Octo website or their own (widget_settings.websiteMode). Either way can be
  // switched later — also a business with a Local Octo website can go back to its own website (the built one is kept).
  const [websiteMode, setWebsiteMode] = useState<WebsiteMode | null>(null)
  const hosted = siteBuilt && websiteMode !== 'own'
  const [modeBusy, setModeBusy] = useState<WebsiteMode | null>(null)
  const tabWanted: WidgetType = tabParam === 'reviews' || tabParam === 'gallery' || tabParam === 'blog' ? tabParam : 'faq'
  const tab: WidgetType = hosted && (tabWanted === 'reviews' || tabWanted === 'gallery') ? 'faq' : tabWanted
  const [subWanted, setSub] = useState<'content' | 'styling'>('content')
  const sub = hosted ? 'content' : subWanted
  const ready = useWidgetScript()

  const [faqs, setFaqs] = useState<Faq[]>([])
  const [mapFaqs, setMapFaqs] = useState<{ text: string; answer: string }[]>([]) // answered questions of the Content Map
  const [reviews, setReviews] = useState<unknown[]>([])
  const [photos, setPhotos] = useState<{ url: string }[]>([])
  const [all, setAll] = useState<Record<WidgetType, Settings>>({ faq: {}, reviews: {}, gallery: {}, blog: {} })
  // Blog
  const [posts, setPosts] = useState<BlogPost[]>([])
  const [postEdit, setPostEdit] = useState<BlogPost | null>(null)
  const [openSlug, setOpenSlug] = useState('') // article open in the preview
  const [writingPost, setWritingPost] = useState(false)
  const [savedAll, setSavedAll] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [writing, setWriting] = useState(false)
  const [editing, setEditing] = useState<{ id: string | null; question: string; answer: string } | null>(null)
  const preview = useRef<HTMLDivElement>(null)
  // Website & AI SEO check
  const [siteUrl, setSiteUrl] = useState('')
  const [check, setCheck] = useState<{ checkedAt: string; keywords: string[]; report: WebsiteReport } | null>(null)
  const [checking, setChecking] = useState(false)
  const [checkOpen, setCheckOpen] = useState(false) // the check and its results show on click
  useEffect(() => setCheckOpen(false), [activeBusinessId])
  // Mobile page speed: its own test (Check now), saved into site_check
  const [speedRunning, setSpeedRunning] = useState(false)
  const [speedError, setSpeedError] = useState('')
  const [looseSpeed, setLooseSpeed] = useState<SpeedReport | null>(null) // when there is no website check to save into
  const [lastClientCheck, setLastClientCheck] = useState<string | null>(null)
  const monthKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7)
  // Clients: 1 website check per calendar month; agency unlimited
  const checkUsed = !isAgency && !!lastClientCheck && monthKey(new Date(lastClientCheck)) === monthKey(new Date())

  const fromMap = withMapFaqs(faqs, mapFaqs).slice(faqs.length)
  const defaults = window.LocalOctoWidget?.defaults
  const settings: Settings = { ...(defaults?.[tab] ?? {}), ...all[tab] }
  const set = (k: string, v: string | number | boolean) => setAll((cur) => ({ ...cur, [tab]: { ...cur[tab], [k]: v } }))
  const dirty = JSON.stringify(all) !== savedAll

  useEffect(() => {
    if (mode !== 'live' || !activeBusinessId) return setLoading(false)
    let off = false
    setLoading(true)
    Promise.all([
      db().from('faqs').select('id, question, answer, position').eq('business_id', activeBusinessId).order('position').order('created_at'),
      db().from('businesses').select('widget_settings, website, site_check, last_client_site_check_at').eq('id', activeBusinessId).maybeSingle(),
      db().from('reviews').select('author, author_photo_url, avatar_color, rating, text, review_created_at').eq('business_id', activeBusinessId).neq('text', '').order('review_created_at', { ascending: false }).limit(60),
      db().from('business_photos').select('url, notes').eq('business_id', activeBusinessId).order('created_at', { ascending: false }).limit(108),
      db().from('blog_posts').select(BLOG_COLS).eq('business_id', activeBusinessId).order('published_at', { ascending: false }).limit(100),
      db().from('business_sites').select('published').eq('business_id', activeBusinessId).maybeSingle(),
      db().from('content_map_items').select('text, answer').eq('business_id', activeBusinessId).eq('kind', 'question').neq('answer', '').order('created_at').limit(100),
    ]).then(([f, b, r, p, bp, site, mq]) => {
      setMapFaqs((mq.data ?? []) as { text: string; answer: string }[])
      if (off) return
      setSiteBuilt(!!site.data)
      setSitePublished(!!site.data?.published)
      setLoading(false)
      if (f.error) toast(f.error.message.includes('faqs') ? 'Run the SQL for website widgets first' : f.error.message)
      setFaqs((f.data ?? []) as Faq[])
      const ws = ((b.data?.widget_settings as Record<WidgetType, Settings> | undefined) ?? {}) as Record<WidgetType, Settings>
      const wm = (ws as Record<string, unknown>).websiteMode
      setWebsiteMode(wm === 'localocto' || wm === 'own' ? wm : null)
      const next = { faq: ws.faq ?? {}, reviews: ws.reviews ?? {}, gallery: ws.gallery ?? {}, blog: ws.blog ?? {} }
      setPosts((bp.data ?? []) as BlogPost[])
      setOpenSlug('')
      setAll(next)
      setSavedAll(JSON.stringify(next))
      setReviews(r.data ?? [])
      setPhotos(((p.data ?? []) as { url: string; notes?: { usable?: boolean } | null }[]).filter((x) => x.notes?.usable !== false).slice(0, 48))
      setSiteUrl((b.data?.website as string | undefined) ?? '')
      setCheck((b.data?.site_check as typeof check) ?? null)
      setLooseSpeed(null)
      setSpeedError('')
      setLastClientCheck((b.data?.last_client_site_check_at as string | null | undefined) ?? null)
    })
    return () => {
      off = true
    }
  }, [mode, activeBusinessId]) // eslint-disable-line react-hooks/exhaustive-deps

  // Live preview, rendered by the same widget code the website uses
  useEffect(() => {
    if (!ready || !preview.current || !window.LocalOctoWidget) return
    const biz = state.settings.business
    const minRating = Number(settings.minRating) || 4
    const count = Number(settings.count) || 6
    const open = tab === 'blog' && openSlug ? posts.find((x) => x.slug === openSlug) : undefined
    window.LocalOctoWidget.render(
      preview.current,
      tab,
      {
        settings,
        business: { name: biz.name, reviewUrl: biz.reviewLink || '#', rating: biz.googleRating ?? null, reviewCount: biz.googleReviewCount ?? null },
        items:
          tab === 'faq'
            ? withMapFaqs(faqs, mapFaqs)
            : tab === 'gallery'
              ? photos
              : tab === 'blog'
                ? posts.slice(0, Number(settings.count) || 12)
                : (reviews as { rating: number }[]).filter((x) => x.rating >= minRating).slice(0, count),
        post: open,
      },
      tab === 'blog' ? { onOpen: (slug) => setOpenSlug(slug), link: (slug) => (slug ? `?post=${slug}` : '?') } : undefined,
    )
  })

  const runCheck = async () => {
    if (!activeBusinessId) return
    let url = siteUrl.trim()
    if (!url) return toast('Add the website link first')
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`
    setSiteUrl(url)
    setChecking(true)
    try {
      await db().from('businesses').update({ website: url }).eq('id', activeBusinessId)
      const r = await invokeFn<{ checkedAt: string; keywords: string[]; report: WebsiteReport }>('audit', { action: 'site', businessId: activeBusinessId, url })
      setCheck(r)
      if (!isAgency) setLastClientCheck(r.checkedAt)
      toast(r.report.reachable ? 'Website checked' : r.report.error || 'The website could not be opened')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Check failed')
    } finally {
      setChecking(false)
    }
  }

  const runSpeed = async () => {
    if (!activeBusinessId) return
    let url = (check?.report.finalUrl || check?.report.url || siteUrl).trim()
    if (!url) return toast('Add the website link first')
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`
    setSpeedRunning(true)
    setSpeedError('')
    document.getElementById('page-speed')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    try {
      const r = await invokeFn<{ checkedAt: string; keywords: string[]; report: WebsiteReport } | { speed: SpeedReport }>('audit', { action: 'speed', businessId: activeBusinessId, url })
      if ('report' in r) setCheck(r)
      else setLooseSpeed(r.speed)
      toast('Page speed tested')
    } catch (e) {
      setSpeedError(e instanceof Error ? e.message : 'The speed test failed. Try again.')
    } finally {
      setSpeedRunning(false)
    }
  }

  const saveSettings = async () => {
    if (!activeBusinessId) return
    setSaving(true)
    // Keep other keys in widget_settings (e.g. autoFaq, saved by its own switch)
    const { data: cur } = await db().from('businesses').select('widget_settings').eq('id', activeBusinessId).maybeSingle()
    const { error } = await db()
      .from('businesses')
      .update({ widget_settings: { ...((cur?.widget_settings as Record<string, unknown>) ?? {}), ...all } })
      .eq('id', activeBusinessId)
    setSaving(false)
    if (error) return toast(error.message)
    setSavedAll(JSON.stringify(all))
    toast('Saved')
  }

  const saveFaq = async () => {
    if (!editing || !activeBusinessId) return
    const question = editing.question.trim()
    const answer = editing.answer.trim()
    if (!question || !answer) return toast('Add a question and an answer')
    if (editing.id) {
      const { error } = await db().from('faqs').update({ question, answer }).eq('id', editing.id)
      if (error) return toast(error.message)
      setFaqs((cur) => cur.map((f) => (f.id === editing.id ? { ...f, question, answer } : f)))
    } else {
      const position = (faqs.at(-1)?.position ?? 0) + 1
      const { data, error } = await db().from('faqs').insert({ business_id: activeBusinessId, question, answer, position }).select('id, question, answer, position').single()
      if (error) return toast(error.message)
      setFaqs((cur) => [...cur, data as Faq])
    }
    setEditing(null)
  }
  const removeFaq = async (id: string) => {
    const { error } = await db().from('faqs').delete().eq('id', id)
    if (error) return toast(error.message)
    setFaqs((cur) => cur.filter((f) => f.id !== id))
  }
  const move = async (i: number, dir: -1 | 1) => {
    const j = i + dir
    if (j < 0 || j >= faqs.length) return
    const next = [...faqs]
    ;[next[i], next[j]] = [next[j], next[i]]
    const withPos = next.map((f, n) => ({ ...f, position: n + 1 }))
    setFaqs(withPos)
    await Promise.all([withPos[i], withPos[j]].map((f) => db().from('faqs').update({ position: f.position }).eq('id', f.id)))
  }
  const writeWithAi = async () => {
    if (!activeBusinessId) return
    setWriting(true)
    try {
      const r = await invokeFn<{ faqs: { question: string; answer: string }[] }>('audit', { action: 'faqs', businessId: activeBusinessId, count: 3, existing: faqs.map((f) => f.question) })
      const start = (faqs.at(-1)?.position ?? 0) + 1
      const rows = r.faqs.map((f, n) => ({ business_id: activeBusinessId, question: f.question, answer: f.answer, position: start + n }))
      const { data, error } = await db().from('faqs').insert(rows).select('id, question, answer, position')
      if (error) throw new Error(error.message)
      setFaqs((cur) => [...cur, ...((data ?? []) as Faq[])])
      toast(`${rows.length} FAQs added — edit or delete any of them`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not write FAQs')
    } finally {
      setWriting(false)
    }
  }

  const [blogWait, setBlogWait] = useState(0) // seconds until the AI's minute limit opens again
  const writePost = async () => {
    if (!activeBusinessId) return
    setWritingPost(true)
    try {
      const r = await askAi<{ post: BlogPost }>('planner', { action: 'blog', businessId: activeBusinessId }, (left) => setBlogWait(left))
      setPosts((cur) => [r.post, ...cur])
      setOpenSlug(r.post.slug)
      toast('Article written and published on the blog — edit or delete it any time')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not write the article')
    } finally {
      setWritingPost(false)
    }
  }
  const savePost = async () => {
    if (!postEdit) return
    const title = postEdit.title.trim()
    const body = postEdit.body.trim()
    if (!title || !body) return toast('Add a title and the article text')
    const patch = { title, body, meta_description: postEdit.meta_description.trim(), excerpt: postEdit.excerpt.trim() }
    const { error } = await db().from('blog_posts').update(patch).eq('id', postEdit.id)
    if (error) return toast(error.message)
    setPosts((cur) => cur.map((x) => (x.id === postEdit.id ? { ...x, ...patch } : x)))
    setPostEdit(null)
    toast('Article saved')
  }
  const removePost = async (x: BlogPost) => {
    if (!window.confirm(`Delete the article "${x.title}" from the blog?`)) return
    const { error } = await db().from('blog_posts').delete().eq('id', x.id)
    if (error) return toast(error.message)
    setPosts((cur) => cur.filter((y) => y.id !== x.id))
    if (openSlug === x.slug) setOpenSlug('')
  }
  const blogPage = (() => {
    try {
      return siteUrl.trim() ? new URL('/blog', /^https?:\/\//i.test(siteUrl.trim()) ? siteUrl.trim() : `https://${siteUrl.trim()}`).href : ''
    } catch {
      return ''
    }
  })()

  // Is each widget connected on the client's website? (widget-check)
  const [widgetRows, setWidgetRows] = useState<WidgetRow[]>([])
  useEffect(() => {
    if (!activeBusinessId || hosted) return
    let off = false
    invokeFn<{ rows: WidgetRow[] }>('widget-check', { action: 'status', businessId: activeBusinessId })
      .then((r) => !off && setWidgetRows(r.rows))
      .catch(() => {})
    return () => {
      off = true
    }
  }, [activeBusinessId, hosted])
  const widgetRow = widgetRows.find((r) => r.widget === tab)
  const putWidgetRow = (r: WidgetRow) => setWidgetRows((cur) => [...cur.filter((x) => x.widget !== r.widget), r])

  const embed = `<div data-localocto="${tab}" data-key="${publicKey}"></div>\n<script src="${SITE}/widget.js" data-api="${functionsBase}/widget-data" async></script>`
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(embed)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      window.prompt('Copy this code', embed)
    }
  }

  if (mode !== 'live') {
    return (
      <div className="w-full">
        <PageHeader className="[&_h1]:text-[20px]" title="Website &amp; AI SEO" subtitle="Works once Supabase is connected" />
      </div>
    )
  }

  const field = 'w-full rounded-lg border border-line bg-white px-3 py-2 text-[15px] text-ink outline-none focus:border-brand-500 focus:ring-3 focus:ring-brand-100'
  const color = (k: string, label: string) => (
    <label className="flex items-center justify-between gap-3 text-sm">
      <span className="text-ink">{label}</span>
      <span className="flex items-center gap-2">
        <input type="color" value={String(settings[k])} onChange={(e) => set(k, e.target.value)} className="h-8 w-10 cursor-pointer rounded border border-line bg-white p-0.5" />
        <span className="w-16 font-mono text-xs text-muted">{String(settings[k])}</span>
      </span>
    </label>
  )
  const toggle = (k: string, label: string) => (
    <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
      <span className="text-ink">{label}</span>
      <input type="checkbox" checked={!!settings[k]} onChange={(e) => set(k, e.target.checked)} className="size-4 accent-[var(--color-brand-700)]" />
    </label>
  )

  const pickMode = async (m: WebsiteMode) => {
    if (!activeBusinessId) return
    setModeBusy(m)
    try {
      // Fresh read so nothing else in widget_settings is lost
      const { data: cur, error: readErr } = await db().from('businesses').select('widget_settings').eq('id', activeBusinessId).maybeSingle()
      if (readErr) throw new Error(readErr.message)
      const { error } = await db()
        .from('businesses')
        .update({ widget_settings: { ...((cur?.widget_settings as Record<string, unknown>) ?? {}), websiteMode: m } })
        .eq('id', activeBusinessId)
      if (error) throw new Error(error.message)
      setWebsiteMode(m)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save')
    } finally {
      setModeBusy(null)
    }
  }

  return (
    <div className="w-full">
      <PageHeader className="[&_h1]:text-[20px]" title="Website &amp; AI SEO" subtitle="Build an AI website from the Google profile, check any website for Google and AI search, and add FAQ, Reviews, Gallery and Blog widgets" />
      {mode === 'live' && loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-brand-700" />
        </div>
      ) : mode === 'live' && !siteBuilt && !websiteMode ? (
        <WebsiteQuestion onPick={pickMode} busy={modeBusy} />
      ) : (
        <>
      {activeBusinessId && (websiteMode !== 'own' ? <SiteBuilder key={activeBusinessId} businessId={activeBusinessId} /> : (
          <>
            <OwnWebsiteCard key={activeBusinessId} businessId={activeBusinessId} onSaved={setSiteUrl} localOctoBuilt={sitePublished} />
            <WebsiteCodes
              key={`codes-${activeBusinessId}`}
              businessId={activeBusinessId}
              name={state.settings.business.name}
              publicKey={publicKey ?? ''}
              rows={widgetRows}
              onRow={putWidgetRow}
              onEditWidget={(t) => {
                setParams({ tab: t })
                document.getElementById('website-widgets')?.scrollIntoView({ behavior: 'smooth' })
              }}
            />
          </>
        ))}
      {mode === 'live' && (
        <p className="-mt-3 mb-5 text-right text-sm">
          <button type="button" disabled={!!modeBusy} onClick={() => pickMode(websiteMode === 'own' ? 'localocto' : 'own')} className="font-medium text-brand-800 hover:underline">
            {websiteMode === 'own' ? 'Use a Local Octo website instead' : 'Use their own website instead'}
          </button>
        </p>
      )}

      <Card className="mb-5 p-5">
        <button type="button" onClick={() => setCheckOpen(!checkOpen)} aria-expanded={checkOpen} className="flex w-full items-center gap-3 text-left">
          <ChevronDown className={cn('size-6 shrink-0 text-ink transition', !checkOpen && '-rotate-90')} />
          <span className="min-w-0 flex-1">
            <span className="block text-[17px] font-semibold text-ink">Website & AI SEO check</span>
            <span className="block text-[15px] text-ink/75">{checking ? 'Checking…' : check ? `${check.report.reachable ? `${check.report.score}% · ` : ""}Last checked ${fmtDate(check.checkedAt)}` : 'Not checked yet'}</span>
          </span>
        </button>
        <div hidden={!checkOpen} className="mt-4">
        <p className="mb-3 text-sm text-muted">Checks the homepage and key pages for Google SEO, and whether AI tools like ChatGPT, Gemini and Perplexity are allowed to read the site. Gives ready-to-paste fixes, including the new title and description to use.</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <Input
              value={siteUrl}
              onChange={(e) => setSiteUrl(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), runCheck())}
              placeholder="https://yourwebsite.com"
              className="pl-9"
              disabled={checking}
            />
          </div>
          <Button icon={checking ? Loader2 : check ? RefreshCw : Search} onClick={runCheck} disabled={checking || checkUsed}>
            {checking ? 'Checking… (up to a minute)' : check ? 'Check again' : 'Check website'}
          </Button>
        </div>
        {!isAgency && (
          <p className="mt-2 text-sm text-muted">
            {checkUsed
              ? `You've used this month's website check. The next one is available on ${new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1).toLocaleDateString('en-IN', { day: 'numeric', month: 'long' })}.`
              : 'You can run 1 website check per month.'}
          </p>
        )}
        {check && (
          <p className="mt-2 text-xs text-muted">
            Last checked {fmtDate(check.checkedAt)} · keywords: {check.keywords.join(', ') || '—'} (from the latest audit)
          </p>
        )}
        </div>
      </Card>
      {checkOpen && check && (
        <div className={cn('mb-8', checking && 'pointer-events-none opacity-40')}>
          <WebsiteSection
            w={check.report}
            business={state.settings.business.name}
            widgetHref={(w) => `/automation/website?tab=${w}`}
            onSpeedCheck={runSpeed}
            speedRunning={speedRunning}
          />
        </div>
      )}
      {checkOpen && (check?.report.reachable || siteUrl.trim()) && (
        <SpeedPanel speed={check?.report.pagespeed ?? looseSpeed} running={speedRunning} error={speedError} onCheck={runSpeed} disabled={checking} />
      )}

      <h2 id="website-widgets" className="mb-1 scroll-mt-24 text-lg font-semibold text-ink">{hosted ? 'Website FAQ & blog' : 'Website widgets'}</h2>
      {hosted && <p className="mb-3 text-sm text-muted">The website is built here, so its FAQs and blog articles show on it automatically — no widgets or embed code needed.</p>}

      <OptionCards
        className={cn('mb-5', !hosted && 'mt-2')}
        value={tab}
        onChange={(t) => setParams({ tab: t })}
        options={
          hosted
            ? ([
                ['faq', 'FAQ', 'Questions and answers on the website'],
                ['blog', 'Blog', '2 articles a month from your keywords'],
              ] as const)
            : (
                [
                  ['faq', 'FAQ widget', 'Questions and answers with FAQ schema'],
                  ['reviews', 'Reviews widget', 'Your best Google reviews'],
                  ['gallery', 'Gallery widget', 'Photos from your uploads'],
                  ['blog', 'Blog', '2 articles a month from your keywords'],
                ] as const
              ).map(([id, label, desc]) => {
                const st = widgetState(widgetRows.find((r) => r.widget === id))
                return [id, label, st.tone === 'ok' ? `✓ Connected · ${desc}` : st.tone === 'bad' ? `⚠ ${st.title} · ${desc}` : desc] as const
              })
        }
      />

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-brand-700" />
        </div>
      ) : (
        <div className={cn('grid gap-5', hosted ? 'max-w-[760px]' : 'lg:grid-cols-[minmax(0,420px)_1fr]')}>
          <Card className="p-5">
            <div className={cn('mb-4 inline-flex rounded-lg border border-line p-0.5 text-sm', hosted && 'hidden')}>
              {(['content', 'styling'] as const).map((s) => (
                <button key={s} onClick={() => setSub(s)} className={cn('rounded-md px-3 py-1.5 font-medium capitalize', sub === s ? 'bg-brand-50 text-brand-800' : 'text-muted hover:text-ink')}>
                  {s}
                </button>
              ))}
            </div>

            {sub === 'content' && tab === 'faq' && (
              <div>
                <AutoSwitch
                  businessId={activeBusinessId!}
                  column="widget_settings"
                  field="autoFaq"
                  title="A new FAQ every week"
                  on="On — every Thursday one new FAQ (with one of your keywords) is written and added here."
                  off="Off — FAQs are only added when you write or generate them."
                />
                <div className="mb-3 flex flex-wrap gap-2">
                  <Button size="sm" icon={Plus} onClick={() => setEditing({ id: null, question: '', answer: '' })}>
                    Add FAQ
                  </Button>
                  <Button size="sm" variant="outline" icon={writing ? Loader2 : Sparkles} onClick={writeWithAi} disabled={writing}>
                    {writing ? 'Writing…' : 'Write 3 with AI'}
                  </Button>
                </div>
                {editing && (
                  <div className="mb-3 space-y-2 rounded-lg border border-brand-200 bg-brand-50/50 p-3">
                    <Input value={editing.question} onChange={(e) => setEditing({ ...editing, question: e.target.value })} placeholder="Question" maxLength={300} />
                    <textarea
                      value={editing.answer}
                      onChange={(e) => setEditing({ ...editing, answer: e.target.value })}
                      placeholder="Answer"
                      maxLength={2000}
                      rows={4}
                      className="w-full rounded-lg border border-line bg-white px-3 py-2 text-[15px] text-ink outline-none focus:border-brand-500 focus:ring-3 focus:ring-brand-100"
                    />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" icon={X} onClick={() => setEditing(null)}>
                        Cancel
                      </Button>
                      <Button size="sm" icon={Check} onClick={saveFaq}>
                        Save
                      </Button>
                    </div>
                  </div>
                )}
                {faqs.length ? (
                  <ul className="space-y-2">
                    {faqs.map((f, i) => (
                      <li key={f.id} className="rounded-lg border border-line p-3">
                        <div className="flex items-start justify-between gap-2">
                          <p className="font-medium text-ink">{f.question}</p>
                          <span className="flex shrink-0 gap-0.5">
                            <button onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up" className="rounded p-1 text-muted hover:bg-canvas hover:text-ink disabled:opacity-30">
                              <ArrowUp className="size-4" />
                            </button>
                            <button onClick={() => move(i, 1)} disabled={i === faqs.length - 1} aria-label="Move down" className="rounded p-1 text-muted hover:bg-canvas hover:text-ink disabled:opacity-30">
                              <ArrowDown className="size-4" />
                            </button>
                            <button onClick={() => setEditing({ id: f.id, question: f.question, answer: f.answer })} aria-label="Edit" className="rounded p-1 text-muted hover:bg-canvas hover:text-ink">
                              <Pencil className="size-4" />
                            </button>
                            <button onClick={() => removeFaq(f.id)} aria-label="Delete" className="rounded p-1 text-muted hover:bg-red-50 hover:text-red-700">
                              <Trash2 className="size-4" />
                            </button>
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-3 text-sm text-muted">{f.answer}</p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">No FAQs yet. Add your own or let AI write a few from the Google profile.</p>
                )}
                {fromMap.length > 0 && (
                  <div className="mt-5">
                    <p className="text-[15px] font-medium text-ink">Also shown, from the Content Map</p>
                    <ul className="mt-2 space-y-2">
                      {fromMap.map((f) => (
                        <li key={f.question} className="rounded-lg border border-line bg-canvas p-3">
                          <p className="font-medium text-ink">{f.question}</p>
                          <p className="mt-1 line-clamp-3 text-sm text-ink/80">{f.answer}</p>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <p className="mt-3 text-xs text-muted">{hosted ? 'FAQ changes show on the website within about an hour.' : 'FAQ changes show on the website within about 5 minutes.'}</p>
              </div>
            )}

            {sub === 'content' && tab === 'blog' && (
              <div>
                <AutoSwitch
                  businessId={activeBusinessId!}
                  column="widget_settings"
                  field="autoBlog"
                  title="2 blog articles a month"
                  on="On — on the 10th and 25th a new article is written from your chosen keywords and Google profile, and goes live on your blog page."
                  off="Off — articles are only added when you click Write one now."
                />
                <div className="mb-3 flex flex-wrap gap-2">
                  <Button size="sm" icon={writingPost ? Loader2 : Sparkles} onClick={writePost} disabled={writingPost}>
                    {writingPost ? (blogWait ? `AI limit per minute, goes on in ${blogWait} s` : 'Writing… (up to a minute)') : 'Write one now'}
                  </Button>
                </div>
                {postEdit && (
                  <div className="mb-3 space-y-2 rounded-lg border border-brand-200 bg-brand-50/50 p-3 text-sm">
                    <label className="block font-medium text-ink">
                      Title
                      <Input value={postEdit.title} onChange={(e) => setPostEdit({ ...postEdit, title: e.target.value })} maxLength={160} className="mt-1" />
                    </label>
                    <label className="block font-medium text-ink">
                      Google description (meta, up to 155 characters)
                      <textarea value={postEdit.meta_description} onChange={(e) => setPostEdit({ ...postEdit, meta_description: e.target.value })} maxLength={300} rows={2} className={cn(field, 'mt-1')} />
                    </label>
                    <label className="block font-medium text-ink">
                      Short summary (shown in the blog list)
                      <textarea value={postEdit.excerpt} onChange={(e) => setPostEdit({ ...postEdit, excerpt: e.target.value })} maxLength={500} rows={2} className={cn(field, 'mt-1')} />
                    </label>
                    <label className="block font-medium text-ink">
                      Article
                      <span className="block text-xs font-normal text-muted">Blank line = new paragraph · "## " = subheading · "- " = bullet</span>
                      <textarea value={postEdit.body} onChange={(e) => setPostEdit({ ...postEdit, body: e.target.value })} maxLength={20000} rows={14} className={cn(field, 'mt-1 font-mono text-[13px]')} />
                    </label>
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" icon={X} onClick={() => setPostEdit(null)}>
                        Cancel
                      </Button>
                      <Button size="sm" icon={Check} onClick={savePost}>
                        Save
                      </Button>
                    </div>
                  </div>
                )}
                {posts.length ? (
                  <ul className="space-y-2">
                    {posts.map((x) => (
                      <li key={x.id} className={cn('rounded-lg border p-3', openSlug === x.slug ? 'border-brand-300 bg-brand-50/40' : 'border-line')}>
                        <div className="flex items-start justify-between gap-2">
                          <button type="button" onClick={() => setOpenSlug(x.slug)} className="text-left font-medium text-ink hover:text-brand-800">
                            {x.title}
                          </button>
                          <span className="flex shrink-0 gap-0.5">
                            <button onClick={() => setPostEdit(x)} aria-label="Edit" className="rounded p-1 text-muted hover:bg-canvas hover:text-ink">
                              <Pencil className="size-4" />
                            </button>
                            <button onClick={() => removePost(x)} aria-label="Delete" className="rounded p-1 text-muted hover:bg-red-50 hover:text-red-700">
                              <Trash2 className="size-4" />
                            </button>
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-muted">
                          {fmtDate(x.published_at)} · {x.auto ? 'Automatic' : 'Written now'}
                          {x.keyword && (
                            <>
                              {' · '}
                              <span className="rounded bg-canvas px-1.5 py-0.5 font-medium text-ink">{x.keyword}</span>
                            </>
                          )}
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">No articles yet. Turn on the switch above or click Write one now.</p>
                )}
                <label className={cn('mt-4 flex items-center justify-between gap-3 text-sm', hosted && 'hidden')}>
                  <span className="text-ink">Articles shown in the list</span>
                  <select value={Number(settings.count)} onChange={(e) => set('count', Number(e.target.value))} className="rounded-lg border border-line bg-white px-2 py-1.5">
                    {[6, 9, 12, 24, 60].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="mt-3 text-xs text-muted">Each article uses a keyword no earlier article used, so the blog covers all your chosen keywords. Changes show on the website within about 5 minutes.</p>
              </div>
            )}

            {sub === 'content' && tab === 'reviews' && (
              <div className="space-y-4 text-sm">
                <label className="flex items-center justify-between gap-3">
                  <span className="text-ink">Show reviews with</span>
                  <select value={Number(settings.minRating)} onChange={(e) => set('minRating', Number(e.target.value))} className="rounded-lg border border-line bg-white px-2 py-1.5">
                    <option value={5}>5 stars only</option>
                    <option value={4}>4 stars and up</option>
                    <option value={3}>3 stars and up</option>
                  </select>
                </label>
                <label className="flex items-center justify-between gap-3">
                  <span className="text-ink">Number of reviews</span>
                  <select value={Number(settings.count)} onChange={(e) => set('count', Number(e.target.value))} className="rounded-lg border border-line bg-white px-2 py-1.5">
                    {[3, 6, 9, 12].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                {toggle('showButton', '"Write a review" button')}
                <p className="text-xs text-muted">Shows your latest Google reviews with text (synced in Reviews). New reviews appear automatically.</p>
              </div>
            )}

            {sub === 'content' && tab === 'gallery' && (
              <div className="space-y-4 text-sm">
                <label className="flex items-center justify-between gap-3">
                  <span className="text-ink">Photos per row</span>
                  <select value={Number(settings.columns)} onChange={(e) => set('columns', Number(e.target.value))} className="rounded-lg border border-line bg-white px-2 py-1.5">
                    {[2, 3, 4, 5, 6].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center justify-between gap-3">
                  <span className="text-ink">Number of photos</span>
                  <select value={Number(settings.count)} onChange={(e) => set('count', Number(e.target.value))} className="rounded-lg border border-line bg-white px-2 py-1.5">
                    {[6, 9, 12, 18, 24, 36, 48].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="text-xs text-muted">
                  Shows the latest photos from{' '}
                  <Link to="/automation/images" className="font-medium text-brand-800 hover:underline">
                    Photos
                  </Link>
                  . New uploads appear on the website automatically (phones show 2 per row).
                </p>
              </div>
            )}

            {sub === 'styling' && (
              <div className="space-y-4 text-sm">
                {toggle('showTitle', 'Show title')}
                {settings.showTitle && <Input value={String(settings.title)} onChange={(e) => set('title', e.target.value)} placeholder="Title" maxLength={80} />}
                {tab === 'faq' && toggle('expandFirst', 'Open the first question')}
                {tab === 'blog' && toggle('showImages', 'Show photos')}
                {color('textColor', 'Text colour')}
                {color('backgroundColor', 'Background')}
                {color('accentColor', 'Accent colour')}
                <label className="flex items-center justify-between gap-3">
                  <span className="text-ink">Corner roundness</span>
                  <input type="range" min={0} max={24} value={Number(settings.borderRadius)} onChange={(e) => set('borderRadius', Number(e.target.value))} className="w-36 accent-[var(--color-brand-700)]" />
                </label>
              </div>
            )}

            {(sub === 'styling' || tab !== 'faq') && !hosted && (
              <div className="mt-5 flex justify-end">
                <Button icon={saving ? Loader2 : Save} onClick={saveSettings} disabled={saving || !dirty}>
                  {dirty ? 'Save' : 'Saved'}
                </Button>
              </div>
            )}
          </Card>

          <div className={cn('min-w-0 space-y-5', hosted && 'hidden')}>
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Preview{tab === 'blog' && ' — click an article to open it'}</p>
              <div className="rounded-xl border border-dashed border-line bg-canvas p-4">
                {ready ? <div ref={preview} /> : <Loader2 className="size-5 animate-spin text-muted" />}
              </div>
            </div>
            <Card className="p-5">
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="font-medium text-ink">Embed code</p>
                <Button size="sm" variant="outline" icon={copied ? Check : Copy} onClick={copy}>
                  {copied ? 'Copied' : 'Copy code'}
                </Button>
              </div>
              {tab === 'blog' ? (
                <div className="mb-3 space-y-1.5 text-sm text-muted">
                  <p>
                    Create a page called <b className="text-ink">Blog</b> on the website (for example <span className="font-mono text-ink">yourwebsite.com/blog</span>), paste this code on it and add the page to the menu. Works on WordPress, Wix, Shopify and plain HTML.
                  </p>
                  <p>Each article opens on that same page with its own link (…/blog?post=article-name), its own Google title and description, and article schema.</p>
                  {blogPage && (
                    <a href={blogPage} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand-800 hover:underline">
                      Open {blogPage} <ExternalLink className="size-3.5" />
                    </a>
                  )}
                </div>
              ) : (
                <p className="mb-3 text-sm text-muted">Paste this where the widget should appear on the website (homepage is best). Works on WordPress, Wix, Shopify and plain HTML.</p>
              )}
              <pre className="overflow-x-auto rounded-lg bg-canvas p-3 text-xs text-brand-900">{embed}</pre>
              {dirty && <p className="mt-2 text-xs font-medium text-amber-700">Save your changes so the website shows them.</p>}
              {activeBusinessId && <WidgetStatus businessId={activeBusinessId} widget={tab} row={widgetRow} suggestedUrl={tab === 'blog' ? blogPage : undefined} onChange={putWidgetRow} />}
            </Card>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  )
}
