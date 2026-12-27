/**
 * Where the time goes after tapping Send on the phone — `npm run time:send` (mobile dir), about a minute.
 *
 * The phone page (the same one as `npm run stage:phone`) talks to a real HTTP server on another origin, so the browser
 * sends its CORS preflights and waits for them as it does in the app. Every answer is held back by one round trip; the
 * run endpoint can be held longer on top. Nothing is added to the app: the page's `fetch` is wrapped from outside and
 * the DOM is polled once per frame, so the same script measures any checkout.
 *
 * Milestones, in ms after the tap:
 *   busy      the send key shows it is working
 *   bubble    the message is in the conversation
 *   request   the app called fetch for POST /agent/runs
 *   arrived   that POST reached the server (request → arrived = connection + preflight + half a trip)
 *   ack       the answer to it reached the app (its headers)
 *   event     the run's event stream opened
 *   answer    the first words of the answer are on screen
 * and for how long the composer on screen was idle and empty while the message was nowhere to be seen (`blank`).
 *
 *   RTT=250   round trip in ms (default 250)
 *   HOLD=0    extra ms the server spends on POST /agent/runs
 *   CPU=4     CPU slowdown (Chromium's own throttling; 4 ≈ a mid-range phone)
 *   RUNS=3    how many times each case is measured (the median is printed)
 *   JSON=<file>  also write every sample there
 *
 * What it does not show: the radio, the server's own work and a TLS handshake. Those come on top, per round trip.
 */
const http = require('http')
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

const PORT = Number(process.env.STAGE_PORT || 5297)
process.env.STAGE_PORT = String(PORT) // phone-stage.cjs reads it when it is loaded
const { stubApi, installChrome, stage, loaded, findChromium, SCREEN } = require('./phone-stage.cjs')
const { startSlowApi } = require('./lib/slowApi.cjs')
const { chromium } = require(path.resolve(__dirname, '../../desktop/node_modules/playwright-core'))

const RTT = Number(process.env.RTT || 250)
const HOLD = Number(process.env.HOLD || 0)
const CPU = Number(process.env.CPU || 4)
const RUNS = Number(process.env.RUNS || 3)
const URL_ = `http://localhost:${PORT}/`
const CHAT = '.mb-view[data-view="chat"]'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ping = () => new Promise((res) => {
  const req = http.get(URL_, (r) => { res(r.statusCode === 200); r.resume() })
  req.on('error', () => res(false)); req.setTimeout(1500, () => { req.destroy(); res(false) })
})

/** Runs in the page before the app: remembers when each request to the run endpoints was made and answered. */
const pageProbe = () => {
  const marks = (window.__send = { t0: 0, at: {}, net: [], frames: [] })
  const real = window.fetch
  window.fetch = async function (input, init) {
    const url = String(input && input.url || input)
    const method = (init && init.method) || (input && input.method) || 'GET'
    const m = /\/agent\/(sessions|runs(?:\/[^/?]+\/events)?)(?:\?|$)/.exec(url)
    if (!m || !marks.t0) return real.apply(this, arguments)
    const row = { what: `${method} ${m[1].replace(/\/[^/]+\/events/, '/events')}`, from: performance.now() - marks.t0 }
    marks.net.push(row)
    const r = await real.apply(this, arguments)
    row.headers = performance.now() - marks.t0
    return r
  }
  window.__sendWatch = (text) => {
    Object.assign(marks, { t0: 0, at: {}, net: [], frames: [], done: false })
    const answers = (el) => el.textContent.split('Timeline answer.').length
    const open = [...document.querySelectorAll('.mb-view')].find((v) => v.getClientRects().length && v.querySelector('.t2c-ta'))
    const had = open ? answers(open) : 1
    const seen = (el) => !!el && el.getClientRects().length > 0
    const key = (e) => {
      if (!e.target.closest || !e.target.closest('.t2c-send')) return
      window.removeEventListener('click', key, true)
      marks.t0 = performance.now()
      requestAnimationFrame(tick)
    }
    const tick = () => {
      const now = performance.now() - marks.t0
      const chat = [...document.querySelectorAll('.mb-view')].find((v) => seen(v) && v.querySelector('.t2c-ta'))
      const busy = !!chat && [...chat.querySelectorAll('button[aria-busy="true"]')].some(seen)
      const bubble = !!chat && [...chat.querySelectorAll('.t2-userwrap')].some((b) => b.textContent.includes(text))
      const answer = !!chat && answers(chat) > had
      const typed = !!chat && chat.querySelector('.t2c-ta').value.includes(text)
      for (const [name, on] of Object.entries({ busy, bubble, answer })) if (on && !(name in marks.at)) marks.at[name] = now
      marks.frames.push([now, busy || bubble || typed])
      if (!answer && now < 20_000) requestAnimationFrame(tick)
      else marks.done = true
    }
    window.addEventListener('click', key, true)
  }
}

