/**
 * 内容拓展的主进程入口(C7):服务端说它是内容才装、读不出种类不装、本机整包检查不过不装;没有智库 / 在线智库 / 记录读不出
 * 时什么都不做;退掉只按记录、只动没改过的;插件安装那条路遇到服务端标成内容的条目一律拒。真文件系统(临时目录)+ 假 ipc。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { assertNotContentAddon, registerMarketContentIpc, type MarketContentDeps } from './marketContentIpc'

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
    trash: vi.fn(async (rel: string, r: string) => { expect(r).toBe(root); trashed.push(rel); rmSync(join(root, ...rel.split('/')), { recursive: true }) }),
    kind: vi.fn(async () => ({ kind: 'content' })),
    download: vi.fn(async () => ({ info: { type: 'amadeus-plugin', version: '1.0.0' }, buf: await pack() })),
    ledgerFile: join(tmp, 'home', '.market-content', 'installs.json'),
  }
  registerMarketContentIpc({ handle: (ch, fn) => { handlers[ch] = fn as never } }, deps)
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))
const ev = { sender: { isDestroyed: () => false, send: () => {} } }
const install = (opts: Record<string, unknown> = { folder: FOLDER }) => handlers['market:contentInstall'](ev, ITEM, opts)
const vaultTree = (): string[] => existsSync(join(root, 'Plugins')) ? readdirSync(join(root, 'Plugins'), { recursive: true }).map(String).sort() : []

describe('install', () => {
  it('places the checked files into the folder and records them (version, per-file digest)', async () => {
    expect(await install()).toEqual({ ok: true, folder: FOLDER, files: 2, bytes: 12, version: '1.0.0', recorded: true })
    expect(readFileSync(join(root, FOLDER, 'N3', 'b.deck.md'), 'utf8')).toBe('deck b')
    const ledger = JSON.parse(readFileSync(deps.ledgerFile, 'utf8'))
    expect(ledger.records).toHaveLength(1)
    expect(ledger.records[0]).toMatchObject({ vault: root, itemId: ITEM, folder: FOLDER, version: '1.0.0' })
    expect(ledger.records[0].files.map((f: { path: string }) => f.path)).toEqual(['N3/b.deck.md', 'a.deck.md'])
    const st = await handlers['market:contentState'](ev, [{ itemId: ITEM, folder: FOLDER }])
    expect(st.items[ITEM]).toEqual({ records: [{ folder: FOLDER, version: '1.0.0', files: 2, bytes: 12 }], folder: 'present', dismissed: null })
    // 同一个文件夹再放一次:不覆盖
    expect(await install()).toMatchObject({ ok: false, code: 'exists' })
    // 另存一份新的:旁边一个文件夹
    expect(await install({ folder: FOLDER, copy: true })).toMatchObject({ ok: true, folder: `${FOLDER} (v1.0.0)` })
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
    expect(existsSync(deps.ledgerFile)).toBe(false)
  })
})

describe('remove', () => {
  it('unchanged → into the vault trash; the record goes; a deck with progress written into it stays', async () => {
    await install()
    writeFileSync(join(root, FOLDER, 'N3', 'b.deck.md'), 'deck b\nprogress')
    expect(await handlers['market:contentRemovePlan'](ev, ITEM)).toEqual({ vault: true, records: [{ folder: FOLDER, version: '1.0.0', total: 2, unchanged: 1, modified: 1, missing: 0, extra: 0 }] })
    expect(await handlers['market:contentRemove'](ev, ITEM)).toEqual({ vault: true, trashed: 1, kept: 1, folders: [FOLDER] })
    expect(trashed).toEqual([`${FOLDER}/a.deck.md`])
    expect(readFileSync(join(root, FOLDER, 'N3', 'b.deck.md'), 'utf8')).toBe('deck b\nprogress')
    expect(JSON.parse(readFileSync(deps.ledgerFile, 'utf8')).records).toEqual([])
  })

  it('no record (another device, a synced copy) or an unreadable record → not a single file is touched', async () => {
    mkdirSync(join(root, FOLDER), { recursive: true })
    writeFileSync(join(root, FOLDER, 'a.deck.md'), 'deck a')
    expect(await handlers['market:contentRemove'](ev, ITEM)).toEqual({ vault: true, trashed: 0, kept: 0, folders: [] })
    await install({ folder: 'Plugins/other' })
    writeFileSync(deps.ledgerFile, '')
    expect(await handlers['market:contentRemovePlan'](ev, ITEM)).toEqual({ vault: true, unknown: true, records: [] })
    expect(await handlers['market:contentRemove'](ev, ITEM)).toMatchObject({ unknown: true, trashed: 0 })
    expect(trashed).toEqual([])
    expect(vaultTree()).toEqual(['market-0b7c1f9e-4d2a-4c3b-9e8f-1a2b3c4d5e6f', 'market-0b7c1f9e-4d2a-4c3b-9e8f-1a2b3c4d5e6f/a.deck.md', 'other', 'other/N3', 'other/N3/b.deck.md', 'other/a.deck.md'])
  })

  it('records are per vault: another vault\'s record does nothing here', async () => {
    await install()
    const other = realpathSync(mkdtempSync(join(tmp, 'vault2-')))
    deps.vaultRoot = () => other
    expect(await handlers['market:contentRemovePlan'](ev, ITEM)).toEqual({ vault: true, records: [] })
    expect((await handlers['market:contentState'](ev, [{ itemId: ITEM, folder: FOLDER }])).items[ITEM]).toEqual({ records: [], folder: 'absent', dismissed: null })
  })

  it('"leave it": this version is not offered again in this vault', async () => {
    expect(await handlers['market:contentDismiss'](ev, ITEM, '1.1.0')).toBe(true)
    expect((await handlers['market:contentState'](ev, [{ itemId: ITEM, folder: FOLDER }])).items[ITEM].dismissed).toBe('1.1.0')
  })
})

describe('the plugin install path refuses what the server marks as content', () => {
  it('an add-on package + kind content → refused; kind unreadable → refused; a plain plugin package is not asked about', async () => {
    const addon = await pack({ main: 'main.js' }, { 'main.js': 'x' })
    await expect(assertNotContentAddon(addon, ITEM, undefined, async () => ({ kind: 'content' }))).rejects.toThrow('install: content add-on')
    await expect(assertNotContentAddon(addon, ITEM, undefined, async () => null)).rejects.toThrow('resolve: add-on kind unreadable')
    await expect(assertNotContentAddon(addon, ITEM, undefined, async () => ({ kind: 'feature' }))).resolves.toBeUndefined()
    const kind = vi.fn(async () => ({ kind: 'content' }))
    await assertNotContentAddon(await zip({ 'manifest.json': JSON.stringify({ id: 'p', version: '1', main: 'main.js' }), 'main.js': 'x' }), ITEM, undefined, kind)
    expect(kind).not.toHaveBeenCalled()
  })
})
