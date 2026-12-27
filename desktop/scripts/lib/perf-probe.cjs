/**
 * 内存 / CPU 探针的共用件(perf-footprint.probe.cjs 用)。
 *  - 直接 spawn 生产构建(out/)的 Electron,不走 Playwright 的 _electron.launch:那条路带 -r loader,且读不出真实的空闲状态。
 *  - 内存一律看 `footprint` 的 phys_footprint;图形内存的明细走 memory-infra 转储(gpuImages),机器忙时 `vmmap` 要几分钟。
 *  - CPU 看 ps 的累计 CPU 时间之差,不看 %cpu 瞬时值(机器负载高时瞬时值不准)。
 * 只启动、停止自己起的进程:每个 pid 都由 spawn 出来的主进程往下查。只在 macOS 上能用(footprint)。
 */
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')

const ROOT = path.resolve(__dirname, '../..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }) } catch (e) { return e.stdout || '' } }
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)) }) })
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (d) => { b += d }); r.on('end', () => { try { res(JSON.parse(b)) } catch (e) { rej(e) } }) }).on('error', rej))

/** 极简 CDP 客户端(浏览器口 / 页面口 / 主进程 --inspect 口通用)。 */
async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws ' + wsUrl)) })
  let id = 0; const wait = new Map(), on = new Map()
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data)
    if (d.id) { const w = wait.get(d.id); wait.delete(d.id); d.error ? w[1](new Error(JSON.stringify(d.error))) : w[0](d.result) } else for (const f of on.get(d.method) || []) f(d.params)
  }
  return {
    send: (method, params = {}) => new Promise((res, rej) => { wait.set(++id, [res, rej]); ws.send(JSON.stringify({ id, method, params })) }),
    on: (ev, f) => { on.set(ev, [...(on.get(ev) || []), f]) },
    close: () => ws.close(),
  }
}

/** opts: { env(对象,或按临时目录算出来的函数), storage: {localStorage 键值}, vault: (dir)=>void, config: {} } */
async function launch(opts = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-perf-'))
  const userData = path.join(tmp, 'userdata'), vault = path.join(tmp, 'ws', 'Amadeus')
  fs.mkdirSync(vault, { recursive: true }); fs.mkdirSync(path.join(tmp, 'tangu'), { recursive: true })
  opts.vault?.(vault)
  for (const dir of [userData, `${userData}-dev`]) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', cloudUrl: 'http://127.0.0.1:9', sandbox: 'none', browserEnabled: false, defaultWorkspaceDir: path.join(tmp, 'ws'), unitHostEnabled: false, ...opts.config }))
  }
  const port = await freePort(), inspect = await freePort()
  const bin = require(path.join(ROOT, 'node_modules/electron'))
  const child = spawn(bin, [`--user-data-dir=${userData}`, `--remote-debugging-port=${port}`, '--remote-allow-origins=*', `--inspect=127.0.0.1:${inspect}`, '--use-mock-keychain', '--lang=zh-CN', ...(opts.args || []), ROOT, '-ApplePersistenceIgnoreState', 'YES'], {
    cwd: ROOT, stdio: ['ignore', fs.openSync(path.join(tmp, 'out.log'), 'w'), fs.openSync(path.join(tmp, 'err.log'), 'w')],
    env: { ...process.env, TANGU_HOME: path.join(tmp, 'tangu'), FORSION_WORKSPACE_DIR: path.join(tmp, 'ws'), FORSION_CLIP_ENTRANCE: '0', TANGU_BROWSER_CDP: 'off', FORSION_TELEMETRY: 'off', TANGU_HARNESS_QUIET: '1', ...(typeof opts.env === 'function' ? opts.env(tmp) : opts.env) },
  })
  const app = { tmp, vault, child, pid: child.pid, port }
  app.stop = async () => {
    try { app.browser?.close() } catch { /* */ }
    child.kill('SIGTERM'); for (let i = 0; i < 40 && child.exitCode === null && child.signalCode === null; i++) await sleep(100)
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    if (!opts.keep) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 })
  }
  try {
    let list
    for (let i = 0; i < 300; i++) { list = await getJson(`http://127.0.0.1:${port}/json`).catch(() => null); if (list?.some((t) => t.type === 'page' && /index\.html/.test(t.url))) break; await sleep(100) }
    app.pages = () => getJson(`http://127.0.0.1:${port}/json`)
    app.main = await cdp((await getJson(`http://127.0.0.1:${inspect}/json`))[0].webSocketDebuggerUrl)
    const t = list.find((x) => x.type === 'page' && /index\.html/.test(x.url))
    app.attach = async () => { app.page = await cdp(t.webSocketDebuggerUrl); return app.page }
    await app.attach()
    app.eval = async (expr) => { const r = await app.page.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value }
    app.mainEval = async (body) => { const r = await app.main.send('Runtime.evaluate', { expression: `(async()=>{const {createRequire}=process.getBuiltinModule('module');const E=createRequire(process.cwd()+'/x.js')('electron');${body}})()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value }
    await opts.early?.(app)
    // 首启引导 + 外观覆盖:写进 localStorage 再重载一次
    for (let i = 0; i < 100 && !(await app.eval(`!!document.querySelector('.shell-host')`)); i++) await sleep(100)
    for (let i = 0; i < 60; i++) {
      if (await app.eval(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>/^(Skip onboarding|跳过引导)$/.test(b.textContent.trim()));if(b)b.click();return !!b})()`)) break
      await sleep(100)
    }
    if (opts.storage) { await app.eval(`Object.entries(${JSON.stringify(opts.storage)}).forEach(([k,v])=>localStorage.setItem(k,v))`); await sleep(opts.settle ?? 500); app.firstSeen = await app.eval('window.__seen').catch(() => null); await app.page.send('Page.reload'); await sleep(1500) }
    for (let i = 0; i < 150 && !(await app.eval(`!!document.querySelector('.shell-host') && !document.querySelector('.ob-shell') && !document.querySelector('#tangu-splash')`)); i++) await sleep(100)
    app.ready = await app.eval(`!!document.querySelector('.shell-host') && !document.querySelector('.ob-shell')`)
    if (!app.ready) throw new Error('主界面没起来,不量')
  } catch (e) { console.error(fs.readFileSync(path.join(tmp, 'err.log'), 'utf8').slice(-2000)); await app.stop(); throw e }
  return app
}

