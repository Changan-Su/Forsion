/**
 * 蓬洲云 Space(Forsion Extend 0.10)× 真 Electron × 桩引擎 × 本机假云端:宿主接缝与 Extend 的蓬洲云接在一起能不能用。
 * 假云端只回蓬洲云要的那几条接口(四本账 + 文件表 + 回收站,删除 / 恢复有状态),数字照方案页
 * (docs/ToBeImproved/蓬洲云Space方案_2026-10-18)。服务端自己的逻辑由 server 仓的 PGlite 测试钉,这里不重复。
 *
 * 钉住:
 *  ① Ribbon 上有「蓬洲云」,点开先是概览(总量 / 四张账卡 / 占用最多),右栏收起(closeView collapse 接缝);
 *  ② 左栏位置树点同步库 → 主区文件表 + 右栏详情,同步库只给下载、右栏写明为什么;
 *  ③ 应用文件右键 → 宿主 .ctx-menu「移到回收站」→ 不弹确认、吐司、回收站多一项;回收站里恢复;
 *  ④ 设置 › 同步 › 远程同步:下拉项叫「蓬洲云 Penzor Cloud(推荐)」,「在蓬洲云中查看 WMOSv11」把主窗切过来停在那个库;
 *  ⑤ 云端说 401 → 登录页。
 * 截图在 $SHOTS_DIR(缺省系统临时目录下 forsion-penzor-space-shots/),交付前人眼看一遍。
 *
 * A + T2 fixture (2026-10-21): unified root, eight sources, notice-only quota, stale samples, Agent/profile/plugin browsing and Amadeus trash.
 * PENZOR_FIXTURE_SIGNING=1 creates a disposable signed fixture and compiled shell copy; no real signing key is read.
 * Run under the root .claude/hooks/devlock.cjs; EXTEND_PKG points to a built Extend checkout.
 * 需先 npm run build(读 out/)。用法:EXTEND_PKG=<已 build + sign 的 Forsion-Extend 检出> npm run e2e:penzor
 * 走查用:PENZOR_HOLD=1 摆好(假云端 + 上传限速)就停住、不跑断言,窗口关掉 / 退出才收场;配 STAGE_ELECTRON=<单独一份 Electron.app>/Contents/MacOS/Electron,
 * computer use 按应用认窗口,别和正开着的 dev 混(见 gui-verify §4.2)。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const { createHash } = require('node:crypto')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const startupDiagnostics = require('./lib/packaged-startup-diagnostics.cjs')

const ROOT = path.join(__dirname, '..')
let EXTEND = process.env.EXTEND_PKG
const PACKAGED_EXE = process.env.PENZOR_PACKAGED_EXE
const PREVIOUS_EXTEND = process.env.PENZOR_PREVIOUS_EXTEND
const SHOTS = process.env.SHOTS_DIR || path.join(os.tmpdir(), 'forsion-penzor-space-shots')
const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

function installExtend(home, source = EXTEND) {
  const pkg = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'))
  const dest = path.join(home, 'plugins', 'forsion-extend')
  for (const f of ['package.json', ...pkg.files]) {
    fs.mkdirSync(path.dirname(path.join(dest, f)), { recursive: true })
    fs.copyFileSync(path.join(source, f), path.join(dest, f))
  }
  return pkg.version
}

async function withinDeadline(work, timeout, message) {
  let timer
  try { return await Promise.race([work(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeout) })]) }
  finally { clearTimeout(timer) }
}

function readCloudState(page) {
  return page.evaluate(() => ({
    viewport: { width: innerWidth, height: innerHeight },
    slots: [...document.querySelectorAll('.rb-top .rb-slot')].map(e => ({ id: e.dataset.id, label: e.querySelector('button')?.getAttribute('aria-label') })),
    cells: document.querySelectorAll('.rb-top .rb-cell').length,
    entries: document.querySelector('.rb-top .rb-strip-in')?.children.length,
    more: document.querySelector('.rb-more[data-rb-more="top"]')?.getAttribute('aria-expanded'),
    strip: document.querySelector('.rb-top .rb-strip-in')?.style.transform,
    hiddenSpaces: localStorage.getItem('forsion_plugin_space_health'),
    disabledPlugins: localStorage.getItem('amadeus.plugins.disabled'),
  }))
}

function recordCloudState(stage, state) {
  fs.appendFileSync(path.join(SHOTS, 'cloud-navigation.jsonl'), JSON.stringify({ at: new Date().toISOString(), stage, ...state }) + '\n')
  return state
}

async function cloudSnapshot(page, stage) {
  return withinDeadline(async () => recordCloudState(stage, await readCloudState(page)), 3000, 'Cloud diagnostic exceeded 3s')
}

async function pluginSnapshot(page, stage) {
  try { await withinDeadline(async () => {
    const state = await page.evaluate(async () => {
      const sources = await window.amadeus?.listPlugins?.()
      const spaces = await window.tangu?.spacesList?.()
      return {
        sources: sources?.map(({ id, version, blocked, blockedReason, code }) => ({ id, version, blocked, blockedReason, codeBytes: code?.length })),
        spaces: spaces?.map(({ slug, plugin, json }) => { let id; try { id = JSON.parse(json).id } catch {} return { slug, plugin, id } }),
      }
    })
    fs.appendFileSync(path.join(SHOTS, 'plugin-reload.jsonl'), JSON.stringify({ at: new Date().toISOString(), stage, ...state }) + '\n')
    recordCloudState(stage, await readCloudState(page))
  }, 3000, 'Plugin/DOM diagnostic exceeded 3s') }
  catch (error) { fs.appendFileSync(path.join(SHOTS, 'plugin-reload.jsonl'), JSON.stringify({ at: new Date().toISOString(), stage, diagnosticError: error.message }) + '\n') }
}

async function openCloud(page) {
  // Expanded overflow is still a virtual window on short native desktops; use the real wheel to reveal later slots.
  const cloud = page.locator('.rb-slot[data-id="space:forsion-penzor"] button.rb-btn').first()
  const more = page.locator('.rb-more[data-rb-more="top"]').first()
  const deadline = Date.now() + 20000
  const remaining = () => Math.max(1, deadline - Date.now())
  await cloudSnapshot(page, 'open-cloud')
  if (!(await cloud.isVisible())) {
    await more.waitFor({ state: 'visible', timeout: remaining() })
    if (await more.getAttribute('aria-expanded', { timeout: remaining() }) !== 'true') await more.click({ timeout: remaining() })
  }
  for (let step = 0; !(await cloud.isVisible()) && step < 30 && Date.now() < deadline; step++) {
    const before = await cloudSnapshot(page, `wheel-${step}-before`)
    if (await cloud.isVisible()) break
    const strip = await page.locator('.rb-top .rb-strip').boundingBox()
    if (!strip) throw new Error('Cloud navigation has no visible Ribbon strip')
    await page.mouse.move(strip.x + strip.width / 2, strip.y + strip.height / 2)
    await page.mouse.wheel(0, 120)
    // Accept late registration as well as scroll progress: at the current boundary the wheel can do nothing until a plugin appends its cell.
    await page.waitForFunction(({ ids, entries }) => {
      const target = document.querySelector('.rb-slot[data-id="space:forsion-penzor"] button.rb-btn')
      return !!target?.getClientRects().length && getComputedStyle(target).visibility !== 'hidden'
        || document.querySelector('.rb-top .rb-strip-in')?.children.length !== entries
        || [...document.querySelectorAll('.rb-top .rb-slot')].map(e => e.dataset.id).join('\n') !== ids
    }, { ids: before.slots.map(e => e.id).join('\n'), entries: before.entries }, { timeout: remaining() })
  }
  await cloud.waitFor({ state: 'visible', timeout: remaining() })
  await cloudSnapshot(page, 'cloud-visible')
  const label = await cloud.getAttribute('aria-label', { timeout: remaining() })
  await cloud.click({ timeout: remaining() })
  await page.evaluate(() => document.querySelector('.rb-more[data-rb-more="top"][aria-expanded="true"]')?.click())
  await page.waitForSelector('.pz', { timeout: remaining() })
  await cloudSnapshot(page, 'cloud-opened')
  return label
}

// ── 本机假云端 ────────────────────────────────────────────────────────────────
const MB = 1024 * 1024
const now = Date.now()
const ago = (min) => now - min * 60_000
const day = (d, h = 12) => { const x = new Date(now); x.setDate(x.getDate() - d); x.setHours(h, 0, 0, 0); return x.getTime() }
function startFakeCloud() {
  const st = { rollout: null, noticeRevision: null, unified: 'ok', signedOut: false, hits: [], quota: 10240 * MB, throttle: false, uploads: [], badLength: 0 }
  let seq = 0
  const appFiles = {
    'ai-studio': [
      { id: 'd-poster', name: '海报', fileType: 'directory', fileSize: 0, updatedAt: day(3), parentId: 'ROOT' },
      { id: 'd-char', name: '角色立绘', fileType: 'directory', fileSize: 0, updatedAt: day(5), parentId: 'ROOT' },
      { id: 'd-ref', name: '参考图', fileType: 'directory', fileSize: 0, updatedAt: day(16), parentId: 'ROOT' },
      { id: 'f-v3', name: '海报_v3_4k.png', fileType: 'file', fileSize: 31.2 * MB, updatedAt: day(3), parentId: 'ROOT' },
      { id: 'f-v2', name: '海报_v2.png', fileType: 'file', fileSize: 18.7 * MB, updatedAt: day(6), parentId: 'ROOT' },
      { id: 'f-logo', name: 'logo 草稿.svg', fileType: 'file', fileSize: 86 * 1024, updatedAt: day(9), parentId: 'ROOT' },
      { id: 'f-prompt', name: 'prompt 记录.txt', fileType: 'file', fileSize: 12 * 1024, updatedAt: day(9, 10), parentId: 'ROOT' },
    ],
    penzor: [], // 我的云盘:装好是空的,下面的场景往里传
    connect: [ // 在线网页的文件:server 标 managed,文件夹名是 app id、displayName 才是网页名
      { id: 'd-page', name: '0b9f2c1e-7a44-4a6e-9d0a-2f1c6c0e51aa', displayName: '下午茶接龙', managed: true, fileType: 'directory', fileSize: 0, updatedAt: day(1), parentId: 'ROOT' },
      { id: 'f-page', name: 'index.html', managed: true, fileType: 'file', fileSize: 4096, updatedAt: day(1), parentId: 'd-page' },
      { id: 'f-stray', name: 'stray.bin', fileType: 'file', fileSize: 512, updatedAt: day(4), parentId: 'd-page' },
    ],
  }
  const driveBytes = () => appFiles.penzor.filter((f) => f.fileType === 'file').reduce((n, f) => n + f.fileSize, 0)
  const trash = [
    { id: 't-avatar', appId: 'notebase', parentId: 'ROOT', parentName: null, name: '旧版头像.png', fileType: 'file', fileSize: 2.1 * MB, deletedAt: day(7) },
    { id: 't-sketch', appId: 'photo-studio', parentId: 'ROOT', parentName: null, name: '草图 第一版', fileType: 'directory', fileSize: 0, deletedAt: day(12) },
    { id: 't-sketch1', appId: 'photo-studio', parentId: 't-sketch', parentName: '草图 第一版', name: '1.png', fileType: 'file', fileSize: 64 * MB, deletedAt: day(12) },
    { id: 't-mood', appId: 'ai-studio', parentId: 'd-ref', parentName: '参考图', name: 'moodboard.png', fileType: 'file', fileSize: 9.4 * MB, deletedAt: day(18) },
  ]
  const wmos = [
    ...Array.from({ length: 38 }, (_, i) => ({ path: `论文/p${i}.pdf`, size: 8.2 * MB, mtimeMs: ago(30 + i), device: 'MacBook Pro' })),
    ...Array.from({ length: 24 }, (_, i) => ({ path: `附件/a${i}.png`, size: 21 * MB, mtimeMs: ago(60 + i), device: '公司 iMac' })),
    ...Array.from({ length: 12 }, (_, i) => ({ path: `日记/2026-10-${String(i + 1).padStart(2, '0')}.md`, size: 0.8 * MB, mtimeMs: day(1, 23), device: 'MacBook Pro' })),
    { path: '组会 10-16.pdf', size: 3.1 * MB, mtimeMs: ago(3), device: 'MacBook Pro' },
    { path: 'WMOS 架构图.png', size: 2.4 * MB, mtimeMs: ago(55), device: 'MacBook Pro' },
    { path: 'WMOS 演示录屏.mov', size: 48.6 * MB, mtimeMs: day(1, 21), device: '公司 iMac' },
    { path: 'Penzor 同步协议.md', size: 18 * 1024, mtimeMs: day(2), device: 'MacBook Pro' },
    { path: '读书清单.md', size: 4 * 1024, mtimeMs: day(3), device: '公司 iMac' },
  ].map((f, i) => ({ ...f, hash: `h${i}`, seq: 1 }))
  const exportsList = Array.from({ length: 18 }, (_, i) => ({ fileId: `e${i}`, fileName: i === 0 ? '周会纪要.pdf' : i === 1 ? '对话导出_2026-10.zip' : `导出 ${i}.md`, size: i === 1 ? 12 * MB : i === 0 ? 1.2 * MB : 1.8 * MB, createdAt: new Date(day(i + 1)).toISOString(), appId: 'chat' }))
  const appTotals = () => {
    const live = appFiles['ai-studio'].filter((f) => f.fileType === 'file').reduce((n, f) => n + f.fileSize, 0)
    return [
      { appId: 'ai-studio', canManage: false, bytes: 1160 * MB + live, files: 214, trashBytes: 9.4 * MB, trashFiles: 1 },
      { appId: 'photo-studio', bytes: 642 * MB, files: 88, trashBytes: 64 * MB, trashFiles: 2 },
      { appId: 'notebase', bytes: 34 * MB, files: 41, trashBytes: 2.1 * MB, trashFiles: 1 },
      { appId: 'connect', bytes: 4608, files: 2, trashBytes: 0, trashFiles: 0 },
      { appId: 'penzor', bytes: driveBytes(), files: appFiles.penzor.filter((f) => f.fileType === 'file').length, trashBytes: 0, trashFiles: 0 },
    ]
  }
  // 上传那条要能「慢」下来(看卡片和进度环):throttle 开着时每块读完歇一下,靠 TCP 背压把客户端压慢
  const read = (req) => new Promise((resolve) => {
    const chunks = []
    req.on('data', (d) => { chunks.push(d); if (st.throttle) { req.pause(); setTimeout(() => req.resume(), 150) } })
    req.on('end', () => resolve(Buffer.concat(chunks)))
  })
  const server = http.createServer(async (req, res) => {
    const body = () => read(req)
    const u = new URL(req.url || '/', 'http://x')
    const p = u.pathname
    const src = String(req.headers['x-project-source'] || '')
    st.hits.push(`${req.method} ${p}${u.search}${src ? ` [${src}]` : ''}`)
    const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (st.legacy && /^\/api\/storage\/(ledger|notice|source-)/.test(p)) return json(404, { detail: 'Not found' })
    if (st.signedOut) return json(401, { detail: 'Invalid or expired token' })
    if (p === '/api/brain/users/me') return json(200, { id: 'u1', username: 'demo', nickname: '演示' })
    if (p === '/api/remotesync/vaults') return json(200, {
      vaults: [
        { vault: 'WMOSv11', files: 4812, bytes: 1086 * MB, updatedAt: new Date(ago(3)).toISOString(), device: 'MacBook Pro', devices: ['MacBook Pro', '公司 iMac'] },
        { vault: 'default', files: 1204, bytes: 412 * MB, updatedAt: new Date(day(1)).toISOString(), device: '公司 iMac', devices: ['公司 iMac'] },
        { vault: 'papers', files: 96, bytes: 96 * MB, updatedAt: new Date(day(9)).toISOString(), device: null, devices: [] },
      ],
      usedBytes: 1594 * MB, diagnosticsBytes: 0, maxBytes: 2048 * MB, maxFileBytes: 50 * MB,
    })
    if (p === '/api/remotesync/vaults/WMOSv11/manifest') return json(200, { files: wmos })
    if (/^\/api\/remotesync\/vaults\/[^/]+\/manifest$/.test(p)) return json(200, { files: [] })
    if (p === '/api/amadeus/vaults') return json(200, { vaults: [{ id: 'a1', name: '我的云端笔记', sizeBytes: 718 * MB, role: 'owner' }] })
    if (p === '/api/amadeus/vaults/a1/tree') return json(200, { entries: [
      { path: '课题组/附件/课题组合影.heic', kind: 'binary', size: 22.4 * MB, updatedAt: new Date(day(1, 18)).toISOString() },
      { path: '课题组/10 月组会.md', kind: 'page', size: 12 * 1024, updatedAt: new Date(day(1, 18)).toISOString() },
      { path: '周计划.md', kind: 'page', size: 6 * 1024, updatedAt: new Date(ago(130)).toISOString() },
      { path: '读书笔记 · 原则.md', kind: 'page', size: 22 * 1024, updatedAt: new Date(day(4)).toISOString() },
    ] })
    if (p === '/api/amadeus/attachments') return json(200, { attachments: [{ vaultId: 'a1', vaultName: '我的云端笔记', path: '课题组/附件/课题组合影.heic', size: 22.4 * MB }], totalBytes: 22.4 * MB })
    if (p === '/api/storage/notice/ack' && req.method === 'POST') {
      const b = JSON.parse(String(await body()) || '{}')
      st.noticeRevision = b.revision
      if (b.revision !== 7) return json(409,{detail:'Notice changed'})
      st.rollout = 'grace'
      return json(200,{revision:7})
    }
    if (p === '/api/storage/ledger') {
      if (st.unified === 'unavailable') return json(503, { detail: 'Unavailable' })
      const amounts = [driveBytes(), 718*MB, 1594*MB, 20*MB, MB, 1916*MB, 2*MB, 46*MB]
      const ids = ['uploads','ama','sync','agents','profile','apps','plugins','exports']
      const used = amounts.reduce((a,b)=>a+b,0)
      return json(200, { schemaVersion: 1, phase: st.rollout || 'notice', enforcement: st.rollout === 'enforced', rollout: st.rollout ? { revision:7, acknowledgedAt:st.rollout === 'notice'?null:new Date().toISOString(), graceUntil:new Date(Date.now()+30*86400000).toISOString(), compatibilityUntil:null } : null, complete: true, asOf: new Date().toISOString(), state: st.unified,
        quota: { limitBytes: st.unified === 'over' ? MB : 10240*MB, origin: 'default' }, usage: { usedBytes: used, measuredBytes: used, liveBytes: used, trashBytes: 0, historyBytesExcluded: MB },
        sources: ids.map((id,i)=>({ id, status:'ready', liveBytes:amounts[i], trashBytes:0, historyBytesExcluded:0, fileCount:1 })) })
    }
    if (p === '/api/storage/source-trash/ama') return json(200, { entries: [{id:'trash-1',path:'旧笔记.md',vaultName:'我的云端笔记',size:1024,deletedAt:new Date(day(2)).toISOString(),expiresAt:new Date(now+28*86400000).toISOString()}] })
    if (p === '/api/storage/source-files/agents') return json(200, { entries: [{ path: 'tangu/MEMORY.md', size: 1234, mtime: now, downloadPath: '/storage/source-content/agents?slug=tangu&path=MEMORY.md' }] })
    if (p === '/api/storage/source-files/profile') return json(200, { entries: ['HUMAN.md','AGENT.md','SOUL.md','MEMORY.md','CALENDAR.db'].map(name=>({ path:name,size:1234,mtime:now,downloadPath:`/storage/source-content/profile?slug=__human__&path=${name}` })) })
    if (p === '/api/storage/source-files/plugins') return json(200, { entries: [{ path:'calendar',size:200,mtime:now }] })
    if (p.startsWith('/api/storage/source-content/')) { res.writeHead(200, { 'Content-Type':'application/octet-stream' }); return res.end('fixture memory') }
    if (p === '/api/storage/quota') return json(200, { used: 1916 * MB + driveBytes(), quota: st.quota, percentage: 18.7 })
    if (p === '/api/storage/files-by-app') return json(200, {
      apps: appTotals(),
      largest: [{ id: 'f-v3', appId: 'ai-studio', parentId: 'ROOT', name: '海报_v3_4k.png', size: 31.2 * MB }, { id: 'raw', appId: 'photo-studio', parentId: 'ROOT', name: '外景 RAW.dng', size: 24.8 * MB }].filter((f) => f.id !== 'f-v3' || appFiles['ai-studio'].some((x) => x.id === 'f-v3')),
    })
    if (p === '/api/files' && req.method === 'GET') {
      const pid = u.searchParams.get('parentId') || 'ROOT'
      return json(200, (appFiles[src] || []).filter((f) => f.parentId === pid).map((f) => ({ ...f, appId: src })))
    }
    if (p === '/api/files' && req.method === 'POST') { // 建文件夹:同名 409、不自动改名(同真 server)
      const b = JSON.parse(String(await body()) || '{}')
      const list = (appFiles[src] ||= [])
      const pid = b.parentId || 'ROOT'
      if (list.some((f) => f.parentId === pid && f.name === b.name && f.fileType === 'directory')) return json(409, { detail: 'Directory already exists', code: 'DIRECTORY_EXISTS' })
      const f = { id: `n${++seq}`, name: String(b.name), fileType: 'directory', fileSize: 0, updatedAt: Date.now(), parentId: pid }
      list.push(f)
      if (process.env.PENZOR_HOLD) console.log(`[cloud] mkdir ${src} ${pid}/${f.name} → ${f.id}`)
      return json(201, { id: f.id })
    }
    if (p === '/api/files/upload' && req.method === 'POST') { // multipart:读 filename*(UTF-8)与 parentId;撞名按真 server 的「名 (1).扩展名」
      const raw = await body()
      if (Number(req.headers['content-length']) !== raw.length) st.badLength++
      const bd = String(req.headers['content-type'] || '').match(/boundary=(.+)$/)?.[1]
      const parts = raw.toString('latin1').split(`--${bd}`).slice(1, -1).map((x) => { const i = x.indexOf('\r\n\r\n'); return { h: x.slice(0, i), v: x.slice(i + 4, -2) } })
      const field = (n) => parts.find((x) => x.h.includes(`name="${n}"`) && !x.h.includes('filename'))?.v
      const file = parts.find((x) => /filename/.test(x.h))
      const star = file?.h.match(/filename\*=UTF-8''([^\r\n;]+)/)?.[1]
      let name = star ? decodeURIComponent(star) : 'unnamed'
      const size = file ? Buffer.byteLength(file.v, 'latin1') : 0
      const pid = field('parentId') || 'ROOT'
      if (1916 * MB + driveBytes() + size > st.quota) return json(400, { detail: 'Storage quota exceeded' })
      const list = (appFiles[src] ||= [])
      const taken = (n) => list.some((f) => f.parentId === pid && f.name === n)
      if (taken(name) && field('autoRename') !== 'false') {
        const dot = name.lastIndexOf('.'); const stem = dot > 0 ? name.slice(0, dot) : name; const ext = dot > 0 ? name.slice(dot) : ''
        let i = 1; while (taken(`${stem} (${i})${ext}`)) i++
        name = `${stem} (${i})${ext}`
      }
      const f = { id: `u${++seq}`, name, fileType: 'file', fileSize: size, updatedAt: Date.now(), parentId: pid }
      list.push(f)
      st.uploads.push({ name, size, parentId: pid, src })
      if (process.env.PENZOR_HOLD) console.log(`[cloud] upload ${src} ${pid}/${name} ${size}B`)
      return json(201, { id: f.id, name })
    }
    if (p === '/api/files/batch/delete' && req.method === 'POST') {
      const { ids = [] } = JSON.parse(String(await body()) || '{}')
      const list = appFiles[src] || []
      return json(200, { results: ids.map((id) => {
        const i = list.findIndex((f) => f.id === id)
        if (i < 0) return { id, success: false }
        const [f] = list.splice(i, 1)
        trash.unshift({ id: f.id, appId: src, parentId: f.parentId, parentName: null, name: f.name, fileType: f.fileType, fileSize: f.fileSize, deletedAt: Date.now() })
        return { id, success: true }
      }) })
    }
    const fid = p.match(/^\/api\/files\/([^/]+)$/)
    if (fid && req.method === 'DELETE') {
      const list = appFiles[src] || []
      const i = list.findIndex((f) => f.id === decodeURIComponent(fid[1]))
      if (i < 0) return json(400, { detail: 'not found' })
      const [f] = list.splice(i, 1)
      trash.unshift({ id: f.id, appId: src, parentId: 'ROOT', parentName: null, name: f.name, fileType: f.fileType, fileSize: f.fileSize, deletedAt: Date.now() })
      return json(200, { success: true })
    }
    if (/^\/api\/files\/[^/]+\/versions$/.test(p)) return json(200, [3, 2, 1].map((n) => ({ versionNumber: n, fileSize: 30 * MB, createdAt: day(n * 2) })))
    if (p.startsWith('/api/exports/list')) return json(200, { files: exportsList, total: exportsList.length, totalBytes: 46 * MB, page: 1, pageSize: 500, totalPages: 1 })
    if (p === '/api/trash' && req.method === 'GET') return json(200, trash)
    const rest = p.match(/^\/api\/trash\/([^/]+)\/restore$/)
    if (rest && req.method === 'POST') {
      const i = trash.findIndex((t) => t.id === decodeURIComponent(rest[1]))
      if (i < 0) return json(400, { detail: 'not in trash' })
      const [t] = trash.splice(i, 1)
      if (t.appId === 'ai-studio') appFiles['ai-studio'].push({ id: t.id, name: t.name, fileType: t.fileType, fileSize: t.fileSize, updatedAt: Date.now(), parentId: 'ROOT' })
      return json(200, { id: t.id })
    }
    return json(404, { detail: 'not in fake cloud' })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ st, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })))
}

async function main() {
  if (PACKAGED_EXE && process.env.GITHUB_ACTIONS !== 'true') throw Error('Packaged startup changes OS integrations; run only on a dedicated GitHub Actions runner')
  const group = process.env.PENZOR_ACCEPTANCE_GROUP || 'all'
  if (!['all', 'sources', 'transfers'].includes(group)) throw new Error('Unknown packaged acceptance group: ' + group)
  const browse = group !== 'transfers'
  const transfer = group !== 'sources'
  const expectedVersion = process.env.PENZOR_EXPECT_VERSION
  if (PACKAGED_EXE && !expectedVersion) throw Error('Packaged acceptance requires PENZOR_EXPECT_VERSION')
  let launchRoot = process.env.PENZOR_SOURCE_DESKTOP || ROOT
  if (PACKAGED_EXE && process.env.PENZOR_FIXTURE_SIGNING === '1') throw Error('Packaged acceptance must retain the production trust key')
  if (process.env.PENZOR_FIXTURE_SIGNING === '1') {
    const fixture = await require('./lib/penzor-fixture.cjs').preparePenzorFixture(ROOT, EXTEND)
    launchRoot = fixture.app; EXTEND = fixture.extend
    console.log('Isolated test-key build:', fixture.root)
  }
  if (!EXTEND || !fs.existsSync(path.join(EXTEND, 'spaces/penzor/space.json')) || !fs.existsSync(path.join(EXTEND, 'SIGNATURE'))) {
    console.error('EXTEND_PKG 要指向一份 build + sign 过的 Forsion-Extend 检出(带 spaces/penzor/space.json 和 SIGNATURE)')
    process.exit(2)
  }
  fs.mkdirSync(SHOTS, { recursive: true })
  const cloud = await startFakeCloud()
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-penzor-e2e-'))
  const vault = path.join(home, 'Vault')
  fs.mkdirSync(vault, { recursive: true })
  fs.writeFileSync(path.join(vault, '欢迎.md'), '# 欢迎\n')
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ cloudUrl: cloud.url, token: 'fake-token' }))
  const userData = path.join(home, 'userdata')
  installExtend(home, PREVIOUS_EXTEND || EXTEND)
  const sentinel = Buffer.from('existing local note before upgrade\n')
  const sentinelPath = path.join(vault, 'Keep after upgrade.md')
  fs.writeFileSync(sentinelPath, sentinel)
  const stub = await startStubEngine({ models: [{ id: 'gpt-6-luna', name: 'GPT-6 Luna', provider: 'stub', source: 'forsion' }] })
  for (const d of [userData, `${userData}-dev`]) {
    fs.mkdirSync(d, { recursive: true })
    for (const f of ['amadeus-config.json', 'amadeus-config.dev.json']) fs.writeFileSync(path.join(d, f), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
    for (const f of ['remotesync.json', 'remotesync.dev.json']) fs.writeFileSync(path.join(d, f), JSON.stringify({ backend: 'penzor', penzor: { vault: 'WMOSv11' } }, null, 2))
    fs.writeFileSync(path.join(d, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'mock', cloudUrl: cloud.url }))
  }
  // Exercise the signed upgrade from the installer. Otherwise first-boot prefetch can
  // install a newer npm release before seeding, making the byte check depend on the live registry.
  if (PACKAGED_EXE) fs.writeFileSync(path.join(userData, 'core-prefetch-version'), expectedVersion)
  const isolatedEnv = PACKAGED_EXE ? { HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  // Windows resolves app.getPath('appData') before ready; a redirected shell folder must already exist.
  for (const dir of Object.values(isolatedEnv)) fs.mkdirSync(dir, { recursive: true })
  const nativeStartupDiagnostics = PACKAGED_EXE && ['darwin', 'win32'].includes(process.platform)
  const stopStartupDiagnostics = nativeStartupDiagnostics ? startupDiagnostics.watch(SHOTS, 'app-startup', PACKAGED_EXE) : () => {}
  let app
  try {
    app = await electron.launch({
      // executablePath skips Playwright's Electron loader, including its mock-keychain switches.
      args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ...(PACKAGED_EXE && process.platform === 'darwin' ? ['--use-mock-keychain', '--password-store=basic'] : []), ...(PACKAGED_EXE ? [] : [launchRoot])], cwd: launchRoot,
      ...(PACKAGED_EXE || process.env.STAGE_ELECTRON ? { executablePath: PACKAGED_EXE || process.env.STAGE_ELECTRON } : {}),
      env: { ...process.env, ...isolatedEnv, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, TANGU_HARNESS_QUIET: '1', PI_CU_SOCKET_PATH: path.join(home, 'bridge.sock') },
      timeout: 90_000,
    })
  } catch (error) {
    if (nativeStartupDiagnostics) startupDiagnostics.capture(SHOTS, 'app-launch-failure', PACKAGED_EXE)
    throw error
  } finally { stopStartupDiagnostics() }
  const errors = []
  try {
    const runtime = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, version: app.getVersion(), resources: process.resourcesPath, userData: app.getPath('userData') }))
    check('运行的是指定的真实安装包或源码构建', runtime.packaged === !!PACKAGED_EXE, JSON.stringify(runtime))
    if (expectedVersion) check('桌面版本与候选版本一致', runtime.version === expectedVersion)
    fs.writeFileSync(path.join(SHOTS, 'runtime.json'), JSON.stringify(runtime, null, 2))
    const win = await app.firstWindow({ timeout: 120_000 })
    win.setDefaultTimeout(10_000)
    const trace = (type, text) => fs.appendFileSync(path.join(SHOTS, 'renderer-console.jsonl'), JSON.stringify({ at: new Date().toISOString(), type, text }) + '\n')
    win.on('console', (m) => { trace(m.type(), m.text()); if (m.type() === 'error' && /penzor|pz-/i.test(m.text())) errors.push(m.text()) })
    win.on('pageerror', (e) => { trace('pageerror', String(e)); errors.push(String(e)) })
    for (const channel of ['stdout', 'stderr']) app.process()[channel]?.on('data', bytes => fs.appendFileSync(path.join(SHOTS, `electron-${channel}.log`), bytes))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1512, 950) })
    await win.waitForSelector('#root', { timeout: 30_000 })
    // 宿主落位时间线(lcl dockTrace:closeView 判定 / 关视图 / 开合 / 补占位 / 右栏标签变化),从开窗就记,① 之后停;① 红时落进 overview-right.json
    await win.evaluate(() => { globalThis.__forsionDockTrace = [] }).catch(() => {})
    if (PACKAGED_EXE) await win.waitForFunction(() => typeof window.tangu?.cloudFetch === 'function')
    if (PACKAGED_EXE) {
      const installed = path.join(home, 'plugins', 'forsion-extend')
      const signature = JSON.parse(fs.readFileSync(path.join(EXTEND, 'SIGNATURE'), 'utf8'))
      const sameFiles = ['SIGNATURE', ...Object.keys(signature.files)].every(file => fs.existsSync(path.join(installed, file)) && createHash('sha256').update(fs.readFileSync(path.join(installed, file))).digest('hex') === createHash('sha256').update(fs.readFileSync(path.join(EXTEND, file))).digest('hex'))
      fs.writeFileSync(path.join(SHOTS, 'extend-signature.json'), JSON.stringify({ installedVersion: JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).version,
        bundledSignatureSha256: createHash('sha256').update(fs.readFileSync(path.join(EXTEND, 'SIGNATURE'))).digest('hex'),
        installedSignatureSha256: createHash('sha256').update(fs.readFileSync(path.join(installed, 'SIGNATURE'))).digest('hex'), sameFiles }, null, 2))
      check('旧 Extend 已被随包签名版本完整升级，所有发行文件字节一致', sameFiles)
      check('升级保留已有笔记内容', fs.readFileSync(sentinelPath).equals(sentinel))
    }
    const skipped = await skipOnboarding(win)
    if (!skipped) await win.getByRole('button', { name: /^(Skip onboarding|跳过引导)$/ }).first().click({ timeout: 5000 })
    check('首启引导点掉', skipped || await skipOnboarding(win, 1000))
    if (process.env.PENZOR_HOLD) {
      cloud.st.throttle = true
      // 「踢一下」:往 <home>/kick 写几行本机路径 = 在「上传」里选了它们(computer use 在后台点不动系统的选文件框)
      const kick = path.join(home, 'kick')
      const timer = setInterval(() => {
        if (!fs.existsSync(kick)) return
        const files = fs.readFileSync(kick, 'utf8').split('\n').filter(Boolean)
        fs.rmSync(kick)
        win.locator('.pz input[type=file][multiple]:not(.pz-root-upload)').setInputFiles(files).catch((e) => console.log('kick failed', e.message))
      }, 1000)
      console.log(`HOLD ready · kick=${kick} · 窗口关掉或退出就收场`)
      await new Promise((r) => { app.once('close', r); app.process().once('exit', r); setTimeout(r, 40 * 60_000) }) // 从菜单退出时子进程的 exit 不一定到,认 Playwright 的 close
      clearInterval(timer)
      console.log('HOLD end') // 收不了场时看这行在不在:不在 = 退出没被认到,在 = 卡在下面的收尾
      return
    }
    const shot = async (name, page = win) => { await page.mouse.move(1000, 5).catch(() => {}); await page.waitForTimeout(500); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); console.log('shot', name) }
    const setMode = (mode, skin) => win.evaluate(([m, s]) => { const r = document.documentElement; r.dataset.mode = m; r.classList.toggle('dark', m === 'dark'); if (s) r.dataset.skin = s; else delete r.dataset.skin }, [mode, skin || null])
    // 子项可能是一行,也可能本身是一个分组(按应用看 → 应用文件,行尾还带用量):两种都算看得见,免得把已展开的上层又点收起
    const treeShows = async (title) => { for (const l of [win.locator('.t2s-srow-title', { hasText: new RegExp(`^${title}$`) }), win.locator('.t2s-folder-row', { hasText: new RegExp(`^${title}`) })]) if (await l.first().isVisible().catch(() => false)) return true; return false }
    const sideWidth = () => win.evaluate(() => { const e = document.querySelector('.pz-side'); return e ? Math.round(e.getBoundingClientRect().width) : 0 })

    await win.waitForTimeout(3000)
    const later = win.getByRole('button', { name: '稍后', exact: true })
    if (await later.count()) await later.first().click()
    // ① Ribbon → 概览,右栏收起
    const tOpen = await win.evaluate(() => Math.round(performance.now()))
    check('① Ribbon 上有「蓬洲云」', await openCloud(win) === '蓬洲云')
    const tOverviewClick = await win.evaluate(() => Math.round(performance.now()))
    await win.locator('.t2s-srow-title', { hasText: /^概览$/ }).first().click()
    await win.waitForSelector('.pz-total', { timeout: 20_000 })
    const total = await win.locator('.pz-total b').textContent().catch(() => '')
    check('① 统一根展示八个来源和总量', await win.locator('.pz-rows .row').count() === 8 && total === '4.2 GB', total)
    check('① T2 提醒且历史不计', /只是提醒/.test(await win.locator('.pz-unified-quota').textContent()) && /历史版本不算/.test(await win.locator('.pz-unified-quota').textContent()))
    await win.waitForTimeout(900)
    {
      // 这一条红时要能从产物里看出右栏里是什么(2.13.8-beta.4 mac / Windows 打包验收红过,本机源码跑复现不出)
      const right = await win.evaluate(() => ({
        viewTypes: [...document.querySelectorAll('[data-view-type]')].map((e) => e.getAttribute('data-view-type')),
        sidebarEmpty: document.querySelectorAll('[data-view-type="sidebar-empty"]').length,
        now: Math.round(performance.now()),
        trace: globalThis.__forsionDockTrace || null,
        pzSide: !!document.querySelector('.pz-side'),
        groups: [...document.querySelectorAll('.dv-groupview')].map((g) => ({ w: Math.round(g.getBoundingClientRect().width), x: Math.round(g.getBoundingClientRect().left), empty: !!g.querySelector('.sidebar-empty') })),
      }))
      fs.writeFileSync(path.join(SHOTS, 'overview-right.json'), JSON.stringify({ tOpen, tOverviewClick, ...right }, null, 2))
      await win.evaluate(() => { globalThis.__forsionDockTrace = undefined }).catch(() => {})
      check('① 概览时右栏收起(不是空占位)', (await sideWidth()) < 40 && !right.sidebarEmpty, `side=${await sideWidth()} empty=${right.sidebarEmpty}`)
    }
    if (browse) {
      await setMode('light'); await shot('overview')
      await setMode('dark'); await shot('overview-dark'); await setMode('light')

      const refreshRollout = async () => {
        await win.getByRole('button', {name:'刷新',exact:true}).click()
        await win.waitForTimeout(600)
      }
      cloud.st.rollout = 'notice'; await refreshRollout()
      await win.getByRole('button',{name:'已阅读容量与历史保留通知',exact:true}).waitFor()
      await shot('rollout-notice')
      await win.getByRole('button',{name:'已阅读容量与历史保留通知',exact:true}).click()
      await win.waitForFunction(()=>/通知宽限期/.test(document.querySelector('.pz-unified-quota')?.textContent||''))
      check('T2 实际确认当前版本后进入至少 30 天过渡期', cloud.st.noticeRevision === 7 && !(await win.getByRole('button',{name:'已阅读容量与历史保留通知',exact:true}).count()))
      await shot('rollout-grace')
      cloud.st.rollout='enforced'; cloud.st.unified='over'; await refreshRollout()
      check('T2 启用后的额度文案不再声称只提醒', /暂停新增内容/.test(await win.locator('.pz-unified-quota').textContent()) && !/仅提醒/.test(await win.locator('.pz-unified-quota').textContent()))
      await shot('rollout-enforced')
      cloud.st.rollout=null; cloud.st.unified='ok'; await refreshRollout()
    }

    if (!process.env.PENZOR_VISUAL_ONLY) {
    // Native root folder contains every source.
    const rootFolder = win.locator('.t2s-folder-row', { hasText: '我的云盘' }).first()
    if (!(await win.locator('.t2s-srow-title', { hasText: /^我的文件$/ }).first().isVisible().catch(()=>false))) await rootFolder.click()
    // ② 同步库:展开组头 → 点 WMOSv11
    // Extend 0.9.4 起应用文件、Amadeus Cloud 收在「按应用看」下面一层(左栏 A)
    // Extend 0.10.15 起宿主有新的「设置 › 同步」时是完整模式:旧的远程同步库收进最下面只读的「旧版备份」,「智库」列新同步的云端库
    const legacyFolder = (await treeShows('旧版备份')) ? '旧版备份' : '智库同步'
    const refresh = async () => {
      await win.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /^刷新$/.test(x.getAttribute('aria-label') || x.title || x.textContent || '')); b?.click() })
      await win.waitForTimeout(600)
    }
    if (browse) {
      for (const [folder, child] of [[legacyFolder, 'WMOSv11'], ['按应用看', '应用文件'], ['应用文件', 'AI Studio'], ['Amadeus Cloud', '我的云端笔记']]) {
        const vis = await treeShows(child)
        if (!vis) await win.locator('.t2s-folder-row', { hasText: folder }).first().click().catch(() => {})
        await win.waitForTimeout(300)
      }
      await win.locator('.t2s-srow-title', { hasText: /^WMOSv11$/ }).first().click()
      await win.waitForSelector('.pz-table tbody tr', { timeout: 10_000 }).catch(() => {})
      const names = await win.locator('.pz-table td.n b').allTextContents()
      check('② 同步库文件表:文件夹在前(论文 / 附件 / 日记)', names[0] && ['论文', '附件', '日记'].includes(names[0]) && names.includes('组会 10-16.pdf'), names.slice(0, 5).join(' | '))
      await win.waitForTimeout(900)
      check('② 进位置右栏展开出详情', (await sideWidth()) > 150, `side=${await sideWidth()}`)
      const sideActs = await win.locator('.pz-side .pz-acts button').allTextContents()
      check('② 同步库只给下载,右栏写明为什么', sideActs.join('|') === '下载' && /每台同步 WMOSv11 的设备/.test(await win.locator('.pz-side .pz-tip').textContent().catch(() => '')), sideActs.join('|'))
      await shot('sync')
      await setMode('light', 'teal'); await shot('sync-teal'); await setMode('light')

      // Other applications are read-only, including the native context menu.
      await win.locator('.t2s-srow-title', { hasText: /^AI Studio$/ }).first().click()
      const row = win.locator('.pz-table tbody tr', { hasText: '海报_v3_4k.png' }).first()
      await row.click({ button: 'right' })
      await win.waitForSelector('.ctx-menu.pz-menu')
      check('③ 应用文件仅下载', (await win.locator('.ctx-menu.pz-menu button').allTextContents()).join('|') === '下载')
      await win.keyboard.press('Escape')
      await shot('app-readonly')

      // 在线网页的文件夹显示网页名、只读;没人引用的孤儿照常能管
      // Extend 0.9.6 起才有(#34);钉更早版本的打包验收显式跳过这一段
      const extendVersion = JSON.parse(fs.readFileSync(path.join(EXTEND, 'package.json'), 'utf8')).version
      if (extendVersion.localeCompare('0.9.6', undefined, { numeric: true }) >= 0) {
        await win.locator('.t2s-srow-title', { hasText: /^Forsion Connect$/ }).first().click()
        const pageRow = win.locator('.pz-table tbody tr', { hasText: '下午茶接龙' }).first()
        await pageRow.waitFor()
        check('③ 网页文件夹显示网页名,不露 app id', !(await win.locator('.pz-table').textContent()).includes('0b9f2c1e'))
        check('③ 有去「我的网页」的入口', await win.locator('.pz-chip', { hasText: '管理我的网页' }).count() === 1)
        await pageRow.click({ button: 'right' })
        await win.waitForTimeout(300)
        check('③ 网页文件夹没有改名 / 移动 / 删除', await win.locator('.ctx-menu.pz-menu').count() === 0)
        await win.keyboard.press('Escape')
        await pageRow.dblclick()
        const pageFile = win.locator('.pz-table tbody tr', { hasText: 'index.html' }).first()
        await pageFile.waitFor()
        await pageFile.click({ button: 'right' })
        await win.waitForSelector('.ctx-menu.pz-menu')
        check('③ 网页文件只能下载', (await win.locator('.ctx-menu.pz-menu button').allTextContents()).join('|') === '下载')
        await win.keyboard.press('Escape')
        await pageFile.click()
        check('③ 右栏写明去哪管', /已发布网页/.test(await win.locator('.pz-side .pz-tip').textContent().catch(() => '')))
        await shot('hosted-page-file')
        await win.locator('.pz-table tbody tr', { hasText: 'stray.bin' }).first().click({ button: 'right' })
        await win.waitForSelector('.ctx-menu.pz-menu')
        check('③ 没人引用的孤儿能删', (await win.locator('.ctx-menu.pz-menu button').allTextContents()).includes('移到回收站'))
        await win.keyboard.press('Escape')
        await win.locator('.pz-top .pz-ibtn').first().click()
        await pageRow.waitFor()
        await pageRow.click()
        await shot('hosted-page-list')
      } else console.log(`SKIP ③ 在线网页文件夹:Extend ${extendVersion} 还没有这项`)

      // New sources use real views and native selection, not injected DOM.
      for (const [label, file] of [['Agents','tangu'], ['我的资料','HUMAN.md'], ['插件数据','calendar']]) {
        await win.locator('.t2s-srow-title', { hasText: new RegExp(`^${label}$`) }).first().click()
        await win.waitForFunction(f => document.querySelector('.pz-table')?.textContent?.includes(f), file)
        if (label === 'Agents') {
          await win.locator('.pz-table tbody tr', { hasText: 'tangu' }).dblclick()
          await win.waitForFunction(()=>document.querySelector('.pz-table')?.textContent?.includes('MEMORY.md'))
        }
        check(`③ ${label} 不显示写操作`, !(await win.locator('.pz-side button', {hasText:/重命名|移到回收站/}).count()))
        if (label === '插件数据') check('③ 插件无下载按钮', !(await win.locator('.pz-side button', {hasText:'下载'}).count()))
        await shot(label === 'Agents' ? 'agents' : label === '我的资料' ? 'profile' : 'plugins')
      }
      await win.locator('.t2s-srow-title', { hasText: /^概览$/ }).first().click()
      cloud.st.unified = 'over'; await refresh()
      check('③ 超额只提醒', /已超过统一额度/.test(await win.locator('.pz-unified-quota').textContent()))
      await shot('quota-over')
      cloud.st.unified = 'unavailable'; await refresh()
      check('③ 失败保留上次统计并明确当前未知', /保留上次统计/.test(await win.locator('.pz-unified-quota').textContent()) && await win.locator('.pz-total b').textContent() === '4.2 GB')
      await shot('quota-unavailable')
    }

    cloud.st.unified = 'over'; await refresh() // following real upload must still succeed

    // Cold renderer reload against the pre-unified backend must keep legacy file operations usable.
    cloud.st.legacy = true
    await pluginSnapshot(win, 'before-legacy-reload')
    await win.reload(); await win.waitForSelector('#root')
    await pluginSnapshot(win, 'after-legacy-reload')
    await openCloud(win)
    await win.locator('.t2s-srow-title', { hasText: /^概览$/ }).first().click()
    await win.waitForSelector('.pz-unified-quota')
    check('旧服务端 404 不伪造统一统计或清除登录态', await win.locator('.pz-total b').textContent() === '—' && !(await win.getByText('登录后查看你的蓬洲云').count()))
    await shot('legacy-backend')
    // Re-open the folder tree after reload; old APIs still supply its known vaults.
    // 完整模式没有「按应用看 › Amadeus Cloud」:云端笔记库列在「智库」里(库清单取不到时那一格只有一行状态)
    const fullTree = legacyFolder === '旧版备份'
    for (const [folder, child] of fullTree ? [['我的云盘', '我的文件'], ['智库', '我的云端笔记']] : [['我的云盘', '我的文件'], ['按应用看', 'Amadeus Cloud'], ['Amadeus Cloud', '我的云端笔记']]) {
      if (!(await treeShows(child))) await win.locator('.t2s-folder-row', { hasText: folder }).first().click().catch((e) => { if (!fullTree) throw e })
    }

    // Amadeus Cloud:只看和下载
    if (!fullTree || await treeShows('我的云端笔记')) {
      await win.locator('.t2s-srow-title', { hasText: /^我的云端笔记$/ }).first().click()
      await win.waitForSelector('.pz-table tbody tr', { timeout: 10_000 }).catch(() => {})
      await shot('ama')
    } else console.log('SKIP  完整模式下「智库」没列出我的云端笔记(假云端没有 /amadeus/libraries),跳过云端笔记截图')

    if (transfer) {
      // ⑥ 我的云盘(方案 D):新建文件夹 → 上传(中文名 / 并发 3 / 超 50 MB 不发请求)→ 撞名 (1) → 文件夹上传 → 配额预检 → 多选批量删
      const upDir = path.join(home, 'up')
      fs.mkdirSync(path.join(upDir, '课题资料', '子目录'), { recursive: true })
      const mk = (rel, size) => { const f = path.join(upDir, rel); fs.writeFileSync(f, ''); fs.truncateSync(f, size); return f }
      // 顺序有讲究:前三个大的占满三条道,小的排在第四个(截图时还在排队),超 50 MB 的入队就失败
      const batch1 = [mk('WMOS 演示录屏.mov', 24 * MB), mk('封面.png', 6 * MB), mk('数据.csv', 3 * MB), mk('组会纪要.md', 40 * 1024), mk('超大.zip', 51 * MB)]
      mk('课题资料/提纲.md', 8 * 1024); mk('课题资料/子目录/附录.md', 4 * 1024); mk('课题资料/.DS_Store', 1024)
      const uploadsHit = () => cloud.st.hits.filter((h) => h.startsWith('POST /api/files/upload')).length
      const cardTitle = () => win.locator('.pz-txcard .pz-txhead b').textContent({ timeout: 1000 }).catch(() => '')
      const tableNames = () => win.locator('.pz-table td.n b').allTextContents()
      await win.locator('.t2s-srow-title', { hasText: /^我的文件$/ }).first().click()
      await win.waitForSelector('text=这里还空着', { timeout: 10_000 }).catch(() => {})
      check('⑥ 我的云盘在概览下面,装好是空的', await win.getByText('这里还空着').count() > 0)
      await shot('drive-empty')
      await win.locator('.pz-top .pz-ibtn[title="新建文件夹"]').click()
      await win.waitForFunction(() => document.activeElement?.classList.contains('pz-newname'), null, { timeout: 5000 }).catch(() => {})
      await win.keyboard.press('Escape')
      await win.waitForTimeout(300)
      check('⑥ 新建文件夹:Esc 取消,不发请求', !(await win.locator('.pz-newname').count()) && !cloud.st.hits.some((h) => h.startsWith('POST /api/files [penzor]')))
      await win.locator('.pz-top .pz-ibtn[title="新建文件夹"]').click()
      await win.waitForFunction(() => document.activeElement?.classList.contains('pz-newname'), null, { timeout: 5000 }).catch(() => {})
      const nf = await win.evaluate(() => { const i = document.querySelector('.pz-newname'); const a = document.activeElement; return { has: !!i, focused: i === a, active: a ? `${a.tagName}.${a.className}` : '', sel: i ? [i.selectionStart, i.selectionEnd, i.value] : null } })
      check('⑥ 新建文件夹:行内一行,名字已选中', nf.has && nf.focused && nf.sel[0] === 0 && nf.sel[1] === nf.sel[2].length && nf.sel[2] === '新建文件夹', JSON.stringify(nf))
      await win.keyboard.type('资料')
      await win.keyboard.press('Enter')
      await win.waitForFunction(() => [...document.querySelectorAll('.pz-table td.n b')].some((b) => b.textContent === '资料'), null, { timeout: 8000 }).catch(() => {})
      check('⑥ 回车建好「资料」', cloud.st.hits.includes('POST /api/files [penzor]') && (await tableNames()).includes('资料'))

      cloud.st.throttle = true
      await win.locator('.pz input[type=file][multiple]:not(.pz-root-upload)').setInputFiles(batch1)
      await win.waitForSelector('.pz-txcard', { timeout: 8000 }).catch(() => {})
      await win.waitForFunction(() => document.querySelectorAll('.pz-txcard .pz-txrow2').length >= 5, null, { timeout: 8000 }).catch(() => {})
      check('⑥ 一开传卡片就打开:正在传输 4 项', /正在传输 4 项/.test(await cardTitle()), await cardTitle())
      await win.waitForTimeout(3500) // 速度是 3 秒均值,等它出来
      check('⑥ 超 50 MB 的当场失败、不发请求,其余照传', /单个文件超过 50 MB/.test(await win.locator('.pz-txcard').textContent().catch(() => '')) && !cloud.st.uploads.some((x) => x.name === '超大.zip'))
      const live = await win.evaluate(() => [...document.querySelectorAll('.pz-txcard .pz-txrow2')].map((r) => r.querySelector('.sub')?.textContent || ''))
      check('⑥ 并发 3:同时在传的不超过 3 个,其余排队', live.filter((x) => /\/s/.test(x)).length <= 3 && live.some((x) => /排队中/.test(x)), live.join(' | '))
      // ⑥ LCL 表面规范第一期(2026-11-07):宿主有 ctx.ui.float 时传输卡浮在整个蓬洲云 Space 上(Space 作用域、右下),不画在云盘视图里
      const floatGeo = () => win.evaluate(() => {
        const cards = document.querySelectorAll('.pz-txcard'), card = cards[0]
        const float = card?.closest('.lcl-float'), layer = float?.closest('.lcl-float-layer')
        if (!card || !float || !layer) return { cards: cards.length, float: !!float, layer: !!layer }
        const r = float.getBoundingClientRect(), lr = layer.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 14)
        return { cards: cards.length, scope: layer.dataset.scope, inShell: !!layer.closest('.shell-host'), inView: !!card.closest('.wb-view, .dv-react-part'),
          anchor: float.dataset.anchor, role: float.dataset.role, right: Math.round(lr.right - r.right), bottom: Math.round(lr.bottom - r.bottom),
          onTop: !!hit && float.contains(hit), shown: !float.hidden && float.getClientRects().length > 0 }
      })
      const fg = await floatGeo()
      check('⑥ 传输卡浮在 Space 层右下:只有一张、不在视图里、没被别的盖住', fg.cards === 1 && fg.scope === 'space' && fg.inShell && !fg.inView && fg.anchor === 'bottom-end' && fg.role === 'panel' && fg.right >= 10 && fg.right <= 14 && fg.onTop && fg.shown, JSON.stringify(fg))
      await win.locator('.rb-top .rb-slot[data-id^="space:"]:not([data-id="space:forsion-penzor"]) button.rb-btn').first().click()
      await win.waitForTimeout(600)
      const away = await floatGeo()
      check('⑥ 切到别的 Space:传输卡跟着藏起来(没关,还在传)', away.cards === 1 && !away.shown, JSON.stringify(away))
      await openCloud(win)
      await win.keyboard.press('Escape') // openCloud 可能展开了 Ribbon 的「+N」浮层,收掉免得留在后面的截图里
      await win.waitForTimeout(600)
      const backGeo = await floatGeo()
      check('⑥ 切回蓬洲云:传输卡原样出现、云盘还在「我的文件」', backGeo.shown && backGeo.anchor === 'bottom-end' && await win.locator('.pz input[type=file][multiple]:not(.pz-root-upload)').count() > 0, JSON.stringify(backGeo))
      const ring = await win.evaluate(() => { const r = document.querySelector('.rb .rb-ring'); return r ? r.closest('[aria-label]')?.getAttribute('aria-label') || '?' : '' })
      check('⑥ Ribbon 上蓬洲云图标外有进度环', /^蓬洲云，进行中 \d+%$/.test(ring), ring)
      check('⑥ 表格里正在传进来的行带进度', await win.locator('.pz-table .pz-txrow').count() > 0)
      await shot('drive-uploading')
      await setMode('dark'); await shot('drive-uploading-dark')
      await setMode('light', 'teal'); await shot('drive-uploading-teal'); await setMode('light')
      cloud.st.throttle = false
      await win.waitForFunction(() => /没传完/.test(document.querySelector('.pz-txcard .pz-txhead b')?.textContent || ''), null, { timeout: 60_000 }).catch(() => {})
      const names1 = cloud.st.uploads.map((x) => x.name).sort()
      check('⑥ 四个都传上去了,中文名原样(filename* UTF-8)', JSON.stringify(names1) === JSON.stringify(['WMOS 演示录屏.mov', '封面.png', '数据.csv', '组会纪要.md'].sort()), names1.join(' | '))
      check('⑥ Content-Length 和实际字节一致', cloud.st.badLength === 0 && cloud.st.uploads.every((x) => x.src === 'penzor'))
      check('⑥ 有失败的卡片留着:1 项没传完', /1 项没传完/.test(await cardTitle()), await cardTitle())
      await win.waitForTimeout(800)
      check('⑥ 传完进度环收掉', !(await win.locator('.rb .rb-ring').count()))
      await win.waitForFunction(() => document.querySelectorAll('.pz-table td.n b').length >= 5, null, { timeout: 8000 }).catch(() => {})
      check('⑥ 传完表格刷新出四个文件', ['组会纪要.md', 'WMOS 演示录屏.mov', '封面.png', '数据.csv'].every((n) => names1.includes(n)) && (await tableNames()).includes('WMOS 演示录屏.mov'), (await tableNames()).join(' | '))
      await shot('drive-done-fail')
      await win.locator('.pz-txfoot button', { hasText: '清除' }).click().catch(() => {})
      await win.waitForTimeout(400)
      check('⑥ 清除后卡片收掉', !(await win.locator('.pz-txcard, .pz-txpill').count()))

      await win.locator('.pz input[type=file][multiple]:not(.pz-root-upload)').setInputFiles([batch1[3]])
      await win.waitForFunction(() => /全部传完/.test(document.querySelector('.pz-txcard .pz-txhead b')?.textContent || ''), null, { timeout: 15_000 }).catch(() => {})
      check('⑥ 撞名 → 「组会纪要 (1).md」,卡片说全部传完', cloud.st.uploads.some((x) => x.name === '组会纪要 (1).md') && /全部传完/.test(await cardTitle()))
      await win.mouse.move(200, 600)
      await win.waitForTimeout(5000)
      check('⑥ 全部传完 4 秒后卡片消失', !(await win.locator('.pz-txcard, .pz-txpill').count()))

      await win.locator('.pz input[type=file][webkitdirectory]').setInputFiles(path.join(upDir, '课题资料'))
      await win.waitForFunction(() => /全部传完/.test(document.querySelector('.pz-txcard .pz-txhead b')?.textContent || ''), null, { timeout: 15_000 }).catch(() => {})
      await win.waitForFunction(() => [...document.querySelectorAll('.pz-table td.n b')].some((b) => b.textContent === '课题资料'), null, { timeout: 5000 }).catch(() => {})
      const tops = await win.evaluate(() => [...document.querySelectorAll('.pz-table td.n b')].map((b) => b.textContent))
      const nested = cloud.st.uploads.filter((x) => x.name === '提纲.md' || x.name === '附录.md')
      check('⑥ 上传文件夹:保留目录结构,隐藏文件不传', tops.includes('课题资料') && nested.length === 2 && new Set(nested.map((x) => x.parentId)).size === 2 && !cloud.st.uploads.some((x) => x.name === '.DS_Store'), `${tops.join(' | ')} · ${JSON.stringify(nested)}`)
      await win.mouse.move(200, 600); await win.waitForTimeout(5000)

      const okQuota = cloud.st.quota
      cloud.st.quota = 1916 * MB + cloud.st.uploads.reduce((n, x) => n + x.size, 0) + 2 * MB // 只剩 2 MB,这批要 9 MB
      const before6 = uploadsHit()
      await win.locator('.pz input[type=file][multiple]:not(.pz-root-upload)').setInputFiles([batch1[1], batch1[2]])
      await win.waitForFunction(() => /空间不够/.test(document.querySelector('.pz-txcard')?.textContent || ''), null, { timeout: 8000 }).catch(() => {})
      const qtext = await win.locator('.pz-txcard').textContent().catch(() => '')
      check('⑥ 配额预检:放不下就一个都不传,卡片写还差 7 MB + 去回收站腾地方', /空间不够，还差 7(\.0+)? MB/.test(qtext) && /去回收站腾地方/.test(qtext) && uploadsHit() === before6, qtext.slice(0, 80))
      await shot('drive-quota')
      await win.locator('.pz-txcard .pz-txrow2.is-fail .pz-ib').first().click().catch(() => {})
      cloud.st.quota = okQuota

      await win.locator('.pz-table tbody tr', { hasText: '封面.png' }).first().click()
      await win.locator('.pz-table tbody tr', { hasText: '数据.csv' }).first().click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
      await win.waitForTimeout(400)
      const selbar = await win.locator('.pz-selbar').textContent().catch(() => '')
      const sideTitle = await win.locator('.pz-side .pz-fname').textContent().catch(() => '')
      check('⑥ ⌘ 点选两项:批量条 + 右栏「已选 2 项」', /^已选 2 项 · 9/.test(selbar) && sideTitle === '已选 2 项', `${selbar} / ${sideTitle}`)
      await shot('drive-multi')
      await win.locator('.pz-top .pz-btn.danger', { hasText: '移到回收站' }).click()
      await win.waitForFunction(() => /已把 2 项移到回收站/.test(document.body.innerText), null, { timeout: 8000 }).catch(() => {})
      check('⑥ 批量移到回收站:一次 batch/delete,吐司说 2 项', cloud.st.hits.includes('POST /api/files/batch/delete [penzor]') && /已把 2 项移到回收站/.test(await win.evaluate(() => document.body.innerText)))
      await win.locator('.pz-scroll').click({ position: { x: 600, y: 600 } }).catch(() => {})
      await win.keyboard.press('ControlOrMeta+A')
      await win.waitForTimeout(300)
      const all = await win.locator('.pz-selbar').textContent().catch(() => '')
      check('⑥ ⌘A 全选', /^已选 \d+ 项/.test(all) && Number(all.match(/已选 (\d+)/)?.[1]) === (await win.locator('.pz-table tbody tr').count()), all)
      await win.keyboard.press('Escape')

      check('旧服务端 404 下上传、新建、回收站仍走原有接口', cloud.st.uploads.length > 0 && cloud.st.hits.includes('POST /api/files/batch/delete [penzor]'))
      cloud.st.legacy = false
      await refresh()

      // Amadeus deleted current files are explained separately from ordinary app trash.
      await win.locator('.t2s-srow', { hasText: '回收站' }).first().click()
      await win.waitForSelector('.pz-ama-trash')
      check('⑦ Amadeus 待清理快照和到期日期可见', /旧笔记.md/.test(await win.locator('.pz-ama-trash').textContent()) && /可清理日期/.test(await win.locator('.pz-ama-trash').textContent()))
      await shot('trash-sources')
      await win.locator('.t2s-srow-title', { hasText: /^概览$/ }).first().click()
      await win.waitForSelector('.pz-unified-quota')
      // The same persistent root picker used by the overview action survives navigation to uploads.
      await win.locator('.pz-root-upload').setInputFiles(mk('根上传.md', 1024))
      await win.waitForFunction(()=>document.querySelector('.pz-h1')?.textContent === '我的文件')
      await win.waitForFunction(()=>document.querySelector('.pz-table')?.textContent?.includes('根上传.md'))
      check('⑦ 根上传落在我的文件，T2 超额未新增拦截', cloud.st.uploads.some(f=>f.name==='根上传.md'))

      // 退出前确认:还有在传的,退出先问(主进程的对话框换成假的,答「取消」)→ 不退;取消那一项后照常退(收尾的 app.close 就是这条)
      cloud.st.throttle = true
      await win.locator('.pz input[type=file][multiple]:not(.pz-root-upload)').setInputFiles([batch1[0]])
      await win.waitForFunction(() => /正在传输/.test(document.querySelector('.pz-txcard .pz-txhead b')?.textContent || ''), null, { timeout: 8000 }).catch(() => {})
      await app.evaluate(({ dialog }) => { globalThis.__asked = []; dialog.showMessageBox = async (w, o) => { globalThis.__asked.push(String((o || w)?.message)); return { response: 1, checkboxChecked: false } } })
      await app.evaluate(({ app: a }) => { a.quit() })
      await win.waitForTimeout(1500)
      const asked = await app.evaluate(() => globalThis.__asked)
      const alive = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
      check('⑥ 还有在传的时候退出:先问「还有 1 个文件没传完」,点取消就不退', alive > 0 && asked.length === 1 && asked[0] === '还有 1 个文件没传完', JSON.stringify(asked))
      await win.locator('.pz-txcard .pz-ib[title="取消"]').first().click().catch(() => {})
      cloud.st.throttle = false
      await win.waitForTimeout(600)
    }

    if (!transfer) { cloud.st.legacy = false; await refresh() }
    if (browse) {
      // ④ 设置 › 同步 › 远程同步
      const before = app.windows().length
      await win.evaluate(() => window.dispatchEvent(new CustomEvent('forsion:open-settings', { detail: 'sync/s-remote' })))
      await win.waitForTimeout(2500)
      const sw = app.windows().length > before ? app.windows()[app.windows().length - 1] : null
      check('④ 设置浮窗开了', !!sw)
      if (sw && fullTree) {
        // 完整模式:设置 › 同步就是新的「智库同步」一页,旧的「远程同步」(蓬洲云下拉、在蓬洲云中查看)已退场
        await sw.waitForLoadState('domcontentloaded'); await sw.waitForTimeout(1500)
        check('④ 完整模式:设置 › 同步是新的智库同步页', await sw.getByText(/每个智库开不开同步/).count() > 0 && !(await sw.getByRole('button', { name: '在蓬洲云中查看 WMOSv11' }).count()))
        await shot('settings', sw)
        console.log('SKIP  ④ 旧「远程同步」的蓬洲云下拉和「在蓬洲云中查看」只在兼容模式出现')
      } else if (sw) {
        await sw.waitForLoadState('domcontentloaded'); await sw.waitForTimeout(1500)
        const label = await sw.evaluate(() => [...document.querySelectorAll('option')].find((o) => o.value === 'penzor')?.textContent || '')
        check('④ 下拉项叫「蓬洲云 Penzor Cloud(推荐)」', label === '蓬洲云 Penzor Cloud（推荐）', label)
        const view = sw.getByRole('button', { name: '在蓬洲云中查看 WMOSv11' })
        check('④ 有「在蓬洲云中查看 WMOSv11」', await view.count() > 0)
        await shot('settings', sw)
        await win.locator('.t2s-srow-title', { hasText: /^AI Studio$/ }).first().click() // 先离开,看按钮能不能把主窗拉回 WMOSv11
        await win.waitForTimeout(500)
        await view.click().catch(() => {})
        await win.waitForFunction(() => /WMOSv11/.test(document.querySelector('.pz-h1')?.textContent || ''), null, { timeout: 8000 }).catch(() => {})
        check('④ 点了 → 主窗停在 WMOSv11', /WMOSv11/.test(await win.locator('.pz-h1').textContent().catch(() => '')))
      }
    }

    }
    if (browse) {
      cloud.st.signedOut = false
      await pluginSnapshot(win, 'before-english-reload')
      await win.evaluate(()=>localStorage.setItem('tangu_locale','en'))
      await win.reload(); await win.waitForSelector('#root')
      await pluginSnapshot(win, 'after-english-reload')
      await openCloud(win)
      await win.locator('.t2s-srow-title', {hasText:/^Overview$/}).first().click()
      await win.waitForSelector('.pz-unified-quota')
      check('⑧ English unified root and quota text', await win.locator('.pz-h1').textContent() === 'My drive' && /notice/.test(await win.locator('.pz-unified-quota').textContent()))
      await shot('overview-en')
      const mainWindow = await app.browserWindow(win)
      await mainWindow.evaluate(w => w.setContentSize(1000,780))
      await win.waitForTimeout(500)
      const width = await win.evaluate(() => innerWidth)
      check('⑧ 窄桌面主区无横向溢出', width <= 1000 && await win.locator('.pz-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth+1), `viewport=${width}`)
      await shot('overview-narrow-en')
      // ⑤ 401 → 登录页
      cloud.st.signedOut = true
      await win.locator('.t2s-srow-title', { hasText: /^Overview$/ }).first().click().catch(() => {})
      await win.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Refresh$/.test(x.getAttribute('aria-label') || x.title || x.textContent || '')); b?.click() })
      await win.waitForSelector('text=Sign in to see your Penzor Cloud', { timeout: 10_000 }).catch(() => {})
      check('⑤ 云端 401 → 登录页', await win.getByText('Sign in to see your Penzor Cloud').count() > 0)
      await shot('signed-out')
    }

    check('没有渲染层报错', errors.length === 0, errors.slice(0, 3).join(' || '))
  } catch (e) {
    const page = app.windows()[0]
    if (page) {
      await pluginSnapshot(page, 'failure').catch(error => console.error('Plugin failure snapshot:', error.message))
      await page.screenshot({ path: path.join(SHOTS, 'failure.png') }).catch(()=>{})
      console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-4000))
    }
    throw e
  } finally {
    await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]) // 走查里应用已经自己退了,close 会一直等
    await Promise.race([stub.close?.(), new Promise((r) => setTimeout(r, 3000))]) // 连接没断干净时 close 会一直等(10-19 走查两次挂在这附近)
    cloud.close()
  }
  fs.writeFileSync(path.join(SHOTS, 'results.json'), JSON.stringify(results, null, 2))
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed · shots in ${SHOTS}`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
