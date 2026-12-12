import { UI_DOCUMENT_LIMIT, validateUIDocument, type UIDocument } from './intelligentUi.js'

/**
 * One stream of cumulative document strings. Only scan the suffix. A draft can change at the opening of
 * "blocks" or the end of a complete member. Validate the whole candidate there: later blocks can affect
 * version inference and validation of earlier blocks. Keep the previous valid prefix on a bad candidate.
 * A replacement (including a rewind) starts a fresh scan. parseUIDraft remains the stateless reference.
 */
export function createUIDraftParser({ actions }: { actions?: boolean } = {}): (text: string) => UIDocument | undefined {
  const encoder = new TextEncoder()
  let previous = '', bytes = 0, draft: UIDocument | undefined
  let quoted = false, escaped = false, depth = 0, blocks = false, closed = false
  return text => {
    if (text === previous) return draft
    if (text.length > UI_DOCUMENT_LIMIT) return undefined
    if (text.slice(0, previous.length) !== previous) {
      previous = ''
      draft = undefined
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
    for (let i = ends.length - 1; i >= 0; i--) {
      try {
        draft = validateUIDocument(JSON.parse(text.slice(0, ends[i] + 1) + ']}'), { actions, draft: true })
        break
      } catch { /* Try an earlier new boundary, then fall back to the previous draft. */ }
    }
    return draft
  }
}
