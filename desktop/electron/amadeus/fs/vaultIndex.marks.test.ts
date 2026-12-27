import { promises as fs, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as mdMarks from '../../../shared/amadeus/mdMarks'
import { VaultIndex } from './vaultIndex'
import type { VaultManager } from './vaultManager'

let dir = ''
afterEach(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

async function setup(files: Record<string, string>): Promise<VaultIndex> {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-index-marks-'))
  for (const [p, text] of Object.entries(files)) await fs.writeFile(path.join(dir, p), text)
  const vault = {
    listPages: async () => readdirSync(dir).filter((f) => f.endsWith('.md')).sort(),
    absPath: (p: string) => path.join(dir, p),
    getRoot: () => dir,
  } as unknown as VaultManager
  const index = new VaultIndex(vault)
  await index.build()
  return index
}

const FILES: Record<string, string> = {
  'none.md': '---\nmeta: none\n---\n没有标记 ＠2026-09-01',
  'marked.md': '---\nmeta: "frontmatter @2026-09-01"\n---\n- [ ] 交周报 @2026-09-01',
  'full.md': '---\nmeta: full\n---\n全角＠2026-09-01',
  'code.md': '---\nmeta: code\n---\n```md\n- [ ] 示例 @2026-09-01\n```',
}

describe('VaultIndex.marks 缓存', () => {
  it('未变化的第二次全库扫描不再解析,改一篇只解析一篇', async () => {
    const index = await setup(FILES)
    const parseSpy = vi.spyOn(mdMarks, 'parseMdMarks')

    expect(index.marks()).toHaveLength(1)
    parseSpy.mockClear()
    expect(index.marks()).toHaveLength(1)
    expect(parseSpy).toHaveBeenCalledTimes(0)

    await fs.writeFile(path.join(dir, 'marked.md'), '---\nmeta: changed\n---\n- [ ] 交周报 @2026-09-02')
    await index.update('marked.md')
    expect(index.marks().map((m) => m.due)).toEqual(['2026-09-02'])
    expect(parseSpy).toHaveBeenCalledTimes(1)
  })

  it('索引重建替换全部条目后仍返回正确标记', async () => {
    const index = await setup(FILES)
    const before = index.marks()

    await index.build()

    expect(index.marks()).toEqual(before)
  })
})
