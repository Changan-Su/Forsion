/**
 * 多维表 .db 改名时的全库引用重写:只改「改名前确实指向被改名那份」的引用,改完每条引用仍指向原来那份(2026-12-05)。
 * 真 registerIpc(IPC.renameDbFile / dbRead / listFiles)+ 临时目录里的真库。
 *
 * 「指向哪份」按各自的现行解析:
 *   · 双链 `[[x.db]]`:渲染端 resolveFileLink → resolveVaultPath(同目录优先,再字典序首个;大小写不敏感);
 *   · 嵌入 `![[x.db]]`:主进程 dbRead → resolveAttachment(裸名 = findByBasename 遍历序首个,**不看源笔记**)。
 *     两套裸名规则本就不一致(另记后续),这里只要求改名不改变任何一条引用的去向。
 *
 * 改之前(实跑过):原 rewriteDbRefs 按裸名一律改写 —— 同名两夹改 B 那份,A 里的 `[[Budget.db]]` 被改成 B 的新名,
 * 嵌入则两边一起换成 B 那张表;新名与别处同名时裸名写回会落到别处那份;新出现的同名文件抢走别人的裸链接也没人管。
 */
import fc from 'fast-check'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ root: '', handlers: new Map<string, (...args: any[]) => any>() }))
vi.mock('electron', () => ({
  app: { getPath: () => env.root, once: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] }, dialog: {}, shell: { openPath: async () => '' },
  ipcMain: { handle: (channel: string, fn: (...args: any[]) => any) => env.handlers.set(channel, fn) },
  ipcRenderer: { invoke: (channel: string, ...args: unknown[]) => invoke(channel, ...args), on: vi.fn(), sendSync: () => [] },
  contextBridge: { exposeInMainWorld: (key: string, api: unknown) => {
    if (key === 'amadeusLocal') vi.stubGlobal('window', { amadeus: api })
  } },
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
}))
vi.mock('@amadeus/plugins/pluginStore', () => ({ pluginNoteOwnership: () => () => false }))
vi.mock('@amadeus/unified/viewMemory', () => ({ readNoteLocked: () => false }))
vi.mock('@amadeus/unified/writeSafety', () => ({ readDraft: () => null }))
vi.mock('@amadeus/store/dbStore', () => ({ useDbStore: { getState: () => ({ flushAll: async () => {} }) } }))
vi.mock('@amadeus/store/pageStore', () => ({
  usePageStore: { getState: () => ({ vaultRoot: vault }) },
  flushNoteForReplace: async () => {},
  holdLegacyForReplace: async () => ({ dirty: () => false, release: async () => {} }),
}))
vi.mock('../forsionHome', () => ({
  isDevMode: () => false, forsionHomeDir: () => path.join(env.root, 'app-data'), defaultWorkspaceDir: () => path.join(env.root, 'workspace'),
  tanguDataDir: () => path.join(env.root, 'tangu-data'),
}))
vi.mock('../forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
vi.mock('../activityLog', () => ({ logActivity: vi.fn(), logNoteEdit: vi.fn() }))
vi.mock('chokidar', () => ({ default: { watch: () => ({ on: vi.fn().mockReturnThis(), close: async () => {} }) } }))

const invoke = (channel: string, ...args: unknown[]) => env.handlers.get(channel)!({ sender: { id: 1 } }, ...args)
let stop: (() => Promise<void>) | undefined
let vault = ''
let IPC: typeof import('@amadeus-shared/ipc').IPC

const db = (name: string): string => JSON.stringify({ version: 1, name, columns: [{ id: 'name', name: 'Name', type: 'text' }], rows: [] })

beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-db-rename-'))
  env.handlers.clear()
  vault = path.join(env.root, 'vault')
  await fs.mkdir(vault, { recursive: true })
  const { writeConfig } = await import('./settings')
  await writeConfig({ localVault: vault, lastVault: vault })
  const { registerIpc } = await import('./ipc')
  ;({ IPC } = await import('@amadeus-shared/ipc'))
  stop = registerIpc(() => null).stopSync
  await invoke(IPC.restoreVault)
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await stop?.()
  await fs.rm(env.root, { recursive: true, force: true })
})

