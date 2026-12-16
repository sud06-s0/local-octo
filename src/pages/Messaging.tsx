// src/pages/Messaging.tsx
import { forwardRef, useEffect, useRef, useState } from 'react'
import { Bell, CircleCheck, Eye, EyeOff, Clock, Calendar, ImagePlus, Mail, MessageCircle, MessageSquare, RefreshCw, Reply, Send, Smartphone, Sparkles, TrendingUp, Trash2, CircleStop, Loader2 } from 'lucide-react'
import { Badge, Button, Card, Input, Label, PageHeader, Segmented, Textarea, Toggle } from '../components/ui/primitives'
import { IncomingBubble, OutgoingBubble, PhoneMockup } from '../components/ui/PhoneMockup'
import { Modal } from '../components/ui/Modal'
import { useStore } from '../store/AppStore'
import { useAuth } from '../store/AuthProvider'
import { useToast } from '../components/ui/Toast'
import { brand } from '../config/brand'
import { cn, fillTemplate, isEmail, isPhone, timeAgo, toTemplateName } from '../lib/utils'
import type { Settings, WaButton, WaStandardTemplate, WaTemplate, WaTemplateKind, WaTemplateStatus } from '../types'
import { gapLabel } from './RequestScheduling'
import { ACTION_LABEL, ButtonsEditor, buttonsInvalid, cleanButtons, sameButtons } from '../components/messaging/ButtonsEditor'

const SAMPLE = 'Jessica'
/** Demo photo shown in the preview until a business uploads its own (public/default-personal.png) */
const DEFAULT_IMAGE = `${import.meta.env.BASE_URL}default-personal.png`
const MAX_CHARS = 400
const TOKENS: Array<{ label: string; token: string; required?: boolean }> = [
  { label: 'First Name', token: '{first_name}' },
  { label: 'Review Link', token: '{review_link}', required: true },
  { label: 'Owner Name', token: '{owner_name}' },
  { label: 'Reception Name', token: '{reception_name}' },
  { label: 'Business Name', token: '{business_name}' },
]

/** Placeholders typed by hand ({{1}}, {customer_name}…) can't be filled in and WhatsApp rejects them. */
const KNOWN_TOKENS = ['first_name', 'review_link', 'business_name', 'owner_name', 'reception_name']
function tokenProblem(text: string): string {
  if (/\{\{\s*[^}]*\}\}/.test(text)) return 'Remove typed {{1}} / {{name}} placeholders and insert names with the buttons above the box.'
  const unknown = [...text.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).filter((k) => !KNOWN_TOKENS.includes(k))
  return unknown.length ? `"{${unknown[0]}}" isn't a placeholder the app knows. Use the buttons above the box instead.` : ''
}

function TokenProblem({ text }: { text: string }) {
  const p = tokenProblem(text)
  return p ? <p className="mt-1.5 text-xs text-red-600">{p}</p> : null
}

function TokenChips({ onInsert, linkOptional }: { onInsert: (token: string) => void; linkOptional?: boolean }) {
  return (
    <div className="mt-5 flex flex-wrap gap-2">
      {TOKENS.map((t) => (
        <button
          key={t.token}
          type="button"
          onClick={() => onInsert(t.token)}
          className="inline-flex items-center gap-2 rounded-md border border-line bg-white px-3 py-1.5 text-[15px] text-ink hover:border-brand-300 hover:bg-brand-50/50"
        >
          {t.label}
          {t.required && !linkOptional && <span className="rounded bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-800">Required</span>}
        </button>
      ))}
    </div>
  )
}

const KIND_LABEL: Record<WaTemplateKind, string> = {
  initial: 'Text message',
  initial_image: 'Photo message (sent first)',
  followup: 'Follow-up',
  followup_image: 'Follow-up with photo',
}

/** Exact text for the standard templates (Meta rejects bodies that end with a variable, hence "Thank you!") */
const STANDARD_BODY: Record<WaTemplateKind, string> = {
  initial: 'Hi {{1}}, thanks for choosing {{2}}! Would you mind taking a moment to leave us a Google review? {{3}} Thank you!',
  initial_image: 'Hi {{1}}, thanks for choosing {{2}}! Would you mind taking a moment to leave us a Google review? {{3}} Thank you!',
  followup: 'Hi {{1}}, just a quick reminder from {{2}} — your feedback means a lot to us! {{3}} Thank you!',
  followup_image: 'Hi {{1}}, just a quick reminder from {{2}} — your feedback means a lot to us! {{3}} Thank you!',
}

/** Photo with the sample customer's name, as customers receive it */
function PreviewImage({ src, name }: { src: string; name: string }) {
  return (
    <div className="ml-auto w-[86%] overflow-hidden rounded-2xl">
      <div className="relative aspect-[4/3] bg-brand-600">
        <img src={src} alt="Personalized" className="size-full object-cover" />
        <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 rounded-md bg-white px-2.5 py-0.5 text-lg font-bold text-ink shadow">{name}!</span>
      </div>
    </div>
  )
}

