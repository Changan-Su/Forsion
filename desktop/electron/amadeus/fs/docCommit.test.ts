// Conditional document write (doc:commit) + pre-write backups + document ids (2026-12-19, document plugins phase 2 preconditions).
// Negative controls (run 2026-12-19): drop the version compare in commitDocBytes → 4 red ("stale write is refused",
// "two commits from the same version", "expected null", "file gone"); move the read + compare in front of withPathLock →
// "two commits from the same version" red; run without withPathLock at all → that one and "a sync write that arrives
// while the commit holds the lock" red; make saveVersion failures non-fatal → "backup failure writes nothing" red.
// Negative control (run 2026-12-19): skip the realpath check in commitDocBytes → "a folder symlink inside the vault that
// leads outside" red (the commit resolves ok and writes the file outside the vault).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { IPC, type DocCommitResult, type DocReadResult } from '@amadeus-shared/ipc'

vi.mock('electron', () => ({ dialog: {} }))

const { VaultManager } = await import('./vaultManager')
const { VaultIndex } = await import('./vaultIndex')
const { registerVaultHandlers } = await import('./vaultHandlers')
const { createDocStore, REVIVE_MS } = await import('./docStore')
const { withTextWriteLock } = await import('./textWriteLock')
const { officeLockHolder } = await import('./docCommit')

type Handler = (event: unknown, ...args: unknown[]) => unknown
const sha = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex')
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)

const temps: string[] = []
const tmp = async (prefix: string): Promise<string> => { const d = await fs.mkdtemp(path.join(os.tmpdir(), prefix)); temps.push(d); return d }

async function setup(opts: { now?: () => number; maxPerDoc?: number } = {}) {
  const root = await tmp('amx-doccommit-')
  const storeRoot = await tmp('amx-docstore-')
  const vault = new VaultManager()
  vault.setRoot(root)
  const index = new VaultIndex(vault)
  await index.build()
  const store = createDocStore({
    root: () => storeRoot,
    now: opts.now,
    maxPerDoc: opts.maxPerDoc,
    log: () => {},
    exists: (r, rel) => fs.lstat(path.join(r, rel)).then(() => true, (e: NodeJS.ErrnoException) => e?.code !== 'ENOENT'),
  })
  vault.addMoveListener((r, from, to) => { void store.moved(r, from, to) })
  const handlers = new Map<string, Handler>()
  registerVaultHandlers({
    vault, index, docStore: store,
    handle: (channel, fn) => { handlers.set(channel, fn as Handler) },
    rememberPage: async () => {},
    notifyAll: () => {},
  })
  const call = <T>(ch: string, ...args: unknown[]) => handlers.get(ch)!(null, ...args) as Promise<T>
  const put = (rel: string, s: string) => fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }).then(() => fs.writeFile(path.join(root, rel), s))
  const disk = (rel: string) => fs.readFile(path.join(root, rel), 'utf8')
  return {
    root, storeRoot, vault, store, handlers, put, disk,
    commit: (rel: string, s: string, expected: string | null, docId?: string) => call<DocCommitResult>(IPC.docCommit, rel, bytes(s), { expected, ...(docId ? { docId } : {}) }),
    legacyWrite: (rel: string, s: string) => call<void>(IPC.saveVaultBytes, rel, bytes(s)),
    read: (rel: string) => call<DocReadResult>(IPC.docRead, rel),
    id: (rel: string) => call<string | null>(IPC.docId, rel),
    versions: (rel: string) => call<Array<{ id: string; version: string }>>(IPC.docVersions, rel),
    readVersion: (rel: string, id: string) => call<Uint8Array | null>(IPC.docReadVersion, rel, id),
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(temps.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})

