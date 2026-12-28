export const STOP_UTTERANCES: ReadonlySet<string> = new Set([
  '停', '停停', '停停停', '停下', '停下来', '停止', '停吧', '停下吧', '快停', '快停下',
  '别做了', '不做了', '别弄了', '不要做了', '别继续了', '取消', '取消吧', '算了',
  'stop', 'stop it', 'stop now', 'stop that', 'cancel', 'cancel it', 'cancel that',
])

const EDGE = /^[\s\p{P}]+|[\s\p{P}]+$/gu

export function isStopUtterance(text: unknown): boolean {
  if (typeof text !== 'string') return false
  const core = text.replace(EDGE, '').replace(/\s+/g, ' ').toLowerCase()
  return core.length > 0 && core.length <= 12 && STOP_UTTERANCES.has(core)
}

const FILLERS = new Set(['嗯', '啊', '呃', '额', '哦', '噢', '唔', '诶', '欸', '哈', '嘿', '咳', 'um', 'uh', 'hm', 'hmm', 'mm', 'ah', 'oh', 'er', 'erm'])
export function isFillerUtterance(text: unknown): boolean {
  if (typeof text !== 'string') return false
  const core = text.replace(/[\s\p{P}]+/gu, ' ').trim().toLowerCase()
  if (!core) return true
  return core.split(' ').every((w) => FILLERS.has(w) || [...w].every((ch) => FILLERS.has(ch)))
}

export function interruptChars(text: string): number {
  return (text.match(/[\p{L}\p{N}]/gu) || []).length
}
