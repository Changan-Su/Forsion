/**
 * 内容拓展放进智库 / 退掉(C7)的落盘核心,真文件系统(临时目录)。钉:
 *  ① 整份成功或什么都没发生:中途失败不留暂存目录、不留目标;目标已经在了一个字节不写;每个文件只建新的;
 *  ② 暂存目录的名字两头都躲开(点开头 = 文件树不列;Extend 智库同步跳过的 `.tmp-<数>-<数>-<数>` 尾巴,规则从随包的 Extend 里读);
 *  ③ 拷之前就整包拒:Windows 保留名、路径太长(按暂存路径算)、写到智库外面(链接);
 *  ④ 退掉只动没改过的:整份没动过 = 整个文件夹一条进回收站;改过 / 读不出的留下;记录读不出 = 不知道,不写回。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ContentFile } from './addonContent'
import { ContentError, SYNC_IGNORED_TMP, copyFolderFor, createContentLedger, folderState, placeContent, planRemoval, recordFiles, removeContent, safeFolder, stagingName, type ContentRecord, type TrashIfSame } from './marketContent'

const file = (rel: string, text: string): ContentFile => { const bytes = Buffer.from(text); return { rel, bytes, sha256: createHash('sha256').update(bytes).digest('hex') } }
const FILES = [file('a.deck.md', 'deck a'), file('N3/b.deck.md', 'deck b'), file('N3/audio/c.mp3', 'mp3')]
const FOLDER = 'Plugins/market-0b7c1f9e-4d2a-4c3b-9e8f-1a2b3c4d5e6f'
let tmp = '', root = ''
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'c7-')); root = realpathSync(mkdtempSync(join(tmp, 'vault-'))) })
afterEach(() => { try { chmodSync(join(root, FOLDER, 'N3', 'b.deck.md'), 0o644) } catch { /* */ } rmSync(tmp, { recursive: true, force: true }) })
/** 智库里所有的东西(含点开头的),相对路径。 */
const tree = (dir = root, rel = ''): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const r = rel ? `${rel}/${e.name}` : e.name
  return e.isDirectory() ? [`${r}/`, ...tree(join(dir, e.name), r)] : [r]
})
const code = async (p: Promise<unknown>): Promise<string> => p.then(() => 'ok', (e) => (e instanceof ContentError ? e.code : String(e)))

