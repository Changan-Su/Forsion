/**
 * A made-up video website for benches: https on this machine, a self-made certificate and a self-made clip (needs ffmpeg
 * and openssl). `startVideoSite()` returns `env` for the app (see electron/pluginSites/harness.ts) and `log`, the requests
 * each host received.
 *
 *   shows.sites.test   search page, show pages, play pages (the player's script fetches the address), a search API that
 *                      answers with JSON. api, old and guard.sites.test are the same website under other names; guard
 *                      refuses with 403 until the visitor presses a button, and old always shows a redesigned page
 *   repo.sites.test    whatever JSON a bench puts into `state.files`, by path
 *   cdn.sites.test     clip.mp4 and an HLS playlist. Needs the website as Referer and a signature that expires
 *   seg.sites.test     the HLS segments
 *   moved.sites.test   the page host redirects here; lan.sites.test resolves to a private address
 */
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')

const SUFFIX = '.sites.test'
const at = (name) => `https://${name}${SUFFIX}`

function makeCertificate(dir) {
  const run = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' })
  run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=Bench CA')
  run('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'site.key', '-out', 'site.csr', '-subj', '/CN=sites.test')
  fs.writeFileSync(path.join(dir, 'san.txt'), `subjectAltName=DNS:*${SUFFIX}\nextendedKeyUsage=serverAuth\n`)
  run('x509', '-req', '-in', 'site.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'site.pem', '-days', '2', '-extfile', 'san.txt')
}
/** A clip with a moving picture, a clock and a tone. `seconds` long. */
function makeClip(dir, seconds) {
  const run = (...args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { cwd: dir, stdio: ['ignore', 'inherit', 'inherit'] })
  run('-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=24:duration=${seconds}`, '-f', 'lavfi', '-i', `sine=frequency=330:duration=${seconds}`,
    '-vf', "drawbox=color=black:t=fill:enable='between(t,10,11)'",
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '48', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', 'clip.mp4')
  fs.mkdirSync(path.join(dir, 'hls'), { recursive: true })
  run('-i', 'clip.mp4', '-c', 'copy', '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_filename', 'hls/%03d.ts', 'hls/index.m3u8')
}

const SHOWS = [{ id: 1, name: 'Fog Post Office', cn: '晨雾邮局', episodes: 12 }, { id: 2, name: 'Paper Kite Route', cn: '纸鸢航线', episodes: 3 }]

async function startVideoSite({ seconds = 24, shows = SHOWS } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-video-site-'))
  makeCertificate(dir)
  makeClip(dir, seconds)
  const log = []
  /** Benches flip these while running. */
  const state = { ttlMs: 60_000, down: false, guard: false, files: {} }
  const sign = () => Date.now() + state.ttlMs
  const html = (body, title = 'Bench') => `<!doctype html><meta charset="utf-8"><title>${title}</title>${body}`
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

  function sendFile(req, res, file, type) {
    const { size } = fs.statSync(file), m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '')
    const from = m ? Number(m[1]) : 0, to = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
    if (from >= size) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end() }
    res.writeHead(m ? 206 : 200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(m ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}), 'access-control-allow-origin': '*' })
    if (req.method === 'HEAD') return res.end()
    fs.createReadStream(file, { start: from, end: to }).on('error', () => res.destroy()).pipe(res)
  }
  const video = (host, req, res, url) => {
    if (state.down) return req.socket.destroy()
    if (!/^https:\/\/(shows|api|guard)\.sites\.test(?::8443)?\//.test(req.headers.referer || '')) { res.writeHead(403); return res.end('no referer') }
    if (host === 'cdn' && !(Number(url.searchParams.get('until')) > Date.now())) { res.writeHead(403); return res.end('expired') }
    if (url.pathname === '/clip.mp4') return sendFile(req, res, path.join(dir, 'clip.mp4'), 'video/mp4')
    if (url.pathname === '/hls/index.m3u8') {
      const high = url.port === '8443'
      const text = fs.readFileSync(path.join(dir, 'hls/index.m3u8'), 'utf8').replace(/^(\d+\.ts)$/gm, `${at('seg')}${high ? ':8443' : ''}/hls/$1`)
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' })
      return res.end(text)
    }
    if (url.pathname === '/hls/008.ts' && state.breakSegment) {
      return state.breakSegment.then(() => { res.writeHead(503); res.end() })
    }
    if (/^\/hls\/\d+\.ts$/.test(url.pathname)) return sendFile(req, res, path.join(dir, url.pathname), 'video/mp2t')
    res.writeHead(404); res.end()
  }
  const page = (name, req, res, url) => {
    if (state.down) return req.socket.destroy()
    const send = (status, type, body, more = {}) => { res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, ...more }); res.end(body) }
    const human = /(?:^|; )human=1/.test(req.headers.cookie || '')
    const p = url.pathname
    if (p === '/i-am-human') return send(302, 'text/html', '', { 'set-cookie': 'human=1; Path=/; Secure; HttpOnly', location: url.searchParams.get('to') || '/' })
    if ((state.guard || name === 'guard') && !human) return send(403, 'text/html', html(`<h1>Checking your browser</h1><a id="human" href="/i-am-human?to=${encodeURIComponent(url.pathname + url.search)}">I am human</a>`))
    let m
    if (name === 'old') return send(200, 'text/html', html(`<div class="grid">${shows.map((s) => `<article><a href="/s/${s.id}">${esc(s.cn)}</a></article>`).join('')}</div>`))
    if (p === '/search') {
      const q = (url.searchParams.get('wd') || '').toLowerCase()
      const hits = shows.filter((s) => s.name.toLowerCase().includes(q) || s.cn.includes(q))
      return send(200, 'text/html', html(`<main><ul class="list">${hits.map((s) => `<li><div class="pic"></div><div class="info"><h3><a href="/show/${s.id}">${esc(s.cn)}</a></h3><p>${esc(s.name)}</p></div></li>`).join('')}</ul></main>`, 'Search'))
    }
    if ((m = /^\/show\/(\d+)$/.exec(p))) {
      const s = shows.find((x) => x.id === Number(m[1]))
      if (!s) return send(404, 'text/html', html('gone'))
      const list = (road) => `<div class="road" id="road-${road}"><h4>${road}</h4><ul>${Array.from({ length: s.episodes }, (_, i) => `<li><a href="/play/${s.id}-${road}-${i + 1}">第${String(i + 1).padStart(2, '0')}集</a></li>`).join('')}</ul></div>`
      return send(200, 'text/html', html(`<h1>${esc(s.cn)}</h1>${list('mp4')}${list('hls')}`, s.name))
    }
    // The address is not in the page: its script asks for it, like most video websites do.
    if ((m = /^\/play\/([\w-]+)$/.exec(p))) {
      return send(200, 'text/html', html(`<video id="v" muted></video><script>fetch('/api/address?ep=${m[1]}').then((r) => r.json()).then((a) => { if (a.kind === 'hls') return fetch(a.url); document.getElementById('v').src = a.url })</script>`))
    }
    if (p === '/api/address') {
      const kind = (url.searchParams.get('ep') || '').includes('hls') ? 'hls' : 'mp4'
      return send(200, 'application/json', JSON.stringify({ kind, url: `${at('cdn')}/${kind === 'hls' ? 'hls/index.m3u8' : 'clip.mp4'}?until=${sign()}` }))
    }
    if (p === '/api/search') {
      const q = (url.searchParams.get('q') || '').toLowerCase()
      return send(200, 'application/json', JSON.stringify({ code: 1, list: shows.filter((s) => s.cn.includes(q) || s.name.toLowerCase().includes(q)).map((s) => ({ vod_id: s.id, vod_name: s.cn })) }))
    }
    if ((m = /^\/api\/show\/(\d+)$/.exec(p))) {
      const s = shows.find((x) => x.id === Number(m[1]))
      return send(200, 'application/json', JSON.stringify({ list: [{ vod_play_from: 'mp4$$$hls', vod_play_url: ['mp4', 'hls'].map((road) => Array.from({ length: s?.episodes || 0 }, (_, i) => `第${i + 1}集$${at(name)}/play/${s.id}-${road}-${i + 1}`).join('#')).join('$$$') }] }))
    }
    if (p === '/moved') return send(302, 'text/html', '', { location: `${at('moved')}/play/1-mp4-1` })
    if (p === '/lan') return send(302, 'text/html', '', { location: `${at('lan')}/` })
    if (p === '/framed') return send(200, 'text/html', html(`<iframe src="${at('api')}:8443/player"></iframe>`))
    if (p === '/player' && url.port === '8443') return send(200, 'text/html', html(`<script>fetch('${at('cdn')}:8443/hls/index.m3u8?until=${sign()}')</script>`))
    if (p === '/plain') return send(200, 'text/html', html('<p>No video here</p>'))
    // A page that tries to reach this computer's own network and to leave through pop-ups and downloads.
    if (p === '/nosy') return send(200, 'text/html', html(`<script>window.open('${at('moved')}/popup');fetch('https://127.0.0.1:${server.address().port}/inside',{mode:'no-cors'}).catch(()=>{});fetch('${at('lan')}/inside',{mode:'no-cors'}).catch(()=>{});navigator.geolocation?.getCurrentPosition(()=>{},()=>{})</script>`))
    send(404, 'text/html', html('not found'))
  }
  const server = https.createServer({ key: fs.readFileSync(path.join(dir, 'site.key')), cert: fs.readFileSync(path.join(dir, 'site.pem')) }, (req, res) => {
    const url = new URL(req.url, `https://${req.headers.host || 'x'}`), host = url.hostname
    const name = host.endsWith(SUFFIX) ? host.slice(0, -SUFFIX.length) : host
    log.push({ host: name, port: url.port, path: url.pathname, method: req.method, range: req.headers.range || '', referer: req.headers.referer || '', agent: req.headers['user-agent'] || '', cookie: req.headers.cookie || '' })
    if (name === 'cdn' || name === 'seg') return video(name, req, res, url)
    if (['shows', 'api', 'guard', 'old', 'moved'].includes(name)) return page(name, req, res, url)
    if (name === 'repo' && state.files[url.pathname]) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(state.files[url.pathname])) }
    res.writeHead(404); res.end()
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const config = path.join(dir, 'harness.json')
  fs.writeFileSync(config, JSON.stringify({ suffix: SUFFIX, port: server.address().port, ca: path.join(dir, 'ca.pem'), addresses: { [`lan${SUFFIX}`]: '10.0.0.5' } }))
  return {
    dir, log, state, at, seconds,
    env: { FORSION_SITES_E2E: config },
    /** Requests a host received since `from` (an index into log). */
    hits: (name, from = 0) => log.slice(from).filter((r) => r.host === name),
    async close() { server.closeAllConnections(); await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }) },
  }
}

