import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boundVaultRoot, createConfigStore, createCredentialStore, readJson, watchResume } from '../../unit/cloudHost'
import type { UnitHubHostDeps } from './unitHubSeam'

const disk = vi.hoisted(() => ({ fail: false, failCleanup: false, steps: [] as string[] }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    fsyncSync(fd: number) {
      const info = fs.fstatSync(fd)
      disk.steps.push(info.isDirectory() ? 'directory' : info.size ? 'file' : 'empty')
      if (disk.fail && info.isFile()) throw new Error('File sync failed')
      fs.fsyncSync(fd)
    },
    renameSync(...args: Parameters<typeof fs.renameSync>) {
      disk.steps.push('rename')
      fs.renameSync(...args)
    },
    rmSync(...args: Parameters<typeof fs.rmSync>) {
      if (disk.failCleanup) throw new Error('Cleanup failed')
      fs.rmSync(...args)
    },
  }
})

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'unit-cloud-host-')) })
afterEach(async () => {
  disk.fail = false
  disk.failCleanup = false
  disk.steps.length = 0
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true })
})

describe('Unit cloud files: a read failure is unknown, never empty', () => {
  it('flushes credentials synchronously and preserves the last copy on failure', async () => {
    const store = createCredentialStore(dir, () => {})
    const file = join(dir, 'auth.json')
    store.save({ model: 'first' })
    expect(disk.steps).toEqual(process.platform === 'win32' ? ['file', 'rename'] : ['file', 'rename', 'directory'])
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    disk.fail = true
    expect(() => store.save({ model: 'second' })).toThrow('File sync failed')
    expect(await readFile(file, 'utf8')).toBe(JSON.stringify({ model: 'first' }, null, 2))
    expect(await readdir(dir)).toEqual(['auth.json'])
  })

  it('keeps the original flush error when removing the temporary file also fails', async () => {
    const store = createCredentialStore(dir, () => {})
    store.save({ model: 'first' })
    disk.fail = disk.failCleanup = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(() => store.save({ model: 'second' })).toThrow('File sync failed')
      expect(warn.mock.calls).toEqual([['[unit] Could not remove the temporary file after a failed write']])
      expect(store.load()).toEqual({ model: 'first' })
      expect((await readdir(dir)).filter(name => name.endsWith('.tmp'))).toHaveLength(1)
    } finally { warn.mockRestore() }
  })

  it('tells a missing file from an unreadable one', async () => {
    const file = join(dir, 'x.json')
    expect(readJson(file)).toEqual({ state: 'ok', value: null })
    for (const bad of ['', '{"a":', '[]', '"text"']) {
      await writeFile(file, bad)
      expect(readJson(file)).toEqual({ state: 'unknown' })
    }
    await writeFile(file, '{"a":1}')
    expect(readJson(file)).toEqual({ state: 'ok', value: { a: 1 } })
  })

  it('keeps the last good credentials and refuses every write until the owner repairs auth.json', async () => {
    const store = createCredentialStore(dir, () => {})
    store.save({ cloudUrl: 'http://cloud', token: 't1', model: 'm' })
    expect(statSync(join(dir, 'auth.json')).mode & 0o077).toBe(0)
    await writeFile(join(dir, 'auth.json'), '')
    expect(store.load()).toEqual({ cloudUrl: 'http://cloud', token: 't1', model: 'm' })
    expect(store.readable()).toBe(false)
    expect(() => store.save({ cloudUrl: 'http://cloud', token: 't2' })).toThrow(/unreadable/)
    expect(() => store.assertWritable()).toThrow(/unreadable/)
    expect(await readFile(join(dir, 'auth.json'), 'utf8')).toBe('')
    await rm(join(dir, 'auth.json'))
    expect(store.load()).toEqual({})
    store.save({ cloudUrl: 'http://cloud', token: 't3' })
    expect(store.load().token).toBe('t3')
  })

  it('treats a mistyped auth.json as unknown too', async () => {
    await writeFile(join(dir, 'auth.json'), '{"token":42}')
    const store = createCredentialStore(dir, () => {})
    expect(store.readable()).toBe(false)
    expect(store.load()).toEqual({})
    expect(() => store.save({ token: 't' })).toThrow(/unreadable/)
  })

  it('stores cloud bindings per account and leaves a damaged config untouched', async () => {
    let account: string | null = 'a'
    const config = createConfigStore(dir, () => account)
    await config.write({ cloudSync: { deviceId: 'device-a' } })
    await config.update((c) => { c.cloudSync = { ...c.cloudSync, vaultId: 'v' } })
    expect((await config.read()).cloudSync).toEqual({ deviceId: 'device-a', vaultId: 'v' })
    account = 'b'
    expect((await config.read()).cloudSync).toBeUndefined()
    expect((await config.read('a')).cloudSync?.deviceId).toBe('device-a')
    await writeFile(join(dir, 'amadeus-config.json'), '{"cloudAccounts":')
    await expect(config.read()).rejects.toThrow(/unreadable/)
    await expect(config.write({ cloudSync: { deviceId: 'x' } })).rejects.toThrow(/unreadable/)
    await expect(config.update(() => {})).rejects.toThrow(/unreadable/)
    expect(await readFile(join(dir, 'amadeus-config.json'), 'utf8')).toBe('{"cloudAccounts":')
  })
})

