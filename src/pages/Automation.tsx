// src/pages/Automation.tsx
// Automation hub (agency only while in testing): settings list on the left with an on/off switch per automation,
// the chosen automation on the right. Switches save straight away into the same settings the pages use:
//   Upload Images (with Image SEO & Geotags) → image_seo.auto + uploadToGoogle · Automate Posting → post_settings.auto
//   (Social posting is part of Automate Posting → Social media; the separate Social Posts page was removed)
//   Automate Videos → video_settings.auto · Website & AI SEO → widget_settings.autoFaq + autoBlog
//   Account Manager → account_manager.paused (off = no emails) · Calendar has no switch. (Rules and Logic are their own sidebar items.)

import { useCallback, useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { useStore } from '../store/AppStore'
import { db, invokeFn } from '../lib/supabase'
import { useToast } from '../components/ui/Toast'
import { cn } from '../lib/utils'

type Key = 'images' | 'posting' | 'social' | 'videos' | 'website' | 'account-manager' | 'calendar'
const ITEMS: [Key, string][] = [
  ['images', 'Upload Images'],
  ['posting', 'Automate Posting'],
  ['videos', 'Automate Videos'],
  ['website', 'Website & AI SEO'],
  ['account-manager', 'Account Manager'],
  ['calendar', 'Calendar'],
]
const COLS = 'image_seo, post_settings, video_settings, widget_settings, account_manager'
type J = Record<string, unknown>
type Row = Record<'image_seo' | 'post_settings' | 'video_settings' | 'widget_settings' | 'account_manager', J>
const SOCIAL = ['facebook', 'instagram', 'linkedin'] as const

function isOn(k: Key, r: Row): boolean | null {
  switch (k) {
    case 'images':
      return r.image_seo.auto === true || r.image_seo.uploadToGoogle === true
    case 'posting':
      return r.post_settings.auto === true
    case 'social': {
      const to = (r.post_settings.publishTo ?? {}) as J
      return SOCIAL.some((c) => to[c] === true)
    }
    case 'videos':
      return r.video_settings.auto === true
    case 'website':
      return r.widget_settings.autoFaq === true || r.widget_settings.autoBlog === true
    case 'account-manager':
      return !!r.account_manager.me && r.account_manager.paused !== true
    default:
      return null
  }
}

/** Small on/off switch; on the purple (open) row it's drawn white-on-purple. */
function Switch({ on, active, disabled, label, onFlip }: { on: boolean; active: boolean; disabled: boolean; label: string; onFlip: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={`${label}: ${on ? 'on' : 'off'}`}
      disabled={disabled}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onFlip()
      }}
      className={cn(
        'relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-50',
        active ? (on ? 'bg-white/20 ring-2 ring-white' : 'bg-white/10 ring-2 ring-white/60') : on ? 'bg-[#a855f7]' : 'bg-[#d4d4dd]',
      )}
    >
      <span className={cn('absolute top-1 left-1 size-5 rounded-full bg-white shadow transition-transform', on && 'translate-x-5')} />
    </button>
  )
}

