import { useState } from 'react'
import { attachmentUrl, type StoredImage } from '@ai-chat-tool/protocol'
import { cx } from '../lib/format'

/** Thumbnails for a message's images; click toggles full size. */
export function MessageImages({ chatId, images, align = 'end' }: { chatId: string; images: StoredImage[]; align?: 'start' | 'end' }) {
  const [open, setOpen] = useState<string | null>(null)
  if (images.length === 0) return null
  return (
    <div className={cx('mb-2 flex flex-wrap gap-2', align === 'end' ? 'justify-end' : 'justify-start')}>
      {images.map((img) => {
        const full = open === img.file
        return (
          <img
            key={img.file}
            src={attachmentUrl(chatId, img.file)}
            alt={img.name}
            title={img.name}
            onClick={() => setOpen(full ? null : img.file)}
            className={cx('cursor-zoom-in rounded-lg border border-line bg-panel object-contain', full ? 'max-h-[70vh] max-w-full cursor-zoom-out' : 'max-h-56 max-w-[320px]')}
          />
        )
      })}
    </div>
  )
}
