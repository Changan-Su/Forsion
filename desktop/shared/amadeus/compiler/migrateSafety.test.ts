// 旧格式(v1 侧车 / v2 目录)迁移的数据安全:读不全 ≠ 空。迁移会重写 note.md 并删旧文件,
// 只要有一块没读到、清单读不了、或旧文件只是 v3 之后的残留,就绝不能拿「空 / 旧」内容盖掉现有正文。
// 另钉只读加载(persist:false,page:read 走这条):悬停预览 / 模板 / 远程只读通道一个字节都不写。
import { describe, expect, it } from 'vitest'
import { loadPage, type CompilerIO } from './page'
import type { LoadedPage } from './types'

const NOW = '2026-12-11T00:00:00.000Z'

/** 内存盘:files 是「笔记所在文件夹」下的相对路径;broken 里的路径存在但读时抛 EIO。 */
function memFs(initial: Record<string, string>, broken: string[] = []) {
  const files = new Map(Object.entries(initial))
  const writes: string[] = []
  const deletes: string[] = []
  const io: CompilerIO = {
    readFile: async (p) => {
      if (broken.includes(p)) throw new Error(`EIO: ${p}`)
      const v = files.get(p)
      if (v == null) throw new Error(`ENOENT: ${p}`)
      return v
    },
    writeFile: async (p, d) => {
      writes.push(p)
      files.set(p, d)
    },
    deleteFile: async (p) => {
      deletes.push(p)
      files.delete(p)
    },
    exists: async (p) => files.has(p) || broken.includes(p) || [...files.keys()].some((k) => k.startsWith(`${p}/`)),
    listDir: async (rel = '') => {
      const pre = rel ? `${rel}/` : ''
      const names = new Set<string>()
      for (const k of [...files.keys(), ...broken]) if (k.startsWith(pre)) names.add(k.slice(pre.length).split('/')[0])
      return [...names]
    },
    removeDir: async (rel) => {
      for (const k of [...files.keys()]) if (k.startsWith(`${rel}/`)) {
        deletes.push(k)
        files.delete(k)
      }
    },
  }
  return { io, files, writes, deletes }
}

const text = (p: LoadedPage): string => Object.values(p.blocks).map((b) => b.content).join('\n')

/** 已是 v3 的 note.md(带 amadeus_schema: amadeus.page/3)。 */
const v3Note = (body: string): string =>
  ['---', 'amadeus_page: pg_v3', 'amadeus_schema: amadeus.page/3', '---', '', '<!-- a 1 -->', body, ''].join('\n')

const foreignNote = '# 标题\n\n现有正文,还没迁过。\n'

describe('v1 侧车迁移:读不全不回写', () => {
  it('块侧车缺失 → note.md 原样、旧文件不删、返回 note.md 的正文', async () => {
    const fs = memFs({
      'note.md': foreignNote,
      '.note.amadeus.json': JSON.stringify({ id: 'pg_1', blocks: { b_aa: { type: 'markdown' } } }),
      // .note.b_aa.md 不在了
    })
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(fs.files.get('note.md')).toBe(foreignNote)
    expect(fs.writes).toEqual([])
    expect(fs.deletes).toEqual([])
    expect(text(page)).toContain('现有正文,还没迁过。')
  })

  it('块侧车读失败(EIO)→ 同样不回写', async () => {
    const fs = memFs(
      {
        'note.md': foreignNote,
        '.note.amadeus.json': JSON.stringify({ id: 'pg_1', blocks: { b_aa: { type: 'markdown' } } }),
      },
      ['.note.b_aa.md'],
    )
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(fs.files.get('note.md')).toBe(foreignNote)
    expect(fs.writes).toEqual([])
    expect(fs.deletes).toEqual([])
    expect(text(page)).toContain('现有正文')
  })

  it('清单是空对象(blocks 缺)→ 不能把 note.md 写成空页、更不能删清单', async () => {
    const fs = memFs({ 'note.md': foreignNote, '.note.amadeus.json': '{}' })
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(fs.files.get('note.md')).toBe(foreignNote)
    expect(fs.files.has('.note.amadeus.json')).toBe(true)
    expect(text(page)).toContain('现有正文')
  })

  it('清单零字节(断电)→ 不抛、不写,照 note.md 打开', async () => {
    const fs = memFs({ 'note.md': foreignNote, '.note.amadeus.json': '' })
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(fs.writes).toEqual([])
    expect(fs.deletes).toEqual([])
    expect(text(page)).toContain('现有正文')
  })

  it('note.md 已是 v3、旧侧车只是残留 → v3 赢,旧内容不得盖回来', async () => {
    const current = v3Note('迁移后又改过的新正文')
    const fs = memFs({
      'note.md': current,
      '.note.amadeus.json': JSON.stringify({ id: 'pg_1', blocks: { b_aa: { type: 'markdown' } } }),
      '.note.b_aa.md': '很久以前的旧正文',
    })
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(fs.files.get('note.md')).toBe(current)
    expect(fs.writes).toEqual([])
    expect(text(page)).toContain('迁移后又改过的新正文')
    expect(text(page)).not.toContain('很久以前的旧正文')
  })

  it('读全了照旧迁移:写 v3、删旧侧车(回归护栏)', async () => {
    const fs = memFs({
      '.note.amadeus.json': JSON.stringify({ id: 'pg_1', blocks: { b_aa: { type: 'markdown' } } }),
      '.note.b_aa.md': '侧车里的正文',
    })
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(text(page)).toBe('侧车里的正文')
    expect(fs.files.get('note.md')).toContain('侧车里的正文')
    expect(fs.files.has('.note.amadeus.json')).toBe(false)
    expect(fs.files.has('.note.b_aa.md')).toBe(false)
  })

  it('没有 note.md 且某块读失败(EIO)→ 抛错、什么都不写(不知道 ≠ 空)', async () => {
    const fs = memFs(
      { '.note.amadeus.json': JSON.stringify({ id: 'pg_1', blocks: { b_aa: {}, b_bb: {} } }), '.note.b_aa.md': 'A' },
      ['.note.b_bb.md'],
    )
    await expect(loadPage(fs.io, 'note.md', NOW)).rejects.toThrow()
    expect(fs.writes).toEqual([])
    expect(fs.deletes).toEqual([])
  })
})

