/** Windows cold-start/first-show probe. Run after build; never modifies the user's profile or display settings.
 * STARTUP_SYSTEM_SCALE=1.25 checks the actual OS scaling (no Chromium scale override).
 * Optional: STARTUP_DISPLAY_ID, STARTUP_MAXIMIZED=1, STARTUP_SYSTEM_REDUCED=1, STARTUP_SOFTWARE_GPU=1, STARTUP_CPU_RATE=6.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const assert = require('node:assert/strict')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const ROOT = path.resolve(__dirname, '..')
const OUT = path.join(ROOT, 'outputs/windows-startup')
const SYSTEM_SCALE = process.env.STARTUP_SYSTEM_SCALE ? Number(process.env.STARTUP_SYSTEM_SCALE) : null

async function main() {
  assert.equal(process.platform, 'win32', 'This probe requires Windows')
  fs.mkdirSync(OUT, { recursive: true })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-windows-startup-'))
  const stub = await startStubEngine({ sessions: [], messages: [], models: [] })
  const userdata = path.join(home, 'userdata')
  for (const dir of [userdata, `${userdata}-dev`]) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'probe' }))
  }
  // Observe the native window before the real main module constructs it.
  fs.writeFileSync(path.join(home, 'package.json'), JSON.stringify({ name: 'forsion-desktop', version: require('../package.json').version, type: 'module', main: 'probe.mjs' }))
  fs.writeFileSync(path.join(home, 'probe.mjs'), `
import { app, screen } from 'electron';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
app.setAppPath(${JSON.stringify(ROOT)});
globalThis.__startupProbe = { events: [] };
app.on('browser-window-created', (_event, win) => {
  if (globalThis.__startupProbe.observed) return;
  globalThis.__startupProbe.observed = true;
  globalThis.__startupProbe.windowId = win.id;
  if (process.env.STARTUP_CPU_RATE) {
    win.webContents.debugger.attach('1.3');
    globalThis.__startupProbe.cpuRate = Number(process.env.STARTUP_CPU_RATE);
    globalThis.__startupProbe.cpuThrottle = win.webContents.debugger.sendCommand('Emulation.setCPUThrottlingRate', { rate: globalThis.__startupProbe.cpuRate });
  }
  if (process.env.STARTUP_DISPLAY_ID) {
    const display = screen.getAllDisplays().find(d => String(d.id) === process.env.STARTUP_DISPLAY_ID);
    if (!display) throw new Error('Requested native display is unavailable');
    win.setBounds({ x: display.workArea.x + 80, y: display.workArea.y + 80, width: 1200, height: 820 });
  }
  // A pending top-level module also blocks DOMContentLoaded. On Windows software compositing this
  // prevents ready-to-show, so holding its request deadlocks the very first frame we need to inspect.
  // Complete it with a tiny module instead; release dynamically imports the real, unmodified entry.
  // The natural cold-start trace separately covers application parse/execute load without this hold.
  const heldEntry = ${JSON.stringify(path.join(home, 'held-entry.mjs'))};
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, (details, cb) => {
    const url = new URL(details.url);
    if (!url.pathname.includes('/assets/index-') || !url.pathname.endsWith('.js') || url.search ||
        (globalThis.__startupProbe.entryUrl && globalThis.__startupProbe.entryUrl !== details.url)) { cb({}); return; }
    globalThis.__startupProbe.entryUrl = details.url;
    url.searchParams.set('startup-probe-released', '1');
    writeFileSync(heldEntry, 'window.__startupProbeLoadEntry = () => import(' + JSON.stringify(url.href) + ');');
    cb({ redirectURL: pathToFileURL(heldEntry).href });
  });
  globalThis.__startupProbe.events.push({ event: 'created', visible: win.isVisible() });
  let painted = false;
  win.once('ready-to-show', () => {
    painted = true; globalThis.__startupProbe.events.push({ event: 'ready' });
    if (process.env.STARTUP_MAXIMIZED === '1') win.maximize();
  });
  win.once('show', async () => {
    globalThis.__startupProbe.events.push({ event: 'show', painted });
    const image = await win.webContents.capturePage();
    writeFileSync(process.env.STARTUP_FIRST_SHOT, image.toPNG());
    const size = image.getSize(), bits = image.toBitmap();
    const offset = (Math.floor(size.height * .45) * size.width + Math.floor(size.width * .03)) * 4;
    globalThis.__startupProbe.pixel = [...bits.subarray(offset, offset + 4)];
  });
});
await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'out/main/main.js')).href)});
`)
  let app
  const launch = async (label, scale = 1) => {
    app = await electron.launch({ args: [`--user-data-dir=${userdata}`, ...(!SYSTEM_SCALE ? [`--force-device-scale-factor=${scale}`] : []), ...(process.env.STARTUP_SOFTWARE_GPU === '1' ? ['--disable-gpu'] : []), '--lang=zh-CN', home], cwd: ROOT,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, STARTUP_FIRST_SHOT: path.join(OUT, `${label}-first.png`) } })
    return app.firstWindow()
  }
  const results = []
  let checks = 0
  const check = (name, ok) => { assert.ok(ok, name); checks++; console.log(`PASS ${name}`) }
  const releaseEntry = async (win) => {
    await win.evaluate(async () => {
      const splash = document.querySelector('#tangu-splash')
      if (!splash || splash.classList.contains('out')) throw new Error('Splash exited before application release')
      await window.__startupProbeLoadEntry()
    })
    await win.waitForFunction(() => !!document.querySelector('#root')?.firstChild)
  }
  // Start the exit deadline at release, including entry import and application mount.
  const releaseAndCheckExit = (win) => Promise.all([
    win.locator('#tangu-splash').waitFor({ state: 'detached', timeout: 15000 }),
    releaseEntry(win),
  ])
  const captureScene = async (win, label) => {
    // Capture the compositor directly while the initial scene is still mounted and the app is held.
    await win.waitForTimeout(1800)
    assert.ok(await win.locator('#tangu-splash .fts').count(), 'Capture must contain the startup scene')
    assert.equal(await win.evaluate(() => !!document.querySelector('#root')?.firstChild), false, 'Capture must precede application mount')
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.fromId(globalThis.__startupProbe.windowId).webContents.capturePage()).toPNG().toString('base64'))
    fs.writeFileSync(path.join(OUT, `${label}.png`), Buffer.from(png, 'base64'))
    const brandRect = await win.locator('.fts-brand').evaluate(node => {
      const r = node.getBoundingClientRect()
      return { x: Math.floor(r.x) - 8, y: Math.floor(r.y) - 8, width: Math.ceil(r.width) + 16, height: Math.ceil(r.height) + 16 }
    })
    const brand = await app.evaluate(async ({ BrowserWindow }, rect) => (await BrowserWindow.fromId(globalThis.__startupProbe.windowId).webContents.capturePage(rect)).toPNG().toString('base64'), brandRect)
    fs.writeFileSync(path.join(OUT, `${label}-brand.png`), Buffer.from(brand, 'base64'))
  }
  try {
    let win = await launch('seed')
    await win.waitForSelector('#tangu-splash .fts')
    await win.waitForFunction(() => typeof window.__startupProbeLoadEntry === 'function')
    await releaseEntry(win)
    await win.evaluate(() => {
      localStorage.setItem('forsion_default_space', 'tangu')
      localStorage.setItem('tangu_locale', 'zh')
    })
    for (const mode of ['light', 'dark']) {
      // Persist the actual renderer preferences, then cold-start the same isolated profile.
      await win.evaluate((mode) => { localStorage.setItem('forsion_theme', mode); localStorage.setItem('forsion_theme_pref', mode) }, mode)
      await app.close(); app = null
      for (const scale of SYSTEM_SCALE ? [SYSTEM_SCALE] : [1, 1.25, 1.5]) {
        const label = `${mode}-${scale}`
        win = await launch(label, scale)
        await win.waitForSelector('#tangu-splash .fts')
        await win.waitForFunction(() => typeof window.__startupProbeLoadEntry === 'function')
        const scene = await win.evaluate(() => {
          const splash = document.querySelector('#tangu-splash'), scene = splash.querySelector('.fts')
          const parts = [...scene.querySelectorAll('.crane-part')], brand = scene.querySelector('.fts-brand')
          const visible = (node) => { const r = node.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight }
          return { mode: document.documentElement.dataset.mode, scale: devicePixelRatio, parts: parts.length,
            inView: parts.every(visible) && visible(brand), classic: !!splash.querySelector('.tangu-splash-logo'),
            mediaReduce: matchMedia('(prefers-reduced-motion: reduce)').matches, nativeReduce: window.tangu.startupAppearance.prefersReducedMotion,
            reduce: splash.hasAttribute('data-reduced-motion'), performanceStill: splash.dataset.performanceStill, bitmap: [...scene.querySelectorAll('canvas')].map(c => [c.width, c.height]), animations: scene.getAnimations({ subtree: true }).length }
        })
        let native
        for (let attempt = 0; attempt < 50; attempt++) {
          native = await app.evaluate(() => globalThis.__startupProbe)
          if (native.pixel) break
          await win.waitForTimeout(50)
        }
        console.log(`${label}: native startup ${JSON.stringify(native)}`)
        check(`${label}: hidden at creation, shown only after first paint`, native.events[0].visible === false && native.events.find((e) => e.event === 'show')?.painted)
        check(`${label}: first visible frame has the selected background`, native.pixel?.slice(0, 3).every((channel) => mode === 'dark' ? channel < 80 : channel > 150))
        check(`${label}: crane and calligraphy fit at requested DPI`, scene.mode === mode && Math.abs(scene.scale - scale) < .02 && scene.inView && !scene.classic && scene.parts === 5)
        if (process.env.STARTUP_SOFTWARE_GPU === '1') check(`${label}: software compositing uses a complete static scene`, scene.performanceStill === 'software' && scene.animations === 0 && scene.bitmap.length === 0)
        await win.evaluate(() => {
          window.__startupFrames = []
          const scene = document.querySelector('#tangu-splash .fts')
          const frame = (at) => { window.__startupFrames.push(at); if (scene.isConnected) requestAnimationFrame(frame) }
          requestAnimationFrame(frame)
        })
        await captureScene(win, label)
        const system = await app.evaluate(async ({ app, BrowserWindow, screen }) => {
          const win = BrowserWindow.fromId(globalThis.__startupProbe.windowId);
          return { bounds: win.getBounds(), maximized: win.isMaximized(), displays: screen.getAllDisplays().map(d => ({ id: d.id, bounds: d.bounds, scale: d.scaleFactor })), gpu: await app.getGPUInfo('basic'), gpuFeatures: app.getGPUFeatureStatus() };
        })
        if (process.env.STARTUP_SYSTEM_REDUCED === '1') { console.log('NOTE native reduced motion', scene); check(`${label}: OS animation setting produces a complete still scene`, scene.reduce && scene.animations === 0) }
        results.push({ label, scene, native, system })
        await releaseAndCheckExit(win)
        const frames = await win.evaluate(() => window.__startupFrames)
        const gaps = frames.slice(1).map((at, i) => at - frames[i]).sort((a, b) => a - b)
        results[results.length - 1].timing = gaps.length ? { frames: frames.length, fps: 1000 * gaps.length / (frames.at(-1) - frames[0]), p95: gaps[Math.floor(gaps.length * .95)], max: gaps.at(-1) } : null
        check(`${label}: splash exits`, true)
        if (!SYSTEM_SCALE && scale !== 1.5) { await app.close(); app = null }
      }
      // Electron ignores the Chromium reduced-motion CLI flag on Windows. Emulate the renderer media preference explicitly.
      if (process.env.STARTUP_SYSTEM_REDUCED !== '1') await win.emulateMedia({ reducedMotion: 'reduce' })
      await win.reload({ waitUntil: 'commit' })
      await win.waitForSelector('#tangu-splash .fts')
      await win.waitForFunction(() => typeof window.__startupProbeLoadEntry === 'function')
      const reduced = await win.evaluate(() => {
        const scene = document.querySelector('#tangu-splash .fts')
        return { reduce: document.querySelector('#tangu-splash').hasAttribute('data-reduced-motion'), animations: scene.getAnimations({ subtree: true }).length,
          complete: [...scene.querySelectorAll('.crane-part')].every(part => getComputedStyle(part).maskImage === 'none') }
      })
      check(`${mode}: ${process.env.STARTUP_SYSTEM_REDUCED === '1' ? 'OS' : 'emulated'} reduced motion paints a complete still scene`, reduced.reduce && reduced.animations === 0 && reduced.complete)
      await captureScene(win, `${mode}-reduced`)
      await releaseAndCheckExit(win)
      check(`${mode}: reduced-motion splash exits`, true)
      results.push({ label: `${mode}-reduced-media`, reduced })
    }
    fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ checks, results }, null, 2))
    console.log(`${checks} checks passed; screenshots: ${OUT}`)
  } finally { if (app) await app.close(); await stub.close() }
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
