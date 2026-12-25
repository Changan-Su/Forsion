#!/usr/bin/env node
/**
 * Session list ↔ chat on the emulator: the page's own transition against the one the system drives (NativeSlidePlugin).
 *   npm run emu:slide                     (preview build installed: -PnativePreview -PnativePreviewFast; see README)
 *   A release cannot be measured: its page is closed to a debugger and the native instruments are off.
 *   STEP=probe,smoke,check,breaks,edges,compare  REPS=10  OUT=<dir>  ONLY=<case names, a regular expression>  PKG=com.forsion.tangu.nativepreview
 *
 * probe    how long one window capture takes on each level, and the captured pictures (OUT/probe-*.png)
 * smoke    the short round: open, key, edge swipe, then the web way; a picture of each
 * check    every way in and out, by the system and by the page
 * breaks   the ways a slide can be interrupted or refused, the renderer's death last: afterwards nothing may be left on screen
 * edges    the edge swipe over and over, taken back and let go, REPS times each: how each one ended
 * compare  the same chat opened and left again, the two ways taking turns, REPS times each → the native side's own frame
 *          records (`adb logcat -s ForsionSlide`) as a table. Not `emu:perf`: that one counts the page's frames and
 *          cannot see a view the system moves.
 * The backend is stubbed (nothing reaches a server). Numbers taken with the machine's load above 6 mean nothing;
 * the emulator says something about the CPU side only.
 */
const { spawn } = require('node:child_process')
const h = require('./lib/emu-cdp.cjs')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const PKG = process.env.PKG || 'com.forsion.tangu.nativepreview'
const ACTIVITY = `${PKG}/com.forsion.tangu.AppActivity`
const OUT = path.resolve(process.env.OUT || path.join(__dirname, '../outputs/slide-emu'))
const STEPS = (process.env.STEP || 'probe,check,breaks,compare').split(',')
const REPS = Number(process.env.REPS || 10)
const THROTTLE = Number(process.env.THROTTLE || 1) // compare: the page's main thread this many times slower, closer to a phone
const load = () => os.loadavg()[0].toFixed(1)
fs.mkdirSync(OUT, { recursive: true })

const T0 = Date.now()
const iso = (ago) => new Date(T0 - ago).toISOString()
const CONFIG = { execMode: 'host', approvalMode: 'auto-edit' }
const sessions = Array.from({ length: 60 }, (_, i) => ({ id: `slide-s${i}`, title: `Session ${i} with a title long enough to clip`, summary: 'Last line of the conversation', model_id: null, archived: false, emoji: null,
  agent_config: CONFIG, project_path: null, project_name: null, projectless: true, created_at: iso(i * 3600e3 + 6e4), updated_at: iso(i * 3600e3 + 6e4) }))
const REPLY = (i) => `## Section ${i}\n\nA paragraph with **bold**, \`inline code\` and enough words to wrap over several lines on a phone, the way a real answer does.\n\n- first point\n- second point\n\n\`\`\`ts\nexport const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)\n\`\`\`\n\n| Name | Value |\n|---|---|\n| alpha | 1 |\n| beta | 2 |`
const messagesFor = (id) => Array.from({ length: 60 }, (_, i) => ({ id: `${id}-m${i}`, role: i % 2 ? 'model' : 'user', content: i % 2 ? REPLY(i) : `Question ${i}: please explain this with an example.`, reasoning: null, tool_calls: null, tool_results: null, attachments: null, timestamp: T0 - (60 - i) * 6e4, model_id: null, is_error: false }))

