// HARNESS_URL selects the checkout. LONG_NOTE and LONG_NOTE_VAULT optionally
// select a local note and its page-name snapshot. Only the memory bridge is edited.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')

function fixture() {
  if (process.env.LONG_NOTE) {
    const file = path.resolve(process.env.LONG_NOTE)
    const vault = process.env.LONG_NOTE_VAULT
    const pages = []
    function list(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue
        const target = path.join(dir, entry.name)
        if (entry.isDirectory()) list(target)
        else if (entry.isFile() && /\.md$/i.test(entry.name)) pages.push(path.relative(vault, target).split(path.sep).join('/'))
      }
    }
    if (vault) list(path.resolve(vault))
    return { md: fs.readFileSync(file, 'utf8'), pages, name: vault ? path.relative(vault, file).split(path.sep).join('/') : 'Fixture.md' }
  }
  const pages = Array.from({ length: 2400 }, (_, i) => `Library/Note ${i}.md`)
  const blocks = Array.from({ length: 1200 }, (_, i) => {
    if (i % 30 === 0) return `## Chapter ${i}\n\n> [!question]- Question ${i}\n>\n> Answer with $x_{${i}} + y$ and [[Note ${i}]].`
    return `Paragraph ${i}. ${'正文包含 English text 与公式。'.repeat(4)} See [[Note ${i + 1000}]].`
  })
  return { md: blocks.join('\n\n'), pages, name: 'Fixture.md' }
}
function stats(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const quantile = p => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(1))
  return { samples: sorted.length, p50: quantile(.5), p95: quantile(.95) }
}

async function main() {
  const url = new URL(process.env.HARNESS_URL || 'http://127.0.0.1:5173/harness.html')
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Use a local harness')
  for (const param of ['upage', 'upane', 'utoc', 'ucmds']) url.searchParams.set(param, '')
  url.searchParams.set('useed', 'Benchmark seed')
  const { md, pages, name } = fixture()
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, locale: 'zh-CN', serviceWorkers: 'block' })
    await page.route(/^https?:/, route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort())
    await page.goto(url.toString(), { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!window.__upage?.probe.view?.(), null, { timeout: 120000 })
    const openMs = await page.evaluate(async ({ pages, md, name }) => {
      const api = window.__upage
      api.pageStore.setState({ pages })
      const seed = api.probe.view()
      const start = performance.now()
      api.switchFile(name, md)
      while (!api.probe.view()?.dom.isConnected || api.probe.view() === seed) {
        if (performance.now() - start > 60000) throw new Error('The note did not open')
        await new Promise(requestAnimationFrame)
      }
      await new Promise(requestAnimationFrame)
      return performance.now() - start
    }, { pages, md, name })
    await page.waitForTimeout(500)
    const results = await page.evaluate(async () => {
      const probe = window.__upage.probe
      const view = probe.view()
      const frame = () => new Promise(requestAnimationFrame)
      const pane = view.dom.closest('.amx-pane')
      const target = (view.dom.querySelector('.callout-collapsed .callout-chevron') ||
        view.dom.querySelector('.callout-chevron'))?.closest('.callout')
      target?.scrollIntoView({ block: 'center' })
      await frame()
      const calloutCount = view.dom.querySelectorAll('.callout-chevron').length
      const formulaCount = view.dom.getElementsByClassName('math-rendered').length
      const fold = [], foldFrames = []
      let original
      for (let i = 0; target && i < 12; i++) {
        // A bare [!fold] gains an explicit +/- marker on first use. Compare the
        // document after warmup with the result of ten measured toggles.
        if (i === 2) original = view.state.doc
        const scrollTop = pane.scrollTop
        const collapsed = target.classList.contains('callout-collapsed')
        const t = performance.now()
        target.querySelector('.callout-chevron').click()
        const sync = performance.now() - t
        await frame()
        await frame()
        if (target.classList.contains('callout-collapsed') === collapsed) throw new Error('Callout did not toggle')
        if (i >= 2) { fold.push(sync); foldFrames.push(performance.now() - t) }
        await new Promise(r => setTimeout(r, 450))
        if (i >= 2 && Math.abs(pane.scrollTop - scrollTop) > 1) throw new Error('Toggling moved the viewport')
      }
      if (original && !view.state.doc.eq(original)) throw new Error('Toggling changed the document')
      view.focus()
      view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.atStart(view.state.doc)).scrollIntoView())
      const edit = []
      for (let i = 0; i < 24; i++) {
        await frame()
        const t = performance.now()
        view.dispatch(view.state.tr.insertText('x'))
        if (i >= 4) edit.push(performance.now() - t)
      }
      const head = view.state.selection.head
      if (view.state.doc.textBetween(Math.max(0, head - 24), head) !== 'x'.repeat(24)) throw new Error('Missing edits')
      await new Promise(r => setTimeout(r, 600))
      const scroll = []
      const scrollable = pane.scrollHeight > pane.clientHeight
      for (let i = 0; scrollable && i < 24; i++) {
        const t = performance.now()
        pane.scrollTop += Math.max(1, pane.clientHeight / 3)
        await frame()
        if (i >= 4) scroll.push(performance.now() - t)
      }
      if (scrollable && !pane.scrollTop) throw new Error('Fixture did not scroll')
      return { fold, foldFrames, edit, scroll, calloutCount, formulaCount }
    })
    await page.evaluate(() => {
      const view = window.__upage.probe.view()
      view.focus()
      view.dispatch(view.state.tr.scrollIntoView())
      window.inputFrames = []
      document.addEventListener('keydown', event => {
        if (event.key !== 'x') return
        const start = performance.now()
        requestAnimationFrame(() => requestAnimationFrame(() => window.inputFrames.push(performance.now() - start)))
      }, true)
    })
    for (let i = 0; i < 16; i++) {
      await page.keyboard.press('x')
      await page.waitForFunction(count => window.inputFrames.length === count, i + 1)
    }
    const keyboard = await page.evaluate(() => {
      const { doc, selection } = window.__upage.probe.view().state
      if (doc.textBetween(Math.max(0, selection.head - 40), selection.head) !== 'x'.repeat(40)) throw new Error('Native typing did not commit')
      return window.inputFrames.slice(4)
    })
    console.log(JSON.stringify({ sha256: createHash('sha256').update(md).digest('hex'), chars: md.length, pages: pages.length,
      browser: browser.version(), callouts: results.calloutCount, formulas: results.formulaCount, openMs: Math.round(openMs),
      calloutClickMs: stats(results.fold), clickToTwoFramesMs: stats(results.foldFrames),
      keyToTwoFramesMs: stats(keyboard), editDispatchMs: stats(results.edit), scrollFrameMs: stats(results.scroll) }))
  } finally { await browser.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
