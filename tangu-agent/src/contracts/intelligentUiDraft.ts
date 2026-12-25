import { UI_DOCUMENT_LIMIT, UI_READ_MODES, uiTitle, validateUIDocument, type UIDocument } from './intelligentUi.js'

/**
 * One stream of cumulative document strings. Only scan the suffix. A draft can change at the opening of
 * "blocks" or the end of a complete member. Validate the whole candidate there: later blocks can affect
 * version inference and validation of earlier blocks. Keep the previous valid prefix on a bad candidate.
 * A replacement (including a rewind) starts a fresh scan. readUIDraft remains the stateless reference.
 */
export function createUIDraftParser({ actions = true }: { actions?: boolean } = {}): (text: string) => UIDocument | undefined {
  const encoder = new TextEncoder()
  let previous = '', bytes = 0, draft: UIDocument | undefined
  let bestMode = UI_READ_MODES.length - 1
  let quoted = false, escaped = false, depth = 0, blocks = false, closed = false
  return text => {
    if (text === previous) return draft
    if (text.length > UI_DOCUMENT_LIMIT) return undefined
    if (text.slice(0, previous.length) !== previous) {
      previous = ''
      draft = undefined
      bestMode = UI_READ_MODES.length - 1
      bytes = depth = 0
      quoted = escaped = blocks = closed = false
    }
    const start = previous.length
    // A high surrogate at the previous cut counted as a 3-byte replacement. Recount it with the new suffix.
    const split = start > 0 && /[\uD800-\uDBFF]/.test(previous[start - 1])
    const size = bytes + encoder.encode(text.slice(split ? start - 1 : start)).length - (split ? 3 : 0)
    if (size > UI_DOCUMENT_LIMIT) return undefined
    previous = text
    bytes = size
    if (closed) return draft
    const ends: number[] = []
    for (let i = start; i < text.length; i++) {
      const c = text[i]
      if (quoted) {
        if (escaped) escaped = false
        else if (c === '\\') escaped = true
        else if (c === '"') quoted = false
      } else if (c === '"') quoted = true
      else if (c === '{' || c === '[') {
        if (c === '[' && depth === 1 && /"blocks"\s*:\s*$/.test(text.slice(0, i))) {
          blocks = true
          ends.push(i)
        }
        depth++
      } else if (c === '}' || c === ']') {
        depth--
        if (blocks && depth === 2 && c === '}') ends.push(i)
        if (blocks && depth === 1) { closed = true; break }
      }
    }
    // Like readUIDraft, prefer any newer valid prefix over even a longer legacy prefix.
    for (let mode = 0; mode <= bestMode; mode++) {
      for (let i = ends.length - 1; i >= 0; i--) {
        try {
          draft = validateUIDocument(JSON.parse(text.slice(0, ends[i] + 1) + ']}'), { actions, ...UI_READ_MODES[mode], draft: true })
          bestMode = mode
          return draft
        } catch { /* Try an earlier new boundary, then fall back to the previous draft. */ }
      }
    }
    return draft
  }
}

/** The finished root "title" of a document that has not reached its blocks, or undefined. */
export function readUIDraftTitle(text: string): string | undefined {
  let depth = 0, last = '', key = ''
  // A whole string is one token. A lone quote starts a string that has not ended yet.
  for (const [token] of text.matchAll(/"[^"\\]*(?:\\[\s\S][^"\\]*)*"|["{}[\]:,]/g)) {
    if (token === '"') return undefined
    if (token === '{' || token === '[') {
      if (depth === 1 && key === '"blocks"') return undefined
      depth++
    } else if (token === '}' || token === ']') depth--
    else if (depth !== 1) continue
    else if (token === ':') key = last
    else if (token === ',') key = last = ''
    else if (key === '"title"') {
      try { return uiTitle(JSON.parse(token)) } catch { return undefined }
    } else last = token
  }
  return undefined
}

/** One stream of cumulative document strings. Once read, the title stays through longer text and through a
 *  shorter replay of the same text. Different text starts over. */
export function createUITitleReader(): (text: string) => string | undefined {
  let title: string | undefined, seen = ''
  return text => {
    if (title !== undefined && (text.startsWith(seen) || seen.startsWith(text))) return title
    title = readUIDraftTitle(text)
    seen = text
    return title
  }
}
