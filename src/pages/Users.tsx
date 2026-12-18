// src/pages/Users.tsx
// Settings → Users (agency only): client logins across all of the agency's businesses. Add or edit a login, pick which
// businesses it can open, and set each screen to Edit, View or Hide. Saved by the client-login edge function.
// Delete business: removes a business and everything in it (and client logins that only had it); typed name to confirm.

import { useEffect, useState } from 'react'
import { Check, Copy, Eye, EyeOff, Loader2, Pencil, Plus, RefreshCw, Search, Trash2, UserRound } from 'lucide-react'
import { Button, Card } from '../components/ui/primitives'
import { Modal } from '../components/ui/Modal'
import { useToast } from '../components/ui/Toast'
import { useStore } from '../store/AppStore'
import { invokeFn } from '../lib/supabase'
import { cn } from '../lib/utils'
import { CLIENT_DEFAULTS, MENU_PERMS, withDefaults, type Access, type ScreenId } from '../lib/screens'

interface UserRow {
  id: string
  email: string
  full_name: string
  businessIds: string[]
  allBusinesses?: boolean
  permissions: Record<string, string> | null
  password: string | null
  /** Google Authenticator set up */
  twoStep?: boolean
}
interface Draft {
  id?: string
  email: string
  firstName: string
  lastName: string
  password: string
  businessIds: string[]
  allBusinesses?: boolean
  permissions: Record<ScreenId, Access>
}

const newPassword = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  return [...crypto.getRandomValues(new Uint8Array(12))].map((b) => chars[b % chars.length]).join('')
}
const ACCESS_STYLE: Record<Access, string> = { edit: 'bg-emerald-50 text-emerald-800', view: 'bg-sky-50 text-sky-800', hide: 'bg-canvas text-muted' }

