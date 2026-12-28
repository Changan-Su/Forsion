import { parseDb } from './schema'

/** Patch only the table name, columns[].refDb and combined source references in valid database JSON. Reserializing a whole
 * table can strip future schema fields and round integers in unrelated values. */
export function renameDbMetadata(raw: string, moved: (path: string) => string, title?: string): string {
  const parsed = parseDb(raw)
  if (!parsed.ok) return raw
  const changesRef = (ref: string) => moved(ref.replace(/\\/g, '/')) !== ref.replace(/\\/g, '/')
  const sourceMoves = (id: string) => id.startsWith('db:') && changesRef(id.slice(3))
  const changesSources = parsed.data.views?.some(view => view.combined?.sources.some(sourceMoves) || view.combined?.mappings?.some(m => sourceMoves(m.source)))
  if (!changesSources && (title === undefined || parsed.data.name === title) && !parsed.data.columns.some(c => c.refDb && changesRef(c.refDb))) return raw

  const tokens = /"(?:\\.|[^"\\])*"|[{}\[\]]/g
  const stack: Array<'table' | 'columns' | 'column' | 'views' | 'view' | 'combined' | 'sources' | 'mappings' | 'mapping' | 'other'> = []
  let key: string | undefined
  let copied = 0
  let out = ''
  for (const token of raw.matchAll(tokens)) {
    const text = token[0]
    const parent = stack[stack.length - 1]
    if (text === '{') stack.push(!parent ? 'table' : parent === 'columns' ? 'column'
      : parent === 'mappings' ? 'mapping' : parent === 'views' ? 'view' : parent === 'view' && key === 'combined' ? 'combined' : 'other')
    else if (text === '[') stack.push(parent === 'table' && (key === 'columns' || key === 'views') ? key
      : parent === 'combined' && (key === 'sources' || key === 'mappings') ? key : 'other')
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
        : (parent === 'sources' || parent === 'mapping' && key === 'source') && sourceMoves(value) ? 'db:' + moved(value.slice(3).replace(/\\/g, '/'))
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
