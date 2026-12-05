/**
 * 插件拓展(manifest `extends`,2026-12-05+,第 1 期第 1 步「地基」)的真 Electron 冒烟 —— `npm run check:addons`。
 * 第 7 步的总检查在这上面接着加。
 *
 * 真 Electron(构建产物 out/)× 真闪卡插件(Forsion-Instrumentality-Project/forsion-plugin-flashcards,拷进临时目录,
 * main.js 开头加一行计数)× 一个普通的探针插件(右键菜单)× 一个最小拓展包(extends 闪卡)× 隔离 TANGU_HOME /
 * user-data-dir(不碰 ~/.forsion-dev 和安装版;不改 HOME,带 --use-mock-keychain,不起沙箱 / 舞台子进程,所以不会弹系统钥匙串框;
 * 窗口照台架惯例静默,不抢前台)。
 *
 * 关着(缺省,O*):应用正常起来;闪卡、探针照常装、照常 setup 一次;拓展包被列成不兼容(blocked api)、代码一行没读没跑;
 *   命令面板跑闪卡的命令打开它的视图(复习台);翻面评分让闪卡经 ctx.app.writeFile 写一次卡组文件;
 *   命令面板跑探针的命令弹插件右键菜单、点一项、菜单收起;设置 › 插件里拓展那张卡挂着「不兼容」;主窗口没有提到插件的报错。
 *   带 --baseline <另一个 desktop 目录>(先在那边 npm run build,比如 main 的检出)时,同一份夹具先在那边跑一遍,
 *   插件列表(id / blocked / 版本 / 有没有代码)、设置页插件卡(id / 是否挡下 / 开关 / 文字)、setup 次数、主窗口报错逐项比对。
 * 开着(启动前把配置写好,N*):拓展排在闪卡之后装上;ctx.base 认得闪卡,`ctx.base.commands.before` 抛 addon-not-implemented,
 *   ctx.account 上没有 request;复习台开着时停用 / 重新启用拓展,闪卡 setup 次数不变、复习台还是原来那个(同一个元素);
 *   停用闪卡 → 拓展跟着停(先问一句、点名拓展),重新启用 → 闪卡先起、拓展跟着起;
 *   设置 › 高级 › 测试性功能里「插件拓展」那一行在、开着,拨掉后开关灭、说明末尾换成「已更改，重启 Forsion 后生效。」、配置落盘;
 *   重启(同一份配置,界面切英文):拓展被挡下(拨掉的生效了),那一行英文在,拨开提示 "Restart Forsion to apply."。
 *
 * 第 5 步(设置页,S*;2026-12-05):关着那半 O9 = 闪卡详情页里没有「拓展」一节、卡上没有「N 个拓展」(--nc=switch-on 时必须红)。
 *   开着那半(在 N8 之后):闪卡卡上「2 个拓展」;详情页「拓展」一节两行、它碰了什么;一行里关掉 / 打开;「只跑原版」停两个、
 *   开关不动、关掉回来;Alt+↑ 和拖动排序、落盘;别的窗口熔断写下的停住记录 → 设置里「已暂停 · 连续出错」、看报错、重新启用;
 *   探针(没有拓展)的空状态;拓展自己的页说它叠在谁上面;亮 / 暗 / 青绿三张截图。真的连错三次(S7)要第 2 步的
 *   ctx.base.commands.after:没有它时记 PEND(没验证),不算过。
 * 用法:npm run build && node scripts/addon-smoke.electron.cjs [--only off|on] [--baseline ../../<main 检出>/desktop] [--root <desktop 目录>] [--nc=switch-on] [--keep]
 *   负对照:--nc=switch-on 让「关着」那半的夹具其实把开关写成开 —— O2 / O3 必须红(证明关着那半认得出拓展在跑)。
 *   产物:<tmp>/forsion-addon-smoke/<nc|main>/result.json 与截图。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const { skipDisableReason } = require('./lib/disable-reason.cjs')

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : null }
const ROOT = path.resolve(arg('root') || path.join(__dirname, '..'))
const BASELINE = arg('baseline') ? path.resolve(arg('baseline')) : null
const ONLY = arg('only')
const NC = (process.argv.find((a) => a.startsWith('--nc=')) || '').slice(5) || null
const KEEP = process.argv.includes('--keep')
const REPO = path.resolve(__dirname, '../..')
const PLUGIN_SRC = process.env.FLASHCARDS_PLUGIN || [
  path.join(REPO, 'Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
  path.join(REPO, '../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
  path.join(REPO, '../../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
].find((p) => fs.existsSync(path.join(p, 'manifest.json')))
const OUT = path.join(os.tmpdir(), 'forsion-addon-smoke', NC || 'main')
fs.mkdirSync(OUT, { recursive: true })

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail: detail == null ? undefined : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail != null ? '  | ' + String(detail).slice(0, 300) : ''}`)
}
/** 要别的步先合进来才验得了的:记成 PEND(不算过,也不算红),回报里写成「没验证」。 */
const pending = (name, why) => {
  results.push({ name, ok: null, pending: true, detail: why })
  console.log(`PEND  ${name}  | ${why}`)
}
const waitFor = async (fn, timeout = 10000, step = 200) => {
  const end = Date.now() + timeout
  for (;;) {
    try { if (await fn()) return true } catch { /* 再等 */ }
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, step))
  }
}

const ADDON = 'addon-smoke'
const ADDON2 = 'addon-smoke-2'
const PROBE = 'smoke-probe'
const VIEW_HOST = '[data-plugin-view-host][data-guide-owner="flashcards"]'
/** 各插件 setup 时记一笔(主窗口那一份 globalThis;设置浮窗是另一个进程,各记各的)。 */
const COUNTER = (id) => `;(() => { const s = globalThis.__addonSmoke || (globalThis.__addonSmoke = { up: {}, down: {}, order: [] }); s.up[${JSON.stringify(id)}] = (s.up[${JSON.stringify(id)}] || 0) + 1; s.order.push('up:' + ${JSON.stringify(id)}) })();\n`

