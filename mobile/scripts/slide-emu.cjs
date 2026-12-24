#!/usr/bin/env node
/**
 * Session list ↔ chat on the emulator: the page's own transition against the one the system drives (NativeSlidePlugin).
 *   npm run emu:slide                     (preview build installed: -PnativePreview -PnativePreviewFast; see README)
 *   STEP=probe,check,compare  REPS=10  OUT=<dir>  PKG=com.forsion.tangu.nativepreview
 *
 * probe    how long one window capture takes on each level, and the captured pictures (OUT/probe-*.png)
 * check    every way in and out, and the ways a slide can be interrupted: afterwards nothing may be left on screen
 * compare  the same chat opened and left again, the two ways taking turns, REPS times each → the native side's own frame
 *          records (`adb logcat -s ForsionSlide`) as a table. Not `emu:perf`: that one counts the page's frames and
 *          cannot see a view the system moves.
 * The backend is stubbed (nothing reaches a server). Numbers taken with the machine's load above 6 mean nothing;
 * the emulator says something about the CPU side only.
 */
const h = require('./lib/emu-cdp.cjs')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const PKG = process.env.PKG || 'com.forsion.tangu.nativepreview'
const ACTIVITY = `${PKG}/com.forsion.tangu.AppActivity`
const OUT = path.resolve(process.env.OUT || path.join(__dirname, '../outputs/slide-emu'))
const STEPS = (process.env.STEP || 'probe,check,compare').split(',')
const REPS = Number(process.env.REPS || 10)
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
  return cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*api.forsion.net*', requestStage: 'Request' }] })
}

const NAV = "document.querySelector('.mb-shell')?.dataset.nav || ''"
const ROW = (i) => `document.querySelector('.mb-drawer--left .t2s-srow[data-sel-id="slide-s${i}"]')`