describe('doc:commit — the write only lands on the version you read', () => {
  it('matching version writes and returns the new version; read gives bytes + version', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    const r = await h.read('a.docx')
    expect(r).toMatchObject({ ok: true, version: sha('v1') })
    const c = await h.commit('a.docx', 'v2', sha('v1'))
    expect(c).toMatchObject({ ok: true, version: sha('v2') })
    expect(await h.disk('a.docx')).toBe('v2')
  })

  it('stale write is refused: nothing written, current version returned (sync landed in between)', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    // A sync download takes the same lock and replaces the file.
    await withTextWriteLock(path.join(h.root, 'a.docx'), () => fs.writeFile(path.join(h.root, 'a.docx'), 'from-sync'))
    const c = await h.commit('a.docx', 'plugin', sha('v1'))
    expect(c).toEqual({ ok: false, reason: 'version-mismatch', current: sha('from-sync') })
    expect(await h.disk('a.docx')).toBe('from-sync')
    expect(await h.versions('a.docx')).toEqual([])
  })

  it('two commits from the same version: exactly one lands', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    const [x, y] = await Promise.all([h.commit('a.docx', 'left', sha('v1')), h.commit('a.docx', 'right', sha('v1'))])
    expect([x.ok, y.ok].sort()).toEqual([false, true])
    const winner = x.ok ? 'left' : 'right'
    expect(await h.disk('a.docx')).toBe(winner)
    expect((x.ok ? y : x)).toMatchObject({ reason: 'version-mismatch', current: sha(winner) })
  })

  it('a sync write that arrives while the commit holds the lock waits for it (compare and write are one step)', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let checked!: () => void
    const passedCheck = new Promise<void>((r) => { checked = r })
    const { commitDocBytes } = await import('./docCommit')
    const withPathLock = <T>(rel: string, fn: () => Promise<T>) => withTextWriteLock(h.vault.absPath(rel), fn)
    const pending = commitDocBytes({ vault: h.vault, store: h.store, withPathLock, afterCheck: async () => { checked(); await gate } }, 'a.docx', bytes('plugin'), { expected: sha('v1') })
    await passedCheck
    let syncWrote = false
    const sync = withTextWriteLock(path.join(h.root, 'a.docx'), async () => {
      // sync's own CAS: it expected v1 too
      const cur = await fs.readFile(path.join(h.root, 'a.docx'))
      if (sha(cur) === sha('v1')) { await fs.writeFile(path.join(h.root, 'a.docx'), 'from-sync'); syncWrote = true }
    })
    await new Promise((r) => setTimeout(r, 30))
    expect(syncWrote).toBe(false)
    release()
    expect(await pending).toMatchObject({ ok: true })
    await sync
    expect(syncWrote).toBe(false) // sync saw the plugin's version and backed off
    expect(await h.disk('a.docx')).toBe('plugin')
  })

  it('another writer right after our rename: verify-failed with what is there now, their bytes survive (no write-back)', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    const { commitDocBytes } = await import('./docCommit')
    const withPathLock = <T>(rel: string, fn: () => Promise<T>) => withTextWriteLock(h.vault.absPath(rel), fn)
    const r = await commitDocBytes({ vault: h.vault, store: h.store, withPathLock, afterWrite: () => fs.writeFile(path.join(h.root, 'a.docx'), 'word') }, 'a.docx', bytes('plugin'), { expected: sha('v1') })
    expect(r).toEqual({ ok: false, reason: 'verify-failed', current: sha('word'), written: true })
    expect(await h.disk('a.docx')).toBe('word')
    expect((await h.versions('a.docx')).map((v) => v.version)).toEqual([sha('v1')])
  })

  it('read-back that fails rejects and deletes nothing (unreadable is not wrong)', async () => {
    const h = await setup()
    const { commitDocBytes } = await import('./docCommit')
    const withPathLock = <T>(rel: string, fn: () => Promise<T>) => withTextWriteLock(h.vault.absPath(rel), fn)
    const real = fs.readFile.bind(fs)
    const afterWrite = async () => {
      vi.spyOn(fs, 'readFile').mockImplementation((async (f: string, ...rest: unknown[]) => {
        if (String(f).endsWith(`${path.sep}new.docx`)) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        return (real as any)(f, ...rest)
      }) as never)
    }
    await expect(commitDocBytes({ vault: h.vault, store: h.store, withPathLock, afterWrite }, 'new.docx', bytes('n'), { expected: null })).rejects.toThrow('EIO')
    vi.restoreAllMocks()
    expect(await h.disk('new.docx')).toBe('n')
  })

  it('create is exclusive: a file that appears after the check is not replaced', async () => {
    const h = await setup()
    const { commitDocBytes } = await import('./docCommit')
    const withPathLock = <T>(rel: string, fn: () => Promise<T>) => withTextWriteLock(h.vault.absPath(rel), fn)
    const r = await commitDocBytes({ vault: h.vault, store: h.store, withPathLock, afterCheck: () => fs.writeFile(path.join(h.root, 'c.docx'), 'theirs') }, 'c.docx', bytes('mine'), { expected: null })
    expect(r).toEqual({ ok: false, reason: 'version-mismatch', current: sha('theirs') })
    expect(await h.disk('c.docx')).toBe('theirs')
    expect((await fs.readdir(h.root)).filter((n) => n.includes('.tmp-'))).toEqual([])
  })

  it('expected null = create only: refused when the file exists, creates when it does not', async () => {
    const h = await setup()
    await h.put('a.docx', 'there')
    expect(await h.commit('a.docx', 'new', null)).toEqual({ ok: false, reason: 'version-mismatch', current: sha('there') })
    expect(await h.commit('sub/b.docx', 'new', null)).toMatchObject({ ok: true, version: sha('new'), created: true })
    expect(await h.disk('sub/b.docx')).toBe('new')
  })

  it('file gone since the read: refused with current null, not re-created', async () => {
    const h = await setup()
    expect(await h.commit('gone.docx', 'x', sha('old'))).toEqual({ ok: false, reason: 'version-mismatch', current: null })
    await expect(fs.access(path.join(h.root, 'gone.docx'))).rejects.toThrow()
  })

  it('bad expected is a caller error, not a blind write', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    await expect(h.handlers.get(IPC.docCommit)!(null, 'a.docx', bytes('x'), {})).rejects.toThrow(/expected/)
    await expect(h.handlers.get(IPC.docCommit)!(null, 'a.docx', bytes('x'), { expected: 'abc' })).rejects.toThrow(/expected/)
    expect(await h.disk('a.docx')).toBe('v1')
  })

  it('unreadable is not empty: read reports unreadable, commit rejects and writes nothing', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    const real = fs.readFile.bind(fs)
    vi.spyOn(fs, 'readFile').mockImplementation((async (f: string, ...rest: unknown[]) => {
      if (String(f).endsWith(`${path.sep}a.docx`)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      return (real as any)(f, ...rest)
    }) as never)
    expect(await h.read('a.docx')).toMatchObject({ ok: false, reason: 'unreadable' })
    await expect(h.commit('a.docx', 'x', null)).rejects.toThrow(/EACCES/)
    vi.restoreAllMocks()
    expect(await h.disk('a.docx')).toBe('v1')
  })

  it('read of a missing file says missing', async () => {
    const h = await setup()
    expect(await h.read('nope.docx')).toEqual({ ok: false, reason: 'missing' })
  })

  it('another program holding it open (Word ~$ owner file) refuses the write', async () => {
    const h = await setup()
    await h.put('Report.docx', 'v1')
    await h.put('~$port.docx', 'owner')
    expect(await h.commit('Report.docx', 'v2', sha('v1'))).toEqual({ ok: false, reason: 'open-elsewhere', current: sha('v1'), lockFile: '~$port.docx' })
    expect(await h.disk('Report.docx')).toBe('v1')
  })

  it('lock-file matching: Excel full name, Word short / truncated names, LibreOffice; unrelated files no', async () => {
    const dir = await tmp('amx-lock-')
    const at = (n: string) => path.join(dir, n)
    expect(await officeLockHolder(at('Book.xlsx'))).toBeNull()
    await fs.writeFile(at('~$Book.xlsx'), '')
    expect(await officeLockHolder(at('Book.xlsx'))).toBe('~$Book.xlsx')
    await fs.writeFile(at('~$ng name.docx'), '')
    expect(await officeLockHolder(at('Long name.docx'))).toBe('~$ng name.docx')
    await fs.writeFile(at('~$eports.docx'), '')
    expect(await officeLockHolder(at('Reports.docx'))).toBe('~$eports.docx')
    await fs.writeFile(at('.~lock.Deck.pptx#'), '')
    expect(await officeLockHolder(at('Deck.pptx'))).toBe('.~lock.Deck.pptx#')
    expect(await officeLockHolder(at('Other.pptx'))).toBeNull()
  })
})

