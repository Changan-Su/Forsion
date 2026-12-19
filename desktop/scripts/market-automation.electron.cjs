/**
 * 商店里的自动化(插件附带自动化第 3 步)的真窗口检查 —— `npm run check:market-automation`。
 * 先构建两边:`(cd ../tangu-agent && npm run build) && npm run build`(跑的是 out/,不连 vite;构建比源码旧就直接报错,不测旧码)。
 *
 * 真 Electron(out/)× 本机托管的真引擎(mode managed,跑 ../tangu-agent/dist)× 桩商店(本进程的 http,cloudUrl 指过去)
 * × 临时 TANGU_HOME / user-data-dir / 工作区(不改 HOME,带 --use-mock-keychain;不碰 ~/.forsion 和 ~/.forsion-dev)。
 * 桩商店两条:一条「自动化」(每日晨报,要填一项「关注什么」、要的插件 demo-shop 已装)、一条插件(包里 automations/ 两份,详情带 includesAutomations)。
 * 列表请求按约定带 kinds=automation,筛「自动化」时带 type=automation。
 * 依次:
 *   M0 商店左栏「自动化」→ 只列出自动化那条,行尾按钮「添加」;列表请求带了 kinds=automation、type=automation;
 *   M1 自动化详情:hero 写「自动化」、主按钮「添加到自动化」、流程「当 / 就 / 然后」、提示词全文、事实栏三行;
 *   M2 添加 → 记一次下载、主窗开出草稿(「来自商店 · 每日晨报」),存之前规则文件一字不变、保存挡着(还有一项要填);
 *   M3 填完存下 → 恰好一条 origin.kind = market 的 w- 规则(条目 id / 版本 / rev 对得上),提示词是填过的;商店里这条变成「已添加」;
 *   M4 插件详情:事实栏「包含 · 2 条自动化」、概览下「包含的自动化」两行;
 *   M5 自动化详情「来源：商店 · 每日晨报」;「更多操作 › 发布到商店」→ 系统保存框先取消(弹窗留着、不去投稿页)再存成,
 *      zip 里 automation.json 没有运行态、没有库(vault),存完已开着的商店换到投稿页;
 *      M5d 一条绑了库、带本机路径和假密钥的规则:导出的完整内容里一个私密值都没有,每一处都列成参数位;
 *      混合叶子(`/Users/…/{{row.name}}.md`、`哨兵 {{row.id}}`)只换字面量、占位符留着并标出,工具参数 / 格在弹窗里可改。
 * 每次请求的查询参数逐个核(列表 include=storefront + kinds=automation、筛选再带 type=automation;记下载带 identity / kinds / appVersion / platform)。
 * 截图(商店自动化详情 浅 / 深、插件详情、构建器草稿)写到 SHOTS 目录(缺省 = 临时目录下 shots/)。结果写到 <临时目录>/result.json;KEEP=1 留下临时目录。
 */
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const ROOT = path.resolve(__dirname, '..')
const ENGINE = path.resolve(ROOT, '../tangu-agent/dist/standalone/main.js')
const PLUGIN = 'demo-shop'
const AUTO_ID = 'auto-0001'
const SECRET_RULE = 'w-secret01'
const SECRET = 'sk-test-SENTINEL-0000'
const MIXED_SECRET = 'MIXED-SENTINEL-1111'
const SENSITIVE_PATHS = ['cond.path', 'cond.equals', 'cond.where[0].value', 'actions[0].args.auth.apiKey', 'actions[0].args.file', 'actions[0].args.out', 'actions[0].args.tag', 'actions[1].agentSlug', 'actions[2].path', 'actions[2].cells.note']
const PLUGIN_ID = 'plugin-0001'
const KEEP = process.env.KEEP === '1'
const T = '2026-12-01T08:00:00.000Z'

const checks = []
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const waitFor = async (fn, timeout = 15000, step = 300) => {
  const end = Date.now() + timeout
  for (;;) {
    try { if (await fn()) return true } catch { /* 再等 */ }
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, step))
  }
}