/** The 4 standard templates: submitted to Meta from here, with their approval status. */
function StandardTemplates({ canSubmit }: { canSubmit: boolean }) {
  const { mode, checkStandardTemplates, submitStandardTemplates, deleteStandardTemplates, waTemplates, setDefaultTemplate } = useStore()
  const toast = useToast()
  const [confirmDel, setConfirmDel] = useState(false)
  // Approved templates from the library (e.g. Utility ones): set as default they replace the standard message for every
  // business (Standard mode sends the default when there is one — send.ts defaultFollowUp)
  const approved = (kind: WaTemplateKind) => waTemplates.filter((t) => t.kind === kind && t.status === 'approved')
  const defaultFor = (kind: WaTemplateKind) => approved(kind).find((t) => t.isDefault) ?? null
  const [settingDefault, setSettingDefault] = useState(false)
  const makeDefault = async (t: WaTemplate) => {
    setSettingDefault(true)
    try {
      await setDefaultTemplate(t.id)
      toast(t.isDefault ? `${t.name} is no longer used for all businesses` : `${t.name} is now sent for all businesses`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not change it', 'error')
    } finally {
      setSettingDefault(false)
    }
  }
  const [list, setList] = useState<WaStandardTemplate[] | null>(null)
  const [busy, setBusy] = useState<'' | 'check' | 'submit'>('')
  const [error, setError] = useState('')

  const run = async (what: 'check' | 'submit' | 'submit_followup' | 'delete_followup') => {
    setBusy(what === 'check' ? 'check' : 'submit')
    setError('')
    try {
      setList(
        await (what === 'submit'
          ? submitStandardTemplates()
          : what === 'submit_followup'
            ? submitStandardTemplates(['followup'])
            : what === 'delete_followup'
              ? deleteStandardTemplates(['followup'])
              : checkStandardTemplates()),
      )
      setConfirmDel(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reach WhatsApp')
    } finally {
      setBusy('')
    }
  }
  const check = () => run('check')
  // The standard follow-up is optional (the agency's default follow-up is used), so it doesn't count as missing
  const missing = canSubmit && list?.some((t) => t.kind !== 'followup' && (t.status === 'not_created' || t.status === 'failed'))
  // Clients only see what's approved
  const shown = canSubmit ? list : list?.filter((t) => t.status === 'approved')

  useEffect(() => {
    check()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="flex items-center gap-2 text-[17px] font-semibold">
            <MessageCircle className="size-5 text-brand-800" /> WhatsApp templates
          </p>
          <p className="mt-0.5 text-sm text-muted">
            {canSubmit
              ? 'Standard messages, sent to WhatsApp for approval. Used with Standard Templates, and until a custom template is approved.'
              : 'Approved WhatsApp messages used for your review requests.'}
          </p>
        </div>
        {canSubmit && (
        <div className="flex gap-2">
          {missing && (
            <Button size="sm" disabled={!!busy} onClick={() => run('submit')}>
              {busy === 'submit' ? 'Submitting…' : 'Submit to WhatsApp'}
            </Button>
          )}
          <Button size="sm" variant="outline" icon={RefreshCw} disabled={!!busy} onClick={check}>
            {busy === 'check' ? 'Checking…' : 'Check WhatsApp'}
          </Button>
        </div>
        )}
      </div>
      {error && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{error}</p>}
      {shown && !shown.length && !canSubmit && <p className="mt-3 text-sm text-muted">No approved WhatsApp messages yet. Your agency handles approvals.</p>}
      {shown && (
        <ul className="mt-4 space-y-2.5">
          {shown.map((t) => {
            const def = defaultFor(t.kind as WaTemplateKind)
            const options = approved(t.kind as WaTemplateKind).filter((x) => !x.isDefault)
            return (
            <li key={t.kind} className={cn('rounded-lg p-3 ring-1', def ? 'ring-emerald-300 bg-emerald-50/40' : 'ring-line')}>
              {def && (
                <div className="mb-2.5 border-b border-emerald-200 pb-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium">
                      {KIND_LABEL[t.kind]} <span className="font-mono text-xs text-muted">· {def.name}</span>
                    </span>
                    <span className="flex flex-wrap gap-1.5">
                      <Badge tone="green">Sent for all businesses</Badge>
                      <CategoryBadge category={def.category} />
                      <Badge tone="green">Approved</Badge>
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-ink/80">
                    {t.kind.endsWith('_image') && <span className="font-medium text-ink/70">[Photo] </span>}
                    {templateText(def)}
                  </p>
                  {canSubmit && (
                    <button type="button" disabled={settingDefault} onClick={() => void makeDefault(def)} className="mt-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-muted hover:bg-canvas hover:text-ink disabled:opacity-60">
                      Stop using it (send the standard one below)
                    </button>
                  )}
                </div>
              )}
              <div className={cn('flex flex-wrap items-center justify-between gap-2', def && 'opacity-60')}>
                <span className="text-sm font-medium">
                  {def ? 'Standard (not used)' : KIND_LABEL[t.kind]} <span className="font-mono text-xs text-muted">· {t.name}</span>
                </span>
                <span className="flex flex-wrap gap-1.5">
                  {t.kind === 'followup' && <Badge tone="gray">Optional</Badge>}
                  <CategoryBadge category={t.category} />
                  <Badge tone={STATUS_STYLE[t.status].tone}>{STATUS_STYLE[t.status].label}</Badge>
                </span>
              </div>
              <p className={cn('mt-1.5 text-xs leading-relaxed text-muted', def && 'opacity-60')}>
                {t.kind.endsWith('_image') && <span className="font-medium text-ink/70">[Photo] </span>}
                {STANDARD_BODY[t.kind]}
              </p>
              {canSubmit && options.length > 0 && (
                <label className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                  {def ? 'Send another approved template instead:' : 'Send an approved template instead, for all businesses:'}
                  <select
                    value=""
                    disabled={settingDefault}
                    onChange={(e) => {
                      const pick = options.find((x) => x.id === e.target.value)
                      if (pick) void makeDefault(pick)
                    }}
                    className="h-8 rounded-md border border-line bg-white px-2 text-xs text-ink"
                  >
                    <option value="">Choose…</option>
                    {options.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name} · {(x.category ?? 'pending').toLowerCase()}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {t.reason && <p className="mt-1.5 text-xs text-red-600">{t.reason}</p>}
              {t.kind === 'followup' && canSubmit && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted">Only used when no follow-up is set as default for all businesses.</p>
                  {t.status === 'not_created' || t.status === 'failed' ? (
                    <button type="button" disabled={!!busy} onClick={() => run('submit_followup')} className="rounded-md px-2 py-1 text-xs font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-60">
                      Submit to WhatsApp
                    </button>
                  ) : confirmDel ? (
                    <span className="flex items-center gap-2 text-xs">
                      <span className="text-red-700">Delete from WhatsApp?</span>
                      <button type="button" disabled={!!busy} onClick={() => run('delete_followup')} className="rounded-md bg-red-600 px-2 py-1 font-medium text-white hover:bg-red-700 disabled:opacity-60">
                        {busy ? 'Deleting…' : 'Delete'}
                      </button>
                      <button type="button" disabled={!!busy} onClick={() => setConfirmDel(false)} className="rounded-md px-2 py-1 font-medium text-muted hover:bg-canvas">Cancel</button>
                    </span>
                  ) : (
                    <button type="button" onClick={() => setConfirmDel(true)} className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-muted hover:bg-red-50 hover:text-red-700">
                      <Trash2 className="size-3.5" /> Delete
                    </button>
                  )}
                </div>
              )}
            </li>
            )
          })}
        </ul>
      )}
      {mode === 'demo' && <p className="mt-3 text-xs text-muted">Demo data. Connect WhatsApp to see the real status.</p>}
    </Card>
  )
}
/** Marketing / Utility label, as Meta categorised the template (affects the price per message). */
function CategoryBadge({ category }: { category: string | null }) {
  if (!category) return null
  const c = category.toLowerCase()
  return (
    <Badge tone={c === 'utility' ? 'green' : 'gray'}>
      {c === 'utility' ? 'Utility' : c === 'authentication' ? 'Authentication' : 'Marketing'}
    </Badge>
  )
}

const STATUS_STYLE: Record<WaTemplateStatus, { label: string; tone: 'green' | 'amber' | 'red' | 'gray' }> = {
  not_created: { label: 'Not submitted yet', tone: 'gray' },
  pending: { label: 'Waiting for WhatsApp approval', tone: 'amber' },
  approved: { label: 'Approved · ready to send', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'red' },
  failed: { label: 'Not submitted', tone: 'red' },
  paused: { label: 'Paused by WhatsApp', tone: 'amber' },
  disabled: { label: 'Disabled by WhatsApp', tone: 'red' },
}

/** Latest WhatsApp template per kind, with approval status. */
/** Which WhatsApp category to ask Meta for. Meta can still move it (e.g. review requests often become Marketing). */
function CategoryPicker({ value, onChange }: { value: 'marketing' | 'utility'; onChange: (v: 'marketing' | 'utility') => void }) {
  return (
    <div className="mt-3">
      <p className="mb-1.5 text-sm font-medium">Category</p>
      <div className="inline-flex rounded-lg border border-line bg-canvas p-1" role="radiogroup" aria-label="WhatsApp template category">
        {(['marketing', 'utility'] as const).map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={value === c}
            onClick={() => onChange(c)}
            className={cn('rounded-md px-3 py-1.5 text-sm font-medium transition', value === c ? 'bg-white text-ink shadow-sm' : 'text-muted hover:text-ink')}
          >
            {c === 'marketing' ? 'Marketing' : 'Utility'}
          </button>
        ))}
      </div>
      <p className="mt-1 text-xs text-muted">
        {value === 'utility'
          ? 'Utility: about the customer’s recent visit, no offers. Meta may still move review requests to Marketing.'
          : 'Marketing: allowed for any wording.'}
      </p>
    </div>
  )
}

function WhatsAppApproval({
  kinds,
  templates,
  onRefresh,
  busy,
}: {
  kinds: WaTemplateKind[]
  templates: WaTemplate[]
  onRefresh: () => void
  busy: boolean
}) {
  const { deleteWhatsAppTemplate } = useStore()
  const toast = useToast()
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const remove = async (t: WaTemplate) => {
    setDeleting(true)
    try {
      await deleteWhatsAppTemplate(t.id)
      toast(`Template ${t.name} deleted`)
      setConfirmId(null)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not delete the template', 'error')
    } finally {
      setDeleting(false)
    }
  }
  const { state, activeBusinessId, updateSettings, setDefaultTemplate, setFollowUpPhotoTemplate, setResendPhotoTemplate } = useStore()
  const m = state.settings.messaging
  // Shared library: every custom template the agency made, in any business
  const list = templates.filter((t) => kinds.includes(t.kind))
  const anyOpen = list.some((t) => ['pending', 'not_created', 'paused'].includes(t.status))
  const anyBad = list.some((t) => ['rejected', 'failed', 'disabled'].includes(t.status))
  // Which one this business sends with: the one it picked, else its own latest approved
  const inUse = (kind: WaTemplateKind) => templateInUse(templates, m, activeBusinessId, kind)?.id ?? null
  const toggleDefault = async (t: WaTemplate) => {
    try {
      await setDefaultTemplate(t.id)
      toast(t.isDefault ? `${t.name} is no longer the default` : `${t.name} is now the ${KIND_LABEL[t.kind].toLowerCase()} for all businesses`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not change the default', 'error')
    }
  }
  const use = (t: WaTemplate) => {
    updateSettings(
      'messaging',
      t.kind === 'initial' ? { waTemplateId: t.id } : t.kind === 'initial_image' ? { waSecondTemplateId: t.id } : { waFollowUpTemplateId: t.id },
    )
    toast(`${t.name} is now used for this business`)
  }
  return (
    <div className="mt-5 rounded-xl border border-line bg-canvas/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-[15px] font-semibold">
          <MessageCircle className="size-4 text-brand-800" /> Template library
        </p>
        <div className="flex gap-2">
          {list.length > 0 && (
            <Button size="sm" variant="outline" icon={RefreshCw} disabled={busy} onClick={onRefresh}>
              Check WhatsApp
            </Button>
          )}
        </div>
      </div>
      <p className="mt-1 text-xs text-muted">
        Templates from all businesses. Pick the approved one this business should send; until one is approved, customers get the
        standard message.
        {anyOpen && <span className="mt-1 block">Waiting for WhatsApp — press Check WhatsApp to update.</span>}
        {anyBad && <span className="mt-1 block text-red-600">To submit again, change the template name above and save. WhatsApp doesn't reuse a name.</span>}
      </p>
      {!list.length ? (
        <p className="mt-3 rounded-lg bg-white p-3 text-sm text-muted ring-1 ring-line">No templates yet</p>
      ) : (
        <ul className="mt-3 max-h-[520px] space-y-2.5 overflow-y-auto">
          {list.map((t) => {
            const active = inUse(t.kind) === t.id
            return (
              <li key={t.id} className={cn('rounded-lg bg-white p-3 ring-1', active ? 'ring-brand-400' : 'ring-line')}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium">{KIND_LABEL[t.kind]}</span>
                  <span className="flex flex-wrap gap-1.5">
                    {t.isDefault && <Badge tone="green">Default for all businesses</Badge>}
                    {active && <Badge tone="green">{t.kind === 'initial_image' ? 'New contacts' : 'In use here'}</Badge>}
                    {t.resendPhoto && <Badge tone="green">Old contacts · all businesses</Badge>}
                    {t.followUpPhoto && <Badge tone="green">Follow-ups · all businesses</Badge>}
                    <CategoryBadge category={t.category} />
                    <Badge tone={STATUS_STYLE[t.status].tone}>{STATUS_STYLE[t.status].label}</Badge>
                  </span>
                </div>
                <p className="mt-1.5 whitespace-pre-line text-xs leading-relaxed text-muted">{t.body}</p>
                {!!t.buttons?.length && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {t.buttons.map((b) => (
                      <span key={b.text} className="rounded-full bg-brand-50 px-2.5 py-0.5 text-xs text-brand-800 ring-1 ring-brand-100" title={ACTION_LABEL[b.action]}>
                        {b.text} <span className="text-brand-800/60">· {ACTION_LABEL[b.action]}</span>
                      </span>
                    ))}
                  </div>
                )}
                {t.reason && <p className={cn('mt-1.5 text-xs', t.status === 'approved' ? 'text-muted' : 'text-red-600')}>{t.reason}</p>}
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted">
                    {t.name} · made in {t.businessId === activeBusinessId ? 'this business' : t.businessName || 'another business'} · {timeAgo(t.createdAt)}
                  </p>
                  <span className="flex flex-wrap items-center gap-1">
                    {t.status === 'approved' && (
                      <button type="button" onClick={() => toggleDefault(t)} className="rounded-md px-2 py-1 text-xs font-medium text-brand-800 hover:bg-brand-50">
                        {t.isDefault ? 'Remove default' : 'Make default for all'}
                      </button>
                    )}
                    {t.status === 'approved' && !active && (
                      <button type="button" onClick={() => use(t)} className="rounded-md px-2 py-1 text-xs font-medium text-brand-800 hover:bg-brand-50">
                        {t.kind === 'initial_image' ? 'Use for new contacts' : 'Use for this business'}
                      </button>
                    )}
                    {/* Photo message for contacts already added, when the first message is sent again from Contacts */}
                    {t.status === 'approved' && t.kind === 'initial_image' && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await setResendPhotoTemplate(t.id)
                            toast(t.resendPhoto ? `${t.name} no longer used for old contacts` : `${t.name} is now sent to old contacts in all businesses`)
                          } catch (e) {
                            toast(e instanceof Error ? e.message : 'Could not change the old contacts template', 'error')
                          }
                        }}
                        className="rounded-md px-2 py-1 text-xs font-medium text-brand-800 hover:bg-brand-50"
                      >
                        {t.resendPhoto ? 'Stop using for old contacts' : 'Use for old contacts'}
                      </button>
                    )}
                    {/* Photo template for the 1st and 2nd follow-up of every business (each with its own photo) */}
                    {t.status === 'approved' && t.kind === 'initial_image' && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await setFollowUpPhotoTemplate(t.id)
                            toast(t.followUpPhoto ? `${t.name} no longer used for follow-ups` : `${t.name} is now the follow-up (1st and 2nd) for all businesses`)
                          } catch (e) {
                            toast(e instanceof Error ? e.message : 'Could not change the follow-up template', 'error')
                          }
                        }}
                        className="rounded-md px-2 py-1 text-xs font-medium text-brand-800 hover:bg-brand-50"
                      >
                        {t.followUpPhoto ? 'Stop using for follow-ups' : 'Use for follow-ups'}
                      </button>
                    )}
                    {confirmId === t.id ? (
                      <span className="flex items-center gap-2 text-xs">
                        <span className="text-red-700">Delete from WhatsApp too?</span>
                        <button type="button" disabled={deleting} onClick={() => remove(t)} className="rounded-md bg-red-600 px-2 py-1 font-medium text-white hover:bg-red-700 disabled:opacity-60">
                          {deleting ? 'Deleting…' : 'Delete'}
                        </button>
                        <button type="button" disabled={deleting} onClick={() => setConfirmId(null)} className="rounded-md px-2 py-1 font-medium text-muted hover:bg-canvas">Cancel</button>
                      </span>
                    ) : (
                      <button type="button" onClick={() => setConfirmId(t.id)} className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-muted hover:bg-red-50 hover:text-red-700">
                        <Trash2 className="size-3.5" /> Delete
                      </button>
                    )}
                  </span>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** Upload / replace / remove the photo of one follow-up (1st or 2nd). */
function FollowUpPhoto({ slot, label, note }: { slot: 'followUpImage1' | 'followUpImage2' | 'resendImage'; label: string; note?: string }) {
  const { state, updateSettings, uploadMessageImage } = useStore()
  const toast = useToast()
  const ref = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const url = state.settings.messaging[slot] ?? null
  const onFile = async (file: File) => {
    if (!file.type.startsWith('image/') && !/\.(heic|heif)$/i.test(file.name)) return toast('Please choose an image file', 'error')
    if (file.size > 20 * 1024 * 1024) return toast('Image must be under 20 MB', 'error')
    setBusy(true)
    try {
      await uploadMessageImage(file, slot)
      toast(`${label} image uploaded`)
    } catch {
      /* error toast shown by the store */
    } finally {
      setBusy(false)
      if (ref.current) ref.current.value = ''
    }
  }
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[15px] font-medium">{label} image</p>
          <p className="text-sm text-muted">The photo with each customer's name on it, {note ?? `sent with the ${label}`}</p>
          <p className="mt-0.5 text-xs text-muted">WhatsApp only, not in SMS or email. None uploaded = the first message's photo.</p>
        </div>
        {url && <img src={url} alt="" className="size-14 shrink-0 rounded-md object-cover ring-1 ring-line" />}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="outline" icon={ImagePlus} disabled={busy} onClick={() => ref.current?.click()}>
          {busy ? 'Uploading…' : url ? 'Replace Image' : 'Upload Image'}
        </Button>
        {url && (
          <Button variant="ghost" icon={Trash2} onClick={() => updateSettings('messaging', { [slot]: null })}>
            Remove
          </Button>
        )}
        <input ref={ref} type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
      </div>
    </Card>
  )
}

const cleanName = (v: string) => v.replace(/^_+|_+$/g, '')

/** Name the business gives its WhatsApp template (shown in WhatsApp Manager). */
function TemplateNameField({ id, value, onChange, placeholder, photo = true }: { id: string; value: string; onChange: (v: string) => void; placeholder: string; photo?: boolean }) {
  const n = cleanName(value)
  return (
    <div className="mt-4">
      <Label htmlFor={id}>Template name</Label>
      <Input id={id} value={value} placeholder={placeholder} onChange={(e) => onChange(toTemplateName(e.target.value))} />
      <p className="mt-1 text-xs text-muted">
        Lowercase letters, numbers and _ only.{photo && n && <> The photo version is named <span className="font-mono">{n}_photo</span>.</>}
      </p>
    </div>
  )
}

const CounterTextarea = forwardRef<HTMLTextAreaElement, { value: string; onChange: (v: string) => void; rows: number }>(function CounterTextarea(
  { value, onChange, rows },
  ref,
) {
  return (
    <div className="relative mt-4">
      <Textarea ref={ref} rows={rows} maxLength={MAX_CHARS} value={value} onChange={(e) => onChange(e.target.value)} className="pb-8" />
      <span className="pointer-events-none absolute bottom-2.5 right-3 text-xs text-muted">{MAX_CHARS - value.length} characters remaining</span>
    </div>
  )
})

function ReviewLinkText() {
  return <span className="underline decoration-white/60 underline-offset-2">[Review Link]</span>
}

/** Renders a template with the review-link token shown as a link label. */
function Rendered({ text }: { text: string }) {
  const parts = text.split('{review_link}')
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {p}
          {i < parts.length - 1 && <ReviewLinkText />}
        </span>
      ))}
    </>
  )
}