describe('codex review fixes (2026-12-19)', () => {
  it('same bytes, different document (a copy put in its place) is refused when the caller passes its docId', async () => {
    const h = await setup()
    await h.put('a.docx', 'same')
    const r = await h.read('a.docx')
    expect(r.ok && r.docId).toMatch(/^d-/)
    const docId = r.ok ? r.docId! : ''
    await fs.rm(path.join(h.root, 'a.docx'))
    await h.store.removed(h.root, 'a.docx')
    // someone else's identical file in its place
    await h.put('a.docx', 'same')
    const other = await h.store.idFor(h.root, 'a.docx', { create: true })
    expect(other).not.toBe(docId)
    expect(await h.commit('a.docx', 'mine', sha('same'), docId)).toEqual({ ok: false, reason: 'not-same-document', current: sha('same') })
    expect(await h.disk('a.docx')).toBe('same')
  })

  it('once a document has an id, blind writeBytes / writeFile on it are refused; unclaimed files unchanged', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    await h.put('free.docx', 'x')
    await h.id('a.docx')
    await expect(h.legacyWrite('a.docx', 'blind')).rejects.toThrow(/commitBytes/)
    await expect(h.handlers.get(IPC.writeTextFile)!(null, 'a.docx', 'blind')).rejects.toThrow(/commitBytes/)
    expect(await h.disk('a.docx')).toBe('v1')
    await h.legacyWrite('free.docx', 'ok')
    expect(await h.disk('free.docx')).toBe('ok')
  })

  it('a save landing while the backup is stored is caught by the second check (nothing written)', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    const real = h.store.saveVersion.bind(h.store)
    vi.spyOn(h.store, 'saveVersion').mockImplementationOnce(async (...args) => {
      await real(...args)
      await fs.writeFile(path.join(h.root, 'a.docx'), 'word-saved')
    })
    expect(await h.commit('a.docx', 'plugin', sha('v1'))).toEqual({ ok: false, reason: 'version-mismatch', current: sha('word-saved') })
    expect(await h.disk('a.docx')).toBe('word-saved')
  })

  it('a symbolic link is not written through', async () => {
    const h = await setup()
    await h.put('real.docx', 'v1')
    await fs.symlink(path.join(h.root, 'real.docx'), path.join(h.root, 'link.docx'))
    await expect(h.commit('link.docx', 'x', sha('v1'))).rejects.toThrow(/symbolic link/)
    expect(await h.disk('real.docx')).toBe('v1')
  })

  it('a folder symlink inside the vault that leads outside: no read, no id, no write, no create (realpath outside = refused)', async () => {
    const h = await setup()
    const outside = await tmp('amx-outside-')
    await fs.writeFile(path.join(outside, 'x.docx'), 'v1')
    await fs.symlink(outside, path.join(h.root, 'linked'))
    expect(await h.read('linked/x.docx')).toMatchObject({ ok: false, reason: 'unreadable' })
    await expect(h.id('linked/x.docx')).rejects.toThrow(/outside the vault/)
    await expect(h.commit('linked/x.docx', 'x', sha('v1'))).rejects.toThrow(/outside the vault/)
    await expect(h.commit('linked/new.docx', 'x', null)).rejects.toThrow(/outside the vault/)
    expect(await fs.readFile(path.join(outside, 'x.docx'), 'utf8')).toBe('v1')
    await expect(fs.stat(path.join(outside, 'new.docx'))).rejects.toThrow(/ENOENT/)
  })

  it('resolvesInside: a folder whose name starts with two dots is inside; .. itself is not', async () => {
    const { resolvesInside } = await import('./docCommit')
    const root = await tmp('amx-dots-')
    await fs.mkdir(path.join(root, '..meeting'))
    expect(await resolvesInside(root, path.join(root, '..meeting', 'a.docx'))).toBe(true)
    expect(await resolvesInside(root, path.join(root, '..', 'x.docx'))).toBe(false)
  })

  it('a folder symlink that stays inside the vault still works', async () => {
    const h = await setup()
    await h.put('real/a.docx', 'v1')
    await fs.symlink(path.join(h.root, 'real'), path.join(h.root, 'alias'))
    expect(await h.read('alias/a.docx')).toMatchObject({ ok: true, version: sha('v1') })
    expect(await h.commit('alias/a.docx', 'v2', sha('v1'))).toMatchObject({ ok: true })
  })

  it('non-byte payloads over IPC are refused, never written as an empty file', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    for (const bad of [null, 3, 'text', [1, 2]]) {
      await expect(Promise.resolve().then(() => h.handlers.get(IPC.docCommit)!(null, 'a.docx', bad, { expected: sha('v1') }))).rejects.toThrow(/Uint8Array/)
    }
    expect(await h.disk('a.docx')).toBe('v1')
  })

  it('./a.docx and a.docx are the same document', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    expect(await h.id('./a.docx')).toBe(await h.id('a.docx'))
  })

  it('keeps the original file permissions', async () => {
    if (process.platform === 'win32') return
    const h = await setup()
    await h.put('a.docx', 'v1')
    await fs.chmod(path.join(h.root, 'a.docx'), 0o600)
    await h.commit('a.docx', 'v2', sha('v1'))
    expect((await fs.stat(path.join(h.root, 'a.docx'))).mode & 0o777).toBe(0o600)
  })

  it('a clock moved backwards never prunes the backup just taken', async () => {
    let t = 10_000
    const h = await setup({ now: () => t, maxPerDoc: 2 })
    await h.put('a.docx', 'v0')
    for (let i = 1; i <= 3; i++) { t += 100; await h.commit('a.docx', `v${i}`, sha(`v${i - 1}`)) }
    t = 1 // clock jumps back
    await h.commit('a.docx', 'v4', sha('v3'))
    expect((await h.versions('a.docx')).map((v) => v.version)).toEqual([sha('v3'), sha('v2')])
  })

  it('a missing blob behind an index row is not a backup: the next overwrite stores it again', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    await h.commit('a.docx', 'v2', sha('v1'))
    const id = await h.id('a.docx')
    const dir = path.join(h.storeRoot, (await fs.readdir(h.storeRoot))[0], 'versions', id!)
    for (const f of (await fs.readdir(dir)).filter((n) => n.endsWith('.bin'))) await fs.rm(path.join(dir, f))
    // v2 is on disk; overwrite back to v1 then to v2 again: the v2 pre-image must be stored for real
    await h.commit('a.docx', 'v1b', sha('v2'))
    const list = await h.versions('a.docx')
    expect(Buffer.from((await h.readVersion('a.docx', list[0].id))!).toString()).toBe('v2')
  })

  it('a damaged backup is not handed out', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    await h.commit('a.docx', 'v2', sha('v1'))
    const id = await h.id('a.docx')
    const dir = path.join(h.storeRoot, (await fs.readdir(h.storeRoot))[0], 'versions', id!)
    const blob = (await fs.readdir(dir)).find((n) => n.endsWith('.bin'))!
    await fs.writeFile(path.join(dir, blob), 'v') // truncated
    const list = await h.versions('a.docx')
    await expect(h.readVersion('a.docx', list[0].id)).rejects.toThrow(/damaged/)
  })

  it('moving a folder does not resurrect a deleted document inside it', async () => {
    const h = await setup()
    await h.put('P/Old.docx', 'old')
    const id = await h.id('P/Old.docx')
    await fs.rm(path.join(h.root, 'P/Old.docx'))
    await h.store.removed(h.root, 'P/Old.docx')
    await h.put('P/keep.txt', 'k')
    await h.vault.moveEntry('P', 'Archive')
    await h.store.settle()
    await h.put('Archive/Old.docx', 'new content')
    expect(await h.id('Archive/Old.docx')).not.toBe(id)
  })

  it('a lost create race leaves no id bound to the path', async () => {
    const h = await setup()
    const { commitDocBytes } = await import('./docCommit')
    const withPathLock = <T>(rel: string, fn: () => Promise<T>) => withTextWriteLock(h.vault.absPath(rel), fn)
    await commitDocBytes({ vault: h.vault, store: h.store, withPathLock, afterCheck: () => fs.writeFile(path.join(h.root, 'c.docx'), 'theirs') }, 'c.docx', bytes('mine'), { expected: null })
    expect(await h.store.idFor(h.root, 'c.docx')).toBeNull()
  })
})

