// node scripts/local-session-switch.probe.cjs --reps=3
// All input and output is synthetic. First open means a cold renderer history, not a cold OS cache.
const fs = require('node:fs')
const path = require('node:path')
const { compare, fixtures } = require('./lib/session-switch-fixture.cjs')
const { sleep } = require('./lib/uiux-electron.cjs')
const { display } = require('./lib/fps-sample.cjs')
const reps = Number(process.argv.find(a => a.startsWith('--reps='))?.split('=')[1] ?? 3)
const editor = '.t2c-input-wrap [contenteditable=true], .t2c-input-wrap textarea'
const shotDir = process.env.SHOT_DIR
const round = n => Math.round(n * 10) / 10
const report = data => console.log('SESSION ' + JSON.stringify(data))

// CDP timestamps keep the request, first response headers and last byte separate.
// Only observe GETs for the seeded histories. Never serialize URLs or headers.
async function watchNetwork(win, ids) {
  const cdp = await win.context().newCDPSession(win)
  const pending = new Map()
  const requests = []
  cdp.on('Network.requestWillBeSent', e => {
    if (e.request.method !== 'GET') return
    const url = new URL(e.request.url)
    const sid = /^\/agent\/sessions\/([^/]+)\/messages$/.exec(url.pathname)?.[1]
    if (!ids.includes(sid)) return
    const r = { sid, view: url.searchParams.get('view'), delta: url.searchParams.has('known'), at: e.wallTime * 1000, start: e.timestamp, bytes: 0, local: url.hostname === '127.0.0.1' }
    pending.set(e.requestId, r)
    requests.push(r)
  })
  cdp.on('Network.responseReceived', e => {
    const r = pending.get(e.requestId)
    if (!r) return
    const timing = e.response.timing
    r.status = e.response.status
    r.headers = timing?.receiveHeadersStart >= 0
      ? 1000 * (timing.requestTime - r.start) + timing.receiveHeadersStart
      : 1000 * (e.timestamp - r.start)
  })
  cdp.on('Network.dataReceived', e => {
    const r = pending.get(e.requestId)
    if (r) r.bytes += e.dataLength
  })
  cdp.on('Network.loadingFinished', e => {
    const r = pending.get(e.requestId)
    if (r) r.duration = 1000 * (e.timestamp - r.start)
    pending.delete(e.requestId)
  })
  await cdp.send('Network.enable')
  return { requests, close: () => cdp.detach() }
}

function observe({ ids, labels, names, mini, editor }) {
  const state = window.__switch = { events: [], tasks: [], wrong: 0, hidden: false }
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) state.tasks.push([entry.startTime, entry.duration])
  })
  observer.observe({ type: 'longtask' })
  const sample = () => {
    const record = state.events.at(-1)
    if (!record) return
    const index = record.index
    const elapsed = () => performance.now() - record.time
    if (!document.hasFocus() || document.hidden) state.hidden = true
    const selected = mini ? document.querySelector('.mini-card-picker') : document.querySelector('.t2s-srow.active, .t2o-row.active')
    const highlighted = selected?.textContent.includes(labels[index])
    if (highlighted) record.highlight ??= elapsed()
    const surface = document.querySelector('.t2-chat-view')
    const stream = surface?.querySelector('.t2-stream')
    if (stream) {
      const current = ids.indexOf(surface.dataset.sessionId)
      const clip = stream.getBoundingClientRect()
      const markers = new Set()
      for (const el of stream.querySelectorAll('.t2-user, .t2-content')) {
        const name = /Study-([a-z]+)-\d+/.exec(el.textContent)?.[1]
        if (!name) continue
        const box = el.getBoundingClientRect()
        const top = Math.max(box.top, clip.top, 0)
        const bottom = Math.min(box.bottom, clip.bottom, innerHeight)
        if (bottom - top < 2 || !box.width || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
        if (el.contains(document.elementFromPoint(box.left + box.width / 2, (top + bottom) / 2))) markers.add(names.indexOf(name))
      }
      for (const marker of markers) if (marker !== current || (highlighted && marker !== index)) state.wrong++
      if (current === index && markers.has(index)) {
        record.visible ??= elapsed()
        const input = surface.querySelector(editor)
        if (input && !input.matches(':disabled,[readonly]') && input.getClientRects().length) record.ready ??= elapsed()
      }
    }
    record.frames++
    if (record.ready == null || elapsed() < record.ready + 300) state.frame = requestAnimationFrame(sample)
  }
  let down
  const press = () => { down = performance.now() }
  window.addEventListener('pointerdown', press, true)
  const click = e => {
    const row = e.target.closest(mini ? '.mini-card-row' : '.t2s-srow, .t2o-row')
    if (!row) return
    const index = labels.findIndex(label => row.textContent.includes(label))
    if (index < 0) return
    const time = performance.now()
    state.events.push({ index, time, press: time - down, frames: 0 })
    cancelAnimationFrame(state.frame)
    state.frame = requestAnimationFrame(sample)
  }
  document.addEventListener('click', click, true)
  state.stop = () => {
    window.removeEventListener('pointerdown', press, true)
    document.removeEventListener('click', click, true)
    cancelAnimationFrame(state.frame)
    observer.disconnect()
  }
}

