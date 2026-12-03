// src/lib/storage.ts
// Uploads and deletes business files. Files go to Cloudflare R2 through a short-lived signed link from the
// `storage` function; if R2 isn't set up yet (or the function isn't deployed) they go to Supabase Storage as before.
// Saved paths starting with "r2:" are R2 files, anything else is a Supabase Storage path.

import { db, invokeFn } from './supabase'

const BUCKET = 'business-assets'
export const isR2Path = (p: string | null | undefined) => !!p?.startsWith('r2:')

/**
 * Saves a file under the business's folder. `rel` is the path inside it, e.g. "photos/abc.jpg".
 * Returns the path to keep in the database and the public link.
 */
export async function uploadFile(businessId: string, rel: string, file: Blob, contentType: string): Promise<{ path: string; url: string }> {
  let signed: { mode: 'r2' | 'supabase'; uploadUrl?: string; path?: string; url?: string } | null = null
  try {
    signed = await invokeFn('storage', { action: 'sign', businessId, path: rel, contentType })
  } catch (e) {
    // Function not deployed yet (or unreachable): keep using Supabase Storage
    console.warn('storage sign failed, using Supabase Storage', e)
  }
  if (signed?.mode === 'r2' && signed.uploadUrl && signed.path && signed.url) {
    const res = await fetch(signed.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': contentType } })
    if (!res.ok) throw new Error(`Upload failed (${res.status})`)
    return { path: signed.path, url: signed.url }
  }
  const path = `${businessId}/${rel}`
  const { error } = await db().storage.from(BUCKET).upload(path, file, { contentType })
  if (error) throw new Error(error.message)
  return { path, url: db().storage.from(BUCKET).getPublicUrl(path).data.publicUrl }
}

/** Deletes files from whichever store holds them. Never throws. */
export async function removeFiles(businessId: string, paths: (string | null | undefined)[]) {
  const list = paths.filter((p): p is string => !!p)
  const old = list.filter((p) => !isR2Path(p))
  const r2 = list.filter(isR2Path)
  await Promise.all([
    old.length ? db().storage.from(BUCKET).remove(old).catch(() => null) : null,
    r2.length ? invokeFn('storage', { action: 'delete', businessId, paths: r2 }).catch(() => null) : null,
  ])
}
