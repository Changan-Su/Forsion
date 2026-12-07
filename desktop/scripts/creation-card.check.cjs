/** 作品卡(```forsion-creation)的真 Electron 仪器:真组件 / store × 可编剧假引擎 × 主进程造物 IPC 换桩
 *  (台架的托管根是真实的 ~/Forsion(-Dev)/Project,不能往那里建东西)。钉住:
 *  ① 无 path 的卡「做成作品」→ products:create(名字)→ PATCH 会话 project_path / project_name + 会话配置 cwd 指过去
 *     → 替用户发「接着做」(POST /agent/runs,同一会话)→ 卡片完成态;围栏原文不进正文;
 *  ② 有 path 的卡「加入造物」→ products:register(工作目录内的绝对路径, within = 工作目录)→ **原地**加入(不复制)
 *     → 会话工作目录切到那个文件夹本身,不替用户发消息;完成态由 products:isCreation 判;
 *  ③ path 爬出工作目录 → 没有「加入」按钮,只有说明 +「不用了」;点「不用了」它离开卡片堆,流里写「不用了」;
 *  10-23 起作品卡是交互卡片:7 天内没处理的进对话末尾的卡片堆,流里原处只留一行(指过去 / 结局);
 *  ⑤ 过了 7 天的不进卡片堆,原处照旧摆整张;
 *  ⑥ 引擎收尾补上的作品卡(tangu-agent services/creationCardCheck.ts,#1067):不是预置历史,而是真走一遍 token → done 的
 *     reducer。事件顺序照 agentLoop:use_skill 装载 forsion-creations → 原回复逐段直播 → status creation_card_nudge →
 *     试探那一发的 llm_call(sending / accepted,正文不直播)→ status creation_card_nudge_result → 一次性 token(追加段)→
 *     done{content = 终稿, toolOffsets}。追加段逐字取自引擎 followUpOutcome + appendFinal 的拼法:
 *       a 原回复没卡、以「请点下面的按钮创建项目。」收尾 → 追加「空行 + 代码块」;直播时不出卡(卡只在 done 上画)、
 *         done 后正好一张(卡片堆一张 + 流里一行),done 后那次会话列表刷新之后还在,点「做成作品」走 ① 同一条创建流程;
 *         直播阶段卡和围栏都不上屏,追加段被消费的信号借「模型等待详情」那一行(试探那一发挂上、追加段的 token 清掉);
 *       b 原回复把开栏写在句尾、下一行的 ``` 反倒开了个空围栏 → 引擎先补一行收口再空行 + 代码块 → 卡画得出来;
 *         原回复末尾多出的空代码框照实记数(不当失败,那是模型写坏的围栏;12-07 实测挂住时就有 1 个,补上收口后还是 1 个,
 *         粘在句尾的开栏连同 name 行「```forsion-creation name: …」作为字面文本留在正文里);
 *       c 负对照:追加段不带空行、直接粘在句尾(token 与终稿同样粘着)→ 不出卡,且 run 确实收尾、原文确实上屏;
 *       c2 只观察:直播段粘着、终稿带空行(修之前的引擎)→ 记卡数与正文里漏出的围栏原文,不判红绿。12-07 实测:卡照样出
 *         (卡和卡片堆按终稿 content 认),但 done 时去空白比对留下了直播段,正文里漏出「```forsion-creation name: …」和一个
 *         空代码框 —— 追加段带的那个空行护的是正文干净,卡本身靠终稿;
 *       d 两个 status 都不在界面上显示成原始阶段名(各自单独到达后取样,外加整个 ⑥ 期间的 DOM 变动监视,一闪而过的也算)。
 *  ④ 截图(观感自查)。先 npm run build,再 npm run check:creationcard;--nc = 负对照(围栏换成 text,卡片不该出现 → 该出卡的各条全红;
 *     6a-1 / 6a-2 / 6c 本来就判「没有卡」、6d 判阶段名,照旧绿)。 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')

const ROOT = path.join(__dirname, '..')
// macOS:一个 Electron 实例被强杀后,系统会在下一次启动时先弹「是否恢复窗口」的模态框(崩溃历史,所有未打包的 Electron 共用 com.github.Electron),
// ready 永远等不到、firstWindow 超时。按进程关掉窗口恢复(Cocoa 的参数域,只作用于这个进程),台架不受上一次被杀的实例连累。
const NO_RESTORE = process.platform === 'darwin' ? ['-ApplePersistenceIgnoreState', 'YES'] : []
const FENCE = process.argv.includes('--nc') ? 'text' : 'forsion-creation'
const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const agentDef = (slug, name) => ({ slug, name, description: '', tools: [], model: '', thinkingLevel: '', maxIterations: null, approvalMode: '', createdBy: 'user', createdAt: '2026-09-01', systemPrompt: `You are ${name}.`, soul: '', libraryDir: `/tmp/cc-lib/${slug}/Library` })
const card = (lines) => ['```' + FENCE, ...lines, '```'].join('\n')
const NOW = Date.now()
const MESSAGES = {
  'cc-create': [
    { id: 'u1', role: 'user', content: '帮我做一个番茄钟网页', timestamp: NOW - 120_000 },
    { id: 'a1', role: 'assistant', content: `好的，做一个番茄钟网页。点击下面的按钮后，我就开始搭建：\n\n${card(['name: 番茄钟'])}`, timestamp: NOW - 60_000 },
  ],
  'cc-add': [
    { id: 'u2', role: 'user', content: '把刚才做的放进造物', timestamp: NOW - 120_000 },
    { id: 'a2', role: 'assistant', content: `在 pomodoro 文件夹里，点下面的按钮就能放进造物：\n\n${card(['name: Pomodoro', 'path: pomodoro'])}`, timestamp: NOW - 60_000 },
  ],
  'cc-outside': [
    { id: 'u3', role: 'user', content: '把上一级的东西也放进去', timestamp: NOW - 120_000 },
    { id: 'a3', role: 'assistant', content: `试试这个：\n\n${card(['name: Secrets', 'path: ../secrets'])}`, timestamp: NOW - 60_000 },
  ],
  'cc-legacy': [
    { id: 'u4', role: 'user', content: '上个月那个', timestamp: 1000 },
    { id: 'a4', role: 'assistant', content: `之前说的：\n\n${card(['name: 旧作品'])}`, timestamp: 2000 },
  ],
}

// ── ⑥ 引擎补卡:剧本 ────────────────────────────────────────────────────────
const BLOCK = (name) => card([`name: ${name}`])
const NUDGE = {
  // 引擎实算(followUpOutcome + appendFinal,终稿 = 原回复 + 追加段):追加段 = '\n\n' + 代码块
  a: { sid: 'cc-nudge-a', title: '专注计时对话', name: '专注计时', ask: '帮我做一个专注计时网页',
    reply: '好的，专注计时网页的方案已经想好了：一个大号倒计时，加开始、暂停和重置三个按钮。请点下面的按钮创建项目。' },
  // 原回复「…按钮。```forsion-creation」+ name 行 + 一行 ```(那行反倒开了个空围栏,unclosedFence = ```)
  // → 引擎实算追加段 = '\n\n```\n\n' + 代码块(closedFence: true);形状同 harness-runs 12-07 195959-cardstep 的真实回复
  b: { sid: 'cc-nudge-b', title: '习惯打卡对话', name: '习惯打卡', ask: '帮我做一个习惯打卡网页',
    reply: `好的，习惯打卡网页可以做成每天一格的日历。请点下面的按钮。\`\`\`${FENCE}\nname: 习惯打卡\n\`\`\`` },
  // 负对照:代码块直接粘在句尾,前面没有空行
  c: { sid: 'cc-nudge-c', title: '记账本对话', name: '记账本', ask: '帮我做一个记账本网页',
    reply: '好的，记账本网页就记收入、支出和余额三栏。请点下面的按钮创建项目。' },
  // 只观察:直播段粘着、终稿带空行
  c2: { sid: 'cc-nudge-c2', title: '读书清单对话', name: '读书清单', ask: '帮我做一个读书清单网页',
    reply: '好的，读书清单网页按想读、在读、读完分三栏。请点下面的按钮创建项目。' },
}
NUDGE.a.delta = `\n\n${BLOCK(NUDGE.a.name)}`
NUDGE.b.delta = `\n\n\`\`\`\n\n${BLOCK(NUDGE.b.name)}`
NUDGE.c.delta = BLOCK(NUDGE.c.name)
NUDGE.c2.delta = BLOCK(NUDGE.c2.name)
for (const k of Object.keys(NUDGE)) NUDGE[k].final = NUDGE[k].reply + NUDGE[k].delta
NUDGE.c2.final = `${NUDGE.c2.reply}\n\n${BLOCK(NUDGE.c2.name)}`
const RAW_PHASE = /creation_card|card_nudge/
// iteration 照 agentLoop 从 0 数:0 = 装载技能那一发,1 = 原回复,2 = 补催之后的试探
const llmCall = (iteration) => [
  { type: 'status', payload: { phase: 'llm_call', stage: 'sending', iteration, bytes: 20_000 + iteration } },
  { type: 'status', payload: { phase: 'llm_call', stage: 'accepted', iteration, bytes: 20_000 + iteration, uploadMs: 30 } },
]
/** 挂住之前的那一半:装载技能 → 原回复分四段直播 → creation_card_nudge → 挂住(试探那一发的 llm_call 由用例 emit,
 *  这样 nudge 单独亮相时能先取一次样)。 */
