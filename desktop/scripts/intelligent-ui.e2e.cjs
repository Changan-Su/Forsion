/** Native Intelligent UI in real isolated Electron. Stub transports deterministic events;
 * --evidence=<live archive raw directory> additionally replays actual GPT-6 Luna documents.
 * --demo leaves the isolated window open for review. Never touches installed app data. */
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { enterSpace } = require('./lib/uiux-electron.cjs')
const { reducedCheckboxMotion } = require('./lib/intelligent-ui-probes.cjs')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict'), crypto = require('node:crypto')
const ROOT = path.resolve(__dirname, '..'), OUT = path.join(ROOT, 'outputs/intelligent-ui')
const fixtures = require('./fixtures/intelligent-ui.json')
const DEMO = process.argv.includes('--demo')
const PREVIEW = process.argv.includes('--preview')
const RETRY_ONLY = process.argv.includes('--retry-only')
/** Card actions todo.add / compose (#1086 03b) run in their own launch (own home, vault and stub calendar) after the main flow.
 *  --todo-only runs just that launch. IUI_TODO_NEGCTL=append|probe|pin is the negative control: it patches one check out of
 *  the built executor in out/renderer for one run (restored afterwards) and lists which checks went red — append / probe: the
 *  "already in the calendar" check; pin: a pressed card ignores its pinned table and follows the star again (⑦–⑨). */
const TODO_ONLY = process.argv.includes('--todo-only')
const NEGCTL = process.env.IUI_TODO_NEGCTL || ''
// A leftover ELECTRON_RENDERER_URL would make Electron load whatever dev server it names instead of this checkout's build.
if (process.env.ELECTRON_RENDERER_URL) { console.warn(`ignoring ELECTRON_RENDERER_URL=${process.env.ELECTRON_RENDERER_URL}: this check runs the built renderer`); delete process.env.ELECTRON_RENDERER_URL }
const evidence = process.argv.find(s => s.startsWith('--evidence='))?.slice(11)
const SESSION = { id: 's1', title: 'Forsion Intelligent UI', summary: '', model_id: 'm1', archived: false, agent_config: null, project_path: '/tmp/intelligent-ui-demo', project_name: 'Intelligent UI', created_at: '2026-10-09 09:00:00', updated_at: '2026-10-09 09:00:00' }
const argsOf = doc => JSON.stringify({ document: JSON.stringify(doc) })
const record = (id, callId, doc) => ({ id, role: 'model', content: '', timestamp: Date.now(), tool_calls: [{ id: callId, type: 'function', function: { name: 'intelligent_ui', arguments: argsOf(doc) }, ui_content_offset: 0 }], tool_results: [{ tool_call_id: callId, name: 'intelligent_ui', content: 'Intelligent UI rendered.', isError: false }] })
async function send(win, text) {
  const ta = win.locator('.t2c-ta').first()
  await ta.waitFor({ timeout: 15000 }); await ta.fill(text); await ta.press('Enter')
}
async function openSession(win) {
  await win.waitForSelector('.dv-groupview:visible', { timeout: 30000 })
  await enterSpace(win, 'tangu')
  const row = win.locator('.t2s-srow[data-sel-id="s1"]:visible').first()
  const closed = win.locator('.dv-edge-left[aria-pressed="false"]:visible')
  await closed.or(row).first().waitFor({ timeout: 15000 })
  if (await closed.isVisible() && !(await row.isVisible())) await closed.click()
  await row.waitFor({ state: 'visible', timeout: 15000 })
  await row.click({ timeout: 15000 })
}
async function reveal(win, target) {
  const box = await win.locator('.t2-asst-col').first().boundingBox()
  await win.mouse.move(box.x + 40, 180)
  await win.mouse.wheel(0, -800)
  // Wheel scrolling is asynchronous; let that gesture finish before positioning
  // the heading, otherwise the captured viewport can show the previous answer.
  await win.waitForTimeout(300)
  const heading = target.locator('.iui-title')
  await heading.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
  await win.waitForTimeout(250)
  assert.ok(await heading.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom < innerHeight }), 'screenshot shows the intended document heading')
}
/** Wait until a card's images have all loaded. The options go in the third slot: page.waitForFunction(fn, arg, options);
 * in the second they are the predicate's argument and the default 30s applies. On timeout, say which image is missing. */
async function imagesLoaded(win, id, count, timeout = 20000) {
  await win.waitForFunction(([id, count]) => {
    const imgs = [...document.querySelectorAll(`[data-document-id="${id}"] img`)]
    return imgs.length === count && imgs.every(i => i.complete && i.naturalWidth > 0)
  }, [id, count], { timeout }).catch(async error => {
    const state = await win.evaluate(id => [...document.querySelectorAll(`[data-document-id="${id}"] img`)].map(i => ({ src: (i.getAttribute('src') || '').split('/').pop(), complete: i.complete, naturalWidth: i.naturalWidth, top: Math.round(i.getBoundingClientRect().top) })), id).catch(() => null)
    throw new Error(`${id}: ${count} images did not load in ${timeout}ms (viewport height ${await win.evaluate(() => innerHeight).catch(() => '?')}): ${JSON.stringify(state)}\n${error.message}`)
  })
}
async function checkFailedRetry(win, stub, check) {
  const originalMessages = stub.state.messages
  const failed = { version: 1, id: 'retry-failed', title: 'Retry drawing', inputs: [], resources: [], blocks: [{ id: 'text', kind: 'text', markdown: 'FAILED-CARD-CONTENT' }] }
  const retried = { ...failed, id: 'retry-new', blocks: [{ id: 'text', kind: 'text', markdown: 'RETRY-CARD-CONTENT' }] }
  const rejectedArgs = argsOf(failed), retryArgs = argsOf(retried)
  const oldCard = win.locator('[data-document-id="retry-failed"]'), newCard = win.locator('[data-document-id="retry-new"]')
  stub.script([
    { type: 'tool_stream', payload: { id: 'retry-bad', name: 'intelligent_ui', delta: rejectedArgs } },
    { type: 'tool_call', payload: { id: 'retry-bad', name: 'intelligent_ui', arguments: rejectedArgs }, delay: 1500 },
    { type: 'tool_result', payload: { id: 'retry-bad', result: 'Error: invalid document', isError: true } },
    { type: 'token', payload: { delta: 'Retrying the drawing.' } },
    { type: 'tool_stream', payload: { id: 'retry-ok', name: 'intelligent_ui', delta: retryArgs }, delay: 1500 },
    { type: 'tool_call', payload: { id: 'retry-ok', name: 'intelligent_ui', arguments: retryArgs }, delay: 1500 },
    { type: 'tool_result', payload: { id: 'retry-ok', result: 'Intelligent UI rendered.' } },
  ])
  await send(win, 'Check Intelligent UI drawing failure and retry')
  await oldCard.waitFor()
  check('initial draft renders while streaming', await oldCard.textContent().then(s => s.includes('FAILED-CARD-CONTENT')))
  await oldCard.waitFor({ state: 'detached' })
  check('failed draft is removed as soon as the tool rejects it', await oldCard.count() === 0)
  await newCard.waitFor()
  check('retry streams across a text segment without a duplicate', await oldCard.count() === 0 && await newCard.count() === 1 && await newCard.getAttribute('data-complete') === 'false')
  await win.waitForSelector('[data-document-id="retry-new"][data-complete="true"]')
  check('completed retry is the only remaining card', await oldCard.count() === 0 && await newCard.count() === 1)
  await win.screenshot({ path: path.join(OUT, 'retry-completed.png') })
  const history = record('retry-history', 'retry-ok', retried)
  const rejected = record('retry-history', 'retry-bad', failed)
  rejected.tool_results[0] = { ...rejected.tool_results[0], content: 'Error: invalid document', isError: true }
  history.content = 'Retrying the drawing.'
  history.tool_calls = [{ ...rejected.tool_calls[0], ui_content_offset: 0 }, { ...history.tool_calls[0], ui_content_offset: history.content.length }]
  history.tool_results = [...rejected.tool_results, ...history.tool_results]
  for (const segmented of [true, false]) {
    const replay = JSON.parse(JSON.stringify(history))
    if (!segmented) replay.tool_calls.forEach(c => { delete c.ui_content_offset })
    stub.state.messages = [replay]
    await win.reload(); await openSession(win)
    await newCard.waitFor()
    check(`${segmented ? 'segmented' : 'legacy'} history has only the successful retry`, await oldCard.count() === 0 && await newCard.count() === 1 && !(await win.locator('.t2-asst-col').innerText()).includes('FAILED-CARD-CONTENT'))
  }
  stub.state.messages = [rejected]
  await win.reload(); await openSession(win)
  await win.locator('.t2-asst-col').waitFor()
  check('failed call without a retry keeps its error record only', await win.locator('.tool-group').count() > 0 && await oldCard.count() === 0 && !(await win.locator('.t2-asst-col').innerText()).includes('FAILED-CARD-CONTENT'))
  stub.state.messages = originalMessages
}
// ── Card actions todo.add / compose (#1086 03b) ──────────────────────────────────────────────────────────────────────────
const TODO_PROMPT = '帮我把这几件事排进周六的日程'
const TODO_DAY = '2026-12-12'
const TODO_DOC = { version: 1, id: 'todo-card', title: '周末要办的事', inputs: [], resources: [], blocks: [
  { id: 'list', kind: 'checklist', title: '清单', items: [{ id: 'veg', label: '买菜' }, { id: 'car', label: '洗车' }, { id: 'parcel', label: '取快递' }] },
  { id: 'acts', kind: 'actions', items: [
    { id: 'todo', label: '加进待办', kind: 'command', command: 'todo.add', checklist: 'list', date: TODO_DAY },
    { id: 'draft', label: '写进输入框', kind: 'compose', prompt: TODO_PROMPT }] }] }
// Two more cards for the failure paths: the write is refused (6a), the write lands but its answer is lost (6b).
const twoItemCard = (id, title, items) => ({ version: 1, id, title, inputs: [], resources: [], blocks: [
  { id: 'list', kind: 'checklist', title: '清单', items },
  { id: 'acts', kind: 'actions', items: [{ id: 'todo', label: '存成待办', kind: 'command', command: 'todo.add', checklist: 'list' }] }] })
