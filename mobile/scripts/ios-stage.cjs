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
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1) })