const PROMPT = 'Read today\'s calendar and open todos.\nWrite a short morning brief about {{param.topic}}: top three priorities first, then meetings with times.\nKeep it under 200 words.'
const TEMPLATE = {
  formatVersion: 1,
  name: { zh: '每日晨报', en: 'Daily briefing' },
  description: { zh: '每天早上整理一份晨报', en: 'A short brief every morning' },
  params: [
    { key: 'topic', type: 'text', name: { zh: '关注什么', en: 'Topic' } },
    { key: 'at', type: 'text', name: { zh: '几点', en: 'Time' }, default: '08:00' },
  ],
  requiresPlugins: [{ id: PLUGIN, name: { zh: '示例商店', en: 'Demo shop' } }],
  rule: { cond_type: 'daily_at', time: '{{param.at}}', actions: [{ type: 'agent_run', agentSlug: 'xyra', prompt: PROMPT }] },
}
let REV = '' // 真模板的内容指纹(引擎同一个算法),main 里算
const card = (over) => ({ source: 'zip', summary: '', author: 'Demo', downloads: 3, latestTag: null, iconUrl: null, tags: [], createdAt: T, updatedAt: T, ...over })
const AUTO_CARD = card({ id: AUTO_ID, type: 'automation', name: '每日晨报', summary: '每天早上整理一份晨报', installSlug: 'daily-briefing', latestVersion: '1.0.0', requiresPlugins: TEMPLATE.requiresPlugins })
const PLUGIN_CARD = card({ id: PLUGIN_ID, type: 'amadeus-plugin', name: '示例商店', summary: '一个只带自动化模板的示例插件', installSlug: PLUGIN, latestVersion: '1.0.0' })
const AUTO_DETAIL = {
  ...AUTO_CARD, readme: '', description: '每天早上把今天的日程和待办整理成一份晨报。', githubRepoUrl: null, npmPackage: null,
  // when / steps:服务端用同一份校验结构生成的审核摘要(详情流程以它为准)
  automation: { template: TEMPLATE, rev: REV, does: ['agent_run'], needsReview: true, params: TEMPLATE.params, requiresPlugins: TEMPLATE.requiresPlugins, trigger: 'daily_at',
    when: { type: 'daily_at', time: '{{param.at}}' }, steps: TEMPLATE.rule.actions },
}
const PLUGIN_DETAIL = {
  ...PLUGIN_CARD, readme: '', description: '一个只带自动化模板的示例插件。', githubRepoUrl: null, npmPackage: null,
  includesAutomations: [
    { key: 'restock-reminder', name: { zh: '补货提醒', en: 'Restock reminder' }, description: { zh: '每小时提醒看一眼库存', en: 'Remind me to check stock every hour' }, needsReview: false, valid: true },
    { key: 'order-review', name: { zh: '整理今天的订单', en: 'Summarize today\'s orders' }, description: { zh: '每小时让助手整理一次订单', en: 'Ask the assistant every hour' }, needsReview: true, valid: true },
  ],
}

/** 桩商店:按约定,不带 type 的列表只有在 kinds 里认了 automation 才带自动化条目。 */
function startStore(log) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    const p = u.pathname
    log.push(`${req.method} ${p}${u.search}`)
    let body = {}, code = 200
    const kinds = (u.searchParams.get('kinds') || '').split(',')
    const type = u.searchParams.get('type')
    if (p === '/api/market/items') {
      const all = [AUTO_CARD, PLUGIN_CARD].filter((c) => c.type !== 'automation' || kinds.includes('automation') || type === 'automation')
      body = { items: type ? all.filter((c) => c.type === type) : all }
    } else if (p === `/api/market/items/${AUTO_ID}`) body = AUTO_DETAIL
    else if (p === `/api/market/items/${PLUGIN_ID}`) body = PLUGIN_DETAIL
    else if (p === `/api/market/items/${AUTO_ID}/install`) { // 同服务端:没声明认识自动化的老客户端要升级
      if (kinds.includes('automation')) body = { ok: true }
      else { code = 400; body = { detail: 'Update Forsion to add this automation', error: 'market_client_outdated' } }
    }
    else if (/\/(comments|versions)$/.test(p)) body = { items: [], comments: [], versions: [], total: 0 }
    else { code = 401; body = { detail: 'signed out' } }
    res.writeHead(code, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  })
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)))
}

