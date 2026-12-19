import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { beforeEach } from 'vitest'
import { clearDesktopWidgetSnapshot, MAX_ITEMS, mergeItems, parseAppexInfo, publishDesktopWidgets, readPlacedWidgets, resetDesktopWidgetMemory, sanitizeCatalog, sanitizeItem, sanitizeSnapshot, widgetBundlePaths, writeDesktopWidgetSnapshot, writeFileAtomic, type DesktopWidgetDeps } from './desktopWidget'

const EXEC = '/Applications/Forsion.app/Contents/MacOS/Forsion'
const PLIST = '/Applications/Forsion.app/Contents/PlugIns/ForsionWidget.appex/Contents/Info.plist'
const HELPER = '/Applications/Forsion.app/Contents/MacOS/forsion-widget-helper'
const INFO = `<plist><dict>
<key>CFBundleIdentifier</key><string>com.forsion.tangu-desktop2.widget</string>
<key>ForsionAppGroup</key><string>F3DBC75233.com.forsion.tangu-desktop2</string>
</dict></plist>`
const CONTAINER = '/Users/u/Library/Containers/com.forsion.tangu-desktop2.widget/Data'

const STATE = '/u/state/desktop-widget-state.json'

function fakeDeps(over: { helperWrite?: boolean; helperWriteFor?: Record<string, boolean>; helperReload?: boolean; containerExists?: boolean; writeThrows?: boolean; writeThrowsFor?: string; plist?: string | null; platform?: NodeJS.Platform; files?: Record<string, string>; mirrorThrows?: boolean; placedOut?: string | null } = {}) {
  const calls: { helper: string; args: string[]; stdin?: string }[] = []
  const writes: { p: string; data: string }[] = []
  const logs: string[] = []
  const files: Record<string, string> = { ...(over.files ?? {}) }
  const deps: DesktopWidgetDeps = {
    platform: over.platform ?? 'darwin',
    execPath: EXEC,
    home: '/Users/u',
    stateDir: '/u/state',
    readFile: (p) => (p === PLIST ? (over.plist === undefined ? INFO : over.plist) : null),
    readExisting: (p) => {
      if (p === STATE && over.mirrorThrows) throw new Error('EIO')
      return files[p] ?? null
    },
    isDir: (p) => p === CONTAINER && (over.containerExists ?? true),
    writeFileAtomic: (p, data) => {
      if (over.writeThrows || (over.writeThrowsFor && p.endsWith(over.writeThrowsFor))) throw new Error('EACCES')
      writes.push({ p, data })
      files[p] = data
    },
    runHelper: async (helper, args, stdin) => {
      calls.push({ helper, args, stdin })
      if (args[0] !== 'write') return over.helperReload ?? true
      return over.helperWriteFor?.[args[1] ?? 'legacy'] ?? over.helperWrite ?? true
    },
    runHelperOutput: async (helper, args) => { calls.push({ helper, args }); return over.placedOut === undefined ? '[]' : over.placedOut },
    log: (m) => logs.push(m),
  }
  return { deps, calls, writes, logs, files }
}

