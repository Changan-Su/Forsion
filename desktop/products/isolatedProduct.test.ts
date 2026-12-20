import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bindIsolatedProduct, installEntryPlugin, isolatedProductPaths } from '../electron/isolatedProduct'
import { mtFor } from '../electron/mainI18n'
import { isMachineOwner, setHostRole } from '../electron/hostRole'
import { clearDataPaths, verifyClearTarget } from '../electron/clearDataPaths'
import { dirIdentity } from '../electron/dirIdentity'
import { productHtml } from '../frontend/productHtml'

const desktop = join(__dirname, '..')
const { selectProduct, verifyProductBuild, stamp } = createRequire(import.meta.url)('../build/product.cjs')
const input = {
  id: 'sample-app', appId: 'org.example.sample', productName: 'Sample App',
  artifactPrefix: 'SampleApp', defaultSpace: 'example',
}
let home: string
let file: string
const select = () => selectProduct({ FORSION_PRODUCT_FILE: file })
const plugin = { id: 'sample-plugin', main: 'main.js', version: '1.0.0', apiVersion: 1, minAppVersion: '2.0.0' }
function fixture(root: string) {
  mkdirSync(join(root, 'spaces', input.defaultSpace), { recursive: true })
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(plugin))
  writeFileSync(join(root, 'main.js'), '/* example */')
  writeFileSync(join(root, 'spaces', input.defaultSpace, 'space.json'), JSON.stringify({
    id: input.defaultSpace, layout: { main: [{ type: 'plugin:sample-plugin:view' }] },
  }))
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'product test-'))
  file = join(home, 'product.json')
  fixture(join(home, 'plugin'))
  copyFileSync(join(desktop, 'build', 'icon.ico'), join(home, 'icon.ico'))
  writeFileSync(file, JSON.stringify(input))
})

afterEach(() => {
  setHostRole({ pluginSandbox: false, folderUnitId: null })
  rmSync(home, { recursive: true, force: true })
})

