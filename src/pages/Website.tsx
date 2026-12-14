// src/pages/Website.tsx
// Website & AI SEO check (website link + Check now) and the website widgets for the selected business: FAQ, Reviews and Gallery.
// Each has Content and Styling, a live preview (rendered by public/widget.js, same as on the client's site) and the embed code.

import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ArrowDown, ArrowUp, Check, Copy, Loader2, Pencil, Plus, RefreshCw, Save, Search, Sparkles, Trash2, X } from 'lucide-react'
import { WebsiteSection, fmtDate, type WebsiteReport } from '../components/audit/AuditReport'
import { SpeedPanel, type SpeedReport } from '../components/website/SpeedPanel'
import { Button, Card, Input, PageHeader } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { useAuth } from '../store/AuthProvider'
import { useToast } from '../components/ui/Toast'
import { db, functionsBase, invokeFn } from '../lib/supabase'
import { AutoSwitch } from '../components/AutoSwitch'
import { cn } from '../lib/utils'
import { SiteBuilder } from '../components/site/SiteBuilder'
import { OptionCards } from '../components/ui/OptionCards'

type WidgetType = 'faq' | 'reviews' | 'gallery'
interface Faq {
  id: string
  question: string
  answer: string
  position: number
}
type Settings = Record<string, string | number | boolean>
interface LoWidget {
  render: (el: HTMLElement, type: WidgetType, data: unknown) => void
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
  const tab: WidgetType = tabParam === 'reviews' || tabParam === 'gallery' ? tabParam : 'faq'
  const [sub, setSub] = useState<'content' | 'styling'>('content')
  const ready = useWidgetScript()

  const [faqs, setFaqs] = useState<Faq[]>([])
  const [reviews, setReviews] = useState<unknown[]>([])
  const [photos, setPhotos] = useState<{ url: string }[]>([])
  const [all, setAll] = useState<Record<WidgetType, Settings>>({ faq: {}, reviews: {}, gallery: {} })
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
  // Mobile page speed: its own test (Check now), saved into site_check
  const [speedRunning, setSpeedRunning] = useState(false)
  const [speedError, setSpeedError] = useState('')
  const [looseSpeed, setLooseSpeed] = useState<SpeedReport | null>(null) // when there is no website check to save into
  const [lastClientCheck, setLastClientCheck] = useState<string | null>(null)
  const monthKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7)
  // Clients: 1 website check per calendar month; agency unlimited
  const checkUsed = !isAgency && !!lastClientCheck && monthKey(new Date(lastClientCheck)) === monthKey(new Date())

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
      db().from('business_photos').select('url').eq('business_id', activeBusinessId).order('created_at', { ascending: false }).limit(48),
    ]).then(([f, b, r, p]) => {
      if (off) return
      setLoading(false)
      if (f.error) toast(f.error.message.includes('faqs') ? 'Run the SQL for website widgets first' : f.error.message)
      setFaqs((f.data ?? []) as Faq[])
      const ws = ((b.data?.widget_settings as Record<WidgetType, Settings> | undefined) ?? {}) as Record<WidgetType, Settings>
      const next = { faq: ws.faq ?? {}, reviews: ws.reviews ?? {}, gallery: ws.gallery ?? {} }
      setAll(next)
      setSavedAll(JSON.stringify(next))
      setReviews(r.data ?? [])
      setPhotos((p.data ?? []) as { url: string }[])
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
    window.LocalOctoWidget.render(preview.current, tab, {
      settings,
      business: { name: biz.name, reviewUrl: biz.reviewLink || '#', rating: biz.googleRating ?? null, reviewCount: biz.googleReviewCount ?? null },
      items: tab === 'faq' ? faqs : tab === 'gallery' ? photos : (reviews as { rating: number }[]).filter((x) => x.rating >= minRating).slice(0, count),
    })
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

  return (
    <div className="w-full">
      <PageHeader className="[&_h1]:text-[20px]" title="Website &amp; AI SEO" subtitle="Build an AI website from the Google profile, check any website for Google and AI search, and add FAQ, Reviews and Gallery widgets" />
      {activeBusinessId && <SiteBuilder key={activeBusinessId} businessId={activeBusinessId} />}

      <Card className="mb-5 p-5">
        <p className="mb-1 font-medium text-ink">Website & AI SEO check</p>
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
      </Card>
      {check && (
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
      {(check?.report.reachable || siteUrl.trim()) && (
        <SpeedPanel speed={check?.report.pagespeed ?? looseSpeed} running={speedRunning} error={speedError} onCheck={runSpeed} disabled={checking} />
      )}

      <h2 className="mb-3 text-lg font-semibold text-ink">Website widgets</h2>

      <OptionCards
        className="mb-5"
        value={tab}
        onChange={(t) => setParams({ tab: t })}
        options={[
          ['faq', 'FAQ widget', 'Questions and answers with FAQ schema'],
          ['reviews', 'Reviews widget', 'Your best Google reviews'],
          ['gallery', 'Gallery widget', 'Photos from your uploads'],
        ] as const}
      />

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-brand-700" />
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,420px)_1fr]">
          <Card className="p-5">
            <div className="mb-4 inline-flex rounded-lg border border-line p-0.5 text-sm">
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
                <p className="mt-3 text-xs text-muted">FAQ changes show on the website within about 5 minutes.</p>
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
                {color('textColor', 'Text colour')}
                {color('backgroundColor', 'Background')}
                {color('accentColor', 'Accent colour')}
                <label className="flex items-center justify-between gap-3">
                  <span className="text-ink">Corner roundness</span>
                  <input type="range" min={0} max={24} value={Number(settings.borderRadius)} onChange={(e) => set('borderRadius', Number(e.target.value))} className="w-36 accent-[var(--color-brand-700)]" />
                </label>
              </div>
            )}

            {(sub === 'styling' || tab !== 'faq') && (
              <div className="mt-5 flex justify-end">
                <Button icon={saving ? Loader2 : Save} onClick={saveSettings} disabled={saving || !dirty}>
                  {dirty ? 'Save' : 'Saved'}
                </Button>
              </div>
            )}
          </Card>

          <div className="min-w-0 space-y-5">
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Preview</p>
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
              <p className="mb-3 text-sm text-muted">Paste this where the widget should appear on the website (homepage is best). Works on WordPress, Wix, Shopify and plain HTML.</p>
              <pre className="overflow-x-auto rounded-lg bg-canvas p-3 text-xs text-brand-900">{embed}</pre>
              {dirty && <p className="mt-2 text-xs font-medium text-amber-700">Save your changes so the website shows them.</p>}
            </Card>
          </div>
        </div>
      )}
    </div>
  )
}