describe('sanitizeSnapshot', () => {
  const now = new Date('2026-12-19T12:00:00Z')
  it('只留白名单字段,行压空白、丢空行与非字符串,最多 10 行', () => {
    const got = sanitizeSnapshot({ title: '  今日 ', lines: ['a\n b', '', 3, '  ', ...Array(20).fill('x')], body: '笔记正文', token: 's' }, now)
    expect(got).toEqual({ title: '今日', lines: ['a b', ...Array(9).fill('x')], updatedAt: now.toISOString() })
  })
  it('widgetId 按 deep link 白形态收,非法的丢掉', () => {
    expect(sanitizeSnapshot({ lines: [], widgetId: 'w_abc-1' }, now)?.widgetId).toBe('w_abc-1')
    expect(sanitizeSnapshot({ lines: [], widgetId: '../x' }, now)?.widgetId).toBeUndefined()
    expect(sanitizeSnapshot({ lines: [], widgetId: 'x'.repeat(129) }, now)?.widgetId).toBeUndefined()
    expect(sanitizeSnapshot({ lines: [], widgetId: 'plugin:forsion-calendar/todo' }, now)?.widgetId).toBe('plugin:forsion-calendar/todo')
    expect(sanitizeSnapshot({ lines: [], widgetId: 'a/b/c' }, now)?.widgetId).toBeUndefined()
  })
  it('按码点截断,不留半个 emoji;落单代理项丢掉', () => {
    const line = 'a'.repeat(199) + '🙂🙂'
    const got = sanitizeSnapshot({ lines: [line, 'x\uD800y'] }, now)!.lines
    expect(Array.from(got[0]).length).toBe(200)
    expect(got[0].endsWith('🙂')).toBe(true)
    expect(got[1]).toBe('xy')
    expect(() => JSON.parse(JSON.stringify(got))).not.toThrow()
  })
  it('updatedAt 只认过去的合法时间,将来 / 非法 → 现在', () => {
    expect(sanitizeSnapshot({ lines: [], updatedAt: '2026-12-19T05:00:00Z' }, now)?.updatedAt).toBe('2026-12-19T05:00:00.000Z')
    expect(sanitizeSnapshot({ lines: [], updatedAt: '2027-01-01T00:00:00Z' }, now)?.updatedAt).toBe(now.toISOString())
    expect(sanitizeSnapshot({ lines: [], updatedAt: 'nope' }, now)?.updatedAt).toBe(now.toISOString())
  })
  it('不是对象 / 没有 lines 数组 → null', () => {
    expect(sanitizeSnapshot(null)).toBeNull()
    expect(sanitizeSnapshot([])).toBeNull()
    expect(sanitizeSnapshot({ lines: 'a' })).toBeNull()
  })
})

describe('路径与 Info.plist', () => {
  it('扩展和助手相对主程序找', () => {
    expect(widgetBundlePaths(EXEC)).toEqual({ infoPlist: PLIST, helper: HELPER })
  })
  it('取扩展 id,缺了 / 形态不对就 null', () => {
    expect(parseAppexInfo(INFO)).toEqual({ extId: 'com.forsion.tangu-desktop2.widget' })
    expect(parseAppexInfo('<key>ForsionAppGroup</key><string>a.b</string>')).toBeNull()
    expect(parseAppexInfo('<key>CFBundleIdentifier</key><string>../x</string>')).toBeNull()
  })
  it('writeFileAtomic:替换内容,不留临时文件', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-'))
    const f = path.join(dir, 'widget-snapshot.json')
    fs.writeFileSync(f, 'old')
    writeFileAtomic(f, 'new')
    expect(fs.readFileSync(f, 'utf8')).toBe('new')
    expect(fs.readdirSync(dir)).toEqual(['widget-snapshot.json'])
    fs.rmSync(dir, { recursive: true })
  })
})

