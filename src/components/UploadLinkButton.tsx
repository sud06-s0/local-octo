// src/components/UploadLinkButton.tsx
// Dashboard → "Image Upload Link": shows the business's photo upload link (give-review.com/upload/<name>) and its
// password, with copy buttons. Disabled until both are set (Automation → Upload Images → link password).
import { useEffect, useState } from 'react'
import { Copy, ExternalLink, ImageUp, Lock } from 'lucide-react'
import { useStore } from '../store/AppStore'
import { useToast } from './ui/Toast'
import { Modal } from './ui/Modal'
import { Button } from './ui/primitives'
import { db, isLive } from '../lib/supabase'
import { LINK_ORIGIN } from '../lib/links'
import { useReviewSlug } from './ReviewSlugField'
import { copyText } from '../lib/utils'

export function UploadLinkButton() {
  const { activeBusinessId, publicKey } = useStore()
  const toast = useToast()
  const [slug] = useReviewSlug()
  const [password, setPassword] = useState('')
  const [open, setOpen] = useState(false)

  useEffect(() => {
    setPassword('')
    if (!isLive || !activeBusinessId) return
    let off = false
    db()
      .from('businesses')
      .select('upload_password')
      .eq('id', activeBusinessId)
      .maybeSingle()
      .then(({ data }) => !off && setPassword(String(data?.upload_password ?? '')))
    return () => {
      off = true
    }
  }, [activeBusinessId, open])

  const name = slug || publicKey
  const link = name ? `${LINK_ORIGIN}/upload/${name}` : ''
  const ready = !!link && !!password
  const copy = async (text: string, what: string) => ((await copyText(text)) ? toast(`${what} copied`, 'success') : toast('Could not copy', 'error'))

  return (
    <>
      <Button
        variant="outline"
        icon={ImageUp}
        className="w-full"
        disabled={!ready}
        title={ready ? undefined : 'Set the upload link password first (Automation → Upload Images)'}
        onClick={() => setOpen(true)}
      >
        Image Upload Link
      </Button>
      {open && (
        <Modal open onClose={() => setOpen(false)} title="Image upload link">
          <div className="space-y-5">
            <p className="text-[15px] text-ink/75">Share these with the person who takes the photos. They open the link, enter the password and upload photos or videos.</p>
            <section>
              <p className="text-sm font-semibold text-ink">Link</p>
              <div className="mt-1.5 flex items-center gap-2">
                <span className="min-w-0 flex-1 break-all rounded-lg border border-line bg-canvas px-3 py-2.5 text-[15px] font-medium text-ink">{link}</span>
                <Button variant="outline" icon={Copy} onClick={() => copy(link, 'Link')}>
                  Copy
                </Button>
              </div>
              <a href={link} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-brand-800 hover:underline">
                Open the page <ExternalLink className="size-3.5" />
              </a>
            </section>
            <section>
              <p className="text-sm font-semibold text-ink">Password</p>
              <div className="mt-1.5 flex items-center gap-2">
                <span className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2.5 font-mono text-[16px] font-semibold text-ink">
                  <Lock className="size-4 shrink-0 text-ink/50" /> {password}
                </span>
                <Button variant="outline" icon={Copy} onClick={() => copy(password, 'Password')}>
                  Copy
                </Button>
              </div>
            </section>
            <Button icon={Copy} className="w-full" onClick={() => copy(`Photo upload link: ${link}\nPassword: ${password}`, 'Link and password')}>
              Copy link and password
            </Button>
          </div>
        </Modal>
      )}
    </>
  )
}