function nudgeScript(c) {
  const skillId = `${c.sid}-skill`
  const n = 4, size = Math.ceil(c.reply.length / n)
  const parts = Array.from({ length: n }, (_, i) => c.reply.slice(i * size, (i + 1) * size)).filter(Boolean)
  return [
    ...llmCall(0),
    { type: 'tool_call', payload: { id: skillId, name: 'use_skill', arguments: JSON.stringify({ skill_id: 'local:forsion-creations' }) } },
    { type: 'tool_result', payload: { id: skillId, result: 'Loaded skill forsion-creations.', elapsedMs: 6 } },
    ...llmCall(1),
    ...parts.map((delta) => ({ type: 'token', payload: { delta }, delay: 180 })),
    { type: 'status', payload: { phase: 'creation_card_nudge', iteration: 1, replyChars: c.reply.length } },
    { type: '__hold' },
  ]
}
const probeCall = () => llmCall(2)
const nudgeResult = (c) => ({ type: 'status', payload: { phase: 'creation_card_nudge_result', iteration: 2, added: true, extraChars: 0, ...(c === NUDGE.b ? { closedFence: true } : {}) } })
// toolOffsets:use_skill 调用时终稿还是空的(ui_content_offset = finalContent.length = 0)
const nudgeDone = (c) => ({ type: 'done', payload: { content: c.final, toolOffsets: [{ id: `${c.sid}-skill`, offset: 0 }] } })