const median = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? Math.round(s[Math.floor((s.length - 1) / 2)]) : null }

async function measure(page, api, text, open) {
  const input = await open()
  await input.fill(text)
  await page.waitForTimeout(6000) // Chromium keeps a preflight answer without max-age for 5 s; a typed message outlives it
  api.log.length = 0
  await page.evaluate((x) => window.__sendWatch(x), text)
  await input.locator('xpath=ancestor::*[contains(@class,"mb-view")]').locator('.t2c-send').filter({ visible: true }).tap()
  await page.waitForFunction(() => window.__send.done, null, { timeout: 25_000 })
  const { t0, at, net, frames } = await page.evaluate(() => window.__send)
  if (!at.answer) throw new Error(`"${text}" was not answered within 20 s: ${JSON.stringify({ at, net })}`)
  const origin = await page.evaluate(() => performance.timeOrigin)
  const run = net.find((r) => r.what === 'POST runs')
  const create = net.find((r) => r.what === 'POST sessions')
  const events = net.find((r) => r.what === 'GET runs/events')
  const arrived = api.log.find((r) => r.method === 'POST' && r.path.endsWith('/agent/runs'))
  let blank = 0
  frames.forEach(([t, shown], i) => { if (i && !shown) blank += t - frames[i - 1][0] })
  return {
    busy: at.busy, create: create?.from, created: create?.headers, request: run?.from,
    arrived: arrived && arrived.at - origin - t0, ack: run?.headers, bubble: at.bubble, event: events?.headers, answer: at.answer, blank,
    preflights: api.log.filter((r) => r.method === 'OPTIONS' && /\/agent\/(runs|sessions)$/.test(r.path)).length,
  }
}

