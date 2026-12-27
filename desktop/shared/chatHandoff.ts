/** A chat draft started in a Mini window and opened in the main window (`ctx.tangu.startChat` from a Mini). */
export interface ChatHandoffFile { name: string; mime: string; bytes: Uint8Array }
export interface ChatHandoff { prompt: string; agent?: string; modelId?: string; thinkingLevel?: string; cwd?: string; files: ChatHandoffFile[] }

export const CHAT_IMAGE_MAX_COUNT = 8
export const CHAT_IMAGE_MAX_BYTES = 20 * 1024 * 1024
export const CHAT_IMAGE_MIMES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

/** Images for a new chat, as plugins pass them. null = malformed or over the limits (nothing is silently left out). */
export function normalizeChatImages(raw: unknown): ChatHandoffFile[] | null {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > CHAT_IMAGE_MAX_COUNT) return null
  const out: ChatHandoffFile[] = []
  for (const v of raw) {
    const r = v && typeof v === 'object' ? v as Record<string, unknown> : {}
    if (!(r.bytes instanceof Uint8Array) || !r.bytes.byteLength || r.bytes.byteLength > CHAT_IMAGE_MAX_BYTES) return null
    const mime = r.mime === undefined ? 'image/png' : r.mime
    if (typeof mime !== 'string' || !CHAT_IMAGE_MIMES.includes(mime)) return null
    const name = typeof r.name === 'string' ? r.name.replace(/[\\/\u0000-\u001f]/g, ' ').trim().slice(0, 120) : ''
    out.push({ name: name || `image.${mime.slice(6).replace('jpeg', 'jpg')}`, mime, bytes: r.bytes })
  }
  return out
}

export function normalizeChatHandoff(raw: unknown): ChatHandoff | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const files = normalizeChatImages(r.files)
  const prompt = typeof r.prompt === 'string' ? r.prompt : ''
  if (!files || prompt.length > 20_000 || (!prompt.trim() && !files.length)) return null
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v && v.length <= 4096 ? v : undefined)
  const agent = str(r.agent), modelId = str(r.modelId), thinkingLevel = str(r.thinkingLevel), cwd = str(r.cwd)
  return { prompt, files, ...(agent ? { agent } : {}), ...(modelId ? { modelId } : {}), ...(thinkingLevel ? { thinkingLevel } : {}), ...(cwd ? { cwd } : {}) }
}
