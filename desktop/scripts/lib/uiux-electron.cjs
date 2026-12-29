/**
 * UI/UX 观测仪器(check:sidewidth / check:firstclick / check:firstenter)共用的真 Electron 起手式。
 * 正典:docs/ToBeImproved/UIUX评审_2026-09-25.md U-20 / U-40 / U-41。
 *
 * 形态照 check:orbitside:桩引擎(lib/stub-engine.cjs)+ 隔离 user-data-dir / TANGU_HOME / 笔记库,
 * `--lang=zh-CN` 钉语言。量的是 out/ 产物 —— 改了源码不 `npx electron-vite build` 就是白测。
 *
 * ⚠️ 启动失败多半是 dev 版 Electron 占着单实例锁;本仪器**不替你杀进程**(node_modules 软链到主检出时,
 *    按路径 pkill 会误杀用户正在用的 dev 实例),报错后自己关掉再跑。
 */
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const electron = require('./launch-electron.cjs')
const { startStubEngine } = require('./stub-engine.cjs')

const ROOT = path.join(__dirname, '..', '..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 截图目录:SHOT_DIR 覆写,缺省落系统临时目录(DESIGN.md §8:几何全绿 ≠ 看起来对,自己看)。 */
function shotDir(tag) {
  const dir = process.env.SHOT_DIR || path.join(os.tmpdir(), `forsion-${tag}-shots`)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 断言收集器:PASS/FAIL 逐行打印 + 最后汇总。NOTE 行只记观测、不算分。 */
function makeReporter() {
  const results = []
  return {
    results,
    check(name, ok, detail) {
      results.push({ name, ok: !!ok })
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
    },
    note(name, detail) { console.log(`NOTE  ${name}${detail ? '  | ' + detail : ''}`) },
    summary() {
      const failed = results.filter((r) => !r.ok)
      console.log(`\n${results.length - failed.length}/${results.length} 通过`)
      return failed.length
    },
  }
}

/** 本地 agent 名册 + 会话名册的最小夹具(项目组两条会话 + 一条私聊):够侧栏长出一级行与二级行。 */
function defaultFixtures(projectDir) {
  const at = (t) => ({ created_at: '2026-09-16 09:00:00', updated_at: `2026-09-16 ${t}` })
  const base = { summary: '', archived: false, model_id: 'm1', agent_config: null }
  return {
    agents: [
      { slug: 'xyra', name: 'Xyra', description: 'General assistant', createdBy: 'user', libraryDir: '/tmp/uiux-lib/xyra/Library' },
      { slug: 'orbit-one', name: 'Orbit One', description: 'Instrument agent', createdBy: 'user', libraryDir: '/tmp/uiux-lib/orbit-one/Library' },
    ],
    sessions: [
      { ...base, ...at('11:00:00'), id: 'fx-p1', title: 'Probe session one', project_path: projectDir, project_name: 'Probe Project', projectless: false },
      { ...base, ...at('10:30:00'), id: 'fx-p2', title: 'Probe session two', project_path: projectDir, project_name: 'Probe Project', projectless: false },
      { ...base, ...at('10:00:00'), id: 'fx-p3', title: 'Probe session three', project_path: projectDir, project_name: 'Probe Project', projectless: false },
    ],
  }
}

/** 桩引擎前面挂一层延迟代理:命中 delay.match 的 GET 晚 delay.ms 毫秒才转发(模拟真引擎/网络慢),其余原样转发(含 SSE)。 */
function startDelayProxy(stubUrl, delay) {
  const target = new URL(stubUrl)
  const server = http.createServer((req, res) => {
    let p = ''
    try { p = new URL(req.url || '/', 'http://x').pathname } catch { res.writeHead(400); res.end('{}'); return }
    const forward = () => {
      const up = http.request({ host: target.hostname, port: target.port, path: req.url, method: req.method, headers: req.headers },
        (ur) => { res.writeHead(ur.statusCode || 502, ur.headers); ur.pipe(res) })
      up.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' }); res.end('{}') })
      req.pipe(up)
    }
    if (req.method === 'GET' && delay.match.test(p)) setTimeout(forward, delay.ms)
    else forward()
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(() => r())),
  })))
}

/**
 * 起一份隔离的 Electron。opts:
 *  - delay:{ match: RegExp, ms } —— 给桩引擎的某些 GET 加延迟(见 startDelayProxy)
 *  - tag:临时目录前缀
 *  - overrideHome:true = 连 HOME 一起覆写(造物托管根 = <HOME>/Forsion-Dev/Project,不覆写会读用户真目录)
 *  - fixtures:{ agents, sessions }(缺省 defaultFixtures)
 *  - messages:桩引擎对任一会话回的消息列表(缺省空)
 *  - windowTimeoutMs:等待首窗的上限(慢盘上内置包冷播种可能耗时)
 *  - args:追加在应用目录之后的命令行参数(如冷启动带的 forsion:// 链接)
 * 返回 { app, win, home, projectDir, stub, close, userData, env }(userData / env 给「第二个实例」用)。
 */
