/**
 * 内容拓展的本机整包检查(插件拓展第 3 期 C7)。用例从 server 的 marketContent.test.ts 搬过来(契约向量 + 中央目录的畸形包),
 * 期望改成桌面的口径:服务端四种结论里桌面只认「过了」,带代码 / 叠两个 / 核不了 / 没写 content / 没过一律拒装。
 * 另钉桌面从严的几处:目录名大小写撞名、文件和文件夹同名、落进智库前的 Windows 保留名与路径长度。
 */
import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { crc32 } from 'node:zlib'
import JSZip from 'jszip'
import * as C from './addonContent'
import { rawZipNames, zipRecordsCheck } from './zipRaw'
import { ENGINE_HALF_DIRS } from '../shared/amadeus/ipc'

/** 契约机读版的 SHA-256(和 server 测试里那个常量是同一个值)。改契约 = 仓根那份、server 副本、这份一起改,再改这里。 */
const CONTRACT_SHA256 = '75b31c905106bb2c3ae940d0bfef701492fcece346c557ec244f611d63a02f8c'

type Files = Record<string, string | Buffer>
const MANIFEST = { id: 'n3-decks', name: 'N3 decks', version: '1.0.0', apiVersion: 2, extends: { id: 'alpha' }, content: { root: 'content' } }
async function zipOf(files: Files, opts: { links?: string[] } = {}): Promise<Buffer> {
  const z = new JSZip()
  for (const [n, body] of Object.entries(files)) z.file(n, body, opts.links?.includes(n) ? { unixPermissions: 0o120777 } : {})
  return z.generateAsync({ type: 'nodebuffer', ...(opts.links ? { platform: 'UNIX' as const } : {}) })
}
const contentZip = (files: Files = {}, manifest: Record<string, unknown> = {}, opts: { links?: string[] } = {}): Promise<Buffer> =>
  zipOf({ 'manifest.json': JSON.stringify({ ...MANIFEST, ...manifest }), 'README.md': '# decks', 'content/n3.deck.md': '# N3\n- 食べる', 'content/audio/a.mp3': Buffer.alloc(32), ...files }, opts)
/** 不压缩的 zip,条目原样写(JSZip 写不出同名的两条记录,这里能)。同 server 测试。 */
function storedZip(entries: Array<[string, string | Buffer] | [string, string | Buffer, Buffer]>, count = entries.length, comment: Buffer = Buffer.alloc(0)): Buffer {
  const locals: Buffer[] = []
  const cen: Buffer[] = []
  let off = 0
  for (const [name, body, extra = Buffer.alloc(0)] of entries) {
    const data = Buffer.isBuffer(body) ? body : Buffer.from(body)
    const n = Buffer.from(name, 'utf8')
    const crc = crc32(data) >>> 0
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8)
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8)
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt16LE(extra.length, 30); ch.writeUInt32LE(off, 42)
    locals.push(lh, n, data); cen.push(ch, n, extra)
    off += 30 + n.length + data.length
  }
  const cd = Buffer.concat(cen)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16); end.writeUInt16LE(comment.length, 20)
  return Buffer.concat([...locals, cd, end, comment])
}
const read = (zip: Buffer) => C.readContentPackage(zip)
/** 拒装的那种 + 列出的问题(排好序),过了 = 'ok'。 */
const verdictOf = async (zip: Buffer): Promise<string | string[]> => {
  const v = await read(zip)
  if (v.ok) return 'ok'
  return v.refused === 'invalid' ? v.problems.map((p) => `${p.path}:${p.reason}`).sort() : v.refused
}