describe('Windows product build', () => {
  it('keeps every catalog profile unchanged and requires an explicit external input', () => {
    for (const id of ['forsion', 'basic', 'amadeus']) {
      const expected = JSON.parse(readFileSync(join(desktop, 'products', id + '.json'), 'utf8'))
      expect(selectProduct({ FORSION_PRODUCT: id })).toEqual({ product: expected })
    }
    expect(selectProduct({}).product.id).toBe('forsion')
    expect(() => selectProduct({ FORSION_PRODUCT_FILE: '' })).toThrow()
    expect(() => selectProduct({ FORSION_PRODUCT_FILE: 'product.json' })).toThrow()
    expect(() => selectProduct({ FORSION_PRODUCT_FILE: file, FORSION_PRODUCT: 'basic' })).toThrow()
    expect(() => selectProduct({ FORSION_PRODUCT_FILE: file, FORSION_BUNDLE_EXTEND: '1' })).toThrow()
    expect(() => selectProduct({ FORSION_PRODUCT: '../products/forsion' })).toThrow()
  })

  it('rejects collisions, unexpected settings, invalid path components and a missing icon', () => {
    for (const bad of [
      { id: 'basic' }, { id: '../sample' }, { appId: 'com.forsion.tangu-desktop2' },
      { appId: 'dev.abc/def' }, { productName: 'fOrSiOn' }, { productName: 'CON' },
      { productName: 'LPT².txt' }, { productName: 'com¹ .txt' },
      { artifactPrefix: 'Forsion' }, { defaultSpace: '' }, { defaultSpace: 'home' }, { productName: 'Sub/App' },
      { market: true }, { nativeFeatures: ['tangu'] }, { extra: 'unused' },
    ]) {
      writeFileSync(file, JSON.stringify({ ...input, ...bad }))
      expect(select).toThrow()
    }
    writeFileSync(file, JSON.stringify(input))
    writeFileSync(join(home, 'icon.ico'), 'wrong')
    expect(select).toThrow()
    rmSync(join(home, 'icon.ico'))
    expect(select).toThrow()
  })

  it('uses one profile for the main process, preload and renderer, and rejects stale outputs in either direction', () => {
    const selection = select()
    expect(selection.product).toMatchObject({
      ...input, isolated: true, agentBackend: true, unit: false, nativeFeatures: [],
      spaces: [], market: false, onboarding: false,
    })
    expect(JSON.stringify(selection.product)).not.toContain('icon.ico')
    const ordinary = selectProduct({})
    expect(() => verifyProductBuild(ordinary, home, 'win32')).not.toThrow()
    for (const target of ['main', 'preload', 'renderer']) {
      expect(() => verifyProductBuild(selection, home, 'win32')).toThrow(target)
      mkdirSync(join(home, target))
      writeFileSync(join(home, target, stamp), JSON.stringify(selection.digest))
    }
    expect(() => verifyProductBuild(selection, home, 'win32')).not.toThrow()
    expect(() => verifyProductBuild(selection, home, 'linux')).toThrow()
    expect(() => verifyProductBuild(ordinary, home, 'win32')).toThrow()
    writeFileSync(file, JSON.stringify({ ...input, productName: 'Renamed Sample' }))
    const renamed = select()
    expect(renamed.digest).not.toBe(selection.digest)
    expect(() => verifyProductBuild(renamed, home, 'win32')).toThrow('Product mismatch in main')
  })

  it('keeps the local plugin engine and omits shared installer actions, associations, protocol and bundled apps', () => {
    const env: NodeJS.ProcessEnv = { ...process.env, FORSION_PRODUCT_FILE: file, FORSION_BUNDLE_EXTEND: '0' }
    delete env.FORSION_PRODUCT
    const cfg = JSON.parse(execFileSync(process.execPath, ['-e',
      "process.stdout.write(JSON.stringify(require('./electron-builder.config.cjs')))"],
      { cwd: desktop, encoding: 'utf8', env }))
    expect(cfg).toMatchObject({
      appId: input.appId, productName: input.productName, protocols: [], fileAssociations: [],
      extraMetadata: { name: 'isolated-sample-app', forsionBundleExtend: false, isolatedProduct: select().digest },
      win: { icon: join(home, 'icon.ico'), fileAssociations: [] },
      mac: { fileAssociations: [] },
      nsis: { include: null, deleteAppDataOnUninstall: false, oneClick: true, runAfterFinish: false },
    })
    expect(cfg.linux.fileAssociations).toBeUndefined()
    expect(cfg.publish).toBeUndefined()
    const targets = cfg.extraResources.map((r: { to: string }) => r.to)
    expect(targets).toContain('product-plugin')
    expect(targets).toContain('tangu-server/dist')
    expect(targets).toContain('tangu-server/node_modules')
    expect(targets.some((t: string) => /^(bundled-plugins|unit-web|office|git|node|python)\b/.test(t))).toBe(false)
  })
})

const label = { en: 'Sample text', zh: '测试说明' }
const branding = {
  version: 1, skin: 'zhi', background: 'cream', font: 'inter', material: 'flat',
  motion: 'pulse', navigation: 'top', appearance: true, attribution: 'splash',
  about: label, guide: [label], support: label,
}
const approvedBrand = {
  ...branding,
  iconSha256: createHash('sha256').update(readFileSync(join(desktop, 'build', 'icon.ico'))).digest('hex'),
}
function brandFixture() {
  const icon = readFileSync(join(home, 'icon.ico'))
  const rows = Array.from({ length: icon.readUInt16LE(4) }, (_, i) => 6 + 16 * i)
  const frame = rows.find(row => icon.readUInt16LE(row) === 0)!
  const start = icon.readUInt32LE(frame + 12)
  const png = icon.subarray(start, start + icon.readUInt32LE(frame + 8))
  writeFileSync(join(home, 'logo.png'), png)
  writeFileSync(join(home, 'branding.json'), JSON.stringify(approvedBrand))
  return png
}

