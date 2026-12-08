import { diffIndices } from 'node-diff3'
import { parseDb } from '@amadeus-shared/db/schema'
import { rewriteDbRefs, type DbRenamePlan } from '@amadeus-shared/db/rewriteDbRefs'

/** Update just the top-level name token, preserving formatting and unknown JSON values verbatim. */
export function renameDbTitle(raw: string, name: string): string {
  const db = parseDb(raw)
  if (!db.ok || db.data.name === name) return raw
  const tokens = /"(?:\\.|[^"\\])*"|[{}\[\]]/g
  const value = /\s*:\s*("(?:\\.|[^"\\])*")/y
  let depth = 0
  let range: [number, number] | undefined
  for (const token of raw.matchAll(tokens)) {
    const text = token[0]
    if (text === '{' || text === '[') depth++
    else if (text === '}' || text === ']') depth--
    else if (depth === 1 && JSON.parse(text) === 'name') {
      value.lastIndex = token.index! + text.length
      const hit = value.exec(raw)
      if (hit) range = [value.lastIndex - hit[1].length, value.lastIndex]
    }
  }
  return range ? raw.slice(0, range[0]) + JSON.stringify(name) + raw.slice(range[1]) : raw
}

/** On a CAS retry, carry concurrent edits across the original line replacements.
 * A newly typed reference may mean a different file after the move. */
export function rewriteCloudDbPage(path: string, plan: DbRenamePlan): (raw: string) => string {
  let original: string[] | undefined
  let rewritten: string[]
  return (raw) => {
    if (!original) {
      const next = rewriteDbRefs(raw, path, plan)
      original = raw.split('\n')
      rewritten = next.split('\n')
      return next
    }
    const lines = [...rewritten]
    for (const edit of diffIndices(original, raw.split('\n')).reverse()) {
      const [start, length] = edit.buffer1
      if (edit.buffer1Content.some((line, i) => line !== rewritten[start + i])) throw new Error('Concurrent database reference edit')
      lines.splice(start, length, ...edit.buffer2Content)
    }
    return lines.join('\n')
  }
}