describe('contract copy', () => {
  it('is byte-identical to the agreed one, and the constants follow it', () => {
    const raw = readFileSync(new URL('./addonContent.contract.json', import.meta.url))
    expect(createHash('sha256').update(raw).digest('hex')).toBe(CONTRACT_SHA256)
    const k = JSON.parse(raw.toString('utf8'))
    expect(k.contract).toBe('forsion-addon-content')
    expect(k.version).toBe(C.CONTENT_CONTRACT_VERSION)
    expect(k.manifestField).toBe('content')
    expect(new RegExp(k.root.pattern).source).toBe(C.CONTENT_ROOT_PATTERN.source)
    expect(k.root.maxLength).toBe(C.CONTENT_ROOT_MAX)
    expect(k.codeFields).toEqual([...C.CONTENT_CODE_FIELDS])
    expect(k.codeFileNames).toEqual([...C.CONTENT_CODE_FILE_NAMES])
    expect(k.codeDirNames).toEqual([...C.CONTENT_CODE_DIR_NAMES])
    expect(k.engineHalfDirs).toEqual([...C.CONTENT_ENGINE_HALF_DIRS])
    // 契约跟随 Genesis 的引擎半身判定:这里改了,契约(和 server)一起改
    expect(k.engineHalfDirs).toEqual([...ENGINE_HALF_DIRS])
    expect(k.allowedExtensions).toEqual(JSON.parse(JSON.stringify(C.CONTENT_ALLOWED_EXTENSIONS)))
    expect(k.allowedBareNames).toEqual([...C.CONTENT_ALLOWED_BARE_NAMES])
    expect(k.junk).toEqual({ names: [...C.CONTENT_JUNK_NAMES], prefix: C.CONTENT_JUNK_PREFIX })
    expect(k.forbiddenSegmentChars).toBe(C.CONTENT_FORBIDDEN_SEGMENT_CHARS)
    expect(k.limits).toEqual({ ...C.CONTENT_LIMITS })
  })
})

