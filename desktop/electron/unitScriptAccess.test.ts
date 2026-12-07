/** A public Unit opens only the two folders it creates for the visitor engine to the script user (pass through, not list). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmod, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openEnginePathToScripts } from '../../unit/scriptAccess'

const modeOf = async (p: string) => (await lstat(p)).mode & 0o7777

describe.skipIf(process.platform === 'win32')('Unit: path from the data folder to the engine for plugin scripts', () => {
  let root: string, data: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'unit-script-access-'))
    data = join(root, 'data')
    for (const dir of [data, join(data, 'plugins'), join(data, 'plugins', 'tangu'), join(data, 'plugins', 'other'), join(data, 'accounts')]) {
      await mkdir(dir, { recursive: true }); await chmod(dir, 0o700)
    }
    await writeFile(join(data, 'plugins', 'tangu', 'secret.json'), '{}', { mode: 0o600 })
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('lets others pass through plugins/ and plugins/<engine> only, and names the deployment folders they cannot pass', async () => {
    const warnings: string[] = []
    await openEnginePathToScripts(data, 'tangu', (m) => warnings.push(m))
    expect(await modeOf(join(data, 'plugins'))).toBe(0o701)
    expect(await modeOf(join(data, 'plugins', 'tangu'))).toBe(0o701)
    // nothing else changes: another plugin, the account store, files inside, the deployment's data folder
    expect(await modeOf(join(data, 'plugins', 'other'))).toBe(0o700)
    expect(await modeOf(join(data, 'accounts'))).toBe(0o700)
    expect(await modeOf(join(data, 'plugins', 'tangu', 'secret.json'))).toBe(0o600)
    expect(await modeOf(data)).toBe(0o700)
    expect(warnings.some((m) => m.includes(`cannot pass through ${data};`))).toBe(true)
    // once the deployment opens it, no warning for it; running again changes nothing
    await chmod(data, 0o711); await chmod(root, 0o711)
    warnings.length = 0
    await openEnginePathToScripts(data, 'tangu', (m) => warnings.push(m))
    expect(warnings.filter((m) => m.includes(data))).toEqual([])
    expect(await modeOf(join(data, 'plugins'))).toBe(0o701)
  })

  it('refuses a link where the engine folder should be, and never follows it', async () => {
    const target = join(root, 'elsewhere')
    await mkdir(target); await chmod(target, 0o700)
    await rm(join(data, 'plugins', 'tangu'), { recursive: true })
    await symlink(target, join(data, 'plugins', 'tangu'))
    await expect(openEnginePathToScripts(data, 'tangu', () => {})).rejects.toThrow(/is not a folder/)
    expect(await modeOf(target)).toBe(0o700)
  })
})