describe('placeContent: all or nothing', () => {
  it('writes every file with the exact bytes, leaves no staging folder', async () => {
    expect(await placeContent(root, FOLDER, FILES)).toBe(3)
    expect(tree()).toEqual(['Plugins/', `${FOLDER}/`, `${FOLDER}/N3/`, `${FOLDER}/N3/audio/`, `${FOLDER}/N3/audio/c.mp3`, `${FOLDER}/N3/b.deck.md`, `${FOLDER}/a.deck.md`])
    expect(readFileSync(join(root, FOLDER, 'N3', 'b.deck.md'), 'utf8')).toBe('deck b')
  })

  it('a failure half way leaves nothing: no staging folder, no target (and the staging name is one sync skips)', async () => {
    mkdirSync(join(root, 'Plugins'))
    writeFileSync(join(root, 'Plugins', 'keep.md'), 'mine')
    let staging = ''
    const r = await code(placeContent(root, FOLDER, FILES, { onStaging: (d) => { staging = d }, beforeWrite: (i) => { if (i === 2) throw new Error('disk full') } }))
    expect(r).toBe('Error: disk full')
    expect(staging).not.toBe('')
    expect(existsSync(staging)).toBe(false)
    expect(tree()).toEqual(['Plugins/', 'Plugins/keep.md'])
  })

  it('the staging folder is hidden from the tree (dot) and skipped by Extend vault sync (the rule as shipped in the bundled Extend)', () => {
    const name = stagingName(join(root, FOLDER))
    expect(name.startsWith('.')).toBe(true)
    expect(SYNC_IGNORED_TMP.test(name)).toBe(true)
    // 随包的 Extend 里那两条忽略规则(isIgnoredName 与另一套同步的临时名判定):规则改了这里要跟着看
    const bundle = readFileSync(join(__dirname, '..', 'node_modules', '@forsion', 'extend', 'dist', 'desktop.mjs'), 'utf8')
    expect(bundle.includes('/\\.tmp-\\d+-\\d+-\\d+$/.test(')).toBe(true)
    expect(bundle.includes('/\\.tmp-[0-9]|')).toBe(true)
    expect(/\.tmp-[0-9]/.test(name)).toBe(true)
  })

  it('never overwrites: the target already there (a folder or a file, any case on a case-insensitive disk) → nothing written', async () => {
    mkdirSync(join(root, FOLDER), { recursive: true })
    writeFileSync(join(root, FOLDER, 'a.deck.md'), 'my own')
    expect(await code(placeContent(root, FOLDER, FILES))).toBe('exists')
    expect(readFileSync(join(root, FOLDER, 'a.deck.md'), 'utf8')).toBe('my own')
    expect(tree()).toEqual(['Plugins/', `${FOLDER}/`, `${FOLDER}/a.deck.md`])
  })

  it('refused before any write: Windows reserved names, paths too long once in this vault (the staging path counts)', async () => {
    expect(await code(placeContent(root, FOLDER, [file('ok.md', 'x'), file('sub/CON.md', 'x')]))).toBe('invalid')
    const long = `${'d'.repeat(120)}/${'f'.repeat(120)}.md`
    expect(await code(placeContent(root, `${'p'.repeat(240)}`, [file(long, 'x')]))).toBe('invalid')
    expect(tree()).toEqual([])
  })

  it('does not follow a link out of the vault', async () => {
    const outside = mkdtempSync(join(tmp, 'outside-'))
    symlinkSync(outside, join(root, 'Plugins'))
    expect(await code(placeContent(root, FOLDER, FILES))).toBe('outside')
    expect(readdirSync(outside)).toEqual([])
  })

  it('safeFolder: vault-relative folders only', () => {
    expect(safeFolder(' /Plugins/market-x/ ')).toBe('Plugins/market-x')
    for (const bad of ['', '/', '../x', 'a/../b', 'a/./b', '.trash/x', 'a/.hidden', 'a\\b', 'C:/x', 'a//b', 'a /b', 'a./b', 'a/b:c', 5, null, 'x'.repeat(201)]) expect(safeFolder(bad), String(bad)).toBeNull()
  })

  it('copyFolderFor: a sibling folder named after the version, never one that exists', async () => {
    expect(await copyFolderFor(root, FOLDER, '1.1.0')).toBe(`${FOLDER} (v1.1.0)`)
    mkdirSync(join(root, `${FOLDER} (v1.1.0)`), { recursive: true })
    expect(await copyFolderFor(root, FOLDER, '1.1.0')).toBe(`${FOLDER} (v1.1.0) 2`)
    expect(await copyFolderFor(root, FOLDER, '../x')).toMatch(/ \(\d{4}-\d{2}-\d{2}\)$/)
    expect(await folderState(root, FOLDER)).toBe('absent')
  })
})