describe('Unit vault as a cloud mirror', () => {
  const marker = () => join(dir, 'vault-account.json')
  const vault = () => join(dir, 'vault')
  beforeEach(async () => { await mkdir(vault()) })

  it('binds an empty vault to the first account, and only that account', () => {
    expect(boundVaultRoot(marker(), vault(), 'a', false)).toBe(true)
    expect(boundVaultRoot(marker(), vault(), 'a', false)).toBe(true)
    expect(boundVaultRoot(marker(), vault(), 'b', false)).toBe(false)
    expect(boundVaultRoot(marker(), vault(), 'b', true)).toBe(false)
  })

  it('does not follow the binding to another folder', async () => {
    expect(boundVaultRoot(marker(), vault(), 'a', false)).toBe(true)
    const other = join(dir, 'other')
    await mkdir(other)
    await writeFile(join(other, 'Private.md'), 'mine')
    expect(boundVaultRoot(marker(), other, 'a', false)).toBe(false)
    expect(boundVaultRoot(marker(), other, 'a', true)).toBe(false)
    expect(boundVaultRoot(marker(), vault(), 'a', false)).toBe(true)
  })

  it('never publishes existing notes unless the owner opted in', async () => {
    await writeFile(join(vault(), 'Private.md'), 'mine')
    expect(boundVaultRoot(marker(), vault(), 'a', false)).toBe(false)
    expect(readJson(marker())).toEqual({ state: 'ok', value: null })
    expect(boundVaultRoot(marker(), vault(), 'a', true)).toBe(true)
  })

  it('counts hidden notes as content, because the sync engine uploads them', async () => {
    await writeFile(join(vault(), '.secret.md'), 'private')
    expect(boundVaultRoot(marker(), vault(), 'a', false)).toBe(false)
  })

  it('ignores the Finder marker when judging empty, and refuses when ownership is unknown', async () => {
    await writeFile(join(vault(), '.DS_Store'), '')
    await writeFile(marker(), '{"account":')
    expect(boundVaultRoot(marker(), vault(), 'a', true)).toBe(false)
    expect(await readFile(marker(), 'utf8')).toBe('{"account":')
    await rm(marker())
    expect(boundVaultRoot(marker(), vault(), 'a', false)).toBe(true)
  })
})

describe('Unit resume watch', () => {
  it('wakes on a late timer, a changed address and SIGCONT, and stays quiet otherwise', () => {
    vi.useFakeTimers()
    const reasons: string[] = []
    let address = '10.0.0.1'
    const stop = watchResume((reason) => reasons.push(reason), 1000, () => address)
    vi.advanceTimersByTime(3000)
    expect(reasons).toEqual([])
    address = '10.0.0.2'
    vi.advanceTimersByTime(1000)
    expect(reasons).toEqual(['network'])
    vi.setSystemTime(Date.now() + 60_000)
    vi.advanceTimersByTime(1000)
    expect(reasons).toEqual(['network', 'resume'])
    process.emit('SIGCONT')
    expect(reasons).toEqual(['network', 'resume', 'resume'])
    stop()
    process.emit('SIGCONT')
    vi.advanceTimersByTime(5000)
    expect(reasons).toHaveLength(3)
  })
})

