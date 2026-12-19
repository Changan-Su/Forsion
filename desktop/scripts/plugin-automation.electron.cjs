/**
 * 插件随包自动化模板接界面(插件附带自动化第 2 步)的真窗口检查 —— `npm run check:plugin-automation`。
 * 先构建两边:`(cd ../tangu-agent && npm run build) && npm run build`(跑的是 out/,不连 vite;构建比源码旧就直接报错,不测旧码)。
 *
 * 真 Electron(out/)× 本机托管的真引擎(mode managed,跑 ../tangu-agent/dist)× 临时 TANGU_HOME / user-data-dir / 工作区
 * (不改 HOME,带 --use-mock-keychain;不碰 ~/.forsion 和 ~/.forsion-dev;沙箱、浏览器、Unit 都关着)。
 * 夹具 = 界面插件 demo-shop(没有别的设置),automations/ 里四份模板:
 *   restock-reminder 直接能开 / low-stock 要填参数(安全线,没有缺省)/ order-review 要过目(agent_run)/ nightly-check 直接能开。
 * 规则文件除 P0 外一律严格读:读不到、解析不了就算失败(不当空)。
 * 依次:
 *   P0 设置左栏列出 demo-shop,设置页「自动化」组都关着,过目行没有开关,规则文件里没有它的规则;
 *   P1 开第一行 → 规则文件恰好一条 plugin:demo-shop:restock-reminder,内容 = 模板;关掉再开 → 同一条(id / 建立时间 / 内容不变)、没被标成改过;
 *   P2 参数行:不填「打开」不可点,填了能开,origin 记下参数;
 *   P3 要过目的:主窗开出草稿(标题「来自 Demo shop · …」),存之前规则文件一字不变;存下 → 恰好一条带 origin 的 w- 规则、内容 = 模板、没标改过;
 *   P4 先摆出四种实例(开着的 / 用户先在设置里关掉的 / 停用期间存成暂停的 / 引擎停掉的),停用插件 → 只有开着的被标成「插件停的」;
 *      启用 → 只开回第一种,其余三种照旧关着,都没标改过;
 *   P5 用户在自动化里改了内容(经规则接口)→ 模板升版不盖,列表报有新版;详情有「来源」和「插件有新版」,「查看差异」原地展开;
 *      「换成新版」→ 规则换成新版、不再算改过。
 * 截图(设置页、详情,浅 / 深)写到 SHOTS 目录(缺省 = 临时目录下 shots/)。结果写到 <临时目录>/result.json;KEEP=1 留下临时目录。
 */
const { execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const { skipDisableReason } = require('./lib/disable-reason.cjs')

const ROOT = path.resolve(__dirname, '..')
const ENGINE = path.resolve(ROOT, '../tangu-agent/dist/standalone/main.js')
const PLUGIN = 'demo-shop'
const DIRECT = 'restock-reminder'
const PARAM = 'low-stock'
const REVIEW = 'order-review'
const LOOP = 'nightly-check'
const KEEP = process.env.KEEP === '1'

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

const TEMPLATES = {
  [DIRECT]: {
    formatVersion: 1,
    name: { zh: '补货提醒', en: 'Restock reminder' },
    description: { zh: '每小时提醒看一眼库存', en: 'Remind me to check stock every hour' },
    rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'notify', title: 'Check stock' }] },
  },
  [PARAM]: {
    formatVersion: 1,
    name: { zh: '库存低于安全线', en: 'Stock below safety level' },
    description: { zh: '低于 {{param.min}} 件时提醒', en: 'Notify below {{param.min}} items' },
    params: [{ key: 'min', type: 'number', name: { zh: '安全线', en: 'Safety level' } }],
    rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'notify', title: 'Below {{param.min}}' }] },
  },
  [REVIEW]: {
    formatVersion: 1,
    name: { zh: '整理今天的订单', en: 'Summarize today\'s orders' },
    description: { zh: '每小时让助手整理一次订单', en: 'Ask the assistant to summarize orders every hour' },
    rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'agent_run', agentSlug: 'xyra', prompt: 'Summarize today\'s orders.' }] },
  },
  [LOOP]: {
    formatVersion: 1,
    name: { zh: '夜间对账', en: 'Nightly check' },
    description: { zh: '每天提醒对一次账', en: 'Remind me to reconcile every day' },
    rule: { cond_type: 'every', interval: '1d', actions: [{ type: 'notify', title: 'Reconcile' }] },
  },
}
/** 升版后的直接模板:间隔和说明都变了。 */
const DIRECT_V2 = {
  ...TEMPLATES[DIRECT],
  description: { zh: '每两小时提醒看一眼库存', en: 'Remind me to check stock every two hours' },
  rule: { cond_type: 'every', interval: '2h', actions: [{ type: 'notify', title: 'Check stock (v2)' }] },
}

