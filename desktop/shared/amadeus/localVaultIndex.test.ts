import { describe, expect, it, vi } from 'vitest'
import * as compilerMarkers from './compiler/markers'
import * as linkIndex from './linkIndex'
import { LocalVaultIndex } from './localVaultIndex'

class MemoryIndex extends LocalVaultIndex<{ listPages: () => Promise<string[]>; getRoot: () => string | null }> {
  reads = 0
  constructor(private readonly files: Map<string, string>) {
    super({ listPages: async () => [...files.keys()].sort(), getRoot: () => 'memory' })
  }

  protected readText(path: string): Promise<string> {
    this.reads++
    const text = this.files.get(path)
    return text === undefined ? Promise.reject(new Error('missing')) : Promise.resolve(text)
  }

  snapshot(): unknown[] {
    return [...this.entries.values()].map((entry) => ({ ...entry, links: [...entry.links], tags: [...entry.tags], fmTags: [...entry.fmTags], aliases: [...entry.aliases], fmLinks: [...entry.fmLinks], blocks: [...entry.blocks] }))
  }
}

describe('LocalVaultIndex raw-text reuse', () => {
  it('reuses unchanged frontmatter pages without reparsing and keeps the full result', async () => {
    const files = new Map<string, string>()
    for (let i = 0; i < 1_000; i++) {
      files.set(`Notes/${String(i).padStart(4, '0')}.md`, `---\ntags:\n  - batch-${i}\naliases: [Alias ${i}]\nicon: 📘\n---\n# Note ${i}\nBody ${i} [[Target]]\n`)
    }
    const index = new MemoryIndex(files)
    const full = new MemoryIndex(files)
    const parseBody = vi.spyOn(compilerMarkers, 'parseBody')
    const noteFmMeta = vi.spyOn(linkIndex, 'noteFmMeta')

    await index.build()
    const parsedOnce = { parseBody: parseBody.mock.calls.length, noteFmMeta: noteFmMeta.mock.calls.length }
    await index.build()
    expect(parseBody).toHaveBeenCalledTimes(parsedOnce.parseBody)
    expect(noteFmMeta).toHaveBeenCalledTimes(parsedOnce.noteFmMeta)
    expect(index.reads).toBe(2_000)

    await full.build()
    expect(index.snapshot()).toEqual(full.snapshot())
  })
})