async function seed(files: Record<string, string>): Promise<void> {
  for (const [p, body] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(vault, p)), { recursive: true })
    await fs.writeFile(path.join(vault, p), body)
  }
}
const read = (p: string): Promise<string> => fs.readFile(path.join(vault, p), 'utf8')
/** 这篇笔记里的 `![[ref]]` 嵌入,编辑器实际读到的是哪份表(主进程 dbRead 的答案)。 */
const embedOf = async (page: string, ref: string): Promise<string | null> => {
  const r = await invoke(IPC.dbRead, page, ref)
  return r.status === 'missing' ? null : r.path
}

it.each([
  { rename: 'later', duringSave: false },
  { rename: 'earlier', duringSave: false },
  { rename: 'later', duringSave: true },
])('updates only the $rename table’s view when a duplicate appears (during save: $duringSave)', async ({ rename, duringSave }) => {
  vi.stubGlobal('location', { search: '' })
  await import('./preload')
  const { propagateDbViewRename } = await import('@amadeus/lib/dbViewRename')
  const { registerUnifiedPipe } = await import('@amadeus/unified/lifecycle')
  await seed({ 'A/a.md': '', 'B/b.md': '' })
  const [first, last] = (await fs.readdir(vault)).filter(name => name === 'A' || name === 'B')
  const cached = `${last}/data.db`
  const table = JSON.stringify({
    version: 2, name: 'Data', columns: [], rows: [],
    views: [{ id: 'v', type: 'table', name: 'New', previousNames: ['Old'] }],
  })
  await seed({ [cached]: table, 'Page.md': `![[data.db|Old]]\n\n![[${cached}|Old]]\n` })
  await invoke(IPC.reindex)

  // A directory can report the same metadata until after the rename finishes.
  const earlier = path.join(vault, first)
  const lstat = fs.lstat.bind(fs)
  const frozen = await lstat(earlier, { bigint: true })
  vi.spyOn(fs, 'lstat').mockImplementation(((file: string, options?: { bigint: true }) =>
    file === earlier && options?.bigint ? Promise.resolve(frozen) : lstat(file, options)) as never)
  expect(await embedOf('Page.md', 'data.db')).toBe(cached)
  const addTable = () => fs.writeFile(path.join(earlier, 'data.db'), table)
  if (!duringSave) await addTable()
  const reads = vi.spyOn(fs, 'readdir')
  expect(await embedOf('Page.md', 'data.db')).toBe(cached)
  expect(reads).not.toHaveBeenCalled()

  const unregister = registerUnifiedPipe({
    path: 'Page.md', flush: async () => {}, retire: () => {}, release: async () => {},
    hold: async () => { if (duringSave) await addTable() },
  })
  try {
    await propagateDbViewRename(vault, rename === 'earlier' ? `${first}/data.db` : cached, 'v', 'Old')
    expect(await read('Page.md')).toBe(rename === 'earlier'
      ? `![[data.db|New]]\n\n![[${cached}|Old]]\n`
      : `![[data.db|Old]]\n\n![[${cached}|New]]\n`)
    expect(reads.mock.calls.filter(([dir]) => dir === vault)).toHaveLength(1)
  } finally { unregister() }
})

/** 这篇笔记里每条 `.db` 引用(围栏代码块外)此刻指向库里哪份(照编辑器读):独占一段 / 一软行 / 一个表格格的
 *  `![[x.db]]` 是表格嵌入,问主进程 dbRead;双链与混在文字里的 `![[..]]` 渲染成链接,先按笔记名(同名笔记优先)、再按渲染端同款
 *  resolveVaultPath。笔记链接记作 `note:路径`,也必须原样保持。 */
