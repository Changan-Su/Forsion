// Run against the desktop Vite harness. Example:
// HARNESS_URL=http://localhost:5173/harness.html node scripts/board-ink-render.bench.cjs
// --geometry-check runs live-path and saved SVG parity without the pixel probe.
// --webkit-check verifies the same strokes in an emulated iPad viewport.
// Only test traffic is instrumented. No runtime feature flags in the app.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { chromium, webkit, devices } = require('playwright-core')

const base = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const source = fs.readFileSync(path.join(__dirname, '../frontend/public/excalidraw/excalidraw.js'), 'utf8')
const rounds = Number(process.env.BENCH_ROUNDS || 3)
const throttle = Number(process.env.CPU_RATE || 4)
const variants = ['1015', '12612', '12621', 'both']
const schedule = ',cb=>window.requestAnimationFrame(time=>ZY.flushSync(()=>cb(time)))'
const markers = {
  plain: ['globalThis.__forsionPenInput?.liveSvgPath?.(A,"plain",Qv(A),tbA)', 'abA(hv(A))'],
  custom: ['globalThis.__forsionPenInput?.liveSvgPath?.(A,"custom",0,tbA,ow)', '_fA(WfA(A))'],
}

function replaceOnce(src, before, after) {
  assert.equal(src.split(before).length, 2, 'engine drift: ' + before)
  return src.replace(before, () => after)
}
function instrument(variant) {
  const flush = variant === 'both' || variant === '12612'
  const incremental = variant === 'both' || variant === '12621'
  let js = replaceOnce(source, schedule, flush ? schedule : '')
  for (const [kind, [hook, fallback]] of Object.entries(markers)) {
    js = replaceOnce(
      js,
      hook + '??' + fallback,
      `window.measureInk(A,"${kind}",()=>${incremental ? hook : 'undefined'},()=>${fallback})`,
    )
  }
  js = replaceOnce(
    js,
    'case"freedraw":{t.save();let i=It.generateElementShape(A,o)',
    'case"freedraw":{const inkStart=performance.now();t.save();let i=It.generateElementShape(A,o)',
  )
  return replaceOnce(
    js,
    'else e.draw(a);t.restore();break}case"image":{t.save();let i=A.fileId',
    'else e.draw(a);t.restore();window.recordInkPaint(A,inkStart);break}case"image":{t.save();let i=A.fileId',
  )
}
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function stats(values) {
  assert.ok(values.length)
  const sorted = [...values].sort((a, b) => a - b)
  const p = (q) => sorted[Math.ceil(q * sorted.length) - 1]
  return { n: sorted.length, median: p(0.5), p95: p(0.95) }
}