describe('readContentPackage: the whole-package check, done again here', () => {
  it('a clean package → the files under content.root, root stripped, with the exact bytes read; junk is skipped by file name only', async () => {
    const v = await read(await contentZip({ 'icon.png': Buffer.alloc(8), LICENSE: 'MIT', 'content/.DS_Store': 'x', '__MACOSX/content/._n3.deck.md': 'x', 'Thumbs.db': 'x', 'content/sub/list.CSV': 'a,b' }))
    expect(v.ok).toBe(true)
    if (!v.ok) return
    expect(v.root).toBe('content')
    expect(v.files.map((f) => f.rel)).toEqual(['audio/a.mp3', 'n3.deck.md', 'sub/list.CSV'])
    expect(v.bytes).toBe(Buffer.byteLength('# N3\n- 食べる') + 32 + 3)
    const deck = v.files.find((f) => f.rel === 'n3.deck.md')!
    expect(deck.bytes.toString('utf8')).toBe('# N3\n- 食べる')
    expect(deck.sha256).toBe(createHash('sha256').update('# N3\n- 食べる').digest('hex'))
    expect((v.manifest as { id?: string }).id).toBe('n3-decks')
    // __MACOSX 不是杂项目录:里面不是 `._` 开头的文件照常检查
    expect(await verdictOf(await contentZip({ '__MACOSX/payload.js': 'alert(1)' }))).toEqual(['__MACOSX/payload.js:type'])
    // 包在一个顶层文件夹里:root 相对 manifest.json 所在的目录
    const nested = await read(await zipOf({ 'pkg/manifest.json': JSON.stringify(MANIFEST), 'pkg/content/a.md': 'a', 'pkg/content/b.txt': 'b' }))
    expect(nested.ok && nested.files.map((f) => f.rel)).toEqual(['a.md', 'b.txt'])
    // 深一层的 root
    const deep = await read(await contentZip({ 'content/decks/x.md': 'x' }, { content: { root: 'content/decks' } }))
    expect(deep.ok && deep.files.map((f) => f.rel)).toEqual(['x.md'])
  })

  it('the whole package is allow-listed: code, markup, svg, nested archives and unknown bare names are refused and listed', async () => {
    expect(await verdictOf(await contentZip({ 'content/play.js': 'x', 'main.mjs': 'x', 'content/x.html': '<p>', 'content/logo.svg': '<svg/>', 'content/more.zip': 'PK', 'run': '#!/bin/sh', 'content/a.wasm': 'x', 'content/s.css': 'x', 'NOTICE': 'n', 'copying': 'c' })))
      .toEqual(['content/a.wasm:type', 'content/logo.svg:type', 'content/more.zip:type', 'content/play.js:type', 'content/s.css:type', 'content/x.html:type', 'main.mjs:type', 'run:type'])
  })

  it('hidden files, bad paths, links and duplicates (case / NFC / raw records) are refused', async () => {
    expect(await verdictOf(await contentZip({ 'content/.secret.md': 'x', '.git/config.txt': 'x' }))).toEqual(['.git/config.txt:hidden', 'content/.secret.md:hidden'])
    expect(await verdictOf(await contentZip({ 'content/a:b.md': 'x', 'content/q?.md': 'x', 'content/trail /x.md': 'x' }))).toEqual(['content/a:b.md:path', 'content/q?.md:path', 'content/trail /x.md:path'])
    expect(((await verdictOf(await contentZip({ [`content/${'a'.repeat(200)}.md`]: 'x', 'content/1/2/3/4/5/6/7/8.md': 'x' }))) as string[]).map((x) => x.split(':').pop())).toEqual(['path', 'path'])
    // 穿越:JSZip 读出来的名字已经被洗过,原名(unsafeOriginalName)带 ..,照原名拒
    expect(await verdictOf(await contentZip({ '../evil.md': 'x' }))).toContain('../evil.md:path') // JSZip 另建的上级目录条目也被拒
    expect(await verdictOf(await contentZip({ 'content/Deck.md': 'x', 'content/deck.md': 'y' }))).toEqual(['content/deck.md:duplicate'])
    expect(await verdictOf(await contentZip({ 'content/caf\u00e9.md': 'x', 'content/cafe\u0301.md': 'y' }))).toEqual(['content/caf\u00e9.md:duplicate']) // NFC 与 NFD
    expect(await verdictOf(await contentZip({ 'content/link.md': '/etc/passwd' }, {}, { links: ['content/link.md'] }))).toEqual(['content/link.md:link'])
    expect(await verdictOf(await contentZip({ 'content/._link': '/etc/passwd' }, {}, { links: ['content/._link'] }))).toEqual(['content/._link:link'])
    // 同名的两条 zip 记录(JSZip 只留最后一条):照原始记录拒
    expect(await verdictOf(storedZip([['manifest.json', JSON.stringify(MANIFEST)], ['content/deck.json', Buffer.alloc(64)], ['content/deck.json', '{}']]))).toEqual(['content/deck.json:duplicate'])
    expect(await verdictOf(storedZip([['manifest.json', JSON.stringify(MANIFEST)], ['content/deck.json', '{}']]))).toBe('ok')
    // 两份同名的清单:哪份算数说不准(第一份带 main)
    expect(await verdictOf(storedZip([['manifest.json', JSON.stringify({ ...MANIFEST, main: 'main.js' })], ['manifest.json', JSON.stringify(MANIFEST)], ['content/a.md', 'a']]))).not.toBe('ok')
    // 目录尾记录的条数少写一条:核不了
    expect(await verdictOf(storedZip([['manifest.json', JSON.stringify(MANIFEST)], ['content/deck.json', Buffer.alloc(64)], ['content/deck.json', '{}']], 2))).toBe('unverified')
  })

  it('stricter than the server: folders spelled two ways (case, or Unicode composition), and a file named like a folder, are duplicates', async () => {
    // (JSZip 写文件时顺手建了目录条目:目录条目那条也算重名)
    expect(await verdictOf(await contentZip({ 'content/Deck/a.md': 'a', 'content/deck/b.md': 'b' }))).toEqual(['content/deck/:duplicate', 'content/deck/b.md:duplicate'])
    // 只差 Unicode 组合方式的两种写法:拷出来是一个文件夹还是两个看落到哪个文件系统 = 歧义,拒
    expect(await verdictOf(await contentZip({ 'content/caf\u00e9/a.md': 'a', 'content/cafe\u0301/b.md': 'b' }))).toEqual(['content/cafe\u0301/:duplicate', 'content/caf\u00e9/b.md:duplicate'])
    // 只小写认不出的大小写对(ς / σ):折叠大小写的文件系统上是同一个文件夹
    const sigma = await verdictOf(await contentZip({ 'content/\u03c3/a.md': 'a', 'content/\u03c2/b.md': 'b' }))
    expect(Array.isArray(sigma) && sigma.length > 0 && sigma.every((x) => x.endsWith(':duplicate'))).toBe(true)
    const sharpS = await verdictOf(await contentZip({ 'content/\u1e9e/a.md': 'a', 'content/\u00df/b.md': 'b' })) // ẞ / ß
    expect(Array.isArray(sharpS) && sharpS.length > 0 && sharpS.every((x) => x.endsWith(':duplicate'))).toBe(true)
    // 显式的目录条目也进撞名表:`a.md` 文件和 `a.md/` 目录同时在;目录条目和文件的目录写法不同
    const z = new JSZip()
    z.file('manifest.json', JSON.stringify(MANIFEST)); z.file('content/ok.md', 'ok'); z.file('content/a.md', 'x'); z.folder('content/a.md')
    expect(await verdictOf(await z.generateAsync({ type: 'nodebuffer' }))).toEqual(['content/a.md:duplicate'])
    const y = new JSZip()
    y.file('manifest.json', JSON.stringify(MANIFEST)); y.file('content/ok.md', 'ok'); y.folder('content/cafe\u0301'); y.file('content/caf\u00e9/a.md', 'x')
    expect(await verdictOf(await y.generateAsync({ type: 'nodebuffer' }))).toEqual(['content/caf\u00e9/:duplicate', 'content/caf\u00e9/a.md:duplicate'])
    // 目录条目的原名带 `..` / 从根开始:JSZip 的键洗过,照原名拒
    expect(await verdictOf(storedZip([['manifest.json', JSON.stringify(MANIFEST)], ['content/a.md', 'a'], ['content/d/../', '']]))).toEqual(['content/d/../:path'])
    expect(await verdictOf(storedZip([['manifest.json', JSON.stringify(MANIFEST)], ['content/a.md', 'a'], ['/', '']]))).not.toBe('ok')
    expect(await verdictOf(await contentZip({ 'content/x/LICENSE': 'a', 'content/x/license/b.md': 'b' }))).toEqual(['content/x/LICENSE:duplicate']) // 目录条目先进撞名表:被拒的是那个文件
    expect(await verdictOf(await contentZip({ 'content/notice/b.md': 'b', 'content/NOTICE': 'a' }))).toEqual(['content/NOTICE:duplicate'])
    // 同一个文件夹写法一样:不算
    expect(await verdictOf(await contentZip({ 'content/Deck/a.md': 'a', 'content/Deck/b.md': 'b' }))).toBe('ok')
  })

  it('limits: file count, single-file size and total size, measured on the inflated bytes', async () => {
    const many: Files = {}
    for (let i = 0; i < C.CONTENT_LIMITS.files; i++) many[`content/c${i}.md`] = 'x'
    expect(await verdictOf(await contentZip(many))).toEqual([':too_many_files'])
    expect(await verdictOf(await contentZip({ 'content/big.txt': Buffer.alloc(C.CONTENT_LIMITS.fileBytes + 1) }))).toEqual(['content/big.txt:file_too_large'])
    const nine = Buffer.alloc(9 * 1024 * 1024)
    expect(await verdictOf(await contentZip(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`content/n${i}.txt`, nine]))))).toEqual([':too_large'])
    const bad: Files = {}
    for (let i = 0; i < 25; i++) bad[`content/x${i}.js`] = 'x'
    const capped = await read(await contentZip(bad))
    expect(!capped.ok && capped.problems.length === 20 && capped.more === 5).toBe(true)
  }, 30_000)

  it('content.root must name a non-empty folder; code, engine halves or two bases refuse; a package that is not a content add-on refuses', async () => {
    for (const root of ['../x', '/abs', 'a/', '.', '.hidden', 'a\\b', '', 5, null, 'x'.repeat(121)]) {
      expect(await verdictOf(await contentZip({}, { content: { root } })), String(root)).toEqual([':root_invalid'])
    }
    expect(await verdictOf(await contentZip({}, { content: 'content' }))).toEqual([':root_invalid'])
    expect(await verdictOf(await contentZip({}, { content: { root: 'decks' } }))).toEqual(['decks:root_missing'])
    for (const extra of [{ main: 'main.js' }, { overlay: { commands: [] } }, { samples: 'samples' }]) expect(await verdictOf(await contentZip({}, extra))).toBe('code')
    expect(await verdictOf(await contentZip({}, { main: null }))).toBe('ok')
    expect(await verdictOf(await contentZip({ 'tangu-plugins/x/tangu-plugin.json': '{}' }))).toBe('code')
    expect(await verdictOf(await contentZip({ 'engine/tangu-plugin.json': '{}' }))).toBe('code')
    const withDir = new JSZip()
    withDir.file('manifest.json', JSON.stringify(MANIFEST)); withDir.file('content/a.md', 'a'); withDir.folder('tangu-plugins')
    expect(await verdictOf(await withDir.generateAsync({ type: 'nodebuffer' }))).toBe('code')
    for (const extra of [{ 'skills/x/SKILL.md': '# s' }, { 'agents/a.md': '# a' }, { 'Skills/s/skill.md': '# s' }, { 'AGENTS/b/config.md': 'x' }] as Files[]) {
      expect(await verdictOf(await contentZip(extra))).toBe('code')
    }
    for (const root of ['skills', 'agents/decks']) expect(await verdictOf(await contentZip({ [`${root}/a.md`]: 'a' }, { content: { root } }))).toBe('code')
    const wrapped = new JSZip()
    wrapped.file('pkg/manifest.json', JSON.stringify(MANIFEST)); wrapped.file('pkg/content/a.md', 'a'); wrapped.file('pkg/skills/s/SKILL.md', '# s')
    expect(await verdictOf(await wrapped.generateAsync({ type: 'nodebuffer' }))).toBe('code')
    const emptyAgents = new JSZip()
    emptyAgents.file('manifest.json', JSON.stringify(MANIFEST)); emptyAgents.file('content/a.md', 'a'); emptyAgents.folder('agents')
    expect(await verdictOf(await emptyAgents.generateAsync({ type: 'nodebuffer' }))).toBe('code')
    const nestedEmpty = new JSZip()
    nestedEmpty.file('manifest.json', JSON.stringify(MANIFEST)); nestedEmpty.file('content/a.md', 'a'); nestedEmpty.folder('extra/tangu-plugins')
    expect(await verdictOf(await nestedEmpty.generateAsync({ type: 'nodebuffer' }))).toBe('code')
    for (const [label, files, dirs] of [
      ['wrapper without a manifest', ['bundle/skills/s/SKILL.md', 'bundle/content/a.md'], []],
      ['junk manifest first', ['__MACOSX/manifest.json', 'outer/addon/manifest.json', 'outer/addon/skills/s/SKILL.md'], []],
      ['dotted shadow manifest', ['shadow\\.\\.\\manifest.json', 'outer/addon/manifest.json', 'outer/addon/agents/a/config.toml'], []],
      ['trailing separator manifest', ['manifest.json\\', 'addon/manifest.json', 'addon/skills/s/SKILL.md'], []],
      ['bare top-level file', ['manifest.json', 'Skills'], []],
      ['legacy dot segment', ['manifest.json', 'assets/tangu-plugins\\.'], []],
      ['legacy dot segment (folder)', ['manifest.json'], ['assets/tangu-plugins/./']],
    ] as Array<[string, string[], string[]]>) expect(C.packageHasEngineHalf(files, dirs), label).toBe(true)
    expect(C.packageHasEngineHalf(['manifest.json', 'content/skills/a.md', 'content/agents/b.md', 'notes/skills.md'])).toBe(false)
    expect(await verdictOf(await contentZip({ 'content/skills/a.md': 'a', 'content/agents/b.md': 'b' }))).toBe('ok')
    // root 写错了,但包里有引擎那一半:带代码(拒的原因说带代码)
    expect(await verdictOf(await contentZip({ 'tangu-plugins/x/tangu-plugin.json': '{}' }, { content: { root: '..' } }))).toBe('code')
    expect(await verdictOf(await contentZip({}, { extends: [{ id: 'alpha' }, { id: 'gamma' }] }))).toBe('two_bases')
    // 不是内容拓展:没写 extends / 没写 content / 清单读不出 / 没有清单
    expect(await verdictOf(await contentZip({}, { extends: undefined }))).toBe('not_content')
    expect(await verdictOf(await contentZip({}, { content: undefined }))).toBe('not_content')
    expect(await verdictOf(await zipOf({ 'manifest.json': '{ not json', 'content/a.md': 'a' }))).toBe('not_content')
    expect(await verdictOf(await zipOf({ 'content/a.md': 'a' }))).toBe('not_content')
  })
})

