/**
 * 真窗口截图，检查复习卡的拓展位置、命令接管失败、深改确认、重开的复习台和换版暂停。
 * 在 desktop 先运行 npm run build，再按明暗和语言分别运行
 *   node scripts/addon-p4-shots.electron.cjs --out=<目录> --look=light|dark --lang=zh|en
 *   node scripts/addon-p4-shots.electron.cjs --dry
 *
 * 插件、TANGU_HOME、工作区和 user-data-dir 都在临时目录。引擎用本地桩，深改由桌面宿主实际试算。
 * 商店安装确认需要真实订阅条目，本机插件没有这张卡。--dry 只核对夹具与配置，不起服务或窗口。
 * 开关和点名是宿主的策略，不是安全边界，和现有的装插件、开关插件接口同级。
 */
const assert = require('node:assert/strict')
const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { parseArgs } = require('node:util')

const ROOT = path.resolve(__dirname, '..')
const BASE = 'review-desk'
const DEEP = 'shorter-intervals'
const SHEET = 'sheet-export'
const HANDOUT = 'handout-export'
const IDS = [BASE, DEEP, SHEET, HANDOUT]
const CLOUD = 'http://127.0.0.1:9'
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2))
const manifest = (fx, id) => path.join(fx.plugins, id, 'manifest.json')

function prepare(tmp, backendUrl) {
  const home = path.join(tmp, 'forsion', 'tangu')
  const plugins = path.join(tmp, 'forsion', 'plugins')
  const ws = path.join(tmp, 'workspace')
  const vault = path.join(ws, 'Notes')
  const userdata = path.join(tmp, 'userdata')
  for (const dir of [home, plugins, vault, userdata, userdata + '-dev']) fs.mkdirSync(dir, { recursive: true })
  for (const id of IDS) fs.cpSync(path.join(__dirname, 'fixtures', id), path.join(plugins, id), { recursive: true })

  // 只让临时副本的接管函数在执行时出错，仍由宿主选择、派发并跨窗报告结果。
  const entry = path.join(plugins, HANDOUT, 'main.js')
  const source = fs.readFileSync(entry, 'utf8')
  const failing = source.replace("() => 'handout'", "() => { throw new Error('Handout export failed') }")
  assert.notEqual(failing, source, 'handout-export 的接管函数已变，无法构造出错场景')
  fs.writeFileSync(entry, failing)

  const config = {
    mode: 'external', backendUrl, token: randomUUID(), cloudUrl: CLOUD, defaultWorkspaceDir: ws,
    browserEnabled: false, unitHostEnabled: false, pluginAddonsEnabled: true,
    pluginAddonPointsEnabled: true, pluginAddonReplaceEnabled: true, pluginAddonDeepEnabled: true,
  }
  for (const dir of [userdata, userdata + '-dev']) {
    write(path.join(dir, 'tangu-desktop-config.json'), config)
    write(path.join(dir, 'amadeus-config.dev.json'), { localVault: vault, lastVault: vault })
  }
  return { home, plugins, ws, vault, userdata, backendUrl }
}

function upgrade(fx) {
  const file = manifest(fx, BASE)
  const current = read(file)
  assert.equal(current.id, BASE)
  assert.equal(current.version, '1.3.1')
  write(file, { ...current, version: '1.3.2' })
}

function launchEnv(fx) {
  // 不继承开发实例的地址、插件目录和资料路径。
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(FORSION_|TANGU_|ELECTRON_RENDERER_URL$)/.test(key) && key !== 'FORSION_TEST_DESKTOP') delete env[key]
  }
  return {
    ...env, TANGU_HOME: fx.home, TANGU_BACKEND_URL: fx.backendUrl, TANGU_CLOUD_URL: CLOUD,
    FORSION_WORKSPACE_DIR: fx.ws, FORSION_CLIP_ENTRANCE: '0', TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1',
  }
}

