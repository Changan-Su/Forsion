import { z } from 'zod'
import { combinedSchema } from '@amadeus-shared/db/schema'

const schema = z.object({
  version: z.literal(1), layout: combinedSchema.strict(), summary: z.boolean(), source: z.string(),
}).strict()
export type LocalLayout = z.infer<typeof schema>
export function readLayout(key: string) {
  try {
    const raw = key ? localStorage.getItem('forsion.db.layout.' + key) : null
    return { raw, data: raw === null ? null : schema.parse(JSON.parse(raw)) }
  } catch { return null }
}
export function writeLayout(key: string, expected: string | null, data: LocalLayout | null) {
  if (!key || readLayout(key)?.raw !== expected) return false
  try {
    const id = 'forsion.db.layout.' + key
    if (data) localStorage.setItem(id, JSON.stringify(schema.parse(data)))
    else localStorage.removeItem(id)
    return true
  } catch { return false }
}

// Optional settings absent in a stored snapshot must not inherit newly shared write targets.
export function localOverrides(stored: LocalLayout | null): Partial<LocalLayout['layout']> {
  return stored ? { right: undefined, unfinished: undefined, mappings: undefined, ...stored.layout } : {}
}
