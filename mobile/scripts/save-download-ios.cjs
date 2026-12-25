/** Saving a file from the iOS app, judged by what is on the simulator's disk and not by what the page says.
 *
 *   VITE_API_ORIGIN=http://localhost:8811 npm run build && npx cap copy ios, build + install the app, then:
 *   DEVICE=<udid> PORT=8811 npm run sim:savedl     # fixtures + the bench page script, app launched
 *
 * The system sheets have to be tapped (Simulator window, or any tool that can). The rest goes through curl:
 *   curl -d "return await window.tangu.saveDownload('报告 🎉.pdf', 'application/pdf', await bench.file('pdf'))" localhost:8811/bench/eval
 *   curl localhost:8811/bench/check   # files saved with the fixtures' exact bytes; what is left in the app's tmp
 *
 * Files: pdf, png, big (51 MB), cut (the connection drops half way). The first chat (st-1) shows them as attachments, so
 * the page's own download buttons can be tapped too. The cloud drive lists the same files.
 * The plugin store is the real one: open it in the app and install something, or call window.tangu.marketInstall(id).
 * Watch for: Save, Cancel and swiping the sheet away each settle the call; nothing left in tmp after any of them, nor
 * after killing the app between `begin` and `finish`; two saves at once show one sheet after the other.
 */
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const { main, sim, DEVICE, APP } = require('./ios-stage.cjs')

function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2
  const rows = Buffer.alloc(height * (width * 3 + 1))
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([x * 255 / width, y * 255 / height, (x ^ y) & 255], y * (width * 3 + 1) + 1 + x * 3)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
/** One page of text, padded over three chunks by a stream nothing draws. */
function pdf() {
  const text = 'BT /F1 28 Tf 60 700 Td (Forsion save test) Tj ET'
  const pad = Buffer.alloc(3_500_000); for (let i = 0; i < pad.length; i++) pad[i] = (i * 31 + (i >> 8)) & 255
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    Buffer.concat([Buffer.from(`<< /Length ${pad.length} >>\nstream\n`), pad, Buffer.from('\nendstream')]),
  ]
  const parts = [Buffer.from('%PDF-1.4\n')]
  const at = []
  let size = parts[0].length
  objects.forEach((o, i) => { const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(o), Buffer.from('\nendobj\n')]); at.push(size); size += b.length; parts.push(b) })
  parts.push(Buffer.from(`xref\n0 7\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${size}\n%%EOF\n`))
  return Buffer.concat(parts)
}
const FILES = {
  pdf: { name: '报告 🎉.pdf', type: 'application/pdf', data: pdf() },
  png: { name: '图片 👨‍👩‍👧.png', type: 'image/png', data: png(900, 600) },
  big: { name: '太大.zip', type: 'application/zip', data: Buffer.alloc(51 * 1024 * 1024) },
  cut: { name: '断网.pdf', type: 'application/pdf', data: null },
}
const sha = (data) => createHash('sha256').update(data).digest('hex')

function sendFile(key, { end, res }) {
  const file = FILES[key]
  if (!file) return end(404, {}, '{}')
  if (file.data) return end(200, { 'Content-Type': file.type, 'Content-Length': file.data.length }, file.data)
  res.writeHead(200, { 'Content-Type': file.type, 'Content-Length': FILES.pdf.data.length, 'Access-Control-Allow-Origin': '*' })
  res.write(FILES.pdf.data.subarray(0, 1_000_000), () => setTimeout(() => res.destroy(), 300))
}

