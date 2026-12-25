/** cloud.vaultConnect 'ask': nothing touches the account's notes until the owner connects them (stand-in account bundle).
 *  The same flow against the real sync engine is in unitNotesLinkEngine.test.ts. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCloudRuntime, type CloudRuntimeOptions } from '../../unit/cloudHost'
import { vaultConnectOf, vaultLink } from '../../unit/notesLink'
import { signDir, testKeyPair } from './bundleSignature.testutil'

/** What the stand-in bundle saw. `engines` is what amadeus:sync:get-all answers. */
interface Seen { created: number; started: number; restarted: number; stopped: number; resolved: any[]; syncNow: number; engines: any[]; failStart?: boolean; roots: string[]; login?: (token: string) => Promise<void> }
const seen = (): Seen => (globalThis as any).__notesLink
const entry = `export function registerCloud(host) {
  const s = globalThis.__notesLink
  host.handle('auth:status', () => ({ loggedIn: true }))
  host.handle('auth:logout', () => host.accountClear())
  host.handle('amadeus:sync:get-all', () => ({ engines: s.engines }))
  host.handle('amadeus:sync:resolve-held', (_e, p) => { s.resolved.push(p) })
  host.handle('amadeus:sync:now', () => { s.syncNow++ })
  s.login = (token) => host.accountTransition(() => host.accountCommit({ cloudUrl: 'http://127.0.0.1:9', token }))
  host.setAmadeusSyncFactory((deps) => { s.created++; const at = () => s.roots.push(deps.cloudVaultDir()); return {
    start() { if (s.failStart) { s.failStart = false; throw new Error('engine') } s.started++; at() }, async stopAllSync() { s.stopped++ }, async restartAllSync() { s.restarted++; at() } } })
}`

let dir: string, home: string, vaultDir: string, marker: string
const running: Array<{ close(): Promise<void> }> = []
const token = (user: string) => `h.${Buffer.from(JSON.stringify({ userId: user })).toString('base64url')}.s`
const has = (path: string) => access(path).then(() => true, () => false)
const own = (extra: object = {}) => ({ state: 'idle', pending: 0, held: [], skipped: [], round: null, lastRound: { completed: true }, ...extra })

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'unit-notes-link-'))
  home = join(dir, 'data', 'cloud'); vaultDir = join(dir, 'vault'); marker = join(home, 'vault-account.json')
  await mkdir(home, { recursive: true }); await mkdir(vaultDir)
  ;(globalThis as any).__notesLink = { created: 0, started: 0, restarted: 0, stopped: 0, resolved: [], syncNow: 0, engines: [], roots: [] } satisfies Seen
})
afterEach(async () => { for (const r of running.splice(0)) await r.close(); await rm(dir, { recursive: true, force: true }) })

async function boot(o: { ask?: boolean; user?: string | null; syncVault?: boolean } = {}) {
  const key = testKeyPair(), pkg = await mkdtemp(join(dir, 'pkg-'))
  await mkdir(join(pkg, 'dist'))
  await writeFile(join(pkg, 'manifest.json'), JSON.stringify({ id: 'forsion-extend', version: '9.0.0', apiVersion: 1, main: 'dist/main.js' }))
  await writeFile(join(pkg, 'dist', 'main.js'), '')
  await writeFile(join(pkg, 'dist', 'desktop.mjs'), entry)
  await signDir(pkg, key.privateKey)
  if (o.user !== null) await writeFile(join(home, 'auth.json'), JSON.stringify({ cloudUrl: 'http://127.0.0.1:9', token: token(o.user ?? 'u1') }))
  const vault = { root: () => vaultDir, setMutationHooks() {}, settled: async () => {} } as any
  const options: CloudRuntimeOptions = { packageDir: pkg, dataDir: join(dir, 'data'), workspaceDir: dir, version: '9.9.9', relay: false, syncVault: o.syncVault ?? false,
    ...(o.ask === false ? {} : { vaultConnect: 'ask' as const }), vault: () => vault, engine: () => undefined, web: () => null, log: () => {} }
  const runtime = await createCloudRuntime(options, { pkg: '@forsion/extend', id: 'forsion-extend', platforms: ['darwin', 'win32', 'linux'], desktop: { entry: 'dist/desktop.mjs', signingKey: key.publicKeyPem } } as never)
  running.push(runtime)
  await runtime.setPackages!([])
  return runtime
}
const idFor = async () => { const { forsionAccountId } = await import('../shared/forsionAccount'); return (user: string) => forsionAccountId('http://127.0.0.1:9', token(user))! }
const record = async (user: string, extra: object = {}) => writeFile(marker, JSON.stringify({ account: (await idFor())(user), root: vaultDir, ...extra }))
const until = async (probe: () => boolean | Promise<boolean>, ms = 9000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe()) return true; await new Promise((r) => setTimeout(r, 50)) } return false }

