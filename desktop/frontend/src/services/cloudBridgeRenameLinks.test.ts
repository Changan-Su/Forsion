/**
 * 评审 G2-04:web 云桥改名 / 移动笔记之后重写全库 `[[链接]]`(此前是纯移动,所有引用断链、点进去新建一篇空笔记)。
 *  - renamePageFile / movePage / renameFolder:别的笔记里的引用跟到新名 / 新路径;没提到它的笔记一个 PUT 都不发
 *  - 重写走桥自己的比对交换写:写前盘上被别人改过(409)→ 按现文重算再写,对方的字不丢
 *  - 改写过的笔记 fireExternal(自己写的 SSE 被回声抑制吃掉,开着它的编辑器只能靠这一声回灌)
 *  - 写不进去 → 提示(amadeus:toast,error 级),不静默吞
 *  - (复核 P1)读完之后那篇被别处删了 / 挪进 .trash → 不重建原路径、不另存 recovered,记入失败提示(路径已变)
 *  - (复核 P1)连续改名 B→C→D 不等前一次:结构变更 + 其重写走库级有序队列,引用最终指向 D,不留 [[C]] 断链
 * 假服务端按 server/microserver/amadeus 的契约建模:文件 seq 逐文件自增、baseSeq 不符 409 带现文;move 保 seq。
 * 负对照(实跑过):摘掉 renamePageFile 的 `.then(propagateRenames)` → 第 1 条红(A.md 原样、零重写 PUT)。
 *
 * 2026-10-10 加「图片 / 附件的相对引用」一组:挪单篇笔记、挪 / 改名文件夹之后,正文里 `![](.amadeus/p.png)` 这类页相对
 * 引用按新位置重算(assets.rebaseFileRefs,和 [[链接]] 同一趟读写)。取图地址由桥装上的那对接缝现拼,断言它指着的
 * 库内路径就是原来那个文件。负对照(实跑过):桥的 propagateRenames 不给 exists → 该组前 3 条红;
 * 传播时不带 folder → 第 2、3 条红;exists 改问 visiblePath 滤过的文件表 → 第 1、2 条红(.amadeus/ 被滤掉)。
 *
 * 2026-11-04 加「单篇改名先问服务端候选」一组:此前每次改名逐篇 GET 全库,几百篇的库一改标题就撞全局限流 429。
 * 假服务端的 /ref-candidates 照 server/microserver/amadeus/routes.ts 的同名端点建模(`[[..]]` 笔记名的 pageKey 命中)。
 * 负对照(实跑过):桥不把候选交给 propagateNoteRenames(去掉 `only`)→ 该组第 1、2、6 条红(逐篇读了全库);
 * 不用候选随附的原文(read 照旧 GET)→ 第 2、6 条红;patient 不等 429 → 第 5 条红(提示链接没能更新);
 * 捷径写不带 expectedHash → 第 4 条红(换了人的新文件被旧原文盖掉)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCloudAmadeusBridge, setCloudNotify } from '../../../../web/src/amadeus/cloudBridge'
import { cloudLibraryRoot } from '../amadeus/lib/cloudLibraryRoot'
import { resetAssetUrlBuilder, toDisplayMarkdown } from '@amadeus-shared/assets'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { pageKey } from '@amadeus-shared/links'
import { emptyDb, serializeDb } from '@amadeus-shared/db/schema'

class FakeES {
  onopen: (() => void) | null = null
  addEventListener(): void { /* noop */ }
  close(): void { /* noop */ }
}

const jwt = `header.${btoa(JSON.stringify({ userId: 'u' }))}.signature`
const files = new Map<string, { content: string; seq: number }>()
const puts: string[] = []
let trees = 0
const toasts: Array<{ text: string; level?: string }> = []
let beforePut: (path: string) => void = () => {}
let failPut: (path: string) => boolean = () => false
let limitPut: (path: string) => boolean = () => false
let afterGet: (path: string) => void = () => {}
let getDelay: (path: string) => number = () => 0
const fileGets: string[] = []
let replaceIndexAvailable = true
let strictFileId: string | undefined
let refCandidatesOn = true // false = 旧服务端,没有 /ref-candidates(404)

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })
/** 服务端 content_hash 的替身:同内容同 hash 就够了。 */
const fakeHash = (c?: string): string | null => (c == null ? null : `h${c.length}:${c}`)
const folders = (): string[] => {
  const out = new Set<string>()
  for (const p of files.keys()) {
    const segs = p.split('/')
    for (let i = 1; i < segs.length; i++) out.add(segs.slice(0, i).join('/'))
  }
  return [...out].sort()
}
const movePrefix = (from: string, to: string): void => {
  for (const [p, f] of [...files]) {
    if (!p.startsWith(`${from}/`)) continue
    files.delete(p)
    files.set(`${to}${p.slice(from.length)}`, f)
  }
}

