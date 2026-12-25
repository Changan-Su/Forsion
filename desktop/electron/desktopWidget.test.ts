import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { beforeEach } from 'vitest'
import { clearDesktopWidgetSnapshot, clearLeftovers, CLEAR_MARK_FILE, MAX_ITEMS, runHelperProcess, scopeTag, stripPrivate, mergeItems, parseAppexInfo, publishDesktopWidgets, readPlacedWidgets, resetDesktopWidgetMemory, sanitizeCatalog, sanitizeItem, sanitizeSnapshot, widgetBundlePaths, writeDesktopWidgetSnapshot, writeFileAtomic, type DesktopWidgetDeps } from './desktopWidget'

const EXEC = '/Applications/Forsion.app/Contents/MacOS/Forsion'
const PLIST = '/Applications/Forsion.app/Contents/PlugIns/ForsionWidget.appex/Contents/Info.plist'
const HELPER = '/Applications/Forsion.app/Contents/MacOS/forsion-widget-helper'
const INFO = `<plist><dict>
<key>CFBundleIdentifier</key><string>com.forsion.tangu-desktop2.widget</string>
<key>ForsionAppGroup</key><string>F3DBC75233.com.forsion.tangu-desktop2</string>
</dict></plist>`
const CONTAINER = '/Users/u/Library/Containers/com.forsion.tangu-desktop2.widget/Data'

const STATE = '/u/state/desktop-widget-state.json'
const MARK = '/u/state/' + CLEAR_MARK_FILE
const SCOPE = { account: 'acct-1', vault: '/v/a' }
const SCOPE_B = { account: 'acct-2', vault: '/v/a' }
const K = 'pwh:demo/posts~' + 'a'.repeat(32)
const lastStdin = (calls: { args: string[]; stdin?: string }[], what: string) => JSON.parse(calls.filter((c) => c.args.join(' ') === what).at(-1)!.stdin!)
beforeEach(() => resetDesktopWidgetMemory())