/** 本实例的进程:{ main, gpu, renderer:[], engine, ... }。 */
function procs(app) {
  const rows = sh('ps', ['-axo', 'pid=,ppid=,command=']).split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], cmd: m[3] }))
  const mine = new Set([app.pid]); for (let i = 0; i < 4; i++) for (const r of rows) if (mine.has(r.ppid)) mine.add(r.pid)
  const out = { main: app.pid, renderer: [] }
  for (const r of rows) if (mine.has(r.pid) && r.pid !== app.pid) {
    if (/--type=gpu-process/.test(r.cmd)) out.gpu = r.pid
    else if (/--type=renderer/.test(r.cmd)) out.renderer.push(r.pid)
    else if (/tangu-agent\/dist|standalone/.test(r.cmd)) out.engine ??= r.pid
  }
  return out
}
const UNIT = { B: 1 / 1048576, KB: 1 / 1024, MB: 1, GB: 1024 }
function footprint(pid) {
  const s = sh('footprint', [String(pid)]); const m = /phys_footprint: ([\d.]+) (\w+)/.exec(s)
  const cat = {}; for (const l of s.split('\n')) { const x = /^\s*([\d.]+) (B|KB|MB|GB)\s+[\d.]+ \w+\s+[\d.]+ \w+\s+\d+\s+(.+?)\s*$/.exec(l); if (x) cat[x[3]] = +(+x[1] * UNIT[x[2]]).toFixed(1) }
  return { mb: m ? Math.round(m[1] * UNIT[m[2]]) : null, cat }
}
const cpuTimes = (pids) => Object.fromEntries(sh('ps', ['-o', 'pid=,cputime=', '-p', pids.join(',')]).trim().split('\n').map((l) => l.trim().split(/\s+/)).map(([p, t]) => [p, t.split(':').reduce((s, x) => s * 60 + +x, 0)]))
/** 静默 sec 秒里各进程的平均 CPU(单核百分比)。 */
async function cpu(app, sec) {
  const p = procs(app), names = { [p.main]: 'main', [p.gpu]: 'gpu', ...(p.engine ? { [p.engine]: 'engine' } : {}) }
  p.renderer.forEach((x, i) => { names[x] = 'renderer' + (i || '') })
  const a = cpuTimes(Object.keys(names)), t = Date.now(); await sleep(sec * 1000); const b = cpuTimes(Object.keys(names)), dt = (Date.now() - t) / 1000
  // 量的途中有进程退出或换新 = 这一段不是空闲:标出来作废,别拿残缺的差值当读数
  const out = {}, now = procs(app), gone = Object.keys(names).filter((k) => a[k] === undefined || b[k] === undefined)
  for (const k in names) if (!gone.includes(k)) out[names[k]] = +((b[k] - a[k]) / dt * 100).toFixed(2)
  if (gone.length || now.engine !== p.engine || now.gpu !== p.gpu || String(now.renderer) !== String(p.renderer) || Object.values(out).some((v) => v < 0)) {
    out.invalid = { gone: gone.map((k) => names[k]), engine: [p.engine, now.engine], renderers: [p.renderer.length, now.renderer.length], errTail: fs.readFileSync(path.join(app.tmp, 'err.log'), 'utf8').slice(-600), outTail: fs.readFileSync(path.join(app.tmp, 'out.log'), 'utf8').slice(-900) }
  }
  return out
}
/** 全进程 trace。返回事件数组。 */
async function trace(app, sec, categories) {
  const b = await cdp((await getJson(`http://127.0.0.1:${app.port}/json/version`)).webSocketDebuggerUrl)
  const ev = []; b.on('Tracing.dataCollected', (d) => ev.push(...d.value))
  const done = new Promise((r) => b.on('Tracing.tracingComplete', r))
  await b.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: categories, excludedCategories: ['*'] } })
  await sleep(sec * 1000); await b.send('Tracing.end'); await done; b.close()
  return ev
}
/** GPU 进程里的共享图像(memory-infra 详细转储):{ images: [{ name, label, size, mb }], raw }。
 *  IOSurface 自己不带用途,Chromium 给每张共享图像起了标签(图块 / 画布 / 合成缓冲…),靠它对上号。机器忙时也比 vmmap 快得多。 */
