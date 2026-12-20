/**
 * 拓展带自己的工具和技能(插件二次拓展第 5 期第 3 步)的真窗口故障注入 —— `npm run check:addon-engine`。
 * 先构建两边:`(cd ../tangu-agent && npm run build) && npm run build`。
 *
 * 真 Electron(out/)× 本机托管的真引擎(mode managed,跑 ../tangu-agent/dist)× 临时 TANGU_HOME / user-data-dir / 工作区
 * (不改 HOME,带 --use-mock-keychain;不碰 ~/.forsion 和 ~/.forsion-dev;沙箱、浏览器、Unit 都关着;窗口照台架惯例静默)。
 * 夹具 = tangu-agent/scripts/lib/addon-fixtures/engine-kit(第 5 步接着用):原插件 engine-kit-base + 拓展 engine-kit
 * (一件工具 engine_kit_lookup、一个技能 engine-kit-guide,minAppVersion = 宿主门槛)。
 * dev 构建的版本号低于门槛:起来后把应用版本设成门槛、重载窗口(只改这个进程的 app.getVersion())。
 *
 * 另放一个坏拓展 engine-kit-broken(tangu-plugins/ 里的入口文件不存在、没有技能):点了名也装不上,设置浮窗那一行要说「没装上」。
 * 台架从 Node 这一侧问引擎:按 TANGU_HOME 认出这次起的引擎子进程,读它的端口和本机令牌(macOS 的 ps -E;Windows 由预加载的
 * lib/engine-spawn-observer.cjs 在拉起时记下;都只认自己起的那个)。
 *
 * 配置里开着 pluginAddonsEnabled + pluginAddonEngineEnabled。依次:
 *   E0 起来 → 宿主点了名:引擎回报 nominated 里有 engine-kit,工具在 /agent/tools、技能在 /agent/skills;设置页那一行没有「没装上」,
 *      坏拓展那一行有(主窗口算的记录,浮窗读得到);
 *   E1 连续出错停住(熔断写的停住记录)→ 工具和技能都没了;重新启用 → 回来;
 *   E2 只跑原版 → 没了;关掉 → 回来;
 *   E3 停用原插件 → 没了;重新启用 → 回来;
 *   E4 引擎重启(换了一个进程,名单只在引擎内存里)→ 宿主重发,回来;
 *   E5 卸载拓展 → 没了,名单里也没有。
 * 清单不完整(第 3 步留下的):同一个拓展换成商店装的(market-<uuid>,包 id = engine-kit),再在造物里放一个同 id 的开发副本遮住它:
 *   F1 商店版装着 → 点了名;
 *   F2 开发副本加载(清单变不完整;主窗口只重载了开发副本那一行)→ 商店版的工具和技能从引擎里没了,坏拓展(看得见、在跑)还在名单里,
 *      设置页开发副本那一行写开发副本那一句;
 *   F3 关掉开发副本再打开 → 商店版仍然没有,坏拓展仍在;
 *   F3b 清单仍不完整时关掉坏拓展(看得见、点过名)→ 从名单里撤掉;再打开 → 回到名单;
 *   F4 引擎重启(名单清空)→ 宿主照样重新点名看得见且在跑的(坏拓展回到名单),商店版仍然没有;
 *   F5 撤下开发副本 → 商店版回来。
 * 每次说「没了」都要求引擎三处答 200(absent)。
 * (第 5 步,12-18)「安装到我的 Forsion」对拓展开放:
 *   E6 工作区 Project/ 下一个造物项目 engine-kit-sbx(带一件工具,入口 index.js 另 import 一个 tag.js 放标记),先「在 Forsion 中加载」
 *      (开发副本授权在)→ 起它的插件沙箱 → 状态说能装 → 主进程 install(确认框台架自动点)→ 装进 plugins/、开发副本授权撤了、
 *      宿主点了名、工具在引擎里、描述里是第一个标记;
 *   E7 改 tag.js(换标记)、同一个目录同一个版本再装一次 → 引擎里的描述换成新标记(或者引擎回报要重启、界面如实说重启后生效);
 *   E8 关掉 pluginAddonEngineEnabled 重启应用 → 同一个项目的沙箱状态说不能装,主进程 install 直接回 code 'addon' 和原因、
 *      不弹确认框、plugins/ 里那一份一个字节都没动。
 * (第 6 步,12-19)升级体检补上引擎那一半:另一对 tools-base(带一件引擎工具 tools_base_ping)+ tools-user(只有界面那一半,
 * 清单 extends.uses.tools = [tools_base_ping]),夹具一起放好:
 *   G1 起来后主窗记下了原插件这一版的工具名和技能名(拓展面快照)、拓展的上次体检;
 *   G2 原插件换一版、工具改名成 tools_base_ping2,重启应用 → 收件箱的汇总信点名「Tools user」和缺的 tools_base_ping;拓展照常跑;
 *   G3 换上适配副本走的广播(extensions-changed + addonEngine,rebase.ts reloadAddon 发的就是这一条):改装着的 engine-kit-sbx 代码后
 *      只发这条广播 → 引擎重扫换上新代码,或回报要重启、设置页写重启后生效。
 * 结果写到 <临时目录>/result.json;KEEP=1 留下临时目录。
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
const FIXTURE = path.resolve(ROOT, '../tangu-agent/scripts/lib/addon-fixtures/engine-kit')
const ADDON = 'engine-kit'
const BROKEN = 'engine-kit-broken'
const BASE = 'engine-kit-base'
const TOOL = 'engine_kit_lookup'
const SKILL = 'engine-kit-guide'
const HOLD_PREFIX = 'forsion.pluginAddons.hold.'
const KEEP = process.env.KEEP === '1'
const WINDOWS = process.platform === 'win32'
const ENGINE_OBSERVER = path.join(__dirname, 'lib', 'engine-spawn-observer.cjs')
let OBSERVE_DIR = null // Windows:引擎观察记录目录(launchApp 里按夹具设)
const DEV = 'engine-kit-sbx'
const DEV_TOOL = 'engine_kit_sbx_lookup'
const TB = 'tools-base'
const TU = 'tools-user'
const MIN = /ADDON_ENGINE_MIN_APP_VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'shared/amadeus/ipc.ts'), 'utf8'))?.[1]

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

function writeFixture(tmp) {
  const forsion = path.join(tmp, 'forsion')
  const home = path.join(forsion, 'tangu') // 目录名叫 tangu:共享 plugins/ 在它旁边(引擎和桌面同一个算法)
  const plugins = path.join(forsion, 'plugins')
  const ws = path.join(tmp, 'workspace')
  const vault = path.join(ws, 'vault')
  const userdata = path.join(tmp, 'userdata')
  for (const d of [home, plugins, vault, userdata, `${userdata}-dev`]) fs.mkdirSync(d, { recursive: true })
  fs.cpSync(path.join(FIXTURE, 'base'), path.join(plugins, BASE), { recursive: true })
  fs.cpSync(path.join(FIXTURE, 'addon'), path.join(plugins, ADDON), { recursive: true })
  // 坏拓展:同一个原插件上,引擎插件的入口文件不存在、不带技能
  const broken = path.join(plugins, BROKEN)
  fs.mkdirSync(path.join(broken, 'tangu-plugins', 'engine-kit-broken-tools'), { recursive: true })
  const am = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'addon', 'manifest.json'), 'utf8'))
  fs.writeFileSync(path.join(broken, 'manifest.json'), JSON.stringify({ ...am, id: BROKEN, name: 'Engine kit (broken)', description: 'Test fixture: engine half that cannot load.' }))
  fs.copyFileSync(path.join(FIXTURE, 'addon', 'main.js'), path.join(broken, 'main.js'))
  fs.writeFileSync(path.join(broken, 'tangu-plugins', 'engine-kit-broken-tools', 'tangu-plugin.json'),
    JSON.stringify({ id: 'engine-kit-broken-tools', name: 'Engine kit broken tools', version: '1.0.0', apiVersion: 1, entry: 'missing.js' }))
  writeToolsBase(plugins, '1.0.0', 'tools_base_ping')
  fs.mkdirSync(path.join(plugins, TU), { recursive: true })
  fs.writeFileSync(path.join(plugins, TU, 'manifest.json'), JSON.stringify({ id: TU, name: 'Tools user', version: '1.0.0', apiVersion: 2, main: 'main.js', extends: { id: TB, uses: { tools: ['tools_base_ping'] } }, description: 'Test fixture: an add-on that relies on a tool of its base.' }))
  fs.writeFileSync(path.join(plugins, TU, 'main.js'), "ctx.base.commands.after('tools-base-open', () => {})\n")
  const marker = `K${Math.random().toString(36).slice(2, 8).toUpperCase()}`
  fs.writeFileSync(path.join(plugins, ADDON, 'marker.txt'), `${marker}\n`)
  for (const d of [userdata, `${userdata}-dev`]) {
    fs.writeFileSync(path.join(d, 'tangu-desktop-config.json'), JSON.stringify({
      mode: 'managed', sandbox: 'none', browserEnabled: false, unitHostEnabled: false, defaultWorkspaceDir: ws, cloudUrl: 'http://127.0.0.1:9',
      pluginAddonsEnabled: true, pluginAddonEngineEnabled: true,
    }))
    fs.writeFileSync(path.join(d, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }))
  }
  return { home, plugins, ws, userdata, marker }
}

/** G 的原插件:一个命令 + 一个引擎插件(名下一件工具 `tool`)+ 一个技能。换版时整目录重写。 */
function writeToolsBase(plugins, version, tool) {
  const dir = path.join(plugins, TB)
  fs.rmSync(dir, { recursive: true, force: true })
  const eng = path.join(dir, 'tangu-plugins', 'tools-base-engine')
  fs.mkdirSync(eng, { recursive: true })
  fs.mkdirSync(path.join(dir, 'skills', 'tools-base-guide'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: TB, name: 'Tools base', version, apiVersion: 1, main: 'main.js', description: 'Test fixture: a plugin whose engine plugin registers one tool.' }))
  fs.writeFileSync(path.join(dir, 'main.js'), "ctx.registerCommand({ id: 'tools-base-open', title: 'Tools base open', run() {} })\n")
  fs.writeFileSync(path.join(dir, 'skills', 'tools-base-guide', 'SKILL.md'), '---\nname: tools-base-guide\ndescription: Test fixture skill.\n---\nTest fixture.\n')
  fs.writeFileSync(path.join(eng, 'tangu-plugin.json'), JSON.stringify({ id: 'tools-base-engine', name: 'Tools base engine', version, apiVersion: 1, entry: 'index.js' }))
  fs.writeFileSync(path.join(eng, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(eng, 'index.js'), `export default {
  activate(ctx) {
    ctx.registerPlugin({
      id: 'tools-base-engine', name: 'Tools base engine', description: 'Test fixture tools.', defaultEnabled: true,
      toolProvider: { id: 'plugin:tools-base-engine', tools: () => [{
        name: '${tool}',
        definition: { type: 'function', function: { name: '${tool}', description: 'Test fixture tool.', parameters: { type: 'object', properties: {} } } },
        execute: () => 'pong',
      }] },
    })
  },
  deactivate() {},
}
`)
}