function fakeDeps(over: { helperWrite?: boolean; helperWriteFor?: Record<string, boolean>; helperReload?: boolean; containerExists?: boolean; writeThrows?: boolean; writeThrowsFor?: string; plist?: string | null; platform?: NodeJS.Platform; files?: Record<string, string>; mirrorThrows?: boolean; markThrows?: boolean; placedOut?: string | null } = {}) {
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
      if (p === MARK && over.markThrows) throw new Error('EIO')
      return files[p] ?? null
    },
    isDir: (p) => p === CONTAINER && (over.containerExists ?? true),
    writeFileAtomic: (p, data) => {
      if (over.writeThrows || (over.writeThrowsFor && p.endsWith(over.writeThrowsFor))) throw new Error('EACCES')
      writes.push({ p, data })
      files[p] = data
    },
    removeFile: (p) => { delete files[p] },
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
    expect(lastStdin(f.calls, 'write').lines).toEqual([])
    expect(lastStdin(f.calls, 'write current').scope).toMatch(/^x[0-9a-f]{32}$/)
    expect(f.files[MARK]).toBeUndefined()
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
      scope: SCOPE,
      legacy: { title: '今日待办', lines: ['a'] },
      items: { 'builtin:tasks': { layout: 'list', title: '今日待办', rows: [{ title: 'a' }] } },
      catalog: { lang: 'zh', groups: [{ id: 'builtin', name: '内置', entries: [{ key: 'builtin:tasks', name: '今日待办' }] }] },
    }, f.deps)
    expect(r.ok).toBe(true)
    expect(r.legacy).toEqual({ ok: true, via: 'group' })
    expect(r.snapshots).toEqual({ ok: true, via: 'group' })
    expect(r.catalog).toEqual({ ok: false, reason: 'container-missing' })
    expect(f.calls.map((c) => c.args.join(' '))).toEqual(['write current', 'write', 'write snapshots', 'write catalog', 'reload'])
    const tag = scopeTag(SCOPE)!
    expect(tag).toMatch(/^s[0-9a-f]{32}$/)
    expect(JSON.stringify(f.calls)).not.toContain('acct-1')
    expect(lastStdin(f.calls, 'write current').scope).toBe(tag)
    expect(lastStdin(f.calls, 'write')).toMatchObject({ lines: ['a'], scope: tag })
    expect(lastStdin(f.calls, 'write catalog').scope).toBe(tag)
    const v2 = lastStdin(f.calls, 'write snapshots')
    expect(v2.v).toBe(2)
    expect(v2.scope).toBe(tag)
    expect(v2.items['builtin:tasks'].rows).toEqual([{ title: 'a' }])
  })
  it('publish:旧文件写失败不影响 v2(扩展容器写各自的文件)', async () => {
    const f = fakeDeps({ helperWrite: false, writeThrowsFor: 'widget-snapshot.json' })
    const r = await publishDesktopWidgets({ scope: SCOPE, legacy: { lines: ['a'] }, items: { 'builtin:tasks': { layout: 'list', title: 'T', rows: [] } } }, f.deps)
    expect(r.legacy).toEqual({ ok: false, reason: 'write-failed' })
    expect(r.snapshots).toEqual({ ok: true, via: 'container' })
    expect(f.writes.map((w) => w.p)).toContain(CONTAINER + '/widget-snapshots.json')
  })
  it('publish:取数失败的组件留上一份(从镜像读)', async () => {
    const f = fakeDeps({ containerExists: false })
    await publishDesktopWidgets({ scope: SCOPE, items: { [K]: { layout: 'stat', title: '发帖数', value: 12, label: '篇' } } }, f.deps)
    resetDesktopWidgetMemory() // 从镜像读(不是内存那份)
    await publishDesktopWidgets({ scope: SCOPE, items: { [K]: null, 'builtin:tasks': { layout: 'list', title: 'T', rows: [] } } }, f.deps)
    const v2 = JSON.parse(f.calls.filter((c) => c.args[1] === 'snapshots').at(-1)!.stdin!)
    expect(v2.items[K].value).toBe('12')
    expect(Object.keys(v2.items)).toEqual([K, 'builtin:tasks'])
  })
  it('publish:镜像读不到 + 有取数失败 → 各组件快照这次不写,旧文件照写', async () => {
    const f = fakeDeps({ mirrorThrows: true, containerExists: false })
    const r = await publishDesktopWidgets({ scope: SCOPE, legacy: { lines: ['a'] }, items: { [K]: null } }, f.deps)
    expect(r.snapshots).toEqual({ ok: false, reason: 'write-failed' })
    expect(r.legacy?.ok).toBe(true)
    expect(f.calls.some((c) => c.args[1] === 'snapshots')).toBe(false)
  })
  it('publish:换账号(reset)不带上一个账号的组件', async () => {
    const f = fakeDeps({ containerExists: false })
    await publishDesktopWidgets({ scope: SCOPE, items: { [K]: { layout: 'item', title: 'A', head: '上一个账号的帖子' } } }, f.deps)
    await publishDesktopWidgets({ scope: SCOPE_B, reset: true, items: {}, legacy: { lines: [] } }, f.deps)
    const v2 = JSON.parse(f.calls.filter((c) => c.args[1] === 'snapshots').at(-1)!.stdin!)
    expect(v2.items).toEqual({})
    expect(f.files[STATE]).not.toContain('上一个账号')
  })

  it('publish:排着的清空被后来的一次顶掉 → 后来那次照样先清,不带上一个账号的组件', async () => {
    const f = fakeDeps({ containerExists: false })
    await publishDesktopWidgets({ scope: SCOPE, items: { [K]: { layout: 'item', title: 'A', head: '上一个账号的帖子' } } }, f.deps)
    const running = publishDesktopWidgets({ scope: SCOPE, items: { 'builtin:week': { layout: 'list', title: 'W', rows: [] } } }, f.deps)
    const reset = clearDesktopWidgetSnapshot(f.deps)
    const next = publishDesktopWidgets({ scope: SCOPE_B, items: { 'builtin:tasks': { layout: 'list', title: 'T', rows: [] } } }, f.deps)
    await running
    // 清空不作废:顶掉它的那次照样先清,清空的结果照实报
    expect((await reset).ok).toBe(true)
    expect(f.files[MARK]).toBeUndefined()
    expect((await next).ok).toBe(true)
    const v2 = JSON.parse(f.calls.filter((c) => c.args[1] === 'snapshots').at(-1)!.stdin!)
    expect(Object.keys(v2.items)).toEqual(['builtin:tasks'])
    expect(f.files[STATE]).not.toContain('上一个账号')
  })
  it('体积上限:各组件快照 / 清单超了从后往前丢,不超助手的 stdin 上限', () => {
    const big = (i: number) => ({ layout: 'list', title: `t${i}`, rows: Array.from({ length: 8 }, () => ({ title: '字'.repeat(200), time: '字'.repeat(24), meta: '字'.repeat(40), url: 'forsion://note/' + 'a'.repeat(490) })) })
    const fresh = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`pwh:demo/w${i}~${String(i).padStart(32, '0')}`, big(i)]))
    const got = mergeItems({}, fresh, now)!
    expect(Buffer.byteLength(JSON.stringify({ v: 2, updatedAt: now.toISOString(), items: got }))).toBeLessThanOrEqual(240 * 1024)
    expect(Object.keys(got)[0]).toBe(Object.keys(fresh)[0])
    const cat = sanitizeCatalog({ groups: [{ id: 'g', name: 'G', entries: Array.from({ length: 120 }, (_, i) => ({ key: `pwh:demo/w${i}~${String(i).padStart(32, '0')}`, name: '字'.repeat(80) })) }] }, now)!
    expect(Buffer.byteLength(JSON.stringify(cat))).toBeLessThanOrEqual(240 * 1024)
  })
  it('镜像往返不缩 count(存下的是截过的 8 行)', () => {
    const it8 = sanitizeItem({ layout: 'list', title: 'L', rows: Array.from({ length: 12 }, (_, i) => ({ title: `r${i}` })) }, now)!
    expect(sanitizeItem(it8, now)!.count).toBe(12)
  })
  it('placed:读到就用;读不到 = 不知道,回上一次已知的(不当成一个都没放)', async () => {
    const ok = fakeDeps({ placedOut: `[{"key":"${K}","family":"m"},{"key":"../x","family":"s"},{"key":"pw:demo/posts~e30","family":"s"}]`, containerExists: false })
    expect(await readPlacedWidgets(ok.deps)).toEqual({ known: true, placed: [{ key: K, family: 'm' }] })
    // 发布时随镜像落盘;重启(内存清掉)后助手读不到 → 认镜像里那份
    await publishDesktopWidgets({ scope: SCOPE, items: {} }, ok.deps)
    resetDesktopWidgetMemory()
    const bad = fakeDeps({ placedOut: null, files: ok.files })
    expect(await readPlacedWidgets(bad.deps)).toEqual({ known: false, placed: [{ key: K, family: 'm' }] })
    const garbage = fakeDeps({ placedOut: 'not json', files: ok.files })
    expect((await readPlacedWidgets(garbage.deps)).known).toBe(false)
    expect(await readPlacedWidgets(fakeDeps({ placedOut: '[]' }).deps)).toEqual({ known: true, placed: [] })
  })
})

