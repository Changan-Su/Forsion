// 旧格式(v1 侧车 / v2 目录)迁移的数据安全:读不全 ≠ 空。迁移会重写 note.md 并删旧文件,
// 只要有一块没读到、清单读不了、或旧文件只是 v3 之后的残留,就绝不能拿「空 / 旧」内容盖掉现有正文。
// 另钉只读加载(persist:false,page:read 走这条):悬停预览 / 模板 / 远程只读通道一个字节都不写。
import fc from 'fast-check'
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

  it('P1 note.md 声明 page/3(哪怕正文只是旧投影链接 / 没有块标记)→ 不被旧文件覆盖,旧文件原样留着', async () => {
    const projection = ['---', 'amadeus_page: pg_2', 'amadeus_schema: amadeus.page/3', '---', '', '外部编辑器写的新正文,没有块标记', ''].join('\n')
    const fs = memFs({
      'note.md': projection,
      'note.amadeus/index.json': JSON.stringify({ ownerId: 'pg_2', blocks: { b_aa: {} } }),
      'note.amadeus/b_aa.block.md': '目录里的旧正文',
    })
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(text(page)).toContain('外部编辑器写的新正文')
    // 无标记正文会被 v3 补号自愈重写(内容不变),但旧正文绝不能进来
    expect(fs.files.get('note.md')).toContain('外部编辑器写的新正文')
    expect(fs.files.get('note.md')).not.toContain('目录里的旧正文')
    expect(fs.files.get('note.amadeus/b_aa.block.md')).toBe('目录里的旧正文')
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

describe('Codex 复评返修', () => {
  it('P1 清单 file 带 `..` 指回 note.md → 迁移后不得把 note.md 当侧车删掉', async () => {
    const fs = memFs({
      'note.md': '只在 note.md 里的正文\n',
      '.note.amadeus.json': JSON.stringify({ blocks: { b_aa: { file: '.note.b_tmp/../note.md' } } }),
    })
    // 内存盘不解析 `..`:让它按真盘的样子把这条路径映射回 note.md
    const orig = fs.io.readFile
    fs.io.readFile = async (p) => orig(p === '.note.b_tmp/../note.md' ? 'note.md' : p)
    const origEx = fs.io.exists
    fs.io.exists = async (p) => origEx(p === '.note.b_tmp/../note.md' ? 'note.md' : p)
    await loadPage(fs.io, 'note.md', NOW)
    expect(fs.files.has('note.md')).toBe(true)
    expect(fs.files.get('note.md')).toContain('只在 note.md 里的正文')
    expect(fs.deletes.filter((d) => d !== '.note.amadeus.json')).toEqual([])
  })

  it('P1 本页旧块全空,但 note.md 里有用户的 HTML 注释 / 别的页的嵌入 → 算正文,不写空页', async () => {
    for (const body of ['<!-- 唯一的维护备注 -->\n', '![[other.amadeus/b_x.block.md]]\n']) {
      const fs = memFs({
        'note.md': body,
        'note.amadeus/index.json': JSON.stringify({ blocks: { b_aa: {} } }),
        'note.amadeus/b_aa.block.md': '',
      })
      await loadPage(fs.io, 'note.md', NOW)
      expect(fs.files.get('note.md')).toBe(body)
      expect(fs.writes).toEqual([])
    }
  })

  it('P1 v2 迁移写盘期间同步才落下的块 → 不随目录一起删', async () => {
    const fs = memFs({
      'note.md': '![[note.amadeus/b_aa.block.md]]\n',
      'note.amadeus/index.json': JSON.stringify({ blocks: { b_aa: {} } }),
      'note.amadeus/b_aa.block.md': 'A',
    })
    const origWrite = fs.io.writeFile
    fs.io.writeFile = async (p, d) => {
      await origWrite(p, d)
      fs.files.set('note.amadeus/b_bb.block.md', '迟到的 B')
    }
    await loadPage(fs.io, 'note.md', NOW)
    expect(fs.files.get('note.amadeus/b_bb.block.md')).toBe('迟到的 B')
  })

  it('P2 v2 目录里多一个 .DS_Store、v1 清单用 ./ 前缀 → 照常迁移', async () => {
    const v2 = memFs({
      'note.amadeus/index.json': JSON.stringify({ blocks: { b_aa: {} } }),
      'note.amadeus/b_aa.block.md': 'A',
      'note.amadeus/.DS_Store': 'x',
    })
    await loadPage(v2.io, 'note.md', NOW)
    expect(v2.files.get('note.md')).toContain('amadeus.page/3')
    expect([...v2.files.keys()].filter((k) => k.startsWith('note.amadeus/'))).toEqual([])

    const v1 = memFs({ '.note.amadeus.json': JSON.stringify({ blocks: { b_aa: { file: './.note.b_aa.md' } } }) })
    v1.files.set('./.note.b_aa.md', 'A')
    v1.files.set('.note.b_aa.md', 'A')
    await loadPage(v1.io, 'note.md', NOW)
    expect(v1.files.get('note.md')).toContain('amadeus.page/3')
    expect(v1.files.has('.note.amadeus.json')).toBe(false)
  })

  it('P2 v1 root 只缺 type、children 完整 → 两列布局保留', async () => {
    const root = { children: [{ type: 'row', id: 'r1', columns: [{ id: 'c1', width: 0.5, children: [{ ref: 'b_aa' }] }, { id: 'c2', width: 0.5, children: [{ ref: 'b_bb' }] }] }] }
    const fs = memFs({ '.note.amadeus.json': JSON.stringify({ root, blocks: { b_aa: {}, b_bb: {} } }), '.note.b_aa.md': 'A', '.note.b_bb.md': 'B' })
    const page = await loadPage(fs.io, 'note.md', NOW)
    expect(page.manifest.root.children[0].columns).toHaveLength(2)
  })

  it('v2 块 id 带 `../` → 按坏清单处理,不写不删(清理不会删到目录外)', async () => {
    const fs = memFs({
      'note.md': foreignNote,
      'note.amadeus/index.json': JSON.stringify({ blocks: { '../x': {} } }),
      'x.block.md': '目录外的文件',
    })
    await loadPage(fs.io, 'note.md', NOW)
    expect(fs.writes).toEqual([])
    expect(fs.deletes).toEqual([])
  })
})

const legacyFixture = (v2: boolean, count: number) => {
  const meta = v2 ? 'note.amadeus/index.json' : '.note.amadeus.json'
  const ids = Array.from({ length: count }, (_, i) => 'b_' + (100 + i))
  const block = (id: string) => v2 ? 'note.amadeus/' + id + '.block.md' : '.note.' + id + '.md'
  const files: Record<string, string> = { 'note.md': foreignNote,
    [meta]: JSON.stringify({ blocks: Object.fromEntries(ids.map(id => [id, { type: 'markdown' }])) }) }
  for (const id of ids) files[block(id)] = 'old body ' + id
  return { files, ids, block, meta }
}

it('5f69f6699 / 600b9595c / 733d4bd2b • incomplete and read-only legacy opens preserve every file, and recovery imports all blocks', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), fc.integer({ min: 2, max: 5 }), fc.nat(),
    fc.constantFrom('missing', 'io', 'manifest', 'extra', 'path', 'readonly'), async (v2, n, k, fault) => {
      const { files, ids, block, meta } = legacyFixture(v2 || fault === 'path', n)
      const name = block(ids[k % n])
      const before = { ...files }
      if (fault === 'missing') delete before[name]
      if (fault === 'manifest') before[meta] = '{'
      if (fault === 'extra') before[block('b_extra')] = 'outside manifest'
      if (fault === 'path') before[meta] = JSON.stringify({ blocks: { '../name': {} } })
      const disk = memFs(before, fault === 'io' ? [name] : [])
      await loadPage(disk.io, 'note.md', NOW, { persist: fault !== 'readonly' })
      expect(Object.fromEntries(disk.files)).toEqual(before)
      expect([disk.writes, disk.deletes]).toEqual([[], []])
      const recovered = memFs(files)
      const page = await loadPage(recovered.io, 'note.md', NOW)
      for (const id of ids) {
        expect(text(page)).toContain(files[block(id)])
        expect(recovered.files.get('note.md')).toContain(files[block(id)])
      }
    }), { seed: 21112026, numRuns: 60 })
})

it('203a6f2af / 524f970db • newer schemas win over complete stale sidecars even without a legacy page ID', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), fc.boolean(), fc.integer({ min: 4, max: 9 }), fc.nat(),
    async (v2, hasId, major, n) => {
      const { files } = legacyFixture(v2, 2)
      const body = 'current ' + n
      files['note.md'] = ['---', ...(hasId ? ['amadeus_page: pg_current'] : []),
        'amadeus_schema: amadeus.page/' + major, 'amadeus_layout: {"v":4,"rows":[]}', '---', body].join('\n')
      const disk = memFs(files)
      const page = await loadPage(disk.io, 'note.md', NOW, { createIfMissing: false })
      expect(Object.fromEntries(disk.files)).toEqual(files)
      expect([disk.writes, disk.deletes]).toEqual([[], []])
      expect(text(page)).toContain(body)
      expect(page.manifest.id).toBeTruthy()
    }), { seed: 30112026, numRuns: 40 })
})
