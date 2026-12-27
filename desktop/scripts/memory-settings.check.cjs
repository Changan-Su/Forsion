/**
 * check:memorysettings —— 设置 › 记忆在真设置浮窗里(12-05 史官退场第 2 步)。bgquota-settings 台架只挂组件 + 桩导航,
 * 这里走真的那一串:设置浮窗的导航 → SettingsModal 的 goTab / viaMain → floatingPanel 白名单 → 主进程 showMainWindow → Root 的处理。
 *
 *  A 导航:「记忆」在 AI 那一组、紧跟 Agent 后面;点进去是本机四块。
 *  B 旧链接进入名册的卜算子分组，点「去设置」→ 浮窗里落到记忆页。
 *  C 记忆页改一项:只发 memory 键(本机绝不带 historian 开关键)。
 *  D 三行「管理」经主窗代办:画像 → 主窗「我」资料页的画像分区;各 Agent → 缺省 Agent 的成长 › 记忆;
 *    打开当前项目(浮窗带着打开它时的会话)→ 主窗项目详情里的项目记忆。
 *  E 聊天右栏:没有史官状态条([data-historian-status]),但后台记忆维护的观察者还在轮询(提醒 / 留痕 / 图标回流靠它)。
 *
 * 跑:npm run build 之后 `npm run check:memorysettings`。隔离 userData / TANGU_HOME + 桩引擎,不碰 ~/.forsion,不调模型。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const { enterSpace } = require('./lib/uiux-electron.cjs')

const ROOT = path.resolve(__dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-memory-settings-'))
const shots = process.env.SETTINGS_SHOTS || path.join(home, 'shots')
fs.mkdirSync(shots, { recursive: true })
const projectDir = path.join(home, 'demo-project')
fs.mkdirSync(projectDir, { recursive: true })
const SESSION = 'mem-s1'

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  | ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`)
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, timeout = 8000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    try { if (await fn()) return true } catch { /* retry */ }
    await pause(80)
  }
  return false
}

