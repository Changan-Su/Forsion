/**
 * 侧栏透出桌面(原生窗口玻璃)真窗口回归:mac = vibrancy,Windows 11 22H2+ = DWM Acrylic。
 * 主窗正后方垫一扇洋红实色窗,整屏截图(desktopCapturer,含 DWM 合成)量 ribbon 中段的颜色:
 *   A 毛玻璃开 + 侧栏透出桌面开 → <html data-native-glass="on">,ribbon 偏洋红(透出后面那扇窗)
 *   B 侧栏透出桌面关          → data-native-glass="off",ribbon 回实色,不带洋红
 *   C 毛玻璃关(侧栏透出桌面开) → 同 B
 * 本机不支持原生玻璃(Windows 10 / Linux)时只核 A 走成 off 且设置里能读到 support=0,不量像素。
 * npm run build && node scripts/window-glass.check.cjs [--shot]
 * --shot:三张窗口内容区截图(取自整屏截图)写进系统临时目录,路径打在输出里;不支持原生玻璃时不拍。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')

const ROOT = path.join(__dirname, '..')
const SHOT = process.argv.includes('--shot')
const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ` | ${JSON.stringify(detail)}`}`)
}

/** 垫在主窗后面的洋红窗:同位置同尺寸,不抢焦点;主窗置顶保证在它前面。 */
async function placeBackdrop(app) {
  await app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find((w) => w.isVisible() && !w.__glassBackdrop)
    const b = main.getBounds()
    const back = new BrowserWindow({ ...b, frame: false, backgroundColor: '#ff00ff', focusable: false, skipTaskbar: true, show: false })
    back.__glassBackdrop = true
    back.loadURL('data:text/html,<html style="background:%23ff00ff"></html>')
    back.showInactive()
    main.setAlwaysOnTop(true)
    main.focus()
  })
}

/** 整屏截图,取 ribbon 竖直中段一块的平均色(物理像素 = DIP × 缩放)。 */
async function sample(app, rect, shotPath) {
  return app.evaluate(async ({ BrowserWindow, desktopCapturer, screen }, { rect, shotPath }) => {
    const main = BrowserWindow.getAllWindows().find((w) => w.isVisible() && !w.__glassBackdrop)
    const content = main.getContentBounds()
    const display = screen.getDisplayMatching(content)
    const scale = display.scaleFactor
    const size = { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) }
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
    const src = sources.find((s) => String(s.display_id) === String(display.id)) ?? sources[0]
    const img = src.thumbnail
    const ox = (content.x - display.bounds.x) * scale, oy = (content.y - display.bounds.y) * scale
    const png = shotPath
      ? img.crop({ x: Math.round(ox), y: Math.round(oy), width: Math.round(content.width * scale), height: Math.round(content.height * scale) }).toPNG().toString('base64')
      : null
    const crop = img.crop({
      x: Math.round(ox + (rect.x + rect.width / 2 - 4) * scale), y: Math.round(oy + (rect.y + rect.height / 2 - 20) * scale),
      width: Math.round(8 * scale), height: Math.round(40 * scale),
    })
    const bmp = crop.toBitmap() // BGRA
    let r = 0, g = 0, b = 0
    const n = bmp.length / 4
    for (let i = 0; i < bmp.length; i += 4) { b += bmp[i]; g += bmp[i + 1]; r += bmp[i + 2] }
    return { color: { r: Math.round(r / n), g: Math.round(g / n), b: Math.round(b / n) }, png }
  }, { rect, shotPath }).then(({ color, png }) => {
    if (png) fs.writeFileSync(shotPath, Buffer.from(png, 'base64'))
    return color
  })
}

/** 洋红度:红蓝都高于绿多少。实色侧栏(灰 / 奶油 / 深灰)≈ 0,透出洋红明显为正。 */
const magenta = (c) => Math.min(c.r, c.b) - c.g

