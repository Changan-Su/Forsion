/** Real Electron Mini Panel contract: isolated backend/vault/plugins and real window geometry.
 * npm run build && npm run check:minicard. No physical input is sent to other applications. */
const fs = require('fs'), os = require('os'), path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const ROOT = path.resolve(__dirname, '..'), temp = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-mini-panel-'))
const shots = path.join(temp, 'screenshots'), results = []
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
function check(name, ok, detail = '') { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`) }
// Windows can finish closing the target before Playwright receives the click
// acknowledgement. Require the button's IPC and a clean close of that exact window.
async function closeMini(app, page) {
  const target = await app.browserWindow(page)
  const trace = await target.evaluateHandle((w) => {
    const state = { requested: false, closed: false, crashed: false }
    w.webContents.ipc.once('window:closeSelf', () => { state.requested = true })
    w.webContents.once('render-process-gone', () => { state.crashed = true })
    w.once('closed', () => { state.closed = true })
    return state
  })
  try {
    let earlyClose
    try {
      await page.getByRole('button', { name: '关闭 Mini Panel', exact: true }).click()
    } catch (e) {
      if (!e.message.includes('Target page, context or browser has been closed')) throw e
      earlyClose = e
    }
    let state = await trace.jsonValue()
    for (let i = 0; i < 100 && (!page.isClosed() || !state.closed); i++) {
      await pause(50)
      state = await trace.jsonValue()
    }
    if (!state.requested || !state.closed || state.crashed || !page.isClosed()) {
      throw new Error(`Mini did not close cleanly through its button: ${JSON.stringify(state)}`, { cause: earlyClose })
    }
  } finally {
    await trace.dispose()
    await target.dispose()
  }
}
async function main() {
  const userData = path.join(temp, 'userdata'), vault = path.join(temp, 'vault'), probe = path.join(temp, 'plugins', 'mini-probe')
  for (const dir of [userData, userData + '-dev', vault, shots, path.join(probe, 'spaces', 'mini-probe')]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(userData + '-dev', 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault }))
  const note = path.join(vault, 'Mini note.md')
  fs.writeFileSync(note, '# Mini note\n\nA compact panel keeps the current task close.\n\n- [ ] Review Mini Panel @2026-09-07\n')
  fs.writeFileSync(path.join(probe, 'manifest.json'), JSON.stringify({ id: 'mini-probe', name: 'Mini probe', version: '1.0.0', minAppVersion: '0.0.1' }))
  fs.writeFileSync(path.join(probe, 'main.js'), `
    window.__miniProbe = { mounts: 0, disposes: 0 };
    for (const id of ['full', 'mini']) ctx.registerView({ id, title: 'Mini probe', mount(el, view) {
      window.__miniProbe.mounts++; if (id === 'mini') window.__miniProbe.oldView = view;
      const content = document.createElement('div'); content.className = 'mini-probe-' + id;
      const render = () => content.textContent = 'Item: ' + (view.getParams().itemId || 'none');
      const button = document.createElement('button'); button.textContent = 'Choose item 42'; button.onclick = () => view.setParams({ itemId: '42' });
      el.append(content, button);
      if (id === 'full') { const direct = document.createElement('button'); direct.textContent = 'Open direct Mini'; direct.onclick = () => ctx.openMiniPanel?.('mini', { title: 'Direct Mini', params: { itemId: '99' }, mainViewId: 'full' }); el.appendChild(direct); }
      render(); const off = view.onParamsChanged(render);
      return () => { off(); window.__miniProbe.disposes++; };
    } });`)
  fs.writeFileSync(path.join(probe, 'spaces', 'mini-probe', 'space.json'), JSON.stringify({ id: 'mini-probe', name: { zh: 'Mini 探针', en: 'Mini probe' }, layout: { main: [{ type: 'plugin:mini-probe:full' }] },
    mini: { view: { type: 'plugin:mini-probe:mini', params: { itemId: '7' } }, mainView: { type: 'plugin:mini-probe:full' } } }))
  const session = (id) => ({ id, title: id, created_at: '2026-09-07T00:00:00Z', updated_at: '2026-09-07T00:00:00Z', agent_config: { execMode: 'host' } })
  const stub = await startStubEngine({ sessions: ['mini-first', 'mini-latest', 'mini-nav-a', 'mini-nav-b'].map(session) })
  fs.writeFileSync(path.join(userData + '-dev', 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'mini-test-token' }))
  let app, mini
  try {
    app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT], cwd: ROOT,
      env: { ...process.env, TANGU_HOME: temp, TANGU_BACKEND_URL: stub.url, PI_CU_SOCKET_PATH: path.join(temp, 'bridge.sock'), PI_COMPUTER_USE_WINDOWS_HELPER_PATH: path.join(temp, 'windows-bridge.exe') } })
    const actualUserData = await app.evaluate(({ app }) => app.getPath('userData'))
    if (fs.realpathSync(actualUserData) !== fs.realpathSync(userData + '-dev')) throw new Error('Unexpected userData: ' + actualUserData)
    const win = await app.firstWindow(), errors = []
    win.on('pageerror', (e) => errors.push(`main: ${e.message}`))
    await win.waitForSelector('.dv-groupview', { timeout: 30000, state: 'attached' })
    check('main window left onboarding', await skipOnboarding(win))
    // 11-07 Mini 多开(LCL 表面规范第二期):两条会话各开一扇,同一实体再开才复用(细节见 check:minimulti)。
    // 这份台架往下只跟 mini-latest 那一扇走,mini-first 那扇看过就关掉。
    const miniPages = () => app.windows().filter((w) => !w.isClosed() && w.url().includes('window=mini'))
    const miniWith = async (selector) => {
      for (let i = 0; i < 300; i++) {
        for (const w of miniPages()) if (await w.locator(selector).count().catch(() => 0)) return w
        await pause(100)
      }
      throw new Error(`no Mini shows ${selector}`)
    }
    await win.evaluate(() => { window.tangu.openMini({ sessionId: 'mini-first' }); window.tangu.openMini({ sessionId: 'mini-latest' }) })
    mini = await miniWith('.mini-tangu [data-session-id="mini-latest"]')
    mini.on('pageerror', (e) => errors.push(`mini: ${e.message}`))
    const firstMini = await miniWith('.mini-tangu [data-session-id="mini-first"]')
    check('two sessions open side by side, each in its own Mini', miniPages().length === 2 && firstMini !== mini)
    await closeMini(app, firstMini)
    check('independent of mobile UI', !mini.url().includes('ui=mobile'))
    check('Mini window never mounts the Forsion startup splash', await mini.locator('#tangu-splash').count() === 0)
    await mini.waitForTimeout(500)
    const geo = await mini.evaluate(() => {
      const root = document.querySelector('.mini-card-shell'), bar = document.querySelector('.mini-card-chrome')
      return { overflow: root.scrollWidth - root.clientWidth, height: bar.getBoundingClientRect().height,
        caps: bar.querySelectorAll('.mini-card-cap').length, ownBar: document.querySelectorAll('.mini-tangu .mini-native-bar').length,
        streamTop: root.querySelector('.t2-stream')?.getBoundingClientRect().top - root.getBoundingClientRect().top,
        chatHeadRows: root.querySelectorAll('.t2-chat-col > .lcl-viewhead').length, picker: bar.querySelector('.mini-card-picker')?.textContent,
        old: document.querySelectorAll('.mb-drawer,.mb-topbar,.mb-sheet,.mini-card-tab-count').length, actions: bar.querySelectorAll('.mini-card-action').length,
        emptyBottom: document.querySelector('.t2-empty')?.getBoundingClientRect().bottom, composerTop: document.querySelector('.composer-anchor')?.getBoundingClientRect().top }
    })
    // 10-17 方案 A:顶栏浮成两颗胶囊(左 Space ▾ │ 会话 ▾,右 新会话 · 主面板 · 关闭),视图不再自带一条栏,对话从胶囊底下滚过
    check('floating capsule header: two caps, search/new/main/close, session picker inside', geo.caps === 2 && geo.actions === 4 && geo.ownBar === 0 && geo.picker === 'mini-latest' && geo.old === 0, JSON.stringify(geo))
    check('chat scrolls under the capsules (stream starts at the card top without a second heading)', geo.streamTop === 0 && geo.chatHeadRows === 0 && geo.height < 50, JSON.stringify(geo))
    check('no overflow or composer overlap', geo.overflow === 0 && geo.emptyBottom <= geo.composerTop)
    await mini.screenshot({ path: path.join(shots, 'tangu-light.png') })
    stub.script([{ type: 'token', payload: { delta: 'Mini message received.' } }])
    await mini.locator('.t2c-ta').fill('Hello from Mini')
    await mini.locator('.t2c-ta').press('Enter')
    await mini.getByText('Mini message received.', { exact: true }).waitFor()
    check('Tangu sends to selected session and streams reply', stub.seen.runs.some((r) => r.sessionId === 'mini-latest' && r.message === 'Hello from Mini'))
    await mini.screenshot({ path: path.join(shots, 'tangu-reply.png') })
    // 12-04:对话 Space 的 Mini 那一格(mini-tangu)里点会话链接 = 就地换过去,并进这一格的前进后退(此前只有直开的 chat 有)
    stub.script([{ type: 'token', payload: { delta: 'See [[session:mini-tangu-b|Other Mini session]].' } }])
    await mini.locator('.t2c-ta').fill('Which other session?')
    await mini.locator('.t2c-ta').press('Enter')
    await mini.locator('.wikilink', { hasText: 'Other Mini session' }).click()
    await mini.locator('.mini-tangu [data-session-id="mini-tangu-b"]').waitFor()
    const tangoBack = mini.locator('.mini-card-chat-navigation [data-press="back"]')
    check('Tangu Mini: a session link switches in place and offers Back', await tangoBack.isEnabled().catch(() => false) && await mini.locator('.mini-tangu').count() === 1)
    await tangoBack.click()
    await mini.locator('.mini-tangu [data-session-id="mini-latest"]').waitFor()
    await mini.locator('.mini-card-chat-navigation [data-press="forward"]').click()
    await mini.locator('.mini-tangu [data-session-id="mini-tangu-b"]').waitFor()
    await mini.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+BracketLeft' : 'Control+Shift+BracketLeft')
    await mini.locator('.mini-tangu [data-session-id="mini-latest"]').waitFor()
    const tangoPicker = await mini.locator('.mini-card-picker').textContent()
    check('Tangu Mini: Back / Forward / hotkey restore sessions inside the Mini chat view, picker follows', await mini.locator('.mini-tangu').count() === 1 && tangoPicker === 'mini-latest', tangoPicker)
    await mini.screenshot({ path: path.join(shots, 'tangu-mini-history.png') })
    await mini.getByRole('button', { name: '在主面板显示', exact: true }).click()
    await win.waitForSelector('[data-chat-surface="chat"][data-session-id="mini-latest"]')
    check('main panel receives exact session', true)
    const switchTo = async (name) => { await mini.locator('.mini-card-space').click(); await mini.locator('.mini-card-popover').getByRole('button', { name, exact: true }).click() }
    await mini.locator('.mini-card-space').click()
    const labels = await mini.locator('.mini-card-popover .mini-card-row:not(.mini-card-row-duplicate)').allTextContents()
    check('only adapted native and plugin Spaces', labels.length === 4 && labels.includes('Tangu') && labels.some(x => /^(Amadeus|笔记)$/.test(x)) && labels.includes('ToDo List') && !labels.includes('待办') && labels.includes('Mini 探针'), JSON.stringify(labels))
    await mini.screenshot({ path: path.join(shots, 'spaces.png') }); await mini.keyboard.press('Escape')
    await switchTo('ToDo List')
    await mini.locator('.mini-card-shell[data-space="calendar"] .mini-todo .amx-todo').waitFor()
    check('Calendar owns the single Mini task renderer', true)
    await switchTo(labels.find((x) => /Amadeus|笔记/.test(x)))
    await mini.getByRole('button', { name: '选择笔记', exact: true }).click()
    await mini.locator('.mini-card-popover--picker').getByRole('button', { name: 'Mini note', exact: true }).click()
    await mini.waitForSelector('.mini-amadeus .amx-pane', { timeout: 30000 }); await mini.waitForTimeout(1200)
    check('dedicated Amadeus picker restores vault', await mini.locator('.mini-amadeus .amx-pane').count() === 1)
    check('no full-workspace Amadeus chrome', await mini.locator('.mini-amadeus .amx-toolbar,.mini-amadeus .amx-title-actions,.mini-amadeus .amx-props').count() === 0)
    await mini.screenshot({ path: path.join(shots, 'amadeus-light.png') })
    // 11-03:Mini 窗的文件搜索 = 主窗那份快速查找。胶囊上的搜索钮与 ⌘P 都能叫出来,面板不溢出卡片,选中的笔记就地在 Mini 里开。
    await mini.getByRole('button', { name: '搜索文件', exact: true }).click()
    await mini.locator('.amx-qf-input').waitFor()
    await mini.keyboard.type('Mini')
    await mini.locator('.amx-qf-row', { hasText: 'Mini note' }).first().waitFor()
    const card = await mini.locator('.mini-card-shell').boundingBox()
    const qf = await mini.locator('.amx-qf').boundingBox()
    check('Mini search: capsule button opens quick find inside the card', qf.x >= card.x && qf.x + qf.width <= card.x + card.width
      && qf.y >= card.y + 40 && qf.y + qf.height <= card.y + card.height, JSON.stringify({ card, qf }))
    const row = await mini.locator('.amx-qf-row', { hasText: 'Mini note' }).first().boundingBox()
    check('Mini search: the preview never covers the list of matches', row.width >= qf.width / 2
      && row.x >= qf.x && row.x + row.width <= qf.x + qf.width && !await mini.locator('.amx-qf-preview').isVisible(), JSON.stringify(row))
    await mini.screenshot({ path: path.join(shots, 'amadeus-search.png'), clip: card })
    await mini.keyboard.press('Enter')
    await mini.waitForTimeout(800)
    check('Mini search: picking a note opens it in Mini, panel closes', await mini.locator('.amx-qf').count() === 0 && await mini.locator('.mini-amadeus .amx-pane').count() === 1)
    await mini.keyboard.press(process.platform === 'darwin' ? 'Meta+P' : 'Control+P')
    check('Mini search: Mod+P opens it too', await mini.locator('.amx-qf-input').isVisible().catch(() => false))
    await mini.keyboard.press('Escape')
    await mini.waitForTimeout(200)
    await mini.getByRole('button', { name: '在主面板显示', exact: true }).click()
    await win.waitForFunction(() => [...document.querySelectorAll('.amx-pane')].some((el) => el.textContent.includes('A compact panel')))
    check('main panel receives same note', true)
    await switchTo('ToDo List')
    const todo = mini.getByRole('checkbox', { name: 'Review Mini Panel', exact: true })
    await todo.waitFor({ timeout: 30000 }); await todo.check()
    for (let i = 0; i < 60 && !/^[-*+] \[x\] Review/m.test(fs.readFileSync(note, 'utf8')); i++) await pause(50)
    check('ToDo completion writes original note', /^[-*+] \[x\] Review/m.test(fs.readFileSync(note, 'utf8')))
    await mini.screenshot({ path: path.join(shots, 'todo-light.png') })
    await switchTo('Mini 探针'); await mini.getByRole('button', { name: 'Choose item 42', exact: true }).click()
    await mini.waitForFunction(() => document.querySelector('.mini-probe-mini')?.textContent === 'Item: 42')
    check('plugin params change without remount', await mini.evaluate(() => window.__miniProbe.mounts === 1))
    // 12-04 起任何视图有两条以上历史就露前进后退(非对话视图的内容让到胶囊下面)。插件 Mini 眼下换条目不记出第二条历史、
    // 不露胶囊;哪天记了,胶囊也不能压住插件内容。
    const probeNav = await mini.evaluate(() => { const cap = document.querySelector('.mini-card-chat-navigation'), body = document.querySelector('.mini-probe-mini')
      return { cap: !!cap, overlap: cap && body ? Math.round(cap.getBoundingClientRect().bottom - body.getBoundingClientRect().top) : null } })
    check('plugin Mini: a Back/Forward capsule, if shown, never covers the plugin content', !probeNav.cap || (probeNav.overlap ?? 1) <= 0, JSON.stringify(probeNav))
    await mini.screenshot({ path: path.join(shots, 'plugin-history.png') })
    // Mini 与主窗同源共享「最近使用」:紧凑适配器进去 = 主窗启动器把它开进主区(09-16 单列壳记账补丁的 Codex 评审)
    check('compact plugin view stays out of shared recents', await mini.evaluate(() => !JSON.parse(localStorage.getItem('forsion_tangu_recent_views') || '[]').some((i) => i.key.startsWith('view:plugin:mini-probe:mini'))))
    await mini.getByRole('button', { name: '在主面板显示', exact: true }).click()
    await win.waitForFunction(() => document.querySelector('.mini-probe-full')?.textContent === 'Item: 42')
    check('plugin handoff preserves entity params', true)
    // 多开:插件直开的视图是另一个实体,开在自己那一扇里,不顶掉这扇 Space 卡片
    await win.getByRole('button', { name: 'Open direct Mini', exact: true }).click()
    const direct = await miniWith('.mini-card-shell[data-space="direct"]')
    await direct.waitForFunction(() => document.querySelector('.mini-probe-mini')?.textContent === 'Item: 99')
    check('plugin can open a direct Mini without a Space, in its own window', direct !== mini
      && await direct.locator('.mini-card-space', { hasText: 'Direct Mini' }).count() === 1 && await mini.locator('.mini-probe-mini').textContent() === 'Item: 42')
    await closeMini(app, direct)
    await switchTo('ToDo List')
    check('plugin disposal revokes context', await mini.evaluate(() => { try { window.__miniProbe.oldView.setParams({ itemId: 'stale' }); return false } catch { return window.__miniProbe.disposes === 1 } }))
    await switchTo('Mini 探针')
    await win.evaluate(() => localStorage.setItem('amadeus.plugins.disabled', JSON.stringify(['mini-probe', 'uninstalled-plugin'])))
    await mini.waitForSelector('.mini-card-shell[data-space="tangu"]')
    await mini.locator('.mini-card-space').click()
    const afterDisable = await mini.locator('.mini-card-popover .mini-card-row:not(.mini-card-row-duplicate)').allTextContents()
    check('disabling in main removes the active Mini plugin', afterDisable.length === 3 && afterDisable.includes('ToDo List') && !afterDisable.includes('待办') && !afterDisable.includes('Mini 探针'), JSON.stringify(afterDisable))
    check('cross-window sync preserves other disabled IDs', await mini.evaluate(() => JSON.parse(localStorage.getItem('amadeus.plugins.disabled')).includes('uninstalled-plugin')))
    await mini.keyboard.press('Escape')
    await win.evaluate(() => localStorage.setItem('amadeus.plugins.disabled', JSON.stringify(['uninstalled-plugin'])))
    await mini.locator('.mini-card-space').click()
    await mini.locator('.mini-card-popover').getByRole('button', { name: 'Mini 探针', exact: true }).waitFor()
    check('reenabling restores the Mini adapter without reload', true)
    await mini.keyboard.press('Escape')
    // 多开:窗里换到的 Space 报给主进程,重载回到现在显示的这个(不是最初打开的会话)
    await switchTo('ToDo List'); await pause(300)
    await mini.evaluate(() => localStorage.setItem('forsion_theme_pref', 'dark'))
    await mini.reload()
    await mini.waitForSelector('.mini-card-shell[data-space="calendar"]')
    await switchTo('ToDo List')
    await mini.waitForSelector('.mini-todo .amx-todo')
    await mini.waitForTimeout(500)
    check('dark theme survives Mini reload', await mini.evaluate(() => document.documentElement.dataset.mode === 'dark'))
    await mini.screenshot({ path: path.join(shots, 'todo-dark.png') })
    await switchTo('Amadeus')
    await mini.getByRole('button', { name: '新建笔记', exact: true }).click()
    const title = mini.locator('.mini-amadeus .amx-title-input')
    await title.waitFor(); await title.fill('Mini capture'); await title.press('Enter')
    await mini.waitForSelector('.mini-amadeus [data-unified-path="Mini capture.md"]')
    await mini.locator('.mini-amadeus .ProseMirror[contenteditable="true"]').fill('Captured in Mini')
    await mini.getByRole('button', { name: '在主面板显示', exact: true }).click()
    await win.waitForFunction(() => [...document.querySelectorAll('.amx-pane')].some((el) => el.textContent.includes('Captured in Mini')))
    check('new note rename/edit is flushed before main-panel handoff', fs.readFileSync(path.join(vault, 'Mini capture.md'), 'utf8').includes('Captured in Mini'))
    await mini.screenshot({ path: path.join(shots, 'new-note-dark.png') })

    await app.evaluate(({ screen, BrowserWindow }) => {
      // This section isolates the manual window's own behavior; mini-auto.check.cjs covers real cross-process OS focus.
      globalThis.__miniOriginalFocusedWindow = BrowserWindow.getFocusedWindow
      BrowserWindow.getFocusedWindow = () => null
      const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('window=mini'))
      const area = screen.getDisplayMatching(w.getBounds()).workArea
      w.setContentBounds({ ...w.getContentBounds(), x: area.x + 40, y: area.y + 40 })
      globalThis.__miniCursor = { x: w.getBounds().x - 20, y: area.y + 220 }; screen.getCursorScreenPoint = () => ({ ...globalThis.__miniCursor }) // 同真接口:每次一个新对象
      globalThis.__miniIgnore = []; const set = w.setIgnoreMouseEvents.bind(w)
      w.setIgnoreMouseEvents = (v) => { globalThis.__miniIgnore.push(v); set(v) }
    })
    const bounds = async () => {
      const rect = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('window=mini')).getContentBounds())
      if (process.platform !== 'win32') return rect
      const card = await mini.evaluate(() => {
        const shell = document.querySelector('.mini-card-shell')
        return shell.style.width ? shell.getBoundingClientRect().toJSON() : null
      })
      return card ? { x: rect.x + Math.round(card.x), y: rect.y + Math.round(card.y), width: Math.round(card.width), height: Math.round(card.height) } : rect
    }
    const lastIgnore = () => app.evaluate(() => globalThis.__miniIgnore.at(-1))
    const parked = await bounds()
    // Following belongs to a live chat run. A foreground signal alone must not claim the Mini.
    const runId = 'mini-foreground-probe'
    const signalTime = Date.now()
    const signal = { v: 1, runId, active: true, updatedAt: signalTime, expiresAt: signalTime + 2500, helperPid: process.pid }
    const signalPath = path.join(temp, 'foreground.json')
    fs.writeFileSync(signalPath, JSON.stringify(signal))
    await win.evaluate(id => window.tangu.reportComputerUseChat('start', 'mini-latest', id), runId)
    await pause(500)
    check('foreground Computer Use leaves Mini where the user put it', JSON.stringify(parked) === JSON.stringify(await bounds()))
    const canFollow = process.platform === 'darwin' || process.platform === 'win32'
    check('clicks pass through only on platforms with foreground following', canFollow ? await lastIgnore() === true : await lastIgnore() === undefined)
    await app.evaluate((_, b) => { globalThis.__miniCursor = { x: b.x + 100, y: b.y + 20 } }, parked); await pause(200)
    check('the card is grabbable under the pointer', canFollow ? await lastIgnore() === false : await lastIgnore() === undefined)
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('window=mini')); globalThis.__miniCursor.x = w.getBounds().x - 20 }); await pause(200)
    check('leaving the card respects platform foreground support', canFollow ? await lastIgnore() === true : await lastIgnore() === undefined)
    check('moving the pointer out keeps Mini parked during the run', JSON.stringify(parked) === JSON.stringify(await bounds()))
    // Keep the same observed signal live across the end of the run. Only the chat context changes.
    await win.evaluate(id => window.tangu.reportComputerUseChat('end', 'mini-latest', id), runId)
    await pause(500)
    check('the same live signal cannot keep Mini transparent without the run', !canFollow || (Date.now() < signal.expiresAt && await lastIgnore() === false))
    fs.rmSync(signalPath, { force: true })
    await pause(150)
    check('hit testing restored after Computer Use, still in place', (canFollow ? await lastIgnore() === false : await lastIgnore() === undefined) && JSON.stringify(parked) === JSON.stringify(await bounds()))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getFocusedWindow = globalThis.__miniOriginalFocusedWindow })

    // 真指针事件的 screenX/Y 随事件过 IPC,快速拖动也不能读到已经到终点的系统光标。
    await switchTo('ToDo List'); await mini.waitForSelector('.mini-todo .amx-todo')
    const dragEdge = async (edge, dx, dy) => {
      const box = await mini.locator(`.mini-card-edge[data-edge="${edge}"]`).boundingBox()
      // 角上的热区被卡片圆角裁掉一块(裁多少随主题的圆角变):按它朝卡片里面的那个角
      const corner = edge.length === 2
      const x = !corner ? box.x + box.width / 2 : edge.includes('w') ? box.x + box.width - 2 : box.x + 2
      const y = !corner ? box.y + box.height / 2 : edge.includes('n') ? box.y + box.height - 2 : box.y + 2
      await mini.mouse.move(x, y); await mini.mouse.down()
      await mini.mouse.move(x + dx, y + dy); await pause(150) // 已捕获指针:挪出热区也算拖动
    }
    const releaseEdge = async (waitForCommit) => {
      await mini.mouse.up()
      if (waitForCommit) await waitForCommit()
      await mini.waitForFunction(() => !document.querySelector('.mini-card-shell')?.style.width)
    }
    const nudge = (dx, dy) => app.evaluate((_, d) => { globalThis.__miniCursor.x += d.dx; globalThis.__miniCursor.y += d.dy }, { dx, dy })
    const fills = (expected) => mini.evaluate(size => {
      const { width, height } = document.querySelector('.mini-card-shell').getBoundingClientRect()
      return Math.abs(width - (size?.width ?? innerWidth)) < 1 && Math.abs(height - (size?.height ?? innerHeight)) < 1
    }, expected)
    const before = await bounds()
    await mini.evaluate(() => {
      window.tangu.miniResize('e', true, { x: 100, y: 100 })
      window.tangu.miniResize('e', false, { x: 140, y: 100 })
      window.tangu.miniResize(null)
    })
    await pause(100)
    check('batched fast drag uses event coordinates, not the cursor at IPC delivery', (await bounds()).width === before.width + 40)
    await mini.evaluate(() => {
      window.tangu.miniResize('e', true, { x: 140, y: 100 })
      window.tangu.miniResize('e', false, { x: 100, y: 100 })
      window.tangu.miniResize(null)
    })
    await pause(100)
    await win.evaluate(() => window.tangu.miniResize('se', true)); await nudge(60, 60)
    await win.evaluate(() => window.tangu.miniResize('se')); await pause(100); await nudge(-60, -60)
    check('only the Mini window itself can resize the card', JSON.stringify(before) === JSON.stringify(await bounds()))
    await dragEdge('s', 0, -200)
    const shorter = await bounds()
    check('dragging the bottom edge shrinks the card in place', shorter.height === before.height - 200 && shorter.width === before.width && shorter.x === before.x && shorter.y === before.y, JSON.stringify(shorter))
    check('content follows the new size', await fills({ width: before.width, height: before.height - 200 }))
    check('content scrollbar stays clear of the right resize grip', await mini.evaluate(() => {
      const content = document.querySelector('.mini-card-main').getBoundingClientRect()
      const grip = document.querySelector('.mini-card-edge[data-edge="e"]').getBoundingClientRect()
      return content.right <= grip.left + 0.1
    }))
    await mini.screenshot({ path: path.join(shots, 'todo-resized.png') })
    // After resizing on a single display, a work-area change must restore
    // native card bounds before the following docking and compact-resize tests.
    await releaseEdge(process.platform === 'win32' ? () => app.evaluate(({ screen }) => {
      screen.emit('display-metrics-changed', {}, screen.getPrimaryDisplay(), ['workArea'])
    }) : undefined)
    await pause(100)
    check('work-area changes preserve the resized card', JSON.stringify(shorter) === JSON.stringify(await bounds()))
    // 松手后主进程要忘掉起手位置:此时再来一条不带起手的「拖动」,只能从当前光标重新起算(位移为零)
    await nudge(0, -100); await mini.evaluate(() => window.tangu.miniResize('s')); await pause(100)
    check('releasing ends the resize', JSON.stringify(shorter) === JSON.stringify(await bounds()))
    await mini.evaluate(() => window.tangu.miniResize(null))
    // 贴边折叠时不改大小:缩窄会把露在屏内的把手也带出屏幕,卡片就找不回来了
    const setX = (x) => app.evaluate(({ BrowserWindow }, x) => { const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('window=mini')); w.setContentBounds({ ...w.getContentBounds(), x }) }, x)
    const left = await app.evaluate(({ screen, BrowserWindow }) => screen.getDisplayMatching(BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('window=mini')).getBounds()).workArea.x)
    await setX(left + 4); await pause(900)
    const tucked = await bounds()
    await mini.evaluate(() => window.tangu.miniResize('e', true)); await nudge(-60, 0)
    await mini.evaluate(() => window.tangu.miniResize('e')); await pause(100); await nudge(60, 0)
    await mini.evaluate(() => window.tangu.miniResize(null))
    const isTucked = process.platform === 'win32'
      ? await mini.evaluate(() => document.querySelector('.mini-card-shell').getBoundingClientRect().x < -100)
      : tucked.x < left
    check('a card tucked against the screen edge is not resized', isTucked && JSON.stringify(tucked) === JSON.stringify(await bounds()), JSON.stringify(tucked))
    await setX(left + 40); await pause(900)
    check('pulled back from the edge it is free again', (await bounds()).x === left + 40)
    const beforeMinimum = await bounds()
    // Opening a Windows cover is asynchronous. The inline width can still
    // be empty when mouse-up arrives, even though the resize has not committed.
    const minimumTrace = process.platform === 'win32' ? await mini.evaluateHandle(() => {
      const layouts = []
      let started = false
      const onDown = event => {
        if (event.isTrusted && event.target.closest('.mini-card-edge[data-edge="nw"]')) started = true
      }
      const off = window.tangu.onMiniFreeResizeLayout(({ id, rect }) => {
        if (started) layouts.push({ id, rect })
      })
      document.addEventListener('pointerdown', onDown, true)
      return { layouts, dispose: () => {
        document.removeEventListener('pointerdown', onDown, true)
        off()
      } }
    }) : undefined
    let atRelease, minimumLayouts
    try {
      await dragEdge('nw', 9999, 9999)
      await releaseEdge(minimumTrace && (async () => {
        atRelease = await bounds()
        // A cover that cannot prepare can commit straight to a null layout.
        // In either path the renderer receives it after native setBounds.
        await mini.waitForFunction(trace => trace.layouts.some(({ rect }) => rect === null),
          minimumTrace, { timeout: 5000 })
        minimumLayouts = await minimumTrace.evaluate(trace => trace.layouts)
      }))
    } catch (error) {
      if (minimumTrace) console.error('Minimum resize did not commit', JSON.stringify({
        atRelease, layouts: await minimumTrace.evaluate(trace => trace.layouts),
      }))
      throw error
    } finally {
      if (minimumTrace) {
        await minimumTrace.evaluate(trace => trace.dispose())
        await minimumTrace.dispose()
      }
    }
    const smallest = await bounds()
    check('clamped to the minimum, opposite corner anchored', smallest.width === 260 && smallest.height === 160 && smallest.x + smallest.width === beforeMinimum.x + beforeMinimum.width && smallest.y + smallest.height === beforeMinimum.y + beforeMinimum.height,
      JSON.stringify({ atRelease, smallest, layouts: minimumLayouts }))
    await switchTo('Amadeus')
    await mini.getByRole('button', { name: '搜索文件', exact: true }).click()
    await mini.locator('.amx-qf-input').fill('Mini note')
    const match = mini.locator('.amx-qf-row', { hasText: 'Mini note' }).first()
    await match.waitFor()
    check('Mini search: a complete row is visible at the minimum size', await match.evaluate(el => {
      const row = el.getBoundingClientRect(), list = el.closest('.amx-qf-list').getBoundingClientRect()
      return row.height > 0 && row.top >= list.top && row.bottom <= list.bottom && el.contains(document.elementFromPoint(row.x + row.width / 2, row.y + row.height / 2))
    }))
    await mini.screenshot({ path: path.join(shots, 'amadeus-search-min.png'), clip: await mini.locator('.mini-card-shell').boundingBox() })
    await match.click()
    await mini.waitForSelector('.mini-amadeus [data-unified-path="Mini note.md"]')
    await switchTo('Tangu'); await mini.waitForSelector('.mini-tangu .t2c-ta'); await pause(300)
    check('no overflow at the minimum size', await fills() && await mini.evaluate(() => { const root = document.querySelector('.mini-card-shell'); return root.scrollWidth === root.clientWidth }))
    await mini.screenshot({ path: path.join(shots, 'tangu-min.png') })
    // 拉到头也不出工作区:伸到屏幕外的卡片一挪就会被判成贴边、折成一条
    const area = await app.evaluate(({ screen, BrowserWindow }) => screen.getDisplayMatching(BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('window=mini')).getBounds()).workArea)
    await dragEdge('s', 0, 9999); await releaseEdge()
    const tallest = await bounds()
    check('the bottom edge cannot be dragged off the screen', tallest.height > 160 && tallest.y + tallest.height <= area.y + area.height, JSON.stringify({ area, tallest }))
    await dragEdge('s', 0, -9999); await mini.mouse.up()
    await dragEdge('e', 120, 0); await mini.mouse.up(); await dragEdge('s', 0, 140); await mini.mouse.up()
    // 多开后位置和大小按实体记:关之前切回 ToDo List,下面重开的同一个实体(calendar)才该沿用这个大小
    await switchTo('ToDo List'); await mini.waitForSelector('.mini-todo .amx-todo'); await pause(300)
    const kept = await bounds()
    await closeMini(app, mini)
    await win.evaluate(() => window.tangu.openMini({ spaceId: 'calendar' }))
    for (let i = 0; i < 200; i++) { mini = app.windows().find((w) => w.url().includes('window=mini')); if (mini) break; await pause(50) }
    mini.on('pageerror', (e) => errors.push(`mini: ${e.message}`))
    await mini.waitForSelector('.mini-todo .amx-todo', { timeout: 30000 })
    const reopened = await bounds()
    // Compare to the actual chosen content size. Mixed-DPI Chromium pointer-up coordinates
    // can round the last gesture; exact resize deltas are checked above, independently.
    check('reopened card keeps the size the user chose', reopened.width === kept.width && reopened.height === kept.height && kept.width > 260 && kept.height > 160, JSON.stringify({ kept, reopened }))
    const reopenCycles = []
    for (let cycle = 0; cycle < 5; cycle++) {
      await closeMini(app, mini)
      await win.evaluate(() => window.tangu.openMini({ spaceId: 'calendar' }))
      for (let i = 0; i < 200; i++) { mini = app.windows().find(w => w.url().includes('window=mini')); if (mini) break; await pause(50) }
      await mini.waitForSelector('.mini-todo .amx-todo', { timeout: 30000 })
      reopenCycles.push(await bounds())
    }
    check('five close/open cycles never accumulate fractional-DPI size drift', reopenCycles.every(b => b.width === kept.width && b.height === kept.height), JSON.stringify({ kept, reopenCycles }))
    await mini.screenshot({ path: path.join(shots, 'todo-reopened.png') })
    await closeMini(app, mini)

    const directChat = { type: 'chat', params: { sessionId: 'mini-nav-a', followActive: false, miniSurface: true } }
    await win.evaluate((view) => window.tangu.openMini({ view, mainView: { type: 'chat' } }), directChat)
    mini = await miniWith('[data-chat-surface="chat"][data-session-id="mini-nav-a"]')
    mini.on('pageerror', (e) => errors.push(`mini navigation: ${e.message}`))
    stub.script([{ type: 'token', payload: { delta: 'Continue in [[session:mini-nav-b|Next Mini session]].' } }])
    await mini.locator('.t2c-ta').fill('Which session is next?')
    await mini.locator('.t2c-ta').press('Enter')
    await mini.locator('.wikilink', { hasText: 'Next Mini session' }).click()
    await mini.locator('[data-chat-surface="chat"][data-session-id="mini-nav-b"]').waitFor()
    const back = mini.locator('.mini-card-chat-navigation [data-press="back"]')
    const backLabel = await back.getAttribute('aria-label')
    check('Mini history points back to the visible session', backLabel?.includes('mini-nav-a'), backLabel)
    await back.click()
    await mini.locator('[data-chat-surface="chat"][data-session-id="mini-nav-a"]').waitFor()
    await mini.locator('.mini-card-chat-navigation [data-press="forward"]').click()
    await mini.locator('[data-chat-surface="chat"][data-session-id="mini-nav-b"]').waitFor()
    check('direct Mini chat retains Back and Forward without pushing the stream below the chrome', await mini.evaluate(() => {
      const shell = document.querySelector('.mini-card-shell')
      return shell.querySelector('.t2-stream').getBoundingClientRect().top === shell.getBoundingClientRect().top
    }))
    await mini.screenshot({ path: path.join(shots, 'tangu-navigation.png') })
    await closeMini(app, mini)
    check('no renderer errors', errors.length === 0, JSON.stringify(errors))
    console.log(`SCREENSHOTS ${shots}`)
  } catch (e) {
    if (mini && !mini.isClosed()) { await mini.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {}); console.log(await mini.locator('body').innerText().catch(() => '')) }
    if (app) { for (const [i, page] of app.windows().entries()) { await page.screenshot({ path: path.join(shots, `failure-window-${i}.png`) }).catch(() => {}); console.log(await page.locator('body').innerText().catch(() => '')) } }
    console.error(`FAILURE_SCREENSHOTS ${shots}`); throw e
  } finally { if (app) await app.close().catch(() => {}); await stub.close() }
  console.log(`${results.filter(Boolean).length}/${results.length} passed`)
  if (results.some((ok) => !ok)) process.exitCode = 1
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