/** 这次起的引擎子进程(按 TANGU_HOME 认;重启过渡期取进程号最大的那个):进程号、端口、本机令牌。 */
function engineProc(home) {
  if (WINDOWS) return engineProcWindows()
  if (process.platform !== 'darwin') throw new Error('check:addon-engine reads the engine child via `ps -E` (macOS) or the spawn observer (Windows)')
  const out = execFileSync('ps', ['-E', '-ww', '-axo', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 << 20 })
  // 桌面把 TANGU_HOME 解析成真实路径再交给引擎(macOS 的临时目录 /var → /private/var):两种写法都认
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

/** Windows 没有 ps -E:桌面主进程里预加载的 lib/engine-spawn-observer.cjs 在拉起引擎时记下进程号、端口、令牌
 *  (只记 TANGU_HOME 等于这次夹具的那个);取最后拉起、还没退出的那个(Windows 的进程号不递增,不能按大小比)。 */
function engineProcWindows() {
  if (!OBSERVE_DIR || !fs.existsSync(OBSERVE_DIR)) return null
  let best = null
  for (const f of fs.readdirSync(OBSERVE_DIR)) {
    if (!/^engine-\d+\.json$/.test(f)) continue
    let r
    try { r = JSON.parse(fs.readFileSync(path.join(OBSERVE_DIR, f), 'utf8')) } catch { continue }
    if (r.exited) continue
    try { process.kill(r.pid, 0) } catch { continue }
    if (!best || r.at > best.at || (r.at === best.at && r.seq > best.seq)) best = r
  }
  return best && { pid: best.pid, port: best.port, token: best.token }
}

/** 从台架(Node)问这次起的引擎。 */
async function engine(home, p) {
  const e = engineProc(home)
  if (!e) return { status: 0, pid: 0 }
  try {
    const r = await fetch(`http://127.0.0.1:${e.port}${p}`, { headers: { Authorization: `Bearer ${e.token}` }, signal: AbortSignal.timeout(10000) })
    let body = null
    try { body = await r.json() } catch { /* 不是 JSON */ }
    return { status: r.status, body, pid: e.pid }
  } catch {
    return { status: 0, pid: e.pid }
  }
}

/** 此刻引擎里:点没点名、工具在不在、技能在不在(folder = 拓展的目录名)。 */
async function seen(home, folder = ADDON) {
  const [addons, tools, skills] = await Promise.all([engine(home, '/agent/plugin-addons'), engine(home, '/agent/tools'), engine(home, '/agent/skills')])
  const pkg = addons.body?.packages?.find((p) => p.folder === folder)
  const skillIds = JSON.stringify(skills.body || null)
  return {
    // 三处都答了 200、点名接口说支持:只有这样「没有」才算数(引擎掉线时读到的空不算)
    answered: addons.status === 200 && addons.body?.supported === true && tools.status === 200 && skills.status === 200,
    pid: addons.pid,
    nominated: (addons.body?.nominated || []).includes(folder),
    brokenNominated: (addons.body?.nominated || []).includes(BROKEN),
    list: addons.body?.nominated || [],
    reportTools: pkg?.tools || [],
    reportSkills: pkg?.skills || [],
    tool: JSON.stringify(tools.body || null).includes(`"${TOOL}"`),
    skill: skillIds.includes(`${SKILL}"`),
  }
}
const present = (s) => s.answered && s.nominated && s.tool && s.skill && s.reportTools.includes(TOOL) && s.reportSkills.some((x) => x === SKILL || x.endsWith(`:${SKILL}`))
const absent = (s) => s.answered && !s.nominated && !s.tool && !s.skill
const show = (s) => JSON.stringify({ ok: s.answered, n: s.nominated, tool: s.tool, skill: s.skill, rt: s.reportTools, rs: s.reportSkills, broken: s.brokenNominated, list: s.list })
/** 商店版装着的那份(market-<uuid>):包 id 和开发副本一样 = engine-kit。 */
const MARKET = 'market-00000000-0000-4000-8000-0000000000f6'

async function openSettings(app, win) {
  await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'amadeus-plugins', n: Date.now() } }))
  let fl
  await waitFor(async () => { fl = app.windows().find((p) => p.url().includes('window=floating')); return !!fl }, 10000)
  if (!fl) throw new Error('settings floating window missing')
  fl.on('dialog', (d) => { void d.accept() })
  await fl.locator('.settings-nav-subitem', { hasText: /已安装插件|Installed plugins/ }).click()
  await fl.waitForSelector(`[data-plugin-id="${BASE}"]`, { timeout: 30000 })
  return fl
}
async function openDetail(fl, id) {
  const back = fl.locator('[data-plugin-back]')
  if (await back.count()) await back.first().click().catch(() => {})
  await fl.locator(`.plugin-card[data-plugin-id="${id}"] b`).first().click()
  await fl.waitForSelector(`[data-plugin-detail="${id}"]`, { timeout: 10000 })
}