function writeFixture(home) {
  const plugins = path.join(home, 'plugins')
  // 真闪卡:原样拷,main.js 开头加一行计数(只为数 setup 次数,不改它的行为)
  const fc = path.join(plugins, 'flashcards')
  fs.mkdirSync(fc, { recursive: true })
  for (const f of ['manifest.json', 'icon.png', 'README.md', 'CHANGELOG.md']) {
    if (fs.existsSync(path.join(PLUGIN_SRC, f))) fs.copyFileSync(path.join(PLUGIN_SRC, f), path.join(fc, f))
  }
  fs.writeFileSync(path.join(fc, 'main.js'), COUNTER('flashcards') + fs.readFileSync(path.join(PLUGIN_SRC, 'main.js'), 'utf8'))
  for (const d of ['skills', 'spaces']) if (fs.existsSync(path.join(PLUGIN_SRC, d))) fs.cpSync(path.join(PLUGIN_SRC, d), path.join(fc, d), { recursive: true })
  // 探针:普通插件,一条命令弹插件右键菜单
  const probe = path.join(plugins, PROBE)
  fs.mkdirSync(probe, { recursive: true })
  fs.writeFileSync(path.join(probe, 'manifest.json'), JSON.stringify({ id: PROBE, name: 'Smoke probe', version: '1.0.0', apiVersion: 1, main: 'main.js', description: 'addon-smoke fixture' }))
  fs.writeFileSync(path.join(probe, 'main.js'), `${COUNTER(PROBE)}
const s = globalThis.__addonSmoke
ctx.registerCommand({ id: 'smoke-menu', title: 'Smoke probe menu', run() {
  s.menuOpened = (s.menuOpened || 0) + 1
  ctx.ui.contextMenu(260, 220, [{ label: 'Smoke probe item', run() { s.menuRan = (s.menuRan || 0) + 1 } }])
} })
`)
  // 最小拓展包:叠在闪卡上;setup 时记下 ctx.base / ctx.account 的样子
  const addon = path.join(plugins, ADDON)
  fs.mkdirSync(addon, { recursive: true })
  fs.writeFileSync(path.join(addon, 'manifest.json'), JSON.stringify({ id: ADDON, name: 'Add-on smoke', version: '0.0.1', apiVersion: 2, main: 'main.js', extends: { id: 'flashcards' }, description: 'addon-smoke fixture' }))
  fs.writeFileSync(path.join(addon, 'main.js'), `${COUNTER(ADDON)}
const s = globalThis.__addonSmoke
const info = { hasBase: !!ctx.base, packageId: ctx.base && ctx.base.packageId, baseId: ctx.base && ctx.base.id, version: ctx.base && ctx.base.version,
  hasAccount: !!ctx.account, accountRequest: !!(ctx.account && 'request' in ctx.account) }
try { ctx.base.commands.before('flashcards-open', () => {}); info.code = 'no-throw' } catch (e) { info.code = e && e.code; info.message = String(e && e.message) }
s.addon = info
// 第 5 步:接在「打开复习台」后面一步(第 2 步的 ctx.base.commands.after);globalThis.__addonSmokeBoom 开着时异步抛错,熔断用
try { ctx.base.commands.after('flashcards-open', async () => { s.afterRan = (s.afterRan || 0) + 1; if (globalThis.__addonSmokeBoom) throw new Error('smoke boom') }); s.addonAfter = 'ok' } catch (e) { s.addonAfter = e && e.code || String(e) }
return () => { s.down[${JSON.stringify(ADDON)}] = (s.down[${JSON.stringify(ADDON)}] || 0) + 1; s.order.push('down:${ADDON}') }
`)
  // 第二个拓展(第 5 步:排序、只跑原版停两个、熔断只停责任拓展)
  const addon2 = path.join(plugins, ADDON2)
  fs.mkdirSync(addon2, { recursive: true })
  fs.writeFileSync(path.join(addon2, 'manifest.json'), JSON.stringify({ id: ADDON2, name: 'Add-on smoke two', version: '0.0.1', apiVersion: 2, main: 'main.js', extends: { id: 'flashcards' }, description: 'addon-smoke fixture' }))
  fs.writeFileSync(path.join(addon2, 'main.js'), `${COUNTER(ADDON2)}
const s = globalThis.__addonSmoke
try { ctx.base.commands.after('flashcards-from-note', () => {}); s.addon2After = 'ok' } catch (e) { s.addon2After = e && e.code || String(e) }
return () => { s.down[${JSON.stringify(ADDON2)}] = (s.down[${JSON.stringify(ADDON2)}] || 0) + 1; s.order.push('down:${ADDON2}') }
`)
  // 智库:一个卡组(闪卡评分时把进度写回这个文件)
  const vault = path.join(home, 'vault')
  const work = path.join(vault, 'Plugins', 'flashcards')
  fs.mkdirSync(work, { recursive: true })
  const deckRel = 'Plugins/flashcards/Smoke.deck.md'
  const lines = ['---', 'deck: Smoke', 'fsrs: {}', '---', '']
  for (let i = 1; i <= 5; i++) lines.push(`<!-- card:c${i} -->`, `Q: Question ${i}`, `A: Answer ${i}`, '')
  fs.writeFileSync(path.join(vault, deckRel), lines.join('\n'))
  fs.writeFileSync(path.join(work, '.deck-index.json'), JSON.stringify({ decks: [{ path: deckRel, name: 'Smoke', cards: 5, due: 0, fresh: 5, nextDue: null, touched: Date.now() }] }, null, 2))
  const udDev = path.join(home, 'userdata-dev')
  fs.mkdirSync(udDev, { recursive: true })
  fs.writeFileSync(path.join(udDev, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
  return { vault, deck: path.join(vault, deckRel), udDev }
}

function writeShellConfig(udDev, stubUrl, addonsOn) {
  fs.writeFileSync(path.join(udDev, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stubUrl, token: 'addon-smoke', pluginAddonsEnabled: addonsOn }))
}

async function launch(root, home, stub, lang = 'zh-CN') {
  const app = await electron.launch({
    args: [`--user-data-dir=${path.join(home, 'userdata')}`, `--lang=${lang}`, '--use-mock-keychain', root],
    cwd: root,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url },
  })
  const win = await app.firstWindow()
  const errors = []
  win.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await win.waitForSelector('#root', { timeout: 40_000 })
  const onboarded = await skipOnboarding(win)
  await win.waitForSelector('.dv-groupview', { timeout: 40_000 })
  await win.waitForTimeout(1500)
  return { app, win, errors, onboarded }
}