beforeEach(() => {
  files.clear(); puts.length = 0; toasts.length = 0; trees = 0; fileGets.length = 0; refCandidatesOn = true
  beforePut = () => {}
  replaceIndexAvailable = true
  strictFileId = 'existing-file'
  failPut = () => false
  limitPut = () => false
  afterGet = () => {}
  getDelay = () => 0
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v) },
    removeItem: (k: string) => { data.delete(k) },
  })
  vi.stubGlobal('window', {
    addEventListener: () => {},
    dispatchEvent: (e: Event) => {
      if (e.type === 'amadeus:toast') toasts.push((e as CustomEvent<{ text: string; level?: string }>).detail)
      return true
    },
  })
  vi.stubGlobal('location', { origin: 'https://cloud.test', reload: vi.fn() })
  vi.stubGlobal('EventSource', FakeES)
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    const p = url.pathname
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    if (url.pathname.endsWith('/libraries')) return Response.json({}, { status: 404 })
    if (p.endsWith('/vaults')) return json({ vaults: [{ id: 'v1' }] })
    if (p.endsWith('/tree')) {
      trees++
      const all = [...files.keys()].sort()
      // 同服务端:不滤点目录(.amadeus/ 里的附件也在 files 里)
      const isPage = (path: string) => path.endsWith('.md') && !path.endsWith('.excalidraw.md')
      return json({ pages: all.filter(isPage), files: all.filter((k) => !isPage(k)).map((path) => ({ path, size: 1 })), folders: folders(), seq: 1 })
    }
    if (p.endsWith('/file') && method === 'PUT') {
      beforePut(body.path)
      if (failPut(body.path)) return json({ detail: 'boom' }, 500)
      if (limitPut(body.path)) return json({ detail: '请求过于频繁，请稍后再试', code: 'RATE_LIMITED' }, 429)
      const cur = files.get(body.path)
      if (!body.force && (cur?.seq ?? 0) !== body.baseSeq) return json({ code: 'CONFLICT', seq: cur?.seq ?? 0, content: cur?.content ?? '' }, 409)
      if (body.expectedFileId && body.expectedFileId !== strictFileId) return json({ code: 'CONFLICT' }, 409)
      if (body.expectedHash !== undefined && fakeHash(cur?.content) !== body.expectedHash) return json({ code: 'CONFLICT', detail: 'Content generation changed' }, 409)
      const seq = (cur?.seq ?? 0) + 1
      files.set(body.path, { content: body.content, seq })
      puts.push(body.path)
      return json({ seq, hash: 'h' })
    }
    if (p.endsWith('/replace-candidates')) {
      return replaceIndexAvailable ? json({ paths: [...files].filter(([, f]) => f.content.includes(body.query)).map(([path]) => path) })
        : json({ detail: 'not found' }, 404)
    }
    if (p.endsWith('/ref-candidates')) {
      if (!refCandidatesOn) return json({ detail: 'not found' }, 404)
      const names = new Set((body.names as string[]).map((n) => n.toLowerCase()))
      const noteOf = (inner: string): string => { const cut = inner.search(/\\\||[#|]/); return cut < 0 ? inner : inner.slice(0, cut) }
      const hit = (c: string): boolean => [...c.matchAll(/\[\[([^\]\n]+)\]\]/g)].some((m) => names.has(pageKey(noteOf(m[1]).trim())))
      return json({ files: [...files].filter(([k, f]) => k.endsWith('.md') && hit(f.content)).map(([path, f]) => ({ path, content: f.content, seq: f.seq, hash: fakeHash(f.content) })) })
    }
    if (p.endsWith('/file')) {
      const path = url.searchParams.get('path') ?? ''
      fileGets.push(path)
      const d = getDelay(path)
      if (d) await new Promise((r) => setTimeout(r, d))
      const f = files.get(path)
      afterGet(path)
      return f ? json({ path, kind: 'page', content: f.content, seq: f.seq, hash: fakeHash(f.content), id: strictFileId, updatedAt: '' }) : json({ detail: 'not found' }, 404)
    }
    if (p.endsWith('/move') && !p.endsWith('/folders/move')) {
      const f = files.get(body.from)!
      files.delete(body.from)
      files.set(body.to, f)
      return json({ path: body.to, seq: f.seq })
    }
    if (p.endsWith('/folders/rename')) {
      const to = [...String(body.path).split('/').slice(0, -1), body.newName].join('/')
      movePrefix(body.path, to)
      return json({ path: to })
    }
    if (p.endsWith('/folders/move')) {
      const to = body.dest ? `${body.dest}/${String(body.path).split('/').pop()}` : String(body.path).split('/').pop()
      movePrefix(body.path, to!)
      return json({ path: to })
    }
    if (p.endsWith('/asset-token')) return json({ token: 't', ttlSec: 600 })
    if (p.endsWith('/link-base')) return json({ webOrigin: 'https://cloud.test' })
    return json({})
  }))
})
afterEach(() => { setCloudNotify(() => {}); vi.unstubAllGlobals(); resetAssetUrlBuilder() })

