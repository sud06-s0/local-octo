// src/pages/ReviewPage.tsx
// Public review page (no login): review.localocto.com/review?t=<contact token> or ?b=<business public key>.
// Four big faces. Happy (5) and Good (4) show "What did you like the most?" chips; picking them writes a short
// review draft the customer can edit, then "Copy and go to Google" copies it and opens Google's review page;
// Bad (2) and Worse (1) get a review form (review text + name); "Submit review" saves it in the app only
// (Reviews → Negative Reviews) and Google never opens.

import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Loader2, Pencil, RefreshCw, Sparkles, ThumbsUp } from 'lucide-react'
import { brand } from '../config/brand'
import { cn } from '../lib/utils'

const API = `${((import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '').trim()}/functions/v1/feedback`
const KEY = ((import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ?? '').trim()

const FACES = [
  { rating: 5, emoji: '😍', label: 'Happy' },
  { rating: 4, emoji: '🙂', label: 'Good' },
  { rating: 2, emoji: '🙁', label: 'Bad' },
  { rating: 1, emoji: '😠', label: 'Worse' },
] as const

const EVERYTHING = 'Everything'

/** Copy text; falls back to a hidden textarea where the Clipboard API isn't allowed. */
async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const el = document.createElement('textarea')
    el.value = text
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    el.remove()
    return ok
  }
}