/** E6 的造物项目:拓展 engine-kit-sbx,引擎插件的入口 index.js 从 tag.js 取标记、写进工具描述(引擎 /agent/tools 读得到)。 */
function writeDevAddon(dir, tag) {
  const tools = path.join(dir, 'tangu-plugins', `${DEV}-tools`)
  fs.mkdirSync(tools, { recursive: true })
  const am = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'addon', 'manifest.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...am, id: DEV, name: 'Engine kit (dev)', description: 'Test fixture: an add-on installed from the plugin sandbox.' }, null, 2))
  fs.copyFileSync(path.join(FIXTURE, 'addon', 'main.js'), path.join(dir, 'main.js'))
  fs.writeFileSync(path.join(tools, 'tangu-plugin.json'), JSON.stringify({ id: `${DEV}-tools`, name: 'Engine kit dev tools', version: '1.0.0', apiVersion: 1, entry: 'index.js' }))
  fs.writeFileSync(path.join(tools, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(tools, 'index.js'), `import { TAG } from './tag.js'
export default {
  activate(ctx) {
    ctx.registerPlugin({
      id: '${DEV}-tools', name: 'Engine kit dev tools', description: 'Test fixture tools.', defaultEnabled: true,
      toolProvider: { id: 'plugin:${DEV}-tools', tools: () => [{
        name: '${DEV_TOOL}',
        definition: { type: 'function', function: { name: '${DEV_TOOL}', description: 'Returns the dev kit code ' + TAG + '.', parameters: { type: 'object', properties: {} } } },
        execute: () => 'DEV-KIT:' + TAG,
      }] },
    })
  },
  deactivate() {},
}
`)
  setDevTag(dir, tag)
}
const setDevTag = (dir, tag) => fs.writeFileSync(path.join(dir, 'tangu-plugins', `${DEV}-tools`, 'tag.js'), `export const TAG = '${tag}'\n`)
const newTag = (p) => `${p}${Math.random().toString(36).slice(2, 8).toUpperCase()}`
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
/** dev-plugins.json 里的授权(products 那一层);文件读不出 / 形状不对 → null(不当成「没有授权」)。 */
const devGrants = (f) => { const j = readJson(f); return j && j.products && typeof j.products === 'object' && !Array.isArray(j.products) ? j.products : null }
const hasGrant = (f, id) => { const g = devGrants(f); return g === null ? null : Object.values(g).some((x) => x && x.pluginId === id) }
/** 引擎里 engine-kit-sbx 这一份:点没点名、工具在不在、工具描述(带标记)、回报的 needsRestart。 */
async function devSeen(home) {
  const [addons, tools] = await Promise.all([engine(home, '/agent/plugin-addons'), engine(home, '/agent/tools')])
  const txt = JSON.stringify(tools.body || null)
  const m = new RegExp(`"name":"${DEV_TOOL}","description":"Returns the dev kit code ([A-Z0-9]+)\\.`).exec(txt)
  return {
    answered: addons.status === 200 && tools.status === 200,
    nominated: (addons.body?.nominated || []).includes(DEV),
    tool: txt.includes(`"${DEV_TOOL}"`),
    tag: m?.[1] || null,
    needsRestart: addons.body?.needsRestart === true || (addons.body?.packages || []).some((p) => p.folder === DEV && p.needsRestart === true),
  }
}
/** 把应用版本设到门槛、自动点安装确认框(记下弹了几次)、跳过新手引导。 */
async function launchApp(fx, errors) {
  const observe = WINDOWS ? { FORSION_ENGINE_OBSERVATIONS: (OBSERVE_DIR = path.join(path.dirname(path.dirname(fx.home)), 'engine-observations')), FORSION_ENGINE_OBSERVE_HOME: fx.home } : {}
  if (WINDOWS) fs.mkdirSync(OBSERVE_DIR, { recursive: true })
  const app = await electron.launch({
    args: [...(WINDOWS ? ['-r', ENGINE_OBSERVER] : []), `--user-data-dir=${fx.userdata}`, '--lang=zh-CN', '--use-mock-keychain', ROOT],
    cwd: ROOT,
    env: { ...process.env, TANGU_HOME: fx.home, FORSION_WORKSPACE_DIR: fx.ws, TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1', FORSION_HARNESS_SANDBOX_CONFIRM: '0', ...observe },
  })
  const win = await app.firstWindow({ timeout: 60000 })
  win.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  await win.waitForSelector('#root', { timeout: 60000 })
  await app.evaluate(({ app }, v) => app.setVersion(v), MIN)
  await win.reload()
  await win.waitForSelector('#root', { timeout: 60000 })
  await skipOnboarding(win)
  await app.evaluate(({ dialog }) => {
    globalThis.__installBoxes = 0
    const orig = dialog.showMessageBox
    dialog.showMessageBox = async (w, o) => ((o && (o.title === '安装插件' || o.title === 'Install plugin')) ? (globalThis.__installBoxes++, { response: 0, checkboxChecked: false }) : orig.call(dialog, w, o))
  })
  return { app, win }
}
const sandboxExec = (win, op, args = {}) => win.evaluate(([o, a]) => window.tangu.pluginSandbox.exec(o, a, { sessionId: 'aeh-s6', ui: { storage: {} } }), [op, args])
const sandboxState = (win) => win.evaluate(() => window.tangu.pluginSandbox.state())

async function main() {
  if (!MIN) throw new Error('ADDON_ENGINE_MIN_APP_VERSION not found in shared/amadeus/ipc.ts')
  for (const f of [ENGINE, path.join(ROOT, 'out', 'main')]) if (!fs.existsSync(f)) throw new Error(`missing ${f}: build tangu-agent and desktop first`)
  const fixtureMin = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'addon', 'manifest.json'), 'utf8')).minAppVersion
  if (fixtureMin !== MIN) throw new Error(`fixture minAppVersion ${fixtureMin} ≠ desktop gate ${MIN}`)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-engine-half-'))
  const fx = writeFixture(tmp)
  console.log('临时目录', tmp)
  let app
  const errors = []
  try {
    let win
    ;({ app, win } = await launchApp(fx, errors))
    const boot = await win.evaluate(() => ({ addons: window.tangu.pluginAddonsEnabled?.(), engine: window.tangu.pluginAddonEngineEnabled?.() }))
    const listed = await win.evaluate(async (id) => (await window.amadeus.listPlugins()).find((p) => p.id === id) || null, ADDON)
    check('E0a 开关在这次启动生效;拓展列着、没挡下、标了带引擎那一半', boot.addons === true && boot.engine === true && listed && !listed.blocked && listed.addonEngineHalf === true,
      JSON.stringify({ boot, blocked: listed?.blocked, reason: listed?.blockedReason, half: listed?.addonEngineHalf }))

    const settle = async (want, timeout = 30000) => { let s; const ok = await waitFor(async () => { s = await seen(fx.home); return want(s) }, timeout, 500); return { ok, s: s || await seen(fx.home) } }
    let r = await settle(present, 90000)
    check('E0b 起来 → 点了名:工具和技能都在引擎里,回报归到这个拓展', r.ok, show(r.s))
    const brokenPkg = (await engine(fx.home, '/agent/plugin-addons')).body?.packages?.find((p) => p.folder === BROKEN)
    check('E0c 坏拓展也点了名,但引擎里没有它的引擎插件', !!brokenPkg?.nominated && !(brokenPkg.enginePlugins || []).some((e) => e.state === 'active'), JSON.stringify(brokenPkg || null))
    const fl = await openSettings(app, win)
    await openDetail(fl, BASE)
    const brokenNote = await fl.waitForSelector(`[data-addon-engine-note="${BROKEN}"]`, { timeout: 15000 }).then((h) => h.textContent(), () => null)
    const rowNote = await fl.locator(`[data-addon-engine-note="${ADDON}"]`).count()
    check('E0d 设置浮窗:坏拓展那一行说「没装上」,好的那一行没有', !!brokenNote && /没装上|not installed/i.test(brokenNote) && rowNote === 0, JSON.stringify({ brokenNote, rowNote }))

    // E1 连续出错停住:熔断写的就是这条停住记录(各窗口共用),主窗按 storage 事件对齐
    await win.evaluate(([k]) => {
      localStorage.setItem(k, JSON.stringify({ reason: 'faulted', version: '1.0.0', at: Date.now(), errors: ['probe boom (1)', 'probe boom (2)', 'probe boom (3)'] }))
      window.dispatchEvent(new StorageEvent('storage', { key: k }))
    }, [`${HOLD_PREFIX}${ADDON}`])
    r = await settle(absent)
    check('E1a 连续出错停住 → 工具和技能都没了', r.ok, show(r.s))
    await openDetail(fl, BASE)
    await fl.locator(`[data-addon-reenable="${ADDON}"]`).click()
    r = await settle(present)
    check('E1b 重新启用 → 回来', r.ok, show(r.s))

    // E2 只跑原版
    await openDetail(fl, BASE)
    await fl.locator('[data-addon-original-only]').first().click()
    r = await settle(absent)
    check('E2a 只跑原版 → 没了', r.ok, show(r.s))
    await fl.locator('[data-addon-original-only]').first().click()
    r = await settle(present)
    check('E2b 关掉只跑原版 → 回来', r.ok, show(r.s))

    // E3 停用原插件(拓展跟着停)
    const back = fl.locator('[data-plugin-back]')
    if (await back.count()) await back.first().click().catch(() => {})
    const sw = fl.locator(`.plugin-card[data-plugin-id="${BASE}"] [data-plugin-switch]`)
    await sw.click()
    await skipDisableReason(fl)
    r = await settle(absent)
    check('E3a 停用原插件 → 没了', r.ok, show(r.s))
    await sw.click()
    r = await settle(present)
    check('E3b 重新启用原插件 → 回来', r.ok, show(r.s))

    // E4 引擎重启:名单只在引擎内存里,宿主在重连边沿重发
    const pidBefore = engineProc(fx.home)?.pid || 0
    await win.evaluate(() => window.tangu.backendRestart())
    const swapped = await waitFor(async () => { const p = engineProc(fx.home)?.pid; return !!p && p !== pidBefore }, 60000, 300)
    r = await settle((s) => present(s) && s.pid !== pidBefore, 90000)
    check('E4 引擎重启(换了进程)后 → 宿主重发,回来', swapped && r.ok, `pid ${pidBefore}→${r.s.pid} ${show(r.s)}`)

    // E5 卸载拓展
    await openDetail(fl, ADDON)
    await fl.locator(`[data-plugin-detail="${ADDON}"] [data-plugin-uninstall]`).first().click()
    const dlg = fl.locator('[data-uninstall-dialog] .un-dlg')
    await dlg.waitFor({ timeout: 10000 })
    await dlg.locator('.dialog-btn[data-danger]').click()
    r = await settle(absent)
    const gone = !fs.existsSync(path.join(fx.plugins, ADDON))
    check('E5 卸载 → 没了,名单里也没有', r.ok && gone, `${show(r.s)} folderGone=${gone}`)

    // F 清单不完整:商店版被同 id 的开发副本遮住
    const settleM = async (want, timeout = 30000) => { let s; const ok = await waitFor(async () => { s = await seen(fx.home, MARKET); return want(s) }, timeout, 500); return { ok, s: s || await seen(fx.home, MARKET) } }
    fs.cpSync(path.join(FIXTURE, 'addon'), path.join(fx.plugins, MARKET), { recursive: true })
    // 真商店安装会在 Forsion 主目录(plugins/ 的上一级)的 .plugin-installs/ 记下这个目录装的包 id(插件安装记录);
    // 台架直接放目录,要照样补一份,否则按「没有记录的商店目录」拒载
    const installs = path.join(path.dirname(fx.plugins), '.plugin-installs')
    fs.mkdirSync(installs, { recursive: true })
    fs.writeFileSync(path.join(installs, `${MARKET}.json`), JSON.stringify({ dir: MARKET, id: ADDON, source: 'store', at: Date.now() }))
    await win.reload()
    await win.waitForSelector('#root', { timeout: 60000 })
    r = await settleM(present, 90000)
    check('F1 商店版(market-<uuid>)装着 → 点了名', r.ok, show(r.s))

    const made = await win.evaluate(() => window.tangu.productsCreate('engine-kit-dev'))
    for (const f of fs.readdirSync(path.join(FIXTURE, 'addon'))) fs.cpSync(path.join(FIXTURE, 'addon', f), path.join(made.dir, f), { recursive: true })
    const prod = await win.evaluate((dir) => window.tangu.productsEnsure(dir), made.dir)
    await win.evaluate((id) => window.tangu.productsUpdate(id, { devLoad: true }), prod.id)
    const devListed = await waitFor(async () => {
      const all = await win.evaluate(async () => (await window.amadeus.listPlugins()).map((p) => ({ id: p.id, dev: !!p.dev, inc: !!p.inventoryIncomplete, sh: p.shadowedDirs || null })))
      return all.some((p) => p.id === ADDON && p.dev && JSON.stringify(p.sh) === JSON.stringify([MARKET])) && all.some((p) => p.inc) && !all.some((p) => p.id === MARKET)
    }, 20000)
    // 商店版没了、坏拓展(看得见、在跑)还在;开发副本自己的目录名(engine-kit / 项目目录)也没被点名
    const devAbsent = (s) => absent(s) && s.brokenNominated && !s.list.includes(ADDON) && !s.list.includes(path.basename(made.dir))
    r = await settleM(devAbsent)
    check('F2a 开发副本加载(清单不完整)→ 商店版的工具和技能没了,坏拓展还在名单里', devListed && r.ok, `listed=${devListed} ${show(r.s)}`)
    await openDetail(fl, BASE)
    const devNote = async () => (await fl.locator(`[data-addon-engine-note="${ADDON}"]`).first().textContent().catch(() => null)) || ''
    const devNoteOk = await waitFor(async () => /开发副本不在插件文件夹里/.test(await devNote()), 15000)
    check('F2b 设置页开发副本那一行写开发副本那一句', devNoteOk, JSON.stringify(await devNote()))

    const backF = fl.locator('[data-plugin-back]')
    if (await backF.count()) await backF.first().click().catch(() => {})
    const devSw = fl.locator(`.plugin-card[data-plugin-id="${ADDON}"] [data-plugin-switch]`)
    await devSw.first().click()
    await skipDisableReason(fl)
    // 关掉之后开发副本不该点名,那一行的小字跟着没了(证明这一轮点名确实跑过,不是停在旧的那一份)
    await openDetail(fl, BASE)
    const noteGone = await waitFor(async () => (await fl.locator(`[data-addon-engine-note="${ADDON}"]`).count()) === 0, 15000)
    r = await settleM(devAbsent)
    const offOk = noteGone && r.ok
    const offShow = `noteGone=${noteGone} ${show(r.s)}`
    if (await backF.count()) await backF.first().click().catch(() => {})
    await devSw.first().click()
    await openDetail(fl, BASE)
    const noteBack = await waitFor(async () => /开发副本不在插件文件夹里/.test(await devNote()), 15000)
    r = await settleM(devAbsent)
    check('F3 关掉开发副本再打开 → 商店版仍然没有,坏拓展仍在;开发副本那一行的小字跟着去而复返', offOk && noteBack && r.ok, `off ${offShow} on noteBack=${noteBack} ${show(r.s)}`)

    // F3b 清单不完整时关掉一个看得见、点过名的拓展:要从引擎名单里撤掉(不再卡住);再打开 → 回来
    if (await backF.count()) await backF.first().click().catch(() => {})
    const brokenSw = fl.locator(`.plugin-card[data-plugin-id="${BROKEN}"] [data-plugin-switch]`)
    await brokenSw.first().click()
    await skipDisableReason(fl)
    r = await settleM((s) => absent(s) && !s.brokenNominated)
    const brokenOff = r.ok
    const brokenOffShow = show(r.s)
    await brokenSw.first().click()
    r = await settleM(devAbsent)
    check('F3b 清单不完整时关掉看得见、点过名的拓展 → 从名单里撤掉;再打开 → 回来', brokenOff && r.ok, `off ${brokenOffShow} on ${show(r.s)}`)

    const pidF = engineProc(fx.home)?.pid || 0
    await win.evaluate(() => window.tangu.backendRestart())
    const swappedF = await waitFor(async () => { const p = engineProc(fx.home)?.pid; return !!p && p !== pidF }, 60000, 300)
    r = await settleM((s) => devAbsent(s) && s.pid !== pidF, 90000)
    check('F4 引擎重启(名单清空)→ 看得见且在跑的重新点名(坏拓展回来),商店版仍然没有', swappedF && r.ok, `pid ${pidF}→${r.s.pid} ${show(r.s)}`)

    await win.evaluate((id) => window.tangu.productsUpdate(id, { devLoad: false }), prod.id)
    r = await settleM(present, 60000)
    check('F5 撤下开发副本 → 商店版回来', r.ok, show(r.s))
    // ── 第 5 步(E6–E8):放在 F 之后(E8 关掉开关重启应用,得最后跑);自成一块,变量不和 F 撞 ──
    {
      // E6 从插件沙箱把带工具的拓展装进来(先「在 Forsion 中加载」过:开发副本授权在)
      const devDir = path.join(fx.ws, 'Project', DEV)
      const tag1 = newTag('A')
      writeDevAddon(devDir, tag1)
      const devFile = path.join(path.dirname(fx.home), 'dev-plugins.json')
      // 另一个不相干的造物插件也「加载」着:撤 engine-kit-sbx 的授权时它得留着
      const otherDir = path.join(fx.ws, 'Project', 'other-dev')
      fs.mkdirSync(otherDir, { recursive: true })
      fs.writeFileSync(path.join(otherDir, 'manifest.json'), JSON.stringify({ id: 'other-dev', name: 'Other dev', version: '1.0.0', apiVersion: 2, main: 'main.js' }))
      fs.writeFileSync(path.join(otherDir, 'main.js'), 'return () => {}\n')
      await win.evaluate(async (d) => { const p = await window.tangu.productsEnsure(d); if (p) await window.tangu.productsUpdate(p.id, { devLoad: true }) }, otherDir)
      const prod = await win.evaluate(async (d) => { const p = await window.tangu.productsEnsure(d); return p ? await window.tangu.productsUpdate(p.id, { devLoad: true }) : null }, devDir)
      const granted = hasGrant(devFile, DEV)
      // 另一条不相干的授权:撤这一个时它得留着
      const otherBefore = Object.keys(devGrants(devFile) || {}).filter((k) => devGrants(devFile)[k]?.pluginId !== DEV)
      let d0
      await waitFor(async () => { d0 = await devSeen(fx.home); return d0.answered }, 30000, 500)
      check('E6a 造物项目「在 Forsion 中加载」了:开发副本授权在(另一个不相干的也在);装之前引擎里没有它(开发副本不点名)', !!prod?.devLoad && granted === true && hasGrant(devFile, 'other-dev') === true && d0.answered && !d0.nominated && !d0.tool,
        JSON.stringify({ devLoad: prod?.devLoad, granted, engine: d0 }))
      const started = await sandboxExec(win, 'start', { dir: devDir })
      let live = null
      const ready = await waitFor(async () => { live = await sandboxState(win); const st = live?.status; return live?.running && st && st.pluginId === DEV && st.addon?.found && typeof st.addonInstall === 'boolean' }, 90000, 500)
      check('E6b 起拓展的沙箱:原插件找到了,状态说能装(addonInstall)', ready && live.status.addonInstall === true,
        JSON.stringify({ started: started?.ok ?? started, state: live?.status?.state, addon: live?.status?.addon, addonInstall: live?.status?.addonInstall }))
      const inst1 = await win.evaluate(() => window.tangu.pluginSandbox.install())
      const installedDir = path.join(fx.plugins, DEV)
      const installedTag = () => { try { return /'([A-Z0-9]+)'/.exec(fs.readFileSync(path.join(installedDir, 'tangu-plugins', `${DEV}-tools`, 'tag.js'), 'utf8'))?.[1] || null } catch { return null } }
      check('E6c 主进程安装:ok、标了拓展、plugins/ 里有带工具的这一份、弹过一次确认框',
        inst1?.ok === true && inst1.addon === true && installedTag() === tag1 && await app.evaluate(() => globalThis.__installBoxes) === 1, JSON.stringify({ inst1, tag: installedTag() }))
      const revoked = await waitFor(() => hasGrant(devFile, DEV) === false, 10000)
      const otherAfter = Object.keys(devGrants(devFile) || {})
      check('E6d 装完开发副本授权撤了(dev-plugins.json 读得出、里面没有它了),别的授权留着,结果没说「开发副本还在」',
        revoked && !inst1?.devCopyKept && otherBefore.length > 0 && otherBefore.every((k) => otherAfter.includes(k)), JSON.stringify({ file: readJson(devFile), otherBefore }))
      let d
      const in1 = await waitFor(async () => { d = await devSeen(fx.home); return d.answered && d.nominated && d.tool && d.tag === tag1 }, 90000, 500)
      check('E6e 宿主点了名,工具进了引擎,描述里是第一个标记', in1, JSON.stringify(d))
      const inv = await win.evaluate(async (id) => (await window.amadeus.listPlugins()).filter((p) => p.id === id || p.inventoryIncomplete).map((p) => ({ id: p.id, dev: !!p.dev, inc: !!p.inventoryIncomplete, sh: p.shadowedDirs || null })), DEV)
      check('E6f 装好、开发副本撤下之后:插件清单完整(没有 inventoryIncomplete)、只剩装着的那一份(不是开发副本、没遮住谁),引擎名单里点的是 plugins/<id>',
        in1 && inv.length === 1 && inv[0].id === DEV && !inv[0].dev && !inv[0].inc && !inv[0].sh, JSON.stringify({ inv, nominated: d.nominated }))

      // E7 同一个目录、同一个版本,只改引擎代码里 import 的那个文件(多文件 ESM):再装一次
      const tag2 = newTag('B')
      setDevTag(devDir, tag2)
      const older = await waitFor(async () => (await sandboxState(win))?.installed?.state === 'older', 30000, 500)
      const inst2 = await win.evaluate(() => window.tangu.pluginSandbox.install())
      check('E7a 改了代码 → 装着的那份算旧的;再装 ok,plugins/ 里换成新标记', older && inst2?.ok === true && installedTag() === tag2, JSON.stringify({ older, inst2, tag: installedTag() }))
      const in2 = await waitFor(async () => { d = await devSeen(fx.home); return d.answered && d.tool && (d.tag === tag2 || d.needsRestart) }, 90000, 500)
      let restartNote = null
      if (in2 && d.tag !== tag2) {
        const fl2 = await openSettings(app, win)
        await openDetail(fl2, BASE)
        restartNote = await fl2.waitForSelector(`[data-addon-engine-note="${DEV}"]`, { timeout: 15000 }).then((h) => h.textContent(), () => null)
      }
      check('E7b 引擎跑的是新代码(描述换成新标记);要么引擎说要重启、界面如实写重启后生效 —— 不悄悄跑旧的',
        in2 && (d.tag === tag2 || (d.needsRestart && !!restartNote && /重启|restart/i.test(restartNote))), JSON.stringify({ ...d, want: tag2, restartNote }))
      await sandboxExec(win, 'stop').catch(() => {})

      // ── 第 6 步(G1–G3):升级体检认得拓展的工具 ──
      {
        const ls = (prefix) => win.evaluate((p) => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith(p)).map((k) => [k, JSON.parse(localStorage.getItem(k))])), prefix)
        const surfaceOf = async () => (await ls(`forsion.pluginAddons.surface.v1.${TB}`))[`forsion.pluginAddons.surface.v1.${TB}`] || null
        const snap = (rec, v) => rec?.versions?.find((x) => x.version === v) || null
        let rec = null
        const g1 = await waitFor(async () => {
          rec = await surfaceOf()
          const checked = (await ls(`forsion.pluginAddons.checked.v1.${TU}`))[`forsion.pluginAddons.checked.v1.${TU}`]
          return (snap(rec, '1.0.0')?.tools || []).includes('tools_base_ping') && checked?.baseVersion === '1.0.0'
        }, 90000, 1000)
        check('G1 主窗记下了原插件这一版的工具名和技能名、拓展的上次体检', g1 && (snap(rec, '1.0.0')?.skills || []).includes('tools-base-guide'), JSON.stringify(snap(rec, '1.0.0')))
        // G2 原插件换一版、工具改名;重启应用(换版在启动时生效,汇总信每次启动一封)
        await app.close().catch(() => {})
        app = null
        writeToolsBase(fx.plugins, '1.1.0', 'tools_base_ping2')
        ;({ app, win } = await launchApp(fx, errors))
        let letter = null
        const g2 = await waitFor(async () => {
          const r = await engine(fx.home, '/agent/inbox?limit=50')
          letter = (r.body?.messages || []).find((m) => /Tools base/.test(`${m.title} ${m.body}`) && /1\.1\.0/.test(`${m.title} ${m.body}`)) || null
          return !!letter
        }, 120000, 1000)
        const body = String(letter?.body || '')
        const state = await win.evaluate(async (id) => { const p = (await window.amadeus.listPlugins()).find((x) => x.id === id); return p ? p.blocked === true : null }, TU)
        check('G2 原插件换版把工具改了名 → 收件箱的汇总信点名受影响的拓展和缺的工具;拓展照常(没被停)',
          g2 && /「Tools user」用到的工具 tools_base_ping 这一版里没有了/.test(body) && state === false, JSON.stringify({ title: letter?.title, body, blocked: state }))
        // 截图(不判):SHOTS=<目录> 时,铃铛里点开这封信拍一张
        if (process.env.SHOTS && letter) {
          try {
            fs.mkdirSync(process.env.SHOTS, { recursive: true })
            await win.locator('button[data-activity]:visible').first().click({ timeout: 10000 })
            const row = win.locator('.act-pop:visible button.act-item:visible', { hasText: 'Tools base' }).first()
            await row.click({ timeout: 10000 })
            const expand = win.locator('.act-pop .act-peek [data-peek-expand]')
            if (await waitFor(() => expand.isVisible(), 3000)) await expand.click({ timeout: 5000 })
            await new Promise((r) => setTimeout(r, 1500))
            await win.screenshot({ path: path.join(process.env.SHOTS, 'G2-summary-letter.png') })
          } catch (e) { console.log('NOTE G2 截图没拍成', String(e).slice(0, 200)) }
        }
        rec = await surfaceOf()
        check('G2b 新版快照记的是改名后的工具', (snap(rec, '1.1.0')?.tools || []).includes('tools_base_ping2'), JSON.stringify(snap(rec, '1.1.0')))
        // G3 换上适配副本那条广播:改装着的 engine-kit-sbx 引擎代码,只发 extensions-changed + addonEngine。
        // 从设置浮窗发(在别的窗口点「换上」的那条路;主进程不回发给发起的窗口,主窗自己点「换上」时 reloadAddon 直接排重扫,单测 swap.test ⑦ 钉着)
        const tag3 = newTag('G')
        const tagFile = path.join(fx.plugins, DEV, 'tangu-plugins', `${DEV}-tools`, 'tag.js')
        fs.writeFileSync(tagFile, `export const TAG = '${tag3}'\n`)
        const flG = await openSettings(app, win)
        await flG.evaluate((id) => window.tangu.requestMainAction('extensions-changed', JSON.stringify({ type: 'amadeus-plugin', ids: [id], addonEngine: true })), DEV)
        let d3
        const g3 = await waitFor(async () => { d3 = await devSeen(fx.home); return d3.answered && d3.tool && (d3.tag === tag3 || d3.needsRestart) }, 90000, 500)
        let note3 = null
        if (g3 && d3.tag !== tag3) {
          await openDetail(flG, BASE)
          note3 = await flG.waitForSelector(`[data-addon-engine-note="${DEV}"]`, { timeout: 15000 }).then((h) => h.textContent(), () => null)
        }
        check('G3 换上适配副本的广播 → 引擎热扫换上新代码,或回报要重启、设置页写重启后生效', g3 && (d3.tag === tag3 || (!!note3 && /重启|restart/i.test(note3))), JSON.stringify({ ...d3, want: tag3, note3 }))
        // 装着的那份换回 E7 的代码:E8c 要「文件和装着的一样」
        fs.writeFileSync(tagFile, `export const TAG = '${tag2}'\n`)
      }

      // E8 开关关着:重启应用,同一个项目起沙箱 → 不给装,主进程直接拒,plugins/ 不动
      await app.close().catch(() => {})
      app = null
      for (const u of [fx.userdata, `${fx.userdata}-dev`]) {
        const f = path.join(u, 'tangu-desktop-config.json')
        fs.writeFileSync(f, JSON.stringify({ ...readJson(f), pluginAddonEngineEnabled: false }))
      }
      ;({ app, win } = await launchApp(fx, errors))
      const engineOff = await win.evaluate(() => window.tangu.pluginAddonEngineEnabled?.())
      setDevTag(devDir, newTag('C'))
      const before8 = fs.readFileSync(path.join(installedDir, 'tangu-plugins', `${DEV}-tools`, 'tag.js'), 'utf8')
      await sandboxExec(win, 'start', { dir: devDir })
      const ready8 = await waitFor(async () => { live = await sandboxState(win); const st = live?.status; return live?.running && st && st.pluginId === DEV && typeof st.addonInstall === 'boolean' }, 90000, 500)
      check('E8a 开关关着:沙箱状态说不能装(界面据此不摆安装按钮)', engineOff === false && ready8 && live.status.addonInstall === false,
        JSON.stringify({ engineOff, state: live?.status?.state, addonInstall: live?.status?.addonInstall }))
      const inst3 = await win.evaluate(() => window.tangu.pluginSandbox.install())
      const after8 = fs.readFileSync(path.join(installedDir, 'tangu-plugins', `${DEV}-tools`, 'tag.js'), 'utf8')
      check('E8b 直接调主进程安装 → code addon、带原因,不弹确认框,plugins/ 里那份没动',
        inst3?.ok === false && inst3.code === 'addon' && /turned on/i.test(String(inst3.error || '')) && await app.evaluate(() => globalThis.__installBoxes) === 0 && before8 === after8,
        JSON.stringify({ inst3, same: before8 === after8 }))
      // 文件和装着的一模一样时,开关关着也报同一个原因(不是「装的就是这一份」)
      setDevTag(devDir, tag2)
      const same8 = await waitFor(async () => (await sandboxState(win))?.installed?.state === 'same', 30000, 500)
      const inst4 = await win.evaluate(() => window.tangu.pluginSandbox.install())
      check('E8c 开关关着、文件和装着的一样 → 照样回 code addon 和开关的原因', same8 && inst4?.ok === false && inst4.code === 'addon' && /turned on/i.test(String(inst4.error || '')),
        JSON.stringify({ same8, inst4 }))
      await sandboxExec(win, 'stop').catch(() => {})
    }
    check('E9 主窗口没有页面报错', errors.length === 0, errors.slice(0, 3).join(' | '))
  } catch (e) {
    check('EX 台架没跑完', false, String(e?.stack || e).slice(0, 600))
  } finally {
    if (app) await app.close().catch(() => {})
    const failed = checks.filter((c) => !c.ok)
    fs.writeFileSync(path.join(tmp, 'result.json'), JSON.stringify({ checks, failed: failed.length }, null, 2))
    console.log(`\n${checks.length - failed.length}/${checks.length} 通过${failed.length ? `;没过:${failed.map((c) => c.name.split(' ')[0]).join(', ')}` : ''}`)
    if (!KEEP && !failed.length) fs.rmSync(tmp, { recursive: true, force: true })
    process.exitCode = failed.length || !checks.length ? 1 : 0
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1 })
