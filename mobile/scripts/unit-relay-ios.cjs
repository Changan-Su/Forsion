/** The iPhone as a Unit, in the simulator: registering, tickets, the relay, and who may use it. Counterpart of
 * unit-relay-emu.cjs. Judged by what the server standing in for the hub received, not by calls that did not throw.
 *
 *   VITE_API_ORIGIN=http://localhost:8813 npm run build && npx cap sync ios      # a bench build, never ship it
 *   xcodebuild -project ios/App/App.xcodeproj -scheme App -destination 'platform=iOS Simulator,id=<udid>' -derivedDataPath <dir> build
 *   DEVICE=<udid> APP=<dir>/Build/Products/Debug-iphonesimulator/App.app PORT=8813 node scripts/unit-relay-ios.cjs
 *
 * DEVICE is required and is wiped: its keychain is reset and the app installed anew. SERVE=1 keeps the server up afterwards
 * so the app can be used by hand; the computer on the list is desktop/scripts/lib/stub-engine.cjs. ONLY=ui skips the checks.
 *
 * WKWebView has no remote debugger to script, so the installed copy of the page gets one more script, which asks this server
 * for code to run. Nothing of that is in the app itself.
 */
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { stubApi } = require('./phone-stage.cjs')
const { startStubEngine } = require('../../desktop/scripts/lib/stub-engine.cjs')

const { DEVICE, APP } = process.env
const PORT = Number(process.env.PORT || 8813)
const API = `http://localhost:${PORT}/api`
const BUNDLE = 'com.forsion.tangu'
const SLOTS = 16 // UnitRelay.maxConcurrent
const PROBE = '00000000-0000-0000-0000-000000000000'
const DESK = '0f8fad5b-d9cb-469f-a165-70867728950e'
if (!DEVICE || !APP) { console.error('DEVICE=<udid> and APP=<App.app> are required'); process.exit(2) }

const sim = (...args) => execFileSync('xcrun', ['simctl', ...args], { stdio: 'pipe', maxBuffer: 1 << 28 }).toString()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex')
const b64u = (s) => Buffer.from(s).toString('base64url')
const jwt = (userId) => `${b64u('{"alg":"HS256"}')}.${b64u(JSON.stringify({ userId, username: userId }))}.ios-sig`
const userOf = (auth) => { try { return JSON.parse(Buffer.from(auth.split('.')[1], 'base64url')).userId || null } catch { return null } }
const [A, B] = [jwt('u_ios_a'), jwt('u_ios_b')]

const until = async (test, ms = 5000) => {
  const limit = Date.now() + ms
  for (;;) { const got = await test(); if (got || Date.now() > limit) return got; await sleep(50) }
}

const rows = new Map()
const secrets = []
const tickets = new Map()
const identity = [] // requests to the identity routes
const relayed = [] // requests that reached a computer
const streams = new Set()
const hub = { mint: null, badTicket: 0, setCookie: false }

// ── code for the page ──
const jobs = []
const answers = new Map()
let waiting = null
let pageId = null
const hand = () => { if (waiting && jobs.length) { const res = waiting; waiting = null; res(jobs.shift()) } }
function page(code, ms = 20000) {
  const id = crypto.randomUUID()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      answers.delete(id)
      const at = jobs.findIndex((j) => j.id === id)
      if (at >= 0) jobs.splice(at, 1)
      reject(new Error(`the page did not answer: ${code.slice(0, 80)}`))
    }, ms)
    answers.set(id, (r) => { clearTimeout(timer); r.error ? reject(new Error(r.error)) : resolve(r.value) })
    jobs.push({ id, code })
    hand()
  })
}
const RUNNER = `(() => {
  const fetch = window.fetch.bind(window), me = Math.random().toString(36).slice(2), run = Object.getPrototypeOf(async () => {}).constructor
  localStorage.setItem('forsion_tangu_onboarding_done', '1'); localStorage.setItem('forsion_tangu_onboarding_dismissed', '1')
  const post = (body) => fetch('http://localhost:${PORT}/bench/answer', { method: 'POST', body: JSON.stringify(body) }).catch(() => {})
  ;(async () => { for (;;) { try {
    const job = await (await fetch('http://localhost:${PORT}/bench/next?page=' + me)).json()
    if (job.id) run(job.code)().then((value) => post({ id: job.id, value }), (e) => post({ id: job.id, error: String(e && e.stack || e) }))
  } catch { await new Promise((r) => setTimeout(r, 300)) } } })()
})()`

