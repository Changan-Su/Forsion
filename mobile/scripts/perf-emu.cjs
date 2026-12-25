#!/usr/bin/env node
/**
 * Where the phone shell loses frames: the navigation gestures on the emulator, timed from inside the WebView.
 *   npm run emu:perf                        (debug build installed; `PKG=com.forsion.tangu.nativepreview` for the preview)
 *
 * The backend is stubbed like native-shell-emu.cjs (nothing reaches a server): 60 sessions, and a 60-message chat with
 * headings, lists, a code block and a table in every reply — long enough for the page to hold ~4800 elements.
 * Each row is one gesture: open a chat from the list, fling the chat, drag the page back, system back, fling the list,
 * switch Space on the Dock. Reported per row:
 *   raf N/M            frames the page's main thread produced in the window after the input, of M at 60 Hz
 *   loafMax            the longest stretch the main thread was frozen (long-animation-frame), and when after the input
 *   main script/style/layout   main-thread time by kind; the count after `style` is how many restyles ran
 *   gfx                what Android drew for the app in that window (dumpsys gfxinfo)
 * and once per run `insert`: what adding one element costs, deep in the chat and under <body> (a few ms; ~50 means some
 * selector makes every insertion restyle the whole page — see desktop/frontend/src/cssHasGuard.test.ts).
 *
 * RATES=1,4   CPU throttle (4 ≈ a mid-range phone when the emulator runs on a fast desktop; judge by 4, not by 1)
 * REPS=3      repetitions per rate        ONLY=open,scroll,drag,back,list,space (hops: Space after Space along the Dock;
 *             NOVT=1 = the same page without View Transitions, the control for the Space push; trace it with STEPS=hops)
 * Machine load above ~6 makes the numbers meaningless: check `uptime` first, and never run next to a build.
 * The emulator's GPU is the host's: nothing here says what blur or raster cost on a real phone.
 *
 * Finding a cause (each prints to the console, artefacts under OUT):
 *   MODE=trace [RATE=4] [ROW=2]   devtools.timeline trace → what every long task after the input was made of
 *                                 (TRACE_CATS=accessibility,cc adds categories to the saved trace-*.json, for reading by hand)
 *   MODE=profile ONLY=open RATE=4  sampling profile of the first open, before any chat has been loaded
 *   MODE=profile                  CPU profiles of the slow gestures + the restyle cost of single mutations
 *   MODE=land [MSGS=short]        does the view stay at the bottom while a long chat mounts in batches? (frame by frame)
 *   MODE=exp EXP=<file.cjs>       your own measurements: a module exporting [{ label, js, n?, noForce?, poll? }]; each
 *                                 `js` is a function body run in the page with the chat open, style / layout time reported
 *   INJECT_CSS=<file.css>         try a stylesheet change on the installed build without rebuilding
 *   INJECT_JS=<file.js>           same for a script (run once in the page before the measurements): patch a DOM method,
 *                                 pin an attribute — to tell which line of a change costs what
 */
const h = require('./lib/emu-cdp.cjs')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const PKG = process.env.PKG || 'com.forsion.tangu'
const ACTIVITY = `${PKG}/com.forsion.tangu.AppActivity`
const TEST_ORIGIN = process.env.PERF_TEST_ORIGIN
if (TEST_ORIGIN && (PKG !== 'com.forsion.tangu.phonefirstopen' || !/^https:\/\/[a-z0-9.-]+\.invalid$/.test(TEST_ORIGIN))) {
  throw new Error('PERF_TEST_ORIGIN requires the isolated com.forsion.tangu.phonefirstopen APK and an HTTPS .invalid origin')
}
const OUT = path.resolve(process.env.OUT || path.join(__dirname, '../outputs/perf-emu'))
const RATES = (process.env.RATES || '1,4').split(',').map(Number)
const REPS = Number(process.env.REPS || 3)
const ONLY = (process.env.ONLY || 'open,scroll,drag,back,list,space').split(',').filter(Boolean)
const FIRST_OPEN_ONLY = ONLY.length === 1 && ONLY[0] === 'open'
const load = () => os.loadavg()[0]
async function measurementLoad(label) {
  if (!TEST_ORIGIN) return load()
  for (let waits = 0; waits <= 4; waits++) {
    const before = load()
    console.log(`${label} · ${execFileSync('uptime', { encoding: 'utf8', timeout: 3000 }).trim()}`)
    if (before <= 6) return before
    if (waits < 4) await h.pause(60000)
  }
  throw new Error(`${label}: host load stayed above 6 for four minutes`)
}
function watchLoad(before) {
  let peak = Math.max(before, load())
  const timer = setInterval(() => { peak = Math.max(peak, load()) }, 500)
  timer.unref()
  return () => {
    clearInterval(timer)
    const after = load()
    return { loadBefore: before, load: after, loadPeak: Math.max(peak, after) }
  }
}
fs.mkdirSync(OUT, { recursive: true })

const T0 = Date.now()
const iso = (ago) => new Date(T0 - ago).toISOString()
const sessions = Array.from({ length: 60 }, (_, i) => ({ id: `perf-s${i}`, title: `Perf session ${i} — a title long enough to wrap or clip`, summary: 'Last line of the conversation shown under the title', model_id: null, archived: false, emoji: null,
  agent_config: { execMode: 'host', approvalMode: 'auto-edit' }, project_path: null, project_name: null, projectless: true, created_at: iso(i * 3600e3 + 6e4), updated_at: iso(i * 3600e3 + 6e4) }))
const REPLY = (i, sessionId) => `## Section ${i}\n\nA paragraph of ordinary prose with **bold**, *emphasis*, \`inline code\` and a [link](https://example.com). It runs long enough to wrap over several lines on a phone, the way a real answer does when the model explains what it did and why.\n\n- first point with some detail\n- second point, a little longer than the first one\n  - a nested point\n- third point\n\n\`\`\`ts\nexport function sum(xs: number[]): number {\n  let total = 0\n  for (const x of xs) total += x\n  return total\n}\n\`\`\`\n\n| Name | Value | Note |\n|---|---|---|\n| alpha | 1 | first row |\n| beta | 2 | second row |\n| gamma | 3 | third row |\n\n1. step one\n2. step two\n3. step three\n\n> A quoted remark to close section ${i} of ${sessionId}.`
const SHORT = process.env.MSGS === 'short'
const MESSAGE_COUNT = 60
const LAST_MESSAGE = `.mb-main .t2-stream [id^="tocmsg-perf-s"][id$="-m${MESSAGE_COUNT - 1}"]`
const messagesFor = (sessionId) => Array.from({ length: MESSAGE_COUNT }, (_, i) => ({ id: `${sessionId}-m${i}`, role: i % 2 ? 'model' : 'user', content: SHORT ? (i % 2 ? `ok ${i}` : `q ${i}`) : i % 2 ? REPLY(i, sessionId) : `Question ${i}: please explain the thing in some detail, with an example.`, reasoning: null, tool_calls: null, tool_results: null, attachments: null, timestamp: T0 - (MESSAGE_COUNT - i) * 6e4, model_id: null, is_error: false }))
// MODELS_N=60: a catalog the size a real account has (the model key's menu carries every one of them)
const MODELS = Array.from({ length: Number(process.env.MODELS_N || 1) }, (_, i) => ({ id: i ? `perf-model-${i}` : 'perf-model', name: i ? `Perf Model ${i}` : 'Perf Model', provider: `E2E ${i % 6}`, source: 'forsion', modelType: 'llm' }))

