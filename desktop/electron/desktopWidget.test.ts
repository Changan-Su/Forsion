import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { clearDesktopWidgetSnapshot, parseAppexInfo, sanitizeSnapshot, widgetBundlePaths, writeDesktopWidgetSnapshot, writeFileAtomic, type DesktopWidgetDeps } from './desktopWidget'

const EXEC = '/Applications/Forsion.app/Contents/MacOS/Forsion'
const PLIST = '/Applications/Forsion.app/Contents/PlugIns/ForsionWidget.appex/Contents/Info.plist'
const HELPER = '/Applications/Forsion.app/Contents/MacOS/forsion-widget-helper'
const INFO = `<plist><dict>
<key>CFBundleIdentifier</key><string>com.forsion.tangu-desktop2.widget</string>
<key>ForsionAppGroup</key><string>F3DBC75233.com.forsion.tangu-desktop2</string>
</dict></plist>`
const CONTAINER = '/Users/u/Library/Containers/com.forsion.tangu-desktop2.widget/Data'

function fakeDeps(over: { helperWrite?: boolean; helperReload?: boolean; containerExists?: boolean; writeThrows?: boolean; plist?: string | null; platform?: NodeJS.Platform } = {}) {
  const calls: { helper: string; args: string[]; stdin?: string }[] = []
  const writes: { p: string; data: string }[] = []
  const logs: string[] = []
  const deps: DesktopWidgetDeps = {
    platform: over.platform ?? 'darwin',
    execPath: EXEC,
    home: '/Users/u',
    readFile: (p) => (p === PLIST ? (over.plist === undefined ? INFO : over.plist) : null),
    isDir: (p) => p === CONTAINER && (over.containerExists ?? true),
    writeFileAtomic: (p, data) => { if (over.writeThrows) throw new Error('EACCES'); writes.push({ p, data }) },
    runHelper: async (helper, args, stdin) => {
      calls.push({ helper, args, stdin })
      return args[0] === 'write' ? (over.helperWrite ?? true) : (over.helperReload ?? true)
    },
    log: (m) => logs.push(m),
  }
  return { deps, calls, writes, logs }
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
  it('清空 = 写一份空快照', async () => {
    const f = fakeDeps({ containerExists: false })
    expect(await clearDesktopWidgetSnapshot(f.deps)).toEqual({ ok: true, via: 'group' })
    expect(JSON.parse(f.calls[0].stdin!).lines).toEqual([])
  })
})
