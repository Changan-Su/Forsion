/** Local stand-in for the account server: one cloud vault with generated files, and a relay that a page can load through.
 * Runs outside the limited container, so its own work never competes with the Unit under test.
 *   node cloud.mjs --port 4000 --unit-id bench [--files 821] [--mb 303] [--rtt 40] [--log <file>]
 * Everything is generated from the file number; no user content is read. */
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { appendFileSync } from 'node:fs'

const args = process.argv.slice(2)
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const port = Number(option('--port', 4000)), count = Number(option('--files', 821)), totalMb = Number(option('--mb', 303))
const rtt = Number(option('--rtt', 40)), logFile = option('--log', '')
const sha = (data) => createHash('sha256').update(data).digest('hex')
const log = (line) => { const text = `${new Date().toISOString()} ${line}\n`; if (logFile) appendFileSync(logFile, text); else process.stdout.write(text) }

// ── generated vault ──
/** Cheap deterministic bytes (xorshift), so a re-run downloads exactly the same vault. */
function bytesOf(seed, size) {
  const out = Buffer.allocUnsafe(size)
  let x = (seed * 2654435761) >>> 0 || 1
  for (let i = 0; i + 4 <= size; i += 4) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; out.writeUInt32LE(x, i) }
  for (let i = size - (size % 4); i < size; i++) out[i] = i & 255
  return out
}
const paragraph = (n) => `第 ${n} 段。这是生成的笔记正文，用来占体积。See [[note-${n % 97}]] and #tag${n % 31}. The quick brown fox jumps over the lazy dog ${n}.\n\n`
const files = new Map() // path → {seq, hash, size, kind, make}
const add = (path, kind, make) => { const body = make(); files.set(path, { seq: files.size + 1, hash: sha(body), size: Buffer.byteLength(body), kind, make, updatedAt: '2026-01-01T00:00:00.000Z' }) }
const binaries = Math.round(count * 0.3), tables = Math.round(count * 0.05), notes = count - binaries - tables
for (let i = 0; i < notes; i++) {
  add(`Folder ${i % 23}/${i % 5 ? '' : 'sub/'}note-${i}.md`, 'page', () => {
    let text = `---\ntitle: Note ${i}\ntags: [t${i % 17}]\n---\n\n# Note ${i}\n\n![[file-${i % binaries}.png]]\n\n`
    for (let n = 0; n < 5 + (i * 7) % 60; n++) text += paragraph(i + n)
    return text
  })
}
for (let i = 0; i < tables; i++) {
  add(`Tables/table-${i}.db`, 'db', () => JSON.stringify({ version: 1, name: `Table ${i}`, columns: [{ id: 'c1', name: 'Name', type: 'text' }, { id: 'c2', name: 'Note', type: 'text' }],
    rows: Array.from({ length: 150 }, (_, n) => ({ id: `r${n}`, cells: { c1: `Row ${n}`, c2: paragraph(n).trim() } })), views: [{ id: 'v1', name: 'All', type: 'table' }] }))
}
{ // a few large files carry most of the volume, as in a real vault
  const target = totalMb * 1e6 - [...files.values()].reduce((n, f) => n + f.size, 0)
  const weights = Array.from({ length: binaries }, (_, i) => (i % 40 === 0 ? 40 : i % 8 === 0 ? 8 : 1)), sum = weights.reduce((a, b) => a + b, 0)
  weights.forEach((w, i) => add(`Attachments/file-${i}.${['png', 'pdf', 'jpg', 'mp4'][i % 4]}`, 'binary', () => bytesOf(i + 1, Math.floor((target * w) / sum))))
}
const vaultSeq = () => Math.max(0, ...[...files.values()].map((f) => f.seq))
log(`vault ready: ${files.size} files, ${Math.round([...files.values()].reduce((n, f) => n + f.size, 0) / 1e6)} MB, largest ${Math.round(Math.max(...[...files.values()].map((f) => f.size)) / 1e6)} MB`)

// ── relay ──
let channel = null, dispatched = 0
const waiting = new Map() // dispatch id → page response
const dropped = new Map()
const GATEWAY_MS = 30_000
function relay(req, res, path) {
  const chunks = []
  req.on('data', (c) => chunks.push(c)).on('end', () => {
    if (!channel) { res.writeHead(503).end('unit offline'); return }
    const id = `d${++dispatched}`
    const timer = setTimeout(() => { waiting.delete(id); dropped.set(id, Date.now()); res.writeHead(504).end('gateway timeout') }, GATEWAY_MS)
    waiting.set(id, { res, timer })
    res.on('close', () => { clearTimeout(timer); waiting.delete(id) })
    channel.write(`event: dispatch\ndata: ${JSON.stringify({ id, method: req.method, path, ct: req.headers['content-type'], accept: req.headers.accept, body: chunks.length ? Buffer.concat(chunks).toString() : null })}\n\n`)
  })
}
const take = (id) => { const w = waiting.get(id); if (w) { clearTimeout(w.timer); waiting.delete(id) } return w?.res ?? null }

