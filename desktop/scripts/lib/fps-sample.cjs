// Share the same focus, display and Chromium-frame checks across the two probes.
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const { sleep } = require('./uiux-electron.cjs')

function powerPlan() {
  if (process.platform !== 'win32') return
  try {
    const plan = execFileSync('powercfg.exe', ['/getactivescheme'], { windowsHide: true, timeout: 5000 }).toString()
    const key = plan.match(/\b[a-f0-9]{8}-/i)?.[0].toLowerCase()
    return ({ '381b4222-': 'balanced', '8c5e7fda-': 'performance', 'a1841308-': 'saver' })[key] || 'custom'
  } catch { return 'unknown' }
}

async function display(app, win) {
  await win.bringToFront()
  const handle = await app.browserWindow(win)
  try {
    await handle.evaluate(w => { if (w.isMinimized()) w.restore(); w.show(); w.focus() })
  } finally { await handle.dispose() }
  const info = await app.evaluate(async ({ screen, app, BrowserWindow, powerMonitor }) => {
    const focused = BrowserWindow.getFocusedWindow()
    if (!focused?.isVisible() || focused.isMinimized()) throw Error('No visible focused window')
    const d = screen.getDisplayMatching(focused.getBounds())
    const gpu = (await app.getGPUInfo('basic')).gpuDevice || []
    const { vendorId, deviceId, driverVersion } = gpu.find(g => g.active) || gpu[0] || {}
    const status = app.getGPUFeatureStatus()
    return { electron: process.versions.electron, chrome: process.versions.chrome, hz: d.displayFrequency,
      scale: d.scaleFactor, screens: screen.getAllDisplays().length, battery: powerMonitor.isOnBatteryPower(),
      vendorId, deviceId, driverVersion, compositing: status.gpu_compositing, raster: status.rasterization }
  })
  console.log('DISPLAY ' + JSON.stringify({ platform: process.platform, release: os.release(), plan: powerPlan(), ...info }))
  return info
}

async function openSession(win, zoom, messages) {
  await win.bringToFront()
  const row = win.locator('.t2s-srow, .t2o-row').filter({ hasText: 'Probe session one' }).first()
  await row.click({ timeout: 12_000 })
  await win.locator('.t2-chat-view[data-session-id="fx-p1"]').first().waitFor({ timeout: 12_000 })
  if (messages) await win.locator('.t2-stream .t2-content, .t2-stream .t2-user').first().waitFor({ timeout: 12_000 })
  await sleep(1500)
  const scale = await win.evaluate(() => Number(getComputedStyle(document.body).zoom))
  if (Math.abs(scale - zoom) > 0.001) throw Error('App zoom did not apply')
}

async function start(win, id) {
  return win.evaluate(id => {
    const lost = () => { window.__fps.lost = true }
    window.__fps.lost = document.hidden || !document.hasFocus()
    window.__fps.done = () => {
      window.removeEventListener('blur', lost)
      document.removeEventListener('visibilitychange', lost)
    }
    window.addEventListener('blur', lost)
    document.addEventListener('visibilitychange', lost)
    performance.mark('fps|' + id + '|s')
    return performance.now()
  }, id)
}
async function finish(win, id, start, name) {
  const r = await win.evaluate(([id, a]) => {
    performance.mark('fps|' + id + '|e')
    const { lost, done, t, loaf } = window.__fps
    done()
    return { lost: lost || document.hidden || !document.hasFocus(), t: t.filter(x => x >= a), loaf: loaf.filter(x => x.s >= a) }
  }, [id, start])
  if (r.lost || r.t.length < 2) throw Error(name + ' lost focus or has no frame intervals')
  return r
}

function validate(results, trace) {
  if (!results.some(r => r.name !== '静止')) throw Error('No motion samples')
  for (const { name, id, raf, kind, cfg } of results) {
    if (name === '静止') continue // Idle need not present frames.
    const f = trace.out[id]
    if (!raf?.n || !f?.want || f.shown + f.partial + f.dropped !== f.want) throw Error(name + ' missing Chromium frames')
    if (process.env.FPS_SUMMARY) console.log('FRAME ' + JSON.stringify({
      name, kind, cfg, frames: f.want, full: f.shown, partial: f.partial, dropped: f.dropped,
      p95: raf.p95, max: raf.max, gap: f.shown >= 2 ? f.gap : null, cpu: f.cpu, longest: f.maxTask,
    }))
  }
}

module.exports = { display, openSession, start, finish, validate }
