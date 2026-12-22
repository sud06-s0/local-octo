// src/pages/RequestScheduling.tsx
// Shown as the "Schedule Requests" tab inside the Contacts page.
import { useEffect, useState } from 'react'
import { Clock, Info, Pause, Play, Users, Zap } from 'lucide-react'
import { Button, Card, Input, RangeSlider, Segmented, UnderlineHeading } from '../components/ui/primitives'
import { useStore } from '../store/AppStore'
import { useToast } from '../components/ui/Toast'
import { brand } from '../config/brand'
import { cn } from '../lib/utils'

const DELAYS = ['Right Away', '1 Hour Later', '3 Hours Later', '6 Hours Later', '1 Day Later', '2 Days Later', '3 Days Later', '7 Days Later']
const MAX_FOLLOW_UPS = 3
const MAX_GAP_HOURS = 30 * 24

/** "3 days", "12 hours", "1 day 6 hours" */
export function gapLabel(hours: number) {
  const d = Math.floor(hours / 24)
  const h = hours % 24
  const part = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  return [d && part(d, 'day'), h && part(h, 'hour')].filter(Boolean).join(' ') || '0 hours'
}

/** Gap between messages: a number plus Hours / Days. Saved as hours. */
function GapPicker({ hours, onSave }: { hours: number; onSave: (h: number) => void }) {
  const [unit, setUnit] = useState<'hours' | 'days'>(hours % 24 === 0 ? 'days' : 'hours')
  const [value, setValue] = useState(String(hours % 24 === 0 ? hours / 24 : hours))
  useEffect(() => {
    setUnit(hours % 24 === 0 ? 'days' : 'hours')
    setValue(String(hours % 24 === 0 ? hours / 24 : hours))
  }, [hours])
  const save = (v: string, u: 'hours' | 'days') => {
    const n = Math.round(Number(v))
    if (!Number.isFinite(n) || n < 1) return
    const h = Math.min(MAX_GAP_HOURS, u === 'days' ? n * 24 : n)
    if (h !== hours) onSave(h)
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="w-24">
      <Input
        type="number"
        min={1}
        max={unit === 'days' ? 30 : MAX_GAP_HOURS}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => save(value, unit)}
        onKeyDown={(e) => e.key === 'Enter' && save(value, unit)}
        aria-label="Gap between messages"
      />
      </div>
      <Segmented
        value={unit}
        onChange={(u) => {
          setUnit(u)
          save(value, u)
        }}
        options={[
          { value: 'hours', label: 'Hours' },
          { value: 'days', label: 'Days' },
        ]}
      />
    </div>
  )
}

/** Daily limit for new contacts: only N contacts start the sequence each day; the rest wait in line. */
function DailyLimitCard({ limit, onSave }: { limit: number; onSave: (n: number) => void }) {
  const [value, setValue] = useState(String(limit || 5))
  useEffect(() => setValue(String(limit || 5)), [limit])
  const save = (v: string) => {
    const n = Math.min(500, Math.round(Number(v)))
    if (Number.isFinite(n) && n >= 1 && n !== limit) onSave(n)
  }
  return (
    <Card className="flex flex-wrap items-center gap-4 px-5 py-4">
      <span className="flex size-9 items-center justify-center rounded-full bg-brand-50">
        <Users className="size-4 text-brand-800" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[16px] font-medium">New contacts per day</p>
        <p className="text-sm text-muted">
          {limit
            ? `Only ${limit} new contact${limit === 1 ? '' : 's'} a day get the first request; the rest wait in line (oldest first) for the next days. Follow-ups go as scheduled.`
            : 'No limit: every new contact (CSV or manual) gets the first request as scheduled'}
        </p>
      </div>
      {limit > 0 && (
        <div className="w-24">
          <Input
            type="number"
            min={1}
            max={500}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onBlur={() => save(value)}
            onKeyDown={(e) => e.key === 'Enter' && save(value)}
            aria-label="New contacts per day"
          />
        </div>
      )}
      <Segmented
        value={limit ? 'on' : 'off'}
        onChange={(v) => onSave(v === 'on' ? Math.max(1, Math.round(Number(value)) || 5) : 0)}
        options={[
          { value: 'off', label: 'No limit' },
          { value: 'on', label: 'Limit per day' },
        ]}
      />
    </Card>
  )
}