async function launch(opts = {}) {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) {
    throw new Error('缺 out/main/main.js —— 先在本检出跑 npx electron-vite build')
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `forsion-${opts.tag || 'uiux'}-`))
  const userData = path.join(home, 'userdata')
  const vault = path.join(home, 'vault')
  const projectDir = path.join(home, 'Probe Project')
  const defaultDir = path.join(home, 'Default Workspace')
  for (const dir of [userData, `${userData}-dev`, vault, projectDir, defaultDir, path.join(home, 'Forsion-Dev', 'Project')]) fs.mkdirSync(dir, { recursive: true })
  const fx = opts.fixtures || defaultFixtures(projectDir)
  // 起到一半失败(桩 / 代理 / 写配置 / 起 Electron / 等首窗)也要把已起的东西全收掉,不留进程与临时目录。
  let stub = null
  let proxy = null
  let app = null
  const close = async () => {
    if (app) await app.close().catch(() => {})
    if (proxy) await proxy.close().catch(() => {})
    try { if (stub) stub.close() } catch { /* ignore */ }
    try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  try {
    stub = await startStubEngine({ agents: fx.agents, sessions: fx.sessions, messages: opts.messages, override: opts.stubOverride })
    proxy = opts.delay ? await startDelayProxy(stub.url, opts.delay) : null
    const backend = proxy ? proxy.url : stub.url
    // 未打包时主进程用 `<dir>-dev`,两份都种;笔记库也预置 —— 日历 Space 的可用性判定要 amadeusAvailable()。
    for (const dir of [userData, `${userData}-dev`]) {
      fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: backend, token: 'e2e', defaultWorkspaceDir: defaultDir }), 'utf8')
      fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }), 'utf8')
    }
    if (opts.beforeLaunch) await opts.beforeLaunch({ home, userData, backend, vault, projectDir })
    const env = { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: backend }
    if (opts.overrideHome) env.HOME = home
    // On Windows changing HOME alone does not change the user's workspace.
    if (opts.isolateWorkspace) env.FORSION_WORKSPACE_DIR = defaultDir
    try {
      // opts.recordVideo:Playwright 录屏(看动效手感用,{ dir, size }),缺省不录
      app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT, ...(opts.args || [])], cwd: ROOT, env, ...(opts.recordVideo ? { recordVideo: opts.recordVideo } : {}), ...(process.env.STAGE_ELECTRON ? { executablePath: process.env.STAGE_ELECTRON } : {}) }) // 走查用的单独身份 Electron,见 gui-verify §4.2
    } catch (e) {
      console.error('启动失败:多半是已有 dev 版 Electron 占着单实例锁。自己关掉那个实例再跑(本仪器不代为 pkill)。')
      throw e
    }
    const win = await app.firstWindow({ timeout: opts.windowTimeoutMs })
    win.on('pageerror', (e) => console.error('[renderer pageerror]', String((e && e.stack) || e).slice(0, 600)))
    return { app, win, home, projectDir, stub, close, userData, env }
  } catch (e) {
    await close()
    throw e
  }
}

/** 首启:定窗口尺寸 → 点掉引导 → 等工作区;space 给了就钉成启动 Space 并 reload 落进去。 */
async function boot(app, win, { space = 'tangu', width = 1440, height = 900 } = {}) {
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s.w, s.h), { w: width, h: height })
  await win.waitForSelector('#root', { timeout: 30_000 })
  await sleep(2000)
  const skip = win.getByRole('button', { name: /^(Skip onboarding|跳过引导)$/ }).first()
  await skip.waitFor({ timeout: 8000 }).then(() => skip.click()).catch(() => {})
  await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
  if (space) {
    await win.evaluate((s) => { localStorage.setItem('forsion_default_space', s); localStorage.removeItem('forsion_tangu_session_mode') }, space)
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await sleep(2000)
  }
}

/** Space id → 显示名(zh/en;id 找不到时的后备)。 */
const SPACE_NAMES = {
  tangu: ['Tangu'],
  home: ['主页', 'Home'],
  inbox: ['收件箱', 'Inbox'],
  amadeus: ['笔记', 'Notes', 'Amadeus'],
  calendar: ['日历', 'Calendar'],
}

/** 点 ribbon 上某个 Space,返回**是否真的切到了它**(活动 Space == id)。
 *  定位优先级(Codex 第一轮 F-1):① 条上格子的 data-id="space:<id>" ② 可访问名 aria-label(收起态 Ribbon 只有它,
 *  没有 title 也没有 .rb-label —— 以前只认后两者,默认收起的 Ribbon 上一个都点不中)③ 展开态的 .rb-label ④ 点「+N」从侧边流出浮层再找一遍
 *  (10-30 起「+N」= 侧边浮层,条本身不动;点中浮层里的行即收起)。按名字找时 aria-label / title / .rb-label **各自**比对 —— 有未读时 aria-label 是
 *  「收件箱,3 条未读」,不等于显示名,不能让它用 || 挡掉后面准确的 .rb-label(Codex 第三轮 H2-2)。
 *  real=true 走真鼠标(hit-test 在内);否则 element.click()。 */