async function openSession(win, title, id) {
  for (let i = 0; i < 20; i++) {
    const row = win.locator('.t2s-srow, .t2o-row').filter({ hasText: title }).first()
    if (await row.count().catch(() => 0)) { await row.click().catch(() => {}); break }
    await sleep(400)
  }
  await win.waitForSelector(`[data-chat-surface="chat"][data-session-id="${id}"]`, { timeout: 20_000 })
  await sleep(600)
}

async function run(app, win, stub, seen, home, work, root) {
  win.setDefaultTimeout(15_000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 950))
  await win.waitForSelector('#root', { timeout: 30_000 })
  await win.waitForTimeout(2000)
  for (const label of ['跳过引导', 'Skip']) {
    const b = win.getByText(label, { exact: true })
    if (await b.count().catch(() => 0)) { await b.first().click().catch(() => {}); break }
  }
  await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
  await win.evaluate(() => { localStorage.setItem('forsion_default_space', 'tangu'); localStorage.removeItem('forsion_tangu_session_mode') })
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.waitForSelector('.t2sw, .t2s-side', { timeout: 30_000 })
  await sleep(1200)
  await app.evaluate(({ ipcMain }, dir) => {
    globalThis.__creations = { create: [], register: [], registered: [] }
    for (const ch of ['products:create', 'products:register', 'products:isCreation']) ipcMain.removeHandler(ch)
    ipcMain.handle('products:create', (_e, name) => { globalThis.__creations.create.push({ name }); return { dir: `${dir}/${name}`, name, product: {} } })
    // 原地加入:回的目录就是来源本身(不复制)
    ipcMain.handle('products:register', (_e, source, within, strict) => {
      globalThis.__creations.register.push({ source, within, strict }); globalThis.__creations.registered.push(source)
      return { ok: true, dir: source, name: source.split('/').pop(), product: {} }
    })
    ipcMain.handle('products:isCreation', (_e, d) => d.startsWith(`${dir}/`) || globalThis.__creations.registered.includes(d))
  }, root)
  const calls = () => app.evaluate(() => globalThis.__creations)
  const shots = {}

  const DECK = '[data-pending-deck]'
  // ── ① 做成作品 ─────────────────────────────────────────────────────────
  await openSession(win, '番茄钟对话', 'cc-create')
  const createCard = win.locator(`${DECK} [data-creation-card="create"]`)
  await createCard.waitFor({ timeout: 8_000 }).catch(() => {})
  const leak = await win.evaluate(() => [...document.querySelectorAll('.t2-content')].some((el) => (el.textContent || '').includes('forsion-creation')))
  const createTitle = (await createCard.locator('.t2-taskcard-head').textContent().catch(() => '')) || ''
  const trace1 = (await win.locator('#tocmsg-a1 [data-creation-trace="pending"]').textContent().catch(() => '')) || ''
  check('1 无 path 的卡进对话末尾的卡片堆:「做成作品：番茄钟」+ 做成作品 / 不用了;流里原处一行指过去;围栏原文不进正文',
    /做成作品：番茄钟/.test(createTitle) && await createCard.locator('[data-creation-accept]').count() === 1 && await createCard.locator('[data-creation-dismiss]').count() === 1
      && /作品卡「番茄钟」· 在对话最下面/.test(trace1) && await win.locator('#tocmsg-a1 [data-creation-card]').count() === 0 && !leak,
    JSON.stringify({ createTitle, trace1, leak }))
  await win.screenshot({ path: shots.createCard = path.join(home, 'creation-card-create-zh-light.png') })
  const runsBefore = stub.seen.runs.length
  await createCard.locator('[data-creation-accept]').click().catch(() => {})
  await win.locator('#tocmsg-a1 [data-creation-trace="made"]').waitFor({ timeout: 8_000 }).catch(() => {})
  await sleep(800)
  const target = `${root}/番茄钟`
  const created = await calls()
  const patch = seen.patches.find((p) => p.id === 'cc-create')
  // 配置写入按键 PATCH:cwd 那一笔之后还可能来一笔只带 extraRoots 的(笔记库根),取最后一笔带 cwd 的
  const cfgs = stub.seen.configs.filter((c) => c.sessionId === 'cc-create')
  const cfg = cfgs.filter((c) => c.config && 'cwd' in c.config).at(-1)
  const cont = stub.seen.runs.slice(runsBefore).find((r) => r.sessionId === 'cc-create')
  // 会话配置走按键 PATCH:只发变了的 cwd(execMode 本来就是 host);续跑那一轮带的整份配置里两样都得对
  check('1a 点「做成作品」→ products:create(番茄钟)→ PATCH 会话 project_path/project_name → 会话配置 cwd = 作品文件夹(host)',
    created.create.length === 1 && created.create[0].name === '番茄钟' && patch?.body.project_path === target && patch?.body.project_name === '番茄钟' && patch?.body.projectless === false && cfg?.config.cwd === target && cont?.agentConfig?.cwd === target && cont?.agentConfig?.execMode === 'host',
    JSON.stringify({ created, patch, cfgs: cfgs.map((c) => Object.keys(c.config || {}).join('+')) }))
  const made1 = (await win.locator('#tocmsg-a1 [data-creation-trace="made"]').textContent().catch(() => '')) || ''
  check('1b 替用户发「接着做」(同一会话);卡离开卡片堆,流里那行写「已做成作品」+「在造物中查看」',
    /作品文件夹「番茄钟」已经建好/.test(cont?.message || '') && /作品卡「番茄钟」· 已做成作品/.test(made1) && await win.locator('#tocmsg-a1 [data-creation-trace="made"] button').count() === 1 && await win.locator(`${DECK} [data-creation-card]`).count() === 0,
    JSON.stringify({ cont, made1 }))
  await win.screenshot({ path: shots.createDone = path.join(home, 'creation-card-done-zh-light.png') })

  // ── ② 加入造物(有 path)─────────────────────────────────────────────────
  await openSession(win, '加入已有对话', 'cc-add')
  const addCard = win.locator(`${DECK} [data-creation-card="add"]`)
  await addCard.waitFor({ timeout: 8_000 }).catch(() => {})
  const addText = (await addCard.textContent().catch(() => '')) || ''
  check('2 有 path 的卡在卡片堆里:「加入造物：Pomodoro」,说明里点名那个文件夹、说清原地加入', /加入造物：Pomodoro/.test(addText) && /「pomodoro」原地加入造物/.test(addText), addText.slice(0, 160))
  const runsBeforeAdd = stub.seen.runs.length
  await addCard.locator('[data-creation-accept]').click().catch(() => {})
  await win.locator('#tocmsg-a2 [data-creation-trace="made"]').waitFor({ timeout: 8_000 }).catch(() => {})
  await sleep(600)
  const added = await calls()
  const addPatch = seen.patches.find((p) => p.id === 'cc-add')
  const pomodoro = path.join(work, 'pomodoro')
  check('2a 点「加入造物」→ products:register(工作目录/pomodoro, within = 工作目录)→ 会话工作目录切到那个文件夹本身(原地,不是复制品);不替用户发消息;卡离开卡片堆、流里写结局',
    added.register.length === 1 && added.register[0].source === pomodoro && added.register[0].within === work && added.register[0].strict === false && addPatch?.body.project_path === pomodoro && stub.seen.runs.length === runsBeforeAdd
      && await win.locator(`${DECK} [data-creation-card]`).count() === 0 && await win.locator('#tocmsg-a2 [data-creation-trace="made"]').count() === 1,
    JSON.stringify({ added, addPatch, runs: stub.seen.runs.length - runsBeforeAdd }))
  await win.screenshot({ path: shots.addDone = path.join(home, 'creation-card-add-done-zh-light.png') })

  // ── ③ path 爬出工作目录:没有「加入」,能「不用了」────────────────────────
  await openSession(win, '越界卡对话', 'cc-outside')
  const outCard = win.locator(`${DECK} [data-creation-card="add"]`)
  await outCard.waitFor({ timeout: 8_000 }).catch(() => {})
  const outText = (await outCard.textContent().catch(() => '')) || ''
  check('3 path 爬出工作目录 → 没有「加入造物」,只有说明 +「不用了」;什么都没加入', await outCard.count() === 1 && await outCard.locator('[data-creation-accept]').count() === 0 && await outCard.locator('[data-creation-dismiss]').count() === 1 && /不在这条对话的工作目录里/.test(outText) && (await calls()).register.length === 1, outText.slice(0, 160))
  await win.screenshot({ path: shots.outside = path.join(home, 'creation-card-outside-zh-light.png') })
  await outCard.locator('[data-creation-dismiss]').click().catch(() => {})
  await win.locator('#tocmsg-a3 [data-creation-trace="dismissed"]').waitFor({ timeout: 8_000 }).catch(() => {})
  const dis = (await win.locator('#tocmsg-a3 [data-creation-trace="dismissed"]').textContent().catch(() => '')) || ''
  check('3a 点「不用了」→ 卡离开卡片堆,流里那行写「不用了」', /作品卡「Secrets」· 不用了/.test(dis) && await win.locator(`${DECK} [data-creation-card]`).count() === 0, dis)

  // ── ⑤ 过了 7 天的:原处照旧摆整张,不进卡片堆 ─────────────────────────────
  await openSession(win, '旧作品对话', 'cc-legacy')
  await win.locator('#tocmsg-a4 [data-creation-card="create"]').waitFor({ timeout: 8_000 }).catch(() => {})
  check('5 过了 7 天的作品卡原处照旧摆整张,不进卡片堆', await win.locator('#tocmsg-a4 [data-creation-card="create"] [data-creation-accept]').count() === 1 && await win.locator(`${DECK} [data-creation-card]`).count() === 0)

  await nudgeCases(win, stub, seen, home, root, calls, shots)
  return shots
}

