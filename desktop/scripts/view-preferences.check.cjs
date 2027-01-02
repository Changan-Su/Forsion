const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const path = require('node:path')
const base = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
async function main() {
  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({ viewport: { width: 1250, height: 780 } })
    const sender = await context.newPage()
    await sender.goto(base + '?dock')
    await sender.waitForSelector('.dockh-body')
    const watchers = [], errors = []
    for (let i = 0; i < 3; i++) {
      const page = await context.newPage()
      watchers.push(page)
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(base + '?dock')
      await page.waitForSelector('.dockh-body')
      await page.evaluate(async engine => {
        const { registerView } = await import(engine + '/index.ts')
        const { useApp } = await import('/src/stores/appStore.ts')
        const { useAgentVisibility } = await import('/src/tangu/agentVisibility.ts')
        const { useExtraLevels } = await import('/src/components/thinkingLabel.ts')
        const { useHomeSpacesPref } = await import('/src/views/homeSpacesPref.ts')
        useApp.setState({ authInfo: { accountId: 'sample', loggedIn: true } })
        const agents = Array.from({ length: 10 }, (_, i) => ({ slug: 'demo' + i }))
        function Probe() {
          const { hidden } = useAgentVisibility(agents)
          const [expanded] = useExtraLevels('sample')
          const home = useHomeSpacesPref('sample')
          return 'probe/' + [hidden.size, expanded, home.show].join('/')
        }
        registerView({ type: 'prefs-probe', displayName: 'Probe', factory: Probe })
        for (let i = 0; i < 6; i++) window.__dock.open('prefs-probe', { index: i }, true)
        window.counts = { reads: 0, events: 0 }
        const get = Storage.prototype.getItem
        Storage.prototype.getItem = function (key) {
          if (/^(forsion\.agent\.hidden\.|forsion_effort_extras:|forsion\.home\.spaces\.)/.test(key)) window.counts.reads++
          return get.call(this, key)
        }
        window.addEventListener('storage', event => { if (event.key === 'probe-layout') window.counts.events++ })
      }, '/@fs/' + path.resolve(__dirname, '../../lcl/engine').replaceAll('\\', '/'))
      await page.waitForFunction(() => [...document.querySelectorAll('.dv-render-overlay')].filter(e => e.textContent === 'probe/0/false/true').length === 6, null, { timeout: 6500 })
    }
    const all = fn => Promise.all(watchers.map(fn))
    await all(p => p.evaluate(() => { window.counts.reads = 0 }))
    await sender.evaluate(() => { for (let i = 0; i < 30; i++) localStorage.setItem('probe-layout', String(i)) })
    await all(p => p.waitForFunction(() => window.counts.events === 30, null, { timeout: 5000 }))
    const rows = await all(p => p.evaluate(() => window.counts))
    console.log('Storage events and preference reads', rows)
    await sender.evaluate(() => {
      localStorage.setItem('forsion.agent.hidden.' + JSON.stringify(['sample', 'home', 'demo0']), '1')
      localStorage.setItem('forsion_effort_extras:sample', '1')
      localStorage.setItem('forsion.home.spaces.' + JSON.stringify('sample'), JSON.stringify({ show: false }))
    })
    const matches = expected => all(p => p.waitForFunction(expected => {
      return [...document.querySelectorAll('.dv-render-overlay')].filter(e => e.textContent === 'probe/' + expected).length === 6
    }, expected, { timeout: 5500 }))
    await matches('1/true/false')
    await sender.evaluate(() => localStorage.clear())
    await matches('0/false/true')
    assert.deepEqual(errors, [])
    assert.ok(rows.every(r => !r.reads), 'unrelated storage events caused preference reads')
    console.log('PASS local preferences across four pages and 18 Views')
  } finally { await browser.close() }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