async function gpuImages(app, gpuPid) {
  const b = await cdp((await getJson(`http://127.0.0.1:${app.port}/json/version`)).webSocketDebuggerUrl)
  const ev = []; b.on('Tracing.dataCollected', (d) => ev.push(...d.value))
  const done = new Promise((r) => b.on('Tracing.tracingComplete', r))
  await b.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['disabled-by-default-memory-infra'], excludedCategories: ['*'], memoryDumpConfig: { triggers: [] } } })
  const { success } = await b.send('Tracing.requestMemoryDump', { levelOfDetail: 'detailed' }); await b.send('Tracing.end'); await done; b.close()
  const raw = {}, all = {}
  for (const e of ev) { Object.assign(all, e.args?.dumps?.allocators || {}); if (e.pid === gpuPid) Object.assign(raw, e.args?.dumps?.allocators || {}) }
  if (!success || !Object.keys(raw).length) throw new Error('GPU 内存转储是空的,别当 0 用')
  const val = (d, k) => d.attrs?.[k]?.value
  // usage 决定用途:RasterWrite = 页面图层的图块;DisplayWrite + Scanout = 合成器自己画的整张(窗口缓冲,或带滤镜的图层);无 Scanout = 滤镜的中间结果
  const images = Object.entries(raw).filter(([n, d]) => n.startsWith('gpu/shared_images/') && val(d, 'dimensions')).map(([name, d]) => {
    const u = val(d, 'usage') || '', mb = +(parseInt(val(d, 'size') || '0', 16) / 1048576).toFixed(2)
    const label = /RasterWrite/.test(u) ? '图块' : /DisplayWrite.*Scanout/.test(u) ? (val(d, 'purgeable') === '1' || val(d, 'purgeable') === 1 ? '窗口缓冲' : '滤镜层') : /DisplayWrite/.test(u) ? '滤镜中间图' : /Raster|WebGPU|GLES2|Canvas/i.test(u) ? '画布等' : u || '?'
    return { name, label, size: val(d, 'dimensions'), usage: u, mb }
  })
  return { images, raw, all }
}
/** 主窗里真正要占图块的合成图层:[{ px, mb, reasons, node }],尺寸已是设备像素,mb = 面积 × 4 字节(上限,视口外不一定都栅格化)。 */
async function layers(app) {
  await app.page.send('DOM.enable'); let last = []
  app.page.on('LayerTree.layerTreeDidChange', (e) => { if (e.layers) last = e.layers })
  await app.page.send('LayerTree.enable'); await sleep(1500)
  const out = []
  for (const l of last.filter((x) => x.drawsContent && x.width * x.height > 40000)) {
    const r = await app.page.send('LayerTree.compositingReasons', { layerId: l.layerId }).catch(() => ({}))
    let node = ''; if (l.backendNodeId) { const d = await app.page.send('DOM.describeNode', { backendNodeId: l.backendNodeId }).catch(() => null); if (d) { const a = d.node.attributes || [], k = a.indexOf('class'); node = `${d.node.localName || d.node.nodeName}${d.node.pseudoType ? '::' + d.node.pseudoType : ''}${k >= 0 ? '.' + a[k + 1].split(/\s+/).slice(0, 3).join('.') : ''}` } }
    out.push({ px: `${Math.round(l.width)}x${Math.round(l.height)}`, mb: +(l.width * l.height * 4 / 1048576).toFixed(1), reasons: (r.compositingReasonIds || []).join(','), node })
  }
  await app.page.send('LayerTree.disable'); return out.sort((a, b) => b.mb - a.mb)
}
/** 渲染进程:强制回收后的 JS 堆、节点、监听器、堆外数组。 */
async function heap(app, gc = true) {
  if (gc) { await app.page.send('HeapProfiler.enable'); await app.page.send('HeapProfiler.collectGarbage'); await app.page.send('HeapProfiler.collectGarbage') }
  const h = await app.page.send('Runtime.getHeapUsage'), d = await app.page.send('Memory.getDOMCounters')
  const mb = (x) => +((x || 0) / 1048576).toFixed(1)
  return { jsUsed: mb(h.usedSize), jsTotal: mb(h.totalSize), embedder: mb(h.embedderHeapUsedSize), backing: mb(h.backingStorageSize), nodes: d.nodes, docs: d.documents, listeners: d.jsEventListeners }
}
/** 堆快照按「类型 + 名字」合计:{ 'object Foo': [个数, 字节] };脱离文档的 DOM 名字以 Detached 开头。 */
async function heapSummary(app, keep) {
  let buf = []; app.page.on('HeapProfiler.addHeapSnapshotChunk', (e) => buf?.push(e.chunk))
  await app.page.send('HeapProfiler.enable'); await app.page.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
  const text = buf.join(''); buf = null; if (keep) fs.writeFileSync(keep, text)
  const h = JSON.parse(text)
  const F = h.snapshot.meta.node_fields, T = h.snapshot.meta.node_types[0], n = F.length, iT = F.indexOf('type'), iN = F.indexOf('name'), iS = F.indexOf('self_size'), iD = F.indexOf('detachedness')
  const out = {}
  for (let i = 0; i < h.nodes.length; i += n) {
    const type = T[h.nodes[i + iT]]; let name = type === 'string' || type === 'concatenated string' || type === 'sliced string' || type === 'code' || type === 'number' ? '' : h.strings[h.nodes[i + iN]].slice(0, 80)
    if (iD >= 0 && h.nodes[i + iD] === 2) name = 'Detached ' + name.replace(/^Detached /, '')
    const o = (out[`${type} ${name}`] ??= [0, 0]); o[0]++; o[1] += h.nodes[i + iS]
  }
  return out
}
const heapDiff = (a, b, top = 25) => Object.keys({ ...a, ...b }).map((k) => [k, (b[k]?.[0] || 0) - (a[k]?.[0] || 0), Math.round(((b[k]?.[1] || 0) - (a[k]?.[1] || 0)) / 1024)]).filter((x) => x[1] > 0 || x[2] > 0).sort((x, y) => y[2] - x[2]).slice(0, top).map(([k, n, kb]) => `${k} +${n} 个 +${kb}KB`)
const enterSpace = async (app, id) => {
  await app.eval(`(()=>{let b=document.querySelector('.rb-slot[data-id="space:${id}"] .rb-space')||document.querySelector('[data-space-id="${id}"]');if(b)b.click()})()`)
  for (let i = 0; i < 40; i++) { if (await app.eval(`localStorage.getItem('forsion_tangu_active_space')`) === id) return true; await sleep(100) }
  throw new Error(`没切到 Space ${id}`)
}
const sum = (s) => +s.reduce((a, x) => a + x.mb, 0).toFixed(1)
module.exports = { ROOT, sleep, sh, cdp, launch, procs, footprint, cpu, cpuTimes, trace, gpuImages, layers, heap, heapSummary, heapDiff, enterSpace, sum }
