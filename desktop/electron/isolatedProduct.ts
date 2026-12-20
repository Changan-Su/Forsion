import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, promises as fs } from 'node:fs'
import { gatePluginManifest } from '@amadeus-shared/ipc'
import { join } from 'node:path'
import { defineMainMessages } from './mainI18n'
import { localUnitEnvFile, localUnitPaths, parseTanguEnvText, SPAWN_ENV_STRIP } from './localUnits'

defineMainMessages({
  'main.isolatedProduct.entryFailed': {
    zh: '无法加载随附插件。已保留本地文件，请检查安装版本及插件目录。',
    en: 'The bundled plugin could not load. Your local files are unchanged. Check the installed version and plugin directory.',
  },
})

const inherited = (key: string): boolean => SPAWN_ENV_STRIP.test(key.toUpperCase())

/** Keep the shell, local engine and workspace together. The installation ID survives a display name change. */
export function isolatedProductPaths(home: string, appId: string, packaged: boolean) {
  if (!/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9-]*){2,}$/.test(appId) ||
      appId.length > 80 || /^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(appId)) {
    throw new Error('Invalid isolated application ID')
  }
  const base = join(home, '.forsion-products')
  const product = join(base, appId)
  const paths = localUnitPaths(join(product, packaged ? 'installed' : 'development'))
  const engine = join(paths.home, 'tangu')
  for (const dir of [base, product, paths.dir, paths.appData, paths.home, engine, paths.workspace, join(paths.home, 'plugins')]) {
    const entry = lstatSync(dir, { throwIfNoEntry: false })
    if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) throw new Error('Invalid product data directory')
  }
  // The engine also reads this file. Reject host overrides before either process starts.
  const dotEnv = localUnitEnvFile(paths)
  const entry = lstatSync(dotEnv, { throwIfNoEntry: false })
  if (entry && (!entry.isFile() || parseTanguEnvText(readFileSync(dotEnv, 'utf8')).some(([key]) => inherited(key)))) {
    throw new Error('Unexpected host settings in product environment')
  }
  return { ...paths, engine }
}

export function bindIsolatedProduct(paths: ReturnType<typeof isolatedProductPaths>, env: NodeJS.ProcessEnv): void {
  mkdirSync(paths.appData, { recursive: true })
  mkdirSync(paths.engine, { recursive: true })
  for (const key of Object.keys(env)) if (inherited(key)) delete env[key]
  env.TANGU_HOME = paths.engine
  env.FORSION_WORKSPACE_DIR = paths.workspace
  env.TANGU_DEFAULT_WORKSPACE = paths.workspace
  env.TANGU_BROWSER_EXTENSION = '0'
  env.PI_CU_SOCKET_PATH = join(paths.appData, 'no-computer-use.sock')
}

export interface EntryPlugin {
  id: string
  files: Record<string, string>
}

/** The installed copy is ordinary plugin code. Never launch it as a desktop entry, use npm staging,
 * or replace an existing tree with different contents. Mutable state belongs outside the bundle. */
export async function installEntryPlugin(root: string, resources: string, plugin: EntryPlugin, version: string): Promise<void> {
  if (!/^[a-z][a-z0-9-]{1,63}$/.test(plugin.id)) throw new Error('Invalid product plugin id')
  const destination = join(root, plugin.id)
  const verify = async (dir: string): Promise<void> => {
    const missing = new Set(Object.keys(plugin.files))
    const visit = async (name: string): Promise<void> => {
      const file = join(dir, name)
      const stat = await fs.lstat(file)
      if (stat.isDirectory()) {
        for (const child of await fs.readdir(file)) await visit(name ? name + '/' + child : child)
      } else if (!stat.isFile() || stat.nlink !== 1 || !missing.delete(name) ||
        createHash('sha256').update(await fs.readFile(file)).digest('hex') !== plugin.files[name]) {
        throw new Error('Unexpected product plugin contents')
      }
    }
    await visit('')
    if (missing.size) throw new Error('Incomplete product plugin')
    const manifest = JSON.parse(await fs.readFile(join(dir, 'manifest.json'), 'utf8'))
    if (manifest.id !== plugin.id || gatePluginManifest(manifest, version)) throw new Error('Incompatible product plugin')
  }

  await fs.mkdir(root, { recursive: true })
  if (!(await fs.lstat(root)).isDirectory()) throw new Error('Invalid product plugin directory')
  if (lstatSync(destination, { throwIfNoEntry: false })) return verify(destination)
  const source = join(resources, 'product-plugin')
  const temp = await fs.mkdtemp(join(root, '.install-'))
  try {
    const staged = join(temp, plugin.id)
    await fs.cp(source, staged, { recursive: true, force: false, errorOnExist: true })
    await verify(staged)
    await fs.rename(staged, destination)
  } finally {
    await fs.rm(temp, { recursive: true, force: true })
  }
}