const asked = [] // for the message when a start fails
function installStub(cdp) {
  const CORS = [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Access-Control-Allow-Headers', value: '*' }, { name: 'Access-Control-Allow-Methods', value: '*' }]
  cdp.on('Fetch.requestPaused', (ev) => {
    const url = new URL(ev.request.url), p = url.pathname, get = ev.request.method === 'GET'
    asked.push(`${ev.request.method}:${p}`)
    const reply = (method, params) => cdp.send(method, { requestId: ev.requestId, ...params }).catch(() => {})
    const json = (data) => reply('Fetch.fulfillRequest', { responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, ...CORS], body: Buffer.from(JSON.stringify(data)).toString('base64') })
    if (ev.request.method === 'OPTIONS') return reply('Fetch.fulfillRequest', { responseCode: 204, responseHeaders: CORS })
    if (p.endsWith('/auth/me')) return json({ username: 'slide', id: 'slide' })
    if (p.endsWith('/health')) return json({ ok: true, sandbox: 'e2e' })
    if (p.endsWith('/agent/special/config')) return json({})
    if (p.endsWith('/agent/agents') && get) return json({ agents: [] })
    if (p.endsWith('/agent/projects') && get) return json({ projects: [] })
    if (p.endsWith('/agent/sessions') && get) return json({ sessions: url.searchParams.get('archived') === 'true' ? [] : sessions })
    if (p.endsWith('/agent/runs')) return json({ runs: [] })
    if (p.endsWith('/agent/approvals/pending')) return json({ rev: 'p0', sessions: [] })
    if (p.endsWith('/agent/models') && get) return json({ models: [{ id: 'slide-model', name: 'Slide Model', provider: 'E2E', source: 'forsion', modelType: 'llm' }], directProviders: [], defaultModelId: 'slide-model' })
    if (/\/agent\/sessions\/[^/]+\/checkpoints$/.test(p)) return json({ checkpoints: [] })
    if (/\/agent\/sessions\/[^/]+\/config$/.test(p)) return json({ agent_config: CONFIG })
    const history = p.match(/\/agent\/sessions\/(slide-s\d+)\/messages$/)
    if (history) return json({ messages: messagesFor(history[1]) })
    return reply('Fetch.failRequest', { errorReason: 'ConnectionRefused' })
  })
  // GitHub too: with a newer release out, the update dialog would lie over everything and take the taps.
  return cdp.send('Fetch.enable', { patterns: ['*api.forsion.net*', '*api.github.com*'].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) })
}

const BANNER = { id: 'slide', source: 'Forsion', text: 'A notification', theme: { dark: false, ...Object.fromEntries(['background', 'surface', 'border', 'onAccent'].map((k) => [k, '#ffffffff'])), ...Object.fromEntries(['text', 'muted', 'accent', 'danger'].map((k) => [k, '#ff333333'])) } }
const CDP_PORT = Number(process.env.CDP_PORT || 9343)
const NAV = "document.querySelector('.mb-shell')?.dataset.nav || ''"
const ROW = (i) => `document.querySelector('.mb-drawer--left .t2s-srow[data-sel-id="slide-s${i}"]')`