function writeFixture(tmp, cloudUrl) {
  const forsion = path.join(tmp, 'forsion')
  const home = path.join(forsion, 'tangu')
  const plugins = path.join(forsion, 'plugins')
  const ws = path.join(tmp, 'workspace')
  const vault = path.join(ws, 'vault')
  const userdata = path.join(tmp, 'userdata')
  for (const d of [home, plugins, vault, userdata, `${userdata}-dev`]) fs.mkdirSync(d, { recursive: true })
  const pdir = path.join(plugins, PLUGIN) // 条目要的插件已经装着(不走下载补前置)
  fs.mkdirSync(pdir, { recursive: true })
  fs.writeFileSync(path.join(pdir, 'manifest.json'), JSON.stringify({ id: PLUGIN, name: 'Demo shop', version: '1.0.0', apiVersion: 1, main: 'main.js', description: 'Test fixture.' }))
  fs.writeFileSync(path.join(pdir, 'main.js'), '// demo-shop: no code\n')
  // 一条停着的、绑了库的本机规则:工具参数里有假密钥和本机路径(两处混着运行时占位符),条件和表数据里有人名 / 邮箱(M5d 看导出有没有漏)
  fs.mkdirSync(path.dirname(rulesFile(home)), { recursive: true })
  fs.writeFileSync(rulesFile(home), JSON.stringify([{
    id: SECRET_RULE, desc: 'Order follow-up', enabled: false, createdAt: T,
    cond: { type: 'db_changed', path: 'Orders/Orders.db', vault, event: 'cell_changed', columnId: 'status', equals: 'Paid by Alice', where: [{ column: 'owner', op: 'eq', value: 'alice@example.com' }] },
    actions: [
      { type: 'tool_call', tool: 'demo_restock', args: { auth: { apiKey: SECRET }, file: '/Users/someone/private/notes.md', out: '/Users/someone/private/{{row.name}}.md', tag: `${MIXED_SECRET} {{row.id}}`, qty: 3 } },
      { type: 'send_message', agentSlug: 'xyra', delivery: 'inbox', source: 'fixed', body: 'A paid order needs a follow-up.' },
      { type: 'db_row_add', path: 'Orders/Log.db', cells: { note: 'VIP customer Alice Zhang' } },
    ],
  }], null, 2))
  for (const d of [userdata, `${userdata}-dev`]) {
    fs.writeFileSync(path.join(d, 'tangu-desktop-config.json'), JSON.stringify({
      mode: 'managed', sandbox: 'none', browserEnabled: false, unitHostEnabled: false, defaultWorkspaceDir: ws, cloudUrl,
    }))
    fs.writeFileSync(path.join(d, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }))
  }
  return { home, ws, vault, userdata }
}

function assertFreshBuild() {
  for (const f of [ENGINE, path.join(ROOT, 'out', 'main'), path.join(ROOT, 'out', 'renderer')]) if (!fs.existsSync(f)) throw new Error(`missing ${f}: build tangu-agent and desktop first`)
  const newest = (dir) => {
    let t = 0
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules') t = Math.max(t, newest(p)) } else t = Math.max(t, fs.statSync(p).mtimeMs)
    }
    return t
  }
  const src = Math.max(newest(path.join(ROOT, 'frontend', 'src', 'views', 'automation')), newest(path.join(ROOT, 'frontend', 'src', 'components')))
  if (newest(path.join(ROOT, 'out', 'renderer')) < src) throw new Error('out/renderer is older than frontend sources: run `npm run build` first')
}

const rulesFile = (home) => path.join(home, 'agents', 'muse', 'triggers.json')
function rulesRaw(home, lenient = false) {
  try { return fs.readFileSync(rulesFile(home), 'utf8') } catch (e) { if (lenient && e?.code === 'ENOENT') return ''; throw e }
}
function marketRules(home) {
  const j = JSON.parse(rulesRaw(home))
  const list = Array.isArray(j) ? j : j?.triggers
  if (!Array.isArray(list)) throw new Error('triggers.json: unexpected shape')
  return list.filter((r) => r.origin?.kind === 'market')
}
const brief = (r) => r ? JSON.stringify({ id: r.id, on: r.enabled, origin: r.origin, cond: r.cond, actions: r.actions }) : 'none'