async function enterSpace(win, id, { real = false, timeout = 4000 } = {}) {
  const names = SPACE_NAMES[id] || [id]
  const find = (root, byId) => `(() => {
    const names = ${JSON.stringify(names)}
    const byName = (x) => [x.getAttribute('aria-label'), x.getAttribute('title'), (x.querySelector('.rb-label')?.textContent || '').trim()]
      .some((v) => !!v && names.includes(v))
    const b = ${byId ? `document.querySelector('.rb-slot[data-id="space:${id}"] .rb-space')` : `[...document.querySelectorAll('${root} .rb-space')].find(byName)`}
    if (!b) return null
    const r = b.getBoundingClientRect()
    if (!${real}) b.click()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })()`
  let hit = (await win.evaluate(find(null, true))) || (await win.evaluate(find('.rb-top', false))) || (await win.evaluate(find('.rb-home', false)))
  if (!hit) {
    const more = win.locator('.rb-top .rb-more').first()
    if (await more.count().catch(() => 0)) {
      await more.click()
      await sleep(700) // 液滴倾倒 420ms:流完、真面板接手后真鼠标才点得中
      hit = (await win.evaluate(find(null, true))) || (await win.evaluate(find('.rb-more-fly', false)))
    }
  }
  if (!hit) return false
  if (real) await win.mouse.click(hit.x, hit.y)
  await win.evaluate(`document.querySelector('.rb-open-top .rb-more')?.click()`) // 点了行浮层已在收,这下被忽略;没点中时收起
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if ((await activeSpace(win)) === id) return true
    await sleep(80)
  }
  return false
}

/** Tangu 左栏头的入口页(12-12 起 Agents / 自动化 / 造物都并进 Tangu,不再是 Space)。
 *  agents / automation 是下钻(左栏换成名册 / 规则列表,头上一行「← X」= [data-act="X-back"]);
 *  artificial 在主区开卡片墙标签、左栏不动,它在前台时那一行 .active。page = null 回到会话列表。
 *  幂等:已经在那一页就不再点(重载后恢复出来的下钻态照认)。入口行不在(闸没开)返回 false,不等超时。
 *  Use the visible sidebar, including after restoring a profile in Tangu. Legacy startup can leave
 *  the previous Space id on disk, so the sidebar itself is the assertion here. */
const TANGU_HEAD = '.t2sw .t2o-head'
const TANGU_READY = {
  agents: '.t2sw .agents-roster:visible',
  automation: `${TANGU_HEAD} [data-act="automation-back"]:visible`,
  artificial: `${TANGU_HEAD} [data-act="artificial"].active:visible`,
}
const TANGU_CONTENT = { automation: '.t2sw .t2sw-plug:visible', artificial: '[data-artificial-root]:visible' }
async function enterTanguPage(win, page) {
  const anyBack = win.locator(`${TANGU_HEAD} [data-act$="-back"]:visible`).first()
  const agentsRow = win.locator(`${TANGU_HEAD} [data-act="agents"]:visible`).first()
  if (!await win.locator('.rb [data-space-id="tangu"][aria-current="page"]').count()) {
    await enterSpace(win, 'tangu')
  }
  const left = win.locator('.dv-edge-toggle').first()
  if (await left.getAttribute('aria-pressed') === 'false') await left.click()
  await agentsRow.or(anyBack).first().waitFor({ timeout: 15_000 })
  const ready = page ? win.locator(TANGU_READY[page]).first() : null
  const already = ready && await ready.isVisible().catch(() => false)
  if (!already && await anyBack.isVisible().catch(() => false)) {
    await anyBack.click()
    await agentsRow.waitFor({ timeout: 15_000 })
  }
  if (page && !already) {
    const row = win.locator(`${TANGU_HEAD} [data-act="${page}"]:visible`).first()
    if (!await row.count()) return false
    await row.click()
  }
  await (ready || agentsRow).waitFor({ timeout: 15_000 })
  if (TANGU_CONTENT[page]) await win.locator(TANGU_CONTENT[page]).first().waitFor({ timeout: 15_000 })
  return true
}
const openAgents = (win) => enterTanguPage(win, 'agents')
const openAutomation = (win) => enterTanguPage(win, 'automation')
const openCreations = (win) => enterTanguPage(win, 'artificial')
const openTanguChats = (win) => enterTanguPage(win, null)

/** 当前活动 Space id(spaceRegistry 写的 localStorage 键)。 */
const activeSpace = (win) => win.evaluate(() => localStorage.getItem('forsion_tangu_active_space'))

/** 用 Electron 的 capturePage 截整窗(不依赖 Playwright 截图的可见性判定)。 */
async function captureWindow(app, file) {
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
  fs.writeFileSync(file, Buffer.from(png, 'base64'))
  return file
}

module.exports = { ROOT, sleep, shotDir, makeReporter, defaultFixtures, launch, boot, enterSpace, enterTanguPage, openAgents, openAutomation, openCreations, openTanguChats, SPACE_NAMES, activeSpace, captureWindow }
