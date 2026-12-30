/**
 * Run from desktop after npm run build, with --out=<screenshot directory>.
 * --dry checks the three local packages without starting Electron or a server.
 * The app stays on the same build. Each restart changes one add-on's supported range.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { parseArgs } = require('node:util')
const { runInNewContext } = require('node:vm')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const ROOT = path.resolve(__dirname, '..')
const CLOUD = 'http://127.0.0.1:9'
const STATUS = 'space-label'
const A = 'ribbon-compact'
const B = 'ribbon-wide'
const RIBBON = '.rb-head > button.rb-toggle'
const SPACE = '[data-sb-id="core.space"]'
const LABEL = '[data-probe="status"]'
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value))
let stage = 'prepare'

function prepare(tmp, backendUrl) {
  const home = path.join(tmp, 'profile', 'tangu')
  const plugins = path.join(tmp, 'profile', 'plugins')
  const workspace = path.join(tmp, 'workspace')
  const vault = path.join(workspace, 'Notes')
  const data = path.join(tmp, 'userdata')
  const config = {
    mode: 'external', backendUrl, token: randomUUID(), cloudUrl: CLOUD, defaultWorkspaceDir: workspace,
    browserEnabled: false, unitHostEnabled: false, pluginAddonsEnabled: true,
  }
  for (const dir of [home, plugins, vault, data, data + '-dev']) fs.mkdirSync(dir, { recursive: true })
  for (const dir of [data, data + '-dev']) {
    write(path.join(dir, 'tangu-desktop-config.json'), config)
    write(path.join(dir, 'amadeus-config.dev.json'), { localVault: vault, lastVault: vault })
  }
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(FORSION_|TANGU_|ELECTRON_RENDERER_URL$)/.test(key) && key !== 'FORSION_TEST_DESKTOP') delete env[key]
  }
  return { plugins, data, env: {
    ...env, TANGU_HOME: home, TANGU_BACKEND_URL: backendUrl, TANGU_CLOUD_URL: CLOUD, FORSION_WORKSPACE_DIR: workspace,
    FORSION_CLIP_ENTRANCE: '0', TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1',
  } }
}

function install(plugins, id, name, version, rules) {
  const dir = path.join(plugins, id)
  fs.mkdirSync(dir, { recursive: true })
  write(path.join(dir, 'manifest.json'), {
    id, name, version, apiVersion: 2, minAppVersion: '2.15.19', extends: { id: 'forsion' }, main: 'main.js',
  })
  const code = `
    const log = globalThis.__builtinProbes ??= {}
    log['${id}'] = { base: ctx.base.id, version: ctx.base.version }
    for (const rule of ${JSON.stringify(rules)}) {
      ctx.base.ui.mount({ ...rule, render() {
        const el = document.createElement('span')
        el.dataset.probe = rule.id
        el.textContent = rule.position === 'replace' ? '↔' : '· 阅读'
        return el
      } })
    }`
  fs.writeFileSync(path.join(dir, 'main.js'), code)
  const seen = []
  runInNewContext(code, { ctx: { base: { id: 'forsion', ui: { mount: rule => seen.push(rule) } } } }, { timeout: 1000 })
  assert.deepEqual(JSON.parse(JSON.stringify(seen)), rules)
}

async function openSettings(app, win) {
  await win.evaluate(() => window.tangu.openFloatingPanel({
    id: 'settings', builtin: 'settings', title: '设置', params: { tab: 'amadeus-plugins', n: Date.now() },
  }))
  let panel
  const end = Date.now() + 30000
  while (!panel && Date.now() < end) {
    panel = app.windows().find(p => {
      const query = new URL(p.url(), 'file:///').searchParams
      return query.get('window') === 'floating' && query.get('id') === 'settings'
    })
    if (!panel) await win.waitForTimeout(150)
  }
  assert.ok(panel, 'Settings window did not open')
  const handle = await app.browserWindow(panel)
  try { await handle.evaluate(w => w.setContentSize(1100, 910)) } finally { await handle.dispose() }
  await panel.setViewportSize({ width: 1100, height: 910 })
  await panel.locator('[data-settings-nav-child="pl-forsion"]').click()
  await panel.locator('[data-plugin-section="installed"] [data-plugin-id="forsion"]').click()
  await panel.locator('[data-plugin-detail="forsion"] [data-addon-original-only]').waitFor()
  return panel
}

async function check(app, pass, out) {
  stage = 'start desktop'
  const win = await app.firstWindow({ timeout: 60000 })
  await win.locator('#root').waitFor({ state: 'attached', timeout: 60000 })
  if (pass === 0) {
    await win.evaluate(() => {
      localStorage.setItem('tangu_locale', 'zh')
      localStorage.setItem('forsion.sb.prefs', JSON.stringify({ enabled: true, hidden: [], order: [] }))
    })
    await win.reload()
  }
  assert.ok(await skipOnboarding(win, pass ? 1500 : 15000), 'Onboarding still covers the workspace')
  await win.locator(SPACE).waitFor()
  stage = 'open add-on settings'
  const panel = await openSettings(app, win)
  const only = panel.locator('[data-addon-original-only]')
  const controls = id => panel.locator(`[data-addon-controls="${id}"]`)
  const toggle = id => controls(id).locator('[data-plugin-switch]')
  const state = (id, key) => controls(id).locator(`[data-addon-state="${key}"]`)
  const probe = id => win.locator(`[data-probe="${id}"]`)
  const ribbon = win.locator(RIBBON)
  const label = win.locator(LABEL)
  const checkChoice = async (control, on) => assert.equal(await control.getAttribute('aria-checked'), String(on))
  const capture = async name => {
    await panel.locator('[data-plugin-addons="forsion"]').evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await panel.evaluate(() => document.fonts.ready.then(() => true))
    await panel.screenshot({ path: path.join(out, name + '.png'), animations: 'disabled' })
  }
  const original = async () => {
    await ribbon.waitFor()
    assert.equal(await win.locator(`[data-probe="${A}"], [data-probe="${B}"]`).count(), 0)
  }
  const replaced = async () => {
    await probe(A).waitFor()
    await ribbon.waitFor({ state: 'hidden' })
    assert.equal(await ribbon.count(), 1, 'The original button was removed')
    assert.equal(await probe(B).count(), 0)
  }
  await checkChoice(only, pass === 0)
  await checkChoice(toggle(A), true)
  await checkChoice(toggle(B), pass === 0)
  if (pass) {
    stage = 'check compatibility after restart'
    await label.waitFor()
    if (pass === 1) {
      await state(A, 'incompatible').waitFor()
      await original()
      await capture('incompatible')
    } else {
      await replaced()
      await state(A, 'incompatible').waitFor({ state: 'detached' })
    }
    assert.equal(await win.evaluate(id => !!globalThis.__builtinProbes?.[id], B), false)
    return
  }

  stage = 'check original-only default and concurrent replacements'
  await original()
  assert.equal(await win.evaluate(() => !!globalThis.__builtinProbes), false)
  await only.click()
  await label.waitFor()
  await state(A, 'conflict').waitFor()
  await state(B, 'conflict').waitFor()
  await original()
  const version = await win.evaluate(() => window.tangu.appVersion())
  for (const id of [STATUS, A, B]) {
    assert.deepEqual(await win.evaluate(key => globalThis.__builtinProbes[key], id), { base: 'forsion', version })
  }
  await capture('conflict')

  stage = 'mount on a new page after registration and after redraw'
  // The host has no view ID or extension slot for this page.
  for (const title of ['第一本', '第二本']) {
    await win.evaluate(value => {
      document.querySelector('.reading-history')?.remove()
      const page = document.createElement('section')
      page.className = 'reading-history'
      const heading = document.createElement('h2')
      heading.textContent = value
      page.append(heading)
      document.body.append(page)
    }, title)
    await win.locator('.reading-history > h2 + [data-probe="book"]').waitFor({ state: 'attached' })
    assert.equal(await probe('book').count(), 1)
  }
  await win.evaluate(() => document.querySelector('.reading-history').append(document.createElement('h2')))
  await state(STATUS, 'ambiguous').waitFor()
  assert.equal(await probe('book').count(), 0)
  assert.ok(await label.isVisible(), 'Ambiguity must not affect a separate rule of the same add-on')
  await win.evaluate(() => document.querySelector('.reading-history > h2:last-child').remove())
  await probe('book').waitFor({ state: 'attached' })
  await state(STATUS, 'ambiguous').waitFor({ state: 'detached' })
  await win.evaluate(() => document.querySelector('.reading-history').remove())
  stage = 'resolve conflict and restore the native click handler'
  await toggle(B).click()
  await replaced()
  await state(A, 'conflict').waitFor({ state: 'detached' })
  await capture('resolved')
  await only.click()
  await label.waitFor({ state: 'detached' })
  await original()
  const expanded = await ribbon.getAttribute('aria-expanded')
  await ribbon.click()
  await win.locator(RIBBON + `[aria-expanded="${expanded !== 'true'}"]`).waitFor()
  await checkChoice(toggle(B), false)
  await only.click()
  await replaced()
  await label.waitFor()
}

async function main() {
  const { values: { out, dry } } = parseArgs({ options: { out: { type: 'string' }, dry: { type: 'boolean' } } })
  if (!dry) {
    assert.ok(out, 'Pass --out=<screenshot directory>')
    assert.ok(fs.existsSync(path.join(ROOT, 'out/main/main.js')), 'Run npm run build in desktop first')
    fs.mkdirSync(out, { recursive: true })
  }
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'builtin-addons-')))
  let stub
  try {
    if (!dry) stub = await require('./lib/stub-engine.cjs').startStubEngine()
    const fx = prepare(tmp, stub?.url ?? CLOUD)
    install(fx.plugins, STATUS, '阅读标记', '1.0.0', [
      { id: 'status', selector: SPACE, position: 'after' },
      { id: 'book', selector: '.reading-history > h2', position: 'after' },
    ])
    install(fx.plugins, B, '侧栏宽按钮', '1.0.0', [{ id: B, selector: RIBBON, position: 'replace' }])
    for (const pass of [0, 1, 2]) {
      install(fx.plugins, A, '侧栏窄按钮', '1.0.' + pass, [
        { id: A, selector: RIBBON, position: 'replace', ...(pass === 1 ? { maxVersion: '2.15.18' } : {}) },
      ])
      if (dry) continue
      const app = await require('./lib/launch-electron.cjs').launch({
        cwd: ROOT, args: ['--user-data-dir=' + fx.data, '--lang=zh-CN', '--use-mock-keychain', ROOT], env: fx.env,
      })
      try {
        await check(app, pass, out)
        console.log('PASS', ['conflict, late page, restore', 'incompatible rule', 'compatible rule restored'][pass])
      } catch (error) {
        console.error('Failed during', stage)
        await Promise.allSettled(app.windows().map((page, i) =>
          page.screenshot({ path: path.join(out, 'failure-' + i + '.png'), timeout: 5000 })))
        throw error
      } finally { await app.close() }
    }
    if (dry) console.log('PASS --dry local add-on packages and rule declarations')
  } finally {
    stub?.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