describe('v2 目录迁移:读不全不回写', () => {
  it('块文件缺失 → note.md 原样、目录不删', async () => {
    const fs = memFs({
      'note.md': foreignNote,
      'note.amadeus/index.json': JSON.stringify({ ownerId: 'pg_2', blocks: { b_aa: { type: 'markdown' } } }),
    })
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(fs.files.get('note.md')).toBe(foreignNote)
    expect(fs.writes).toEqual([])
    expect(fs.files.has('note.amadeus/index.json')).toBe(true)
    expect(text(page)).toContain('现有正文')
  })

  it('index.json 列了 0 块而 note.md 有正文 → 不写空页、不删目录', async () => {
    const fs = memFs({ 'note.md': foreignNote, 'note.amadeus/index.json': JSON.stringify({ ownerId: 'pg_2', blocks: {} }) })
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(fs.files.get('note.md')).toBe(foreignNote)
    expect(fs.files.has('note.amadeus/index.json')).toBe(true)
    expect(text(page)).toContain('现有正文')
  })

  it('读全了照旧迁移并删目录(回归护栏)', async () => {
    const fs = memFs({
      'note.amadeus/index.json': JSON.stringify({ ownerId: 'pg_2', blocks: { b_aa: { type: 'markdown' } } }),
      'note.amadeus/b_aa.block.md': '目录里的正文',
    })
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(text(page)).toBe('目录里的正文')
    expect(fs.files.get('note.md')).toContain('目录里的正文')
    expect(fs.files.has('note.amadeus/index.json')).toBe(false)
  })
})

describe('只读加载(persist:false,page:read):零写入', () => {
  it('完整的 v1 也只在内存里迁,不写不删', async () => {
    const fs = memFs({
      'note.md': foreignNote,
      '.note.amadeus.json': JSON.stringify({ id: 'pg_1', blocks: { b_aa: { type: 'markdown' } } }),
      '.note.b_aa.md': '侧车里的正文',
    })
    const page = await loadPage(fs.io, 'note.md', NOW, { createIfMissing: false, persist: false })
    expect(text(page)).toBe('侧车里的正文')
    expect(fs.writes).toEqual([])
    expect(fs.deletes).toEqual([])
  })

  it('完整的 v2 也不写不删', async () => {
    const fs = memFs({
      'note.amadeus/index.json': JSON.stringify({ ownerId: 'pg_2', blocks: { b_aa: {} } }),
      'note.amadeus/b_aa.block.md': '目录里的正文',
      'note.md': foreignNote,
    })
    await loadPage(fs.io, 'note.md', NOW, { createIfMissing: false, persist: false })
    expect(fs.writes).toEqual([])
    expect(fs.deletes).toEqual([])
  })

  it('需要补号的 v3 只在内存里补,不落盘', async () => {
    const raw = ['---', 'amadeus_page: pg_r', 'amadeus_schema: amadeus.page/3', '---', '', '<!-- a 1 -->', 'A', '', '<!-- a 1 -->', 'B', ''].join('\n')
    const fs = memFs({ 'note.md': raw })
    const page = await loadPage(fs.io, 'note.md', NOW, { createIfMissing: false, persist: false })
    expect(Object.keys(page.blocks)).toHaveLength(2)
    expect(fs.writes).toEqual([])
  })
})