const seed = (entries: Record<string, string>): void => { for (const [p, c] of Object.entries(entries)) files.set(p, { content: c, seq: 1 }) }
const boot = async () => {
  const bridge = createCloudAmadeusBridge({ apiBase: 'https://cloud.test/api', getToken: () => jwt, onAuthError: vi.fn() })
  await bridge.restoreVault()
  const external: string[] = []
  bridge.onExternalChange((p) => external.push(p))
  return { bridge, external }
}


describe('rename audit with isolated cloud vaults', () => {
  it('renaming a note preserves code examples and updates actual embeds', async () => {
    seed({ 'A.md': '`[[Old]]` and ![[Old#Section|alias]]', 'Old.md': 'body' })
    const { bridge } = await boot()
    await bridge.renamePageFile('Old.md', 'New')
    expect(files.get('A.md')!.content).toBe('`[[Old]]` and ![[New#Section|alias]]')
  })

  it.each([
    ['diagram.excalidraw.md', '![[Assets/diagram.excalidraw]]'],
    ['Budget.db', '![[Assets/Budget.db|Board]]'],
    ['ref.pdf', '[[Assets/ref.pdf#page=2|p2]]'],
    ['pic.png', '![[Assets/pic.png|240]]'],
    ['clip.mp4', '![[Assets/clip.mp4#t=90]]'],
  ])('keeps a qualified reference to %s through a folder rename', async (name, link) => {
    seed({ 'A.md': link, ['Assets/' + name]: name.endsWith('.db') ? serializeDb(emptyDb('Budget')) : 'test bytes' })
    const { bridge } = await boot()
    await bridge.renameFolder('Assets', 'Archive')
    expect(files.get('Archive/' + name)).toBeDefined()
    expect(files.get('A.md')!.content).toBe(link.replace('Assets/', 'Archive/'))
  })

  it('leaves collisions, unresolved paths and code alone and preserves edits during a folder move', async () => {
    const link = '![[Assets/map.png|300]]'
    seed({
      'N.md': link + '\n',
      'Sub/N.md': link,
      'Safe.md': '`' + link + '`\n[[Assets/missing.pdf]]',
      'Assets/map.png': 'first', 'Sub/Assets/map.png': 'other',
    })
    const { bridge } = await boot()
    beforePut = (path) => {
      if (path !== 'N.md') return
      beforePut = () => {}
      const file = files.get(path)!
      files.set(path, { content: file.content + link + ' typed after the move\n', seq: file.seq + 1 })
    }
    await bridge.moveFolder('Assets', 'New')
    expect(files.get('N.md')!.content).toBe('![[New/Assets/map.png|300]]\n' + link + ' typed after the move\n')
    expect(files.get('Sub/N.md')!.content).toBe(link)
    expect(files.get('Safe.md')!.content).toBe('`' + link + '`\n[[Assets/missing.pdf]]')
  })

  it('rebases same-line note edits when a folder also contains attachments', async () => {
    seed({ 'A.md': 'read [[Assets/Guide]]', 'Assets/Guide.md': 'hello', 'Assets/icon.png': 'image' })
    const { bridge } = await boot()
    beforePut = p => {
      if (p !== 'A.md') return
      beforePut = () => {}
      const old = files.get(p)!
      files.set(p, { content: old.content + ' today', seq: old.seq + 1 })
    }
    await bridge.renameFolder('Assets', 'Archive')
    expect(files.get('A.md')!.content).toBe('read [[Archive/Guide]] today')
  })

  it('resolves the original embedded board after its file is renamed', async () => {
    seed({ 'A.md': '![[diagram.excalidraw]]', 'diagram.excalidraw.md': 'original drawing' })
    const { bridge } = await boot()
    expect(await bridge.readDrawing('A.md', 'diagram.excalidraw')).toMatchObject({ status: 'ok' })
    await bridge.renamePageFile('diagram.excalidraw.md', 'renamed.excalidraw')
    const target = files.get('A.md')!.content.slice(3, -2)
    expect(await bridge.readDrawing('A.md', target)).toMatchObject({ status: 'ok', source: 'original drawing' })
  })

  it('follows the chosen PDF across a rename even when another folder has the same filename', async () => {
    seed({
      'A/Notes.md': '[[report.pdf#page=2|A copy]]',
      'B/Notes.md': '[[report.pdf#page=2|B copy]]\n\n![[report.pdf]]',
      'Outside.md': '[[B/REPORT.pdf]] [report](B/report.pdf#page=2)',
      'A/report.pdf': 'other PDF', 'B/report.pdf': 'original PDF',
    })
    const { bridge } = await boot()
    expect(await bridge.renameAttachmentFile!('B/report.pdf', 'renamed.pdf')).toEqual({ newPath: 'B/renamed.pdf' })
    expect(files.get('A/Notes.md')?.content).toBe('[[report.pdf#page=2|A copy]]')
    expect(files.get('B/Notes.md')?.content).toBe('[[renamed.pdf#page=2|B copy]]\n\n![[renamed.pdf]]')
    expect(files.get('Outside.md')?.content).toBe('[[B/renamed.pdf]] [report](B/renamed.pdf#page=2)')
    expect(files.get('B/renamed.pdf')?.content).toBe('original PDF')
  })
})