describe('writeDesktopWidgetSnapshot', () => {
  it('group 与扩展容器都写(扩展取新的那份),再 reload;助手不收调用方给的 group', async () => {
    const f = fakeDeps()
    expect(await writeDesktopWidgetSnapshot({ lines: ['a'], secret: 'x' }, f.deps)).toEqual({ ok: true, via: 'both' })
    expect(f.calls.map((c) => c.args)).toEqual([['write'], ['reload']])
    expect(f.calls[0].helper).toBe(HELPER)
    expect(JSON.parse(f.calls[0].stdin!)).not.toHaveProperty('secret')
    expect(f.writes.map((w) => w.p)).toEqual([CONTAINER + '/widget-snapshot.json'])
  })
  it('助手成功、扩展容器还没有 → 只算 group', async () => {
    const f = fakeDeps({ containerExists: false })
    expect(await writeDesktopWidgetSnapshot({ lines: ['a'] }, f.deps)).toEqual({ ok: true, via: 'group' })
    expect(f.writes).toEqual([])
  })
  it('助手失败(ad-hoc)→ 只写扩展自身容器,再 reload', async () => {
    const f = fakeDeps({ helperWrite: false })
    expect(await writeDesktopWidgetSnapshot({ lines: ['a'] }, f.deps)).toEqual({ ok: true, via: 'container' })
    expect(f.calls.at(-1)!.args).toEqual(['reload'])
  })
  it('助手失败且扩展容器还不存在 → 跳过记日志,不造目录、不 reload', async () => {
    const f = fakeDeps({ helperWrite: false, containerExists: false })
    expect(await writeDesktopWidgetSnapshot({ lines: ['a'] }, f.deps)).toEqual({ ok: false, reason: 'container-missing' })
    expect(f.writes).toEqual([])
    expect(f.calls.map((c) => c.args[0])).toEqual(['write'])
    expect(f.logs.length).toBe(1)
  })
  it('两处都写失败 → 报失败,不 reload', async () => {
    const f = fakeDeps({ helperWrite: false, writeThrows: true })
    expect(await writeDesktopWidgetSnapshot({ lines: ['a'] }, f.deps)).toEqual({ ok: false, reason: 'write-failed' })
    expect(f.calls.map((c) => c.args[0])).toEqual(['write'])
  })
  it('非 mac / 包里没有扩展 / 快照不合形 → 什么都不跑', async () => {
    for (const [over, reason] of [[{ platform: 'win32' as const }, 'platform'], [{ plist: null }, 'not-bundled']] as const) {
      const f = fakeDeps(over)
      expect(await writeDesktopWidgetSnapshot({ lines: ['a'] }, f.deps)).toEqual({ ok: false, reason })
      expect(f.calls).toEqual([])
    }
    const f = fakeDeps()
    expect(await writeDesktopWidgetSnapshot({ nope: 1 }, f.deps)).toEqual({ ok: false, reason: 'bad-snapshot' })
    expect(f.calls).toEqual([])
  })
  it('reload 失败只记日志,写入结果照报成功', async () => {
    const f = fakeDeps({ helperReload: false, containerExists: false })
    expect(await writeDesktopWidgetSnapshot({ lines: ['a'] }, f.deps)).toEqual({ ok: true, via: 'group' })
    expect(f.logs.length).toBe(1)
  })
  it('写的过程中连来几份:中间的作废,只写最新那份', async () => {
    const f = fakeDeps({ containerExists: false })
    const first = writeDesktopWidgetSnapshot({ lines: ['1'] }, f.deps)
    const second = writeDesktopWidgetSnapshot({ lines: ['2'] }, f.deps)
    const third = writeDesktopWidgetSnapshot({ lines: ['3'] }, f.deps)
    expect(await second).toEqual({ ok: false, reason: 'superseded' })
    expect(await first).toEqual({ ok: true, via: 'group' })
    expect(await third).toEqual({ ok: true, via: 'group' })
    expect(f.calls.filter((c) => c.args[0] === 'write').map((c) => JSON.parse(c.stdin!).lines)).toEqual([['1'], ['3']])
  })
  it('清空 = 旧快照写空的,各组件快照也清空', async () => {
    const f = fakeDeps({ containerExists: false, files: { [STATE]: JSON.stringify({ items: { 'builtin:tasks': { layout: 'list', layoutVersion: 1, title: 'A', updatedAt: '2026-12-19T00:00:00.000Z', rows: [{ title: 'x' }] } } }) } })
    expect((await clearDesktopWidgetSnapshot(f.deps)).ok).toBe(true)
    expect(JSON.parse(f.calls[0].stdin!).lines).toEqual([])
    const snaps = f.calls.find((c) => c.args[1] === 'snapshots')!
    expect(JSON.parse(snaps.stdin!).items).toEqual({})
    expect(JSON.parse(f.files[STATE]).items).toEqual({})
  })
})

