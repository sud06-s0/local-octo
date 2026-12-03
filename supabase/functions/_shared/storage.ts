// supabase/functions/_shared/storage.ts
// File storage: Cloudflare R2 when its secrets are set, otherwise the Supabase 'business-assets' bucket.
// Paths saved in the database start with "r2:" for files in R2; anything else is a Supabase Storage path.
// Secrets: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_URL (e.g. https://media.localocto.com)
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { AwsClient } from 'npm:aws4fetch@1.0.20'

const BUCKET = 'business-assets'
export const R2_PREFIX = 'r2:'
const env = (k: string) => Deno.env.get(k)?.trim() ?? ''

export function r2Enabled() {
  return !!(env('R2_ACCOUNT_ID') && env('R2_ACCESS_KEY_ID') && env('R2_SECRET_ACCESS_KEY') && env('R2_BUCKET') && env('R2_PUBLIC_URL'))
}

let client: AwsClient | null = null
function r2() {
  client ??= new AwsClient({ accessKeyId: env('R2_ACCESS_KEY_ID'), secretAccessKey: env('R2_SECRET_ACCESS_KEY'), service: 's3', region: 'auto' })
  return client
}
const encodeKey = (key: string) => key.split('/').map(encodeURIComponent).join('/')
const objectUrl = (key: string) => `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com/${env('R2_BUCKET')}/${encodeKey(key)}`
export const publicUrl = (key: string) => `${env('R2_PUBLIC_URL').replace(/\/+$/, '')}/${encodeKey(key)}`
export const isR2 = (path: string | null | undefined) => !!path?.startsWith(R2_PREFIX)
const keyOf = (path: string) => (isR2(path) ? path.slice(R2_PREFIX.length) : path)

/** Saves a file and returns the path to store in the database and its public link. */
export async function putFile(admin: SupabaseClient, key: string, bytes: Uint8Array, contentType: string, opts: { upsert?: boolean } = {}) {
  if (r2Enabled()) {
    const res = await r2().fetch(objectUrl(key), {
      method: 'PUT',
      body: bytes,
      headers: { 'Content-Type': contentType, 'Cache-Control': opts.upsert ? 'public, max-age=300' : 'public, max-age=31536000, immutable' },
    })
    if (!res.ok) throw new Error(`R2 upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`)
    return { path: R2_PREFIX + key, url: publicUrl(key) + (opts.upsert ? `?v=${Date.now()}` : '') }
  }
  const up = await admin.storage.from(BUCKET).upload(key, bytes, { contentType, upsert: !!opts.upsert })
  if (up.error) throw new Error(up.error.message)
  return { path: key, url: admin.storage.from(BUCKET).getPublicUrl(key).data.publicUrl }
}

/** Reads a stored file (either store). */
export async function getFile(admin: SupabaseClient, path: string): Promise<Uint8Array> {
  if (isR2(path)) {
    const res = await r2().fetch(objectUrl(keyOf(path)))
    if (!res.ok) throw new Error(`R2 download failed (${res.status})`)
    return new Uint8Array(await res.arrayBuffer())
  }
  const { data, error } = await admin.storage.from(BUCKET).download(path)
  if (error || !data) throw new Error(error?.message ?? 'Download failed')
  return new Uint8Array(await data.arrayBuffer())
}

/** Deletes stored files from whichever store holds them. Never throws. */
export async function removeFiles(admin: SupabaseClient, paths: (string | null | undefined)[]) {
  const list = paths.filter((p): p is string => !!p)
  const old = list.filter((p) => !isR2(p))
  if (old.length) await admin.storage.from(BUCKET).remove(old).catch(() => {})
  await Promise.all(
    list.filter(isR2).map((p) =>
      r2()
        .fetch(objectUrl(keyOf(p)), { method: 'DELETE' })
        .catch(() => {}),
    ),
  )
}

/** A link the browser can PUT the file to directly (valid 10 minutes). */
export async function signUpload(key: string) {
  const url = new URL(objectUrl(key))
  url.searchParams.set('X-Amz-Expires', '600')
  const signed = await r2().sign(new Request(url, { method: 'PUT' }), { aws: { signQuery: true } })
  return signed.url
}
