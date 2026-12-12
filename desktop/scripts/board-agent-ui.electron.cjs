/**
 * Real-window check of Tangu's whiteboard tools: real compiled Electron (managed mode = the worktree's own engine),
 * real model, the real side-panel composer. Temp profile / vault / TANGU_HOME only; the model login is the dev
 * subscription file, symlinked in (as the live harness does).
 *
 *   cd tangu-agent && npm run build && cd ../desktop && npm run build
 *   node scripts/board-agent-ui.electron.cjs [--xuan-src <Forsion-Xuan dir with built assets/>] [--model codex/gpt-6-luna]
 *        [--auth ~/.forsion-dev/provider-auth.json] [--out <dir>] [--theme dark]
 *   Prefix the command with BOARD_DRAW_PROMPT=split or BOARD_DRAW_PROMPT='Your drawing request' to override the first draw.
 *
 * --xuan-src: until Genesis pins a Xuan with the agent core, plant a local build. Its manifest version must be above the
 * bundled one (builtin seeding never downgrades) and must equal the renderer banner (xuanRuntime refuses a mismatch), so
 * build a version-bumped copy (e.g. 0.2.0) rather than relabelling the manifest alone.
 *
 * Checks (tool results are read from the engine's state.db, not from the UI):
 *  1 draw: the request carries the model + board.agent; elements appear in the open canvas (mid-run shot); a board card
 *    with undo; no board_edit result says "the board changed again right after this write"
 *  split preset: assert at least two successful writes that add elements in the first turn to cover Xuan #9 (later writes land outside the viewport).
 *    Xuan 0.2.1 predates that fix, so until Genesis pins a newer one, plant a fixed build with --xuan-src.
 *  a echo: idle with the board open, the file stays byte-identical; the next board_read does not start with the
 *    "user changed" block
 *  c undo: the card's undo leaves no live element and tombstones exactly the agent's ids
 *  C right-click: 「发给 Tangu」 is the first item; clicking it attaches the quote above the side composer
 *  b real move: a mouse drag saves a moved node; the next first board_read starts with the "user changed" block naming it
 * UI polish (12-11): the first drawing lands in view (below the floating toolbar, inside the canvas); the card thumbnail
 *  is drawn at devicePixelRatio with no letterbox and keeps showing that turn after an undo / a later turn; the
 *  right-click menu has no focus outline after typing in the composer; the quote tile reads "<board> · N 个元素".
 *  The camera is read from the engine's App instance, never assumed to be (0,0) / 100 %.
 * Screenshots + evidence.json land in --out (default outputs/board-agent-ui/<stamp>).
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const ROOT = path.resolve(__dirname, '..')
const argv = process.argv.slice(2)
const opt = (name, dflt) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : dflt }
const MODEL = opt('model', 'codex/gpt-6-luna')
/** light / dark: the app's own colour-mode preference (localStorage forsion_theme_pref), set before the board opens. */
const THEME = opt('theme', '')
const AUTH = path.resolve(opt('auth', path.join(os.homedir(), '.forsion-dev', 'provider-auth.json')))
const XUAN = opt('xuan-src', '') && path.resolve(opt('xuan-src'))
const OUT = path.resolve(opt('out', path.join(ROOT, 'outputs/board-agent-ui', new Date().toISOString().replace(/[:.]/g, '-'))))
const BOARD = 'Plans/Release flow.excalidraw.md'
const DEFAULT_DRAW_PROMPT = '白板 Plans/Release flow 是空的，把发布流程画进去：写代码 → 提 PR → CI 检查 → 合并 → 发版，CI 没过回到写代码。画完看一眼版面。'
const SPLIT_DRAW_PROMPT = '白板 Plans/Release flow 是空的，请分两次写入来画发布流程：第一次 board_edit 只画「写代码 → 提 PR → CI 检查」三个节点；然后单独再调用一次 board_edit，在右边接着画「合并 → 发版 → 通知用户 → 回顾」，并加上 CI 没过回到写代码的箭头。两次写入必须是两次独立的 board_edit 调用。画完看一眼版面。'
const USER_CHANGED = 'Since your last write, the user changed this board'
const CHANGED_AGAIN = 'the board changed again right after this write'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const report = { model: MODEL, xuan: XUAN || 'bundled', checks: [], runs: [], snaps: [], screenshots: [] }
const check = (name, ok, detail) => { report.checks.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' ' + JSON.stringify(detail ?? '').slice(0, 600)}`); assert.ok(ok, name) }

function drawPrompt(env) {
  const text = env.BOARD_DRAW_PROMPT
  if (!text) return { kind: 'default', text: DEFAULT_DRAW_PROMPT }
  if (text === 'split') return { kind: 'split', text: SPLIT_DRAW_PROMPT }
  return { kind: 'custom', text }
}

async function main() {
  report.drawPrompt = drawPrompt(process.env)
  console.log(`First draw prompt: ${report.drawPrompt.kind}`)
  assert.ok(fs.existsSync(AUTH), 'model login file missing: ' + AUTH)
  const boardFile = await import(path.join(ROOT, '../tangu-agent/dist/services/boardFile.js'))
  fs.mkdirSync(OUT, { recursive: true })
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-board-agent-ui-'))
  const shared = path.join(T, 'forsion'), home = path.join(shared, 'tangu'), vault = path.join(T, 'vault')
  const workspace = path.join(T, 'workspace'), userData = path.join(T, 'userdata'), abs = path.join(vault, BOARD)
  for (const d of [home, path.dirname(abs), workspace]) fs.mkdirSync(d, { recursive: true })
  fs.symlinkSync(AUTH, path.join(shared, 'provider-auth.json'))
  if (XUAN) {
    const manifest = JSON.parse(fs.readFileSync(path.join(XUAN, 'manifest.json'), 'utf8'))
    const banner = /ForsionXuanRenderer = \{ version: "([^"]+)"/.exec(fs.readFileSync(path.join(XUAN, 'assets/renderer.js'), 'utf8').slice(0, 200))?.[1]
    assert.equal(banner, manifest.version, '--xuan-src: renderer banner and manifest version differ (rebuild after bumping)')
    const plugin = path.join(shared, 'plugins', 'forsion-xuan')
    fs.mkdirSync(plugin, { recursive: true })
    for (const f of ['manifest.json', 'main.js']) fs.copyFileSync(path.join(XUAN, f), path.join(plugin, f))
    for (const d of ['assets', 'skills']) fs.cpSync(path.join(XUAN, d), path.join(plugin, d), { recursive: true, dereference: true })
    report.xuanVersion = manifest.version
  }
  fs.writeFileSync(abs, boardFile.blankDrawing(boardFile.BLANK_SCENE_JSON))
  for (const dir of [userData, userData + '-dev']) {
    fs.mkdirSync(dir, { recursive: true })
    for (const f of ['amadeus-config.json', 'amadeus-config.dev.json']) fs.writeFileSync(path.join(dir, f), JSON.stringify({ lastVault: vault, localVault: vault }))
    // managed: only the managed engine gives new chats a host (board_edit / board_look are host tools)
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', cloudUrl: 'http://127.0.0.1:9', sandbox: 'none', browserEnabled: false, defaultWorkspaceDir: workspace, modelId: MODEL, unitHostEnabled: false }))
  }
  const env = { ...process.env }
  for (const k of ['TANGU_BACKEND_URL', 'FORSION_AMADEUS_CONFIG', 'FORSION_AMADEUS_VAULT']) delete env[k]
  Object.assign(env, { TANGU_HOME: home, FORSION_WORKSPACE_DIR: path.join(T, 'workspace-root'), FORSION_DEFAULT_CALENDAR: '', TANGU_HARNESS_QUIET: '1', TANGU_BROWSER_CDP: 'off',
    TANGU_BROWSER_EXTENSION_PORT: String(47000 + crypto.randomInt(900)), PI_CU_SOCKET_PATH: path.join(T, 'bridge.sock') })

  const sql = (q) => JSON.parse(execFileSync('sqlite3', ['-readonly', '-json', path.join(home, 'state.db'), q], { encoding: 'utf8', maxBuffer: 64 << 20 }) || '[]')
  const toolResults = (runId, name) => sql(`select seq, payload from agent_run_events where run_id='${runId}' and type='tool_result' order by seq`)
    .map((r) => JSON.parse(r.payload || '{}')).filter((p) => !name || p.name === name).map((p) => ({ name: p.name, text: typeof p.result === 'string' ? p.result : typeof p.content === 'string' ? p.content : JSON.stringify(p) }))
  const snap = (label) => {
    const src = fs.readFileSync(abs, 'utf8')
    const els = {}
    for (const e of boardFile.parseBoardScene(src)?.elements || []) els[e.id] = { type: e.type, v: e.version, del: !!e.isDeleted, x: Math.round(e.x), y: Math.round(e.y), w: Math.round(e.width ?? 0), h: Math.round(e.height ?? 0), text: typeof e.text === 'string' ? e.text : undefined }
    const s = { label, sha: crypto.createHash('sha256').update(src).digest('hex').slice(0, 12), live: Object.values(els).filter((e) => !e.del).length, els }
    report.snaps.push({ label, sha: s.sha, live: s.live })
    return s
  }
  const save = () => fs.writeFileSync(path.join(OUT, 'evidence.json'), JSON.stringify(report, null, 2))

  const app = await electron.launch({ args: ['--user-data-dir=' + userData, '--lang=zh-CN', ROOT], cwd: ROOT, env })
  let win
  const shot = async (name, locator) => { const f = path.join(OUT, name + '.png'); await (locator || win).screenshot({ path: f }); report.screenshots.push(f); return f }
  try {
    win = await app.firstWindow({ timeout: 90_000 })
    win.setDefaultTimeout(20_000)
    const errors = []
    win.on('pageerror', (e) => errors.push(String(e).slice(0, 400)))
    const runRequests = []
    win.on('request', (r) => { if (r.method() === 'POST' && /\/agent\/runs$/.test(r.url())) { try { runRequests.push(r.postDataJSON()) } catch { runRequests.push(null) } } })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 1000))
    await win.waitForSelector('.dv-groupview', { state: 'attached', timeout: 90_000 })
    check('onboarding skipped', await skipOnboarding(win))
    if (THEME) {
      // The app's own light / dark preference (themeStore persistPref), read at startup: set it, reload, confirm.
      await win.evaluate((m) => localStorage.setItem('forsion_theme_pref', m), THEME)
      await win.reload()
      await win.waitForSelector('.dv-groupview', { state: 'attached', timeout: 90_000 })
      await delay(1500)
      const mode = await win.evaluate(() => document.documentElement.classList.contains('dark') ? 'dark' : (document.querySelector('.am-app')?.getAttribute('data-mode') || document.documentElement.dataset.mode || 'light'))
      report.theme = { asked: THEME, applied: mode }
      check(`the app is in ${THEME} mode`, mode === THEME || (THEME === 'light' && mode !== 'dark'), report.theme)
    }
    // The managed engine may still be starting on a busy machine: wait for it rather than checking once.
    let cfg = await win.evaluate(() => window.tangu.getConfig())
    for (const t0 = Date.now(); cfg.backendState?.state === 'starting' && Date.now() - t0 < 90_000;) { await delay(1000); cfg = await win.evaluate(() => window.tangu.getConfig()) }
    check('managed engine ready on the temp home', cfg.mode === 'managed' && cfg.backendState?.state === 'ready' && cfg.modelId === MODEL, { mode: cfg.mode, state: cfg.backendState?.state, modelId: cfg.modelId })

    // Note space, open the board, right side chat panel (widened)
    await win.locator('.rb-space[aria-label="笔记"], .rb-space[aria-label="Note"]').first().click()
    const row = (t) => win.locator('.t2s-srow, .t2s-folder-row').filter({ has: win.getByText(t, { exact: true }) }).first()
    await row('Plans').waitFor()
    if (!(await row('Release flow.excalidraw').isVisible().catch(() => false))) await row('Plans').click()
    await row('Release flow.excalidraw').click()
    const board = win.locator('.amx-drawview:visible')
    const canvas = board.locator('canvas.interactive')
    await canvas.waitFor({ timeout: 40_000 })
    const runtime = await win.evaluate(async () => ({ version: window.ForsionXuanRenderer?.version, plugin: (await window.amadeus.listPlugins()).find((p) => p.id === 'forsion-xuan') }))
    report.runtime = { renderer: runtime.version, plugin: runtime.plugin?.version, preinstalled: runtime.plugin?.preinstalled }
    if (XUAN) check('the planted Xuan build is the one running', runtime.version === report.xuanVersion && runtime.plugin?.preinstalled === true, report.runtime)
    await win.locator('[aria-label="右侧栏"], [title="右侧栏"], [aria-label="Right sidebar"], [title="Right sidebar"]').first().click()
    const panel = win.locator('[data-chat-surface="chat-panel"]')
    await panel.locator('.t2c-ta').first().waitFor()
    const sash = await win.evaluate(() => { const p = document.querySelector('[data-chat-surface="chat-panel"]').getBoundingClientRect(); return { x: p.left - 1, y: p.top + p.height / 2 } })
    const canvasWidth = async () => (await canvas.boundingBox())?.width ?? 0
    const w0 = await canvasWidth()
    await win.mouse.move(sash.x, sash.y); await win.mouse.down(); await win.mouse.move(sash.x - 170, sash.y, { steps: 12 }); await win.mouse.up()
    // The camera fit (Xuan agentView) is computed for the canvas size at write time: let the layout settle first.
    for (const t0 = Date.now(); w0 - (await canvasWidth()) < 120 && Date.now() - t0 < 5000;) await delay(200)
    await delay(500)
    report.layout = { canvasBefore: w0, canvasAfter: await canvasWidth() }

    async function ask(msg, { midShot } = {}) {
      const startLive = snap('before:' + msg.slice(0, 16)).live
      const ta = panel.locator('.t2c-ta').first()
      await ta.click(); await win.keyboard.insertText(msg)
      const resp = win.waitForResponse((r) => /\/agent\/runs$/.test(r.url()) && r.request().method() === 'POST', { timeout: 30_000 })
      await win.keyboard.press('Enter')
      const runId = (await (await resp).json()).runId
      const req = runRequests.at(-1)
      let status, mid = null
      for (const t0 = Date.now(); Date.now() - t0 < 420_000;) {
        status = sql(`select status from agent_runs where id='${runId}'`)[0]?.status
        if (/^(done|completed|failed|error|cancelled|canceled|aborted)$/.test(status || '')) break
        if (sql(`select count(*) n from pending_approvals where run_id='${runId}'`)[0]?.n) { await shot('unexpected-approval'); throw new Error('an approval is pending; this check expects the default auto-approve mode') }
        if (midShot && !mid && snap('poll').live > startLive) { report.snaps.pop(); report.midCanvas = await canvas.boundingBox(); mid = await shot(midShot) } else if (midShot && !mid) report.snaps.pop()
        await delay(600)
      }
      await delay(1500)
      const run = { runId, msg, status, model: req?.model_id, caps: req?.client_capabilities, tools: toolResults(runId).map((t) => ({ name: t.name, head: t.text.slice(0, 300) })) }
      report.runs.push(run); save()
      check(`run "${msg.slice(0, 16)}…" finished with ${MODEL} and board.agent declared`, status === 'done' && req?.model_id === MODEL && req?.client_capabilities?.includes('board.agent'), { status, model: req?.model_id })
      return { ...run, mid }
    }
    const firstRead = (runId) => toolResults(runId, 'board_read')[0]?.text ?? ''
    const noEcho = (runId) => !toolResults(runId, 'board_edit').some((t) => t.text.includes(CHANGED_AGAIN))
    // The open board's camera, from the engine's App instance (React fiber above the canvas root): an agent write may fit
    // the view to new content (Xuan agentView.ts), so nothing below assumes the fresh board's (0,0) / 100 %.
    const camera = () => board.evaluate((el) => {
      const root = el.querySelector('.excalidraw')
      const key = root && Object.keys(root).find((k) => k.startsWith('__reactFiber$'))
      for (let f = key ? root[key] : null; f; f = f.return) {
        const st = f.stateNode?.state
        if (st && typeof st.scrollX === 'number' && typeof st.zoom?.value === 'number') return { scrollX: st.scrollX, scrollY: st.scrollY, zoom: st.zoom.value }
      }
      return null
    })
    const toScreen = (cam, cbox, x, y) => ({ x: cbox.x + (x + cam.scrollX) * cam.zoom, y: cbox.y + (y + cam.scrollY) * cam.zoom })
    const thumbOf = async (c) => {
      const img = c.locator('img.board-card-thumb')
      await img.waitFor()
      await img.evaluate((i) => i.decode().catch(() => {}))
      return img.evaluate((i) => ({ state: i.dataset.thumbState, nw: i.naturalWidth, nh: i.naturalHeight, cw: i.clientWidth, ch: i.clientHeight, dpr: devicePixelRatio,
        paper: getComputedStyle(i).backgroundColor, now: !!i.parentElement.querySelector('.board-card-now'), len: i.src.length }))
    }

    // 1 draw
    const r1 = await ask(report.drawPrompt.text, { midShot: 'live-board-mid-run' })
    const s1 = snap('after-draw')
    check('the drawing appeared in the open canvas during the run', !!r1.mid && s1.live >= 6, { live: s1.live })
    check('board_edit wrote and no echo note', toolResults(r1.runId, 'board_edit').some((t) => t.text.startsWith('Board "')) && noEcho(r1.runId))
    if (report.drawPrompt.kind === 'split') {
      // Count only writes that added elements: a second write that merely restyles would not put new content off-screen.
      const writes = toolResults(r1.runId, 'board_edit').filter((t) => /^Board "[^"]*": [1-9]\d* added/.test(t.text)).length
      check('split preset: the first turn added elements with board_edit at least twice', writes >= 2, {
        hint: '未覆盖多次写入', writes, tools: r1.tools.map((t) => t.name),
      })
    }
    const card = panel.locator('[data-board-card]').first()
    await card.getByRole('button', { name: /撤销这次修改|Undo this change/ }).waitFor()
    await shot('chat-card-window'); await shot('card', card)
    // 1b the drawing lands in view: shapes (arrows / lines left out: their x/width do not bound their points) below the
    // floating toolbar and inside the canvas
    const cam1 = await camera()
    const cbox = await canvas.boundingBox()
    const shapes = Object.values(s1.els).filter((e) => !e.del && !/arrow|line/.test(e.type))
    const tl = cam1 && toScreen(cam1, cbox, Math.min(...shapes.map((e) => e.x)), Math.min(...shapes.map((e) => e.y)))
    const br = cam1 && toScreen(cam1, cbox, Math.max(...shapes.map((e) => e.x + e.w)), Math.max(...shapes.map((e) => e.y + e.h)))
    const toolbarBottom = await board.evaluate((el) => Math.max(0, ...[...el.querySelectorAll('.App-menu_top > *')].map((n) => n.getBoundingClientRect()).filter((r) => r.height).map((r) => r.bottom)))
    report.view1 = { cam1, tl, br, toolbarBottom, cbox }
    check('the new drawing lands in view: below the toolbar, inside the canvas', !!cam1 && tl.y >= toolbarBottom && tl.x >= cbox.x && br.x <= cbox.x + cbox.width && br.y <= cbox.y + cbox.height, report.view1)
    // 1c card thumbnail: this turn, sharp at devicePixelRatio, box follows the picture's aspect (or paper fills the rest)
    const th1 = await thumbOf(card)
    report.thumb1 = th1
    const aspectOk = Math.abs(th1.cw / th1.ch - th1.nw / th1.nh) <= 0.03 * (th1.nw / th1.nh)
    check('card thumbnail: this turn, drawn at devicePixelRatio, no grey letterbox', th1.state === 'turn' && !th1.now
      && (th1.nw >= th1.cw * th1.dpr * 0.9 || th1.nh >= th1.ch * th1.dpr * 0.9) && (aspectOk || !/rgba\(0, 0, 0, 0\)|transparent/.test(th1.paper)), th1)

    // a canvas echo: idle, then ask again
    await delay(5000)
    check('idle with the board open: file byte-identical', snap('idle').sha === s1.sha)
    const r2 = await ask('再读一下白板，现在有几个节点？')
    check('board_read after idle has no "user changed" block', firstRead(r2.runId).startsWith('Board "') && !firstRead(r2.runId).startsWith(USER_CHANGED), firstRead(r2.runId).slice(0, 200))

    // c undo
    const pre = snap('before-undo')
    await card.getByRole('button', { name: /撤销这次修改|Undo this change/ }).click()
    let post = pre
    for (const t0 = Date.now(); post.sha === pre.sha && Date.now() - t0 < 15_000;) { await delay(400); post = snap('poll'); report.snaps.pop() }
    post = snap('after-undo')
    const tomb = Object.keys(pre.els).every((id) => post.els[id]?.del) && Object.keys(post.els).length === Object.keys(pre.els).length
    check('undo leaves no live element and tombstones exactly the agent ids', post.live === 0 && tomb, { live: post.live })
    await card.getByText(/已撤销|Undone/).first().waitFor()
    await delay(2500) // past the thumbnail's 1.2 s redraw throttle
    const thU = await thumbOf(card)
    check('after the undo the card still shows that turn\'s drawing', thU.state === 'turn' && !thU.now && thU.nw === th1.nw && thU.nh === th1.nh && thU.len === th1.len, thU)
    await shot('card-undone', card)

    // redraw for C and b
    const r3 = await ask('再把发布流程重新画进白板 Plans/Release flow：写代码 → 提 PR → CI 检查 → 合并 → 发版，CI 没过回到写代码。画完看一眼版面。')
    check('redraw: no echo note', noEcho(r3.runId))
    const s3 = snap('after-redraw')
    check('redraw: drawing back', s3.live >= 6, { live: s3.live })
    await delay(2500)
    const th3 = await thumbOf(card)
    check('a later turn does not change the first card\'s thumbnail', th3.state === 'turn' && th3.nw === th1.nw && th3.nh === th1.nh && th3.len === th1.len, th3)

    // Bring a node to a known spot: a plain wheel pans the content by -delta screen px at any zoom.
    const box = await canvas.boundingBox()
    const nodes = Object.entries(s3.els).filter(([, e]) => !e.del && /rectangle|diamond|ellipse/.test(e.type)).sort((a, b) => a[1].x - b[1].x)
    const [targetId, target] = nodes[Math.min(1, nodes.length - 1)] // second node: clear of the hamburger button
    const want = { x: box.width * 0.45, y: box.height * 0.5 }
    const cur = toScreen(await camera(), box, target.x + target.w / 2, target.y + target.h / 2)
    await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await win.mouse.wheel(cur.x - (box.x + want.x), cur.y - (box.y + want.y))
    await delay(600)
    check('panning does not touch the file', snap('after-pan').sha === s3.sha)
    const at = toScreen(await camera(), box, target.x + target.w / 2, target.y + target.h / 2)

    // C right-click → 发给 Tangu → quote above the composer
    await win.mouse.click(at.x, at.y, { button: 'right' })
    const menu = win.locator('.context-menu-popover:not([data-amx-exit])').first()
    await menu.waitFor()
    const first = await menu.locator('li').first().getAttribute('data-testid')
    await shot('right-click')
    // The composer was the last thing typed in (keyboard modality): the engine focuses the menu's wrapper on open, which
    // then matches :focus-visible. No outline on the wrapper / list, nor on whatever inside the menu holds focus.
    const ring = await win.evaluate(() => {
      const pop = document.querySelector('.context-menu-popover:not([data-amx-exit])')
      const st = (el) => {
        if (!el) return null
        const c = getComputedStyle(el)
        return { tag: el.tagName, cls: String(el.className).slice(0, 80), outline: `${c.outlineStyle} ${c.outlineWidth} ${c.outlineColor}`, shadow: c.boxShadow.slice(0, 120), fv: el.matches(':focus-visible') }
      }
      return { active: st(document.activeElement), activeInMenu: !!pop?.contains(document.activeElement), popover: st(pop), ul: st(pop?.querySelector('ul.context-menu')) }
    })
    report.menuFocus = ring
    const ringed = (x) => !!x && !/^none /.test(x.outline) && !/ 0px /.test(x.outline)
    check('the right-click menu has no focus outline', !ringed(ring.popover) && !ringed(ring.ul) && !(ring.activeInMenu && ringed(ring.active)), ring)
    // Negative control: without amadeus-host.css's `.amx-draw .excalidraw .popover:focus-visible` rule the same focused
    // wrapper gets the browser's auto ring back (the `outline: revert` rule above it); put the rule back afterwards.
    const control = await win.evaluate(() => {
      const pop = document.querySelector('.context-menu-popover:not([data-amx-exit])')
      for (const sheet of document.styleSheets) {
        let rules
        try { rules = sheet.cssRules } catch { continue }
        for (let i = 0; i < rules.length; i++) {
          if (rules[i].selectorText !== '.amx-draw .excalidraw .popover:focus-visible') continue
          const text = rules[i].cssText
          sheet.deleteRule(i)
          const without = getComputedStyle(pop).outlineStyle
          sheet.insertRule(text, i)
          return { without, with: getComputedStyle(pop).outlineStyle, focused: document.activeElement === pop }
        }
      }
      return null
    })
    report.menuFocusControl = control
    check('negative control: removing the rule brings the auto ring back on the focused menu', !!control && control.focused && control.without === 'auto' && control.with === 'none', control)
    check('「发给 Tangu」 is the first context menu item', first === 'sendToAgent', first)
    await menu.locator('li[data-testid="sendToAgent"] button').click()
    const tile = panel.locator('.att-tile--quote').filter({ hasText: 'Release flow' }).first()
    await tile.waitFor()
    const tileText = (await tile.innerText()).replace(/\s+/g, ' ')
    await shot('quote')
    check('the quote tile reads "<board> · N 个元素 · 白板选区"', /Release flow · 1 个元素/.test(tileText) && tileText.includes('白板选区') && !tileText.includes('[['), tileText)
    await tile.locator('.att-tile-open').click()
    const preview = win.locator('.dialog.quote-preview')
    const quoteText = await preview.innerText()
    check('the quote itself (what the model gets) names the board and the node', quoteText.includes('Release flow') && quoteText.includes(targetId), quoteText.slice(0, 200))
    await win.keyboard.press('Escape'); await preview.waitFor({ state: 'detached' })
    await tile.hover(); await tile.getByRole('button', { name: /移除|Remove/ }).click()

    // b real user move
    await win.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.85) // empty: clear selection
    const before = snap('before-drag')
    await win.mouse.move(at.x, at.y); await win.mouse.down()
    for (let i = 1; i <= 12; i++) { await win.mouse.move(at.x - i * 3, at.y + i * 12); await delay(20) }
    await win.mouse.up()
    let moved = before
    for (const t0 = Date.now(); moved.sha === before.sha && Date.now() - t0 < 15_000;) { await delay(400); moved = snap('poll'); report.snaps.pop() }
    moved = snap('after-drag')
    check('the mouse drag saved a moved node', moved.els[targetId] && (moved.els[targetId].x !== target.x || moved.els[targetId].y !== target.y), moved.els[targetId])
    await shot('user-moved-node')
    const r4 = await ask('我刚挪了一个框，你看到了吗？')
    const read4 = firstRead(r4.runId)
    check('the first board_read after the move starts with the "user changed" block naming it', read4.startsWith(USER_CHANGED) && new RegExp('moved ' + targetId).test(read4), read4.slice(0, 300))
    await shot('user-moved-answer')
    check('no renderer errors', errors.length === 0, errors)

    // After a reload nothing of this session's per-turn scenes is left: the first card (whose turn the board has long
    // moved past) shows the board as it is now, marked as such. The app reopens on Home; "continue" on the Tangu tile
    // opens the conversation in the main area, which is also the wide card layout (WebCard container over 680 px).
    await win.reload()
    await win.waitForSelector('.dv-groupview', { state: 'attached', timeout: 90_000 })
    const resume = win.getByText(/继续：|Continue:/).first()
    const title = (await resume.innerText()).replace(/^.*?(继续：|Continue:)\s*/, '').trim()
    await resume.click() // opens the Tangu space (on a new chat); the conversation is in its sidebar under its title
    await win.getByText(title, { exact: true }).first().click()
    const card2 = win.locator('[data-board-card]').first()
    await card2.waitFor({ timeout: 60_000 })
    await card2.scrollIntoViewIfNeeded()
    await delay(1500)
    const thR = await thumbOf(card2)
    report.thumbAfterReload = { ...thR, cardWidth: await card2.evaluate((c) => c.getBoundingClientRect().width) }
    await shot('card-after-reload-wide', card2)
    check('after a reload the first card is marked "现在的样子"', thR.state === 'now' && thR.now && await card2.locator('.board-card-now').isVisible(), report.thumbAfterReload)
    console.log('PASS board agent UI; screenshots + evidence in', OUT)
  } catch (e) {
    if (win) await shot('failure').catch(() => {})
    throw e
  } finally {
    save()
    await app.close().catch(() => {})
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
