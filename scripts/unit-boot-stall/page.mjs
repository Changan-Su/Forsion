/** Loads the Unit's page through the relay the way a browser does: index.html, then the module graph wave by wave, then the first vault calls.
 *   node page.mjs --base http://cloud:4000/page --seconds 60
 * Prints one JSON report: status counts and response time percentiles. */
import http from 'node:http'
const args = process.argv.slice(2)
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const base = option('--base', 'http://127.0.0.1:4000/page'), seconds = Number(option('--seconds', 60))
const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity }) // HTTP/1.1 with no connection limit, standing in for a browser's HTTP/2 multiplexing: no per-host queue
const started = Date.now(), rows = []
const get = (path, { method = 'GET', body, kind = 'asset' } = {}) => new Promise((done) => {
  const at = Date.now(), chunks = []
  const end = (status) => { rows.push({ kind, path, at: at - started, ms: Date.now() - at, status }); done({ status, text: Buffer.concat(chunks).toString() }) }
  const req = http.request(`${base}${path}`, { agent, method, headers: body ? { 'content-type': 'application/json' } : {} }, (res) => { res.on('data', (c) => chunks.push(c)).on('end', () => end(res.statusCode)).on('error', () => end(0)) })
  req.on('error', () => end(0))
  req.end(body)
})
const index = await get('/web/')
const wanted = new Set(), load = async (path) => {
  if (wanted.has(path)) return
  wanted.add(path)
  const r = await get(path)
  if (r.status !== 200 || !path.endsWith('.js')) return
  const next = [...r.text.matchAll(/(?:from|import)\s*"\.\/([\w.$-]+\.js)"/g)].map((m) => m[1])
  // the entry's preload table is what the browser fetches at once when the entry imports the app
  const preload = entries.includes(path) ? [...(r.text.match(/__vite__mapDeps=[^\]]*\]/)?.[0] ?? '').matchAll(/"([^"]+\.(?:js|css))"/g)].map((m) => m[1].split('/').pop()) : []
  await Promise.all([...next, ...preload].map((name) => load(`/web/assets/${name}`)))
}
const small = (async () => { // keeps asking for one tiny answer, so a stall shows even after the page has all its files
  while (Date.now() - started < seconds * 1000) { void get('/web/unit/meta', { kind: 'meta' }); await new Promise((r) => setTimeout(r, 500)) }
})()
const entries = [...index.text.matchAll(/<script[^>]*src="[^"]*assets\/([^"]+)"/g)].map((m) => `/web/assets/${m[1]}`)
const linked = [...index.text.matchAll(/(?:src|href)="([^"]*assets\/[^"]+\.(?:js|css))"/g)].map((m) => `/web/assets/${m[1].split('/').pop()}`)
await Promise.all(linked.map(load))
const pageMs = Date.now() - started
await get('/web/vault/rpc', { method: 'POST', body: JSON.stringify({ ch: 'vault:restore', args: [] }), kind: 'rpc' })
await small
await new Promise((r) => { const t = setInterval(() => { if (Date.now() - started > (seconds + 32) * 1000 || !Object.values(agent.sockets).flat().length) { clearInterval(t); r() } }, 200) })
const report = (kind) => {
  const list = rows.filter((r) => r.kind === kind), ms = list.map((r) => r.ms).sort((a, b) => a - b), pick = (q) => ms[Math.min(ms.length - 1, Math.floor(ms.length * q))]
  const status = {}
  for (const r of list) status[r.status] = (status[r.status] ?? 0) + 1
  return { count: list.length, status, p50: pick(0.5), p95: pick(0.95), max: ms.at(-1) }
}
console.log(JSON.stringify({ index: index.status, pageMs, asset: report('asset'), meta: report('meta'), rpc: report('rpc'), slowest: rows.sort((a, b) => b.ms - a.ms).slice(0, 5) }))
process.exit(0)