function checkFixture(fx) {
  const env = launchEnv(fx)
  assert.equal(path.join(env.TANGU_HOME, '..', 'plugins'), fx.plugins)
  assert.equal(env.FORSION_WORKSPACE_DIR, fx.ws)
  assert.equal(env.TANGU_HARNESS_QUIET, '1')
  for (const id of IDS) {
    const plugin = read(manifest(fx, id))
    assert.equal(plugin.id, id)
    if (id !== BASE) assert.equal(plugin.extends.id, BASE)
    if (plugin.main) assert.ok(fs.statSync(path.join(fx.plugins, id, plugin.main)).isFile())
  }
  const { target, samples } = read(manifest(fx, DEEP)).deep
  assert.equal(target.version, read(manifest(fx, BASE)).version)
  const original = fs.readFileSync(path.join(fx.plugins, BASE, 'main.js'))
  assert.equal(createHash('sha256').update(original).digest('hex'), target.sha256, '复习卡入口与深改目标不匹配')
  assert.deepEqual(samples.map(s => [s.input, s.before, s.after]), [[14, 14, 11], [35, 35, 28]])
  assert.match(fs.readFileSync(path.join(fx.plugins, HANDOUT, 'main.js'), 'utf8'), /throw new Error\('Handout export failed'\)/)
  for (const dir of [fx.userdata, fx.userdata + '-dev']) {
    const config = read(path.join(dir, 'tangu-desktop-config.json'))
    for (const key of ['pluginAddonsEnabled', 'pluginAddonPointsEnabled', 'pluginAddonReplaceEnabled', 'pluginAddonDeepEnabled']) {
      assert.equal(config[key], true, path.basename(dir) + ' 缺少开关 ' + key)
    }
    assert.equal(config.mode, 'external')
    assert.equal(config.backendUrl, fx.backendUrl)
    assert.equal(config.cloudUrl, CLOUD)
    assert.equal(config.defaultWorkspaceDir, fx.ws)
    assert.deepEqual(read(path.join(dir, 'amadeus-config.dev.json')), { localVault: fx.vault, lastVault: fx.vault })
  }
}

async function sizeWindow(app, page, width, height, { look, lang }) {
  page.setDefaultTimeout(30000)
  await page.emulateMedia({ colorScheme: look })
  const handle = await app.browserWindow(page)
  await handle.evaluate((win, size) => win.setContentSize(...size), [width, height])
  await handle.dispose()
  await page.setViewportSize({ width, height })
  const locale = lang === 'zh' ? 'zh-CN' : 'en'
  await page.locator('html[data-mode="' + look + '"][lang="' + locale + '"]').waitFor({ state: 'attached' })
}

async function capture(page, name, center, checks, options) {
  const { out, look, lang } = options
  await center.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await page.mouse.move(2, 2)
  await page.evaluate(() => document.fonts.ready.then(() => true))
  for (const [element, expected] of checks) {
    await element.filter({ hasText: expected }).waitFor()
    assert.ok((await element.innerText()).replace(/\s+/g, ' ').includes(expected), name + ' 未显示原文「' + expected + '」')
    const visible = await element.evaluate(el => new Promise(resolve => {
      const observer = new IntersectionObserver(([entry]) => {
        observer.disconnect()
        resolve(entry.intersectionRatio > 0.98)
      })
      observer.observe(el)
    }))
    assert.ok(visible, name + ' 截图范围未完整包含「' + expected + '」')
  }
  const file = path.join(out, name + '-' + look + '-' + lang + '.png')
  await page.screenshot({ path: file, fullPage: false, animations: 'disabled' })
  console.log('已截取 ' + path.basename(file))
}