;(async () => {
  console.log(`version ${h.adb('shell', `dumpsys package ${PKG} | grep versionName`).trim()} · load ${load()}`)
  h.adb('shell', 'am', 'force-stop', PKG)
  // A fresh install asks for notifications on its first run; the system's dialog lies over the app and takes the taps.
  try { h.adb('shell', 'pm', 'grant', PKG, 'android.permission.POST_NOTIFICATIONS') } catch { /* before Android 13: not asked */ }
  h.adb('shell', 'am', 'start', '-n', ACTIVITY)
  let cdp = await h.connect(PKG, CDP_PORT, 60000) // adb keeps one forward per host port: two runs on one machine need two ports
  await cdp.send('Page.enable')
  // The page's own transition, reported to the native log so that both ways are read off the same clock. A drag's last
  // stretch (its transition is inline) does not count.
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (window === top) {
    const wall = (e) => Date.now() - (performance.now() - e.timeStamp)
    const main = (e) => (e.propertyName === 'transform' && e.target?.classList?.contains('mb-main') && e.target.closest('.mb-shell[data-list-first]') ? e.target : null)
    let start = 0
    document.addEventListener('transitionstart', (e) => { const el = main(e); if (el) start = el.style.transition ? 0 : wall(e) })
    document.addEventListener('transitionend', (e) => { const el = main(e); if (!el || !start) return
      Capacitor.Plugins.NativeSlide.mark({ direction: el.closest('.mb-shell').dataset.nav === 'list' ? 'back' : 'open', start, end: wall(e) }); start = 0 })
  }` })
  const errors = []
  cdp.on('Runtime.exceptionThrown', (e) => errors.push(e.exceptionDetails?.exception?.description || e.exceptionDetails?.text || '?'))
  // The first start after an install on a cold emulator can keep the page's main thread busy past one command's 20 s.
  if (!(await h.waitPage(cdp, "document.readyState === 'complete'", 180000))) { h.screenshot(OUT, 'no-page'); throw new Error(`the page never answered\n${h.adb('shell', 'dumpsys window | grep mCurrentFocus').trim()}`) }
  await cdp.send('Runtime.enable')
  const saved = await cdp.eval(`(async () => ({ token: (await Capacitor.Plugins.Preferences.get({ key: 'forsion_token' })).value, onboarding: localStorage.getItem('forsion_tangu_onboarding_done') }))()`)
  let failed = 0
  try {
    const login = () => cdp.eval(`(async () => { await Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: 'e2e-slide.fake.token' }); localStorage.setItem('forsion_tangu_onboarding_done', '1'); localStorage.setItem('tangu_locale', 'zh'); localStorage.setItem('forsion_default_space', 'tangu'); return true })()`)
    await login()
    await installStub(cdp)
    const ROWS = "document.querySelectorAll('.mb-drawer--left .t2s-srow').length"
    /** Up to the list with its sessions. A machine under load loses one start in a few; what was on screen is kept. */
    const boot = async (n) => {
      await cdp.send('Page.reload', { ignoreCache: true })
      await h.pause(800)
      let missing = ''
      if (!(await h.waitPage(cdp, "!!document.querySelector('.shell-host .mb-shell')", 90000))) missing = 'the shell'
      else {
        await h.waitNodes((l) => h.byId(l, 'nativeChrome.bar'), { timeout: 20000 })
        const chats = h.byId(h.nodes(), 'nativeChrome.space.tangu')
        if ((await cdp.eval("document.querySelector('.mb-shell').dataset.space")) !== 'tangu' && chats) h.tapNode(chats)
        if (!(await h.waitPage(cdp, `!!${ROW(3)}`, 30000))) missing = 'the sessions'
      }
      if (!missing) return
      h.screenshot(OUT, `start-${n}`)
      const page = await cdp.eval(`JSON.stringify({ ...document.querySelector('.mb-shell')?.dataset, rows: ${ROWS}, text: (document.body?.innerText || '').slice(0, 300) })`).catch((e) => `no answer (${e.message})`)
      console.log(`start ${n}: ${missing} missing: ${page}\n${errors.slice(-5).join('\n')}\nrequests: ${asked.slice(-25).join(' ')}\nwindows: ${h.adb('shell', 'dumpsys window | grep mCurrentFocus').trim()}`)
      if (n >= 3) throw new Error(`${missing} missing after ${n} starts`)
      await boot(n + 1)
    }
    // Signed out on its first start, the app opened the sign-in page: the browser is in front of it now.
    const front = () => (h.adb('shell', 'dumpsys window | grep mCurrentFocus').match(/ ([\w.]+)\//) || [])[1]
    const toFront = async () => {
      for (let i = 0; i < 5 && front() !== PKG; i++) {
        const other = front()
        if (other) h.adb('shell', 'am', 'force-stop', other)
        h.adb('shell', 'am', 'start', '-n', ACTIVITY)
        await h.pause(1500)
      }
    }
    await toFront()
    await boot(1)
    const point = async (expr) => {
      const r = await cdp.eval(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); let z = 1; if (!('currentCSSZoom' in el)) for (let e = el; e; e = e.parentElement) z *= parseFloat(getComputedStyle(e).zoom) || 1; return { x: (r.left + r.width / 2) * z, y: (r.top + r.height / 2) * z, dpr: devicePixelRatio } })()`)
      if (!r) throw new Error(`element missing: ${expr}`)
      // The tree read right after a start can still be the frame before the page's own node is in it.
      const w = (await h.waitNodes((l) => l.find((n) => n.class === 'android.webkit.WebView'), { timeout: 15000 })).hit
      if (!w) throw new Error('no WebView in the window tree')
      return { x: Math.round(w.rect.left + r.x * r.dpr), y: Math.round(w.rect.top + r.y * r.dpr) }
    }
    const nav = (want) => h.waitPage(cdp, `${NAV} === '${want}'`, 8000)
    await h.pause(1500)
    const rowAt = await point(ROW(3))
    const open = async () => { h.tapAt(rowAt.x, rowAt.y); if (!(await nav('detail'))) throw new Error('the chat did not open'); await h.pause(900) }
    const back = async () => { h.key(4); if (!(await nav('list'))) throw new Error('back did not reach the list'); await h.pause(900) }

    const slow = (on) => cdp.eval(`(() => { const st = document.querySelector('.mb-shell').style; ${on ? "st.setProperty('--mb-dur', '3s')" : "st.removeProperty('--mb-dur')"}; return true })()`)
    const drive = (v) => cdp.eval(`Capacitor.Plugins.NativeSlide.bench({ off: ${v === 'page'}, blind: ${v === 'blind'} }).then(() => true)`)
    const cell = async (id) => { const n = h.byId(h.nodes(), `nativeChrome.space.${id}`); if (!n) throw new Error(`no dock cell ${id}`); h.tapNode(n); await h.pause(900) }
    const barBack = async () => { const n = h.byId(h.nodes(), 'nativeChrome.left'); if (!n) throw new Error('no back button in the capsule'); h.tapNode(n) }
    const tapRow = () => h.tapAt(rowAt.x, rowAt.y)
    const probe = async (level) => {
      const r = await cdp.eval('Capacitor.Plugins.NativeSlide.probe({ n: 20, save: true })')
      const sorted = [...r.ms].sort((a, b) => a - b)
      h.adb('pull', r.file, path.join(OUT, `probe-${level}.png`))
      console.log(`probe ${level}: median ${sorted[10]} ms, min ${sorted[0]}, max ${sorted[19]} (${r.w}×${r.h}, load ${load()})  all ${r.ms.join(' ')}`)
    }
    /** Nothing displaced, covered or held; the page's own marks gone; the shell on the level the store is on. */
    const clean = async (want) => {
      const n = await cdp.eval('Capacitor.Plugins.NativeSlide.residue()')
      const p = await cdp.eval(`(() => { const b = document.querySelector('.mb-body'), m = document.querySelector('.mb-main'), l = document.querySelector('.mb-drawer--left'); return { nav: ${NAV}, slide: b.hasAttribute('data-slide'), drag: b.hasAttribute('data-drag'), inline: m.style.transform + l.style.transform, main: Math.round(m.getBoundingClientRect().left), list: Math.round(l.getBoundingClientRect().left) } })()`)
      const bad = []
      if (n.active || n.shifted || n.covers || n.held) bad.push(`native ${JSON.stringify(n)}`)
      if (p.slide || p.drag || p.inline) bad.push(`page ${JSON.stringify(p)}`)
      if (want && p.nav !== want) bad.push(`on ${p.nav}, wanted ${want}`)
      if (want === '' && !p.nav) return bad // left for the Home page: no two levels there
      if (!p.nav || (p.nav === 'list' ? p.list !== 0 || p.main <= 0 : p.main !== 0 || p.list >= 0)) bad.push(`placed ${JSON.stringify(p)}`)
      return bad
    }
    const lines = () => h.adb('logcat', '-d', '-v', 'raw', '-s', 'ForsionSlide').split('\n').filter((l) => l.startsWith('by='))
    const fields = (l) => Object.fromEntries(l.trim().split(' ').map((x) => x.split('=')))
    const reset = async (level) => {
      await slow(false)
      if (await cdp.eval("document.querySelector('.mb-shell').hasAttribute('data-phone-page')")) await cell('tangu')
      if (!(await cdp.eval(NAV))) await cell('tangu') // a case that ended on the Home page
      if ((await cdp.eval(NAV)) !== level) { if (level === 'list') await back(); else await open() }
    }
    let count = 0
    const wanted = (name) => !process.env.ONLY || new RegExp(process.env.ONLY, 'i').test(name)
    /** One case, started from `from`. A failed one is written down with a picture and the next starts over from a reload. */
    const check = async (name, act, want, { from, dur, by, end } = {}) => {
      if (!wanted(name)) return
      const shot = `${String(++count).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-')}`
      let bad, log = []
      try {
        if (from) await reset(from)
        if (dur) await slow(true)
        h.adb('logcat', '-c')
        await act()
        await h.pause(1300)
        for (let i = 0; (bad = await clean(want)).length && i < 6; i++) await h.pause(500) // a machine under load is late, not wrong
        await h.pause(300)
        log = lines()
        if (by && !log.some((l) => fields(l).by === by && (!end || fields(l).end === end))) bad.push(`no ${by}${end ? ` / ${end}` : ''} in the log`)
      } catch (e) { bad = [String(e.message).split('\n')[0]]; try { log = lines() } catch { /* adb gone */ } }
      try { h.screenshot(OUT, shot) } catch (e) { bad.push(`no picture (${e.message})`) }
      console.log(`${bad.length ? 'FAIL' : 'ok  '} ${name}${bad.length ? `: ${bad.join('; ')}` : ''}\n       ${log.join('\n       ') || '(no switch logged)'}`)
      if (!bad.length) return
      failed++
      try { h.adb('shell', 'am', 'start', '-n', ACTIVITY); await boot(3); await h.pause(1500) } catch (e) { console.log(`       starting over failed too: ${String(e.message).split('\n')[0]}`) }
    }
    const pictured = (act, name) => async () => { await act(); await h.pause(500); h.screenshot(OUT, name); await h.pause(3600) }

    const size = h.adb('shell', 'wm', 'size').match(/(\d+)x(\d+)/).slice(1).map(Number)
    // The system takes a finger that turns round within a third of a second for a back all the same: it waits before turning.
    // One shell for the whole swipe: separate ones come so late on a busy machine that the system takes it for a hold.
    const edge = (way, picture) => {
      const y = Math.round(size[1] * 0.5), x = (f) => Math.round(size[0] * f)
      const steps = way === 'cancel' ? [0.1, 0.25, 0.4, 0.45, 0.3, 0.15, 0.04, 0.01] : [0.1, 0.25, 0.4, 0.5]
      const moves = steps.map((f, i) => `input motionevent MOVE ${x(f)} ${y}${i !== 3 ? '' : picture ? '; sleep 0.6; screencap -p /data/local/tmp/slide-edge.png' : way === 'cancel' ? '; sleep 0.4' : ''}`)
      h.adb('shell', [`input motionevent DOWN 2 ${y}`, ...moves, `input motionevent UP ${x(way === 'cancel' ? 0.01 : 0.55)} ${y}`].join('; '))
      if (picture) h.adb('pull', '/data/local/tmp/slide-edge.png', path.join(OUT, `mid-edge-${way}.png`))
    }
    const wantsEdge = STEPS.some((x) => x === 'smoke' || x === 'check' || x === 'breaks' || x === 'edges')
    const buttons = wantsEdge && h.adb('shell', 'settings', 'get', 'secure', 'navigation_mode').trim() !== '2'
    if (buttons) { h.adb('shell', 'cmd', 'overlay', 'enable', 'com.android.internal.systemui.navbar.gestural'); await h.pause(4000) }

    if (STEPS.includes('probe')) for (const level of ['list', 'detail']) {
      try { await reset(level); await h.pause(1000); await probe(level) } catch (e) { failed++; console.log(`FAIL probe ${level}: ${e.message}`) }
    }

    if (STEPS.includes('smoke')) {
      await drive('system')
      await check('open by tapping the row', async () => tapRow(), 'detail', { from: 'list', by: 'system', end: 'done' })
      await check('back by the key', async () => h.key(4), 'list', { from: 'detail', by: 'system', end: 'done' })
      await check('open, slowed down', pictured(async () => tapRow(), 'mid-system-open'), 'detail', { from: 'list', dur: true, by: 'system', end: 'done' })
      await check('edge swipe, let go', async () => edge('commit', true), 'list', { from: 'detail', by: 'system', end: 'done' })
      await check('edge swipe, taken back', async () => edge('cancel', true), 'detail', { from: 'detail', by: 'system', end: 'cancelled' })
      await drive('page')
      await check('web way: open', async () => tapRow(), 'detail', { from: 'list', by: 'page' })
      await check('web way: back', barBack, 'list', { from: 'detail', by: 'page' })
      await drive('system')
    }

    if (STEPS.includes('check')) {
      const K = { by: 'system', end: 'done' }
      await drive('system')
      await check('open by tapping the row', async () => tapRow(), 'detail', { from: 'list', ...K })
      await check('back by the capsule', barBack, 'list', { from: 'detail', ...K })
      await check('back by the key', async () => h.key(4), 'list', { from: 'detail', ...K })
      await check('open, slowed down', pictured(async () => tapRow(), 'mid-system-open'), 'detail', { from: 'list', dur: true, ...K })
      // From Android 14 on the back key is a gesture too (its own spring, `--mb-dur` does not reach it): what has to be caught
      // half way starts from the capsule.
      await check('back, slowed down', pictured(barBack, 'mid-system-back'), 'list', { from: 'detail', dur: true, ...K })
      await check('edge swipe, let go', async () => edge('commit', true), 'list', { from: 'detail', ...K })
      await check('edge swipe, taken back', async () => edge('cancel', true), 'detail', { from: 'detail', by: 'system', end: 'cancelled' })
      await check('edge swipe right after that', async () => edge('commit'), 'list', { by: 'system', end: 'done' })
      await check('a flick from the edge', async () => h.adb('shell', 'input', 'swipe', '2', String(Math.round(size[1] / 2)), String(Math.round(size[0] * 0.6)), String(Math.round(size[1] / 2)), '90'), 'list', { from: 'detail', by: 'system' })
      await drive('page')
      await check('switched off: open', async () => tapRow(), 'detail', { from: 'list', by: 'page' })
      await check('switched off: back', barBack, 'list', { from: 'detail', by: 'page' })
      await check('switched off: edge swipe', async () => edge('commit'), 'list', { from: 'detail' })
      await check('switched off: open, slowed down', pictured(async () => tapRow(), 'mid-page-open'), 'detail', { from: 'list', dur: true, by: 'page' })
      await drive('system')
    }
    if (STEPS.includes('breaks')) {
      await drive('system')
      await check('back again half way', async () => { await barBack(); await h.pause(900); h.key(4); await h.pause(1500) }, '', { from: 'detail', dur: true, by: 'system' })
      h.adb('shell', 'am', 'start', '-n', ACTIVITY); await h.pause(1200) // that second back may have left the app
      await check('a touch half way', async () => { tapRow(); await h.pause(900); h.tapAt(Math.round(size[0] / 2), Math.round(size[1] * 0.45)) }, 'detail', { from: 'list', dur: true, by: 'system', end: 'touch' })
      await check('back with the keyboard up', async () => {
        const f = await point("[...document.querySelectorAll('.mb-main .t2c textarea, .mb-main .t2c [contenteditable]')].find((e) => e.getClientRects().length)")
        h.tapAt(f.x, f.y)
        const shown = () => /mInputShown=true/.test(h.adb('shell', 'dumpsys', 'input_method'))
        for (let i = 0; i < 16 && !shown(); i++) await h.pause(500)
        if (!shown()) throw new Error(`the keyboard did not come up (tapped ${f.x},${f.y}; focus on ${await cdp.eval('document.activeElement.className')})`)
        await h.pause(800)
        await barBack()
      }, 'list', { from: 'detail', by: 'page' })
      const auto = h.adb('shell', 'settings', 'get', 'system', 'accelerometer_rotation').trim()
      h.adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0')
      await check('rotate half way', async () => { await barBack(); await h.pause(900); h.adb('shell', 'settings', 'put', 'system', 'user_rotation', '1'); await h.pause(2500); h.adb('shell', 'settings', 'put', 'system', 'user_rotation', '0'); await h.pause(2500) }, '', { from: 'detail', dur: true, by: 'system', end: 'resize' })
      h.adb('shell', 'settings', 'put', 'system', 'user_rotation', '0')
      h.adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', auto)
      await check('leave the app half way and return', async () => { await barBack(); await h.pause(900); h.key(3); await h.pause(1500); h.adb('shell', 'am', 'start', '-n', ACTIVITY); await h.pause(1500) }, 'list', { from: 'detail', dur: true, by: 'system', end: 'paused' })
      await check('many taps', async () => { for (let i = 0; i < 3; i++) { tapRow(); await barBack().catch(() => {}) } await h.pause(800) }, '', { from: 'list', by: 'system' })
      // Where the cell is, read beforehand: a read of the moving screen takes longer than the slide.
      await reset('list')
      const apps = h.byId(h.nodes(), 'nativeChrome.space.@apps')
      await check('another Space half way', async () => { await barBack(); await h.pause(900); h.tapNode(apps); await h.pause(1700); await cell('tangu') }, 'list', { from: 'detail', dur: true, by: 'system', end: 'touch' })
      await check('another app on top half way', async () => { tapRow(); await h.pause(900); h.adb('shell', 'am', 'start', '-a', 'android.settings.SETTINGS'); await h.pause(1500); h.adb('shell', 'am', 'start', '-n', ACTIVITY); await h.pause(1500) }, 'detail', { from: 'list', dur: true, by: 'system', end: 'paused' })
      await check('a reload half way', async () => { await barBack(); await h.pause(900); await cdp.send('Page.reload'); await h.pause(4000); await h.waitPage(cdp, `!!${ROW(3)}`, 30000) }, '', { from: 'detail', dur: true, by: 'system', end: 'reload' })
      await check('a notification banner up', async () => {
        await cdp.eval(`Capacitor.Plugins.NativeChrome.setBanner({ banner: ${JSON.stringify(BANNER)} }).then(() => true)`)
        await h.pause(700); tapRow(); await h.pause(1200)
        await cdp.eval('Capacitor.Plugins.NativeChrome.setBanner({ banner: null }).then(() => true)'); await h.pause(500)
      }, 'detail', { from: 'list', by: 'page' })
      const TALKBACK = 'com.google.android.marvin.talkback'
      if (!h.adb('shell', 'pm list packages').includes(`package:${TALKBACK}\n`)) console.log('skip a screen reader on: this image has no TalkBack')
      else await check('a screen reader on', async () => {
        h.releaseTree()
        const was = h.adb('shell', 'settings get secure enabled_accessibility_services').trim()
        h.adb('shell', `settings put secure enabled_accessibility_services ${TALKBACK}/${TALKBACK}.TalkBackService; settings put secure accessibility_enabled 1`)
        try {
          const reading = () => /touchExplorationEnabled=true/i.test(h.adb('shell', 'dumpsys accessibility'))
          for (let i = 0; i < 40 && !reading(); i++) await h.pause(500)
          if (!reading()) throw new Error('TalkBack did not start')
          h.adb('shell', 'am', 'start', '-n', ACTIVITY); await h.pause(1500) // its tutorial opens over the app
          await cdp.eval(`(${ROW(3)}.click(), true)`) // a finger would only read the row out
          await h.pause(1500)
        } finally { h.adb('shell', was === 'null' || !was ? 'settings delete secure enabled_accessibility_services; settings put secure accessibility_enabled 0' : `settings put secure enabled_accessibility_services ${was}`) }
        await h.pause(1000)
      }, 'detail', { from: 'list', by: 'page' })
      await drive('blind')
      await check('no picture: open', async () => tapRow(), 'detail', { from: 'list', by: 'page' })
      await check('no picture: edge swipe', async () => edge('commit'), 'list', { from: 'detail' })
      await drive('system')
    }
    if (buttons) h.adb('shell', 'cmd', 'overlay', 'disable', 'com.android.internal.systemui.navbar.gestural')

    if (STEPS.includes('edges')) {
      await drive('system')
      const tally = {}
      for (let i = 0; i < REPS * 2; i++) {
        const way = i % 2 ? 'commit' : 'cancel'
        await reset('detail')
        h.adb('logcat', '-c')
        edge(way)
        await h.pause(1800)
        const log = lines().map((l) => fields(l)), at = await cdp.eval(NAV), bad = await clean(at)
        const key = `${way}: ${log.map((f) => `${f.by}/${f.end || '-'}`).join('+') || 'no slide'} → ${at}${bad.length ? ` LEFT OVER ${bad.join('; ')}` : ''}`
        tally[key] = (tally[key] || 0) + 1
        if (bad.length) failed++
      }
      console.log(`edges, load ${load()}\n${Object.entries(tally).map(([k, n]) => `  ${n} × ${k}`).join('\n')}`)
    }

    if (STEPS.includes('compare')) {
      await reset('list')
      await open(); await back() // both ways start from a chat that has been loaded
      const got = {}
      const before = load()
      if (THROTTLE > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE })
      for (let i = 0; i < REPS * 2; i++) {
        const by = i % 2 ? 'page' : 'system'
        await drive(by)
        h.adb('logcat', '-c')
        await open(); await h.pause(600); await barBack(); if (!(await nav('list'))) throw new Error('the capsule did not lead back'); await h.pause(1500) // the key would be a gesture, timed by its own spring
        for (const l of lines()) { const f = fields(l); (got[`${f.by} ${f.dir}`] ||= []).push(f) }
      }
      await drive('system')
      const mid = (rows, k) => { const v = rows.map((r) => Number(r[k])).filter(Number.isFinite).sort((a, b) => a - b); return v.length ? `${v[v.length >> 1]} (${v[0]}–${v[v.length - 1]})` : '-' }
      const COLS = [['n', (r) => r.length], ['lift → moving ms', (r) => mid(r, 'lift')], ['frames', (r) => mid(r, 'frames')], ['longest gap ms', (r) => mid(r, 'maxGap')], ['gaps > 25 ms', (r) => mid(r, 'over25')], ['capture ms', (r) => mid(r, 'capture')], ['new frame ms', (r) => mid(r, 'wait')], ['board used', (r) => ['list', 'plain'].map((k) => `${k} ${r.filter((x) => x.board === k).length}`).join(', ')], ['page changed ms', (r) => mid(r, 'page')]]
      const table = [`| median (min–max) | ${COLS.map((c) => c[0]).join(' | ')} |`, `|---|${COLS.map(() => '---').join('|')}|`,
        ...['page open', 'system open', 'page back', 'system back'].map((k) => `| ${k} | ${COLS.map((c) => (got[k] ? c[1](got[k]) : '-')).join(' | ')} |`)].join('\n')
      if (THROTTLE > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
      console.log(`load ${before} → ${load()} · page slowed down ${THROTTLE}×\n${table}`)
      fs.writeFileSync(path.join(OUT, 'compare.md'), `load ${before} → ${load()}\n\n${table}\n`)
      fs.writeFileSync(path.join(OUT, 'compare.json'), JSON.stringify(got, null, 1))
    }
    if (STEPS.includes('breaks') && wanted('the renderer dies half way')) {
      // The renderer dies half way: the activity is built again in the same process (AppActivity.onRendererGone).
      // The log is read as it is written: the crash report the system prints pushes everything before it out of the buffer.
      await reset('detail'); h.adb('logcat', '-c')
      let said = ''
      const log = spawn(h.ADB, ['logcat', '-v', 'raw', '-s', 'ForsionSlide'], { stdio: ['ignore', 'pipe', 'ignore'] })
      log.stdout.on('data', (d) => { said += d })
      // Writing that report takes seconds on an emulator, with the slide still going.
      await cdp.eval("(document.querySelector('.mb-shell').style.setProperty('--mb-dur', '15s'), true)")
      await barBack(); await h.pause(900)
      const before = h.adb('shell', `pidof ${PKG}`).trim()
      cdp.send('Page.crash').catch(() => {})
      await h.pause(3000)
      const after = h.adb('shell', `pidof ${PKG} || echo gone`).trim()
      cdp.close()
      cdp = await h.connect(PKG, CDP_PORT, 60000)
      // The new page came up without the stub, was signed out by the real server and opened the browser: signed in again.
      await installStub(cdp); await login(); await toFront(); await cdp.send('Page.reload'); await h.pause(1500)
      const bad = after === before ? [] : [`the process went from ${before} to ${after}`]
      if (!(await h.waitPage(cdp, "!!document.querySelector('.shell-host .mb-shell')", 60000))) bad.push('no shell after it')
      else for (let n = 0; n < 6; n++) { const now = await cdp.eval('Capacitor.Plugins.NativeSlide.residue()'); if (!now.active && !now.shifted && !now.covers && !now.held) break; if (n === 5) bad.push(JSON.stringify(now)); await h.pause(500) }
      log.kill()
      const ends = said.split('\n').filter((l) => l.startsWith('by='))
      if (!ends.some((l) => fields(l).end === 'renderer')) bad.push(`no end=renderer in the log (${ends.join(' | ') || 'nothing'})`)
      h.screenshot(OUT, 'after-crash')
      if (bad.length) failed++
      console.log(`${bad.length ? 'FAIL' : 'ok  '} the renderer dies half way${bad.length ? `: ${bad.join('; ')}` : ''}`)
    }
  } finally {
    await cdp.eval(`(async () => { const P = Capacitor.Plugins.Preferences; ${saved.token ? `await P.set({ key: 'forsion_token', value: ${JSON.stringify(saved.token)} })` : "await P.remove({ key: 'forsion_token' })"}; ${saved.onboarding ? '' : "localStorage.removeItem('forsion_tangu_onboarding_done');"} return true })()`).catch(() => {})
    cdp.close()
  }
  console.log(`load at the end ${load()} · ${h.timing()}`)
  process.exit(failed ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