export default function Automation({ only }: { only?: 'switches' }) {
  const { activeBusinessId } = useStore()
  const toast = useToast()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [row, setRow] = useState<Row | null>(null)
  const [busy, setBusy] = useState<Key | null>(null)
  const [reload, setReload] = useState(0) // remounts the open page after its switch changes here

  const load = useCallback(async () => {
    if (!activeBusinessId) return
    const { data } = await db().from('businesses').select(COLS).eq('id', activeBusinessId).maybeSingle()
    const d = (data ?? {}) as Partial<Row>
    setRow({ image_seo: d.image_seo ?? {}, post_settings: d.post_settings ?? {}, video_settings: d.video_settings ?? {}, widget_settings: d.widget_settings ?? {}, account_manager: d.account_manager ?? {} })
  }, [activeBusinessId])
  // Fresh on every page change, so switches flipped inside a page show here too
  useEffect(() => {
    void load()
  }, [load, pathname])

  const flip = async (k: Key) => {
    if (!row || !activeBusinessId) return
    const next = !isOn(k, row)
    setBusy(k)
    try {
      // Read the column again so nothing saved in the page meanwhile is lost
      const col = k === 'images' ? 'image_seo' : k === 'posting' || k === 'social' ? 'post_settings' : k === 'videos' ? 'video_settings' : k === 'website' ? 'widget_settings' : 'account_manager'
      const { data, error: readErr } = await db().from('businesses').select(col).eq('id', activeBusinessId).maybeSingle()
      if (readErr) throw new Error(readErr.message)
      const cur = ((data as J | null)?.[col] ?? {}) as J
      let patch: J
      if (k === 'images') patch = { ...cur, auto: next, uploadToGoogle: next }
      else if (k === 'posting' || k === 'videos') patch = { ...cur, auto: next }
      else if (k === 'website') patch = { ...cur, autoFaq: next, autoBlog: next }
      else if (k === 'account-manager') {
        if (next && !cur.me) {
          toast('Set up the Account Manager first, then save it', 'error')
          navigate('/automation/account-manager')
          return
        }
        patch = { ...cur, paused: !next }
      } else {
        // Social: switch on the connected accounts only
        const to = { ...((cur.publishTo ?? {}) as J) }
        if (next) {
          const st = await invokeFn<Record<'meta' | 'linkedin', { connected?: boolean; needsChoice?: boolean; igUsername?: string }>>('social', { action: 'status', businessId: activeBusinessId }).catch(() => null)
          const ready = (p: 'meta' | 'linkedin') => !!st?.[p]?.connected && !st[p].needsChoice
          const on = { facebook: ready('meta'), instagram: ready('meta') && !!st?.meta.igUsername, linkedin: ready('linkedin') }
          if (!SOCIAL.some((c) => on[c])) {
            toast('Connect Facebook, Instagram or LinkedIn in Automate Posting → Social media first', 'error')
            return
          }
          for (const c of SOCIAL) to[c] = on[c]
        } else for (const c of SOCIAL) to[c] = false
        patch = { ...cur, publishTo: to }
      }
      // .select: an update the database silently refuses (no rights on this business) comes back with no rows
      const { data: saved, error } = await db().from('businesses').update({ [col]: patch }).eq('id', activeBusinessId).select('id')
      if (error) throw new Error(error.message)
      if (!saved?.length) throw new Error("Not saved — this login can't change this business's settings")
      setRow({ ...row, [col]: patch })
      toast(`${ITEMS.find(([x]) => x === k)![1]}: ${next ? 'on' : 'off'}`)
      if (pathname.endsWith(`/automation/${k}`)) setReload((n) => n + 1)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save', 'error')
    } finally {
      setBusy(null)
    }
  }

  if (only)
    return (
      <div className="divide-y divide-line">
        {ITEMS.filter(([k]) => k !== 'calendar').map(([k, label]) => {
          const on = row ? isOn(k, row) : null
          return (
            <div key={k} className="flex min-h-14 items-center justify-between gap-3 py-2 text-[16px] font-medium text-ink">
              {label}
              <Switch on={!!on} active={false} disabled={on === null || busy !== null} label={label} onFlip={() => flip(k)} />
            </div>
          )
        })}
      </div>
    )

  return (
    <div className="w-full">
      <h1 className="mb-6 text-[26px] font-medium tracking-tight text-ink">Automation</h1>
      <div className="grid items-start gap-6 lg:grid-cols-[270px_minmax(0,1fr)]">
        <nav className="overflow-hidden rounded-xl border border-black/[0.04] bg-white shadow-[0_1px_3px_rgba(16,24,40,0.05)] lg:sticky lg:top-[106px]" aria-label="Automation settings">
          <p className="bg-[#ececf1] px-5 py-4 text-[17px] font-semibold text-ink">Automation Settings</p>
          {ITEMS.map(([to, label]) => {
            const on = row ? isOn(to, row) : null
            return (
              <NavLink
                key={to}
                to={to}
                className={({ isActive }) =>
                  cn('flex min-h-[58px] items-center justify-between gap-3 border-t border-line px-5 py-3 text-[15px] transition-colors', isActive ? 'bg-[#a855f7] font-medium text-white' : 'text-[#5b5b6e] hover:bg-canvas')
                }
              >
                {({ isActive }) => (
                  <>
                    <span>{label}</span>
                    {to !== 'calendar' && <Switch on={!!on} active={isActive} disabled={on === null || busy !== null} label={label} onFlip={() => flip(to)} />}
                  </>
                )}
              </NavLink>
            )
          })}
        </nav>
        <div className="min-w-0">
          <Outlet key={reload} />
        </div>
      </div>
    </div>
  )
}