async function main() {
  const sessions = []
  const api = await startSlowApi({
    rtt: RTT, stub: stubApi,
    answer: ({ method, path: p, body }) => {
      if (method === 'POST' && p.endsWith('/agent/sessions')) {
        const id = `timeline-${sessions.length}`
        sessions.push(id)
        const now = new Date().toISOString()
        return { json: { session: { id, title: 'New Chat', summary: null, model_id: null, archived: false, emoji: null, agent_config: body.agent_config, project_path: null, project_name: null, projectless: true, created_at: now, updated_at: now } } }
      }
      if (method === 'POST' && p.endsWith('/agent/runs')) {
        const n = `${Date.now()}`
        return { hold: HOLD, json: { runId: `run-${n}`, userMessageId: `user-${n}`, assistantMessageId: `asst-${n}` } }
      }
      if (/\/agent\/runs\/[^/]+\/events$/.test(p)) return { sse: { seq: 1, type: 'done', payload: { content: 'Timeline answer.' } } }
      return null
    },
  })
  if (await ping()) throw new Error(`port ${PORT} is taken: this needs its own dev server (set STAGE_PORT)`)
  const vite = spawn('npx', ['vite'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT: String(PORT), BACKEND_URL: api.origin, VITE_API_ORIGIN: api.origin }, stdio: 'ignore', detached: true })
  let browser
  const samples = {}
  try {
    for (let i = 0; i < 120 && !(await ping()); i++) await sleep(500)
    browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-sandbox'] })
    const ctx = await browser.newContext({ viewport: SCREEN, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'zh-CN' })
    await ctx.addInitScript(() => {
      localStorage.setItem('forsion_tangu_onboarding_done', '1')
      localStorage.setItem('forsion_token', 'stage.' + btoa(JSON.stringify({ sub: 'stage' })) + '.fixture')
      localStorage.setItem('amadeus_vault_mode', 'local')
    })
    await ctx.addInitScript(pageProbe)
    let page = await ctx.newPage()
    if (!(await page.evaluate(() => navigator.maxTouchPoints))) { const first = page; page = await ctx.newPage(); await first.close() }
    page.on('request', (r) => { const u = new URL(r.url()); if (/\.(tsx?|jsx?)$/.test(u.pathname)) loaded.set(u.pathname, u.pathname + u.search) })
    await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.waitForSelector('.mb-shell', { timeout: 180_000 })
    await page.waitForTimeout(2500)
    await installChrome(page)
    await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: CPU })
    const back = async () => { if ((await stage.nav(page)) === 'detail') await stage.action(page, 'left') }
    const cases = {
      'open conversation': async () => {
        await back(); await stage.space(page, 'tangu')
        await page.locator('.mb-drawer--left .pl-chips [data-filter="all"]').tap()
        await page.locator('.mb-drawer--left [data-timeline] .t2s-srow', { hasText: '周末去哪儿' }).first().tap()
        const input = page.locator(CHAT).filter({ visible: true }).locator('.t2c-ta')
        await input.waitFor({ timeout: 10_000 })
        return input
      },
      'first message of a new chat': async () => {
        await back(); await stage.space(page, 'tangu')
        await page.locator('.mb-drawer--left [data-act="list-fab"], .mb-drawer--left [data-act="new-chat"]').first().tap()
        await page.waitForFunction(() => document.querySelector('.mb-shell').getAttribute('data-nav') === 'detail', null, { timeout: 10_000 })
        const input = page.locator(CHAT).filter({ visible: true }).locator('.t2c-ta')
        await input.waitFor({ timeout: 10_000 })
        return input
      },
    }
    for (const [name, open] of Object.entries(cases)) {
      samples[name] = []
      for (let i = 0; i < RUNS; i++) samples[name].push(await measure(page, api, `Timeline ${name} ${i}`, open))
    }
  } catch (e) {
    const shot = path.resolve(__dirname, '../outputs/send-timeline-failed.png')
    fs.mkdirSync(path.dirname(shot), { recursive: true })
    await browser?.contexts()[0]?.pages().at(-1)?.screenshot({ path: shot }).catch(() => {})
    console.error(`stopped early, the page is in ${shot}\n${e && e.stack || e}`)
    process.exitCode = 1
  } finally {
    await browser?.close().catch(() => {})
    try { process.kill(-vite.pid, 'SIGTERM') } catch { /* gone */ }
    api.close()
  }
  const cols = ['busy', 'create', 'created', 'request', 'arrived', 'ack', 'bubble', 'event', 'answer', 'blank', 'preflights']
  console.log(`round trip ${RTT} ms, server hold ${HOLD} ms, CPU ×${CPU}, median of ${RUNS} (ms after the tap)`)
  console.log(`| case | ${cols.join(' | ')} |\n|---|${cols.map(() => '---:').join('|')}|`)
  for (const [name, rows] of Object.entries(samples)) console.log(`| ${name} | ${cols.map((c) => median(rows.map((r) => r[c])) ?? '–').join(' | ')} |`)
  if (process.env.JSON) fs.writeFileSync(process.env.JSON, JSON.stringify({ RTT, HOLD, CPU, samples }, null, 1))
}
main().then(() => process.exit(), (e) => { console.error(e); process.exit(1) })