describe('Unit relay across credential changes', () => {
  const token = (userId: string, n: number) => `h.${Buffer.from(JSON.stringify({ userId, n })).toString('base64url')}.s`
  const boot = async () => {
    const { createCloudRuntime } = await import('../../unit/cloudHost')
    const { signDir, testKeyPair } = await import('./bundleSignature.testutil')
    const key = testKeyPair(), pkg = join(dir, 'pkg'), data = join(dir, 'data'), cloud = join(data, 'cloud'), url = 'http://127.0.0.1:9'
    await mkdir(join(pkg, 'dist'), { recursive: true })
    await writeFile(join(pkg, 'manifest.json'), JSON.stringify({ id: 'forsion-extend', version: '9.0.0', apiVersion: 1, main: 'dist/main.js' }))
    await writeFile(join(pkg, 'dist', 'main.js'), '')
    // Like the real relay, it reads the credentials when it dials.
    await writeFile(join(pkg, 'dist', 'desktop.mjs'), `export function registerCloud(host) { host.setUnitHubFactory((deps) => {
      const t = globalThis.__relay; t.built++; deps.getCreds()
      return { start() {}, stop() { t.stopped++ }, reconnect(why) { t.redialed.push(why); deps.getCreds() }, engineChanged() {},
        status: () => ({ running: true, connected: t.connected, unitId: 'u', lastError: null }) } }) }`)
    await signDir(pkg, key.privateKey)
    await mkdir(cloud, { recursive: true })
    const { createHash } = await import('node:crypto')
    const { forsionAccountId } = await import('./forsionAuth')
    const signIn = (t: string) => writeFile(join(cloud, 'auth.json'), JSON.stringify({ cloudUrl: url, token: t }))
    const pair = (t: string, secret: string) => writeFile(join(cloud, 'unit-pairing.json'),
      JSON.stringify({ [createHash('sha256').update(forsionAccountId(url, t)!).digest('hex')]: { unitId: 'unit-1', secret } }))
    const relay = { built: 0, stopped: 0, redialed: [] as string[], connected: true }
    ;(globalThis as { __relay?: unknown }).__relay = relay
    await signIn(token('u1', 1)); await pair(token('u1', 1), 'a')
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    const runtime = await createCloudRuntime({ packageDir: pkg, dataDir: data, workspaceDir: join(dir, 'ws'), version: '9.9.9', relay: true, syncVault: false,
      vault: () => null, engine: () => undefined, web: () => ({ url: 'http://127.0.0.1:1', internalSecret: 's', proxyCallerKey: 'k' }), log: () => {} },
      { pkg: '@forsion/extend', id: 'forsion-extend', platforms: ['darwin', 'win32', 'linux'], desktop: { entry: 'dist/desktop.mjs', signingKey: key.publicKeyPem } } as never)
    return { relay, signIn, pair, seen: () => vi.advanceTimersByTimeAsync(5400), close: async () => { await runtime.close(); vi.useRealTimers() } }
  }

  it('keeps the relay, and the replies in flight, when only the token of the same account changes', async () => {
    const { relay, signIn, seen, close } = await boot()
    try {
      expect(relay).toMatchObject({ built: 1, stopped: 0 })
      await signIn(token('u1', 2)); await seen()
      expect(relay).toEqual({ built: 1, stopped: 0, redialed: [], connected: true })
      relay.connected = false // refused while the old token was in use: redial once, not on a later look at the same token
      await signIn(token('u1', 3)); await seen(); await seen()
      expect(relay).toMatchObject({ built: 1, stopped: 0, redialed: ['credentials'] })
    } finally { await close() }
  })
  it('rebuilds the relay for another account or a rotated device secret, and stops it on sign-out or an unreadable registration', async () => {
    const { relay, signIn, pair, seen, close } = await boot()
    try {
      await pair(token('u1', 1), 'b'); await signIn(token('u1', 2)); await seen()
      expect(relay).toMatchObject({ built: 2, stopped: 1 })
      await signIn(token('u2', 1)); await seen()
      expect(relay).toMatchObject({ built: 3, stopped: 2 })
      await signIn(''); await seen()
      expect(relay).toMatchObject({ built: 3, stopped: 3 })
      await signIn(token('u2', 1)); await seen()
      expect(relay).toMatchObject({ built: 4, stopped: 3 })
      await writeFile(join(dir, 'data', 'cloud', 'unit-pairing.json'), '{'); await signIn(token('u2', 2)); await seen()
      expect(relay).toMatchObject({ built: 4, stopped: 4 })
    } finally { await close() }
  })
})