async function call<T>(init?: RequestInit, query = ''): Promise<T> {
  const res = await fetch(`${API}${query}`, { ...init, headers: { apikey: KEY, 'Content-Type': 'application/json', ...(init?.headers ?? {}) } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error || 'Something went wrong')
  return body as T
}

export default function ReviewPage() {
  const params = new URLSearchParams(window.location.search)
  const t = params.get('t') ?? ''
  const b = params.get('b') ?? ''
  // Name link: give-review.com/<s> or /<s>/<c> (business name, then the customer's code)
  const [, s = '', c = ''] = window.location.pathname.endsWith('/review') || window.location.pathname.includes('/review/') ? [] : (window.location.pathname.replace(/\/+$/, '').match(/^\/([a-z0-9_-]{1,60})(?:\/([a-z0-9]{4}))?$/i) ?? [])
  const ident = { t, b, s: s.toLowerCase(), c: c.toLowerCase() }

  const [info, setInfo] = useState<{ businessName: string; firstName: string; knownContact?: boolean; logoUrl?: string | null } | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [rating, setRating] = useState<number | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<'' | 'thanks' | 'google'>('')
  // Happy / Good: chips + review draft
  const [likes, setLikes] = useState<string[] | null>(null)
  const [liked, setLiked] = useState<string[]>([])
  const [drafting, setDrafting] = useState(false)
  const [editing, setEditing] = useState(false)
  const draftId = useRef(0)
  // The style the current draft was written in (one of 10); "Write it differently" asks for another
  const [style, setStyle] = useState('')
  const [again, setAgain] = useState(0)
  const textRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    document.title = 'Leave a review'
    if (!API.startsWith('http')) {
      setInfo({ businessName: 'Your Business', firstName: '', knownContact: false }) // demo build without Supabase
      return
    }
    call<{ businessName: string; firstName: string; knownContact: boolean; logoUrl: string | null }>(undefined, `?${t ? `t=${t}` : b ? `b=${b}` : `s=${ident.s}${ident.c ? `&c=${ident.c}` : ''}`}`)
      .then((i) => {
        setInfo(i)
        if (i.firstName) setName(i.firstName) // WhatsApp link: name box comes prefilled
      })
      .catch((e) => {
        setError(e.message)
        setInvalid(true)
      })
  }, [t, b])

  const submit = async (r: number) => {
    setBusy(true)
    setError('')
    const positive = r >= 4
    try {
      const res = API.startsWith('http')
        ? await call<{ reviewLink: string | null }>({
            method: 'POST',
            body: JSON.stringify({ ...ident, rating: r, text, ...(positive ? {} : { name }) }),
          })
        : { reviewLink: null }
      if (positive && res.reviewLink) {
        // Happy / Good: the draft is already copied; open Google's review page to paste it
        setDone('google')
        window.location.assign(res.reviewLink)
      } else {
        setDone('thanks')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong')
    } finally {
      setBusy(false)
    }
  }

  const pick = (r: number) => {
    const wasPositive = rating !== null && rating >= 4
    setRating(r)
    setError('')
    if (r >= 4 && !wasPositive) {
      setText('')
      setLiked([])
    }
    if (r < 4 && wasPositive) setText('') // don't carry the happy draft into a complaint
    if (r >= 4 && likes === null) {
      if (!API.startsWith('http')) return setLikes(['service', 'staff', 'experience', 'value', 'communication'])
      call<{ likes: string[] }>({ method: 'POST', body: JSON.stringify({ ...ident, action: 'likes' }) })
        .then((x) => setLikes(x.likes))
        .catch(() => setLikes(['service', 'staff', 'experience', 'value', 'communication']))
    }
  }

  // Write a fresh draft shortly after the chips change
  useEffect(() => {
    if (rating === null || rating < 4 || liked.length === 0 || !API.startsWith('http')) return
    const id = ++draftId.current
    const timer = setTimeout(() => {
      setDrafting(true)
      call<{ text: string; style?: string }>({ method: 'POST', body: JSON.stringify({ ...ident, action: 'draft', rating, likes: liked.includes(EVERYTHING) ? likes ?? [] : liked, ...(again && style ? { exclude: style } : {}) }) })
        .then((x) => {
          if (id !== draftId.current) return
          setText(x.text)
          setStyle(x.style ?? '')
          setEditing(false)
        })
        .catch((e) => id === draftId.current && setError(e instanceof Error ? e.message : 'Could not write a draft'))
        .finally(() => id === draftId.current && setDrafting(false))
    }, 450)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liked, rating, again])

  // Grow the review box to fit the draft
  useEffect(() => {
    const el = textRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text, drafting])

  const toggleLike = (l: string) =>
    setLiked((cur) => (l === EVERYTHING ? (cur.includes(EVERYTHING) ? [] : [EVERYTHING]) : cur.includes(l) ? cur.filter((x) => x !== l) : [...cur.filter((x) => x !== EVERYTHING), l]))

  const goToGoogle = async () => {
    if (text.trim()) await copyText(text.trim())
    await submit(rating!)
  }

  const positive = rating !== null && rating >= 4

  return (
    <div className="min-h-screen bg-canvas px-4 py-8 sm:py-14">
      <div className="mx-auto max-w-xl overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-line">
        <div className="bg-brand-700 px-6 py-6 text-center text-white">
          {info?.logoUrl && (
            <span className="mx-auto mb-3 flex size-20 items-center justify-center overflow-hidden rounded-2xl bg-white p-2 shadow-sm">
              <img src={info.logoUrl} alt={`${info.businessName} logo`} className="max-h-full max-w-full object-contain" onError={(e) => (e.currentTarget.parentElement!.style.display = 'none')} />
            </span>
          )}
          {info ? (
            <p className="text-[22px] font-semibold">{info.businessName}</p>
          ) : (
            <span className="mx-auto block h-7 w-44 animate-pulse rounded-md bg-white/25" />
          )}
          <p className="mt-1 text-sm text-brand-100">{info?.firstName ? `Hi ${info.firstName}, ` : ''}how was your experience?</p>
        </div>

        <div className="p-5 sm:p-7">
          {invalid && <p className="py-10 text-center text-muted">{error}</p>}

          {done === 'thanks' && (
            <div className="py-10 text-center">
              <p className="text-5xl">🙏</p>
              <p className="mt-4 text-xl font-semibold">Thank you for your review!</p>
              <p className="mt-1 text-muted">{`${info?.businessName ?? 'We'} really appreciate${info?.businessName ? 's' : ''} you taking the time.`}</p>
            </div>
          )}

          {done === 'google' && (
            <div className="py-10 text-center">
              <Loader2 className="mx-auto size-6 animate-spin text-brand-800" />
              <p className="mt-4 font-semibold">Opening Google…</p>
              {text.trim() && <p className="mt-1 text-sm text-muted">Your review is copied. Paste it in the review box.</p>}
            </div>
          )}

          {!invalid && !done && (
            <>
              <div className="grid grid-cols-4 gap-2 sm:gap-3">
                {FACES.map((f) => (
                  <button
                    key={f.rating}
                    type="button"
                    disabled={busy}
                    onClick={() => pick(f.rating)}
                    className={cn(
                      'flex flex-col items-center gap-2 rounded-2xl border-2 px-1 py-4 transition sm:py-5',
                      rating === f.rating ? 'border-brand-700 bg-brand-50' : 'border-line hover:border-brand-300 hover:bg-brand-50/50',
                    )}
                  >
                    <span className="text-5xl leading-none sm:text-6xl">{f.emoji}</span>
                    <span className="text-sm font-semibold sm:text-base">{f.label}</span>
                  </button>
                ))}
              </div>

              {positive && (
                <div className="mt-7 border-t border-line pt-6">
                  <p className="text-center text-[16px] font-semibold">What did you like the most?</p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    {likes === null
                      ? Array.from({ length: 5 }, (_, i) => <span key={i} className="h-10 w-24 animate-pulse rounded-lg bg-black/[0.06]" />)
                      : [...likes, EVERYTHING].map((l) => {
                          const on = liked.includes(l)
                          return (
                            <button
                              key={l}
                              type="button"
                              onClick={() => toggleLike(l)}
                              aria-pressed={on}
                              className={cn(
                                'flex h-10 items-center gap-1.5 rounded-lg border px-4 text-[15px] font-medium transition',
                                l === EVERYTHING && 'basis-full justify-center',
                                on ? 'border-brand-700 bg-brand-700 text-white' : 'border-brand-300 text-brand-800 hover:bg-brand-50',
                              )}
                            >
                              {on && <ThumbsUp className="size-4" />} {l}
                            </button>
                          )
                        })}
                  </div>

                  {(liked.length > 0 || text) && (
                    <div className="mt-7 border-t border-line pt-6">
                      <p className="text-[15px] font-semibold">Would you be willing to leave a review on Google?</p>
                      <p className="mt-0.5 text-sm text-muted">Tap it to make edits if you'd like.</p>
                      <div
                        className={cn(
                          'relative mt-3 rounded-xl border-2 p-3 pl-10 transition',
                          editing ? 'border-brand-700' : 'border-emerald-500/70',
                        )}
                        onClick={() => {
                          setEditing(true)
                          setTimeout(() => textRef.current?.focus(), 0)
                        }}
                      >
                        <Sparkles className="absolute left-3 top-3.5 size-4 text-emerald-600" />
                        {drafting ? (
                          <div className="space-y-2 py-1" aria-label="Writing your review">
                            <span className="block h-3.5 w-full animate-pulse rounded bg-black/[0.07]" />
                            <span className="block h-3.5 w-11/12 animate-pulse rounded bg-black/[0.07]" />
                            <span className="block h-3.5 w-2/3 animate-pulse rounded bg-black/[0.07]" />
                          </div>
                        ) : (
                          <textarea
                            ref={textRef}
                            rows={3}
                            value={text}
                            maxLength={4000}
                            onChange={(e) => setText(e.target.value)}
                            onFocus={() => setEditing(true)}
                            placeholder="Write a few words about your visit…"
                            aria-label="Your review"
                            className="w-full resize-none bg-transparent text-[15px] leading-relaxed outline-none"
                          />
                        )}
                        {!drafting && <Pencil className="absolute bottom-3 right-3 size-4 text-brand-700" />}
                      </div>
                      {!drafting && text && (
                        <button type="button" onClick={() => setAgain((n) => n + 1)} className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-brand-800 hover:underline">
                          <RefreshCw className="size-3.5" /> Write it differently
                        </button>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={busy || drafting}
                    onClick={goToGoogle}
                    className="mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand-700 text-[16px] font-semibold text-white hover:bg-brand-800 disabled:opacity-60"
                  >
                    {busy ? <Loader2 className="size-4 animate-spin" /> : <ExternalLink className="size-4" />}
                    {text.trim() ? 'Copy and go to Google' : 'Go to Google'}
                  </button>
                  {text.trim() && <p className="mt-2 text-center text-xs text-muted">We'll copy your review. On Google, tap the review box and paste it.</p>}
                </div>
              )}

              {rating !== null && !positive && (
                <div className="mt-6">
                  <label htmlFor="review-text" className="text-sm font-medium">Write your review</label>
                  <textarea
                    id="review-text"
                    rows={4}
                    value={text}
                    maxLength={4000}
                    onChange={(e) => setText(e.target.value)}
                    placeholder="Tell us about your experience…"
                    className="mt-1.5 w-full rounded-lg border border-line px-3 py-2.5 text-[15px] outline-none focus:border-brand-700 focus:ring-2 focus:ring-brand-100"
                  />

                  <input
                    aria-label="Your name"
                    placeholder="Your name"
                    value={name}
                    maxLength={120}
                    onChange={(e) => setName(e.target.value)}
                    className="mt-3 w-full rounded-lg border border-line px-3 py-2.5 text-[15px] outline-none focus:border-brand-700 focus:ring-2 focus:ring-brand-100"
                  />

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => submit(rating!)}
                    className="mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand-700 text-[16px] font-semibold text-white hover:bg-brand-800 disabled:opacity-60"
                  >
                    {busy && <Loader2 className="size-4 animate-spin" />} Submit review
                  </button>
                </div>
              )}

              {error && <p className="mt-4 text-center text-sm text-red-600">{error}</p>}
            </>
          )}
        </div>
      </div>
      <p className="mt-6 text-center text-xs text-muted">Powered by {brand.appName}</p>
    </div>
  )
}
