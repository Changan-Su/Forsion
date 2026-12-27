/** The iOS app in the simulator, signed in against fixtures — nothing reaches a real account.
 *
 * Answers the API with phone-stage's own fixtures (one set of sample chats, agents and projects for both benches) and
 * seeds a fake token through the app's storage (Capacitor Preferences = UserDefaults `CapacitorStorage.*`).
 *
 *   VITE_API_ORIGIN=http://localhost:8799 npm run build && npx cap copy ios     # a bench build, never ship it
 *   build + install the app from ios/App/App.xcodeproj, then:
 *   node scripts/ios-stage.cjs            # DEVICE=<udid> (default booted)  PORT=8799
 *
 * The page's localStorage cannot be seeded from outside, so the short onboarding is clicked through once per install.
 * A run to watch from outside (Live Activity, notifications): GET /stage/start, /stage/ask, /stage/done, /stage/fail on the
 * same port play it in the first sample chat; answers to its approval are printed. Open the chat after `start`.
 * `SIGNED_OUT=1` removes the token instead (the welcome screen). Requests the fixtures do not know are printed.
 */
const http = require('node:http')
const { execFileSync } = require('node:child_process')
const { stubApi } = require('./phone-stage.cjs')

const PORT = Number(process.env.PORT || 8799)
const DEVICE = process.env.DEVICE || 'booted'
const APP = 'com.forsion.tangu'
const KEY = 'CapacitorStorage.forsion_token'
const sim = (...args) => execFileSync('xcrun', ['simctl', ...args], { stdio: 'pipe' }).toString()

const cors = (req) => ({
  'Access-Control-Allow-Origin': req.headers.origin || '*',
  'Access-Control-Allow-Credentials': 'true',
  'Access-Control-Allow-Methods': 'GET,HEAD,PUT,PATCH,POST,DELETE',
  // WebKit does not let `*` stand for Authorization
  'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || '*',
})

/** One run in chat st-1. The page asks which runs are active when it opens the chat, then follows the event stream. */
const run = { id: 'stage-run', session: 'st-1', on: false, events: [], open: new Set() }
const emit = (type, payload) => {
  run.events.push({ seq: run.events.length + 1, type, payload })
  for (const res of run.open) res.write(`data: ${JSON.stringify(run.events.at(-1))}\n\n`)
}
const PLAY = {
  start() { Object.assign(run, { id: `stage-run-${Date.now()}`, on: true, events: [] }); emit('tool_call', { id: 'c1', name: 'web_search', arguments: '{}' }) },
  ask() { emit('approval_request', { approvalId: `${run.id}-a${run.events.length}`, name: 'run_bash', arguments: JSON.stringify({ command: 'npm test' }), preview: '$ npm test', reason: { kind: 'mode', mode: 'auto-edit' } }) },
  done() { emit('done', { content: 'Done.' }); run.on = false },
  fail() { emit('error', { message: 'Stage failure' }); run.on = false },
}
/** Answers a request that belongs to the run; false = not one of its. */
async function runApi({ url, method, body, res }) {
  const headers = cors(res.req)
  const json = (data) => { res.writeHead(200, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(data)); return true }
  const play = /^\/stage\/(\w+)$/.exec(url.pathname)?.[1]
  if (play) { if (Object.hasOwn(PLAY, play)) PLAY[play](); return json({ on: run.on, events: run.events.length }) }
  if (run.on && url.pathname.endsWith('/agent/runs') && url.searchParams.get('session_id') === run.session) return json({ runs: [{ id: run.id, status: 'running', assistant_message_id: 'stage-run-message' }] })
  if (url.pathname.endsWith(`/agent/runs/${run.id}/events`)) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', ...headers })
    for (const e of run.events) if (e.seq > Number(url.searchParams.get('fromSeq') || 0)) res.write(`data: ${JSON.stringify(e)}\n\n`)
    run.open.add(res)
    res.on('close', () => run.open.delete(res))
    return true
  }
  const approval = /\/agent\/runs\/[^/]+\/approvals\/([^/]+)$/.exec(url.pathname)?.[1]
  if (approval && method === 'POST') {
    const seen = (type) => run.events.some((e) => e.type === type && e.payload.approvalId === approval)
    if (!run.on || !seen('approval_request') || seen('approval_result')) { res.writeHead(410, headers); res.end('{}'); return true }
    const { action } = JSON.parse(body || '{}')
    console.log('answered:', approval, action)
    emit('approval_result', { approvalId: approval, action })
    return json({ ok: true })
  }
  return false
}

/** `route(req, url)` answers a request itself and returns true, or leaves it to the fixtures (save-download-ios.cjs). */
async function main(route = async () => false, api = {}) {
  const unknown = { add: (() => { const seen = new Set(); return (k) => { if (!seen.has(k)) { seen.add(k); console.log('unanswered:', k) } } })() }
  let handler
  await stubApi({ route: async (_pattern, fn) => { handler = fn } }, unknown)
  const change = api.change ?? ((_path, data) => data)
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks).toString()
    const end = (status, headers, data) => { res.writeHead(status, { ...headers, ...cors(req) }); res.end(data) }
    if (req.method === 'OPTIONS') return end(204, {})
    if (await route({ url: new URL(req.url, `http://localhost:${PORT}`), method: req.method, body, end, res })) return
    const request = {
      url: () => `http://localhost:${PORT}${req.url}`, method: () => req.method, headers: () => req.headers,
      postData: () => body || null, postDataJSON: () => (body ? JSON.parse(body) : null), resourceType: () => 'fetch',
    }
    try {
      await handler({
        request: () => request,
        fulfill: ({ status = 200, headers = {}, contentType, body: data = '' }) => end(status, { ...headers, ...(contentType ? { 'Content-Type': contentType } : {}) }, change(req.url, data)),
        continue: () => end(404, {}, '{}'), fallback: () => end(404, {}, '{}'), abort: () => end(502, {}, '{}'),
      })
    } catch (e) { console.error('stub failed', req.method, req.url, e.message); if (!res.headersSent) end(500, {}, '{}') }
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(PORT, '127.0.0.1', resolve) })
  const token = `stage.${Buffer.from(JSON.stringify({ sub: 'stage' })).toString('base64')}.fixture`
  try { sim('terminate', DEVICE, APP) } catch { /* not running */ }
  if (process.env.SIGNED_OUT === '1') { try { sim('spawn', DEVICE, 'defaults', 'delete', APP, KEY) } catch { /* no token */ } }
  else sim('spawn', DEVICE, 'defaults', 'write', APP, KEY, '-string', token)
  sim('launch', DEVICE, APP)
  console.log(`fixtures on http://localhost:${PORT}; app launched. Ctrl-C to stop.`)
}

module.exports = { main, sim, DEVICE, APP, PORT }
if (require.main === module) main(runApi).catch((e) => { console.error(e); process.exit(1) })