const RETRY_DOC = twoItemCard('todo-retry', '下周要办的事', [{ id: 'bank', label: '去银行' }, { id: 'gift', label: '买礼物' }])
const LOST_DOC = twoItemCard('todo-lost', '月底要办的事', [{ id: 'rent', label: '交房租' }, { id: 'plant', label: '给花浇水' }])
/** ⑦–⑨ (desktop pin): a card's to-dos stay with the first calendar they went to, here a vault table found by its tableId. */
const PIN_DOC = twoItemCard('todo-pin', '项目要办的事', [{ id: 'spec', label: '写需求' }, { id: 'review', label: '约评审' }, { id: 'ship', label: '发版本' }])
const PIN_GONE = '这张卡之前存进的日历已经不在了，不会改存到别的日历。' // iui.todo.gone (zh)
const vaultTable = (name, seed) => ({ version: 2, name, columns: [
  { id: 'name', name: '名称', type: 'text' }, { id: 'date', name: '日期', type: 'calendarDate' }, { id: 'done', name: '完成', type: 'checkbox' }],
rows: [{ id: 'seed', cells: { name: seed, date: localDay(), done: false } }] })
/** Row ids are 'iui-' + 20 hex chars of a SHA-256 over the card's identity (session, call, document and its content) and the
 *  item key; the exact derivation is unit-tested (intelligentUiCommands.test.ts). Here: the shape, and that they stay put. */
