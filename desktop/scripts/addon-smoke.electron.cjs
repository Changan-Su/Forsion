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
 * 第 3 步「听事 + 读数据」(L*):拓展点名听 activity:review / achievement:review / file:**\/*.deck.md;复习台里把 5 张卡翻面评「简单」
 *   做完一轮 → 闪卡按批记一次活动(活动日志里也正好一行)、每张卡记一次成就、每张卡写一次卡组文件,拓展收到的恰好是这些;
 *   听到活动时拓展读原插件的数据:ctx.base.files 找到卡组、ctx.app.readFile 读得到卡片;它是手放进插件文件夹的(不是本机做的),
 *   ctx.base.data.read 被拒(addon-data-denied:not-local,报错不当空)。关着那半(LO)做同一轮:闪卡照样记了那一行活动,拓展什么都没收到。
 *   L6:走真流程在造物里建一个拓展项目、点「在 Forsion 中加载」(productsCreate → productsUpdate devLoad),这个本机做的拓展
 *   读得到闪卡另存的那份 JSON(主进程只读口 plugins:data-peek),那份文件逐字节不变。
 *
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
const waitFor = async (fn, timeout = 10000, step = 200) => {
  const end = Date.now() + timeout
  for (;;) {
    try { if (await fn()) return true } catch { /* 再等 */ }
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, step))
  }
}

const ADDON = 'addon-smoke'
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
// 第 3 步:点名听三路;听到「复习完一轮」时读原插件的数据
s.heard = []
const note = (as) => (e) => s.heard.push({ as, route: e.route, name: e.name, detail: e.detail, count: e.count })
try {
  ctx.base.on('activity:review', async (e) => {
    note('activity:review')(e)
    const r = s.read = {}
    try { r.decks = await ctx.base.files('**/*.deck.md'); r.hasCard = !!r.decks[0] && String(await ctx.app.readFile(r.decks[0])).includes('Question 1') } catch (err) { r.filesError = String(err && err.message) }
    try { await ctx.base.data.read(); r.data = 'read' } catch (err) { r.data = (err && err.code) + ':' + (err && err.reason) }
  })
  ctx.base.on('achievement:review', note('achievement:review'))
  ctx.base.on('file:**/*.deck.md', note('file:**/*.deck.md'))
  info.listen = 'ok'
} catch (e) { info.listen = String(e && e.message) }
return () => { s.down[${JSON.stringify(ADDON)}] = (s.down[${JSON.stringify(ADDON)}] || 0) + 1; s.order.push('down:${ADDON}') }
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
  // 闪卡另存的那份 JSON(第 3 步 L6:本机做的拓展读它)。多一个闪卡不认的键不影响它(它只认 lastNudgeDate,要提醒时才存)
  fs.mkdirSync(path.join(home, 'plugins-data'), { recursive: true })
  fs.writeFileSync(path.join(home, 'plugins-data', 'flashcards.json'), JSON.stringify({ smoke: 'base-json' }))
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

