/**
 * 过程行换字的节奏 —— 真 Electron × 真组件 × 可编剧假引擎,逐帧记下正在进行的那一行写了什么。
 * 钉住:两步之间不退回「编辑 N 文件 · 运行 N 命令」的汇总;命令说明不被一闪而过的文件操作顶掉;同时只有一行在亮;
 * 追加步骤时第一条过程行不重挂;回答写出来后变回汇总。
 *
 * 需先 npm run build。用法:node scripts/chat-stepline.e2e.cjs(约 40 秒);截图和时间线写在 OUT(缺省系统临时目录)。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')

const ROOT = path.join(__dirname, '..')
const OUT = process.env.OUT || os.tmpdir()
const results = []
function check(name, ok, detail) {
  results.push(!!ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}
const SESSION = {
  id: 'stepline-s1', title: '过程行节奏', summary: '', model_id: 'm1', archived: false, emoji: null,
  agent_config: null, project_path: '/tmp/stepline-demo', project_name: 'stepline-demo',
  created_at: '2026-12-28 09:00:00', updated_at: '2026-12-28 09:00:00',
}
let n = 0
/** 一步:等 gap 毫秒开始,跑 ms 毫秒。 */
const step = (gap, ms, name, args) => {
  const id = `s${++n}`
  return [
    { type: 'tool_call', delay: gap, payload: { id, name, arguments: JSON.stringify(args) } },
    { type: 'tool_result', delay: ms, payload: { id, name, result: 'ok' } },
  ]
}

async function send(win, text) {
  const ta = win.locator('.t2c-ta').first()
  for (let i = 0; i < 40; i++) {
    if (await ta.isEnabled().catch(() => false)) break
    await win.waitForTimeout(500)
  }
  await ta.click()
  await ta.fill(text)
  await win.keyboard.press('Enter')
}

/** 切到 Tangu Space,打开那条会话。 */
async function openChatSession(win) {
  await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
  await win.waitForTimeout(1000)
  await win.locator('.rb-slot[data-id="space:tangu"] .rb-space').first().click()
  // 左栏收没收着都行:行挂在 DOM 里就点得到
  const row = win.locator('.t2s-srow', { hasText: SESSION.title }).first()
  await row.waitFor({ state: 'attached', timeout: 15_000 })
  await row.evaluate((el) => el.click())
  await win.waitForTimeout(900)
}

async function main() {
  const stub = await startStubEngine({
    sessions: [SESSION], messages: [],
    models: [{ id: 'm1', name: 'Stub 模型', provider: 'stub', contextWindow: 128_000, thinkingLevels: ['off', 'low'] }],
  })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-chat-stepline-'))
  const app = await electron.launch({
    args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT],
    cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url },
  })
  try {
    const win = await app.firstWindow()
    await win.setViewportSize({ width: 1400, height: 900 })
    await win.waitForSelector('#root', { timeout: 30_000 })
    await win.waitForTimeout(2500)
    for (const label of ['跳过引导', 'Skip']) {
      const b = win.locator(`text=${label}`).first()
      if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break }
    }
    await openChatSession(win)
    // 一步 200–900 毫秒,两步之间 1.5–2 秒:短操作一个接一个
    stub.script([
      { type: 'token', delay: 300, payload: { delta: '先看一下明细。' } },
      ...step(1500, 200, 'read_file', { path: 'data/三月.csv' }),
      ...step(2000, 300, 'read_file', { path: 'data/四月.csv' }),
      ...step(2000, 900, 'run_bash', { user_note: '逐月汇总明细', command: 'python3 sum.py' }),
      ...step(1500, 200, 'edit_file', { path: 'out/汇总.md', old_string: 'a', new_string: 'b' }),
      ...step(1500, 200, 'read_file', { path: 'out/汇总.md' }),
      { type: 'token', delay: 2500, payload: { delta: '汇总好了。' } },
      { type: '__hold' },
    ])
    await win.evaluate(() => {
      const log = (window.__line = [])
      const t0 = performance.now()
      let node = null
      const tick = () => {
        const cur = [...document.querySelectorAll('.tool-roll-item:not(.is-out) .tool-group-cur-copy')].map((e) => e.textContent)
        const sums = [...document.querySelectorAll('.tool-roll-item:not(.is-out) .tool-group-sum-long')].map((e) => e.textContent)
        const first = document.querySelector('.tool-group')
        if (first && !node) node = first
        const s = JSON.stringify({ cur, sums, same: !node || node.isConnected })
        if (log.at(-1)?.s !== s) log.push({ t: Math.round(performance.now() - t0), s })
        requestAnimationFrame(tick)
      }
      tick()
    })
    await send(win, '汇总一下')
    await win.waitForFunction(() => /逐月汇总明细/.test(document.querySelector('.tool-group-cur-copy')?.textContent || ''), null, { timeout: 20_000 })
    await win.waitForTimeout(1800)
    await win.screenshot({ path: path.join(OUT, 'stepline-running.png') })
    await win.getByText('汇总好了').waitFor({ timeout: 20_000 })
    await win.waitForTimeout(600)
    await win.screenshot({ path: path.join(OUT, 'stepline-answered.png') })
    const log = (await win.evaluate(() => window.__line)).map((x) => ({ t: x.t, ...JSON.parse(x.s) }))
    fs.writeFileSync(path.join(OUT, 'stepline-timeline.json'), JSON.stringify(log, null, 1))
    const from = log.findIndex((x) => x.cur.length)
    const to = log.findIndex((x, i) => i > from && !x.cur.length)
    if (from < 0 || to < 0) throw new Error(`没录到完整的一段(from=${from} to=${to}),看 ${OUT} 里的截图和时间线`)
    const lit = log.slice(from, to)
    const words = lit.map((x) => x.cur[0]).filter((w, i, a) => w !== a[i - 1])
    console.log(lit.map((x) => `${((x.t - lit[0].t) / 1000).toFixed(1)}s ${x.cur.join(' ‖ ')}`).join('\n'))
    check('运行中这一行一直在说在做什么,没有中途退回汇总', !log.slice(to).some((x) => x.cur.length), `${words.length} 句`)
    check('同时只有一行在亮', lit.every((x) => x.cur.length === 1))
    const at = (w) => lit.findIndex((x) => x.cur[0].includes(w))
    const note = lit[at('逐月汇总明细')]
    const after = lit.slice(at('逐月汇总明细')).find((x) => !x.cur[0].includes('逐月汇总明细'))
    check('命令说明留过了后面一闪而过的文件操作', note && (after?.t ?? log[to].t) - note.t > 4000, `${note && (after?.t ?? log[to].t) - note.t}ms`)
    check('追加步骤时过程行没有重挂', log.every((x) => x.same))
  } finally {
    await app.close().catch(() => {})
    await stub.close?.()
    fs.rmSync(home, { recursive: true, force: true })
  }
  const bad = results.filter((x) => !x).length
  console.log(bad ? `${bad} 项没过` : '全部通过')
  process.exit(bad ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
