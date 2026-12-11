/** 插件桌面小窗的真 Electron 台架(2026-11-26,方案页 docs/ToBeImproved/插件桌面小窗方案_2026-11-26;主进程 electron/pluginDesktopWindows.ts,
 *  渲染层 frontend/src/pluginDesktopWindow.ts)。探针插件经 ctx.workspace.open(view, { layer: { float: 'desktop' }, form: 'bare' }) 开小窗,看:
 *  ① 开成一扇透明、无边框、置顶、不可聚焦、和主窗同一个渲染进程的子窗,视图拿到 surface 'desktop' 和控制器;
 *  ② 视图真画进去了(子窗截图:角落全透明、中间有颜色),主题样式跟过去了(--accent-ink 解出来的颜色);
 *  ③ 挪窗夹在屏内(至少 32 px),主进程的窗口位置一致;改大小夹到工作区一半;
 *  ④ 点穿:缺省先点穿;鼠标移到宠物上接住、移到空白处点穿;setClickThrough('none') 整扇接住;
 *  ⑤ 同 key 再开不另开、只换参数;每个插件最多 3 扇(第 4 扇 limit);
 *  ⑥ 没声明 desktopWindow / 用户拒过 → 回落成窗口里的 bare 浮层(没有标题行);
 *  ⑦ 主窗藏起来:小窗还在、小窗的帧回调照跑;
 *  ⑧ 插件停用:它的小窗全关、清理跑了;再启用再开回到上次的位置;
 *  ⑨ 主窗重载:小窗全关;⑩ ctx.ui.float('desktop') 照旧报错;没有渲染层报错。
 *  另有:子窗页面自己的 moveTo / resizeTo 不认;⑥b 不预置授权的插件第一次开问一次、记住、撤回后关窗并再问(对话框在主进程替用户点);
 *  ⑪ 开着一扇挪过位置的小窗退出:20 s 内退干净、主进程没有未捕获异常、位置落盘。
 *  负对照(11-26 实跑红):去掉子窗的 content-bounds-updated 拦截 → resizeTo 把小窗撑到 1512×949,「moveTo / resizeTo 不认」红;
 *  听写 broadcast 不查 webContents 是否已销毁 → 退出时未捕获异常、错误框卡住退出(修之前的那几轮)。
 *  授权预置在 userData(探针 = 允许、denied 探针 = 不允许),dw-ask 不预置;mac 点击交还前台要真鼠标,不在这里量(见方案页第六节)。
 *  npx electron-vite build && node ../../.claude/hooks/devlock.cjs run --vehicle=e2e -- npm run check:desktopwindow
 *  隔离的假引擎 / 笔记库 / 插件;不往别的应用发任何输入(鼠标事件是页面里合成的)。 */
