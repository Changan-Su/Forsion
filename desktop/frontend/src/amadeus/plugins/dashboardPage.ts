import { parseBody } from '@amadeus-shared/compiler/markers'
import { parseLayout } from '@amadeus-shared/compiler/manifest'
import { extractFrontmatterExtra, parseFrontmatter, stripFrontmatter } from '@amadeus-shared/compiler/split'
import { COMPILER_VERSION, PAGE_SCHEMA, type PageManifest } from '@amadeus-shared/compiler/types'

/** 页字节 → pageStore 状态(与 harness/dashrecipe 同一套真解码器,别再各写各的)。 */
export function pageStateFromText(text: string, title: string): {
  manifest: PageManifest
  blocks: Record<string, { id: string; type: string; content: string }>
} {
  const fm = parseFrontmatter(text)
  const parsed = parseBody(stripFrontmatter(text))
  const ids: string[] = []
  const blocks: Record<string, { id: string; type: string; content: string }> = {}
  for (const b of parsed) {
    if (!b.id) continue
    ids.push(b.id)
    blocks[b.id] = { id: b.id, type: 'markdown', content: b.content }
  }
  const now = new Date().toISOString()
  const manifest: PageManifest = {
    schema: PAGE_SCHEMA,
    id: fm.amadeus_page || 'plugin-dashboard',
    title,
    ...(fm.amadeus_next_id ? { nextId: Number(fm.amadeus_next_id) } : {}),
    createdAt: now,
    updatedAt: now,
    compiler: { version: COMPILER_VERSION },
    root: parseLayout(fm.amadeus_layout),
    blocks: Object.fromEntries(ids.map((id) => [id, { type: 'markdown' }])),
    fmExtra: extractFrontmatterExtra(text),
  }
  return { manifest, blocks }
}
