/**
 * 提问卡里打了一半的字不丢:真 Electron × 真组件 / store × 假引擎。
 * 输入框里先有一句草稿 → Agent 提问 → 在自由输入行打半句 → 切到别的会话再回来(字还在卡里、草稿没变)
 * → 点停止 → 问题和那半句接在草稿后面;另验自己答掉的不进草稿。单测见 views/chat2/inquiryDrafts.test.ts。
 *
 * 需先 npm run build。用法:npm run e2e:inquirydraft(约 30 秒)。截图路径可用 INQUIRY_DRAFT_SHOT 指定。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { enterSpace } = require('./lib/uiux-electron.cjs')

const ROOT = path.join(__dirname, '..')
const SHOT = process.env.INQUIRY_DRAFT_SHOT || path.join(os.tmpdir(), 'forsion-inquiry-draft.png')
const results = []
function check(name, ok, detail) {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

const S1 = {
  id: 's1', title: '提问会话', summary: '', model_id: 'm1', archived: false, emoji: null,
  agent_config: null, project_path: '/tmp/demo', project_name: 'demo',
  created_at: '2026-08-18 09:00:00', updated_at: '2026-08-18 09:00:00',
}
const S2 = { ...S1, id: 's2', title: '另一个会话', updated_at: '2026-08-18 08:00:00' }
const QUESTION = '报表服务用哪个数据库?'
const ask = (inquiryId) => [
  { type: 'tool_call', payload: { id: `t-${inquiryId}`, name: 'ask_user', arguments: JSON.stringify({ question: QUESTION, options: ['MySQL', 'SQLite'] }) } },
  { type: 'inquiry_request', payload: { inquiryId, question: QUESTION, options: ['MySQL', 'SQLite'], allowFreeText: true } },
  { type: '__hold' },
]

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) throw new Error('缺 out/main/main.js —— 先跑 npm run build')
  const stub = await startStubEngine({
    sessions: [S1, S2], messages: [],
    models: [{ id: 'm1', name: 'Stub 模型', provider: 'stub', contextWindow: 128_000 }],
  })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-inqdraft-'))
  for (const dir of ['userdata', 'userdata-dev'].map((d) => path.join(home, d))) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e' }))
  }
  const app = await electron.launch({
    args: [...electron.NESTED_SANDBOX_ARGS, `--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT, '-ApplePersistenceIgnoreState', 'YES'],
    cwd: ROOT,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url },
  })
  let win
  try {
    win = await app.firstWindow()
    await win.waitForSelector('#root', { timeout: 30_000 })
    await win.waitForTimeout(2500)
    const skip = win.locator('text=跳过引导').first()
    if (await skip.count()) await skip.click().catch(() => {})
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await enterSpace(win, 'tangu')
    await win.waitForTimeout(1000)
    const left = win.locator('.dv-edge-left').first()
    if (!(await left.evaluate((el) => el.classList.contains('is-on')).catch(() => true))) await left.click()

    const open = async (id) => {
      await win.locator(`.t2s-srow[data-sel-id="${id}"]`).first().click({ timeout: 10_000 })
      await win.locator(`.t2s-srow.active[data-sel-id="${id}"]`).first().waitFor({ timeout: 10_000 })
      await win.waitForTimeout(500)
    }
    const box = win.locator('.t2c-ta').first()
    const free = win.locator('.t2c-apv .cr-free input')
    const send = async (text) => { await box.click(); await box.fill(text); await win.keyboard.press('Enter') }

    await open('s1')
    stub.script(ask('q1'))
    await send('帮我搭报表服务')
    await free.waitFor({ timeout: 10_000 })
    await box.click(); await box.fill('顺便加上导出')
    await free.click(); await win.keyboard.type('Postgres,团队已经在')
    await open('s2')
    check('在另一个会话里:提问卡和草稿都没带过来', (await free.count()) === 0 && (await box.inputValue()) === '')
    await open('s1')
    await free.waitFor({ timeout: 10_000 })
    const back = { card: await free.inputValue(), box: await box.inputValue() }
    check('切会话再回来:字还在卡里,草稿没变', back.card === 'Postgres,团队已经在' && back.box === '顺便加上导出', JSON.stringify(back))
    await win.screenshot({ path: SHOT.replace(/\.png$/, '-before.png') })

    await win.locator('.t2c-stop').first().click()
    await free.waitFor({ state: 'detached', timeout: 10_000 })
    await win.waitForTimeout(600)
    const after = await box.inputValue()
    check('停止后:问题和打了一半的字接在草稿后面', after === `顺便加上导出\n\n${QUESTION}\nPostgres,团队已经在`, JSON.stringify(after))
    await win.screenshot({ path: SHOT })

    stub.script(ask('q2'))
    await send('再问我一次')
    await free.waitFor({ timeout: 10_000 })
    await free.click(); await win.keyboard.type('Postgres'); await win.keyboard.press('Enter')
    await free.waitFor({ state: 'detached', timeout: 10_000 })
    await win.waitForTimeout(600)
    const answered = { sent: stub.seen.inquiries, box: await box.inputValue() }
    check('自己答掉的:答案送达,不进草稿', answered.sent.at(-1)?.answer === 'Postgres' && answered.box === '', JSON.stringify(answered))
  } catch (e) {
    await win?.screenshot({ path: SHOT.replace(/\.png$/, '-fail.png') }).catch(() => {})
    throw e
  } finally {
    await app.close().catch(() => {})
    stub.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
  console.log(`\n${results.filter(Boolean).length}/${results.length} 通过;截图 ${SHOT}`)
  process.exit(results.every(Boolean) ? 0 : 1)
}

main().catch((e) => { console.error(e); process.exit(1) })
