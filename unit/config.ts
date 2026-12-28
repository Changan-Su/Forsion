import { readFile, mkdir, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { UnitConfig, PluginInstallation } from './host'
import { replaceWithSyncedFile } from './memberDurability'

export async function readConfig(file: string): Promise<UnitConfig> {
  return (await readConfigSnapshot(file)).config
}
export async function readConfigSnapshot(file: string) {
  const path = resolve(file), root = dirname(path)
  const original = await readFile(path)
  const config: UnitConfig = JSON.parse(original.toString('utf8'))
  if (!Array.isArray(config.plugins)) throw new Error('unit.json plugins must be an array')
  config.webDist = resolve(root, config.webDist)
  config.dataDir = resolve(root, config.dataDir || 'data')
  if (config.workspace?.path) config.workspace.path = resolve(root, config.workspace.path)
  if (config.workerFile) config.workerFile = resolve(root, config.workerFile)
  if (config.management?.installDir !== undefined) config.management.installDir = resolve(root, checkedInstallDir(config.management.installDir))
  config.plugins = config.plugins.map((p) => typeof p === 'string' ? { path: resolve(root, p) } : { ...p, path: resolve(root, p.path) })
  return { config, original }
}
export async function writeConfig(file: string, config: UnitConfig, original?: Buffer): Promise<void> {
  await mkdir(dirname(resolve(file)), { recursive: true, mode: 0o700 })
  const temp = `${file}.${randomUUID()}.tmp`
  const guard = original === undefined ? undefined : async () => {
    if (!(await readFile(file)).equals(original)) throw new Error('Unit configuration conflict. Retry the command. / Unit 配置冲突，请重新执行命令。')
  }
  // Syncing the directory here could persist the install lock before its removal.
  await replaceWithSyncedFile(temp, file, JSON.stringify(config, null, 2) + '\n', guard)
}
export const installations = (config: UnitConfig) => config.plugins as PluginInstallation[]

function checkedInstallDir(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('management.installDir must be a folder path')
  return value
}
/** Where install and update copy packages: management.installDir, or `plugins/` next to unit.json. */
export function pluginInstallRoot(config: UnitConfig, configFile: string): string {
  return config.management?.installDir !== undefined ? resolve(checkedInstallDir(config.management.installDir)) : resolve(dirname(resolve(configFile)), 'plugins')
}
/** The real path of the nearest existing ancestor, with the rest of the path appended (the folder may not exist yet). */
async function realOrNearest(path: string): Promise<string> {
  const rest: string[] = []
  let current = resolve(path)
  for (;;) {
    try { return join(await realpath(current), ...rest.reverse()) } catch (error) {
      const parent = dirname(current)
      if (parent === current || !['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException)?.code || '')) return resolve(path)
      rest.push(basename(current)); current = parent
    }
  }
}
const overlaps = (a: string, b: string) => {
  // `..name` is an ordinary folder name; only `..` itself (or `../…`) leaves the folder.
  const inside = (outer: string, inner: string) => { const rel = relative(outer, inner); return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) }
  return inside(a, b) || inside(b, a)
}
export async function assertMemberWorkspace(dataDir: string, workspace: string) {
  if (overlaps(await realOrNearest(workspace), await realOrNearest(join(dataDir, 'accounts', 'members')))) {
    throw Error('Member data must be outside the workspace')
  }
}
/** Folders under the data directory that an install folder must stay clear of. */
const PROTECTED = ['plugins', 'accounts', 'releases', 'release-uploads']
/**
 * management.installDir must not overlap the folders that hold plugin and visitor data: `<dataDir>/plugins` (every plugin's
 * data folder, the visitor engine's account folders among them) and `<dataDir>/accounts` (visitor storage); nor the staged
 * releases and in-flight uploads the Unit manages (and clears) itself. Installed packages are read-only roots that every
 * account of a visitor engine can read; inside or around those folders they would expose them.
 */
export async function assertInstallDir(installDir: unknown, dataDir: string): Promise<void> {
  const target = await realOrNearest(resolve(checkedInstallDir(installDir)))
  for (const name of PROTECTED) {
    if (overlaps(target, await realOrNearest(join(dataDir, name)))) {
      throw new Error(`management.installDir must not overlap ${join(dataDir, name)}, which the Unit keeps for plugin data, visitors or releases`)
    }
  }
}