/** 复习台里把卡一张张翻面、评「简单」(4:下次在几天后,不在本节重现),直到这一轮做完(复习台不再有翻面按钮)。返回评了几张。 */
async function reviewRound(win, max = 8) {
  let rated = 0
  for (; rated < max; rated++) {
    const flip = win.locator('.fc-root .fc-flip .fc-btn')
    if (!(await waitFor(async () => (await flip.count()) > 0, rated ? 4000 : 15000))) break
    await flip.first().click()
    await win.waitForSelector('.fc-root .fc-rate', { timeout: 5000 }).catch(() => {})
    await win.locator('.fc-root').first().press('4')
    await win.waitForTimeout(400)
  }
  return rated
}
/** 活动日志(TANGU_HOME/activity/*.log)里闪卡记的 review 行。 */
const reviewLines = (home) => {
  const dir = path.join(home, 'activity')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n')).filter((l) => / plugin:flashcards:review(\s|$)/.test(l))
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
    snap.rated = await reviewRound(win) // 做完一轮(第 3 步:闪卡记一次活动;关着时拓展什么都收不到)
    snap.flipped = snap.rated > 0
    snap.wrote = await waitFor(() => fs.readFileSync(fx.deck, 'utf8') !== before, 10000)
    await waitFor(() => reviewLines(home).length > 0, 5000)
    snap.reviewLines = reviewLines(home).length
    snap.reviewCount = (reviewLines(home)[0] || '').match(/ count=(\d+)/)?.[1] ?? null // 这一行记的是几张(= 评成功、落了盘的张数)
    // 插件右键菜单(探针命令 → ctx.ui.contextMenu → 点一项)
    snap.menuShown = await runPalette(win, 'Smoke probe menu', async () => (await win.locator('.plugin-menu', { hasText: 'Smoke probe item' }).count()) > 0)
    if (snap.menuShown) await win.locator('.plugin-menu', { hasText: 'Smoke probe item' }).getByText('Smoke probe item').click()
    snap.menuClosed = snap.menuShown && await waitFor(async () => (await win.locator('.plugin-menu').count()) === 0, 3000)
    snap.smoke1 = await smoke(win)
    await win.screenshot({ path: path.join(OUT, `${label}-off-main.png`) }).catch(() => {})
    const fl = await openSettings(app, win, 'amadeus-plugins')
    snap.cards = await pluginCards(fl)
    await fl.screenshot({ path: path.join(OUT, `${label}-off-plugins.png`) }).catch(() => {})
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
  const pluginErrors = s.errors.filter((e) => /plugin|插件|addon|flashcard|smoke|extends/i.test(e))
  check('O8 主窗口没有跟插件有关的报错', pluginErrors.length === 0, pluginErrors.join(' / ') || `(其余报错 ${s.errors.length} 条)`)
  check('LO 关着(第 3 步的负对照):同样做完一轮复习,闪卡照样记了一行活动,拓展没起来、什么都没收到也没读',
    s.rated === 5 && s.reviewLines === 1 && s.reviewCount === '5' && !s.smoke1.heard && !s.smoke1.read, JSON.stringify({ rated: s.rated, reviewLines: s.reviewLines, reviewCount: s.reviewCount, heard: s.smoke1.heard, read: s.smoke1.read }))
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

    // 第 3 步:做完一轮复习 → 拓展听到的恰好是闪卡经宿主做成的那些事,听到活动时读到原插件的数据
    const rated = await reviewRound(win)
    const gotRead = await waitFor(async () => { const r = (await smoke(win)).read; return !!r && !!r.data }, 10000)
    await win.waitForTimeout(800) // 最后一张卡的成就 / 写文件那两封信也到齐
    s = await smoke(win)
    const by = (as) => (s.heard || []).filter((h) => h.as === as)
    const acts = by('activity:review'), achs = by('achievement:review'), files = by('file:**/*.deck.md')
    check('L1 点名听三路都登记上了(ctx.base.on 不抛)', s.addon && s.addon.listen === 'ok', s.addon && s.addon.listen)
    check(`L2 做完一轮(${rated} 张):活动「review」恰好收到一次(按批记、detail 是消毒后的 count),活动日志里也正好一行`,
      rated === 5 && acts.length === 1 && acts[0].route === 'activity' && acts[0].name === 'review' && acts[0].detail && acts[0].detail.count === '5' && reviewLines(home).length === 1 && / count=5(\s|$)/.test(reviewLines(home)[0]),
      JSON.stringify({ rated, acts, logLines: reviewLines(home).length }))
    check('L3 成就「review」每张卡一次(每次涨 1,点了名的只收 review);卡组文件每张卡写一次,名字是库内路径',
      achs.length === rated && achs.every((h) => h.name === 'review' && h.count === 1) && files.length === rated && files.every((h) => h.name === 'Plugins/flashcards/Smoke.deck.md') ,
      JSON.stringify({ achs: achs.length, files: files.length, total: (s.heard || []).length, names: [...new Set(files.map((h) => h.name))] }))
    check('L4 听到活动时读原插件的数据:ctx.base.files 找到卡组、读得到卡片;不是本机做的 → 另存的 JSON 被拒(addon-data-denied:not-local)',
      gotRead && s.read && JSON.stringify(s.read.decks) === JSON.stringify(['Plugins/flashcards/Smoke.deck.md']) && s.read.hasCard === true && s.read.data === 'addon-data-denied:not-local',
      JSON.stringify(s.read))
    check('L5 复习台还是原来那个,闪卡没重起', await kept() && s.up.flashcards === 1, JSON.stringify({ up: s.up, kept: await kept() }))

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
    await fl.close().catch(() => {})

    // 第 3 步 L6:本机做的拓展(造物里的开发副本)读得到闪卡另存的那份 JSON,读完文件逐字节不变
    const jsonFile = path.join(home, 'plugins-data', 'flashcards.json')
    const jsonBefore = fs.readFileSync(jsonFile, 'utf8')
    let local = null, localErr = null
    try {
      const made = await win.evaluate(() => window.tangu.productsCreate('addon-local'))
      fs.writeFileSync(path.join(made.dir, 'manifest.json'), JSON.stringify({ id: 'addon-local', name: 'Add-on local', version: '0.0.1', apiVersion: 2, main: 'main.js', extends: { id: 'flashcards' } }))
      fs.writeFileSync(path.join(made.dir, 'main.js'), `const s = globalThis.__addonSmoke; s.local = { up: (s.local && s.local.up || 0) + 1 }
ctx.base.data.read().then((d) => { s.local.data = d && d.smoke }, (e) => { s.local.data = 'error:' + (e && e.code) + ':' + (e && e.reason) })
`)
      const prod = await win.evaluate((dir) => window.tangu.productsEnsure(dir), made.dir)
      await win.evaluate((id) => window.tangu.productsUpdate(id, { devLoad: true }), prod.id)
      await waitFor(async () => { const l = (await smoke(win)).local; return !!l && l.data !== undefined }, 20000)
      local = (await smoke(win)).local
    } catch (e) { localErr = String(e && e.message) }
    check('L6 本机做的拓展(造物里建项目、在 Forsion 中加载)读得到闪卡另存的那份 JSON;读完那份文件逐字节不变',
      local && local.data === 'base-json' && fs.readFileSync(jsonFile, 'utf8') === jsonBefore, JSON.stringify({ local, localErr }))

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
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} PASS${NC ? `  (负对照 --nc=${NC})` : ''}  → ${path.join(OUT, 'result.json')}`)
  process.exit(failed.length ? 1 : 0)
}

main()
