// src/components/site/HostingPanel.tsx
// Publish & domain for a site made by the site builder (Website & AI SEO → AI website). Talks to the hosting function:
// Publish → preview address <slug>.localoctosites.com (hidden from Google, for the client to approve);
// Connect domain → the client adds the DNS records shown; Check now → once Cloudflare says active, the site opens only
// on the client's domain and the preview redirects there. Enquiries: where the contact form's messages are emailed
// (set any time — while building, at publishing or later), plus the latest ones received.
// Agency: "Set up hosting" uploads the Cloudflare Worker (once, and again after Worker changes).
import { useEffect, useState } from 'react'
import { CheckCircle2, Copy, ExternalLink, Eye, FileText, Globe, Loader2, Mail, RefreshCw, Rocket, Save, Trash2, UploadCloud, Wrench, X, Plus } from 'lucide-react'
import { Link } from 'react-router'
import { Button, Input } from '../ui/primitives'
import { Modal } from '../ui/Modal'
import { useToast } from '../ui/Toast'
import { askAi } from '../../lib/ai'
import { db, invokeFn } from '../../lib/supabase'
import { useAuth } from '../../store/AuthProvider'
import { cn } from '../../lib/utils'

interface Row {
  slug: string | null
  published: boolean
  domain: string | null
  apex: string | null
  domain_status: 'none' | 'pending' | 'active'
  enquiry_emails: string[]
}
interface Enquiry {
  id: string
  name: string
  phone: string
  email: string
  message: string
  emailed_to: string[]
  created_at: string
}
interface PageRow {
  rowId: string
  keyword: string
  service: string
  slug: string | null
  /** The service has its page at this address already (another keyword of it) */
  opens?: string | null
  /** Why it needs no page of its own (null: it has or should get one), and the page that covers it */
  reason?: string | null
  uses?: string | null
  /** Which text goes first on the page; check = not compared yet; null = there is only this one */
  text?: 'new' | 'website' | 'check' | null
  /** live = as on the website; the others wait for "Sync with website" */
  state?: 'live' | 'new' | 'changed' | 'removing' | null
  title: string
  builtAt: string | null
}
interface HostInfo {
  hostname: string
  status: string
  ssl: string
  errors: string[]
  txt: { name: string; value: string } | null
}
interface Status {
  status: 'none' | 'pending' | 'active'
  domain?: string | null
  apex?: string | null
  main?: HostInfo | null
  apexHost?: HostInfo | null
  records: { type: string; name: string; value: string; note: string }[]
}

const BASE = 'localoctosites.com'

