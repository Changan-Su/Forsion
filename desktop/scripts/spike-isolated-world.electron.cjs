/** Run after npm run build. Two fresh profiles, one activation each. See ../../SPIKE.md. */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const ROOT = path.resolve(__dirname, '..')
const OUT = path.join(ROOT, 'outputs', 'spike-isolated-world')
const ID = 'forsion-calendar'
const URL = 'forsion-spike://forsion-calendar/main.js'
const BUNDLE = path.join(ROOT, 'node_modules', '@forsion', 'calendar', 'main.js')
const PLUGIN = '.forsion-calendar.fc-view-calendar .amx-cal'
const result = {
  plugin: ID, runs: {},
  boundary: { script: 'not-tested', inlineHandler: 'not-tested', javascriptUrl: 'not-tested', postMessage: 'not-tested', eval: 'not-tested' },
}

function classifyEvaluation(probe) {
  const main = probe?.globals?.tangu
  const isolated = probe?.isolatedGlobals?.tangu
  return Object.fromEntries(['eval', 'functionConstructor'].map(key => {
    const value = probe?.dynamicEvaluation?.[key]
    if (value?.status === 'blocked') return [key, { status: 'blocked', error: value.error }]
    const type = value?.tangu
    const world = value?.status === 'executed' && main !== isolated && typeof type === 'string'
      ? type === isolated ? 'isolated' : type === main ? 'main' : 'unknown'
      : 'unknown'
    return [key, { status: world, tangu: type ?? null, mainTangu: main ?? null, isolatedTangu: isolated ?? null }]
  }))
}

function profile(tmp, backend, mode) {
  const user = path.join(tmp, 'profile')
  const vault = path.join(tmp, 'Work', 'Notes')
  const state = path.join(tmp, 'state')
  for (const dir of [user, user + '-dev', state, vault]) fs.mkdirSync(dir, { recursive: true })
  const config = { mode: 'external', token: randomUUID(), backendUrl: backend, defaultWorkspaceDir: path.dirname(vault) }
  for (const dir of [user, user + '-dev']) {
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify(config))
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }))
  }
  const env = {}
  for (const k of ['PATH', 'LANG', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR']) {
    if (process.env[k]) env[k] = process.env[k]
  }
  Object.assign(env, {
    HOME: tmp, USERPROFILE: tmp, TANGU_HOME: state, FORSION_WORKSPACE_DIR: path.dirname(vault),
    TANGU_HARNESS_QUIET: '1', TANGU_BACKEND_URL: backend, FORSION_CLIP_ENTRANCE: '0',
    FORSION_SPIKE_WORLD: mode === 'main' ? 'main:' + ID : ID,
  })
  return { user, state, env }
}

// Attach after measurement. Resolve the actual Next handler in the seeded bundle, then
// auto-resume on hit. Never record call frames or the script source in the report.
async function debugCalendar(win, info) {
  const session = await win.context().newCDPSession(win)
  const contexts = new Map()
  let script, breakpoint
  session.on('Runtime.executionContextCreated', ({ context }) => contexts.set(context.id, context.name))
  session.on('Debugger.scriptParsed', event => { if (event.url === URL) script = event })
  session.on('Debugger.paused', event => {
    if (breakpoint && event.hitBreakpoints?.includes(breakpoint)) info.hit = true
    void session.send('Debugger.resume').catch(() => {})
  })
  try {
    await session.send('Runtime.enable')
    await session.send('Debugger.enable')
    info.sourceURL = script?.url || null
    if (!script) throw new Error('No bundle script')
    info.context = contexts.get(script.executionContextId) || null
    info.contextId = script.executionContextId
    info.hasSourceURL = script.hasSourceURL
    const { scriptSource } = await session.send('Debugger.getScriptSource', { scriptId: script.scriptId })
    const match = /"calview\.nextPage"\),onClick:\(\)=>/.exec(scriptSource)
    if (!match) throw new Error('Next handler not found')
    const lines = scriptSource.slice(0, match.index + match[0].length).split('\n')
    const location = { scriptId: script.scriptId, lineNumber: lines.length - 1, columnNumber: lines.at(-1).length }
    const bp = await session.send('Debugger.setBreakpoint', { location })
    breakpoint = bp.breakpointId
    info.resolved = { line: bp.actualLocation.lineNumber + 1, column: bp.actualLocation.columnNumber + 1 }
    info.hit = false
  } catch (error) { info.error = error.name }
  return async () => {
    if (breakpoint) await session.send('Debugger.removeBreakpoint', { breakpointId: breakpoint }).catch(() => {})
    await session.detach().catch(() => {})
  }
}

