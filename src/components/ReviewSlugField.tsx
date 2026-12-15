// src/components/ReviewSlugField.tsx
// Review link with the business name: give-review.com/<review_slug>. Filled from the business name automatically
// (SQL 20261215000009); changed here. Lowercase letters, numbers and hyphens, 3–40 characters, unique.
// Customers' own links become give-review.com/<review_slug>/<their code> (SMS keeps its approved r?t= format).
import { useEffect, useState } from 'react'
import { useStore } from '../store/AppStore'
import { useToast } from './ui/Toast'
import { Button, Input, Label } from './ui/primitives'
import { db } from '../lib/supabase'
import { LINK_HOST } from '../lib/links'

const RESERVED = ['review', 'upload', 'connect', 'invite', 'login', 'assets', 'audit-report', 'social', 'google', 'api', 'app', 'admin', 'dashboard', 'settings']
export const cleanSlug = (v: string) => v.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-').slice(0, 40)

/** The business's review link name ('' until the SQL is run or while loading). */
export function useReviewSlug() {
  const { activeBusinessId } = useStore()
  const [slug, setSlug] = useState('')
  useEffect(() => {
    setSlug('')
    if (!activeBusinessId) return
    db()
      .from('businesses')
      .select('review_slug')
      .eq('id', activeBusinessId)
      .maybeSingle()
      .then(({ data }) => setSlug(String((data as { review_slug?: string } | null)?.review_slug ?? '')))
  }, [activeBusinessId])
  return [slug, setSlug] as const
}

export function ReviewSlugField() {
  const { activeBusinessId } = useStore()
  const toast = useToast()
  const [current, setCurrent] = useReviewSlug()
  const [v, setV] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => setV(current), [current])
  const clean = v.replace(/^-+|-+$/g, '')
  const valid = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(clean) && !RESERVED.includes(clean)

  const save = async () => {
    if (!activeBusinessId) return
    setBusy(true)
    const { error } = await db().from('businesses').update({ review_slug: clean }).eq('id', activeBusinessId)
    setBusy(false)
    if (error) return toast(/unique|duplicate/i.test(error.message) ? 'Another business already uses that name. Try adding the area, e.g. -jp-nagar.' : /review_slug/.test(error.message) ? 'Run the SQL for name links first (20261215000009)' : error.message, 'error')
    setCurrent(clean)
    toast('Review link saved')
  }

  return (
    <div className="mt-5 border-t border-line pt-5">
      <Label htmlFor="bd-slug">Review link (business name)</Label>
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-sm text-muted">{LINK_HOST}/</span>
        <Input id="bd-slug" value={v} maxLength={40} disabled={busy} placeholder="sir-mv-pu-college" onChange={(e) => setV(cleanSlug(e.target.value))} />
        <Button variant="outline" disabled={!valid || clean === current || busy} onClick={save}>
          {busy ? 'Saving…' : 'Set'}
        </Button>
      </div>
      <p className="mt-1.5 text-xs text-muted">
        Letters, numbers and hyphens (3–40). Customers get {LINK_HOST}/{clean || 'name'}/their-code; SMS keeps the short format it was approved with.
      </p>
    </div>
  )
}