describe('账号 + 库标记 / 清空 / 读失败(#1518 评审)', () => {
  const T = (title: string, head = '正文') => ({ layout: 'item', title, head })
  const v2Of = (f: ReturnType<typeof fakeDeps>) => lastStdin(f.calls, 'write snapshots')

  it('#1 标记是不可逆摘要;换账号 / 换库后第一次发布不带上一个的组件(镜像 scope 对不上 = 从头来)', async () => {
    expect(scopeTag(SCOPE)).not.toBe(scopeTag(SCOPE_B))
    expect(scopeTag({ account: 'acct-1', vault: '/v/b' })).not.toBe(scopeTag(SCOPE))
    expect(scopeTag({ account: '', vault: '/v' })).toBeNull()
    expect(scopeTag({ account: 'a' })).toBeNull()
    const f = fakeDeps({ containerExists: false })
    await publishDesktopWidgets({ scope: SCOPE, items: { [K]: T('A', '上一个账号的帖子') } }, f.deps)
    resetDesktopWidgetMemory() // 重启:只剩镜像
    await publishDesktopWidgets({ scope: SCOPE_B, items: { 'builtin:tasks': { layout: 'list', title: 'T', rows: [] } } }, f.deps)
    expect(Object.keys(v2Of(f).items)).toEqual(['builtin:tasks'])
    expect(f.files[STATE]).not.toContain('上一个账号')
    expect(f.files[STATE]).not.toContain('acct-')
  })
  it('#1 没有账号 / 库(scope 缺)→ 不发布,什么都不写', async () => {
    const f = fakeDeps()
    expect((await publishDesktopWidgets({ items: { 'builtin:tasks': { layout: 'list', title: 'T', rows: [] } } }, f.deps)).reason).toBe('no-scope')
    expect(f.calls).toEqual([])
    expect(f.writes).toEqual([])
  })
  it('#2 清空写失败不算数:报 ok:false,「待清空」留着;下一轮先清再写,写成才撤标记', async () => {
    const f = fakeDeps({ containerExists: false, helperWriteFor: { snapshots: false } })
    await publishDesktopWidgets({ scope: SCOPE, items: {} }, f.deps) // snapshots 写不进
    const r = await clearDesktopWidgetSnapshot(f.deps)
    expect(r.ok).toBe(false)
    expect(r.cleared).toBe(false)
    expect(f.files[MARK]).toBeDefined()
    // 重启后(内存清掉)标记还在:下一次发布按清空走,不从旧镜像回灌
    resetDesktopWidgetMemory()
    f.files[STATE] = JSON.stringify({ scope: scopeTag(SCOPE), updatedAt: '2026-12-01T00:00:00.000Z', items: { [K]: { layout: 'item', layoutVersion: 1, title: 'A', head: '旧的', updatedAt: '2026-12-01T00:00:00.000Z' } } })
    const g = fakeDeps({ containerExists: false, files: f.files })
    const r2 = await publishDesktopWidgets({ scope: SCOPE, items: { 'builtin:tasks': { layout: 'list', title: 'T', rows: [] } } }, g.deps)
    expect(r2.cleared).toBe(true)
    expect(Object.keys(v2Of(g).items)).toEqual(['builtin:tasks'])
    expect(lastStdin(g.calls, 'write').lines).toEqual([])
    expect(g.files[MARK]).toBeUndefined()
  })
  it('#2 当前标记写不进 → 这一轮什么数据都不写,清空报没成', async () => {
    const f = fakeDeps({ containerExists: false, helperWriteFor: { current: false } })
    const r = await clearDesktopWidgetSnapshot(f.deps)
    expect(r.ok).toBe(false)
    expect(f.calls.map((c) => c.args.join(' '))).toEqual(['write current'])
  })
  it('#2 「待清空」标记读不了 = 按待清空处理', async () => {
    const f = fakeDeps({ containerExists: false, markThrows: true })
    const r = await publishDesktopWidgets({ scope: SCOPE, items: { 'builtin:tasks': { layout: 'list', title: 'T', rows: [] } } }, f.deps)
    expect(r.cleared).toBe(true)
    expect(lastStdin(f.calls, 'write').lines).toEqual([])
  })
  it('#2 没有小组件的包 / 机器:清空算完成(桌面上本就没有),不留标记、什么都不写', async () => {
    for (const over of [{ plist: null }, { platform: 'win32' as const }]) {
      const f = fakeDeps(over)
      const r = await clearDesktopWidgetSnapshot(f.deps)
      expect(r.ok).toBe(true)
      expect(clearLeftovers(r)).toBe(false)
      await publishDesktopWidgets({ scope: SCOPE, reset: true, items: {} }, f.deps)
      expect(f.files[MARK]).toBeUndefined()
      expect(f.writes).toEqual([])
    }
  })
  it('#2 助手写不进 + 扩展容器还没有(小组件从没放上过):清空没成但不算「没清干净」,标记留着', async () => {
    const f = fakeDeps({ helperWrite: false, containerExists: false })
    const r = await clearDesktopWidgetSnapshot(f.deps)
    expect(r.ok).toBe(false)
    expect(r.current).toEqual({ ok: false, reason: 'container-missing' })
    expect(clearLeftovers(r)).toBe(false)
    expect(f.files[MARK]).toBeDefined()
    // 别的失败照列
    expect(clearLeftovers({ ok: false, current: { ok: true, via: 'group' }, cleared: false })).toBe(true)
    expect(clearLeftovers(null)).toBe(true)
  })
  it('#10 列表条数不出负数(扩展按 Int 解,负的超大值整份解不开)', () => {
    expect(sanitizeItem({ layout: 'list', title: 'L', rows: [], count: -1e300 })!.count).toBe(0)
  })
  it('#3 清空把当前标记换成一次性值,和任何账号的 scope 都对不上;清单不动', async () => {
    const f = fakeDeps({ containerExists: false })
    await clearDesktopWidgetSnapshot(f.deps)
    const cur = lastStdin(f.calls, 'write current').scope
    expect(cur).toMatch(/^x/)
    expect(cur).not.toBe(scopeTag(SCOPE))
    expect(v2Of(f).scope).toBe(cur)
    expect(f.calls.some((c) => c.args[1] === 'catalog')).toBe(false)
  })
  it('#5 变成 private 的组件:这次取数失败也立刻剥成标题 + 条数,镜像里也不留正文', async () => {
    const f = fakeDeps({ containerExists: false })
    await publishDesktopWidgets({ scope: SCOPE, items: { [K]: { layout: 'list', title: 'L', rows: [{ title: '公开时的行' }, { title: 'b' }] } } }, f.deps)
    await publishDesktopWidgets({ scope: SCOPE, items: { [K]: null }, private: [K] }, f.deps)
    expect(v2Of(f).items[K]).toMatchObject({ private: true, title: 'L', count: 2 })
    expect(v2Of(f).items[K].rows).toBeUndefined()
    expect(f.files[STATE]).not.toContain('公开时的行')
    // 这次给的也只收标题 + 条数
    await publishDesktopWidgets({ scope: SCOPE, items: { [K]: { layout: 'item', title: 'I', head: '不该出现' } }, private: [K] }, f.deps)
    expect(JSON.stringify(v2Of(f))).not.toContain('不该出现')
    expect(stripPrivate({ a: { layout: 'stat', layoutVersion: 1, title: 'S', value: '9', updatedAt: '2026-12-01T00:00:00.000Z' } }, new Set(['a'])).a.value).toBeUndefined()
  })
  it('#6 组件实例键只收参数摘要(pwh:…~32 位十六进制),旧的 pw:<参数原文> 一律不收', () => {
    expect(sanitizeCatalog({ groups: [{ id: 'g', name: 'G', entries: [{ key: K, name: 'ok' }, { key: 'pw:demo/posts~eyJ0YWciOiJ4In0', name: 'raw' }] }] })!.groups[0].entries.map((e) => e.key)).toEqual([K])
    expect(mergeItems({}, { 'pw:demo/posts~eyJ0YWciOiJ4In0': { layout: 'stat', title: 'S' } })).toEqual({})
  })
  it('#6 清空后 placed 也清掉(镜像不留)', async () => {
    const f = fakeDeps({ containerExists: false, placedOut: `[{"key":"${K}","family":"m"}]` })
    await readPlacedWidgets(f.deps)
    await publishDesktopWidgets({ scope: SCOPE, items: {} }, f.deps)
    expect(f.files[STATE]).toContain(K)
    await clearDesktopWidgetSnapshot(f.deps)
    expect(f.files[STATE]).not.toContain(K)
  })
  it('#7 镜像有一张解不回来 = 整份不知道:不拿缩水的当上一份,这一轮不写各组件快照', async () => {
    const bad = JSON.stringify({ scope: scopeTag(SCOPE), updatedAt: '2026-12-01T00:00:00.000Z', items: { [K]: { layout: 'item', layoutVersion: 1, title: 'A', updatedAt: '2026-12-01T00:00:00.000Z' }, 'builtin:week': { title: '没有版式' } } })
    const f = fakeDeps({ containerExists: false, files: { [STATE]: bad } })
    const r = await publishDesktopWidgets({ scope: SCOPE, items: { 'builtin:tasks': { layout: 'list', title: 'T', rows: [] } } }, f.deps)
    expect(r.snapshots).toEqual({ ok: false, reason: 'write-failed' })
    expect(f.calls.some((c) => c.args[1] === 'snapshots')).toBe(false)
    expect(f.files[STATE]).toBe(bad)
  })
  it('#7 镜像读不了但扩展容器里有同 scope 的一份 → 从那份接着算', async () => {
    const snaps = JSON.stringify({ v: 2, scope: scopeTag(SCOPE), updatedAt: '2026-12-01T00:00:00.000Z', items: { [K]: { layout: 'stat', layoutVersion: 1, title: 'S', value: '7', updatedAt: '2026-12-01T00:00:00.000Z' } } })
    const f = fakeDeps({ mirrorThrows: true, files: { [CONTAINER + '/widget-snapshots.json']: snaps } })
    const r = await publishDesktopWidgets({ scope: SCOPE, items: { [K]: null } }, f.deps)
    expect(r.snapshots?.ok).toBe(true)
    expect(v2Of(f).items[K].value).toBe('7')
  })
  it('#8 镜像写失败:下一轮从内存里最新那份算,不退回更旧的镜像', async () => {
    const f = fakeDeps({ containerExists: false })
    await publishDesktopWidgets({ scope: SCOPE, items: { [K]: { layout: 'stat', title: 'S', value: 1 } } }, f.deps)
    const g = fakeDeps({ containerExists: false, files: f.files, writeThrowsFor: 'desktop-widget-state.json' })
    await publishDesktopWidgets({ scope: SCOPE, items: { [K]: { layout: 'stat', title: 'S', value: 2 } } }, g.deps)
    await publishDesktopWidgets({ scope: SCOPE, items: { [K]: null } }, g.deps)
    expect(v2Of(g).items[K].value).toBe('2')
  })
  it('#8 扩展那两处都没写成 → 镜像不前移', async () => {
    const f = fakeDeps({ containerExists: false })
    await publishDesktopWidgets({ scope: SCOPE, items: { [K]: { layout: 'stat', title: 'S', value: 1 } } }, f.deps)
    const before = f.files[STATE]
    const g = fakeDeps({ containerExists: false, files: f.files, helperWriteFor: { snapshots: false } })
    const r = await publishDesktopWidgets({ scope: SCOPE, items: { [K]: { layout: 'stat', title: 'S', value: 2 } } }, g.deps)
    expect(r.snapshots?.ok).toBe(false)
    expect(g.files[STATE]).toBe(before)
  })
  it('#10 url 只收可打印 ASCII(落单代理项 / 非 ASCII 会让扩展整份解码失败)', () => {
    expect(sanitizeItem({ layout: 'stat', title: 'S', url: 'forsion://note/\uD800x' })!.url).toBeUndefined()
    expect(sanitizeItem({ layout: 'stat', title: 'S', url: 'forsion://note/中文' })!.url).toBeUndefined()
    expect(sanitizeItem({ layout: 'stat', title: 'S', url: 'forsion://note/a%20b' })!.url).toBe('forsion://note/a%20b')
  })
  it('#11 进度值夹到 [0, 1e9]', () => {
    expect(sanitizeItem({ layout: 'progress', title: 'P', done: 1e300, total: -5 })).toMatchObject({ done: 1e9, total: 0 })
  })
  it('#12 助手超时:杀掉后立刻回失败,不等它退', async () => {
    const t0 = Date.now()
    const r = await runHelperProcess('/bin/sh', ['-c', 'trap "" TERM; sleep 5'], undefined, false, 150)
    expect(r.ok).toBe(false)
    expect(Date.now() - t0).toBeLessThan(2000)
  })
})