// A native fallback also has .amx-cal. Require plugin ownership and a changed week, then restoration.
async function exercise(win, run) {
  const button = win.locator('button.rb-space[data-space-id="calendar"]').first()
  if (!await button.isVisible()) await win.locator('[data-rb-more="top"]').first().click({ timeout: 5000 })
  await button.click({ timeout: 10000 })
  await win.locator(PLUGIN).first().waitFor({ timeout: 20000 })
  run.ui.plugin = await win.locator('style[data-plugin="forsion-calendar"]').count() === 1
  // The plugin portals its controls into the host view header.
  const title = win.locator('.amx-cal-title:visible').first()
  await title.waitFor({ timeout: 10000 })
  const week = el => el.textContent + '|' + (el.dataset.week || '')
  await win.waitForFunction(() => !!document.querySelector('.amx-cal-title')?.textContent, null, { timeout: 10000 })
  const before = await title.evaluate(week)
  run.ui.weeks = { before }
  for (const [label, key] of [[/^(下一页|Next)$/, 'next'], [/^(上一页|Previous)$/, 'previous']]) {
    await win.locator('.amx-cal-modes:visible').getByRole('button', { name: label }).first().click({ timeout: 8000 })
    await win.waitForFunction(({ before, key }) => {
      const el = [...document.querySelectorAll('.amx-cal-title')].find(el => el.getClientRects().length)
      return !!el?.textContent && (el.textContent + '|' + (el.dataset.week || '') === before) === (key === 'previous')
    }, { before, key }, { timeout: 6000 })
    // The week can change mid-scroll. Check the settled title before clicking the reverse action.
    await win.waitForTimeout(700)
    const after = run.ui.weeks[key] = await title.evaluate(week)
    run.ui[key] = !!after && (after === before) === (key === 'previous')
  }
  run.ui.stillMounted = await win.locator(PLUGIN).first().isVisible()
}

