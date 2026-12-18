/** B2 模式菜单截图(给人看观感,不做断言):隔离 Electron + 桩引擎,一个普通会话。
 * 亮色 ① 收起 ② 打开 ③ 悬停「审批」(二级展开) ④ 完全放行收起 ⑤ 计划开着并打开 ⑥ 自定义的二级(带「编辑规则…」);
 * 暗色 ②③④;窄 View:输入卡刚过 480 时浮出的二级、compact 两颗图标药丸、compact 内联审批面板。
 * 跑法:npm run build 之后 npm run shots:b2 [-- --out=<目录>](缺省写到系统临时目录下 forsion-b2-shots-<pid>/)。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')

const ROOT = path.join(__dirname, '..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const outArg = process.argv.find((a) => a.startsWith('--out='))
const OUT = outArg ? path.resolve(outArg.slice(6)) : path.join(os.tmpdir(), `forsion-b2-shots-${process.pid}`)
const SESSION_ID = 'b2-task'
const AGENTS = [
  { slug: 'xyra', name: 'Xyra', description: 'General assistant', createdBy: 'user', libraryDir: '/tmp/b2-lib/xyra/Library' },
  { slug: 'orbit-one', name: 'Orbit One', description: 'Second agent', createdBy: 'user', libraryDir: '/tmp/b2-lib/orbit-one/Library' },
]
const MESSAGES = [
  { id: 'b2-m1', session_id: SESSION_ID, role: 'user', content: '帮我把接口和测试拆一下', timestamp: '2026-12-18 10:00:00' },
  { id: 'b2-m2', session_id: SESSION_ID, role: 'model', content: '好的,先列一下要动的文件。', agent_slug: 'xyra', timestamp: '2026-12-18 10:00:05' },
]

async function dismissToasts(win) {
  for (let i = 0; i < 6; i += 1) {
    const btn = win.locator('.ntf-close').first()
    if (!(await btn.count().catch(() => 0))) break
    await btn.click({ timeout: 2_000 }).catch(() => {})
    await sleep(200)
  }
}
/** 菜单 / 二级面板带入场动画,放完再拍。 */
const settle = (win) => win.evaluate(`Promise.allSettled(Array.from(document.querySelectorAll('.cm-sub, .composer-menu')).flatMap((e) => e.getAnimations()).map((a) => a.finished))`)

async function openSession(win) {
  await win.waitForSelector('.t2sw, .t2s-side', { timeout: 30_000 })
  await sleep(1500)
  for (let i = 0; i < 20; i++) {
    const row = win.locator('.t2s-srow, .t2o-row').filter({ hasText: 'B2 任务会话' }).first()
    if (await row.count().catch(() => 0)) { await row.click().catch(() => {}); break }
    await sleep(500)
  }
  await win.waitForSelector(`[data-chat-surface="chat"][data-session-id="${SESSION_ID}"] .mode-pill-btn`, { timeout: 20_000 })
  await sleep(800)
  await dismissToasts(win)
}

