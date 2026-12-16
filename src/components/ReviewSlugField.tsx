// src/components/ReviewSlugField.tsx
// Review link with the business name: give-review.com/<review_slug>. Filled from the business name automatically
// (SQL 20261215000009); set once in Settings → Link, and then fixed for good (review_slug_locked, SQL 20261216000001).
// Any length up to 60; spaces and symbols become hyphens; unique.
// Customers' own links become give-review.com/<review_slug>/<their code> (SMS keeps its approved r?t= format).
import { useEffect, useState } from 'react'
import { Check, Copy, Lock } from 'lucide-react'
import { Modal } from './ui/Modal'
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
const locks = new Map<string, boolean>()
const loadErrors = new Map<string, string>()
const subs = new Set<() => void>()
const setShared = (businessId: string, v: string, locked?: boolean) => {
  slugs.set(businessId, v)
  if (locked != null) locks.set(businessId, locked)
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
    const get = (cols: string) => db().from('businesses').select(cols).eq('id', activeBusinessId).maybeSingle()
    // review_slug_locked needs SQL 20261216000001; without it the name still loads (not fixed yet)
    get('review_slug, review_slug_locked')
      .then((r) => (r.error && /review_slug_locked/.test(r.error.message) ? get('review_slug') : r))
      .then(({ data, error }) => {
        if (error) {
          console.warn('review_slug', error.message)
          loadErrors.set(activeBusinessId, /review_slug/.test(error.message) ? 'The review link name needs the SQL 20261215000009_review_slug.sql run in Supabase first.' : error.message)
        }
        const row = data as { review_slug?: string; review_slug_locked?: boolean } | null
        setShared(activeBusinessId, String(row?.review_slug ?? ''), !!row?.review_slug_locked)
      })
  }, [activeBusinessId])
  const slug = activeBusinessId ? (slugs.get(activeBusinessId) ?? '') : ''
  const set = (v: string) => activeBusinessId && setShared(activeBusinessId, v)
  return [slug, set] as const
}
/** Whether the review link name is fixed (set in Settings → Link; can't be changed). */
export function useReviewSlugLocked() {
  const { activeBusinessId } = useStore()
  useReviewSlug() // loads it and re-renders on changes
  return activeBusinessId ? !!locks.get(activeBusinessId) : false
}

const friendly = (m: string) =>
  /unique|duplicate/i.test(m) ? 'Another business already uses that name. Try adding the area, e.g. -jp-nagar.' : /review_slug/.test(m) ? 'Run 20261215000009_review_slug.sql in Supabase first, then set the name.' : m

/** Saves the name for the business and fixes it (it can't be changed after). Returns an error message, or null when saved. */
export async function saveReviewSlug(businessId: string, value: string): Promise<string | null> {
  const clean = cleanSlug(value).replace(/^-+|-+$/g, '')
  if (!/^[a-z0-9_-]{1,60}$/.test(clean) || RESERVED.includes(clean)) return 'Choose another review link name'
  if (!isLive) {
    setShared(businessId, clean)
    return null
  }
  if (locks.get(businessId)) return "The review link is fixed and can't be changed"
  const { data, error } = await db().from('businesses').update({ review_slug: clean, review_slug_locked: true }).eq('id', businessId).select('id')
  if (error) return /review_slug_locked/.test(error.message) ? 'Run 20261216000001_review_slug_lock.sql in Supabase first, then set the link.' : /fixed/.test(error.message) ? "The review link is fixed and can't be changed" : friendly(error.message)
  if (!data?.length) return "This login can't change the review link. Ask the agency."
  setShared(businessId, clean, true)
  return null
}
/** Set the review link name once (Settings → Link). After that it shows as fixed. */
export function ReviewSlugField() {
  const { activeBusinessId } = useStore()
  const toast = useToast()
  const [current] = useReviewSlug()
  const locked = useReviewSlugLocked()
  const [v, setV] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  useEffect(() => setV(current), [current, activeBusinessId])
  const clean = v.replace(/^-+|-+$/g, '')
  const valid = /^[a-z0-9_-]{1,60}$/.test(clean) && !RESERVED.includes(clean)
  const loadError = activeBusinessId ? loadErrors.get(activeBusinessId) : ''

  const save = async () => {
    if (!activeBusinessId) return
    setConfirm(false)
    setBusy(true)
    const err = await saveReviewSlug(activeBusinessId, clean)
    setBusy(false)
    if (err) return toast(err, 'error')
    toast('Review link fixed')
  }

  if (locked)
    return (
      <div>
        <p className="text-[15px] font-semibold text-ink">Review link (business name)</p>
        <p className="mt-2 inline-flex items-center gap-2 rounded-lg bg-canvas px-3 py-2.5 text-[15px] text-ink">
          <Lock className="size-4 text-ink/60" /> {LINK_HOST}/{current}
        </p>
        <p className="mt-2 text-sm text-muted">Fixed. It can't be changed, so links, QR codes and the photo upload link already shared keep working.</p>
      </div>
    )

  return (
    <div>
      <Label htmlFor="bd-slug">Review link (business name)</Label>
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-sm text-muted">{LINK_HOST}/</span>
        <Input id="bd-slug" value={v} maxLength={60} disabled={busy} placeholder="your-business-name" onChange={(e) => setV(cleanSlug(e.target.value))} />
        <Button className="shrink-0 whitespace-nowrap" disabled={!valid || busy} onClick={() => setConfirm(true)}>
          {busy ? 'Saving…' : 'Fix this link'}
        </Button>
      </div>
      {loadError ? (
        <p className="mt-1.5 text-sm font-medium text-red-700">{loadError}</p>
      ) : (
        <p className="mt-1.5 text-sm text-muted">
          Any name up to 60 characters; spaces and symbols become hyphens. Customers get {LINK_HOST}/{clean || 'name'}/their-code; SMS keeps the short format it was approved with.
        </p>
      )}
      <p className="mt-2 text-sm font-medium text-amber-800">Once fixed, the name can't be changed. Check it before you fix it.</p>
      <Modal
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Fix this review link?"
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button icon={Lock} onClick={() => void save()}>
              Fix it
            </Button>
          </>
        }
      >
        <p className="text-[15px] text-ink">
          <span className="font-semibold">{LINK_HOST}/{clean}</span> becomes the review link, QR code and photo upload link for this business. It can't be changed afterwards.
        </p>
      </Modal>
    </div>
  )
}

/** Settings → Link: the full review link with Copy, and the name (set once, then fixed). */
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
      <ReviewSlugField />
    </Card>
  )
}