;(async () => {
  console.log(`version ${h.adb('shell', `dumpsys package ${PKG} | grep versionName`).trim()} · load ${load()}`)
  h.adb('shell', 'am', 'force-stop', PKG)
  h.adb('shell', 'am', 'start', '-n', ACTIVITY)
  const cdp = await h.connect(PKG, 9343, 60000)
  await cdp.send('Page.enable')
  const errors = []
  cdp.on('Runtime.exceptionThrown', (e) => errors.push(e.exceptionDetails?.exception?.description || e.exceptionDetails?.text || '?'))
  await cdp.send('Runtime.enable')
  const saved = await cdp.eval(`(async () => ({ token: (await Capacitor.Plugins.Preferences.get({ key: 'forsion_token' })).value, onboarding: localStorage.getItem('forsion_tangu_onboarding_done') }))()`)
  let failed = 0
  try {
    await cdp.eval(`(async () => { await Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: 'e2e-slide.fake.token' }); localStorage.setItem('forsion_tangu_onboarding_done', '1'); localStorage.setItem('tangu_locale', 'zh'); return true })()`)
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
        if (!(await h.waitPage(cdp, `${ROWS} >= 20`, 30000))) missing = 'the sessions'
      }
      if (!missing) return
      h.screenshot(OUT, `start-${n}`)
      const page = await cdp.eval(`JSON.stringify({ ...document.querySelector('.mb-shell')?.dataset, rows: ${ROWS}, text: (document.body?.innerText || '').slice(0, 300) })`).catch((e) => `no answer (${e.message})`)
      console.log(`start ${n}: ${missing} missing: ${page}\n${errors.slice(-5).join('\n')}\nrequests: ${asked.slice(-25).join(' ')}`)
      if (n >= 3) throw new Error(`${missing} missing after ${n} starts`)
      await boot(n + 1)
    }
    await boot(1)
    const point = async (expr) => {
      const r = await cdp.eval(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); let z = 1; for (let e = el; e; e = e.parentElement) z *= parseFloat(getComputedStyle(e).zoom) || 1; return { x: (r.left + r.width / 2) * z, y: (r.top + r.height / 2) * z, dpr: devicePixelRatio } })()`)
      if (!r) throw new Error(`element missing: ${expr}`)
      const w = h.nodes().find((n) => n.class === 'android.webkit.WebView')
      return { x: Math.round(w.rect.left + r.x * r.dpr), y: Math.round(w.rect.top + r.y * r.dpr) }
    }
    const nav = (want) => h.waitPage(cdp, `${NAV} === '${want}'`, 8000)
    await h.pause(1500)
    const rowAt = await point(ROW(3))
    const open = async () => { h.tapAt(rowAt.x, rowAt.y); if (!(await nav('detail'))) throw new Error('the chat did not open'); await h.pause(900) }
    const back = async () => { h.key(4); if (!(await nav('list'))) throw new Error('back did not reach the list'); await h.pause(900) }

    if (STEPS.includes('probe')) {
      const probe = async (level) => {
        const r = await cdp.eval(`Capacitor.Plugins.NativeSlide.probe({ n: 20, save: true })`)
        const sorted = [...r.ms].sort((a, b) => a - b)
        h.adb('pull', r.file, path.join(OUT, `probe-${level}.png`))
        console.log(`probe ${level}: median ${sorted[10]} ms, min ${sorted[0]}, max ${sorted[19]} (${r.w}×${r.h}, load ${load()})  all ${r.ms.join(' ')}`)
      }
      await probe('list')
      await open()
      await h.pause(1500)
      await probe('detail')
      await back()
    }

    const slow = (on) => cdp.eval(`(() => { const st = document.querySelector('.mb-shell').style; ${on ? "st.setProperty('--mb-dur', '3s')" : "st.removeProperty('--mb-dur')"}; return true })()`)
    const drive = (v) => cdp.eval(`(localStorage.setItem('forsion_slide_driver', '${v}'), true)`)
    /** Nothing displaced, covered or held; the page's own marks gone; the shell on the level the store is on. */
    const clean = async (want) => {
      const n = await cdp.eval('Capacitor.Plugins.NativeSlide.residue()')
      const p = await cdp.eval(`(() => { const b = document.querySelector('.mb-body'), m = document.querySelector('.mb-main'), l = document.querySelector('.mb-drawer--left'); return { nav: ${NAV}, slide: b.hasAttribute('data-slide'), drag: b.hasAttribute('data-drag'), inline: m.style.transform + l.style.transform, main: Math.round(m.getBoundingClientRect().left), list: Math.round(l.getBoundingClientRect().left) } })()`)
      const bad = []
      if (n.active || n.shifted || n.covers || n.held) bad.push(`native ${JSON.stringify(n)}`)
      if (p.slide || p.drag || p.inline) bad.push(`page ${JSON.stringify(p)}`)
      if (want && p.nav !== want) bad.push(`on ${p.nav}, wanted ${want}`)
      if (!p.nav || (p.nav === 'list' ? p.list !== 0 || p.main <= 0 : p.main !== 0 || p.list >= 0)) bad.push(`placed ${JSON.stringify(p)}`)
      return bad
    }
    const lines = () => h.adb('logcat', '-d', '-v', 'raw', '-s', 'ForsionSlide').split('\n').filter((l) => l.startsWith('by='))
    const fields = (l) => Object.fromEntries(l.split(' ').map((x) => x.split('=')))
    const check = async (name, act, want, { by, end } = {}) => {
      h.adb('logcat', '-c')
      let bad
      try { await act(); await h.pause(1300); bad = await clean(want) } catch (e) { bad = [e.message] }
      const log = lines()
      if (by && !log.some((l) => fields(l).by === by && (!end || fields(l).end === end))) bad.push(`no ${by}${end ? ` / ${end}` : ''} in the log`)
      if (bad.length) { failed++; h.screenshot(OUT, `fail-${name.replace(/[^a-z0-9]+/gi, '-')}`) }
      console.log(`${bad.length ? 'FAIL' : 'ok  '} ${name}${bad.length ? `: ${bad.join('; ')}` : ''}\n       ${log.join('\n       ') || '(no switch logged)'}`)
    }
    const reset = async (level) => { await slow(false); if ((await cdp.eval(NAV)) !== level) { if (level === 'list') await back(); else await open() } }

    if (STEPS.includes('check')) {
      await drive('system')
      const barBack = async () => { const n = h.byId(h.nodes(), 'nativeChrome.left'); if (!n) throw new Error('no back button in the capsule'); h.tapNode(n) }
      const tapRow = () => h.tapAt(rowAt.x, rowAt.y)
      const size = h.adb('shell', 'wm', 'size').match(/(\d+)x(\d+)/).slice(1).map(Number)
      await check('open by tapping the row', async () => tapRow(), 'detail', { by: 'system', end: 'done' })
      await check('back by the capsule', barBack, 'list', { by: 'system', end: 'done' })
      await reset('detail')
      await check('back by the key', async () => h.key(4), 'list', { by: 'system', end: 'done' })
      for (const dir of ['open', 'back']) {
        await slow(true)
        const t = Date.now()
        if (dir === 'open') tapRow(); else h.key(4)
        await h.pause(500)
        h.screenshot(OUT, `mid-system-${dir}`)
        console.log(`       picture of ${dir} on its way, asked ${Date.now() - t} ms after the tap`)
        await h.pause(3800)
        await slow(false)
      }
      await reset('detail')
      await slow(true)
      await check('back again half way', async () => { h.key(4); await h.pause(900); h.key(4); await h.pause(1500) }, '', { by: 'system' })
      await reset('list'); await slow(true)
      await check('a touch half way', async () => { tapRow(); await h.pause(900); h.tapAt(Math.round(size[0] / 2), Math.round(size[1] * 0.45)) }, 'detail', { by: 'system', end: 'touch' })
      await reset('detail')
      await check('back with the keyboard up', async () => {
        const f = await point("[...document.querySelectorAll('.mb-main .t2c textarea, .mb-main .t2c [contenteditable]')].find((e) => e.getClientRects().length)")
        h.tapAt(f.x, f.y); await h.pause(1500)
        if (!/mInputShown=true/.test(h.adb('shell', 'dumpsys', 'input_method'))) throw new Error('the keyboard did not come up')
        await barBack()
      }, 'list', { by: 'page' })
      await reset('detail'); await slow(true)
      h.adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0')
      await check('rotate half way', async () => { h.key(4); await h.pause(900); h.adb('shell', 'settings', 'put', 'system', 'user_rotation', '1'); await h.pause(2500); h.adb('shell', 'settings', 'put', 'system', 'user_rotation', '0'); await h.pause(2500) }, '', { by: 'system', end: 'resize' })
      await reset('detail'); await slow(true)
      await check('leave the app half way and return', async () => { h.key(4); await h.pause(900); h.key(3); await h.pause(1500); h.adb('shell', 'am', 'start', '-n', ACTIVITY); await h.pause(1500) }, 'list', { by: 'system', end: 'paused' })
      await reset('list')
      await drive('page')
      await check('switched off: open', async () => tapRow(), 'detail', { by: 'page' })
      await check('switched off: back', async () => h.key(4), 'list', { by: 'page' })
      await slow(true); tapRow(); await h.pause(500); h.screenshot(OUT, 'mid-page-open'); await h.pause(3800)
      await reset('list')
      await drive('system')
    }

    if (STEPS.includes('compare')) {
      await reset('list')
      await open(); await back() // both ways start from a chat that has been loaded
      const got = {}
      const before = load()
      for (let i = 0; i < REPS * 2; i++) {
        const by = i % 2 ? 'page' : 'system'
        await drive(by)
        h.adb('logcat', '-c')
        await open(); await h.pause(600); await back(); await h.pause(600)
        for (const l of lines()) { const f = fields(l); (got[`${f.by} ${f.dir}`] ||= []).push(f) }
      }
      await drive('system')
      const mid = (rows, k) => { const v = rows.map((r) => Number(r[k])).filter(Number.isFinite).sort((a, b) => a - b); return v.length ? `${v[v.length >> 1]} (${v[0]}–${v[v.length - 1]})` : '-' }
      const COLS = [['n', (r) => r.length], ['lift → moving ms', (r) => mid(r, 'lift')], ['frames', (r) => mid(r, 'frames')], ['longest gap ms', (r) => mid(r, 'maxGap')], ['gaps > 25 ms', (r) => mid(r, 'over25')], ['capture ms', (r) => mid(r, 'capture')], ['new frame ms', (r) => mid(r, 'wait')], ['board used', (r) => r.filter((x) => x.board === '1').length]]
      const table = [`| median (min–max) | ${COLS.map((c) => c[0]).join(' | ')} |`, `|---|${COLS.map(() => '---').join('|')}|`,
        ...['page open', 'system open', 'page back', 'system back'].map((k) => `| ${k} | ${COLS.map((c) => (got[k] ? c[1](got[k]) : '-')).join(' | ')} |`)].join('\n')
      console.log(`load ${before} → ${load()}\n${table}`)
      fs.writeFileSync(path.join(OUT, 'compare.md'), `load ${before} → ${load()}\n\n${table}\n`)
      fs.writeFileSync(path.join(OUT, 'compare.json'), JSON.stringify(got, null, 1))
    }
  } finally {
    await cdp.eval(`(async () => { const P = Capacitor.Plugins.Preferences; ${saved.token ? `await P.set({ key: 'forsion_token', value: ${JSON.stringify(saved.token)} })` : "await P.remove({ key: 'forsion_token' })"}; ${saved.onboarding ? '' : "localStorage.removeItem('forsion_tangu_onboarding_done');"} return true })()`).catch(() => {})
    cdp.close()
  }
  console.log(`load at the end ${load()} · ${h.timing()}`)
  process.exit(failed ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