export function HostingPanel({ businessId }: { businessId: string }) {
  const toast = useToast()
  const { isAgency } = useAuth()
  const [row, setRow] = useState<Row | null>(null)
  const [st, setSt] = useState<Status | null>(null)
  const [busy, setBusy] = useState('')
  const [input, setInput] = useState('')
  const [emails, setEmails] = useState<string[]>([])
  const [draft, setDraft] = useState('')
  const [enquiries, setEnquiries] = useState<Enquiry[]>([])
  const [pages, setPages] = useState<PageRow[] | null>(null)
  const [building, setBuilding] = useState('') // '' | 'all' | 'compare' | 'sync' | rowId | del-<rowId> | see-<rowId>
  const [shown, setShown] = useState<{ title: string; html: string } | null>(null) // a page before the sync
  const [aiWait, setAiWait] = useState(0) // seconds until the AI's minute limit opens again

  const load = async () => {
    const { data, error } = await db().from('business_sites').select('slug, published, domain, apex, domain_status, enquiry_emails').eq('business_id', businessId).maybeSingle()
    if (error) return toast(/slug|enquiry/.test(error.message) ? 'Run the SQL for hosting first (20261214000004 and 20261214000005)' : error.message, 'error')
    setRow(data as Row)
    setEmails(((data as Row | null)?.enquiry_emails ?? []) as string[])
    void db()
      .from('site_enquiries')
      .select('id, name, phone, email, message, emailed_to, created_at')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(5)
      .then(({ data: e }) => setEnquiries((e ?? []) as Enquiry[]))
    return data as Row | null
  }
  const check = async (quiet = false) => {
    setBusy('check')
    try {
      const r = await invokeFn<Status>('hosting', { action: 'domain-status', businessId })
      setSt(r)
      await load()
      if (!quiet) toast(r.status === 'active' ? 'The domain is live' : 'Not live yet — check the DNS records below')
    } catch (e) {
      if (!quiet) toast(e instanceof Error ? e.message : 'Could not check', 'error')
    } finally {
      setBusy('')
    }
  }
  const loadPages = () =>
    invokeFn<{ rows: PageRow[] }>('hosting', { action: 'pages', businessId })
      .then((r) => setPages(r.rows))
      .catch(() => setPages([]))
  const syncPages = async () => {
    setBuilding('sync')
    try {
      const x = await invokeFn<{ online: number; removed: number }>('hosting', { action: 'pages-sync', businessId })
      await loadPages()
      toast(`Website updated: ${[x.online && `${x.online} page${x.online === 1 ? '' : 's'} put online`, x.removed && `${x.removed} removed`].filter(Boolean).join(', ') || 'nothing had changed'}. It shows within 5 minutes`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not sync', 'error')
      void loadPages()
    } finally {
      setBuilding('')
    }
  }
  const deletePage = async (pg: PageRow, undo = false) => {
    if (!undo && !window.confirm(pg.state === 'new' ? `Delete the page "${pg.service}"? It was never on the website. This can't be undone.` : `Delete /${pg.slug}? It comes off the website when you click Sync with website. Until then you can undo it.`)) return
    setBuilding(`del-${pg.rowId}`)
    try {
      await invokeFn('hosting', { action: 'page-delete', businessId, rowId: pg.rowId, undo })
      await loadPages()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not delete', 'error')
    } finally {
      setBuilding('')
    }
  }
  const previewPage = async (pg: PageRow) => {
    setBuilding(`see-${pg.rowId}`)
    try {
      const x = await invokeFn<{ html: string }>('hosting', { action: 'page-preview', businessId, rowId: pg.rowId })
      setShown({ title: pg.service, html: x.html })
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not open the preview', 'error')
    } finally {
      setBuilding('')
    }
  }
  const comparePages = async () => {
    setBuilding('compare')
    try {
      let replaced = 0
      let done = 0
      for (let n = 0; n < 40; n++) {
        const r = await askAi<{ slug?: string; replaced?: boolean; remaining: number }>('hosting', { action: 'pages-compare', businessId }, setAiWait)
        if (r.slug) done++
        if (r.replaced) replaced++
        if (!r.remaining) break
      }
      await loadPages()
      toast(`${done} page${done === 1 ? '' : 's'} compared: ${replaced} now use the new text, ${done - replaced} keep the website’s text`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not compare', 'error')
      void loadPages()
    } finally {
      setBuilding('')
    }
  }
  /** A page of its own for a service that is like another one. Its text is there already → no AI, else it is written. */
  const createAnyway = async (pg: PageRow) => {
    if (!pg.slug) return buildPages(pg.rowId, false, true)
    setBuilding(pg.rowId)
    try {
      await invokeFn('hosting', { action: 'page-apart', businessId, rowId: pg.rowId })
      await loadPages()
      toast('It gets its own page. Click Sync with website to put it online')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not create the page', 'error')
    } finally {
      setBuilding('')
    }
  }
  const buildPages = async (rowId?: string, rebuild = false, anyway = false) => {
    setBuilding(rowId ?? 'all')
    try {
      let made = 0
      const errors: string[] = []
      // One page per call; keep going until none are left (the AI's limit per minute is waited out)
      const skip: string[] = []
      for (let round = 0; round < 40; round++) {
        const r = await askAi<{ built: string[]; kept?: string[]; failed?: string[]; remaining?: number; message?: string; tried?: string[] }>('hosting', { action: 'pages-build', businessId, rowId, rebuild, anyway, skip }, setAiWait)
        skip.push(...(r.tried ?? []))
        if (r.built.length) void loadPages()
        made += r.built.length
        errors.push(...(r.failed ?? []))
        if (r.message && !made) toast(r.message)
        if (r.kept?.length) toast('The page that is online is better, so it stays')
        if (rowId || !r.remaining || (!r.tried?.length && !r.built.length)) break
      }
      await loadPages()
      if (made) toast(`${made} service page${made === 1 ? '' : 's'} ready. Click Sync with website to put ${made === 1 ? 'it' : 'them'} online`)
      if (errors.length) toast(errors[0], 'error')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not write the pages', 'error')
    } finally {
      setBuilding('')
    }
  }
  useEffect(() => {
    setSt(null)
    setPages(null)
    void loadPages()
    void load().then((r) => {
      if (r?.domain) void check(true)
    })
  }, [businessId]) // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (action: string, extra: Record<string, unknown> = {}, done?: string) => {
    setBusy(action)
    try {
      const r = await invokeFn<Status & { previewUrl?: string }>('hosting', { action, businessId, ...extra })
      if (action === 'domain-add') {
        setSt(r)
        setInput('')
      }
      if (action === 'domain-remove') setSt(null)
      await load()
      if (done) toast(done)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Something went wrong', 'error')
    } finally {
      setBusy('')
    }
  }
  const setup = async () => {
    setBusy('setup')
    try {
      await invokeFn('hosting', { action: 'setup' })
      toast('Hosting is set up on Cloudflare')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not set up hosting', 'error')
    } finally {
      setBusy('')
    }
  }
  const addEmail = () => {
    const e = draft.trim().replace(/,$/, '').toLowerCase()
    if (!e) return
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return toast('Enter a valid email', 'error')
    if (!emails.includes(e)) setEmails([...emails, e].slice(0, 5))
    setDraft('')
  }
  const saveEmails = async () => {
    const list = draft.trim() ? [...emails, draft.trim().toLowerCase()] : emails
    setBusy('emails')
    try {
      const r = await invokeFn<{ emails: string[] }>('hosting', { action: 'enquiry-emails', businessId, emails: list })
      setEmails(r.emails)
      setDraft('')
      await load()
      toast(r.emails.length ? 'Enquiries will be emailed there' : 'No email set — enquiries are only saved here')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save', 'error')
    } finally {
      setBusy('')
    }
  }
  const emailsChanged = draft.trim() !== '' || JSON.stringify(emails) !== JSON.stringify(row?.enquiry_emails ?? [])

  const copy = (t: string) => {
    void navigator.clipboard.writeText(t)
    toast('Copied')
  }

  if (!row) return null
  const preview = row.slug ? `https://${row.slug}.${BASE}` : ''
  const live = row.domain_status === 'active' && row.domain
  const spin = (a: string) => (busy === a ? Loader2 : undefined)

  // Services like another one are listed below, with the reason (a page being deleted stays above, with its Undo)
  const notNeeded = (pages ?? []).filter((pg) => pg.reason && pg.state !== 'removing')
  const wanted = (pages ?? []).filter((pg) => !notNeeded.includes(pg))
  const waiting = (pages ?? []).filter((pg) => pg.state && pg.state !== 'live').length

  return (
    <div className="mt-5 space-y-4 border-t border-line pt-5">
      {/* 1. Publish */}
      <section className="rounded-xl border border-line p-4">
        <p className="flex items-center gap-2 text-[17px] font-semibold text-ink">
          <Rocket className="size-5 text-brand-700" /> Publish
        </p>
        {!row.published ? (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
            <p className="text-[15px] text-ink/80">Put the website online at a preview address you can send the client for approval. Google won’t see it.</p>
            <Button icon={spin('publish') ?? Rocket} disabled={!!busy} onClick={() => run('publish', {}, 'Published — open the preview link')}>
              Publish website
            </Button>
          </div>
        ) : (
          <div className="mt-2 space-y-2">
            <p className="text-[15px] text-ink">
              {live ? (
                <>
                  <span className="mr-2 inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-sm font-semibold text-emerald-900">
                    <CheckCircle2 className="size-4" /> Live
                  </span>
                  <a href={`https://${row.domain}`} target="_blank" rel="noreferrer" className="font-semibold text-brand-800 hover:underline">
                    https://{row.domain}
                  </a>
                </>
              ) : (
                <>
                  <span className="mr-2 rounded-full bg-amber-100 px-2.5 py-0.5 text-sm font-semibold text-amber-950">Preview</span>
                  <a href={preview} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-brand-800 hover:underline">
                    {preview} <ExternalLink className="size-4" />
                  </a>
                  <button onClick={() => copy(preview)} className="ml-2 rounded p-1 text-muted hover:bg-canvas hover:text-ink" aria-label="Copy link">
                    <Copy className="size-4" />
                  </button>
                </>
              )}
            </p>
            <p className="text-sm text-ink/70">
              {live
                ? `The website opens only on ${row.domain}; the preview address now redirects there. Edits show within about 5 minutes.`
                : 'Hidden from Google. Send this link to the client to approve, then connect their domain below. Edits show within about 5 minutes.'}
            </p>
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => window.confirm('Take the website offline?') && run('unpublish', {}, 'The website is offline')}>
              Unpublish
            </Button>
          </div>
        )}
      </section>

      {/* 2. Domain */}
      {row.published && (
        <section className="rounded-xl border border-line p-4">
          <p className="flex items-center gap-2 text-[17px] font-semibold text-ink">
            <Globe className="size-5 text-brand-700" /> Client’s domain
          </p>
          {!row.domain ? (
            <div className="mt-2">
              <p className="text-[15px] text-ink/80">Once the client approves, connect their own domain. After that the website opens only on their domain.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Input value={input} onChange={(e) => setInput(e.target.value)} placeholder="theirbusiness.com" className="max-w-sm" />
                <Button icon={spin('domain-add') ?? Globe} disabled={!input.trim() || !!busy} onClick={() => run('domain-add', { domain: input }, 'Domain added — now add the DNS records shown')}>
                  Connect domain
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-2 space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-[15px]">
                <b className="text-ink">{row.domain}</b>
                {row.apex && <span className="text-ink/70">(and {row.apex}, which redirects to it)</span>}
                <span className={cn('rounded-full px-2.5 py-0.5 text-sm font-semibold', live ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-950')}>
                  {live ? 'Live' : 'Waiting for DNS'}
                </span>
              </div>

              {!live && (
                <>
                  <p className="text-[15px] text-ink">
                    Add these records where the client’s domain is managed (GoDaddy, BigRock, Hostinger, Cloudflare…) → <b>DNS</b>. Remove any old A or CNAME record with the same name first.
                  </p>
                  {(() => {
                    // Order: 1–2 required (www + ownership TXT), 3 the bare domain by CNAME if allowed, else 4–5 forwarding
                    type Rec = { n: number; type: string; name: string; value: string; note: string; tag: 'Required' | 'Try first' | 'If 3 is not allowed' }
                    const list = st?.records ?? []
                    const find = (type: string, name: string) => list.find((r) => r.type === type && r.name === name)
                    const recs: Rec[] = []
                    const add = (r: Omit<Rec, 'n'>) => recs.push({ ...r, n: recs.length + 1 })
                    const www = list.find((r) => r.type === 'CNAME' && r.name !== '@')
                    if (www) add({ ...www, note: `Points ${row.domain} to the website.`, tag: 'Required' })
                    if (st?.main?.txt) add({ type: 'TXT', name: st.main.txt.name.replace(`.${row.apex ?? row.domain}`, ''), value: st.main.txt.value, note: `Proves ${row.apex ?? row.domain} belongs to the client, so the secure (https) certificate can be issued.`, tag: 'Required' })
                    const cnameAt = find('CNAME', '@')
                    const aAt = find('A', '@')
                    const fwd = find('TXT', 'fwd')
                    if (cnameAt) add({ ...cnameAt, note: `Opens ${row.apex} (without www). Works only where the DNS allows a CNAME on @ (Cloudflare, Namecheap ALIAS…). If it is refused (BigRock, GoDaddy, Wix…), skip it and add 4 and 5 instead.`, tag: 'Try first' })
                    if (aAt) add({ ...aAt, note: `Only if 3 is not allowed: sends ${row.apex} to https://${row.domain} (free forwarding, forwarddomain.net). Delete any other A record on @ first. On BigRock / GoDaddy leave the name empty or type @.`, tag: 'If 3 is not allowed' })
                    if (fwd) add({ ...fwd, note: 'Only with 4: tells the forwarding where to send visitors.', tag: 'If 3 is not allowed' })
                    // Same order and wording as the table, ready to paste into WhatsApp or email for the client
                    const copyAll = () => {
                      const line = (r: Rec) => [`${r.n}. ${r.type}`, `   Name / Host: ${r.name}`, `   Value: ${r.value}`].join('\n')
                      const req = recs.filter((r) => r.tag === 'Required')
                      const first = recs.filter((r) => r.tag === 'Try first')
                      const alt = recs.filter((r) => r.tag === 'If 3 is not allowed')
                      const parts = [
                        `DNS records for ${row.domain}${row.apex ? ` (and ${row.apex})` : ''}`,
                        'Add these where the domain is managed (GoDaddy, BigRock, Hostinger, Cloudflare…) → DNS. Remove any old A or CNAME record with the same name first.',
                        req.length ? `REQUIRED (add both):\n\n${req.map(line).join('\n\n')}` : '',
                        first.length ? `FOR ${row.apex} WITHOUT www — try this first:\n\n${first.map(line).join('\n\n')}` : '',
                        alt.length ? `IF 3 IS NOT ALLOWED (the DNS refuses a CNAME on @) — skip 3 and add these two instead:\n\n${alt.map(line).join('\n\n')}` : '',
                        'DNS changes usually take 5–30 minutes (sometimes a few hours).',
                      ]
                      copy(parts.filter(Boolean).join('\n\n'))
                    }
                    return (
                      <>
                      <div className="flex justify-end">
                        <Button size="sm" variant="outline" icon={Copy} onClick={copyAll}>
                          Copy all records
                        </Button>
                      </div>
                      <div className="overflow-x-auto rounded-lg border border-line">
                        <table className="w-full text-left text-[15px]">
                          <thead className="bg-canvas text-sm text-ink/70">
                            <tr>
                              <th className="px-3 py-2">#</th>
                              <th className="px-3 py-2">Type</th>
                              <th className="px-3 py-2">Name / Host</th>
                              <th className="px-3 py-2">Value / Points to</th>
                            </tr>
                          </thead>
                          <tbody>
                            {recs.map((r) => (
                              <tr key={`${r.type}-${r.name}`} className={cn('border-t border-line align-top', r.tag === 'If 3 is not allowed' && 'bg-canvas/60')}>
                                <td className="px-3 py-2">
                                  <span className="flex size-7 items-center justify-center rounded-full bg-brand-700 text-sm font-bold text-white">{r.n}</span>
                                </td>
                                <td className="px-3 py-2 font-mono font-semibold text-ink">{r.type}</td>
                                <td className="px-3 py-2 font-mono break-all text-ink">{r.name}</td>
                                <td className="px-3 py-2">
                                  <span
                                    className={cn(
                                      'mb-1 inline-block rounded-full px-2 py-0.5 text-xs font-semibold',
                                      r.tag === 'Required' ? 'bg-red-100 text-red-900' : r.tag === 'Try first' ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-950',
                                    )}
                                  >
                                    {r.tag}
                                  </span>
                                  <div>
                                    <span className="font-mono break-all text-ink">{r.value}</span>
                                    <button onClick={() => copy(r.value)} className="ml-1 rounded p-1 text-muted hover:bg-canvas hover:text-ink" aria-label="Copy">
                                      <Copy className="inline size-4" />
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      </>
                    )
                  })()}
                  {st?.main && (
                    <p className="text-sm text-ink/80">
                      Cloudflare: domain <b>{st.main.status}</b> · certificate <b>{st.main.ssl.replace(/_/g, ' ')}</b>
                      {st.main.errors.length > 0 && <span className="block text-red-800">{st.main.errors.join(' · ')}</span>}
                    </p>
                  )}
                  <p className="text-sm text-ink/70">DNS changes usually take 5–30 minutes (sometimes a few hours). Click Check now after adding the records.</p>
                </>
              )}

              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" icon={spin('check') ?? RefreshCw} disabled={!!busy} onClick={() => check()}>
                  Check now
                </Button>
                <Button size="sm" variant="ghost" icon={spin('domain-remove') ?? Trash2} disabled={!!busy} onClick={() => window.confirm(`Disconnect ${row.domain}?`) && run('domain-remove', {}, 'Domain disconnected')}>
                  Disconnect domain
                </Button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* 3. Service pages (one per service) */}
      <section className="rounded-xl border border-line p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-[17px] font-semibold text-ink">
            <FileText className="size-5 text-brand-700" /> Service pages
          </p>
          {!!pages?.length && (
            <Button icon={building === 'sync' ? Loader2 : UploadCloud} disabled={!!building || !waiting} onClick={() => void syncPages()}>
              {building === 'sync' ? 'Syncing…' : waiting ? `Sync with website (${waiting})` : 'Website is up to date'}
            </Button>
          )}
        </div>
        <p className="mt-1 text-[15px] text-ink/80">
          One page per service of the <Link to="/business/content-map" className="font-medium text-brand-800 hover:underline">Content Map</Link>, with its description, basic info, photos, questions, areas and reviews. New, rewritten and deleted pages change on the website only when you click <b>Sync with website</b>.
        </p>
        {pages === null ? (
          <Loader2 className="mt-3 size-5 animate-spin text-brand-700" />
        ) : !pages.length ? (
          <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">No keywords in the Content Map yet — add them there first.</p>
        ) : (
          <>
            {!!wanted.length && <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
              {wanted.map((pg) => (
                <li key={pg.rowId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-[15px] font-medium text-ink">{pg.service}</p>
                    {pg.state === 'removing' ? (
                      <span className="text-sm text-ink/70 line-through">/{pg.slug}</span>
                    ) : pg.state === 'new' ? (
                      <span className="text-sm text-ink/70">/{pg.slug}</span>
                    ) : pg.slug && !row.published ? (
                      <span className="text-sm text-ink/70">/{pg.slug} · goes live when the website is published</span>
                    ) : pg.slug ? (
                      <a href={`${live ? `https://${row.domain}` : preview}/${pg.slug}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-brand-800 hover:underline">
                        /{pg.slug} <ExternalLink className="size-3.5" />
                      </a>
                    ) : (
                      <span className="text-sm text-amber-900">No page yet</span>
                    )}
                    {pg.state && pg.state !== 'live' && (
                      <span className={`ml-2 inline-block rounded-md px-2 py-0.5 text-sm font-medium ${pg.state === 'removing' ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-950'}`}>{pg.state === 'removing' ? 'Deleted at the next sync' : pg.state === 'new' ? 'Not on the website yet' : 'New text waits for the sync'}</span>
                    )}
                    {pg.text && pg.state !== 'removing' && <span className="ml-2 text-sm text-ink/70">{pg.text === 'new' ? 'New text is better: used first' : pg.text === 'website' ? 'Website’s text is better: kept first' : 'Not compared yet'}</span>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {pg.state === 'removing' ? (
                      <Button size="sm" variant="outline" disabled={!!building} onClick={() => void deletePage(pg, true)}>Undo</Button>
                    ) : (
                      <>
                        {(pg.state === 'new' || pg.state === 'changed') && (
                          <Button size="sm" variant="outline" icon={building === `see-${pg.rowId}` ? Loader2 : Eye} disabled={!!building} onClick={() => void previewPage(pg)}>Preview</Button>
                        )}
                        <Button size="sm" variant="outline" icon={building === pg.rowId ? Loader2 : RefreshCw} disabled={!!building} onClick={() => buildPages(pg.rowId)}>
                          {building === pg.rowId && aiWait ? `Goes on in ${aiWait} s` : pg.slug ? 'Rewrite' : 'Write page'}
                        </Button>
                        {pg.slug && (
                          <button onClick={() => void deletePage(pg)} disabled={!!building} aria-label={`Delete the page ${pg.service} /${pg.slug}`} title="Delete page" className="rounded-lg p-2 text-red-700 hover:bg-red-50 disabled:opacity-40">
                            <Trash2 className="size-4" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {pages.some((pg) => pg.text === 'check') && (
                <Button variant="outline" icon={building === 'compare' ? Loader2 : RefreshCw} disabled={!!building} onClick={() => void comparePages()}>
                  {building === 'compare' ? (aiWait ? `Goes on in ${aiWait} s` : 'Comparing…') : 'Compare and keep the better text'}
                </Button>
              )}
              {wanted.some((pg) => !pg.slug) && (
                <Button icon={building === 'all' ? Loader2 : FileText} disabled={!!building} onClick={() => buildPages()}>
                  {building === 'all' ? (aiWait ? `AI limit per minute, goes on in ${aiWait} s` : 'Writing pages…') : `Write ${wanted.filter((pg) => !pg.slug).length} missing page${wanted.filter((pg) => !pg.slug).length === 1 ? '' : 's'}`}
                </Button>
              )}
              <p className="text-sm text-ink/70">
                {live ? 'Each keyword’s website page and post buttons point to its page.' : 'Once the client’s domain is live, each keyword’s website page and post buttons switch to its page.'} Facts, answers and reviews added to the map show on the page within about 5 minutes; rewrite to refresh the text. A deleted page’s old address leads to the page of that service, or to Services.
              </p>
            </div>
            {!!notNeeded.length && (
              <div className="mt-5">
                <p className="text-[16px] font-semibold text-ink">No own page needed ({notNeeded.length})</p>
                <p className="mt-0.5 text-[15px] text-ink/80">Not written, so no AI is used for them. You can still create one.</p>
                <ul className="mt-2 divide-y divide-line rounded-lg border border-line bg-canvas">
                  {notNeeded.map((pg) => (
                    <li key={pg.rowId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2.5">
                      <div className="min-w-0 flex-1 basis-64">
                        <p className="text-[15px] font-medium text-ink">{pg.service}</p>
                        <p className="text-[15px] text-ink/80">{pg.reason}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button size="sm" variant="outline" icon={building === pg.rowId ? Loader2 : Plus} disabled={!!building} onClick={() => void createAnyway(pg)}>
                          {building === pg.rowId && aiWait ? `Goes on in ${aiWait} s` : 'Create anyway'}
                        </Button>
                        {pg.slug && (
                          <button onClick={() => void deletePage(pg)} disabled={!!building} aria-label={`Delete the page ${pg.service} /${pg.slug}`} title="Delete page" className="rounded-lg p-2 text-red-700 hover:bg-red-50 disabled:opacity-40">
                            <Trash2 className="size-4" />
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </section>

      {shown && (
        <Modal open size="xl" onClose={() => setShown(null)} title={`${shown.title}: before the sync`}>
          <iframe title={`Preview of ${shown.title}`} srcDoc={shown.html} sandbox="" className="h-[70vh] w-full rounded-lg border border-line bg-white" />
        </Modal>
      )}

      {/* 4. Enquiries */}
      <section className="rounded-xl border border-line p-4">
        <p className="flex items-center gap-2 text-[17px] font-semibold text-ink">
          <Mail className="size-5 text-brand-700" /> Contact form enquiries
        </p>
        <p className="mt-1 text-[15px] text-ink/80">Messages sent from the website’s contact form are emailed here (up to 5 addresses) and kept below. You can change this any time.</p>
        {!emails.length && !draft && (
          <p className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">No email set yet — enquiries are only saved here, nobody gets an email.</p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {emails.map((e) => (
            <span key={e} className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-3 py-1 text-[15px] text-ink">
              {e}
              <button onClick={() => setEmails(emails.filter((x) => x !== e))} className="rounded-full p-0.5 text-muted hover:text-ink" aria-label={`Remove ${e}`}>
                <X className="size-3.5" />
              </button>
            </span>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault()
                addEmail()
              }
            }}
            placeholder="owner@theirbusiness.com"
            className="max-w-sm"
          />
          <Button icon={spin('emails') ?? Save} disabled={!!busy || !emailsChanged} onClick={saveEmails}>
            Save
          </Button>
        </div>
        {enquiries.length > 0 && (
          <div className="mt-4">
            <p className="text-sm font-semibold text-ink">Latest enquiries</p>
            <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
              {enquiries.map((q) => (
                <li key={q.id} className="px-3 py-2 text-[15px]">
                  <p className="text-ink">
                    <b>{q.name}</b> · <a href={`tel:${q.phone}`} className="text-brand-800 hover:underline">{q.phone}</a>
                    {q.email && <> · {q.email}</>}
                    <span className="ml-2 text-sm text-ink/60">{new Date(q.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
                  </p>
                  {q.message && <p className="mt-0.5 text-ink/80">{q.message}</p>}
                  <p className="mt-0.5 text-xs text-ink/60">{q.emailed_to.length ? `Emailed to ${q.emailed_to.join(', ')}` : 'Not emailed (no email set)'}</p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {isAgency && (
        <p className="text-sm text-ink/70">
          First time only (agency): upload the hosting Worker to Cloudflare.{' '}
          <button onClick={setup} disabled={!!busy} className="inline-flex items-center gap-1 font-semibold text-brand-800 hover:underline disabled:opacity-50">
            {busy === 'setup' ? <Loader2 className="size-4 animate-spin" /> : <Wrench className="size-4" />} Set up hosting
          </button>
        </p>
      )}
    </div>
  )
}