async function setup(browser, variant) {
  const ipad = browser.browserType().name() === 'webkit'
  const page = await browser.newPage({
    ...(ipad ? devices['iPad Pro 11'] : {}),
    viewport: { width: 1100, height: 800 },
    deviceScaleFactor: 1,
    hasTouch: true,
  })
  const cdp = ipad ? null : await page.context().newCDPSession(page)
  if (cdp) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle })
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.route('**/excalidraw/excalidraw.js', (route) =>
    route.fulfill({ body: instrument(variant), contentType: 'application/javascript' }),
  )
  // Capture the same onExcalidrawAPI callback after npm packaging. The benchmark only instruments its own response.
  await page.route('**/excalidraw/renderer.js', async route => {
    const response = await route.fetch()
    const js = await response.text()
    const calls = [...js.matchAll(/onExcalidrawAPI:\s*([a-zA-Z_$][\w$]*)[,}]/g)]
    assert.equal(calls.length, 1, 'Xuan canvas API binding changed')
    const [, setter] = calls[0]
    const body = js.replace(calls[0][0], match => 'onExcalidrawAPI:(api=>{window.inkApi=api;' + setter + '(api)})' + match.at(-1))
    await route.fulfill({ response, body })
  })
  await page.addInitScript(() => {
    window.ink = { errors: [], used: {}, paints: [], probes: {}, verify: false }
    window.raf = () => new Promise((resolve) => requestAnimationFrame(resolve))
    addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType === 'pen') window.penId = e.pointerId
      },
      true,
    )
    window.recordInkPaint = (el, start) => {
      if (window.ink.measure === el.id && el.points.length >= 1024)
        window.ink.paints.push(performance.now() - start)
    }
    window.measureInk = (el, kind, fast, full) => {
      if (window.ink.verify && el.id === window.inkApi.getAppState().newElement?.id) {
        window.ink.probes[kind] = { fast, full }
      }
      const optimized = fast()
      const path = optimized ?? full()
      if (optimized !== undefined && window.ink.verify) {
        const key = kind === 'custom' ? 'handwriting' : (el.strokeOptions?.variability ?? 'variable')
        window.ink.used[key] = (window.ink.used[key] || 0) + 1
        if (optimized !== full()) window.ink.errors.push([kind, el.points.length])
      }
      return path
    }
    window.movePen = (samples) => {
      const events = samples.map(
        ([clientX, clientY, pressure]) =>
          new PointerEvent('pointermove', {
            clientX,
            clientY,
            pressure,
            pointerType: 'pen',
            pointerId: window.penId,
            buttons: 1,
            bubbles: true,
            isPrimary: true,
          }),
      )
      const move = events.at(-1)
      Object.defineProperty(move, 'getCoalescedEvents', { value: () => events })
      document.querySelector('canvas.interactive').dispatchEvent(move)
    }
    window.tracePoint = (x, y, i) => [
      x + i * 0.21,
      y + Math.sin(i / 25) * 15 + Math.sin(i / 5) * 2,
      0.5 + 0.35 * Math.sin(i / 47),
    ]
  })
  await page.goto(base + '?board-writing')
  await page.waitForSelector('canvas.interactive')
  await page.waitForFunction(() => !!window.inkApi)
  await page.mouse.click(900, 650)
  await page.keyboard.press('p')
  await page.locator('.amx-penrow label[title="手写"], .amx-penrow label[title="Handwriting"]').click()
  const contact = (type, x, y, pressure = 0.65) => {
    if (!cdp) {
      // WebKit automation has no trusted pen injector. Restrict the capture
      // shim to this synthetic contact; dispatch through the usual canvas.
      return page.locator('canvas.interactive').evaluate(
        (canvas, { type, x, y, pressure }) => {
          const down = type === 'mousePressed'
          const capture = canvas.setPointerCapture
          canvas.setPointerCapture = () => {}
          try {
            canvas.dispatchEvent(
              new PointerEvent(down ? 'pointerdown' : 'pointerup', {
                clientX: x,
                clientY: y,
                pointerId: 49,
                pointerType: 'pen',
                isPrimary: true,
                button: 0,
                buttons: down ? 1 : 0,
                pressure: down ? pressure : 0,
                bubbles: true,
                cancelable: true,
              }),
            )
          } finally {
            canvas.setPointerCapture = capture
          }
        },
        { type, x, y, pressure },
      )
    }
    return cdp.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      pointerType: 'pen',
      button: 'left',
      buttons: type === 'mousePressed' ? 1 : 0,
      force: type === 'mousePressed' ? pressure : 0,
      clickCount: 1,
    })
  }
  return { page, contact, errors }
}