describe('v2 组件快照', () => {
  const now = new Date('2026-12-19T12:00:00Z')
  beforeEach(() => resetDesktopWidgetMemory())

  it('sanitizeItem:只留纯文字字段,缩略图丢掉,url 只留 forsion://', () => {
    const got = sanitizeItem({ layout: 'item', title: '示例组件', head: '帖子', text: '正文', thumb: 'data:image/png;base64,AAAA', url: 'https://x.test', secret: 1 }, now)!
    expect(got).toEqual({ layout: 'item', layoutVersion: 1, title: '示例组件', head: '帖子', text: '正文', updatedAt: now.toISOString() })
    expect(sanitizeItem({ layout: 'stat', title: 'T', value: 12, label: '篇', url: 'forsion://note/a' }, now)).toMatchObject({ value: '12', url: 'forsion://note/a' })
    const list = sanitizeItem({ layout: 'list', title: 'L', rows: Array.from({ length: 12 }, (_, i) => ({ title: `r${i}`, url: 'javascript:x', icon: 'i' })) }, now)!
    expect(list.rows!.length).toBe(8)
    expect(list.count).toBe(12)
    expect(list.rows![0]).toEqual({ title: 'r0' })
  })
  it('sanitizeItem:private 只留标题和条数;认不出的版式记成 unsupported', () => {
    expect(sanitizeItem({ layout: 'list', title: '私密', private: true, rows: [{ title: 'a' }, { title: 'b' }], footer: 'f' }, now))
      .toEqual({ layout: 'list', layoutVersion: 1, title: '私密', private: true, count: 2, updatedAt: now.toISOString() })
    expect(sanitizeItem({ layout: 'item', title: '私密', private: true, head: '不该出现', text: '不该出现' }, now))
      .toEqual({ layout: 'item', layoutVersion: 1, title: '私密', private: true, updatedAt: now.toISOString() })
    expect(sanitizeItem({ layout: 'grid', title: 'G', cells: [1] }, now)).toEqual({ layout: 'unsupported', layoutVersion: 1, title: 'G', updatedAt: now.toISOString() })
    expect(sanitizeItem({ layout: 'stat', layoutVersion: 3, title: 'S' }, now)?.layoutVersion).toBe(3)
    expect(sanitizeItem({ title: 'x' }, now)).toBeNull()
  })
  it('mergeItems:取数失败(null)留上一份,没提到的也留着,最多 16 份、这次提到的优先', () => {
    const old = (t: string) => ({ layout: 'stat' as const, layoutVersion: 1, title: t, updatedAt: '2026-12-01T00:00:00.000Z', value: '1' })
    const prev = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`builtin:o${i}`, old(`o${i}`)]))
    prev['builtin:tasks'] = old('tasks')
    const got = mergeItems(prev, { 'builtin:tasks': null, 'builtin:week': { layout: 'list', title: 'W', rows: [] } }, now)!
    expect(Object.keys(got).length).toBe(MAX_ITEMS)
    expect(got['builtin:tasks'].title).toBe('tasks')
    expect(got['builtin:week'].title).toBe('W')
  })
  it('mergeItems:上一份读不到 + 有取数失败 → null(整份不写);没失败就只用这次的', () => {
    expect(mergeItems(null, { a: null, b: { layout: 'stat', title: 'B' } }, now)).toBeNull()
    expect(Object.keys(mergeItems(null, { b: { layout: 'stat', title: 'B' } }, now)!)).toEqual(['b'])
  })
  it('sanitizeCatalog:键不合规的丢,空组丢,语言只认 zh / en', () => {
    const got = sanitizeCatalog({ lang: 'en', groups: [{ id: 'builtin', name: 'Built-in', entries: [{ key: 'builtin:tasks', name: 'Today' }, { key: '../x', name: 'bad' }] }, { id: 'p', name: 'P', entries: [] }] }, now)!
    expect(got.groups).toEqual([{ id: 'builtin', name: 'Built-in', entries: [{ key: 'builtin:tasks', name: 'Today' }] }])
    expect(got.lang).toBe('en')
    expect(sanitizeCatalog([], now)).toBeNull()
  })

  it('publish:三份各写各的,旧文件仍是今日待办;某份失败不连坐;最后只 reload 一次', async () => {
    const f = fakeDeps({ helperWriteFor: { catalog: false }, containerExists: false })
    const r = await publishDesktopWidgets({
      legacy: { title: '今日待办', lines: ['a'] },
      items: { 'builtin:tasks': { layout: 'list', title: '今日待办', rows: [{ title: 'a' }] } },
      catalog: { lang: 'zh', groups: [{ id: 'builtin', name: '内置', entries: [{ key: 'builtin:tasks', name: '今日待办' }] }] },
    }, f.deps)
    expect(r.ok).toBe(true)
    expect(r.legacy).toEqual({ ok: true, via: 'group' })
    expect(r.snapshots).toEqual({ ok: true, via: 'group' })
    expect(r.catalog).toEqual({ ok: false, reason: 'container-missing' })
    expect(f.calls.map((c) => c.args.join(' '))).toEqual(['write', 'write snapshots', 'write catalog', 'reload'])
    expect(JSON.parse(f.calls[0].stdin!).lines).toEqual(['a'])
    const v2 = JSON.parse(f.calls[1].stdin!)
    expect(v2.v).toBe(2)
    expect(v2.items['builtin:tasks'].rows).toEqual([{ title: 'a' }])
  })
  it('publish:旧文件写失败不影响 v2(扩展容器写各自的文件)', async () => {
    const f = fakeDeps({ helperWrite: false, writeThrowsFor: 'widget-snapshot.json' })
    const r = await publishDesktopWidgets({ legacy: { lines: ['a'] }, items: { 'builtin:tasks': { layout: 'list', title: 'T', rows: [] } } }, f.deps)
    expect(r.legacy).toEqual({ ok: false, reason: 'write-failed' })
    expect(r.snapshots).toEqual({ ok: true, via: 'container' })
    expect(f.writes.map((w) => w.p)).toContain(CONTAINER + '/widget-snapshots.json')
  })
  it('publish:取数失败的组件留上一份(从镜像读)', async () => {
    const f = fakeDeps({ containerExists: false })
    await publishDesktopWidgets({ items: { 'pw:demo/posts~e30': { layout: 'stat', title: '发帖数', value: 12, label: '篇' } } }, f.deps)
    await publishDesktopWidgets({ items: { 'pw:demo/posts~e30': null, 'builtin:tasks': { layout: 'list', title: 'T', rows: [] } } }, f.deps)
    const v2 = JSON.parse(f.calls.filter((c) => c.args[1] === 'snapshots').at(-1)!.stdin!)
    expect(v2.items['pw:demo/posts~e30'].value).toBe('12')
    expect(Object.keys(v2.items)).toEqual(['pw:demo/posts~e30', 'builtin:tasks'])
  })
  it('publish:镜像读不到 + 有取数失败 → 各组件快照这次不写,旧文件照写', async () => {
    const f = fakeDeps({ mirrorThrows: true, containerExists: false })
    const r = await publishDesktopWidgets({ legacy: { lines: ['a'] }, items: { 'pw:demo/posts~e30': null } }, f.deps)
    expect(r.snapshots).toEqual({ ok: false, reason: 'write-failed' })
    expect(r.legacy?.ok).toBe(true)
    expect(f.calls.some((c) => c.args[1] === 'snapshots')).toBe(false)
  })
  it('publish:换账号(reset)不带上一个账号的组件', async () => {
    const f = fakeDeps({ containerExists: false })
    await publishDesktopWidgets({ items: { 'pw:demo/posts~e30': { layout: 'item', title: 'A', head: '上一个账号的帖子' } } }, f.deps)
    await publishDesktopWidgets({ reset: true, items: {}, legacy: { lines: [] } }, f.deps)
    const v2 = JSON.parse(f.calls.filter((c) => c.args[1] === 'snapshots').at(-1)!.stdin!)
    expect(v2.items).toEqual({})
    expect(f.files[STATE]).not.toContain('上一个账号')
  })

  it('publish:排着的清空被后来的一次顶掉 → 后来那次照样先清,不带上一个账号的组件', async () => {
    const f = fakeDeps({ containerExists: false })
    await publishDesktopWidgets({ items: { 'pw:demo/posts~e30': { layout: 'item', title: 'A', head: '上一个账号的帖子' } } }, f.deps)
    const running = publishDesktopWidgets({ items: { 'builtin:week': { layout: 'list', title: 'W', rows: [] } } }, f.deps)
    const reset = clearDesktopWidgetSnapshot(f.deps)
    const next = publishDesktopWidgets({ items: { 'builtin:tasks': { layout: 'list', title: 'T', rows: [] } } }, f.deps)
    await running
    expect((await reset).reason).toBe('superseded')
    expect((await next).ok).toBe(true)
    const v2 = JSON.parse(f.calls.filter((c) => c.args[1] === 'snapshots').at(-1)!.stdin!)
    expect(Object.keys(v2.items)).toEqual(['builtin:tasks'])
    expect(f.files[STATE]).not.toContain('上一个账号')
  })
  it('体积上限:各组件快照 / 清单超了从后往前丢,不超助手的 stdin 上限', () => {
    const big = (i: number) => ({ layout: 'list', title: `t${i}`, rows: Array.from({ length: 8 }, () => ({ title: '字'.repeat(200), time: '字'.repeat(24), meta: '字'.repeat(40), url: 'forsion://note/' + 'a'.repeat(490) })) })
    const fresh = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`pw:demo/w${i}~${'A'.repeat(1500)}`, big(i)]))
    const got = mergeItems({}, fresh, now)!
    expect(Buffer.byteLength(JSON.stringify({ v: 2, updatedAt: now.toISOString(), items: got }))).toBeLessThanOrEqual(240 * 1024)
    expect(Object.keys(got)[0]).toBe(Object.keys(fresh)[0])
    const cat = sanitizeCatalog({ groups: [{ id: 'g', name: 'G', entries: Array.from({ length: 120 }, (_, i) => ({ key: `pw:demo/w${i}~${'A'.repeat(1590)}`, name: '字'.repeat(80) })) }] }, now)!
    expect(Buffer.byteLength(JSON.stringify(cat))).toBeLessThanOrEqual(240 * 1024)
  })
  it('镜像往返不缩 count(存下的是截过的 8 行)', () => {
    const it8 = sanitizeItem({ layout: 'list', title: 'L', rows: Array.from({ length: 12 }, (_, i) => ({ title: `r${i}` })) }, now)!
    expect(sanitizeItem(it8, now)!.count).toBe(12)
  })
  it('placed:读到就用;读不到 = 不知道,回上一次已知的(不当成一个都没放)', async () => {
    const ok = fakeDeps({ placedOut: '[{"key":"pw:demo/posts~e30","family":"m"},{"key":"../x","family":"s"}]', containerExists: false })
    expect(await readPlacedWidgets(ok.deps)).toEqual({ known: true, placed: [{ key: 'pw:demo/posts~e30', family: 'm' }] })
    // 发布时随镜像落盘;重启(内存清掉)后助手读不到 → 认镜像里那份
    await publishDesktopWidgets({ items: {} }, ok.deps)
    resetDesktopWidgetMemory()
    const bad = fakeDeps({ placedOut: null, files: ok.files })
    expect(await readPlacedWidgets(bad.deps)).toEqual({ known: false, placed: [{ key: 'pw:demo/posts~e30', family: 'm' }] })
    const garbage = fakeDeps({ placedOut: 'not json', files: ok.files })
    expect((await readPlacedWidgets(garbage.deps)).known).toBe(false)
    expect(await readPlacedWidgets(fakeDeps({ placedOut: '[]' }).deps)).toEqual({ known: true, placed: [] })
  })
})