describe('central directory: malformed or ambiguous archives (the server cases) never install', () => {
  const files: Array<[string, string]> = [['manifest.json', JSON.stringify(MANIFEST)], ['content/a.md', 'a'], ['content/b.md', 'b']]
  const good = storedZip(files)
  const eocdAt = (z: Buffer) => z.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const cdStart = (z: Buffer) => z.readUInt32LE(eocdAt(z) + 16)
  const patch = (fn: (z: Buffer) => void) => { const z = Buffer.from(good); fn(z); return z }
  const cases: Record<string, Buffer> = {
    'truncated file': good.subarray(0, Math.floor(good.length / 2)),
    'truncated directory': (() => { const e = eocdAt(good); const lastCen = good.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), e); return Buffer.concat([good.subarray(0, lastCen), good.subarray(e)]) })(),
    'count says more': storedZip(files, files.length + 1),
    'count says fewer': storedZip(files, files.length - 1),
    'zip64 count': patch((z) => { z.writeUInt16LE(0xffff, eocdAt(z) + 8); z.writeUInt16LE(0xffff, eocdAt(z) + 10) }),
    'zip64 locator': (() => { const e = eocdAt(good); const loc = Buffer.alloc(20); loc.writeUInt32LE(0x07064b50, 0); return Buffer.concat([good.subarray(0, e), loc, good.subarray(e)]) })(),
    'huge count': storedZip(files, 0xfffe),
    'fake end record in the comment': (() => { const fake = Buffer.from(good.subarray(eocdAt(good), eocdAt(good) + 22)); fake.writeUInt16LE(0, 20); return storedZip(files, files.length, fake) })(),
    'trailing bytes': Buffer.concat([good, Buffer.from('junk')]),
    'name length out of bounds': patch((z) => { const e = eocdAt(z); const lastCen = z.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), e); z.writeUInt16LE(0xffff, lastCen + 28) }),
    'directory overlaps the end record': patch((z) => { z.writeUInt32LE(cdStart(z) + 64, eocdAt(z) + 16) }),
    'directory size says less': patch((z) => { z.writeUInt32LE(z.readUInt32LE(eocdAt(z) + 12) - 10, eocdAt(z) + 12) }),
    'multi-disk': patch((z) => { z.writeUInt16LE(1, eocdAt(z) + 4); z.writeUInt16LE(1, eocdAt(z) + 6) }),
    'records on this disk differ': patch((z) => { z.writeUInt16LE(files.length - 1, eocdAt(z) + 8) }),
    'directory runs over the end record': (() => {
      const k = 8
      const z = storedZip(files, files.length, Buffer.alloc(k))
      const e = eocdAt(z)
      const lastCen = z.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), e)
      z.writeUInt16LE(22 + k, lastCen + 32)
      z.writeUInt32LE(z.length - z.readUInt32LE(e + 16), e + 12)
      return z
    })(),
    'exactly 0xFFFF records without zip64': storedZip([['manifest.json', JSON.stringify(MANIFEST)], ...Array.from({ length: 0xfffe }, (_, i): [string, string] => [`content/c/${i}`, ''])]),
    'gap before the end record': (() => { const e = eocdAt(good); return Buffer.concat([good.subarray(0, e), Buffer.alloc(16), good.subarray(e)]) })(),
    'padding inside the directory': (() => { const e = eocdAt(good); const z = Buffer.concat([good.subarray(0, e), Buffer.alloc(16), good.subarray(e)]); z.writeUInt32LE(z.readUInt32LE(e + 16 + 12) + 16, e + 16 + 12); return z })(),
    'two consistent end records': (() => {
      const z0 = storedZip(files, files.length, Buffer.alloc(22))
      const e = eocdAt(z0.subarray(0, z0.length - 22))
      const lastCen = z0.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), e)
      z0.writeUInt16LE(22, e + 20)
      const fake = Buffer.from(z0.subarray(e, e + 22))
      fake.writeUInt16LE(0, 20); fake.writeUInt32LE(z0.readUInt32LE(e + 12) + 22, 12)
      fake.copy(z0, e + 22)
      z0.writeUInt16LE(22, lastCen + 32)
      return z0
    })(),
    'zip64 locator inside the directory': (() => { const ex = Buffer.alloc(20); ex.writeUInt32LE(0x07064b50, 0); return storedZip([...files.slice(0, -1), [...files[files.length - 1], ex] as [string, string, Buffer]]) })(),
    'end-record signature in the last bytes': storedZip(files, files.length, Buffer.from('xxPK\x05\x06zz', 'latin1')),
    'encrypted entry': patch((z) => { const c = z.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); z.writeUInt16LE(z.readUInt16LE(c + 8) | 1, c + 8) }),
    'unicode path extra field': (() => {
      const up = Buffer.alloc(4 + 5 + 7); up.writeUInt16LE(0x7075, 0); up.writeUInt16LE(12, 2); up.writeUInt8(1, 4); Buffer.from('content/a.md'.slice(0, 7)).copy(up, 9)
      const z = storedZip([['manifest.json', JSON.stringify(MANIFEST)], ['content/a.md', 'a', up], ['content/b.md', 'b']])
      const c = z.indexOf(Buffer.from('content/a.md'), z.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))) - 46; z.writeUInt16LE(0, c + 8); return z
    })(),
    'local name differs': patch((z) => { z[30 + 'manifest'.length] = 'X'.charCodeAt(0) }),
    'directory attribute on a file name': patch((z) => { const c = z.indexOf(Buffer.from('content/a.md'), z.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))) - 46; z.writeUInt32LE(0x10, c + 38) }),
    'name is not UTF-8': patch((z) => { for (let at = z.indexOf(Buffer.from('content/b.md')); at >= 0; at = z.indexOf(Buffer.from('content/b.md'), at + 1)) z[at + 8] = 0xff }),
    'name too long': storedZip([['manifest.json', JSON.stringify(MANIFEST)], [`content/${'n'.repeat(5000)}.md`, 'x']]),
    'not a zip': Buffer.from('PK\x05\x06 hello'),
    'empty': Buffer.alloc(0),
  }
  it('the clean one installs (the cases below differ from it in one thing each)', async () => {
    expect(rawZipNames(good)).toEqual(['manifest.json', 'content/a.md', 'content/b.md'])
    expect(zipRecordsCheck(good)).toEqual({ state: 'ok' })
    expect(await verdictOf(good)).toBe('ok')
  })
  it.each(Object.keys(cases))('%s → refused, nothing to copy', async (name) => {
    const z = cases[name]
    expect(rawZipNames(z)).toBeNull()
    expect(zipRecordsCheck(z)).toEqual({ state: 'unreadable' })
    const v = await read(z)
    expect(v.ok).toBe(false)
    expect('files' in v).toBe(false)
  }, 30_000)

  it('whatever the raw reader accepts, JSZip reads the same records (UTF-8 names, folders, random corruption)', async () => {
    const jszipNames = async (z: Buffer) => { try { return Object.values((await JSZip.loadAsync(z)).files).map((f) => (f as unknown as { unsafeOriginalName?: string }).unsafeOriginalName ?? f.name) } catch { return null } }
    const samples: Buffer[] = [
      storedZip([['manifest.json', JSON.stringify(MANIFEST)], ['content/笔记 一.md', 'a'], ['content/sub/', ''], ['content/sub/b.md', 'b']]),
      await contentZip({ 'content/日本語.txt': 'x', 'content/deep/a/b.md': 'y' }),
      await zipOf({ 'manifest.json': '{}', 'main.js': 'x', 'assets/a.png': Buffer.alloc(64) }),
    ]
    for (const z of samples) {
      const raw = rawZipNames(z)
      expect(raw).not.toBeNull()
      expect([...raw!].sort()).toEqual([...(await jszipNames(z))!].sort())
      expect(zipRecordsCheck(z)).toEqual({ state: 'ok' })
    }
    expect(zipRecordsCheck(storedZip([['content/a.md', 'a'], ['content/./a.md', 'b']])).state).toBe('duplicate')
    expect(zipRecordsCheck(storedZip([['content/a.md', 'a'], ['content//a.md', 'b']])).state).toBe('duplicate')
    let seed = 7
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) >>> 0; return seed % n }
    let accepted = 0
    for (let i = 0; i < 1500; i++) {
      const base = samples[i % samples.length]
      const z = Buffer.from(base)
      for (let k = 1 + rnd(2); k > 0; k--) z[rnd(z.length)] = rnd(256)
      const raw = rawZipNames(z)
      if (!raw) continue
      accepted++
      const seen = await jszipNames(z)
      if (seen) expect([...raw].sort(), `mutation ${i}`).toEqual([...seen].sort())
    }
    expect(accepted).toBeGreaterThan(100)
  }, 60_000)
})

