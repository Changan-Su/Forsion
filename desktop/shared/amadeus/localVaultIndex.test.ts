import { afterEach, describe, expect, it, vi } from 'vitest'
import * as compilerMarkers from './compiler/markers'
import * as linkIndex from './linkIndex'
import * as writeConflict from './writeConflict'
import { LocalVaultIndex } from './localVaultIndex'

afterEach(() => { vi.restoreAllMocks() })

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
    return [...this.entries.values()]
  }
}

describe('LocalVaultIndex raw-text reuse', () => {
  it('compares the actual source even when a short fingerprint cannot distinguish two notes', async () => {
    vi.spyOn(writeConflict, 'textFingerprint').mockReturnValue('same')
    const files = new Map([['Note.md', '---\nicon: A\n---\nBody']])
    const index = new MemoryIndex(files)
    await index.build()
    files.set('Note.md', '---\nicon: B\n---\nBody')
    await index.build()
    expect(index.pageIcons()).toEqual({ 'Note.md': 'B' })
  })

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
    expect(parseBody).toHaveBeenCalledTimes(1_000)
    expect(noteFmMeta).toHaveBeenCalledTimes(1_000)
    expect(index.reads).toBe(1_000)
    parseBody.mockClear()
    noteFmMeta.mockClear()
    await index.build()
    expect(parseBody).not.toHaveBeenCalled()
    expect(noteFmMeta).not.toHaveBeenCalled()
    expect(index.reads).toBe(2_000)

    await full.build()
    expect(parseBody).toHaveBeenCalledTimes(1_000)
    expect(noteFmMeta).toHaveBeenCalledTimes(1_000)
    expect(index.snapshot()).toEqual(full.snapshot())
    files.set('Notes/0001.md', files.get('Notes/0001.md')!.replace('📘', '📙'))
    await index.build()
    expect(parseBody).toHaveBeenCalledTimes(1_001)
    expect(noteFmMeta).toHaveBeenCalledTimes(1_001)
    expect(index.reads).toBe(3_000)
    expect(index.pageIcons()['Notes/0001.md']).toBe('📙')
  })
})
