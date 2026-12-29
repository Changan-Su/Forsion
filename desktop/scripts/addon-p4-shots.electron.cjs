/**
 * 真窗口截图，检查复习卡的拓展位置、命令接管与收回、深改换版后重新确认和恢复原版。
 * 在 desktop 先运行 npm run build，再按明暗和语言分别运行
 *   node scripts/addon-p4-shots.electron.cjs --out=<目录> --look=light|dark --lang=zh|en --flags=off|points|replace|deep|all|off-after-all
 *   node scripts/addon-p4-shots.electron.cjs --dry [--flags=all]（缺省 all）
 * off-after-all 在同一资料目录中启用深改、选中表格导出，再关开关重启。截图分存到 all 和 off 子目录。
 *
 * 插件、TANGU_HOME、工作区和 user-data-dir 都在临时目录。引擎用本地桩，深改由桌面宿主实际试算。
 * --case=narrow 在 720 × 520 的设置浮窗中检查长插件名和每个命令选项。
 * --case=crlf|locked|mini 换成单独的深改检查(只开深改,不按截图顺序走):
 *   crlf   启用后把复习卡入口换成 CRLF 换行再重载，应停住并跑原版，换回来后深改恢复
 *   locked 换版时入口文件被另一个进程独占(只在 Windows 上跑)，应停住、不动任何文件，放开后要求重新确认
 *   mini   主窗、设置浮窗、Mini 窗同时开着时启用和关闭，两处复习台天数一致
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

const modes = ['off', 'points', 'replace', 'deep', 'all', 'off-after-all']
function switches(flags) {
  return {
    pluginAddonsEnabled: true,
    pluginAddonPointsEnabled: flags === 'all' || flags === 'points',
    pluginAddonPointSuggestionsEnabled: flags === 'all',
    pluginAddonReplaceEnabled: flags === 'all' || flags === 'replace',
    pluginAddonDeepEnabled: flags === 'all' || flags === 'deep',
  }
}

// 每次都尝试登记两种接口，避免一个开关关闭时，另一个接口也没有机会登记。
function prepareExporters(plugins) {
  for (const id of [SHEET, HANDOUT]) {
    const entry = path.join(plugins, id, 'main.js')
    const source = fs.readFileSync(entry, 'utf8')
    const [replace, ...lines] = source.split('\n')
    const rest = lines.join('\n')
    assert.match(replace, /^ctx\.base\.commands\.replace\('export', /)
    const optional = code => `try {\n${code}\n} catch (error) { if (error.code !== 'addon-not-implemented') throw error }`
    if (id === HANDOUT) {
      const failing = replace.replace("() => 'handout'", "() => { throw new Error('Handout export failed') }")
      assert.notEqual(failing, replace, '无法构造讲义导出故障')
      fs.writeFileSync(entry, optional(failing) + '\n' + rest)
    } else {
      assert.match(rest, /^ctx\.base\.point\('toolbar'\)/)
      // 接管者直接返回时不会触发 after。分别记录表格接管和原版回执，保留原插件的入口摘要。
      const tracked = replace.replace("() => 'sheet'", "() => { (globalThis.__exportTrace ??= []).push('sheet'); return 'sheet' }")
      assert.notEqual(tracked, replace, '无法记录表格导出')
      fs.writeFileSync(entry, [optional(tracked), optional(rest),
        'globalThis.__reviewBaseVersion = ctx.base.version',
        "ctx.base.commands.after('export', (_, result) => { (globalThis.__exportTrace ??= []).push(result) })",
      ].join('\n'))
    }
  }
}

function prepare(tmp, backendUrl, flags) {
  const home = path.join(tmp, 'forsion', 'tangu')
  const plugins = path.join(tmp, 'forsion', 'plugins')
  const ws = path.join(tmp, 'workspace')
  const vault = path.join(ws, 'Notes')
  const userdata = path.join(tmp, 'userdata')
  for (const dir of [home, plugins, vault, userdata, userdata + '-dev']) fs.mkdirSync(dir, { recursive: true })
  for (const id of IDS) fs.cpSync(path.join(__dirname, 'fixtures', id), path.join(plugins, id), { recursive: true })

  prepareExporters(plugins)
  const config = {
    mode: 'external', backendUrl, token: randomUUID(), cloudUrl: CLOUD, defaultWorkspaceDir: ws,
    browserEnabled: false, unitHostEnabled: false, ...switches(flags),
  }
  for (const dir of [userdata, userdata + '-dev']) {
    write(path.join(dir, 'tangu-desktop-config.json'), config)
    write(path.join(dir, 'amadeus-config.dev.json'), { localVault: vault, lastVault: vault })
  }
  return { home, plugins, ws, vault, userdata, backendUrl }
}

function turnFeaturesOff(fx) {
  // 退出后再读两份现有配置。桌面端可能已迁移其他字段，不用首次启动的模板覆盖它们。
  const configs = [fx.userdata, fx.userdata + '-dev'].map(dir => {
    const file = path.join(dir, 'tangu-desktop-config.json')
    const config = read(file)
    for (const key of Object.keys(switches('all'))) assert.equal(config[key], true, '关停前未开启 ' + key)
    return { file, config }
  })
  for (const { file, config } of configs) write(file, { ...config, ...switches('off') })
}

async function savedChoices(win) {
  const saved = await win.evaluate(({ base, deep }) => ({
    owner: JSON.parse(localStorage.getItem('forsion.pluginAddons.commandOwner.v1.' + JSON.stringify([base, 'export']))),
    approval: JSON.parse(localStorage.getItem('forsion.pluginAddons.deepOk.v1.' + deep)),
  }), { base: BASE, deep: DEEP })
  assert.deepEqual(saved.owner, { addonId: SHEET }, '缺少表格接管选择')
  assert.ok(saved.approval?.pairs.some(p => p.baseId === BASE && p.baseVersion === '1.3.1' && p.addonId === DEEP),
    '缺少复习卡 1.3.1 的深改确认')
  return saved
}

function upgrade(fx) {
  const file = manifest(fx, BASE)
  const current = read(file)
  assert.equal(current.id, BASE)
  assert.equal(current.version, '1.3.1')
  write(file, { ...current, version: '1.3.2' })
}

function retarget(fx) {
  const file = manifest(fx, DEEP)
  const addon = read(file)
  const base = read(manifest(fx, BASE))
  assert.equal(base.version, '1.3.2')
  assert.equal(addon.deep.target.id, base.id)
  assert.equal(addon.deep.target.version, '1.3.1')
  addon.deep.target.version = base.version
  write(file, addon)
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

function checkFixture(fx, flags) {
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
    assert.equal(config.pluginAddonsEnabled, true)
    assert.deepEqual([config.pluginAddonPointsEnabled, config.pluginAddonPointSuggestionsEnabled,
      config.pluginAddonReplaceEnabled, config.pluginAddonDeepEnabled], {
      off: [false, false, false, false], points: [true, false, false, false],
      replace: [false, false, true, false], deep: [false, false, false, true], all: [true, true, true, true],
    }[flags], path.basename(dir) + ' 开关组合不符')
    assert.equal(config.mode, 'external')
    assert.equal(config.backendUrl, fx.backendUrl)
    assert.equal(config.cloudUrl, CLOUD)
    assert.equal(config.defaultWorkspaceDir, fx.ws)
    assert.deepEqual(read(path.join(dir, 'amadeus-config.dev.json')), { localVault: fx.vault, lastVault: fx.vault })
  }
}

// 只检查临时入口能否独立登记，以及回执探针是否读到了原版的返回值。实际派发在主窗验证。
function checkExporters(fx, flags) {
  const { runInNewContext } = require('node:vm')
  const handlers = []
  let point, after, original
  const unavailable = () => { throw Object.assign(new Error('Disabled'), { code: 'addon-not-implemented' }) }
  const scope = {
    document: { createElement: () => ({}) },
    ctx: {
      registerView() {},
      registerCommand(command) { if (command.id === 'export') original = command.run },
      base: {
        version: read(manifest(fx, BASE)).version,
        commands: {
          replace: flags.pluginAddonReplaceEnabled ? (id, run) => handlers.push([id, run]) : unavailable,
          after(id, run) { if (id === 'export') after = run },
        },
        point: flags.pluginAddonPointsEnabled ? name => ({ add() { point = name } }) : unavailable,
        view: () => ({ insert() {} }),
      },
    },
  }
  for (const id of [BASE, SHEET, HANDOUT]) {
    const code = fs.readFileSync(path.join(fx.plugins, id, 'main.js'), 'utf8')
    runInNewContext(code, scope, { filename: id + '/main.js', timeout: 1000 })
  }
  assert.equal(scope.__reviewBaseVersion, '1.3.1')
  assert.equal(point, flags.pluginAddonPointsEnabled ? 'toolbar' : undefined)
  assert.deepEqual(handlers.map(([id]) => id), flags.pluginAddonReplaceEnabled ? ['export', 'export'] : [])
  if (handlers.length) {
    assert.equal(handlers[0][1](), 'sheet')
    assert.throws(handlers[1][1], /Handout export failed/)
  }
  after(undefined, original())
  assert.deepEqual(Array.from(scope.__exportTrace), handlers.length ? ['sheet', 'original'] : ['original'])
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

async function checkNarrow(fl, fx, options, openDetail, owner, original) {
  const label = id => read(manifest(fx, id))[options.lang === 'en' ? 'nameEn' : 'name']
  const sheet = label(SHEET)
  const checkName = async (container, shot) => {
    const name = container.locator('b.plugin-display-name').first()
    await capture(fl, shot, name, [[name, sheet]], options)
    assert.ok(await name.evaluate(el => {
      const r = el.getBoundingClientRect()
      const column = el.parentElement.getBoundingClientRect()
      return r.left >= column.left - 1 && r.right <= column.right + 1 && el.scrollWidth <= el.clientWidth + 1
    }), shot + ' 插件名超出了文字栏')
  }
  const item = fl.locator('.plugin-card[data-plugin-id="' + SHEET + '"]')
  await checkName(item, 'narrow-list')
  await item.locator('b.plugin-display-name').click()
  await checkName(fl.locator('[data-plugin-detail="' + SHEET + '"]'), 'narrow-detail')
  await fl.locator('[data-plugin-back]').click()
  await openDetail('1.3.1')
  const choices = [original, sheet, label(HANDOUT)].map(name => [owner.getByRole('radio', { name, exact: true }), name])
  await capture(fl, 'narrow-choices', owner, choices, options)
  assert.ok(await owner.evaluate(el => el.scrollWidth <= el.clientWidth + 1), '命令选项超出卡片')
  for (const [radio, name] of choices) {
    assert.equal(await radio.getAttribute('title'), name)
    assert.ok(await radio.evaluate(el => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    }), name + ' 被遮住')
  }
  // 全部从实际控件切换，最后交还原版。Playwright 点击会自动滚动，所以先查三项能否同时点到。
  for (const [radio, name] of [...choices.slice(1), choices[0]]) {
    await radio.click()
    await owner.locator('[role=radio][aria-checked=true]').filter({ hasText: name }).waitFor()
    assert.ok(await owner.evaluate(el => el.scrollWidth <= el.clientWidth + 1), '选中的名称超出卡片')
  }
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
  if (!options.saved) await win.evaluate(({ look, lang }) => {
    localStorage.setItem('tangu_locale', lang)
    localStorage.setItem('forsion_theme_pref', look)
    localStorage.setItem('forsion_shortcuts', JSON.stringify({
      'amadeus:review-desk:open-review': 'shift+f7',
      'amadeus:review-desk:export': 'shift+f8',
    }))
  }, { look, lang })
  const waitForBase = version => win.waitForFunction(v => globalThis.__reviewBaseVersion === v, version, { timeout: 90000 })
  const loadMain = async version => {
    if (!options.saved) await win.reload()
    assert.ok(await skipOnboarding(win), '主窗未离开首启引导')
    await win.waitForSelector('.dv-groupview', { timeout: 60000 })
    await sizeWindow(app, win, 1280, 860, options)
    await waitForBase(version)
  }
  await loadMain('1.3.1')
  if (options.saved) assert.deepEqual(await savedChoices(win), options.saved, '重启后未保留同一份选择和确认')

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
  const narrow = options.case === 'narrow'
  await sizeWindow(app, fl, narrow ? 720 : 1080, narrow ? 520 : 960, options)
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
  if (narrow) return checkNarrow(fl, fx, options, openDetail, owner, original)
  await openDetail('1.3.1')
  const desk = win.locator('[data-plugin-view-host][data-guide-owner="review-desk"]')
  const days = desk.locator('output')
  const flags = switches(options.flags)
  const points = flags.pluginAddonPointsEnabled
  const replace = flags.pluginAddonReplaceEnabled
  const deep = flags.pluginAddonDeepEnabled
  const header = desk.locator('header')
  const label = t('表格', 'Spreadsheet')
  const point = t('稳定位置', 'stable point')
  const review = row(DEEP).locator('[data-addon-review]')
  const originalDays = t('14 天', '14 days')
  const shorterDays = t('11 天', '11 days')
  const checkDesk = async expected => {
    await days.filter({ hasText: expected }).waitFor()
    assert.equal((await days.innerText()).trim(), expected)
    if (points) await header.filter({ hasText: label }).waitFor()
    assert.equal((await header.innerText()).includes(label), points, '表格挂件与稳定位置开关不符')
  }
  stage = '1 核对两窗启动开关、复习台和详情页'
  for (const page of [win, fl]) {
    const actual = await page.evaluate(keys => Object.fromEntries(keys.map(k => [k, window.tangu[k]()])), Object.keys(flags))
    assert.deepEqual(actual, flags)
  }
  await win.keyboard.press('Shift+F7')
  await checkDesk(originalDays)
  const followsUi = t('在「复习台」里加了东西（跟着界面走）', 'Adds to the “Review desk” view (follows its UI)')
  const checks = [
    [detail.locator('xpath=preceding-sibling::*[1]'), t('拓展', 'Add-ons')],
    [touched(HANDOUT), followsUi],
  ]
  await touched(HANDOUT).filter({ hasText: followsUi }).waitFor()
  await touched(SHEET).waitFor()
  if (points) checks.push([touched(SHEET), point + ' toolbar'])
  else assert.equal(await detail.locator('[data-addon-touched]').filter({ hasText: point }).count(), 0)
  if (deep) checks.push([review, t('查看深改', 'Review change')])
  else assert.equal(await detail.locator('[data-addon-review], [data-addon-deep-enable]').count(), 0)
  if (replace) {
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
    checks.push(
      [owner, t('「导出」交给谁', 'Who handles “Export”')],
      [choice(original), original], [choice(sheet), sheet], [choice(handout), handout],
      [touched(SHEET), t('包括 Agent 调用', 'Includes agent calls')],
      [touched(HANDOUT), t('仅手动执行', 'Manual use only')],
    )
  } else assert.equal(await detail.locator('.choose-row').count(), 0)
  await capture(fl, '1-addons', detail, checks, options)

  const trace = () => win.evaluate(() => globalThis.__exportTrace ?? [])
  const checkExport = async expected => {
    await win.keyboard.press('Shift+F8')
    await win.waitForFunction(() => globalThis.__exportTrace?.length)
    assert.deepEqual(await trace(), [expected], '导出应只由 ' + expected + ' 执行一次')
  }
  if (replace && !options.beforeRestart) {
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
    assert.deepEqual(await trace(), [], '失败时不应补跑原动作')
    stage = '2 收回接管并再次导出'
    await choice(original).click()
    await stopped.waitFor({ state: 'detached' })
    assert.equal(await choice(original).getAttribute('aria-checked'), 'true')
    assert.equal(await row(HANDOUT).locator('[data-addon-state=stopped]').count(), 0)
    await checkExport('original')
    await capture(fl, '2-export-original', detail, [
      [owner.locator('[role=radio][aria-checked=true]'), original],
    ], options)
  } else if (!replace) {
    stage = '2 接管关闭，主窗执行原版导出'
    await checkExport('original')
  }
  if (!deep) {
    await checkDesk(originalDays)
    await capture(win, '1-review-original', days, [[days, originalDays]], options)
    return
  }

  const dialog = fl.locator('[data-addon-deep="shorter-intervals"] dialog')
  const confirm = dialog.locator('[data-primary]:enabled')
  const reopen = async expected => {
    await desk.waitFor({ state: 'detached' })
    await win.keyboard.press('Shift+F7')
    await checkDesk(expected)
  }
  const change = async (enable, version, shot) => {
    await confirm.waitFor()
    const action = enable ? t('启用深改', 'Enable change') : t('关闭深改', 'Turn off change')
    assert.equal((await confirm.innerText()).trim(), action)
    if (enable) {
      const samples = await dialog.locator('.trial tbody tr').evaluateAll(rows =>
        rows.map(tr => Array.from(tr.cells, cell => cell.innerText.trim())))
      assert.deepEqual(samples, [['14', '14', '11'], ['35', '35', '28']])
      await capture(fl, shot, dialog, [
        [dialog.locator('.dialog-title'), t('启用「缩短复习间隔」？', 'Enable Shorter intervals?')],
        [dialog.locator('.impact strong'), base + ' ' + version + ' · main.js → interval(days)'],
        [dialog.locator('.trial'), t('深改后', 'With add-on')],
        [dialog.locator('.warn'), t('将关闭 1 个受影响的页面「复习台」，并重新启动复习卡。',
          'The following pages (1) will close when Review cards restarts. “Review desk”')],
        [confirm, action],
      ], options)
    }
    await confirm.click()
    await dialog.waitFor({ state: 'detached', timeout: 90000 })
    await row(DEEP).locator('[data-plugin-switch][aria-checked="' + enable + '"]').waitFor()
    await reopen(enable ? shorterDays : originalDays)
  }
  const reload = async (version = '1.3.2') => {
    await fl.locator('[data-plugin-back]').click()
    const dev = fl.locator('details.plugin-management-group').filter({
      has: fl.getByText(t('开发工具', 'Developer tools'), { exact: true }),
    })
    await dev.locator('summary').click()
    await dev.getByRole('button', { name: t('重新加载', 'Reload'), exact: true }).click()
    await openDetail(version)
  }
  if (options.case) return runCase({ app, win, fl, fx, desk, row, toggle, change, reload, loadMain, checkDesk, originalDays, shorterDays, options })

  stage = '3 首次启用深改，核对试算、页面和重开后的间隔'
  assert.equal(await toggle.getAttribute('aria-checked'), 'false', '深改必须尚未启用')
  await toggle.click()
  await change(true, '1.3.1', '3-deep-confirm')
  await capture(win, '4-review-desk', days, [[days, shorterDays], ...(points ? [[header, label]] : [])], options)

  if (options.beforeRestart) {
    stage = '4 保留深改确认，选择表格接管并核对实际导出'
    await choice(sheet).click()
    const selected = owner.locator('[role=radio][aria-checked=true]').filter({ hasText: sheet })
    await selected.waitFor()
    await checkExport('sheet')
    await capture(fl, '4-export-sheet', detail, [[selected, sheet]], options)
    return savedChoices(win)
  }

  stage = '5 临时复习卡升级到 1.3.2，核对暂停原因和原版计算'
  upgrade(fx)
  await reload()
  const again = row(DEEP).locator('[data-addon-deep-enable]')
  const paused = row(DEEP).locator('[data-addon-state=confirm]')
  await paused.waitFor()
  assert.equal(await toggle.getAttribute('aria-checked'), 'true', '换版后应保留启用意愿')
  assert.ok(await again.isDisabled(), '目标版本不符时不能启用')
  await capture(fl, '5-deep-paused', detail, [
    [paused, t('已暂停 · 等你确认', 'Paused · Awaiting confirmation')],
    [touched(DEEP), t('复习卡 1.3.2 正在用原版计算 interval。', 'Review cards 1.3.2 is using its original calculation for interval.')],
  ], options)
  // 设置里的「重新加载」只重载本窗口（真实的装 / 更新走全窗广播），主窗此时还是 1.3.1，这里不断言主窗版本；
  // 主窗换成 1.3.2 后的原版计算在第 6 步 loadMain('1.3.2') 之后核对。
  await reopen(originalDays)
  await capture(win, '5-review-paused', days, [[days, originalDays]], options)

  stage = '6 修改临时深改目标，重新试算并确认'
  retarget(fx)
  // 设置窗先拿到试算结果时，主窗可能还在异步重载。让主窗先用新清单启动并完成试算。
  await loadMain('1.3.2')
  await win.keyboard.press('Shift+F7')
  await checkDesk(originalDays)
  await reload()
  await row(DEEP).locator('[data-addon-deep-enable]:enabled').waitFor({ timeout: 90000 })
  await paused.waitFor()
  assert.equal((await again.innerText()).trim(), t('仍然启用', 'Enable again'))
  await checkDesk(originalDays)
  await again.click()
  await change(true, '1.3.2', '6-deep-recheck')
  await paused.waitFor({ state: 'detached' })
  await capture(win, '7-review-resumed', days, [[days, shorterDays]], options)

  stage = '8 关闭深改并恢复原版计算'
  await toggle.click()
  await change(false)
  await capture(win, '8-review-original', days, [[days, originalDays]], options)
}

/** --case:深改在换行、文件占用和多窗口下的表现。 */
async function runCase({ app, win, fl, fx, desk, row, toggle, change, reload, loadMain, checkDesk, originalDays, shorterDays, options }) {
  const entry = path.join(fx.plugins, BASE, 'main.js')
  const original = fs.readFileSync(entry)
  const paused = row(DEEP).locator('[data-addon-state=confirm]')
  const report = async label => console.log(label + '  ' + (await row(DEEP).innerText()).replace(/\s+/g, ' '))
  const showDesk = async expected => {
    await win.keyboard.press('Shift+F7')
    await checkDesk(expected)
  }
  if (options.case === 'mini') {
    stage = 'mini 打开 Mini 窗里的复习台'
    const type = 'plugin:review-desk:review'
    await win.evaluate(view => window.tangu.openMini({ view: { type: view } }), type)
    const inMini = async expected => {
      const end = Date.now() + 60000
      let text
      while (Date.now() < end) {
        const mini = app.windows().find(p => new URL(p.url(), 'file:///').searchParams.get('window') === 'mini')
        text = await mini?.locator('[data-guide-owner="review-desk"] output').first().innerText({ timeout: 1000 }).catch(() => null)
        if (text?.trim() === expected) return
        await win.waitForTimeout(300)
      }
      assert.fail('Mini 窗显示「' + text + '」，应为「' + expected + '」')
    }
    await inMini(originalDays)
    for (const [enable, expected] of [[true, shorterDays], [false, originalDays]]) {
      stage = 'mini ' + (enable ? '启用' : '关闭') + '深改，核对两处天数'
      await toggle.click()
      await fl.locator('[data-addon-deep="shorter-intervals"] dialog [data-primary]:enabled').click({ timeout: 90000 })
      await row(DEEP).locator('[data-plugin-switch][aria-checked="' + enable + '"]').waitFor({ timeout: 90000 })
      if (!await desk.isVisible().catch(() => false)) await win.keyboard.press('Shift+F7')
      await checkDesk(expected)
      // 启用 / 关闭会关掉受影响的页面，Mini 窗里也要重开一次
      await win.evaluate(view => window.tangu.openMini({ view: { type: view } }), type)
      await inMini(expected)
      console.log('主窗和 Mini 窗都是 ' + expected)
    }
    return
  }

  stage = options.case + ' 先正常启用深改'
  await toggle.click()
  await change(true, '1.3.1', '3-deep-confirm')
  if (options.case === 'crlf') {
    stage = 'crlf 入口换成 CRLF 后重载'
    fs.writeFileSync(entry, original.toString('utf8').replace(/\r?\n/g, '\r\n'))
    const crlf = fs.readFileSync(entry)
    assert.ok(!crlf.equals(original))
    await loadMain('1.3.1')
    await showDesk(originalDays)
    await reload('1.3.1')
    await row(DEEP).locator('[data-addon-deep-enable]:disabled').waitFor({ timeout: 30000 }) // 摘要对不上时不能启用
    await report('CRLF')
    await showDesk(originalDays)
    assert.ok(fs.readFileSync(entry).equals(crlf), '不应改写入口文件')
    stage = 'crlf 换回原字节'
    fs.writeFileSync(entry, original)
    await loadMain('1.3.1')
    await reload('1.3.1')
    await report('换回 LF')
    await showDesk(shorterDays)
    return
  }

  stage = 'locked 换版时入口文件被独占'
  assert.equal(process.platform, 'win32', '--case=locked 只在 Windows 上跑')
  const files = () => fs.readdirSync(fx.plugins, { recursive: true }).map(String).sort().filter(f => IDS.some(id => f === id || f.startsWith(id + path.sep)))
  const before = files()
  const holder = require('node:child_process').spawn('powershell', ['-NoProfile', '-Command',
    "$f=[IO.File]::Open($env:LOCK_FILE,'Open','ReadWrite','None');'LOCKED';[void][Console]::In.ReadLine();$f.Close()"],
  { env: { ...process.env, LOCK_FILE: entry }, windowsHide: true })
  try {
    await new Promise((resolve, reject) => { holder.stdout.once('data', resolve); holder.once('exit', () => reject(new Error('没占住文件'))) })
    assert.throws(() => fs.readFileSync(entry), /EBUSY|EPERM/)
    upgrade(fx)
    await win.reload()
    await win.waitForSelector('.dv-groupview', { timeout: 60000 })
    await fl.locator('[data-plugin-back]').click()
    const dev = fl.locator('details.plugin-management-group').filter({ has: fl.locator('summary', { hasText: /开发工具|Developer tools/ }) })
    if (!await dev.evaluate(el => el.open)) await dev.locator('summary').click()
    await dev.getByRole('button', { name: /^(重新加载|Reload)$/ }).click()
    await win.waitForTimeout(5000)
    await win.keyboard.press('Shift+F7')
    await win.waitForTimeout(2000)
    const shown = await desk.locator('output').allInnerTexts()
    const card = fl.locator('.plugin-card[data-plugin-id="review-desk"]')
    console.log('占用时 复习台=' + JSON.stringify(shown) + ' 卡片=' + (await card.allInnerTexts()).join(' | ').replace(/\s+/g, ' '))
    await fl.screenshot({ path: path.join(options.out, 'locked-settings.png') })
    await win.screenshot({ path: path.join(options.out, 'locked-main.png') })
    assert.ok(!shown.some(x => x.trim() === shorterDays), '占用期间仍在用深改后的计算')
  } finally {
    holder.stdin.end('\n')
    await new Promise(resolve => holder.exitCode === null ? holder.once('exit', resolve) : resolve())
  }
  stage = 'locked 放开后重载，要求重新确认'
  assert.ok(fs.readFileSync(entry).equals(original), '入口文件被改动')
  assert.deepEqual(files(), before, '插件目录多了或少了文件')
  await loadMain('1.3.2')
  await showDesk(originalDays)
  const back = fl.locator('[data-plugin-back]')
  if (await back.count()) await reload()
  else {
    await fl.getByRole('button', { name: /^(重新加载|Reload)$/ }).click()
    await fl.locator('.plugin-card[data-plugin-id="review-desk"] b').first().click()
  }
  await paused.waitFor({ timeout: 90000 })
  await row(DEEP).locator('[data-addon-deep-enable]:disabled').waitFor({ timeout: 30000 }) // 目标版本不符时不能启用
  await report('放开后')
}