function installStub(cdp) {
  cdp.on('Fetch.requestPaused', (ev) => {
    const url = new URL(ev.request.url); const p = url.pathname; const m = ev.request.method
    const send = (method, params = {}) => cdp.send(method, { requestId: ev.requestId, ...params }).catch(() => {})
    if (TEST_ORIGIN && url.origin !== TEST_ORIGIN) {
      return url.origin === 'https://localhost' ? send('Fetch.continueRequest') : send('Fetch.failRequest', { errorReason: 'ConnectionRefused' })
    }
    const json = (data) => cdp.send('Fetch.fulfillRequest', { requestId: ev.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: Buffer.from(JSON.stringify(data)).toString('base64') }).catch(() => {})
    if (m === 'OPTIONS') return cdp.send('Fetch.fulfillRequest', { requestId: ev.requestId, responseCode: 204, responseHeaders: [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Access-Control-Allow-Headers', value: '*' }, { name: 'Access-Control-Allow-Methods', value: '*' }] }).catch(() => {})
    if (p.endsWith('/auth/me')) return json({ username: 'perf', id: 'perf' })
    if (p.endsWith('/health')) return json({ ok: true, sandbox: 'e2e' })
    if (p.endsWith('/agent/special/config')) return json({})
    if (p.endsWith('/agent/agents') && m === 'GET') return json({ agents: [] })
    if (p.endsWith('/agent/projects') && m === 'GET') return json({ projects: [] })
    if (p.endsWith('/agent/sessions') && m === 'GET') return json({ sessions: url.searchParams.get('archived') === 'true' ? [] : sessions })
    if (p.endsWith('/agent/runs')) return json({ runs: [] })
    if (p.endsWith('/agent/approvals/pending')) return json({ rev: 'p0', sessions: [] })
    if (p.endsWith('/agent/models') && m === 'GET') return json({ models: MODELS, directProviders: [], defaultModelId: MODELS[0].id })
    if (/\/agent\/sessions\/[^/]+\/checkpoints$/.test(p)) return json({ checkpoints: [] })
    if (/\/agent\/sessions\/[^/]+\/config$/.test(p)) return json({ agent_config: { execMode: 'host', approvalMode: 'auto-edit' } })
    const history = p.match(/\/agent\/sessions\/(perf-s\d+)\/messages$/)
    if (history) return json({ messages: messagesFor(history[1]) })
    return cdp.send('Fetch.failRequest', { requestId: ev.requestId, errorReason: 'ConnectionRefused' }).catch(() => {})
  })
  return cdp.send('Fetch.enable', { patterns: (TEST_ORIGIN ? ['http://*', 'https://*'] : ['*api.forsion.net*'])
    .map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) })
}

const KIT = `(() => {
  if (window.__perf) return
  const P = (window.__perf = { on: false, frames: [], loaf: [], ev: [], marks: [] })
  let last = 0
  const r1 = (n) => Math.round(n * 10) / 10
  const tick = (t) => { if (!P.on) return; if (last) P.frames.push([r1(t), r1(t - last)]); last = t; requestAnimationFrame(tick) }
  const mark = (why, t) => { if (P.on) P.marks.push({ why, t: r1(t ?? performance.now()) }) }
  const observeTranscript = (selector, onArrival) => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector(selector)) return
      observer.disconnect()
      onArrival()
    })
    observer.observe(document.querySelector('.mb-body'), { childList: true, subtree: true })
    return observer
  }
  P.mark = mark
  P.start = (transcriptSelector = '') => {
    P.frames = []; P.loaf = []; P.ev = []; P.marks = []; P.on = true; last = 0
    const sh = document.querySelector('.mb-shell')
    if (P.mo) P.mo.disconnect()
    if (sh) { P.mo = new MutationObserver((l) => { for (const m of l) mark(m.attributeName + '=' + (sh.getAttribute(m.attributeName) ?? '')) }); P.mo.observe(sh, { attributes: true, attributeFilter: ['data-space', 'data-nav'] }) }
    // the Space push (spaceTransition.ts) holds <html data-space-switch> from its start to its end
    if (!P.mo2) { const de = document.documentElement; P.mo2 = new MutationObserver((l) => { for (const m of l) mark('vt=' + (de.getAttribute('data-space-switch') ?? '')) }); P.mo2.observe(de, { attributes: true, attributeFilter: ['data-space-switch'] }) }
    if (transcriptSelector && !document.querySelector(transcriptSelector)) {
      P.transcript = observeTranscript(transcriptSelector, () => mark('transcript'))
    }
    requestAnimationFrame(tick); return performance.now()
  }
  P.stop = () => { P.on = false; P.transcript?.disconnect(); return { now: performance.now(), marks: P.marks, frames: P.frames, loaf: P.loaf, ev: P.ev, noLoaf: P.noLoaf, noEv: P.noEv } }
  P.armOpenTrace = (selector) => {
    const shell = document.querySelector('.mb-shell')
    const nav = new MutationObserver(() => {
      if (shell.dataset.nav !== 'detail') return
      performance.mark('probe-detail')
      nav.disconnect()
    })
    nav.observe(shell, { attributes: true, attributeFilter: ['data-nav'] })
    const transcript = observeTranscript(selector, () => performance.mark('probe-transcript'))
    const transition = (event) => {
      if (event.propertyName !== 'transform' || !event.target.matches('.mb-body > .mb-main')) return
      performance.mark(event.type === 'transitionrun' ? 'probe-slide-start' : 'probe-slide-end')
    }
    addEventListener('transitionrun', transition, true)
    addEventListener('transitionend', transition, true)
    P.disarmOpenTrace = () => {
      nav.disconnect()
      transcript.disconnect()
      removeEventListener('transitionrun', transition, true)
      removeEventListener('transitionend', transition, true)
    }
  }
  addEventListener('touchstart', (e) => mark('touchstart', e.timeStamp), { capture: true, passive: true })
  addEventListener('touchend', (e) => mark('touchend', e.timeStamp), { capture: true, passive: true })
  addEventListener('forsion:mobile-back', () => mark('back'), true)
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (P.on) P.loaf.push({ s: Math.round(e.startTime), d: Math.round(e.duration), block: Math.round(e.blockingDuration),
    style: e.styleAndLayoutStart ? Math.round(e.startTime + e.duration - e.styleAndLayoutStart) : 0,
    scripts: (e.scripts || []).map((s) => ({ inv: String(s.invoker).slice(0, 70), d: Math.round(s.duration), fn: s.sourceFunctionName, forced: Math.round(s.forcedStyleAndLayoutDuration) })).filter((s) => s.d >= 4) }) }).observe({ type: 'long-animation-frame' }) } catch (e) { P.noLoaf = String(e) }
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (P.on) P.ev.push({ n: e.name, s: Math.round(e.startTime), d: Math.round(e.duration), wait: Math.round(e.processingStart - e.startTime), run: Math.round(e.processingEnd - e.processingStart) }) }).observe({ type: 'event', durationThreshold: 16 }) } catch (e) { P.noEv = String(e) }
})()`

const gfxReset = () => { try { h.adb('shell', 'dumpsys', 'gfxinfo', PKG, 'reset') } catch { /* */ } }
function gfx() {
  const t = h.adb('shell', 'dumpsys', 'gfxinfo', PKG)
  const n = (re) => { const m = t.match(re); return m ? Number(m[1]) : null }
  return { frames: n(/Total frames rendered: (\d+)/), janky: n(/Janky frames: (\d+)/), p50: n(/50th percentile: (\d+)ms/), p90: n(/90th percentile: (\d+)ms/), p95: n(/95th percentile: (\d+)ms/), p99: n(/99th percentile: (\d+)ms/),
    missedVsync: n(/Number Missed Vsync: (\d+)/), slowUi: n(/Number Slow UI thread: (\d+)/), slowDraw: n(/Number Slow issue draw commands: (\d+)/), deadline: n(/Number Frame deadline missed: (\d+)/) }
}

;(async () => {
  h.adb('shell', 'am', 'force-stop', PKG)
  try { h.adb('shell', 'cmd', 'statusbar', 'collapse') } catch { /* */ }
  h.adb('shell', 'am', 'start', '-n', ACTIVITY)
  const cdp = await h.connect(PKG)
  await cdp.send('Page.enable')
  await cdp.send('Performance.enable')
  const saved = TEST_ORIGIN ? {} : await cdp.eval(`(async () => ({ token: (await Capacitor.Plugins.Preferences.get({ key: 'forsion_token' })).value, locale: localStorage.getItem('tangu_locale'), onboarding: localStorage.getItem('forsion_tangu_onboarding_done') }))()`)
  if (TEST_ORIGIN) {
    const builtApi = await cdp.eval("fetch('./forsion-native.json').then((r) => r.json()).then((r) => r.apiBase)")
    if (builtApi !== `${TEST_ORIGIN}/api`) throw new Error('installed APK has a different API origin')
  }
  await cdp.eval(`(async () => { await Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: 'e2e-native-shell.fake.token' }); localStorage.setItem('forsion_tangu_onboarding_done', '1'); localStorage.setItem('tangu_locale', 'zh'); return true })()`)
  await installStub(cdp)
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: KIT })
  await cdp.send('Page.reload', { ignoreCache: true })
  await h.pause(800)
  if (!(await h.waitPage(cdp, "!!document.querySelector('.shell-host .mb-shell')", 25000))) throw new Error('shell did not mount')
  h.adb('shell', 'am', 'start', '-n', ACTIVITY)
  await h.waitNodes((l) => h.byId(l, 'nativeChrome.bar'), { timeout: 12000 })
  await cdp.eval(KIT)
  // A Dock tap reaches the page as a plugin event, not a touch: mark its arrival (`dock:<id>`) — the input of a Space switch.
  // NOVT=1 takes View Transitions away, so switchSpace runs the switch at once (the control for the push transition).
  console.log('startViewTransition:', await cdp.eval(`(() => { const mk = (r) => { try { if (r && r.data && r.data.action === 'space') { __perf.mark('dock:' + r.data.id); performance.mark('dock:' + r.data.id) } } catch {} }
    const C = window.Capacitor; const f = C.fromNative; C.fromNative = function (r) { mk(r); return f.apply(this, arguments) }
    const b = window.androidBridge; if (b && b.onmessage) { const o = b.onmessage; b.onmessage = function (ev) { try { mk(JSON.parse(ev.data)) } catch {} return o.apply(this, arguments) } }
    ${process.env.NOVT ? 'delete Document.prototype.startViewTransition;' : ''} return typeof document.startViewTransition + ' · push css in the build ' + [...document.styleSheets].some((x) => { try { return [...x.cssRules].some((r) => r.cssText.includes('space-work')) } catch { return false } }) + ' · reduced motion ' + matchMedia('(prefers-reduced-motion: reduce)').matches })()`),
    '· animation scales', ['animator_duration_scale', 'transition_animation_scale', 'window_animation_scale'].map((k) => { try { return h.adb('shell', 'settings', 'get', 'global', k).trim() } catch { return '?' } }).join('/'))
  const ui = () => h.nodes(OUT)
  const wv = () => ui().find((n) => n.class === 'android.webkit.WebView')
  const met = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
  const setRate = async (rate) => { try { await cdp.send('Emulation.setCPUThrottlingRate', { rate }); return true } catch (e) { console.log('no CPU throttle here:', e.message); return false } }
  async function elPoint(expr) {
    const r = await cdp.eval(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); let z = 1; if (!('currentCSSZoom' in Element.prototype)) for (let e = el; e; e = e.parentElement) z *= parseFloat(getComputedStyle(e).zoom) || 1; return { x: (r.left + r.width / 2) * z, y: (r.top + r.height / 2) * z, dpr: devicePixelRatio } })()`)
    if (!r) throw new Error(`element missing: ${expr}`)
    const w = wv()
    return { x: Math.round(w.rect.left + r.x * r.dpr), y: Math.round(w.rect.top + r.y * r.dpr) }
  }
  const nav = "document.querySelector('.mb-shell')?.dataset.nav || ''"
  const space = "document.querySelector('.mb-shell')?.dataset.space || ''"
  const spaceIds = () => h.byIdPrefix(ui(), 'nativeChrome.space.').map((n) => n['resource-id'].slice('nativeChrome.space.'.length))
  const hopOrder = () => { const c = spaceIds().filter((s) => !['more', 'all'].includes(s)); return [...c.filter((s) => s !== 'tangu'), 'tangu'] }
  async function toSpace(id) {
    const n = h.byId(ui(), `nativeChrome.space.${id}`)
    if (!n) throw new Error(`no Dock cell ${id} (have ${spaceIds().join(',')})`)
    h.tapNode(n)
    await h.waitPage(cdp, `${space} === ${JSON.stringify(id)}`, 6000)
    await h.pause(900)
  }

  const results = []
  /** One measured gesture. `from` = the mark that starts the window (first mark matching), window `win` ms. */
  async function run(name, rate, act, { settle = 1300, from = /touchstart|back|data-/, win = 700, transcriptSelector = '' } = {}) {
    const loadBefore = await measurementLoad(name)
    gfxReset()
    const m0 = await met()
    await cdp.eval(`__perf.start(${JSON.stringify(transcriptSelector)})`)
    const finishLoad = watchLoad(loadBefore)
    await act()
    await h.pause(settle)
    const p = await cdp.eval('__perf.stop()')
    const loadStats = finishLoad()
    const m1 = await met()
    const g = gfx()
    const t0 = p.marks.find((m) => from.test(m.why))?.t
    const inWin = (t) => t0 != null && t >= t0 && t <= t0 + win
    const fr = p.frames.filter((f) => inWin(f[0]))
    const gaps = fr.map((f) => f[1])
    const ms = (k) => Math.round((m1[k] - m0[k]) * 1000)
    const row = {
      name, rate,
      marks: p.marks.filter((m) => t0 == null || (m.t >= t0 - 5 && m.t <= t0 + 1500)).map((m) => `${m.why}@${t0 == null ? m.t : Math.round(m.t - t0)}`).slice(0, 8),
      rafFrames: fr.length, rafExpected: Math.round(win / 16.67), rafOver25: gaps.filter((x) => x > 25).length, rafOver50: gaps.filter((x) => x > 50).length, rafMax: gaps.length ? Math.max(...gaps) : null,
      loaf: p.loaf.filter((l) => t0 == null || (l.s + l.d >= t0 && l.s <= t0 + 1200)).map((l) => ({ at: t0 == null ? l.s : Math.round(l.s - t0), d: l.d, block: l.block, style: l.style, scripts: l.scripts })),
      events: p.ev.filter((e) => /pointerup|click|touchend|pointerdown|touchstart/.test(e.n)).map((e) => `${e.n}:${e.d}ms(wait ${e.wait}, run ${e.run})`),
      main: { script: ms('ScriptDuration'), style: ms('RecalcStyleDuration'), layout: ms('LayoutDuration'), task: ms('TaskDuration'), styleN: m1.RecalcStyleCount - m0.RecalcStyleCount, layoutN: m1.LayoutCount - m0.LayoutCount },
      gfx: g, noLoaf: p.noLoaf, noEv: p.noEv, ...loadStats,
    }
    // a Space switch: when it landed (`data-space` after the input) and the frames while the push ran (`vt=` marks)
    const at = (re) => p.marks.find((m) => t0 != null && m.t >= t0 && re.test(m.why))?.t
    if (transcriptSelector) {
      const detail = at(/^data-nav=detail$/)
      const transcript = at(/^transcript$/)
      if (detail == null || transcript == null) throw new Error('first-open measurement is missing the tap, the detail transition or the expected transcript')
      row.detail = Math.round(detail - t0)
      row.transcript = Math.round(transcript - t0)
    }
    const landed = at(/^data-space=/), vtOn = at(/^vt=(next|prev|fade)/), vtOff = vtOn != null ? p.marks.find((m) => m.t >= vtOn && m.why === 'vt=')?.t : null
    if (landed != null) row.landed = Math.round(landed - t0)
    if (vtOn != null) {
      const vg = p.frames.filter((f) => f[0] >= vtOn && f[0] <= (vtOff ?? vtOn + 1000)).map((f) => f[1])
      row.vt = { on: Math.round(vtOn - t0), off: vtOff == null ? null : Math.round(vtOff - t0), frames: vg.length, over25: vg.filter((x) => x > 25).length, over50: vg.filter((x) => x > 50).length, max: vg.length ? Math.max(...vg) : null }
    }
    results.push(row)
    const worst = row.loaf.reduce((a, l) => (l.d > (a?.d || 0) ? l : a), null)
    console.log(`${String(rate)}x ${name.padEnd(22)} raf ${String(row.rafFrames).padStart(2)}/${row.rafExpected} >25:${row.rafOver25} >50:${row.rafOver50} max ${row.rafMax}  loafMax ${worst ? `${worst.d}ms@${worst.at}` : '-'}  main script ${row.main.script} style ${row.main.style}(${row.main.styleN}) layout ${row.main.layout}(${row.main.layoutN})  gfx ${g.frames}f janky ${g.janky} p90 ${g.p90} p99 ${g.p99}${row.landed != null ? `  landed +${row.landed}` : ''}${row.vt ? `  push +${row.vt.on}..+${row.vt.off} ${row.vt.frames}f >25:${row.vt.over25} >50:${row.vt.over50} max ${row.vt.max}` : ''}  load ${row.load}  ${row.marks.join(' ')}`)
    return row
  }
  const want = (k) => !ONLY.length || ONLY.includes(k)

  console.log('Dock cells:', spaceIds().join(','), '| space', await cdp.eval(space), '| nav', await cdp.eval(nav), '| zoom', await cdp.eval('getComputedStyle(document.body).zoom'), '| dpr', await cdp.eval('devicePixelRatio'), '| UA', (await cdp.eval('navigator.userAgent')).match(/Chrome\/[\d.]+/)?.[0])
  if ((await cdp.eval(space)) !== 'tangu') await toSpace('tangu')
  if (!(await h.waitPage(cdp, "document.querySelectorAll('.mb-drawer--left .t2s-srow').length >= 20", 12000))) throw new Error(`session rows missing: ${await cdp.eval("document.querySelectorAll('.mb-drawer--left .t2s-srow').length")}`)
  const row = (i) => `document.querySelector('.mb-drawer--left .t2s-srow[data-sel-id="perf-s${i}"]')`
  const lastMessage = (i) => i == null ? LAST_MESSAGE : `.mb-main .t2-stream #tocmsg-perf-s${i}-m${MESSAGE_COUNT - 1}`
  const W = wv().rect
  const midY = Math.round((W.top + W.bottom) / 2)
  const openChat = async (i) => { const p = await elPoint(row(i)); h.tapAt(p.x, p.y) }
  const inDetail = async (i) => {
    if (!(await h.waitPage(cdp, `${nav} === 'detail' && !!document.querySelector(${JSON.stringify(lastMessage(i))})`, 8000))) {
      throw new Error('the fixture transcript did not reach the main view')
    }
  }
  const inList = () => h.waitPage(cdp, `${nav} === 'list'`, 6000)
  const ensureList = async () => { for (let i = 0; i < 6 && (await cdp.eval(nav)) !== 'list'; i++) { h.key(4); await h.pause(1100) } if ((await cdp.eval(nav)) !== 'list') throw new Error('could not get back to the list') ; await h.pause(400) }
  const ensureDetail = async (i) => { if ((await cdp.eval(nav)) === 'detail') return; await openChat(i); await inDetail(); await h.pause(1400) }

  if (process.env.INJECT_CSS) { await cdp.eval(`(() => { const st = document.createElement('style'); st.id = 'perf-inject'; st.textContent = ${JSON.stringify(fs.readFileSync(process.env.INJECT_CSS, 'utf8'))}; document.head.appendChild(st); return true })()`); console.log('injected', process.env.INJECT_CSS) }
  if (process.env.INJECT_JS) { await cdp.eval(`(() => { ${fs.readFileSync(process.env.INJECT_JS, 'utf8')}\n; return true })()`); console.log('injected', process.env.INJECT_JS) }
  if (process.env.MODE === 'exp') {
    // one-off experiments: a module exporting [{ label, js, n? }] — each `js` runs in the page, then layout is forced
    await ensureDetail(0)
    for (const x of require(path.resolve(process.env.EXP))) {
      for (let i = 0; i < (x.n || 2); i++) {
        const m0 = await met()
        const out = await cdp.eval(`(() => { const t = performance.now(); const r = (() => { ${x.js} })(); ${x.noForce ? '' : 'void document.body.offsetHeight;'} return [Math.round((performance.now() - t) * 10) / 10, r === undefined ? null : r] })()`)
        if (x.poll) { for (let k = 0; k < 240 && !(out[1] = await cdp.eval(x.poll)); k++) await h.pause(1000) }
        const m1 = await met()
        console.log(`exp ${x.label.padEnd(46)} style ${String(Math.round((m1.RecalcStyleDuration - m0.RecalcStyleDuration) * 1000)).padStart(4)}ms  layout ${String(Math.round((m1.LayoutDuration - m0.LayoutDuration) * 1000)).padStart(4)}ms  wall ${out[0]}ms  ${out[1] == null ? '' : JSON.stringify(out[1]).slice(0, 9000)}`)
        await h.pause(250)
      }
    }
  }
  if (process.env.MODE === 'land') {
    // Where the view sits while a long chat mounts in batches (the last messages first, earlier ones above them when the
    // browser is idle). Sampled every frame from the first message on: the distance to the bottom must stay ~0 — a frame
    // away from it is a visible jump. MSGS=short is the case scroll anchoring cannot cover (nothing is scrolled yet).
    for (const rate of RATES) {
      if (!(await setRate(rate)) && rate !== 1) throw new Error(`cannot measure landing at ${rate}x`)
      await ensureList()
      const loadBefore = await measurementLoad('land')
      await cdp.eval(`(() => { const L = (window.__land = { on: true, s: [] }); const tick = (t) => { if (!L.on) return
        const sc = [...document.querySelectorAll('.mb-main .t2-stream')].find((e) => e.offsetParent)
        const n = sc ? sc.querySelectorAll('.t2-stream-inner > .t2-asst, .t2-stream-inner > .t2-userwrap').length : 0
        if (n) {
          const { scrollHeight, scrollTop, clientHeight } = sc
          L.s.push([Math.round(t), n, Math.round(scrollHeight - scrollTop - clientHeight), scrollHeight > clientHeight + 1 ? 1 : 0, Math.round(scrollTop), scrollHeight, clientHeight])
        }
        requestAnimationFrame(tick) }; requestAnimationFrame(tick); return true })()`)
      const i = RATES.indexOf(rate)
      const finishLoad = watchLoad(loadBefore)
      await openChat(i); await inDetail(i); await h.pause(rate > 1 ? 5000 : 2500) // reopening the same chat mounts nothing
      const smp = await cdp.eval('(() => { __land.on = false; return __land.s })()')
      const loadStats = finishLoad()
      const steps = smp.filter((x, i) => !i || x[1] !== smp[i - 1][1]).map((x) => `${x[1]}@${x[0] - smp[0][0]}`)
      const off = smp.filter((x) => x[2] > 8)
      fs.writeFileSync(path.join(OUT, `land-${rate}x-frames.json`), JSON.stringify(smp))
      console.log(`${rate}x land${SHORT ? ' (short messages)' : ''}: ${smp.length} frames · messages on the page ${steps.join(' → ')} · frames away from the bottom ${off.length}${off.length ? ` (worst ${Math.max(...off.map((x) => x[2]))}px, first at +${off[0][0] - smp[0][0]}ms with ${off[0][1]} messages)` : ''} · ends ${smp.length ? smp[smp.length - 1][2] : '?'}px from the bottom, ${smp.length && smp[smp.length - 1][3] ? 'scrollable' : 'not scrollable'}`)
      const complete = smp.at(-1)?.[1] === MESSAGE_COUNT
      results.push({ name: 'land', rate, short: SHORT, steps, complete, offFrames: off.length, worst: off.length ? Math.max(...off.map((x) => x[2])) : 0, ...loadStats })
      if (!complete || off.length) process.exitCode = 1
      h.screenshot(OUT, `land-${rate}x${SHORT ? '-short' : ''}`)
      h.key(4); await h.pause(1200)
    }
  }
  if (process.env.MODE === 'trace') {
    // devtools.timeline trace of one gesture → what each long main-thread task was made of
    const rate = Number(process.env.RATE || 4)
    const trace = async (label, act, settle = 2500) => {
      const events = []
      const onData = (p) => { events.push(...p.value) }
      cdp.handlers.set('Tracing.dataCollected', [onData])
      if (!(await setRate(rate))) throw new Error(`cannot trace at ${rate}x`)
      const loadBefore = await measurementLoad(`trace ${label}`)
      await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink.user_timing', 'v8', ...(process.env.TRACE_CATS || '').split(',').filter(Boolean)], excludedCategories: ['*'] } })
      await cdp.eval("performance.mark('probe-armed')")
      const finishLoad = watchLoad(loadBefore)
      await act(); await h.pause(settle)
      const loadStats = finishLoad()
      let complete
      const done = new Promise((resolve) => { complete = resolve })
      cdp.on('Tracing.tracingComplete', complete)
      let timer
      try {
        await cdp.send('Tracing.end')
        await Promise.race([done, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('trace collection timed out')), 20000)
        })])
      } finally {
        clearTimeout(timer)
        cdp.handlers.delete('Tracing.tracingComplete')
        cdp.handlers.delete('Tracing.dataCollected')
      }
      await setRate(1)
      fs.writeFileSync(path.join(OUT, `trace-${label}.json`), JSON.stringify(events))
      // Arm the trace on the measured page itself. The busiest thread can be software GL, and other renderers can
      // have the same thread name. Match both pid and tid to the page mark.
      const X = events.filter((e) => e.ph === 'X' && e.dur)
      const threads = events.filter((e) => e.ph === 'M' && e.name === 'thread_name')
      const armed = events.find((e) => e.name === 'probe-armed' && /user_timing/.test(e.cat || ''))
      if (!armed) throw new Error('trace is missing the page marker')
      const onMain = (e) => e.pid === armed.pid && e.tid === armed.tid
      const mainName = threads.filter(onMain).at(-1)?.args?.name
      const mt = X.filter(onMain).sort((a, b) => a.ts - b.ts)
      if (!mt.some((e) => e.name === 'RunTask' && e.ts >= armed.ts)) throw new Error('trace is missing measured renderer tasks')
      console.log(`  renderer ${armed.pid}/${armed.tid} (${mainName || 'unnamed'}) selected by page marker`)
      const input = mt.find((e) => e.ts >= armed.ts && e.name === 'EventDispatch' && /touchstart|keydown|click/.test(e.args?.data?.type || ''))
      if (label === 'open-cold' && !input) throw new Error('trace is missing the first-open tap')
      // a Dock tap is no page event: its arrival mark (`dock:<id>`, user timing) stands in for it
      const dock = events.find((e) => onMain(e) && /^dock:/.test(e.name || '') && /user_timing/.test(e.cat || ''))
      const t0 = input ? input.ts : dock ? dock.ts : mt[0].ts
      const tasks = mt.filter((e) => e.name === 'RunTask' && e.dur >= Number(process.env.MIN_TASK || 20) * 1000 && e.ts >= t0 - 50000).sort((a, b) => a.ts - b.ts)
      console.log(`\n== trace ${label} @${rate}x — long tasks after the input (${input ? input.args.data.type : dock ? dock.name : 'no input event found'})`)
      for (const t of tasks) {
        const inside = mt.filter((e) => e !== t && e.ts >= t.ts && e.ts + e.dur <= t.ts + t.dur)
        const sum = new Map()
        for (const e of inside) {
          if (!['UpdateLayoutTree', 'Layout', 'FunctionCall', 'EventDispatch', 'TimerFire', 'FireAnimationFrame', 'Paint', 'PrePaint', 'Layerize', 'Commit', 'MinorGC', 'MajorGC', 'V8.GC_MC_BACKGROUND_MARKING', 'RunMicrotasks', 'ParseHTML', 'EvaluateScript', 'UpdateLayer', 'HitTest', 'IntersectionObserverController::computeIntersections', 'ResizeObserverController::gatherObservations'].includes(e.name) && !/GC/.test(e.name)) continue
          const k = e.name === 'EventDispatch' ? `Event(${e.args?.data?.type})` : e.name === 'UpdateLayoutTree' ? 'Style' : e.name
          const a = sum.get(k) || { ms: 0, n: 0, els: 0 }; a.ms += e.dur / 1000; a.n++; a.els += e.args?.elementCount || 0; sum.set(k, a)
        }
        const parts = [...sum.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, 9).map(([k, a]) => `${k} ${a.ms.toFixed(0)}ms×${a.n}${a.els ? `(${a.els} els)` : ''}`)
        console.log(`  +${String(Math.round((t.ts - t0) / 1000)).padStart(5)}ms  task ${String(Math.round(t.dur / 1000)).padStart(4)}ms  ${parts.join(' · ')}`)
      }
      // What rides on the slide itself: the transition runs on the compositor, so the page's own work between its
      // first and last transition event is what makes it stutter — above all a long Commit (both threads stand still
      // for it; the animation's clock does not). A slide should carry next to nothing.
      const tev = mt.filter((e) => e.name === 'EventDispatch' && /^transition/.test(e.args?.data?.type || ''))
      const runs = tev.filter((e) => /run|start/.test(e.args.data.type)).map((e) => e.ts), ends = tev.filter((e) => /end/.test(e.args.data.type)).map((e) => e.ts)
      if (runs.length) {
        const a = Math.min(...runs), b = ends.length ? Math.max(...ends) : a + 340000
        const ms = (ts) => Math.round((ts - t0) / 1000)
        const inside = mt.filter((e) => e.name === 'RunTask' && e.dur >= 16000 && e.ts + e.dur > a && e.ts < b)
        const commits = mt.filter((e) => e.name === 'Commit' && e.dur >= 5000 && e.ts > a - 250000 && e.ts < b).map((e) => `${Math.round(e.dur / 1000)}ms@${ms(e.ts)}`)
        console.log(`  slide +${ms(a)}..+${ms(b)}ms · main tasks ≥16ms overlapping it: ${inside.length} (${Math.round(inside.reduce((n, e) => n + e.dur, 0) / 1000)}ms) · commits ≥5ms from 250ms before its start: ${commits.join(', ') || 'none'}`)
      }
      // calls into the native side (see `markNative`): how long after the input the page got round to asking
      const calls = events.filter((e) => /^native:/.test(e.name || '') && e.ts >= t0).map((e) => `${e.name.slice(7)}@+${Math.round((e.ts - t0) / 1000)}ms`)
      if (calls.length) console.log(`  native calls: ${calls.join(', ')}`)
      const all = mt.filter((e) => e.name === 'RunTask' && e.ts >= t0)
      console.log(`  main thread busy ${Math.round(all.reduce((n, e) => n + e.dur, 0) / 1000)}ms of the ${Math.round((mt[mt.length - 1].ts - t0) / 1000)}ms after the input · longest task ${Math.round(Math.max(0, ...all.map((e) => e.dur)) / 1000)}ms`)
      // the GPU thread: on the emulator it runs software GL, so its time says what this costs here, not on a phone
      const gpu = threads.find((e) => e.args?.name === 'Chrome_InProcGpuThread')
      if (gpu) console.log(`  GPU thread (software GL here) busy ${Math.round(X.filter((e) => e.pid === gpu.pid && e.tid === gpu.tid && e.name === 'RunTask' && e.ts >= t0).reduce((n, e) => n + e.dur, 0) / 1000)}ms`)
      const st = mt.filter((e) => e.name === 'UpdateLayoutTree' && e.ts >= t0)
      console.log(`  style ${Math.round(st.reduce((n, e) => n + e.dur, 0) / 1000)}ms over ${st.length} recalcs · the ones over 100 elements: ${st.filter((e) => (e.args?.elementCount || 0) >= 100).map((e) => `${e.args.elementCount}/${Math.round(e.dur / 1000)}ms@+${Math.round((e.ts - t0) / 1000)}`).join(' ') || 'none'}`)
      results.push({ name: `trace ${label}`, rate, pid: armed.pid, tid: armed.tid, thread: mainName, t0, ...loadStats })
      return t0
    }
    // STEPS picks what is traced (default: the five of the list ↔ conversation round trip)
    const STEPS = (process.env.STEPS || 'open-cold,back,open-again,open-other,drag-back').split(',')
    const step = (k) => STEPS.includes(k)
    const R = Number(process.env.ROW || 7)
    /** Android's own frame log for the app's windows (the WebView's and a native sheet's are separate windows), on the
     *  trace's clock: frames from `t0us` on — when the first came, how many, how many took over 1.5 frame intervals. */
    const nativeFrames = (t0us) => {
      const txt = h.adb('shell', 'dumpsys', 'gfxinfo', PKG, 'framestats')
      // one table per window, each under the line that names it ("Window: …" or "…/android.view.ViewRootImpl@… (visibility=0)")
      const tables = new Map(); let head = '?', open = false
      for (const line of txt.split('\n')) {
        if (line.trim() === '---PROFILEDATA---') { open = !open; continue }
        if (open) { if (!tables.has(head)) tables.set(head, []); tables.get(head).push(line.split(',')) } else if (/^Window: |ViewRootImpl@/.test(line.trim())) head = line.trim().replace(/^Window: /, '').replace(/\/android\.view\.ViewRootImpl@.*$/, '')
      }
      const out = []
      for (const [name, rows] of tables) {
        const col = (n) => rows[0].indexOf(n)
        const [iv, fc, fi] = [col('IntendedVsync'), col('FrameCompleted'), col('FrameInterval')]
        const fr = rows.slice(1).filter((r) => /^\d+$/.test(r[0]) && r.length > fc).map((r) => ({ at: (Number(r[iv]) / 1000 - t0us) / 1000, took: (Number(r[fc]) - Number(r[iv])) / 1e6, int: fi >= 0 ? Number(r[fi]) / 1e6 : 16.7 })).filter((f) => f.at >= 0 && f.took > 0).sort((x, y) => x.at - y.at)
        if (fr.length) out.push(`    ${name.replace(/^.*\//, '').slice(0, 40).padEnd(40)} first frame +${Math.round(fr[0].at)}ms (done +${Math.round(fr[0].at + fr[0].took)}ms) · ${fr.length} frames · over 1.5 intervals: ${fr.filter((f) => f.took > 1.5 * f.int).length} · worst ${Math.round(Math.max(...fr.map((f) => f.took)))}ms · first ten: ${fr.slice(0, 10).map((f) => Math.round(f.took)).join(' ')}`)
      }
      console.log(out.length ? `  native frames after the input:\n${out.join('\n')}` : '  native frames: none logged')
    }
    /** Mark every call into a native plugin on the trace (`native:<Plugin>.<method>`). */
    const markNative = () => cdp.eval(`(() => { const C = window.Capacitor; if (!C || C.__marked) return false; C.__marked = true
      const wrap = (k) => { const f = C[k]; if (typeof f === 'function') C[k] = function (p, m) { try { performance.mark('native:' + p + '.' + m) } catch {} return f.apply(this, arguments) } }
      wrap('nativePromise'); wrap('nativeCallback'); return true })()`)
    if (STEPS.some((k) => /^open|^back$|^drag/.test(k))) await ensureList()
    // a chat opened and left first, as in the rows (its page stays mounted behind the list)
    if (step('hops')) { await ensureDetail(R); await ensureList() }
    if (step('hops')) for (const id of hopOrder()) { const cell = h.byId(ui(), `nativeChrome.space.${id}`); await trace(`hop-${id}`, async () => { h.tapNode(cell) }, 1800); await h.pause(600) }
    if (step('open-cold')) {
      const point = await elPoint(row(R))
      await cdp.eval(`__perf.armOpenTrace(${JSON.stringify(lastMessage(R))})`)
      try { await trace('open-cold', () => h.tapAt(point.x, point.y)) }
      finally { await cdp.eval('__perf.disarmOpenTrace()') }
      await inDetail(R); await h.pause(800)
    }
    if (step('back')) { await ensureDetail(R); await trace('back', async () => { h.key(4) }); await ensureList() }
    if (step('open-again')) { await trace('open-again', () => openChat(R)); await inDetail(); await h.pause(800); await ensureList() }
    if (step('open-other')) { await trace('open-other', () => openChat(R + 1)); await inDetail(); await h.pause(800) }
    if (step('drag-back')) {
      await ensureDetail(R + 1)
      // a line of text in the middle of the conversation to start the drag on (not a block that scrolls sideways);
      // a conversation with none there (too short, or nothing but such blocks): the middle of the main view
      const u = await elPoint("([...document.querySelectorAll('.t2-stream *')].find((e) => { const r = e.getBoundingClientRect(); return e.children.length === 0 && r.top > innerHeight * 0.35 && r.top < innerHeight * 0.6 && r.width > 40 && !e.closest('pre, table, .md-table-scroll') }) || document.querySelector('.mb-main'))")
      await trace('drag-back', async () => { h.adb('shell', 'input', 'swipe', '300', String(u.y), '980', String(u.y), '600') })
      await ensureList()
    }
    if (step('row-swipe')) {
      // a left swipe on a list row (its actions slide in): the finger moves the row's track from the main thread
      // (pointermove → transform; since 2026-10-14, before that it was a compositor scroll) and the release is a
      // CSS transition, so a long task during the drag is what it can stutter on
      await ensureList()
      const p = await elPoint(row(3))
      const t0 = await trace('row-swipe', async () => { gfxReset(); h.adb('shell', 'input', 'swipe', String(W.right - 90), String(p.y), String(W.left + 260), String(p.y), '320') }, 1600)
      nativeFrames(t0)
      console.log(`  row open: ${await cdp.eval(`(() => { const t = ${row(3)}.closest('.pl-swipe'); const m = t && getComputedStyle(t.firstElementChild).transform; return t ? (t.hasAttribute('data-open') ? 'open ' : 'closed ') + m : 'no tray' })()`)}`)
      h.tapAt(W.left + 200, p.y); await h.pause(700)
    }
    if (step('model-key')) {
      // the model key: the page builds the menu and asks the native sheet for it; the sheet is a window of its own
      await ensureDetail(R)
      await markNative()
      const k = await elPoint("[...document.querySelectorAll('.mb-main .model-pill-btn')].find((e) => e.getClientRects().length)")
      for (const round of (process.env.ROUNDS || 'first,again').split(',')) {
        const t0 = await trace(`model-key-${round}`, async () => { gfxReset(); h.tapAt(k.x, k.y) }, 2200)
        nativeFrames(t0)
        h.screenshot(OUT, `model-key-${round}`)
        h.key(4); await h.pause(900)
      }
      // and once more under the sampling profiler: which functions the click spent its time in (bottom-up, self time;
      // names are minified — the position is in this build's dist/assets, read it there)
      await setRate(rate)
      await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
      await cdp.send('Profiler.start'); h.tapAt(k.x, k.y); await h.pause(2200)
      const { profile } = await cdp.send('Profiler.stop')
      await setRate(1)
      fs.writeFileSync(path.join(OUT, 'profile-model-key.cpuprofile'), JSON.stringify(profile))
      const byId = new Map(profile.nodes.map((n) => [n.id, n])); const parent = new Map()
      for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id)
      const name = (n) => `${n.callFrame.functionName || '(anon)'} ${String(n.callFrame.url).split('/').pop()}:${n.callFrame.lineNumber}:${n.callFrame.columnNumber}`
      const self = new Map(), total = new Map()
      profile.samples.forEach((id, i) => {
        const ms = (profile.timeDeltas[i] || 0) / 1000
        const leaf = name(byId.get(id)); self.set(leaf, (self.get(leaf) || 0) + ms)
        const seen = new Set()
        for (let c = id; c != null; c = parent.get(c)) { const k2 = name(byId.get(c)); if (!seen.has(k2)) { seen.add(k2); total.set(k2, (total.get(k2) || 0) + ms) } }
      })
      const top = (m, n) => [...m.entries()].filter(([k2]) => !/^\((idle|root|program)\)/.test(k2)).sort((x, y) => y[1] - x[1]).slice(0, n)
      console.log(`\n== profile model-key @${rate}x — self ms`); for (const [k2, v] of top(self, 22)) console.log(`  ${v.toFixed(0).padStart(6)}  ${k2}`)
      console.log('   — total ms (callers included)'); for (const [k2, v] of top(total, 34)) console.log(`  ${v.toFixed(0).padStart(6)}  ${k2}`)
      h.key(4); await h.pause(900)
      await ensureList()
    }
    if (step('keyboard')) {
      // the composer takes focus (keyboard up), then back (keyboard down): what the page does while the keyboard moves
      await ensureDetail(R)
      const f = await elPoint("[...document.querySelectorAll('.mb-main .t2c textarea, .mb-main .t2c [contenteditable]')].find((e) => e.getClientRects().length)")
      const t0 = await trace('keyboard-up', async () => { gfxReset(); h.tapAt(f.x, f.y) }, 2200)
      nativeFrames(t0)
      const t1 = await trace('keyboard-down', async () => { gfxReset(); h.key(4) }, 2000)
      nativeFrames(t1)
      await cdp.eval('(document.activeElement && document.activeElement.blur(), true)')
      await ensureList()
    }
  }
  if (process.env.MODE === 'profile' && FIRST_OPEN_ONLY) {
    const rate = Number(process.env.RATE || 4)
    await ensureList()
    const i = Number(process.env.ROW || 0)
    const point = await elPoint(row(i))
    if (!(await setRate(rate))) throw new Error(`cannot profile at ${rate}x`)
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 250 })
    const loadBefore = await measurementLoad('profile first open')
    const finishLoad = watchLoad(loadBefore)
    await cdp.send('Profiler.start')
    h.tapAt(point.x, point.y)
    await h.pause(2500)
    const { profile } = await cdp.send('Profiler.stop')
    const loadStats = finishLoad()
    await inDetail(i)
    fs.writeFileSync(path.join(OUT, 'profile-open-cold.cpuprofile'), JSON.stringify(profile))
    console.log(`profile first open @${rate}x: ${profile.samples.length} samples`)
    results.push({ name: 'profile first open', rate, ...loadStats })
  } else if (process.env.MODE === 'profile') {
    // (1) where a full style pass comes from: one mutation at a time, forced with offsetHeight, chat mounted
    await ensureDetail(0)
    const cost = async (label, js) => {
      const m0 = await met()
      const wall = await cdp.eval(`(() => { const t = performance.now(); ${js}; void document.body.offsetHeight; return Math.round((performance.now() - t) * 10) / 10 })()`)
      const m1 = await met()
      console.log(`mut ${label.padEnd(44)} style ${String(Math.round((m1.RecalcStyleDuration - m0.RecalcStyleDuration) * 1000)).padStart(4)}ms  layout ${String(Math.round((m1.LayoutDuration - m0.LayoutDuration) * 1000)).padStart(4)}ms  wall ${wall}ms`)
      await h.pause(250)
    }
    const flip = (sel, js) => `{ const e = document.querySelector(${JSON.stringify(sel)}); ${js} }`
    for (let i = 0; i < 2; i++) {
      await cost('nothing (baseline)', '')
      await cost('body --nc-bottom 0→88', "document.body.style.setProperty('--nc-bottom', '88')")
      await cost('body --nc-bottom 88→(removed)', "document.body.style.removeProperty('--nc-bottom')")
      await cost('.mb-shell data-nav detail→list', flip('.mb-shell', "e.dataset.nav = 'list'"))
      await cost('.mb-shell data-nav list→detail', flip('.mb-shell', "e.dataset.nav = 'detail'"))
      await cost('.mb-body +push-left', flip('.mb-body', "e.classList.add('push-left')"))
      await cost('.mb-body -push-left', flip('.mb-body', "e.classList.remove('push-left')"))
      await cost('.mb-drawer--left +open', flip('.mb-drawer--left', "e.classList.add('open')"))
      await cost('.mb-drawer--left -open', flip('.mb-drawer--left', "e.classList.remove('open')"))
      await cost('.mb-shell data-chrome off', flip('.mb-shell', "e.dataset.chrome = 'off'"))
      await cost('.mb-shell data-chrome (removed)', flip('.mb-shell', "delete e.dataset.chrome"))
      await cost('.mb-body --mb-p (one write)', flip('.mb-body', "e.style.setProperty('--mb-p', '0.5')"))
      await cost('.mb-body --mb-p (removed)', flip('.mb-body', "e.style.removeProperty('--mb-p')"))
      await cost(':root data-glass off', "document.documentElement.dataset.glass = 'off'")
      await cost(':root data-glass (removed)', "delete document.documentElement.dataset.glass")
      await cost('one message +class', flip('.t2-stream p', "e.classList.add('x-probe')"))
    }
    // (2) CPU profiles of the slow gestures (minified names; native getters and chunk names are readable)
    await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 250 })
    const prof = async (label, act, settle = 2200) => {
      await cdp.send('Profiler.start'); await act(); await h.pause(settle)
      const { profile } = await cdp.send('Profiler.stop')
      fs.writeFileSync(path.join(OUT, `profile-${label}.cpuprofile`), JSON.stringify(profile))
      const self = new Map(); const dt = profile.timeDeltas; const byId = new Map(profile.nodes.map((n) => [n.id, n]))
      profile.samples.forEach((id, i) => { const n = byId.get(id); const f = n.callFrame; const k = `${f.functionName || '(anon)'} ${String(f.url).split('/').pop()}:${f.lineNumber}:${f.columnNumber}`; self.set(k, (self.get(k) || 0) + (dt[i] || 0) / 1000) })
      const top = [...self.entries()].sort((a, b) => b[1] - a[1]).filter(([k]) => !/^\(idle\)/.test(k)).slice(0, 28)
      console.log(`\n== profile ${label} (self ms)`); for (const [k, v] of top) console.log(`  ${v.toFixed(1).padStart(7)}  ${k}`)
    }
    await ensureList()
    await prof('open', () => openChat(3)); await inDetail()
    await prof('first-fling', async () => { h.adb('shell', 'input', 'swipe', '540', String(midY - 300), '540', String(midY + 500), '120') })
    await prof('back', async () => { h.key(4) }); await ensureList()
    await toSpace('amadeus')
    await prof('dock-tangu', async () => { h.tapNode(h.byId(ui(), 'nativeChrome.space.tangu')) })
    // (3) is the Tracing domain reachable here (for style invalidation attribution)?
    try { await cdp.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' }); await h.pause(300); await cdp.send('Tracing.end'); console.log('\nTracing: available on the page target') } catch (e) { console.log('\nTracing: not on the page target —', e.message) }
  }
  for (const [rateIndex, rate] of (['profile', 'exp', 'trace', 'land'].includes(process.env.MODE) ? [] : RATES).entries()) {
    const throttled = await setRate(rate)
    if (!throttled && rate !== 1) {
      if (FIRST_OPEN_ONLY) throw new Error(`cannot measure first open at ${rate}x`)
      continue
    }
    await h.pause(400)
    for (let rep = 0; rep < REPS; rep++) {
      const r = FIRST_OPEN_ONLY ? rateIndex * REPS + rep : rep
      await ensureList()
      if (want('open')) {
        const point = await elPoint(row(r))
        const transcriptSelector = FIRST_OPEN_ONLY ? lastMessage(r) : ''
        await run('open (row → chat)', rate, () => h.tapAt(point.x, point.y), { settle: 2000, from: /^touchstart$/, transcriptSelector })
        await inDetail(r)
      } else await ensureDetail(r)
      if (!FIRST_OPEN_ONLY && r === 0 && rate === RATES[0]) console.log('   insert one element [in a message, under <body>] ms:', await cdp.eval(`(() => { const ms = (sel) => { const host = document.querySelector(sel); const one = () => { void document.body.offsetHeight; const t = performance.now(); const p = document.createElement('span'); host.appendChild(p); void document.body.offsetHeight; p.remove(); void document.body.offsetHeight; return performance.now() - t }; one(); one(); return Math.round(Math.min(one(), one(), one()) * 10) / 10 }; return JSON.stringify([ms('.t2-stream-inner > .t2-asst'), ms('body')]) })()`))
      if (!FIRST_OPEN_ONLY && r === 0 && rate === RATES[0]) console.log('   chat DOM:', await cdp.eval("JSON.stringify({ nodes: document.querySelector('.mb-main').querySelectorAll('*').length, all: document.querySelectorAll('*').length, streamH: document.querySelector('.t2-stream')?.scrollHeight })"))
      if (want('scroll')) {
        const fling = async () => { h.adb('shell', 'input', 'swipe', String(540), String(midY - 300), String(540), String(midY + 500), '120') }
        await run('chat fling (glass on)', rate, fling, { settle: 1800, win: 1200 })
        await cdp.eval("document.documentElement.dataset.glass = 'off', true"); await h.pause(300)
        await run('chat fling (glass off)', rate, fling, { settle: 1800, win: 1200 })
        await cdp.eval("delete document.documentElement.dataset.glass, true"); await h.pause(300)
      }
      if (want('drag')) {
        await ensureDetail(r)
        const u = await elPoint("([...document.querySelectorAll('.t2-stream *')].find((e) => { const r = e.getBoundingClientRect(); return e.children.length === 0 && r.top > innerHeight * 0.35 && r.top < innerHeight * 0.6 && r.width > 40 && !e.closest('pre, table, .md-table-scroll') }) || document.querySelector('.mb-main'))")
        await run('drag back (x=300)', rate, async () => { h.adb('shell', 'input', 'swipe', '300', String(u.y), '980', String(u.y), '600') }, { settle: 1500, win: 600 })
        await ensureDetail(r)
        await run('edge swipe (x=6)', rate, async () => { h.adb('shell', 'input', 'swipe', '6', String(midY), '900', String(midY), '600') }, { settle: 1500, from: /back|data-/, win: 700 })
      }
      if (want('back')) {
        await ensureDetail(r)
        for (let i = 0; i < 5 && (await cdp.eval(nav)) !== 'list'; i++) {
          const rowB = await run('back', rate, async () => { h.key(4) }, { settle: 1500 })
          rowB.name = (await cdp.eval(nav)) === 'list' ? 'back (chat → list)' : 'back (chat → earlier chat)'
          console.log('   ↑', rowB.name)
        }
      }
      await ensureList()
      if (want('list')) await run('list fling', rate, async () => { h.adb('shell', 'input', 'swipe', '540', String(midY + 400), '540', String(midY - 400), '120') }, { settle: 1800, win: 1200 })
      if (want('space')) {
        const other = spaceIds().find((s) => !['tangu', 'home', 'more', 'all'].includes(s)) || 'home'
        const cell = h.byId(ui(), `nativeChrome.space.${other}`)
        await run(`Dock → ${other}`, rate, async () => { h.tapNode(cell) }, { settle: 1800, from: /data-space/ })
        const back = h.byId(ui(), 'nativeChrome.space.tangu')
        await run('Dock → tangu', rate, async () => { h.tapNode(back) }, { settle: 1800, from: /data-space/ })
        await h.waitPage(cdp, "document.querySelectorAll('.mb-drawer--left .t2s-srow').length >= 20", 8000)
      }
      if (want('hops')) {
        // hopping along the Dock and back to Tangu, timed from the tap's arrival (with a transition the switch itself
        // lands a frame or more later, so `data-space` would start the window too late)
        let from = await cdp.eval(space)
        for (const id of hopOrder()) {
          const cell = h.byId(ui(), `nativeChrome.space.${id}`)
          await run(`hop ${from}→${id}`, rate, async () => { h.tapNode(cell) }, { settle: 1500, from: /dock:/, win: 1200 })
          from = id
        }
        await h.waitPage(cdp, "document.querySelectorAll('.mb-drawer--left .t2s-srow').length >= 20", 8000)
      }
    }
  }
  await setRate(1)

  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ pkg: PKG, at: new Date().toISOString(), results }, null, 1))
  // put the app back as it was
  await cdp.send('Fetch.disable').catch(() => {})
  await cdp.eval(`(async () => { ${saved.token ? `await Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: ${JSON.stringify(saved.token)} })` : `await Capacitor.Plugins.Preferences.remove({ key: 'forsion_token' })`}
    ${saved.locale ? `localStorage.setItem('tangu_locale', ${JSON.stringify(saved.locale)})` : `localStorage.removeItem('tangu_locale')`}
    ${saved.onboarding ? '' : `localStorage.removeItem('forsion_tangu_onboarding_done')`}; return true })()`).catch(() => {})
  cdp.close()
  h.adb('shell', 'am', 'force-stop', PKG)
  console.log('done →', path.join(OUT, 'results.json'))
  if (TEST_ORIGIN && results.some((row) => row.loadPeak > 6)) {
    console.error('Discard the affected samples: host load exceeded 6 during measurement')
    process.exitCode = 76
  }
  process.exit(process.exitCode || 0)
})().catch((e) => { console.error('PROBE FAILED:', e && e.stack || e); try { h.adb('shell', 'am', 'force-stop', PKG) } catch { /* */ } process.exit(1) })