const TODO_ID = /^iui-[0-9a-f]{20}$/
const localDay = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` }
/** human/CALENDAR.db as the engine serves it (tangu-agent routes/human.ts): GET { status, data, version }, PUT compare-and-swap
 *  on version (409 on mismatch). Without this route the stub's catch-all answers 200 to everything and every write "succeeds".
 *  mode: 'ok' | 'refuse' (500, nothing stored) | 'lose-answer' (stored, then 500: the answer is lost on the way back). */
function calendarStub() {
  const seed = { id: 'seed', cells: { name: '看牙医', date: localDay(), done: false } }
  const cal = { mode: 'ok', seq: 1, version: 'v1', gets: 0, puts: [], file: { version: 2, name: '我的日历', columns: [
    { id: 'name', name: '名称', type: 'text' }, { id: 'date', name: '日期', type: 'calendarDate' }, { id: 'done', name: '完成', type: 'checkbox' }], rows: [seed] } }
  cal.rows = () => cal.file.rows
  cal.todoRows = () => cal.file.rows.filter(r => String(r.id).startsWith('iui-'))
  cal.unique = () => new Set(cal.file.rows.map(r => r.id)).size === cal.file.rows.length
  cal.seedKept = () => cal.file.rows.some(r => r.id === 'seed' && r.cells.name === '看牙医')
  cal.handle = async ({ path: p, method, body }) => {
    if (p !== '/agent/human/CALENDAR.db') return undefined
    if (method === 'GET') { cal.gets++; return { status: 'ok', data: cal.file, version: cal.version } }
    if (method !== 'PUT') return undefined
    const b = await body()
    const put = { at: Date.now(), rows: (b.data?.rows || []).map(r => r.id) }
    cal.puts.push(put)
    if (cal.mode === 'refuse') return { __code: put.status = 500, body: { error: 'HUMAN_FAILED', detail: 'stub: write refused' } }
    if ((b.version ?? null) !== cal.version) return { __code: put.status = 409, body: { error: 'HUMAN_CONFLICT' } }
    cal.file = JSON.parse(JSON.stringify(b.data)); cal.version = `v${++cal.seq}`
    if (cal.mode === 'lose-answer') { cal.mode = 'ok'; return { __code: put.status = 500, body: { error: 'HUMAN_FAILED', detail: 'stub: stored, answer lost' } } }
    put.status = 200
    return { ok: true, version: cal.version }
  }
  return cal
}
/** Negative control: take one "already there" check out of the built executor (out/renderer is unminified) for one run. */
const NEG_PATCHES = {
  append: [['if (have.has(r.id)) continue;', 'if (false) continue;']], // addTodos: the dedupe inside the replayed append
  probe: [['const found = [...ids].filter((id) => have.has(id)).length;', 'const found = 0;']], // probeTodos: what a card finds on load
  pin: [['if (pin) return addToPin(pin, key, items, input, deadline, valid);', 'if (false) return addToPin(pin, key, items, input, deadline, valid);']], // addLocked: a press ignores the pin and resolves the star
}
function patchExecutor(mode) {
  const swaps = NEG_PATCHES[mode]
  assert.ok(swaps, `IUI_TODO_NEGCTL must be one of ${Object.keys(NEG_PATCHES).join(', ')}`)
  const dir = path.join(ROOT, 'out/renderer/assets')
  const file = fs.readdirSync(dir).filter(f => f.endsWith('.js')).map(f => path.join(dir, f)).find(f => fs.readFileSync(f, 'utf8').includes('async function todoRowId('))
  assert.ok(file, 'the built renderer holds the todo executor')
  const original = fs.readFileSync(file)
  let code = original.toString('utf8')
  for (const [from, to] of swaps) { assert.equal(code.split(from).length, 2, `exactly one "${from}" in ${file}`); code = code.replace(from, to) }
  const hash = b => crypto.createHash('sha256').update(b).digest('hex')
  fs.writeFileSync(file, code)
  console.log(`NEGCTL ${mode}: patched ${path.relative(ROOT, file)} (${hash(original).slice(0, 12)} → ${hash(code).slice(0, 12)})`)
  return () => { fs.writeFileSync(file, original); assert.equal(hash(fs.readFileSync(file)), hash(original)); console.log(`NEGCTL ${mode}: restored ${path.relative(ROOT, file)} (${hash(original).slice(0, 12)})`) }
}
async function poll(cond, ms) { const end = Date.now() + ms; while (Date.now() < end) { if (await cond()) return true; await new Promise(r => setTimeout(r, 50)) } return !!(await cond()) }
async function todoMain() {
  const restore = NEGCTL ? patchExecutor(NEGCTL) : null
  try { await todoRun() } finally { restore?.() }
}
async function todoRun() {
  fs.mkdirSync(OUT, { recursive: true })
  const checks = [], reds = [], notes = []
  const check = (name, ok, detail) => {
    if (ok) { checks.push(name); console.log(`PASS ${name}`); return true }
    reds.push(name); console.log(`FAIL ${name}${detail === undefined ? '' : `  | ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
    if (!NEGCTL) assert.fail(name)
    return false
  }
  // Under the negative control a red step must not stop the rest: each step records its own abort and the run goes on.
  const step = async (name, fn) => { try { await fn() } catch (e) { if (!NEGCTL) throw e; check(`${name} (aborted: ${String(e.message || e).split('\n')[0]})`, false) } }
  const cal = calendarStub()
  const stub = await startStubEngine({ sessions: [SESSION], messages: [], models: [{ id: 'm1', name: 'Intelligent UI test', provider: 'stub', contextWindow: 128000 }], handle: cal.handle })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-iui-todo-'))
  const vault = path.join(home, 'vault')
  fs.mkdirSync(vault); fs.writeFileSync(path.join(vault, 'Welcome.md'), '# Test vault\n')
  for (const dir of [path.join(home, 'userdata'), path.join(home, 'userdata-dev')]) {
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'test' }))
  }
  // todo.add needs an open vault (calendar settings are per vault); an empty one leaves human/CALENDAR.db as the only target.
  fs.writeFileSync(path.join(home, 'userdata-dev', 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
  let win
  // Negative-control runs draw a broken build: their pictures get their own names so they never replace the real ones.
  const pic = name => path.join(OUT, NEGCTL ? `negctl-${NEGCTL}-${name}` : name)
  const shot = async (target, name) => { await win.evaluate(() => document.activeElement?.blur?.()); await win.mouse.move(5, 5); await reveal(win, target); await win.screenshot({ path: pic(name) }) }
  try {
    win = await app.firstWindow()
    await win.setViewportSize({ width: 1280, height: 860 })
    await win.waitForSelector('#root')
    await win.evaluate(version => { localStorage.setItem('forsion_tangu_onboarding_version', version); localStorage.setItem('tangu_locale', 'zh'); localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_default_space', 'tangu'); localStorage.setItem('forsion_tangu_onboarding_done', '1') }, require('../package.json').version)
    await win.reload()
    for (const label of ['跳过引导', 'Skip']) { const b = win.getByText(label, { exact: true }); if (await b.count()) await b.first().click().catch(() => {}) }
    await openSession(win)
    // The card arrives live, as a user first meets it; history later replays the same call id.
    const callId = 'ui-todo', args = argsOf(TODO_DOC)
    stub.script([
      { type: 'tool_stream', payload: { id: callId, name: 'intelligent_ui', delta: args }, delay: 100 },
      { type: 'tool_call', payload: { id: callId, name: 'intelligent_ui', arguments: args } },
      { type: 'tool_result', payload: { id: callId, result: 'Intelligent UI rendered.' } },
    ])
    await send(win, '把周末要办的事列一下')
    const runId = await poll(() => stub.seen.runs.length === 1, 10000) && stub.seen.runs[0].runId
    const card = win.locator('.intelligent-ui[data-document-id="todo-card"]')
    await win.waitForSelector('.intelligent-ui[data-document-id="todo-card"][data-complete="true"]', { timeout: 20000 })
    check('the e2e runs the Tangu UI compiled into this build (not a ui/main.js bundle)', await win.evaluate(() => document.documentElement.dataset.coreTangu === undefined))
    const add = card.getByRole('button', { name: '加进待办', exact: true })
    const compose = card.getByRole('button', { name: '写进输入框', exact: true })
    const line = card.locator('.iui-action-result')
    const lineText = async (l = line) => (await l.count()) ? (await l.locator('span').first().innerText()).trim() : ''
    const box = label => card.locator('.iui-check-rows label').filter({ hasText: label }).getByRole('checkbox')
    const settled = async (scope = card) => { await win.waitForTimeout(100); await poll(async () => !(await scope.locator('[aria-busy]').count()), 15000); await win.waitForTimeout(1200) } // > the 500 ms write debounce
    const idOf = label => cal.todoRows().find(r => r.cells.name === label)?.id
    let firstIds
    await poll(() => add.isEnabled(), 20000)
    check('the todo button is enabled in a chat card with a vault open', await add.isEnabled(), await add.getAttribute('title'))
    await poll(() => cal.gets > 0, 10000); await win.waitForTimeout(800) // the card's look-up on mount
    check('the calendar is read through the engine route (the stub saw GET /agent/human/CALENDAR.db)', cal.gets > 0)
    check('an unpressed card shows no result line and writes nothing', await line.count() === 0 && cal.puts.length === 0, { lines: await line.count(), puts: cal.puts.length })
    check('the button says how many it would add', await add.getAttribute('title') === '把 3 条加进你的待办', await add.getAttribute('title'))
    await shot(card, 'todo-idle.png')

    await step('① first press', async () => {
      await box('买菜').check()
      check('① ticking one row leaves two to add', await add.getAttribute('title') === '把 2 条加进你的待办', await add.getAttribute('title'))
      await add.click()
      await line.filter({ hasText: '已加进' }).waitFor({ timeout: 15000 }).catch(() => {})
      check('① the result line names two to-dos in the default calendar', await lineText() === '已加进「我的日历」：2 条待办', await lineText())
      const rows = cal.todoRows()
      check('① the calendar holds exactly the two unticked rows, with iui- ids', cal.rows().length === 3 && rows.length === 2 && cal.seedKept() && rows.every(r => TODO_ID.test(r.id)) && cal.unique(), cal.rows())
      firstIds = { car: idOf('洗车'), parcel: idOf('取快递') }
      check('① each row has the item label, the card date and is not done', rows.map(r => r.cells.name).sort().join() === ['取快递', '洗车'].sort().join() && rows.every(r => r.cells.date === TODO_DAY && !r.cells.done), rows)
      const tops = await card.evaluate(el => { const top = s => Math.round(el.querySelector(s)?.getBoundingClientRect().top ?? -1); const btns = [...el.querySelectorAll('.iui-actions > button')]; return { buttons: btns.map(b => Math.round(b.getBoundingClientRect().top)), result: top('.iui-action-result') } })
      const under = tops.buttons.every(t => t < tops.result)
      notes.push(`result line under every button: ${under} ${JSON.stringify(tops)}`)
      console.log(`${under ? 'OK  ' : 'NOTE'} the result line sits under all the buttons  | ${JSON.stringify(tops)}`)
      await shot(card, 'todo-success.png')
    })
    await step('② pressing again', async () => {
      await add.click()
      await line.filter({ hasText: '这张卡的' }).waitFor({ timeout: 15000 }).catch(() => {})
      await settled()
      check('② pressing again adds nothing and says they are already there', await lineText() === '这张卡的 2 条待办在「我的日历」里' && cal.todoRows().length === 2 && cal.unique(), { line: await lineText(), rows: cal.rows().map(r => r.id) })
      await add.dblclick()
      await settled()
      check('② a double click adds nothing either', cal.todoRows().length === 2 && cal.rows().length === 3 && cal.unique() && await lineText() === '这张卡的 2 条待办在「我的日历」里', { line: await lineText(), rows: cal.rows().map(r => r.id) })
    })
    // History as the engine stores it: the live answer (same message id keeps the card's ticks) plus the two failure-path cards.
    stub.state.messages = [record(`a-${runId}`, callId, TODO_DOC), record('todo-retry-msg', 'ui-todo-retry', RETRY_DOC), record('todo-lost-msg', 'ui-todo-lost', LOST_DOC)]
    await step('③ reload', async () => {
      const puts = cal.puts.length, before = JSON.stringify(cal.rows())
      await win.reload(); await openSession(win)
      await card.waitFor({ timeout: 15000 })
      await line.filter({ hasText: '这张卡的' }).waitFor({ timeout: 15000 }).catch(() => {})
      await win.waitForTimeout(1500)
      check('③ after a reload the card finds its rows and says so', await lineText() === '这张卡的 2 条待办在「我的日历」里', await lineText())
      check('③ loading the card wrote nothing to the calendar', cal.puts.length === puts && JSON.stringify(cal.rows()) === before, { puts: [puts, cal.puts.length] })
      await shot(card, 'todo-there.png')
    })
    await step('④ untick and add', async () => {
      check('④ the tick survives the reload', await box('买菜').isChecked() && !(await box('洗车').isChecked()))
      await box('买菜').uncheck()
      check('④ all three are unticked now', await add.getAttribute('title') === '把 3 条加进你的待办', await add.getAttribute('title'))
      // Two clicks in one task: React has not disabled the button yet, so only the card's own in-flight guard stops the second.
      await add.evaluate(el => { el.click(); el.click() })
      await line.filter({ hasText: '原本就在' }).waitFor({ timeout: 15000 }).catch(() => {})
      await settled()
      check('④ only the newly unticked row is added', await lineText() === '已加进「我的日历」1 条，另有 2 条原本就在', await lineText())
      check('④ the calendar gains exactly that row; the earlier two keep their ids', cal.todoRows().length === 3 && cal.rows().length === 4 && cal.unique() && cal.seedKept()
        && TODO_ID.test(idOf('买菜') || '') && idOf('洗车') === firstIds?.car && idOf('取快递') === firstIds?.parcel, cal.rows())
    })
    await step('⑤ compose', async () => {
      const ta = win.locator('.t2c-ta').first()
      await ta.fill('先记下：')
      const runs = stub.seen.runs.length, puts = cal.puts.length
      await compose.click()
      await poll(async () => (await ta.inputValue()).includes(TODO_PROMPT), 5000)
      check('⑤ compose appends the prompt after what was already typed', await ta.inputValue() === `先记下：\n\n${TODO_PROMPT}`, await ta.inputValue())
      check('⑤ the message box has focus', await ta.evaluate(el => document.activeElement === el))
      await win.waitForTimeout(1000)
      check('⑤ compose sends nothing and writes nothing', stub.seen.runs.length === runs && cal.puts.length === puts, { runs: [runs, stub.seen.runs.length] })
      await reveal(win, card); await win.screenshot({ path: pic('todo-compose.png') })
    })
    const retry = win.locator('.intelligent-ui[data-document-id="todo-retry"]'), retryAdd = retry.getByRole('button', { name: '存成待办', exact: true }), retryLine = retry.locator('.iui-action-result')
    await step('⑥a refused write', async () => {
      const rows = cal.rows().length
      await reveal(win, retry)
      cal.mode = 'refuse'
      await retryAdd.click()
      await retryLine.filter({ hasText: '还没确认' }).waitFor({ timeout: 20000 }).catch(() => {})
      check('⑥a a refused write says it is not confirmed and offers a re-check', await lineText(retryLine) === '还没确认有没有存上。' && await retry.getByRole('button', { name: '再查一次', exact: true }).isVisible(), await lineText(retryLine))
      check('⑥a nothing reached the calendar', cal.rows().length === rows && cal.puts.some(p => p.status === 500))
      await win.evaluate(() => document.activeElement?.blur?.()); await win.mouse.move(5, 5); await win.screenshot({ path: pic('todo-unknown.png') })
      await retry.getByRole('button', { name: '再查一次', exact: true }).click({ timeout: 5000 })
      await win.waitForTimeout(200)
      await poll(async () => !(await retry.locator('[aria-busy]').count()) && (await lineText(retryLine)) !== '正在核对…', 10000)
      check('⑥a re-checking while the calendar still refuses stays "not confirmed"', await lineText(retryLine) === '还没确认有没有存上。', await lineText(retryLine))
      cal.mode = 'ok'
      check('⑥a the held write lands by itself once the calendar accepts writes', await poll(() => cal.rows().length === rows + 2, 15000), cal.rows().map(r => r.id))
      await retry.getByRole('button', { name: '再查一次', exact: true }).click({ timeout: 5000 })
      await retryLine.filter({ hasText: '这张卡的' }).waitFor({ timeout: 15000 }).catch(() => {})
      check('⑥a the re-check then finds both rows', await lineText(retryLine) === '这张卡的 2 条待办在「我的日历」里', await lineText(retryLine))
      await retryAdd.click(); await settled(retry)
      const mine = ['去银行', '买礼物'].map(idOf)
      check('⑥a pressing again afterwards adds no duplicate; the rows carry today', cal.rows().length === rows + 2 && cal.unique() && mine.every(id => TODO_ID.test(id || '') && cal.rows().find(r => r.id === id)?.cells.date === localDay()), cal.rows())
    })
    await step('⑥b answer lost', async () => {
      const lost = win.locator('.intelligent-ui[data-document-id="todo-lost"]'), lostLine = lost.locator('.iui-action-result')
      const rows = cal.rows().length, puts = cal.puts.length
      await reveal(win, lost)
      cal.mode = 'lose-answer'
      await lost.getByRole('button', { name: '存成待办', exact: true }).click()
      await poll(async () => /^(已加进|这张卡的|还没确认)/.test(await lineText(lostLine)), 20000)
      await settled(lost)
      const after = cal.puts.slice(puts).map(p => p.status)
      check('⑥b a write whose answer was lost is retried, hits a conflict, and replays without a duplicate', cal.rows().length === rows + 2 && cal.unique() && after.includes(409), { statuses: after, rows: cal.rows().map(r => r.id) })
      // The run that reached the disk found both rows already there (its own lost write), so either wording is true.
      const said = await lineText(lostLine)
      check('⑥b the card then reports the two rows as saved', ['已加进「我的日历」：2 条待办', '这张卡的 2 条待办在「我的日历」里'].includes(said), said)
      notes.push(`⑥b line: ${said}`)
    })
    // ⑦–⑨ Desktop pin: the first press tags the starred vault table (tableId in the file) and pins the card to it. A new star,
    // a rename, a trash and a new table under the old name never move the card's to-dos anywhere else.
    // The tables arrive now (the vault was empty for ①–⑥b), as does the card; the reload brings it in from history.
    const pinCard = win.locator('.intelligent-ui[data-document-id="todo-pin"]'), pinAdd = pinCard.getByRole('button', { name: '存成待办', exact: true }), pinLine = pinCard.locator('.iui-action-result')
    const pinBox = label => pinCard.locator('.iui-check-rows label').filter({ hasText: label }).getByRole('checkbox')
    const disk = rel => { try { return fs.readFileSync(path.join(vault, rel), 'utf8') } catch (e) { if (e.code === 'ENOENT') return null; throw e } }
    const table = rel => { const t = disk(rel); return t === null ? null : JSON.parse(t) }
    const iuiRows = rel => (table(rel)?.rows || []).filter(r => String(r.id).startsWith('iui-'))
    /** Star a calendar the way a user does: Calendar space → the calendar list → ⋯ → 设为默认日历. Then back to the chat. */
    const starCalendar = async name => {
      assert.ok(await enterSpace(win, 'calendar'), 'the Calendar space opens')
      const row = win.locator('.amx-calcfg-row', { hasText: name })
      await win.getByText('其他表', { exact: true }).or(row).first().waitFor({ timeout: 30000 })
      if (!(await row.isVisible())) await win.getByText('其他表', { exact: true }).click() // the fold stays open once opened
      await row.waitFor({ timeout: 15000 })
      await row.hover(); await row.locator('.amx-calcfg-more').click()
      await win.getByRole('button', { name: '设为默认日历', exact: true }).click()
      await row.locator('.amx-calcfg-default').waitFor({ timeout: 5000 }).catch(() => {})
      const starred = await win.locator('.amx-calcfg-row:has(.amx-calcfg-default)').allInnerTexts()
      const stored = await win.evaluate(v => { try { return JSON.parse(localStorage.getItem('amadeus.calendar.cfg'))?.[v]?.defaultDbPath ?? null } catch { return 'unreadable' } }, vault)
      await openSession(win)
      await pinCard.waitFor({ timeout: 15000 })
      return { starred: starred.map(s => s.split('\n')[0]), stored }
    }
    let pinTable, firstPinIds, homeBytes, puts0
    await step('⑦ first press on a vault table', async () => {
      fs.writeFileSync(path.join(vault, 'Work.db'), JSON.stringify(vaultTable('工作', '周会')))
      fs.writeFileSync(path.join(vault, 'Home.db'), JSON.stringify(vaultTable('家里', '交水费')))
      stub.state.messages = [...stub.state.messages, record('todo-pin-msg', 'ui-todo-pin', PIN_DOC)]
      await win.reload(); await openSession(win)
      await pinCard.waitFor({ timeout: 15000 })
      // No reload between starring and pressing: the calendar settings are read into this window when a calendar view opens.
      const star = await starCalendar('工作')
      check('⑦ 工作 is starred in the Calendar list (default calendar = Work.db)', star.starred.join() === '工作' && star.stored === 'Work.db', star)
      homeBytes = disk('Home.db'); puts0 = cal.puts.length
      await reveal(win, pinCard)
      await poll(() => pinAdd.isEnabled(), 15000)
      await pinBox('发版本').check()
      check('⑦ ticking one item leaves two to add', await pinAdd.getAttribute('title') === '把 2 条加进你的待办', await pinAdd.getAttribute('title'))
      await pinAdd.click()
      await pinLine.filter({ hasText: '已加进' }).waitFor({ timeout: 20000 }).catch(() => {})
      await settled(pinCard)
      check('⑦ the result line names the starred table', await lineText(pinLine) === '已加进「工作」：2 条待办', await lineText(pinLine))
      const work = table('Work.db'), rows = iuiRows('Work.db')
      pinTable = work?.tableId
      check('⑦ Work.db on disk holds the two unticked rows (iui- ids, today, not done) next to its own row', rows.length === 2 && work.rows.length === 3 && work.rows.some(r => r.id === 'seed')
        && rows.map(r => r.cells.name).sort().join() === ['写需求', '约评审'].sort().join() && rows.every(r => TODO_ID.test(r.id) && r.cells.date === localDay() && !r.cells.done), work?.rows)
      check('⑦ Work.db now carries a tableId', typeof pinTable === 'string' && pinTable.length > 0, work && Object.keys(work))
      firstPinIds = Object.fromEntries(rows.map(r => [r.cells.name, r.id]))
      const pins = await win.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('forsion_iui_todo_pin:')).map(k => localStorage.getItem(k)))
      const mine = pins.map(p => { try { return JSON.parse(p) } catch { return null } }).filter(p => p && p.table !== 'human')
      check('⑦ the card is pinned to that tableId at Work.db', mine.length === 1 && mine[0].table === pinTable && mine[0].path === 'Work.db', pins)
      check('⑦ nothing went to My calendar or 家里', cal.puts.length === puts0 && disk('Home.db') === homeBytes, { puts: [puts0, cal.puts.length] })
    })
    await step('⑧ new star + rename', async () => {
      const star = await starCalendar('家里')
      check('⑧ the star moved to 家里 (default calendar = Home.db)', star.starred.join() === '家里' && star.stored === 'Home.db', star)
      // The main process's rename called straight from this window's bridge, as another window would: this window is never told
      // (no dropByPath, no calendar migratePath), so it still holds Work.db as ok and must find the table again by its id.
      const renamed = await win.evaluate(() => window.amadeus.renameDbFile('Work.db', '项目'))
      check('⑧ Work.db is renamed to 项目.db on disk', renamed?.newPath === '项目.db' && disk('Work.db') === null && table('项目.db')?.tableId === pinTable, renamed)
      await reveal(win, pinCard)
      await poll(() => pinAdd.isEnabled(), 15000)
      await pinBox('发版本').uncheck()
      check('⑧ all three are unticked now', await pinAdd.getAttribute('title') === '把 3 条加进你的待办', await pinAdd.getAttribute('title'))
      await pinAdd.click()
      await pinLine.filter({ hasText: '原本就在' }).waitFor({ timeout: 20000 }).catch(() => {})
      await settled(pinCard)
      check('⑧ the result line names the renamed table, not the new star', await lineText(pinLine) === '已加进「项目」1 条，另有 2 条原本就在', await lineText(pinLine))
      const moved = table('项目.db'), rows = iuiRows('项目.db')
      check('⑧ the new row lands in the renamed file; the earlier two keep their ids; same tableId', moved?.tableId === pinTable && rows.length === 3 && moved.rows.length === 4
        && new Set(moved.rows.map(r => r.id)).size === 4 && TODO_ID.test(rows.find(r => r.cells.name === '发版本')?.id || '')
        && rows.find(r => r.cells.name === '写需求')?.id === firstPinIds?.['写需求'] && rows.find(r => r.cells.name === '约评审')?.id === firstPinIds?.['约评审'], moved?.rows)
      check('⑧ nothing reached the star 家里 or My calendar, and Work.db was not recreated', disk('Home.db') === homeBytes && cal.puts.length === puts0 && disk('Work.db') === null,
        { home: disk('Home.db') === homeBytes, puts: [puts0, cal.puts.length], work: disk('Work.db') !== null })
    })
    await step('⑨ trashed, then a new table under the old name', async () => {
      // The pinned table goes to the trash (the main-process trash, called straight from the bridge); new tables, no tableId, take the name it
      // had (the pin's last known path, the hard case) and its first name.
      await win.evaluate(() => window.amadeus.trashEntry('项目.db'))
      const trashDir = path.join(vault, '.trash')
      const trashed = (fs.existsSync(trashDir) ? fs.readdirSync(trashDir) : []).map(f => path.join(trashDir, f)).filter(f => fs.statSync(f).isFile())
        .map(f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }).filter(t => t && Array.isArray(t.rows))
      check('⑨ 项目.db is in the trash, rows and tableId intact', disk('项目.db') === null && trashed.some(t => t?.tableId === pinTable && t.rows.length === 4), trashed.map(t => t?.tableId))
      fs.writeFileSync(path.join(vault, '项目.db'), JSON.stringify(vaultTable('项目', '新表的第一行')))
      fs.writeFileSync(path.join(vault, 'Work.db'), JSON.stringify(vaultTable('工作', '另一张新表')))
      const fresh = { p: disk('项目.db'), w: disk('Work.db') }
      const untouched = () => disk('项目.db') === fresh.p && disk('Work.db') === fresh.w && disk('Home.db') === homeBytes && cal.puts.length === puts0
      const detail = () => ({ project: disk('项目.db') === fresh.p, work: disk('Work.db') === fresh.w, home: disk('Home.db') === homeBytes, puts: [puts0, cal.puts.length] })
      await win.waitForTimeout(1000) // the vault watcher sees the new files
      await reveal(win, pinCard)
      await poll(() => pinAdd.isEnabled(), 10000)
      await pinAdd.click()
      await pinLine.filter({ hasText: '不在了' }).waitFor({ timeout: 20000 }).catch(() => {})
      await settled(pinCard)
      check('⑨ pressing says the calendar is gone and disables the button', await lineText(pinLine) === PIN_GONE && !(await pinAdd.isEnabled()), await lineText(pinLine))
      check('⑨ the press wrote nothing: not the same-name tables, not the star 家里, not My calendar', untouched(), detail())
      await win.reload(); await openSession(win)
      await pinCard.waitFor({ timeout: 15000 })
      await pinLine.filter({ hasText: '不在了' }).waitFor({ timeout: 20000 }).catch(() => {})
      await win.waitForTimeout(800)
      check('⑨ after a reload the card finds the calendar gone: status line and a disabled button', await lineText(pinLine) === PIN_GONE && !(await pinAdd.isEnabled()), { line: await lineText(pinLine), enabled: await pinAdd.isEnabled() })
      check('⑨ loading the card wrote nothing anywhere', untouched(), detail())
      await shot(pinCard, 'todo-gone.png')
    })
    check('the seeded calendar row survived every write', cal.seedKept())
    fs.writeFileSync(path.join(OUT, NEGCTL ? `todo-negctl-${NEGCTL}.json` : 'todo-results.json'), JSON.stringify({ checks, reds, notes, puts: cal.puts.map(p => p.status), gets: cal.gets }, null, 2))
    if (NEGCTL) {
      console.log(`NEGCTL ${NEGCTL}: ${reds.length} red\n${reds.map(r => `  RED ${r}`).join('\n')}`)
      if (!reds.length) throw new Error(`negative control ${NEGCTL} stayed green: the checks do not see this fault`)
      process.exitCode = 1
    } else console.log(`${checks.length} todo/compose checks passed. Screenshots: ${OUT}`)
  } catch (error) {
    if (win) await win.screenshot({ path: pic('todo-failure.png') }).catch(() => {})
    throw error
  } finally { await app.close().catch(() => {}); await stub.close(); for (const dir of [home, `${home}-workspace`]) fs.rmSync(dir, { recursive: true, force: true }) }
}
async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const checks = [], timings = []
  const check = (name, condition) => { assert.ok(condition, name); checks.push(name); console.log(`PASS ${name}`) }
  const stub = await startStubEngine({ sessions: [SESSION], messages: [], models: [{ id: 'm1', name: 'Intelligent UI test', provider: 'stub', contextWindow: 128000 }] })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-intelligent-ui-'))
  for (const dir of [path.join(home, 'userdata'), path.join(home, 'userdata-dev')]) {
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'test' }))
  }
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
  let win
  try {
    win = await app.firstWindow()
    await win.waitForSelector('#root')
    await win.evaluate(version => { localStorage.setItem('forsion_tangu_onboarding_version', version); localStorage.setItem('tangu_locale', 'zh'); localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_default_space', 'tangu'); localStorage.setItem('forsion_tangu_onboarding_done', '1') }, require('../package.json').version)
    await win.reload()
    for (const label of ['跳过引导', 'Skip']) { const b = win.getByText(label, { exact: true }); if (await b.count()) await b.first().click().catch(() => {}) }
    await openSession(win)
    if (process.argv.includes('--reading-only')) {
      const doc = { version: 2, id: 'reading', title: 'Lecture 1–2 · Counting and probability', inputs: [], resources: [], state: [], derived: [], blocks: [
        { id: 'formula', kind: 'text', markdown: '**One distribution, many microstates.** For distinguishable particles, $n_i$ counts particles in state $i$.\n\n$$\n\\Omega_d=\\frac{N!}{\\prod_i n_i!},\\qquad P_d=\\frac{\\Omega_d}{\\Omega}\n$$\n\n[[/tmp/course/Lecture02.pdf#page=5|Lecture 2 · page 5]] [Notes](notes.md:4)\n\n```bash\necho example\n```' },
        { id: 'long', kind: 'text', markdown: '$$\n\\langle n_0\\rangle=\\frac{3\\times4+2\\times12+1\\times12+2\\times6+0\\times1}{35}=\\frac{60}{35}\\approx1.714285714285714\n$$' },
        { id: 'details', kind: 'disclosure', title: 'Average occupation', markdown: '$$\n\\langle n_i\\rangle=\\sum_d P_d n_i^{(d)}\n$$' },
      ] };
      stub.state.messages = [record('reading', 'reading-call', doc)];
      await win.reload(); await openSession(win);
      const card = win.locator('[data-document-id="reading"]');
      await card.waitFor();
      check('historical card renders inline and display math', await card.locator('.katex').count() === 5 && await card.locator('.katex-error').count() === 0);
      check('PDF citation renders as a native file link', await card.locator('[data-wiki="/tmp/course/Lecture02.pdf"]').count() === 1);
      check('relative links use the real session directory', await card.locator('[data-wiki="/tmp/intelligent-ui-demo/notes.md"]').count() === 1);
      await card.locator('summary').click();
      await card.locator('details .katex').waitFor({ state: 'visible' });
      check('disclosure math expands', await card.locator('details .katex').isVisible());
      await card.locator('.md-math > button').first().click();
      await card.locator('.md-math > button .lucide-check').first().waitFor();
      const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
      check('formula copy returns original TeX', copied.includes('\\frac{N!}') && !copied.includes('$$'));
      check('code blocks cannot execute', await card.locator('.md-code-run').count() === 0);
      for (const [theme, width] of [['light', 720], ['dark', 360]]) {
        await win.evaluate(theme => localStorage.setItem('forsion_theme_pref', theme), theme);
        await win.reload(); await openSession(win);
        await card.locator('summary').click();
        await card.evaluate((el, width) => { el.style.maxWidth = `${width}px`; }, width);
        await reveal(win, card);
        check(`reading fits ${width}px`, await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        await win.screenshot({ path: path.join(OUT, `reading-${theme}.png`) });
      }
      fs.writeFileSync(path.join(OUT, 'reading-results.json'), JSON.stringify({ checks }, null, 2));
      return;
    }
    // #1088: real transcript hydration, keyboard input and local confirmation. No live provider.
    if (process.argv.includes('--inputs-only')) {
      // Leave space for the 768px sample between the two side panels.
      const mainWindow = await app.browserWindow(win)
      await mainWindow.evaluate(w => w.setContentSize(1560, 920))
      const options = [{ id: 'walk', label: '徒步' }, { id: 'art', label: '看展' }, { id: 'music', label: '听音乐' }]
      const url = 'https://example.org/guide'
      const inputs = record('preferences', 'input-call', {
        version: 2, id: 'preferences', title: '周末行程', resources: [],
        inputs: [{ id: 'likes', kind: 'choice', label: '活动偏好', multiple: true, min: 1, max: 2, options }],
        blocks: [{ id: 'controls', kind: 'controls', inputIds: ['likes'] },
          { id: 'form', kind: 'form', fields: [
            { id: 'place', kind: 'text', label: '目的地', maxLength: 60, required: true },
            { id: 'size', kind: 'number', label: '同行人数', min: 1, max: 8, step: 1, required: true },
            { id: 'day', kind: 'date', label: '出发日期', required: true },
            { id: 'first', kind: 'choice', label: '第一站', options },
          ] }],
      })
      const research = record('research', 'source-call', {
        version: 2, id: 'references', title: '活动参考', inputs: [],
        resources: [{ id: 's', kind: 'source', title: 'Supplied', url, sourceRef: 'search' },
          { id: 'other', kind: 'source', title: '另一条参考链接', url: 'https://example.org/other' }],
        blocks: [{ id: 'plot', kind: 'chart', chart: 'bar', basis: 'retrieved', sourceIds: ['s'], data: [{ label: '展览', value: 3 }] },
          { id: 'refs', kind: 'sources', resourceIds: ['s', 'other'] }],
      })
      research.tool_calls.unshift({ id: 'search', type: 'function', function: { name: 'web_search', arguments: '{}' }, ui_content_offset: 0 })
      research.tool_results.unshift({ tool_call_id: 'search', name: 'web_search', content: 'Results', metadata: {
        sources: [{ url, title: 'Weekend guide', retrievedAt: Date.UTC(2026, 9, 21) }],
      } })
      stub.state.messages = [inputs, research]
      await win.reload(); await openSession(win)
      const card = win.locator('[data-document-id="preferences"]'), refs = win.locator('[data-document-id="references"]')
      const boxes = card.locator('input[type=checkbox]'), fields = card.locator('form input')
      const submit = card.locator('button[type=submit]')
      await card.waitFor()
      const sent = stub.seen.runs.length
      // This launch has a fresh, isolated profile. Simulate an unreadable record for this card only.
      const storageKey = await boxes.first().evaluate(el => {
        if (!el.name.endsWith(':likes')) throw new Error('Missing multi-select state key')
        const key = 'forsion_iui_state:' + el.name.slice(0, -':likes'.length)
        if (localStorage.getItem(key) !== null) throw new Error('Expected a new test card')
        localStorage.setItem(key, '{incomplete')
        return key
      })
      await boxes.nth(0).press('Space')
      const unsaved = card.locator('.iui-choice [role=alert]')
      await unsaved.waitFor()
      check('failed save keeps the edit and labels it unsaved', await boxes.first().isChecked() &&
        (await unsaved.innerText()).includes('尚未保存') && await win.evaluate(k => localStorage.getItem(k) === '{incomplete', storageKey))
      await reveal(win, card); await win.screenshot({ path: path.join(OUT, 'inputs-unsaved.png') })
      await win.evaluate(k => { if (localStorage.getItem(k) === '{incomplete') localStorage.removeItem(k) }, storageKey)
      // Hold this card's real origin lock as a competing view while the keyboard retry queues.
      const release = await win.evaluateHandle(k => new Promise((resolve, reject) => {
        navigator.locks.request(k, () => new Promise(unlock => resolve(unlock))).catch(reject)
      }), storageKey)
      try {
        await unsaved.getByRole('button').press('Enter')
        await card.locator('.iui-choice[aria-busy=true]').waitFor()
        check('retry waits for the card lock', await win.evaluate(k => localStorage.getItem(k) === null, storageKey))
      } finally {
        await release.evaluate(unlock => unlock())
        await release.dispose()
      }
      await card.locator('.iui-choice[aria-busy=true]').waitFor({ state: 'detached' })
      check('retry saves the selection and clears the warning', !await unsaved.count() &&
        await win.evaluate(k => JSON.parse(localStorage.getItem(k))?.sem.values.likes.join() === 'walk', storageKey))
      await boxes.nth(1).press('Space')
      await card.locator('.iui-choice[aria-busy=true]').waitFor({ state: 'detached' })
      check('keyboard multi-select stops at max', await boxes.nth(2).isDisabled())
      await fields.nth(0).fill('Work'); await fields.nth(1).fill('0'); await fields.nth(2).fill('2026-02-29')
      await submit.press('Enter')
      check('focus and errors stay local, typed text stays put', await card.locator('form [role=alert]').count() === 2 &&
        await fields.nth(1).evaluate(el => el === document.activeElement) && await fields.nth(0).inputValue() === 'Work')
      await reveal(win, card); await win.screenshot({ path: path.join(OUT, 'inputs-errors.png') })
      await fields.nth(1).fill('3'); await fields.nth(2).fill('2028-02-29'); await card.locator('select').selectOption('art')
      await submit.press('Enter')
      check('confirmation starts no run', stub.seen.runs.length === sent && !await card.locator('form [role=alert]').count())
      check('metadata wins over supplied title on both surfaces', await refs.getByText('Weekend guide', { exact: true }).count() === 2 &&
        (await refs.locator('.iui-source').first().innerText()).includes('2026'))
      check('unmatched resource is a link only', (await refs.locator('.iui-source small').last().innerText()).includes('链接'))
      for (const theme of ['light', 'dark']) {
        const dark = theme === 'dark'
        await win.evaluate(({ theme, dark }) => { localStorage.setItem('forsion_theme_pref', theme); localStorage.setItem('tangu_locale', dark ? 'en' : 'zh') }, { theme, dark })
        await win.emulateMedia({ reducedMotion: dark ? 'reduce' : 'no-preference' })
        await win.reload(); await openSession(win)
        await card.waitFor()
        check(`confirmed inputs survive reload (${theme})`, await fields.nth(2).inputValue() === '2028-02-29' &&
          await card.locator('select').inputValue() === 'art' && await card.locator('input:checked').count() === 2)
        if (dark) check('reduced motion removes checkbox transitions that move or scale', await boxes.evaluateAll(reducedCheckboxMotion))
        for (const width of [320, 375, 768]) {
          for (const [name, c] of [['form', card], ['sources', refs]]) {
            const fits = await c.evaluate((el, { width, dark }) => {
              el.style.width = `${width}px`; el.style.maxWidth = 'none'
              if (dark) for (const k of ['body', 'meta', 'heading']) {
                const token = `--ui-font-${k}`
                el.style.removeProperty(token)
                el.style.setProperty(token, `calc(${getComputedStyle(el).getPropertyValue(token)} * 1.25)`)
              }
              return el.clientWidth === width && el.scrollWidth <= el.clientWidth + 1
            }, { width, dark })
            check(`${name} fits ${width}px (${theme})`, fits)
            await reveal(win, c)
            check(`${name} visible across ${width}px (${theme})`, await c.evaluate(el => {
              const box = el.getBoundingClientRect()
              if (box.left < -1 || box.right > innerWidth + 1) return false
              for (let p = el.parentElement; p; p = p.parentElement) {
                if (getComputedStyle(p).overflowX === 'visible') continue
                const left = p.getBoundingClientRect().left + p.clientLeft
                if (box.left < left - 1 || box.right > left + p.clientWidth + 1) return false
              }
              return true
            }))
            await win.screenshot({ path: path.join(OUT, `inputs-${name}-${theme}-${width}.png`) })
          }
        }
      }
      fs.writeFileSync(path.join(OUT, 'inputs-results.json'), JSON.stringify({ checks }, null, 2))
      return
    }
    // #1088 原生数据视图:预算(滑块 + 读数 + 条形图 + 同源表格)、存钱曲线(折线)、备考时间线。亮 / 暗 × 375 / 720 截图,
    // 拖滑块后图表、表格、读数同步重算(0 次模型调用),超支画成负条。
    if (process.argv.includes('--data-only')) {
      const budget = { version: 2, id: 'budget', title: '每月预算', inputs: [
        { id: 'income', kind: 'number', label: '月收入', initial: 12000, min: 0, max: 100000, step: 500, control: 'slider', unit: '元' },
        { id: 'rent', kind: 'number', label: '房租', initial: 4000, min: 0, max: 50000, step: 100, control: 'slider', unit: '元' }],
      derived: [{ id: 'rows', expr: "[{label:'房租', value:rent}, {label:'餐饮', value:2500}, {label:'交通', value:600}, {label:'结余', value:income - rent - 3100}]" }, { id: 'left', expr: 'income - rent - 3100' }],
      resources: [], blocks: [
        { id: 'in', kind: 'controls', inputIds: ['income', 'rent'] },
        { id: 'sum', kind: 'stats', items: [{ label: '每月结余', value: "format(left, 'number', 0) + ' 元'" }, { label: '储蓄率', value: "format(left / income, 'percent', 0)" }] },
        { id: 'split', kind: 'chart', title: '支出构成', chart: 'bar', data: 'rows', unit: '元', basis: 'computed' },
        { id: 'detail', kind: 'table', columns: ['项目', '金额（元）'], rows: "each(rows, 'r', [r.label, format(r.value, 'number', 0)])" }] }
      const curve = { version: 2, id: 'curve', title: '每月定存 10 年', inputs: [{ id: 'monthly', kind: 'number', label: '每月存', initial: 2000, min: 0, max: 20000, step: 100, control: 'slider', unit: '元' }],
        derived: [{ id: 'years', expr: "each(range(1, 10), 'y', {label: y + ' 年', value: round(monthly * 12 * y * (1 + 0.015 * y), 0)})" }], resources: [], blocks: [
          { id: 'in', kind: 'controls', inputIds: ['monthly'] },
          { id: 'line', kind: 'chart', title: '累计金额（年化约 3%，示意）', chart: 'line', data: 'years', unit: '元', basis: 'example' }] }
      const plan = { version: 1, id: 'plan', title: '4 周雅思备考', inputs: [], resources: [], blocks: [{ id: 'tl', kind: 'timeline', items: [
        { id: 'w1', at: '第 1 周', label: '摸底与听力', detail: '做一套完整真题，定目标分' }, { id: 'w2', at: '第 2 周', label: '阅读精读' },
        { id: 'w3', at: '第 3 周', label: '写作结构', detail: '大作文 4 篇、小作文 4 篇' }, { id: 'w4', at: '第 4 周', label: '口语与全真模考' }] }] }
      stub.state.messages = [record('budget', 'budget-call', budget), record('curve', 'curve-call', curve), record('plan', 'plan-call', plan)]
      await win.reload(); await openSession(win)
      const card = win.locator('[data-document-id="budget"]')
      await card.waitFor()
      const cells = async () => card.evaluate(el => ({
        bars: [...el.querySelectorAll('.iui-chart-row')].map(r => r.querySelector('.iui-chart-value').textContent),
        table: [...el.querySelectorAll('[data-block-id="detail"] tbody td:last-child')].map(td => td.textContent),
        left: el.querySelector('.iui-stats dd').textContent, negative: !!el.querySelector('.iui-chart-bar[data-negative]') }))
      const before = await cells()
      check('chart, table and stats read one dataset', before.bars[3] === '4,900 元' && before.table[3] === '4,900' && before.left === '4,900 元')
      const sent = stub.seen.runs.length
      const rent = card.locator('.iui-slider').nth(1).locator('.iui-slider-field input')
      await rent.fill('12000'); await rent.press('Enter')
      const after = await cells()
      check('typing an exact rent recomputes chart, table and stats locally', after.bars[0] === '12,000 元' && after.table[3] === '-3,100' && after.left === '-3,100 元')
      check('a shortfall is drawn as a negative bar', after.negative)
      check('no model request for local recompute', stub.seen.runs.length === sent)
      await rent.fill('999999'); await rent.press('Enter')
      check('an out-of-range entry keeps what was typed and says the range', await rent.inputValue() === '999999' && await card.locator('.iui-slider-error').isVisible() && (await cells()).left === '-3,100 元')
      await card.locator('.iui-chart-data summary').click()
      check('chart data table opens', await card.locator('.iui-chart-data tbody tr').count() === 4)
      check('line chart and timeline render', await win.locator('[data-document-id="curve"] .iui-chart-line polyline').count() === 1 && await win.locator('[data-document-id="plan"] .iui-timeline > li').count() === 4)
      for (const [theme, width] of [['light', 720], ['dark', 375]]) {
        await win.evaluate(theme => localStorage.setItem('forsion_theme_pref', theme), theme)
        await win.reload(); await openSession(win)
        for (const id of ['budget', 'curve', 'plan']) {
          const c = win.locator(`[data-document-id="${id}"]`)
          await c.evaluate((el, width) => { el.style.maxWidth = `${width}px` }, width)
          check(`${id} fits ${width}px`, await c.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
        }
        await reveal(win, card)
        await win.screenshot({ path: path.join(OUT, `data-budget-${theme}-${width}.png`) })
        await reveal(win, win.locator('[data-document-id="curve"]'))
        await win.screenshot({ path: path.join(OUT, `data-curve-plan-${theme}-${width}.png`) })
      }
      fs.writeFileSync(path.join(OUT, 'data-results.json'), JSON.stringify({ checks }, null, 2))
      return
    }
    if (PREVIEW) {
      const previews = [record('preview-dinner', 'preview-dinner', fixtures.dinner), record('preview-media', 'preview-media', fixtures.media), record('preview-pick', 'preview-pick', fixtures.pick), record('preview-research', 'preview-research', fixtures.research)]
      previews[0].content = 'Intelligent UI · 本地演示。人数、选项、清单与图片可直接操作。下方附真模型生成样本；此窗口使用隔离的测试后端。'
      if (evidence) for (const name of ['intelligentplan', 'intelligentmedia']) {
        const payload = JSON.parse(fs.readFileSync(path.join(evidence, `${name}-evidence.json`), 'utf8'))
        payload.documents.forEach((doc, i) => previews.push(record(`${name}-${i}`, `${name}-${i}`, doc)))
      }
      stub.state.messages = previews
      stub.script([{ type: 'token', payload: { delta: '此窗口是本地交互演示，追问消息已正确发送到测试后端。真实 GPT-6 Luna 生成结果见下面的样本与验证报告。' } }])
      await win.reload(); await openSession(win)
      await reveal(win, win.locator('[data-document-id="dinner"]'))
      await win.screenshot({ path: path.join(OUT, 'preview-dinner.png') })
      console.log(`PREVIEW_READY ${OUT}`)
      await new Promise(resolve => app.on('close', resolve))
      return
    }
    if (RETRY_ONLY) {
      await checkFailedRetry(win, stub, check)
      fs.writeFileSync(path.join(OUT, 'retry-results.json'), JSON.stringify({ checks }, null, 2))
      console.log(`${checks.length} retry checks passed. Screenshots: ${OUT}`)
      return
    }
    const args = argsOf(fixtures.dinner)
    const cut = args.indexOf('\\"id\\":\\"menu\\"') - 2
    assert.ok(cut > 0, 'stream boundary fixture')
    stub.script([
      { type: 'tool_stream', payload: { id: 'ui1', name: 'intelligent_ui', delta: args.slice(0, cut) }, delay: 100 },
      { type: 'tool_stream', payload: { id: 'ui1', name: 'intelligent_ui', delta: args.slice(cut) }, delay: 4000 },
      { type: 'tool_call', payload: { id: 'ui1', name: 'intelligent_ui', arguments: args } },
      { type: 'tool_result', payload: { id: 'ui1', result: 'Intelligent UI rendered.' } },
    ])
    await send(win, '安排一顿周末晚餐，用 Intelligent UI 展示')
    const dinner = win.locator('.intelligent-ui[data-document-id="dinner"]')
    const plus = dinner.getByRole('button', { name: '用餐人数 +', exact: true })
    await plus.waitFor({ timeout: 15000 })
    check('streaming controls available before completion', await dinner.getAttribute('data-complete') === 'false')
    check('a placeholder stands in for the part still to come', await dinner.locator('.iui-skeleton').count() === 1 && await dinner.getAttribute('data-streamed') !== null)
    await plus.click(); await plus.click()
    await plus.focus()
    await plus.evaluate(el => { el.dataset.identityProbe = 'same-node' })
    await win.waitForSelector('.intelligent-ui[data-document-id="dinner"][data-complete="true"]')
    check('user edit survives late completion', await dinner.locator('output').textContent() === '6')
    check('placeholder leaves once the document is complete', await dinner.locator('.iui-skeleton').count() === 0)
    check('control identity and focus survive new blocks', await plus.evaluate(el => el.dataset.identityProbe === 'same-node' && document.activeElement === el))
    const chicken = dinner.locator('.iui-check-rows label').filter({ hasText: '去骨鸡腿肉' })
    check('quantity is computed locally', (await chicken.innerText()).includes('900 g'))
    await chicken.getByRole('checkbox').check()
    await plus.click()
    check('increased requirement shows shortfall', (await chicken.innerText()).includes('还需 150 g') && await chicken.getByRole('checkbox').evaluate(el => el.indeterminate))
    await dinner.getByRole('radio', { name: /香菇烧豆腐/ }).check()
    check('choice changes current checklist', await chicken.count() === 0 && await dinner.locator('.iui-check-rows label').filter({ hasText: '豆腐' }).count() === 1)
    await dinner.getByRole('radio', { name: /宫保鸡丁/ }).check()
    check('returning choice retains purchased amount', (await chicken.innerText()).includes('还需 150 g'))
    await dinner.getByRole('button', { name: '用餐人数 −', exact: true }).click()
    await dinner.locator('summary').filter({ hasText: '准备顺序' }).click()
    await dinner.getByRole('button', { name: '复制清单', exact: true }).click()
    await dinner.getByText('已复制', { exact: true }).waitFor()
    const clipboard = await app.evaluate(({ clipboard }) => clipboard.readText())
    check('copy uses current derived quantities', clipboard.includes('900 g') && clipboard.includes('去骨鸡腿肉'))
    check('all local interactions produce no model request', stub.seen.runs.length === 1)
    await reveal(win, dinner); await win.screenshot({ path: path.join(OUT, 'dinner-light.png') })
    // Authoritative history on reload; state must remain scoped to original message/call.
    stub.state.messages = [record('a-r1', 'ui1', fixtures.dinner)]
    await win.reload(); await openSession(win)
    await dinner.waitFor()
    check('replayed history does not animate in', await dinner.getAttribute('data-streamed') === null)
    check('refresh restores values, checks and disclosure', await dinner.locator('output').textContent() === '6' && await chicken.getByRole('checkbox').isChecked() && await dinner.locator('[data-block-id="steps"] details').getAttribute('open') !== null)
    const radio = dinner.getByRole('radio', { name: /宫保鸡丁/ })
    await radio.focus(); await win.keyboard.press('ArrowRight')
    check('native choice group supports keyboard arrows', await dinner.getByRole('radio', { name: /番茄炖牛腩/ }).isChecked())
    await win.keyboard.press('ArrowLeft')
    const disclosure = dinner.locator('summary').filter({ hasText: '准备顺序' })
    await disclosure.focus(); await win.keyboard.press('Space')
    check('disclosure supports keyboard toggle', await dinner.locator('[data-block-id="steps"] details').getAttribute('open') === null)
    await win.keyboard.press('Enter')
    // Measure the actual event-to-paint path; Playwright scheduling is excluded from these timings.
    for (let i = 0; i < 12; i++) timings.push(await plus.evaluate(el => new Promise(resolve => {
      const start = performance.now(); const buttons = el.parentElement.querySelectorAll('button'); const value = Number(el.parentElement.querySelector('output').textContent); (value >= 7 ? buttons[0] : buttons[1]).click(); requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)))
    })))
    check('local P95 feedback under 100 ms', timings.sort((a, b) => a - b)[Math.ceil(timings.length * .95) - 1] < 100)
    // Explicit follow-up is the one path that starts a new turn.
    stub.script([{ type: 'token', payload: { delta: '收到全素菜单请求。' } }])
    await dinner.getByRole('button', { name: '改成全素菜单', exact: true }).click()
    await win.waitForTimeout(350)
    check('model action sends exactly one visible contextual prompt', stub.seen.runs.length === 2 && /当前选择/.test(stub.seen.runs[1].message))
    // Replay multimedia + linked research as persisted events, including a historical Sketch.
    const legacy = { id: 'legacy', role: 'model', content: '', timestamp: Date.now(), tool_calls: [{ id: 'sk-old', type: 'function', function: { name: 'sketch', arguments: JSON.stringify({ html: '<p>Legacy Sketch still renders</p>', title: 'Historical Sketch' }) } }], tool_results: [{ tool_call_id: 'sk-old', name: 'sketch', content: 'Sketch rendered.' }] }
    const records = [record('a-r1', 'ui1', fixtures.dinner), record('media', 'ui-media', fixtures.media), record('pick', 'ui-pick', fixtures.pick), record('sources', 'ui-sources', fixtures.research), record('edge', 'ui-edge', fixtures.edge), record('repeat', 'ui-repeat', fixtures.repeat), record('four', 'ui-four', fixtures.four), record('nested', 'ui-nested', fixtures.nested), legacy]
    if (evidence) for (const name of ['intelligentplan', 'intelligentmedia']) {
      const payload = JSON.parse(fs.readFileSync(path.join(evidence, `${name}-evidence.json`), 'utf8'))
      payload.documents.forEach((doc, i) => records.push(record(`${name}-${i}`, `${name}-${i}`, doc)))
    }
    stub.state.messages = records
    await win.reload(); await openSession(win)
    // Just opened, following the bottom, the historical Sketch (last record) in view: a reader wheels up with the pointer
    // over its iframe. The wheel fires inside the frame, so the chat used to keep following and snapped back to the
    // bottom on the next growth (12-11). The card runtime forwards the gesture; growth below must now leave the reader be.
    if (!evidence) {
      const frame = win.locator('iframe.sketch-frame').first()
      await frame.waitFor()
      await win.waitForTimeout(500)
      const box = await frame.boundingBox()
      const gap = () => win.evaluate(() => { const el = document.querySelector('.t2-stream'); return Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) })
      const hit = await win.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, [box.x + box.width / 2, box.y + box.height / 2])
      assert.ok(hit === 'IFRAME' && await gap() < 40, `setup: following the bottom with the pointer over the Sketch (hit=${hit})`)
      await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await win.mouse.wheel(0, -600); await win.waitForTimeout(400)
      const up = await gap()
      await win.evaluate(() => { const d = document.createElement('div'); d.id = 'grow-probe'; d.style.height = '400px'; document.querySelector('.t2-stream-inner').appendChild(d) })
      await win.waitForTimeout(400)
      const after = await gap()
      await win.evaluate(() => document.getElementById('grow-probe')?.remove())
      console.log(`  Sketch wheel: gap after wheel=${up}, after growth=${after}`)
      check('wheeling up over a Sketch card releases bottom-following', up > 300 && after > up)
    }
    const media = win.locator('.intelligent-ui[data-document-id="images"]')
    // Reach the card the way a reader does: reveal() starts with a real upward wheel, which releases bottom-following.
    // A bare scrollIntoView does not, so the chat follows the content as it grows and pulls the card back out of view,
    // and the third (lazy) image never starts loading.
    await reveal(win, media)
    await imagesLoaded(win, 'images', 3)
    check('three real remote images load in native renderer', await media.locator('img').count() === 3)
    check('the card stays where the reader scrolled while its images load', await media.locator('.iui-title').evaluate(el => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight }))
    await media.locator('.iui-image-toggle').first().click()
    check('image expands at original ratio', await media.locator('.iui-picture[data-expanded]').count() === 1)
    await media.locator('.iui-image-toggle').first().click()
    check('image source is an ordinary attributed link', await media.getByRole('link', { name: 'github.com', exact: true }).first().getAttribute('href') === 'https://github.com/sachinchoolur/lightGallery')
    await reveal(win, media); await win.screenshot({ path: path.join(OUT, 'media-light.png') })
    check('historical Sketch is still sandboxed', await win.locator('iframe.sketch-frame').getAttribute('sandbox') === 'allow-scripts allow-forms')
    const sources = win.locator('[data-document-id="research"]')
    await reveal(win, sources); await win.screenshot({ path: path.join(OUT, 'research-light.png') })
    const brief = sources.locator('.iui-source summary > span').first()
    check('source summary is readable without opening it', await brief.evaluate(el => el.getBoundingClientRect().height > 10 && getComputedStyle(el).webkitLineClamp === '2'))
    await sources.locator('.iui-source summary').first().click()
    check('source summary expands independently', await sources.locator('.iui-source details[open]').count() === 1 && await brief.evaluate(el => getComputedStyle(el).display === 'block'))
    // Picture options: one row of selectable cards. Looking closer must never change the choice.
    const pick = win.locator('.intelligent-ui[data-document-id="cover-pick"]'), cards = pick.locator('.iui-pick-card')
    await reveal(win, pick)
    await imagesLoaded(win, 'cover-pick', 3)
    const tops = await cards.evaluateAll(es => es.map(e => Math.round(e.getBoundingClientRect().top)))
    check('picture options sit in one row', tops.length === 3 && new Set(tops).size === 1 && await pick.locator('.iui-gallery, .iui-comparison').count() === 0)
    await cards.nth(1).click()
    check('clicking a picture card selects it', await pick.getByRole('radio', { name: /斜线构图/ }).isChecked() && await cards.nth(1).getAttribute('data-selected') !== null && await cards.nth(0).getAttribute('data-selected') === null)
    // In-card motion (2026-10-11): a picture growing to full width glides the cards and blocks it displaces (FLIP on the
    // document's own parts) instead of jumping. Stretched to 1.2s here so the middle of the move can be looked at.
    const gliding = () => pick.evaluate(el => el.getAnimations({ subtree: true }).filter(a => a.constructor.name === 'Animation' && a.playState === 'running' && a.effect?.target?.matches?.('[data-flip]')).length)
    await pick.evaluate(el => el.style.setProperty('--duration-slow', '1.2s'))
    await cards.nth(0).hover(); await cards.nth(0).getByRole('button', { name: '展开原图', exact: true }).click()
    const moving = await gliding()
    check('expanding a picture glides the cards and blocks it displaces', moving >= 3, `running=${moving}`)
    await win.waitForTimeout(300); await win.screenshot({ path: path.join(OUT, 'pick-expand-mid.png') })
    await pick.evaluate(el => el.style.removeProperty('--duration-slow')); await win.waitForTimeout(1100)
    check('expanding a picture does not change the choice', await pick.locator('.iui-pick-card[data-expanded]').count() === 1 && await pick.getByRole('radio', { name: /斜线构图/ }).isChecked())
    await cards.nth(0).getByRole('button', { name: '收起原图', exact: true }).click()
    await pick.getByRole('radio', { name: /斜线构图/ }).focus(); await win.keyboard.press('ArrowRight')
    check('picture cards keep radio keyboard behaviour and drive conditions', await pick.getByRole('radio', { name: /岸边留白/ }).isChecked() && await pick.locator('[data-block-id="shore-note"]').count() === 1)
    check('picture card keeps its source when no source list repeats it', await cards.nth(0).getByRole('link', { name: 'github.com', exact: true }).getAttribute('href') === 'https://github.com/sachinchoolur/lightGallery')
    // The corner control must stay inside the card: an overflowing one scrolls the clipped card when focused.
    check('picture card content is not displaced by its corner control', await cards.evaluateAll(es => es.every(e => e.scrollLeft === 0 && e.scrollWidth <= e.clientWidth && e.querySelector('button').getBoundingClientRect().width < 40)))
    await win.evaluate(() => document.activeElement?.blur?.()); await win.mouse.move(700, 120)
    await reveal(win, pick); await win.screenshot({ path: path.join(OUT, 'pick-light.png') })
    await pick.getByRole('radio', { name: /岸边留白/ }).focus(); await win.keyboard.press('ArrowLeft'); await win.waitForTimeout(400)
    await win.screenshot({ path: path.join(OUT, 'pick-focus-light.png') })
    // A block that moves down takes its pictures with it. Frozen at the first frame of the glide, every part that was
    // already there must still sit exactly where it was: a picture measured after its block had started moving would
    // be thrown off by the block's own shift (Codex review, 2026-10-11).
    const nested = win.locator('.intelligent-ui[data-document-id="nested-move"]')
    await reveal(win, nested)
    await win.waitForFunction(() => { const imgs = [...document.querySelectorAll('[data-document-id="nested-move"] img')]; return imgs.length === 2 && imgs.every(i => i.complete && i.naturalWidth > 0) }, null, { timeout: 20000 })
    // Positions relative to the first block: the chat may scroll as the answer grows, which moves everything alike.
    const placed = el => { const o = el.querySelector('[data-flip]').getBoundingClientRect(); return Object.fromEntries([...el.querySelectorAll('[data-flip]')].map(p => { const r = p.getBoundingClientRect(); return [p.dataset.flip, [Math.round(r.left - o.left), Math.round(r.top - o.top)]] })) }
    const beforeMove = await nested.evaluate(placed)
    await nested.evaluate(el => el.style.setProperty('--duration-slow', '5s'))
    await nested.getByRole('radio', { name: '显示', exact: true }).check()
    await nested.evaluate(el => el.getAnimations({ subtree: true }).forEach(a => { if (a.id === 'iui-flip') { a.pause(); a.currentTime = 0 } }))
    const atStart = await nested.evaluate(placed)
    const drift = Object.keys(beforeMove).filter(k => !atStart[k] || Math.abs(beforeMove[k][0] - atStart[k][0]) > 1 || Math.abs(beforeMove[k][1] - atStart[k][1]) > 1)
    if (drift.length) console.log('nested glide drift', JSON.stringify({ beforeMove, atStart }))
    check('a block that moves down carries its pictures: the glide starts from where everything was', Object.keys(beforeMove).length === 4 && !!atStart['b:why'] && drift.length === 0)
    await nested.evaluate(el => { el.getAnimations({ subtree: true }).forEach(a => { if (a.id === 'iui-flip') a.finish() }); el.style.removeProperty('--duration-slow') })
    // What GPT-6 Luna really wrote on 2026-10-09: the option pictures again in a gallery and in a comparison.
    // `.first()`: replaying that day's archive with --evidence adds the same document a second time.
    const repeat = win.locator('.intelligent-ui[data-document-id="cover-photo-selection"]').first()
    await win.evaluate(() => document.activeElement?.blur?.()); await reveal(win, repeat)
    check('a picture shown as an option is not drawn again in a gallery or comparison', await repeat.locator('.iui-pick-card').count() === 3 && await repeat.locator('img').count() === 3
      && await repeat.locator('.iui-block-gallery').count() === 0 && await repeat.locator('.iui-comparison article').count() === 3)
    await win.screenshot({ path: path.join(OUT, 'repeat-light.png') })
    // What Grok 4.7 really wrote for a four-wallpaper pick. Four cards sit two by two, not three and one.
    const four = win.locator('.intelligent-ui[data-document-id="wallpaper-left-icons"]').first()
    await reveal(win, four)
    const perRow = await four.locator('.iui-pick-card').evaluateAll(es => Object.values(es.reduce((rows, e) => { const top = Math.round(e.getBoundingClientRect().top); rows[top] = (rows[top] || 0) + 1; return rows }, {})))
    check('four picture options sit two by two', perRow.length === 2 && perRow.every(n => n === 2))
    await win.waitForFunction(() => [...document.querySelectorAll('[data-document-id="wallpaper-left-icons"] img')].every(i => i.complete && i.naturalWidth > 0), null, { timeout: 20000 }).catch(() => {})
    await win.mouse.move(5, 5); await win.waitForTimeout(300); await win.screenshot({ path: path.join(OUT, 'four-light.png') })
    // Component widths within the real chat container, not a separate prototype page.
    for (const width of [320, 375, 768]) {
      await media.evaluate((el, w) => { el.style.width = `${w}px`; el.style.maxWidth = '100%' }, width)
      check(`no horizontal overflow at container ${width}`, await media.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      if (width === 320) { await reveal(win, media); await win.screenshot({ path: path.join(OUT, 'media-320.png') }) }
    }
    await media.evaluate(el => { el.style.removeProperty('width'); el.style.removeProperty('max-width') })
    // 481px is just above the stacking breakpoint: four wide-glyph segments and a long host have the least room there.
    const edge = win.locator('.intelligent-ui[data-document-id="edge-widths"]')
    // The card sits outside the chat answer's .t2-content, so its fences need their own block look (10-28 feedback: code read as loose text).
    const fence = edge.locator('[data-block-id="code"] pre')
    check('a code fence is a filled block with a visible copy icon and no run key', await fence.evaluate(el => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)' && parseFloat(getComputedStyle(el).paddingLeft) > 0)
      && await edge.locator('[data-block-id="code"]').getByTitle('复制代码').evaluate(b => b.querySelector('svg')?.getBoundingClientRect().width >= 12) && await edge.locator('[data-testid="code-run"]').count() === 0)
    for (const width of [481, 320]) {
      await edge.evaluate((el, w) => { el.style.width = `${w}px`; el.style.maxWidth = '100%' }, width)
      const fits = await edge.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && [...el.querySelectorAll('.iui-seg .iui-parallel, .iui-seg label, .iui-source > a, [data-block-id="code"] > div')].every(n => n.scrollWidth <= n.clientWidth + 1))
      check(`wide segments, a long source host and a long code line stay inside a ${width}px answer`, await edge.locator('.iui-seg').count() === 1 && fits)
    }
    await edge.evaluate(el => { el.style.removeProperty('width'); el.style.removeProperty('max-width') })
    const fold = win.locator('[data-document-id="dinner"] [data-block-id="steps"] details'), tick = win.locator('[data-document-id="dinner"] .iui-check-rows input').first()
    check('a fold opens and closes by height, a tick settles in', await fold.evaluate(el => getComputedStyle(el, '::details-content').transitionProperty.includes('block-size'))
      && await tick.evaluate(el => getComputedStyle(el, '::after').transitionProperty.includes('scale')))
    // Clicked and read in one turn: a 150ms glide could end before a second evaluate arrives.
    const chevronTurns = () => win.locator('[data-document-id="dinner"] [data-block-id="steps"] summary').evaluate(el => {
      el.click(); const turns = el.querySelector('svg').getAnimations().some(a => a.transitionProperty === 'transform'); el.click(); return turns })
    check('a fold chevron turns', await chevronTurns())
    await win.emulateMedia({ reducedMotion: 'reduce' })
    await reveal(win, pick); await cards.nth(0).hover(); await cards.nth(0).getByRole('button', { name: '展开原图', exact: true }).click()
    check('reduced motion: a picture changes size without gliding', await pick.locator('.iui-pick-card[data-expanded]').count() === 1 && await gliding() === 0)
    await cards.nth(0).getByRole('button', { name: '收起原图', exact: true }).click()
    // base.css keeps color and opacity fades under reduced motion, so a duration above zero is expected here; what must go is the turn.
    check('reduced motion removes chevron transitions', !await chevronTurns())
    await win.evaluate(() => { localStorage.setItem('tangu_locale', 'en'); localStorage.setItem('forsion_theme_pref', 'dark') })
    await win.reload(); await openSession(win); await media.scrollIntoViewIfNeeded()
    check('English native controls', await win.getByRole('button', { name: 'Copy list', exact: true }).count() >= 1)
    await reveal(win, media); await win.screenshot({ path: path.join(OUT, 'media-dark-en.png') })
    await reveal(win, pick); await win.screenshot({ path: path.join(OUT, 'pick-dark-en.png') })
    await reveal(win, dinner); await win.screenshot({ path: path.join(OUT, 'dinner-dark-en.png') })
    await reveal(win, sources); await win.screenshot({ path: path.join(OUT, 'research-dark-en.png') })
    if (evidence) check('real model documents render after history hydration', await win.locator('.intelligent-ui').count() === records.length - 1)
    await win.route('**/1-480.jpg', route => route.abort())
    await win.reload(); await openSession(win)
    await reveal(win, media)
    const retry = media.getByRole('button', { name: 'Retry image', exact: true }).first()
    await retry.waitFor({ timeout: 20000 })
    check('failed image preserves readable fallback', await media.getByText('Image unavailable', { exact: true }).count() >= 1)
    await win.unroute('**/1-480.jpg'); await retry.click()
    await win.waitForFunction(() => document.querySelector('[data-document-id="images"] img')?.naturalWidth > 0)
    check('failed image can be retried', await media.locator('img').count() === 3)
    await checkFailedRetry(win, stub, check)
    fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ checks, p95Ms: timings[Math.ceil(timings.length * .95) - 1], evidence: evidence || null }, null, 2))
    console.log(`${checks.length} checks passed. Screenshots: ${OUT}`)
    if (DEMO) {
      await win.evaluate(() => { localStorage.setItem('tangu_locale', 'zh'); localStorage.setItem('forsion_theme_pref', 'light') }); await win.reload(); await openSession(win); await dinner.scrollIntoViewIfNeeded()
      console.log('Review window remains open; close it to finish.')
      await new Promise(resolve => app.on('close', resolve))
    }
  } catch (error) {
    if (win) await win.screenshot({ path: path.join(OUT, process.argv.includes('--inputs-only') ? 'inputs-failure.png' : 'failure.png') }).catch(() => {})
    throw error
  } finally { await app.close().catch(() => {}); await stub.close(); fs.rmSync(home, { recursive: true, force: true }) }
}
// The todo / compose case runs after the full flow (its own launch); --todo-only and the negative control run it alone.
const FULL = !process.argv.includes('--inputs-only') && !PREVIEW && !RETRY_ONLY && !DEMO && !process.argv.includes('--reading-only')
// A red in the main flow still lets the independent todo launch run; the main error is reported after it.
;(async () => {
  let failed
  if (!TODO_ONLY && !NEGCTL) await main().catch(e => { failed = e; console.error(e) })
  if (TODO_ONLY || NEGCTL || FULL) await todoMain()
  if (failed) process.exitCode = 1
})().catch(e => { console.error(e); process.exitCode = 1 })