const base = { summary: '', archived: false, model_id: 'm1', created_at: '2026-12-05 09:00:00', updated_at: '2026-12-05 09:30:00' }
const sessions = [{ ...base, id: SESSION, title: '记忆页会话', project_path: projectDir, project_name: 'Demo Project', projectless: false, agent_config: { cwd: projectDir, execMode: 'host' } }]
const messages = [
  { id: 'mm1', session_id: SESSION, role: 'user', content: '帮我看看这个项目', timestamp: '2026-12-05 09:00:00' },
  { id: 'mm2', session_id: SESSION, role: 'model', content: '好的。', agent_slug: 'xyra', timestamp: '2026-12-05 09:00:05' },
]
const agents = ['xyra','muse'].map((slug) => ({ slug, name: slug==='muse'?'卜算子':'Xyra', description: 'Project coordination', tools: [], model: '', thinkingLevel: '', maxIterations: null, approvalMode: '', systemPrompt: 'Be precise.', soul: '', createdBy: 'user', libraryDir: path.join(home, slug, 'Library') }))
const special = {
  historian: { enabled: true, modelId: '', everyRounds: 3, firstRoundTrigger: true, mode: 'independent', prompt: '', harnessCandidates: true, autoEmoji: true },
  muse: { enabled: true, modelId: '', restartWindowHours: 1, maxRestartsPerWindow: 3, maxIterationsPerCycle: 20, maxTodosPerWindow: 5, supervisorPollMinutes: 5, activeHours: null, allowedFolders: [], mode: 'ask', heartbeatMinutes: 120, notify: 'immediate', escalateTo: '' },
  memory: { remember: true, pastSessions: true, dailyTidy: true, chatModelFallback: true, fillIn: true, everyRounds: 3, summary: true, autoTitle: true, titleFollows: false, autoEmoji: true, harnessCandidates: true },
}
const posts = []
let historianPolls = 0

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) {
    console.error('缺 out/main/main.js —— 先跑 npm run build')
    process.exit(2)
  }
  const stub = await startStubEngine({
    sessions, messages, agents,
    override: async ({ path: p, method, body }) => {
      if (p === '/agent/special/super')return {enabled:true,social:true,share:true,autoShare:false,autonomy:'independent',pace:120,cap:0,total:1000000,life:15,socialShare:15,hours:5,focus:'',model:'',entries:[],impressions:{},spent:0,criterion:'',reviewSkill:'',ledger:[]}
      if (p === '/agent/special/config' && method === 'GET') return { config: special, defaults: { historianPrompt: '' } }
      if (p === '/agent/special/config' && method === 'POST') {
        const b = await body()
        posts.push(b)
        Object.assign(special.memory, b.memory || {})
        Object.assign(special.muse, b.muse || {})
        return { config: special }
      }
      if (p === '/agent/special/historian/activity') { historianPolls++; return { activity: [] } }
      // 跳转落点的真页面要的数据(桩引擎缺省没有):「我」的文档 / 画像条目、Agent 的记忆
      if (method === 'GET' && /^\/agent\/human\/[^/]+\/entries$/.test(p)) return { version: 'v1', entries: [] }
      if (method === 'GET' && /^\/agent\/human\/SOUL\.md\/move$/.test(p)) return { items: [], scannedAt: null, missed: [], scanning: null, scanError: null }
      if (method === 'GET' && /^\/agent\/human\/SOUL\.md\/overflow$/.test(p)) return { items: [] }
      if (method === 'GET' && /^\/agent\/human\/SOUL\.md\/organize$/.test(p)) return { available: false, history: [] }
      if (method === 'GET' && /^\/agent\/human\/[^/]+$/.test(p)) return { content: '', version: 'v1', updatedAt: 1 }
      if (method === 'GET' && /^\/agent\/agents\/[^/]+\/memory$/.test(p)) return { version: 'v1', content: '', entries: [], tombstones: [], updatedAt: 1 }
      if (p.startsWith('/agent/agents/') && p.endsWith('/memory/dream')) return { config: { enabled: true, modelId: '', timeoutMs: 60000, maxOutputTokens: 4096, intervalHours: 6 }, status: { state: 'idle', running: false }, candidates: 0 }
      if (p.startsWith('/agent/agents/') && p.endsWith('/memory/revisions')) return { revisions: [] }
      if (p.startsWith('/agent/agents/') && p.endsWith('/memory/organize') && method === 'GET') return { available: false, history: [] }
      if (p.startsWith('/agent/agents/') && p.endsWith('/memory/layers')) return { __code: 404, body: { detail: 'no layers' } } // 没分层的老库样子
      if (p.startsWith('/agent/agents/') && p.endsWith('/logs') && method === 'GET') return { dates: [] }
      return undefined
    },
  })
  const userdata = path.join(home, 'userdata')
  for (const dir of [userdata, `${userdata}-dev`]) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e' }))
  }
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ sandbox: 'auto' }))
  let app
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${userdata}`, '--lang=zh-CN', ROOT], cwd: ROOT,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url },
    })
    const main = await app.firstWindow()
    const pageErrors = []
    main.on('pageerror', (e) => pageErrors.push(String(e && e.stack || e).slice(0, 400)))
    main.on('console', (m) => { if (m.type() === 'error') pageErrors.push(m.text().slice(0, 400)) })
    await main.waitForSelector('#root', { timeout: 40000 })
    check('主窗已离开首启引导', await skipOnboarding(main))

    // ── E 聊天右栏 ──
    // 首启落在主页:点 Tangu 卡上的「继续:记忆页会话」(右侧最近那张会被首启提示盖住)
    for (let i = 0; i < 6; i++) {
      const row = main.getByText(/继续[:：]\s*记忆页会话/).first()
      if (await row.count().catch(() => 0)) { await row.click().catch(() => {}); break }
      await pause(500)
    }
    const surface = `[data-chat-surface="chat"][data-session-id="${SESSION}"]`
    let opened = await main.waitForSelector(surface, { timeout: 8000 }).then(() => true, () => false)
    if (!opened) { // 主页没有这张卡,或者卡片只进了 Tangu Space(新会话):进 Tangu Space 点左栏里那一行
      await enterSpace(main, 'tangu').catch(() => {})
      await main.getByText('记忆页会话', { exact: true }).first().waitFor({ timeout: 10000 }).catch(() => {})
      await main.getByText('记忆页会话', { exact: true }).first().click().catch(() => {})
      opened = await main.waitForSelector(surface, { timeout: 15000 }).then(() => true, () => false)
    }
    if (!opened) await main.screenshot({ path: path.join(shots, 'e-not-opened.png') })
    check('E 会话打开了', opened)
    const before = historianPolls
    await pause(6000)
    check('E 聊天里没有史官状态条', (await main.locator('[data-historian-status]').count()) === 0)
    check('E 后台记忆维护的观察者还在轮询(6 秒里至少 2 次)', historianPolls - before >= 2, { before, after: historianPolls })
    await main.screenshot({ path: path.join(shots, 'chat-rail.png') })

    const openSettings = async (params) => {
      await main.evaluate((p) => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: p }), params)
      let fl = null
      await waitFor(async () => { fl = app.windows().find((w) => w.url().includes('window=floating')); return !!fl }, 15000)
      if (!fl) throw new Error('settings floating window missing')
      await fl.locator('.settings-nav').waitFor({ timeout: 30000 })
      return fl
    }

    // ── A 导航 ──
    let fl = await openSettings({ tab: 'memory', session: sessions[0] })
    const navOrder = await fl.evaluate(() => [...document.querySelectorAll('.settings-nav-section, .settings-nav-group')].map((g) => [...g.querySelectorAll('button, a')].map((b) => b.textContent.trim()).filter(Boolean)))
    const flat = navOrder.find((labels) => labels.includes('记忆')) || []
    const at = flat.indexOf('记忆')
    check('A 「记忆」在 Agent 后面、同一组', at > 0 && /^Agent/.test(flat[at - 1]), flat)
    const memoryRoot = fl.locator('[data-memory-settings="local"]')
    check('A 「记忆」导航项有自己的图标', await fl.evaluate(() => { const b = [...document.querySelectorAll('.settings-nav button, .settings-nav a')].find((x) => x.textContent.trim() === '记忆'); return !!b && !!b.querySelector('svg') }))
    check('A 点进去是本机记忆页', await waitFor(async () => (await memoryRoot.count()) > 0, 10000))
    const anchors = await fl.locator('[data-memory-settings] [data-setting-anchor]').evaluateAll((els) => els.map((e) => e.getAttribute('data-setting-anchor')))
    check('A 四块都在', ['memory-chat', 'memory-yours', 'memory-fill', 'memory-titles'].every((a) => anchors.includes(a)), anchors)
    await fl.screenshot({ path: path.join(shots, 'memory-settings-window.png') })

    // ── C 改一项只发 memory 键 ──
    await fl.locator('[data-setting-anchor="memory-past-sessions"] [role="switch"]').click()
    check('C 关「搜索和引用过去的对话」只发 {memory:{pastSessions:false}}', await waitFor(async () => JSON.stringify(posts.at(-1)) === '{"memory":{"pastSessions":false}}', 5000), posts.at(-1))

    // ── D 三行「管理」经主窗代办(点了设置浮窗会关,每行重开一次) ──
    const manage = async (anchor, name) => {
      fl = await openSettings({ tab: 'memory', session: sessions[0] })
      await fl.locator('[data-memory-settings="local"]').waitFor({ timeout: 10000 })
      const btn = fl.locator(`[data-setting-anchor="${anchor}"]`).getByRole('button', name ? { name } : undefined)
      if (!(await btn.count())) return false
      await btn.first().click()
      return true
    }
    const selectedTabs = () => main.locator('[role="tab"][aria-selected="true"]').allTextContents().then((x) => x.map((s) => s.trim()))
    check('D 画像那行有「管理」', await manage('memory-portrait'))
    let tabs = []
    check('D 画像 → 主窗「我」资料页的画像分区', await waitFor(async () => { tabs = await selectedTabs(); return tabs.includes('画像') }, 10000), tabs)
    check('D 设置浮窗随跳转关掉', await waitFor(async () => !app.windows().some((w) => w.url().includes('window=floating')), 5000))
    check('D 各 Agent 的记忆那行有「管理」', await manage('memory-agents'))
    check('D 各 Agent 的记忆 → 主窗缺省 Agent(xyra)的成长 › 记忆', await waitFor(async () => (await main.locator('[data-testid="agent-memory-panel"][data-agent-slug="xyra"]').count()) > 0, 10000))
    await main.screenshot({ path: path.join(shots, 'main-after-agent.png') })
    check('D 跳转后主窗没有整页报错', (await main.getByText('这一页没能打开').count()) === 0, pageErrors.filter((e) => !/ERR_(FILE_NOT_FOUND|CONNECTION_REFUSED)/.test(e)).slice(-3))
    check('D 浮窗带着会话打开时有「打开当前项目」', await manage('memory-projects', '打开当前项目'))
    // 桩引擎是 external 模式:项目详情的正文只在本地引擎上有,这里认落点 = 这个项目的详情、「配置」页签(项目记忆所在)
    check('D 打开当前项目 → 主窗这个项目的详情 ›「配置」', await waitFor(async () => { tabs = await selectedTabs(); return tabs.includes('配置') && (await main.getByText(/Demo Project|demo-project/).count()) > 0 }, 10000), tabs)
    await main.screenshot({ path: path.join(shots, 'main-after-project.png') })
    fl = await openSettings({ tab: 'memory' })
    await fl.locator('[data-memory-settings="local"]').waitFor({ timeout: 10000 })
    check('D 没有当前会话时项目那行不给按钮', (await fl.locator('[data-setting-anchor="memory-projects"]').getByRole('button').count()) === 0)

    // ── B 卜算子页「去设置」→ 记忆页 ──
    await main.evaluate(() => window.tangu.openFloatingPanel({id:'settings',title:'Settings',builtin:'settings',params:{tab:'agents/ag-special'}}))
    const groups=main.locator('[data-agent-profile=muse] [data-muse-groups]').first()
    await groups.waitFor({timeout:15000})
    check('B 旧设置链接打开卜算子名册的心跳分组',await groups.locator('[data-group=heart]').getAttribute('aria-pressed')==='true')
    await groups.locator('[data-group=activity]').click()
    const fillRow = main.locator('[data-special-fillin]').first()
    check('B 自主活动有记忆补记入口',await waitFor(()=>fillRow.isVisible(),10000))
    await fillRow.locator('button').click()
    await waitFor(()=>{fl=app.windows().find(w=>w.url().includes('window=floating'));return !!fl},10000)
    check('B 「去设置」→ 浮窗落到记忆页', await waitFor(async () => (await fl.locator('[data-memory-settings="local"]').count()) > 0, 10000))

  } catch (error) {
    check('runner 未捕获异常', false, String(error && error.stack || error).slice(0, 600))
  } finally {
    await app?.close().catch(() => {})
    await Promise.resolve(stub.close?.())
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过 · 截图 ${shots}`)
  process.exit(failed.length ? 1 : 0)
}

main()