async function startServer() {
  const engine = await startStubEngine({ models: [{ id: 'mac-model', name: 'Mac Model', provider: 'stub', contextWindow: 128000 }], agents: [{ slug: 'xyra', name: 'Tangu' }] })
  let fixtures
  const unknown = new Set()
  await stubApi({ route: async (_pattern, fn) => { fixtures = fn } }, unknown)
  const desk = { id: DESK, name: 'Studio Mac', kind: 'desktop', platform: 'darwin', icon: null, online: true, capsLive: true, caps: { engine: 'ready', tools: [] }, lanUrl: null }

  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks).toString()
    const url = new URL(req.url, 'http://x'), p = url.pathname, m = req.method
    const cors = {
      'Access-Control-Allow-Origin': req.headers.origin || '*', 'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET,HEAD,PUT,PATCH,POST,DELETE', 'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || '*',
    }
    const send = (status, data, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers, ...cors }); res.end(JSON.stringify(data)) }
    if (m === 'OPTIONS') { res.writeHead(204, cors); return res.end() }

    if (p === '/bench/next') {
      pageId = url.searchParams.get('page')
      const mine = (job) => send(200, job)
      const timer = setTimeout(() => { if (waiting === mine) { waiting = null; mine({}) } }, 10000)
      waiting = mine
      res.on('close', () => { clearTimeout(timer); if (waiting === mine) waiting = null })
      return hand()
    }
    if (p === '/bench/answer') { const r = JSON.parse(body); answers.get(r.id)?.(r); answers.delete(r.id); return send(200, {}) }

    const token = (req.headers.authorization || '').replace(/^Bearer /, '')
    const user = userOf(token)
    if (p === '/api/units' || p === '/api/units/directory') {
      if (p.endsWith('directory')) return send(404, { detail: 'no such route' })
      return send(200, { units: [desk, ...[...rows].filter(([, r]) => r.user === user).map(([id, r]) => ({ id, name: r.name, kind: r.kind, platform: r.platform, online: false }))] })
    }
    let hit
    if (p.startsWith('/api/units/') && !/\/proxy(\/|$)/.test(p)) identity.push({ m, p, headers: req.headers, body })
    if (p === '/api/units/register' && m === 'POST') {
      const b = JSON.parse(body), id = crypto.randomUUID(), secret = crypto.randomBytes(32).toString('hex')
      secrets.push(secret)
      rows.set(id, { user, secret: sha(secret), caller: null, kind: b.kind, name: b.name, platform: b.platform })
      return send(200, { unitId: id, secret })
    }
    if ((hit = /^\/api\/units\/([^/]+)(\/caller-secret|\/caller-token)?$/.exec(p))) {
      const row = rows.get(hit[1])
      if (!row || row.user !== user) return send(404, { code: 'UNIT_NOT_FOUND' })
      if (m === 'DELETE') { rows.delete(hit[1]); return send(200, { ok: true }) }
      if (hit[2] === '/caller-secret') {
        if (sha(req.headers['x-unit-secret']) !== row.secret) return send(403, { code: 'UNIT_SECRET_MISMATCH' })
        const secret = crypto.randomBytes(32).toString('hex')
        secrets.push(secret)
        row.caller = sha(secret)
        return send(200, { unitId: hit[1], callerSecret: secret })
      }
      if (sha(req.headers['x-unit-caller-secret']) !== row.caller) return send(403, { code: 'UNIT_CALLER_SECRET_MISMATCH' })
      if (hub.mint) return send(hub.mint, { detail: 'bench' })
      const ticket = `fuc1.${crypto.randomBytes(24).toString('base64url')}`
      tickets.set(ticket, { user, expires: Date.now() + 600e3 })
      return send(200, { unitId: hit[1], token: ticket, expiresAt: Math.floor(Date.now() / 1000) + 600 })
    }
    if ((hit = /^\/api\/units\/([^/]+)\/proxy(\/.*)$/.exec(p))) {
      const sub = hit[2]
      relayed.push({ unit: hit[1], m, path: sub + url.search, headers: req.headers, body })
      const ticket = tickets.get(req.headers['x-forsion-caller'])
      if (!ticket || ticket.user !== user) return send(403, { code: 'UNIT_CALLER_INVALID' })
      if (ticket.expires < Date.now()) return send(403, { code: 'UNIT_CALLER_EXPIRED' })
      if (hub.badTicket > 0) { hub.badTicket--; return send(403, { code: 'UNIT_CALLER_EXPIRED' }) }
      if (sub === '/unit/remote-access') return send(200, { remoteSessions: true, principal: 'unit', caller: 'trusted', maxApprovalMode: 'auto-edit' })
      if (sub === '/engine/bench/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', ...cors })
        res.write('data: one\n\n')
        streams.add(res)
        return res.on('close', () => streams.delete(res))
      }
      if (sub.startsWith('/engine/bench/')) return send(200, { sub, body }, { 'Set-Cookie': 'relay=1; Path=/' })
      const up = http.request(new URL((sub.slice('/engine'.length) || '/') + url.search, engine.url), {
        method: m, headers: { 'content-type': 'application/json', accept: req.headers.accept || '*/*', authorization: 'Bearer stub', 'content-length': Buffer.byteLength(body) },
      }, (r) => { res.writeHead(r.statusCode, { ...r.headers, ...cors }); r.pipe(res); res.on('close', () => r.destroy()) })
      up.on('error', () => { if (!res.headersSent) send(502, { code: 'UNIT_DISCONNECTED' }) })
      return up.end(body)
    }
    const end = (status, headers, data) => { res.writeHead(status, { ...headers, ...cors }); res.end(data) }
    await (async () => fixtures({
      request: () => ({ url: () => `http://localhost:${PORT}${req.url}`, method: () => m, headers: () => req.headers, postData: () => body || null, postDataJSON: () => (body ? JSON.parse(body) : null), resourceType: () => 'fetch' }),
      fulfill: ({ status = 200, headers = {}, contentType, body: data = '' }) => end(status, { ...headers, ...(contentType ? { 'Content-Type': contentType } : {}) }, data),
      continue: () => end(404, {}, '{}'), fallback: () => end(404, {}, '{}'), abort: () => end(502, {}, '{}'),
    }))().catch((e) => { console.error('fixture failed', p, e.message); if (!res.headersSent) end(500, {}, '{}') })
  })
  server.keepAliveTimeout = 60000
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(PORT, '127.0.0.1', resolve) })
  return { engine, close: () => { server.closeAllConnections(); server.close(); engine.close() } }
}