async function small({ page, contact }, row) {
  const result = []
  for (let i = 0; i < 8; i++) {
    const x = 350 + i * 25,
      y = 280 + row * 22
    await contact('mousePressed', x, y)
    const frames = await page.evaluate(
      async ({ x, y }) => {
        await window.raf()
        await window.raf()
        const canvas = document.querySelector('canvas.excalidraw__canvas:not(.static):not(.interactive)')
        const ctx = canvas.getContext('2d')
        const box = canvas.getBoundingClientRect()
        const read = () =>
          ctx.getImageData(Math.round(x - box.left + 6), Math.round(y - box.top - 3), 5, 7).data.join(',')
        const initial = read()
        // The move schedules the engine's RAF first. The following callback
        // reads its onscreen canvas before that frame's paint opportunity.
        window.movePen(Array.from({ length: 12 }, (_, j) => [x + j + 1, y + Math.sin(j / 4), 0.7]))
        for (let frame = 1; frame <= 5; frame++) {
          await window.raf()
          if (read() !== initial) return frame
        }
        throw new Error('small stroke did not reach the live ink canvas within five frames')
      },
      { x, y },
    )
    // Complete a 12 x 12 px 口 with the right corner, left edge and base.
    const drawEdge = async (x1, y1, x2, y2) =>
      page.evaluate(
        async ([a, b, c, d]) => {
          window.movePen(
            Array.from({ length: 12 }, (_, i) => [
              a + ((c - a) * (i + 1)) / 12,
              b + ((d - b) * (i + 1)) / 12,
              0.6,
            ]),
          )
          await window.raf()
          await window.raf()
        },
        [x1, y1, x2, y2],
      )
    await drawEdge(x + 12, y + Math.sin(11 / 4), x + 12, y + 12)
    await contact('mouseReleased', x + 12, y + 12)
    await contact('mousePressed', x, y)
    await drawEdge(x, y, x, y + 12)
    await contact('mouseReleased', x, y + 12)
    await contact('mousePressed', x, y + 12)
    await drawEdge(x, y + 12, x + 12, y + 12)
    await contact('mouseReleased', x + 12, y + 12)
    result.push(frames)
  }
  const geometry = await page.evaluate(async () => {
    await window.raf()
    const els = window.inkApi.getSceneElements().filter((e) => e.type === 'freedraw')
    const svg = await window.ExcalidrawLib.exportToSvg({
      elements: els,
      appState: { exportBackground: false },
      files: {},
    })
    return {
      strokes: els.map((e) => [e.x, e.y, e.points, e.pressures]),
      paths: [...svg.querySelectorAll('g path[d]')].map((p) => p.getAttribute('d')),
    }
  })
  assert.equal(geometry.strokes.length, 24)
  assert.ok(geometry.paths.length >= 24)
  return { frames: result, hash: digest(geometry) }
}

async function long({ page, contact }, y, verify = false) {
  const x = 330
  await contact('mousePressed', x, y)
  const data = await page.evaluate(
    async ({ x, y, verify }) => {
      const frames = []
      window.ink.paints = []
      window.ink.verify = verify
      window.ink.measure = verify ? null : window.inkApi.getAppState().newElement.id
      let previous = await window.raf()
      // Same 2,048 pressure samples in all four cases. Group size stresses a
      // long path without changing input geometry when a browser skips a frame.
      for (let from = 1; from <= 2048; from += 16) {
        window.movePen(Array.from({ length: 16 }, (_, j) => window.tracePoint(x, y, from + j)))
        const now = await window.raf()
        if (from > 1024) frames.push(now - previous)
        previous = now
      }
      // Give baseline React its post-paint commit before collecting.
      await window.raf()
      window.ink.measure = false
      window.ink.verify = false
      return { frames, paints: window.ink.paints, end: window.tracePoint(x, y, 2048) }
    },
    { x, y, verify },
  )
  await contact('mouseReleased', ...data.end.slice(0, 2))
  const saved = await page.evaluate(async () => {
    await window.raf()
    await window.raf()
    const el = window.inkApi.getSceneElements().at(-1)
    const svg = await window.ExcalidrawLib.exportToSvg({
      elements: [el],
      appState: { exportBackground: false },
      files: {},
    })
    return {
      points: el.points,
      pressures: el.pressures,
      d: [...svg.querySelectorAll('g path[d]')].map((p) => p.getAttribute('d')),
    }
  })
  assert.ok(saved.points.length >= 2049 && saved.points.length === saved.pressures.length)
  assert.ok(saved.d.length)
  return { frames: data.frames, paints: data.paints, hash: digest(saved) }
}

