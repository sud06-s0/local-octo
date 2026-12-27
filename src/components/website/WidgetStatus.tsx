// src/components/website/WidgetStatus.tsx
// Is this widget connected on the client's own website? (widget-check function, table widget_connections)
//   • "Check now": opens the page address entered here and looks for the widget code with this business's key; the
//     same check runs once a day by itself (planner).
//   • The widget also reports when it loads on a page (widget.js → widget-data) — covers Wix and React/Vercel sites,
//     where the code isn't in the page's HTML.
import { useEffect, useState } from 'react'
import { CheckCircle2, CircleDashed, Loader2, RefreshCw, TriangleAlert } from 'lucide-react'
import { Button, Input } from '../ui/primitives'
import { useToast } from '../ui/Toast'
import { invokeFn } from '../../lib/supabase'
import { cn } from '../../lib/utils'

export type WidgetKind = 'faq' | 'reviews' | 'gallery' | 'blog'
export interface WidgetRow {
  widget: string // or 'page:<path>' (page codes)
  page_url: string | null
  check_status: 'found' | 'wrong_key' | 'not_found' | 'unreachable' | null
  check_detail: string | null
  checked_at: string | null
  found_at: string | null
  loaded_at: string | null
  loaded_url: string | null
}

const DAY = 86_400_000
const recent = (iso: string | null, days: number) => !!iso && Date.now() - new Date(iso).getTime() < days * DAY
const when = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000)
  if (m < 2) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = Math.round(h / 24)
  return `${d} day${d === 1 ? '' : 's'} ago`
}

/** Status of one widget, as the app shows it */
export function widgetState(r: WidgetRow | undefined) {
  if (!r || (!r.page_url && !r.loaded_at)) return { tone: 'idle' as const, title: 'Not placed yet', detail: 'Paste the code on the website, enter the page address below and click Check now.' }
  const found = recent(r.found_at, 2)
  const loaded = recent(r.loaded_at, 3)
  if (found || loaded) {
    const how = [found && r.found_at ? `code found on the page ${when(r.found_at)}` : '', loaded && r.loaded_at ? `loaded on ${r.loaded_url?.replace(/^https?:\/\//, '') ?? 'the website'} ${when(r.loaded_at)}` : ''].filter(Boolean).join(' · ')
    return { tone: 'ok' as const, title: 'Connected — receiving updates', detail: `${how.charAt(0).toUpperCase()}${how.slice(1)}. New content shows on the website within about 5 minutes.` }
  }
  if (r.check_status === 'wrong_key') return { tone: 'bad' as const, title: 'Wrong business key', detail: r.check_detail ?? '' }
  if (r.check_status === 'unreachable') return { tone: 'bad' as const, title: 'Page could not be opened', detail: r.check_detail ?? '' }
  if (r.check_status === 'not_found') return { tone: 'bad' as const, title: 'Not found on the page', detail: r.check_detail ?? '' }
  if (r.loaded_at) return { tone: 'bad' as const, title: 'Not loading recently', detail: `Last loaded on ${r.loaded_url?.replace(/^https?:\/\//, '') ?? 'the website'} ${when(r.loaded_at)}. Check the code is still on the page.` }
  return { tone: 'idle' as const, title: 'Not checked yet', detail: 'Click Check now.' }
}

export function WidgetStatus({ businessId, widget, row, suggestedUrl, onChange }: { businessId: string; widget: string; row?: WidgetRow; suggestedUrl?: string; onChange: (r: WidgetRow) => void }) {
  const toast = useToast()
  const [url, setUrl] = useState(row?.page_url ?? '')
  const [busy, setBusy] = useState(false)
  useEffect(() => setUrl(row?.page_url ?? ''), [row?.page_url, widget])
  const st = widgetState(row)

  const check = async () => {
    const pageUrl = url.trim() || suggestedUrl || ''
    if (!pageUrl) return toast('Enter the page address where the widget is placed', 'error')
    setBusy(true)
    try {
      const r = await invokeFn<{ row: WidgetRow }>('widget-check', { action: 'check', businessId, widget, pageUrl })
      onChange(r.row)
      setUrl(r.row.page_url ?? pageUrl)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not check', 'error')
    } finally {
      setBusy(false)
    }
  }

  const Icon = st.tone === 'ok' ? CheckCircle2 : st.tone === 'bad' ? TriangleAlert : CircleDashed
  return (
    <div className={cn('mt-4 rounded-xl p-4 ring-1', st.tone === 'ok' ? 'bg-emerald-50 ring-emerald-200' : st.tone === 'bad' ? 'bg-amber-50 ring-amber-200' : 'bg-canvas ring-line')}>
      <div className="flex items-start gap-3">
        <Icon className={cn('mt-0.5 size-5 shrink-0', st.tone === 'ok' ? 'text-emerald-700' : st.tone === 'bad' ? 'text-amber-700' : 'text-muted')} />
        <div className="min-w-0">
          <p className={cn('text-[15px] font-semibold', st.tone === 'ok' ? 'text-emerald-900' : st.tone === 'bad' ? 'text-amber-950' : 'text-ink')}>{st.title}</p>
          {st.detail && <p className="mt-0.5 text-sm text-ink/75">{st.detail}</p>}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <div className="min-w-[240px] flex-1">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && check()} placeholder={suggestedUrl || 'https://www.theirwebsite.com/page-with-the-widget'} aria-label="Page address where the widget is placed" />
        </div>
        <Button size="sm" variant="outline" icon={busy ? Loader2 : RefreshCw} onClick={check} disabled={busy}>
          {busy ? 'Checking…' : 'Check now'}
        </Button>
      </div>
      <p className="mt-2 text-xs text-muted">Checked again by itself once a day. On Wix and React/Vercel sites, open the page once after pasting the code — the widget confirms itself when it loads.</p>
    </div>
  )
}