/** 发一句话(只认输入框自己的类;刚切会话时它是 disabled 的)。 */
async function sendText(win, text) {
  const ta = win.locator('.t2c-ta').first()
  for (let i = 0; i < 40 && !(await ta.isEnabled().catch(() => false)); i++) await sleep(500)
  await ta.click()
  await ta.fill(text)
  await win.keyboard.press('Enter')
}

/** 那条回答此刻的样子:卡 / 流里那行 / 正文 / 代码框 / 收尾状态 / 有没有漏出原始阶段名。 */
async function snap(win, sid, msgSel) {
  return win.evaluate(({ sid, msgSel }) => {
    const surface = document.querySelector(`[data-chat-surface="chat"][data-session-id="${sid}"]`)
    const msg = document.querySelector(msgSel)
    const content = [...(msg?.querySelectorAll('.t2-content') || [])]
    return {
      cardsDoc: document.querySelectorAll('[data-creation-card]').length,
      cardsDeck: surface ? surface.querySelectorAll('[data-pending-deck] [data-creation-card]').length : -1,
      cardsInline: msg ? msg.querySelectorAll('[data-creation-card]').length : -1,
      deckTitles: surface ? [...surface.querySelectorAll('[data-pending-deck] [data-creation-card] .t2-taskcard-head')].map((e) => (e.textContent || '').trim()) : [],
      traces: msg ? [...msg.querySelectorAll('[data-creation-trace]')].map((e) => `${e.getAttribute('data-creation-trace')}|${(e.textContent || '').trim()}`) : [],
      text: content.map((e) => e.innerText).join('\n'),
      fenceLeak: content.some((e) => (e.textContent || '').includes('forsion-creation')),
      pres: content.flatMap((e) => [...e.querySelectorAll('pre')].map((p) => JSON.stringify((p.textContent || '').trim()))),
      streaming: !!msg?.querySelector('[data-streaming-tail]'),
      // 正常收尾:有操作条(done / stopped 才有),且没有「已停止」行、没有失败行
      done: !!msg?.querySelector('.t2-actions') && !msg.querySelector('[data-halt]') && !msg.querySelector('.t2-tool.err'),
      liveWait: msg ? msg.querySelectorAll('.chat-thinking-live').length : -1,
      msgText: (msg?.innerText || '').slice(0, 400),
      rawPhase: /creation_card|card_nudge/.test(document.body.innerText),
      found: !!msg,
    }
  }, { sid, msgSel })
}