const seen = new Map()
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname
  const json = (status, value, delay = rtt) => setTimeout(() => { if (!res.destroyed) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) } }, delay)
  const body = (use) => { const chunks = []; req.on('data', (c) => chunks.push(c)).on('end', () => use(Buffer.concat(chunks))) }
  let m
  if (p.startsWith('/page/')) return relay(req, res, req.url.slice(5))
  if (p === '/bench/requests') return json(200, Object.fromEntries(seen), 0)
  if (p === '/bench/files') return json(200, Object.fromEntries([...files].map(([k, v]) => [k, v.hash])), 0)
  if (p === '/bench/state') return json(200, { online: !!channel, late: dropped.size }, 0)
  const key = `${req.method} ${p.replace(/\/(resp|stream)\/.*/, '/$1/:id')}`
  seen.set(key, (seen.get(key) ?? 0) + 1)

  // relay, unit side
  if (/^\/api\/units\/[^/]+\/channel$/.test(p)) {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(': connected\n\nevent: ready\ndata: {"caps":["stream-sec-headers"]}\n\n')
    channel?.end(); channel = res
    const beat = setInterval(() => res.write(': hb\n\n'), 15_000)
    res.on('close', () => { clearInterval(beat); if (channel === res) channel = null })
    return
  }
  if ((m = p.match(/^\/api\/units\/[^/]+\/resp\/(.+)$/))) return body((b) => {
    const page = take(m[1])
    if (!page) return json(404, { code: 'DISPATCH_GONE' })
    const r = JSON.parse(b)
    page.writeHead(r.status, r.headers); page.end(Buffer.from(r.bodyB64 ?? '', 'base64'))
    json(200, { ok: true })
  })
  if ((m = p.match(/^\/api\/units\/[^/]+\/stream\/(.+)$/))) {
    const page = take(m[1])
    if (!page) { req.resume(); return json(404, { code: 'DISPATCH_GONE' }) }
    page.writeHead(Number(url.searchParams.get('status')) || 200, { 'content-type': url.searchParams.get('ct') || 'application/octet-stream' })
    req.pipe(page)
    page.on('close', () => { if (!res.writableEnded) res.destroy() })
    req.on('end', () => json(200, { ok: true }))
    return
  }
  if (p === '/api/units/register') return json(200, { unitId: 'bench', secret: 'bench' })
  if (/\/caps$/.test(p)) return body(() => json(200, { ok: true }))

  // cloud vault
  if (p === '/api/amadeus/vaults' && req.method === 'GET') return json(200, { vaults: [{ id: 'v1', name: 'My Vault', lastChangeSeq: vaultSeq() }] })
  if (p === '/api/amadeus/vaults/resolve') return body(() => json(200, { vault: { id: 'v1', name: 'My Vault', lastChangeSeq: vaultSeq() } }))
  if (p === '/api/amadeus/vaults/v1/tree') return json(200, { folders: [...new Set([...files.keys()].map((k) => k.slice(0, k.lastIndexOf('/'))))], seq: vaultSeq(), maxFileBytes: 100 * 1024 * 1024,
    entries: [...files].map(([path, f]) => ({ path, kind: f.kind, seq: f.seq, hash: f.hash, size: f.size, updatedAt: f.updatedAt })) })
  if (p === '/api/amadeus/vaults/v1/file' && req.method === 'GET') {
    const f = files.get(url.searchParams.get('path'))
    return f ? json(200, { content: String(f.make()), seq: f.seq, hash: f.hash, updatedAt: f.updatedAt }) : json(404, { detail: 'not found' })
  }
  if (p === '/api/amadeus/vaults/v1/asset') {
    const f = files.get(url.searchParams.get('ref') ?? url.searchParams.get('path'))
    if (!f) return json(404, { detail: 'not found' })
    const bytes = f.make()
    return void setTimeout(() => { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length }); res.end(bytes) }, rtt)
  }
  if (p === '/api/amadeus/vaults/v1/changes') return json(200, { changes: [], seq: vaultSeq() })
  if (p === '/api/amadeus/vaults/v1/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`event: hello\ndata: ${JSON.stringify({ seq: vaultSeq() })}\n\n`)
    const beat = setInterval(() => res.write(': hb\n\n'), 25_000)
    res.on('close', () => clearInterval(beat))
    return
  }
  // Any write means the Unit changed what it was only supposed to mirror; the comparison at the end must show it.
  if (p.startsWith('/api/amadeus/vaults/v1/') && req.method !== 'GET') { log(`WRITE ${req.method} ${p}${url.search}`); return body(() => json(409, { code: 'CONFLICT' })) }
  if (p === '/api/amadeus/shared-with-me') return json(200, { items: [] })

  // account
  if (/^\/api\/(brain\/users\/me|auth\/me)$/.test(p)) return json(200, { id: 'bench', username: 'bench', role: 'user' })
  body(() => json(404, { detail: 'not in this stand-in' }))
})
server.keepAliveTimeout = 60_000
server.listen(port, '0.0.0.0', () => log(`listening on ${port}`))