async function targets(page: string): Promise<Array<[string, string | null]>> {
  const { resolveVaultPath } = await import('@amadeus-shared/vaultPath')
  const { resolvePageName } = await import('@amadeus-shared/links')
  const { isBlockEmbedAt } = await import('@amadeus-shared/db/rewriteDbRefs')
  const files: string[] = await invoke(IPC.listFiles)
  const pages: string[] = await invoke(IPC.listPages)
  const out: Array<[string, string | null]> = []
  let fence = false
  for (const line of (await read(page)).split('\n')) {
    if (/^\s*```/.test(line)) { fence = !fence; continue }
    if (fence) continue
    for (const m of line.matchAll(/(!?)\[\[([^\]\n]+)\]\]/g)) {
      const block = !!m[1] && isBlockEmbedAt(line, m.index!, m[0].length) // 判据与编辑器的对照见 unified/dbRefEmbedParity.test
      if (block) {
        const name = m[2].split(/\\\||\|/)[0].trim()
        if (!name.includes('#') && /\.db$/i.test(name)) out.push([m[0], await embedOf(page, name)])
        continue
      }
      const name = m[2].split(/\\\||[#|]/)[0].trim()
      if (!/\.db$/i.test(name)) continue
      const note = resolvePageName(name, pages, page)
      out.push([m[0], note ? `note:${note}` : resolveVaultPath(name, files, page)])
    }
  }
  return out
}
/** 改名前后每条引用的去向:改名前指向旧文件的,改名后必须指向新文件;其余的去向一律不变。 */
async function expectFollows(pages: string[], oldRel: string, newName: string, newRel: string): Promise<void> {
  const before = new Map<string, Array<string | null>>()
  for (const p of pages) before.set(p, (await targets(p)).map(([, t]) => (t === oldRel ? newRel : t)))
  expect(await invoke(IPC.renameDbFile, oldRel, newName)).toMatchObject({ newPath: newRel })
  for (const p of pages) expect((await targets(p)).map(([, t]) => t), `${p}:\n${await read(p)}`).toEqual(before.get(p))
}

it('同名两夹:从 B 改名只改指向 B 那份的双链,A 里的不动', async () => {
  await seed({
    'A/Budget.db': db('Budget'), 'B/Budget.db': db('Budget'),
    'A/Notes.md': '见 [[Budget.db]] 与 [[BUDGET.db|大写]]\n', 'B/Notes.md': '见 [[Budget.db]] 与 [[budget.db|小写]]\n',
    'C/Notes.md': '裸名落在字典序首个(A):[[Budget.db]];带路径的:[[B/Budget.db]] [[A/Budget.db]]\n',
  })
  await expectFollows(['A/Notes.md', 'B/Notes.md', 'C/Notes.md'], 'B/Budget.db', 'Report', 'B/Report.db')
  expect(await read('A/Notes.md')).toBe('见 [[Budget.db]] 与 [[BUDGET.db|大写]]\n')
  expect(await read('B/Notes.md')).toBe('见 [[Report.db]] 与 [[Report.db|小写]]\n')
  expect(await read('C/Notes.md')).toBe('裸名落在字典序首个(A):[[Budget.db]];带路径的:[[B/Report.db]] [[A/Budget.db]]\n')
  expect(JSON.parse(await read('B/Report.db')).name).toBe('Report')
  expect(JSON.parse(await read('A/Budget.db')).name).toBe('Budget')
})

it('同名两夹:改 A 那份时,第三个文件夹里落到 A 的裸链接跟着改', async () => {
  await seed({
    'A/Budget.db': db('Budget'), 'B/Budget.db': db('Budget'),
    'A/Notes.md': '[[Budget.db]]\n', 'B/Notes.md': '[[Budget.db]]\n', 'C/Notes.md': '[[Budget.db]]\n',
  })
  await expectFollows(['A/Notes.md', 'B/Notes.md', 'C/Notes.md'], 'A/Budget.db', 'Report', 'A/Report.db')
  expect(await read('B/Notes.md')).toBe('[[Budget.db]]\n')
  // C 的裸名改成新名还落不落得到 A:新名全库唯一,裸名够用
  expect(await read('C/Notes.md')).toBe('[[Report.db]]\n')
})

it('嵌入:裸名嵌入按主进程实际读到的那份判,改名后每个嵌入显示的还是原来那张表', async () => {
  await seed({
    'A/Budget.db': db('Budget'), 'B/Budget.db': db('Budget'),
    'A/Notes.md': '![[Budget.db]]\n', 'B/Notes.md': '![[Budget.db]]\n[[Budget.db]]\n- ![[Budget.db]]\n行内的 ![[Budget.db]] 是链接\n| ![[Budget.db\\|视图]] |\n',
    'C/Notes.md': '![[Budget.db|表格]]\n![[B/Budget.db]]\n',
  })
  const pages = ['A/Notes.md', 'B/Notes.md', 'C/Notes.md']
  const first = (await embedOf('A/Notes.md', 'Budget.db'))! // 裸名嵌入跟源笔记无关:库里遍历序首个
  expect(await embedOf('B/Notes.md', 'Budget.db')).toBe(first) // 防空过:两篇的嵌入确实读同一份
  const other = first === 'A/Budget.db' ? 'B/Budget.db' : 'A/Budget.db'
  // 改的不是嵌入读到的那份(双链右键从 B 改):嵌入一个都不该动
  await expectFollows(pages, other, 'Other', other.replace('Budget', 'Other'))
  // 改的正是嵌入读到的那份(从嵌入标题改):嵌入跟着改,还是那张表
  await expectFollows(pages, first, 'First', first.replace('Budget', 'First'))
})

it('新名与别处同名:裸名写回会落到别处时写全路径;新文件抢走的别人的裸链接钉住原来那份', async () => {
  await seed({
    'A/Report.db': db('Report'), 'B/Budget.db': db('Budget'),
    'C/Notes.md': '[[Budget.db]]\n', // 唯一一份 Budget 在 B;改名后裸名 Report.db 从 C 看落到 A(字典序首个)
    'B/Notes.md': '[[Budget.db]]\n', // 同目录:裸名 Report.db 落到 B 自己,裸名就够
    'B/Other.md': '[[Report.db]]\n', // 原来指 A/Report.db(唯一);改名后 B/Report.db 同目录优先会抢走它
    'A/Notes.md': '[[Report.db]]\n', // 同目录 A,不受影响
  })
  await expectFollows(['C/Notes.md', 'B/Notes.md', 'B/Other.md', 'A/Notes.md'], 'B/Budget.db', 'Report', 'B/Report.db')
  expect(await read('C/Notes.md')).toBe('[[B/Report.db]]\n')
  expect(await read('B/Notes.md')).toBe('[[Report.db]]\n')
  expect(await read('B/Other.md')).toBe('[[A/Report.db]]\n')
  expect(await read('A/Notes.md')).toBe('[[Report.db]]\n')
})

it('同名笔记优先:有 Report.db.md 这篇笔记时 [[Report.db]] 是笔记链接,改名不碰它', async () => {
  await seed({
    'A/Report.db': db('Report'), 'B/Budget.db': db('Budget'), 'C/Report.db.md': '# 笔记\n',
    'B/N.md': '[[Report.db]] [[Budget.db#视图]]\n', 'B/Other.md': '[[Budget.db]]\n',
  })
  await expectFollows(['B/N.md', 'B/Other.md'], 'B/Budget.db', 'Report', 'B/Report.db')
  expect(await read('B/N.md')).toBe('[[Report.db]] [[B/Report.db#视图]]\n')
})

it('点开头文件夹里的表(树上看不到,嵌入读得到):从嵌入标题改名,带路径的嵌入跟着改', async () => {
  await seed({ '.private/Budget.db': db('Budget'), 'N.md': '![[.private/Budget.db]]\n' })
  expect(await embedOf('N.md', '.private/Budget.db')).toBe('.private/Budget.db') // 防空过:改名前读得到
  expect(await invoke(IPC.renameDbFile, '.private/Budget.db', 'Report')).toMatchObject({ newPath: '.private/Report.db', rewrittenPages: ['N.md'] })
  expect(await read('N.md')).toBe('![[.private/Report.db]]\n')
  expect(await embedOf('N.md', '.private/Report.db')).toBe('.private/Report.db')
})

it('代码块里的不是引用,不改', async () => {
  await seed({ 'Budget.db': db('Budget'), 'Notes.md': '[[Budget.db]]\n\n```\n[[Budget.db]]\n```\n' })
  expect(await invoke(IPC.renameDbFile, 'Budget.db', 'Report')).toMatchObject({ newPath: 'Report.db', rewrittenPages: ['Notes.md'] })
  expect(await read('Notes.md')).toBe('[[Report.db]]\n\n```\n[[Budget.db]]\n```\n')
})

it('28822d7f8 / 319644399 • renaming a table preserves all bytes outside its title and relation paths', async () => {
  let i = 0
  await fc.assert(fc.asyncProperty(fc.constantFrom(' ', '\n  ', '\t'), fc.string(), async (space, value) => {
    const dir = 'case' + ++i + '/'
    const old = dir + 'Old.db', next = dir + 'New.db', ref = dir + 'Refs.db'
    const table = (name: string, target: string) =>
      '{"version":1,' + space + '"name":"' + name + '","future":{"name":' + JSON.stringify(value) +
      ',"refDb":"' + old + '","id":9007199254740993},"columns":[{"id":"a","name":"Name","type":"text","refDb":' +
      JSON.stringify(target) + ',"detail":{"refDb":"never"}}],"rows":[]}\n'
    await seed({ [old]: table('Old', ref), [ref]: table('Refs', old) })
    await invoke(IPC.renameDbFile, old, 'New')
    expect(await read(next)).toBe(table('New', ref))
    expect(await read(ref)).toBe(table('Refs', next))
  }), { seed: 121219, numRuns: 8 })
})