describe('before the owner connects', () => {
  it('creates no engine and no binding, not even after status reads, a new sign-in or a resume', async () => {
    const runtime = await boot()
    expect(await runtime.account!.status()).toMatchObject({ vaultBound: false })
    expect(await runtime.notes!.status()).toEqual({ state: 'disconnected', localFiles: 0 })
    process.emit('SIGCONT')
    await seen().login!(token('u2'))
    await seen().login!(token('u1'))
    expect(await runtime.account!.status()).toMatchObject({ vaultBound: false })
    expect(seen()).toMatchObject({ created: 0, started: 0, restarted: 0 })
    expect(await has(marker)).toBe(false)
    expect(await has(join(home, 'Amadeus Accounts'))).toBe(false)
  })
  it('control: without the switch the same Unit binds and starts at once', async () => {
    const runtime = await boot({ ask: false })
    expect(seen()).toMatchObject({ created: 1, started: 1 })
    expect(await runtime.account!.status()).toMatchObject({ vaultBound: true })
    expect(await has(marker)).toBe(true)
    expect(await runtime.notes!.status()).toBeNull()
    expect(await runtime.notes!.connect()).toEqual({ ok: false, code: 'UNAVAILABLE' })
  })
  it('counts the files a first sync would bring along, hidden ones included', async () => {
    await mkdir(join(vaultDir, 'Folder'))
    for (const f of ['a.md', '.DS_Store', 'Folder/b.md', '.hidden']) await writeFile(join(vaultDir, f), 'x')
    expect(await (await boot()).notes!.status()).toEqual({ state: 'disconnected', localFiles: 3 })
  })
  it('has nothing to say while signed out', async () => {
    const runtime = await boot({ user: null })
    expect(await runtime.notes!.status()).toBeNull()
    expect(await runtime.notes!.connect()).toEqual({ ok: false, code: 'UNAVAILABLE' })
  })
  it('reads any unknown value of the switch as ask', () => {
    expect([undefined, {}, { vaultConnect: undefined }].map((c) => vaultConnectOf(c as any))).toEqual([undefined, undefined, undefined])
    expect(['ask', 'auto', true, null, ''].map((v) => vaultConnectOf({ vaultConnect: v }))).toEqual(['ask', 'ask', 'ask', 'ask', 'ask'])
  })
})