async function run(app, win) {
  win.setDefaultTimeout(15_000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 960))
  await win.waitForSelector('#root', { timeout: 30_000 })
  await win.waitForTimeout(2500)
  for (const label of ['跳过引导', 'Skip']) {
    const b = win.locator(`text=${label}`).first()
    if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break }
  }
  await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
  const reloadTheme = async (theme) => {
    await win.evaluate(`localStorage.setItem('forsion_default_space', 'tangu'); localStorage.removeItem('forsion_tangu_session_mode'); localStorage.setItem('forsion_theme_pref', '${theme}')`)
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('#root', { timeout: 30_000 })
    await openSession(win)
  }
  const shots = []
  const shot = async (name) => {
    await settle(win).catch(() => {})
    const file = path.join(OUT, `${name}.png`)
    await win.screenshot({ path: file })
    shots.push(file)
  }
  const pill = '.mode-pill-btn'
  const menuOpen = async () => (await win.locator('.composer-menu--mode').count()) > 0
  const openMenu = async () => { if (!(await menuOpen())) await win.locator(pill).click(); await win.waitForSelector('.composer-menu--mode', { state: 'visible' }) }
  const closeMenu = async () => { if (await menuOpen()) await win.locator(pill).click(); await win.waitForSelector('.composer-menu--mode', { state: 'detached' }).catch(() => {}); await win.mouse.move(640, 300); await sleep(250) }
  const hoverApproval = async () => {
    await win.locator('.composer-menu--mode [data-approval-row]').hover()
    await win.waitForSelector('.cm-sub[data-pane="approval"]', { state: 'visible', timeout: 3_000 }).catch(() => {})
  }
  const pick = async (id) => {
    await openMenu()
    await win.locator('.composer-menu--mode [data-approval-row]').click()
    await win.locator(`.cm-sub[data-pane="approval"] [data-approval-opt="${id}"]`).click()
    await sleep(300)
    await closeMenu()
  }

  // ── 亮色 ──
  await reloadTheme('light')
  await shot('light-1-closed')
  await openMenu(); await win.mouse.move(640, 300); await shot('light-2-open')
  await hoverApproval(); await shot('light-3-approval-hover')
  await closeMenu()
  await pick('full-auto'); await shot('light-4-full-auto-closed')
  await pick('auto-edit')
  await openMenu()
  await win.locator('.composer-menu--mode [data-menu-item="plan-mode"]').click()
  await sleep(300)
  await win.mouse.move(640, 300)
  await shot('light-5-plan-open')
  await win.locator('.composer-menu--mode [data-menu-item="plan-mode"]').click()
  await sleep(300)
  await closeMenu()
  await pick('custom')
  await openMenu(); await hoverApproval(); await shot('light-6-custom-sub')
  await closeMenu()

  // ── 暗色(桩不持久化 PATCH:重载后回到 auto-edit) ──
  await reloadTheme('dark')
  await openMenu(); await win.mouse.move(640, 300); await shot('dark-2-open')
  await hoverApproval(); await shot('dark-3-approval-hover')
  await closeMenu()
  await pick('full-auto'); await shot('dark-4-full-auto-closed')
  await pick('auto-edit')

  // ── 窄 View(亮色):拖左侧栏分隔条只收窄 View ──
  await reloadTheme('light')
  const cardContent = () => win.evaluate(`(() => { const c = document.querySelector('.t2-chat-view .t2c-card'); const cs = getComputedStyle(c); return c.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) })()`)
  const dragBy = async (delta) => {
    const sash = await win.evaluate(`(() => {
      const view = document.querySelector('.t2-chat-view').getBoundingClientRect()
      const hit = Array.from(document.querySelectorAll('.dv-sash')).map((e) => e.getBoundingClientRect())
        .find((r) => r.height > r.width && r.height > 200 && Math.abs(r.left + r.width / 2 - view.left) < 12)
      return hit ? { x: hit.left + hit.width / 2, y: hit.top + hit.height / 2 } : null
    })()`)
    if (!sash) return false
    await win.mouse.move(sash.x, sash.y)
    await win.mouse.down()
    await win.mouse.move(sash.x + delta, sash.y, { steps: 12 })
    await win.mouse.up()
    await sleep(500)
    return true
  }
  const dragViewTo = async (lo, hi) => {
    let w = await cardContent()
    for (let i = 0; i < 6 && (w < lo || w > hi); i++) {
      const viewW = await win.evaluate(`document.querySelector('.t2-chat-view').getBoundingClientRect().width`)
      const delta = w > hi ? Math.max(w - (lo + hi) / 2, w > 700 ? viewW - 600 : 0) : -((lo + hi) / 2 - w)
      if (!(await dragBy(Math.round(delta)))) return null
      w = await cardContent()
    }
    return w
  }
  // 没拖到目标宽度 / 面板没按预期出来就报错退出,不存一张标错名字的图
  const need = (ok, what) => { if (!ok) throw new Error(`截图前提不成立:${what}`) }
  const w1 = await dragViewTo(481, 486)
  need(w1 != null && w1 >= 481 && w1 <= 486, `输入卡内容宽 ${w1} 不在 481–486`)
  await openMenu(); await hoverApproval()
  need(await win.locator('.cm-sub[data-pane="approval"]:not(.cm-sub--inline)').count() === 1, '浮出的审批面板没出来')
  await shot('narrow-1-floating-approval')
  await closeMenu()
  const w2 = await dragViewTo(340, 470)
  need(w2 != null && w2 >= 340 && w2 <= 479, `输入卡内容宽 ${w2} 不在 340–479(compact 线 480)`)
  need(await win.locator('.t2-chat-view .t2c-row[data-compact]').count() > 0, '没进 compact')
  await shot('narrow-2-pill-two-icons')
  await openMenu()
  await win.locator('.composer-menu--mode [data-approval-row]').click()
  await win.waitForSelector('.cm-sub--inline[data-pane="approval"]', { state: 'visible', timeout: 3_000 }).catch(() => {})
  need(await win.locator('.cm-sub--inline[data-pane="approval"]').count() === 1, '内联审批面板没出来')
  await shot('narrow-3-compact-inline-approval')
  return shots
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-b2shots-'))
  const userData = path.join(home, 'userData')
  const vault = path.join(home, 'vault')
  const projectDir = path.join(home, 'B2 Project')
  for (const dir of [userData, `${userData}-dev`, vault, projectDir]) fs.mkdirSync(dir, { recursive: true })
  const session = { id: SESSION_ID, title: 'B2 任务会话', summary: '', archived: false, model_id: 'm1', created_at: '2026-12-18 09:00:00', updated_at: '2026-12-18 10:00:05',
    project_path: projectDir, project_name: 'B2 Project', projectless: false, agent_config: { agentSlug: 'xyra', execMode: 'host', cwd: projectDir } }
  const stub = await startStubEngine({ agents: AGENTS, sessions: [session], messages: MESSAGES, handle: ({ path: route, url }) => {
    if (route === '/agent/runs' && url.searchParams.has('sessionId')) return { runs: [] }
  } })
  for (const dir of [userData, `${userData}-dev`]) {
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e' }), 'utf8')
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }), 'utf8')
  }
  let app
  let code = 0
  try {
    app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
    const win = await app.firstWindow()
    win.on('pageerror', (e) => console.error('[renderer pageerror]', String(e && e.stack || e).slice(0, 600)))
    const shots = await run(app, win)
    console.log(`SHOTS ${shots.length}\n${shots.join('\n')}`)
  } catch (e) {
    console.error(e)
    code = 1
  } finally {
    if (app) await app.close().catch(() => {})
    try { stub.close() } catch { /* ignore */ }
    try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  process.exit(code)
}
main().catch((e) => { console.error(e); process.exit(1) })
