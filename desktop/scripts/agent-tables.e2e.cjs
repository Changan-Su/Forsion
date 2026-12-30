#!/usr/bin/env node
/**
 * The table tools in the real window: real Electron × the managed engine of this checkout (tangu-agent/dist) × a scripted
 * local model × an isolated home and vault. The table stays open on the left, the chat is on the right.
 *   Q  query: the answer comes from the engine's totals, a live table card shows the same total, no change card
 *   F  a form: the card opens on it folded, unfolds in place while the chat is at its bottom, an answer lands on disk
 *   M  a new table: the line above the card, the card on its form, a change blocks Undo, an untouched one goes to the trash
 *   S  the setup of a form changed: one line per change, Undo; a column with content asks first and shows what goes, reject changes
 *      nothing, approve then Undo brings it back; a type that does not carry over whole; the cards at phone width
 *   A  add two rows: they show up in the open table, the change card lists them, Undo takes them out
 *   E  edit four cells, one of them is retyped by hand in the table, Undo restores three and leaves that one
 *   D  delete five rows: the approval card lists them and has no "always allow"; approve; Undo puts them back in place
 *   B  26 rows: the approval card shows three, the rest unfolds, rows that lose something are counted; reject changes nothing
 *   C  someone types in the open table while the agent adds 50 rows: both survive on disk
 *   R  after a reload the cards are still there, an undone one still reads as undone
 *   N  a new chat in the Tangu space, without a note attached, draws the chart too
 *   T  the table card: a chart when asked for one; tabs never write; "open table" stops on the unsaved conditions, a cell typed there is
 *      saved and the views in the file stay; put on the dashboard, in the cards and on Home it is drawn there
 * What the model says is scripted; whether a real model gets there is `live:harness --only tables`.
 *
 *   npm run build   (here and in ../tangu-agent)
 *   node <root>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="table tools" --eta=5 -- node scripts/agent-tables.e2e.cjs
 *   SHOT_DIR=<dir> for the pictures; --lang=en-US for English; --dark for the dark theme; --only=form stops after F, --only=made runs just M (with rows added in the same reply too),
 *   --only=setup runs just S. --skin=<id> for another skin.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const { enterSpace } = require('./lib/uiux-electron.cjs')

const ROOT = path.join(__dirname, '..')
const EN = process.argv.includes('--lang=en-US')
const SHOTS = process.env.SHOT_DIR || path.join(os.tmpdir(), 'forsion-agent-tables')
const PROVIDER = 'stubtables', MODEL = 'table-model'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 15_000, every = 150) { const end = Date.now() + ms; for (;;) { const v = await Promise.resolve().then(fn).catch(() => null); if (v) return v; if (Date.now() > end) return null; await sleep(every) } }
const results = []
const check = (name, ok, detail) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  | ${String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 400)}`}`) }

const NAME = '账单'
const row = (id, item, cat, date, amount, note) => ({ id, cells: { item, cat, date, amount, ...(note ? { note } : {}) } })
const DEC = [
  ['星巴克 冰美式', '餐饮', '23', 30], ['星巴克 拿铁', '餐饮', '20', 33], ['星巴克 拿铁', '餐饮', '17', 33], ['星巴克 燕麦拿铁', '餐饮', '11', 36],
  ['打车回家', '交通', '24', 41.6], ['和朋友吃火锅', '餐饮', '24', 212, '平安夜'], ['超市买菜', '餐饮', '23', 97.4], ['水费', '居家', '22', 64.3], ['地铁充值', '交通', '21', 100],
  ...Array.from({ length: 17 }, (_, i) => [`日常 ${i + 1}`, i % 2 ? '居家' : '餐饮', String(1 + i).padStart(2, '0'), 10 + i, i === 3 || i === 7 ? '分摊' : undefined]),
]
const NOV = [['房租押金退回差额', '居家', '28', 200], ['周末聚餐', '餐饮', '22', 312], ['高铁票', '交通', '15', 553], ['电费', '居家', '10', 141.5], ['咖啡豆', '咖啡', '09', 88]]
const Y = new Date().getFullYear()
const seed = () => ({
  version: 2, name: NAME, tableId: 'tbl-e2e-bills',
  columns: [
    { id: 'item', name: '项目', type: 'text' }, { id: 'cat', name: '分类', type: 'select', options: ['居家', '交通', '餐饮', '咖啡'], optionColors: { 居家: 'green', 交通: 'blue', 餐饮: 'orange', 咖啡: 'yellow' } },
    { id: 'date', name: '日期', type: 'date' }, { id: 'amount', name: '金额', type: 'number', unitPrefix: '¥' }, { id: 'note', name: '备注', type: 'text' },
  ],
  rows: [...DEC.map((r, i) => row(`d${i + 1}`, r[0], r[1], `${Y}-12-${r[2]}`, r[3], r[4])), ...NOV.map((r, i) => row(`n${i + 1}`, r[0], r[1], `${Y}-11-${r[2]}`, r[3]))],
  views: [{ id: 'v1', name: '全部', type: 'table' }],
})

const SURVEY = '读者问卷'
const survey = () => {
  const columns = [{ id: 'q1', name: '怎么称呼你', type: 'text' }, ...Array.from({ length: 13 }, (_, i) => ({ id: `q${i + 2}`, name: `第 ${i + 2} 题`, type: 'select', options: ['经常', '偶尔', '从不'] }))]
  return { version: 2, name: SURVEY, tableId: 'tbl-e2e-survey', columns, rows: [], views: [{ id: 's1', name: '表格', type: 'table' }, { id: 's2', name: '表单', type: 'form', form: { fields: columns.map((c) => c.id), required: ['q1'] } }] }
}

const SIGNUP = '活动报名'
const CONTACTS = ['138 0000 1122', 'luqing@example.com', '微信 wenxi_88']
const signup = () => ({
  version: 2, name: SIGNUP, tableId: 'tbl-e2e-signup',
  columns: [{ id: 'who', name: '怎么称呼你', type: 'text' }, { id: 'pick', name: '想参加哪场', type: 'select', options: ['读书会', '放映', '其他'] }, { id: 'n', name: '带几个人', type: 'number' }, { id: 'tel', name: '联系方式', type: 'text' }, { id: 'dep', name: '押金', type: 'text' }, { id: 'x', name: '空着的', type: 'text' }],
  rows: ['许言', '陆青', '闻溪', '乔木', '简宁', '沈舟', '顾北', '林夏', '白露', '江晚', '叶知', '程一'].map((who, i) => ({ id: `p${i}`, cells: { who, pick: i % 3 === 1 ? '放映' : '读书会', n: 1 + (i % 3), tel: CONTACTS[i] || `139 0000 11${10 + i}`, dep: i === 0 ? '约 50' : i === 1 ? '还没交' : String(20 + i) } })),
  views: [{ id: 'g1', name: '回答', type: 'table' }, { id: 'g2', name: '报名表', type: 'form', form: { title: '活动报名', fields: ['who', 'tel', 'pick', 'n'], required: ['who'] } }],
})

// ── The scripted model: the last user line picks the calls, one per request, then the closing words ───────────────
const T = `${NAME}.db`
const SCRIPT = {
  'E2E-QUERY': [['amadeus_query_table', { table: T, filters: [{ column: '分类', op: 'eq', value: '餐饮' }], stats: [{ column: '金额', stat: 'sum' }] }], '查好了。'],
  'E2E-FORM': [['amadeus_query_table', { table: `${SURVEY}.db`, view: '表单' }], '问卷建好了，可以直接在上面填。'],
  'E2E-MAKE': [['amadeus_create_table', { name: '活动报名问卷', columns: [{ name: '怎么称呼你', type: 'text' }, { name: '想参加哪场', type: 'select', options: ['读书会', '放映', '其他'] }], views: [{ type: 'table' }, { type: 'form', form: { questions: [{ column: '怎么称呼你', required: true }, { column: '想参加哪场', ask_more: [{ option: '其他', column: '其他活动' }] }] } }] }], '问卷建好了，可以直接在上面填。'],
  'E2E-LEDGER': [['amadeus_create_table', { name: '开销', columns: [{ name: '项目', type: 'text' }, { name: '金额', type: 'number' }] }], '建好了。', ['amadeus_add_rows', { table: '开销.db', rows: [{ 项目: '午饭', 金额: 38 }] }]],
  'E2E-SETUP': [['amadeus_change_table', { table: `${SIGNUP}.db`, changes: [
    { op: 'add_column', name: '怎么联系', type: 'text', after: '怎么称呼你' }, { op: 'set_question', column: '怎么联系', label: '怎么联系你？', required: true, after: '怎么称呼你' },
    { op: 'edit_options', column: '想参加哪场', rename: { 放映: '电影放映' } }, { op: 'remove_question', column: '带几个人' }] }], '改好了。「带几个人」只是从问卷里拿掉，之前收到的回答还在表里。'],
  'E2E-DROP': [['amadeus_change_table', { table: `${SIGNUP}.db`, changes: [{ op: 'delete_column', column: '联系方式' }] }], '好了。'],
  'E2E-KEEP': [['amadeus_change_table', { table: `${SIGNUP}.db`, changes: [{ op: 'delete_column', column: '联系方式' }] }], '没有删，那一列还在。'],
  'E2E-HIDE': [['amadeus_change_table', { table: `${SIGNUP}.db`, changes: [{ op: 'edit_view', view: '回答', hidden: ['联系方式'] }] }], '藏起来了。'],
  'E2E-TYPE': [['amadeus_change_table', { table: `${SIGNUP}.db`, changes: [{ op: 'edit_column', column: '押金', type: 'number' }] }], '没有换。'],
  'E2E-MANY': [['amadeus_change_table', { table: `${SIGNUP}.db`, changes: [
    { op: 'add_column', name: '登记日期', type: 'date' }, { op: 'edit_column', column: '押金', name: '押金说明' }, { op: 'add_view', type: 'board', name: '按场次', group_by: '想参加哪场' }, { op: 'edit_view', view: '回答', sort: [{ column: '带几个人', dir: 'desc' }] },
    { op: 'edit_options', column: '想参加哪场', add: ['散步'] }, { op: 'delete_column', column: '空着的' }, { op: 'edit_form', view: '报名表', title: '来玩' }] }], '都改好了。', ['amadeus_add_rows', { table: `${SIGNUP}.db`, rows: [{ 怎么称呼你: '小满', 想参加哪场: '散步' }] }]],
  'E2E-CHART': [['amadeus_query_table', { table: T, filters: [{ column: '日期', op: 'gte', value: `${Y}-12-01` }], group_by: '日期', stats: [{ column: '金额', stat: 'sum' }], show_as: 'chart' }], '每天的花销都在图里。'],
  'E2E-ADD': [['amadeus_add_rows', { table: T, rows: [{ 项目: '午饭', 分类: '餐饮', 日期: `${Y}-12-25`, 金额: 38 }, { 项目: '打车', 分类: '交通', 日期: `${Y}-12-25`, 金额: 26 }] }], '记好了。'],
  'E2E-EDIT': [['amadeus_edit_rows', { table: T, edits: [{ ids: ['d1', 'd2', 'd3', 'd4'], set: { 分类: '咖啡' } }] }], '改好了，四笔都归到咖啡。'],
  'E2E-NOTE': [['amadeus_edit_rows', { table: T, edits: [{ ids: ['d1', 'd2', 'd3', 'd4'], set: { 备注: '提神' } }] }], '备注都写上了。'],
  'E2E-DELETE': [['amadeus_delete_rows', { table: T, ids: NOV.map((_, i) => `n${i + 1}`) }], '删掉了。'],
  'E2E-BULK': [['amadeus_edit_rows', { table: T, edits: [{ ids: ['d5', 'd6', 'd7', ...DEC.map((_, i) => `d${i + 1}`).filter((x) => !['d5', 'd6', 'd7'].includes(x))], set: { 备注: '家庭共同' } }] }], '好的。'],
  'E2E-FIFTY': [['amadeus_add_rows', { table: T, rows: Array.from({ length: 50 }, (_, i) => ({ 项目: `批量 ${i + 1}`, 分类: '居家', 日期: `${Y}-10-01`, 金额: i + 1 })) }], '五十行都加上了。'],
}
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p?.text || '').join('\n') : '')
const toolReplies = []
const AGAIN = process.argv.includes('--only=again')
let looked = 0
const server = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => { raw += d })
  req.on('end', () => {
    const p = (req.url || '').split('?')[0]
    const json = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
    if (/\/models$/.test(p)) return json({ object: 'list', data: [{ id: MODEL, object: 'model' }] })
    // --only=again: signed in, and the table view of the sign-up table is published.
    if (AGAIN && p === '/api/auth/me') return json({ user: { id: 'u-42', username: 'tester' } })
    if (AGAIN && p === '/api/amadeus/view-publishes') looked++
    if (AGAIN && p === '/api/amadeus/view-publishes') return json({ publishes: req.url.includes('viewId=g1') ? [{ path: `Library/${SIGNUP}.db`, vaultId: 'v1', viewId: 'g1' }] : [] })
    if (!/\/chat\/completions$/.test(p)) return json({ error: { message: 'no route' } }, 404)
    const body = JSON.parse(raw)
    const msgs = body.messages || []
    const at = msgs.findLastIndex((m) => m.role === 'user' && Object.keys(SCRIPT).some((k) => textOf(m.content).includes(k)))
    const key = at < 0 || !body.tools?.length ? null : Object.keys(SCRIPT).find((k) => textOf(msgs[at].content).includes(k))
    let call = null, text = 'OK'
    if (key) {
      const [name, args] = SCRIPT[key][0]
      const since = msgs.slice(at + 1)
      const done = since.flatMap((m) => m.tool_calls || []).map((c) => c.function.name)
      const declared = body.tools.some((x) => x.function?.name === name)
      if (!declared && !done.includes('load_tools')) call = ['load_tools', { names: [name] }]
      else if (!done.includes(name)) call = [name, args]
      else if (SCRIPT[key][2] && !done.includes(SCRIPT[key][2][0])) call = SCRIPT[key][2]
      else { text = SCRIPT[key][1]; toolReplies.push({ key, text: textOf(since.findLast((m) => m.role === 'tool')?.content) }) }
    }
    const base = { id: `c${Date.now()}`, created: 1, model: MODEL }
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    const tc = call && [{ index: 0, id: `call_${Date.now()}`, type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) } }]
    if (!body.stream) return json({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: call ? null : text, ...(tc ? { tool_calls: tc } : {}) }, finish_reason: call ? 'tool_calls' : 'stop' }], usage })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const chunk = (delta, finish = null, extra = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`)
    chunk({ role: 'assistant', content: '' })
    chunk(tc ? { tool_calls: tc } : { content: text })
    chunk({}, tc ? 'tool_calls' : 'stop', { usage })
    res.end('data: [DONE]\n\n')
  })
})

async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  fs.mkdirSync(SHOTS, { recursive: true })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-agent-tables-'))
  const vault = path.join(home, 'vault'), userData = path.join(home, 'userdata')
  for (const d of [`${userData}-dev`, vault, path.join(home, 'workspace')]) fs.mkdirSync(d, { recursive: true })
  const file = path.join(vault, T)
  fs.writeFileSync(file, `${JSON.stringify(seed(), null, 2)}\n`)
  fs.writeFileSync(path.join(vault, 'Start.md'), `# Start\n\n![[${T}]]\n`)
  const surveyFile = path.join(vault, `${SURVEY}.db`)
  fs.writeFileSync(surveyFile, `${JSON.stringify(survey(), null, 2)}\n`)
  fs.writeFileSync(path.join(vault, `${SIGNUP}.db`), `${JSON.stringify(signup(), null, 2)}\n`)
  const db = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  const cells = (id) => db().rows.find((r) => r.id === id)?.cells
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  fs.writeFileSync(path.join(`${userData}-dev`, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
  fs.writeFileSync(path.join(`${userData}-dev`, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', sandbox: 'none', browserEnabled: false, unitHostEnabled: false, defaultWorkspaceDir: path.join(home, 'workspace'), modelId: `${PROVIDER}/${MODEL}` }))
  const cloudUrl = AGAIN ? `http://127.0.0.1:${server.address().port}` : 'http://127.0.0.1:1'
  if (AGAIN) {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
    // config.json first: with only auth.json there the engine takes it for an old setup and moves it away.
    fs.writeFileSync(path.join(home, 'config.json'), '{}')
    fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ token: `${b64({ alg: 'none' })}.${b64({ userId: 'u-42', exp: 4102444800 })}.sig`, cloudUrl, username: 'tester' }), { mode: 0o600 })
  }
  const env = { ...process.env, TANGU_HOME: home, TANGU_CLOUD_URL: cloudUrl, TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1', TANGU_PROVIDER_ID: PROVIDER, TANGU_PROVIDER_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, TANGU_PROVIDER_API_KEY: 'stub-not-a-real-key', TANGU_PROVIDER_MODELS: MODEL }
  delete env.TANGU_BACKEND_URL; delete env.FORSION_AMADEUS_VAULT; delete env.FORSION_AMADEUS_CONFIG
  const app = await electron.launch({ args: [`--user-data-dir=${userData}`, `--lang=${EN ? 'en-US' : 'zh-CN'}`, ROOT], cwd: ROOT, env, timeout: 60_000 })
  let win
  const shot = async (name) => { await win.mouse.move(2, 2); await win.waitForTimeout(250); await win.screenshot({ path: path.join(SHOTS, `${name}${EN ? '-en' : ''}.png`) }); console.log(`SHOT ${path.join(SHOTS, name)}`) }
  try {
    win = await app.firstWindow({ timeout: 60_000 })
    const errors = []; win.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)))
    win.setDefaultTimeout(15_000)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 960)).catch(() => {})
    await win.setViewportSize({ width: 1600, height: 960 })
    await win.waitForSelector('#root', { timeout: 40_000 })
    await skipOnboarding(win)
    const ready = await until(async () => (await win.evaluate(() => window.tangu.backendStatus())).state === 'ready', 90_000, 250)
    check('engine is ready', ready)
    if (AGAIN) {
      // Signed in, the app offers to sync this computer, sooner or later.
      const later = win.getByRole('button', { name: EN ? 'Later' : '稍后', exact: true }).first()
      await win.addLocatorHandler(later, () => later.click())
    }
    if (process.argv.includes('--dark')) {
      await win.evaluate(() => localStorage.setItem('forsion_theme_pref', 'dark'))
      await win.reload(); await win.waitForSelector('#root', { timeout: 40_000 }); await skipOnboarding(win)
      check('dark theme is on', !!(await until(async () => (await win.evaluate(() => document.documentElement.dataset.mode)) === 'dark', 20_000, 250)))
    }
    const skin = process.argv.find((x) => x.startsWith('--skin='))?.slice(7)
    if (skin) {
      await win.evaluate((k) => localStorage.setItem('forsion_theme_skin', k), skin)
      await win.reload(); await win.waitForSelector('#root', { timeout: 40_000 }); await skipOnboarding(win)
      check(`skin ${skin} is on`, !!(await until(async () => (await win.evaluate(() => document.documentElement.dataset.skin)) === skin, 20_000, 250)))
    }
    check('Amadeus space opens', await enterSpace(win, 'amadeus'))
    const start = win.locator('.t2s-srow').filter({ hasText: 'Start' }).first()
    if (!(await start.isVisible().catch(() => false))) await win.locator('.dv-edge-left').click().catch(() => {})
    await start.click()
    await win.waitForSelector('.amx-db [data-db-cell]', { timeout: 30_000 })
    if (!(await win.locator('.t2-chat-view:visible').count())) { await win.click('.dv-edge-right'); await win.waitForTimeout(1200) }
    const chat = win.locator('.t2-chat-view:visible').first()
    const runs = []
    win.on('response', async (r) => { if (r.request().method() === 'POST' && /\/agent\/runs(\?|$)/.test(r.url())) { const j = await r.json().catch(() => null); if (j?.runId) runs.push(j.runId) } })
    const send = async (text) => {
      const ta = chat.locator('.t2c-ta').first()
      await until(() => ta.isEnabled(), 20_000)
      await ta.click(); await ta.fill(text); await ta.press('Enter')
    }
    const cards = chat.locator('[data-table-card]')
    const card = () => cards.last()
    const newCard = async (n) => { const ok = await until(async () => (await cards.count()) === n, 30_000); await win.waitForTimeout(400); return ok }
    const shows = (s) => until(async () => (await win.locator('.amx-db').first().innerText()).includes(s), 8000)
    const undoLast = async () => { await card().locator('[data-table-undo]').click(); return until(async () => (await card().getAttribute('data-undone')) !== null) }
    const noteCell = (id) => win.locator(`.amx-db [data-row="${id}"] [data-db-cell="note"]`).first()

    const vaultFile = (n) => path.join(path.dirname(surveyFile), n)
    async function made() {
      await send(`E2E-MAKE ${EN ? 'Make a sign-up form.' : '帮我做一份活动报名问卷。'}`)
      const line = chat.locator('.tcc-made').last(), where = vaultFile('活动报名问卷.db')
      check('M the line says what was made', await until(async () => /3 (列|columns)/.test(await line.locator('.tcc-title').innerText()), 40_000), await line.innerText().catch(() => 'no line'))
      check('M the card is on the new form', await until(async () => (await line.locator('.dbc-form [data-col]').count()) === 2, 15_000))
      await win.waitForTimeout(900); await shot('m-made')
      const was = fs.readFileSync(where, 'utf8')
      const view = JSON.parse(was); view.views[0].name = '我改的'; fs.writeFileSync(where, JSON.stringify(view, null, 2))
      await line.locator('[data-table-undo]').click()
      check('M changed since: not undone, and it says why', await until(async () => (await line.locator('[role="status"]').count()) >= 1) && fs.existsSync(where), await line.innerText())
      await win.waitForTimeout(300); await shot('m-changed')
      fs.writeFileSync(where, was); await win.waitForTimeout(1500)
      await line.locator('[data-table-undo]').click()
      check('M untouched: the table is in the trash and the card is gone', await until(async () => (await line.getAttribute('data-undone')) !== null) && !fs.existsSync(where) && (await line.locator('.dbc-form').count()) === 0, await line.innerText())
      await win.waitForTimeout(300); await shot('m-undone')
    }
    async function setup() {
      const where = vaultFile(`${SIGNUP}.db`), get = () => JSON.parse(fs.readFileSync(where, 'utf8'))
      // Whatever the order of keys: cells that were put back come last in their row.
      const flat = (x) => (Array.isArray(x) ? x.map(flat) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, flat(v)])) : x)
      const eq = (a, b) => same(flat(a), flat(b)), was = get(), n0 = await cards.count()
      const ask = win.locator('.approval-card:visible').first(), before = (a, b) => a.columns.length === b.columns.length && eq(a.rows, b.rows) && eq(a.columns, b.columns) && eq(a.views[1].form.fields, b.views[1].form.fields)
      await send(`E2E-SETUP ${EN ? 'Ask how to reach them, rename an option, drop the headcount question.' : '活动报名里加一题问怎么联系，「放映」改成「电影放映」，带几个人那题不要了。'}`)
      check('S the change card appears', await newCard(n0 + 1), await chat.innerText().catch(() => ''))
      const lines = await card().locator('.tdl-line').allInnerTexts()
      check('S one line per change', lines.length === 3 && /怎么联系你？/.test(lines[0]) && /放映[\s\S]*电影放映[\s\S]*4/.test(lines[1]) && /带几个人[\s\S]*12/.test(lines[2]), lines)
      check('S the file has them, the column and its answers stay', get().views[1].form.fields[1] === get().columns[1].id && !get().views[1].form.fields.includes('n') && get().rows.every((r) => r.cells.n) && get().rows.filter((r) => r.cells.pick === '电影放映').length === 4)
      check('S "open form" is offered', await until(() => card().locator('[data-table-open]').isVisible()) && /问卷|form/i.test(await card().locator('[data-table-open]').innerText()))
      await shot('s-change')
      check('S undo puts everything back', await undoLast() && before(get(), was), await card().innerText())
      await shot('s-undone')

      await send(`E2E-KEEP ${EN ? 'Delete the contact column.' : '「联系方式」那一列删了吧。'}`)
      await ask.waitFor({ timeout: 30_000 })
      check('S a column with content asks first: three rows, the rest counted, and who uses it', await ask.locator('[data-table-loss] tbody tr').count() === 3 && /9/.test(await ask.locator('.trv-more').innerText()) && /报名表/.test(await ask.locator('.tdl-facts').innerText()), await ask.innerText())
      check('S there is no "always allow"', (await ask.locator('.cr-row').count()) === 2)
      check('S nothing is gone yet', eq(get(), was))
      await shot('s-ask-delete')
      await ask.locator('.trv-more').click(); check('S the rest unfolds', (await ask.locator('[data-table-loss] tbody tr').count()) === 12)
      await ask.locator('.cr-row').last().click(); await win.waitForTimeout(1500)
      check('S reject changes nothing', eq(get(), was) && (await cards.count()) === n0 + 1)

      await send(`E2E-DROP ${EN ? 'Do delete it.' : '还是删了吧。'}`)
      await ask.waitFor({ timeout: 30_000 }); await ask.locator('.cr-row').first().click()
      check('S approved: the column is gone', await newCard(n0 + 2) && !JSON.stringify(get()).includes(CONTACTS[0]) && get().columns.length === 5)
      check('S undo brings it back in its place with everything in it', await undoLast() && before(get(), was) && get().columns[3].id === 'tel')

      await send(`E2E-TYPE ${EN ? 'Make the deposit a number.' : '「押金」换成数字。'}`)
      await ask.waitFor({ timeout: 30_000 })
      check('S a type change lists only what does not carry over whole', (await ask.locator('[data-table-loss] tbody tr').count()) === 2 && /10/.test(await ask.locator('.trv-foot').innerText()), await ask.innerText())
      await shot('s-ask-type')
      await ask.locator('.cr-row').last().click(); await win.waitForTimeout(1200)

      await send(`E2E-MANY ${EN ? 'Tidy the table up and add Xiaoman.' : '把这张表理一理，再加上小满。'}`)
      check('S setup and rows of one reply: one card', await newCard(n0 + 3) && await until(async () => (await card().locator('tr[data-kind="added"]').count()) === 1), await card().innerText())
      check('S five lines first', (await card().locator('.tdl-line').count()) === 5 && /2/.test(await card().locator('.tdl .trv-more').innerText()))
      await shot('s-many')
      await win.setViewportSize({ width: 400, height: 860 }); await win.waitForTimeout(900); await card().scrollIntoViewIfNeeded().catch(() => {})
      await shot('s-many-narrow')
      await win.setViewportSize({ width: 1600, height: 960 }); await win.waitForTimeout(700)
      check('S one undo takes back both', await undoLast() && before(get(), was), await card().innerText())
      fs.writeFileSync(where, `${JSON.stringify(signup(), null, 2)}\n`)
      if (!process.argv.includes('--only=setup')) return
      // The same two cards in a chat of its own, at full width.
      await enterSpace(win, 'tangu'); await win.waitForTimeout(1500)
      await win.locator('[data-act="new-chat"]:visible').first().click(); await win.waitForTimeout(800)
      const wide = win.locator('.t2-chat-view:visible').first()
      const say = async (text) => { const box = wide.locator('.t2c-ta').first(); await until(() => box.isEnabled(), 20_000); await box.click(); await box.fill(text); await box.press('Enter') }
      await say('E2E-SETUP 活动报名里加一题问怎么联系，「放映」改成「电影放映」，带几个人那题不要了。')
      check('S the card in a chat of its own', await until(async () => (await wide.locator('[data-table-card] .tdl-line').count()) === 3, 30_000)); await win.waitForTimeout(800); await shot('s-wide-change')
      await say('E2E-KEEP 「联系方式」那一列删了吧。'); await ask.waitFor({ timeout: 30_000 }); await win.waitForTimeout(500); await shot('s-wide-ask')
      await ask.locator('.cr-row').last().click(); await win.waitForTimeout(800)
    }
    if (AGAIN) {
      const where = vaultFile(`${SIGNUP}.db`), get = () => JSON.parse(fs.readFileSync(where, 'utf8')), ask = win.locator('.approval-card:visible').first()
      await send(`E2E-HIDE ${EN ? 'Hide the contact column in the answers.' : '「回答」里别显示联系方式了。'}`)
      await ask.waitFor({ timeout: 30_000 }); await ask.locator('.cr-row').first().click()
      check('U the column is hidden', await newCard(1) && same(get().views[0].hidden, ['tel']), get().views[0])
      const db2 = get(); db2.rows[5].cells.tel = 'filled in later'; fs.writeFileSync(where, `${JSON.stringify(db2, null, 2)}\n`); await win.waitForTimeout(800)
      const before = fs.readFileSync(where, 'utf8'), dialog = win.locator('[data-table-undo-confirm] [role="dialog"], [data-table-undo-confirm] .dialog').first()
      await card().locator('[data-table-undo]').click(); await dialog.waitFor({ timeout: 15_000 }); await win.waitForTimeout(400)
      const said = await dialog.innerText()
      check('U undo asks first and names the column and the view', /联系方式/.test(said) && /回答/.test(said) && (EN ? /right away/ : /马上看到/).test(said) && looked > 0 && !said.includes('filled in later'), said)
      check('U nothing is written while it asks', fs.readFileSync(where, 'utf8') === before)
      await shot('u-ask')
      await win.setViewportSize({ width: 400, height: 860 }); await win.waitForTimeout(700); await shot('u-ask-narrow')
      await win.setViewportSize({ width: 1600, height: 960 }); await win.waitForTimeout(500)
      await dialog.locator('.dialog-btn:not([data-primary])').first().click(); await win.waitForTimeout(1000)
      check('U cancel changes nothing, undo is still offered', fs.readFileSync(where, 'utf8') === before && (await dialog.count()) === 0 && await card().locator('[data-table-undo]').isVisible())
      await card().locator('[data-table-undo]').click(); await dialog.waitFor({ timeout: 15_000 }); await dialog.locator('.dialog-btn[data-primary]').click()
      check('U agreed: taken back, what was filled in stays', await until(async () => (await card().getAttribute('data-undone')) !== null) && !(get().views[0].hidden || []).length && get().rows[5].cells.tel === 'filled in later', get().views[0])
      await shot('u-undone')
      check('no page errors', !errors.length, errors); process.exitCode = results.every(Boolean) ? 0 : 1; return
    }
    if (process.argv.includes('--only=setup')) { await setup(); check('no page errors', !errors.length, errors); process.exitCode = results.every(Boolean) ? 0 : 1; return }
    if (process.argv.includes('--only=made')) {
      await made()
      await send(`E2E-LEDGER ${EN ? 'Make a spending table and log lunch 38.' : '建一张开销表，顺便记一笔午饭 38。'}`)
      check('M with a row: one change card that also says what was made', await newCard(1) && await until(async () => (await card().locator('[data-table-made]').count()) === 1), await card().innerText().catch(() => ''))
      await shot('m-rows')
      check('M one undo takes back both', await undoLast() && !fs.existsSync(vaultFile('开销.db')), await card().innerText())
      await shot('m-rows-undone')
      check('no page errors', !errors.length, errors); process.exitCode = results.every(Boolean) ? 0 : 1; return
    }
    await send(`E2E-QUERY ${EN ? 'How much did I spend on food?' : '餐饮一共花了多少？'}`)
    const q = await until(() => toolReplies.find((r) => r.key === 'E2E-QUERY'), 40_000)
    const sum = seed().rows.filter((r) => r.cells.cat === '餐饮').reduce((a, r) => a + r.cells.amount, 0)
    check('Q the total comes from the engine', q && q.text.includes(String(Math.round(sum * 100) / 100)), q?.text.slice(0, 200))
    check('Q a query leaves no change card', (await cards.count()) === 0)
    const live = chat.locator('[data-dbcard="ok"]')
    const foot = await until(async () => { const t = await live.first().locator('.dbc-foot').innerText(); return t.includes('¥') ? t : null })
    check('Q the table card shows the same total', !!foot && foot.replace(/,/g, '').includes(`¥${Math.round(sum * 100) / 100}`), foot)
    check('Q the process line stays', (await chat.locator('.t2-asst .tool-group').count()) > 0)
    await shot('q-card')
    await send(`E2E-CHART ${EN ? 'Chart December by day.' : '十二月每天花了多少，画个图。'}`)
    const chart = chat.locator('[data-dbcard="ok"]').last()
    check('Q asked for a chart: a line, dates readable', await until(async () => { const x = await chart.locator('.dash-line-axis span').allInnerTexts(); return x.length > 1 && x.every((d) => /^\d+\/\d+$/.test(d)) }, 30_000))
    const month = Math.round(seed().rows.filter((r) => r.cells.date.startsWith(`${Y}-12`)).reduce((n, r) => n + r.cells.amount, 0) * 100) / 100
    const under = (await chart.locator('.dbc-foot').innerText()).replace(/,/g, '')
    check('Q the chart adds up to the month', under.includes(`¥${month}`), under)
    await win.waitForTimeout(500); await shot('q-chart')

    await send(`E2E-FORM ${EN ? 'Make me a reader survey.' : '帮我做一份读者问卷。'}`)
    const form = chat.locator('[data-dbcard="ok"]').filter({ has: win.locator('.dbc-form') }).last()
    check('F the card opens on the form, folded', await until(async () => (await form.locator('[data-act="dbcard-fold"]').getAttribute('aria-expanded')) === 'false' && (await form.locator('.dbc-form').evaluate((n) => n.offsetHeight)) === 220, 30_000)) // 220: the side chat is narrow
    await win.waitForTimeout(1200) // the reply has ended and the chat sits at its bottom
    await shot('f-folded')
    const gap = () => form.evaluate((n) => { let e = n; while (e && !(/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight)) e = e.parentElement; return e ? Math.round(e.scrollHeight - e.scrollTop - e.clientHeight) : null })
    const top = () => form.evaluate((n) => Math.round(n.getBoundingClientRect().top))
    const rest = [await gap(), await top()]
    await form.locator('.dbc-form').click({ position: { x: 60, y: 60 } })
    await win.waitForTimeout(900)
    const open = [await gap(), await top(), await form.locator('.dbc-form').evaluate((n) => n.offsetHeight)]
    check('F unfolded at the bottom of the chat: it grows downwards, the chat does not run to the end', open[2] > 600 && rest[0] < 40 && Math.abs(open[1] - rest[1]) < 3 && open[0] > 300, { rest, open })
    await shot('f-open')
    await form.locator('[data-col="q1"] .amx-db-form-cell').click(); await win.keyboard.type('小夏'); await win.keyboard.press('Tab')
    await form.locator('[data-col="q2"] .fq-tile').first().click(); await win.waitForTimeout(400)
    check('F filling it in does not send the chat to its end', (await gap()) > 300, [await gap(), await top()])
    await form.locator('.amx-db-form-submit').click()
    const answers = () => JSON.parse(fs.readFileSync(surveyFile, 'utf8')).rows.map((x) => x.cells)
    check('F the answer is on disk, once', await until(() => answers().length === 1 && answers()[0].q1 === '小夏' && answers()[0].q2 === '经常'), answers())
    await win.waitForTimeout(500); await shot('f-sent')
    await form.locator('[data-act="dbcard-fold"]').click(); await win.waitForTimeout(700)
    const fold = await form.evaluate((n) => { const r = n.getBoundingClientRect(); return { top: Math.round(r.top), h: innerHeight } })
    check('F folded again, the card is still in view', fold.top >= 0 && fold.top < fold.h - 100, fold)
    if (!process.argv.includes('--only=form')) await made()
    if (process.argv.includes('--only=form')) { check('no page errors', !errors.length, errors); process.exitCode = results.every(Boolean) ? 0 : 1; return }

    const before = db()
    await send(`E2E-ADD ${EN ? 'Log lunch 38 and a cab 26.' : '帮我记两笔：午饭 38，打车 26。'}`)
    check('A the change card appears', await newCard(1))
    check('A two rows are on disk', db().rows.length === before.rows.length + 2)
    check('A the open table shows them', await shows('午饭') )
    check('A the card lists them', /午饭[\s\S]*¥38[\s\S]*打车[\s\S]*¥26/.test(await card().innerText()), await card().innerText())
    check('A "open table" is offered here', await until(() => card().locator('[data-table-open]').isVisible()))
    await shot('a-add')
    check('A undo', await undoLast(), await card().innerText())
    check('A the table is as before', same(db().rows, before.rows))
    await shot('a-undone')

    await send(`E2E-EDIT ${EN ? 'Move the Starbucks ones to coffee.' : '星巴克那几笔都改成咖啡。'}`)
    check('E the change card appears', await newCard(2))
    await shot('e-edit')
    check('E old and new value side by side', (await card().locator('td[data-changed] .trv-old').count()) === 4 && (await card().locator('td[data-changed] .trv-new').count()) === 4)
    check('E undo', await undoLast())

    await send(`E2E-NOTE ${EN ? 'Note them as pick-me-ups.' : '这几笔备注写上提神。'}`)
    check('E2 the change card appears', await newCard(3))
    await until(async () => (await noteCell('d2').innerText()).includes('提神') || (await noteCell('d2').locator('input,textarea').inputValue().catch(() => '')).includes('提神'))
    await noteCell('d2').dblclick(); await win.waitForTimeout(200)
    await win.keyboard.press('ControlOrMeta+a'); await win.keyboard.type('出差报销'); await win.keyboard.press('Enter')
    check('E2 the cell typed by hand is saved', await until(() => cells('d2').note === '出差报销'), cells('d2'))
    check('E2 undo', await undoLast(), await card().innerText())
    check('E2 three cells are back, the one typed since stays', cells('d2').note === '出差报销' && ['d1', 'd3', 'd4'].every((id) => !cells(id).note), ['d1', 'd2', 'd3', 'd4'].map((id) => cells(id).note ?? null))
    check('E2 the card says so', /3[\s\S]*1/.test(await card().locator('.tcc-note').innerText()), await card().locator('.tcc-note').innerText())
    await shot('e-undone')

    const preDelete = db()
    await send(`E2E-DELETE ${EN ? 'The November ones are settled, delete them.' : '11 月那几笔已经报过账了，删掉吧。'}`)
    const ask = win.locator('.approval-card:visible').first()
    await ask.waitFor({ timeout: 30_000 })
    const askText = await win.locator('.approval-card:visible').first().evaluate((el) => (el.closest('.t2c-deck, .t2c-apv, [data-deck]') || el.parentElement).innerText)
    check('D the approval lists the five rows', NOV.every((r) => askText.includes(r[0])) && (await ask.locator('tr[data-kind="deleted"]').count()) === 5, askText)
    check('D there is no "always allow"', (await ask.locator('.cr-row').count()) === 2, await ask.locator('.cr-row').allInnerTexts())
    check('D nothing is deleted yet', same(db().rows, preDelete.rows))
    await shot('d-approval')
    await ask.locator('.cr-row').first().click()
    check('D the change card appears', await newCard(4))
    check('D the five rows are gone', db().rows.length === preDelete.rows.length - 5 && !db().rows.some((r) => r.id.startsWith('n')))
    await shot('d-delete')
    check('D undo puts them back in place', (await undoLast()) && same(db().rows, preDelete.rows), await card().innerText())

    await send(`E2E-BULK ${EN ? 'Note all of December as shared.' : '12 月每一笔备注都写上家庭共同。'}`)
    await ask.waitFor({ timeout: 30_000 })
    check('B three rows first, the rest counted', (await ask.locator('tr[data-kind="edited"]').count()) === 3 && /23/.test(await ask.locator('.trv-more').innerText()), await ask.locator('.trv-foot').innerText())
    await shot('b-approval')
    const over = Number(await ask.locator('[data-table-overwrites]').getAttribute('data-table-overwrites'))
    check('B rows that lose something are counted', over === preDelete.rows.filter((r) => r.cells.date.includes('-12-') && r.cells.note).length, over)
    await ask.locator('.trv-more').click()
    check('B the rest unfolds', (await ask.locator('tr[data-kind="edited"]').count()) === 26)
    check('B the buttons stay in view', await ask.locator('.cr-row').last().isVisible())
    await shot('b-approval-open')
    await ask.locator('.cr-row').last().click()
    await win.waitForTimeout(1500)
    check('B reject changes nothing', same(db().rows, preDelete.rows) && (await cards.count()) === 4)

    // C: approve through the engine while the keyboard is in the table, so that typing and writing really overlap
    let pending = null
    await send(`E2E-FIFTY ${EN ? 'Add fifty rows.' : '再加五十行。'}`)
    await ask.waitFor({ timeout: 30_000 })
    const engine = (route, init) => win.evaluate(async ([r, i]) => {
      const cfg = await window.tangu.getConfig()
      const x = await fetch(cfg.backendUrl + r, { ...i, headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' } })
      return { status: x.status, body: await x.json().catch(() => null) }
    }, [route, init])
    pending = await win.evaluate(async (runId) => {
      const cfg = await window.tangu.getConfig()
      const stop = new AbortController()
      const res = await fetch(`${cfg.backendUrl}/agent/runs/${runId}/events`, { headers: { Authorization: `Bearer ${cfg.token}` }, signal: stop.signal })
      const reader = res.body.getReader(), dec = new TextDecoder()
      let buf = ''
      for (const end = Date.now() + 8000; Date.now() < end;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        const line = buf.split('\n').find((l) => l.startsWith('data:') && l.includes('"approval_request"') && l.trimEnd().endsWith('}'))
        if (line) { stop.abort(); const e = JSON.parse(line.slice(5)); return { runId: e.payload.runId || runId, approvalId: e.payload.approvalId } }
      }
      stop.abort(); return null
    }, runs[runs.length - 1])
    await noteCell('d9').dblclick(); await win.waitForTimeout(200)
    const typed = '边加行边打的这一句话一个字都不能少'
    let approve
    for (const [i, ch] of [...typed].entries()) {
      await win.keyboard.type(ch)
      if (i === 5) approve = pending ? engine(`/agent/runs/${pending.runId}/approvals/${pending.approvalId}`, { method: 'POST', body: JSON.stringify({ action: 'approve' }) }) : ask.locator('.cr-row').first().click()
      await win.waitForTimeout(90)
    }
    const answered = await approve
    check('C approved while typing', pending && answered.status === 200, { pending: !!pending, answered })
    await win.keyboard.press('Enter')
    check('C the change card appears', await newCard(5))
    const both = await until(() => { const now = db(); return now.rows.filter((r) => /^批量 /.test(r.cells.item)).length === 50 && now.rows.find((r) => r.id === 'd9').cells.note === typed }, 12_000)
    check('C fifty rows and the typed sentence are both on disk', both, { rows: db().rows.length, note: cells('d9').note })
    await win.waitForTimeout(2500)
    check('C still both, after everything settled', db().rows.filter((r) => /^批量 /.test(r.cells.item)).length === 50 && cells('d9').note === typed)
    await shot('c-both')

    const views0 = JSON.stringify(db().views)
    const tq = win.locator('.t2-chat-view:visible [data-dbcard="ok"]').filter({ hasNot: win.locator('.dbc-form') }).last()
    check('T the chart card is still there', await until(async () => (await tq.locator('.dash-line-axis span').count()) > 1, 15_000))
    // only a real wheel stops the chat from following its last message
    { const b = await win.locator('.t2-chat-view:visible').last().boundingBox(); await win.mouse.move(b.x + b.width / 2, b.y + 300); await win.mouse.wheel(0, -200); await win.waitForTimeout(300) }
    await tq.scrollIntoViewIfNeeded()
    await tq.locator('.dbc-tabs [role=tab]').nth(1).click(); await win.waitForTimeout(900)
    check('T switching the tab writes nothing', JSON.stringify(db().views) === views0)
    await tq.locator('.dbc-tabs [role=tab]').first().click()
    const place = async (label) => {
      const inline = tq.locator('.dbc-bar > .wgt-meta button', { hasText: label })
      if (await inline.count()) await inline.click()
      else { await tq.locator('.dbc-bar > .dbc-more').click(); await win.locator('.ctx-menu .ctx-item', { hasText: label }).click() }
    }
    await tq.locator('[data-act="dbcard-open"]').click()
    const opened = win.locator('.amx-dbview:visible').first()
    check('T the table opens on the unsaved conditions', await until(() => opened.locator('.amx-db-draftnote').isVisible(), 15_000))
    await opened.locator('.amx-db-viewtab').nth(1).click()
    const cell = opened.locator('[data-row="d1"] [data-db-cell="note"]').first()
    await cell.dblclick(); await win.waitForTimeout(200)
    await win.keyboard.press('ControlOrMeta+a'); await win.keyboard.type('在条件页里改的'); await win.keyboard.press('Enter')
    check('T a cell typed there is saved', await until(() => cells('d1').note === '在条件页里改的'), cells('d1'))
    check('T the views in the file stay as they were', JSON.stringify(db().views) === views0, db().views)
    await shot('t-open')

    const texts = () => { const out = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.md')) out.push([p, fs.readFileSync(p, 'utf8')]) } }; walk(vault); return out.filter(([, x]) => x.includes('core-database-views/table')) }
    await place(EN ? 'Save to dashboard' : '存到仪表盘')
    await win.locator('.dbc-name input').fill('每天花销'); await win.locator('.dbc-name .btn.primary').click()
    const pinnedIn = await until(() => { const x = texts(); return x.length ? x : null }, 15_000)
    check('T saved as a view and placed on the dashboard', pinnedIn && db().views.some((v) => v.name === '每天花销' && v.chartKind === 'line') && !/"f":|"s":/.test(pinnedIn[0][1]), { files: pinnedIn?.map((x) => path.basename(x[0])), views: db().views.map((v) => v.name) })
    const n1 = pinnedIn?.length ?? 0
    await place(EN ? 'Add to cards' : '放进卡片区')
    check('T placed in the cards', await until(() => texts().length > n1 || win.locator('[data-widget-surface="rail"] [data-dbcard="ok"]').count(), 15_000), texts().map((x) => path.basename(x[0])))
    await win.waitForTimeout(1500); await shot('t-rail')
    // Home has to have been open once in this profile before anything can be put on it
    await enterSpace(win, 'home', { timeout: 8000 }); await win.waitForTimeout(2500); await enterSpace(win, 'amadeus'); await win.waitForTimeout(1500)
    check('T the card is still there after a visit to Home', await until(async () => (await tq.locator('.dash-line-axis span').count()) > 1, 15_000))
    await place(EN ? 'Put on Home' : '放到主页')
    await win.waitForTimeout(1500)
    if (pinnedIn) {
      const board = path.basename(pinnedIn[0][0]).replace(/(\.dashboard)?\.md$/, '')
      const rowOf = win.locator('.t2s-srow').filter({ hasText: board }).first()
      if (!(await rowOf.isVisible().catch(() => false))) await win.locator('.t2s-folder-row', { hasText: 'Dashboards' }).first().click()
      await rowOf.waitFor({ timeout: 5000 }); await rowOf.click()
      const onBoard = await until(async () => (await win.locator('.dash3 [data-dbcard="ok"] .dash-line-axis span, .dash2 [data-dbcard="ok"] .dash-line-axis span').count()) > 1, 15_000)
      check('T drawn on the dashboard', onBoard, board)
      await win.waitForTimeout(500); await shot('t-dashboard')
    }
    await enterSpace(win, 'home', { timeout: 8000 })
    check('T drawn on Home', await until(async () => (await win.locator('.home-workspace [data-dbcard="ok"]').count()) > 0, 20_000))
    await win.waitForTimeout(500); await shot('t-home')
    await enterSpace(win, 'amadeus'); await win.waitForTimeout(1000)

    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.rb', { timeout: 45_000 })
    const back = await until(async () => (await win.locator('[data-table-card]').count()) >= 5, 30_000)
    if (!back) { // the panel may come back on a blank chat: open the session from the Tangu space
      await enterSpace(win, 'tangu'); await win.waitForTimeout(1500)
      await win.locator('.t2s-srow').filter({ hasText: /E2E|OK/ }).first().click().catch(() => {})
      await until(async () => (await win.locator('[data-table-card]').count()) >= 5, 20_000)
    }
    const marks = await until(async () => { const m = await win.locator('[data-table-card]').evaluateAll((els) => els.map((e) => e.hasAttribute('data-undone'))); return m.length >= 5 && m.filter(Boolean).length === 4 ? m : null }, 10_000)
    check('R after a reload: five cards, four undone, the last can still be taken back', marks && same(marks, [true, true, true, true, false]) && await win.locator('[data-table-card]').last().locator('[data-table-undo]').isVisible(), marks)
    await shot('r-reloaded')

    check('R the table cards are back too', await until(async () => (await win.locator('.t2-chat-view:visible .t2-asst [data-dbcard="ok"]').count()) >= 2, 15_000), await win.locator('[data-dbcard]').evaluateAll((els) => els.map((e) => e.dataset.dbcard)))
    // an ordinary chat in the Tangu space, no note attached: the engine tells the model the chart is on screen, so it has to be
    await enterSpace(win, 'tangu'); await win.waitForTimeout(1500)
    await win.locator('[data-act="new-chat"]:visible').first().click(); await win.waitForTimeout(800)
    const plain = win.locator('.t2-chat-view:visible').first()
    const box = plain.locator('.t2c-ta').first()
    await until(() => box.isEnabled(), 20_000)
    await box.click(); await box.fill(`E2E-CHART ${EN ? 'Chart December by day.' : '十二月每天花了多少，画个图。'}`); await box.press('Enter')
    const own = plain.locator('.t2-asst [data-dbcard="ok"]')
    check('N a new chat in the Tangu space draws the chart', await until(async () => (await own.count()) === 1 && (await own.locator('.dash-line-axis span').count()) > 1, 30_000), await plain.innerText().then((x) => x.slice(0, 300)))
    await win.waitForTimeout(500); await shot('n-tangu')
    check('no renderer errors', !errors.length, errors)
  } catch (e) {
    check(`stopped: ${String(e.message).split('\n')[0]}`, false)
    if (win) await win.screenshot({ path: path.join(SHOTS, 'failure.png') }).catch(() => {})
    console.error(e.stack?.split('\n').slice(0, 6).join('\n'))
  } finally {
    await app.close().catch(() => {})
    server.close(); server.closeAllConnections()
    console.log(`home ${home}\n${results.filter(Boolean).length}/${results.length}`)
  }
  process.exit(results.every(Boolean) ? 0 : 1)
}
main()
