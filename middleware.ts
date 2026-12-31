// middleware.ts
// Vercel runs this before the static files, only for "/": give-review.com (and www) shows its website
// (public/give-review.html). Review links (give-review.com/<name>, /r, /upload …) and review.localocto.com never get here
// or go on unchanged.
import { next, rewrite } from '@vercel/functions'

export const config = { matcher: '/' }

const SITE = ['give-review.com', 'www.give-review.com']

export default function middleware(request: Request) {
  const host = (request.headers.get('host') ?? '').toLowerCase().split(':')[0]
  return SITE.includes(host) ? rewrite(new URL('/give-review.html', request.url)) : next()
}