/** "Schedule Requests" tab on the Contacts page. */
export function RequestSchedulingPanel() {
  const { state, updateSettings } = useStore()
  const toast = useToast()
  const s = state.settings.scheduling
  const gapHours = s.followUpGapHours ?? brand.followUpGapDays * 24

  return (
    <div className="space-y-6">
      {/* Status bar */}
      <Card className={cn('flex flex-wrap items-center gap-4 px-5 py-4', !s.active && 'border-amber-200 bg-amber-50/60')}>
        <span className={cn('flex size-9 items-center justify-center rounded-full', s.active ? 'bg-brand-50' : 'bg-amber-100')}>
          {s.active ? <Play className="size-4 text-brand-800" /> : <Pause className="size-4 text-amber-700" />}
        </span>
        <div className="flex-1">
          <p className="text-[16px] font-medium">{s.active ? 'Review requests active' : 'Review requests paused'}</p>
          <p className="text-sm text-muted">{s.active ? 'Messages are being sent as scheduled' : 'No messages will be sent until you resume'}</p>
        </div>
        <Button
          variant="outline"
          icon={s.active ? Pause : Play}
          onClick={() => {
            updateSettings('scheduling', { active: !s.active })
            toast(s.active ? 'Review requests paused' : 'Review requests resumed')
          }}
        >
          {s.active ? 'Pause' : 'Resume'}
        </Button>
      </Card>

      {/* Sending hours */}
      <Card className="flex flex-wrap items-center gap-4 px-5 py-4">
        <div className="min-w-0 flex-1">
          <p className="text-[16px] font-medium">Sending hours</p>
          <p className="text-sm text-muted">
            {s.sendAnytime
              ? 'Messages go out straight away, at any hour'
              : `Messages only go out between ${brand.sendWindow.start} and ${brand.sendWindow.end}; outside that they wait for the next morning`}
          </p>
        </div>
        <Segmented
          value={s.sendAnytime ? 'now' : 'window'}
          onChange={(v) => {
            updateSettings('scheduling', { sendAnytime: v === 'now' })
            toast(v === 'now' ? 'Messages will go out straight away, any time' : `Messages will go out only between ${brand.sendWindow.start} and ${brand.sendWindow.end}`)
          }}
          options={[
            { value: 'window', label: `${brand.sendWindow.start} – ${brand.sendWindow.end}`, icon: Clock },
            { value: 'now', label: 'Anytime (now)', icon: Zap },
          ]}
        />
      </Card>

      {/* Daily limit for new contacts */}
      <DailyLimitCard
        limit={s.dailyNewLimit ?? 0}
        onSave={(n) => {
          updateSettings('scheduling', { dailyNewLimit: n })
          toast(n ? `At most ${n} new contact${n === 1 ? '' : 's'} a day will get a first request` : 'No daily limit: every new contact is sent as scheduled')
        }}
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5 sm:p-7">
          <h2 className="text-[24px] font-semibold tracking-tight sm:text-[28px]">
            <UnderlineHeading>Initial Request Scheduling</UnderlineHeading>
          </h2>
          <p className="mt-3 text-[16px] text-muted">Choose when to send review requests to your contacts after receiving their information.</p>

          <p className="mt-10 text-center text-[30px] font-semibold text-brand-800 sm:text-[36px]">{DELAYS[s.initialDelayIndex]}</p>
          <div className="mt-6">
            <RangeSlider
              label="Initial request delay"
              min={0}
              max={DELAYS.length - 1}
              value={s.initialDelayIndex}
              onChange={(v) => updateSettings('scheduling', { initialDelayIndex: v })}
            />
            <div className="mt-2 flex justify-between text-xs text-muted">
              <span>Right away</span>
              <span>7 days</span>
            </div>
          </div>

          <div className="mt-6 rounded-xl bg-canvas p-5">
            <p className="flex items-center gap-2 text-[16px] font-semibold"><Info className="size-5" /> Important Notes:</p>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-[15px] leading-relaxed text-ink/85 marker:text-ink/60">
              {s.sendAnytime ? (
                <li>Sending hours are set to Anytime, so requests go out as soon as they're due, day or night</li>
              ) : (
                <>
                  <li>Review requests are only sent between {brand.sendWindow.start} - {brand.sendWindow.end} local time</li>
                  <li>If scheduled outside these hours, the request will be sent the next day</li>
                </>
              )}
              <li>
                If you need to schedule review requests at specific times in the future, please contact{' '}
                <a href={`mailto:${brand.supportEmail}`} className="font-semibold text-brand-800 hover:underline">{brand.supportEmail}</a>
              </li>
            </ul>
          </div>
        </Card>

        <Card className="p-5 sm:p-7">
          <h2 className="text-[24px] font-semibold tracking-tight sm:text-[28px]">
            <UnderlineHeading>Follow-Up Messages</UnderlineHeading>
          </h2>
          <p className="mt-3 text-[16px] text-muted">Choose how many follow-up messages to send if a contact doesn't respond to the initial review request.</p>

          <p className="mt-10 text-center text-[30px] font-semibold text-brand-800 sm:text-[36px]">
            {s.followUps === 0 ? 'No follow-ups' : `${s.followUps} follow-up${s.followUps > 1 ? 's' : ''}`}
          </p>
          <div className="mt-6">
            <RangeSlider
              label="Number of follow-ups"
              min={0}
              max={MAX_FOLLOW_UPS}
              value={s.followUps}
              onChange={(v) => updateSettings('scheduling', { followUps: v })}
            />
            <div className="mt-2 flex justify-between text-xs text-muted">
              <span>0</span>
              <span>{MAX_FOLLOW_UPS}</span>
            </div>
          </div>

          <div className="mt-6 border-t border-line pt-5">
            <p className="text-[16px] font-medium">Gap between messages</p>
            <p className="mt-0.5 text-sm text-muted">Time from the first message to the second, and between each follow-up</p>
            <div className="mt-3">
              <GapPicker
                hours={gapHours}
                onSave={(h) => {
                  updateSettings('scheduling', { followUpGapHours: h })
                  toast(`Messages will go ${gapLabel(h)} apart`)
                }}
              />
            </div>
          </div>

          <div className="mt-6 rounded-xl bg-canvas p-5">
            <p className="flex items-center gap-2 text-[16px] font-semibold"><Info className="size-5" /> About Follow-Ups:</p>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-[15px] leading-relaxed text-ink/85 marker:text-ink/60">
              <li>Each follow-up is sent {gapLabel(gapHours)} after the previous message</li>
              <li>A new gap applies to messages scheduled after you change it</li>
              <li>Contacts who click your review link won't receive follow-ups</li>
              <li>You can stop follow-ups for individual contacts from the All Contacts tab</li>
            </ul>
          </div>
        </Card>
      </div>
    </div>
  )
}
