// src/pages/SetupSettings.tsx
// Suggested Settings (Business → Review Setup): every area's current settings next to what we recommend, with a
// "% Recommended settings match" per section and an edit icon that opens that setting. Data from lib/setup.ts.
// Agency: Save as Template (this business's settings under a name, in settings_templates) and Apply template.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ArrowLeft, BookOpen, CheckCircle2, ChevronDown, Copy, Loader2, PencilLine, Trash2 } from 'lucide-react'
import { Button, Card, Input } from '../components/ui/primitives'
import { Modal } from '../components/ui/Modal'
import { useToast } from '../components/ui/Toast'
import { useAuth } from '../store/AuthProvider'
import { db } from '../lib/supabase'
import type { Settings } from '../types'
import { useStore } from '../store/AppStore'
import { loadSetup, type SetupSection } from '../lib/setup'
import { cn } from '../lib/utils'

function Match({ value }: { value: number }) {
  if (value >= 100)
    return (
      <span className="flex items-center gap-1.5 text-sm text-ink">
        <CheckCircle2 className="size-5 fill-emerald-500 text-white" /> 100% Recommended settings match
      </span>
    )
  return (
    <span className="flex items-center gap-2 text-sm text-ink">
      <span className="h-1.5 w-20 overflow-hidden rounded-full bg-black/[0.08]">
        <span className="block h-full rounded-full bg-brand-600" style={{ width: `${value}%` }} />
      </span>
      {value}% Recommended settings match
    </span>
  )
}