async function state(win) {
  return win.evaluate(() => {
    const root = document.documentElement
    const rb = document.querySelector('.rb')
    const r = rb?.getBoundingClientRect()
    return {
      nativeGlass: root.dataset.nativeGlass ?? null, support: root.dataset.nativeGlassSupport ?? null,
      glass: root.dataset.glass ?? null, glassWindow: root.dataset.glassWindow ?? null, theme: root.dataset.theme ?? null,
      rbBg: rb ? getComputedStyle(rb).backgroundColor : null,
      rect: r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null,
    }
  })
}

async function setPrefs(win, prefs) {
  await win.evaluate((p) => { for (const [k, v] of Object.entries(p)) v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v) }, prefs)
  await win.reload()
  await win.waitForSelector('.rb', { timeout: 30000 })
  await win.waitForTimeout(1500) // 等材质 IPC 应答 + DWM 过渡
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) throw new Error('先 npm run build')
  const testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-window-glass-'))
  let app
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${path.join(testHome, 'userdata')}`, '--lang=zh-CN', ROOT], cwd: ROOT,
      env: { ...process.env, TANGU_HOME: testHome },
    })
    const win = await app.firstWindow()
    await win.waitForSelector('#root')
    await win.waitForTimeout(2500)
    for (const label of ['跳过引导', 'Skip']) {
      const button = win.getByText(label, { exact: true }).first()
      if (await button.count()) { await button.click(); break }
    }
    await win.waitForSelector('.rb', { timeout: 30000 })
    await setPrefs(win, { forsion_theme_lang: 'genesis-2', forsion_glass: 'on', forsion_glass_window: null })
    await placeBackdrop(app)
    await win.waitForTimeout(800)

    const shot = (tag) => SHOT ? path.join(os.tmpdir(), `forsion-window-glass.${tag}.png`) : undefined
    const a = await state(win)
    check('A genesis-2 + 毛玻璃开:主进程给了支持判定', a.support === '1' || a.support === '0', a)
    const supported = a.support === '1'
    // 本机该支持却报不支持 = 回归,不许跳过像素检查报绿
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(os.release())
    const expected = process.platform === 'darwin' || (process.platform === 'win32' && !!m && Number(m[3]) >= 22621)
    check('A 支持判定与本机系统一致', supported === expected, { release: os.release(), platform: process.platform, support: a.support })
    if (!supported) {
      check('A 本机不支持原生玻璃时 data-native-glass=off', a.nativeGlass === 'off', a)
    } else {
      check('A 原生玻璃生效 data-native-glass=on', a.nativeGlass === 'on', a)
      const ca = await sample(app, a.rect, shot('a-on'))
      check('A ribbon 透出后面的洋红窗', magenta(ca) > 12, { color: ca, magenta: magenta(ca) })

      await setPrefs(win, { forsion_glass_window: 'off' })
      const b = await state(win)
      check('B 关掉侧栏透出桌面:data-native-glass=off', b.nativeGlass === 'off' && b.glassWindow === 'off', b)
      const cb = await sample(app, b.rect, shot('b-window-off'))
      check('B ribbon 回实色,不带洋红', magenta(cb) <= 4, { color: cb, magenta: magenta(cb) })

      await setPrefs(win, { forsion_glass_window: 'on', forsion_glass: 'off' })
      const c = await state(win)
      check('C 毛玻璃关:data-native-glass=off', c.nativeGlass === 'off' && c.glass === 'off', c)
      const cc = await sample(app, c.rect, shot('c-glass-off'))
      check('C ribbon 回实色,不带洋红', magenta(cc) <= 4, { color: cc, magenta: magenta(cc) })
    }
    if (SHOT && supported) console.log('shots:', ['a-on', 'b-window-off', 'c-glass-off'].map(shot).join(' '))
  } finally {
    await app?.close().catch(() => {})
  }
  const failed = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - failed} passed / ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

main().catch((err) => { console.error(err); process.exit(1) })