describe('Optional single-view desktop branding', () => {
  const template = readFileSync(join(desktop, 'frontend/index.html'), 'utf8')
  it('keeps ordinary and unbranded starts intact and binds local art to build outputs', () => {
    expect(productHtml(template, selectProduct({}).product)).toBe(template)
    const previous = select()
    expect(productHtml(template, previous.product)).toBe(template.replace('<title>Forsion</title>', '<title>Sample App</title>'))
    const png = brandFixture()
    const { product, plugin: files, digest } = select()
    expect(files).toEqual(previous.plugin)
    expect(digest).not.toBe(previous.digest)
    expect(product.branding).toEqual({ ...branding, view: 'plugin:sample-plugin:view', logo: 'data:image/png;base64,' + png.toString('base64') })
    const html = productHtml(template, product)
    expect(html).toContain('data-product-motion="pulse"')
    expect(html).toContain('<strong>Sample App</strong>')
    expect(html).toContain('Powered by Forsion')
    expect(html).not.toContain('id="tree-mark"')
    expect(html).not.toContain('Forsion-LOGO3.svg')
    expect(html).not.toContain(label.en)
    expect(html.split(product.branding.logo)).toHaveLength(3)
    expect(productHtml('<html>other window</html>', product)).toBe('<html>other window</html>')
    expect(() => productHtml(template.replace('tangu-splash-logo" xmlns', 'other" xmlns'), product)).toThrow()
    writeFileSync(join(home, 'branding.json'), JSON.stringify({ ...approvedBrand, attribution: 'about', navigation: 'side' }))
    const other = select()
    expect(other.digest).not.toBe(digest)
    expect(productHtml(template, other.product)).not.toContain('Powered by Forsion')
    for (const part of ['main', 'preload', 'renderer']) {
      mkdirSync(join(home, part))
      writeFileSync(join(home, part, stamp), JSON.stringify(digest))
    }
    expect(() => verifyProductBuild(other, home, 'win32')).toThrow(/mismatch/)
  })

  it('rejects incomplete, executable, unknown and unbounded fields', () => {
    brandFixture()
    const path = join(home, 'branding.json')
    for (const patch of [
      { skin: 'custom' }, { font: 'system; color:red' }, { logo: 'https://example.invalid/image.png' },
      { appearance: 'false' }, { motion: 'unknown' }, { guide: [] }, { support: { en: 'incomplete' } },
      { about: { ...label, en: '<b>html</b>' } }, { guide: Array(7).fill(label) }, { version: 2 },
    ]) {
      writeFileSync(path, JSON.stringify({ ...approvedBrand, ...patch }))
      expect(select).toThrow()
    }
    for (const bad of ['', '{', ' '.repeat(32769)]) {
      writeFileSync(path, bad)
      expect(select).toThrow()
    }
  })

  it('rejects a stale small icon even with an unchanged 256 px logo', () => {
    brandFixture()
    const path = join(home, 'icon.ico')
    const icon = readFileSync(path)
    expect(icon[6]).toBe(16)
    icon[icon.readUInt32LE(18) + 40] ^= 1
    writeFileSync(path, icon)
    expect(select).toThrow(/icon digest/)
  })

  it('rejects mismatched images and layouts which would drop views or parameters', () => {
    const png = brandFixture()
    const logo = join(home, 'logo.png')
    const wrong = Buffer.from(png)
    wrong[40] ^= 1
    writeFileSync(logo, wrong)
    expect(select).toThrow(/differ/)
    writeFileSync(logo, png.subarray(0, 40))
    expect(select).toThrow(/PNG/)
    writeFileSync(logo, png)
    const view = { type: 'plugin:sample-plugin:view' }
    for (const patch of [{ left: [view] }, { main: [view, view] }, { main: [{ ...view, params: {} }] }]) {
      writeFileSync(join(home, 'plugin/spaces/example/space.json'), JSON.stringify({
        id: 'example', layout: { main: [view], ...patch },
      }))
      expect(select).toThrow(/one plain plugin view/)
    }
  })

  it('distinguishes a read failure from an absent profile', () => {
    mkdirSync(join(home, 'branding.json'))
    expect(select).toThrow(/branding file/)
  })
})