const smoke = (win) => win.evaluate(() => JSON.parse(JSON.stringify(globalThis.__addonSmoke || { up: {}, down: {}, order: [] })))
const listPlugins = (win) => win.evaluate(async () => (await window.amadeus.listPlugins()).map((p) => ({
  id: p.id, dir: p.dir, version: p.version, blocked: p.blocked ?? null, blockedReason: p.blockedReason ?? null, hasCode: !!p.code, extends: p.extends ?? null,
})).sort((a, b) => a.id.localeCompare(b.id)))

/** 命令面板跑一条命令(按标题搜),等 `until` 成立;面板偶尔第一下没接住键,重试两次。 */
async function runPalette(win, query, until) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await win.keyboard.press('Meta+K')
    await win.waitForTimeout(500)
    await win.keyboard.type(query, { delay: 20 })
    await win.waitForTimeout(700)
    await win.keyboard.press('Enter')
    if (await waitFor(until, 8000)) return true
    await win.keyboard.press('Escape').catch(() => {})
    await win.waitForTimeout(800)
  }
  return false
}

async function openSettings(app, win, tab) {
  await win.evaluate((tab) => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab, n: Date.now() } }), tab)
  let fl
  await waitFor(async () => { fl = app.windows().find((p) => p.url().includes('window=floating')); return !!fl }, 10000)
  if (!fl) throw new Error('settings floating window missing')
  return fl
}

async function pluginCards(fl) {
  await fl.locator('.settings-nav-subitem', { hasText: /已安装插件|Installed plugins/ }).click()
  await fl.waitForSelector('[data-plugin-id="flashcards"]', { timeout: 30000 })
  await fl.waitForTimeout(500)
  return fl.evaluate(() => [...document.querySelectorAll('.plugin-card[data-plugin-id]')].map((el) => ({
    id: el.getAttribute('data-plugin-id'),
    blocked: el.classList.contains('plugin-card--blocked'),
    switch: el.querySelector('[data-plugin-switch]')?.getAttribute('aria-checked') ?? null,
    text: (el.innerText || '').replace(/\s+/g, ' ').trim(),
  })).sort((a, b) => a.id.localeCompare(b.id)))
}

/** 报错里跟插件有关的(一行一条,去掉数字,便于和基线比)。 */
const norm = (e) => e.replace(/\d+/g, '#').replace(/\s+/g, ' ').slice(0, 200)

// ───────────────────────────── 关着 ─────────────────────────────
async function offHalf(root, label) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-'))
  const fx = writeFixture(home)
  const stub = await startStubEngine({ sessions: [], messages: [] })
  writeShellConfig(fx.udDev, stub.url, NC === 'switch-on') // 负对照:「关着」那半其实写成开
  const snap = { label, root }
  let app
  try {
    const run = await launch(root, home, stub)
    app = run.app
    const { win } = run
    snap.onboarded = run.onboarded
    snap.list = await listPlugins(win)
    snap.smoke0 = await smoke(win)
    // 复习台(命令面板跑闪卡命令 → 插件视图)
    snap.viewOpened = await runPalette(win, '打开复习台', async () => (await win.locator(`${VIEW_HOST} .fc-root .fc-hdr`).count()) === 1)
    // 翻面 + 评分 → 闪卡经 ctx.app.writeFile 写回卡组文件
    const before = fs.readFileSync(fx.deck, 'utf8')
    snap.flipped = await waitFor(async () => (await win.locator('.fc-root .fc-flip .fc-btn').count()) > 0, 15000)
    if (snap.flipped) {
      await win.locator('.fc-root .fc-flip .fc-btn').first().click()
      await win.waitForSelector('.fc-root .fc-rate', { timeout: 5000 }).catch(() => {})
      await win.locator('.fc-root').first().press('3')
    }
    snap.wrote = await waitFor(() => fs.readFileSync(fx.deck, 'utf8') !== before, 10000)
    // 插件右键菜单(探针命令 → ctx.ui.contextMenu → 点一项)
    snap.menuShown = await runPalette(win, 'Smoke probe menu', async () => (await win.locator('.plugin-menu', { hasText: 'Smoke probe item' }).count()) > 0)
    if (snap.menuShown) await win.locator('.plugin-menu', { hasText: 'Smoke probe item' }).getByText('Smoke probe item').click()
    snap.menuClosed = snap.menuShown && await waitFor(async () => (await win.locator('.plugin-menu').count()) === 0, 3000)
    snap.smoke1 = await smoke(win)
    await win.screenshot({ path: path.join(OUT, `${label}-off-main.png`) }).catch(() => {})
    const fl = await openSettings(app, win, 'amadeus-plugins')
    snap.cards = await pluginCards(fl)
    await fl.screenshot({ path: path.join(OUT, `${label}-off-plugins.png`) }).catch(() => {})
    // 第 5 步的负对照:关着时闪卡详情页没有「拓展」一节、没有顶部提示,卡上没有「N 个拓展」
    snap.countLines = await fl.locator('[data-plugin-addons-count]').count()
    await fl.locator('.plugin-card[data-plugin-id="flashcards"] b').first().click()
    snap.detailShown = await waitFor(async () => (await fl.locator('[data-plugin-detail="flashcards"]').count()) === 1, 8000)
    await fl.waitForTimeout(400)
    snap.addonsSection = await fl.locator('[data-plugin-addons], [data-plugin-addons-notice], [data-plugin-addon-of]').count()
    await fl.screenshot({ path: path.join(OUT, `${label}-off-detail.png`) }).catch(() => {})
    snap.errors = [...new Set(run.errors.map(norm))]
  } finally {
    if (app) await app.close().catch(() => {})
    try { stub.close() } catch { /* ignore */ }
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
  }
  return snap
}

