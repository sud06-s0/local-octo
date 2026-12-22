// src/components/website/WebsiteConnection.tsx
// Website & AI SEO → own website: "Website connection". Connect the business's WordPress site (Local Octo Connector
// plugin) or HTML site (localocto.php) once; after that the app sends updates every hour — blog articles as real pages,
// FAQ / reviews / gallery sections — until stopped here or the business is deleted. Stop / Resume, Sync now, Disconnect.
// Server: site-sync function (table site_connections). Files: public/downloads/.
import { useEffect, useState } from 'react'
import { CheckCircle2, Copy, Download, Loader2, PauseCircle, PlayCircle, RefreshCw, Unplug, XCircle } from 'lucide-react'
import { Button, Card } from '../ui/primitives'
import { invokeFn } from '../../lib/supabase'
import { useToast } from '../ui/Toast'
import { cn } from '../../lib/utils'

type Kind = 'wordpress' | 'html'
interface Conn {
  key: string
  kind: Kind
  enabled: boolean
  site_url: string | null
  endpoint: string | null
  last_sync_at: string | null
  last_result: { created?: number; updated?: number; removed?: number; total?: number; sections?: string[]; error?: string | null } | null
  last_ping_at: string | null
  last_ping_error: string | null
}

function ago(iso: string | null) {
  if (!iso) return 'never'
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} days ago`
}

export function WebsiteConnection({ businessId, siteUrl }: { businessId: string; siteUrl: string }) {
  const toast = useToast()
  const [conn, setConn] = useState<Conn | null | undefined>(undefined)
  const [busy, setBusy] = useState('')

  const call = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(action)
    try {
      const r = await invokeFn<{ connection: Conn | null }>('site-sync', { action, businessId, ...extra })
      setConn(r.connection)
      return r.connection
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Something went wrong')
      return undefined
    } finally {
      setBusy('')
    }
  }
  useEffect(() => {
    setConn(undefined)
    invokeFn<{ connection: Conn | null }>('site-sync', { action: 'status', businessId })
      .then((r) => setConn(r.connection))
      .catch(() => setConn(null))
  }, [businessId])

  const copy = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => toast(`${what} copied`))
  // localocto.php with this business's key filled in
  const downloadPhp = async () => {
    if (!conn) return
    const src = await (await fetch('/downloads/localocto.php.txt')).text()
    const blob = new Blob([src.replace('__LOCALOCTO_KEY__', conn.key)], { type: 'application/x-php' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'localocto.php'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }
  const disconnect = async () => {
    if (!window.confirm('Disconnect this website? It keeps everything it has, but gets no more updates. To connect again you need a new key.')) return
    await call('disconnect')
  }

  if (conn === undefined)
    return (
      <Card className="mb-5 flex items-center gap-2 p-6 text-[15px] text-muted">
        <Loader2 className="size-4 animate-spin" /> Checking the website connection…
      </Card>
    )

  // Not connected yet: pick the kind of website
  if (!conn)
    return (
      <Card className="mb-5 p-6">
        <p className="text-[17px] font-semibold text-ink">Website connection</p>
        <p className="mt-1 max-w-3xl text-[15px] text-muted">
          Set it up once on their website. After that, new blog articles become real pages on it (with photo and SEO description), and the FAQ, Google reviews and gallery sections stay up to date — every hour, with no need to log in to their website again.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button icon={busy === 'create' ? Loader2 : undefined} disabled={!!busy} onClick={() => call('create', { kind: 'wordpress' })}>
            Connect a WordPress website
          </Button>
          <Button variant="outline" disabled={!!busy} onClick={() => call('create', { kind: 'html' })}>
            Connect an HTML website (PHP hosting)
          </Button>
        </div>
        <p className="mt-3 text-sm text-muted">Wix and other site builders: use the widgets below for now.</p>
      </Card>
    )

  const connected = !!conn.last_sync_at
  const failed = conn.last_ping_error || conn.last_result?.error
  const state = !conn.enabled ? 'stopped' : !connected ? 'waiting' : failed ? 'failed' : 'ok'
  const badge = {
    ok: { icon: CheckCircle2, cls: 'bg-emerald-50 text-emerald-800 ring-emerald-200', text: 'Connected — sending updates every hour' },
    waiting: { icon: Loader2, cls: 'bg-amber-50 text-amber-800 ring-amber-200', text: 'Waiting for the website — finish the steps below' },
    failed: { icon: XCircle, cls: 'bg-red-50 text-red-800 ring-red-200', text: 'Last update didn’t reach the website' },
    stopped: { icon: PauseCircle, cls: 'bg-gray-100 text-gray-700 ring-gray-200', text: 'Updates stopped — the website keeps what it has' },
  }[state]
  const r = conn.last_result ?? {}
  const site = conn.site_url || siteUrl
  const phpUrl = site ? `${site.replace(/\/+$/, '')}/localocto.php?key=${conn.key}` : ''

  return (
    <Card className="mb-5 p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-[17px] font-semibold text-ink">Website connection · {conn.kind === 'wordpress' ? 'WordPress' : 'HTML website'}</p>
          <span className={cn('mt-2 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[14px] font-semibold ring-1 ring-inset', badge.cls)}>
            <badge.icon className={cn('size-4', state === 'waiting' && 'animate-spin')} />
            {badge.text}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {conn.enabled ? (
            <Button variant="outline" icon={busy === 'set' ? Loader2 : PauseCircle} disabled={!!busy} onClick={() => call('set', { enabled: false })}>
              Stop updates
            </Button>
          ) : (
            <Button icon={busy === 'set' ? Loader2 : PlayCircle} disabled={!!busy} onClick={() => call('set', { enabled: true })}>
              Resume updates
            </Button>
          )}
          {conn.enabled && connected && (
            <Button variant="outline" icon={busy === 'sync_now' ? Loader2 : RefreshCw} disabled={!!busy} onClick={async () => (await call('sync_now')) && toast('Website updated')}>
              Sync now
            </Button>
          )}
        </div>
      </div>

      {connected && (
        <div className="mt-4 grid gap-x-8 gap-y-1 text-[15px] text-ink sm:grid-cols-2">
          <p>
            <span className="text-muted">Website: </span>
            {site ? (
              <a href={site} target="_blank" rel="noreferrer" className="font-medium text-brand-800 hover:underline">
                {site}
              </a>
            ) : (
              '—'
            )}
          </p>
          <p>
            <span className="text-muted">Last update: </span>
            {ago(conn.last_sync_at)}
          </p>
          <p>
            <span className="text-muted">Articles on the website: </span>
            {r.total ?? 0}
            {r.created || r.updated || r.removed ? ` (last time ${r.created ?? 0} new, ${r.updated ?? 0} updated, ${r.removed ?? 0} removed)` : ''}
          </p>
          <p>
            <span className="text-muted">Sections placed: </span>
            {r.sections?.length ? r.sections.map((s) => ({ faq: 'FAQ', reviews: 'Reviews', gallery: 'Gallery', blog: 'Blog list' })[s] ?? s).join(', ') : 'none yet'}
          </p>
          {failed && <p className="font-medium text-red-700 sm:col-span-2">{failed}</p>}
        </div>
      )}

      {/* Setup, once */}
      <div className="mt-5 rounded-xl bg-canvas p-5 ring-1 ring-line">
        <p className="mb-3 text-[15px] font-semibold text-ink">{connected ? 'Setup (done once)' : 'Set it up on their website (once)'}</p>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted">Connection key</span>
          <code className="rounded-md bg-white px-2.5 py-1 text-[13px] text-ink ring-1 ring-line">{conn.key}</code>
          <Button size="sm" variant="outline" icon={Copy} onClick={() => copy(conn.key, 'Key')}>
            Copy
          </Button>
        </div>
        {conn.kind === 'wordpress' ? (
          <ol className="list-decimal space-y-2 pl-5 text-[15px] text-ink">
            <li>
              <a href="/downloads/localocto-connector.zip" download className="inline-flex items-center gap-1 font-medium text-brand-800 hover:underline">
                <Download className="size-4" /> Download the Local Octo plugin
              </a>
            </li>
            <li>In their WordPress: <b>Plugins → Add New → Upload Plugin</b> → choose the file → <b>Install</b> → <b>Activate</b>.</li>
            <li><b>Settings → Local Octo</b> → paste the connection key → <b>Save and connect</b>. The articles are added straight away as posts.</li>
            <li>
              Put the sections where they should show (a <b>Shortcode</b> block in the page editor):{' '}
              {['[localocto_faq]', '[localocto_reviews]', '[localocto_gallery]'].map((s) => (
                <button key={s} type="button" onClick={() => copy(s, s)} className="mr-1.5 rounded bg-white px-1.5 py-0.5 font-mono text-[13px] text-brand-800 ring-1 ring-line hover:bg-brand-50">
                  {s}
                </button>
              ))}
            </li>
          </ol>
        ) : (
          <ol className="list-decimal space-y-2 pl-5 text-[15px] text-ink">
            <li>
              <button type="button" onClick={downloadPhp} className="inline-flex items-center gap-1 font-medium text-brand-800 hover:underline">
                <Download className="size-4" /> Download localocto.php
              </button>{' '}
              (the key is already inside).
            </li>
            <li>Upload it to the website’s main folder, next to <b>index.html</b> (Hostinger: File Manager → public_html).</li>
            <li>
              In their pages, put these markers where each section should show (once):{' '}
              {['<!-- localocto:faq -->', '<!-- localocto:reviews -->', '<!-- localocto:gallery -->'].map((s) => (
                <button key={s} type="button" onClick={() => copy(s, 'Marker')} className="mr-1.5 rounded bg-white px-1.5 py-0.5 font-mono text-[13px] text-brand-800 ring-1 ring-line hover:bg-brand-50">
                  {s}
                </button>
              ))}
            </li>
            <li>
              Open it once in the browser:{' '}
              {phpUrl ? (
                <a href={phpUrl} target="_blank" rel="noreferrer" className="break-all font-medium text-brand-800 hover:underline">
                  {phpUrl.replace(/key=.*/, 'key=…')}
                </a>
              ) : (
                <span className="font-mono text-[13px]">https://theirdomain.com/localocto.php?key=…</span>
              )}
              . Articles are made as pages at <b>/blog/article-name/</b> with the design of their home page, and a list at <b>/blog/</b>.
            </li>
          </ol>
        )}
      </div>

      <div className="mt-4 flex justify-end">
        <Button variant="outline" className="border-red-300 text-red-700 hover:bg-red-50" icon={busy === 'disconnect' ? Loader2 : Unplug} disabled={!!busy} onClick={disconnect}>
          Disconnect
        </Button>
      </div>
    </Card>
  )
}
