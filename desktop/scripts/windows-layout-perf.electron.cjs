/**
 * Windows layout probe for issue #2014.
 *
 * Measures the real Electron renderer, with the same isolated stub engine as
 * the other UIUX probes. It records action latency plus requestAnimationFrame
 * gaps for bottom-panel open/close, warm Space switches, and a cold reload into
 * a selected Space. Run after `npm run build`:
 *   npm run check:windows-layout-perf -- --rounds=8
 */
const fs = require('node:fs')
const path = require('node:path')
const U = require('./lib/uiux-electron.cjs')

const arg = (name, fallback) => {
  const value = process.argv.find((item) => item.startsWith(`--${name}=`))
  return value ? value.slice(name.length + 3) : fallback
}
const integerArg = (name, fallback, minimum) => {
  const value = Number(arg(name, String(fallback)))
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < minimum) {
    throw new Error(`--${name} must be a finite integer >= ${minimum}`)
  }
  return value
}
const rounds = integerArg('rounds', 8, 3)
const coldRounds = integerArg('cold-rounds', Math.min(rounds, 4), 2)
const output = path.resolve(arg('out', path.join(__dirname, '../outputs/performance/windows-layout.json')))
const percentile = (values, p) => {
  const ordered = [...values].sort((a, b) => a - b)
  if (!ordered.length) return null
  const index = (ordered.length - 1) * p
  const lower = Math.floor(index), upper = Math.ceil(index)
  return lower === upper ? ordered[lower] : ordered[lower] + (ordered[upper] - ordered[lower]) * (index - lower)
}
const distribution = (values) => ({
  n: values.length,
  p50: percentile(values, 0.5),
  p95: percentile(values, 0.95),
  max: values.length ? Math.max(...values) : null,
  samples: values,
})
const SPACE_MARKERS = {
  amadeus: '.am-app',
  calendar: '.amx-cal',
  tangu: '.t2-chat-view',
}