describe('cloud database rename', () => {
  it('keeps the embedded table, its view and concurrent note edits across two renames', async () => {
    const db = emptyDb('Untitled')
    db.rows[0].cells[db.columns[0].id] = 'kept row'
    seed({
      'Draft.md': 'fresh paragraph\n\n![[Untitled.db|Board]]\n',
      'Draft.fd/Untitled.db': serializeDb(db),
      'Other/Untitled.db': serializeDb(emptyDb('Untitled')),
      'Other/Note.md': '![[./Untitled.db]]\n',
    })
    const { bridge, external } = await boot()
    beforePut = (p) => {
      if (p !== 'Draft.md') return
      beforePut = () => {}
      const latest = files.get(p)!
      files.set(p, { content: latest.content + 'just typed\n\n![[Untitled.db]]\n', seq: latest.seq + 1 })
    }
    const [first, second] = await Promise.all([
      bridge.renameDbFile('Draft.fd/Untitled.db', 'Projects'),
      bridge.renameDbFile('Draft.fd/Projects.db', 'Work'),
    ])
    expect(first.rewrittenPages).toEqual(['Draft.md'])
    expect(second.rewrittenPages).toEqual(['Draft.md'])
    expect(files.get('Draft.md')?.content).toBe('fresh paragraph\n\n![[Work.db|Board]]\njust typed\n\n![[Untitled.db]]\n')
    expect(external).toContain('Draft.md')
    expect(files.get('Other/Note.md')?.content).toBe('![[./Untitled.db]]\n')
    expect(await bridge.readDatabase('Draft.md', 'Work.db')).toMatchObject({
      status: 'ok', path: 'Draft.fd/Work.db', data: { ...db, name: 'Work' },
    })
    expect(toasts).toEqual([])
  })

  it('keeps self-relations and incoming relations targeting the same table without touching cell text', async () => {
    const relation = (table: string) => {
      const db = emptyDb(table)
      db.columns.push({ id: 'rel', name: 'Parent', type: 'rowlink', refDb: 'Docs/Old.db' })
      db.rows[0].cells.rel = 'Docs/Old.db'
      return serializeDb(db).replace('{', '{"futureId":9007199254740993,')
    }
    const source = relation('Other')
    seed({ 'Docs/Old.db': relation('Old'), 'Other.db': source })
    const { bridge } = await boot()
    const changes: string[] = []
    bridge.onDbExternalChange(p => changes.push(p))
    await bridge.renameDbFile('Docs/Old.db', 'New')
    expect(files.get('Other.db')!.content).toBe(source.replace('"refDb": "Docs/Old.db"', '"refDb": "Docs/New.db"'))
    expect(JSON.parse(files.get('Docs/New.db')!.content).columns.at(-1).refDb).toBe('Docs/New.db')
    expect(changes).toContain('Other.db')
  })

  it('updates the related table when its target folder is renamed', async () => {
    const peer = emptyDb('Peer')
    peer.columns.push({ id: 'rel', name: 'Parent', type: 'rowlink', refDb: 'Assets/Parent.db' })
    seed({ 'Assets/Parent.db': serializeDb(emptyDb('Parent')), 'Peer.db': serializeDb(peer) })
    const { bridge } = await boot()
    await bridge.renameFolder('Assets', 'New')
    expect(JSON.parse(files.get('Peer.db')!.content).columns.at(-1).refDb).toBe('New/Parent.db')
  })

  it('reports a conflicting relation edit and preserves a new reference to the recreated old table', async () => {
    const peer = emptyDb('Peer')
    peer.columns.push({ id: 'rel', name: 'Parent', type: 'rowlink', refDb: 'Old.db' })
    seed({ 'Old.db': serializeDb(emptyDb('Old')), 'Peer.db': serializeDb(peer) })
    const { bridge } = await boot()
    const notifications: string[] = []
    setCloudNotify(text => notifications.push(text))
    beforePut = p => {
      if (p !== 'Peer.db') return
      beforePut = () => {}
      peer.columns.push({ id: 'fresh', name: 'New relation', type: 'rowlink', refDb: 'Old.db' })
      files.set('Old.db', { content: serializeDb(emptyDb('Replacement')), seq: 1 })
      files.set(p, { content: serializeDb(peer), seq: files.get(p)!.seq + 1 })
    }
    await bridge.renameDbFile('Old.db', 'New')
    expect(files.get('Peer.db')!.content).toBe(serializeDb(peer))
    expect(notifications.some(text => text.includes('Peer.db'))).toBe(true)
  })

  it('matches exact cloud paths, preserves inline code and unknown JSON tokens', async () => {
    const raw = serializeDb(emptyDb('Foo')).replace('{', '{"futureId":9007199254740993,')
    seed({
      'Folder/Foo.db': raw,
      'Sub/Folder/foo.db': serializeDb(emptyDb('foo')),
      'Sub/Note.md': '![[Folder/Foo.db]]\n\nExample: `[[Folder/Foo.db]]`\n',
      'Encoded.md': '![[Folder/%46oo.db]]\n',
    })
    const { bridge } = await boot()
    await bridge.renameDbFile('Folder/Foo.db', 'Bar')
    expect(files.get('Sub/Note.md')?.content).toBe('![[Folder/Bar.db]]\n\nExample: `[[Folder/Foo.db]]`\n')
    expect(files.get('Encoded.md')?.content).toBe('![[Folder/Bar.db]]\n')
    expect(files.get('Folder/Bar.db')?.content).toBe(raw.replace('"name": "Foo"', '"name": "Bar"'))
  })
})