// Exercise the other fork branches as well as the measured handwriting preset.
// Test-pressure promotion, a stationary pressure correction, reversals and caps.
async function verifyBrushes(session) {
  const { page, contact } = session
  const modes = ['constant', 'variable', 'simulated', 'tapered']
  for (const [index, mode] of modes.entries()) {
    await page.evaluate(async (mode) => {
      const custom =
        mode === 'tapered'
          ? {
              constantPressure: false,
              options: {
                thinning: 0.4,
                smoothing: 0.5,
                streamline: 0.1,
                start: { cap: false, taper: 4 },
                end: { taper: 6 },
              },
            }
          : null
      window.inkApi.updateScene({
        appState: {
          currentStrokeOptions: custom,
          currentItemStrokeWidth: 0.5,
          currentItemStrokeVariability: mode === 'constant' ? 'constant' : 'variable',
        },
      })
      await window.raf()
      window.ink.verify = true
      window.ink.probes = {}
    }, mode)
    const x = 360,
      y = 400 + index * 18
    await contact('mousePressed', x, y, 0.5)
    const end = await page.evaluate(
      async ({ x, y, mode }) => {
        let end
        for (let i = 1; i <= 32; i++) {
          const pressure = mode === 'simulated' || i < 4 ? 0.5 : 0.2 + (i % 8) * 0.1
          end = [x + 20 - Math.abs((i % 40) - 20), y + Math.sin(i * 0.6) * 4, pressure]
          window.movePen([end])
          await window.raf()
          if (i === 22 && mode !== 'simulated') {
            window.movePen([[end[0], end[1], 0.9]])
            await window.raf()
            await window.raf()
            if (mode !== 'tapered' && window.ink.probes.plain.fast() !== window.ink.probes.plain.full())
              throw new Error(mode + ' lost its incremental outline on a stationary pressure change')
          }
        }
        const { plain, custom } = window.ink.probes
        if (!plain || plain.fast() !== plain.full()) throw new Error(mode + ' plain path failed parity')
        if (mode === 'tapered' && (!custom || custom.fast() !== undefined))
          throw new Error('tapered cap must use the fork renderer')
        return end
      },
      { x, y, mode },
    )
    await contact('mouseReleased', ...end.slice(0, 2))
    await page.evaluate(async (mode) => {
      await window.raf()
      await window.raf()
      window.ink.verify = false
      const last = window.inkApi.getSceneElements().at(-1)
      if (mode === 'simulated' && !last.simulatePressure) throw new Error('expected simulated pressure')
    }, mode)
  }
  // The editor can finalize from an action while the physical pen stays down.
  await page.evaluate(() => {
    window.ink.verify = true
    window.ink.probes = {}
  })
  await contact('mousePressed', 330, 510)
  await page.evaluate(async () => {
    window.movePen(Array.from({ length: 45 }, (_, j) => [331 + j, 510 + (j % 3), 0.7]))
    await window.raf()
    await window.raf()
    const probe = window.ink.probes.plain
    if (probe?.fast() === undefined) throw new Error('missing active outline before early finalize')
    window.inkApi.updateScene({ appState: { newElement: null } })
    await window.raf()
    await window.raf()
    if (probe.fast() !== undefined) throw new Error('outline retained after early finalize')
    window.ink.probes = {}
    window.ink.verify = false
  })
  await contact('mouseReleased', 375, 510)
}

