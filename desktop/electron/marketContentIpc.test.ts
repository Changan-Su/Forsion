/**
 * 内容拓展的主进程入口(C7):服务端说它是内容才装、读不出种类不装、本机整包检查不过不装;没有智库 / 在线智库 / 记录读不出
 * 时什么都不做;退掉只按记录、只动没改过的;插件安装那条路遇到服务端标成内容的条目一律拒。真文件系统(临时目录)+ 假 ipc。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { assertNotContentAddon, registerMarketContentIpc, storeItemAddonKind, type MarketContentDeps } from './marketContentIpc'

const ITEM = '0b7c1f9e-4d2a-4c3b-9e8f-1a2b3c4d5e6f'
const FOLDER = `Plugins/market-${ITEM}`
const MANIFEST = { id: 'n3-decks', name: 'N3 decks', version: '1.0.0', apiVersion: 2, extends: { id: 'flashcards' }, content: { root: 'content' } }
const zip = async (files: Record<string, string>): Promise<Buffer> => { const z = new JSZip(); for (const [n, b] of Object.entries(files)) z.file(n, b); return z.generateAsync({ type: 'nodebuffer' }) }
const pack = (manifest: Record<string, unknown> = {}, extra: Record<string, string> = {}) => zip({ 'manifest.json': JSON.stringify({ ...MANIFEST, ...manifest }), 'content/a.deck.md': 'deck a', 'content/N3/b.deck.md': 'deck b', ...extra })

let tmp = '', root = ''
let handlers: Record<string, (e: unknown, ...a: unknown[]) => Promise<any>> = {}
let deps: MarketContentDeps
let trashed: string[] = []
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'c7ipc-'))
  root = realpathSync(mkdtempSync(join(tmp, 'vault-')))
  handlers = {}; trashed = []
  deps = {
    isTrusted: () => true,
    vaultRoot: () => root,
    onlineVault: () => false,
    // 同宿主那条:每个文件还是那个摘要才挪
    trash: vi.fn(async (items: Array<{ rel: string; sha256: string }>, r: string) => {
      expect(r).toBe(root)
      return items.map(({ rel, sha256 }) => {
        const abs = join(root, ...rel.split('/'))
        if (!existsSync(abs) || createHash('sha256').update(readFileSync(abs)).digest('hex') !== sha256) return false
        trashed.push(rel); rmSync(abs); return true
      })
    }),
    kind: vi.fn(async () => ({ kind: 'content' })),
    download: vi.fn(async () => ({ info: { type: 'amadeus-plugin', version: '1.0.0' }, buf: await pack() })),
    ledgerFile: join(tmp, 'home', '.market-content', 'installs.json'),
  }
  registerMarketContentIpc({ handle: (ch, fn) => { handlers[ch] = fn as never } }, deps)
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))
const ev = { sender: { isDestroyed: () => false, send: () => {} } }
const install = (opts: Record<string, unknown> = {}, item = ITEM) => handlers['market:contentInstall'](ev, item, { folder: FOLDER, vault: root, ...opts })
const plan = (vault: unknown = root) => handlers['market:contentRemovePlan'](ev, ITEM, vault)
const remove = (vault: unknown = root) => handlers['market:contentRemove'](ev, ITEM, vault)
const vaultTree = (): string[] => existsSync(join(root, 'Plugins')) ? readdirSync(join(root, 'Plugins'), { recursive: true }).map(String).sort() : []

describe('install', () => {
  it('places the checked files into the folder and records them (version, per-file digest)', async () => {
    expect(await install()).toEqual({ ok: true, folder: FOLDER, files: 2, bytes: 12, version: '1.0.0', sizes: [{ path: 'N3/b.deck.md', bytes: 6 }, { path: 'a.deck.md', bytes: 6 }] })
    expect(readFileSync(join(root, FOLDER, 'N3', 'b.deck.md'), 'utf8')).toBe('deck b')
    const ledger = JSON.parse(readFileSync(deps.ledgerFile, 'utf8'))
    expect(ledger.records).toHaveLength(1)
    expect(ledger.records[0]).toMatchObject({ vault: root, itemId: ITEM, folder: FOLDER, version: '1.0.0' })
    expect(ledger.records[0].files.map((f: { path: string }) => f.path)).toEqual(['N3/b.deck.md', 'a.deck.md'])
    const st = await handlers['market:contentState'](ev, [{ itemId: ITEM, folder: FOLDER }])
    expect(st.items[ITEM]).toEqual({ records: [{ folder: FOLDER, version: '1.0.0', files: 2, bytes: 12, present: 'present' }], folder: 'present', dismissed: null })
    expect(st.vault).toEqual({ name: root.split('/').pop(), root, configured: root })
    // 同一个文件夹再放一次:不覆盖
    expect(await install()).toMatchObject({ ok: false, code: 'exists' })
    // 另存一份新的:旁边一个文件夹
    expect(await install({ copy: true })).toMatchObject({ ok: true, folder: `${FOLDER} (v1.0.0)` })
    // 用户在树里把一份挪走了:那份的记录说它不在了(界面不再当「放过」)
    renameSync(join(root, FOLDER), join(root, 'Plugins', 'moved'))
    const again = await handlers['market:contentState'](ev, [{ itemId: ITEM, folder: FOLDER }])
    expect(again.items[ITEM].records.map((r: { present: string }) => r.present)).toEqual(['absent', 'present'])
  })

  it('the plugin add-ons switch off on this device → nothing placed (nothing downloaded)', async () => {
    deps.addonsOn = () => false
    registerMarketContentIpc({ handle: (ch, fn) => { handlers[ch] = fn as never } }, deps)
    expect(await install()).toEqual({ ok: false, code: 'addons-off' })
    expect(deps.download).not.toHaveBeenCalled()
    expect(vaultTree()).toEqual([])
  })

  it('only what the server says is content: another kind → not installed; the kind unreadable → not installed (nothing downloaded)', async () => {
    deps.kind = vi.fn(async () => ({ kind: 'feature' }))
    registerMarketContentIpc({ handle: (ch, fn) => { handlers[ch] = fn as never } }, deps)
    expect(await install()).toEqual({ ok: false, code: 'not-content' })
    deps.kind = vi.fn(async () => null)
    registerMarketContentIpc({ handle: (ch, fn) => { handlers[ch] = fn as never } }, deps)
    await expect(install()).rejects.toThrow('resolve: add-on kind unreadable')
    expect(deps.download).not.toHaveBeenCalled()
    expect(vaultTree()).toEqual([])
  })

  it('the server says content but the package carries code / an engine half / fails the check → refused as a whole, nothing written', async () => {
    for (const [buf, code] of [[await pack({ main: 'main.js' }, { 'main.js': 'x' }), 'code'], [await pack({}, { 'skills/s/SKILL.md': '# s' }), 'code'], [await pack({}, { 'content/play.js': 'x' }), 'invalid'], [await pack({ content: undefined }), 'not_content']] as const) {
      deps.download = vi.fn(async () => ({ info: { type: 'amadeus-plugin' }, buf }))
      registerMarketContentIpc({ handle: (ch, fn) => { handlers[ch] = fn as never } }, deps)
      expect(await install()).toMatchObject({ ok: false, code })
    }
    expect(vaultTree()).toEqual([])
    expect(existsSync(deps.ledgerFile)).toBe(false)
  })

  it('no vault, an online vault, an unreadable record, a bad folder → says so and does nothing (nothing downloaded)', async () => {
    deps.vaultRoot = () => null
    expect(await install()).toEqual({ ok: false, code: 'no-vault' })
    deps.vaultRoot = () => root; deps.onlineVault = () => true
    expect(await install()).toEqual({ ok: false, code: 'online-vault' })
    deps.onlineVault = () => false
    mkdirSync(join(tmp, 'home', '.market-content'), { recursive: true })
    writeFileSync(deps.ledgerFile, '{ broken')
    expect(await install()).toEqual({ ok: false, code: 'ledger-unreadable' })
    expect(await install({ folder: '../outside' })).toEqual({ ok: false, code: 'bad-folder' })
    expect(deps.download).not.toHaveBeenCalled()
    expect(readFileSync(deps.ledgerFile, 'utf8')).toBe('{ broken')
  })

  it('a failure half way (test seam) → nothing left: no folder, no staging, no record', async () => {
    deps.failAt = () => 1
    expect(await install().catch((e: Error) => e.message)).toBe('install: injected failure (test)')
    expect(vaultTree()).toEqual([])
    expect(existsSync(join(root, 'Plugins'))).toBe(false) // 这次新建的上级目录也收掉
    expect(existsSync(deps.ledgerFile)).toBe(false)
  })

  it('the record is written before the files appear: it cannot be written → nothing placed (no unmanageable copy)', async () => {
    await install({ folder: 'Plugins/first' }) // 记录文件已经在
    chmodSync(join(tmp, 'home', '.market-content'), 0o500)
    try {
      await expect(install()).rejects.toThrow()
      expect(existsSync(join(root, FOLDER))).toBe(false)
      expect(readdirSync(join(root, 'Plugins'))).toEqual(['first'])
    } finally { chmodSync(join(tmp, 'home', '.market-content'), 0o700) }
  })

  it('the vault seen when clicking must still be the open one: queued behind a switch, or switched during the download → nothing placed', async () => {
    expect(await install({ vault: '/somewhere/else' })).toEqual({ ok: false, code: 'vault-changed' })
    expect(await install({ vault: undefined })).toEqual({ ok: false, code: 'vault-changed' })
    expect(deps.download).not.toHaveBeenCalled()
    const other = realpathSync(mkdtempSync(join(tmp, 'vault2-')))
    deps.download = vi.fn(async () => { deps.vaultRoot = () => other; return { info: { type: 'amadeus-plugin' }, buf: await pack() } })
    expect(await install()).toEqual({ ok: false, code: 'vault-changed' })
    expect(vaultTree()).toEqual([])
    expect(readdirSync(other)).toEqual([])
    expect(existsSync(deps.ledgerFile)).toBe(false)
  })

  it('placing into a folder voids older records for that folder: a moved-away copy\'s record never trashes what is there now', async () => {
    await install()
    renameSync(join(root, FOLDER), join(root, 'Plugins', 'moved')) // 用户把它挪走了
    const OTHER = '9a8b7c6d-1111-4222-8333-444455556666'
    expect(await install({}, OTHER)).toMatchObject({ ok: true, folder: FOLDER }) // 另一个条目放到同一个文件夹(自定义的工作文件夹)
    expect(JSON.parse(readFileSync(deps.ledgerFile, 'utf8')).records.map((r: { itemId: string }) => r.itemId)).toEqual([OTHER])
    expect(await remove()).toEqual({ vault: true, trashed: 0, kept: 0, folders: [] })
    expect(trashed).toEqual([])
    expect(readFileSync(join(root, FOLDER, 'a.deck.md'), 'utf8')).toBe('deck a')
  })

  it('placing inside an older copy\'s folder: the older record forgets the files under it (never trashes the new copy\'s)', async () => {
    await install({ folder: 'Plugins/A' }) // A: a.deck.md, N3/b.deck.md
    rmSync(join(root, 'Plugins/A/N3'), { recursive: true }) // the user moved N3 away
    const OTHER = '9a8b7c6d-1111-4222-8333-444455556666'
    deps.download = vi.fn(async () => ({ info: { type: 'amadeus-plugin' }, buf: await zip({ 'manifest.json': JSON.stringify(MANIFEST), 'content/b.deck.md': 'deck b' }) }))
    expect(await install({ folder: 'Plugins/A/N3' }, OTHER)).toMatchObject({ ok: true, folder: 'Plugins/A/N3' })
    const recs = JSON.parse(readFileSync(deps.ledgerFile, 'utf8')).records as Array<{ itemId: string; folder: string; files: Array<{ path: string }> }>
    expect(recs.map((r) => [r.itemId === ITEM ? 'A' : 'B', r.folder, r.files.map((f) => f.path)])).toEqual([['A', 'Plugins/A', ['a.deck.md']], ['B', 'Plugins/A/N3', ['b.deck.md']]])
    await remove() // unsubscribing A: its a.deck.md only
    expect(trashed).toEqual(['Plugins/A/a.deck.md'])
    expect(readFileSync(join(root, 'Plugins/A/N3/b.deck.md'), 'utf8')).toBe('deck b')
  })

  it('the same, with the new folder spelled in another case: the older record still forgets those files', async () => {
    await install({ folder: 'Plugins/A' })
    rmSync(join(root, 'Plugins/A/N3'), { recursive: true })
    const OTHER = '9a8b7c6d-1111-4222-8333-444455556666'
    deps.download = vi.fn(async () => ({ info: { type: 'amadeus-plugin' }, buf: await zip({ 'manifest.json': JSON.stringify(MANIFEST), 'content/b.deck.md': 'deck b' }) }))
    expect(await install({ folder: 'Plugins/A/n3' }, OTHER)).toMatchObject({ ok: true })
    const recs = JSON.parse(readFileSync(deps.ledgerFile, 'utf8')).records as Array<{ itemId: string; files: Array<{ path: string }> }>
    expect(recs.find((r) => r.itemId === ITEM)!.files.map((f) => f.path)).toEqual(['a.deck.md'])
  })

  it('a record written ahead but never confirmed (stopped before the rename) claims nothing', async () => {
    const ledger = deps.ledgerFile
    mkdirSync(join(tmp, 'home', '.market-content'), { recursive: true })
    const sha = createHash('sha256').update('deck a').digest('hex')
    writeFileSync(ledger, JSON.stringify({ v: 1, dismissed: [], records: [{ vault: root, itemId: ITEM, folder: FOLDER, version: '1.0.0', installedAt: 1, pending: true, files: [{ path: 'a.deck.md', sha256: sha, bytes: 6 }] }] }))
    mkdirSync(join(root, FOLDER), { recursive: true }); writeFileSync(join(root, FOLDER, 'a.deck.md'), 'deck a') // the same files arrived from elsewhere
    const st = await handlers['market:contentState'](ev, [{ itemId: ITEM, folder: FOLDER }])
    expect(st.items[ITEM]).toMatchObject({ records: [], folder: 'present' })
    expect(await remove()).toEqual({ vault: true, trashed: 0, kept: 0, folders: [] })
    expect(existsSync(join(root, FOLDER, 'a.deck.md'))).toBe(true)
    // a placement that finishes confirms its record
    await install({ folder: 'Plugins/fresh' })
    expect(JSON.parse(readFileSync(ledger, 'utf8')).records.find((r: { folder: string }) => r.folder === 'Plugins/fresh').pending).toBeUndefined()
  })

  it('a link on the way to the folder, even one back into the vault, or a saved copy whose name would be too long → not placed', async () => {
    mkdirSync(join(root, 'Real'))
    symlinkSync(join(root, 'Real'), join(root, 'Alias'))
    expect(await install({ folder: 'Alias/decks' })).toEqual({ ok: false, code: 'bad-folder' })
    expect(readdirSync(join(root, 'Real'))).toEqual([])
    const long = `Plugins/${'d'.repeat(188)}`
    expect(await install({ folder: long })).toMatchObject({ ok: true })
    expect(await install({ folder: long, copy: true, version: '1.2.0' })).toEqual({ ok: false, code: 'bad-folder' })
  })

  it('a file where the folder would be: not "present" (nothing claims it is placed or there)', async () => {
    mkdirSync(join(root, 'Plugins')); writeFileSync(join(root, FOLDER), 'a file')
    const st = await handlers['market:contentState'](ev, [{ itemId: ITEM, folder: FOLDER }])
    expect(st.items[ITEM].folder).toBe('unknown')
    expect(await install()).toMatchObject({ ok: false })
  })
})

describe('remove', () => {
  it('unchanged → into the vault trash; the record goes; a deck with progress written into it stays', async () => {
    await install()
    writeFileSync(join(root, FOLDER, 'N3', 'b.deck.md'), 'deck b\nprogress')
    expect(await plan()).toEqual({ vault: true, records: [{ folder: FOLDER, version: '1.0.0', total: 2, unchanged: 1, modified: 1, missing: 0, extra: 0 }] })
    expect(await remove()).toEqual({ vault: true, trashed: 1, kept: 1, folders: [FOLDER] })
    expect(trashed).toEqual([`${FOLDER}/a.deck.md`])
    expect(readFileSync(join(root, FOLDER, 'N3', 'b.deck.md'), 'utf8')).toBe('deck b\nprogress')
    expect(JSON.parse(readFileSync(deps.ledgerFile, 'utf8')).records).toEqual([])
  })

  it('no record (another device, a synced copy) or an unreadable record → not a single file is touched', async () => {
    mkdirSync(join(root, FOLDER), { recursive: true })
    writeFileSync(join(root, FOLDER, 'a.deck.md'), 'deck a')
    expect(await remove()).toEqual({ vault: true, trashed: 0, kept: 0, folders: [] })
    await install({ folder: 'Plugins/other' })
    writeFileSync(deps.ledgerFile, '')
    expect(await plan()).toEqual({ vault: true, unknown: true, records: [] })
    expect(await remove()).toMatchObject({ unknown: true, trashed: 0 })
    expect(trashed).toEqual([])
    expect(vaultTree()).toEqual(['market-0b7c1f9e-4d2a-4c3b-9e8f-1a2b3c4d5e6f', 'market-0b7c1f9e-4d2a-4c3b-9e8f-1a2b3c4d5e6f/a.deck.md', 'other', 'other/N3', 'other/N3/b.deck.md', 'other/a.deck.md'])
  })

  it('records are per vault: another vault\'s record does nothing here', async () => {
    await install()
    const other = realpathSync(mkdtempSync(join(tmp, 'vault2-')))
    deps.vaultRoot = () => other
    expect(await plan(other)).toEqual({ vault: true, records: [] })
    expect((await handlers['market:contentState'](ev, [{ itemId: ITEM, folder: FOLDER }])).items[ITEM]).toEqual({ records: [], folder: 'absent', dismissed: null })
  })

  it('the confirm card was for another vault (switched meanwhile) → nothing touched, says why', async () => {
    await install()
    expect(await plan('/somewhere/else')).toEqual({ vault: false, reason: 'vault-changed', records: [] })
    expect(await remove('/somewhere/else')).toEqual({ vault: false, reason: 'vault-changed', trashed: 0, kept: 0, folders: [] })
    deps.vaultRoot = () => null
    expect(await remove()).toEqual({ vault: false, reason: 'no-vault', trashed: 0, kept: 0, folders: [] })
    expect(trashed).toEqual([])
  })

  it('a malformed record (a folder outside the vault, a bad file path) → this item is "not known": nothing touched', async () => {
    await install()
    const ledger = JSON.parse(readFileSync(deps.ledgerFile, 'utf8'))
    ledger.records.push({ ...ledger.records[0], folder: '../outside', files: [] })
    writeFileSync(deps.ledgerFile, JSON.stringify(ledger))
    expect(await plan()).toEqual({ vault: true, unknown: true, records: [] })
    expect(await remove()).toMatchObject({ vault: true, unknown: true, trashed: 0 })
    expect((await handlers['market:contentState'](ev, [{ itemId: ITEM, folder: FOLDER }])).items[ITEM].unclear).toBe(true)
    expect(trashed).toEqual([])
  })

  it('a record that lists no files (only a malformed ledger has one) → "not known": its folder is not removed either', async () => {
    await install({ folder: 'Plugins/empty' })
    rmSync(join(root, 'Plugins/empty'), { recursive: true }); mkdirSync(join(root, 'Plugins/empty'))
    const ledger = JSON.parse(readFileSync(deps.ledgerFile, 'utf8'))
    ledger.records[0].files = []
    writeFileSync(deps.ledgerFile, JSON.stringify(ledger))
    expect(await remove()).toMatchObject({ vault: true, unknown: true, trashed: 0 })
    expect(existsSync(join(root, 'Plugins/empty'))).toBe(true)
  })

  it('a link on the way (the plugins folder swapped for a link elsewhere) → nothing moved from there', async () => {
    await install()
    const elsewhere = join(tmp, 'elsewhere')
    renameSync(join(root, 'Plugins'), elsewhere)
    symlinkSync(elsewhere, join(root, 'Plugins'), 'dir')
    expect((await plan()).records[0]).toMatchObject({ unchanged: 0, modified: 2 })
    expect(await remove()).toMatchObject({ trashed: 0, kept: 2 })
    expect(trashed).toEqual([])
    expect(readdirSync(join(elsewhere, `market-${ITEM}`)).sort()).toEqual(['N3', 'a.deck.md'])
  })

  it('"leave it": this version is not offered again in this vault', async () => {
    expect(await handlers['market:contentDismiss'](ev, ITEM, '1.1.0')).toBe(true)
    expect((await handlers['market:contentState'](ev, [{ itemId: ITEM, folder: FOLDER }])).items[ITEM].dismissed).toBe('1.1.0')
  })
})

describe('the plugin install path refuses what the server marks as content', () => {
  it('an add-on package + kind content → refused; kind unreadable → refused; a plain plugin package is not asked about', async () => {
    const addon = await pack({ main: 'main.js' }, { 'main.js': 'x' })
    await expect(assertNotContentAddon(addon, ITEM, async () => ({ kind: 'content' }))).rejects.toThrow('install: content add-on')
    await expect(assertNotContentAddon(addon, ITEM, async () => null)).rejects.toThrow('resolve: add-on kind unreadable')
    // 服务端答了、却没说种类(addon 那一格没有 kind)= 不知道 = 不放行(返修 E 第二轮第 4 条)
    await expect(assertNotContentAddon(addon, ITEM, async () => ({ kind: null }))).rejects.toThrow('resolve: add-on kind unreadable')
    await expect(assertNotContentAddon(addon, ITEM, async () => ({ kind: 'feature' }))).resolves.toBeUndefined()
    // 不认识的种类(非空、也不是 content)同样是不知道:只放行认得的 feature / adapter(返修 E 第三轮第 4 条)
    await expect(assertNotContentAddon(addon, ITEM, async () => ({ kind: 'mystery' }))).rejects.toThrow('resolve: add-on kind unreadable')
    await expect(assertNotContentAddon(addon, ITEM, async () => ({ kind: 'adapter' }))).resolves.toBeUndefined()
    const kind = vi.fn(async () => ({ kind: 'content' }))
    await assertNotContentAddon(await zip({ 'manifest.json': JSON.stringify({ id: 'p', version: '1', main: 'main.js' }), 'main.js': 'x' }), ITEM, kind)
    expect(kind).not.toHaveBeenCalled()
  })
})

// 后续小包 G ⑨:更新检查拿自己 lookup 到的条目详情判种类(和 kind() 读的同一个 /api/market/items/:id);来源条目不问(同手动安装)
it('the update check\'s kind reading: feature / adapter = code; content, none, unknown = not code; store-source items are not asked', () => {
  const isSource = (id: string) => id.startsWith('src:')
  expect(storeItemAddonKind({ id: 'a', addon: { kind: 'feature' } }, isSource)).toBe('code')
  expect(storeItemAddonKind({ id: 'a', addon: { kind: 'adapter' } }, isSource)).toBe('code')
  for (const addon of [{ kind: 'content' }, { kind: null }, { kind: 'mystery' }, null, undefined]) expect(storeItemAddonKind({ id: 'a', addon }, isSource)).toBe('not-code')
  expect(storeItemAddonKind({ id: 'src:x', addon: { kind: 'content' } }, isSource)).toBeUndefined()
})