describe('Bundled product plugin', () => {
  it('binds the entry bytes to the shell and rejects invalid manifests, links and runtime data', () => {
    const dir = join(home, 'plugin')
    const previous = select()
    expect(previous.plugin.id).toBe(plugin.id)
    writeFileSync(join(dir, plugin.main), 'updated')
    expect(select().digest).not.toBe(previous.digest)
    for (const patch of [{ id: 'forsion-extend' }, { id: '../bad' }, { id: 'different-id' }, { desktop: {} },
      { main: '../main.js' }, { apiVersion: 2 }, { minAppVersion: '999.1.0' }, { minAppVersion: 2 }]) {
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...plugin, ...patch }))
      expect(select).toThrow()
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(plugin))
    for (const entry of ['.env', 'runtime.json', 'data.sqlite', 'user.pdf']) {
      writeFileSync(join(dir, entry), 'data')
      expect(select).toThrow()
      rmSync(join(dir, entry))
    }
    symlinkSync(home, join(dir, 'loop'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(select).toThrow()
  })

  it('explains a failed entry in the active language before a window is available', () => {
    expect(mtFor('zh', 'main.isolatedProduct.entryFailed')).toContain('已保留本地文件')
    expect(mtFor('en', 'main.isolatedProduct.entryFailed')).toContain('Your local files are unchanged')
  })

  it('requires a nonempty entry layout with only the supplied plugin in each region', () => {
    const file = join(home, 'plugin', 'spaces', input.defaultSpace, 'space.json')
    const view = { type: 'plugin:sample-plugin:view' }
    const layout = (patch: object) => writeFileSync(file, JSON.stringify({
      id: input.defaultSpace, layout: { main: [view], ...patch },
    }))
    for (const patch of [
      { main: [] }, { main: [{ type: 'plugin:sample-plugin:' }] }, { main: [view, { type: 'home' }] },
      { right: [{ type: 'plugin:other:panel' }] }, { left: [{ type: 'chat-panel' }] }, { bottom: null },
    ]) {
      layout(patch)
      expect(select).toThrow()
    }
    layout({ left: [], right: [view] })
    expect(select).not.toThrow()
  })

  it('installs the exact reviewed bytes once, independently of staged updates, and preserves local changes', async () => {
    const { plugin: entry } = select()
    const root = join(home, 'installed')
    const file = join(root, plugin.id, plugin.main)
    const pending = join(root, '.pending', plugin.id)
    fixture(pending)
    writeFileSync(join(pending, plugin.main), 'other build')
    const install = () => installEntryPlugin(root, home, entry, '2.3.0')
    await expect(install()).rejects.toThrow()
    expect(existsSync(file)).toBe(false)
    const src = join(home, 'product-plugin')
    fixture(src)
    await expect(installEntryPlugin(root, home, entry, '1.0.0')).rejects.toThrow('Incompatible')
    writeFileSync(join(src, 'extra.js'), 'not in manifest')
    await expect(install()).rejects.toThrow('Unexpected')
    expect(existsSync(file)).toBe(false)
    rmSync(join(src, 'extra.js'))
    await install()
    expect(readFileSync(file, 'utf8')).toBe('/* example */')
    await install()
    writeFileSync(file, 'local change')
    await expect(install()).rejects.toThrow('Unexpected')
    expect(readFileSync(file, 'utf8')).toBe('local change')
    expect(readFileSync(join(pending, plugin.main), 'utf8')).toBe('other build')
  })

  it('refuses occupied names and directory links without overwriting any existing files', async () => {
    const root = join(home, 'installed')
    const dest = join(root, plugin.id)
    const src = join(home, 'product-plugin')
    fixture(src)
    mkdirSync(root)
    const entry = select().plugin
    writeFileSync(dest, 'unrelated')
    await expect(installEntryPlugin(root, home, entry, '2.0.0')).rejects.toThrow()
    expect(readFileSync(dest, 'utf8')).toBe('unrelated')
    rmSync(dest)
    symlinkSync(src, dest, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(installEntryPlugin(root, home, entry, '2.0.0')).rejects.toThrow()
    expect(readFileSync(join(src, plugin.main), 'utf8')).toBe('/* example */')
  })
})