describe('backups before each overwrite', () => {
  it('every overwrite keeps the replaced bytes; restorable through the same conditional write', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    await h.commit('a.docx', 'v2', sha('v1'))
    await h.commit('a.docx', 'v3', sha('v2'))
    const list = await h.versions('a.docx')
    expect(list.map((v) => v.version)).toEqual([sha('v2'), sha('v1')])
    const old = await h.readVersion('a.docx', list[1].id)
    expect(Buffer.from(old!).toString()).toBe('v1')
    expect(await h.commit('a.docx', 'v1', sha('v3'))).toMatchObject({ ok: true })
    expect((await h.versions('a.docx'))[0].version).toBe(sha('v3'))
  })

  it('backup failure writes nothing', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    vi.spyOn(h.store, 'saveVersion').mockRejectedValueOnce(new Error('disk full'))
    await expect(h.commit('a.docx', 'v2', sha('v1'))).rejects.toThrow('disk full')
    expect(await h.disk('a.docx')).toBe('v1')
  })

  it('same bytes = no write, no backup', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    expect(await h.commit('a.docx', 'v1', sha('v1'))).toMatchObject({ ok: true, unchanged: true })
    expect(await h.versions('a.docx')).toEqual([])
  })

  it('keeps the newest N per document', async () => {
    let t = 1_000
    const h = await setup({ now: () => (t += 10), maxPerDoc: 3 })
    await h.put('a.docx', 'v0')
    for (let i = 1; i <= 5; i++) await h.commit('a.docx', `v${i}`, sha(`v${i - 1}`))
    const list = await h.versions('a.docx')
    expect(list.map((v) => v.version)).toEqual([sha('v4'), sha('v3'), sha('v2')])
    const id = await h.id('a.docx')
    const files = (await fs.readdir(path.join(h.storeRoot, (await fs.readdir(h.storeRoot))[0], 'versions', id!))).filter((f) => f.endsWith('.bin'))
    expect(files).toHaveLength(3)
  })

  it('backups follow a rename made in the app', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    await h.commit('a.docx', 'v2', sha('v1'))
    await h.vault.moveEntry('a.docx', 'dir/b.docx')
    await h.store.settle()
    expect((await h.versions('dir/b.docx')).map((v) => v.version)).toEqual([sha('v1')])
  })
})