function SectionCard({ s }: { s: SetupSection }) {
  const [open, setOpen] = useState(true)
  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" onClick={() => setOpen((o) => !o)} className="flex items-center gap-2 text-[16px] font-semibold text-ink" aria-expanded={open}>
          <ChevronDown className={cn('size-5 text-muted transition', !open && '-rotate-90')} /> {s.title}
        </button>
        <div className="flex items-center gap-3">
          <Match value={s.match} />
          <Link to={s.to} aria-label={`Edit ${s.title}`} className="rounded-md p-1 text-muted hover:bg-canvas hover:text-brand-800">
            <PencilLine className="size-4" />
          </Link>
        </div>
      </div>
      {open && (
        <div className="mt-4 grid gap-x-8 gap-y-5 border-t border-line pt-5 sm:grid-cols-2 lg:grid-cols-3">
          {s.items.map((i) => (
            <div key={i.label} className={cn(i.label === 'Keywords' && 'sm:col-span-2 lg:col-span-3')}>
              <p className="text-xs text-muted">{i.label}</p>
              <p className="mt-1 flex flex-wrap items-center gap-2 font-semibold text-ink">
                <span className={cn(i.ok === false && 'text-ink/60 line-through')}>{i.value}</span>
                {i.ok === false && i.recommended && <span className="rounded bg-brand-50 px-1.5 py-0.5 text-xs font-medium text-brand-800">{i.recommended}</span>}
              </p>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

type Any = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
interface Template {
  id: string
  name: string
  settings: Any
  created_at: string
}

// What a template carries: how each feature is set up. Not business-specific details (names, keywords, cities, notes,
// logos, review links, message wording, approval emails).
const MESSAGING_KEYS = ['mode', 'personalizedImage', 'useTitle', 'waMode', 'waCategory', 'waTemplateId', 'waFollowUpTemplateId', 'waSecondTemplateId', 'waButtons', 'waSecondButtons', 'waFollowUpButtons', 'followUpsEnabled', 'channels', 'smsTiming'] as const
const pick = (o: Any, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]))
const omit = (o: Any, keys: string[]) => Object.fromEntries(Object.entries(o ?? {}).filter(([k]) => !keys.includes(k)))

async function captureTemplate(businessId: string, settings: Settings): Promise<Any> {
  const { data } = await db().from('businesses').select('post_settings, video_settings, image_seo').eq('id', businessId).maybeSingle()
  return {
    messaging: pick(settings.messaging, MESSAGING_KEYS),
    scheduling: settings.scheduling,
    ai: { autoPostPositive: settings.ai.autoPostPositive },
    notifications: settings.notifications,
    post_settings: omit(data?.post_settings as Any, ['logoUrl', 'ctaUrl', 'approverEmails']),
    video_settings: omit(data?.video_settings as Any, ['logoUrl', 'approverEmails']),
    image_seo: data?.image_seo ?? {},
  }
}

export default function SetupSettings() {
  const { activeBusinessId, state, google, updateSettings } = useStore()
  const { isAgency } = useAuth()
  const toast = useToast()
  const [data, setData] = useState<Awaited<ReturnType<typeof loadSetup>> | null>(null)
  const [error, setError] = useState('')
  const [saveOpen, setSaveOpen] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [applyOpen, setApplyOpen] = useState(false)
  const [templates, setTemplates] = useState<Template[] | null>(null)

  const reload = () => activeBusinessId && loadSetup(activeBusinessId, state.settings, google).then(setData)

  const saveTemplate = async () => {
    if (!activeBusinessId || !name.trim()) return
    setBusy(true)
    try {
      const settings = await captureTemplate(activeBusinessId, state.settings)
      const { error: e } = await db().from('settings_templates').insert({ name: name.trim().slice(0, 80), settings })
      if (e) throw new Error(e.message.includes('settings_templates') ? 'Run the SQL for settings templates first' : e.message)
      toast(`Template "${name.trim()}" saved`)
      setSaveOpen(false)
      setName('')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save the template', 'error')
    } finally {
      setBusy(false)
    }
  }

  const openApply = async () => {
    setApplyOpen(true)
    setTemplates(null)
    const { data: rows, error: e } = await db().from('settings_templates').select('id, name, settings, created_at').order('created_at', { ascending: false })
    if (e) {
      toast(e.message.includes('settings_templates') ? 'Run the SQL for settings templates first' : e.message, 'error')
      return setApplyOpen(false)
    }
    setTemplates((rows ?? []) as Template[])
  }

  const applyTemplate = async (t: Template) => {
    if (!activeBusinessId) return
    setBusy(true)
    try {
      const x = t.settings
      // Settings in the app state go through updateSettings so the screens update at once
      if (x.messaging) await updateSettings('messaging', x.messaging)
      if (x.scheduling) await updateSettings('scheduling', x.scheduling)
      if (x.ai) await updateSettings('ai', x.ai)
      if (x.notifications) await updateSettings('notifications', x.notifications)
      // Feature settings: merged so this business keeps its own logo, links and approval emails
      const { data: cur } = await db().from('businesses').select('post_settings, video_settings, image_seo').eq('id', activeBusinessId).maybeSingle()
      const { error: e } = await db()
        .from('businesses')
        .update({
          post_settings: { ...((cur?.post_settings as Any) ?? {}), ...(x.post_settings ?? {}) },
          video_settings: { ...((cur?.video_settings as Any) ?? {}), ...(x.video_settings ?? {}) },
          image_seo: { ...((cur?.image_seo as Any) ?? {}), ...(x.image_seo ?? {}) },
        })
        .eq('id', activeBusinessId)
      if (e) throw new Error(e.message)
      toast(`Template "${t.name}" applied`)
      setApplyOpen(false)
      reload()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not apply the template', 'error')
    } finally {
      setBusy(false)
    }
  }

  const removeTemplate = async (t: Template) => {
    const { error: e } = await db().from('settings_templates').delete().eq('id', t.id)
    if (e) return toast(e.message, 'error')
    setTemplates((ts) => ts?.filter((x) => x.id !== t.id) ?? null)
  }

  useEffect(() => {
    if (!activeBusinessId) return
    setData(null)
    loadSetup(activeBusinessId, state.settings, google)
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the settings'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBusinessId, google?.connected])

  return (
    <div className="mx-auto max-w-6xl space-y-5 pb-16">
      <Link to="/business" className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-800 hover:underline">
        <ArrowLeft className="size-4" /> Business
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-ink">Suggested Settings</h1>
          <p className="mt-1 text-sm text-muted">Each area compared with the settings we recommend. Use the pencil to change one.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {data && <p className="text-sm text-muted">Setup score <span className="ml-1 text-xl font-semibold text-brand-800">{data.score}%</span></p>}
          {isAgency && (
            <>
              <Button variant="outline" icon={Copy} onClick={openApply}>
                Apply template
              </Button>
              <Button icon={BookOpen} onClick={() => setSaveOpen(true)}>
                Save as Template
              </Button>
            </>
          )}
        </div>
      </div>
      {error && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{error}</p>}
      {!data && !error && (
        <p className="flex items-center gap-2 py-10 text-sm text-muted">
          <Loader2 className="size-4 animate-spin text-brand-700" /> Loading settings…
        </p>
      )}
      {data?.sections.map((s) => <SectionCard key={s.key} s={s} />)}

      <Modal
        open={saveOpen}
        onClose={() => setSaveOpen(false)}
        title="Save Template"
        footer={
          <>
            <Button variant="outline" onClick={() => setSaveOpen(false)}>
              Cancel
            </Button>
            <Button icon={busy ? Loader2 : undefined} onClick={saveTemplate} disabled={busy || !name.trim()}>
              Save
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">What do you want to call this template?</p>
        <Input className="mt-3" autoFocus value={name} maxLength={80} placeholder="e.g. Colleges – fully automated" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveTemplate()} />
        <p className="mt-3 text-xs text-muted">
          Saves how posts, videos, image SEO, review requests, follow-ups and replies are set up. Business details (name, keywords, cities, notes, logo, links, message text) are not included.
        </p>
      </Modal>

      <Modal open={applyOpen} onClose={() => setApplyOpen(false)} title="Apply a template">
        {!templates ? (
          <p className="flex items-center gap-2 py-4 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" /> Loading templates…
          </p>
        ) : !templates.length ? (
          <p className="py-2 text-sm text-muted">No templates yet. Use Save as Template on a business that is set up the way you like.</p>
        ) : (
          <>
            <p className="mb-3 text-sm text-muted">Copies the template’s settings onto this business. Its own details (name, keywords, logo, links, message text) stay as they are.</p>
            <ul className="divide-y divide-line">
              {templates.map((t) => (
                <li key={t.id} className="flex items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink">{t.name}</p>
                    <p className="text-xs text-muted">Saved {new Date(t.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
                  </div>
                  <Button size="sm" onClick={() => applyTemplate(t)} disabled={busy}>
                    Apply
                  </Button>
                  <button type="button" onClick={() => removeTemplate(t)} aria-label={`Delete ${t.name}`} className="rounded-md p-1.5 text-muted hover:bg-red-50 hover:text-red-600">
                    <Trash2 className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </Modal>
    </div>
  )
}