async function setTheme(app, win, mode) {
  await app.evaluate(({ nativeTheme }, m) => { nativeTheme.themeSource = m }, mode)
  await win.evaluate((m) => { localStorage.setItem('forsion_theme_pref', m); localStorage.setItem('forsion_glass', 'off') }, mode)
  await win.emulateMedia({ colorScheme: mode })
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.waitForSelector('#root', { timeout: 60000 })
}
async function openStore(app, win) {
  for (const p of app.windows()) if (p.url().includes('window=floating')) await p.close().catch(() => {})
  await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'market', title: '商店', builtin: 'market', params: { n: Date.now() } }))
  let mk
  await waitFor(async () => { mk = app.windows().find((p) => p.url().includes('id=market')); return !!mk }, 10000)
  if (!mk) throw new Error('store window missing')
  mk.on('dialog', (d) => { void d.accept() })
  await mk.waitForSelector('[data-market-nav="automation"]', { timeout: 30000 })
  return mk
}
async function openDetail(mk, id) {
  await mk.locator('[data-market-nav="automation"]').click()
  if (id === PLUGIN_ID) await mk.locator('[data-market-nav="plugin"]').click()
  await mk.locator(`[data-list-id="${id}"] .mk-card-title`).click()
  await mk.waitForSelector('.mk-detail-hero', { timeout: 15000 })
}
/** 浮窗截图(主进程 capturePage:浮窗是独立的 BrowserWindow)。 */
async function shootStore(app, dir, name) {
  fs.mkdirSync(dir, { recursive: true })
  const b64 = await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('id=market'))
    return w ? (await w.webContents.capturePage()).toPNG().toString('base64') : ''
  })
  if (b64) fs.writeFileSync(path.join(dir, `${name}.png`), Buffer.from(b64, 'base64'))
}
async function shoot(page, dir, name) {
  fs.mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: path.join(dir, `${name}.png`) }).catch(() => {})
}
const RUNTIME_KEYS = ['id', 'enabled', 'origin', 'rev', 'edited', 'createdAt', 'updatedAt', 'lastFiredAt', 'lastFired', 'disabledBy', 'disabledReason', 'pausedByPlugin', 'observe', 'notice', 'vault', 'firedCount']
function keysDeep(v, out = new Set()) {
  if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out))
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); keysDeep(x, out) }
  return out
}