async function run() {
  if (process.argv.includes('--webkit-check')) {
    const browser = await webkit.launch({ executablePath: process.env.WEBKIT_EXE })
    try {
      let expected
      for (const variant of ['1015', 'both']) {
        const session = await setup(browser, variant)
        const glyph = await small(session, 0)
        const stroke = await long(session, 420, true)
        const hashes = [glyph.hash, stroke.hash]
        if (expected) assert.deepEqual(hashes, expected)
        expected = hashes
        const comparisons = await session.page.evaluate(() => ({
          used: window.ink.used,
          errors: window.ink.errors,
        }))
        assert.deepEqual(comparisons.errors, [])
        if (variant === 'both') assert.ok(comparisons.used.handwriting > 0)
        assert.deepEqual(session.errors, [])
        console.log(JSON.stringify({ webkit: browser.version(), variant, comparisons, hashes }))
        await session.page.context().close()
      }
    } finally {
      await browser.close()
    }
    return
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXE })
  try {
    if (process.argv.includes('--geometry-check')) {
      // Run independently of readback support and timing checks.
      const baseline = await setup(browser, '1015')
      const expected = await long(baseline, 420, true)
      await baseline.page.context().close()
      const session = await setup(browser, 'both')
      const updated = await long(session, 420, true)
      assert.equal(updated.hash, expected.hash)
      await verifyBrushes(session)
      const parity = await session.page.evaluate(() => ({ used: window.ink.used, errors: window.ink.errors }))
      assert.ok(parity.used.handwriting > 0 && parity.used.variable > 0 && parity.used.constant > 0)
      assert.deepEqual(parity.errors, [])
      assert.deepEqual(session.errors, [])
      console.log(JSON.stringify({ geometry: updated.hash, ...parity }))
      return
    }
    const samples = Object.fromEntries(
      variants.map((v) => [v, { small: [], frames: [], paints: [], hashes: [], glyphHashes: [] }]),
    )
    let verified
    for (let round = 0; round < rounds; round++) {
      // Rotate order; use a fresh board in every trial.
      for (let offset = 0; offset < variants.length; offset++) {
        const variant = variants[(round + offset) % variants.length]
        const session = await setup(browser, variant)
        try {
          const result = samples[variant]
          const glyphs = await small(session, 0)
          result.small.push(...glyphs.frames)
          result.glyphHashes.push(glyphs.hash)
          // Back-to-back strokes on one board, keeping the prior ink on screen.
          for (const y of [400, 440, 480]) {
            const stroke = await long(session, y)
            result.frames.push(...stroke.frames)
            result.paints.push(...stroke.paints)
            result.hashes.push(stroke.hash)
          }
          if (variant === 'both' && !verified) {
            await long(session, 550, true)
            await verifyBrushes(session)
            verified = await session.page.evaluate(() => ({
              used: window.ink.used,
              errors: window.ink.errors,
            }))
            assert.ok(verified.used.handwriting > 0, 'handwriting did not use the incremental renderer')
            assert.ok(
              verified.used.constant > 0 && verified.used.variable > 0,
              'plain strokes did not use both generators',
            )
            assert.deepEqual(verified.errors, [])
          }
          assert.deepEqual(session.errors, [])
          console.error('finished', round + 1, variant)
        } finally {
          await session.page.unrouteAll({ behavior: 'wait' })
          await session.page.context().close()
        }
      }
    }
    const hashes = new Set(Object.values(samples).flatMap((s) => s.hashes))
    assert.equal(hashes.size, 1, 'saved geometry or SVG differed')
    const glyphHashes = new Set(Object.values(samples).flatMap((s) => s.glyphHashes))
    assert.equal(glyphHashes.size, 1, 'small handwriting geometry differed')
    const summary = Object.fromEntries(
      Object.entries(samples).map(([key, value]) => [
        key,
        {
          firstVisibleFrame: stats(value.small),
          tailFrameMs: stats(value.frames),
          tailInkPaintMs: stats(value.paints),
        },
      ]),
    )
    console.log(
      JSON.stringify(
        {
          browser: browser.version(),
          throttle,
          rounds,
          verified,
          hash: [...hashes][0],
          glyphHash: [...glyphHashes][0],
          summary,
          samples,
        },
        null,
        2,
      ),
    )
  } finally {
    await browser.close()
  }
}
run().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
