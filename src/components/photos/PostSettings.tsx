// src/components/photos/PostSettings.tsx
// Google post preferences for the selected business, saved in businesses.post_settings:
// how often, post button, image source, branding (logo + call to action), approvals, review posts, social channels.
// No AI-generated images. Read by the posts Edge Function and the branded-image maker on the Posting page.

import { useEffect, useState } from 'react'
import { ImagePlus, Loader2, Plus, Save, Sparkles, Trash2, X } from 'lucide-react'
import { Button, Card, Input, Toggle } from '../ui/primitives'
import { useToast } from '../ui/Toast'
import { db } from '../../lib/supabase'
import { cn } from '../../lib/utils'
import { uploadFile } from '../../lib/storage'
import { SocialControls, useSocialStatus } from '../SocialConnect'

export interface PostSettingsValue {
  /** Automatic posting: posts are written ahead and published on schedule; off = nothing goes out by itself */
  auto: boolean
  /** No photos to use → pull the newest from the Google Business Profile */
  pullPhotos: boolean
  imageSource: 'uploads' | 'uploads_profile'
  imageStyle: 'raw' | 'all' | 'some'
  ctas: string[]
  approval: 'no' | 'branded' | 'yes'
  reviewPosts: boolean
  frequency: 'trust' | 'custom'
  perWeek: number
  ctaType: 'LEARN_MORE' | 'BOOK' | 'ORDER' | 'SHOP' | 'SIGN_UP' | 'CALL'
  ctaUrl: string
  logoUrl: string
  publishTo: Record<'gbp' | 'facebook' | 'instagram' | 'linkedin' | 'youtube', boolean>
}

export const CTA_LABELS: Record<PostSettingsValue['ctaType'], string> = {
  LEARN_MORE: 'Learn more',
  BOOK: 'Book',
  ORDER: 'Order online',
  SHOP: 'Buy',
  SIGN_UP: 'Sign up',
  CALL: 'Call now',
}

export const POST_DEFAULTS: PostSettingsValue = {
  auto: false,
  pullPhotos: true,
  imageSource: 'uploads_profile',
  imageStyle: 'some',
  ctas: ['Call Us Today!'],
  approval: 'no',
  reviewPosts: true,
  frequency: 'trust',
  perWeek: 3,
  ctaType: 'LEARN_MORE',
  ctaUrl: '',
  logoUrl: '',
  publishTo: { gbp: true, facebook: false, instagram: false, linkedin: false, youtube: false },
}
const PRESET_CTAS = ['Call Us Today!', 'Book Online', 'Reserve Now', 'Get A Quote', 'Schedule Today!']

function Radio<T extends string>({ name, value, current, onChange, children }: { name: string; value: T; current: T; onChange: (v: T) => void; children: React.ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 py-1 text-[15px] text-ink">
      <input type="radio" name={name} checked={current === value} onChange={() => onChange(value)} className="mt-1 size-4 shrink-0 accent-[var(--color-brand-700)]" />
      <span>{children}</span>
    </label>
  )
}

function Section({ title, question, children }: { title: string; question: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-canvas p-4 ring-1 ring-line sm:p-5">
      <p className="font-medium text-ink">{title}</p>
      <div className="my-3 border-t border-line" />
      <p className="mb-2 text-sm font-medium text-ink">{question}</p>
      {children}
    </div>
  )
}