describe('connecting', () => {
  it('starts once for two clicks, records the binding owner-only, and stays connected after a restart', async () => {
    const runtime = await boot()
    const both = await Promise.all([runtime.notes!.connect(), runtime.notes!.connect()])
    expect(both.every((r) => r.ok)).toBe(true)
    expect(seen()).toMatchObject({ created: 1, started: 1, restarted: 0, roots: [vaultDir] })
    expect(JSON.parse(await readFile(marker, 'utf8'))).toEqual({ account: (await idFor())('u1'), root: vaultDir, merging: true })
    if (process.platform !== 'win32') expect(statSync(marker).mode & 0o077).toBe(0)
    await running.splice(0)[0].close()
    const again = await boot()
    expect(seen()).toMatchObject({ created: 2, started: 2 })
    expect(await again.notes!.status()).toMatchObject({ state: 'connected', merging: true })
  })
  it('starts when the account comes back after cold storage dropped auth.json', async () => {
    await record('u1')
    await boot({ user: null })
    expect(seen().created).toBe(0)
    await seen().login!(token('u1'))
    expect(seen()).toMatchObject({ created: 1, started: 1, roots: [vaultDir] })
  })
  it('refuses once the runtime has stopped', async () => {
    const runtime = await boot()
    await running.splice(0)[0].close()
    expect(await runtime.notes!.connect()).toEqual({ ok: false, code: 'UNAVAILABLE' })
    expect(await has(marker)).toBe(false)
  })
  it('reports a failed write and starts nothing', async () => {
    const runtime = await boot()
    await writeFile(join(home, 'amadeus-sync-old.json'), '{ damaged')
    expect(await runtime.notes!.connect()).toEqual({ ok: false, code: 'FAILED' })
    expect(seen().created).toBe(0)
    expect(await has(marker)).toBe(false)
  })
  it('starts on the next click when the engine failed to come up the first time', async () => {
    const runtime = await boot()
    seen().failStart = true
    expect(await runtime.notes!.connect()).toEqual({ ok: false, code: 'FAILED' })
    expect((await runtime.notes!.connect()).ok).toBe(true)
    expect(seen().started + seen().restarted).toBe(1)
  })
  it('does not override note sync that was switched off here', async () => {
    const id = createHash('sha256').update((await idFor())('u1')).digest('hex'), config = join(home, 'amadeus-config.json')
    const saved = JSON.stringify({ cloudAccounts: { [id]: { cloudSync: { enabled: false } } } })
    await writeFile(config, saved)
    const runtime = await boot()
    expect(await runtime.notes!.connect()).toEqual({ ok: false, code: 'UNAVAILABLE' })
    expect(seen().created).toBe(0)
    expect(await has(marker)).toBe(false)
    expect(await readFile(config, 'utf8')).toBe(saved)
  })
  it('leaves nothing of an old baseline in place when setting it aside fails halfway and is tried again', async () => {
    const json = join(home, 'amadeus-sync-a.json'), bases = join(home, 'amadeus-sync-a.bases'), stamp = Date.now()
    await writeFile(json, JSON.stringify({ vaultRoot: vaultDir, files: { 'gone.md': {} } }))
    await mkdir(bases)
    await mkdir(join(`${bases}.${stamp}.before-connect`, 'in-the-way'), { recursive: true })
    const runtime = await boot(), clock = vi.spyOn(Date, 'now').mockReturnValue(stamp)
    try { expect(await runtime.notes!.connect()).toEqual({ ok: false, code: 'FAILED' }) } finally { clock.mockRestore() }
    expect(await has(marker)).toBe(false)
    expect((await runtime.notes!.connect()).ok).toBe(true)
    expect([await has(json), await has(bases)]).toEqual([false, false])
  })
  it('sets an earlier baseline of this folder aside, and only that one', async () => {
    await writeFile(join(home, 'amadeus-sync-a.json'), JSON.stringify({ vaultRoot: vaultDir, files: { 'gone.md': {} } }))
    await mkdir(join(home, 'amadeus-sync-a.bases'))
    await writeFile(join(home, 'amadeus-sync-b.json'), JSON.stringify({ vaultRoot: '/elsewhere' }))
    expect((await (await boot()).notes!.connect()).ok).toBe(true)
    expect(await Promise.all(['amadeus-sync-a.json', 'amadeus-sync-a.bases', 'amadeus-sync-b.json'].map((f) => has(join(home, f))))).toEqual([false, false, true])
  })
})

