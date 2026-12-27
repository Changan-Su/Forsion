import { promises as fs, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as mdMarks from '../../../shared/amadeus/mdMarks'
import { VaultIndex } from './vaultIndex'
import type { VaultManager } from './vaultManager'

let dir = ''
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  if (dir) await fs.rm(dir, { recursive: true, force: true })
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
  'none.md': '---\nmeta: none\n---\n没有标记',
  'marked.md': '---\nmeta: "frontmatter @2026-09-01"\n---\n- [ ] 交周报 @2026-09-01',
  'full.md': '---\nmeta: full\n---\n全角＠2026-09-01',
  'code.md': '---\nmeta: code\n---\n```md\n- [ ] 示例 @2026-09-01\n```',
}

describe('VaultIndex.marks 缓存', () => {
  it('未变化的第二次全库扫描不再解析,改一篇只解析一篇', async () => {
    const index = await setup(FILES)
    const parseSpy = vi.spyOn(mdMarks, 'parseMdMarks')

    const first = index.marks()
    expect(first).toHaveLength(1)
    expect(parseSpy).toHaveBeenCalledTimes(4)
    parseSpy.mockClear()
    expect(index.marks()).toStrictEqual(first)
    expect(parseSpy).toHaveBeenCalledTimes(0)

    await fs.writeFile(path.join(dir, 'marked.md'), '---\nmeta: changed\n---\n- [ ] 交周报 @2026-09-02')
    await index.update('marked.md')
    expect(index.marks().map((m) => m.due)).toEqual(['2026-09-02'])
    expect(parseSpy).toHaveBeenCalledTimes(1)
  })

  it('重建后只重新解析原文变了的笔记，反映改期和删除', async () => {
    const index = await setup({ ...FILES, 'removed.md': '会议 @2026-09-03' })
    expect(index.marks().map((m) => m.path)).toStrictEqual(['marked.md', 'removed.md'])

    const updated = '- [ ] 交周报 @2026-09-02'
    await fs.writeFile(path.join(dir, 'marked.md'), updated)
    await fs.unlink(path.join(dir, 'removed.md'))
    const expected = mdMarks.parseMdMarks(updated, 'marked.md', 'marked')
    const parseSpy = vi.spyOn(mdMarks, 'parseMdMarks')
    await index.build()

    expect(index.marks()).toStrictEqual(expected)
    expect(parseSpy).toHaveBeenCalledTimes(1)
  })

  it('切换时区后重新判断日期，空结果也随时区失效', async () => {
    const index = await setup({ 'note.md': '会议 @2011-12-30' })
    vi.stubEnv('TZ', 'UTC')
    const first = index.marks()
    expect(first.map((m) => m.due)).toStrictEqual(['2011-12-30'])

    // The local calendar in Pacific/Apia skipped 2011-12-30.
    vi.stubEnv('TZ', 'Pacific/Apia')
    expect(index.marks()).toStrictEqual([])
    vi.stubEnv('TZ', 'UTC')
    expect(index.marks()).toStrictEqual(first)
  })

  it('修改返回的标记和标签不影响下一次扫描', async () => {
    const text = '- [ ] 交周报 #work @2026-09-01\n会议 @2026-09-02'
    const index = await setup({ 'note.md': text })
    const expected = mdMarks.parseMdMarks(text, 'note.md', 'note')
    for (let i = 0; i < 2; i++) {
      const marks = index.marks()
      expect(marks).toStrictEqual(expected)
      marks[0].tags!.push('extra')
      marks[1].due = '2026-09-03'
    }
    expect(index.marks()).toStrictEqual(expected)
  })
})
