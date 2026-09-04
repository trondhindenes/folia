import type { ImageAttachment, ImageMediaType } from '@ai-chat-tool/protocol'

const ACCEPTED: ImageMediaType[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
/** Longest edge after downscaling. Keeps pastes of Retina screenshots well under API limits. */
const MAX_EDGE = 2000
const MAX_BYTES = 4 * 1024 * 1024

export const MAX_IMAGES_PER_MESSAGE = 8

export function isImageFile(f: File | Blob): boolean {
  return f.type.startsWith('image/')
}

/** Decode without going through an <img> element, so the page CSP does not apply. */
async function decode(blob: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(blob)
  } catch (err) {
    throw new Error(`Could not decode image (${blob.type || 'unknown type'}): ${(err as Error).message}`)
  }
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve((r.result as string).split(',')[1] ?? '')
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })
}

/**
 * Turn a pasted or dropped image into an attachment. Large or exotic images
 * are re-encoded through a canvas: PNG stays PNG (keeps transparency), the
 * rest becomes JPEG. Animated GIFs that fit the limits are passed through.
 */
export async function prepareImage(file: File | Blob, name: string): Promise<ImageAttachment> {
  const img = await decode(file)
  const type = file.type as ImageMediaType
  const fits = img.width <= MAX_EDGE && img.height <= MAX_EDGE && file.size <= MAX_BYTES
  if (ACCEPTED.includes(type) && fits) {
    img.close()
    return { name, mediaType: type, data: await toBase64(file) }
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(img.width, img.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(img.width * scale))
  canvas.height = Math.max(1, Math.round(img.height * scale))
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
  img.close()
  const outType: ImageMediaType = type === 'image/png' ? 'image/png' : 'image/jpeg'
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, outType, 0.88))
  if (!blob) throw new Error('Could not encode image')
  const base = name.replace(/\.[a-z0-9]+$/i, '')
  return { name: `${base}.${outType === 'image/png' ? 'png' : 'jpg'}`, mediaType: outType, data: await toBase64(blob) }
}

export function dataUrl(a: ImageAttachment): string {
  return `data:${a.mediaType};base64,${a.data}`
}
