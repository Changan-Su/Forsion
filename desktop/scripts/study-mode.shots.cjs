/** 学习模式(插件加的 Chat 模式 plugin:study/study)真窗口截图 + 几条 DOM 事实。
 * 真 Electron / 真 ChatView;学习插件的界面半(extensions/forsion-study)装进临时 home,引擎那半由假引擎扮:
 * GET /agent/plugin-modes 回一个模式,插件的本机路由(/extensions/forsion-study/study/session/:id、/book)回一章「光合作用」。
 * 插件的 ctx.tangu.request 只在托管引擎下放行,所以起托管模式(会起一份真引擎进程,要求 tangu-agent/dist 已构建),
 * 渲染进程发往 /agent/** 与 /extensions/** 的请求由 route 改道到假引擎。
 * 使用临时 userData / TANGU_HOME / Vault 与假后端,不读写用户会话和笔记。
 * 跑法(先 build;可指向别的已构建检出):
 *   FORSION_APP_ROOT=<已构建的 desktop> node <仓根>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="学习模式截图" --eta=10 -- node scripts/study-mode.shots.cjs
 * 产物:$STUDY_SHOTS_OUT(缺省系统临时目录下 study-mode-shots/)里的 png + results.json;有断言不过时退出码 1。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP_ROOT = process.env.FORSION_APP_ROOT || ROOT
const PLUGIN = path.join(APP_ROOT, '..', 'extensions', 'forsion-study')
const OUT = process.env.STUDY_SHOTS_OUT || path.join(os.tmpdir(), 'study-mode-shots')
const MODE = 'plugin:study/study'
const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail })
  console.log(ok ? 'PASS' : 'FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400))
}

const at = (mins) => new Date(Date.now() - mins * 60_000).toISOString().replace('T', ' ').slice(0, 19)
const T = Date.now() - 30 * 60_000
const msg = (id, role, mins, content, more = {}) => ({ id, role, timestamp: T + mins * 60_000, created_at: at(30 - mins), content, ...more })
const fence = (head, body) => '```' + head + '\n' + body + '\n```'

const STUDY = 'study-photo', EMPTY = 'study-empty', TASK = 'task-plain'
const recordArgs = { chapter: '光合作用', topic: 'Calvin循环的场所', correct: false, sawAnswer: false }
const recordResult = { chapter: '光合作用', topic: 'Calvin循环的场所', level: 'learning', next: '2026-12-20', correct: false, sawAnswer: false }
const proseBody = [
  ['steps', '光合作用分两段,一次讲一段:\n\n' + fence('steps', '1. 光反应:类囊体膜上吸收光能,把水分解成氧气。\n2. 产出 ATP 和 NADPH,交给下一段用。\n3. 暗反应(Calvin 循环):用 ATP 和 NADPH 把 CO₂ 固定成糖。') + '\n\n先想想:第 3 步在叶绿体的哪个部位发生?'],
  ['hint', '没关系,先给两个提示,一个一个打开:\n\n' + fence('hint 1/2', '光反应在膜上,那暗反应需要膜吗?') + '\n\n' + fence('hint 2/2', '叶绿体里除了类囊体,剩下的液体部分叫什么?')],
  ['cite', '教材里是这样写的:\n\n' + fence('cite file="biology.pdf" page="2"', 'Calvin 循环发生在叶绿体基质中,所需的 ATP 和 NADPH 来自光反应。') + '\n\n答案是**叶绿体基质**。我把这一点记进学习本,明天再考你。'],
]
function studyMessages() {
  return [
    msg('u1', 'user', 0, '帮我复习光合作用,Calvin 循环在哪里进行我总记不住。'),
    msg('a1', 'model', 1, proseBody[0][1]),
    msg('u2', 'user', 2, '在类囊体上?'),
    msg('a2', 'model', 3, proseBody[1][1]),
    msg('u3', 'user', 4, '我不懂,直接讲给我听。'),
    msg('a3', 'model', 5, proseBody[2][1], {
      tool_calls: [{ id: 'rec1', type: 'function', function: { name: 'study_record', arguments: JSON.stringify(recordArgs) } }],
      tool_results: [{ tool_call_id: 'rec1', name: 'study_record', content: JSON.stringify(recordResult), isError: false }],
    }),
  ]
}
// 任务模式的对照会话:同样的围栏块,不点名 prose 就该原样当代码块
function taskMessages() {
  return [msg('t1', 'user', 0, '同样的内容,任务模式里看看。'), msg('t2', 'model', 1, proseBody.map((x) => x[1]).join('\n\n'))]
}
const subject = {
  chapter: '光合作用', dueCount: 1,
  topics: [
    { name: '光反应的产物', level: 'mastered', next: '2026-12-28' },
    { name: 'Calvin循环的场所', level: 'learning', next: '2026-12-20' },
    { name: '光呼吸', level: 'not-started', next: null },
  ],
}
const book = { chapters: { 光合作用: { topics: Object.fromEntries(subject.topics.map((t) => [t.name, { level: t.level, next: t.next }])) } } }
const pluginModes = {
  enabled: true,
  modes: [{ id: MODE, plugin: 'study', mode: 'study', name: { zh: '学习', en: 'Study' }, fingerprint: 'f', kind: 'fact',
    tools: { host: [], own: ['study_due', 'study_record'] }, memoryWrite: 'agent', approvalCeiling: 'readonly',
    facing: ['none', 'project'], off: ['delivery'], contract: '' }],
}

async function main() {
  if (!fs.existsSync(path.join(APP_ROOT, 'out/main/main.js'))) throw new Error(`先在 ${APP_ROOT} 构建(缺 out/main/main.js)`)
  if (!fs.existsSync(path.join(APP_ROOT, '..', 'tangu-agent', 'dist'))) throw new Error(`托管模式要起真引擎:先在 ${path.join(APP_ROOT, '..', 'tangu-agent')} 构建 dist`)
  if (!fs.existsSync(path.join(PLUGIN, 'manifest.json'))) throw new Error(`找不到学习插件:${PLUGIN}`)
  fs.mkdirSync(OUT, { recursive: true })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-study-shots-'))
  const userdata = path.join(home, 'userdata')
  const vault = path.join(home, 'vault')
  const project = path.join(home, 'Biology')
  for (const d of [userdata, vault, project]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(project, 'biology.pdf'), '%PDF-1.4\n')
  fs.writeFileSync(path.join(vault, 'Notes.md'), '# Notes\n')
  const installed = path.join(home, 'plugins', 'forsion-study')
  fs.cpSync(PLUGIN, installed, { recursive: true })
  // 插件的 minAppVersion 可能比被测构建的版本号新(插件先于发版写好):只改临时副本,让门禁放行
  const appVersion = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')).version
  const manifestPath = path.join(installed, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (manifest.minAppVersion) {
    const n = (v) => String(v).split('.').map((x) => parseInt(x, 10) || 0)
    const [a, b] = [n(manifest.minAppVersion), n(appVersion)]
    const newer = a.some((x, i) => x !== b[i]) && a.find((x, i) => x !== b[i]) > b[a.findIndex((x, i) => x !== b[i])]
    if (newer) {
      console.log(`note: 插件 minAppVersion ${manifest.minAppVersion} > 构建版本 ${appVersion},临时副本改成 ${appVersion}`)
      fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, minAppVersion: appVersion }, null, 2))
    }
  }

  const base = { summary: '', archived: false, model_id: 'm1', project_path: project, project_name: 'Biology', projectless: false }
  const row = (id, title, mins, mode) => ({ ...base, id, title, created_at: at(mins + 30), updated_at: at(mins),
    ...(mode ? { mode } : {}), agent_config: { execMode: 'host', cwd: project, agentSlug: 'xyra', ...(mode ? { mode, modeFingerprint: 'f' } : {}) } })
  const seenPlugin = []
  const stub = await startStubEngine({
    agents: [{ slug: 'xyra', name: 'Xyra', description: 'General assistant', createdBy: 'user' }],
    sessions: [row(STUDY, '复习光合作用', 1, MODE), row(EMPTY, '新的学习', 2, MODE), row(TASK, '任务模式对照', 3, null)],
    override: async ({ path: p }) => {
      if (p === '/agent/runs') return { runs: [] }
      if (p === '/agent/plugin-modes') return pluginModes
      const m = p.match(/^(?:\/agent)?\/extensions\/forsion-study\/study(\/.*)$/)
      if (m) {
        seenPlugin.push(m[1])
        if (m[1] === '/book') return book
        const s = m[1].match(/^\/session\/(.+)$/)
        if (s) return { subject: decodeURIComponent(s[1]) === STUDY ? subject : null }
      }
      const mm = p.match(/^\/agent\/sessions\/([^/]+)\/messages$/)
      if (mm) return { messages: mm[1] === STUDY ? studyMessages() : mm[1] === TASK ? taskMessages() : [] }
    },
  })
  for (const dir of [userdata, `${userdata}-dev`]) {
    fs.mkdirSync(dir, { recursive: true })
    // 插件的 ctx.tangu.request 只在托管引擎下放行:起托管模式(需要被测检出有 tangu-agent/dist),渲染进程的请求再由 route 改道到假引擎
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({
      mode: 'managed', backendUrl: stub.url, token: 'e2e', cloudUrl: 'http://127.0.0.1:9',
      sandbox: 'none', browserEnabled: false, defaultWorkspaceDir: project, modelId: 'm1', unitHostEnabled: false,
    }))
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
  }

  let app
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${userdata}`, '--lang=zh-CN', APP_ROOT], cwd: ROOT,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1' },
    })
    const win = await app.firstWindow({ timeout: 60_000 })
    const toStub = async (route) => {
      const url = new URL(route.request().url())
      await route.continue({ url: `${stub.url}${url.pathname}${url.search}` })
    }
    await app.context().route('**/agent/**', toStub)
    await app.context().route('**/extensions/**', toStub)
    if (process.env.STUDY_SHOTS_DEBUG) win.on('console', (m) => { const t = m.text(); if (/plugin|amadeus|study|模式/i.test(t)) console.log('[console]', t.slice(0, 300)) })
    win.on('pageerror', (e) => console.error('[renderer pageerror]', String((e && e.stack) || e).slice(0, 400)))
    const setSize = (w, h) => app.evaluate(({ BrowserWindow }, s) => { const b = BrowserWindow.getAllWindows()[0]; b.setMinimumSize(320, 400); b.setSize(s.w, s.h) }, { w, h })
    await setSize(1280, 860)
    await win.waitForSelector('#root', { timeout: 40_000 })
    await win.waitForFunction(async () => (await window.tangu.getConfig()).backendState?.state === 'ready', null, { timeout: 60_000 })
    await win.evaluate(() => { localStorage.setItem('forsion_default_space', 'tangu'); localStorage.setItem('forsion_theme_pref', 'light') })
    await win.reload({ waitUntil: 'domcontentloaded' })
    check('首启引导已跳过', await skipOnboarding(win))
    const view = win.locator('.t2-chat-view').first()
    await view.waitFor({ timeout: 30000 })
    await win.mouse.move(1, 1)

    const open = async (title) => {
      await win.locator('.t2s-srow, .t2o-row').filter({ hasText: title }).first().click()
      await win.waitForTimeout(1200)
    }
    const shot = async (name) => { await win.waitForTimeout(400); await win.screenshot({ path: path.join(OUT, name) }) }
    const facts = () => view.evaluate((el) => {
      const q = (s) => el.querySelectorAll(s).length
      return {
        steps: q('.mode-steps'), hint: q('.mode-hint'), cite: q('.mode-cite'),
        rawFences: [...el.querySelectorAll('pre code')].map((c) => c.className).filter((c) => /steps|hint|cite/.test(c)).length,
        quick: [...el.querySelectorAll('.t2c-quick .t2c-quick-btn')].filter((b) => !b.classList.contains('t2c-quick-more')).map((b) => b.textContent.trim()),
        quickMore: q('.t2c-quick .t2c-quick-more'),
        subject: (document.querySelector('.t2-subject')?.textContent || '').trim(),
        progress: (document.querySelector('.t2-summary-host .st-progress')?.textContent || '').trim().slice(0, 120),
        railHeads: [...document.querySelectorAll('.t2-card-head')].filter((e) => e.getClientRects().length > 0).map((e) => (e.innerText || '').trim()).filter(Boolean),
        record: [...el.querySelectorAll('*')].some((n) => n.childElementCount === 0 && /study_record|记进学习本|学习本/.test(n.textContent || '')),
      }
    })

    const pill = () => view.locator('.mode-pill-btn .t2c-pill-label').first().textContent({ timeout: 3000 }).then((x) => (x || '').trim(), () => '')
    // 输入框药丸的插件模式清单只在打开模式菜单时拉一次(Composer2 openMenu === 'mode'):开一下菜单再收起,药丸才写得出模式名
    const refreshModes = async () => {
      await view.locator('.mode-pill-btn').first().click().catch(() => {})
      await win.waitForTimeout(500)
      await win.keyboard.press('Escape')
      await win.waitForTimeout(300)
    }
    // 等插件登记好模式(插件 enable → registerChatMode → 引擎闸探针)再开会话
    await win.waitForTimeout(2500)
    await open('复习光合作用')
    await view.locator('.mode-steps, pre code').first().waitFor({ timeout: 20000 }).catch(() => {})
    await win.locator('.t2-summary-host .st-progress').first().waitFor({ timeout: 8000 }).catch(() => {})
    await win.waitForTimeout(800)
    const coldPill = await pill()
    await refreshModes()
    const warmPill = await pill()
    console.log('mode pill', JSON.stringify({ cold: coldPill, afterMenu: warmPill }))
    check('冷开学习会话时药丸就写「学习」(不用先开模式菜单)', coldPill === '学习', coldPill)
    check('开过模式菜单后药丸写「学习」', warmPill === '学习', warmPill)
    const f = await facts()
    console.log('study facts', JSON.stringify(f))
    console.log('plugin routes hit', JSON.stringify([...new Set(seenPlugin)]))
    check('steps 块画成分步卡,不是代码块', f.steps === 1 && f.rawFences === 0, f)
    check('hint 1/2、2/2 画成两张折叠提示', f.hint === 2, f.hint)
    check('cite 画成来源卡', f.cite === 1, f.cite)
    check('快捷动作行 4 个按钮', f.quick.length === 4, f.quick)
    check('课题条显示章节', f.subject.includes('光合作用'), f.subject)
    check('右栏进度卡有这一章', f.progress.includes('光合作用'), f.progress)
    await shot('study-light.png')
    // 窗口装不下整段对话:滚到分步块再拍一张
    await view.locator('.mode-steps').first().scrollIntoViewIfNeeded().catch(() => {})
    await shot('study-light-top.png')

    await win.locator('.mode-hint-head').first().click().catch((e) => console.log('hint click:', e.message.split('\n')[0]))
    await win.waitForTimeout(400)
    const opened = await view.evaluate((el) => [...el.querySelectorAll('.mode-hint')].map((h) => !!h.querySelector('.mode-hint-body')))
    check('点开提示 1 后只展开第 1 张', opened[0] === true && opened[1] === false, opened)
    await view.locator('.mode-hint').first().scrollIntoViewIfNeeded().catch(() => {})
    await shot('study-hint-open.png')

    // 学习模式的过程默认折叠(process: 'folded'),收成「看过程」一行:点开,再展开那一组,看 study_record 的调用与结果
    await view.locator('.t2-dm-work[data-dm-work="closed"] button, .t2-dm-work[data-dm-work="closed"]').last().click().catch((e) => console.log('看过程:', e.message.split('\n')[0]))
    await win.waitForTimeout(400)
    const group = view.locator('.tool-group-head[aria-expanded="false"]').last()
    if (await group.count()) { await group.click().catch(() => {}); await win.waitForTimeout(300) }
    const toolRow = view.locator('.tool-row-head[aria-expanded="false"]').last()
    if (await toolRow.count()) { await toolRow.click().catch(() => {}); await win.waitForTimeout(300) }
    const recordText = await view.evaluate((el) => [...el.querySelectorAll('.tool-row, .tool-group')].map((r) => r.textContent || '').join(' | ').slice(0, 300))
    check('展开后看得到 study_record 这一步', /study_record|学习本|Calvin/.test(recordText), recordText)
    await view.locator('.tool-row').last().scrollIntoViewIfNeeded().catch(() => {})
    await shot('study-record-open.png')

    await win.evaluate(() => localStorage.setItem('forsion_theme_pref', 'dark'))
    await win.reload({ waitUntil: 'domcontentloaded' })
    await view.waitFor({ timeout: 30000 })
    await win.waitForTimeout(2500)
    await open('复习光合作用')
    await view.locator('.mode-steps').first().waitFor({ timeout: 15000 }).catch(() => {})
    await refreshModes()
    await win.waitForTimeout(800)
    await shot('study-dark.png')
    await win.evaluate(() => localStorage.setItem('forsion_theme_pref', 'light'))
    await win.reload({ waitUntil: 'domcontentloaded' })
    await view.waitFor({ timeout: 30000 })
    await win.waitForTimeout(2500)
    await open('复习光合作用')
    await view.locator('.mode-steps').first().waitFor({ timeout: 15000 }).catch(() => {})
    await refreshModes()

    await setSize(460, 860)
    await win.waitForTimeout(1200)
    const narrow = await view.evaluate((el) => [...el.querySelectorAll('.t2c-quick .t2c-quick-btn')].filter((b) => b.getClientRects().length).map((b) => b.textContent.trim()))
    check('窄窗快捷动作 = 前两个 + ＋', narrow.length === 3 && narrow[2] === '＋', narrow)
    await shot('study-narrow-window.png')
    await setSize(1280, 860)
    await win.waitForTimeout(800)

    await open('新的学习')
    await win.locator('.st-start').first().waitFor({ timeout: 10000 }).catch(() => {})
    await win.waitForTimeout(600)
    await win.waitForTimeout(1500)
    const start = await win.evaluate(() => (document.querySelector('.st-start')?.textContent || '').trim().slice(0, 80))
    const startSeen = await win.evaluate(() => {
      const el = document.querySelector('.st-start')
      if (!el) return null
      const r = el.getBoundingClientRect()
      const chain = []
      for (let n = el; n && n !== document.body; n = n.parentElement) {
        const c = getComputedStyle(n)
        if (c.opacity !== '1' || c.visibility !== 'visible' || c.display === 'none') chain.push(`${n.className}:${c.opacity}/${c.visibility}/${c.display}`)
      }
      return { x: r.left, y: r.top, w: r.width, h: r.height, hidden: chain.slice(0, 4) }
    })
    const colH = await view.evaluate((el) => ({ view: el.getBoundingClientRect().height, col: el.querySelector('.t2-chat-col')?.clientHeight, composer: el.querySelector('.composer-anchor')?.offsetHeight }))
    console.log('start card box', JSON.stringify(startSeen), JSON.stringify(colH))
    check('空学习会话显示开场卡', start.includes('从哪儿开始'), start)
    await shot('study-empty.png')

    await open('任务模式对照')
    await view.locator('pre code, .mode-steps').first().waitFor({ timeout: 15000 }).catch(() => {})
    await win.waitForTimeout(800)
    const tf = await facts()
    console.log('task facts', JSON.stringify(tf))
    check('任务模式:没有分步 / 提示 / 来源卡', tf.steps + tf.hint + tf.cite === 0, tf)
    check('任务模式:围栏原样当代码块', tf.rawFences >= 3, tf.rawFences)
    check('任务模式:没有快捷动作行与课题条', tf.quick.length === 0 && !tf.subject, tf)
    check('任务模式:小结栏里没有学习插件的卡', !tf.railHeads.some((h) => /学习进度|开始学习|课题/.test(h)), tf.railHeads)
    await shot('task-control.png')

    await open('复习光合作用')
    await view.locator('.mode-steps').first().waitFor({ timeout: 15000 }).catch(() => {})
    // 窄窗时侧栏占掉大半宽度:另把聊天列本身压到 460 宽拍一张(同 chat-layout.check 的做法)
    await view.evaluate((el) => { el.style.height = `${el.getBoundingClientRect().height}px`; el.style.flex = 'none'; el.style.width = '460px' })
    await win.waitForTimeout(600)
    const narrowCol = await view.evaluate((el) => [...el.querySelectorAll('.t2c-quick .t2c-quick-btn')].filter((b) => b.getClientRects().length).map((b) => b.textContent.trim()))
    check('460 宽聊天列快捷动作 = 前两个 + ＋', narrowCol.length === 3 && narrowCol[2] === '＋', narrowCol)
    await win.waitForTimeout(300)
    const clip = await view.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height } })
    await win.screenshot({ path: path.join(OUT, 'study-narrow.png'), clip })
  } catch (error) {
    const w = app?.windows()[0]
    if (w) {
      await w.screenshot({ path: path.join(OUT, 'failure.png') }).catch(() => {})
      console.error((await w.locator('body').innerText().catch(() => '')).slice(0, 1600))
    }
    throw error
  } finally {
    fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2))
    await app?.close().catch(() => {})
    await stub.close()
    try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
    const bad = results.filter((r) => !r.ok).length
    console.log(`${results.length - bad}/${results.length} passed; shots: ${OUT}`)
    if (bad) process.exitCode = 1
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