async function shoot(app, fx, options) {
  const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
  const { look, lang } = options
  const t = (zh, en) => lang === 'zh' ? zh : en
  const base = t('复习卡', 'Review cards')
  const original = t('原版', 'Original')
  const sheet = t('导出表格', 'Spreadsheet')
  const handout = t('导出讲义', 'Handout')
  const win = await app.firstWindow({ timeout: 60000 })
  await win.waitForSelector('#root', { timeout: 60000 })
  await app.evaluate(({ nativeTheme }, mode) => { nativeTheme.themeSource = mode }, look)
  // 设置在独立浮窗中。用主窗的命令快捷键跑原插件，保持入口字节和深改声明的摘要一致。
  await win.evaluate(({ look, lang }) => {
    localStorage.setItem('tangu_locale', lang)
    localStorage.setItem('forsion_theme_pref', look)
    localStorage.setItem('forsion_shortcuts', JSON.stringify({
      'amadeus:review-desk:open-review': 'shift+f7',
      'amadeus:review-desk:export': 'shift+f8',
    }))
  }, { look, lang })
  await win.reload()
  assert.ok(await skipOnboarding(win), '主窗未离开首启引导')
  await win.waitForSelector('.dv-groupview', { timeout: 60000 })
  await sizeWindow(app, win, 1280, 860, options)

  stage = '1 设置 › 插件 › 已安装插件 › ' + base
  await win.evaluate(title => window.tangu.openFloatingPanel({
    id: 'settings', title, builtin: 'settings', params: { tab: 'amadeus-plugins', n: Date.now() },
  }), t('设置', 'Settings'))
  // 新窗口事件可能早于首次导航，等到 URL 能识别设置浮窗再取句柄。
  let fl
  const end = Date.now() + 30000
  while (!fl && Date.now() < end) {
    fl = app.windows().find(page => {
      const query = new URL(page.url(), 'file:///').searchParams
      return query.get('window') === 'floating' && query.get('id') === 'settings'
    })
    if (!fl) await win.waitForTimeout(150)
  }
  assert.ok(fl, '未找到设置浮窗')
  await sizeWindow(app, fl, 1080, 960, options)
  await fl.locator('.settings-nav-subitem', { hasText: t('已安装插件', 'Installed plugins') }).click()
  const card = fl.locator('.plugin-card[data-plugin-id="review-desk"]')
  const detail = fl.locator('[data-plugin-addons="review-desk"]')
  const row = id => detail.locator('[data-setting-anchor="plugin-addon:' + id + '"]')
  const touched = id => row(id).locator('[data-addon-touched]')
  const toggle = row(DEEP).locator('[data-plugin-switch]')
  const owner = detail.locator('.choose-row[data-setting-anchor="command:export"]')
  const choice = name => owner.getByRole('radio', { name, exact: true })
  const openDetail = async version => {
    await card.getByText('v' + version, { exact: true }).waitFor({ timeout: 90000 })
    await card.locator('b').filter({ hasText: base }).click()
    await detail.waitFor()
  }
  await openDetail('1.3.1')
  const desk = win.locator('[data-plugin-view-host][data-guide-owner="review-desk"]')
  const days = desk.locator('output')
  stage = '1 主窗打开复习台，核对原版 14 天'
  await win.keyboard.press('Shift+F7')
  await days.waitFor()
  assert.equal((await days.innerText()).trim(), t('14 天', '14 days'))

  stage = '1 拓展位置和导出接管顺序'
  await choice(sheet).waitFor()
  await choice(handout).waitFor()
  // 磁盘枚举顺序不固定。用设置里的排序键把表格移至最前。
  const grips = detail.locator('[data-addon-grip]')
  const index = await grips.evaluateAll(items => items.findIndex(el => el.dataset.addonGrip === 'sheet-export'))
  assert.ok(index >= 0, '找不到导出表格排序按钮')
  for (let i = 0; i < index; i++) await row(SHEET).locator('[data-addon-grip]').press('Alt+ArrowUp')
  const radios = owner.getByRole('radio')
  assert.deepEqual(await radios.allTextContents(), [original, sheet, handout])
  assert.equal(await choice(original).getAttribute('aria-checked'), 'true')
  await capture(fl, '1-addons', detail, [
    [detail.locator('xpath=preceding-sibling::*[1]'), t('拓展', 'Add-ons')],
    [owner, t('「导出」交给谁', 'Who handles “Export”')],
    [choice(original), original], [choice(sheet), sheet], [choice(handout), handout],
    [touched(SHEET), t('稳定位置 toolbar', 'stable point toolbar')],
    [touched(SHEET), t('包括 Agent 调用', 'Includes agent calls')],
    [touched(HANDOUT), t('在「复习台」里加了东西（跟着界面走）', 'Adds to the “Review desk” view (follows its UI)')],
    [touched(HANDOUT), t('仅手动执行', 'Manual use only')],
  ], options)

  stage = '2 选中讲义并在主窗导出，等待停止提示'
  await choice(handout).click()
  await owner.locator('[role=radio][aria-checked=true]').filter({ hasText: handout }).waitFor()
  await win.keyboard.press('Shift+F8')
  const stopped = owner.locator('.stop-note')
  await stopped.waitFor()
  await capture(fl, '2-export-stopped', detail, [
    [owner.locator('[role=radio][aria-checked=true]'), handout],
    [stopped, t('导出讲义出错，本次导出已停止。可能已写入部分内容，原版没有补跑。',
      'Handout failed and “Export” stopped. Some data may have been written. Forsion didn’t run the original command as a fallback.')],
    [row(HANDOUT).locator('[data-addon-state=stopped]'), t('本次已停止', 'Stopped this time')],
  ], options)
  await choice(original).click()
  await stopped.waitFor({ state: 'detached' })

  stage = '3 首次启用深改，核对改动、试算和将关闭的页面'
  assert.equal(await toggle.getAttribute('aria-checked'), 'false', '深改必须尚未启用')
  await toggle.click()
  const dialog = fl.locator('[data-addon-deep="shorter-intervals"] [role=dialog]')
  const confirm = dialog.locator('[data-primary]:enabled')
  await confirm.waitFor()
  const samples = await dialog.locator('.trial tbody tr').evaluateAll(rows =>
    rows.map(tr => Array.from(tr.cells, cell => cell.innerText.trim())))
  assert.deepEqual(samples, [['14', '14', '11'], ['35', '35', '28']])
  await capture(fl, '3-deep-confirm', dialog, [
    [dialog.locator('.dialog-title'), t('启用「缩短复习间隔」？', 'Enable Shorter intervals?')],
    [dialog.locator('.impact strong'), base + ' 1.3.1 · main.js → interval(days)'],
    [dialog.locator('.trial'), t('深改后', 'With add-on')],
    [dialog.locator('.warn'), t('将关闭 1 个受影响的页面「复习台」，并重新启动复习卡。',
      'The following pages (1) will close when Review cards restarts. “Review desk”')],
    [confirm, t('启用深改', 'Enable change')],
  ], options)

  stage = '4 确认深改，等待原页面关闭并重开复习台'
  await confirm.click()
  await dialog.waitFor({ state: 'detached', timeout: 90000 })
  await desk.waitFor({ state: 'detached' })
  await win.keyboard.press('Shift+F7')
  await days.waitFor()
  assert.equal((await days.innerText()).trim(), t('11 天', '11 days'))
  await capture(win, '4-review-desk', days, [
    [days, t('11 天', '11 days')],
    [desk.locator('header'), t('表格', 'Spreadsheet')],
  ], options)

  stage = '5 临时复习卡升级到 1.3.2，重新加载并核对暂停原因'
  upgrade(fx)
  await fl.locator('[data-plugin-back]').click()
  const dev = fl.locator('details.plugin-management-group').filter({
    has: fl.getByText(t('开发工具', 'Developer tools'), { exact: true }),
  })
  await dev.locator('summary').click()
  await dev.getByRole('button', { name: t('重新加载', 'Reload'), exact: true }).click()
  await openDetail('1.3.2')
  assert.equal(await toggle.getAttribute('aria-checked'), 'true', '换版后应保留启用意愿')
  await capture(fl, '5-deep-paused', detail, [
    [row(DEEP).locator('[data-addon-state=confirm]'), t('已暂停 · 等你确认', 'Paused · Awaiting confirmation')],
    [touched(DEEP), t('复习卡 1.3.2 正在用原版计算 interval。', 'Review cards 1.3.2 is using its original calculation for interval.')],
  ], options)
}

