// src/pages/Logic.tsx
// Logic (sidebar, agency only): how the Content Map, ranking audit, competition and keyword research decide
// things, with every value editable for all businesses or only this one (see components/logic/LogicEditor.tsx).
// Values are read by the edge functions through _shared/logic.ts.

import { useState } from 'react'
import { Link } from 'react-router'
import { BarChart3, ClipboardCheck, Loader2, Map as MapIcon, Pencil, Radar, Search, X } from 'lucide-react'
import { Button, Card } from '../components/ui/primitives'
import { GroupEditor, ScopeBar, show, type Scope } from '../components/logic/LogicEditor'
import { GROUPS, useLogic, type GroupId } from '../lib/logic'
import { useStore } from '../store/AppStore'

const META: Record<string, { icon: typeof MapIcon; to: string; link: string }> = {
  contentMap: { icon: MapIcon, to: '/business/content-map', link: 'Open Content Map' },
  audit: { icon: Radar, to: '/audit', link: 'Open Audit' },
  competition: { icon: BarChart3, to: '/competition', link: 'Open Competition' },
  onboarding: { icon: ClipboardCheck, to: '/setup', link: 'Open onboarding' },
  keywords: { icon: Search, to: '/setup', link: 'Open onboarding' },
}

export default function Logic() {
  const { activeBusinessId, businesses } = useStore()
  const { logic, error, reload } = useLogic(activeBusinessId)
  const [scope, setScope] = useState<Scope>('all')
  const [open, setOpen] = useState<GroupId | null>(null)
  const bizName = businesses.find((b) => b.id === activeBusinessId)?.name ?? ''

  if (!logic)
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="size-6 animate-spin text-brand-700" />
      </div>
    )

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[26px] font-medium tracking-tight text-ink">Logic</h1>
        <p className="mt-1 max-w-3xl text-[15px] text-ink/75">How Local Octo decides things behind the Content Map, the ranking audit, Competition and keyword research. Use <b>Edit</b> on a card to change it.</p>
      </div>
      {error && <p className="rounded-lg bg-amber-50 p-3 text-sm font-medium text-amber-900 ring-1 ring-amber-200">{error}</p>}
      <ScopeBar scope={scope} onScope={setScope} businessName={bizName} />

      {GROUPS.filter((g) => g.page === 'logic').map((g) => {
        const m = META[g.id]
        const Icon = m.icon
        const vals = logic.merged[g.id] as Record<string, unknown>
        const own = (logic.business[g.id] ?? {}) as Record<string, unknown>
        const glob = (logic.global[g.id] ?? {}) as Record<string, unknown>
        const isOpen = open === g.id
        return (
          <Card key={g.id} className="overflow-hidden p-0">
            <div className="flex flex-wrap items-center gap-3 border-b border-line bg-canvas/60 px-5 py-4 sm:px-6">
              <span className="flex size-10 items-center justify-center rounded-lg bg-brand-700 text-white">
                <Icon className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-lg font-semibold text-ink">{g.title}</p>
                <p className="text-sm text-ink/70">{g.about}</p>
              </div>
              <Link to={m.to} className="text-sm font-semibold text-brand-800 hover:underline">
                {m.link} →
              </Link>
              <Button size="sm" variant={isOpen ? 'ghost' : 'outline'} icon={isOpen ? X : Pencil} onClick={() => setOpen(isOpen ? null : g.id)}>
                {isOpen ? 'Close' : 'Edit'}
              </Button>
            </div>
            {isOpen ? (
              <div className="bg-brand-50/30 px-5 py-5 sm:px-6">
                <GroupEditor group={g} state={logic} scope={scope} businessId={activeBusinessId!} onSaved={reload} onClose={() => setOpen(null)} />
              </div>
            ) : (
              <dl className="grid gap-x-8 gap-y-3 px-5 py-5 sm:grid-cols-2 sm:px-6 xl:grid-cols-3">
                {g.fields.map((f) => (
                  <div key={f.key} className={f.type === 'text' ? 'sm:col-span-2 xl:col-span-3' : ''}>
                    <dt className="text-sm text-ink/65">{f.label}</dt>
                    <dd className="mt-0.5 flex flex-wrap items-center gap-2 text-[15px] font-semibold text-ink">
                      <span className={f.type === 'text' ? 'whitespace-pre-line font-normal' : ''}>{show(f, vals[f.key])}</span>
                      {f.key in own ? (
                        <span className="rounded-md bg-brand-50 px-1.5 py-0.5 text-xs font-semibold text-brand-800">This business</span>
                      ) : f.key in glob ? (
                        <span className="rounded-md bg-sky-50 px-1.5 py-0.5 text-xs font-semibold text-sky-800">Changed for all</span>
                      ) : null}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </Card>
        )
      })}
    </div>
  )
}