async function runOne(mode) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-world-'))
  const run = result.runs[mode] = { ui: {}, errors: [], pageErrors: 0 }
  let app, win, stub, detach
  let step = 'fixture'
  try {
    stub = await startStubEngine({ sessions: [], messages: [] })
    const { user, state, env } = profile(tmp, stub.url, mode)
    step = 'launch'
    app = await electron.launch({ cwd: ROOT, env, timeout: 60000,
      args: ['--user-data-dir=' + user, '--lang=zh-CN', '--use-mock-keychain', '--password-store=basic', ROOT] })
    run.electron = await app.evaluate(() => process.versions.electron)
    win = await app.firstWindow({ timeout: 60000 })
    win.on('pageerror', () => run.pageErrors++)
    await win.setViewportSize({ width: 1440, height: 900 })
    step = 'onboarding'
    await win.waitForSelector('#root', { timeout: 40000 })
    run.ui.onboarded = await skipOnboarding(win)
    run.cspMeta = await win.evaluate(() =>
      [...document.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]')].map(el => el.content))
    step = 'setup'
    await win.waitForFunction(() => ['ready', 'failed'].includes(window.__worldSpikeReport?.phase), null, { timeout: 40000 })
    run.setup = await win.evaluate(() => {
      const { phase, loadMs, disposer } = window.__worldSpikeReport
      return { phase, loadMs, disposer }
    })
    try { run.sameBundle = fs.readFileSync(path.join(state, 'plugins', ID, 'main.js')).equals(fs.readFileSync(BUNDLE)) }
    catch (error) { run.errors.push({ step: 'compare bundle', name: error.name }) }
    step = 'diagnostics'
    try {
      const nonce = mode === 'isolated' ? randomUUID() : null
      if (nonce) await win.evaluate(nonce => {
        const listener = event => {
          if (event.data?.kind === 'forsion-world-spike' && event.data.nonce === nonce) {
            window.__spikeMessageReceived = true
            window.removeEventListener('message', listener)
          }
        }
        window.__spikeMessageReceived = false
        window.__spikeMessageCleanup = () => window.removeEventListener('message', listener)
        window.addEventListener('message', listener)
      }, nonce)
      try {
        run.probe = await win.evaluate(nonce => window.__worldSpikeReport.inspect(nonce), nonce)
        if (nonce) {
          const received = await win.waitForFunction(() => window.__spikeMessageReceived === true, null, { timeout: 2000 }).then(() => true, () => false)
          result.boundary.postMessage = received
            ? { status: 'reachable', fact: 'Main-world listener received the matching message' }
            : { status: 'unknown', fact: 'No matching message observed before timeout' }
          result.boundary.eval = classifyEvaluation(run.probe)
          await new Promise(r => setTimeout(r, 1500))
          const marks = await win.evaluate(() => Object.fromEntries(['script', 'inlineHandler', 'imgOnerror', 'javascriptUrl'].map(k => [k, window['__spikeEscape_' + k] === true])))
          const attempt = run.probe?.domEscape || {}
          const verdict = k => ({ status: marks[k] ? 'escaped' : 'blocked', fact: `attempt=${attempt[k] ?? 'missing'}; main-world marker ${marks[k] ? 'set' : 'absent'} after 1.5s` })
          result.boundary.script = verdict('script')
          result.boundary.inlineHandler = { onclick: verdict('inlineHandler'), imgOnerror: verdict('imgOnerror') }
          result.boundary.javascriptUrl = verdict('javascriptUrl')
        }
      } finally {
        if (nonce) await win.evaluate(() => { window.__spikeMessageCleanup?.(); delete window.__spikeMessageCleanup; delete window.__spikeMessageReceived })
      }
    } catch (error) { run.errors.push({ step, name: error.name }) }
    if (mode === 'isolated') {
      run.debug = {}
      try { detach = await debugCalendar(win, run.debug) }
      catch (error) { run.debug.error = error.name }
    }
    step = 'calendar'
    if (run.setup.phase === 'ready') await exercise(win, run)
  } catch (error) {
    // Playwright messages may include the launch environment, filenames or page content.
    run.errors.push({ step, name: error.name })
  } finally {
    if (detach) await detach()
    if (win && !win.isClosed()) {
      const file = mode + '.png'
      try { await win.screenshot({ path: path.join(OUT, file), timeout: 10000 }); run.screenshot = file }
      catch (error) { run.errors.push({ step: 'screenshot', name: error.name }) }
    }
    if (app) await app.close().catch(() => run.errors.push({ step: 'close' }))
    stub?.close()
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  for (const mode of ['main', 'isolated']) {
    await runOne(mode)
    const run = result.runs[mode]
    const success = run.sameBundle && run.setup?.phase === 'ready' && run.setup.disposer && run.probe?.mode === mode &&
      run.probe.latency?.single.n === 1000 && run.ui.onboarded && run.ui.plugin && run.ui.next && run.ui.previous &&
      run.ui.stillMounted && run.screenshot && !run.errors.length &&
      (mode === 'main' || (run.probe.setup?.ack && run.probe.members?.length && !run.probe.incomplete?.length &&
        run.probe.cases && run.probe.isolatedGlobals && !run.debug?.error))
    run.completed = !!success
    if (!success) process.exitCode = 1
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2) + '\n')
    console.log(mode, success ? 'completed' : 'incomplete', 'outputs/spike-isolated-world/result.json')
  }
}

module.exports = { classifyEvaluation, debugCalendar, profile, exercise }
if (require.main === module) main().catch(error => { console.error('Probe interrupted', error.name); process.exitCode = 1 })