describe('cloud bridge: rename / move rewrites [[links]] vault-wide (G2-04)', () => {
  it('renamePageFile B → C:引用跟到新名,开着的编辑器收到回灌;没提到它的笔记零 PUT', async () => {
    seed({ 'A.md': 'see [[B]] and [[B#H]] and [[B|alias]]\n', 'B.md': 'b\n', 'Other.md': '[[Z]]\n' })
    const { bridge, external } = await boot()
    expect(await bridge.renamePageFile('B.md', 'C')).toBe('C.md')
    expect(files.get('A.md')!.content).toBe('see [[C]] and [[C#H]] and [[C|alias]]\n')
    expect(puts).toEqual(['A.md'])
    expect(external).toContain('A.md')
    expect(toasts).toEqual([])
  })

  it('movePage sub/E → 根目录:带路径的链接改成新路径', async () => {
    seed({ 'sub/D.md': 'see [[sub/E]]\n', 'sub/E.md': 'e\n' })
    const { bridge } = await boot()
    expect(await bridge.movePage('sub/E.md', '')).toBe('E.md')
    expect(files.get('sub/D.md')!.content).toBe('see [[E]]\n')
  })

  it('renameFolder sub → lib:树下每一页的路径限定引用都跟上', async () => {
    seed({ 'X.md': '[[sub/E]] [[sub/F|f]]\n', 'sub/E.md': 'e\n', 'sub/F.md': 'f\n' })
    const { bridge } = await boot()
    expect(await bridge.renameFolder('sub', 'lib')).toBe('lib')
    expect(files.get('X.md')!.content).toBe('[[lib/E]] [[lib/F|f]]\n')
  })

  it('重写撞上别人刚写过(409)→ 按现文重算再写,对方的字不丢', async () => {
    seed({ 'A.md': 'x [[B]]\n', 'B.md': 'b\n' })
    const { bridge } = await boot()
    let raced = false
    beforePut = (p) => {
      if (p !== 'A.md' || raced) return
      raced = true
      const cur = files.get('A.md')!
      files.set('A.md', { content: `${cur.content}别的设备刚写的一行\n`, seq: cur.seq + 1 })
    }
    await bridge.renamePageFile('B.md', 'C')
    expect(files.get('A.md')!.content).toBe('x [[C]]\n别的设备刚写的一行\n')
    expect(toasts).toEqual([])
  })

  it('回收站(.trash)里的同名笔记不参与解析:跨目录裸名 [[B]] 照样跟着 docs/B 改名', async () => {
    seed({ 'notes/A.md': 'x [[B]]\n', 'docs/B.md': 'b\n', '.trash/B.md': 'old b\n' })
    const { bridge } = await boot()
    await bridge.renamePageFile('docs/B.md', 'C')
    expect(files.get('notes/A.md')!.content).toBe('x [[C]]\n')
    expect(puts).toEqual(['notes/A.md'])
  })

  it('复核 P1:读完之后那篇被别处挪进 .trash → 不按旧路径重建、不另存 recovered,点名提示', async () => {
    seed({ 'notes/A.md': 'x [[B]]\n', 'B.md': 'b\n' })
    const { bridge } = await boot()
    let moved = false
    // 重写刚读完这篇(逐篇读 = GET 之后;原文随候选来 = 第一次 PUT 之前),别的设备把它扔进了回收站
    const toTrash = (p: string): void => {
      if (p !== 'notes/A.md' || moved) return
      moved = true
      const f = files.get('notes/A.md')!
      files.delete('notes/A.md')
      files.set('.trash/A.md', f)
    }
    afterGet = toTrash
    beforePut = toTrash
    await bridge.renamePageFile('B.md', 'C')
    expect(moved).toBe(true)
    expect(files.has('notes/A.md')).toBe(false)
    expect([...files.keys()].filter((k) => /recovered/.test(k))).toEqual([])
    expect(puts).toEqual([])
    expect(toasts).toHaveLength(1)
    expect(toasts[0].text).toContain('A')
  })

  it('复核 P1:连续改名 B→C→D(不等前一次跑完)→ 引用最终指向 D,不留 [[C]] 断链', async () => {
    seed({ 'A.md': 'x [[B]]\n', 'B.md': 'b\n' })
    const { bridge } = await boot()
    // 第一次重写读 A.md 慢一拍:没有库级队列时,第二次改名恰在这期间扫完页表(那时 A 还写着 [[B]],它不管),
    // 第一次随后把 A 写成 [[C]] —— 而 C 已经改名成 D。
    let slowed = false
    getDelay = (p) => (p === 'A.md' && !slowed ? ((slowed = true), 30) : 0)
    await Promise.all([bridge.renamePageFile('B.md', 'C'), bridge.renamePageFile('C.md', 'D')])
    expect(files.has('D.md')).toBe(true)
    expect(files.get('A.md')!.content).toBe('x [[D]]\n')
    expect(toasts).toEqual([])
  })

  it('写不进去 → error 级提示点名那篇,不静默吞;改名本身照常生效', async () => {
    seed({ 'A.md': 'x [[B]]\n', 'K.md': 'k [[B]]\n', 'B.md': 'b\n' })
    const { bridge } = await boot()
    failPut = (p) => p === 'K.md'
    expect(await bridge.renamePageFile('B.md', 'C')).toBe('C.md')
    expect(files.get('A.md')!.content).toBe('x [[C]]\n')
    expect(files.get('K.md')!.content).toBe('k [[B]]\n')
    expect(toasts).toHaveLength(1)
    expect(toasts[0].level).toBe('error')
    expect(toasts[0].text).toContain('K')
  })
})

