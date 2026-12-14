// src/components/site/HostingPanel.tsx
// Publish & domain for a site made by the site builder (Website & AI SEO → AI website). Talks to the hosting function:
// Publish → preview address <slug>.localoctosites.com (hidden from Google, for the client to approve);
// Connect domain → the client adds the DNS records shown; Check now → once Cloudflare says active, the site opens only
// on the client's domain and the preview redirects there. Agency: "Set up hosting" uploads the Cloudflare Worker (once).
import { useEffect, useState } from 'react'
import { CheckCircle2, Copy, ExternalLink, Globe, Loader2, RefreshCw, Rocket, Trash2, Wrench } from 'lucide-react'
import { Button, Input } from '../ui/primitives'
import { useToast } from '../ui/Toast'
import { db, invokeFn } from '../../lib/supabase'
import { useAuth } from '../../store/AuthProvider'
import { cn } from '../../lib/utils'

interface Row {
  slug: string | null
  published: boolean
  domain: string | null
  apex: string | null
  domain_status: 'none' | 'pending' | 'active'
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

  const load = async () => {
    const { data, error } = await db().from('business_sites').select('slug, published, domain, apex, domain_status').eq('business_id', businessId).maybeSingle()
    if (error) return toast(error.message.includes('slug') ? 'Run the SQL for hosting first (20261214000004)' : error.message, 'error')
    setRow(data as Row)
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
  useEffect(() => {
    setSt(null)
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
  const copy = (t: string) => {
    void navigator.clipboard.writeText(t)
    toast('Copied')
  }

  if (!row) return null
  const preview = row.slug ? `https://${row.slug}.${BASE}` : ''
  const live = row.domain_status === 'active' && row.domain
  const spin = (a: string) => (busy === a ? Loader2 : undefined)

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
                    Add {st?.records.length === 1 ? 'this record' : 'these records'} where the client’s domain is managed (GoDaddy, Hostinger, Cloudflare…) → <b>DNS</b>. Remove any old A or CNAME record with the same name first.
                  </p>
                  <div className="overflow-x-auto rounded-lg border border-line">
                    <table className="w-full text-left text-[15px]">
                      <thead className="bg-canvas text-sm text-ink/70">
                        <tr>
                          <th className="px-3 py-2">Type</th>
                          <th className="px-3 py-2">Name / Host</th>
                          <th className="px-3 py-2">Value / Points to</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(st?.records ?? []).map((r) => (
                          <tr key={r.name} className="border-t border-line align-top">
                            <td className="px-3 py-2 font-mono font-semibold text-ink">{r.type}</td>
                            <td className="px-3 py-2 font-mono text-ink">{r.name}</td>
                            <td className="px-3 py-2">
                              <span className="font-mono text-ink">{r.value}</span>
                              <button onClick={() => copy(r.value)} className="ml-1 rounded p-1 text-muted hover:bg-canvas hover:text-ink" aria-label="Copy">
                                <Copy className="inline size-4" />
                              </button>
                              <p className="mt-1 text-sm text-ink/70">{r.note}</p>
                            </td>
                          </tr>
                        ))}
                        {st?.main?.txt && (
                          <tr className="border-t border-line align-top">
                            <td className="px-3 py-2 font-mono font-semibold text-ink">TXT</td>
                            <td className="px-3 py-2 font-mono break-all text-ink">{st.main.txt.name.replace(`.${row.apex ?? row.domain}`, '')}</td>
                            <td className="px-3 py-2">
                              <span className="font-mono break-all text-ink">{st.main.txt.value}</span>
                              <button onClick={() => copy(st.main!.txt!.value)} className="ml-1 rounded p-1 text-muted hover:bg-canvas hover:text-ink" aria-label="Copy">
                                <Copy className="inline size-4" />
                              </button>
                              <p className="mt-1 text-sm text-ink/70">Only if it still says “Waiting” an hour after the CNAME: proves the domain belongs to the client.</p>
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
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
