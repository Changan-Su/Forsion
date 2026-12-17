import { fileToAttachment, type FeedbackAttachmentInput } from '../views/inbox/feedbackThreadLib'

const formats: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  log: 'text/plain', txt: 'text/plain', json: 'application/json',
}
export const feedbackAccept = Object.keys(formats).map(ext => '.' + ext).join(',')

export function feedbackMime(file: File): string | undefined {
  if (!file.name || file.name.length > 255) return
  const ext = /\.([a-z]+)$/i.exec(file.name)?.[1]?.toLowerCase()
  const mime = ext && Object.hasOwn(formats, ext) ? formats[ext] : undefined
  if (mime && (!file.type || file.type === mime || file.type === 'application/octet-stream' ||
    (ext === 'json' && file.type === 'text/plain') || (ext === 'log' && file.type === 'text/x-log'))) return mime
  if (!ext && ['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return file.type
}

export async function readFeedbackFile(file: File): Promise<FeedbackAttachmentInput> {
  const mime = feedbackMime(file)
  if (!mime) throw new Error('Unsupported file')
  const value = await fileToAttachment(file)
  if (!value.data_base64) throw new Error('Empty file')
  return { ...value, mime_type: mime }
}