describe('cloud bridge: resolveEmbed(L-15 客户端就近解析 + 切片)', () => {
  it('按源笔记就近解析、跳过回收站、`#标题` / `#^块` / `|x` 在本端切', async () => {
    seed({
      'notes/Host.md': '![[Foo]]\n',
      'notes/Foo.md': '# Foo\n\n## Sec\n\n小节正文。\n\n一段话 ^abc\n',
      'docs/Bar.md': 'live bar\n',
      '.trash/Bar.md': 'trashed bar\n',
    })
    const { bridge } = await boot()
    expect((await bridge.resolveEmbed('Foo|300', 'notes/Host.md'))?.owner).toBe('notes/Foo.md')
    expect(await bridge.resolveEmbed('Foo#Sec', 'notes/Host.md')).toEqual({ owner: 'notes/Foo.md', content: '## Sec\n\n小节正文。\n\n一段话 ^abc', type: 'markdown' })
    expect((await bridge.resolveEmbed('Foo#^abc', 'notes/Host.md'))?.content).toBe('一段话')
    expect(await bridge.resolveEmbed('Bar', 'notes/Host.md')).toEqual({ owner: 'docs/Bar.md', content: 'live bar\n', type: 'markdown' })
  })
})

describe('cloud bridge: 挪笔记 / 文件夹之后图片与附件的相对引用', () => {
  /** 这篇笔记显示时每张图去服务端取的库内路径(正文里的图是 exact:不带 page,服务端按 ref 精确取)。 */
  const fetched = (note: string): string[] =>
    [...toDisplayMarkdown(files.get(note)!.content, note.split('/').slice(0, -1).join('/')).matchAll(/\]\((https:[^)\s]+)/g)].map((m) => {
      const q = new URL(m[1].replace(/&amp;/g, '&')).searchParams
      expect(q.get('page')).toBeNull()
      return q.get('ref')!
    })

  it('movePage:图片留在原处,引用改成从新位置指过去;没挪的笔记零 PUT;开着它的编辑器收到回灌', async () => {
    seed({ 'notes/a.md': '![](.amadeus/p.png)\n[doc](attachments/d.pdf)\n', 'notes/c.md': '![](.amadeus/p.png)\n', 'notes/.amadeus/p.png': 'P', 'notes/attachments/d.pdf': 'D' })
    const { bridge, external } = await boot()
    expect(fetched('notes/a.md')).toEqual(['notes/.amadeus/p.png']) // 防空过
    expect(await bridge.movePage('notes/a.md', 'other')).toBe('other/a.md')
    expect(files.get('other/a.md')!.content).toBe('![](../notes/.amadeus/p.png)\n[doc](../notes/attachments/d.pdf)\n')
    expect(fetched('other/a.md')).toEqual(['notes/.amadeus/p.png'])
    expect(puts).toEqual(['other/a.md'])
    expect(external).toContain('other/a.md')
    expect(toasts).toEqual([])
  })

  it('moveFolder:夹内互引不变,指向夹外的按新深度重算,夹外指进来的跟着走', async () => {
    seed({ 'notes/a.md': '![](.amadeus/p.png) ![](../assets/x.png)\n', 'root.md': '![](notes/.amadeus/p.png)\n', 'notes/.amadeus/p.png': 'P', 'assets/x.png': 'X' })
    const { bridge } = await boot()
    expect(await bridge.moveFolder('notes', 'archive')).toBe('archive/notes')
    expect(files.get('archive/notes/a.md')!.content).toBe('![](.amadeus/p.png) ![](../../assets/x.png)\n')
    expect(fetched('archive/notes/a.md')).toEqual(['archive/notes/.amadeus/p.png', 'assets/x.png'])
    expect(files.get('root.md')!.content).toBe('![](archive/notes/.amadeus/p.png)\n')
  })

  it('renameFolder:只装附件的文件夹(一篇笔记都没有)改名,指向它的引用照样跟上', async () => {
    seed({ 'notes/a.md': '![](../assets/x.png)\n', 'assets/x.png': 'X' })
    const { bridge } = await boot()
    expect(await bridge.renameFolder('assets', 'media')).toBe('media')
    expect(files.get('notes/a.md')!.content).toBe('![](../media/x.png)\n')
    expect(fetched('notes/a.md')).toEqual(['media/x.png'])
  })

  it('空文件夹改名:不为它全库逐篇读;没有要改的引用时不多取一次文件表', async () => {
    seed({ 'A.md': 'a\n', 'B.md': '[[A]]\n' })
    const { bridge } = await boot()
    const gets = (): number => (fetch as unknown as { mock: { calls: Array<[string, RequestInit?]> } }).mock.calls.filter(([u, i]) => u.includes('/file?') && !i?.method).length
    const g0 = gets()
    await bridge.renameFolder('empty', 'blank').catch(() => {})
    expect(gets()).toBe(g0)
    const t0 = trees
    expect(await bridge.renamePageFile('A.md', 'A2')).toBe('A2.md') // 有 [[链接]] 要改,但没有图片 / 附件引用
    expect(files.get('B.md')!.content).toBe('[[A2]]\n')
    expect(trees - t0).toBeLessThanOrEqual(1) // 只有改名前取页表的那一次
  })
})