describe('the first sync', () => {
  it('keeps both copies of every waiting file of the own notes, then stops deciding for the owner', async () => {
    seen().engines = [own({ held: [{ path: 'a.md' }, { path: 'b.md' }] }), own({ shareKey: 's1', held: [{ path: 'c.md' }] })]
    const runtime = await boot()
    await runtime.notes!.connect()
    const chosen = [{ binding: null, shareKey: null, paths: ['a.md', 'b.md'], choice: 'both' }]
    expect(await until(() => seen().resolved.length === 1)).toBe(true)
    expect(seen().resolved).toEqual(chosen)
    expect(await runtime.notes!.status()).toMatchObject({ merging: true })
    // A conflict in a vault someone shared neither gets decided here nor holds up the end of the first sync.
    seen().engines = [own(), own({ shareKey: 's1', held: [{ path: 'c.md' }] })]
    expect(await until(async () => !JSON.parse(await readFile(marker, 'utf8')).merging)).toBe(true)
    expect(await runtime.notes!.status()).toEqual({ state: 'connected' })
    seen().engines = [own({ held: [{ path: 'later.md' }] })]
    await new Promise((r) => setTimeout(r, 1500))
    expect(seen().resolved).toEqual(chosen)
  }, 15_000)
  it('does not take a refused listing or an unfinished round for a finished one', async () => {
    seen().engines = [own({ skipped: [{ path: '(op)' }] })]
    const runtime = await boot()
    await runtime.notes!.connect()
    expect(await until(() => seen().syncNow === 1)).toBe(true)
    seen().engines = [own({ state: 'syncing', lastRound: null, round: { files: { done: 312, total: 821 } } })]
    await new Promise((r) => setTimeout(r, 1200))
    expect(await runtime.notes!.status()).toEqual({ state: 'connected', merging: true, progress: { done: 312, total: 821 }, error: null })
    seen().engines = [own({ state: 'offline' })]
    expect(await runtime.notes!.status()).toMatchObject({ merging: true, error: 'offline' })
  }, 15_000)
})

describe('Units that are already bound', () => {
  for (const ask of [false, true]) it(`keep syncing ${ask ? 'with' : 'without'} the switch, and show nothing`, async () => {
    await record('u1')
    const runtime = await boot({ ask })
    expect(seen()).toMatchObject({ created: 1, started: 1, roots: [vaultDir] })
    process.emit('SIGCONT')
    expect(await until(() => seen().restarted === 1)).toBe(true)
    expect(await runtime.notes!.status()).toEqual(ask ? { state: 'connected' } : null)
    expect(await runtime.account!.status()).toMatchObject({ vaultBound: true })
  })
})

describe('a binding record that cannot be trusted', () => {
  const cases: Record<string, () => Promise<string>> = {
    'an empty file': async () => '',
    'half a JSON': async () => '{"account":"',
    'another shape': async () => '[]',
    'another account': async () => JSON.stringify({ account: (await idFor())('someone-else'), root: vaultDir }),
    'another folder': async () => JSON.stringify({ account: (await idFor())('u1'), root: '/elsewhere' }),
    'an odd marker': async () => JSON.stringify({ account: (await idFor())('u1'), root: vaultDir, merging: 'yes' }),
  }
  for (const [name, make] of Object.entries(cases)) it(`${name}: no sync, no rewrite, no connecting`, async () => {
    const bytes = await make()
    await writeFile(marker, bytes)
    const runtime = await boot()
    expect(await runtime.notes!.status()).toEqual({ state: 'unknown' })
    expect(await runtime.notes!.connect()).toEqual({ ok: false, code: 'UNKNOWN_STATE' })
    process.emit('SIGCONT')
    await runtime.account!.status()
    expect(seen()).toMatchObject({ created: 0, started: 0 })
    expect(await readFile(marker, 'utf8')).toBe(bytes)
  })
  it('stops the engine when the account changes to one the vault is not bound to', async () => {
    await record('u1')
    await boot()
    await seen().login!(token('u2'))
    expect(seen()).toMatchObject({ created: 1, restarted: 0, roots: [vaultDir] })
    expect(vaultLink(marker, vaultDir, (await idFor())('u2'))).toBe('unknown')
    await seen().login!(token('u1'))
    expect(seen()).toMatchObject({ restarted: 1, roots: [vaultDir, vaultDir] })
  })
})