describe('Isolated profile data', () => {
  it('rejects Windows devices as data folder names at build time and startup', () => {
    for (const appId of ['con.example.app', 'nul.example.app', 'com1.example.app', 'lpt2.example.app']) {
      writeFileSync(file, JSON.stringify({ ...input, appId }))
      expect(select).toThrow('Invalid isolated product identity')
      expect(() => isolatedProductPaths(home, appId, true)).toThrow('Invalid isolated application ID')
    }
  })

  it('separates installed, development and other products, and drops inherited engine settings in this process only', () => {
    const paths = isolatedProductPaths(home, input.appId, true)
    const dev = isolatedProductPaths(home, input.appId, false)
    const other = isolatedProductPaths(home, 'org.example.other', true)
    expect(new Set([paths.appData, paths.home, paths.workspace, dev.home, other.home]).size).toBe(5)
    expect(existsSync(paths.dir)).toBe(false)
    const env: NodeJS.ProcessEnv = {
      TANGU_HOME: join(home, '.forsion'), Tangu_Data_Dir: 'old', TANGU_TOKEN_FILE: 'old',
      FORSION_WORKSPACE_DIR: 'old', TANGU_BACKEND_URL: 'old', TANGU_PLUGINS_DIR: 'old', LANG: 'en',
    }
    bindIsolatedProduct(paths, env)
    expect(env).toEqual({
      TANGU_HOME: paths.engine, FORSION_WORKSPACE_DIR: paths.workspace, TANGU_DEFAULT_WORKSPACE: paths.workspace,
      PI_CU_SOCKET_PATH: join(paths.appData, 'no-computer-use.sock'), TANGU_BROWSER_EXTENSION: '0', LANG: 'en',
    })
    expect(existsSync(dev.dir)).toBe(false)
    expect(existsSync(other.dir)).toBe(false)
    expect(isMachineOwner()).toBe(true)
    setHostRole({ pluginSandbox: false, folderUnitId: null, isolatedProduct: true })
    expect(isMachineOwner()).toBe(false)
  })

  it('refuses a redirected home or engine environment before writing', () => {
    const paths = isolatedProductPaths(home, input.appId, true)
    const old = join(home, '.forsion')
    mkdirSync(old)
    mkdirSync(paths.dir, { recursive: true })
    symlinkSync(old, paths.home, process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => isolatedProductPaths(home, input.appId, true)).toThrow()
    expect(existsSync(join(old, 'tangu'))).toBe(false)
    expect(existsSync(paths.appData)).toBe(false)
    const dev = isolatedProductPaths(home, input.appId, false)
    mkdirSync(dev.engine, { recursive: true })
    writeFileSync(join(dev.engine, '.env'), 'TANGU_DATA_DIR=' + old)
    expect(() => isolatedProductPaths(home, input.appId, false)).toThrow()
    expect(() => isolatedProductPaths(home, '../bad', true)).toThrow()
  })

  it('plans cleanup for its own folder only and refuses a link swapped in after planning', () => {
    const paths = isolatedProductPaths(home, input.appId, true)
    bindIsolatedProduct(paths, {})
    const old = join(home, '.forsion')
    mkdirSync(old)
    mkdirSync(paths.workspace)
    const request = {
      role: 'folder' as const, home, folderDir: paths.dir, folderIdentity: dirIdentity(paths.dir),
      unitDirs: [], protectedRoots: [paths.appData], tangu: true, desktop: true, envTanguHome: paths.engine,
      forsionHome: paths.home, userData: paths.appData, workspace: paths.workspace, desktopFiles: ['config.json'],
    }
    const plan = clearDataPaths(request)
    expect(plan.refused).toEqual([])
    expect(plan.remove).toEqual([paths.home, paths.workspace, join(paths.appData, 'config.json')])
    rmSync(paths.workspace, { recursive: true })
    symlinkSync(old, paths.workspace, process.platform === 'win32' ? 'junction' : 'dir')
    expect(verifyClearTarget(plan.targets[1], request)).toBe('changed')
  })
})
