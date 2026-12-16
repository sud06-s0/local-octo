// src/components/ReviewSlugField.tsx
// Review link with the business name: give-review.com/<review_slug>. Filled from the business name automatically
// (SQL 20261215000009); changed here. Any length up to 60; spaces and symbols become hyphens; unique.
// Customers' own links become give-review.com/<review_slug>/<their code> (SMS keeps its approved r?t= format).
import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { useStore } from '../store/AppStore'
import { useToast } from './ui/Toast'
import { Button, Card, Input, Label } from './ui/primitives'
import { db, isLive } from '../lib/supabase'
import { LINK_HOST, LINK_ORIGIN } from '../lib/links'

const RESERVED = ['r', 'review', 'upload', 'connect', 'invite', 'login', 'assets', 'audit-report', 'social', 'google', 'api', 'app', 'admin', 'dashboard', 'settings']
export const cleanSlug = (v: string) => v.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/-{2,}/g, '-').slice(0, 60)

// One copy per business for the whole app, so the Dashboard's Copy Review Link / QR code switch to the name link the
// moment it's saved (no reload)
const slugs = new Map<string, string>()
const loadErrors = new Map<string, string>()
// What's typed in the field and not saved yet, so the dialog's Save button saves it too
const pending = new Map<string, string>()
const subs = new Set<() => void>()
const setShared = (businessId: string, v: string) => {
  slugs.set(businessId, v)
  subs.forEach((f) => f())
}

/** The business's review link name ('' until the SQL is run or while loading). */
export function useReviewSlug() {
  const { activeBusinessId } = useStore()
  const [, tick] = useState(0)
  useEffect(() => {
    const f = () => tick((n) => n + 1)
    subs.add(f)
    return () => void subs.delete(f)
  }, [])
  useEffect(() => {
    if (!isLive || !activeBusinessId || slugs.has(activeBusinessId)) return // demo build: no database
    db()
      .from('businesses')
      .select('review_slug')
      .eq('id', activeBusinessId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) {
          console.warn('review_slug', error.message)
          loadErrors.set(activeBusinessId, /review_slug/.test(error.message) ? 'The review link name needs the SQL 20261215000009_review_slug.sql run in Supabase first.' : error.message)
        }
        setShared(activeBusinessId, String((data as { review_slug?: string } | null)?.review_slug ?? ''))
      })
  }, [activeBusinessId])
  const slug = activeBusinessId ? (slugs.get(activeBusinessId) ?? '') : ''
  const set = (v: string) => activeBusinessId && setShared(activeBusinessId, v)
  return [slug, set] as const
}

const friendly = (m: string) =>
  /unique|duplicate/i.test(m) ? 'Another business already uses that name. Try adding the area, e.g. -jp-nagar.' : /review_slug/.test(m) ? 'Run 20261215000009_review_slug.sql in Supabase first, then set the name.' : m

/** Saves a name for the business. Returns an error message, or null when saved. */
export async function saveReviewSlug(businessId: string, value: string): Promise<string | null> {
  const clean = cleanSlug(value).replace(/^-+|-+$/g, '')
  if (!/^[a-z0-9_-]{1,60}$/.test(clean) || RESERVED.includes(clean)) return 'Choose another review link name'
  if (!isLive) {
    setShared(businessId, clean)
    return null
  }
  const { data, error } = await db().from('businesses').update({ review_slug: clean }).eq('id', businessId).select('id')
  if (error) return friendly(error.message)
  if (!data?.length) return "This login can't change the review link. Ask the agency."
  pending.delete(businessId)
  setShared(businessId, clean)
  return null
}
/** For the dialog's Save button: saves the name typed in the field, if it was changed. */
export async function savePendingReviewSlug(businessId: string | null): Promise<string | null> {
  if (!businessId) return null
  const v = pending.get(businessId)
  if (v == null || v === (slugs.get(businessId) ?? '')) return null
  return saveReviewSlug(businessId, v)
}

/** bare = without the dividing line above it (used in the card on Reviews → Dashboard) */
export function ReviewSlugField({ bare = false }: { bare?: boolean }) {
  const { activeBusinessId } = useStore()
  const toast = useToast()
  const [current] = useReviewSlug()
  const [v, setV] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setV(current)
    if (activeBusinessId) pending.delete(activeBusinessId)
  }, [current, activeBusinessId])
  const clean = v.replace(/^-+|-+$/g, '')
  const valid = /^[a-z0-9_-]{1,60}$/.test(clean) && !RESERVED.includes(clean)
  const loadError = activeBusinessId ? loadErrors.get(activeBusinessId) : ''

  const save = async () => {
    if (!activeBusinessId) return
    setBusy(true)
    const err = await saveReviewSlug(activeBusinessId, clean)
    setBusy(false)
    if (err) return toast(err, 'error')
    toast('Review link saved')
  }

  return (
    <div className={bare ? '' : 'mt-5 border-t border-line pt-5'}>
      <Label htmlFor="bd-slug">Review link (business name)</Label>
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-sm text-muted">{LINK_HOST}/</span>
        <Input
          id="bd-slug"
          value={v}
          maxLength={60}
          disabled={busy}
          placeholder="your-business-name"
          onChange={(e) => {
            const nv = cleanSlug(e.target.value)
            setV(nv)
            if (activeBusinessId) pending.set(activeBusinessId, nv)
          }}
        />
        <Button variant="outline" disabled={!valid || clean === current || busy} onClick={save}>
          {busy ? 'Saving…' : 'Set'}
        </Button>
      </div>
      {loadError ? (
        <p className="mt-1.5 text-sm font-medium text-red-700">{loadError}</p>
      ) : (
        <p className="mt-1.5 text-xs text-muted">
          {current ? `Live: ${LINK_HOST}/${current}. ` : 'Not set yet. '}Any name up to 60 characters; spaces and symbols become hyphens. Customers get {LINK_HOST}/{clean || 'name'}/their-code; SMS keeps the short format it was approved with.
        </p>
      )}
    </div>
  )
}

/** Reviews → Dashboard: set the review link name and copy the full link. */
export function ReviewLinkCard({ className }: { className?: string }) {
  const toast = useToast()
  const [current] = useReviewSlug()
  const [copied, setCopied] = useState(false)
  const link = `${LINK_ORIGIN}/${current}`
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast('Could not copy. Select the link and copy it.', 'error')
    }
  }
  return (
    <Card className={className}>
      {current && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <a href={link} target="_blank" rel="noreferrer" className="break-all font-medium text-brand-800 hover:underline">
            {link}
          </a>
          <Button size="sm" variant="outline" icon={copied ? Check : Copy} onClick={copy}>
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
      )}
      <ReviewSlugField bare />
      {current && <p className="mt-1.5 text-xs font-medium text-amber-700">If you change the name, links and QR codes already shared with the old name stop working. The photo upload link changes too.</p>}
    </Card>
  )
}
