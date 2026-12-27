// src/components/master/DemoVideo.tsx
// Master dashboard: plays a step's demo video.
import { videoSource } from '../../lib/ops'

export function DemoVideo({ video, title }: { video: string; title: string }) {
  const v = videoSource(video)
  if (!v) return <p className="rounded-lg bg-amber-50 px-4 py-3 text-[15px] text-amber-900">This video link can't be played. Use a YouTube, Vimeo, Loom or Google Drive link, an .mp4 link, or the embed code.</p>
  return (
    <div className="aspect-video w-full overflow-hidden rounded-lg bg-black">
      {v.type === 'file' ? (
        <video src={v.src} controls className="size-full" />
      ) : (
        <iframe src={v.src} title={title} className="size-full border-0" allow="fullscreen; picture-in-picture; encrypted-media" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" referrerPolicy="strict-origin-when-cross-origin" allowFullScreen />
      )}
    </div>
  )
}