/** Settings → Users (logins), or view 'business': Settings → Business (delete a business). */
export default function Users({ view = 'users' }: { view?: 'users' | 'business' } = {}) {
  const { businesses, activeBusinessId, refreshBusinesses } = useStore()
  const toast = useToast()
  const [users, setUsers] = useState<UserRow[] | null>(null)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [shown, setShown] = useState<Record<string, boolean>>({})
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null)
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null)
  const [typed, setTyped] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)

  const deleteBusiness = async () => {
    if (!deleting) return
    setDeleteBusy(true)
    try {
      const r = await invokeFn<{ removedLogins: number }>('client-login', { action: 'delete-business', businessId: deleting.id, name: typed })
      toast(`${deleting.name} deleted${r.removedLogins ? ` with ${r.removedLogins} client login${r.removedLogins === 1 ? '' : 's'}` : ''}`)
      setDeleting(null)
      setTyped('')
      await refreshBusinesses()
      void load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not delete', 'error')
    } finally {
      setDeleteBusy(false)
    }
  }

  const load = () =>
    invokeFn<{ users: UserRow[] }>('client-login', { action: 'users' })
      .then((r) => setUsers(r.users))
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load users'))
  useEffect(() => {
    void load()
  }, [])

  const bizName = (id: string) => businesses.find((b) => b.id === id)?.name ?? 'Business'
  // Search: users by name, email or business; businesses by name
  const [q, setQ] = useState('')
  const term = q.trim().toLowerCase()
  const shownUsers = (users ?? []).filter((u) => !term || [u.full_name, u.email, ...u.businessIds.map(bizName)].some((x) => String(x ?? '').toLowerCase().includes(term)))
  const shownBusinesses = businesses.filter((b) => !term || b.name.toLowerCase().includes(term))
  const searchBox = (placeholder: string) => (
    <div className="relative w-full max-w-sm">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-10 w-full rounded-lg border border-line bg-white pl-9 pr-3 text-[15px] outline-none focus:border-brand-500 focus:ring-3 focus:ring-brand-100"
      />
    </div>
  )

  const openNew = () =>
    setDraft({ email: '', firstName: '', lastName: '', password: newPassword(), businessIds: activeBusinessId ? [activeBusinessId] : [], allBusinesses: false, permissions: { ...CLIENT_DEFAULTS } })
  const openEdit = (u: UserRow) => {
    const [firstName, ...rest] = (u.full_name || '').split(' ')
    setDraft({ id: u.id, email: u.email, firstName: firstName ?? '', lastName: rest.join(' '), password: '', businessIds: u.businessIds, allBusinesses: !!u.allBusinesses, permissions: withDefaults(u.permissions) })
  }

  const save = async () => {
    if (!draft) return
    if (!draft.id && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim())) return toast('Enter a valid email', 'error')
    if (!draft.allBusinesses && !draft.businessIds.length) return toast('Pick at least one business', 'error')
    setSaving(true)
    try {
      const r = await invokeFn<{ id: string; password?: string }>('client-login', {
        action: 'save-user',
        userId: draft.id,
        email: draft.email.trim(),
        firstName: draft.firstName,
        lastName: draft.lastName,
        password: draft.password,
        businessIds: draft.allBusinesses ? businesses.map((b) => b.id) : draft.businessIds,
        allBusinesses: !!draft.allBusinesses,
        permissions: draft.permissions,
      })
      if (r.password) setCreated({ email: draft.email.trim(), password: r.password })
      else toast(draft.id ? 'User saved' : 'Access given to the existing login')
      setDraft(null)
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save', 'error')
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!draft?.id || !window.confirm(`Remove ${draft.email}'s access to all your businesses?`)) return
    setSaving(true)
    try {
      await invokeFn('client-login', { action: 'remove-user', userId: draft.id })
      setDraft(null)
      toast('User removed')
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not remove', 'error')
    } finally {
      setSaving(false)
    }
  }

  // Lost phone: the login sets up Google Authenticator again at its next password sign-in
  const resetMfa = async () => {
    if (!draft?.id || !window.confirm(`Reset ${draft.email}'s Google Authenticator? They'll scan a new QR code at their next password sign-in.`)) return
    setSaving(true)
    try {
      const r = await invokeFn<{ removed: number }>('client-login', { action: 'reset-mfa', userId: draft.id })
      toast(r.removed ? 'Authenticator reset' : 'No authenticator was set up for this login')
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not reset', 'error')
    } finally {
      setSaving(false)
    }
  }

  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast('Copied'), () => toast('Could not copy', 'error'))

  return (
    <div className="space-y-6">
      {view === 'users' && (
      <>
      <div>
        <p className="text-muted">Logins for your clients and team: which businesses they can open and which screens they can see or change.</p>
      </div>

      <Card className="p-0">
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
          <p className="text-lg font-semibold text-ink">Users</p>
          <div className="ml-auto">{searchBox('Search users by name, email or business')}</div>
          <Button icon={Plus} onClick={openNew}>
            Add New User
          </Button>
        </div>
        {error ? (
          <p className="p-5 text-sm text-red-700">{error}</p>
        ) : !users ? (
          <div className="flex h-40 items-center justify-center">
            <Loader2 className="size-6 animate-spin text-brand-700" />
          </div>
        ) : !users.length ? (
          <p className="p-8 text-center text-muted">No user logins yet. Click Add New User to give a client or team member access.</p>
        ) : !shownUsers.length ? (
          <p className="p-8 text-center text-muted">No users match “{q.trim()}”.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-canvas text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-5 py-3 font-medium">User</th>
                  <th className="px-5 py-3 font-medium">Businesses</th>
                  <th className="px-5 py-3 font-medium">Screens</th>
                  <th className="px-5 py-3 font-medium">Password</th>
                  <th className="px-5 py-3 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shownUsers.map((u) => {
                  const p = withDefaults(u.permissions)
                  const open = MENU_PERMS.filter((m) => p[m.ids[0]] !== 'hide').map((m) => ({ id: m.ids[0], label: m.label }))
                  return (
                    <tr key={u.id} className="align-top">
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-3">
                          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-800">
                            <UserRound className="size-5" />
                          </span>
                          <div className="min-w-0">
                            <p className="font-medium text-ink">{u.full_name || u.email.split('@')[0]}</p>
                            <p className="truncate text-muted">{u.email}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3 text-ink">{u.allBusinesses ? <span className="font-medium text-brand-800">All businesses (now and future)</span> : u.businessIds.map(bizName).join(', ')}</td>
                      <td className="px-5 py-3">
                        <div className="flex max-w-md flex-wrap gap-1">
                          {open.map((s) => (
                            <span key={s.id} className={cn('rounded px-1.5 py-0.5 text-xs', ACCESS_STYLE[p[s.id]])}>
                              {s.label}
                              {p[s.id] === 'view' ? ' (view)' : ''}
                            </span>
                          ))}
                          {!open.length && <span className="text-muted">No screens</span>}
                        </div>
                      </td>
                      <td className="px-5 py-3">
                        {u.password ? (
                          <div className="flex items-center gap-1">
                            <code className="rounded bg-canvas px-1.5 py-0.5 text-xs">{shown[u.id] ? u.password : '••••••••'}</code>
                            <button onClick={() => setShown({ ...shown, [u.id]: !shown[u.id] })} className="rounded p-1 text-muted hover:text-ink" aria-label="Show password">
                              {shown[u.id] ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                            </button>
                            <button onClick={() => copy(u.password!)} className="rounded p-1 text-muted hover:text-ink" aria-label="Copy password">
                              <Copy className="size-4" />
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-muted">Set by the user</span>
                        )}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <button onClick={() => openEdit(u)} className="rounded-md p-2 text-muted ring-1 ring-line hover:text-ink" aria-label="Edit user">
                          <Pencil className="size-4" />
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      </>
      )}

      {view === 'business' && (
      <Card className="p-0">
        <div className="border-b border-line px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-lg font-semibold text-ink">Delete a business</p>
            {searchBox('Search businesses')}
          </div>
          <p className="mt-0.5 text-sm text-muted">
            Removes the business and everything in it: reviews, contacts, messages, posts, videos, photos, audits, reports and its Google connection. Client logins that only had this business are deleted too. This
            can’t be undone — to bring it back, add it again and connect Google.
          </p>
        </div>
        <ul className="divide-y divide-line">
          {!shownBusinesses.length && <li className="px-5 py-6 text-center text-muted">No businesses match “{q.trim()}”.</li>}
          {shownBusinesses.map((b) => (
            <li key={b.id} className="flex items-center justify-between gap-3 px-5 py-3">
              <span className="font-medium text-ink">{b.name}</span>
              <button
                type="button"
                onClick={() => {
                  setTyped('')
                  setDeleting({ id: b.id, name: b.name })
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 text-sm font-medium text-red-700 hover:bg-red-50"
              >
                <Trash2 className="size-4" /> Delete
              </button>
            </li>
          ))}
        </ul>
      </Card>
      )}

      {/* Add / edit */}
      <Modal
        open={!!draft}
        onClose={() => setDraft(null)}
        title={draft?.id ? 'Edit user' : 'Add new user'}
        size="xl"
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            {draft?.id ? (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" className="border-red-300 text-red-700 hover:bg-red-50" onClick={remove} disabled={saving}>
                  Remove User
                </Button>
                <Button variant="outline" onClick={resetMfa} disabled={saving} title="Lost phone: they set up Google Authenticator again at the next password sign-in">
                  Reset authenticator{users?.find((u) => u.id === draft.id)?.twoStep ? '' : ' (not set up)'}
                </Button>
              </div>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setDraft(null)}>
                Cancel
              </Button>
              <Button icon={saving ? Loader2 : Check} onClick={save} disabled={saving}>
                Save
              </Button>
            </div>
          </div>
        }
      >
        {draft && (
          <div className="grid gap-5 lg:grid-cols-2">
            <div className="space-y-5">
              <div className="space-y-3 rounded-xl p-4 ring-1 ring-line">
                <p className="font-semibold text-ink">Personal information</p>
                <label className="block text-sm">
                  <span className="mb-1 block text-ink">Email</span>
                  <input
                    value={draft.email}
                    disabled={!!draft.id}
                    onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                    placeholder="name@business.com"
                    className="h-10 w-full rounded-lg border border-line bg-white px-3 disabled:bg-canvas disabled:text-muted"
                  />
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block text-sm">
                    <span className="mb-1 block text-ink">First name</span>
                    <input value={draft.firstName} onChange={(e) => setDraft({ ...draft, firstName: e.target.value })} className="h-10 w-full rounded-lg border border-line bg-white px-3" />
                  </label>
                  <label className="block text-sm">
                    <span className="mb-1 block text-ink">Last name</span>
                    <input value={draft.lastName} onChange={(e) => setDraft({ ...draft, lastName: e.target.value })} className="h-10 w-full rounded-lg border border-line bg-white px-3" />
                  </label>
                </div>
                {!draft.id && (
                  <label className="block text-sm">
                    <span className="mb-1 block text-ink">Password</span>
                    <div className="flex gap-2">
                      <input
                        value={draft.password}
                        onChange={(e) => setDraft({ ...draft, password: e.target.value })}
                        className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-white px-3 font-mono"
                      />
                      <Button variant="outline" icon={RefreshCw} onClick={() => setDraft({ ...draft, password: newPassword() })} aria-label="New password" />
                    </div>
                    <span className="mt-1 block text-xs text-muted">At least 8 characters. Not used if the email already has a login.</span>
                  </label>
                )}
              </div>

              <div className="space-y-3 rounded-xl p-4 ring-1 ring-line">
                <div>
                  <p className="font-semibold text-ink">Which businesses can this user open?</p>
                  <p className="text-sm text-muted">They only see the businesses ticked here.</p>
                </div>
                <ul className={cn('max-h-60 space-y-1 overflow-auto', draft.allBusinesses && 'pointer-events-none opacity-50')} aria-disabled={draft.allBusinesses}>
                  {businesses.map((b) => {
                    const on = !!draft.allBusinesses || draft.businessIds.includes(b.id)
                    return (
                      <li key={b.id}>
                        <label className={cn('flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 ring-1', on ? 'bg-brand-50 ring-brand-200' : 'ring-line hover:bg-canvas')}>
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() => setDraft({ ...draft, businessIds: on ? draft.businessIds.filter((x) => x !== b.id) : [...draft.businessIds, b.id] })}
                            className="size-4 accent-[#9b30d9]"
                          />
                          <span className="truncate text-sm text-ink">{b.name}</span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
                {/* Every business now and every business added later, with the permissions set on the right */}
                <label className={cn('flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2.5 ring-1', draft.allBusinesses ? 'bg-brand-50 ring-brand-300' : 'ring-line hover:bg-canvas')}>
                  <input type="checkbox" checked={!!draft.allBusinesses} onChange={() => setDraft({ ...draft, allBusinesses: !draft.allBusinesses })} className="mt-0.5 size-4 accent-[#9b30d9]" />
                  <span>
                    <span className="block text-sm font-semibold text-ink">All businesses</span>
                    <span className="block text-xs text-muted">Every business now and every business added later, with the permissions set here.</span>
                  </span>
                </label>
              </div>
            </div>

            <div className="rounded-xl p-4 ring-1 ring-line">
              <p className="font-semibold text-ink">Permissions</p>
              <p className="mb-3 text-sm text-muted">Choose which screens this user can edit, only view, or not see.</p>
              <div className="overflow-hidden rounded-lg ring-1 ring-line">
                <div className="flex justify-between bg-canvas px-4 py-2 text-sm text-muted">
                  <span>Screens</span>
                  <span>Permissions</span>
                </div>
                {MENU_PERMS.map((m) => {
                  const v = draft.permissions[m.ids[0]]
                  return (
                    <div key={m.label} className={cn('flex items-center justify-between gap-3 border-t border-line px-4 py-2', v !== 'hide' && 'bg-emerald-50/50')}>
                      <span>
                        <span className="block text-sm font-medium text-ink">{m.label}</span>
                        {m.note && <span className="block text-xs text-muted">{m.note}</span>}
                      </span>
                      <select
                        value={v}
                        onChange={(e) => {
                          const next = { ...draft.permissions }
                          for (const id of m.ids) next[id] = e.target.value as Access
                          setDraft({ ...draft, permissions: next })
                        }}
                        className="h-9 w-28 shrink-0 rounded-lg border border-line bg-white px-2 text-sm"
                        aria-label={`${m.label} permission`}
                      >
                        <option value="edit">Edit</option>
                        <option value="view">View</option>
                        <option value="hide">Hide</option>
                      </select>
                    </div>
                  )
                })}
              </div>
              <p className="mt-3 text-xs text-muted">Users, Rules and Logic in Settings are always agency only.</p>
            </div>
          </div>
        )}
      </Modal>

      {/* New login details */}
      <Modal
        open={!!created}
        onClose={() => setCreated(null)}
        title="Login created"
        footer={
          <Button onClick={() => setCreated(null)}>Done</Button>
        }
      >
        {created && (
          <div className="space-y-3">
            <p className="text-sm text-muted">Share these details with the user. They can sign in at {window.location.origin}.</p>
            <div className="rounded-lg bg-canvas p-3 font-mono text-sm ring-1 ring-line">
              <p>Email: {created.email}</p>
              <p>Password: {created.password}</p>
            </div>
            <Button variant="outline" icon={Copy} onClick={() => copy(`Login: ${window.location.origin}\nEmail: ${created.email}\nPassword: ${created.password}`)}>
              Copy login details
            </Button>
          </div>
        )}
      </Modal>

      <Modal
        open={!!deleting}
        onClose={() => !deleteBusy && setDeleting(null)}
        title={`Delete ${deleting?.name ?? ''}?`}
        footer={
          <>
            <Button variant="outline" onClick={() => setDeleting(null)} disabled={deleteBusy}>
              Cancel
            </Button>
            <button
              type="button"
              onClick={deleteBusiness}
              disabled={deleteBusy || typed.trim().toLowerCase() !== (deleting?.name ?? '').trim().toLowerCase()}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-red-600 px-4 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
            >
              {deleteBusy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Delete business
            </button>
          </>
        }
      >
        <p className="text-sm text-ink/80">
          Everything for this business is deleted for good, including client logins that only had this business. To use it again later, add it as a new business and connect Google.
        </p>
        <p className="mt-4 text-sm font-medium text-ink">
          Type <span className="font-semibold">{deleting?.name}</span> to confirm
        </p>
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          className="mt-2 h-10 w-full rounded-lg border border-line px-3 text-sm outline-none focus:border-red-500"
          aria-label="Business name"
          autoFocus
        />
      </Modal>
    </div>
  )
}
