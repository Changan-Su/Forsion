/**
 * A real HTTP server that answers the phone page's API with a delay, on its own origin: requests, preflights and
 * connection reuse are the browser's own, which `page.route` replaces.
 *
 * `stub` is phone-stage's stubApi: it is given a page whose only method records the handler, and every request here is
 * handed to that handler, so the fixtures stay in one place. `answer(req)` comes first; it returns
 * `{ json, status?, hold? }`, `{ sse }`, or null to leave the request to the fixtures.
 */
const http = require('http')

async function startSlowApi({ rtt, stub, answer }) {
  let fixture = null
  await stub({ route: async (_glob, handler) => { fixture = handler } }, new Set())
  const log = [] // { method, path, at } — `at` is the wall clock when the request reached the server
  const server = http.createServer((req, res) => {
    const chunks = []
    const at = Date.now() + rtt / 2
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      const url = new URL(req.url, `http://${req.headers.host}`)
      log.push({ method: req.method, path: url.pathname, at })
      const send = (status, headers, body, hold = 0) => setTimeout(() => {
        // The headers production answers with: no Access-Control-Max-Age, nothing exposed.
        res.writeHead(status, { 'Access-Control-Allow-Origin': req.headers.origin || '*', 'Access-Control-Allow-Credentials': 'true', Vary: 'Origin', ...headers })
        res.end(body)
      }, rtt + hold)
      if (req.method === 'OPTIONS') {
        return send(204, { 'Access-Control-Allow-Methods': 'GET,HEAD,PUT,PATCH,POST,DELETE', 'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || '' })
      }
      let body = {}
      try { body = JSON.parse(text || '{}') } catch { /* the fixtures judge it */ }
      const own = answer({ method: req.method, path: url.pathname, body })
      if (own?.sse) return send(200, { 'Content-Type': 'text/event-stream' }, `data: ${JSON.stringify(own.sse)}\n\n`)
      if (own) return send(own.status || 200, { 'Content-Type': 'application/json' }, JSON.stringify(own.json), own.hold)
      fixture({
        request: () => ({ url: () => url.href, method: () => req.method, postData: () => text }),
        fulfill: ({ status = 200, contentType = 'application/json', body: out = '' }) => send(status, { 'Content-Type': contentType }, out),
        continue: () => send(404, {}, ''),
        abort: () => send(404, { 'Content-Type': 'application/json' }, '{}'),
      })
    })
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return { origin: `http://127.0.0.1:${server.address().port}`, log, close: () => { server.closeAllConnections?.(); server.close() } }
}
module.exports = { startSlowApi }
