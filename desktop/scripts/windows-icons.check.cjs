/** Real Windows shell shortcuts. --interactive also measures Explorer's painted icons (PowerShell 7 required). */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { buildSync } = require('esbuild')
const electron = require('./lib/launch-electron.cjs')
const ROOT = path.resolve(__dirname, '..')

async function checkExplorerPixels(app, moduleFile, home) {
  const id = 'Forsion.IconProbe.' + randomUUID()
  const name = id.replaceAll('.', ' ')
  const links = await app.evaluate(async ({ app }, { moduleFile, name }) => {
    const require = globalThis.__windowsProbeRequire
    const { join } = require('node:path')
    const { windowsProgramsFolders } = require(moduleFile)
    const [programs] = await windowsProgramsFolders(app.getPath('appData'))
    return [app.getPath('desktop'), programs].map(folder => join(folder, name + '.lnk'))
  }, { moduleFile, name })
  const pixels = async (color) => {
    let seen
    for (let attempt = 0; attempt < 4; attempt++) {
      const { stdout } = await promisify(execFile)('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File',
        path.join(__dirname, 'fixtures/windows-icon-pixels.ps1'), id, name], { windowsHide: true, timeout: 8000 })
      seen = JSON.parse(stdout)
      if (seen.desktop?.[color] > 64 && seen.taskbar?.[color] > 64) return
      await delay(300)
    }
    assert.fail(`Explorer did not draw the ${color} icon on both surfaces: ${JSON.stringify(seen)}`)
  }
  try {
    await app.evaluate(async ({ app, BrowserWindow, nativeImage, shell }, { moduleFile, id, links, home }) => {
      const require = globalThis.__windowsProbeRequire
      const { keepWindowsIcon } = require(moduleFile)
      const { dirname, join } = require('node:path')
      const exe = process.execPath
      app.setAppUserModelId(id)
      const windows = [BrowserWindow.getAllWindows()[0], new BrowserWindow({ width: 320, height: 160, show: false })]
      for (const link of links) {
        if (!shell.writeShortcutLink(link, 'create', { target: exe, appUserModelId: id, icon: exe, iconIndex: 0 })) throw new Error('Unable to create probe shortcut')
      }
      const target = {
        exe, appId: id, dir: join(home, 'live-icons'), folders: links.map(dirname),
        shell: {
          readShortcutLink: link => { if (links.includes(link)) return shell.readShortcutLink(link); throw new Error('Outside probe') },
          writeShortcutLink: (...args) => shell.writeShortcutLink(...args),
        },
      }
      globalThis.changeProbeIcon = async (color) => {
        const bitmap = Buffer.alloc(256 * 256 * 4).fill(Buffer.from(color === 'red' ? [0, 0, 255, 255] : [255, 0, 0, 255]))
        const icon = nativeImage.createFromBitmap(bitmap, { width: 256, height: 256 })
        for (const window of windows) window.setIcon(icon)
        await keepWindowsIcon(target, color, () => icon.toPNG(), 256)
      }
      await globalThis.changeProbeIcon('red')
      for (const window of windows) window.showInactive()
    }, { moduleFile, id, links, home })
    await pixels('red')
    await app.evaluate(() => globalThis.changeProbeIcon('blue'))
    await pixels('blue')
    console.log('PASS Explorer redraws both the desktop shortcut and the grouped taskbar button while Forsion is running')
  } finally {
    for (const link of links) fs.rmSync(link, { force: true })
  }
}