describe('removal: only what is unchanged, only with a record', () => {
  const recordOf = (): ContentRecord => ({ vault: root, itemId: 'x', folder: FOLDER, version: '1.0.0', installedAt: 1, files: recordFiles(FILES) })
  // 同宿主那条(vaultHandlers 的 trash:putIfSame):挪的那一刻再核一次摘要
  const trashLog = (onCall?: () => void): { calls: string[]; trash: TrashIfSame } => {
    const calls: string[] = []
    return {
      calls,
      trash: async (items) => { onCall?.(); return items.map(({ rel, sha256 }) => {
        const abs = join(root, ...rel.split('/'))
        if (!existsSync(abs) || createHash('sha256').update(readFileSync(abs)).digest('hex') !== sha256) return false
        calls.push(rel); rmSync(abs); return true
      }) },
    }
  }

  it('untouched → every file into the trash (file by file: a file put in after the check is never swept along); the folders it made go', async () => {
    await placeContent(root, FOLDER, FILES)
    const t = trashLog()
    expect(await removeContent(root, recordOf(), t.trash)).toEqual({ trashed: 3, kept: 0, missing: 0 })
    expect(t.calls.sort()).toEqual([`${FOLDER}/N3/audio/c.mp3`, `${FOLDER}/N3/b.deck.md`, `${FOLDER}/a.deck.md`])
    expect(tree()).toEqual(['Plugins/'])
  })

  it('changed between the check and the move (an edit, a sync) → that file stays; a file added meanwhile stays, and so does its folder', async () => {
    await placeContent(root, FOLDER, FILES)
    const t = trashLog(() => { writeFileSync(join(root, FOLDER, 'a.deck.md'), 'deck a\nedited'); writeFileSync(join(root, FOLDER, 'new.md'), 'mine') })
    expect(await removeContent(root, recordOf(), t.trash)).toEqual({ trashed: 2, kept: 1, missing: 0 })
    expect(readFileSync(join(root, FOLDER, 'a.deck.md'), 'utf8')).toBe('deck a\nedited')
    expect(tree()).toEqual(['Plugins/', `${FOLDER}/`, `${FOLDER}/a.deck.md`, `${FOLDER}/new.md`])
  })

  it('a deck with review progress written into it stays; the rest goes file by file; emptied folders go, kept ones stay', async () => {
    await placeContent(root, FOLDER, FILES)
    writeFileSync(join(root, FOLDER, 'N3', 'b.deck.md'), 'deck b\nfsrs: {"c1":{}}')
    const plan = await planRemoval(root, recordOf())
    expect({ unchanged: plan.unchanged, modified: plan.modified, extra: plan.extra }).toEqual({ unchanged: ['a.deck.md', 'N3/audio/c.mp3'], modified: ['N3/b.deck.md'], extra: 0 })
    const t = trashLog()
    expect(await removeContent(root, recordOf(), t.trash)).toEqual({ trashed: 2, kept: 1, missing: 0 })
    expect(t.calls).toEqual([`${FOLDER}/a.deck.md`, `${FOLDER}/N3/audio/c.mp3`])
    expect(tree()).toEqual(['Plugins/', `${FOLDER}/`, `${FOLDER}/N3/`, `${FOLDER}/N3/b.deck.md`])
  })

  it('a file of the user\'s own in the folder, a missing one, an unreadable one: none trashed wholesale; unreadable is kept', async () => {
    await placeContent(root, FOLDER, FILES)
    writeFileSync(join(root, FOLDER, 'my-notes.md'), 'mine')
    rmSync(join(root, FOLDER, 'a.deck.md'))
    chmodSync(join(root, FOLDER, 'N3', 'b.deck.md'), 0o000)
    const plan = await planRemoval(root, recordOf())
    expect({ unchanged: plan.unchanged, missing: plan.missing, unknown: plan.unknown, extra: plan.extra }).toEqual({ unchanged: ['N3/audio/c.mp3'], missing: ['a.deck.md'], unknown: process.getuid?.() === 0 ? [] : ['N3/b.deck.md'], extra: 1 })
    const t = trashLog()
    await removeContent(root, recordOf(), t.trash)
    expect(t.calls).toEqual([`${FOLDER}/N3/audio/c.mp3`])
    expect(existsSync(join(root, FOLDER, 'my-notes.md'))).toBe(true)
  })
})

describe('the install record (on this device)', () => {
  it('missing = empty; corrupt = unknown: read says so, update refuses and leaves the file as it was', async () => {
    const f = join(tmp, 'state', 'installs.json')
    const ledger = createContentLedger(f)
    expect(await ledger.read(root)).toEqual({ records: [], dismissed: [], unclear: new Set() })
    await ledger.update((d) => { d.records.push({ vault: root, itemId: 'x', folder: FOLDER, version: '1', installedAt: 1, files: [{ path: 'a.md', sha256: 'a'.repeat(64), bytes: 1 }] }, { vault: '/other', itemId: 'y', folder: 'P/y', version: null, installedAt: 1, files: [] }, { junk: true }) })
    expect((await ledger.read(root))?.records.map((r) => r.itemId)).toEqual(['x'])
    await ledger.update((d) => { d.records.splice(0, 1) })
    expect(JSON.parse(readFileSync(f, 'utf8')).records).toEqual([{ vault: '/other', itemId: 'y', folder: 'P/y', version: null, installedAt: 1, files: [] }, { junk: true }]) // 认不出的原样留着
    writeFileSync(f, '')
    expect(await ledger.read(root)).toBeNull()
    expect(await ledger.readable()).toBe(false)
    expect(await code(ledger.update((d) => { d.records.length = 0 }))).toBe('ledger-unreadable')
    expect(readFileSync(f, 'utf8')).toBe('')
  })
})