function judgeOff(s) {
  const by = (id) => s.list.find((p) => p.id === id)
  check('O1 开关关着:应用起来、过了首启引导、工作区画出来', s.onboarded)
  const fc = by('flashcards'), probe = by(PROBE), ad = by(ADDON)
  check('O2 闪卡、探针照常装(没挡、发了代码);拓展包列成不兼容(blocked api)、代码一行没读',
    fc && !fc.blocked && fc.hasCode && probe && !probe.blocked && probe.hasCode && ad && ad.blocked === 'api' && !ad.hasCode,
    JSON.stringify({ flashcards: fc && [fc.blocked, fc.hasCode], probe: probe && [probe.blocked, probe.hasCode], addon: ad && [ad.blocked, ad.hasCode, ad.blockedReason] }))
  check('O3 主窗口:闪卡、探针各 setup 一次,拓展的代码没跑', s.smoke0.up.flashcards === 1 && s.smoke0.up[PROBE] === 1 && !s.smoke0.up[ADDON] && !s.smoke1.addon,
    JSON.stringify(s.smoke1.up))
  check('O4 命令面板跑闪卡命令 → 复习台(插件视图)打开', s.viewOpened)
  check('O5 翻面评分 → 闪卡经 ctx.app.writeFile 写回卡组文件', s.flipped && s.wrote, JSON.stringify({ flipped: s.flipped, wrote: s.wrote }))
  check('O6 命令面板跑探针命令 → 插件右键菜单弹出、点一项回调跑了一次、菜单收起', s.menuShown && s.smoke1.menuRan === 1 && s.menuClosed, JSON.stringify({ shown: s.menuShown, ran: s.smoke1.menuRan, closed: s.menuClosed }))
  const card = s.cards.find((c) => c.id === ADDON)
  check('O7 设置 › 插件:拓展那张卡挡下、写着与当前应用不兼容;闪卡那张开着', card && card.blocked && /不兼容|incompatible/.test(card.text) && s.cards.find((c) => c.id === 'flashcards')?.switch === 'true',
    card && card.text)
  check('O9 关着(负对照):闪卡详情页里没有「拓展」一节和提示,插件卡上没有「N 个拓展」', s.detailShown && s.addonsSection === 0 && s.countLines === 0,
    JSON.stringify({ detail: s.detailShown, section: s.addonsSection, countLines: s.countLines }))
  const pluginErrors = s.errors.filter((e) => /plugin|插件|addon|flashcard|smoke|extends/i.test(e))
  check('O8 主窗口没有跟插件有关的报错', pluginErrors.length === 0, pluginErrors.join(' / ') || `(其余报错 ${s.errors.length} 条)`)
}

function compareBaseline(base, cur) {
  // 本分支多带的两个字段(extends / blockedReason)只有拓展包上有,主线没有:比之前去掉
  const strip = (list) => list.map(({ extends: _e, blockedReason: _r, ...rest }) => rest)
  check('B1 关着:插件列表(id / 目录 / 版本 / 挡没挡 / 有没有代码)和基线逐项相同', JSON.stringify(strip(base.list)) === JSON.stringify(strip(cur.list)),
    JSON.stringify({ base: strip(base.list), cur: strip(cur.list) }).slice(0, 600))
  check('B2 关着:设置页插件卡(id / 挡没挡 / 开关 / 文字)和基线逐项相同', JSON.stringify(base.cards) === JSON.stringify(cur.cards),
    JSON.stringify({ base: base.cards, cur: cur.cards }).slice(0, 600))
  check('B3 关着:主窗口各插件 setup 次数、菜单 / 写文件结果和基线相同',
    JSON.stringify([base.smoke1.up, base.smoke1.menuRan, base.menuClosed, base.wrote, base.viewOpened]) === JSON.stringify([cur.smoke1.up, cur.smoke1.menuRan, cur.menuClosed, cur.wrote, cur.viewOpened]),
    JSON.stringify({ base: base.smoke1.up, cur: cur.smoke1.up }))
  const fresh = cur.errors.filter((e) => !base.errors.includes(e))
  check('B4 关着:主窗口没有基线里没有的报错', fresh.length === 0, fresh.join(' / ') || `(两边都有的 ${cur.errors.length} 条)`)
}

