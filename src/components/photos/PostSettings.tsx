// src/components/photos/PostSettings.tsx
// Google post preferences for the selected business, saved in businesses.post_settings.
// Only the choices are saved here — no AI-generated images. Scheduling and publishing are set up elsewhere later.

import { useEffect, useState } from 'react'
import { Loader2, Plus, Save, X } from 'lucide-react'
import { Button, Card, Input } from '../ui/primitives'
import { useToast } from '../ui/Toast'
import { db } from '../../lib/supabase'
import { cn } from '../../lib/utils'

export interface PostSettingsValue {
  imageSource: 'uploads' | 'uploads_profile'
  imageStyle: 'raw' | 'all' | 'some'
  ctas: string[]
  approval: 'no' | 'branded' | 'yes'
  reviewPosts: boolean
}

export const POST_DEFAULTS: PostSettingsValue = {
  imageSource: 'uploads_profile',
  imageStyle: 'some',
  ctas: ['Call Us Today!'],
  approval: 'no',
  reviewPosts: true,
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

export function PostSettings({ businessId }: { businessId: string }) {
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
        const next = { ...POST_DEFAULTS, ...((data?.post_settings as Partial<PostSettingsValue> | undefined) ?? {}) }
        setV(next)
        setSaved(JSON.stringify(next))
      })
    return () => {
      off = true
    }
  }, [businessId]) // eslint-disable-line react-hooks/exhaustive-deps

  const set = <K extends keyof PostSettingsValue>(k: K, val: PostSettingsValue[K]) => setV((cur) => ({ ...cur, [k]: val }))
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
    const value = { ...v, approval: !branded && v.approval === 'branded' ? 'no' : v.approval }
    const { error } = await db().from('businesses').update({ post_settings: value }).eq('id', businessId)
    setSaving(false)
    if (error) return toast(error.message, 'error')
    setV(value)
    setSaved(JSON.stringify(value))
    toast('Post settings saved')
  }

  const customCtas = v.ctas.filter((c) => !PRESET_CTAS.includes(c))

  return (
    <Card className="mb-6 p-5">
      <p className="font-medium text-ink">Google post settings</p>
      <p className="mb-4 text-sm text-muted">How these photos should be used for Google Business Profile posts. Scheduling and publishing are set up separately.</p>
      {loading ? (
        <div className="flex h-24 items-center justify-center">
          <Loader2 className="size-5 animate-spin text-brand-700" />
        </div>
      ) : (
        <div className="space-y-4">
          <Section title="Image sources" question="Which images should be used for Google Business Profile posts?">
            <Radio name="src" value="uploads" current={v.imageSource} onChange={(x) => set('imageSource', x)}>
              Only use images I upload
            </Radio>
            <Radio name="src" value="uploads_profile" current={v.imageSource} onChange={(x) => set('imageSource', x)}>
              Images I upload, and if none are left, images already on the Google Business Profile and in customer reviews
            </Radio>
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