describe('cloud bridge: 单篇改名先问服务端候选,不逐篇读全库(11-04 网页版改标题 429)', () => {
  const bulk = (n: number): Record<string, string> =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`notes/n${i}.md`, `note ${i} [[Elsewhere]] mentions untitled in prose\n`]))
  // 读过哪些篇(改写的那篇读两次:扫描一次、比对交换写前现取一次)
  const others = (): string[] => [...new Set(fileGets.filter((p) => !/(^|\/)(untitled|Temp)\.md$/.test(p)))]

  it('新建的 untitled 改成 Temp:200 篇没人链接它 → 一篇都不读,也不报「链接没能更新」', async () => {
    seed({ ...bulk(200), 'untitled.md': '\n' })
    const { bridge } = await boot()
    expect(await bridge.renamePageFile('untitled.md', 'Temp')).toBe('Temp.md')
    expect(others()).toEqual([])
    expect(puts).toEqual([])
    expect(toasts).toEqual([])
  })

  it('frontmatter 里的 [[链接]] 也在候选里:原文随候选来,一篇不读、一次 PUT 改写', async () => {
    seed({ ...bulk(50), 'moc.md': '---\nup: "[[untitled]]"\n---\nbody\n', 'untitled.md': '\n' })
    const { bridge } = await boot()
    await bridge.renamePageFile('untitled.md', 'Temp')
    expect(files.get('moc.md')!.content).toBe('---\nup: "[[Temp]]"\n---\nbody\n')
    expect(others()).toEqual([])
    expect(puts).toEqual(['moc.md'])
  })

  it('候选随附的那版过期了(取完之后别处写过)→ 409 回头重取,按现文重算,对方的字不丢', async () => {
    seed({ 'moc.md': 'x [[untitled]]\n', 'untitled.md': '\n' })
    const { bridge } = await boot()
    let raced = false
    beforePut = (p) => {
      if (p !== 'moc.md' || raced) return
      raced = true
      const cur = files.get('moc.md')!
      files.set('moc.md', { content: `${cur.content}别的设备刚写的一行\n`, seq: cur.seq + 1 })
    }
    await bridge.renamePageFile('untitled.md', 'Temp')
    expect(files.get('moc.md')!.content).toBe('x [[Temp]]\n别的设备刚写的一行\n')
    expect(toasts).toEqual([])
  })

  it('评审复现:那篇被换成另一份 seq 相同的新文件 → 内容对不上 409,不拿旧原文盖掉它', async () => {
    seed({ 'moc.md': 'x [[untitled]]\n', 'untitled.md': '\n' })
    const { bridge } = await boot()
    let swapped = false
    beforePut = (p) => {
      if (p !== 'moc.md' || swapped) return
      swapped = true // 别的设备把它扔进回收站,又新建了一篇同名的,seq 同样从 1 起
      files.set('.trash/moc.md', files.get('moc.md')!)
      files.set('moc.md', { content: 'unrelated\n', seq: 1 })
    }
    await bridge.renamePageFile('untitled.md', 'Temp')
    expect(swapped).toBe(true)
    expect(files.get('moc.md')!.content).toBe('unrelated\n')
    expect(toasts).toEqual([])
  })

  it('改写撞上限流(429)→ 等一等再发,不记成「链接没能更新」', async () => {
    seed({ 'moc.md': 'x [[untitled]]\n', 'untitled.md': '\n' })
    const { bridge } = await boot()
    let limited = 2
    limitPut = (p) => p === 'moc.md' && limited-- > 0
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const done = bridge.renamePageFile('untitled.md', 'Temp')
      for (let i = 0; i < 20 && files.get('moc.md')!.content.includes('untitled'); i++) await vi.advanceTimersByTimeAsync(5_000)
      expect(await done).toBe('Temp.md')
    } finally {
      vi.useRealTimers()
    }
    expect(limited).toBeLessThan(0)
    expect(files.get('moc.md')!.content).toBe('x [[Temp]]\n')
    expect(toasts).toEqual([])
  })

  it('新名撞上别处的同名笔记(遮蔽):被抢的裸名链接补成路径限定', async () => {
    seed({ ...bulk(20), 'a/x.md': '[[Temp]]\n', 'b/Temp.md': 't\n', 'a/untitled.md': '\n' })
    const { bridge } = await boot()
    await bridge.renamePageFile('a/untitled.md', 'Temp')
    expect(files.get('a/x.md')!.content).toBe('[[b/Temp]]\n')
    expect(others()).toEqual([])
  })

  it('旧服务端(没有 /ref-candidates)→ 回落全库扫,引用照样跟上', async () => {
    refCandidatesOn = false
    seed({ ...bulk(30), 'A.md': 'x [[untitled]]\n', 'untitled.md': '\n' })
    const { bridge } = await boot()
    await bridge.renamePageFile('untitled.md', 'Temp')
    expect(files.get('A.md')!.content).toBe('x [[Temp]]\n')
    expect(others().length).toBeGreaterThanOrEqual(31)
  })
})