async function startFrames(win) {
  await win.evaluate(() => {
    const state = { active: true, last: performance.now(), gaps: [] }
    window.__forsionLayoutFrames = state
    const loop = (time) => {
      if (!state.active) return
      if (state.last !== null) state.gaps.push(time - state.last)
      state.last = time
      requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  })
}

async function installReloadFrameProbe(app) {
  // Install before the first document is created so a cold reload records the
  // renderer's earliest frames instead of starting only after DOMContentLoaded.
  await app.context().addInitScript(() => {
    const marker = '__forsion_layout_cold_probe'
    const active = localStorage.getItem(marker) === '1'
    // Start the clock before the first rAF so a blocked cold document records
    // its first-frame delay instead of dropping that gap by definition.
    const state = { active, last: active ? performance.now() : null, gaps: [] }
    window.__forsionLayoutFrames = state
    const loop = (time) => {
      if (state.active) {
        if (state.last !== null) state.gaps.push(time - state.last)
        state.last = time
      }
      requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  })
}

async function stopFrames(win, refreshHz) {
  return win.evaluate((hz) => {
    const state = window.__forsionLayoutFrames
    if (!state) return { p95: null, max: null, longFrames: 0, samples: [] }
    state.active = false
    const gaps = state.gaps.slice()
    const ordered = [...gaps].sort((a, b) => a - b)
    const index = (ordered.length - 1) * 0.95
    const lower = Math.floor(index), upper = Math.ceil(index)
    const p95 = ordered.length
      ? (lower === upper ? ordered[lower] : ordered[lower] + (ordered[upper] - ordered[lower]) * (index - lower))
      : null
    const budget = 1000 / (hz || 60) * 1.5
    return { p95, max: gaps.length ? Math.max(...gaps) : null, longFrames: gaps.filter((gap) => gap > budget).length, samples: gaps }
  }, refreshHz)
}

async function armLayoutTransition(win) {
  await win.evaluate(() => {
    const viewport = document.querySelector('.wb-workspace-viewport')
    const state = { initial: viewport?.dataset.layoutPhase || null, changed: false }
    const observer = viewport ? new MutationObserver(() => {
      if (viewport.dataset.layoutPhase !== state.initial) state.changed = true
    }) : null
    observer?.observe(viewport, { attributes: true, attributeFilter: ['data-layout-phase'] })
    window.__windowsLayoutPerfLayoutWatch = { state, observer }
  })
}

async function waitSettled(win, { requireTransition = false } = {}) {
  let transitioned = true
  if (requireTransition) {
    transitioned = await win.waitForFunction(() => window.__windowsLayoutPerfLayoutWatch?.state.changed === true, null, { timeout: 1500 })
      .then(() => true).catch(() => false)
  }
  await win.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const settled = await win.waitForFunction(() => {
    const viewport = document.querySelector('.wb-workspace-viewport')
    return viewport?.dataset.layoutPhase === 'settled'
  }, null, { timeout: 5000 }).then(() => true).catch(() => false)
  // Dockview can deliver one native resize after the coordinator settles.
  await U.sleep(40)
  await win.evaluate(() => {
    const watch = window.__windowsLayoutPerfLayoutWatch
    watch?.observer?.disconnect()
    delete window.__windowsLayoutPerfLayoutWatch
  }).catch(() => {})
  return { settled, transitioned }
}

async function surfaceSnapshot(win) {
  return win.evaluate(() => {
    let serial = Number(window.__windowsLayoutPerfSerial || 0)
    const rows = [...document.querySelectorAll('.dv-render-overlay[data-lcl-loc]')].map((element) => {
      if (!element.__windowsLayoutPerfId) element.__windowsLayoutPerfId = `overlay-${++serial}`
      const view = element.querySelector('.wb-view') || element.firstElementChild
      if (view && !view.__windowsLayoutPerfId) view.__windowsLayoutPerfId = `view-${++serial}`
      const rect = element.getBoundingClientRect()
      return { id: element.__windowsLayoutPerfId, viewId: view?.__windowsLayoutPerfId || null, loc: element.dataset.lclLoc, inert: element.inert, width: rect.width, height: rect.height }
    })
    window.__windowsLayoutPerfSerial = serial
    return rows
  })
}

async function surfaceCheck(win, before, expectedBottom = null) {
  const rows = await surfaceSnapshot(win)
  const main = rows.filter((row) => row.loc === 'main')
  const bottom = rows.filter((row) => row.loc === 'bottom')
  const mainIds = new Set(main.map((row) => row.id))
  const mainStable = !before?.mainIds || before.mainIds.every((id) => mainIds.has(id))
  const viewByOverlay = new Map(rows.map((row) => [row.id, row.viewId]))
  const viewsStable = !before?.mainViews || [...before.mainViews].every(([id, view]) => viewByOverlay.get(id) === view)
  const mainVisible = main.some((row) => !row.inert && row.width > 120 && row.height > 120)
  const bottomVisible = bottom.some((row) => !row.inert && row.width > 8 && row.height > 8)
  return mainStable && viewsStable && mainVisible && (expectedBottom === null || bottomVisible === expectedBottom)
}

async function spaceMarkerVisible(win, id) {
  const selector = SPACE_MARKERS[id]
  if (!selector) return true
  return win.evaluate((target) => {
    const element = document.querySelector(`.dv-render-overlay[data-lcl-loc="main"] ${target}`)
    if (!element) return false
    const rect = element.getBoundingClientRect()
    return rect.width > 120 && rect.height > 120
  }, selector)
}

async function measure(win, refreshHz, name, action, check, { requireTransition = true } = {}) {
  const before = await surfaceSnapshot(win)
  await startFrames(win)
  await armLayoutTransition(win)
  const start = process.hrtime.bigint()
  let ok = false
  let settled = false
  try {
    const actionResult = await action()
    const state = await waitSettled(win, { requireTransition })
    settled = state.settled
    ok = settled && (requireTransition ? state.transitioned : actionResult !== false) && await check(before)
  } finally {
    if (!settled) await waitSettled(win)
  }
  const latencyMs = Number(process.hrtime.bigint() - start) / 1e6
  const frames = await stopFrames(win, refreshHz)
  return { name, ok, latencyMs, frameP95Ms: frames.p95, frameMaxMs: frames.max, longFrames: frames.longFrames }
}

async function toggleBottom(win, expected) {
  await win.locator('.dv-edge-bottom').first().click({ noWaitAfter: true })
  await win.waitForFunction((want) => document.querySelector('.dv-edge-bottom')?.getAttribute('aria-pressed') === String(want), expected, { timeout: 4000 })
}

async function switchSpace(win, id) {
  const switched = await U.enterSpace(win, id, { timeout: 5000 })
  if (!switched) return false
  return await win.evaluate((target) => localStorage.getItem('forsion_tangu_active_space') === target, id)
}

async function coldReload(win, id, refreshHz) {
  await win.evaluate((target) => {
    localStorage.setItem('forsion_default_space', target)
    localStorage.setItem('__forsion_layout_cold_probe', '1')
  }, id)
  const start = process.hrtime.bigint()
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
  await win.waitForFunction((target) => localStorage.getItem('forsion_tangu_active_space') === target, id, { timeout: 30_000 })
  const settled = (await waitSettled(win)).settled
  const latencyMs = Number(process.hrtime.bigint() - start) / 1e6
  const frames = await stopFrames(win, refreshHz)
  await win.evaluate(() => localStorage.removeItem('__forsion_layout_cold_probe')).catch(() => {})
  const visible = await surfaceCheck(win, null)
  const targetVisible = await spaceMarkerVisible(win, id)
  return { latencyMs, frameP95Ms: frames.p95, frameMaxMs: frames.max, longFrames: frames.longFrames, ok: settled && visible && targetVisible }
}

async function main() {
  const { app, win, close } = await U.launch({ tag: 'windows-layout-perf', messages: [] })
  const results = []
  const cold = []
  try {
    await installReloadFrameProbe(app)
    await U.boot(app, win, { space: 'tangu', width: 1440, height: 900 })
    const refreshHz = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().displayFrequency || 60)
    await waitSettled(win)

    // Warmup keeps first renderer/font work out of the reported distributions.
    for (let i = 0; i < 2; i++) {
      await toggleBottom(win, true); await waitSettled(win)
      await toggleBottom(win, false); await waitSettled(win)
      await switchSpace(win, i % 2 ? 'calendar' : 'amadeus')
      await switchSpace(win, 'tangu')
    }

    for (let i = 0; i < rounds; i++) {
      results.push(await measure(win, refreshHz, 'bottom-open', () => toggleBottom(win, true), async (before) => {
        const pressed = await win.locator('.dv-edge-bottom').getAttribute('aria-pressed')
        return pressed === 'true' && surfaceCheck(win, { mainIds: before.filter((row) => row.loc === 'main').map((row) => row.id), mainViews: new Map(before.filter((row) => row.loc === 'main').map((row) => [row.id, row.viewId])) }, true)
      }))
      results.push(await measure(win, refreshHz, 'bottom-close', () => toggleBottom(win, false), async (before) => {
        const pressed = await win.locator('.dv-edge-bottom').getAttribute('aria-pressed')
        return pressed === 'false' && surfaceCheck(win, { mainIds: before.filter((row) => row.loc === 'main').map((row) => row.id), mainViews: new Map(before.filter((row) => row.loc === 'main').map((row) => [row.id, row.viewId])) }, false)
      }))
      for (const id of ['amadeus', 'calendar', 'tangu']) {
        results.push(await measure(win, refreshHz, `space-${id}`, () => switchSpace(win, id), async (before) => {
          const active = await win.evaluate((target) => localStorage.getItem('forsion_tangu_active_space') === target, id)
          // Space changes may intentionally replace the main layout. Verify the
          // settled, visible surface without requiring the old panel identities.
          return active && await spaceMarkerVisible(win, id) && surfaceCheck(win, null)
        }, { requireTransition: false }))
      }
    }

    for (let i = 0; i < coldRounds; i++) {
      const id = i % 2 ? 'calendar' : 'amadeus'
      const sample = await coldReload(win, id, refreshHz)
      cold.push({ name: `cold-${id}`, ...sample, ok: sample.ok && await win.evaluate((target) => localStorage.getItem('forsion_tangu_active_space') === target, id) })
    }

    const summary = {}
    for (const name of [...new Set(results.map((item) => item.name))]) {
      const rows = results.filter((item) => item.name === name)
      summary[name] = {
        ok: rows.every((item) => item.ok),
        latencyMs: distribution(rows.map((item) => item.latencyMs)),
        frameP95Ms: distribution(rows.map((item) => item.frameP95Ms).filter((item) => item !== null)),
        frameMaxMs: distribution(rows.map((item) => item.frameMaxMs).filter((item) => item !== null)),
        longFrames: rows.reduce((sum, item) => sum + item.longFrames, 0),
      }
    }
    const report = {
      schemaVersion: 1,
      commit: require('node:child_process').execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path.resolve(__dirname, '..', '..'), encoding: 'utf8' }).trim(),
      environment: { platform: process.platform, electron: process.versions.electron, refreshHz, rounds, coldRounds },
      summary,
      coldStart: {
        ok: cold.every((item) => item.ok),
        latencyMs: distribution(cold.map((item) => item.latencyMs)),
        frameP95Ms: distribution(cold.map((item) => item.frameP95Ms).filter((item) => item !== null)),
        frameMaxMs: distribution(cold.map((item) => item.frameMaxMs).filter((item) => item !== null)),
        longFrames: cold.reduce((sum, item) => sum + item.longFrames, 0),
        samples: cold,
      },
      raw: results,
    }
    fs.mkdirSync(path.dirname(output), { recursive: true })
    fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
    console.log(`Windows layout performance report: ${output}`)
    for (const [name, item] of Object.entries(summary)) console.log(`${name}: latency p50=${item.latencyMs.p50?.toFixed(1)}ms p95=${item.latencyMs.p95?.toFixed(1)}ms | frame p95=${item.frameP95Ms.p95?.toFixed(1) ?? '-'}ms max=${item.frameMaxMs.max?.toFixed(1) ?? '-'}ms | long=${item.longFrames}`)
    console.log(`cold-start: latency p50=${report.coldStart.latencyMs.p50?.toFixed(1)}ms p95=${report.coldStart.latencyMs.p95?.toFixed(1)}ms | frame p95=${report.coldStart.frameP95Ms.p95?.toFixed(1) ?? '-'}ms max=${report.coldStart.frameMaxMs.max?.toFixed(1) ?? '-'}ms | long=${report.coldStart.longFrames}`)
    if (Object.values(summary).some((item) => !item.ok) || !report.coldStart.ok) process.exitCode = 1
  } finally {
    await close()
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