describe('targetProblems: what would break once the files are in this vault', () => {
  it('Windows reserved names are refused on every system (the vault syncs to other devices)', () => {
    const t = { vaultRoot: '/v', folder: 'Plugins/market-x', platform: 'darwin' as const }
    expect(C.targetProblems(['a/CON.md', 'nul', 'com1.txt', 'Lpt9.md', 'COM¹.md', 'ok/console.md', 'aux2.md', 'prn/x.md'], t).map((p) => `${p.path}:${p.reason}`))
      .toEqual(['a/CON.md:reserved', 'nul:reserved', 'com1.txt:reserved', 'Lpt9.md:reserved', 'COM¹.md:reserved', 'prn/x.md:reserved'])
    expect(C.targetProblems(['CONOUT$/notes.md', 'conin$.md', 'console.md'], t).map((p) => `${p.path}:${p.reason}`)).toEqual(['CONOUT$/notes.md:reserved', 'conin$.md:reserved'])
  })
  it('path length is judged for this system: Windows 259 characters for the whole path; elsewhere 1023 bytes; any segment 255 bytes', () => {
    const rel = `${'d'.repeat(100)}/${'f'.repeat(90)}.md`
    expect(C.targetProblems([rel], { vaultRoot: 'C:\\Users\\someone\\Vault', folder: 'Plugins/market-0b7c1f9e-4d2a-4c3b-9e8f-1a2b3c4d5e6f', platform: 'win32' })).toEqual([{ path: rel, reason: 'too_long_here' }])
    expect(C.targetProblems([rel], { vaultRoot: '/Users/someone/Vault', folder: 'Plugins/market-0b7c1f9e-4d2a-4c3b-9e8f-1a2b3c4d5e6f', platform: 'darwin' })).toEqual([])
    expect(C.targetProblems(['a.md'], { vaultRoot: `/${'v'.repeat(1020)}`, folder: 'P', platform: 'linux' })).toEqual([{ path: 'a.md', reason: 'too_long_here' }])
    expect(C.targetProblems([`${'語'.repeat(90)}.md`], { vaultRoot: '/v', folder: 'P', platform: 'darwin' })).toEqual([{ path: `${'語'.repeat(90)}.md`, reason: 'too_long_here' }])
  })
  it('the destination folder itself: a reserved segment is refused; the staging folder (longer leaf) counts for length', () => {
    expect(C.targetProblems(['a.md'], { vaultRoot: '/v', folder: 'CON', platform: 'darwin' })).toEqual([{ path: 'CON', reason: 'reserved' }])
    expect(C.targetProblems(['a.md'], { vaultRoot: '/v', folder: 'Notes/aux.txt/x', platform: 'linux' })).toEqual([{ path: 'Notes/aux.txt/x', reason: 'reserved' }])
    const folder = `P/${'f'.repeat(230)}`
    expect(C.targetProblems(['a.md'], { vaultRoot: '/v', folder, platform: 'darwin' })).toEqual([])
    expect(C.targetProblems(['a.md'], { vaultRoot: '/v', folder, platform: 'darwin', leafExtra: 40 })).toEqual([{ path: 'a.md', reason: 'too_long_here' }])
  })
})