/** Forsion's own permission window has no scripts, so it is read and pressed through the debugger. null = not open. */
async function siteQuestion(app) {
  return app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().startsWith('data:text/html') && w.isVisible())
    if (!win) return null
    const { debugger: d } = win.webContents
    if (!d.isAttached()) d.attach('1.3')
    const { root } = await d.sendCommand('DOM.getDocument', { depth: -1 })
    const text = (n) => (n.nodeType === 3 ? n.nodeValue : n.nodeName === 'STYLE' ? '' : (n.children || []).map(text).join(' '))
    return { id: win.id, text: text(root).replace(/\s+/g, ' ').trim(), size: win.getContentSize() }
  })
}
/** Presses `selector` in that window with a real mouse event. */
async function pressInQuestion(app, selector) {
  return app.evaluate(async ({ BrowserWindow }, sel) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().startsWith('data:text/html') && w.isVisible())
    if (!win) return false
    const { webContents: wc } = win, d = wc.debugger
    if (!d.isAttached()) d.attach('1.3')
    const { root } = await d.sendCommand('DOM.getDocument', { depth: 0 })
    const { nodeId } = await d.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: sel })
    if (!nodeId) return false
    const { model } = await d.sendCommand('DOM.getBoxModel', { nodeId })
    const q = model.border, x = (q[0] + q[4]) / 2, y = (q[1] + q[5]) / 2
    for (const type of ['mousePressed', 'mouseReleased']) await d.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }).catch(() => {}) // the window closes on release
    return true
  }, selector)
}
async function shootQuestion(app, file) {
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().startsWith('data:text/html') && w.isVisible())
    return win ? (await win.webContents.capturePage()).toPNG().toString('base64') : ''
  })
  if (png) fs.writeFileSync(file, Buffer.from(png, 'base64'))
  return !!png
}

module.exports = { startVideoSite, siteQuestion, pressInQuestion, shootQuestion, SUFFIX }