const appears = async (name) => { if (!await until(() => page(`return !!window.${name}`, 5000).catch(() => false), 60000)) throw new Error(`${name} never appeared`) }

async function boot() {
  try { sim('uninstall', DEVICE, BUNDLE) } catch { /* not installed */ }
  sim('keychain', DEVICE, 'reset')
  try { sim('spawn', DEVICE, 'defaults', 'delete', BUNDLE) } catch { /* nothing outside the container */ }
  sim('install', DEVICE, APP)
  const www = path.join(sim('get_app_container', DEVICE, BUNDLE, 'app').trim(), 'public')
  fs.writeFileSync(path.join(www, 'bench.js'), RUNNER)
  const index = path.join(www, 'index.html')
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace(/<head>/i, '<head><script src="./bench.js"></script>'))
  sim('launch', DEVICE, BUNDLE)
  if (!await until(() => pageId, 90000)) throw new Error('the page never asked for work')
  await appears('Capacitor?.Plugins?.Preferences')
  // signed in by the page: `defaults write` lands outside the app's container, and the app reads it again once its own copy is gone
  const signedOut = pageId
  await page(`await Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: ${JSON.stringify(A)} }); setTimeout(() => location.reload(), 50)`)
  if (!await until(() => pageId !== signedOut, 60000)) throw new Error('the page did not come back after signing in')
  await appears('tangu?.unitSelf')
}

/** The keychain rows of this app, from the simulator's own database: [accessibility class, synced, access group]. */
function keychainRows() {
  const db = path.join(os.homedir(), 'Library/Developer/CoreSimulator/Devices', DEVICE, 'data/Library/Keychains/keychain-2-debug.db')
  return execFileSync('sqlite3', ['-readonly', db, `select pdmn, sync, agrp from genp where agrp like '%${BUNDLE}%'`]).toString().trim().split('\n').filter(Boolean)
}