async function main() {
  if (process.platform !== 'win32') throw new Error('Windows only')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-win-icons-'))
  const moduleFile = path.join(home, 'system-icon.cjs')
  buildSync({ entryPoints: [path.join(ROOT, 'electron/systemIcon.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: moduleFile })
  const args = [`--user-data-dir=${path.join(home, 'userdata')}`, path.join(__dirname, 'fixtures/windows-contracts-main.cjs')]
  const opts = { args, cwd: ROOT, env: { ...process.env, TANGU_HOME: home } }
  let app
  try {
    app = await electron.launch(opts)
    await app.firstWindow()
    if (process.argv.includes('--interactive')) {
      await checkExplorerPixels(app, moduleFile, home)
      return
    }
    const result = await app.evaluate(async ({ shell, nativeImage }, input) => {
      const require = globalThis.__windowsProbeRequire
      const fs = require('node:fs/promises')
      const path = require('node:path')
      const { keepWindowsIcon } = require(input.module)
      const root = path.join(input.home, '中文, shortcuts')
      const folders = ['Desktop', 'Start Menu', 'TaskBar'].map(p => path.join(root, p))
      for (const p of folders) await fs.mkdir(p, { recursive: true })
      const exe = process.execPath
      const dir = path.join(root, 'user data')
      const png = Buffer.from(input.png, 'base64')
      const links = folders.map(p => path.join(p, 'Forsion.lnk'))
      const legacyId = 'com.forsion.tangu'
      const appId = input.appId
      const check = (condition, name) => { if (!condition) throw new Error(name); return name }
      const checks = []
      for (const link of links) check(shell.writeShortcutLink(link, 'create', { target: exe, icon: exe, iconIndex: 0, args: '--probe-argument', description: 'Keep description', appUserModelId: legacyId }), 'create real .lnk')
      const other = path.join(folders[0], 'Other.lnk')
      check(shell.writeShortcutLink(other, 'create', { target: process.env.ComSpec, icon: process.env.ComSpec, iconIndex: 0, appUserModelId: legacyId }), 'create unrelated shortcut')
      const space = path.join(folders[0], 'Space.lnk')
      const spaceId = 'Forsion.Space.probe'
      check(shell.writeShortcutLink(space, 'create', { target: exe, appUserModelId: spaceId, icon: exe, iconIndex: 1 }), 'create Space shortcut')
      const target = { shell, folders, exe, dir, appId }
      await keepWindowsIcon(target, null, () => { throw new Error('No icon change') }, 256)
      checks.push(check(links.every(p => {
        const s = shell.readShortcutLink(p)
        return s.appUserModelId === appId && s.icon === exe && s.description === 'Keep description' && s.args === '--probe-argument'
      }), 'legacy taskbar identity migrates on real shortcuts without changing launch details or icon'))
      checks.push(check(shell.readShortcutLink(other).appUserModelId === legacyId && shell.readShortcutLink(space).appUserModelId === spaceId, 'other app and standalone window identities preserved'))
      await keepWindowsIcon(target, 'arioso', () => png, 256)
      const icon = shell.readShortcutLink(links[0]).icon
      checks.push(check(links.every(p => shell.readShortcutLink(p).icon === icon) && icon.startsWith(dir), 'real Desktop / Start Menu / TaskBar shortcuts point to hashed ICO'))
      checks.push(check(!nativeImage.createFromPath(icon).isEmpty(), 'Windows Electron decodes generated ICO'))
      checks.push(check(links.every(p => { const s = shell.readShortcutLink(p); return s.args === '--probe-argument' && s.description === 'Keep description' }), 'updating icon preserves launch arguments and description'))
      checks.push(check(shell.readShortcutLink(other).icon === process.env.ComSpec, 'unrelated application shortcut preserved'))
      checks.push(check(shell.readShortcutLink(space).icon === exe && shell.readShortcutLink(space).iconIndex === 1, 'standalone Space shortcut retains its icon'))
      await keepWindowsIcon(target, 'custom-image', () => png, 256)
      const newer = shell.readShortcutLink(links[0]).icon
      checks.push(check(newer !== icon && (await fs.stat(icon)).isFile(), 'new image changes cache path and retains previous ICO'))
      // Installer recreates one of our shortcuts, then startup reconciles it.
      shell.writeShortcutLink(links[1], 'update', { icon: exe, iconIndex: 0 })
      await keepWindowsIcon(target, 'custom-image', () => { throw new Error('ICO should be reused') }, 256)
      checks.push(check(shell.readShortcutLink(links[1]).icon === newer, 'recreated shortcut reconciled on next keep'))
      shell.writeShortcutLink(links[0], 'update', { icon: exe, iconIndex: 1 })
      await keepWindowsIcon(target, null, () => png, 256)
      checks.push(check(shell.readShortcutLink(links[0]).iconIndex === 1 && links.slice(1).every(p => shell.readShortcutLink(p).icon === exe), 'reset preserves user icon and restores app-owned shortcuts'))
      await keepWindowsIcon(target, 'persisted', () => png, 256)
      return { checks, links, icon: shell.readShortcutLink(links[0]).icon }
    }, { home, module: moduleFile, appId: require('../products/forsion.json').appId, png: fs.readFileSync(path.join(ROOT, 'build/icon.png')).toString('base64') })
    for (const name of result.checks) console.log(`PASS ${name}`)
    await app.close(); app = null
    assert.ok(fs.existsSync(result.icon))
    app = await electron.launch(opts)
    await app.firstWindow()
    assert.ok(await app.evaluate(({ shell }, r) => r.links.every(p => shell.readShortcutLink(p).icon === r.icon), result))
    console.log('PASS shortcut icon persists across complete Electron exit and restart')
    console.log(`${result.checks.length + 1}/${result.checks.length + 1} passed`)
  } finally {
    if (app) await app.close().catch(() => {})
    fs.rmSync(home, { recursive: true, force: true })
  }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
