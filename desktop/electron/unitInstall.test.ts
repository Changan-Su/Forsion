import { describe, it, expect } from 'vitest'
import { mkdtemp, mkdir, readdir, writeFile, readFile, rm, symlink, realpath, stat, chmod, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { installPackage } from '../../unit/install'
import { readPackage } from '../../unit/packages'
import { writeConfig, readConfig, installations, assertInstallDir } from '../../unit/config'
import { startBasicUnit } from '../../unit/host'
import { controlAddress, startControl, sendControl } from '../../unit/control'
import { stageRelease, resolveRelease, releaseSignature, packageDigest } from '../../unit/releases'
import { RollbackIncomplete } from '../../unit/errors'
import { signDir, testKeyPair } from './bundleSignature.testutil'

async function fixture(isolated = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'unit-install-')))
  const source = join(root, 'source'), file = join(root, 'state/unit.json')
  await mkdir(source)
  await writeFile(join(source, 'main.js'), 'ui v1')
  await writeFile(join(source, 'manifest.json'), JSON.stringify({ id: 'fixture', version: '1.0.0', apiVersion: 1, main: 'main.js' }))
  await writeConfig(file, { instanceId: 'installation', name: 'Test', version: '3.0.0', plugins: [], port: 0, basePath: '/admin/', webDist: '../web', dataDir: 'data',
    // Declaring a device credential is what turns plugin script isolation on.
    ...(isolated ? { visitorEngine: { plugin: 'engine', deviceCredential: 'device.json' } } : {}) })
  return { root, source, file }
}
describe('portable Unit installation', () => {
  it('verifies the copied installation against the operator-staged digest before changing configuration', async () => {
    const { root, source, file } = await fixture()
    try {
      const data = join(root, 'releases-data')
      const release = await stageRelease(data, source, '3.0.0')
      const staged = await resolveRelease(data, release.releaseId, 'fixture', '3.0.0')
      await installPackage(file, staged.path, { releaseDigest: release.sha256 })
      const before = await readFile(file, 'utf8')
      let checkedAtActivation = false
      await expect(installPackage(file, staged.path, { releaseDigest: release.sha256, applyUpdate: async () => {
        checkedAtActivation = true; throw new Error('Administrator access revoked')
      } })).rejects.toThrow('Administrator access revoked')
      expect(checkedAtActivation).toBe(true)
      expect(await readFile(file, 'utf8')).toBe(before)
      await writeFile(join(staged.path, 'main.js'), 'changed after verification')
      await expect(installPackage(file, staged.path, { releaseDigest: release.sha256 })).rejects.toThrow('changed during installation')
      expect(await readFile(file, 'utf8')).toBe(before)
      await expect(resolveRelease(data, release.releaseId, 'fixture', '3.0.0')).rejects.toThrow('content changed')
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  // With script isolation a separate user runs plugin scripts in place: it must pass through to the copy and read it, even when the
  // source was private (an uploaded release unpacks into a 0700 folder) or an older Unit left the install folders 0700; it must never
  // be able to write there.
  const mode = async (path: string) => (await lstat(path)).mode & 0o7777
  async function privateSource(source: string) {
    await mkdir(join(source, 'scripts/lib'), { recursive: true })
    await writeFile(join(source, 'scripts/run.sh'), '#!/bin/sh\necho ok\n')
    await writeFile(join(source, 'scripts/setuid.sh'), '#!/bin/sh\n')
    await writeFile(join(source, 'scripts/writable.sh'), '#!/bin/sh\n')
    await writeFile(join(source, 'scripts/lib/data.txt'), 'data')
    await symlink('run.sh', join(source, 'scripts/alias.sh'))
    const modes: Record<string, number> = { 'scripts/run.sh': 0o700, 'scripts/setuid.sh': 0o4700, 'scripts/writable.sh': 0o777,
      'scripts/lib/data.txt': 0o666, 'main.js': 0o600, 'manifest.json': 0o600, 'scripts/lib': 0o777, scripts: 0o700, '.': 0o700 }
    for (const [name, value] of Object.entries(modes)) await chmod(join(source, name), value)
    return modes
  }
  it.skipIf(process.platform === 'win32')('opens every installed copy to the script user, read-only, when scripts are isolated', async () => {
    const { root, source, file } = await fixture(true)
    try {
      const modes = await privateSource(source)
      const pluginFolder = join(dirname(file), 'plugins/fixture')
      await mkdir(pluginFolder, { recursive: true })
      for (const dir of [pluginFolder, dirname(pluginFolder)]) await chmod(dir, 0o700) // what an older Unit left behind
      const installed = await installPackage(file, source)
      expect(dirname(installed.path)).toBe(pluginFolder)
      expect(await mode(pluginFolder)).toBe(0o701) // others pass through, cannot list
      expect(await mode(dirname(pluginFolder))).toBe(0o701) // the default install root is the Unit's too
      const expected: Record<string, number> = { '.': 0o705, scripts: 0o705, 'scripts/lib': 0o755, 'main.js': 0o604, 'manifest.json': 0o604,
        'scripts/lib/data.txt': 0o644, 'scripts/run.sh': 0o705, 'scripts/setuid.sh': 0o705, 'scripts/writable.sh': 0o755 }
      for (const [name, value] of Object.entries(expected)) expect(await mode(join(installed.path, name)), name).toBe(value)
      expect((await lstat(join(installed.path, 'scripts/alias.sh'))).isSymbolicLink()).toBe(true)
      for (const [name, value] of Object.entries(modes)) expect(await mode(join(source, name)), name).toBe(value)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it.skipIf(process.platform === 'win32')('creates passable install folders and leaves a referenced package as the operator left it', async () => {
    const { root, source, file } = await fixture(true)
    try {
      await chmod(join(source, 'manifest.json'), 0o600)
      await chmod(source, 0o700)
      const fresh = await installPackage(file, source) // creates plugins/ and plugins/fixture/ now
      expect(await mode(dirname(fresh.path)) & 0o001).toBe(0o001)
      expect(await mode(dirname(dirname(fresh.path))) & 0o001).toBe(0o001)
      expect(await mode(fresh.path) & 0o007).toBe(0o005)
      const other = join(root, 'other')
      await mkdir(other)
      await writeFile(join(other, 'main.js'), 'ui')
      await writeFile(join(other, 'manifest.json'), JSON.stringify({ id: 'referenced', version: '1.0.0', apiVersion: 1, main: 'main.js' }))
      await chmod(join(other, 'manifest.json'), 0o600)
      await chmod(other, 0o700)
      const referenced = await installPackage(file, other, { reference: true })
      expect(referenced.path).toBe(other)
      expect(await mode(other)).toBe(0o700)
      expect(await mode(join(other, 'manifest.json'))).toBe(0o600)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it.skipIf(process.platform === 'win32')('keeps install folders private and copies modes as they are without script isolation', async () => {
    const { root, source, file } = await fixture()
    try {
      const modes = await privateSource(source)
      const installed = await installPackage(file, source)
      expect(await mode(dirname(installed.path)) & 0o077).toBe(0)
      for (const name of ['.', 'main.js', 'scripts/run.sh', 'scripts/lib/data.txt']) expect(await mode(join(installed.path, name)), name).toBe(modes[name])
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('copies a version independently, relocates internal absolute links, and replaces the configured version offline', async () => {
    const { root, source, file } = await fixture()
    try {
      await symlink(join(source, 'main.js'), join(source, 'alias.js'))
      const first = await installPackage(file, source)
      expect(first).not.toHaveProperty('reference')
      expect(await realpath(join(first.path, 'alias.js'))).toBe(await realpath(join(first.path, 'main.js')))
      await writeFile(join(source, 'manifest.json'), JSON.stringify({ id: 'fixture', version: '1.1.0', apiVersion: 1, main: 'main.js' }))
      await writeFile(join(source, 'main.js'), 'ui v2')
      const second = await installPackage(file, source)
      await rm(source, { recursive: true })
      expect(await readFile(join(first.path, 'main.js'), 'utf8')).toBe('ui v1')
      expect(await readFile(join(second.path, 'main.js'), 'utf8')).toBe('ui v2')
      expect(installations(await readConfig(file)).map((p) => p.path)).toEqual([second.path])
      expect((await stat(file)).mode & 0o777).toBe(0o600)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('keeps a private copy for a reference whose dependencies are installed with npm ci', async () => {
    const { root, source, file } = await fixture()
    try {
      const identity = { name: 'fixture', version: '1.0.0' }
      await mkdir(join(source, 'backend'))
      await writeFile(join(source, 'backend/main.mjs'), 'export default () => ({})')
      await writeFile(join(source, 'backend/package.json'), JSON.stringify(identity))
      await writeFile(join(source, 'backend/package-lock.json'), JSON.stringify({ ...identity, lockfileVersion: 3, packages: { '': identity } }))
      await writeFile(join(source, 'manifest.json'), JSON.stringify({ id: 'fixture', version: '1.0.0', apiVersion: 1,
        backend: { apiVersion: 1, main: 'backend/main.mjs', dependencies: { mode: 'npm-ci' } } }))
      const before = await packageDigest(source)
      const installed = await installPackage(file, source, { reference: true })
      expect(installed.reference).toBe(false)
      expect(installed.path.startsWith(join(root, 'state/plugins/fixture/'))).toBe(true)
      expect(await packageDigest(source)).toBe(before)
      expect(installations(await readConfig(file)).map((p) => p.path)).toEqual([installed.path])
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 30_000)
  it('rejects private environment files and external symlinks before changing configuration', async () => {
    const { root, source, file } = await fixture()
    try {
      await writeFile(join(source, '.env'), 'private')
      await expect(installPackage(file, source)).rejects.toThrow('private environment')
      await rm(join(source, '.env'))
      await symlink(file, join(source, 'external.json'))
      await expect(installPackage(file, source)).rejects.toThrow('symlink escapes')
      await expect(installPackage(file, source, { reference: true })).rejects.toThrow('symlink escapes')
      expect(installations(await readConfig(file))).toEqual([])
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('gates package API, minimum Unit version and bundled native runtime compatibility', async () => {
    const { root, source } = await fixture()
    const manifest = { id: 'fixture', version: '1.0.0', apiVersion: 1, main: 'main.js' }
    try {
      await writeFile(join(source, 'manifest.json'), JSON.stringify({ ...manifest, minAppVersion: '9.0.0' }))
      await expect(readPackage(source, '3.0.0')).rejects.toThrow('requires Unit')
      await writeFile(join(source, 'manifest.json'), JSON.stringify({ ...manifest, backend: { main: 'main.js', apiVersion: 1, dependencies: { mode: 'bundled', nodeAbi: 'impossible' } } }))
      await expect(readPackage(source)).rejects.toThrow('different OS')
      await writeFile(join(source, 'manifest.json'), JSON.stringify({ ...manifest, apiVersion: 2 }))
      await expect(readPackage(source)).rejects.toThrow('unsupported plugin API')
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('classifies release signatures for remote management: covered entries, trusted keys, untouched bytes', async () => {
    const { root, source } = await fixture()
    const trusted = testKeyPair(), stranger = testKeyPair()
    try {
      await mkdir(join(source, 'backend'))
      await writeFile(join(source, 'backend/index.mjs'), 'export default () => ({})')
      await writeFile(join(source, 'manifest.json'), JSON.stringify({ id: 'fixture', version: '1.0.0', apiVersion: 1, main: 'main.js',
        backend: { apiVersion: 1, main: './backend/index.mjs' } }))
      expect(await releaseSignature(source, [trusted.publicKeyPem])).toBe('missing')
      await signDir(source, trusted.privateKey)
      expect(await releaseSignature(source, [stranger.publicKeyPem, trusted.publicKeyPem])).toBe('trusted')
      expect(await releaseSignature(source, [])).toBe('untrusted')
      expect(await releaseSignature(source, [stranger.publicKeyPem])).toBe('untrusted')
      await signDir(source, trusted.privateKey, ['manifest.json', 'main.js'])
      expect(await releaseSignature(source, [trusted.publicKeyPem])).toBe('untrusted') // backend entry not covered
      await signDir(source, trusted.privateKey)
      await mkdir(join(source, 'backend/node_modules/empty'), { recursive: true }) // directories carry no bytes to sign
      expect(await releaseSignature(source, [trusted.publicKeyPem])).toBe('trusted')
      // Complete packages only: an unsigned file could shadow a signed module during resolution.
      await writeFile(join(source, 'backend/node_modules/shadow.js'), 'module.exports = "unsigned"')
      expect(await releaseSignature(source, [trusted.publicKeyPem])).toBe('untrusted')
      await rm(join(source, 'backend/node_modules/shadow.js'))
      expect(await releaseSignature(source, [trusted.publicKeyPem])).toBe('trusted')
      await symlink('../index.mjs', join(source, 'backend/node_modules/alias.mjs'))
      expect(await releaseSignature(source, [trusted.publicKeyPem])).toBe('untrusted') // links cannot be signed
      await rm(join(source, 'backend/node_modules/alias.mjs'))
      await writeFile(join(source, 'backend/index.mjs'), 'export default () => ({ tampered: true })')
      expect(await releaseSignature(source, [trusted.publicKeyPem])).toBe('untrusted')
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('verifies the private version directory before activation and keeps it only when a rollback is unconfirmed', async () => {
    const { root, source, file } = await fixture()
    const versions = join(root, 'state/plugins/fixture'), before = await readFile(file, 'utf8')
    try {
      let verified = '', applied = false
      await expect(installPackage(file, source, {
        verify: async (dir) => { verified = dir; expect(await readFile(join(dir, 'main.js'), 'utf8')).toBe('ui v1'); throw new Error('Rejected bytes') },
        applyInstall: async () => { applied = true },
      })).rejects.toThrow('Rejected bytes')
      expect(verified.startsWith(versions + '/')).toBe(true) // the copy that would run, not the release it came from
      expect(applied).toBe(false)
      expect(await readdir(versions)).toEqual([])
      await expect(installPackage(file, source, { applyInstall: async () => { throw new Error('Activation failed') } })).rejects.toThrow('Activation failed')
      expect(await readdir(versions)).toEqual([])
      await expect(installPackage(file, source, { applyInstall: async () => { throw new RollbackIncomplete('Still referenced') } })).rejects.toThrow('Still referenced')
      expect(await readdir(versions)).toHaveLength(1)
      expect(await readFile(file, 'utf8')).toBe(before)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('uses a short owner-only socket even when the data path is long', async () => {
    const { root } = await fixture()
    const data = join(root, 'nested'.repeat(30), 'data')
    const control = await startControl(data, async (command) => ({ action: command.action }))
    try {
      expect(await sendControl(data, { action: 'status' })).toEqual({ action: 'status' })
      if (process.platform !== 'win32') { expect(controlAddress(data).length).toBeLessThan(104); expect((await stat(controlAddress(data))).mode & 0o777).toBe(0o600) }
      await expect(startControl(data, async () => ({}))).rejects.toThrow('already running')
    } finally { await control.close(); await rm(root, { recursive: true, force: true }) }
  })
})

describe('management.installDir', () => {
  const withInstallDir = async (file: string, installDir: unknown) => {
    const config = JSON.parse(await readFile(file, 'utf8'))
    config.management = { enabled: false, installDir }
    await writeFile(file, JSON.stringify(config))
  }
  it('resolves next to unit.json and receives the copies of install and update; without it, plugins/ next to unit.json', async () => {
    const { root, source, file } = await fixture()
    try {
      const first = await installPackage(file, source)
      expect(first.path.startsWith(join(root, 'state/plugins/fixture') + '/')).toBe(true)
      await withInstallDir(file, '../packages')
      expect((await readConfig(file)).management?.installDir).toBe(join(root, 'packages'))
      await writeFile(join(source, 'manifest.json'), JSON.stringify({ id: 'fixture', version: '1.1.0', apiVersion: 1, main: 'main.js' }))
      const second = await installPackage(file, source)
      expect(second.path.startsWith(join(root, 'packages/fixture/1.1.0-'))).toBe(true)
      expect(await readFile(join(second.path, 'main.js'), 'utf8')).toBe('ui v1')
      // Saved back as an absolute path, like the other paths in unit.json.
      expect(JSON.parse(await readFile(file, 'utf8')).management.installDir).toBe(join(root, 'packages'))
      expect(installations(await readConfig(file)).map((p) => p.path)).toEqual([second.path])
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('refuses a folder that overlaps plugin data or visitor storage, also through a link, before copying anything', async () => {
    const { root, source, file } = await fixture()
    try {
      for (const installDir of ['data/plugins', 'data/plugins/visitor-engine/tangu/accounts', 'data', '.', 'data/accounts/x',
        'data/plugins/..packages', 'data/release-uploads', 'data/releases/x']) {
        await withInstallDir(file, installDir)
        await expect(installPackage(file, source)).rejects.toThrow('must not overlap')
      }
      await mkdir(join(root, 'state/data/plugins'), { recursive: true })
      await symlink(join(root, 'state/data/plugins'), join(root, 'state/linked'))
      await withInstallDir(file, 'linked/fixture-packages')
      await expect(installPackage(file, source)).rejects.toThrow('must not overlap')
      for (const installDir of ['', 42]) {
        await withInstallDir(file, installDir)
        await expect(readConfig(file)).rejects.toThrow('management.installDir must be a folder path')
      }
      await expect(readdir(join(root, 'state/data/plugins'))).resolves.toEqual([])
      await withInstallDir(file, 'data/packages') // inside the data folder but beside plugin data: fine
      await assertInstallDir(join(root, 'state/data/packages'), join(root, 'state/data'))
      await assertInstallDir(join(root, 'state/data/..packages'), join(root, 'state/data')) // an ordinary name, not `..`
      // The plugin's own folder inside a valid install folder is a link into plugin data: the copy is refused.
      await mkdir(join(root, 'state/data/packages'), { recursive: true })
      await symlink(join(root, 'state/data/plugins'), join(root, 'state/data/packages/fixture'))
      await expect(installPackage(file, source)).rejects.toThrow('must not overlap')
      await expect(readdir(join(root, 'state/data/plugins'))).resolves.toEqual([])
      await expect(readdir(join(root, 'state/plugins'))).rejects.toThrow('ENOENT') // nothing was copied
      expect(installations(await readConfig(file))).toEqual([])
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('stops the Unit from starting with an overlapping folder', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'unit-installdir-start-')))
    try {
      await mkdir(join(root, 'web'))
      await writeFile(join(root, 'web/index.html'), '<html><head></head><body></body></html>')
      const config = { instanceId: 'install-dir', name: 'Test', version: '3.0.0', plugins: [], port: 0, basePath: '/admin/', webDist: join(root, 'web'), dataDir: join(root, 'data') }
      await expect(startBasicUnit({ ...config, management: { enabled: false, installDir: join(root, 'data/plugins/pkgs') } })).rejects.toThrow('must not overlap')
      const unit = await startBasicUnit({ ...config, management: { enabled: false, installDir: join(root, 'packages') } })
      await unit.close()
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})