function writeFixture(tmp) {
  const forsion = path.join(tmp, 'forsion')
  const home = path.join(forsion, 'tangu') // 共享 plugins/ 在它旁边(引擎和桌面同一个算法)
  const plugins = path.join(forsion, 'plugins')
  const ws = path.join(tmp, 'workspace')
  const vault = path.join(ws, 'vault')
  const userdata = path.join(tmp, 'userdata')
  for (const d of [home, plugins, vault, userdata, `${userdata}-dev`]) fs.mkdirSync(d, { recursive: true })
  const pdir = path.join(plugins, PLUGIN)
  fs.mkdirSync(path.join(pdir, 'automations'), { recursive: true })
  fs.writeFileSync(path.join(pdir, 'manifest.json'), JSON.stringify({ id: PLUGIN, name: 'Demo shop', version: '1.0.0', apiVersion: 1, main: 'main.js', description: 'Test fixture: a plugin that only ships automation templates.' }))
  fs.writeFileSync(path.join(pdir, 'main.js'), '// demo-shop: no code, only automations/\n')
  for (const [key, body] of Object.entries(TEMPLATES)) fs.writeFileSync(path.join(pdir, 'automations', `${key}.json`), JSON.stringify(body, null, 2))
  for (const d of [userdata, `${userdata}-dev`]) {
    fs.writeFileSync(path.join(d, 'tangu-desktop-config.json'), JSON.stringify({
      mode: 'managed', sandbox: 'none', browserEnabled: false, unitHostEnabled: false, defaultWorkspaceDir: ws, cloudUrl: 'http://127.0.0.1:9',
    }))
    fs.writeFileSync(path.join(d, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }))
  }
  return { home, plugins, pdir, ws, userdata }
}

/** 构建比源码旧 = 测的是旧码:直接停。 */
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
  const built = newest(path.join(ROOT, 'out', 'renderer'))
  if (built < src) throw new Error('out/renderer is older than frontend sources: run `npm run build` first')
}