describe('document id', () => {
  it('follows in-app file and folder moves; a copy gets its own', async () => {
    const h = await setup()
    await h.put('f/a.docx', 'v1')
    const id = await h.id('f/a.docx')
    expect(id).toMatch(/^d-/)
    await h.vault.moveEntry('f/a.docx', 'f/b.docx')
    await h.store.settle()
    expect(await h.id('f/b.docx')).toBe(id)
    await h.vault.moveEntry('f', 'g')
    await h.store.settle()
    expect(await h.id('g/b.docx')).toBe(id)
    await fs.copyFile(path.join(h.root, 'g/b.docx'), path.join(h.root, 'g/copy.docx'))
    await h.store.added(h.root, 'g/copy.docx', sha('v1'))
    expect(await h.id('g/copy.docx')).not.toBe(id)
    expect(await h.id('g/b.docx')).toBe(id)
  })

  it('external rename (Finder: add before unlink) keeps the id when the content matches', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    const id = await h.id('a.docx')
    await fs.rename(path.join(h.root, 'a.docx'), path.join(h.root, 'b.docx'))
    await h.store.added(h.root, 'b.docx', sha('v1'))
    await h.store.removed(h.root, 'a.docx')
    expect(await h.id('b.docx')).toBe(id)
    expect(await h.store.idFor(h.root, 'a.docx')).toBeNull()
  })

  it('a different file later created under the same name does not inherit', async () => {
    let t = 1_000_000
    const h = await setup({ now: () => t })
    await h.put('a.docx', 'v1')
    const id = await h.id('a.docx')
    await fs.rm(path.join(h.root, 'a.docx'))
    await h.store.removed(h.root, 'a.docx')
    t += REVIVE_MS + 1
    await h.put('a.docx', 'someone else')
    await h.store.added(h.root, 'a.docx', sha('someone else'))
    expect(await h.id('a.docx')).not.toBe(id)
  })

  it('delete-then-rename save of the same path within the window keeps the id', async () => {
    const t = 1_000_000
    const h = await setup({ now: () => t })
    await h.put('a.docx', 'v1')
    const id = await h.id('a.docx')
    await h.store.removed(h.root, 'a.docx')
    await h.put('a.docx', 'v2')
    await h.store.added(h.root, 'a.docx', sha('v2'))
    expect(await h.id('a.docx')).toBe(id)
  })

  it('ambiguous content match (two gone documents with the same bytes) never guesses', async () => {
    const h = await setup()
    await h.put('a.docx', 'same')
    await h.put('b.docx', 'same')
    const ida = await h.id('a.docx'), idb = await h.id('b.docx')
    await fs.rm(path.join(h.root, 'a.docx')); await fs.rm(path.join(h.root, 'b.docx'))
    await h.store.removed(h.root, 'a.docx'); await h.store.removed(h.root, 'b.docx')
    await h.put('c.docx', 'same')
    await h.store.added(h.root, 'c.docx', sha('same'))
    const idc = await h.id('c.docx')
    expect([ida, idb]).not.toContain(idc)
  })

  it('an id table that does not parse is kept aside, never overwritten', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    await h.id('a.docx')
    const dir = path.join(h.storeRoot, (await fs.readdir(h.storeRoot))[0])
    await fs.writeFile(path.join(dir, 'ids.json'), '{broken')
    expect(await h.id('a.docx')).toMatch(/^d-/)
    const names = await fs.readdir(dir)
    const aside = names.find((n) => n.startsWith('ids.json.corrupt-'))!
    expect(await fs.readFile(path.join(dir, aside), 'utf8')).toBe('{broken')
  })

  it('an id table that cannot be read rejects (unknown, not empty)', async () => {
    const h = await setup()
    await h.put('a.docx', 'v1')
    await h.id('a.docx')
    const real = fs.readFile.bind(fs)
    vi.spyOn(fs, 'readFile').mockImplementation((async (f: string, ...rest: unknown[]) => {
      if (String(f).endsWith('ids.json')) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return (real as any)(f, ...rest)
    }) as never)
    await expect(h.id('a.docx')).rejects.toThrow('EIO')
    await expect(h.commit('a.docx', 'v2', sha('v1'))).rejects.toThrow('EIO')
    vi.restoreAllMocks()
    expect(await h.disk('a.docx')).toBe('v1')
  })
})

it('reads the committed version when a read follows an in-flight save', async () => {
  const h = await setup()
  await h.put('a.docx', 'old')
  const commit = h.commit('a.docx', 'new', sha('old'))
  const read = h.read('./a.docx')
  expect(await commit).toMatchObject({ ok: true })
  expect(await read).toMatchObject({ ok: true, version: sha('new') })
})

it('does not resolve a queued document read against the next vault', async () => {
  const h = await setup()
  await h.put('a.docx', 'old')
  const other = await tmp('next-vault-')
  await fs.writeFile(path.join(other, 'a.docx'), 'other')
  const read = h.read('a.docx')
  h.vault.setRoot(other)
  expect(await read).toMatchObject({ ok: false })
})

it('returns unreadable if a document parent is a file', async () => {
  const h = await setup()
  await h.put('file', 'data')
  // Windows reports ENOENT here, the others ENOTDIR.
  expect(await h.read('file/a.docx')).toMatchObject({ ok: false, reason: process.platform === 'win32' ? 'missing' : 'unreadable' })
})