/** 开会话、排剧本、发话;等原回复整段上屏、挂在 creation_card_nudge 之后。 */
async function startNudge(win, stub, c, marker) {
  await openSession(win, c.title, c.sid)
  stub.script(nudgeScript(c))
  const before = stub.seen.runs.length
  await sendText(win, c.ask)
  for (let i = 0; i < 60 && stub.seen.runs.length <= before; i++) await sleep(200)
  const run = stub.seen.runs[before]
  if (!run || run.sessionId !== c.sid) throw new Error(`${c.sid}: 发话后没起 run(${JSON.stringify(run || null)})`)
  const msgSel = `#tocmsg-a-${run.runId}`
  await win.waitForFunction(({ sel, mk }) => (document.querySelector(sel)?.innerText || '').includes(mk), { sel: msgSel, mk: marker }, { timeout: 15_000 }).catch(() => {})
  await sleep(500) // 最后一段 token 之后 nudge 紧跟着到
  return { runId: run.runId, msgSel }
}

/** 往挂住的 run 推事件;推不进去(run 不在挂住态)就当场报错,不让后面的断言拿旧画面判。 */
function emitNudge(stub, c, runId, events) {
  if (!stub.emit(runId, events)) throw new Error(`${c.sid}: run ${runId} 不在挂住态,推不进事件`)
}

/** 收尾:按引擎终稿落库(重开会话 / 拉历史看到的是它),再把剩下的事件推出去。 */
function finishNudge(stub, c, runId, events) {
  MESSAGES[c.sid] = [
    { id: `u-${runId}`, role: 'user', content: c.ask, timestamp: Date.now() - 2000 },
    { id: `a-${runId}`, role: 'assistant', content: c.final, timestamp: Date.now() - 1000 },
  ]
  if (!stub.finish(runId, events)) throw new Error(`${c.sid}: run ${runId} 不在挂住态,收不了尾`)
}

const waitDone = (win, msgSel) => win.waitForFunction((sel) => { const m = document.querySelector(sel); return !!m && !m.querySelector('[data-streaming-tail]') && !!m.querySelector('.t2-actions') }, msgSel, { timeout: 10_000 }).catch(() => {})
// 「模型等待详情」(设置 → 高级 → 测试性功能,缺省关):开着时试探那一发的 llm_call 会在回答下面挂一行「等待首帧」,
// 追加段的 token 到了才清掉 —— 直播阶段唯一看得见的「追加段确实被消费了」的信号(卡和围栏在 done 之前都不上屏)。
const setWaitDetails = (win, on) => win.evaluate((v) => { localStorage.setItem('forsion_chat_wait_details', v ? '1' : '0'); window.dispatchEvent(new Event('forsion:chat-wait-details')) }, on)

