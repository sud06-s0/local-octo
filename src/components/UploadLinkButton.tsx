// src/components/UploadLinkButton.tsx
// Dashboard → "Image Upload Link": shows the business's photo upload link (give-review.com/upload/<name>) and its
// password, with copy buttons. Disabled until both are set (Automation → Upload Images → link password).
import { useEffect, useState } from 'react'
import { Copy, ExternalLink, ImageUp } from 'lucide-react'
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
            {/* One block, copied in one go (e.g. into WhatsApp) */}
            <section>
              <div className="whitespace-pre-line break-all rounded-lg border border-line bg-canvas px-4 py-3 text-[15px] leading-relaxed text-ink">
                <span className="font-semibold">Photo upload link:</span> {link}
                {'\n'}
                <span className="font-semibold">Password:</span> <span className="font-mono font-semibold">{password}</span>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <a href={link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-brand-800 hover:underline">
                  Open the page <ExternalLink className="size-3.5" />
                </a>
                <Button icon={Copy} onClick={() => copy(`Photo upload link: ${link}\nPassword: ${password}`, 'Link and password')}>
                  Copy
                </Button>
              </div>
            </section>
          </div>
        </Modal>
      )}
    </>
  )
}
