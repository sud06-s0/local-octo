// src/components/website/WebsiteChoice.tsx
// Website & AI SEO, for a business with no website built here yet: first one question — a Local Octo website or the
// business's own website (saved in businesses.widget_settings.websiteMode). Own website → OwnWebsiteCard: the address
// from the Google profile (or the one saved here), editable, saved to the app and, if ticked, to Google too.
import { useEffect, useState } from 'react'
import { Check, ExternalLink, Globe, LayoutTemplate, Loader2, Save } from 'lucide-react'
import { Button, Card, Input } from '../ui/primitives'
import { invokeFn } from '../../lib/supabase'
import { useToast } from '../ui/Toast'
import { cn } from '../../lib/utils'

export type WebsiteMode = 'localocto' | 'own'

export function WebsiteQuestion({ onPick, busy }: { onPick: (m: WebsiteMode) => void; busy: WebsiteMode | null }) {
  const options: { id: WebsiteMode; icon: typeof Globe; title: string; text: string }[] = [
    { id: 'localocto', icon: LayoutTemplate, title: 'Local Octo website', text: 'We build a complete website from the Google profile and host it. FAQs and blog articles are added to it automatically.' },
    { id: 'own', icon: Globe, title: 'Their own website', text: 'Keep the website they already have. We check it for Google and AI search and give FAQ, Reviews, Gallery and Blog widgets to add to it.' },
  ]
  return (
    <Card className="mb-5 p-6">
      <p className="text-[19px] font-semibold text-ink">Which website will this business use?</p>
      <p className="mt-1 text-[15px] text-muted">Pick one to continue. You can change it later.</p>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            disabled={!!busy}
            onClick={() => onPick(o.id)}
            className="group flex items-start gap-4 rounded-xl border-2 border-line bg-white p-5 text-left transition-colors hover:border-brand-500 hover:bg-brand-50 disabled:opacity-60"
          >
            <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 group-hover:bg-white">
              {busy === o.id ? <Loader2 className="size-6 animate-spin" /> : <o.icon className="size-6" />}
            </span>
            <span>
              <span className="block text-[17px] font-semibold text-ink">{o.title}</span>
              <span className="mt-1 block text-[14px] leading-relaxed text-muted">{o.text}</span>
            </span>
          </button>
        ))}
      </div>
    </Card>
  )
}

/** Own website: the address from the Google profile, editable; saved here and (if ticked) on Google. */
export function OwnWebsiteCard({ businessId, onSaved, localOctoBuilt = false }: { businessId: string; onSaved: (url: string) => void; localOctoBuilt?: boolean }) {
  const toast = useToast()
  const [info, setInfo] = useState<{ connected: boolean; google: string; saved: string } | null>(null)
  const [url, setUrl] = useState('')
  const [toGoogle, setToGoogle] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let off = false
    invokeFn<{ connected: boolean; google: string; saved: string }>('optimize', { businessId, action: 'website' })
      .then((r) => {
        if (off) return
        setInfo(r)
        setUrl(r.google || r.saved)
        // Nothing on Google yet → offer to put it there
        setToGoogle(r.connected && !r.google)
      })
      .catch(() => !off && setInfo({ connected: false, google: '', saved: '' }))
    return () => {
      off = true
    }
  }, [businessId])

  const norm = (u: string) => u.trim().replace(/\/+$/, '').toLowerCase()
  const save = async () => {
    setSaving(true)
    try {
      const r = await invokeFn<{ url: string }>('optimize', { businessId, action: 'save_website', url, google: toGoogle })
      setUrl(r.url)
      setInfo((cur) => (cur ? { ...cur, saved: r.url, google: toGoogle ? r.url : cur.google } : cur))
      onSaved(r.url)
      toast(toGoogle ? 'Website saved here and on Google' : 'Website saved')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save the website')
    } finally {
      setSaving(false)
    }
  }

  const differsFromGoogle = !!info?.google && norm(url) !== norm(info.google)
  return (
    <Card className="mb-5 p-6">
      <p className="text-[17px] font-semibold text-ink">Their website</p>
      {localOctoBuilt && (
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[14px] text-amber-900 ring-1 ring-amber-200">
          A Local Octo website is also built for this business and is kept as it is. To unpublish it or point its domain elsewhere, switch back with “Use a Local Octo website instead”.
        </p>
      )}
      {!info ? (
        <p className="mt-3 flex items-center gap-2 text-[15px] text-muted">
          <Loader2 className="size-4 animate-spin" /> Getting the website from the Google profile…
        </p>
      ) : (
        <>
          <p className="mt-1 text-[15px] text-muted">
            {info.google ? (
              <>
                On the Google profile:{' '}
                <a href={info.google} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand-800 hover:underline">
                  {info.google} <ExternalLink className="size-3.5" />
                </a>
              </>
            ) : info.connected ? (
              'The Google profile has no website yet. Add their domain below.'
            ) : (
              'Google is not connected, so the website can’t be read from it. Add their domain below.'
            )}
          </p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Globe className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
              <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://theirdomain.com" className="pl-9" />
            </div>
            <Button icon={saving ? Loader2 : norm(url) === norm(info.saved) && !!url ? Check : Save} onClick={save} disabled={saving || !url.trim()}>
              {norm(url) === norm(info.saved) && !!url && !saving ? 'Saved' : 'Save website'}
            </Button>
          </div>
          {info.connected && (!info.google || differsFromGoogle) && (
            <label className={cn('mt-3 flex cursor-pointer items-center gap-2 text-[14px] text-ink')}>
              <input type="checkbox" checked={toGoogle} onChange={(e) => setToGoogle(e.target.checked)} className="size-4 accent-[var(--color-brand-700)]" />
              {info.google ? 'Also change the website on the Google profile to this address' : 'Also put this website on the Google profile'}
            </label>
          )}
        </>
      )}
    </Card>
  )
}