async function main() {
  assertFreshBuild()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'market-automation-'))
  // 期望的指纹 = 引擎对这份真模板算出来的(服务端同一个算法):条目详情回这个,存下的规则也该记这个
  process.env.TANGU_HOME = path.join(tmp, 'rev-probe')
  const { templateRev } = await import(require('url').pathToFileURL(path.resolve(ROOT, '../tangu-agent/dist/plugins/automationTemplates.js')).href)
  REV = templateRev(TEMPLATE)
  AUTO_DETAIL.automation.rev = REV
  const storeLog = []
  const store = await startStore(storeLog)
  const fx = writeFixture(tmp, `http://127.0.0.1:${store.address().port}`)
  const SHOTS = process.env.SHOTS || path.join(tmp, 'shots')
  console.log('临时目录', tmp)
  let app
  const errors = []
  try {
    const env = { ...process.env, TANGU_HOME: fx.home, FORSION_WORKSPACE_DIR: fx.ws, TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1' }
    delete env.ELECTRON_RENDERER_URL
    env.TANGU_CLOUD_URL = `http://127.0.0.1:${store.address().port}`
    app = await electron.launch({ args: [`--user-data-dir=${fx.userdata}`, '--lang=zh-CN', '--use-mock-keychain', ROOT], cwd: ROOT, env })
    const win = await app.firstWindow({ timeout: 60000 })
    win.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    win.on('dialog', (d) => { void d.accept() })
    await win.waitForSelector('#root', { timeout: 60000 })
    await win.setViewportSize({ width: 1280, height: 820 }).catch(() => {})
    await setTheme(app, win, 'light')
    await skipOnboarding(win)

    // M0 列表筛选
    let mk = await openStore(app, win)
    await mk.locator('[data-market-nav="automation"]').click()
    await mk.waitForSelector(`[data-list-id="${AUTO_ID}"]`, { timeout: 20000 })
    // 每一次列表请求的查询参数逐个核(整组键,不多不少):商店列表 = include=storefront + kinds=automation + review=v1(+ 筛选时 type);
    // 插件自动更新的目录读只带 review=v1(它只管已装插件的更新,不该带 kinds / type)
    const listQs = storeLog.filter((l) => l.startsWith('GET /api/market/items?')).map((l) => new URLSearchParams(l.slice(l.indexOf('?') + 1)))
    const keysOf = (q) => [...q.keys()].sort().join(',')
    const storeList = (q) => keysOf(q) === (q.has('type') ? 'include,kinds,review,type' : 'include,kinds,review') && q.get('include') === 'storefront' && q.get('kinds') === 'automation' && q.get('review') === 'v1'
    const updaterList = (q) => keysOf(q) === 'review' && q.get('review') === 'v1'
    const badList = listQs.filter((q) => !storeList(q) && !updaterList(q)).map((q) => q.toString())
    const m0 = {
      auto: await mk.locator(`[data-list-id="${AUTO_ID}"]`).count(),
      plugin: await mk.locator(`[data-list-id="${PLUGIN_ID}"]`).count(),
      btn: (await mk.locator(`[data-list-id="${AUTO_ID}"] [data-market-install]`).textContent().catch(() => '')).trim(),
      lists: listQs.length, badList,
      typed: listQs.some((q) => q.get('type') === 'automation'),
    }
    check('M0 左栏「自动化」只列自动化那条,行尾「添加」;每次列表请求的查询参数整组核对(商店列表 include / kinds=automation / review,筛选那次 type=automation;自动更新只带 review)',
      m0.auto === 1 && m0.plugin === 0 && m0.btn === '添加' && m0.lists > 0 && badList.length === 0 && m0.typed, JSON.stringify(m0))

    // M1 详情:流程、提示词全文、事实
    await openDetail(mk, AUTO_ID)
    await mk.waitForSelector('[data-market-flow]', { timeout: 15000 })
    const m1 = {
      kind: (await mk.locator('.mk-detail-kind').textContent()).trim(),
      main: (await mk.locator('.mk-detail-actions [data-market-install]').first().textContent()).trim(),
      tags: await mk.locator('[data-market-flow] .mk-auto-tag').allTextContents(),
      prompt: await mk.locator('[data-market-flow-part="prompt"]').first().textContent(),
      review: await mk.locator('[data-market-needs-review]').count(),
      facts: await mk.locator('[data-market-auto-fact]').allTextContents(),
    }
    const fullPrompt = PROMPT.replace('{{param.topic}}', '‹关注什么›')
    check('M1 详情:hero「自动化」、主按钮「添加到自动化」、流程按服务端 when / steps 照实画(当 / 就,唯一一步是 Agent 运行、不画「发到收件箱」)、「需要你过目」标记、提示词全文、事实栏会做 / 需要 / 添加时要填',
      m1.kind === '自动化' && m1.main === '添加到自动化' && m1.tags.join(',') === '当,就' && m1.prompt === fullPrompt && m1.review === 1
        && m1.facts.length === 3 && /会做/.test(m1.facts[0]) && /示例商店/.test(m1.facts[1]) && /1 项 · 关注什么/.test(m1.facts[2]), JSON.stringify(m1))
    await shootStore(app, SHOTS, 'store-detail-light')

    // M2 添加 → 草稿,存之前不写盘、保存挡着
    const before = rulesRaw(fx.home, true)
    const installsBefore = storeLog.filter((l) => l.startsWith(`GET /api/market/items/${AUTO_ID}/install`)).length
    await mk.locator('.mk-detail-actions [data-market-install]').first().click()
    const head = await win.waitForSelector('[data-template-origin]', { timeout: 20000 }).then((h) => h.textContent(), () => null)
    await new Promise((res) => setTimeout(res, 800)) // 草稿开出来后再等一拍,确认没有顺手写盘
    const save = win.locator('[data-auto-builder-save]')
    const m2 = {
      head, unchanged: rulesRaw(fx.home, true) === before,
      counted: storeLog.filter((l) => l.startsWith(`GET /api/market/items/${AUTO_ID}/install`)).length - installsBefore,
      blocked: await save.isDisabled(),
      slots: await win.locator('[data-market-slot]').evaluateAll((els) => els.map((e) => e.getAttribute('data-market-slot'))),
    }
    const inst = storeLog.filter((l) => l.startsWith(`GET /api/market/items/${AUTO_ID}/install`)).map((l) => new URLSearchParams(l.slice(l.indexOf('?') + 1)))
    m2.installQs = inst.map((q) => q.toString())
    const instOk = inst.length === 1 && [...inst[0].keys()].sort().join(',') === 'appVersion,identity,kinds,platform,review'
      && inst[0].get('identity') === 'uuid-v1' && inst[0].get('kinds') === 'automation' && inst[0].get('review') === 'v1' && !!inst[0].get('appVersion') && !!inst[0].get('platform')
    check('M2 添加 → 记一次下载(identity / kinds=automation / appVersion / platform 都带)、主窗开出草稿(「来自商店 · 每日晨报」),存之前规则文件一字不变,还有一项没填时保存挡着、「添加时要填」列出 topic',
      /来自商店 · 每日晨报/.test(head || '') && m2.unchanged && m2.counted === 1 && instOk && m2.blocked && m2.slots.join(',') === 'topic', JSON.stringify(m2))
    await shoot(win, SHOTS, 'builder-draft-light')

    // M3 填完存下
    // 「添加时要填」一处填,填进去 = 代入草稿里 topic 的每一处后原地重开
    await win.locator('[data-market-slot="topic"] input').fill('the team')
    await win.locator('[data-market-slots-apply]').click()
    await waitFor(async () => (await win.locator('[data-market-slots]').count()) === 0, 5000)
    const filled = PROMPT.replace('{{param.topic}}', 'the team')
    await waitFor(async () => await win.locator('[data-auto-builder-save]').isEnabled(), 5000)
    await win.locator('[data-auto-builder-save]').click()
    const ok = await waitFor(() => marketRules(fx.home).length === 1, 20000)
    const r = ok ? marketRules(fx.home)[0] : null
    check('M3 在「添加时要填」里填完存下 → 恰好一条 origin.kind=market 的 w- 规则,条目 / 版本对得上、rev = 真模板的指纹,提示词是填过的',
      ok && /^w-/.test(r?.id || '') && r.origin.itemId === AUTO_ID && r.origin.version === '1.0.0' && r.origin.rev === REV && r.origin.params?.topic === 'the team'
        && r.origin.params?.at === '08:00' && r.cond?.type === 'daily_at' && r.cond.time === '08:00' && r.actions?.[0]?.prompt === filled, brief(r))
    mk = await openStore(app, win)
    await mk.locator('[data-market-nav="automation"]').click()
    const added = await waitFor(async () => (await mk.locator(`[data-list-id="${AUTO_ID}"] [data-market-install]`).getAttribute('data-install-state')) === 'added', 15000)
    check('M3 商店里这条变成「已添加」', added, (await mk.locator(`[data-list-id="${AUTO_ID}"] [data-market-install]`).textContent().catch(() => '')).trim())

    // M4 插件详情的「包含的自动化」
    await openDetail(mk, PLUGIN_ID)
    await mk.waitForSelector('[data-market-included-automations]', { timeout: 15000 })
    const m4 = {
      fact: await mk.locator('[data-market-includes-fact]').textContent().catch(() => ''),
      rows: await mk.locator('[data-market-included-automation]').count(),
      title: await mk.locator('[data-market-included-automations] .mk-detail-section-title').textContent().catch(() => ''),
    }
    check('M4 插件详情:事实栏「包含 · 2 条自动化」,概览下「包含的自动化」两行、标题旁「装上后默认关闭」',
      /包含/.test(m4.fact) && /2 条自动化/.test(m4.fact) && m4.rows === 2 && /包含的自动化/.test(m4.title) && /装上后默认关闭/.test(m4.title), JSON.stringify(m4))
    await shootStore(app, SHOTS, 'store-plugin-light')

    // M5 自动化详情:来源;发布到商店 → 导出包里没有运行态和库
    await mk.evaluate((id) => window.tangu.requestMainAction('open-automation-rule', id), r?.id)
    await win.waitForSelector('[data-rule-origin="market"]', { state: 'attached', timeout: 20000 })
    await win.evaluate(() => { for (const d of document.querySelectorAll('details.auto-properties')) d.open = true })
    const origin = await win.locator('[data-rule-origin="market"]').textContent({ timeout: 10000 }).catch(() => '')
    await waitFor(async () => /每日晨报/.test(await win.locator('[data-rule-origin="market"]').textContent()), 10000)
    const origin2 = await win.locator('[data-rule-origin="market"]').textContent().catch(() => origin)
    check('M5a 自动化详情写「来源：商店 · 每日晨报」', /来源/.test(origin2) && /商店 · 每日晨报/.test(origin2), origin2)
    // 系统保存框换成桩:先「取消」,再存到临时目录(主进程 dialog 模块上换,渲染层照常走 IPC)
    const zipOut = path.join(tmp, 'out', 'export.automation.zip')
    fs.mkdirSync(path.dirname(zipOut), { recursive: true })
    const stubSave = (canceled) => app.evaluate(({ dialog }, a) => {
      globalThis.__saveCalls = globalThis.__saveCalls || []
      dialog.showSaveDialog = async (...args) => { const o = args[args.length - 1]; globalThis.__saveCalls.push(o?.defaultPath || ''); return a.canceled ? { canceled: true } : { canceled: false, filePath: a.file } }
    }, { canceled, file: zipOut })
    await stubSave(true)
    await win.locator('.auto-card-head [aria-haspopup="menu"]').first().click()
    await win.locator('.capability-menu [role="menuitem"]', { hasText: '发布到商店' }).click()
    await win.waitForSelector('[data-publish-dialog] [data-publish-field="name"]', { timeout: 20000 })
    await waitFor(async () => (await win.locator('[data-publish-dialog] [data-publish-param]').count()) > 0, 10000) // 导出结果回来、参数表画出
    const pubInputs = await win.locator('[data-publish-dialog] [data-publish-field="name"] input, [data-publish-dialog] [data-publish-field="description"] input, [data-publish-dialog] [data-publish-param] input:not([type="radio"])').all()
    for (const input of pubInputs) if (!(await input.inputValue()).trim()) await input.fill('Morning brief')
    await waitFor(async () => await win.locator('[data-publish-save]').isEnabled(), 5000)
    const pubState = await win.evaluate(() => ({ // 失败时说清卡在哪:弹窗里写了什么、保存可不可点、输入框数
      text: (document.querySelector('[data-publish-dialog]')?.textContent || '').slice(0, 300),
      save: !document.querySelector('[data-publish-save]')?.disabled,
      inputs: document.querySelectorAll('[data-publish-dialog] input').length,
    }))
    await win.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished))).catch(() => {}) // 等弹窗淡入完再拍
    await shoot(win, SHOTS, 'publish-dialog-light')
    await win.locator('[data-publish-save]').click()
    await waitFor(() => app.evaluate(() => (globalThis.__saveCalls || []).length > 0), 10000)
    await new Promise((res) => setTimeout(res, 600))
    const afterCancel = { open: await win.locator('[data-publish-dialog]').count(), file: fs.existsSync(zipOut), calls: await app.evaluate(() => globalThis.__saveCalls || []) }
    check('M5e 系统保存框点了取消:弹窗留着、没写文件、没去投稿页', afterCancel.open === 1 && !afterCancel.file, JSON.stringify(afterCancel))
    await stubSave(false)
    await win.locator('[data-publish-save]').click()
    await waitFor(() => fs.existsSync(zipOut), 10000)
    const zipName = (await app.evaluate(() => globalThis.__saveCalls || [])).pop() || ''
    const zipB64 = fs.existsSync(zipOut) ? fs.readFileSync(zipOut).toString('base64') : ''
    let tpl = null, files = []
    if (zipB64) {
      const JSZip = require('jszip')
      const zip = await JSZip.loadAsync(Buffer.from(zipB64, 'base64'))
      files = Object.keys(zip.files)
      tpl = JSON.parse(await zip.file('automation.json').async('string'))
    }
    const keys = tpl ? [...keysDeep(tpl)] : []
    const leaked = keys.filter((k) => RUNTIME_KEYS.includes(k))
    const raw = tpl ? JSON.stringify(tpl) : ''
    check('M5b「发布到商店」→ 存出 <名称>.automation.zip,automation.json 是模板格式,没有运行态、没有库(vault)',
      /\.automation\.zip$/.test(zipName || '') && files.includes('automation.json') && tpl?.formatVersion === 1 && !!tpl.rule && leaked.length === 0 && !raw.includes(fx.vault),
      JSON.stringify({ zipName, files, leaked, rule: tpl?.rule, ...(tpl ? {} : { pubState }) }))
    let submitOn = false // 存完要把(已开着的)商店换到投稿页
    await waitFor(async () => {
      const page = app.windows().find((p) => p.url().includes('id=market'))
      submitOn = !!page && /\bactive\b/.test((await page.locator('[data-market-nav="submit"]').getAttribute('class').catch(() => '')) || '')
      return submitOn
    }, 15000)
    check('M5c 存完商店(已开着)换到投稿页', submitOn, String(submitOn))

    // M5d 绑了库、带本机路径和假密钥的规则:导出的完整内容里没有私密值,每一处都列成参数位
    const mkNow = app.windows().find((p) => p.url().includes('id=market'))
    await (mkNow || win).evaluate((id) => window.tangu.requestMainAction('open-automation-rule', id), SECRET_RULE)
    await win.waitForSelector(`[data-rule-id="${SECRET_RULE}"], .auto-card-head`, { state: 'attached', timeout: 20000 }).catch(() => {})
    await waitFor(async () => /Order follow-up/.test(await win.locator('.auto-card-head').first().textContent().catch(() => '')), 15000)
    await win.locator('.auto-card-head [aria-haspopup="menu"]').first().click()
    await win.locator('.capability-menu [role="menuitem"]', { hasText: '发布到商店' }).click()
    await win.waitForSelector('[data-publish-dialog] [data-publish-json]', { timeout: 20000 })
    const pub = await win.evaluate(() => ({
      json: document.querySelector('[data-publish-json]')?.textContent || '',
      was: [...document.querySelectorAll('[data-publish-was]')].map((e) => e.getAttribute('data-publish-was')),
      error: document.querySelector('[data-publish-error]')?.textContent || '',
      runtime: [...document.querySelectorAll('[data-publish-runtime]')].map((e) => e.getAttribute('data-publish-runtime')),
      leafEditable: ['actions.0.args.out', 'actions.0.args.tag', 'actions.2.cells.note'].every((p) => { const el = document.querySelector(`[data-publish-text="${p}"] input`); return !!el && !el.disabled && !el.readOnly }),
      tooMany: !!document.querySelector('[data-publish-problem="params"]'),
    }))
    let mixedArgs = {}
    try { mixedArgs = JSON.parse(pub.json).rule.actions[0].args } catch { /* 下面判失败 */ }
    const mixedOk = /^\{\{param\.\w+\}\}\{\{row\.name\}\}\.md$/.test(mixedArgs.out || '') && /^\{\{param\.\w+\}\} \{\{row\.id\}\}$/.test(mixedArgs.tag || '')
    const leaks = [SECRET, MIXED_SECRET, fx.vault, 'Orders/', '/Users/someone', 'Paid by Alice', 'alice@example.com', 'Alice Zhang', '"xyra"'].filter((x) => pub.json.includes(x))
    const missingSlots = SENSITIVE_PATHS.filter((p) => !pub.was.includes(p))
    await win.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished))).catch(() => {})
    await shoot(win, SHOTS, 'publish-dialog-sensitive-light')
    check('M5d 绑库、带本机路径和假密钥的规则:导出完整内容里没有私密值,每一处敏感路径都列成参数位(看得到原值);混合叶子里本机路径前缀和哨兵换成参数位、{{row.x}} 留着并标出,工具参数 / 格可改;参数位超过 8 个时提示改回固定值',
      !pub.error && pub.json.length > 0 && leaks.length === 0 && missingSlots.length === 0 && mixedOk && pub.runtime.includes('actions.0.args.out') && pub.runtime.includes('actions.0.args.tag') && pub.leafEditable && pub.tooMany,
      JSON.stringify({ leaks, missingSlots, mixed: { out: mixedArgs.out, tag: mixedArgs.tag }, runtime: pub.runtime, leafEditable: pub.leafEditable, tooMany: pub.tooMany, error: pub.error }))
    await win.locator('[data-publish-dialog] .dialog-actions .dialog-btn', { hasText: '取消' }).click().catch(() => {})

    // 深色:商店自动化详情
    await setTheme(app, win, 'dark')
    mk = await openStore(app, win)
    await openDetail(mk, AUTO_ID)
    await mk.waitForSelector('[data-market-flow]', { timeout: 15000 })
    await shootStore(app, SHOTS, 'store-detail-dark')
    check('M9 主窗口没有页面报错', errors.length === 0, errors.slice(0, 3).join(' | '))
  } catch (e) {
    check('MX 台架没跑完', false, String(e?.stack || e).slice(0, 600))
  } finally {
    if (app) await app.close().catch(() => {})
    store.close()
    const failed = checks.filter((c) => !c.ok)
    fs.writeFileSync(path.join(tmp, 'result.json'), JSON.stringify({ checks, failed: failed.length, storeLog }, null, 2))
    console.log(`\n${checks.length - failed.length}/${checks.length} 通过${failed.length ? `;没过:${failed.map((c) => c.name.split(' ')[0]).join(', ')}` : ''}`)
    console.log('截图', SHOTS)
    if (!KEEP && !failed.length && !process.env.SHOTS) fs.rmSync(tmp, { recursive: true, force: true })
    process.exitCode = failed.length || !checks.length ? 1 : 0
  }
}
main()