// ───────────────────────────── 开着 ─────────────────────────────
async function onHalf(root) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-'))
  const fx = writeFixture(home)
  const stub = await startStubEngine({ sessions: [], messages: [] })
  writeShellConfig(fx.udDev, stub.url, true)
  let app
  try {
    let run = await launch(root, home, stub)
    app = run.app
    let win = run.win
    const list = await listPlugins(win)
    const ad = list.find((p) => p.id === ADDON)
    check('N1 开关开着:拓展包装上(没挡、发了代码),extends 原样带出', ad && !ad.blocked && ad.hasCode && JSON.stringify(ad.extends) === JSON.stringify([{ id: 'flashcards' }]), JSON.stringify(ad))
    let s = await smoke(win)
    const iFc = s.order.indexOf('up:flashcards'), iAd = s.order.indexOf(`up:${ADDON}`)
    check('N2 拓展排在闪卡之后装上;两者各 setup 一次', iFc >= 0 && iAd > iFc && s.up.flashcards === 1 && s.up[ADDON] === 1, JSON.stringify(s.order))
    check('N3 ctx.base 认得闪卡(包名 / 运行身份 / 版本);ctx.base.commands.before 抛 addon-not-implemented;ctx.account 上没有 request',
      s.addon && s.addon.hasBase && s.addon.packageId === 'flashcards' && s.addon.baseId === 'flashcards' && s.addon.version && s.addon.code === 'addon-not-implemented' && !s.addon.accountRequest,
      JSON.stringify(s.addon))
    // 复习台开着,给它的元素做个记号:拓展开关之后还是同一个元素 = 标签页没被关掉重开
    const opened = await runPalette(win, '打开复习台', async () => (await win.locator(`${VIEW_HOST} .fc-root`).count()) === 1)
    if (opened) await win.evaluate((sel) => { document.querySelector(sel).dataset.smokeMark = 'kept' }, VIEW_HOST)
    const kept = () => win.evaluate((sel) => document.querySelector(sel)?.dataset.smokeMark === 'kept', VIEW_HOST)
    check('N4 复习台打开', opened)

    const fl = await openSettings(app, win, 'amadeus-plugins')
    const dialogs = []
    fl.on('dialog', (d) => { dialogs.push(d.message()); void d.accept() })
    await pluginCards(fl)
    const sw = (id) => fl.locator(`.plugin-card[data-plugin-id="${id}"] [data-plugin-switch]`)
    // 拓展停用 → 只有它停
    await sw(ADDON).click()
    await skipDisableReason(fl)
    const addonDown = await waitFor(async () => (await smoke(win)).down[ADDON] === 1)
    s = await smoke(win)
    check('N5 停用拓展:它停了;闪卡 setup 次数不变、复习台还是原来那个', addonDown && s.up.flashcards === 1 && await kept(), JSON.stringify({ up: s.up, down: s.down, kept: await kept() }))
    // 拓展重新启用 → 只有它起
    await sw(ADDON).click()
    const addonUp = await waitFor(async () => (await smoke(win)).up[ADDON] === 2)
    s = await smoke(win)
    check('N6 重新启用拓展:它起了;闪卡 setup 次数不变、复习台还是原来那个', addonUp && s.up.flashcards === 1 && await kept(), JSON.stringify({ up: s.up, kept: await kept() }))
    // 停用闪卡 → 先问(点名拓展),拓展跟着停
    await sw('flashcards').click()
    await skipDisableReason(fl)
    const followDown = await waitFor(async () => (await smoke(win)).down[ADDON] === 2)
    check('N7 停用闪卡:先问一句并点名拓展,拓展跟着停', followDown && dialogs.some((m) => m.includes('Add-on smoke')), JSON.stringify({ dialogs, down: (await smoke(win)).down }))
    // 重新启用闪卡 → 闪卡先起、拓展跟着起
    await sw('flashcards').click()
    const followUp = await waitFor(async () => { const x = await smoke(win); return x.up.flashcards === 2 && x.up[ADDON] === 3 })
    s = await smoke(win)
    const tail = s.order.filter((e) => e.startsWith('up:flashcards') || e === `up:${ADDON}`).slice(-2)
    check('N8 重新启用闪卡:闪卡先起、拓展跟着起', followUp && JSON.stringify(tail) === JSON.stringify(['up:flashcards', `up:${ADDON}`]), JSON.stringify(s.order))
    await settingsSection(app, win, fl)
    await fl.close().catch(() => {})

    // 设置 › 高级 › 测试性功能:那一行(中文)在、开着;拨掉 → 提示重启生效、配置落盘
    const adv = await openSettings(app, win, 'advanced/a-experimental')
    const row = adv.locator('[data-setting-anchor="plugin-addons"]')
    const rowOk = await waitFor(async () => (await row.count()) === 1, 10000)
    const zhText = rowOk ? (await row.innerText()).replace(/\s+/g, ' ') : ''
    const zhOn = rowOk ? await row.locator('[data-plugin-addons-switch]').getAttribute('aria-checked') : null
    // 没拨过:说明末尾是「重启 Forsion 后生效。」;拨过之后换成「已更改，重启 Forsion 后生效。」(不叠两遍)
    const noteBefore = /重启 Forsion 后生效/.test(zhText) && !zhText.includes('已更改')
    if (rowOk) await row.locator('[data-plugin-addons-switch]').click()
    const restartZh = noteBefore && await waitFor(async () => { const x = await row.innerText(); return x.includes('已更改，重启 Forsion 后生效') && x.split('重启 Forsion 后生效').length === 2 }, 5000)
    const zhAfter = rowOk ? await row.locator('[data-plugin-addons-switch]').getAttribute('aria-checked') : null
    const saved = await win.evaluate(async () => (await window.tangu.getConfig()).pluginAddonsEnabled)
    check('N9 设置 › 测试性功能:「插件拓展」一行在、开着;拨掉后多出「已更改，重启 Forsion 后生效」、配置落盘',
      rowOk && zhText.includes('插件拓展') && zhOn === 'true' && restartZh && zhAfter === 'false' && saved === false, JSON.stringify({ zhText, zhOn, zhAfter, restartZh, saved }))
    await adv.waitForTimeout(600)
    await adv.screenshot({ path: path.join(OUT, 'on-experimental-zh.png') }).catch(() => {})
    // 界面语言手选成英文(落在同一份配置里),重启
    await win.evaluate(() => localStorage.setItem('tangu_locale', 'en'))
    await app.close().catch(() => {})
    app = null
    run = await launch(root, home, stub, 'en-US')
    app = run.app
    win = run.win
    const list2 = await listPlugins(win)
    const ad2 = list2.find((p) => p.id === ADDON)
    s = await smoke(win)
    check('N10 重启后拨掉的生效:拓展挡下(blocked api)、代码没跑;闪卡照常', ad2 && ad2.blocked === 'api' && !ad2.hasCode && s.up.flashcards === 1 && !s.up[ADDON], JSON.stringify({ addon: ad2, up: s.up }))
    const adv2 = await openSettings(app, win, 'advanced/a-experimental')
    const row2 = adv2.locator('[data-setting-anchor="plugin-addons"]')
    const row2Ok = await waitFor(async () => (await row2.count()) === 1, 10000)
    const enText = row2Ok ? (await row2.innerText()).replace(/\s+/g, ' ') : ''
    const enOff = row2Ok ? await row2.locator('[data-plugin-addons-switch]').getAttribute('aria-checked') : null
    const noteBeforeEn = enText.includes('Takes effect after you restart Forsion.') && !enText.includes('Restart Forsion to apply.')
    if (row2Ok) await row2.locator('[data-plugin-addons-switch]').click()
    const restartEn = noteBeforeEn && await waitFor(async () => { const x = await row2.innerText(); return x.includes('Changed. Restart Forsion to apply.') && !x.includes('Takes effect after you restart Forsion.') }, 5000)
    const enAfter = row2Ok ? await row2.locator('[data-plugin-addons-switch]').getAttribute('aria-checked') : null
    check('N11 英文界面:「Plugin add-ons」一行在、关着、说明是英文;拨开提示 "Restart Forsion to apply."',
      row2Ok && enText.includes('Plugin add-ons') && !/[一-鿿]/.test(enText) && enOff === 'false' && restartEn && enAfter === 'true', JSON.stringify({ enText, enOff, enAfter, restartEn }))
    await adv2.waitForTimeout(600)
    await adv2.screenshot({ path: path.join(OUT, 'on-experimental-en.png') }).catch(() => {})
  } finally {
    if (app) await app.close().catch(() => {})
    try { stub.close() } catch { /* ignore */ }
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
  }
}