it('batch CAS stays on the reviewed path and refuses a replacement with a reused cloud sequence', async () => {
  seed({ 'a.md': 'original' })
  const { bridge } = await boot()
  const options = { strictExisting: true, base: textFingerprint('original'), expectedRoot: cloudLibraryRoot('v1', 'v1') }
  await expect(bridge.writeTextFile('a.md', 'new', { ...options, expectedRoot: cloudLibraryRoot('v2', 'v2') })).rejects.toThrow()
  beforePut = () => { files.set('a.md', { content: 'different note', seq: 1 }) }
  expect(await bridge.writeTextFile('a.md', 'new', options)).toEqual({ ok: false, current: 'different note' })
  beforePut = () => {}
  files.delete('a.md')
  expect(await bridge.writeTextFile('a.md', 'new', options)).toEqual({ ok: false, current: null })
  expect(puts).toEqual([])
  seed({ 'a.md': 'original' })
  expect(await bridge.writeTextFile('a.md', 'new', options)).toEqual({ ok: true })
  expect([...files.keys()]).toEqual(['a.md'])
})

it('cloud candidate lookup uses literal raw text and detects servers without identity-checked writes', async () => {
  seed({ 'a.md': 'tag:%_WORD', 'b.md': 'other', '.trash/a.md': 'tag:%_WORD' })
  const { bridge } = await boot()
  expect(await bridge.noteReplaceCandidates!('tag:%_WORD')).toEqual(['a.md'])
  expect(fileGets).toEqual([])
  replaceIndexAvailable = false
  await expect(bridge.noteReplaceCandidates!('tag:%_WORD')).rejects.toMatchObject({ code: 'NOTE_REPLACE_SERVER_UPDATE' })
})

it('a new cloud file with identical bytes stays untouched after the previewed file is replaced', async () => {
  seed({ 'a.md': 'unchanged' })
  strictFileId = 'first'
  const { bridge } = await boot()
  const snapshot = await bridge.readNoteReplaceSource!('a.md')
  expect(snapshot).toEqual({ source: 'unchanged', fileId: 'first' })
  beforePut = () => { strictFileId = 'second' }
  const result = await bridge.writeTextFile('a.md', 'modified', {
    base: textFingerprint('unchanged'), strictExisting: true, expectedRoot: cloudLibraryRoot('v1', 'v1'), expectedFileId: snapshot!.fileId,
  })
  expect(result).toEqual({ ok: false, current: 'unchanged' })
  expect(puts).toEqual([])
})