const results = []
const check = (name, ok, detail) => {
  results.push(!!ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      ${String(JSON.stringify(detail)).slice(0, 700)}`}`)
}

const proxy = (sub) => `${API}/units/${DESK}/proxy${sub}`
const get = (sub, init = '{}') => page(`try { const r = await fetch(${JSON.stringify(proxy(sub))}, ${init}); return { status: r.status, body: await r.text() } } catch (e) { return { threw: e.name + ': ' + e.message } }`)
/** Opens event streams in the page and keeps them in window.__open, each with how it ended. */
const open = (n = 1) => page(`window.__open = window.__open || []; for (let i = 0; i < ${n}; i++) {
  const ac = new AbortController(), s = { ac, text: '', end: null }; __open.push(s)
  const r = await fetch(${JSON.stringify(proxy('/engine/bench/events'))}, { headers: { Accept: 'text/event-stream' }, signal: ac.signal })
  const reader = r.body.getReader(); s.text += new TextDecoder().decode((await reader.read()).value)
  ;(async () => { try { for (;;) { const { done, value } = await reader.read(); if (done) { s.end = 'done'; break } s.text += new TextDecoder().decode(value) } } catch (e) { s.end = e.name } })()
} return __open.map((s) => s.text)`)
const native = (method, options, frame = 'window') => `${frame}.webkit.messageHandlers.bridge.postMessage({ type: 'message', callbackId: 'bench' + Math.random(), pluginId: 'ForsionUnit', methodName: '${method}', options: ${JSON.stringify(options)} })`
const direct = (options) => page(`return await new Promise((done) => { const seen = []; Capacitor.nativeCallback('ForsionUnit', 'request', ${JSON.stringify(options)}, (m) => { seen.push(m.type === 'head' ? 'head ' + m.status : m.code || m.type); if (m.type === 'end' || m.type === 'error') done(seen) }) })`)