export function PostSettings({ businessId, website = '', title = 'Google post settings', subtitle }: { businessId: string; website?: string; title?: string; subtitle?: string }) {
  const toast = useToast()
  const [v, setV] = useState<PostSettingsValue>(POST_DEFAULTS)
  const [saved, setSaved] = useState(JSON.stringify(POST_DEFAULTS))
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [custom, setCustom] = useState<string | null>(null)

  useEffect(() => {
    let off = false
    setLoading(true)
    db()
      .from('businesses')
      .select('post_settings')
      .eq('id', businessId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (off) return
        setLoading(false)
        if (error) return toast(error.message.includes('post_settings') ? 'Run the SQL for post settings first' : error.message, 'error')
        const stored = (data?.post_settings as Partial<PostSettingsValue> | undefined) ?? {}
        const next = { ...POST_DEFAULTS, ...stored, publishTo: { ...POST_DEFAULTS.publishTo, ...(stored.publishTo ?? {}) } }
        setV(next)
        setSaved(JSON.stringify(next))
      })
    return () => {
      off = true
    }
  }, [businessId]) // eslint-disable-line react-hooks/exhaustive-deps

  const set = <K extends keyof PostSettingsValue>(k: K, val: PostSettingsValue[K]) => setV((cur) => ({ ...cur, [k]: val }))
  // Social accounts: posts are copied there after they go out on Google
  const { status: social, reload: reloadSocial } = useSocialStatus()
  const socialHint = (c: 'facebook' | 'instagram' | 'linkedin') => {
    if (!social) return 'Same post, after it goes out on Google'
    const acc = c === 'linkedin' ? social.linkedin : social.meta
    if (!acc?.connected) return 'Not connected yet'
    if (acc.needsChoice) return 'Signed in — choose a page below'
    if (c === 'instagram') return acc.igUsername ? `@${acc.igUsername} · same post, after Google` : 'No Instagram linked to the Facebook Page'
    return `${acc.pageName} · same post, after Google`
  }
  const toggleCta = (c: string) => set('ctas', v.ctas.includes(c) ? v.ctas.filter((x) => x !== c) : [...v.ctas, c])
  const addCustom = () => {
    const c = (custom ?? '').trim()
    if (!c) return setCustom(null)
    if (!v.ctas.some((x) => x.toLowerCase() === c.toLowerCase())) set('ctas', [...v.ctas, c])
    setCustom(null)
  }
  const branded = v.imageStyle !== 'raw'
  const dirty = JSON.stringify(v) !== saved

  const save = async () => {
    if (branded && !v.ctas.length) return toast('Pick at least one call to action for branded images', 'error')
    setSaving(true)
    // Automatic posting on/off is saved by its own switch (here or in the Automation list): keep what's saved,
    // so this page's older copy can't turn it back off; other saved fields this page doesn't edit are kept too
    const { data: cur } = await db().from('businesses').select('post_settings').eq('id', businessId).maybeSingle()
    const stored = ((cur?.post_settings as Record<string, unknown> | null) ?? {}) as Record<string, unknown>
    const value = { ...stored, ...v, auto: typeof stored.auto === 'boolean' ? stored.auto : v.auto, approval: !branded && v.approval === 'branded' ? 'no' : v.approval } as PostSettingsValue
    const { data: ok, error } = await db().from('businesses').update({ post_settings: value }).eq('id', businessId).select('id')
    setSaving(false)
    if (error) return toast(error.message, 'error')
    if (!ok?.length) return toast("Not saved — this login can't change this business's settings", 'error')
    setV(value)
    setSaved(JSON.stringify(value))
    toast('Post settings saved')
  }

  // Automatic posting saves as soon as it's switched (only this field; the rest waits for Save settings)
  const [autoBusy, setAutoBusy] = useState(false)
  const toggleAuto = async (on: boolean) => {
    setAutoBusy(true)
    setV((cur) => ({ ...cur, auto: on }))
    const { data, error: readErr } = await db().from('businesses').select('post_settings').eq('id', businessId).maybeSingle()
    const stored = ((data?.post_settings as Record<string, unknown> | null) ?? {}) as Record<string, unknown>
    const res = readErr ? { data: null, error: readErr } : await db().from('businesses').update({ post_settings: { ...stored, auto: on } }).eq('id', businessId).select('id')
    setAutoBusy(false)
    if (res.error || !res.data?.length) {
      setV((cur) => ({ ...cur, auto: !on }))
      return toast(res.error?.message ?? "Not saved — this login can't change this business's settings", 'error')
    }
    // Keep other unsaved edits marked as unsaved, but not this switch
    setSaved((prev) => JSON.stringify({ ...JSON.parse(prev), auto: on }))
    toast(on ? 'Automatic posting is on' : 'Automatic posting is off')
  }

  const customCtas = v.ctas.filter((c) => !PRESET_CTAS.includes(c))
  const [uploading, setUploading] = useState(false)
  const uploadLogo = async (file: File) => {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return toast('Use a PNG, JPG or WebP logo', 'error')
    if (file.size > 3 * 1024 * 1024) return toast('Logo must be under 3 MB', 'error')
    setUploading(true)
    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg'
    try {
      set('logoUrl', (await uploadFile(businessId, `logo-${Date.now()}.${ext}`, file, file.type)).url)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Upload failed', 'error')
    } finally {
      setUploading(false)
    }
  }

  return (
    <Card className="mb-8 p-6">
      <p className="text-lg font-semibold text-ink">{title}</p>
      <p className="mb-5 text-sm text-muted">{subtitle ?? 'How photos are used for Google Business Profile posts.'}</p>
      {loading ? (
        <div className="flex h-24 items-center justify-center">
          <Loader2 className="size-5 animate-spin text-brand-700" />
        </div>
      ) : (
        <div className="space-y-5">
          <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-line p-4">
            <span>
              <span className="block font-semibold text-ink">Automatic posting</span>
              <span className="mt-0.5 block text-sm text-ink/75">
                {v.auto
                  ? 'On — posts are written ahead of time and published on schedule. The Calendar shows what is planned.'
                  : 'Off — nothing is posted by itself. Generate posts yourself; scheduled posts wait until this is on.'}{' '}
                <span className="text-ink/60">Saves as soon as you switch it.</span>
              </span>
            </span>
            <input type="checkbox" role="switch" checked={v.auto} disabled={autoBusy} onChange={(e) => toggleAuto(e.target.checked)} className="peer sr-only" />
            <span className="relative mt-1 h-6 w-11 shrink-0 rounded-full bg-[#d4d4dd] transition-colors peer-checked:bg-brand-700 after:absolute after:top-0.5 after:left-0.5 after:size-5 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-5" />
          </label>
          <div className="rounded-xl bg-brand-700 p-5 text-white">
            <p className="flex items-center gap-2 font-medium">
              <Sparkles className="size-5" /> How often should a new post go on the profile?
            </p>
            <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-[15px]">
              <input type="radio" name="freq" checked={v.frequency === 'trust'} onChange={() => set('frequency', 'trust')} className="mt-1 size-4 accent-white" />
              <span>
                Recommended — 3 posts a week (Mon, Wed, Sat)
                <span className="block text-sm text-white/85">A steady rhythm Google likes, without repeating photos too fast.</span>
              </span>
            </label>
            <label className="mt-2 flex cursor-pointer items-center gap-2.5 text-[15px]">
              <input type="radio" name="freq" checked={v.frequency === 'custom'} onChange={() => set('frequency', 'custom')} className="size-4 accent-white" />
              Custom
              {v.frequency === 'custom' && (
                <select value={v.perWeek} onChange={(e) => set('perWeek', Number(e.target.value))} className="ml-1 rounded-md bg-white px-2 py-1 text-sm text-ink">
                  {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                    <option key={n} value={n}>
                      {n} post{n === 1 ? '' : 's'} a week
                    </option>
                  ))}
                </select>
              )}
            </label>
          </div>

          <Section title="Post button" question="Which button should each post show?">
            <div className="flex flex-col gap-2 sm:flex-row">
              <select value={v.ctaType} onChange={(e) => set('ctaType', e.target.value as PostSettingsValue['ctaType'])} className="h-10 rounded-lg border border-line bg-white px-3 text-sm sm:w-48">
                {Object.entries(CTA_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
              {v.ctaType !== 'CALL' && <Input value={v.ctaUrl} onChange={(e) => set('ctaUrl', e.target.value.trim())} placeholder={website || 'https://your-website.com'} />}
            </div>
            <p className="mt-1.5 text-xs text-muted">{v.ctaType === 'CALL' ? 'Calls the phone number on the Google profile.' : `Leave empty to use the website${website ? ` (${website})` : ''}.`}</p>
          </Section>

          <Section title="Image sources" question="Which images should be used for Google Business Profile posts?">
            <Radio name="src" value="uploads" current={v.imageSource} onChange={(x) => set('imageSource', x)}>
              Only use images I upload
            </Radio>
            <Radio name="src" value="uploads_profile" current={v.imageSource} onChange={(x) => set('imageSource', x)}>
              Images I upload, and if none are left, images already on the Google Business Profile and in customer reviews
            </Radio>
            <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-lg bg-canvas p-3 text-[15px] text-ink">
              <input type="checkbox" checked={v.pullPhotos} onChange={(e) => set('pullPhotos', e.target.checked)} className="mt-1 size-4 accent-brand-700" />
              <span>
                Pull photos from Google automatically when there are none
                <span className="block text-sm text-ink/70">If a batch of posts has no photo to use, the newest photos on the Google Business Profile are copied in and used.</span>
              </span>
            </label>
          </Section>

          <Section title="Image styles" question="Use the raw images or brand them with the logo and text?">
            <Radio name="style" value="raw" current={v.imageStyle} onChange={(x) => set('imageStyle', x)}>
              Only use raw images
            </Radio>
            <Radio name="style" value="all" current={v.imageStyle} onChange={(x) => set('imageStyle', x)}>
              Brand them all
            </Radio>
            <Radio name="style" value="some" current={v.imageStyle} onChange={(x) => set('imageStyle', x)}>
              Brand some of them
            </Radio>

            {branded && (
              <>
                <div className="my-4 border-t border-line" />
                <p className="mb-2 text-sm font-medium text-ink">Call to actions on the branded images</p>
                <div className="flex flex-wrap gap-2">
                  {PRESET_CTAS.map((c) => (
                    <button
                      key={c}
                      onClick={() => toggleCta(c)}
                      className={cn('rounded-lg px-3 py-1.5 text-sm transition', v.ctas.includes(c) ? 'bg-brand-700 text-white' : 'bg-white text-ink ring-1 ring-line hover:ring-brand-300')}
                    >
                      {c}
                    </button>
                  ))}
                  {customCtas.map((c) => (
                    <span key={c} className="inline-flex items-center gap-1 rounded-lg bg-brand-700 py-1.5 pl-3 pr-1.5 text-sm text-white">
                      {c}
                      <button onClick={() => toggleCta(c)} aria-label={`Remove ${c}`} className="rounded p-0.5 hover:bg-white/20">
                        <X className="size-3.5" />
                      </button>
                    </span>
                  ))}
                </div>
                {custom === null ? (
                  <button onClick={() => setCustom('')} className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-brand-800 hover:underline">
                    <Plus className="size-4" /> Add custom call to action
                  </button>
                ) : (
                  <div className="mt-3 flex max-w-md gap-2">
                    <Input
                      autoFocus
                      value={custom}
                      onChange={(e) => setCustom(e.target.value)}
                      onKeyDown={(e) => (e.key === 'Enter' ? (e.preventDefault(), addCustom()) : e.key === 'Escape' && setCustom(null))}
                      placeholder="e.g. Admissions Open!"
                      maxLength={30}
                    />
                    <Button size="md" onClick={addCustom}>
                      Add
                    </Button>
                  </div>
                )}
              </>
            )}
          </Section>

          {branded && (
            <Section title="Logo for branded images" question="Shown on the call-to-action label">
              <div className="flex items-center gap-2">
                {v.logoUrl && <img src={v.logoUrl} alt="" className="h-12 max-w-32 rounded border border-line bg-white object-contain p-1" />}
                <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-white px-3 text-sm font-medium text-ink hover:bg-canvas">
                  {uploading ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />}
                  {v.logoUrl ? 'Change logo' : 'Upload logo'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    hidden
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      if (f) void uploadLogo(f)
                      e.target.value = ''
                    }}
                  />
                </label>
                {v.logoUrl && (
                  <button onClick={() => set('logoUrl', '')} aria-label="Remove logo" className="rounded p-1.5 text-muted hover:text-red-700">
                    <Trash2 className="size-4" />
                  </button>
                )}
              </div>
              {!v.logoUrl && <p className="mt-1.5 text-xs text-muted">Without a logo the label shows only the text. The logo from video settings is used if this is empty.</p>}
            </Section>
          )}

          <Section title="Approvals" question="Approve posts before they're published?">
            <Radio name="appr" value="no" current={v.approval} onChange={(x) => set('approval', x)}>
              No
            </Radio>
            {branded && (
              <Radio name="appr" value="branded" current={v.approval} onChange={(x) => set('approval', x)}>
                Only if the post uses a branded image
              </Radio>
            )}
            <Radio name="appr" value="yes" current={v.approval} onChange={(x) => set('approval', x)}>
              Yes
            </Radio>
          </Section>

          <Section title="Extras" question="Publish good reviews as posts from time to time?">
            <Radio name="rev" value="yes" current={v.reviewPosts ? 'yes' : 'no'} onChange={(x) => set('reviewPosts', x === 'yes')}>
              Yes
            </Radio>
            <Radio name="rev" value="no" current={v.reviewPosts ? 'yes' : 'no'} onChange={(x) => set('reviewPosts', x === 'yes')}>
              No
            </Radio>
          </Section>

          <Section title="Social media" question="Where should posts be published?">
            <div className="grid gap-2 sm:grid-cols-2">
              {(
                [
                  ['gbp', 'Google Business Profile', 'Uses the Google connection in Integrations'],
                  ['facebook', 'Facebook', socialHint('facebook')],
                  ['instagram', 'Instagram', socialHint('instagram')],
                  ['linkedin', 'LinkedIn', socialHint('linkedin')],
                  ['youtube', 'YouTube', 'Community post · connection coming soon'],
                ] as const
              ).map(([k, label, hint]) => (
                <div key={k} className="rounded-lg bg-white px-3 py-2.5 ring-1 ring-line">
                  <div className="flex items-center justify-between gap-3">
                    <span>
                      <span className="block text-sm font-medium text-ink">{label}</span>
                      <span className="block text-xs text-muted">{hint}</span>
                    </span>
                    <Toggle checked={v.publishTo[k]} onChange={(on) => set('publishTo', { ...v.publishTo, [k]: on })} label={label} />
                  </div>
                  {(k === 'facebook' || k === 'instagram' || k === 'linkedin') && (
                    <SocialControls
                      platform={k === 'linkedin' ? 'linkedin' : 'meta'}
                      acc={k === 'linkedin' ? social?.linkedin : social?.meta}
                      onChange={reloadSocial}
                      handleReturn={k !== 'instagram'}
                      via={k === 'instagram'}
                    />
                  )}
                </div>
              ))}
            </div>
          </Section>

          <div className="flex justify-end">
            <Button icon={saving ? Loader2 : Save} onClick={save} disabled={saving || !dirty}>
              {dirty ? 'Save settings' : 'Saved'}
            </Button>
          </div>
        </div>
      )}
    </Card>
  )
}