async function measure(win, ids, source, mini) {
  const size = mini ? 'mini' : 'main'
  const labels = fixtures.map(f => f.title)
  const names = fixtures.map(f => f.external_id)
  const click = async index => {
    if (mini) await win.locator('.mini-card-picker').click()
    await win.locator(mini ? '.mini-card-row' : '.t2s-srow, .t2o-row').filter({ hasText: labels[index] }).first().click({ timeout: 8000 })
  }
  const root = win.locator('.t2-chat-view').first()
  await root.waitFor({ timeout: 40_000 })
  if (await root.getAttribute('data-session-id') !== ids[3]) await click(3)
  await root.locator('.t2-stream').getByText(/Study-start-/).first().waitFor({ timeout: 25_000 })
  await sleep(650)
  const theme = await win.evaluate(() => {
    const { theme, skin, mode, glass } = document.documentElement.dataset
    return { theme, skin, mode, glass, zoom: Number(getComputedStyle(document.body).zoom), focused: document.hasFocus() }
  })
  report({ source, size, ...theme })
  if (!theme.focused || theme.mode !== 'dark' || theme.zoom !== 1.1) throw Error('Unexpected window configuration')
  const net = await watchNetwork(win, ids)
  await win.evaluate(observe, { ids, labels, names, mini, editor })
  const rows = []
  let clicks = 0
  async function step(sequence, kind) {
    const index = sequence.at(-1)
    const from = net.requests.length
    for (const target of sequence) { await click(target); clicks++ }
    await win.waitForFunction(({ n, index }) => {
      const { events } = window.__switch
      const last = events.at(-1)
      return events.length === n && last.index === index && last.highlight != null && last.ready != null
    }, { n: clicks, index }, { timeout: 12_000 })
    await sleep(300)
    const result = await win.evaluate(() => {
      const { events, tasks, wrong, hidden } = window.__switch
      const last = events.at(-1)
      const durations = tasks.filter(([start]) => start >= last.time - last.press && start <= last.time + last.ready).map(([, duration]) => duration)
      return { ...last, wrong, hidden, epoch: performance.timeOrigin + last.time,
        longTasks: durations.length, longest: Math.max(0, ...durations) }
    })
    const history = net.requests.slice(from).filter(r => r.sid === ids[index] && r.at >= result.epoch - 3)
    if (result.hidden || !result.frames || !Number.isFinite(result.press) || result.index !== index) throw Error('Invalid sample')
    if (result.wrong) throw Error('Visible message did not match the selected conversation')
    // A warm view can be visible before its background refresh finishes.
    const until = Date.now() + 12_000
    while (history.some(r => r.duration == null) && Date.now() < until) await sleep(40)
    if (history.some(r => !r.local || !r.duration || r.status !== 200 || !r.bytes)) throw Error('History response incomplete')
    const first = history.find(r => r.view === 'page')
    if (kind === 'cold' && !first) throw Error('Cold open missing page')
    const request = first && first.at - result.epoch
    rows.push({ name: names[index], kind, press: round(result.press), fromPress: round(result.press + result.visible), highlight: round(result.highlight), visible: round(result.visible), ready: round(result.ready),
      count: history.length, deltas: history.filter(r => r.delta).length, bytes: history.reduce((sum, r) => sum + r.bytes, 0),
      ...(first && { request: round(request), headers: round(request + first.headers), end: round(request + first.duration),
        network: round(first.duration), visibleMinusEnd: round(result.visible - request - first.duration) }),
      longTasks: result.longTasks, longest: result.longest })
    if (kind === 'cold' && source === 'local' && shotDir) {
      fs.mkdirSync(shotDir, { recursive: true })
      await win.screenshot({ path: path.join(shotDir, size + '-' + names[index] + '.png') })
    }
  }
  try {
    for (const index of [0, 1, 2]) await step([index], 'cold')
    for (let i = 0; i < reps; i++) {
      for (const index of [0, 1, 0, 2]) await step([index], 'warm')
    }
    await step([0, 1, 2], 'rapid')
    await step([0, 2, 1], 'rapid')
    await step([2, 1, 0], 'rapid')
    const input = root.locator(editor).first()
    const draft = () => input.evaluate(el => (el.value ?? el.textContent).trim())
    await input.click()
    await win.keyboard.insertText('Sample draft')
    if (await draft() !== 'Sample draft') throw Error('Editor did not accept input')
    await step([1], 'guard')
    if (await draft()) throw Error('Unexpected draft in next conversation')
    const scroll = root.locator('.t2-stream')
    await scroll.hover()
    await win.mouse.wheel(0, -630)
    await sleep(1000)
    const position = () => scroll.evaluate(el => {
      const box = el.getBoundingClientRect()
      const rows = [...el.querySelectorAll('[id^="tocmsg-"]')]
      const first = rows.find(row => row.getBoundingClientRect().bottom > box.top + 1)
      return { index: rows.indexOf(first), id: first?.id, offset: first && Math.round(first.getBoundingClientRect().top - box.top),
        bottom: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) }
    })
    const before = await position()
    await step([0], 'guard')
    if (await draft() !== 'Sample draft') throw Error('Draft not restored')
    await step([1], 'guard')
    await sleep(1000)
    const after = await position()
    report({ source, size, same: before.id === after.id, before: { ...before, id: undefined }, after: { ...after, id: undefined }, clicks, draft: true })
    if (!before.id || before.bottom < 80 || before.id !== after.id || Math.abs(before.offset - after.offset) > 4) throw Error('Reading position changed')
  } finally {
    await win.evaluate(() => window.__switch.stop())
    await net.close()
    for (const group of ['cold', 'warm', 'rapid']) for (const name of names) {
      const data = rows.filter(r => r.kind === group && r.name === name)
      if (!data.length) continue
      const summary = { source, size, group, name, n: data.length }
      for (const key of new Set(data.flatMap(r => Object.keys(r).slice(2)))) {
        const sorted = data.map(r => r[key]).filter(Number.isFinite).sort((a, b) => a - b)
        summary[key] = [0.5, 0.95].map(p => sorted[Math.ceil(sorted.length * p) - 1])
      }
      // Keep synthetic timings so comparison runs can pool individual observations, not percentiles.
      report({ ...summary, samples: data })
    }
  }
}