let stage = '参数和临时夹具'
async function main() {
  const { values } = parseArgs({ options: {
    out: { type: 'string' }, look: { type: 'string', default: 'light' },
    lang: { type: 'string', default: 'zh' }, dry: { type: 'boolean' },
  } })
  assert.ok(['light', 'dark'].includes(values.look), '--look=light|dark')
  assert.ok(['zh', 'en'].includes(values.lang), '--lang=zh|en')
  if (!values.dry) {
    assert.ok(values.out, '请指定 --out=<目录>')
    assert.ok(fs.existsSync(path.join(ROOT, 'out/main/main.js')), '请在 desktop 先运行 npm run build')
    values.out = path.resolve(values.out)
    fs.mkdirSync(values.out, { recursive: true })
  }
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'addon-p4-shots-')))
  let app, stub
  try {
    if (!values.dry) stub = await require('./lib/stub-engine.cjs').startStubEngine({ sessions: [], messages: [] })
    const fx = prepare(tmp, stub?.url ?? 'http://127.0.0.1:1')
    checkFixture(fx)
    if (values.dry) {
      upgrade(fx)
      assert.equal(read(manifest(fx, BASE)).version, '1.3.2')
      assert.equal(read(path.join(__dirname, 'fixtures', BASE, 'manifest.json')).version, '1.3.1')
      console.log('离线自检通过，4 个夹具、2 份启动配置、讲义导出故障和临时换版')
      return
    }
    stage = '启动隔离的 Electron 主窗'
    app = await require('./lib/launch-electron.cjs').launch({
      cwd: ROOT,
      args: ['--user-data-dir=' + fx.userdata, '--lang=' + (values.lang === 'zh' ? 'zh-CN' : 'en-US'), '--use-mock-keychain', ROOT],
      env: launchEnv(fx),
    })
    await shoot(app, fx, values)
    console.log('第 6 张未截，商店安装确认卡需要真实的商店条目和订阅，本机夹具没有这份记录。')
  } finally {
    try { await app?.close() } finally {
      stub?.close()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
  if (!values.dry) console.log('输出目录 ' + values.out)
}

main().catch(error => {
  console.error('截图台架失败，卡在' + stage + '\n' + error.message)
  process.exitCode = 1
})
