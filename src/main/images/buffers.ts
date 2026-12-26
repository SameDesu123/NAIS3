import { stripDataUrl } from '../../shared/data-url'
import sharp from '../sharp'

/** Decodes plain base64 or a data URL */
export function decodeBase64(value: string): Buffer {
  return Buffer.from(stripDataUrl(value), 'base64')
}

/** The small square thumbnail stored with characters, vibes, and references */
export function cardThumbnail(image: Buffer): Promise<Buffer> {
  return sharp(image).resize(192, 192, { fit: 'cover' }).webp({ quality: 82 }).toBuffer()
}