/** 这次起的引擎子进程(按 TANGU_HOME 认):端口和本机令牌(macOS 的 ps -E)。 */
function engineProc(home) {
  if (process.platform !== 'darwin') throw new Error('check:plugin-automation reads the engine child via `ps -E` (macOS only)')
  const out = execFileSync('ps', ['-E', '-ww', '-axo', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 << 20 })
  const homes = [...new Set([home, fs.realpathSync(home)])]
  let best = null
  for (const line of out.split('\n')) {
    if (!line.includes('dist/standalone/main.js') || !homes.some((h) => ` ${line} `.includes(` TANGU_HOME=${h} `))) continue
    const pid = Number(line.trim().split(/\s+/)[0])
    const port = Number(/ --port[= ](\d+)/.exec(line)?.[1])
    const token = / TANGU_LOCAL_TOKEN=(\S+)/.exec(line)?.[1]
    if (pid && port && token && (!best || pid > best.pid)) best = { pid, port, token }
  }
  return best
}
async function engine(home, p, body) {
  const e = engineProc(home)
  if (!e) return { status: 0 }
  try {
    const r = await fetch(`http://127.0.0.1:${e.port}${p}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${e.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15000),
    })
    let json = null
    try { json = await r.json() } catch { /* 不是 JSON */ }
    return { status: r.status, body: json }
  } catch {
    return { status: 0 }
  }
}
const listTemplates = async (home) => (await engine(home, `/agent/special/automation/plugin-templates?plugin=${PLUGIN}`)).body?.templates || null

/** 规则文件原文和里面 demo-shop 的规则。只有 P0(还没建过规则)传 lenient:文件不存在 = 空;
 *  其余一律严格:读不到、解析不了、形状不对都抛错(不当空;waitFor 里抛错 = 没等到)。 */
const rulesFile = (home) => path.join(home, 'agents', 'muse', 'triggers.json')
function rulesRaw(home, lenient = false) {
  try { return fs.readFileSync(rulesFile(home), 'utf8') } catch (e) { if (lenient && e?.code === 'ENOENT') return ''; throw e }
}
function rulesList(raw) {
  const j = JSON.parse(raw)
  const list = Array.isArray(j) ? j : j?.triggers
  if (!Array.isArray(list)) throw new Error('triggers.json: unexpected shape')
  return { j, list }
}
function ownRules(home, lenient = false) {
  const raw = rulesRaw(home, lenient)
  if (!raw && lenient) return []
  return rulesList(raw).list.filter((r) => r.origin?.plugin === PLUGIN || String(r.id).startsWith(`plugin:${PLUGIN}:`))
}
/** 模拟引擎自己停掉一条规则(循环保护):直接改规则文件,原子换名。 */
function engineDisable(home, id) {
  const { j, list } = rulesList(rulesRaw(home))
  const r = list.find((x) => x.id === id)
  if (!r) throw new Error(`rule ${id} missing`)
  Object.assign(r, { enabled: false, disabledBy: 'engine', disabledReason: 'Loop guard (fixture)' })
  delete r.pausedByPlugin
  fs.writeFileSync(`${rulesFile(home)}.tmp`, JSON.stringify(j, null, 2))
  fs.renameSync(`${rulesFile(home)}.tmp`, rulesFile(home))
}
const pausesOf = (home) => JSON.parse(fs.readFileSync(path.join(home, 'agents', 'muse', 'plugin-pauses.json'), 'utf8'))
const notifyTitles = (r) => (r?.actions || []).map((a) => `${a.type}:${a.title ?? a.prompt ?? ''}`).join('|')
const ruleOf = (home, key) => ownRules(home).find((r) => r.id === `plugin:${PLUGIN}:${key}`)
const brief = (r) => r ? JSON.stringify({ id: r.id, on: r.enabled, edited: r.edited, by: r.disabledBy, pp: r.pausedByPlugin, origin: r.origin && { key: r.origin.key, params: r.origin.params }, interval: r.cond?.interval, actions: r.actions }) : 'none'

async function openSettings(app, win) {
  for (const p of app.windows()) if (p.url().includes('window=floating')) await p.close().catch(() => {})
  await win.evaluate((tab) => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab, n: Date.now() } }), `fplugin:${PLUGIN}`)
  let fl
  await waitFor(async () => { fl = app.windows().find((p) => p.url().includes('window=floating')); return !!fl }, 10000)
  if (!fl) throw new Error('settings floating window missing')
  fl.on('dialog', (d) => { void d.accept() })
  await fl.waitForSelector(`[data-plugin-settings="${PLUGIN}"]`, { timeout: 30000 })
  return fl
}
const switchOf = (fl, key) => fl.locator(`[data-template-switch="${key}"]`)
const checked = async (loc) => (await loc.getAttribute('aria-checked')) === 'true' || await loc.isChecked().catch(() => false)

async function shoot(page, dir, name) {
  fs.mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: path.join(dir, `${name}.png`) }).catch(() => {})
}
async function setTheme(app, win, mode) {
  await app.evaluate(({ nativeTheme }, m) => { nativeTheme.themeSource = m }, mode)
  await win.evaluate((m) => { localStorage.setItem('forsion_theme_pref', m); localStorage.setItem('forsion_glass', 'off') }, mode)
  await win.emulateMedia({ colorScheme: mode })
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.waitForSelector('#root', { timeout: 60000 })
}
/** 主窗打开这条规则的详情,展开「属性」。 */
async function openRule(fl, win, id) {
  await fl.evaluate((rid) => window.tangu.requestMainAction('open-automation-rule', rid), id)
  await win.waitForSelector(`[data-rule-origin="${PLUGIN}"]`, { state: 'attached', timeout: 20000 })
  await win.evaluate(() => { for (const d of document.querySelectorAll('details.auto-properties')) d.open = true })
}

async function main() {
  assertFreshBuild()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-automation-'))
  const fx = writeFixture(tmp)
  const SHOTS = process.env.SHOTS || path.join(tmp, 'shots')
  console.log('临时目录', tmp)
  let app
  const errors = []
  try {
    const env = { ...process.env, TANGU_HOME: fx.home, FORSION_WORKSPACE_DIR: fx.ws, TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1' }
    delete env.ELECTRON_RENDERER_URL // 只测 out/,不连任何 vite
    app = await electron.launch({ args: [`--user-data-dir=${fx.userdata}`, '--lang=zh-CN', '--use-mock-keychain', ROOT], cwd: ROOT, env })
    const win = await app.firstWindow({ timeout: 60000 })
    win.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    win.on('dialog', (d) => { void d.accept() })
    await win.waitForSelector('#root', { timeout: 60000 })
    await win.setViewportSize({ width: 1280, height: 820 }).catch(() => {})
    await setTheme(app, win, 'light')
    await skipOnboarding(win)
    const up = await waitFor(async () => Array.isArray(await listTemplates(fx.home)), 90000, 500)
    if (!up) throw new Error('engine did not answer plugin-templates')

    // P0 缺省关
    let fl = await openSettings(app, win)
    const navListed = await fl.locator(`.settings-nav-subitem, [data-settings-tab="fplugin:${PLUGIN}"]`).filter({ hasText: 'Demo shop' }).count()
    await fl.waitForSelector(`[data-template-switch="${DIRECT}"]`, { timeout: 20000 })
    const p0 = {
      nav: navListed,
      direct: await checked(switchOf(fl, DIRECT)),
      loop: (await switchOf(fl, LOOP).count()) === 1 && !(await checked(switchOf(fl, LOOP))),
      paramSwitch: await switchOf(fl, PARAM).count(),
      paramSetup: await fl.locator(`[data-template-setup="${PARAM}"]`).count(),
      reviewSwitch: await switchOf(fl, REVIEW).count(),
      reviewSetup: await fl.locator(`[data-template-setup="${REVIEW}"]`).count(),
      rules: ownRules(fx.home, true).length,
    }
    check('P0 设置左栏列出插件;「自动化」组都关着(参数行 / 过目行没有开关、只给「设置…」),规则文件里没有它的规则',
      p0.nav > 0 && !p0.direct && p0.loop && p0.paramSwitch === 0 && p0.paramSetup === 1 && p0.reviewSwitch === 0 && p0.reviewSetup === 1 && p0.rules === 0, JSON.stringify(p0))

    // P1 开第一行;关掉再开 = 同一条、不算改过
    await switchOf(fl, DIRECT).click()
    let ok = await waitFor(() => ruleOf(fx.home, DIRECT)?.enabled === true, 15000)
    let r = ruleOf(fx.home, DIRECT)
    const first = r
    const directContent = (x) => JSON.stringify({ cond: x?.cond, actions: x?.actions })
    const viewLink = await fl.waitForSelector(`[data-setting-anchor="automation-template:${DIRECT}"] .plugin-automation-link`, { timeout: 10000 }).then(() => true, () => false)
    check('P1a 开第一行 → 规则文件恰好一条带 origin 的实例,内容 = 模板,行下出「在自动化里查看」',
      ok && ownRules(fx.home).length === 1 && r?.id === `plugin:${PLUGIN}:${DIRECT}` && r.origin?.kind === 'plugin-template' && r.origin.key === DIRECT && typeof r.origin.rev === 'string'
        && r.cond?.type === 'every' && r.cond.interval === '1h' && notifyTitles(r) === 'notify:Check stock' && viewLink, `${brief(r)} link=${viewLink}`)
    await switchOf(fl, DIRECT).click()
    ok = await waitFor(() => ruleOf(fx.home, DIRECT)?.enabled === false, 15000)
    await waitFor(async () => !(await checked(switchOf(fl, DIRECT))) && await switchOf(fl, DIRECT).isEnabled(), 10000)
    await switchOf(fl, DIRECT).click()
    ok = ok && await waitFor(() => ruleOf(fx.home, DIRECT)?.enabled === true, 15000)
    r = ruleOf(fx.home, DIRECT)
    check('P1b 关掉再开 → 同一条规则(id / 建立时间 / 内容不变)、没被标成改过',
      ok && ownRules(fx.home).length === 1 && r?.id === first?.id && r.createdAt === first?.createdAt && directContent(r) === directContent(first) && !r.edited, brief(r))

    // P2 参数行
    await fl.locator(`[data-template-setup="${PARAM}"]`).click()
    await fl.waitForSelector(`[data-template-params="${PARAM}"]`, { timeout: 10000 })
    const turnOn = fl.locator(`[data-template-turn-on="${PARAM}"]`)
    const disabledEmpty = await turnOn.isDisabled()
    await fl.locator(`[data-template-params="${PARAM}"] [data-template-param="min"]`).fill('5')
    const enabledFilled = await turnOn.isEnabled()
    await turnOn.click()
    ok = await waitFor(() => ruleOf(fx.home, PARAM)?.enabled === true, 15000)
    r = ruleOf(fx.home, PARAM)
    check('P2 参数行:没填「打开」不可点,填了能开,origin 记下参数', disabledEmpty && enabledFilled && ok && r?.origin?.params?.min === 5 && JSON.stringify(r.actions).includes('Below 5'),
      `${brief(r)} disabledEmpty=${disabledEmpty} enabledFilled=${enabledFilled}`)
    await fl.waitForSelector(`[data-template-switch="${PARAM}"]`, { timeout: 10000 }).catch(() => {})
    await shoot(fl, SHOTS, 'settings-light')

    // P3 要过目的:主窗开草稿,存之前规则文件不变
    const before = rulesRaw(fx.home)
    await fl.locator(`[data-template-setup="${REVIEW}"]`).click()
    const head = await win.waitForSelector('[data-template-origin]', { timeout: 20000 }).then((h) => h.textContent(), () => null)
    await new Promise((res) => setTimeout(res, 800)) // 草稿开出来后再等一拍,确认没有顺手写盘
    const unchanged = rulesRaw(fx.home) === before
    check('P3a 要过目的 → 主窗开出草稿(标题「来自 Demo shop · …」),存之前规则文件一字不变', !!head && /Demo shop/.test(head) && /订单|orders/i.test(head) && unchanged, JSON.stringify({ head, unchanged }))
    await win.locator('[data-auto-builder-save]').click()
    ok = await waitFor(() => ownRules(fx.home).some((x) => x.origin?.key === REVIEW), 20000)
    const reviews = ownRules(fx.home).filter((x) => x.origin?.key === REVIEW)
    const saved = reviews[0]
    const act = saved?.actions?.[0]
    check('P3b 存下 → 恰好一条带 origin 的 w- 规则(插件共三条),内容 = 模板,没标改过',
      ok && reviews.length === 1 && ownRules(fx.home).length === 3 && /^w-/.test(saved?.id || '') && !saved.edited && saved.enabled === true
        && saved.cond?.type === 'every' && saved.cond.interval === '1h' && saved.actions?.length === 1 && act?.type === 'agent_run' && act.prompt === 'Summarize today\'s orders.',
      brief(saved))

    // P4 四种实例:开着的(DIRECT)/ 用户先在设置里关掉的(PARAM)/ 停用期间存成暂停的(REVIEW)/ 引擎停掉的(LOOP)
    fl = await openSettings(app, win)
    await fl.waitForSelector(`[data-template-switch="${PARAM}"]`, { timeout: 20000 })
    await switchOf(fl, PARAM).click()
    ok = await waitFor(() => ruleOf(fx.home, PARAM)?.enabled === false, 15000)
    await waitFor(async () => await switchOf(fl, LOOP).isEnabled(), 10000)
    await switchOf(fl, LOOP).click()
    ok = ok && await waitFor(() => ruleOf(fx.home, LOOP)?.enabled === true, 15000)
    engineDisable(fx.home, `plugin:${PLUGIN}:${LOOP}`)
    const prep = [ruleOf(fx.home, DIRECT), ruleOf(fx.home, PARAM), ruleOf(fx.home, LOOP)]
    check('P4 摆好:开着的 / 用户关掉的 / 引擎停掉的',
      ok && prep[0]?.enabled === true && prep[1]?.enabled === false && prep[1].disabledBy === 'user' && prep[2]?.enabled === false && prep[2].disabledBy === 'engine',
      prep.map(brief).join(' | '))
    const pluginSwitch = fl.locator(`[data-plugin-settings="${PLUGIN}"] [data-plugin-switch]`).first()
    await pluginSwitch.click()
    await skipDisableReason(fl)
    const reviewId = saved?.id
    const byPlugin = () => ownRules(fx.home).filter((x) => x.pausedByPlugin).map((x) => x.id).sort().join(',')
    ok = await waitFor(() => { const rs = ownRules(fx.home); return rs.length === 4 && rs.every((x) => x.enabled === false) && byPlugin() === [`plugin:${PLUGIN}:${DIRECT}`, reviewId].sort().join(',') }, 30000, 500)
    const ledger = (() => { try { return pausesOf(fx.home).find((x) => x.plugin === PLUGIN) } catch (e) { return { error: String(e) } } })()
    check('P4a 停用插件 → 四条都关,只有原来开着的两条标成「插件停的」,暂停账记下带序号的一笔',
      ok && ledger?.paused === true && Number.isFinite(ledger.seq), `${ownRules(fx.home).map(brief).join(' | ')} ledger=${JSON.stringify(ledger)}`)
    // 停用期间用户把要过目那条原样存成暂停(构建器保存的同一接口):用户接管,不再算插件停的
    const rv = ownRules(fx.home).find((x) => x.id === reviewId)
    const keep = await engine(fx.home, '/agent/special/muse/triggers', {
      id: reviewId, actor: 'user', desc: rv.desc, cond_type: rv.cond.type, interval: rv.cond.interval, actions: rv.actions, enabled: false,
    })
    const rv2 = ownRules(fx.home).find((x) => x.id === reviewId)
    check('P4 停用期间存成暂停 → 仍关着、不再标插件停的、没标改过', keep.status === 200 && rv2?.enabled === false && !rv2.pausedByPlugin && !rv2.edited,
      `status=${keep.status} ${keep.status === 200 ? '' : JSON.stringify(keep.body)} ${brief(rv2)}`)
    const enableBtn = fl.locator(`[data-plugin-settings="${PLUGIN}"] [data-plugin-switch], [data-plugin-settings="${PLUGIN}"] .btn.primary`).first()
    await enableBtn.click()
    ok = await waitFor(() => ruleOf(fx.home, DIRECT)?.enabled === true, 30000, 500)
    await new Promise((res) => setTimeout(res, 800)) // 再等一拍,确认没有顺手把别的也开回来
    const after = { direct: ruleOf(fx.home, DIRECT), param: ruleOf(fx.home, PARAM), review: ownRules(fx.home).find((x) => x.id === reviewId), loop: ruleOf(fx.home, LOOP) }
    check('P4b 启用插件 → 只开回插件停的那条;用户关的 / 存成暂停的 / 引擎停的照旧关着;都没标改过、没有残留标记',
      ok && ownRules(fx.home).length === 4 && after.direct?.enabled === true
        && after.param?.enabled === false && after.param.disabledBy === 'user'
        && after.review?.enabled === false && after.loop?.enabled === false && after.loop.disabledBy === 'engine'
        && ownRules(fx.home).every((x) => !x.edited && !x.pausedByPlugin),
      Object.values(after).map(brief).join(' | '))

    // P5 用户改过 → 模板升版不盖
    const id = `plugin:${PLUGIN}:${DIRECT}`
    const edit = await engine(fx.home, '/agent/special/muse/triggers', { id, actor: 'user', desc: 'Check stock (mine)', cond_type: 'every', interval: '1h', actions: [{ type: 'notify', title: 'Check stock (mine)' }], enabled: true })
    r = ruleOf(fx.home, DIRECT)
    check('P5a 在自动化里改了内容 → 标成改过', edit.status === 200 && r?.edited === true, `status=${edit.status} ${edit.status === 200 ? '' : JSON.stringify(edit.body)} ${brief(r)}`)
    fs.writeFileSync(path.join(fx.pdir, 'automations', `${DIRECT}.json`), JSON.stringify(DIRECT_V2, null, 2))
    const list = await listTemplates(fx.home)
    const inst = list?.find((x) => x.key === DIRECT)?.instance
    r = ruleOf(fx.home, DIRECT)
    check('P5b 模板升版 → 不盖用户改的,列表报有新版', inst?.updateAvailable === true && inst?.edited === true && r?.cond?.interval === '1h' && JSON.stringify(r.actions).includes('(mine)'), `${JSON.stringify(inst)} ${brief(r)}`)

    fl = await openSettings(app, win)
    await openRule(fl, win, id)
    const facts = {
      origin: await win.locator(`[data-rule-origin="${PLUGIN}"]`).textContent().catch(() => null),
      update: await win.locator('[data-rule-update]').textContent({ timeout: 15000 }).catch(() => null),
    }
    await win.locator('[data-rule-diff-toggle]').click()
    facts.diff = await win.locator('[data-rule-diff]').textContent({ timeout: 10000 }).catch(() => null)
    check('P5c 详情:「来源 Demo shop」+「插件有新版 · 查看差异 换成新版」,查看差异原地列出新版说明',
      /Demo shop/.test(facts.origin || '') && /新版|new version/i.test(facts.update || '') && /两小时|two hours/.test(facts.diff || ''), JSON.stringify(facts))
    await win.locator('[data-rule-origin]').scrollIntoViewIfNeeded().catch(() => {})
    await shoot(win, SHOTS, 'detail-light')

    // 深色截图:详情、设置页
    if (fl) await fl.close().catch(() => {})
    await setTheme(app, win, 'dark')
    fl = await openSettings(app, win)
    await fl.waitForSelector(`[data-template-switch="${DIRECT}"]`, { timeout: 20000 }).catch(() => {})
    await shoot(fl, SHOTS, 'settings-dark')
    await openRule(fl, win, id)
    await win.locator('[data-rule-diff-toggle]').click().catch(() => {})
    await win.locator('[data-rule-origin]').scrollIntoViewIfNeeded().catch(() => {})
    await shoot(win, SHOTS, 'detail-dark')

    // 换成新版
    await win.locator('[data-rule-use-new]').click()
    ok = await waitFor(() => { const x = ruleOf(fx.home, DIRECT); return x?.cond?.interval === '2h' && !x.edited }, 15000)
    r = ruleOf(fx.home, DIRECT)
    check('P5d「换成新版」→ 规则换成新版、不再算改过', ok && JSON.stringify(r?.actions).includes('(v2)'), brief(r))
    check('P9 主窗口没有页面报错', errors.length === 0, errors.slice(0, 3).join(' | '))
  } catch (e) {
    check('PX 台架没跑完', false, String(e?.stack || e).slice(0, 600))
  } finally {
    if (app) await app.close().catch(() => {})
    const failed = checks.filter((c) => !c.ok)
    fs.writeFileSync(path.join(tmp, 'result.json'), JSON.stringify({ checks, failed: failed.length }, null, 2))
    console.log(`\n${checks.length - failed.length}/${checks.length} 通过${failed.length ? `;没过:${failed.map((c) => c.name.split(' ')[0]).join(', ')}` : ''}`)
    console.log('截图', SHOTS)
    if (!KEEP && !failed.length && !process.env.SHOTS) fs.rmSync(tmp, { recursive: true, force: true })
    process.exitCode = failed.length || !checks.length ? 1 : 0
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1 })