async function checks() {
  const self = await page('return { origin: location.origin, self: await window.tangu.unitSelf() }')
  check('the page is capacitor://localhost and the relay is ready, nothing registered yet', self.origin === 'capacitor://localhost' && self.self.relay === 'ready' && !self.self.registered && !identity.length, self)

  const ensured = await page('return await window.tangu.unitEnsureSelf()')
  const row = rows.get(ensured.unitId)
  check('registers as an iOS phone, after asking whether the server knows callers', row?.kind === 'phone' && row.platform === 'ios' && identity[0].p === `/api/units/${PROBE}/caller-token` && !identity[0].headers['x-unit-caller-secret'], { ensured, row })
  const kept = keychainRows()
  check('one keychain entry: this phone only, while unlocked, not synced', kept.length === 1 && kept[0].startsWith('aku|0|'), kept)

  const ok = await get('/engine/bench/one?a=1', '{ method: "POST", headers: { Authorization: "Bearer decoy", "X-Forsion-Caller": "forged", "x-extra": "1", "Content-Type": "application/json" }, body: "{}" }')
  const h = relayed.at(-1).headers
  check('a relayed request carries the ticket and native code\'s own token, nothing else of the page', ok.status === 200 && tickets.has(h['x-forsion-caller']) && h.authorization === `Bearer ${A}` && !h['x-extra'] && !h.cookie && !h.origin, { ok, h })
  await get('/engine/bench/two')
  check('cookies set through the relay do not come back', !relayed.at(-1).headers.cookie, relayed.at(-1).headers)

  const before = relayed.length
  const refused = []
  for (const [unitId, p] of [[DESK, '/unit/mcp'], [DESK, '/engine/../unit/mcp'], [DESK, '/engine/%2e%2e/unit/mcp'], [DESK, '/unit/hostfile?path=/etc/passwd'], [DESK.toUpperCase(), '/engine/x'], [`${DESK}/../x`, '/engine/x'], ['00000000-0000-4000-8000-000000000001', '/engine/x']]) {
    refused.push(await direct({ id: crypto.randomUUID(), unitId, path: p, method: 'GET', headers: {} }))
  }
  check('paths outside the list are refused by native code even when asked directly', refused.every((r) => r.join() === 'bad_path') && relayed.length === before, refused)

  const evil = { id: 'evil', unitId: DESK, path: '/engine/bench/evil', method: 'POST', headers: {}, body: '{}' }
  const frames = await page(`const out = []
    for (const sandbox of ['allow-scripts', null]) {
      const f = document.createElement('iframe'); if (sandbox) f.setAttribute('sandbox', sandbox)
      const said = new Promise((r) => addEventListener('message', (e) => r(e.data), { once: true }))
      f.srcdoc = ${JSON.stringify(`<script>let r; try { ${native('request', evil)}; ${native('forget', { remote: true })}; r = 'sent' } catch (e) { r = String(e) } parent.postMessage(r, '*')</script>`).replace(/<\/script>/g, '<\\/script>')}
      document.body.append(f); out.push(await Promise.race([said, new Promise((r) => setTimeout(() => r('silent'), 3000))])); f.remove()
    } return out`)
  await sleep(1000)
  check('a frame inside the page can reach the message handler but native code ignores it', frames.join() === 'sent,sent' && !relayed.some((r) => r.path.includes('evil')) && rows.has(ensured.unitId), { frames, relayed: relayed.slice(before).map((r) => r.path) })
  await page(native('request', { ...evil, id: 'control', path: '/engine/bench/control' }))
  check('control: the same message from the page itself is carried out', await until(() => relayed.some((r) => r.path.includes('control'))), relayed.slice(before).map((r) => r.path))

  const n = relayed.length
  hub.badTicket = 1
  const again = await get('/engine/bench/again')
  const [first, second] = relayed.slice(n).map((r) => r.headers['x-forsion-caller'])
  check('an expired ticket is replaced and the request sent once more', again.status === 200 && relayed.length === n + 2 && first !== second, { again, first, second })
  const failures = []
  for (const status of [500, 401, 403]) {
    hub.badTicket = 1; hub.mint = null
    await page('return 1')
    hub.mint = status
    const count = relayed.length
    failures.push({ ...(await get('/engine/bench/noticket')), passed: relayed.length - count })
  }
  hub.mint = null; hub.badTicket = 0
  // each time the old ticket is tried once, refused, and nothing follows without a new one
  check('no ticket, no request: 5xx is a network error, 401 is a sign-in problem, 403 is final', /TypeError/.test(failures[0].threw) && failures[1].status === 401 && failures[2].status === 503 && failures[2].body.includes('CALLER_UNAVAILABLE') && failures.every((f) => f.passed <= 1), failures)

  const texts = await open()
  check('an event stream arrives while it is still open', texts[0] === 'data: one\n\n' && streams.size === 1, texts)
  await page('__open[0].ac.abort()')
  check('aborting in the page closes the connection', await until(() => streams.size === 0, 1500), streams.size)

  await open(SLOTS)
  check('all slots taken: the next one is refused', /TypeError/.test((await get('/engine/bench/busy')).threw), streams.size)
  const oldPage = pageId
  await page('setTimeout(() => location.reload(), 50)')
  check('a reload closes what the old page had open', await until(() => streams.size === 0, 5000), streams.size)
  await until(() => pageId !== oldPage, 20000)
  await until(() => page('return !!window.tangu?.unitSelf', 3000).catch(() => false), 20000)
  check('and the new page has all slots again', (await get('/engine/bench/after')).status === 200, null)

  await open()
  const background = Date.now()
  sim('launch', DEVICE, 'com.apple.Preferences')
  await sleep(4000)
  const short = streams.size
  await until(() => streams.size === 0, 40000)
  const closedAfter = Math.round((Date.now() - background) / 1000)
  sim('launch', DEVICE, BUNDLE)
  const ended = await until(() => page('return __open[0].end', 3000).catch(() => null), 10000)
  check('leaving the app briefly keeps the stream; staying away closes it and the page is told', short === 1 && streams.size === 0 && ended === 'TypeError' && (await get('/engine/bench/back')).status === 200, { short, closedAfter, ended })

  await open()
  await page(`await Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: ${JSON.stringify(B)} })`)
  check('another account: what the first one had open is closed', await until(() => streams.size === 0, 3000), streams.size)
  const asB = await get('/engine/bench/asB')
  const lastB = relayed.at(-1)
  check('and it gets its own registration and ticket', asB.status === 200 && rows.size === 2 && tickets.get(lastB.headers['x-forsion-caller'])?.user === 'u_ios_b' && lastB.headers.authorization === `Bearer ${B}`, { asB, rows: rows.size })
  await page('await Capacitor.Plugins.Preferences.remove({ key: "forsion_token" })')
  const count = relayed.length
  const out = await get('/engine/bench/signedout')
  check('signed out: nothing is sent', out.status === 503 && relayed.length === count, out)
  await page(`await Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: ${JSON.stringify(A)} })`)
  const back = await page('return await window.tangu.unitSelf()')
  check('the first account comes back to the same unit', back.unitId === ensured.unitId, back)

  const forgot = await page('return await window.tangu.unitForgetSelf()')
  const registered = identity.filter((r) => r.p.endsWith('/register')).length
  const refusedAfter = await get('/engine/bench/forgotten')
  check('removing this phone deletes its row, and no request registers it again', forgot.ok && !rows.has(ensured.unitId) && refusedAfter.status === 503 && identity.filter((r) => r.p.endsWith('/register')).length === registered && keychainRows().length === 1, { forgot, refusedAfter, keychain: keychainRows() })
  const fresh = await page('return await window.tangu.unitEnsureSelf()')
  check('choosing a computer registers it anew', fresh.ok && fresh.unitId !== ensured.unitId, fresh)

  const data = sim('get_app_container', DEVICE, BUNDLE, 'data').trim()
  const plist = path.join(data, 'Library/Preferences', `${BUNDLE}.plist`)
  await until(() => { try { return fs.readFileSync(plist).toString('latin1').includes(A) } catch { return false } }, 30000) // written out some seconds later
  const files = fs.readdirSync(data, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name))
  const written = files.map((f) => { try { return fs.readFileSync(f).toString('latin1') } catch { return '' } }).join('\n')
  const log = sim('spawn', DEVICE, 'log', 'show', '--last', '4m', '--info', '--debug', '--style', 'compact', '--predicate', 'process == "App"')
  const kept2 = await page('return JSON.stringify({ ...localStorage })')
  const found = [...secrets, ...tickets.keys()].filter((s) => written.includes(s) || log.includes(s) || kept2.includes(s))
  check('no secret or ticket in the app\'s files, its log or the page (the scan does see the token and the relay\'s log)', !found.length && written.includes(A) && log.includes('[relay]') && !log.includes(A) && !log.includes('/engine/bench'), { found: found.length, files: files.length, log: log.length, marker: written.includes(A), relayLog: log.includes('[relay]'), tokenInLog: log.includes(A), pathInLog: log.includes('/engine/bench') })
}