async function run(app, main, ids, source) {
  await display(app, main)
  await main.evaluate(() => {
    localStorage.setItem('forsion_default_space', 'tangu')
    localStorage.removeItem('forsion_tangu_session_mode')
    localStorage.setItem('forsion_ui_zoom', '1.1')
    localStorage.setItem('forsion_theme_pref', 'dark')
  })
  await main.reload({ waitUntil: 'domcontentloaded' })
  await main.waitForSelector('.dv-groupview', { timeout: 40_000 })
  await sleep(2000)
  await measure(main, ids, source, false)
  await main.evaluate(sessionId => window.tangu.openMini({ sessionId }), ids[3])
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    for (const page of app.windows()) if (page !== main && await page.locator('.mini-card-picker').count()) {
      await measure(page, ids, source, true)
      return
    }
    await sleep(150)
  }
  throw Error('Mini window unavailable')
}

function reportFailure(error) {
  // Playwright prefixes renderer errors and includes paths and page text. Keep only known causes and probe locations.
  const text = String(error?.message ?? '')
  const reason = [
    'Managed engine unavailable', 'Unexpected engine mode', 'Unexpected engine address', 'Missing local authorization',
    'Failed to fetch', 'Execution context was destroyed', 'Target page, context or browser has been closed',
    'database is locked', 'no such table', 'no such column', 'UNIQUE constraint failed', 'NOT NULL constraint failed',
    'Incomplete fixture', 'Unexpected data directory', 'Unexpected tool history', 'Missing test message', 'Missing imports',
    'Missing replay conversation', 'Unexpected first page', 'Unexpected refresh', 'Replay workspace not isolated',
    'No visible focused window', 'Unexpected window configuration', 'Invalid sample', 'Visible message did not match the selected conversation',
    'History response incomplete', 'Cold open missing page', 'Editor did not accept input', 'Unexpected draft in next conversation',
    'Draft not restored', 'Reading position changed', 'Mini window unavailable',
  ].find(msg => text.includes(msg)) ?? text.match(/Local fixture HTTP \d{3}\b/)?.[0]
  const code = ['ENOENT', 'EACCES', 'EBUSY', 'EPERM', 'EINVAL', 'ERR_SQLITE_ERROR', 'ERR_UNKNOWN_BUILTIN_MODULE'].find(c => c === error?.code)
  const frames = [...String(error?.stack ?? '').matchAll(/[\\/]((?:session-switch-fixture|local-session-switch\.probe|uiux-electron|fps-sample)\.cjs:\d+):\d+/g)]
  console.error('FAIL session switching', reason ?? code ?? (error?.name === 'TimeoutError' ? 'timeout' : 'unknown'),
    [...new Set(frames.map(m => m[1]))].slice(0, 4).join(' '))
  process.exitCode = 1
}

if (!Number.isInteger(reps) || reps < 1 || reps > 25) throw Error('Invalid reps')
compare(run).then(() => console.log('PASS session switching')).catch(reportFailure)
