/**
 * A plugin's files and clipboard permission in the real Forsion window on Windows, with the real mouse, Explorer and Notepad:
 * dragging files out and in, letting go early, holding a drag, a Mini tucked at the screen edge that opens under a dragged
 * file, the Mini height a Space recipe asks for, the clipboard question, and pasting into Notepad from the Mini.
 * Every check runs even when an earlier one failed. windows-clipboard.check.cjs covers what the watcher reads.
 * ⚠️ Overwrites the clipboard, moves the mouse and types. Run it on a CI or test machine, not on a desktop in use,
 * on one screen of at least 1600 x 900 at 100% (SCALE=1.25 changes the app's own scale only):
 *   npm run build && node scripts/windows-plugin-files.check.cjs --take-over-desktop
 * OUT=<folder> keeps a picture of the screen for each failure.
 * Not covered: a second screen, real USB sticks and network drives, Office, browsers, elevated windows.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { setTimeout: delay } = require('node:timers/promises')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const ROOT = path.resolve(__dirname, '..')
const SCALE = Number(process.env.SCALE || 1)
const ID = 'files-probe'

async function until(what, check, ms = 15_000) {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await delay(100)
  }
}
function startUser(script) {
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'lib', script)], { windowsHide: true })
  const waiting = new Map()
  let seq = 0
  child.stderr.on('data', (d) => process.stderr.write(d))
  child.on('exit', () => { for (const w of waiting.values()) w.reject(new Error(`${script} stopped`)); waiting.clear() })
  createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line.replace(/^\uFEFF/, ''))
    const w = waiting.get(reply.id)
    waiting.delete(reply.id)
    if (reply.error) w.reject(new Error(reply.error)); else w.resolve(reply)
  })
  const op = (name, args = {}) => new Promise((resolve, reject) => {
    waiting.set(++seq, { resolve, reject })
    child.stdin.write(JSON.stringify({ op: name, marks: [], values: [], hold: 0, ...args, id: seq }) + '\n')
  })
  return { op, stop: () => child.kill() }
}

const PLUGIN = `
const mount = (el) => {
  el.innerHTML = '<div data-probe style="position:absolute;inset:0;padding:12px;background:#345;color:#fff;font:14px sans-serif">'
    + '<p data-out draggable="true" style="padding:24px;margin:0 0 12px;background:#b52">drag out</p>'
    + '<button data-paste style="width:160px;height:40px;margin-bottom:12px">paste</button>'
    + '<p data-drop style="height:180px;margin:0;background:#273">drop here</p></div>'
  const q = (s) => el.querySelector(s)
  q('[data-out]').ondragstart = async (e) => {
    e.preventDefault()
    const run = { at: Date.now() }
    window.__probe.drags.push(run)
    try { run.reply = await ctx.files.startDrag(window.__probe.what) } catch (x) { run.error = String(x) }
    run.ms = Date.now() - run.at
  }
  const drop = q('[data-drop]')
  drop.ondragover = (e) => { e.preventDefault(); e.stopPropagation() }
  drop.ondrop = async (e) => {
    e.preventDefault(); e.stopPropagation()
    const paths = [...e.dataTransfer.files].map((f) => ctx.files.pathOf(f))
    window.__probe.drops.push({ paths, stat: await ctx.files.stat(paths) })
  }
  q('[data-paste]').onclick = async () => { window.__probe.pastes.push(await ctx.clipboard.pasteToLastApp({ text: window.__probe.text })) }
}
window.__probe = { ctx, what: null, text: '', drags: [], drops: [], pastes: [], events: [] }
ctx.registerView({ id: 'main', title: 'Files probe', mount })
ctx.registerView({ id: 'card', title: 'Files probe card', mount })
`

async function main() {
  if (process.platform !== 'win32') throw new Error('Windows only')
  if (!process.argv.includes('--take-over-desktop')) throw new Error('This moves the mouse and types. Pass --take-over-desktop to run it.')
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-win-files-')))
  const dir = (name) => { const p = path.join(home, name); fs.mkdirSync(p, { recursive: true }); return p }
  const vault = dir('Vault'), source = dir('source'), userData = path.join(home, 'userdata')
  const put = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p }
  const files = [put(path.join(source, 'plain.txt'), 'plain\n'), put(path.join(source, '季度 报告 #1.txt'), 'second\n'), put(path.join(source, 'third.bin'), 'x'.repeat(300_000))]
  const folder = path.join(source, 'a folder')
  put(path.join(folder, 'inside.txt'), 'inside\n')
  put(path.join(vault, 'sample.txt'), 'sample\n'); put(path.join(vault, 'Sub', 'deep.txt'), 'deep\n')
  put(path.join(home, 'plugins', ID, 'manifest.json'), JSON.stringify({ id: ID, name: 'Files probe', version: '1.0.0', apiVersion: 1, main: 'main.js', isDesktopOnly: true, capabilities: ['clipboard', 'pasteToApp'] }))
  put(path.join(home, 'plugins', ID, 'main.js'), PLUGIN)
  put(path.join(home, 'plugins', ID, 'spaces', 'files-probe-space', 'space.json'), JSON.stringify({
    id: 'files-probe-space', name: { zh: 'Files probe', en: 'Files probe' }, icon: 'boxes', layout: { main: [{ type: `plugin:${ID}:main` }], left: [], right: [] },
    requires: { views: [`plugin:${ID}:main`] }, mini: { view: { type: `plugin:${ID}:card` }, mainView: { type: `plugin:${ID}:main` }, height: 520 },
  }))
  const stub = await startStubEngine()
  // Stands in for a reply that is streaming while the user drags: one request every 100 ms from the page.
  const beat = http.createServer((_q, s) => { s.setHeader('Access-Control-Allow-Origin', '*'); s.end('ok') })
  await new Promise((r) => beat.listen(0, '127.0.0.1', r))
  put(path.join(`${userData}-dev`, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e', cloudUrl: 'http://127.0.0.1:9', browserEnabled: false, unitHostEnabled: false }))
  put(path.join(`${userData}-dev`, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault, vaults: [{ root: vault }] }))

  const user = startUser('windows-file-drag-user.ps1'), other = startUser('windows-clipboard-user.ps1')
  const failed = []
  let passed = 0, app, win, pid, drops = 0
  const only = process.env.ONLY && new RegExp(process.env.ONLY)
  const check = async (name, run) => {
    if (only && !only.test(name)) return
    try { const note = await run(); passed++; console.log(`PASS ${name}${note ? ` — ${note}` : ''}`) } catch (e) {
      failed.push(name); console.log(`FAIL ${name}\n     ${String(e?.message || e).slice(0, 3000).replaceAll('\n', '\n     ')}`)
      if (process.env.OUT) await user.op('capture', { path: path.join(process.env.OUT, `fail-${SCALE}-${failed.length}.jpg`) }).catch(() => {})
    }
  }
  const launch = async () => {
    app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=en-US', ...(SCALE === 1 ? [] : [`--force-device-scale-factor=${SCALE}`]), ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
    app.process().stderr?.on('data', (d) => { if (/clipboard|drag/i.test(d)) process.stdout.write(`APP ${d}`) })
    win = await app.firstWindow()
    await win.waitForSelector('#root', { timeout: 60_000 })
    await skipOnboarding(win)
    await until('the plugin is loaded', () => win.evaluate(() => !!window.__probe).catch(() => false), 60_000)
    pid = await app.evaluate(({ BrowserWindow, screen }, url) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL() === url), a = screen.getPrimaryDisplay().workArea
      w.unmaximize(); w.setMinimumSize(400, 300); w.setBounds({ x: a.x, y: a.y, width: Math.round(a.width * 0.52), height: a.height }); w.show(); w.focus()
      globalThis.__ticks = []
      setInterval(() => globalThis.__ticks.push(Date.now()), 100)
      return process.pid
    }, win.url())
    await delay(800)
  }
  /** Screen pixels of the middle of an element (or `at` = fractions of its size). */
  const at = async (page, selector, [fx, fy] = [0.5, 0.5]) => {
    const box = await page.locator(selector).first().boundingBox()
    assert.ok(box, `${selector} is not on the page`)
    const geo = await app.evaluate(({ BrowserWindow, screen }, url) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL() === url), b = w.getContentBounds()
      return { ...screen.dipToScreenPoint({ x: b.x, y: b.y }), zoom: w.webContents.getZoomFactor() * screen.getDisplayMatching(b).scaleFactor }
    }, page.url())
    return { x: Math.round(geo.x + (box.x + box.width * fx) * geo.zoom), y: Math.round(geo.y + (box.y + box.height * fy) * geo.zoom) }
  }
  const area = () => app.evaluate(({ screen }) => { const d = screen.getPrimaryDisplay(), a = d.workArea; return screen.dipToScreenRect(null, a) })
  const play = (...steps) => user.op('play', { steps: steps.join(' ').replace(/-?\d+\.\d+/g, (n) => Math.round(n)) })
  const probe = (page, key) => page.evaluate((k) => window.__probe[k], key)
  const reset = (page) => page.evaluate(() => { for (const k of ['drags', 'drops', 'pastes', 'events']) window.__probe[k].length = 0 })
  const front = async () => { await app.evaluate(({ BrowserWindow }, url) => { const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL() === url); w.show(); w.focus() }, win.url()); await delay(200) }
  const right = async () => { const a = await area(); return { x: Math.round(a.x + a.width * 0.54), y: a.y + 40, w: Math.round(a.width * 0.27), h: Math.round(a.height * 0.7) } }
  /** A fresh empty folder in an Explorer window on the right; `spot` is empty space in it. */
  const receiver = async () => {
    const target = dir(`target-${++drops}`), r = await right()
    await user.op('explorer', { dir: target, ...r })
    const spot = { x: Math.round(r.x + r.w * 0.7), y: Math.round(r.y + r.h * 0.75) }
    return { target, spot, list: () => fs.readdirSync(target).sort(), close: () => user.op('closeExplorer', { dir: target }) }
  }
  const alive = async () => { const t = Date.now(); assert.equal(await Promise.race([win.evaluate(() => 1), delay(3000).then(() => 0)]), 1, 'the window stopped answering'); assert.ok(await Promise.race([app.evaluate(() => true), delay(3000).then(() => false)]), 'the main process stopped answering'); return Date.now() - t }
  const dragOut = async (what, expected) => {
    const r = await receiver()
    try {
      await reset(win); await win.evaluate((w) => { window.__probe.what = w }, what); await front()
      const from = await at(win, '[data-out]')
      assert.notEqual((await user.op('pidAt', r.spot)).pid, pid, 'Explorer is not at the drop point')
      await play(`m:${from.x},${from.y}`, 'w:150', 'd', 'w:80', `g:${from.x + 20},${from.y + 10},100`, 'w:400', `g:${r.spot.x},${r.spot.y},600`, 'w:400', 'u')
      const run = await until('startDrag answers', async () => { const [d] = await probe(win, 'drags'); return d && (d.reply || d.error) ? d : null }, 10_000)
      await until(`Explorer gets ${expected}; it has ${r.list()}`, () => JSON.stringify(r.list()) === JSON.stringify([...expected].sort()), 10_000).catch((e) => { throw new Error(`${e.message}\nnow ${r.list()}; ${JSON.stringify(run)}`) })
      return { ...r, run }
    } finally { await r.close() }
  }

  try {
    await Promise.all([user.op('play', { steps: '' }), other.op('front')])
    await launch()
    console.log('INFO', JSON.stringify(await app.evaluate(({ screen }) => ({ windows: process.getSystemVersion(), electron: process.versions.electron, display: screen.getPrimaryDisplay().size, scale: screen.getPrimaryDisplay().scaleFactor }))))
    await win.evaluate(() => window.__probe.ctx.openView('main'))
    await win.locator('[data-out]:visible').first().waitFor({ timeout: 15_000 })

    // ── files out ──
    await check('one file dragged out lands in Explorer as a copy; the original stays', async () => {
      const r = await dragOut({ paths: [files[0]] }, ['plain.txt'])
      assert.equal(fs.readFileSync(path.join(r.target, 'plain.txt'), 'utf8'), 'plain\n'); assert.ok(fs.existsSync(files[0]))
      assert.equal(r.run.reply.started, 1)
      return JSON.stringify(r.run)
    })
    await check('three files and a folder in one drag', async () => {
      const r = await dragOut({ paths: [...files, folder] }, ['a folder', ...files.map((f) => path.basename(f))])
      for (const f of files) assert.deepEqual(fs.readFileSync(path.join(r.target, path.basename(f))), fs.readFileSync(f))
      assert.equal(fs.readFileSync(path.join(r.target, 'a folder', 'inside.txt'), 'utf8'), 'inside\n'); assert.ok([...files, folder].every((f) => fs.existsSync(f)))
    })
    await check('data without a file becomes a real file', async () => {
      const r = await receiver()
      try {
        await reset(win); await win.evaluate(() => { window.__probe.what = { data: [{ name: '截图 1.txt', bytes: new TextEncoder().encode('from memory') }] } }); await front()
        const from = await at(win, '[data-out]')
        await play(`m:${from.x},${from.y}`, 'w:150', 'd', 'w:80', `g:${from.x + 20},${from.y + 10},100`, 'w:400', `g:${r.spot.x},${r.spot.y},600`, 'w:400', 'u')
        await until('the file lands', () => r.list().length === 1)
        assert.equal(fs.readFileSync(path.join(r.target, '截图 1.txt'), 'utf8'), 'from memory')
      } finally { await r.close() }
    })
    await check('let go early, 20 times: nothing lands in the window the pointer goes to next, the app keeps answering', async () => {
      const r = await receiver(), seen = []
      try {
        await win.evaluate((w) => { window.__probe.what = w }, { paths: files }); await front()
        const from = await at(win, '[data-out]')
        for (const hold of [0, 5, 10, 20, 30, 40, 60, 80, 120, 200, 0, 5, 10, 20, 30, 40, 60, 80, 120, 200]) {
          await reset(win)
          await play(`m:${from.x},${from.y}`, 'w:120', 'd', 'w:40', `m:${from.x + 6},${from.y + 3}`, 'w:8', `m:${from.x + 14},${from.y + 6}`, `w:${hold}`, 'u', `m:${r.spot.x},${r.spot.y}`)
          const slow = await alive()
          await delay(300)
          const [d] = await probe(win, 'drags')
          seen.push(`${hold}ms ${!d ? 'no dragstart' : d.reply?.released ? 'released' : d.reply ? `started ${d.reply.started} in ${d.ms}ms` : `pending ${d.error || ''}`}${slow > 500 ? ` answered after ${slow}ms` : ''}`)
        }
        await delay(1500)
        assert.deepEqual(r.list(), [], seen.join('; '))
        assert.ok(!seen.some((s) => s.includes('pending')), seen.join('; '))
        assert.equal((await user.op('pidAt', r.spot)).pid !== pid, true)
      } finally { await r.close() }
      await dragOut({ paths: [files[0]] }, ['plain.txt']) // and the next real drag still works
      return seen.join('; ')
    })
    await check('a drag held for 10 seconds: the page and its requests go on, calls to the main process wait and are answered afterwards', async () => {
      const url = `http://127.0.0.1:${beat.address().port}/`
      const r = await receiver()
      try {
        await reset(win); await win.evaluate((w) => { window.__probe.what = w }, { paths: [files[0]] }); await front()
        await win.evaluate((u) => { window.__page = []; window.__net = []; window.__ipc = []; window.__timers = [setInterval(() => window.__page.push(Date.now()), 100), setInterval(() => { fetch(u).then(() => window.__net.push(Date.now())).catch(() => {}) }, 100), setInterval(() => { window.__probe.ctx.files.stat([]).then(() => window.__ipc.push(Date.now())) }, 100)] }, url)
        const from = await at(win, '[data-out]')
        const start = Date.now()
        await play(`m:${from.x},${from.y}`, 'w:150', 'd', 'w:80', `g:${from.x + 20},${from.y + 10},100`, 'w:400', `g:${r.spot.x},${r.spot.y},600`, 'w:10000', 'u')
        const end = Date.now()
        await until('it lands', () => r.list().length === 1)
        const gap = (list) => { const t = [start + 1500, ...list.filter((x) => x > start + 1500 && x < end - 300), end - 300]; return Math.max(...t.slice(1).map((x, i) => x - t[i])) }
        const main = gap(await app.evaluate(() => globalThis.__ticks)), page = gap(await win.evaluate(() => window.__page)), net = gap(await win.evaluate(() => window.__net)), ipc = gap(await win.evaluate(() => window.__ipc))
        await win.evaluate(() => window.__timers.forEach(clearInterval))
        // Windows gives startDrag back when the drag ends; until then Electron delivers no calls from pages to the main process.
        const note = `longest pause: main process timers ${main}ms, page ${page}ms, its requests ${net}ms, its calls to the main process ${ipc}ms`
        assert.ok(Math.max(main, page, net) < 1000, note)
        const sent = await win.evaluate(async () => { const n = window.__ipc.length; await window.__probe.ctx.files.stat([]); return n })
        assert.ok(sent > 80, `calls to the main process were lost: ${sent} answered`)
        return note
      } finally { await r.close() }
    })
    await check('Esc cancels a drag; nothing lands', async () => {
      const r = await receiver()
      try {
        await reset(win); await front()
        const from = await at(win, '[data-out]')
        await play(`m:${from.x},${from.y}`, 'w:150', 'd', 'w:80', `g:${from.x + 20},${from.y + 10},100`, 'w:400', `g:${r.spot.x},${r.spot.y},400`, 'w:200', 'e', 'w:200', 'u')
        await alive(); await delay(800)
        assert.deepEqual(r.list(), [])
      } finally { await r.close() }
    })

    // ── files in ──
    const dragIn = async (names, page, selector, extra = []) => {
      const r = await right()
      await user.op('explorer', { dir: source, ...r })
      await user.op('select', { dir: source, names })
      const { box } = await user.op('item', { dir: source, name: names[0] })
      const from = { x: box.x + Math.min(60, Math.round(box.w / 3)), y: box.y + Math.round(box.h / 2) }
      await reset(page)
      const to = extra.length ? null : await at(page, selector)
      await play(`m:${from.x},${from.y}`, 'w:200', 'd', 'w:150', `g:${from.x + 15},${from.y + 12},150`, 'w:100', ...(to ? [`g:${to.x},${to.y},700`, 'w:400', 'u'] : extra))
      return until('the plugin gets the drop', async () => (await probe(page, 'drops'))[0], 8000)
    }
    const long = path.join(source, 'n'.repeat(120), 'm'.repeat(120), 'long name.txt')
    put(`\\\\?\\${long}`, 'long\n')
    for (const [name, names] of [['one file', ['plain.txt']], ['several files, Chinese, spaces and #', files.map((f) => path.basename(f))], ['a folder', ['a folder']]]) {
      await check(`dropped from Explorer: ${name}`, async () => {
        const d = await dragIn(names, win, '[data-drop]')
        assert.deepEqual([...d.paths].sort(), names.map((n) => path.join(source, n)).sort())
        assert.ok(d.stat.every((s) => s.state === 'ok'), JSON.stringify(d.stat))
        assert.equal(d.stat[0].kind, names[0] === 'a folder' ? 'folder' : 'file')
      })
    }
    await user.op('closeExplorer', { dir: source })

    // ── the Files panel ──
    await check('Ctrl-drag a file and a folder from the Files panel to Explorer; Alt works when it is let go before the drop', async () => {
      await win.locator('.rb-space[aria-label="Tangu"]').first().click({ timeout: 15_000 })
      await delay(2500)
      const edge = win.locator('.dv-edge-right')
      if ((await edge.getAttribute('aria-pressed')) !== 'true') await edge.click({ timeout: 10_000 })
      await win.locator('.wb-tab--icon:not(.wb-tab--left)[data-view-type="workspace"]').first().click({ timeout: 10_000 })
      const row = (name) => win.locator('.t2sf-row', { hasText: name }).first()
      for (let i = 0; i < 6 && !(await row('sample.txt').isVisible().catch(() => false)); i++) { await win.locator('.t2s-group:has-text("Vault") .t2s-group-toggle').first().click().catch(() => {}); await delay(1000) }
      for (const [name, hold] of [['sample.txt', 'c'], ['Sub', 'c'], ['sample.txt', 'a']]) {
        await row(name).waitFor({ timeout: 5000 })
        await row(name).evaluate((el) => { document.querySelectorAll('[data-e2e-row]').forEach((x) => x.removeAttribute('data-e2e-row')); el.setAttribute('data-e2e-row', '') })
        const r = await receiver()
        try {
          await front()
          const from = await at(win, '[data-e2e-row]', [0.3, 0.5])
          await play(`m:${from.x},${from.y}`, 'w:150', hold, 'w:60', 'd', 'w:80', `g:${from.x + 14},${from.y + 6},100`, 'w:500', ...(hold === 'a' ? ['A'] : []), `g:${r.spot.x},${r.spot.y},600`, 'w:400', 'u', 'w:100', hold.toUpperCase())
          await until(`${name} lands; Explorer has ${r.list()}`, () => r.list().length === 1, 8000)
          assert.deepEqual(r.list(), [name]); assert.ok(fs.existsSync(path.join(vault, name)))
        } finally { await r.close() }
      }
    })

    // ── Mini ──
    let mini
    const miniBox = () => app.evaluate(({ BrowserWindow, screen }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('window=mini'))
      if (!w) return null
      const b = w.getContentBounds(), a = screen.getDisplayMatching(b).workArea
      const left = Math.abs(b.x - a.x) <= 2, right = Math.abs(b.x + b.width - a.x - a.width) <= 2
      return { visible: w.isVisible(), edge: left === right ? null : left ? 'left' : 'right', hwnd: w.getNativeWindowHandle().readBigUInt64LE().toString() }
    })
    const openMini = async () => {
      await win.evaluate(() => window.__probe.ctx.workspace.open('main', { layer: { float: 'desktop' } }))
      mini = await until('the Mini opens', () => app.windows().find((w) => !w.isClosed() && w.url().includes('window=mini')), 20_000)
      await mini.locator('[data-drop]').waitFor({ timeout: 30_000 })
      await delay(800)
      return mini.locator('.mini-card-shell').boundingBox()
    }
    /** How much of the card shows, in its own pixels. */
    const shown = () => mini.evaluate(() => { const x = document.querySelector('.mini-card-shell').getBoundingClientRect(); return Math.round(Math.min(innerWidth, x.right) - Math.max(0, x.left)) })
    const stripX = (a, edge) => Math.round(edge === 'left' ? a.x + 6 * SCALE : a.x + a.width - 7 * SCALE)
    const miniDrop = async (edge) => {
      const b = await miniBox(), a = await area(), tucked = await shown()
      assert.ok(b?.visible && b.edge === edge && tucked > 0 && tucked < 40, `expected Mini at ${edge}, got ${b?.edge} with ${tucked}px showing`)
      const x = stripX(a, edge), y = Math.round(a.y + 400 * SCALE)
      assert.equal((await user.op('pidAt', { x, y })).pid, pid, `Mini strip at ${edge} is not in front`)
      const inside = edge === 'left' ? a.x + 160 * SCALE : a.x + a.width - 160 * SCALE
      return [`g:${x},${y},700`, 'w:900', `g:${inside},${y},300`, 'w:400', `u:${b.hwnd}`]
    }
    /** Drags the Mini by its header, a little past the edge; its top ends up 180 px down (60 for `middle`, beside Notepad). */
    const moveMini = async (to) => {
      const a = await area(), z = SCALE
      // Leaving a docked card can start a collapse between measuring the grip and pressing it.
      // Its native window stays at the edge even while the painted shell is moving.
      const { edge } = await miniBox()
      if (edge) {
        await play(`m:${stripX(a, edge)},${a.y + 400 * z}`, 'w:900')
        await until('the docked Mini finishes opening', () => mini.evaluate(() =>
          getComputedStyle(document.querySelector('.mini-card-shell')).transform === 'none'), 3000)
      }
      const card = await at(mini, '.mini-card-shell', [0, 0]), grip = await at(mini, '[data-e2e-grip], .mini-card-shell', [0.5, 0])
      const y = grip.y + 24 * z, x = { left: a.x - 60 * z, right: a.x + a.width - 260 * z, middle: a.x + a.width * 0.71 }[to] + (grip.x - card.x)
      await play(`m:${grip.x},${y}`, 'w:200', 'd', 'w:150', `g:${x},${a.y + (to === 'middle' ? 60 : 180) * z + 24 * z},700`, 'w:300', 'u')
    }
    await check('a Space recipe with mini.height 520 opens that high', async () => {
      const box = await openMini(), wa = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
      const want = Math.min(520, wa.height - 48)
      assert.ok(Math.abs(box.height - want) <= 2, JSON.stringify({ box, want })); return `${Math.round(box.width)} x ${Math.round(box.height)}, room for ${wa.height - 48}`
    })
    await check('after the user resizes it, it opens again at that size', async () => {
      await mini.locator('.mini-card-edge[data-edge="s"]').first().evaluate((el) => el.setAttribute('data-e2e-south', ''))
      const from = await at(mini, '[data-e2e-south]')
      await play(`m:${from.x},${from.y}`, 'w:150', 'd', 'w:100', `g:${from.x},${from.y - 90},300`, 'w:200', 'u')
      await delay(800)
      const now = await mini.locator('.mini-card-shell').boundingBox()
      assert.ok(now.height < 480, `still ${now.height}`)
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('window=mini')).close())
      await until('the Mini is gone', async () => !(await miniBox())?.visible)
      const box = await openMini()
      assert.ok(Math.abs(box.height - now.height) <= 2, JSON.stringify({ now, box })); return `${Math.round(box.height)}`
    })
    for (const edge of ['right', 'left']) await check(`tucked at the ${edge} edge, a file dragged from Explorer opens it and can be dropped`, async () => {
      const r = await right()
      await user.op('closeExplorer', { dir: source }) // a used window may have scrolled sideways
      await user.op('explorer', { dir: source, ...r }) // before tucking, so the pointer is away
      await play(`m:${r.x + 50},${r.y + 50}`)
      await moveMini(edge)
      await play(`m:${r.x + 50},${r.y + 50}`)
      await delay(1500)
      const tucked = await shown()
      const drop = await dragIn(['plain.txt'], mini, '[data-drop]', await miniDrop(edge))
      assert.deepEqual(drop.paths, [files[0]])
      return `${tucked}px showed, ${await shown()}px after`
    })
    await user.op('closeExplorer', { dir: source }).catch(() => {})
    await check('a file dragged out of Forsion itself opens the tucked Mini too', async () => {
      await win.evaluate(() => window.__probe.ctx.openView('main')); await win.locator('[data-out]:visible').first().waitFor()
      const a = await area()
      await play(`m:${a.x + a.width / 2},${a.y + a.height / 2}`)
      await moveMini('right')
      await play(`m:${a.x + a.width / 2},${a.y + a.height / 2}`)
      await delay(1500)
      await reset(mini); await reset(win); await win.evaluate((w) => { window.__probe.what = w }, { paths: [files[0]] }); await front()
      const from = await at(win, '[data-out]')
      await play(`m:${from.x},${from.y}`, 'w:150', 'd', 'w:80', `g:${from.x + 20},${from.y + 10},100`, 'w:400', ...await miniDrop('right'))
      const d = await until('the Mini gets the drop', async () => (await probe(mini, 'drops'))[0], 8000)
      assert.deepEqual(d.paths, [files[0]])
    })

    // ── clipboard permission and paste ──
    const watch = (ask) => win.evaluate((a) => window.__probe.ctx.clipboard.watch((e) => window.__probe.events.push({ type: e.type, text: e.text }), { ask: a, excludeApps: [] }).then((r) => ({ ok: r.ok, reason: r.reason })), ask)
    const copied = async (text) => { await delay(1500); await other.op('text', { text }); await delay(2500); return (await probe(win, 'events')).filter((e) => e.text === text).length }
    await check('watching without asking is refused; "Don\'t allow" keeps it off', async () => {
      assert.deepEqual(await watch(false), { ok: false, reason: 'needs-permission' })
      const answer = watch(true); answer.catch(() => {})
      await user.op('answer', { pid, keys: '{TAB}{ENTER}' })
      assert.equal((await answer).ok, false)
      assert.equal(await copied('while refused'), 0)
    })
    await check('"Allow" turns it on', async () => {
      const answer = watch(true); answer.catch(() => {})
      await user.op('answer', { pid, keys: '{ENTER}' })
      assert.equal((await answer).ok, true)
      await delay(4000)
      assert.equal(await copied('while allowed'), 1)
    })
    await check('paste into Notepad from the main window and from the Mini', async () => {
      const r = await right(), file = put(path.join(home, 'note.txt'), '')
      const note = await other.op('notepad', { file, ...r, w: 300, h: 300 })
      const out = []
      await moveMini('middle')
      await delay(800)
      for (const [name, page] of [['main', win], ['Mini', mini], ['Mini again', mini]]) {
        const text = `from ${name} 漢字\r\nline 2`
        await page.evaluate((t) => { window.__probe.text = t; window.__probe.pastes.length = 0 }, text)
        assert.equal((await other.op('click', { x: r.x + 150, y: r.y + 150 })).front, note.pid, 'Notepad did not come to the front')
        await other.op('ctrl', { key: 'A' }); await delay(600)
        const b = await at(page, '[data-paste]')
        await play(`m:${b.x},${b.y}`, 'w:150', 'd', 'w:50', 'u')
        const [reply] = await until(`${name}: paste answers`, async () => { const p = await probe(page, 'pastes'); return p.length ? p : null })
        await delay(500)
        out.push(`${name} ${JSON.stringify(reply)} ${(await other.op('editText', { window: note.window })).text === text ? 'landed' : 'MISSING'} ${(await other.op('front')).front === note.pid ? 'Notepad in front' : 'NOT in front'}`)
      }
      process.kill(note.pid)
      assert.ok(!out.some((o) => /MISSING|NOT/.test(o)), out.join('\n')); return out.join('; ')
    })
    await check('the answer survives a restart', async () => {
      await app.close(); await launch()
      assert.equal((await watch(false)).ok, true)
      await delay(4000)
      assert.equal(await copied('after the restart'), 1)
    })
    await check('taking it back in Settings stops it at once', async () => {
      await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'plugins' } }))
      const settings = await until('Settings opens', () => app.windows().find((w) => !w.isClosed() && w.url().includes('window=floating')), 20_000)
      await settings.locator(':text-is("Installed plugins"):visible').first().click({ timeout: 20_000 })
      await settings.locator(`[data-plugin-id="${ID}"]`).first().click({ timeout: 10_000 })
      const grant = settings.locator('[data-plugin-clipboard]').first()
      await grant.waitFor({ timeout: 10_000 }); assert.equal(await grant.getAttribute('data-plugin-clipboard'), 'allow')
      await grant.locator('button').click()
      await until('it says so', async () => (await grant.getAttribute('data-plugin-clipboard')) === 'unasked')
      assert.equal(await copied('after taking it back'), 0)
      assert.deepEqual(await watch(false), { ok: false, reason: 'needs-permission' })
    })
  } finally {
    await Promise.race([app?.close().catch(() => {}), delay(8000)])
    user.stop(); other.stop(); beat.close(); await stub.close?.()
    try { fs.rmSync(`\\\\?\\${home}`, { recursive: true, force: true, maxRetries: 5 }) } catch (e) { console.log(`INFO left ${home}: ${e.code}`) }
  }
  console.log(`\n${passed}/${passed + failed.length} passed`)
  if (failed.length || !passed) process.exitCode = 1
}
main().then(() => process.exit(process.exitCode || 0), (e) => { console.error(e); process.exit(1) })