describe('Codex 评审返修', () => {
  it('P1 清单条目为 null + 清单外还有侧车 → 不写不删(清单外的 B 是唯一副本)', async () => {
    const fs = memFs({
      'note.md': foreignNote,
      '.note.amadeus.json': JSON.stringify({ blocks: { b_aa: null } }),
      '.note.b_aa.md': 'A',
      '.note.b_bb.md': 'B 的唯一副本',
    })
    await loadPage(fs.io, 'note.md', NOW)
    expect(fs.writes).toEqual([])
    expect(fs.deletes).toEqual([])
  })

  it('P1 清单读全了、但清单外还有块侧车 → 不迁、不删清单外文件', async () => {
    const fs = memFs({
      'note.md': foreignNote,
      '.note.amadeus.json': JSON.stringify({ blocks: { b_aa: {} } }),
      '.note.b_aa.md': 'A',
      '.note.b_bb.md': 'B 的唯一副本',
    })
    await loadPage(fs.io, 'note.md', NOW)
    expect(fs.writes).toEqual([])
    expect(fs.files.get('.note.b_bb.md')).toBe('B 的唯一副本')
  })

  it('P1 v2 index.json 为 {}、note.md 空白、目录里有非空块 → 不写空页、不删目录', async () => {
    const fs = memFs({ 'note.md': '\n', 'note.amadeus/index.json': '{}', 'note.amadeus/b_aa.block.md': '目录里唯一的正文' })
    await loadPage(fs.io, 'note.md', NOW)
    expect(fs.writes).toEqual([])
    expect(fs.files.get('note.amadeus/b_aa.block.md')).toBe('目录里唯一的正文')
  })

  it('P1 没有 note.md、A 在 B 缺 → 只在内存里给,不落盘(B 回来后还能完整迁移)', async () => {
    const files = { '.note.amadeus.json': JSON.stringify({ blocks: { b_aa: {}, b_bb: {} } }), '.note.b_aa.md': 'A' }
    const fs = memFs(files)
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(text(page)).toContain('A')
    expect(fs.writes).toEqual([])
    expect(fs.deletes).toEqual([])
    fs.files.set('.note.b_bb.md', 'B')
    const again = await loadPage(fs.io, 'note.md', NOW)
    expect(text(again)).toBe('A\nB')
    expect(fs.files.get('note.md')).toContain('B')
  })

  it('P1 note.md 头字段是 v3 但正文只是旧投影链接 → 照旧迁移', async () => {
    const projection = ['---', 'amadeus_page: pg_2', 'amadeus_schema: amadeus.page/3', '---', '', '![[note.amadeus/b_aa.block.md]]', ''].join('\n')
    const fs = memFs({
      'note.md': projection,
      'note.amadeus/index.json': JSON.stringify({ ownerId: 'pg_2', blocks: { b_aa: {} } }),
      'note.amadeus/b_aa.block.md': '目录里的正文',
    })
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(text(page)).toBe('目录里的正文')
    expect(fs.files.get('note.md')).toContain('<!-- a 1 -->')
  })

  it('P1 声明 page/3 且有块标记、缺 amadeus_page → 仍算 v3,旧侧车不得盖回来', async () => {
    const current = ['---', 'amadeus_schema: amadeus.page/3', '---', '', '<!-- a 1 -->', '新正文', ''].join('\n')
    const fs = memFs({
      'note.md': current,
      '.note.amadeus.json': JSON.stringify({ blocks: { b_aa: {} } }),
      '.note.b_aa.md': '旧正文',
    })
    await loadPage(fs.io, 'note.md', NOW)
    expect(fs.files.get('note.md')).toBe(current)
  })

  it('P2 完整的空 v2 笔记(投影只有自动生成的嵌入链接)→ 正常迁成空白块', async () => {
    const fs = memFs({
      'note.md': '![[note.amadeus/b_aa.block.md]]\n',
      'note.amadeus/index.json': JSON.stringify({ ownerId: 'pg_2', blocks: { b_aa: {} } }),
      'note.amadeus/b_aa.block.md': '',
    })
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(text(page)).toBe('')
    expect(fs.files.get('note.md')).toContain('amadeus.page/3')
    expect(fs.files.has('note.amadeus/index.json')).toBe(false)
  })

  it('v1 清单 root 不像样({})→ 不抛 TypeError,块照样迁', async () => {
    const fs = memFs({ '.note.amadeus.json': JSON.stringify({ root: {}, blocks: { b_aa: {} } }), '.note.b_aa.md': 'A' })
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(text(page)).toBe('A')
  })
})