// ── the page's side: asks for the next piece of code, runs it, posts the answer ──
const PAGE = `(() => { const base = ${JSON.stringify(`http://localhost:${process.env.PORT || 8799}`)}
window.bench = { file: async (k) => (await fetch(base + '/bench/file/' + k)).blob() }
const AsyncFunction = (async () => {}).constructor
;(async () => { for (;;) { try {
  const job = await (await fetch(base + '/bench/next')).json(); if (!job.code) continue
  ;(async () => { let out; try { out = { ok: await new AsyncFunction(job.code)() } } catch (e) { out = { error: String(e && e.message || e), name: e && e.name, code: e && e.code } }
    await fetch(base + '/bench/result/' + job.id, { method: 'POST', body: JSON.stringify(out) }) })()
} catch { await new Promise((r) => setTimeout(r, 500)) } } })() })()`

const jobs = []
const answers = new Map()
let asking = null
let seq = 0
const give = () => { if (asking && jobs.length) { const end = asking; asking = null; end(200, { 'Content-Type': 'application/json' }, JSON.stringify(jobs.shift())) } }

function walk(dir, found = []) {
  let list = []
  try { list = fs.readdirSync(dir, { withFileTypes: true }) } catch { return found }
  for (const e of list) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p, found); else if (e.isFile()) found.push(p) }
  return found
}
function check() {
  const device = path.join(os.homedir(), 'Library/Developer/CoreSimulator/Devices', DEVICE, 'data')
  const known = Object.fromEntries(Object.entries(FILES).filter(([, f]) => f.data).map(([k, f]) => [sha(f.data), k]))
  const roots = ['Containers/Shared/AppGroup', 'Media/DCIM'].map((d) => path.join(device, d))
  const saved = roots.flatMap((r) => walk(r)).filter((p) => /\.(pdf|png)$/i.test(p) && !/\.Trash/.test(p))
    .map((p) => ({ file: path.relative(device, p), same: known[sha(fs.readFileSync(p))] ?? false }))
  const home = sim('get_app_container', DEVICE, APP, 'data').trim()
  return { saved, left: [...walk(path.join(home, 'tmp')), ...walk(path.join(home, 'Library/Caches')).filter((p) => /forsion-market-/.test(p))].map((p) => path.relative(home, p)).filter((p) => !/WebKit/.test(p)) }
}

/** Just enough of the cloud drive for its page to list the files. */
function drive(p, searchParams) {
  const size = (f) => (f.data ?? FILES.pdf.data).length
  const files = Object.entries(FILES)
  const total = files.reduce((n, [, f]) => n + size(f), 0)
  const limit = 1024 ** 3
  const source = { id: 'uploads', status: 'ready', liveBytes: total, trashBytes: 0, historyBytesExcluded: 0, fileCount: files.length }
  return {
    '/storage/quota': { used: total, quota: limit },
    '/storage/files-by-app': { apps: [{ appId: 'penzor', bytes: total, files: files.length, trashBytes: 0, trashFiles: 0 }], largest: [] },
    '/storage/ledger': { schemaVersion: 1, phase: 'notice', enforcement: false, rollout: null, complete: true, asOf: new Date().toISOString(), quota: { limitBytes: limit, origin: 'plan' }, state: 'ok',
      usage: { usedBytes: total, measuredBytes: total, liveBytes: total, trashBytes: 0, historyBytesExcluded: 0 }, sources: [source] },
    '/storage/source-trash/ama': { entries: [] }, '/exports/list': { files: [], total: 0, totalBytes: 0 }, '/trash': [],
    '/amadeus/vaults': { vaults: [] }, '/remotesync/vaults': { vaults: [], usedBytes: 0, diagnosticsBytes: 0, maxBytes: limit, maxFileBytes: limit }, '/remotesync/content/devices': { devices: [] },
    '/files': searchParams.get('parentId') ? [] : files.map(([k, f]) => ({ id: k, name: f.name, fileType: 'file', fileSize: size(f), parentId: 'ROOT', appId: 'penzor', updatedAt: Date.now() })),
  }[p.replace(/^\/api/, '')]
}

async function route(r) {
  const { url, end, body } = r
  const p = url.pathname
  const json = (data) => { end(200, { 'Content-Type': 'application/json' }, JSON.stringify(data, null, 1)); return true }
  if (p === '/bench/next') { asking = end; give(); return true }
  if (p === '/bench/eval') { const id = ++seq; answers.set(id, json); jobs.push({ id, code: body }); give(); return true }
  if (p.startsWith('/bench/result/')) { answers.get(Number(p.split('/').pop()))?.(JSON.parse(body)); return json({}) }
  if (p === '/bench/check') return json(check())
  // Lists and packages come from the real store, so installing goes through real redirects and real hosts
  if (p.includes('/market/')) {
    const from = await fetch(`https://forsion.net${p}${url.search}`)
    end(from.status, { 'Content-Type': 'application/json' }, await from.text())
    return true
  }
  const listed = drive(p, url.searchParams)
  if (listed) return json(listed)
  if (/^\/api\/files\/\w+\/(content|download)$/.test(p)) { sendFile(p.split('/')[3], r); return true }
  if (p.startsWith('/bench/file/')) { sendFile(p.split('/').pop(), r); return true }
  if (p.endsWith('/agent/workspace/download')) { sendFile(Object.keys(FILES).find((k) => `/${FILES[k].name}` === url.searchParams.get('path')), r); return true }
  if (/\/agent\/workspace\/(read|file)$/.test(p)) {
    const f = Object.values(FILES).find((x) => `/${x.name}` === url.searchParams.get('path'))
    return f?.data ? json({ content: f.data.toString('base64'), mimeType: f.type, size: f.data.length }) : (end(404, {}, '{}'), true)
  }
  return false
}
/** st-1 runs in the cloud workspace and its last answer shows the files. */
function change(url, data) {
  if (/\/agent\/sessions(\?|$)/.test(url)) {
    const d = JSON.parse(data)
    for (const s of d.sessions) if (s.id === 'st-1') s.agent_config = { ...s.agent_config, execMode: 'sandbox' }
    return JSON.stringify(d)
  }
  if (!/\/agent\/sessions\/st-1\/messages/.test(url)) return data
  const d = JSON.parse(data)
  d.messages.at(-1).display_files = Object.values(FILES).map((f) => ({ name: f.name, mime: f.type, path: `/${f.name}` }))
  return JSON.stringify(d)
}

const app = sim('get_app_container', DEVICE, APP, 'app').trim()
const index = path.join(app, 'public/index.html')
const html = fs.readFileSync(index, 'utf8')
fs.writeFileSync(path.join(app, 'public/bench.js'), PAGE)
if (!html.includes('bench.js')) fs.writeFileSync(index, html.replace('</body>', '<script src="./bench.js"></script></body>'))
main(route, { change }).catch((e) => { console.error(e); process.exit(1) })
