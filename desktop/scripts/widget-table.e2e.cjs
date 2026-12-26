#!/usr/bin/env node
/**
 * A widget that records into one of the user's tables, in the real window: real Electron × the engine of this checkout
 * (tangu-agent/dist) × a scripted local model × an isolated home with two vaults.
 *   L  "make a card that records into 账单": linked, the head says so, the totals are the table's
 *   A  "lunch 38": one more row in the table, the card and the dashboard change with it; undo takes it out
 *   N  "add a record" under the card opens a new row of the table
 *   P  the menu: another view, unlink; the directory opens
 *   M  a card with four records of its own: asked once, moved, counts match, undo
 *   K  the table is renamed, the column is renamed, the file goes into a folder: the card goes on
 *   C  the column is deleted: a dash, the rest stays, another column can be chosen
 *   G  the table is deleted: said so, nothing recorded, restored from the trash
 *   V  another vault is open: said where the table is, nothing recorded, the button opens that vault
 *   O  an unlinked widget: data.db is byte for byte the same at the end
 *
 *   npm run build   (here and in ../tangu-agent)
 *   node <root>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="widget table" --eta=5 -- node scripts/widget-table.e2e.cjs
 *   SHOT_DIR=<dir> for the pictures; --lang=en-US for English; --dark for the dark theme.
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
const SHOTS = process.env.SHOT_DIR || path.join(os.tmpdir(), 'forsion-widget-table')
const PROVIDER = 'stubwidget', MODEL = 'widget-model'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 15_000, every = 150) { const end = Date.now() + ms; for (;;) { const v = await Promise.resolve().then(fn).catch(() => null); if (v) return v; if (Date.now() > end) return null; await sleep(every) } }
const results = []
const check = (name, ok, detail) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  | ${String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 400)}`}`) }

const Y = new Date().getFullYear(), M = String(new Date().getMonth() + 1).padStart(2, '0')
const row = (id, item, cat, day, amount) => ({ id, cells: { item, cat, amount, date: `${Y}-${M}-${day}` } })
const seed = () => ({
  version: 2, name: '账单', tableId: 'tbl-widget-bills',
  columns: [
    { id: 'item', name: '项目', type: 'text' }, { id: 'amount', name: '金额', type: 'number', unitPrefix: '¥' },
    { id: 'cat', name: '分类', type: 'select', options: ['餐饮', '交通', '居家'], optionColors: { 餐饮: 'orange', 交通: 'blue', 居家: 'green' } },
    { id: 'date', name: '日期', type: 'date' }, { id: 'pay', name: '付款', type: 'text' }, { id: 'note', name: '备注', type: 'text' },
  ],
  rows: [row('r1', '打车回家', '交通', '03', 41), row('r2', '和朋友吃火锅', '餐饮', '04', 268), row('r3', '超市买菜', '居家', '05', 126.5), row('r4', '冰美式', '餐饮', '06', 32)],
  views: [{ id: 'v1', name: '全部', type: 'table' }, { id: 'v2', name: '餐饮', type: 'table', filters: [{ colId: 'cat', op: 'eq', value: '餐饮' }] }],
})
const DOC = (id, title) => JSON.stringify({
  version: 2, id, title, inputs: [], resources: [], blocks: [
    { id: 's', kind: 'stats', items: [{ label: '一共花了', value: "¥{{format(sum(each(records,'r',r['金额'])),'number',1)}}" }, { label: '笔数', value: '{{count(records)}}' }] },
    { id: 't', kind: 'table', columns: ['日期', '项目', '分类', '金额'], rows: "each(records,'r',[r['日期'],r['项目'],r['分类'],r['金额']])" },
  ],
})
const RECORDS = [['午饭 轻食', 35, '餐饮', '01'], ['地铁月卡', 100, '交通', '01'], ['拿铁', 36, '餐饮', '02'], ['洗衣液', 45.9, '居家', '02']]

// ── The scripted model: the last user line picks the calls, one per request, then the closing words ───────────────
const ids = {} // card name → widget id, read from the tool result
const rec = (id, fields) => ['manage_widget', { action: 'set_record', id, fields }]
const LUNCH = { 项目: '午饭', 金额: 38, 分类: '餐饮', 日期: `${Y}-${M}-07` }
const SCRIPT = {
  'W-PLAIN': () => [['intelligent_ui', { title: '喝水', widget: { name: 'water' }, document: DOC('water', '喝水') }], rec(ids['water'], { 项目: '一杯', 金额: 1 })],
  'W-LINK': () => [['intelligent_ui', { title: '记账', widget: { name: 'ledger' }, document: DOC('ledger', '记账') }], ['manage_widget', { action: 'link_table', id: ids['ledger'], table: '账单' }]],
  'W-ADD': () => [rec(ids['ledger'], LUNCH)],
  'W-OLD': () => [['intelligent_ui', { title: '零花', widget: { name: 'pocket' }, document: DOC('pocket', '零花') }], ...RECORDS.map(([a, b, c, d]) => rec(ids['pocket'], { 项目: a, 金额: b, 分类: c, 日期: `${Y}-${M}-${d}` })), ['manage_widget', { action: 'link_table', id: ids['pocket'], table: '账单' }]],
}
const replies = []
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p?.text || '').join('\n') : '')
const server = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => { raw += d })
  req.on('end', () => {
    const p = (req.url || '').split('?')[0]
    const json = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
    if (/\/models$/.test(p)) return json({ object: 'list', data: [{ id: MODEL, object: 'model' }] })
    if (!/\/chat\/completions$/.test(p)) return json({ error: { message: 'no route' } }, 404)
    const body = JSON.parse(raw), msgs = body.messages || []
    for (const m of msgs) if (m.role === 'tool') { const x = /Saved widget "([^"]+)" \(id (w_[\w-]+)/.exec(textOf(m.content)); if (x) ids[x[1]] = x[2] }
    const at = msgs.findLastIndex((m) => m.role === 'user' && Object.keys(SCRIPT).some((k) => textOf(m.content).includes(k)))
    const key = at < 0 || !body.tools?.length ? null : Object.keys(SCRIPT).find((k) => textOf(msgs[at].content).includes(k))
    let call = null, text = 'OK'
    if (key) {
      const since = msgs.slice(at + 1), calls = SCRIPT[key]()
      const done = since.flatMap((m) => m.tool_calls || []).map((c) => c.function.name)
      const next = calls[done.filter((n) => n !== 'load_tools').length]
      const has = (n) => body.tools.some((x) => x.function?.name === n)
      if (next) call = has(next[0]) || done.filter((n) => n === 'load_tools').length > 1 ? next : ['load_tools', { names: [next[0]] }]
      else { text = '好了。'; replies.push({ key, text: textOf(since.findLast((m) => m.role === 'tool')?.content) }) }
    }
    const base = { id: `c${Date.now()}`, created: 1, model: MODEL }, usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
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
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-widget-table-'))
  const vault = path.join(home, '生活'), other = path.join(home, '工作'), userData = path.join(home, 'userdata')
  for (const d of [`${userData}-dev`, vault, other, path.join(home, 'workspace')]) fs.mkdirSync(d, { recursive: true })
  let file = path.join(vault, '账单.db')
  fs.writeFileSync(file, `${JSON.stringify(seed(), null, 2)}\n`)
  fs.writeFileSync(path.join(vault, 'Start.md'), '# Start\n\n![[账单.db]]\n')
  fs.writeFileSync(path.join(other, 'Work.md'), '# Work\n')
  const db = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  const put = (d) => { const tmp = `${file}.tmp-e2e`; fs.writeFileSync(tmp, `${JSON.stringify(d, null, 2)}\n`); fs.renameSync(tmp, file) }
  fs.writeFileSync(path.join(`${userData}-dev`, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault, vaults: [{ root: vault }, { root: other }] }))
  fs.writeFileSync(path.join(`${userData}-dev`, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', sandbox: 'none', browserEnabled: false, unitHostEnabled: false, defaultWorkspaceDir: path.join(home, 'workspace'), modelId: `${PROVIDER}/${MODEL}` }))
  const env = { ...process.env, TANGU_HOME: home, TANGU_CLOUD_URL: 'http://127.0.0.1:1', TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1', TANGU_PROVIDER_ID: PROVIDER, TANGU_PROVIDER_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, TANGU_PROVIDER_API_KEY: 'stub-not-a-real-key', TANGU_PROVIDER_MODELS: MODEL }
  delete env.TANGU_BACKEND_URL; delete env.FORSION_AMADEUS_VAULT; delete env.FORSION_AMADEUS_CONFIG
  const app = await electron.launch({ args: [`--user-data-dir=${userData}`, `--lang=${EN ? 'en-US' : 'zh-CN'}`, ROOT], cwd: ROOT, env, timeout: 60_000 })
  let win
  const shot = async (name) => { await win.mouse.move(2, 2); await win.waitForTimeout(300); await win.screenshot({ path: path.join(SHOTS, `${name}${EN ? '-en' : ''}.png`) }); console.log(`SHOT ${path.join(SHOTS, name)}`) }
  const dataFiles = () => { const out = {}; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'userdata-dev' && e.name !== 'node_modules') walk(p) } else if (e.name === 'data.db' && /WidgetData/.test(p)) out[path.basename(path.dirname(p))] = p } }; walk(home); return out }
  const dataOf = (name) => fs.readFileSync(Object.entries(dataFiles()).find(([d]) => d.includes(ids[name]))?.[1] ?? '/none', 'utf8')
  try {
    win = await app.firstWindow({ timeout: 60_000 })
    const errors = []; win.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)))
    win.setDefaultTimeout(15_000)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 960)).catch(() => {})
    await win.setViewportSize({ width: 1600, height: 960 })
    await win.waitForSelector('#root', { timeout: 40_000 })
    await skipOnboarding(win)
    check('engine is ready', await until(async () => (await win.evaluate(() => window.tangu.backendStatus())).state === 'ready', 90_000, 250))
    if (process.argv.includes('--dark')) { await win.evaluate(() => localStorage.setItem('forsion_theme_pref', 'dark')); await win.reload(); await win.waitForSelector('#root', { timeout: 40_000 }); await skipOnboarding(win) }
    check('Amadeus space opens', await enterSpace(win, 'amadeus'))
    const start = win.locator('.t2s-srow').filter({ hasText: 'Start' }).first()
    if (!(await start.isVisible().catch(() => false))) await win.locator('.dv-edge-left').click().catch(() => {})
    await start.click()
    await win.waitForSelector('.amx-db [data-db-cell]', { timeout: 30_000 })
    if (!(await win.locator('.t2-chat-view:visible').count())) { await win.click('.dv-edge-right'); await win.waitForTimeout(1200) }
    const chat = win.locator('.t2-chat-view:visible').first()
    const send = async (key, text) => {
      const n = replies.filter((r) => r.key === key).length
      const ta = chat.locator('.t2c-ta').first()
      await until(() => ta.isEnabled(), 20_000)
      await ta.click(); await ta.fill(`${key} ${text}`); await ta.press('Enter')
      const r = await until(() => { const l = replies.filter((x) => x.key === key); return l.length > n ? l.at(-1) : null }, 60_000)
      await win.waitForTimeout(800)
      return r?.text ?? ''
    }
    const cardOf = (name) => chat.locator(`[data-widget-id="${ids[name]}"][data-widget-live]`).last()
    const see = async (name) => { const c = cardOf(name); await c.scrollIntoViewIfNeeded().catch(() => {}); return c }
    const total = () => `¥${db().rows.reduce((a, r) => a + (r.cells.amount || 0), 0).toLocaleString('en-US', { maximumFractionDigits: 1 })}`
    const totalShown = (name) => until(async () => (await (await see(name)).locator('.iui-stats').innerText()).replace(/,/g, '').includes(total().replace(/,/g, '')))
    const reads = (name, re, ms) => until(async () => re.test(await (await see(name)).innerText()), ms) // a message scrolled out of sight has no innerText

    await send('W-PLAIN', '做一张喝水卡')
    const plain = dataOf('water')
    check('O an unlinked card keeps its own records', /一杯/.test(plain) && !/"link"/.test(plain))

    // L, A
    const linked = await send('W-LINK', '做一张记账卡，记进账单')
    check('L the tool says it is linked', /Linked widget/.test(linked), linked)
    const c1 = await see('ledger')
    check('L the head names the table', await reads('ledger', EN ? /Linked to 账单/ : /连着「账单」/), await c1.innerText())
    check('L the totals are the table\'s', await totalShown('ledger'), await c1.innerText())
    const cells = await c1.locator('.iui-table').evaluate((t) => [...t.querySelectorAll('th, td')].map((n) => { const r = document.createRange(); r.selectNodeContents(n); return { text: n.textContent, n: new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size } }))
    check('L in the narrow chat every number, date, option and header is one line', cells.length === 20 && cells.every((x) => x.n === 1), cells.filter((x) => x.n !== 1))
    check('L dates read as on the change card', cells.some((x) => x.text === (EN ? 'Dec 4' : '12月4日')), cells.map((x) => x.text).join(' '))
    check('L the three places are in the menu', await c1.locator('.wgt-acts .wgt-btn').count() === 1)
    await shot('l-linked')
    await c1.locator('.wgt-more').click()
    await win.locator('.ctx-menu .ctx-item', { hasText: EN ? 'Save to dashboard' : '存到仪表盘' }).click(); await win.waitForTimeout(1500)
    const added = await send('W-ADD', '午饭 38')
    check('A one more row in the table', db().rows.length === 5 && db().rows.at(-1).cells.item === '午饭' && db().rows.at(-1).cells.amount === 38, added)
    check('A nothing in the card\'s own file', !/午饭/.test(dataOf('ledger')))
    check('A the card follows', await totalShown('ledger'))
    check('A the change card is there', await until(async () => /午饭/.test(await chat.locator('[data-table-card]').last().innerText())))
    await see('ledger'); await shot('a-added')
    const board = win.locator('.t2s-srow').filter({ hasText: /^(今天|Today)/ }).first()
    if (!(await board.isVisible().catch(() => false))) { await win.locator('.t2s-folder-row', { hasText: 'Dashboards' }).first().click(); await win.waitForTimeout(800) }
    if (await board.isVisible().catch(() => false)) {
      await board.click()
      const face = win.locator(`.wgt-dash-body [data-widget-id="${ids['ledger']}"]`).first()
      check('A the dashboard shows the same total', await until(async () => (await face.innerText()).replace(/,/g, '').includes(total().replace(/,/g, '')), 20_000), await face.innerText().catch(() => 'no card'))
      await shot('a-dashboard')
      put({ ...db(), rows: db().rows.map((r) => (r.id === 'r1' ? { ...r, cells: { ...r.cells, amount: 51 } } : r)) })
      check('A an edit in the table shows in both', await totalShown('ledger') && await until(async () => (await face.innerText()).replace(/,/g, '').includes(total().replace(/,/g, ''))))
    } else check('A a dashboard is in the list', false)
    await chat.locator('[data-table-card]').last().locator('[data-table-undo]').click()
    check('A undo takes the row out', await until(() => db().rows.length === 4))

    // P
    await see('ledger')
    await cardOf('ledger').locator('.wtable-chip').click()
    await win.waitForSelector('.ctx-menu'); await shot('p-menu')
    await win.locator('.ctx-menu [data-act="wtable.view"], .ctx-menu .ui-menu-branch, .ctx-menu :text("用哪个视图"), .ctx-menu :text("View")').first().click(); await win.waitForTimeout(400)
    await shot('p-views')
    await win.locator('.ctx-item', { hasText: '餐饮' }).last().click()
    check('P another view: the rows of that view', await reads('ledger', /· 餐饮[\s\S]*¥300/), await cardOf('ledger').innerText())
    // N: in the view 餐饮, so the new row is 餐饮 too
    await (await see('ledger')).locator('[data-act="wtable.add"]').click()
    check('N a new row with what the view asks for', await until(() => db().rows.length === 5 && db().rows.at(-1).cells.cat === '餐饮'), db().rows.at(-1))
    await win.waitForTimeout(1500); await shot('n-new-row')
    check('N its page is open', await until(() => win.locator('.amx-db-modal:visible, .amx-db-peek:visible, .amx-db-rowpage:visible, [data-db-row-page]:visible, .amx-db-record:visible').count()))
    put({ ...db(), rows: db().rows.slice(0, 4) })
    await win.keyboard.press('Escape'); await win.waitForTimeout(500)
    await (await see('ledger')).locator('.wtable-chip').click()
    await win.locator('.ctx-menu [data-act="wtable.change"]').click()
    await win.waitForSelector('.cv-directory[open]'); await shot('p-directory')
    await win.locator('.cv-directory article button', { hasText: '全部' }).first().click()
    check('P back to all rows through the directory', await reads('ledger', /· 全部/) && await totalShown('ledger'))

    // M
    await send('W-OLD', '做一张零花卡，记进账单')
    check('M asked about the four records', await reads('pocket', EN ? /4 records/ : /已有 4 条记录/), await cardOf('pocket').innerText().catch(() => ''))
    check('M nothing moved yet', db().rows.length === 4)
    await see('pocket'); await win.waitForTimeout(500); await shot('m-ask')
    await cardOf('pocket').locator('[data-act="wtable.go"]').click()
    check('M four rows are in the table', await until(() => db().rows.length === 8), db().rows.length)
    check('M the change card, counts match', await until(async () => /条数对上了|counts match/.test(await cardOf('pocket').locator('[data-widget-moved]').innerText())), await cardOf('pocket').innerText())
    await see('pocket'); await shot('m-moved')
    check('M the originals are kept, marked', (dataOf('pocket').match(/"moved"/g) || []).length === 4)
    await cardOf('pocket').locator('[data-widget-moved] [data-table-undo]').click()
    check('M undo takes them out again', await until(() => db().rows.length === 4) && await until(() => !/"moved"/.test(dataOf('pocket'))))
    await win.waitForTimeout(600); await shot('m-undone')

    // K
    const d = db(); d.columns.find((c) => c.id === 'amount').name = '花费'; d.name = '家庭账单'; put(d)
    fs.mkdirSync(path.join(vault, '钱')); const to = path.join(vault, '钱', '家庭账单.db'); fs.renameSync(file, to); file = to
    check('K renamed and moved: the card goes on under the new name', await reads('ledger', /家庭账单/, 30_000) && await totalShown('ledger'), await cardOf('ledger').innerText())
    const again = await send('W-ADD', '午饭 38，再记一笔')
    check('K recording goes on too', db().rows.length === 5 && db().rows.at(-1).cells.amount === 38, again)
    await see('ledger'); await shot('k-renamed')

    // C
    const cut = db(); cut.columns = cut.columns.filter((c) => c.id !== 'amount'); for (const r of cut.rows) delete r.cells.amount; put(cut)
    check('C the column is gone: said so, a dash, the count stays', await reads('ledger', EN ? /column is gone[\s\S]*—[\s\S]*5/ : /这一列不在了[\s\S]*—[\s\S]*5/, 20_000), await cardOf('ledger').innerText())
    await see('ledger'); await shot('c-column')
    const noCol = await send('W-ADD', '午饭 38，第三笔')
    check('C not recorded, and told why', /Not recorded/.test(noCol) && db().rows.length === 5 && !/午饭/.test(dataOf('ledger')), noCol)
    const back = db(); back.columns.push({ id: 'cost', name: '实付', type: 'number' }); back.rows.forEach((r, i) => { r.cells.cost = i + 1 }); put(back)
    await win.waitForTimeout(1500)
    await (await see('ledger')).locator('[data-act="wtable.pickColumn"]').first().click()
    await win.locator('.wtable-pop select').first().selectOption({ label: '实付' }); await shot('c-pick')
    await win.locator('.wtable-pop .btn.primary').click()
    check('C another column chosen: the total is back', await reads('ledger', /¥15/), await cardOf('ledger').innerText())

    // G: deleted from the file list, the way a user does it
    await win.evaluate((rel) => window.amadeus.trashEntry(rel), '钱/家庭账单.db')
    check('G the table is gone: said so', await reads('ledger', EN ? /was deleted/ : /不在了，之前的记录都在那张表里/, 30_000), await cardOf('ledger').innerText())
    await see('ledger'); await shot('g-gone')
    const gone = await send('W-ADD', '午饭 38，第四笔')
    check('G not recorded, and told why', /Not recorded[\s\S]*trash/.test(gone) && !/午饭/.test(dataOf('ledger')), gone)
    await (await see('ledger')).locator('[data-act="wtable.restore"]').click()
    check('G restored from the trash', await reads('ledger', /¥15/, 20_000) && fs.existsSync(file), await cardOf('ledger').innerText())

    // V
    await win.evaluate((root) => window.amadeus.switchVault(root), other)
    await win.reload({ waitUntil: 'domcontentloaded' }); await win.waitForSelector('.rb', { timeout: 45_000 })
    await enterSpace(win, 'tangu'); await win.waitForTimeout(1500)
    if (!(await win.locator(`[data-widget-id="${ids['ledger']}"][data-widget-live]`).count())) await win.locator('.t2s-srow').filter({ hasText: /W-|OK/ }).first().click().catch(() => {})
    check('V another vault: said where the table is', await reads('ledger', EN ? /in the 生活 vault/ : /在智库「生活」里，打开那个智库就能看到/, 30_000), await cardOf('ledger').innerText().catch(() => ''))
    await see('ledger'); await shot('v-elsewhere')
    const away = await send('W-ADD', '午饭 38，第五笔')
    check('V not recorded, and told why', /Not recorded[\s\S]*not in the library that is open/.test(away) && !/午饭/.test(dataOf('ledger')) && !fs.readdirSync(other).some((f) => f.endsWith('.db')), away)
    await (await see('ledger')).locator('[data-act="wtable.openVault"]').click()
    check('V the button opens that vault', await reads('ledger', /¥15/, 30_000), await cardOf('ledger').innerText())

    // unlink, O
    await (await see('ledger')).locator('.wtable-chip').click()
    await win.locator('.ctx-menu [data-act="wtable.unlink"]').click()
    check('P unlinked: the card is its own again, the table untouched', await until(async () => !(await cardOf('ledger').locator('.wtable-chip').count())) && db().rows.length === 5)
    check('O the unlinked widget did not change', dataOf('water') === plain)
    await shot('z-unlinked')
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