// ───────────────────────────── 第 5 步:设置页 ─────────────────────────────
const KEY = 'forsion.pluginAddons.v1'
async function settingsSection(app, win, fl) {
  const up = async (id) => (await smoke(win)).up[id] || 0
  const down = async (id) => (await smoke(win)).down[id] || 0
  const row = (id) => fl.locator(`[data-setting-anchor="plugin-addon:${id}"]`)
  const rowSwitch = (id) => row(id).locator('[data-plugin-switch]')
  const rowText = async (id) => ((await row(id).innerText().catch(() => '')) || '').replace(/\s+/g, ' ')
  const s0 = await smoke(win)
  const stepTwo = s0.addonAfter === 'ok'
  // S1 原插件卡上「2 个拓展」
  await pluginCards(fl)
  const countLine = fl.locator('.plugin-card[data-plugin-id="flashcards"] [data-plugin-addons-count]')
  const countText = (await countLine.count()) ? (await countLine.innerText()).trim() : ''
  check('S1 原插件卡上一行「2 个拓展」;拓展自己的卡上没有', countText === '2 个拓展'
    && (await fl.locator(`.plugin-card[data-plugin-id="${ADDON}"] [data-plugin-addons-count]`).count()) === 0, countText)
  // 拓展自己的详情页:说它叠在谁上面,没有「拓展」一节
  await fl.locator(`.plugin-card[data-plugin-id="${ADDON}"] b`).first().click()
  await waitFor(async () => (await fl.locator(`[data-plugin-detail="${ADDON}"]`).count()) === 1, 8000)
  const ofText = (await fl.locator('[data-plugin-addon-of]').innerText().catch(() => '')).trim()
  check('S2 拓展自己的页:写明是「记忆闪卡」的拓展,没有「拓展」一节', ofText.includes('记忆闪卡') && (await fl.locator('[data-plugin-addons]').count()) === 0, ofText)
  await fl.locator('[data-plugin-back]').click()
  // 探针(没有拓展)的空状态
  await waitFor(async () => (await fl.locator(`.plugin-card[data-plugin-id="${PROBE}"]`).count()) === 1, 8000)
  await fl.locator(`.plugin-card[data-plugin-id="${PROBE}"] b`).first().click()
  const emptyOk = await waitFor(async () => (await fl.locator(`[data-plugin-addons="${PROBE}"] [data-setting-anchor="plugin-addons-empty"]`).count()) === 1, 8000)
  const emptyText = emptyOk ? (await fl.locator(`[data-plugin-addons="${PROBE}"]`).innerText()).replace(/\s+/g, ' ') : ''
  check('S3 没有拓展的插件:「拓展」一节是空状态', emptyOk && emptyText.includes('还没有拓展') && !(await fl.locator('[data-addon-original-only]').count()), emptyText)
  await fl.locator('[data-plugin-back]').click()
  // 闪卡详情页
  await waitFor(async () => (await fl.locator('.plugin-card[data-plugin-id="flashcards"]').count()) === 1, 8000)
  await fl.locator('.plugin-card[data-plugin-id="flashcards"] b').first().click()
  const sectionOk = await waitFor(async () => (await row(ADDON).count()) === 1 && (await row(ADDON2).count()) === 1, 8000)
  const overview = sectionOk ? (await fl.locator('[data-setting-anchor="plugin-addons-original-only"]').innerText()).replace(/\s+/g, ' ') : ''
  const t1 = await rowText(ADDON), t2 = await rowText(ADDON2)
  check('S4 闪卡详情页「拓展」一节:总览「原版 1.3.0 · 2 个拓展」+ 只跑原版;每行名字、来源「我做的」、开关开着,正常时没有状态标签',
    sectionOk && overview.includes('原版 1.3.0 · 2 个拓展') && overview.includes('只跑原版') && t1.includes('Add-on smoke') && t1.includes('我做的') && t2.includes('Add-on smoke two')
      && await rowSwitch(ADDON).getAttribute('aria-checked') === 'true' && (await fl.locator('[data-plugin-addons] [data-addon-state]').count()) === 0,
    JSON.stringify({ overview, t1, t2 }))
  // 它碰了什么:直接读挂接表。第 2 步没合进来时 ctx.base 登记不上,表里没有它的条目
  const touched = (await fl.locator(`[data-addon-touched="${ADDON}"]`).innerText().catch(() => '')).trim()
  if (stepTwo) check('S5 它碰了什么(读挂接表):「接在命令「打开复习台」后面多做一步」', touched.includes('接在命令「打开复习台」后面多做一步'), touched)
  else {
    check('S5a 它碰了什么(读挂接表;这一版 ctx.base 还登记不上):写「还没在记忆闪卡上登记任何东西」', touched === '还没在记忆闪卡上登记任何东西', `${touched} | addonAfter=${s0.addonAfter}`)
    pending('S5 它碰了什么列出真登记的挂接', `要第 2 步的 ctx.base.commands.after(这一版:${s0.addonAfter})`)
  }
  await fl.waitForTimeout(400)
  await fl.screenshot({ path: path.join(OUT, 'on-addons-light.png') }).catch(() => {})
  // 一行里关掉 / 打开:只有它停 / 起,原插件不重跑
  const fcUp = await up('flashcards'), d1 = await down(ADDON), u1 = await up(ADDON)
  await rowSwitch(ADDON).click()
  await skipDisableReason(fl)
  const offOk = await waitFor(async () => (await down(ADDON)) === d1 + 1)
  const offText = await rowText(ADDON)
  await rowSwitch(ADDON).click()
  const onOk = await waitFor(async () => (await up(ADDON)) === u1 + 1)
  check('S6 在「拓展」一节里关掉拓展:它停了、那一行写「关着」;再打开:它起了;闪卡没重跑',
    offOk && offText.includes('关着') && onOk && (await up('flashcards')) === fcUp, JSON.stringify({ offOk, offText, onOk, fc: await up('flashcards') }))
  // 只跑原版:两个都停(主窗经 storage 事件跟上),开关一个不动;关掉两个都回来
  const da = await down(ADDON), db = await down(ADDON2), ua = await up(ADDON), ub = await up(ADDON2)
  await fl.locator('[data-addon-original-only]').click()
  const onlyDown = await waitFor(async () => (await down(ADDON)) === da + 1 && (await down(ADDON2)) === db + 1)
  const switchesKept = await rowSwitch(ADDON).getAttribute('aria-checked') === 'true' && await rowSwitch(ADDON2).getAttribute('aria-checked') === 'true'
  const faded = await fl.locator('.plugin-addon-row--faded').count()
  await fl.waitForTimeout(300)
  await fl.screenshot({ path: path.join(OUT, 'on-addons-original-only.png') }).catch(() => {})
  await fl.locator('[data-addon-original-only]').click()
  const onlyUp = await waitFor(async () => (await up(ADDON)) === ua + 1 && (await up(ADDON2)) === ub + 1)
  check('S7 只跑原版:两个拓展都停了(主窗里也停了)、开关都没动、两行变灰;关掉:两个都回来;闪卡没重跑',
    onlyDown && switchesKept && faded === 2 && onlyUp && (await up('flashcards')) === fcUp, JSON.stringify({ onlyDown, switchesKept, faded, onlyUp }))
  // 排序:Alt+↑ 把第二个挪到前面;再拖回去。顺序落盘(各窗口共用)
  const order = () => fl.evaluate(() => [...document.querySelectorAll('[data-setting-anchor^="plugin-addon:"]')].map((el) => el.getAttribute('data-setting-anchor').slice('plugin-addon:'.length)))
  await fl.locator(`[data-addon-grip="${ADDON2}"]`).focus()
  await fl.keyboard.press('Alt+ArrowUp')
  const keyed = await waitFor(async () => JSON.stringify(await order()) === JSON.stringify([ADDON2, ADDON]), 4000)
  const savedKeyed = await win.evaluate((k) => JSON.parse(localStorage.getItem(k) || '{}').order?.flashcards, KEY)
  await fl.locator(`[data-addon-grip="${ADDON2}"]`).dragTo(row(ADDON), { targetPosition: { x: 40, y: 40 } })
  const dragged = await waitFor(async () => JSON.stringify(await order()) === JSON.stringify([ADDON, ADDON2]), 4000)
  check('S8 排序:Alt+↑ 挪到前面、拖动挪回去;顺序存进各窗口共用的记录', keyed && dragged && JSON.stringify(savedKeyed) === JSON.stringify([ADDON2, ADDON]),
    JSON.stringify({ keyed, dragged, savedKeyed, now: await order() }))
  // 熔断停住的样子:主窗写下停住记录(熔断写的就是这一份)并按 storage 事件对齐 → 主窗里它停了;设置里标签、提示、看报错、重新启用
  const dh = await down(ADDON), uh = await up(ADDON), d2 = await down(ADDON2)
  await win.evaluate(([k, id]) => {
    const st = JSON.parse(localStorage.getItem(k) || '{"originalOnly":[],"holds":{},"order":{},"notified":{}}')
    st.holds[id] = { reason: 'faulted', version: '0.0.1', at: Date.now(), errors: ['smoke boom (1)', 'smoke boom (2)', 'smoke boom (3)'] }
    localStorage.setItem(k, JSON.stringify(st))
    window.dispatchEvent(new StorageEvent('storage', { key: k })) // 写的那个窗口自己收不到 storage 事件:替主窗补一次(熔断时它自己当场对齐)
  }, [KEY, ADDON])
  const heldDown = await waitFor(async () => (await down(ADDON)) === dh + 1)
  const badgeOk = await waitFor(async () => (await row(ADDON).locator('[data-addon-state="faulted"]').count()) === 1, 6000)
  const badgeText = badgeOk ? (await row(ADDON).locator('[data-addon-state="faulted"]').innerText()).trim() : ''
  const heldSwitch = await rowSwitch(ADDON).getAttribute('aria-checked')
  const notice = (await fl.locator('[data-plugin-addons-notice]').innerText().catch(() => '')).replace(/\s+/g, ' ')
  await fl.locator(`[data-addon-show-errors="${ADDON}"]`).click().catch(() => {})
  const errorsShown = (await fl.locator(`[data-addon-errors="${ADDON}"]`).innerText().catch(() => '')).includes('smoke boom (3)')
  await fl.waitForTimeout(300)
  await fl.screenshot({ path: path.join(OUT, 'on-addons-faulted-light.png') }).catch(() => {})
  check('S9 停住记录(各窗口共用)→ 主窗里拓展停了、另一个照常;设置里「已暂停 · 连续出错」、开关仍开着、顶部提示、看报错',
    heldDown && (await down(ADDON2)) === d2 && badgeText === '已暂停 · 连续出错' && heldSwitch === 'true' && notice.includes('1 分钟内出错 3 次') && notice.includes('记忆闪卡本身不受影响') && errorsShown,
    JSON.stringify({ heldDown, badgeText, heldSwitch, notice, errorsShown }))
  await fl.locator(`[data-addon-reenable="${ADDON}"]`).click()
  const reup = await waitFor(async () => (await up(ADDON)) === uh + 1)
  const cleared = await waitFor(async () => (await row(ADDON).locator('[data-addon-state]').count()) === 0 && (await fl.locator('[data-plugin-addons-notice]').count()) === 0, 4000)
  check('S10 点「重新启用」:主窗里它起来了,标签和提示没了', reup && cleared, JSON.stringify({ reup, cleared }))
  // 真的连错三次(第 2 步的 commands.after 在时)
  if (stepTwo) {
    const fc0 = await up('flashcards'), a0 = await down(ADDON), b0 = await down(ADDON2)
    await win.evaluate(() => { globalThis.__addonSmokeBoom = true })
    for (let i = 0; i < 3; i++) await runPalette(win, '打开复习台', async () => ((await smoke(win)).afterRan || 0) >= i + 1)
    const tripped = await waitFor(async () => (await down(ADDON)) === a0 + 1, 8000)
    const badge = await waitFor(async () => (await row(ADDON).locator('[data-addon-state="faulted"]').count()) === 1, 6000)
    await win.evaluate(() => { globalThis.__addonSmokeBoom = false })
    check('S11 真的连错三次:只停责任拓展(另一个、闪卡照常),设置里标签出现', tripped && badge && (await down(ADDON2)) === b0 && (await up('flashcards')) === fc0,
      JSON.stringify({ tripped, badge, afterRan: (await smoke(win)).afterRan }))
    await fl.locator(`[data-addon-reenable="${ADDON}"]`).click().catch(() => {})
  } else {
    pending('S11 真的连错三次 → 只停责任拓展', `要第 2 步的 ctx.base.commands.after 派发时经 attribution 记账(这一版:${s0.addonAfter})`)
  }
  // 暗色、青绿(非缺省主题色)两张
  for (const [name, set] of [['dark', { mode: 'dark' }], ['teal', { mode: 'light', skin: 'teal' }]]) {
    await fl.evaluate((x) => { const el = document.documentElement; el.dataset.mode = x.mode; el.classList.toggle('dark', x.mode === 'dark'); if (x.skin) el.dataset.skin = x.skin }, set) // 明暗 = data-mode + .dark(theme/loader.ts)
    await fl.waitForTimeout(400)
    await fl.screenshot({ path: path.join(OUT, `on-addons-${name}.png`) }).catch(() => {})
  }
}