async function main() {
  const server = await startServer()
  try {
    await boot()
    if (process.env.ONLY !== 'ui') await checks()
    if (process.env.SERVE === '1') {
      // code from another shell: curl -d 'return 1' localhost:$PORT+1
      http.createServer(async (req, res) => {
        const chunks = []
        for await (const c of req) chunks.push(c)
        const code = Buffer.concat(chunks).toString()
        if (req.url === '/hub') return res.end(JSON.stringify({ relayed: relayed.slice(-40).map((r) => ({ m: r.m, path: r.path, ticket: tickets.has(r.headers['x-forsion-caller']) })), seen: server.engine.seen.runs.length, aborts: server.engine.seen.aborts, rows: [...rows.values()].map((r) => ({ kind: r.kind, name: r.name })) }))
        if (req.url === '/run') { server.engine.queue.push(JSON.parse(code)); return res.end('queued\n') }
        try { res.end(JSON.stringify(await page(code)) + '\n') } catch (e) { res.end(`ERROR ${e.message}\n`) }
      }).listen(PORT + 100, '127.0.0.1')
      console.log(`serving ${API}; page code: localhost:${PORT + 100}. Ctrl-C to stop.`)
      return
    }
  } catch (e) { check('the bench ran to the end', false, e.message) }
  server.close()
  const bad = results.filter((ok) => !ok).length
  console.log(`${results.length - bad} passed, ${bad} failed`)
  process.exit(bad ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
