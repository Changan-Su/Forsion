import { rebaseRewrittenLines } from '@amadeus-shared/propagateNoteRenames'
import { parseDb } from '@amadeus-shared/db/schema'
import { rewriteDbRefs, type DbRenamePlan } from '@amadeus-shared/db/rewriteDbRefs'

/** Patch only the table name and columns[].refDb in valid database JSON. Reserializing a whole
 * table can strip future schema fields and round integers in unrelated values. */
export function renameDbMetadata(raw: string, moved: (path: string) => string, title?: string): string {
  const parsed = parseDb(raw)
  if (!parsed.ok) return raw
  const changesRef = (ref: string) => moved(ref.replace(/\\/g, '/')) !== ref.replace(/\\/g, '/')
  if ((title === undefined || parsed.data.name === title) && !parsed.data.columns.some(c => c.refDb && changesRef(c.refDb))) return raw

  const tokens = /"(?:\\.|[^"\\])*"|[{}\[\]]/g
  const stack: Array<'table' | 'columns' | 'column' | 'other'> = []
  let key: string | undefined
  let copied = 0
  let out = ''
  for (const token of raw.matchAll(tokens)) {
    const text = token[0]
    const parent = stack[stack.length - 1]
    if (text === '{') stack.push(!parent ? 'table' : parent === 'columns' ? 'column' : 'other')
    else if (text === '[') stack.push(parent === 'table' && key === 'columns' ? 'columns' : 'other')
    else if (text === '}' || text === ']') stack.pop()
    else {
      const end = token.index! + text.length
      let next = end
      while (next < raw.length && ' \r\n\t'.includes(raw[next])) next++
      if (raw[next] === ':') {
        key = JSON.parse(text) as string
        continue
      }
      const value: string = JSON.parse(text)
      const replacement = parent === 'table' && key === 'name' ? title
        : parent === 'column' && key === 'refDb' && changesRef(value) ? moved(value.replace(/\\/g, '/')) : undefined
      if (replacement !== undefined && replacement !== value) {
        out += raw.slice(copied, token.index) + JSON.stringify(replacement)
        copied = end
      }
    }
    key = undefined
  }
  return copied ? out + raw.slice(copied) : raw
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
    return rebaseRewrittenLines(original, rewritten, raw)
  }
}