type Channel = 'whatsapp' | 'sms' | 'email'

/**
 * The approved template a business actually sends for one message: its own pick → the agency's default for all
 * businesses → its own latest approved. In Standard mode only the default applies. null = the standard message.
 */
function templateInUse(templates: WaTemplate[], m: Settings['messaging'], businessId: string | null, kind: WaTemplateKind): WaTemplate | null {
  const ok = templates.filter((t) => t.kind === kind && t.status === 'approved')
  const def = ok.find((t) => t.isDefault)
  if (m.waMode !== 'custom') return def ?? null
  const picked = kind === 'initial' ? m.waTemplateId : kind === 'initial_image' ? m.waSecondTemplateId : m.waFollowUpTemplateId
  return ok.find((t) => t.id === picked) ?? def ?? ok.find((t) => t.businessId === businessId) ?? null
}

/** Template body with {{1}}, {{2}}… turned back into {first_name}, {review_link}… for the preview. */
const templateText = (t: WaTemplate) => t.body.replace(/\{\{(\d+)\}\}/g, (all, n: string) => (t.params?.[Number(n) - 1] ? `{${t.params[Number(n) - 1]}}` : all))

/** Message preview for the selected channel. */
function ChannelPreview({
  channel,
  image,
  name,
  businessName,
  text,
  time,
  reply,
  second,
  buttons,
}: {
  channel: Channel
  image: string | null
  name: string
  businessName: string
  text: string
  time: string
  reply?: string
  /** WhatsApp second message (photo + text), shown under the first */
  second?: { image: string; text: string }
  /** WhatsApp quick-reply buttons under the message */
  buttons?: WaButton[]
}) {
  return (
    <>
      {channel === 'email' ? (
        <div className="mx-auto w-full max-w-[360px] overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-line">
          <div className="border-b border-line px-4 py-3">
            <p className="text-xs text-muted"><span className="font-medium text-ink">{businessName}</span> · to customer</p>
            <p className="mt-0.5 text-sm font-semibold">How was your visit to {businessName}?</p>
          </div>
          <div className="px-4 py-4 text-sm leading-relaxed"><Rendered text={text} /></div>
          <div className="px-4 pb-5">
            <span className="block rounded-lg bg-brand-700 py-2.5 text-center text-sm font-semibold text-white">Leave a review</span>
          </div>
        </div>
      ) : (
        <PhoneMockup>
          {channel === 'whatsapp' && second && (
            <>
              <PreviewImage src={second.image} name={name} />
              <OutgoingBubble time={time}>
                <Rendered text={second.text} />
              </OutgoingBubble>
              <p className="my-1 text-center text-xs text-muted">Then the text message · after the follow-up gap</p>
            </>
          )}
          {channel === 'whatsapp' && image && <PreviewImage src={image} name={name} />}
          <OutgoingBubble time={time}>
            <Rendered text={text} />
          </OutgoingBubble>
          {channel === 'whatsapp' && !!buttons?.length && (
            <div className="ml-auto mt-1 w-[82%] space-y-1">
              {buttons.map((b) => (
                <span key={b.text} className="block rounded-lg bg-white py-1.5 text-center text-sm font-medium text-[#0b8ad8] shadow-sm">
                  {b.text}
                </span>
              ))}
            </div>
          )}
          {reply && <IncomingBubble time="2:45 PM">{reply}</IncomingBubble>}
        </PhoneMockup>
      )}
    </>
  )
}