const fs = require('fs'), os = require('os'), path = require('path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const ROOT = path.resolve(__dirname, '..'), temp = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-desktop-window-'))
const shots = path.join(temp, 'screenshots'), results = []
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
function check(name, ok, detail = '') { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${ok ? '' : detail}`) }
let step = 'start'
const mark = (s) => { step = s; console.log(`· ${s}`) }
// 哪一步挂住就报哪一步,不让整轮无声地等到外面的超时
let appPid = 0
const watchdog = setTimeout(() => { console.error(`TIMEOUT at step: ${step}`); try { if (appPid) process.kill(appPid, 'SIGKILL') } catch {} process.exit(2) }, 240000)

async function verifyWindowsDpi(app, win, petId, scale) {
  const run = promisify(execFile)
  const out = path.join(ROOT, 'outputs/desktop-window-native')
  await win.evaluate(() => {
    const d = window.__dw['dw-probe'].views[0].view.desktop
    d.moveTo(d.workArea().x + 80, d.workArea().y + 80)
  })
  await pause(200)
  const scene = await app.evaluate(async ({ BrowserWindow, screen }, id) => {
    const pet = BrowserWindow.fromId(id)
    const bounds = pet.getContentBounds()
    const background = new BrowserWindow({
      x: bounds.x - 25, y: bounds.y - 25, width: bounds.width + 50, height: bounds.height + 50,
      frame: false, focusable: false, show: false, backgroundColor: '#37ae96',
    })
    try {
      await background.loadURL('data:text/html,%3Cbody%20style%3D%22background%3A%2337ae96%22%3E')
      background.showInactive()
      return {
        handle: pet.getNativeWindowHandle().readBigUInt64LE().toString(),
        pid: process.pid, background: background.id, bounds, displays: screen.getAllDisplays(),
      }
    } catch (error) {
      background.destroy()
      throw error
    }
  }, petId)
  try {
    await pause(350)
    const base = path.join(out, 'pet-' + scale)
    const { stdout } = await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'lib', 'plugin-windows-dpi.ps1'),
      '-Action', 'Window', '-Hwnd', scene.handle, '-OwnerPid', String(scene.pid), '-Shot', base + '.png',
    ], { windowsHide: true, timeout: 25000 })
    const receipt = JSON.parse(stdout)
    fs.writeFileSync(base + '.json', JSON.stringify({ scene, receipt }, null, 2))
    const expectedPixels = 120 * scale / 100
    const context = JSON.stringify({ bounds: scene.bounds, displays: scene.displays, receipt })
    check('the 120 DIP pet has the expected physical client size at native Windows ' + scale + '%',
      scene.displays.some(display => display.scaleFactor === scale / 100)
        && receipt.dpi === 96 * scale / 100 && receipt.scale === scale
        && scene.bounds.width === 120 && scene.bounds.height === 120
        && receipt.width === expectedPixels && receipt.height === expectedPixels, context)
    const backgroundRgb = 0x37ae96
    check('all four corners expose the real window below the painted pet at ' + scale + '%',
      receipt.backdrop.every(pixel => pixel === backgroundRgb) && receipt.corners.every(pixel => pixel === backgroundRgb)
        && receipt.center !== backgroundRgb && receipt.center !== 0 && receipt.center !== 0xffffff, context)
  } finally {
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), scene.background)
  }
}

async function verifyWin11Switcher(app, petId) {
  const run = promisify(execFile)
  const out = path.join(ROOT, 'outputs/desktop-window-native')
  fs.mkdirSync(out, { recursive: true })
  const scene = await app.evaluate(async ({ BrowserWindow, screen }, id) => {
    const pet = BrowserWindow.fromId(id)
    const title = pet.getTitle()
    pet.setTitle('Forsion QA pet should be absent')
    const main = BrowserWindow.getAllWindows().find(window => window.id !== id && !window.getParentWindow())
    const mainWasVisible = main?.isVisible()
    main?.hide()
    const area = screen.getPrimaryDisplay().workArea
    const colors = ['#6637a1', '#124c8b']
    const controls = colors.map((_color, index) => new BrowserWindow({
      width: 280, height: 220, x: area.x + 32 + index * 300, y: area.y + 24, show: false,
    }))
    await Promise.all(controls.map((control, index) => {
      const caption = 'Forsion QA Control ' + (index + 1)
      return control.loadURL('data:text/html,' + encodeURIComponent(
        '<title>' + caption + '</title><body style="color:white;background:' + colors[index] + '"><h1>' + caption + '</h1></body>'))
    }))
    controls.forEach(control => control.show())
    controls[1].moveTop()
    controls[1].focus()
    return { controls: controls.map(control => control.id), primary: controls[1].getNativeWindowHandle().readBigUInt64LE().toString(),
      title, pid: process.pid, petVisible: pet.isVisible(), petTitle: pet.getTitle(), mainId: main?.id, mainWasVisible }
  }, petId)
  try {
    const invoke = (script, args) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-File', path.join(__dirname, 'lib', script), ...args],
      { windowsHide: true, timeout: 25000 })
    const { stdout } = await invoke('plugin-win11-switcher.ps1',
      ['-Window', scene.primary, '-OwnerPid', String(scene.pid), '-Shot', path.join(out, 'win11-alt-tab.png')])
    const observed = JSON.parse(stdout.trim())
    fs.writeFileSync(path.join(out, 'win11-alt-tab.json'), JSON.stringify({ ...observed, petVisible: scene.petVisible }, null, 2))
    check('the actual Windows Task Switcher omits the visible pet and shows both ordinary control windows',
      scene.petVisible && observed.switcher > 0 && ['Forsion QA Control 1', 'Forsion QA Control 2'].every(caption => observed.names.includes(caption))
        && !observed.names.includes(scene.petTitle), JSON.stringify(observed))
  } finally {
    await app.evaluate(({ BrowserWindow }, { id, scene }) => {
      BrowserWindow.fromId(id)?.setTitle(scene.title)
      scene.controls.forEach(control => BrowserWindow.fromId(control)?.destroy())
      if (scene.mainWasVisible) BrowserWindow.fromId(scene.mainId)?.showInactive()
    }, { id: petId, scene })
  }
}

async function verifyWindowsTray(app, win, petId) {
  const run = promisify(execFile)
  const evidence = path.join(ROOT, 'outputs/desktop-window-native', 'plugin-tray.json')
  const owner = await app.evaluate(({ BrowserWindow }, { id, url }) => {
    const main = BrowserWindow.getAllWindows().find(window => window.id !== id && window.webContents.getURL() === url)
    if (!main) throw new Error('Could not resolve the genuine main window')
    const wasVisible = main.isVisible()
    main.hide()
    return { main: main.id, wasVisible, pid: process.pid }
  }, { id: petId, url: win.url() })
  const state = () => app.evaluate(({ BrowserWindow }, { id, mainId }) => {
    const pet = BrowserWindow.fromId(id)
    return { exists: !!pet, visible: pet?.isVisible() ?? false, hwnd: pet?.getNativeWindowHandle().readBigUInt64LE().toString(),
      mainVisible: BrowserWindow.fromId(mainId)?.isVisible() ?? false }
  }, { id: petId, mainId: owner.main })
  const start = await state()
  const observed = []
  const labels = {
    hide: 'Hide all for now|暂时全部藏起来',
    show: 'Show all|全部显示',
    close: 'Close "dw-probe · Pet"|Close "dw-probe"|关闭「dw-probe · Pet」|关闭「dw-probe」',
  }
  try {
    for (const operation of ['hide', 'show', 'close']) {
      const { stdout } = await run('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-STA', '-File', path.join(__dirname, 'lib/plugin-windows-tray.ps1'),
        '-OwnerPid', String(owner.pid), '-Operation', operation, '-ParentLabels', 'Desktop windows|桌面小窗', '-ActionLabels', labels[operation],
      ], { windowsHide: true, timeout: 21000 })
      await pause(250)
      observed.push({ ...JSON.parse(stdout), ...await state() })
    }
    check('real tray clicks hide, show and close the same visible plugin window with the main window hidden',
      start.visible && !start.mainVisible && observed.every(state => !state.mainVisible) && observed[0].exists &&
      !observed[0].visible && observed[0].hwnd === start.hwnd && observed[1].visible &&
      observed[1].hwnd === start.hwnd && !observed[2].exists, JSON.stringify(observed))
  } finally {
    fs.writeFileSync(evidence, JSON.stringify({ start, observed }, null, 2))
    if (owner.wasVisible) await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.showInactive(), owner.main)
  }
}

async function verifyWindowsNativeInput(app, win, petId) {
  if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' ||
      process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.env.GITHUB_WORKFLOW !== 'probe-windows-plugin-desktop' ||
      process.env.GITHUB_JOB !== 'native-plugin') throw new Error('Native input requires the dedicated GitHub-hosted Windows runner')
  const run = promisify(execFile)
  const native = async (action, args = []) => (await run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-STA', '-File', path.join(__dirname, 'lib/mini-native-input.ps1'), '-Action', action, ...args,
  ], { windowsHide: true, timeout: 20000 })).stdout.trim()
  const scene = await app.evaluate(async ({ BrowserWindow }, id) => {
    const pet = BrowserWindow.fromId(id)
    const main = BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('window=') && w.webContents.getURL() !== 'about:blank')
    const wasVisible = main.isVisible()
    main.hide()
    const start = pet.getContentBounds()
    const backdrop = new BrowserWindow({ x: start.x - 80, y: start.y - 100, width: 440, height: 350, show: false })
    await backdrop.loadURL('data:text/html,<title>Native backdrop</title><body style="background:%2370ada9; margin:0">Click-through target</body>')
    await backdrop.webContents.executeJavaScript(`window.nativeClicks = []; addEventListener('click', e => window.nativeClicks.push({ trusted: e.isTrusted, x: e.clientX, y: e.clientY }))`)
    backdrop.show()
    const hwnd = w => w.getNativeWindowHandle().readBigUInt64LE().toString()
    return { pet: hwnd(pet), start, backdrop: hwnd(backdrop), backdropId: backdrop.id, under: backdrop.getContentBounds(), mainId: main.id, wasVisible }
  }, petId)
  try {
    await win.evaluate(() => {
      const r = window.__dw['dw-probe'].views[0]
      r.nativeInput = []
      r.pet.addEventListener('click', e => r.nativeInput.push({ type: 'click', trusted: e.isTrusted }))
      r.pet.addEventListener('pointerdown', e => {
        r.nativeInput.push({ type: 'pointerdown', trusted: e.isTrusted })
        if (r.nativeDrag) r.view.desktop.drag(e)
      })
      r.pet.addEventListener('pointermove', e => {
        if (e.buttons === 1) r.nativeInput.push({ type: 'drag', trusted: e.isTrusted })
      })
      r.pet.addEventListener('pointerup', e => r.nativeInput.push({ type: 'pointerup', trusted: e.isTrusted }))
    })
    await native('activate', ['-Window', scene.backdrop])
    const ownsFocus = async () => (await native('foreground', ['-Window', scene.backdrop])) === 'True'
    const underClicks = () => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).webContents.executeJavaScript('window.nativeClicks'), scene.backdropId)
    const petEvents = () => win.evaluate(() => window.__dw['dw-probe'].views[0].nativeInput)
    const click = (hwnd, x, y, hoverMs = 100) =>
      native('click', ['-Window', hwnd, '-X', String(x), '-Y', String(y), '-HoverMs', String(hoverMs)])
    check('native backdrop starts with actual foreground focus', await ownsFocus())
    await click(scene.pet, 3, 3)
    const empty = await underClicks()
    check('native click on the transparent corner reaches the window underneath', empty.length === 1 && empty[0].trusted &&
      Math.abs(empty[0].x - (scene.start.x + 3 - scene.under.x)) <= 2 && Math.abs(empty[0].y - (scene.start.y + 3 - scene.under.y)) <= 2 && await ownsFocus(), JSON.stringify(empty))
    await click(scene.pet, 60, 60)
    const painted = await petEvents()
    check('native click on the painted pet reaches the plugin without taking foreground focus',
      painted.some(e => e.type === 'click' && e.trusted) && (await underClicks()).length === 1 && await ownsFocus(), JSON.stringify(painted))
    await win.evaluate(() => {
      const r = window.__dw['dw-probe'].views[0]
      r.nativeInput = []
      r.nativeDrag = true
    })
    await native('drag', ['-Window', scene.pet, '-X', '60', '-Y', '60', '-Dx', '68', '-Dy', '50'])
    const moved = await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).getContentBounds(), petId)
    const dragged = await petEvents()
    check('trusted held motion drags the native plugin window and retains underlying focus',
      ['pointerdown', 'drag', 'pointerup'].every(type => dragged.some(e => e.type === type && e.trusted)) &&
      Math.abs(moved.x - scene.start.x - 68) <= 2 && Math.abs(moved.y - scene.start.y - 50) <= 2 &&
      moved.width === scene.start.width && moved.height === scene.start.height && await ownsFocus(), JSON.stringify({ moved, dragged }))
    await click(scene.pet, 3, 3)
    const afterDrag = await underClicks()
    check('native click-through resumes immediately after dragging the pet', afterDrag.length === 2 &&
      afterDrag[1].trusted && Math.abs(afterDrag[1].x - (moved.x + 3 - scene.under.x)) <= 2 &&
      Math.abs(afterDrag[1].y - (moved.y + 3 - scene.under.y)) <= 2 && await ownsFocus(), JSON.stringify(afterDrag))
    // Re-enter the painted region from a genuinely click-through corner, rather than dragging again at the same point.
    await win.evaluate(() => { window.__dw['dw-probe'].views[0].nativeDrag = false })
    const beforeReentry = (await petEvents()).length
    await click(scene.pet, 60, 60, 45)
    const reentry = (await petEvents()).slice(beforeReentry)
    check('native painted click after a 45 ms re-entry reaches the plugin and retains foreground focus',
      reentry.some(e => e.type === 'click' && e.trusted) && (await underClicks()).length === 2 && await ownsFocus(), JSON.stringify(reentry))
    const evidence = path.join(ROOT, 'outputs/desktop-window-native')
    fs.mkdirSync(evidence, { recursive: true })
    fs.writeFileSync(path.join(evidence, 'input.json'), JSON.stringify({ scene, empty, painted, moved, dragged, afterDrag, reentry }, null, 2))
    await native('capture', ['-Path', path.join(evidence, 'native-desktop.png')])
  } finally {
    await app.evaluate(({ BrowserWindow }, { backdropId, mainId, wasVisible }) => {
      BrowserWindow.fromId(backdropId)?.destroy()
      if (wasVisible) BrowserWindow.fromId(mainId)?.showInactive()
    }, scene)
    await win.evaluate(({ x, y }) => {
      const r = window.__dw['dw-probe'].views[0]
      r.nativeDrag = false
      r.view.desktop.moveTo(x, y)
    }, scene.start)
  }
}

const probeMain = (tag) => `
  window.__dw = window.__dw || {};
  window.__dw[${JSON.stringify(tag)}] = { ctx, views: [] };
  ctx.registerView({ id: 'pet', title: 'Pet', forms: { bare: true }, mount(el, view) {
    const pet = document.createElement('div');
    pet.className = 'dw-pet';
    pet.style.cssText = 'position:absolute;left:20px;top:20px;width:80px;height:80px;border-radius:50%;background:var(--accent-ink, rgb(255, 0, 0))';
    el.append(pet);
    const rec = { surface: view.surface, hasDesktop: !!view.desktop, params: view.getParams(), changes: [], cleaned: false, view, pet };
    view.onParamsChanged((p) => rec.changes.push(p));
    window.__dw[${JSON.stringify(tag)}].views.push(rec);
    return () => { rec.cleaned = true };
  } });`

async function main() {
  const userData = path.join(temp, 'userdata'), vault = path.join(temp, 'vault')
  for (const dir of [userData, userData + '-dev', vault, shots]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(userData + '-dev', 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault }))
  fs.writeFileSync(path.join(userData + '-dev', 'plugin-desktop-grants.json'), JSON.stringify({ version: 1, grants: { 'dw-probe': 'allow', 'dw-denied': 'deny' } }))
  fs.writeFileSync(path.join(vault, 'Note.md'), '# Note\n')
  for (const [id, caps] of [['dw-probe', ['desktopWindow']], ['dw-nocap', []], ['dw-denied', ['desktopWindow']], ['dw-ask', ['desktopWindow']]]) {
    const dir = path.join(temp, 'plugins', id)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id, name: id, version: '1.0.0', minAppVersion: '0.0.1', capabilities: caps }))
    fs.writeFileSync(path.join(dir, 'main.js'), probeMain(id))
  }
  const stub = await startStubEngine({ sessions: [] })
  fs.writeFileSync(path.join(userData + '-dev', 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'dw-token' }))
  const errors = []
  let quitMoved = null
  const app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT], cwd: ROOT,
    env: { ...process.env, TANGU_HOME: temp, TANGU_BACKEND_URL: stub.url, TANGU_HARNESS_QUIET: '1', PI_CU_SOCKET_PATH: path.join(temp, 'bridge.sock') } })
  try {
    appPid = app.process().pid
    mark('launched')
    const win = await app.firstWindow()
    win.on('pageerror', (e) => errors.push(`main: ${e.message}`))
    await win.waitForSelector('.dv-groupview', { timeout: 30000, state: 'attached' })
    check('main window left onboarding', await skipOnboarding(win))
    await win.waitForFunction(() => !!window.__dw?.['dw-probe']?.ctx?.workspace?.open && !!window.__dw?.['dw-nocap'] && !!window.__dw?.['dw-denied'] && !!window.__dw?.['dw-ask'], null, { timeout: 30000 })
    // 主进程弹的每个对话框和未捕获异常都记一笔(文字 + 调用栈):退不掉时看是谁弹的,异常在收尾算失败
    await app.evaluate(({ dialog }, file) => {
      const fs = process.getBuiltinModule('fs')
      process.on('uncaughtException', (e) => fs.appendFileSync(file, `uncaughtException: ${e?.stack ?? e}\n\n`))
      for (const k of ['showMessageBox', 'showMessageBoxSync', 'showErrorBox']) {
        const orig = dialog[k].bind(dialog)
        dialog[k] = (...args) => { const o = args.find((x) => x && typeof x === 'object' && ('message' in x || 'buttons' in x)); fs.appendFileSync(file, `${k}: ${o?.message ?? args[0]}\n${new Error().stack}\n\n`)
          // dw-ask 的第一次询问:替用户点「允许」并计数(没有预置授权的那条真路径)
          if (k === 'showMessageBox' && String(o?.message ?? '').includes('dw-ask')) { globalThis.__dwAsked = (globalThis.__dwAsked || 0) + 1; return Promise.resolve({ response: 0, checkboxChecked: false }) }
          return orig(...args) }
      }
    }, path.join(temp, 'dialogs.log'))
    // 记下主进程对每扇窗的 setIgnoreMouseEvents(Electron 没有读回的接口)
    await app.evaluate(({ BrowserWindow }) => {
      globalThis.__dwIgnore = []
      const orig = BrowserWindow.prototype.setIgnoreMouseEvents
      BrowserWindow.prototype.setIgnoreMouseEvents = function (ignore, opts) { globalThis.__dwIgnore.push({ id: this.id, ignore, forward: !!opts?.forward }); return orig.call(this, ignore, opts) }
    })
    const wopen = (tag, opts) => win.evaluate(([t, o]) => window.__dw[t].ctx.workspace.open('pet', o).then((r) => ({ ...r, close: !!r.close, closed: undefined })), [tag, opts])
    const desktopWins = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.webContents.getURL() === 'about:blank')
      .map((w) => ({ id: w.id, bounds: w.getBounds(), visible: w.isVisible(), onTop: w.isAlwaysOnTop(), focusable: w.isFocusable(), pid: w.webContents.getOSProcessId(), title: w.getTitle() })))
    const mainPid = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !/about:blank/.test(w.webContents.getURL()) && !/window=/.test(w.webContents.getURL()))?.webContents.getOSProcessId())

    check('ctx.workspace.forms lists bare', await win.evaluate(() => window.__dw['dw-probe'].ctx.workspace.forms?.includes('bare')))

    // ① 开成桌面小窗
    mark('① 开成桌面小窗')
    const r1 = await wopen('dw-probe', { layer: { float: 'desktop' }, form: 'bare', key: 'a', params: undefined, size: { width: 120, height: 120 } })
    await pause(800)
    let wins = await desktopWins()
    check('opens a desktop window: ok, layer desktop, form bare, with close', r1.ok && r1.layer.float === 'desktop' && r1.form === 'bare' && r1.close, JSON.stringify(r1))
    const w1 = wins[0]
    check('the window is visible, on top, not focusable, 120 × 120, same renderer process as the main window',
      wins.length === 1 && w1.visible && w1.onTop && !w1.focusable && w1.bounds.width === 120 && w1.bounds.height === 120 && w1.pid === mainPid, JSON.stringify({ wins, mainPid }))
    const v1 = await win.evaluate(() => { const r = window.__dw['dw-probe'].views[0]; return r && { surface: r.surface, hasDesktop: r.hasDesktop, inChild: r.pet.ownerDocument !== document } })
    check('the view got surface desktop, a controller, and is drawn into the child document', v1 && v1.surface === 'desktop' && v1.hasDesktop && v1.inChild, JSON.stringify(v1))

    // ② 截图:透明 + 画上去了 + 主题色
    mark('② 截图:透明 + 画上去了 + 主题色')
    const px = await app.evaluate(async ({ BrowserWindow }, id) => {
      const w = BrowserWindow.fromId(id)
      const img = await w.webContents.capturePage()
      const { width, height } = img.getSize(), bmp = img.toBitmap()
      const at = (x, y) => { const i = (y * width + x) * 4; return [bmp[i + 2], bmp[i + 1], bmp[i], bmp[i + 3]] } // BGRA → RGBA
      return { corner: at(1, 1), center: at(Math.round(width / 2), Math.round(height / 2)), png: img.toPNG().toString('base64') }
    }, w1.id)
    fs.writeFileSync(path.join(shots, 'desktop-window.png'), Buffer.from(px.png, 'base64'))
    const accent = await win.evaluate(() => { const r = window.__dw['dw-probe'].views[0]; return r.pet.ownerDocument.defaultView.getComputedStyle(r.pet).backgroundColor })
    check('captured window: corner fully transparent, center painted', px.corner[3] === 0 && px.center[3] === 255, JSON.stringify({ corner: px.corner, center: px.center }))
    check('theme styles reached the child (--accent-ink resolved, not the red fallback)', !!accent && accent !== 'rgb(255, 0, 0)', accent)

    // ③ 挪窗夹在屏内、主进程一致;改大小夹到一半
    mark('③ 挪窗夹在屏内、主进程一致;改大小夹到一半')
    const moved = await win.evaluate(() => { const d = window.__dw['dw-probe'].views[0].view.desktop; d.moveTo(-1000, 300); return { b: d.bounds(), wa: d.workArea() } })
    await pause(300)
    wins = await desktopWins()
    check('moveTo is clamped (≥ 32 px stays on screen) and the real window follows', moved.b.x === -88 && wins[0].bounds.x === -88 && wins[0].bounds.y === 300, JSON.stringify({ moved, real: wins[0].bounds }))
    const resized = await win.evaluate(() => { const d = window.__dw['dw-probe'].views[0].view.desktop; d.resize(99999, 120); return d.bounds() })
    check('resize is clamped to half the work area', resized.width === Math.floor(moved.wa.width / 2), JSON.stringify({ resized, wa: moved.wa }))
    await win.evaluate(() => { const d = window.__dw['dw-probe'].views[0].view.desktop; d.resize(120, 120); d.moveTo(d.workArea().x + 200, d.workArea().y + 200) })
    await pause(300)
    const beforeDom = (await desktopWins()).find((w) => w.id === w1.id)?.bounds
    await win.evaluate(() => { const w = window.__dw['dw-probe'].views[0].pet.ownerDocument.defaultView; w.resizeTo(4000, 4000); w.moveTo(0, 0) })
    await pause(500)
    const afterDom = (await desktopWins()).find((w) => w.id === w1.id)?.bounds
    check("the child page's own moveTo / resizeTo are ignored (only the controller moves it)", JSON.stringify(beforeDom) === JSON.stringify(afterDom), JSON.stringify({ beforeDom, afterDom }))

    // ④ 点穿
    mark('④ 点穿')
    const ign = async () => (await app.evaluate(() => globalThis.__dwIgnore)).filter((c) => c.id === w1.id)
    await win.evaluate(() => {
      const r = window.__dw['dw-probe'].views[0], d = r.pet.ownerDocument, W = d.defaultView
      d.dispatchEvent(new W.MouseEvent('mousemove', { clientX: 60, clientY: 60, bubbles: true }))
    })
    await pause(200)
    const afterPet = await ign()
    await win.evaluate(() => {
      const r = window.__dw['dw-probe'].views[0], d = r.pet.ownerDocument, W = d.defaultView
      d.dispatchEvent(new W.MouseEvent('mousemove', { clientX: 3, clientY: 3, bubbles: true }))
    })
    await pause(200)
    const afterEmpty = await ign()
    check('click-through: over the pet it catches, over the empty corner it passes through (forwarding moves)',
      afterPet.at(-1)?.ignore === false && afterEmpty.at(-1)?.ignore === true && afterEmpty.at(-1)?.forward === true, JSON.stringify(afterEmpty))
    await win.evaluate(() => window.__dw['dw-probe'].views[0].view.desktop.setClickThrough('none'))
    await pause(200)
    check("setClickThrough('none'): the whole window catches", (await ign()).at(-1)?.ignore === false)
    await win.evaluate(() => window.__dw['dw-probe'].views[0].view.desktop.setClickThrough('shape'))
    if (process.env.FORSION_PLUGIN_DPI_SCALE) await verifyWindowsDpi(app, win, w1.id, Number(process.env.FORSION_PLUGIN_DPI_SCALE))
    else if (process.env.FORSION_PLUGIN_WINDOWS_SHELL_ONLY === '1') await verifyWin11Switcher(app, w1.id)
    else if (process.env.FORSION_PLUGIN_NATIVE_PROBE === '1') await verifyWindowsNativeInput(app, win, w1.id)

    // ⑤ 同 key 复用 + 上限
    mark('⑤ 同 key 复用 + 上限')
    await wopen('dw-probe', { layer: { float: 'desktop' }, form: 'bare', key: 'a' })
    await win.evaluate(() => window.__dw['dw-probe'].ctx.workspace.open({ view: 'pet', params: { skin: 'dog' } }, { layer: { float: 'desktop' }, form: 'bare', key: 'a' }))
    await pause(400)
    const reuse = await win.evaluate(() => ({ n: window.__dw['dw-probe'].views.length, changes: window.__dw['dw-probe'].views[0].changes }))
    check('the same key reopens nothing; new params reach the view', (await desktopWins()).length === 1 && reuse.n === 1 && reuse.changes.at(-1)?.skin === 'dog', JSON.stringify(reuse))
    const rb = await wopen('dw-probe', { layer: { float: 'desktop' }, form: 'bare', key: 'b' })
    const rc = await wopen('dw-probe', { layer: { float: 'desktop' }, form: 'bare', key: 'c' })
    const rd = await wopen('dw-probe', { layer: { float: 'desktop' }, form: 'bare', key: 'd' })
    await pause(600)
    check('at most 3 per plugin: the 4th is refused with limit 3', rb.ok && rc.ok && !rd.ok && rd.reason === 'limit' && rd.limit === 3 && (await desktopWins()).length === 3, JSON.stringify({ rb, rc, rd }))

    // ⑥ 回落
    mark('⑥ 回落')
    const rn = await wopen('dw-nocap', { layer: { float: 'desktop' }, form: 'bare', size: { width: 100, height: 100 } })
    const rdn = await wopen('dw-denied', { layer: { float: 'desktop' }, form: 'bare' })
    await pause(600)
    const inWindow = await win.evaluate(() => ({
      cards: document.querySelectorAll('.lcl-float[data-view-float="bare"]').length,
      heads: document.querySelectorAll('.lcl-float[data-view-float="bare"] .lcl-float-view-head').length,
      surfaces: ['dw-nocap', 'dw-denied'].map((t) => window.__dw[t].views[0]?.surface),
    }))
    check('no desktopWindow capability / denied before → a bare card in the window (no title row), surface floating',
      rn.ok && rn.layer.float === 'window' && rdn.ok && rdn.layer.float === 'window' && inWindow.cards === 2 && inWindow.heads === 0
        && inWindow.surfaces.every((s) => s === 'floating') && (await desktopWins()).length === 3, JSON.stringify({ rn, rdn, inWindow }))
    await win.screenshot({ path: path.join(shots, 'main-with-fallback.png') })

    // ⑥b 第一次询问(不预置授权)与撤回
    mark('⑥b 第一次询问与撤回')
    const grantsFile = path.join(userData + '-dev', 'plugin-desktop-grants.json')
    const grantOnDisk = () => { try { return JSON.parse(fs.readFileSync(grantsFile, 'utf8')).grants['dw-ask'] ?? null } catch { return 'unreadable' } }
    const asked = () => app.evaluate(() => globalThis.__dwAsked || 0)
    const rx = await wopen('dw-ask', { layer: { float: 'desktop' }, form: 'bare', key: 'x' })
    const ry = await wopen('dw-ask', { layer: { float: 'desktop' }, form: 'bare', key: 'y' })
    await pause(800)
    check('first use asks once, remembers allow, a second window does not ask again',
      rx.ok && rx.layer.float === 'desktop' && ry.ok && ry.layer.float === 'desktop' && (await asked()) === 1 && grantOnDisk() === 'allow' && (await desktopWins()).length === 5,
      JSON.stringify({ rx, ry, asked: await asked(), grant: grantOnDisk(), n: (await desktopWins()).length }))
    const revoked = await win.evaluate(() => window.tangu.desktopWindow.revoke('dw-ask'))
    await pause(800)
    check('revoke closes its windows and forgets the answer', revoked === true && (await desktopWins()).length === 3 && grantOnDisk() === null,
      JSON.stringify({ revoked, n: (await desktopWins()).length, grant: grantOnDisk() }))
    const rx2 = await wopen('dw-ask', { layer: { float: 'desktop' }, form: 'bare', key: 'x' })
    await pause(600)
    check('after revoke the next open asks again', rx2.ok && (await asked()) === 2, JSON.stringify({ rx2, asked: await asked() }))
    await win.evaluate(() => window.tangu.desktopWindow.revoke('dw-ask'))
    await pause(600)

    // ⑦ 主窗藏起来
    mark('⑦ 主窗藏起来')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !/about:blank/.test(w.webContents.getURL()) && !/window=/.test(w.webContents.getURL()))?.hide())
    await pause(1200)
    const frames = await win.evaluate(() => new Promise((res) => {
      const d = window.__dw['dw-probe'].views[0].view.desktop; let n = 0; const t0 = performance.now()
      const step = () => { n++; if (performance.now() - t0 < 1000) d.requestFrame(step); else res(n) }
      d.requestFrame(step)
    }))
    const hiddenWins = await desktopWins()
    check('main window hidden: desktop windows stay visible and their frames keep running', hiddenWins.length === 3 && hiddenWins.every((w) => w.visible) && frames >= 30, JSON.stringify({ frames, n: hiddenWins.length }))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !/about:blank/.test(w.webContents.getURL()) && !/window=/.test(w.webContents.getURL()))?.showInactive())
    await pause(600)

    // ⑧ 停用 → 全关、清理跑了;再启用再开 → 回到上次的位置
    mark('⑧ 停用 → 全关、清理跑了;再启用再开 → 回到上次的位置')
    const lastBounds = (await desktopWins()).find((w) => w.id === w1.id)?.bounds
    await win.evaluate(() => {
      localStorage.setItem('amadeus.plugins.disabled', JSON.stringify(['dw-probe']))
      window.dispatchEvent(new StorageEvent('storage', { key: 'amadeus.plugins.disabled', newValue: JSON.stringify(['dw-probe']) }))
    })
    await pause(1500)
    const cleaned = await win.evaluate(() => window.__dw['dw-probe'].views.map((r) => r.cleaned))
    check('disabling the plugin closes all its desktop windows and runs its cleanups', (await desktopWins()).length === 0 && cleaned.every(Boolean), JSON.stringify(cleaned))
    await win.evaluate(() => {
      localStorage.setItem('amadeus.plugins.disabled', '[]')
      window.dispatchEvent(new StorageEvent('storage', { key: 'amadeus.plugins.disabled', newValue: '[]' }))
    })
    await win.waitForFunction(() => window.__dw['dw-probe'].views.length === 0 || window.__dw['dw-probe'].ctx !== undefined, null, { timeout: 15000 })
    await pause(1500)
    const ra = await wopen('dw-probe', { layer: { float: 'desktop' }, form: 'bare', key: 'a', size: { width: 120, height: 120 } })
    await pause(800)
    const back = (await desktopWins())[0]?.bounds
    check('re-enabled and reopened: back where it was', ra.ok && !!back && !!lastBounds && back.x === lastBounds.x && back.y === lastBounds.y, JSON.stringify({ ra, back, lastBounds }))

    // ⑩ ctx.ui.float('desktop') 照旧报错
    mark('⑩ ctx.ui.float(desktop) 照旧报错')
    check("ctx.ui.float('desktop') still throws", await win.evaluate(() => { try { window.__dw['dw-probe'].ctx.ui.float({ scope: 'desktop' }); return false } catch { return true } }))

    // ⑨ 主窗重载 → 全关
    mark('⑨ 主窗重载 → 全关')
    await win.reload()
    await win.waitForSelector('.dv-groupview', { timeout: 30000, state: 'attached' })
    await pause(1000)
    check('reloading the main window closes the desktop windows', (await desktopWins()).length === 0)

    // ⑪ 带着一只开着的宠物退出:先开一扇、挪个位置,收尾时退出要干净、位置要落盘
    mark('⑪ 开着小窗退出')
    await win.waitForFunction(() => !!window.__dw?.['dw-probe']?.ctx?.workspace?.open, null, { timeout: 30000 })
    if (process.env.FORSION_PLUGIN_WINDOWS_SHELL_ONLY === '1') {
      const trayPet = await wopen('dw-probe', { layer: { float: 'desktop' }, form: 'bare', key: 'tray', size: { width: 120, height: 120 } })
      await verifyWindowsTray(app, win, trayPet.window?.id ?? (await desktopWins())[0]?.id)
    }
    const rq = await wopen('dw-probe', { layer: { float: 'desktop' }, form: 'bare', key: 'q', size: { width: 120, height: 120 } })
    await pause(800)
    quitMoved = await win.evaluate(() => { const d = window.__dw['dw-probe'].views.at(-1).view.desktop; d.moveTo(d.workArea().x + 300, d.workArea().y + 250); return d.bounds() })
    await pause(300)
    check('a desktop window is open going into quit', rq.ok && (await desktopWins()).length === 1, JSON.stringify(rq))
  } finally {
    check('no renderer errors', errors.length === 0, errors.join(' | '))
    mark('closing')
    const child = app.process()
    const pid = child.pid
    const exit = child.exitCode === null
      ? new Promise(resolve => child.once('exit', code => resolve(code === 0)))
      : Promise.resolve(child.exitCode === 0)
    void app.evaluate(({ app }) => { setImmediate(() => app.quit()) }).catch(() => {})
    let timeout
    const closed = await Promise.race([exit, new Promise(resolve => { timeout = setTimeout(() => resolve(false), 20000) })])
    clearTimeout(timeout)
    if (!closed) { // 退不掉:采样主进程看卡在哪,再按 PID 收掉
      const out = path.join(temp, 'quit-sample.txt')
      try { require('child_process').execFileSync('sample', [String(pid), '1', '-file', out], { stdio: 'ignore' }) } catch {}
      console.log(`quit hung; sample at ${out}`)
      try { console.log(fs.readFileSync(path.join(temp, 'dialogs.log'), 'utf8').slice(0, 4000)) } catch { console.log('no dialogs logged') }
      try { process.kill(pid, 'SIGKILL') } catch {}
    }
    check('the app quits within 20 s', closed)
    if (quitMoved) {
      let saved = null
      try { saved = JSON.parse(fs.readFileSync(path.join(temp, 'userdata-dev', 'plugin-desktop-windows.json'), 'utf8')).bounds['dw-probe#q'] } catch { /* 没写 */ }
      check('quitting with a window open saves where it was moved', !!saved && saved.x === quitMoved.x && saved.y === quitMoved.y, JSON.stringify({ saved, quitMoved }))
    }
    // 主进程的未捕获异常:台架接住了(否则 Electron 弹错误框、退出卡死),这里照样算失败(11-26 抓到听写 broadcast 往已销毁的 webContents send)
    let uncaught = ''
    try { uncaught = fs.readFileSync(path.join(temp, 'dialogs.log'), 'utf8').split('\n\n').filter((b) => b.startsWith('uncaughtException')).join('\n\n') } catch { /* 没有记录 = 没有 */ }
    check('no uncaught exceptions in the main process', !uncaught, uncaught.slice(0, 1500))
    await stub.close?.()
    console.log(`screenshots: ${shots}`)
    const failed = results.filter((r) => !r).length
    console.log(`${results.length - failed}/${results.length} passed`)
    process.exitCode = failed ? 1 : 0
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1 }).finally(() => clearTimeout(watchdog))