async function nudgeCases(win, stub, seen, home, root, calls, shots) {
  const DECK = '[data-pending-deck]'
  const phases = [] // d:每个取样点有没有漏出原始阶段名
  const notePhase = (label, s) => phases.push(`${label}:${s.rawPhase ? 'RAW' : 'ok'}`)
  // d 的兜底:取样点之间一闪而过的也要抓 —— 整个 ⑥ 期间每批 DOM 变动都看一眼可见文字
  const { baseline, selfTest } = await win.evaluate(async () => {
    const hit = () => /creation_card|card_nudge/.test(document.body.innerText)
    const baseline = hit()
    window.__rawPhaseSeen = []
    window.__rawPhaseObs = new MutationObserver(() => { if (hit()) window.__rawPhaseSeen.push(Date.now()) })
    window.__rawPhaseObs.observe(document.body, { subtree: true, childList: true, characterData: true })
    // 自检:塞一行原始阶段名进页面,监视器得抓到,不然 6d 就是恒绿
    const probe = Object.assign(document.createElement('span'), { textContent: 'creation_card_nudge' })
    document.body.appendChild(probe)
    await new Promise((r) => setTimeout(r, 50))
    const selfTest = window.__rawPhaseSeen.length > 0
    probe.remove()
    await new Promise((r) => setTimeout(r, 50))
    window.__rawPhaseSeen = []
    return { baseline, selfTest }
  })

  // ── ⑥a 原回复没卡 → 追加「空行 + 代码块」────────────────────────────────
  const A = NUDGE.a
  await setWaitDetails(win, true)
  const ra = await startNudge(win, stub, A, '请点下面的按钮创建项目。')
  const a0 = await snap(win, A.sid, ra.msgSel); notePhase('a-nudge', a0)
  emitNudge(stub, A, ra.runId, probeCall())
  await win.locator(`${ra.msgSel} .chat-thinking-live`).first().waitFor({ timeout: 5_000 }).catch(() => {})
  const a1 = await snap(win, A.sid, ra.msgSel); notePhase('a-probe', a1)
  check('6a-1 直播:原回复整段上屏、补催那一发在等(等待行挂着);此时还没有卡,正文里没有围栏原文',
    a1.found && a1.streaming && a1.liveWait === 1 && a1.text.includes('请点下面的按钮创建项目。') && a1.cardsDoc === 0 && !a1.fenceLeak, JSON.stringify(a1))
  emitNudge(stub, A, ra.runId, [nudgeResult(A)])
  await sleep(500)
  notePhase('a-result', await snap(win, A.sid, ra.msgSel))
  emitNudge(stub, A, ra.runId, [{ type: 'token', payload: { delta: A.delta } }])
  await win.waitForFunction((sel) => !!document.querySelector(sel) && !document.querySelector(`${sel} .chat-thinking-live`), ra.msgSel, { timeout: 5_000 }).catch(() => {})
  await sleep(300)
  const a2 = await snap(win, A.sid, ra.msgSel); notePhase('a-appended', a2)
  check('6a-2 直播:追加段的 token 被消费了(等待行清掉)、done 还没来 —— 卡按设计只在 done 上画,这时 0 张;围栏原文不漏进正文,原回复不变',
    a2.found && a2.streaming && a2.liveWait === 0 && a2.cardsDoc === 0 && !a2.fenceLeak && a2.text.includes('请点下面的按钮创建项目。'), JSON.stringify(a2))
  await setWaitDetails(win, false)
  finishNudge(stub, A, ra.runId, [nudgeDone(A)])
  const doneAt = Date.now()
  await win.locator(`${DECK} [data-creation-card]`).first().waitFor({ timeout: 8_000 }).catch(() => {})
  await sleep(400)
  const a3 = await snap(win, A.sid, ra.msgSel); notePhase('a-done', a3)
  const oneCard = (s, name) => s.cardsDoc === 1 && s.cardsDeck === 1 && s.cardsInline === 0 && s.deckTitles.length === 1 && s.deckTitles[0].includes(`做成作品：${name}`)
    && s.traces.length === 1 && s.traces[0] === `pending|作品卡「${name}」· 在对话最下面`
  check('6a-3 done 后正好一张作品卡:卡片堆里一张「做成作品：专注计时」、流里原处一行指过去、消息里没有第二张;正文没有围栏原文',
    a3.found && a3.done && oneCard(a3, A.name) && !a3.fenceLeak && a3.text.includes('请点下面的按钮创建项目。'), JSON.stringify(a3))
  await win.screenshot({ path: shots.nudgeDone = path.join(home, 'creation-card-nudge-a-done-zh-light.png') })
  // done 后 6 秒 refreshSessions:等那一次会话列表真的拉过、再数卡
  for (let i = 0; i < 60 && !seen.sessionLists.some((t) => t > doneAt + 5_000); i++) await sleep(250)
  const refreshed = seen.sessionLists.some((t) => t > doneAt + 5_000)
  await sleep(600)
  const a4 = await snap(win, A.sid, ra.msgSel)
  check('6a-4 done 后那次会话列表刷新之后仍正好一张', refreshed && oneCard(a4, A.name), JSON.stringify({ refreshed, cardsDoc: a4.cardsDoc, deck: a4.deckTitles, traces: a4.traces }))
  const createdBefore = (await calls()).create.length
  const runsBefore = stub.seen.runs.length
  await win.locator(`${DECK} [data-creation-card="create"] [data-creation-accept]`).first().click().catch(() => {})
  await win.locator(`${ra.msgSel} [data-creation-trace="made"]`).waitFor({ timeout: 8_000 }).catch(() => {})
  await sleep(800)
  const created = (await calls()).create.slice(createdBefore)
  const target = `${root}/${A.name}`
  const patch = seen.patches.filter((p) => p.id === A.sid).at(-1)
  const cfg = stub.seen.configs.filter((c) => c.sessionId === A.sid && c.config && 'cwd' in c.config).at(-1)
  const cont = stub.seen.runs.slice(runsBefore).find((r) => r.sessionId === A.sid)
  const made = (await win.locator(`${ra.msgSel} [data-creation-trace="made"]`).textContent().catch(() => '')) || ''
  check('6a-5 点补上的卡「做成作品」→ 与 ① 同一条创建流程:products:create(专注计时)→ PATCH 会话 project_path → 会话配置 cwd → 替用户发「接着做」;卡离开卡片堆、流里写「已做成作品」',
    created.length === 1 && created[0].name === A.name && patch?.body.project_path === target && patch?.body.project_name === A.name && cfg?.config.cwd === target
      && cont?.agentConfig?.cwd === target && new RegExp(`作品文件夹「${A.name}」已经建好`).test(cont?.message || '')
      && new RegExp(`作品卡「${A.name}」· 已做成作品`).test(made) && await win.locator(`${DECK} [data-creation-card]`).count() === 0,
    JSON.stringify({ created, patch: patch?.body, cfgCwd: cfg?.config.cwd, cont: cont && { message: cont.message, cwd: cont.agentConfig?.cwd }, made }))

  // ── ⑥b 开栏写在句尾、下一行的 ``` 开了空围栏 → 引擎补收口 + 空行 + 代码块 ──────────
  const B = NUDGE.b
  const rb = await startNudge(win, stub, B, 'name: 习惯打卡')
  notePhase('b-nudge', await snap(win, B.sid, rb.msgSel))
  emitNudge(stub, B, rb.runId, probeCall())
  await sleep(500)
  const b1 = await snap(win, B.sid, rb.msgSel); notePhase('b-probe', b1)
  console.log(`INFO  6b 挂住时(原回复,开栏粘在句尾):代码框 ${b1.pres.length} 个 ${b1.pres.join(' ')}  | 正文 ${JSON.stringify(b1.text)}`)
  // 真引擎里 nudge_result、追加段、done 隔几毫秒依次发出:这里一次推完
  finishNudge(stub, B, rb.runId, [nudgeResult(B), { type: 'token', payload: { delta: B.delta } }, nudgeDone(B)])
  await win.locator(`${DECK} [data-creation-card]`).first().waitFor({ timeout: 8_000 }).catch(() => {})
  await sleep(400)
  const b2 = await snap(win, B.sid, rb.msgSel); notePhase('b-done', b2)
  check('6b 开栏写在句尾 → 原回复照样直播上屏、当时没卡;引擎补收口行 + 空行 + 代码块 → done 后正好一张「做成作品：习惯打卡」',
    b1.found && b1.streaming && b1.text.includes('请点下面的按钮。') && b1.cardsDoc === 0 && b2.done && oneCard(b2, B.name), JSON.stringify({ ...b2, msgText: undefined }))
  console.log(`INFO  6b done 后:原回复末尾的代码框 ${b2.pres.length} 个 ${b2.pres.join(' ')}  | 正文 ${JSON.stringify(b2.text)}`)
  await win.screenshot({ path: shots.nudgeClosed = path.join(home, 'creation-card-nudge-b-done-zh-light.png') })

  // ── ⑥c 负对照:追加段直接粘在句尾(直播与终稿一样粘着)→ 不出卡 ─────────────────
  const C = NUDGE.c
  const rc = await startNudge(win, stub, C, '请点下面的按钮创建项目。')
  notePhase('c-nudge', await snap(win, C.sid, rc.msgSel))
  emitNudge(stub, C, rc.runId, probeCall())
  finishNudge(stub, C, rc.runId, [nudgeResult(C), { type: 'token', payload: { delta: C.delta } }, nudgeDone(C)])
  await waitDone(win, rc.msgSel)
  await sleep(1200)
  const c1 = await snap(win, C.sid, rc.msgSel); notePhase('c-done', c1)
  check('6c 负对照:代码块前面没有空行、粘在句尾 → run 正常收尾(done,不是停止 / 失败)、追加段上了屏,但桌面不出卡(卡片堆 0 张、流里没有那一行)',
    c1.found && c1.done && c1.text.includes('name: 记账本') && c1.cardsDoc === 0 && c1.traces.length === 0, JSON.stringify(c1))
  await win.screenshot({ path: shots.nudgeGlued = path.join(home, 'creation-card-nudge-c-glued-zh-light.png') })

  // ── ⑥c2 只观察:直播段粘着、终稿带空行(修之前的引擎)──────────────────────────
  const C2 = NUDGE.c2
  const rc2 = await startNudge(win, stub, C2, '请点下面的按钮创建项目。')
  emitNudge(stub, C2, rc2.runId, probeCall())
  finishNudge(stub, C2, rc2.runId, [nudgeResult(C2), { type: 'token', payload: { delta: C2.delta } }, nudgeDone(C2)])
  await waitDone(win, rc2.msgSel)
  await win.locator(`${DECK} [data-creation-card]`).first().waitFor({ timeout: 3_000 }).catch(() => {})
  await sleep(600)
  const c2 = await snap(win, C2.sid, rc2.msgSel); notePhase('c2-done', c2)
  console.log(`INFO  6c2 直播粘着 / 终稿带空行:done ${c2.done}、卡 ${c2.cardsDoc} 张(堆 ${c2.cardsDeck})、流里 ${JSON.stringify(c2.traces)}、正文漏出围栏原文 ${c2.fenceLeak}、代码框 ${c2.pres.length} 个  | 正文 ${JSON.stringify(c2.text)}`)
  await win.screenshot({ path: shots.nudgeLiveGlued = path.join(home, 'creation-card-nudge-c2-zh-light.png') })

  // ── ⑥d 两个 status 不显示成原始阶段名 ───────────────────────────────────
  const seenRaw = await win.evaluate(() => { window.__rawPhaseObs?.disconnect(); return window.__rawPhaseSeen?.length ?? -1 })
  check('6d creation_card_nudge / creation_card_nudge_result 没有以原始阶段名出现在界面上(各自单独到达后取样 + 整段 DOM 变动监视)',
    !baseline && selfTest && seenRaw === 0 && phases.length >= 10 && phases.every((p) => p.endsWith(':ok')), `baseline=${baseline} selfTest=${selfTest} mutationsWithRaw=${seenRaw} ${phases.join(' ')}`)
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out', 'main', 'main.js'))) { console.error('先跑 npm run build(仪器跑的是 out/ 产物)'); process.exit(1) }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-creationcard-'))
  const userData = path.join(home, 'userData')
  const vault = path.join(home, 'vault')
  const work = path.join(home, 'Sketches')
  const root = path.join(home, 'Creations')
  const drafts = path.join(home, 'Drafts') // ⑥ 的会话单独一组:和 Sketches 挤在一起会被收进「查看更多」(哪几条露在外面取决于前面的用例挪走了谁)
  for (const dir of [userData, `${userData}-dev`, vault, path.join(work, 'pomodoro'), drafts, root]) fs.mkdirSync(dir, { recursive: true })
  const base = { summary: '', archived: false, model_id: 'm1', created_at: '2026-09-27 09:00:00', projectless: false, project_path: work, project_name: 'Sketches' }
  const sessions = [
    { ...base, id: 'cc-create', title: '番茄钟对话', updated_at: '2026-09-27 11:00:00', agent_config: { agentSlug: 'xyra', execMode: 'host', cwd: work } },
    { ...base, id: 'cc-add', title: '加入已有对话', updated_at: '2026-09-27 10:00:00', agent_config: { agentSlug: 'xyra', execMode: 'host', cwd: work } },
    { ...base, id: 'cc-outside', title: '越界卡对话', updated_at: '2026-09-27 09:30:00', agent_config: { agentSlug: 'xyra', execMode: 'host', cwd: work } },
    { ...base, id: 'cc-legacy', title: '旧作品对话', updated_at: '2026-09-27 09:10:00', agent_config: { agentSlug: 'xyra', execMode: 'host', cwd: work } },
    // ⑥:空会话,发一句话走真的 token → done
    ...Object.values(NUDGE).map((c, i) => ({ ...base, project_path: drafts, project_name: 'Drafts', id: c.sid, title: c.title, updated_at: `2026-09-27 08:5${5 - i}:00`, agent_config: { agentSlug: 'xyra', execMode: 'host', cwd: drafts } })),
  ]
  const seen = { patches: [], sessionLists: [] }
  const stub = await startStubEngine({ agents: [agentDef('xyra', 'Xyra')], sessions, messages: [], handle: async ({ path: route }) => {
    if (route === '/agent/teams') return { teams: [] }
    if (route === '/agent/special/config') return { config: { historian: { enabled: false }, muse: { enabled: false } } }
    return undefined
  }, override: async ({ path: route, method, url, body }) => {
    if (route === '/agent/sessions' && method === 'GET' && url.searchParams.get('archived') === 'true') return { sessions: [] }
    if (route === '/agent/sessions' && method === 'GET') seen.sessionLists.push(Date.now()) // ⑥a 等 done 后那次会话列表刷新
    const m = /^\/agent\/sessions\/([^/]+)\/messages$/.exec(route)
    if (m) return { messages: MESSAGES[decodeURIComponent(m[1])] || [] }
    const s = /^\/agent\/sessions\/([^/]+)$/.exec(route)
    if (s && method === 'PATCH') {
      const id = decodeURIComponent(s[1]), b = await body()
      seen.patches.push({ id, body: b })
      const row = sessions.find((x) => x.id === id)
      if (row) Object.assign(row, b)
      return { session: row }
    }
    return undefined
  } })
  for (const dir of [userData, `${userData}-dev`]) {
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e' }), 'utf8')
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }), 'utf8')
  }
  const app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT, ...NO_RESTORE], cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, FORSION_E2E_TRASH_DIR: path.join(home, 'e2e-trash') } })
  const errors = []
  let shots = null
  try {
    const win = await app.firstWindow()
    win.on('pageerror', (e) => { errors.push(String(e && e.stack || e).slice(0, 400)) })
    shots = await run(app, win, stub, seen, home, work, root)
    check('4 渲染进程零 pageerror', errors.length === 0, errors.join(' || ').slice(0, 300))
  } catch (e) {
    console.error(e); check('runner 未捕获异常', false, String((e && e.message) || e))
    try { await (await app.firstWindow()).screenshot({ path: path.join(home, 'failure.png') }) } catch { /* ignore */ }
  } finally {
    await app.close().catch(() => {})
    try { stub.close() } catch { /* ignore */ }
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  console.log('ARTIFACTS ' + home)
  if (shots) console.log('SHOTS ' + JSON.stringify(shots))
  process.exit(failed.length ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
