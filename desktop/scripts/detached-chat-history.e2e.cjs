/**
 * 对话页先挂上、引擎后连上时，历史也要读回来。真 Electron、真主进程、假引擎。
 *
 * 台架卡住 /health，让「页面挂载」一定早于「连上」，再放行：
 *  N  直接在新窗口里打开一条对话；
 *  D  标签右键「在新窗口打开」和「移到新窗口」（拖出标签页走的也是这条 detach 缝，真实系统拖拽这里测不到）；
 *  S  主窗口向右拆分出来的对话，重开应用后按存档布局恢复。
 *
 * 打开的都是列表里的第二条会话。窗口第一次连上时会自己读列表第一条，拿第一条测不出问题。
 * 需先 npm run build。用法：npm run e2e:detachedhistory   （HISTORY_SHOTS=<目录> 留截图）
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const ROOT = path.join(__dirname, '..')
const SHOTS = process.env.HISTORY_SHOTS || ''
const results = []
const check = (name, ok, detail) => {
  results.push(!!ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  | ' + JSON.stringify(detail) : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await fn()) return true
  return false
}

const at = '2026-01-01T00:00:00Z'
const session = (id, title) => ({ id, title, summary: '', emoji: null, archived: false, agent_config: null, project_path: null, project_name: null, projectless: true, created_at: at, updated_at: at, model_id: 'm1' })
const SESSIONS = [session('s-first', 'First chat'), session('s-second', 'Second chat')]
const said = (id) => `History of ${id}`

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) throw new Error('缺 out/main/main.js，先跑 npm run build')
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-detached-history-'))

  // 闸：关着时 /health 挂住不回，窗口停在「还没连上」
  let gate = null
  let held = 0
  const close = () => { held = 0; let open; gate = new Promise((r) => { open = r }); gate.open = open }
  const release = () => { gate?.open(); gate = null }
  const reads = []
  const stub = await startStubEngine({
    sessions: SESSIONS,
    override: async ({ path: p, url }) => {
      if (p === '/agent/sessions' && url.searchParams.get('archived') === 'true') return { sessions: [] }
      if (p === '/health' && gate) { held++; await gate; return undefined }
      const id = /^\/agent\/sessions\/([^/]+)\/messages$/.exec(p)?.[1]
      if (!id) return undefined
      // 每扇窗第一次读一条会话带 view=page；主窗口每 4 秒一次的轮询不带，不算进来
      if (url.searchParams.get('view') === 'page') reads.push(id)
      return { messages: [
        { id: `${id}-u`, role: 'user', content: `Question in ${id}`, timestamp: 1 },
        { id: `${id}-a`, role: 'assistant', content: said(id), timestamp: 2 },
      ] }
    },
  })
  for (const dir of ['userdata', 'userdata-dev']) {
    fs.mkdirSync(path.join(home, dir), { recursive: true })
    fs.writeFileSync(path.join(home, dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e' }))
  }
  const launch = () => electron.launch({
    args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=en-US', ROOT],
    cwd: ROOT,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url },
  })
  const secondReads = () => reads.filter((id) => id === 's-second').length
  const chat = (page) => page.locator('[data-session-id="s-second"]').filter({ visible: true })
  const text = (page) => chat(page).getByText(said('s-second')).first()
  const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) }

  let app = await launch()
  let win
  const enterTangu = async () => {
    await win.waitForSelector('.dv-groupview:visible', { timeout: 30000 })
    await win.locator('.rb-slot[data-id="space:tangu"] .rb-space').click()
  }
  const openSecond = async () => {
    await enterTangu()
    const row = win.locator('.t2s-srow[data-sel-id="s-second"]:visible').first()
    // 左栏可能收着，「不在项目中」那一组也可能折着
    const closed = win.locator('.dv-edge-left[aria-pressed="false"]:visible')
    const group = win.getByText('No project', { exact: true }).filter({ visible: true }).first()
    await closed.or(group).first().waitFor({ timeout: 15000 })
    if (await closed.isVisible()) await closed.click()
    if (!(await row.waitFor({ timeout: 1500 }).then(() => true, () => false))) await group.click()
    await row.click({ timeout: 15000 })
    await text(win).waitFor({ timeout: 15000 })
  }
  try {
    win = await app.firstWindow()
    check('主窗口离开了首启引导', await skipOnboarding(win))
    await openSecond()

    const lateWindow = async (name, act) => {
      close()
      reads.length = 0
      const opened = app.waitForEvent('window', { timeout: 15000 })
      await act()
      const page = await opened
      page.on('pageerror', (e) => console.log('[pageerror]', e.message))
      await chat(page).first().waitFor({ timeout: 20000 })
      const waiting = await until(() => held > 0)
      check(`${name}：对话页挂上时还没连上，也没读过历史`, waiting && secondReads() === 0, { held, reads })
      release()
      // 第一条会话由窗口自己读，读到它说明已经连上
      const connected = await until(() => reads.includes('s-first'))
      const shown = await text(page).waitFor({ timeout: 6000 }).then(() => true, () => false)
      check(`${name}：连上后历史读回来了，只读一次`, connected && shown && secondReads() === 1, { connected, shown, reads })
      await shot(page, name)
      await page.close().catch(() => {})
    }
    const tabMenu = async (act) => {
      await win.locator('.dv-groupview .wb-tab[data-view-type="chat"]').first().click({ button: 'right' })
      await win.locator(`.ctx-menu button[data-act="${act}"]`).click()
    }
    await lateWindow('N-new-window', () => win.evaluate(() => window.tangu.openDetached([{ type: 'chat', params: { sessionId: 's-second', followActive: false } }])))
    await lateWindow('D-open-window', () => tabMenu('open-window'))
    await lateWindow('D-move-window', () => tabMenu('move-window'))

    // 拆分：右边钉住第二条，左边换回第一条，布局存下来后重开
    await openSecond()
    await tabMenu('split-right')
    await win.locator('.dv-groupview .wb-tab[data-view-type="chat"]').nth(1).waitFor()
    await win.locator('.dv-groupview .wb-tab[data-view-type="chat"]').first().click()
    await win.locator('.t2s-srow[data-sel-id="s-first"]:visible').first().click()
    await win.getByText(said('s-first')).first().waitFor({ timeout: 15000 })
    await sleep(1500)
    await shot(win, 'S-split-before')
    await app.close()
    close()
    reads.length = 0
    app = await launch()
    win = await app.firstWindow()
    await enterTangu() // 重开后停在主页，进 Tangu 才恢复它的拆分布局
    const mounted = await chat(win).first().waitFor({ timeout: 20000 }).then(() => true, () => false)
    const waiting = await until(() => held > 0)
    check('S-split：重开后拆分的对话先挂上，还没读历史', mounted && waiting && secondReads() === 0, { mounted, held, reads })
    release()
    const shown = await text(win).waitFor({ timeout: 10000 }).then(() => true, () => false)
    await sleep(500)
    check('S-split：连上后历史读回来了，只读一次', shown && secondReads() === 1, { shown, reads })
    // 左右两组都在，第二条会话在右边那组
    const groups = await win.locator('.dv-groupview:visible').evaluateAll((els) => els
      .filter((el) => el.querySelector('.wb-tab[data-view-type="chat"]')).map((el) => Math.round(el.getBoundingClientRect().left)).sort((a, b) => a - b))
    const lefts = await chat(win).evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))
    check('S-split：重开后仍是左右两组，第二条只在右边', groups.length === 2 && lefts.length > 0 && lefts.every((x) => x >= groups[1]), { groups, lefts })
    await shot(win, 'S-split-after')
  } catch (e) {
    if (win) await shot(win, 'failed').catch(() => {})
    throw e
  } finally {
    release()
    await app.close().catch(() => {})
    await stub.close?.()
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(`${home}-workspace`, { recursive: true, force: true })
  }
  const bad = results.filter((ok) => !ok).length
  console.log(bad ? `\n${bad} 项没过` : `\n全部 ${results.length} 项通过`)
  process.exitCode = bad ? 1 : 0
}
main().catch((e) => { console.error(e); process.exit(1) })