let stage = '参数和临时夹具'
async function main() {
  const { values } = parseArgs({ options: {
    flags: { type: 'string', default: 'all' }, out: { type: 'string' }, look: { type: 'string', default: 'light' },
    lang: { type: 'string', default: 'zh' }, dry: { type: 'boolean' },
    case: { type: 'string' },
  } })
  if (values.case) {
    assert.ok(['crlf', 'locked', 'mini', 'narrow'].includes(values.case), '--case=crlf|locked|mini|narrow')
    values.flags = values.case === 'narrow' ? 'all' : 'deep'
  }
  assert.ok(modes.includes(values.flags), '--flags=' + modes.join('|'))
  assert.ok(['light', 'dark'].includes(values.look), '--look=light|dark')
  assert.ok(['zh', 'en'].includes(values.lang), '--lang=zh|en')
  if (!values.dry) {
    assert.ok(values.out, '请指定 --out=<目录>')
    assert.ok(fs.existsSync(path.join(ROOT, 'out/main/main.js')), '请在 desktop 先运行 npm run build')
    values.out = path.resolve(values.out)
  }
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'addon-p4-shots-')))
  let app, stub
  try {
    if (!values.dry) stub = await require('./lib/stub-engine.cjs').startStubEngine({ sessions: [], messages: [] })
    const restart = values.flags === 'off-after-all'
    const initial = restart ? 'all' : values.flags
    const fx = prepare(tmp, stub?.url ?? 'http://127.0.0.1:1', initial)
    if (values.case === 'narrow') {
      const sheet = manifest(fx, SHEET)
      const handout = manifest(fx, HANDOUT)
      write(sheet, { ...read(sheet), name: '将本学期所有班级的复习计划和学习记录汇总到一份电子表格', nameEn: 'SpreadsheetWithALongIdentifierAndMultipleActionsAtNarrowWidth' })
      write(handout, { ...read(handout), name: 'HandoutExportForClassesAndReviewSessionsWithoutSpacesOrHyphens', nameEn: 'Handout export for classes and term review sessions in December' })
    }
    checkFixture(fx, initial)
    if (values.dry) {
      checkExporters(fx, switches(initial))
      if (restart) {
        turnFeaturesOff(fx)
        checkFixture(fx, 'off')
        checkExporters(fx, switches('off'))
        console.log('PASS --dry --flags=off-after-all  同一临时目录，2 份配置从全开切到全关，复习卡保持 1.3.1')
        return
      }
      upgrade(fx)
      assert.equal(read(manifest(fx, BASE)).version, '1.3.2')
      assert.equal(read(manifest(fx, DEEP)).deep.target.version, '1.3.1')
      retarget(fx)
      checkFixture(fx, initial)
      assert.equal(read(path.join(__dirname, 'fixtures', DEEP, 'manifest.json')).deep.target.version, '1.3.1')
      assert.equal(read(path.join(__dirname, 'fixtures', BASE, 'manifest.json')).version, '1.3.1')
      console.log('PASS --dry --flags=' + initial + '  4 个夹具、2 份启动配置、讲义导出故障、换版和重新指定目标')
      return
    }
    const boot = async (flags, saved) => {
      stage = '启动隔离的 Electron 主窗 ' + flags
      const out = restart ? path.join(values.out, flags) : values.out
      fs.mkdirSync(out, { recursive: true })
      app = await require('./lib/launch-electron.cjs').launch({
        cwd: ROOT,
        args: ['--user-data-dir=' + fx.userdata, '--lang=' + (values.lang === 'zh' ? 'zh-CN' : 'en-US'), '--use-mock-keychain', ROOT],
        env: launchEnv(fx),
      })
      return shoot(app, fx, { ...values, flags, out, beforeRestart: restart && flags === 'all', saved })
    }
    const saved = await boot(initial)
    if (restart) {
      assert.ok(saved, '重启前缺少已验证的接管选择和深改确认')
      stage = '退出全开实例，在同一资料目录关闭四个开关'
      await app.close()
      app = undefined
      turnFeaturesOff(fx)
      await boot('off', saved)
    }
    if (values.flags === 'all') console.log('本机夹具不含商店安装确认卡。')
  } finally {
    try { await app?.close() } finally {
      stub?.close()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
  if (!values.dry) console.log('PASS ' + (values.case ? '--case=' + values.case : '--flags=' + values.flags) + '  输出目录 ' + values.out)
}

main().catch(error => {
  console.error('FAIL ' + (process.argv.find(a => a.startsWith('--case=')) ?? process.argv.find(a => a.startsWith('--flags=')) ?? '--flags=all') + ' 卡在' + stage + '\n' + error.message)
  process.exitCode = 1
})