describe('Unit relay caps features', () => {
  // A signed stand-in for the account bundle: its registerCloud captures the deps the Unit hands the relay factory.
  const boot = async (capsFeatures?: () => readonly string[]) => {
    const { createCloudRuntime } = await import('../../unit/cloudHost')
    const { signDir, testKeyPair } = await import('./bundleSignature.testutil')
    const key = testKeyPair()
    const pkg = join(dir, 'pkg'), data = join(dir, 'data')
    await mkdir(join(pkg, 'dist'), { recursive: true })
    await writeFile(join(pkg, 'manifest.json'), JSON.stringify({ id: 'forsion-extend', version: '9.0.0', apiVersion: 1, main: 'dist/main.js' }))
    await writeFile(join(pkg, 'dist', 'main.js'), '')
    await writeFile(join(pkg, 'dist', 'desktop.mjs'), `export function registerCloud(host) { host.setUnitHubFactory((deps) => { globalThis.__unitHubDeps = deps; return { start() {}, stop() {}, reconnect() {}, status: () => ({ running: false, connected: false, unitId: null, lastError: null }), engineChanged() {} } }) }`)
    await signDir(pkg, key.privateKey)
    await mkdir(join(data, 'cloud'), { recursive: true })
    const claims = Buffer.from(JSON.stringify({ userId: 'u1' })).toString('base64url')
    await writeFile(join(data, 'cloud', 'auth.json'), JSON.stringify({ cloudUrl: 'http://127.0.0.1:9', token: `h.${claims}.s` }))
    ;(globalThis as { __unitHubDeps?: unknown }).__unitHubDeps = undefined
    const runtime = await createCloudRuntime({ packageDir: pkg, dataDir: data, workspaceDir: join(dir, 'ws'), version: '9.9.9', relay: true, syncVault: false,
      vault: () => null, engine: () => undefined, web: () => ({ url: 'http://127.0.0.1:1', internalSecret: 's', proxyCallerKey: 'k' }), log: () => {}, ...(capsFeatures ? { capsFeatures } : {}) },
      { pkg: '@forsion/extend', id: 'forsion-extend', platforms: ['darwin', 'win32', 'linux'], desktop: { entry: 'dist/desktop.mjs', signingKey: key.publicKeyPem } } as never)
    const deps = (globalThis as { __unitHubDeps?: UnitHubHostDeps }).__unitHubDeps
    return { deps, close: () => runtime.close() }
  }

  it('keeps the active pairing and its file when flushing a replacement fails', async () => {
    const { deps, close } = await boot()
    const home = join(dir, 'data', 'cloud'), file = join(home, 'unit-pairing.json')
    try {
      await deps!.savePairing({ unitId: 'device', secret: 'test' })
      const saved = await readFile(file, 'utf8'), files = await readdir(home)
      disk.fail = true
      await expect(deps!.clearPairing()).rejects.toThrow('File sync failed')
      expect(deps!.getPairing()?.unitId).toBe('device')
      expect(await readFile(file, 'utf8')).toBe(saved)
      expect(await readdir(home)).toEqual(files)
    } finally { await close() }
  })

  it('hands the switch to the relay as a feature, and an empty list when it is off', async () => {
    let on = true
    const { deps, close } = await boot(() => (on ? ['delegated-admin'] : []))
    try {
      expect(deps?.capsFeatures?.()).toEqual(['delegated-admin'])
      on = false
      expect(deps?.capsFeatures?.()).toEqual([])
    } finally { await close() }
  })
  it('leaves the relay deps without capsFeatures when the host gives none (desktop-identical caps body)', async () => {
    const { deps, close } = await boot()
    try {
      expect(deps).toBeTruthy()
      expect('capsFeatures' in (deps as object)).toBe(false)
    } finally { await close() }
  })
})