async function main() {
  for (const r of [ROOT, BASELINE].filter(Boolean)) {
    if (!fs.existsSync(path.join(r, 'out/main/main.js'))) { console.error(`缺 ${r}/out/main/main.js —— 先在那边 npm run build`); process.exit(1) }
  }
  if (!PLUGIN_SRC) { console.error('找不到闪卡插件源(Forsion-Instrumentality-Project/forsion-plugin-flashcards),或设 FLASHCARDS_PLUGIN'); process.exit(1) }
  const report = { nc: NC, root: ROOT, baseline: BASELINE, flashcards: JSON.parse(fs.readFileSync(path.join(PLUGIN_SRC, 'manifest.json'), 'utf8')).version }
  try {
    if (ONLY !== 'on') {
      const cur = await offHalf(ROOT, 'branch')
      report.off = cur
      judgeOff(cur)
      if (BASELINE) {
        const base = await offHalf(BASELINE, 'baseline')
        report.baseline = base
        compareBaseline(base, cur)
      }
    }
    if (ONLY !== 'off' && !NC) await onHalf(ROOT)
  } catch (e) {
    console.error('\n跑挂了:', e && e.stack ? e.stack : e)
    check('台架跑完', false, e && e.message)
  } finally {
    report.results = results
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(report, null, 2))
  }
  const failed = results.filter((r) => r.ok === false)
  const pend = results.filter((r) => r.pending)
  const ran = results.length - pend.length
  console.log(`\n${ran - failed.length}/${ran} PASS${pend.length ? `,${pend.length} PEND(没验证)` : ''}${NC ? `  (负对照 --nc=${NC})` : ''}  → ${path.join(OUT, 'result.json')}`)
  process.exit(failed.length ? 1 : 0)
}

main()