/** The editor keeps its own copies of the fields (names, templates…). It's built again once the business's settings
 *  have loaded, and for each business, so the fields never show another business's values (Update would save them). */
export default function Messaging() {
  const { loading, activeBusinessId } = useStore()
  if (loading)
    return (
      <div className="flex h-64 w-full items-center justify-center">
        <Loader2 className="size-6 animate-spin text-brand-700" />
      </div>
    )
  return <MessagingEditor key={activeBusinessId ?? 'none'} />
}

function MessagingEditor() {
  const { state, mode, activeBusinessId, updateSettings, sendTest, uploadMessageImage, waTemplates, submitWhatsAppTemplates, refreshWhatsAppTemplates } = useStore()
  const [channel, setChannel] = useState<Channel>('whatsapp')
  const toast = useToast()
  const m = state.settings.messaging
  const fileRef = useRef<HTMLInputElement>(null)
  const [owner, setOwner] = useState(m.ownerFirstName)
  const [reception, setReception] = useState(m.receptionName ?? '')
  const [biz, setBiz] = useState(m.businessName)
  const [custom, setCustom] = useState(m.customMessage)
  const [customFollow, setCustomFollow] = useState(m.customFollowUp)
  const [subject, setSubject] = useState(m.emailSubject ?? '')
  const [followSubject, setFollowSubject] = useState(m.emailFollowUpSubject ?? '')
  const [testOpen, setTestOpen] = useState(false)
  const [testTo, setTestTo] = useState('')
  const [sending, setSending] = useState(false)
  const [uploading, setUploading] = useState(false)
  // WhatsApp custom templates (agency): own text + template names, submitted to Meta for approval
  const [waMsg, setWaMsg] = useState(m.waMessage)
  const [waFollow, setWaFollow] = useState(m.waFollowUp)
  const [waName, setWaName] = useState(m.waTemplateName ?? '')
  const [waFollowName, setWaFollowName] = useState(m.waFollowUpTemplateName ?? '')
  const [waFor, setWaFor] = useState<'initial' | 'second' | 'followup'>('initial')
  const [showStd, setShowStd] = useState(false)
  const [waSecond, setWaSecond] = useState(m.waSecondMessage ?? '')
  const [waBtns, setWaBtns] = useState(m.waButtons ?? [])
  const [waSecondBtns, setWaSecondBtns] = useState(m.waSecondButtons ?? [])
  const [waFollowBtns, setWaFollowBtns] = useState(m.waFollowUpButtons ?? [])
  const [waSecondName, setWaSecondName] = useState(m.waSecondTemplateName ?? '')
  const [waSecondCat, setWaSecondCat] = useState<'marketing' | 'utility'>(m.waSecondCategory ?? 'marketing')
  const [waCat, setWaCat] = useState<'marketing' | 'utility'>(m.waCategory ?? 'marketing')
  const [waFollowCat, setWaFollowCat] = useState<'marketing' | 'utility'>(m.waFollowUpCategory ?? 'marketing')
  const [waBusy, setWaBusy] = useState(false)

  /** Saves first (the Edge Function reads the saved text), then submits to WhatsApp. */
  const saveAndSubmit = async (patch: Partial<typeof m>, kinds: Array<'initial' | 'second' | 'followup'>, savedMsg: string) => {
    setWaBusy(true)
    try {
      await updateSettings('messaging', patch)
      const warnings = await submitWhatsAppTemplates(kinds)
      toast(`${savedMsg}: sent to WhatsApp for approval`)
      warnings.forEach((w) => toast(w, 'error'))
    } catch (e) {
      toast(`${savedMsg}. WhatsApp: ${e instanceof Error ? e.message : 'submission failed'}`, 'error')
    } finally {
      setWaBusy(false)
    }
  }

  const refreshWa = async () => {
    setWaBusy(true)
    try {
      const warnings = await refreshWhatsAppTemplates()
      warnings.forEach((w) => toast(w, 'error'))
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not check status', 'error')
    } finally {
      setWaBusy(false)
    }
  }

  const customRef = useRef<HTMLTextAreaElement>(null)
  const waRef = useRef<HTMLTextAreaElement>(null)

  // Preview shows the Owner First Name once it's filled in, so the owner sees the message as a customer would
  const sample = (m.ownerFirstName ?? '').trim() || SAMPLE
  const vars = { first_name: sample, business_name: m.businessName, owner_name: m.ownerFirstName, reception_name: m.receptionName || m.ownerFirstName || m.businessName }
  // WhatsApp: standard templates or the agency's custom template; SMS / email: smart or custom message
  const smartFirst = `Hey ${sample}, we hope you enjoyed your experience with ${m.businessName}! Would you mind taking a moment to leave a review? Here's the link: {review_link}`
  const smartFollow = `Hey ${sample}, just wanted to quickly follow up. We'd really appreciate your feedback! {review_link}`
  const { isAgency } = useAuth()
  const waCustom = channel === 'whatsapp' && m.waMode === 'custom'
  const useCustom = channel === 'email' && m.mode === 'custom'
  // SMS text is fixed by the DLT-approved templates
  const smsBiz = m.businessName || state.settings.business.name
  const smsFirst = `Hi ${sample}, Thank you for visiting ${smsBiz}. Please share your feedback here: {review_link} - Local Octo`
  const smsFollow = `Hi ${sample}, a gentle reminder to share your feedback on your visit to ${smsBiz}: {review_link} - Local Octo`
  // WhatsApp preview = the approved template this business actually sends (pick / default / own latest)
  const waFirstT = channel === 'whatsapp' ? templateInUse(waTemplates, m, activeBusinessId, 'initial') : null
  const waSecondT = channel === 'whatsapp' ? templateInUse(waTemplates, m, activeBusinessId, 'initial_image') : null
  const waFollowT = channel === 'whatsapp' ? templateInUse(waTemplates, m, activeBusinessId, 'followup') : null
  // WhatsApp standard templates (waTemplates.ts STANDARD_TEMPLATES): what actually goes out when no custom/default one applies
  const waStdFirst = `Hi ${sample}, thanks for choosing ${m.businessName || state.settings.business.name}! Would you mind taking a moment to leave us a Google review? {review_link} Thank you!`
  const waStdFollow = `Hi ${sample}, just a quick reminder from ${m.businessName || state.settings.business.name} — your feedback means a lot to us! {review_link} Thank you!`
  const waStd = channel === 'whatsapp' && !waCustom
  // WhatsApp first message = the photo message while Personalized Image is on (dispatch sends it first)
  const waPhotoFirst = channel === 'whatsapp' && m.personalizedImage
  // Old contacts' photo template (Template library → Use for old contacts), sent when the first message goes again
  const waResendT = waPhotoFirst
    ? (waTemplates.find((t) => t.resendPhoto && t.status === 'approved') ?? waTemplates.find((t) => t.id === m.waResendTemplateId && t.status === 'approved') ?? null)
    : null
  const photoText = waSecondT ? fillTemplate(templateText(waSecondT), vars) : waCustom && m.waSecondMessage ? fillTemplate(m.waSecondMessage, vars) : waStdFirst
  const initialText = channel === 'sms' ? smsFirst : waFirstT ? fillTemplate(templateText(waFirstT), vars) : waCustom ? fillTemplate(m.waMessage, vars) : waStd ? waStdFirst : useCustom ? fillTemplate(m.customMessage, vars) : smartFirst
  // Photo follow-ups (template set for all businesses): its text + the 1st / 2nd follow-up's photo
  const waFollowPhotoT = channel === 'whatsapp' ? (waTemplates.find((t) => t.followUpPhoto && t.status === 'approved') ?? null) : null
  const followText = channel === 'sms' ? smsFollow : waFollowPhotoT ? fillTemplate(templateText(waFollowPhotoT), vars) : waFollowT ? fillTemplate(templateText(waFollowT), vars) : waCustom ? fillTemplate(m.waFollowUp, vars) : waStd ? waStdFollow : useCustom ? fillTemplate(m.customFollowUp, vars) : smartFollow

  // Channels each review request goes out on (WhatsApp only until saved). At least one stays on.
  const on = m.channels ?? { whatsapp: true, sms: false, email: false }
  const channelLabel = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email' }
  const setChannelOn = (c: Channel, v: boolean) => {
    const next = { ...on, [c]: v }
    if (!next.whatsapp && !next.sms && !next.email) return toast('Keep at least one channel on', 'error')
    updateSettings('messaging', { channels: next })
    toast(`${channelLabel[c]} ${v ? 'turned on' : 'turned off'}`)
  }

  const onImage = async (file: File) => {
    if (!file.type.startsWith('image/') && !/\.(heic|heif)$/i.test(file.name)) return toast('Please choose an image file', 'error')
    // photos are shrunk to a 1600 px JPEG before upload, so big phone photos are fine
    if (file.size > 20 * 1024 * 1024) return toast('Image must be under 20 MB', 'error')
    setUploading(true)
    try {
      await uploadMessageImage(file)
      toast('Image uploaded')
    } catch {
      /* error toast shown by the store */
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const insertToken = (token: string) => {
    const el = customRef.current
    if (!el) return setCustom((c) => c + token)
    const start = el.selectionStart
    const next = (custom.slice(0, start) + token + custom.slice(el.selectionEnd)).slice(0, MAX_CHARS)
    setCustom(next)
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(start + token.length, start + token.length)
    })
  }

  return (
    <div className="w-full">
      <PageHeader title="First Message" subtitle="Configure how review requests are sent to your customers" />

      <div className="grid gap-8 lg:grid-cols-[1fr_1.1fr] lg:gap-10">
        {/* Phone preview (two phones when old contacts get their own photo message: not sticky then, too tall) */}
        <div className={cn(!waResendT && 'lg:sticky lg:top-8 lg:self-start')}>
          {waResendT && <p className="mb-3 text-center text-[17px] font-semibold">New contacts (first message)</p>}
          {/* The business's own photo, or the built-in demo photo until they upload one */}
          <ChannelPreview
            channel={channel}
            // WhatsApp with Personalized Image on: the first message is the photo message (its approved template, e.g.
            // review_secs_op); off: the text message
            image={m.personalizedImage ? m.imageDataUrl || DEFAULT_IMAGE : null}
            name={sample}
            businessName={m.businessName || state.settings.business.name}
            text={waPhotoFirst ? photoText : initialText}
            time="9:41 AM"
            buttons={waPhotoFirst ? waSecondT?.buttons : waFirstT?.buttons}
          />
          <div className="mt-5 text-center">
            <Button onClick={() => setTestOpen(true)}>Send Test {channel === 'whatsapp' ? 'WhatsApp' : channel === 'sms' ? 'SMS' : 'Email'}</Button>
          </div>
          {/* Old contacts: the first message sent again from Contacts, with its own template and photo */}
          {waResendT && (
            <div className="mt-10">
              <p className="mb-3 text-center text-[17px] font-semibold">Old contacts (first message sent again)</p>
              <ChannelPreview
                channel={channel}
                image={m.resendImage || m.imageDataUrl || DEFAULT_IMAGE}
                name={sample}
                businessName={m.businessName || state.settings.business.name}
                text={fillTemplate(templateText(waResendT), vars)}
                time="9:41 AM"
                buttons={waResendT.buttons}
              />
            </div>
          )}
        </div>

        {/* Settings */}
        <div className="space-y-6">
          <Segmented
            className="w-full sm:w-full sm:[&>button]:flex-1"
            value={channel}
            onChange={setChannel}
            options={[
              { value: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
              { value: 'sms', label: 'SMS', icon: Smartphone },
              { value: 'email', label: 'Email', icon: Mail },
            ]}
          />
          {/* Turning channels on/off is agency-only */}
          {isAgency && (
          <Card className="p-5">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-[16px] font-semibold">Send review requests by {channelLabel[channel]}</p>
                <p className="mt-0.5 text-sm text-muted">
                  On now: {(['whatsapp', 'sms', 'email'] as const).filter((c) => on[c]).map((c) => channelLabel[c]).join(' + ')}.
                  {' '}Every channel that's on is sent to each contact who has that detail (phone or email).
                </p>
              </div>
              <Toggle checked={on[channel]} onChange={(v) => setChannelOn(channel, v)} label={`Send by ${channelLabel[channel]}`} />
            </div>
          </Card>
          )}
          {/* Photo message (sent first while it's on): the switch and the photo, beside the first message's preview */}
          {channel === 'whatsapp' && (
            <Card className="p-5">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-[15px] font-medium">Personalized Image</p>
                <p className="text-sm text-muted">The photo with each customer's name on it</p>
                <p className="mt-0.5 text-xs text-muted">WhatsApp only, not in SMS or email</p>
              </div>
              <Toggle checked={m.personalizedImage} onChange={(v) => updateSettings('messaging', { personalizedImage: v })} label="Personalized image" />
            </div>
            {m.personalizedImage && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button variant="outline" icon={ImagePlus} disabled={uploading} onClick={() => fileRef.current?.click()}>
                  {uploading ? 'Uploading…' : m.imageDataUrl ? 'Replace Image' : 'Upload Image'}
                </Button>
                {m.imageDataUrl && (
                  <Button variant="ghost" icon={Trash2} onClick={() => updateSettings('messaging', { imageDataUrl: null })}>
                    Remove
                  </Button>
                )}
                <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && onImage(e.target.files[0])} />
              </div>
            )}
              <p className="mt-4 text-[15px] font-medium">{m.personalizedImage ? 'On: sent with the photo' : 'Off: Personalized Image is off'}</p>
              <p className="mt-1 text-sm text-muted">
                {m.personalizedImage
                  ? 'Goes out first. Then the follow-ups (2nd and 3rd message), one gap apart, unless the customer already clicked the review link.'
                  : 'Turn on Personalized Image to send this photo message first. While it is off, the text message goes first and then the follow-ups.'}
              </p>
              {isAgency && m.waMode === 'custom' && (
                <p className="mt-3 text-sm text-muted">Edit its text under Custom Template → Template for → Photo (sent first).</p>
              )}
            </Card>
          )}
          {waResendT && <FollowUpPhoto slot="resendImage" label="Old contacts" note="sent when the first message goes again to contacts added earlier" />}
          {channel === 'whatsapp' ? (
          <Card className="border-brand-200 bg-brand-50/60 p-5">
            <div className="flex items-start gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white">
                <MessageCircle className="size-5 text-brand-800" />
              </span>
              <div className="flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted">WhatsApp</p>
                  <Badge className="bg-brand-700 text-white ring-brand-700"><CircleCheck className="size-3.5" /> Enabled</Badge>
                </div>
                <p className="mt-1 text-[17px] font-semibold">{m.waMode === 'custom' ? 'Custom template is enabled' : 'Standard templates are enabled'}</p>
                <p className="mt-1 text-[15px] text-muted">
                  Only templates WhatsApp has approved are sent.{m.waMode === 'custom' ? ' Until the custom template is approved, the standard one goes out.' : ''}
                </p>
              </div>
            </div>
          </Card>
          ) : channel === 'sms' ? null : (
          <>
          <Card className="border-brand-200 bg-brand-50/60 p-5">
            <div className="flex items-start gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white">
                {m.mode === 'smart' ? <Sparkles className="size-5 text-brand-800" /> : <MessageSquare className="size-5 text-brand-800" />}
              </span>
              <div className="flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted">Email Template</p>
                  <Badge className="bg-brand-700 text-white ring-brand-700"><CircleCheck className="size-3.5" /> Enabled</Badge>
                </div>
                <p className="mt-1 text-[17px] font-semibold">{m.mode === 'smart' ? 'Default template is in use' : 'Custom template is in use'}</p>
                <p className="mt-1 text-[15px] text-muted">
                  {m.mode === 'smart'
                    ? 'Emails use the ready-made subject and message below.'
                    : 'Emails use the subject and message you wrote below.'}
                </p>
              </div>
            </div>
          </Card>

          <Segmented
            className="w-full sm:w-full sm:[&>button]:flex-1"
            value={m.mode}
            onChange={(v) => {
              updateSettings('messaging', { mode: v })
              toast(v === 'smart' ? 'Default email template in use' : 'Custom email template in use')
            }}
            options={[
              { value: 'smart', label: 'Default Template', icon: Sparkles },
              { value: 'custom', label: 'Custom Template', icon: MessageSquare },
            ]}
          />
          </>
          )}

          {/* Standard / Custom switch: agency only (clients use the templates the agency set) */}
          {channel === 'whatsapp' && isAgency && (
            <Segmented
              className="w-full sm:w-full sm:[&>button]:flex-1"
              value={m.waMode}
              onChange={(v) => {
                updateSettings('messaging', { waMode: v })
                toast(v === 'custom' ? 'WhatsApp custom template enabled' : 'WhatsApp standard templates enabled')
              }}
              options={[
                { value: 'standard', label: 'Standard Templates', icon: Sparkles },
                { value: 'custom', label: 'Custom Template', icon: MessageSquare },
              ]}
            />
          )}

          <Card className="p-5 sm:p-6">
            {channel === 'whatsapp' ? (
              isAgency && m.waMode === 'custom' ? (
                <div className="mb-6 border-b border-line pb-6">
                  <h2 className="text-lg font-semibold">Custom WhatsApp Template</h2>
                  <p className="mt-0.5 text-[15px] text-muted">{'Write the template and send it to WhatsApp for approval'}</p>
                  {/* Which message this template is for: first (text), second (photo + text) or follow-up (text) */}
                  <p className="mb-1.5 mt-4 text-sm font-medium">Template for</p>
                  <Segmented
                    className="w-full sm:w-full sm:[&>button]:flex-1"
                    value={waFor}
                    onChange={setWaFor}
                    options={[
                      { value: 'second', label: 'Photo (sent first)', icon: ImagePlus },
                      { value: 'initial', label: 'Text message', icon: Send },
                      { value: 'followup', label: 'Follow-up', icon: Reply },
                    ]}
                  />
                  <p className="mt-1.5 text-xs text-muted">
                    {waFor === 'initial'
                      ? `Text message: text only. Sent first only while Personalized Image is off (with it on, the photo message goes first instead).`
                      : waFor === 'second'
                        ? 'Photo message: the photo with the customer\'s name + this text, sent first (while Personalized Image is on). Then the follow-ups.'
                        : `Follow-up: text only, sent if the customer hasn't clicked the review link.${m.followUpsEnabled ? '' : ' Follow-ups are off right now (Contacts → Schedule Requests).'}`}
                  </p>
                  {waFor === 'initial' ? (
                    <>
                      <TemplateNameField id="wa-name" value={waName} onChange={setWaName} placeholder="e.g. review_request_localocto" photo={false} />
                      <CategoryPicker value={waCat} onChange={setWaCat} />
                      <TokenChips linkOptional onInsert={(t) => setWaMsg((v) => (v + ' ' + t).slice(0, MAX_CHARS))} />
                      <CounterTextarea ref={waRef} value={waMsg} onChange={setWaMsg} rows={5} />
                      <TokenProblem text={waMsg} />
                      {!waMsg.includes('{review_link}') && (
                        <p className="mt-1.5 text-xs text-muted">No review link in this message. That's fine: the second message and the follow-up carry the link.</p>
                      )}
                      <ButtonsEditor value={waBtns} onChange={setWaBtns} templates={waTemplates} />
                      <Button
                        className="mt-4 w-full"
                        disabled={
                          !waMsg.trim() || !!tokenProblem(waMsg) || !cleanName(waName) || buttonsInvalid(waBtns) ||
                          (waMsg === m.waMessage && cleanName(waName) === (m.waTemplateName ?? '') && waCat === (m.waCategory ?? 'marketing') && sameButtons(waBtns, m.waButtons)) || waBusy
                        }
                        onClick={() => {
                          setWaName(cleanName(waName))
                          saveAndSubmit({ waMessage: waMsg, waTemplateName: cleanName(waName), waCategory: waCat, waButtons: cleanButtons(waBtns) }, ['initial'], 'Template saved')
                        }}
                      >
                        {waBusy ? 'Submitting…' : 'Save & Submit for Approval'}
                      </Button>
                      <WhatsAppApproval kinds={['initial']} templates={waTemplates} busy={waBusy} onRefresh={refreshWa} />
                    </>
                  ) : waFor === 'second' ? (
                    <>
                      <TemplateNameField id="wa-second-name" value={waSecondName} onChange={setWaSecondName} placeholder="e.g. review_photo_localocto" photo={false} />
                      <CategoryPicker value={waSecondCat} onChange={setWaSecondCat} />
                      <TokenChips onInsert={(t) => setWaSecond((v) => (v + ' ' + t).slice(0, MAX_CHARS))} />
                      <CounterTextarea value={waSecond} onChange={setWaSecond} rows={5} />
                      <TokenProblem text={waSecond} />
                      {!waSecond.includes('{review_link}') && <p className="mt-1.5 text-xs text-red-600">Add the Review Link so customers can leave a review</p>}
                      <ButtonsEditor value={waSecondBtns} onChange={setWaSecondBtns} templates={waTemplates} />
                      <Button
                        className="mt-4 w-full"
                        disabled={
                          !waSecond.trim() || !!tokenProblem(waSecond) || !waSecond.includes('{review_link}') || !cleanName(waSecondName) || buttonsInvalid(waSecondBtns) ||
                          (waSecond === (m.waSecondMessage ?? '') && cleanName(waSecondName) === (m.waSecondTemplateName ?? '') && waSecondCat === (m.waSecondCategory ?? 'marketing') && sameButtons(waSecondBtns, m.waSecondButtons)) || waBusy
                        }
                        onClick={() => {
                          setWaSecondName(cleanName(waSecondName))
                          saveAndSubmit({ waSecondMessage: waSecond, waSecondTemplateName: cleanName(waSecondName), waSecondCategory: waSecondCat, waSecondButtons: cleanButtons(waSecondBtns) }, ['second'], 'Second message saved')
                        }}
                      >
                        {waBusy ? 'Submitting…' : 'Save & Submit for Approval'}
                      </Button>
                      <WhatsAppApproval kinds={['initial_image']} templates={waTemplates} busy={waBusy} onRefresh={refreshWa} />
                    </>
                  ) : (
                    <>
                    <TemplateNameField id="wa-follow-name" value={waFollowName} onChange={setWaFollowName} placeholder="e.g. review_followup_localocto" photo={false} />
                    <CategoryPicker value={waFollowCat} onChange={setWaFollowCat} />
                    <TokenChips onInsert={(t) => setWaFollow((v) => (v + ' ' + t).slice(0, MAX_CHARS))} />
                    <CounterTextarea value={waFollow} onChange={setWaFollow} rows={4} />
                    <TokenProblem text={waFollow} />
                    <ButtonsEditor value={waFollowBtns} onChange={setWaFollowBtns} templates={waTemplates} />
                    <Button
                      className="mt-4 w-full"
                      disabled={
                        !waFollow.trim() || !!tokenProblem(waFollow) || !waFollow.includes('{review_link}') || !cleanName(waFollowName) || buttonsInvalid(waFollowBtns) ||
                        (waFollow === m.waFollowUp && cleanName(waFollowName) === (m.waFollowUpTemplateName ?? '') && waFollowCat === (m.waFollowUpCategory ?? 'marketing') && sameButtons(waFollowBtns, m.waFollowUpButtons)) || waBusy
                      }
                      onClick={() => {
                        setWaFollowName(cleanName(waFollowName))
                        saveAndSubmit({ waFollowUp: waFollow, waFollowUpTemplateName: cleanName(waFollowName), waFollowUpCategory: waFollowCat, waFollowUpButtons: cleanButtons(waFollowBtns) }, ['followup'], 'Follow-up template saved')
                      }}
                    >
                      {waBusy ? 'Submitting…' : 'Save & Submit for Approval'}
                    </Button>
                    <WhatsAppApproval kinds={['followup']} templates={waTemplates} busy={waBusy} onRefresh={refreshWa} />
                    </>
                  )}
                </div>
              ) : null
            ) : channel === 'sms' ? (
              <>
                <h2 className="flex items-center gap-2 text-lg font-semibold"><Smartphone className="size-5 text-brand-800" /> SMS Templates</h2>
                <p className="mt-1 text-[15px] text-muted">Approved on DLT, so the wording is fixed. Customer name, business name and review link are filled in for each customer.</p>
                <div className="mt-4 space-y-3 text-[15px]">
                  <div className="rounded-xl border border-line bg-canvas p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted">First message</p>
                    <p className="mt-1"><Rendered text={smsFirst} /></p>
                  </div>
                  <div className="rounded-xl border border-line bg-canvas p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted">Follow-up</p>
                    <p className="mt-1"><Rendered text={smsFollow} /></p>
                  </div>
                </div>
                <p className="mb-1.5 mt-5 text-sm font-medium">When to send SMS</p>
                <Segmented
                  className="w-full sm:w-full sm:[&>button]:flex-1"
                  value={m.smsTiming ?? 'window'}
                  onChange={(v) => {
                    updateSettings('messaging', { smsTiming: v })
                    toast(v === 'now' ? 'SMS will be sent right away' : 'SMS only between 10 AM and 9 PM')
                  }}
                  options={[
                    { value: 'now', label: 'Right now', icon: Send },
                    { value: 'window', label: '10 AM – 9 PM', icon: Clock },
                  ]}
                />
                <p className="mt-1.5 text-xs text-muted">
                  {(m.smsTiming ?? 'window') === 'now'
                    ? 'Sent the moment the request goes out. Promotional SMS sent outside 10 AM–9 PM may not be delivered by the phone network.'
                    : 'Outside 10 AM–9 PM, SMS is skipped and the other channels still go out.'}
                  {' '}SMS don't reach numbers on Do Not Disturb.
                </p>
              </>
            ) : m.mode === 'smart' ? (
              <>
                <h2 className="flex items-center gap-2 text-lg font-semibold"><Sparkles className="size-5 text-brand-800" /> Default Email Template</h2>
                <p className="mt-1 text-[15px] text-muted">Ready to use. Customer name, business name and review link are filled in for each customer.</p>
                <div className="mt-4 space-y-3 text-[15px]">
                  <div className="rounded-xl border border-line bg-canvas p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted">First email</p>
                    <p className="mt-1 font-semibold">Subject: How was your visit to {smsBiz}?</p>
                    <p className="mt-1"><Rendered text={smartFirst} /></p>
                  </div>
                  <div className="rounded-xl border border-line bg-canvas p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted">Follow-up</p>
                    <p className="mt-1 font-semibold">Subject: A quick reminder from {smsBiz}</p>
                    <p className="mt-1"><Rendered text={smartFollow} /></p>
                  </div>
                </div>
              </>
            ) : (
              <>
                <h2 className="text-lg font-semibold">Custom Email Template</h2>
                <p className="mt-0.5 text-[15px] text-muted">{'Write your own subject and message'}</p>
                <>
                    <div className="mt-4"><Label htmlFor="email-subject">Subject</Label></div>
                    <Input id="email-subject" value={subject} placeholder={`How was your visit to ${smsBiz}?`} onChange={(e) => setSubject(e.target.value)} />
                    <p className="mt-1 text-xs text-muted">You can use {'{first_name}'} and {'{business_name}'}. Empty = the default subject.</p>
                    <TokenChips onInsert={insertToken} />
                    <CounterTextarea ref={customRef} value={custom} onChange={setCustom} rows={5} />
                    {!custom.includes('{review_link}') && <p className="mt-1.5 text-xs text-red-600">Add the Review Link so customers can leave a review</p>}
                    <Button
                      className="mt-4 w-full"
                      disabled={!custom.trim() || !custom.includes('{review_link}') || (custom === m.customMessage && subject.trim() === (m.emailSubject ?? ''))}
                      onClick={async () => {
                        await updateSettings('messaging', { customMessage: custom, emailSubject: subject.trim() })
                        toast('Email template saved')
                      }}
                    >
                      Save Template
                    </Button>
                  </>
              </>
            )}

            <div className={cn('space-y-4', channel !== 'whatsapp' && 'mt-6')}>
              <div>
                <Label htmlFor="owner">Customer First Name <span className="font-mono text-brand-800">{"{{1}}"}</span></Label>
                <Input id="owner" value={owner} placeholder="Name used in test messages, e.g. Rahul" onChange={(e) => setOwner(e.target.value)} />
              </div>
              <div>
                <Label htmlFor="biz">Business Name <span className="font-mono text-brand-800">{"{{2}}"}</span></Label>
                <Input id="biz" value={biz} onChange={(e) => setBiz(e.target.value)} />
              </div>
              <div>
                <Label htmlFor="reception">Reception / front desk name</Label>
                <Input id="reception" value={reception} placeholder="e.g. Anita" onChange={(e) => setReception(e.target.value)} />
                <p className="mt-1 text-xs text-muted">Used where a message has Reception Name. If empty, the owner name is used.</p>
              </div>
              <Button
                variant="soft"
                className="w-full"
                disabled={!biz.trim() || (owner === m.ownerFirstName && biz === m.businessName && reception.trim() === (m.receptionName ?? ''))}
                onClick={() => {
                  updateSettings('messaging', { ownerFirstName: owner.trim(), businessName: biz.trim(), receptionName: reception.trim() })
                  toast('Message details updated')
                }}
              >
                Update
              </Button>
            </div>


            {channel !== 'email' && (
              <div className="mt-6 flex items-center justify-between gap-4">
                <div>
                  <p className="text-[15px] font-medium">Sir / Ma'am after first name</p>
                  <p className="text-sm text-muted">"Adarsh Sir", "Varsha Ma'am" in WhatsApp and SMS messages and on the image</p>
                  <p className="mt-0.5 text-xs text-muted">Uses each contact's gender; contacts without a gender get just their first name</p>
                </div>
                <Toggle checked={m.useTitle !== false} onChange={(v) => updateSettings('messaging', { useTitle: v })} label="Sir / Ma'am after first name" />
              </div>
            )}
          </Card>

          {/* Standard WhatsApp templates: agency only, hidden until opened */}
          {channel === 'whatsapp' && isAgency && (
            <div>
              <Button variant="outline" icon={showStd ? EyeOff : Eye} className="w-full" onClick={() => setShowStd((v) => !v)}>
                {showStd ? 'Hide WhatsApp templates' : 'Show WhatsApp templates'}
              </Button>
              {showStd && <div className="mt-4"><StandardTemplates canSubmit /></div>}
            </div>
          )}
        </div>
      </div>

      {/* Follow-ups */}
      <div className="my-12 h-px bg-line" />
      <h2 className="text-xl font-semibold">Follow-up Messages</h2>
      <p className="mt-1 text-[16px] text-muted">Increase your review rate with automated follow-ups</p>

      <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_1.1fr] lg:gap-10">
        {/* Photo follow-ups: the 1st and then the 2nd follow-up, each with its own photo to change.
            Otherwise one text preview (sticky, its own height, so a tall settings column can't stretch it). */}
        {waFollowPhotoT ? (
          <div className="space-y-10">
            {([1, 2] as const).map((n) => (
              <div key={n}>
                <p className="mb-3 text-center text-[17px] font-semibold">{n === 1 ? '1st follow-up' : '2nd follow-up'}</p>
                <ChannelPreview
                  channel={channel}
                  image={(n === 1 ? m.followUpImage1 : m.followUpImage2) || m.imageDataUrl || DEFAULT_IMAGE}
                  name={sample}
                  businessName={m.businessName || state.settings.business.name}
                  text={followText}
                  time={n === 1 ? '2:30 PM' : '5:30 PM'}
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="lg:sticky lg:top-8 lg:self-start">
            <ChannelPreview
              channel={channel}
              image={null}
              name={sample}
              businessName={m.businessName || state.settings.business.name}
              text={followText}
              time="2:30 PM"
              reply="Just left a review! Thanks for your help!"
            />
          </div>
        )}

        <div className="space-y-6">
          {/* Each follow-up's photo, like the Personalized Image card */}
          {waFollowPhotoT && (
            <>
              <FollowUpPhoto slot="followUpImage1" label="1st follow-up" />
              <FollowUpPhoto slot="followUpImage2" label="2nd follow-up" />
            </>
          )}
          <Card className="p-5 sm:p-6">
            <div className="flex items-start gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-50">
                <TrendingUp className="size-5 text-brand-800" />
              </span>
              <div className="flex-1">
                <p className="text-[17px] font-semibold">Enable Follow-ups</p>
                <p className="text-[15px] text-muted">Automatically remind customers to leave a review</p>
              </div>
              <Toggle
                checked={m.followUpsEnabled}
                onChange={(v) => {
                  updateSettings('messaging', { followUpsEnabled: v })
                  toast(v ? 'Follow-ups enabled' : 'Follow-ups disabled')
                }}
                label="Enable follow-ups"
              />
            </div>
            <div className="mt-5 rounded-xl border border-brand-200 bg-brand-50/70 p-4">
              <p className="flex items-center gap-2 text-[15px] font-medium text-brand-800">
                <CircleCheck className="size-5" /> 42% of reviews come from follow-up messages
              </p>
              <p className="mt-1 pl-7 text-[15px] text-brand-800">We'll send gentle reminders to customers who haven't left a review yet.</p>
            </div>
            {channel === 'email' && m.mode === 'custom' && m.followUpsEnabled && (
              <div className="mt-6 border-t border-line pt-5">
                <p className="text-[16px] font-semibold">Custom Follow-up Email</p>
                <p className="mt-0.5 text-[15px] text-muted">Sent if the customer hasn't clicked your review link</p>
                <>
                    <div className="mt-4"><Label htmlFor="email-follow-subject">Subject</Label></div>
                    <Input id="email-follow-subject" value={followSubject} placeholder={`A quick reminder from ${smsBiz}`} onChange={(e) => setFollowSubject(e.target.value)} />
                    <TokenChips onInsert={(t) => setCustomFollow((v) => (v + ' ' + t).slice(0, MAX_CHARS))} />
                    <CounterTextarea value={customFollow} onChange={setCustomFollow} rows={4} />
                    <Button
                      className="mt-4 w-full"
                      disabled={!customFollow.trim() || !customFollow.includes('{review_link}') || (customFollow === m.customFollowUp && followSubject.trim() === (m.emailFollowUpSubject ?? ''))}
                      onClick={async () => {
                        await updateSettings('messaging', { customFollowUp: customFollow, emailFollowUpSubject: followSubject.trim() })
                        toast('Follow-up message saved')
                      }}
                    >
                      Save Follow-up
                    </Button>
                  </>
              </div>
            )}
          </Card>

          <Card className="p-5 sm:p-6">
            <p className="text-[17px] font-semibold">How Follow-ups Work</p>
            <ul className="mt-5 space-y-5">
              {[
                // From Contacts → Schedule Requests, so this matches what is actually sent
                { icon: Clock, t: 'Automatic Timing', d: `First follow-up sent ${gapLabel(state.settings.scheduling.followUpGapHours ?? brand.followUpGapDays * 24)} after the first message` },
                {
                  icon: Bell,
                  t: `${m.followUpsEnabled ? state.settings.scheduling.followUps : 0} follow-up${(m.followUpsEnabled ? state.settings.scheduling.followUps : 0) === 1 ? '' : 's'}`,
                  d: 'Set in Contacts → Schedule Requests, one gap apart',
                },
                { icon: CircleStop, t: 'Smart Stop', d: 'Stops as soon as the customer clicks the review link' },
                state.settings.scheduling.sendAnytime
                  ? { icon: Calendar, t: 'Any time', d: 'Sending hours are set to Anytime (Contacts → Schedule Requests)' }
                  : { icon: Calendar, t: 'Daytime only', d: 'Sent between 9 AM and 7 PM' },
              ].map(({ icon: Icon, t, d }) => (
                <li key={t} className="flex items-start gap-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-canvas">
                    <Icon className="size-4 text-muted" />
                  </span>
                  <span>
                    <span className="block text-[15px] font-medium">{t}</span>
                    <span className="block text-[15px] text-muted">{d}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>

      <Modal
        open={testOpen}
        onClose={() => setTestOpen(false)}
        title={`Send Test ${channel === 'whatsapp' ? 'WhatsApp' : channel === 'sms' ? 'SMS' : 'Email'}`}
        footer={
          <>
            <Button variant="outline" onClick={() => setTestOpen(false)}>Cancel</Button>
            <Button
              disabled={!(channel === 'email' ? isEmail(testTo) : isPhone(testTo)) || sending}
              onClick={async () => {
                setSending(true)
                try {
                  const sentBy = await sendTest(testTo.trim(), channel)
                  toast(mode === 'live' ? `Test sent to ${testTo} by ${sentBy}` : `Test message queued to ${testTo}`)
                  setTestOpen(false)
                  setTestTo('')
                } catch (e) {
                  toast(e instanceof Error ? e.message : 'Could not send test', 'error')
                } finally {
                  setSending(false)
                }
              }}
            >
              {sending ? 'Sending…' : 'Send'}
            </Button>
          </>
        }
      >
        <Label htmlFor="test-to">{channel === 'email' ? 'Email' : 'Phone number'}</Label>
        <Input id="test-to" placeholder={channel === 'email' ? 'you@business.com' : '+91 98xxxxxxx'} value={testTo} onChange={(e) => setTestTo(e.target.value)} />
        <p className="mt-2 text-sm text-muted">
          {channel === 'whatsapp'
            ? 'Sent by WhatsApp only. A Custom template is used once Meta approves it; until then the standard one is sent.'
            : channel === 'sms'
              ? 'Sent by SMS only, with the DLT-approved text.'
              : 'Sent by email only, with the current email message.'}
          {' '}The test goes even if this channel is switched off.
        </p>
      </Modal>
    </div>
  )
}
