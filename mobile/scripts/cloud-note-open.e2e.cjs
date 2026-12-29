/**
 * 移动端「云端库点笔记 → 当前库里没有这篇笔记」e2e —— `npm run e2e:cloudnote`(mobile 目录,先 npm run build)。
 *
 * 起因(2026-11-09 用户实报):手机上云端库(Cloud工作区 + 别的设备同步来的库分区)很多笔记点进去显示
 * 「当前库里没有这篇笔记」,过一会儿又好了。服务端逐篇 GET 全是 200,生产访问日志里那几下请求根本没到 ——
 * 手机这边网络失败。编辑器把读出错(`.catch(() => null)`)当成了「没有这个文件」;只有这一面名单里有这篇时才改判
 * 「加载失败 + 重试」。修法(amadeus/unified/router.ts readVerdict):读出错一律判读不出,判定由 router.test.ts 钉住。
 * ⚠️ 这台仪器**没能**在界面上逼出用户那一屏(要「读出错」+「名单里没有」同时成立,冷启动时手机不会自动回到上一篇)——
 * 它钉的是回归:限流 / 断网时点笔记都不许出「当前库里没有这篇笔记」,点开笔记不往云端写任何东西。
 *
 * 假云端库(判据镜像 server 的 amadeus 模块,同 e2e:plugins 的 startFakeCloud)+ 开关:
 * limit.file / limit.tree = 回 429(与生产 express-rate-limit 回包同形);limit.net = 页面路由 abort(请求到不了服务端)。
 *
 * 场景:
 *  A. 不限流:抽屉里点根上的笔记 / 同步库分区里的笔记 → 编辑器装入正文。
 *  B. 限流中点一篇:不显示「当前库里没有这篇笔记」;限流过去后能读出正文(自动或点重试)。
 *  C. 断网冷启动(2026-11-09 修:此前库只在启动时试开一次,断网失败后网络回来也不重开,只能重启 app):
 *     C1 有树快照:断网时先用快照显示树、不出「没有这篇」;断网期间别处删掉的笔记点开不判「没有」、不往云端写;
 *        网络回来(online)不点任何东西,后台重新拉树(删掉的那篇从树上消失),笔记能读出。
 *     C2 没有快照(首次登录 / 快照被清):网络回来(online)自己把云端库打开,回到上次那篇。
 *     C3 没有快照、网络回来但没有 online 事件(请求失败而系统仍算在线):再进一次笔记 Space 就打开。
 *     C4 网络挂住(请求不回也不报错)冷启动:快照照样几秒内上屏,不等 30 秒超时。
 *     C5 没有快照、打开挂在半路时网络回来:online 先到、挂住的请求随后才失败 —— 失败后自己补一次,库打开。
 *  负对照 = 这份台架对着修复前的代码(重建 dist)跑,C 必须红;E2E_NEGATIVE=1 只是撤掉故障注入。
 *  E2E_COLD_START=1 单跑首屏：以智库为起始 Space，首次树请求迟到时也要能显示笔记。
 *  E2E_PROGRESS=1 单跑云文件进度：未知总量的笔记、按目录大小算百分比的 PDF、渲染后移除进度、离开和失败时清掉。
 *  Web 构建后，在 mobile 运行 E2E_PROGRESS=web npm run e2e:cloudnote，验证已有标签里换篇和切去 PDF。
 *
 * 种子:缺省是内置的几篇;CLOUD_SEED=<json>(`{ path: { kind, content } }`)可换成真实库的导出,只在本机用,别进仓库。
 */
const os = require('os')
const fs = require('fs')
const path = require('path')
const http = require('http')
const crypto = require('crypto')
const { startPreview } = require('./lib/preview.cjs')
const { tinyPdf } = require('../../desktop/scripts/lib/tiny-pdf.cjs')
const { chromium } = (() => {
  try { return require('playwright-core') } catch { /* 借 desktop 的 */ }
  return require(path.resolve(__dirname, '../../desktop/node_modules/playwright-core'))
})()

const SHOTS = process.env.SHOTS_DIR || path.join(os.tmpdir(), 'e2e-cloudnote')
const NEGATIVE = process.env.E2E_NEGATIVE === '1'
const COLD_START = process.env.E2E_COLD_START === '1'
const WEB = process.env.E2E_PROGRESS === 'web'
const PROGRESS_ONLY = WEB || process.env.E2E_PROGRESS === '1'

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  for (const root of [path.join(os.homedir(), 'Library/Caches/ms-playwright'), path.join(os.homedir(), '.cache/ms-playwright')]) {
    if (!fs.existsSync(root)) continue
    for (const d of fs.readdirSync(root).filter((x) => x.startsWith('chromium-')).sort().reverse())
      for (const rel of [
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-linux/chrome',
        'chrome-linux64/chrome',
      ]) { const e = path.join(root, d, rel); if (fs.existsSync(e)) return e }
  }
  for (const exe of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium-browser']) {
    if (fs.existsSync(exe)) return exe
  }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE')
}

const BUILTIN_SEED = {
  '根上笔记.md': { kind: 'page', content: '# 根上笔记\n\n根上笔记的正文。\n' },
  'Fiary/20260719.md': { kind: 'page', content: '日记正文 0719。\n' },
  'WMOSv11/.forsion-vault.md': { kind: 'page', content: '---\ndevices: []\n---\n' },
  'WMOSv11/MOC-Forsion.fd/Forsion-2.14.md': { kind: 'page', content: '# Forsion 2.14\n\n别的设备同步来的笔记。\n' },
  'WMOSv11/同步来的.md': { kind: 'page', content: '同步来的正文。\n' },
  // 正文首行别和文件名同字:标题栏显示文件名,判据会把「读不出」误判成正文装入。
  '离线时被删.md': { kind: 'page', content: '这篇在断网期间被别的设备删掉。\n' },
}

if (PROGRESS_ONLY) for (const name of ['Slow report.pdf', 'Broken report.pdf']) BUILTIN_SEED[name] = { kind: 'binary', content: tinyPdf(['Cloud PDF loaded successfully.']) }

/** 假云端库 + 限流开关。limit = { file: bool, tree: bool }。 */
function startFakeCloud(seed) {
  const rows = new Map()
  let changeSeq = 0
  const limit = { file: false, tree: false, net: false, hang: false, firstTreeDelay: COLD_START ? 750 : 0 } // net = 断网:请求根本到不了服务端(页面路由 abort);hang = 挂住不回
  const hits = { left: 0, file429: 0, tree429: 0, file200: 0, tree200: 0 }
  const kindOf = (p) => (/\.md$/i.test(p) ? 'page' : /\.db$/i.test(p) ? 'db' : 'binary')
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
  for (const [p, v] of Object.entries(seed)) {
    const body = Buffer.isBuffer(v.content) ? v.content : Buffer.from(String(v.content ?? 'x'), 'utf8')
    rows.set(p, { kind: v.kind || kindOf(p), body, seq: 1 })
  }
  const srv = http.createServer(async (req, res) => {
    const json = (status, body, headers) => { res.writeHead(status, { 'content-type': 'application/json', ...(headers || {}) }); res.end(JSON.stringify(body)) }
    // 不声明总量:跨源时浏览器不给页面看 Content-Encoding,线上等同没有,百分比只能来自目录里的大小
    const streamFile = (body, type) => {
      res.writeHead(200, { 'content-type': type })
      res.write(body.subarray(0, Math.floor(body.length / 2)))
      const rest = setTimeout(() => (limit.cut ? res.destroy() : res.end(body.subarray(Math.floor(body.length / 2)))), limit.cut ? 1500 : 3800)
      res.once('close', () => { clearTimeout(rest); if (!res.writableEnded && !limit.cut) hits.left++ })
    }
    // 生产 express-rate-limit(draft-7)回包同形
    const limited = () => json(429, { detail: '请求过于频繁，请稍后再试', code: 'RATE_LIMITED' }, { ratelimit: 'limit=200, remaining=0, reset=20', 'ratelimit-policy': '200;w=60' })
    try {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const raw = Buffer.concat(chunks)
      const u = new URL(req.url, 'http://fake')
      if (WEB && u.pathname === '/api/amadeus/libraries') return json(200, { libraries: [{ id: 'default', kind: 'default', vaultId: 'default', prefix: 'Amadeus/', name: 'My Vault' }] })
      if (u.pathname === '/api/amadeus/vaults') return json(200, { vaults: [{ id: 'default', name: 'My Vault', lastChangeSeq: changeSeq, sizeBytes: 0, createdAt: '2026-10-01T00:00:00Z', role: 'owner' }] })
      const m = /^\/api\/amadeus\/vaults\/default\/([a-z-]+)$/.exec(u.pathname)
      const q = (k) => u.searchParams.get(k) || ''
      switch (m ? `${req.method} ${m[1]}` : '') {
        case 'GET tree': {
          if (limit.tree) { hits.tree429++; return limited() }
          const delay = limit.firstTreeDelay
          limit.firstTreeDelay = 0
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
          hits.tree200++
          const entries = [...rows].map(([p, r]) => ({ path: p, kind: r.kind, seq: r.seq, hash: sha(r.body), size: r.body.length }))
          const folders = new Set()
          for (const e of entries) for (let d = path.posix.dirname(e.path); d !== '.'; d = path.posix.dirname(d)) folders.add(d)
          return json(200, {
            pages: entries.filter((e) => e.kind === 'page').map((e) => e.path),
            files: entries.filter((e) => e.kind !== 'page').map((e) => ({ path: e.path, size: e.size })),
            folders: [...folders], entries, seq: changeSeq, maxFileBytes: 5 * 1024 * 1024,
          })
        }
        case 'GET file': {
          if (limit.file) { hits.file429++; return limited() }
          const r = rows.get(q('path'))
          if (!r) return json(404, { detail: 'file not found' })
          if (r.kind === 'binary') return json(400, { code: 'BINARY', detail: 'binary file: use GET /vaults/:v/asset' })
          hits.file200++
          const file = { path: q('path'), kind: r.kind, content: r.body.toString('utf8'), seq: r.seq, hash: sha(r.body), updatedAt: '2026-10-01T00:00:00Z' }
          if (limit.slowPath === q('path')) return streamFile(Buffer.from(JSON.stringify(file)), 'application/json')
          return json(200, file)
        }
        case 'GET asset': {
          const r = rows.get(q('ref').replace(/\/$/, ''))
          if (!r) return json(404, { detail: 'asset not found' })
          return streamFile(r.body, 'application/pdf')
        }
        case 'PUT file': {
          // 记录写回。打开笔记不能写入，编辑后只能保存改过的那一篇。
          const b = JSON.parse(raw.toString('utf8') || '{}')
          hits.writes = (hits.writes || []).concat(String(b.path))
          if (limit.holdWrites) await limit.holdWrites[hits.writes.length - 1]
          const cur = rows.get(b.path)
          if (Number(b.baseSeq) === 0 && cur) return json(409, { code: 'EXISTS', seq: cur.seq, content: cur.body.toString('utf8') })
          const body = Buffer.from(String(b.content ?? ''), 'utf8')
          const seq = (cur?.seq ?? 0) + 1
          rows.set(b.path, { kind: kindOf(b.path), body, seq }); changeSeq++
          return json(200, { seq, hash: sha(body) })
        }
        default:
          return json(404, { detail: 'not found' })
      }
    } catch (e) {
      json(500, { detail: String(e && e.message ? e.message : e) })
    }
  })
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({
    origin: `http://127.0.0.1:${srv.address().port}`, limit, hits,
    remove: (p) => { rows.delete(p); changeSeq++ }, // 别的设备删了这篇(不经本端)
    close: () => { srv.closeAllConnections(); srv.close() },
  })))
}

async function main() {
  const root = path.resolve(__dirname, WEB ? '../../web' : '..')
  if (!fs.existsSync(path.join(root, 'dist/index.html'))) {
    console.error('✗ 没有 dist/,先跑 npm run build')
    process.exit(1)
  }
  fs.mkdirSync(SHOTS, { recursive: true })
  const seed = process.env.CLOUD_SEED ? JSON.parse(fs.readFileSync(process.env.CLOUD_SEED, 'utf8')) : BUILTIN_SEED
  const pagesInSeed = Object.keys(seed).filter((p) => /\.md$/i.test(p) && !p.split('/').some((s) => s.startsWith('.')))
  const fake = await startFakeCloud(seed)
  const preview = await startPreview(root)

  let browser = null
  const fails = []
  const pass = (n, x) => console.log(`PASS  ${n}${x ? `  | ${x}` : ''}`)
  const fail = (n, x) => { fails.push(n); console.log(`FAIL  ${n}${x ? `  | ${x}` : ''}`) }
  const check = (ok, n, x) => (ok ? pass(n, x) : fail(n, x))
  try {
    await preview.ready()
    browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-sandbox'] })
    const ctx = await browser.newContext(WEB ? { viewport: { width: 1280, height: 820 }, locale: 'zh-CN' }
      : { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'zh-CN' })
    if (WEB) await ctx.addInitScript(() => {
      localStorage.setItem('tangu_locale', 'zh')
      window.__FORSION_PRODUCT_RUNTIME__ = { id: 'note-test', displayName: 'Forsion', defaultSpace: 'amadeus', spaces: [], nativeFeatures: ['tangu', 'amadeus'], market: false, agentBackend: false, onboarding: false }
    })
    await ctx.addInitScript((coldStart) => {
      try {
        localStorage.setItem('forsion_tangu_onboarding_done', '1')
        // JWT 形状(只取 userId 认账号):非 JWT 的 token 每次启动都换一个匿名作用域,树快照永远读不回来,C1 就测不到快照路径。
        localStorage.setItem('forsion_token', `e30.${btoa(JSON.stringify({ userId: 'e2e-cloudnote' }))}.x`)
        localStorage.setItem('amadeus_vault_mode', 'cloud')
        if (coldStart) localStorage.setItem('forsion_default_space', 'amadeus')
      } catch { /* ignore */ }
    }, COLD_START)
    const page = await ctx.newPage()
    const pageErrors = []
    page.on('pageerror', (e) => pageErrors.push(e.message))
    if (WEB) await page.route('**/*', r => new URL(r.request().url()).origin === new URL(preview.url).origin ? r.continue() : r.abort())
    await page.route('**/auth/me', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"username":"e2e"}' }))
    await page.route('**/api/**', (r) => r.abort())
    if (WEB) {
      await page.route('**/api/auth/me', r => r.fulfill({ json: { username: 'fixture', id: 'note-test' } }))
      await page.route('**/api/auth/region', r => r.fulfill({ json: { country: 'GB' } }))
    }
    const hung = []
    const releaseHung = () => { for (const r of hung.splice(0)) r.abort('internetdisconnected').catch(() => {}) }
    await page.route('**/api/amadeus/**', (r) => {
      const u = new URL(r.request().url())
      if (/\/events$/.test(u.pathname)) return r.abort() // SSE:假云端不实现
      if (WEB && !/\/(libraries|vaults|tree|file|asset)$/.test(u.pathname)) {
        if (u.pathname.endsWith('/asset-token')) return r.fulfill({ json: { token: 'fixture', ttlSec: 300 } })
        return r.fulfill({ json: /\/(page-props|tags|search)$/.test(u.pathname) ? [] : {} })
      }
      if (fake.limit.hang) { hung.push(r); return } // 挂住:不回也不报错,直到 releaseHung
      if (fake.limit.net) { fake.hits.netDropped = (fake.hits.netDropped || 0) + 1; return r.abort('internetdisconnected') }
      return r.continue({ url: `${fake.origin}/api/amadeus${u.pathname.replace(/^.*?\/api\/amadeus/, '')}${u.search}` })
    })
    const cdp = await ctx.newCDPSession(page)
    const tapBox = async (b) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
      await new Promise((r) => setTimeout(r, 60))
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitForTimeout(400)
    }
    const tap = async (locator) => {
      await locator.first().scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {})
      const b = await locator.first().boundingBox({ timeout: 5000 })
      if (!b) throw new Error('目标不可见')
      await tapBox(b)
    }
    const drawerOpen = async () => {
      if (await page.$('.mb-drawer--left.open')) return
      await page.locator('#tangu-splash').waitFor({ state: 'hidden', timeout: 15000 })
      await tap(page.locator('.mb-topbar .mb-icon-btn'))
      await page.locator('.mb-drawer--left.open').waitFor({ timeout: 2500 })
      await page.waitForTimeout(600)
    }
    const enterAmadeus = async () => {
      await drawerOpen()
      let tabs = []
      for (let t = 0; t < 10000; t += 250) { // 冷启动早期点抽屉按钮可能落空(还没接上手势),标签随抽屉懒渲染 —— 每轮都确保抽屉开着
        await drawerOpen().catch(() => {})
        tabs = await page.$$eval('.mb-drawer-foot .mb-tab', (els) => els.map((e) => e.dataset.space || ''))
        if (tabs.includes('amadeus')) break
        await page.waitForTimeout(250)
      }
      const idx = tabs.indexOf('amadeus')
      if (idx < 0) {
        await page.screenshot({ path: path.join(SHOTS, 'enter-amadeus-fail.png') }).catch(() => {})
        throw new Error(`左抽屉底部没有 Amadeus space tab(现有: ${tabs.join(',')})`)
      }
      await tap(page.locator(`.mb-drawer-foot .mb-tab >> nth=${idx}`))
      await page.waitForTimeout(1200)
    }
    /** 主区现在显示什么:missing / unreadable / 正文里含 needle / 其他。 */
    const mainState = (needle) => page.evaluate((needle) => {
      const txt = (document.querySelector('.mb-main')?.innerText || document.body.innerText || '')
      if (/当前库里没有这篇笔记/.test(txt)) return 'missing'
      if (needle && txt.includes(needle)) return 'content'
      if (/加载失败|读不出|重试/.test(txt)) return 'unreadable'
      return 'other:' + txt.replace(/\s+/g, ' ').slice(0, 80)
    }, needle)
    const waitState = async (needle, want, ms = 6000) => {
      let s = ''
      for (let t = 0; t < ms; t += 250) { s = await mainState(needle); if (want.includes(s)) return s; await page.waitForTimeout(250) }
      return s
    }
    /** 树上点开一篇:笔记行 = `.t2s-srow[data-sel-id=<完整路径>]`;不在就逐级展开祖先文件夹行(`.t2s-folder-row`)。
     *  同步库分区(WMOSv11 这种)是分区头、缺省展开,它下面的文件夹行不带分区名。 */
    const openFromTree = async (p) => {
      if (WEB) {
        const started = fake.limit.slowPath === p && page.waitForResponse((response) => {
          const url = new URL(response.url())
          return url.pathname.endsWith('/file') && url.searchParams.get('path') === p && response.request().method() === 'GET'
        })
        const row = page.locator(`.amx-tree .t2s-srow[data-sel-id="${p}"]:visible`).first()
        await Promise.all([started, row.click()])
        return
      }
      await drawerOpen()
      const row = page.locator(`.mb-drawer--left .t2s-srow[data-sel-id="${p.replace(/"/g, '\\"')}"]`)
      const segs = p.split('/')
      for (let i = 0; i < segs.length - 1 && !(await row.count()); i++) {
        const folder = page.locator('.mb-drawer--left .t2s-folder-row', { has: page.locator('.t2s-group-label', { hasText: new RegExp(`^${segs[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) })
        if (await folder.count()) { await tap(folder); await page.waitForTimeout(500) }
      }
      const there = await row.first().waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false)
      if (!there) throw new Error(`树上没有笔记行「${p}」`)
      await tap(row)
      await page.waitForTimeout(900)
    }
    const firstLine = (p) => String(seed[p].content || '').replace(/^---[\s\S]*?\n---\n/, '').split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find((l) => l.length >= 2 && !/^[!\[<|`>-]/.test(l)) || ''
    const needleOf = (p) => firstLine(p).slice(0, 12)

    const url = WEB ? preview.url + '?ui=desktop&vault=default&note=' + encodeURIComponent('根上笔记.md') : preview.url
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 })
    if (WEB) await page.locator('.unified-body .ProseMirror').filter({ hasText: '根上笔记的正文' }).waitFor()
    else await page.waitForTimeout(4000)
    if (COLD_START) {
      const rootNote = pagesInSeed.find((p) => !p.includes('/'))
      if (!rootNote) throw new Error('Cold-start fixture needs a root-level note')
      await drawerOpen()
      const coldNote = page.locator('.mb-drawer--left .t2s-srow').filter({ hasText: path.posix.basename(rootNote, '.md') })
      await coldNote.first().waitFor({ state: 'visible', timeout: 6000 })
      pass('冷启动:首次云端树晚到，仍能直接显示笔记')
      return
    }
    if (!WEB) await enterAmadeus()
    if (PROGRESS_ONLY) {
      const main = WEB ? page : page.locator('.mb-main')
      const progress = main.locator('.amx-file-open-progress [role="progressbar"]').filter({ visible: true })
      const slowNote = WEB ? '离线时被删.md' : '根上笔记.md'
      fake.limit.slowPath = slowNote
      await openFromTree(slowNote)
      check(await progress.getAttribute('aria-valuenow', { timeout: 1800 }).catch(() => 'missing') === null,
        '云端笔记：未声明总量时显示不确定进度')
      await page.screenshot({ path: path.join(SHOTS, 'note-download.png') })
      await openFromTree('Slow report.pdf')
      if (WEB) await page.locator('.pdfa-root [role="progressbar"][aria-valuenow]').waitFor({ timeout: 4000 })
      check(fake.hits.left === 1, '离开没下完的笔记：请求随即取消', `取消×${fake.hits.left}`)
      const pdfPercent = await progress.getAttribute('aria-valuenow', { timeout: 1800 }).catch(() => null)
      check(Number(pdfPercent) >= 49 && Number(pdfPercent) <= 50, '云端 PDF：总量取自文件目录，读到一半显示一半', String(pdfPercent))
      await page.screenshot({ path: path.join(SHOTS, 'pdf-download.png') })
      const pdf = main.locator('.pdfa-root canvas').filter({ visible: true }).first()
      await pdf.waitFor({ timeout: 8000 })
      check(await progress.count() === 0, '云端 PDF：渲染就绪后清理进度')
      fake.limit.slowPath = null
      fake.limit.cut = true
      await openFromTree('Broken report.pdf')
      if (WEB) await progress.waitFor({ timeout: 4000 })
      check(await progress.count() === 1, '下载中断前：进度在')
      const retry = main.locator('.pdfa-state-err button').filter({ visible: true })
      await retry.waitFor({ timeout: 8000 })
      check(await progress.count() === 0, '下载中断：清掉进度，显示失败和重试')
      await page.screenshot({ path: path.join(SHOTS, 'pdf-failed.png') })
      fake.limit.cut = false
      if (WEB) await retry.click()
      else await tap(retry)
      await pdf.waitFor({ timeout: 10_000 })
      check(await progress.count() === 0 && await retry.count() === 0, '重试后正常打开')
      if (WEB) {
        check(!(fake.hits.writes || []).length, '只浏览文件没有写入')
        const previous = '根上笔记.md'
        const editor = page.locator('.unified-body .ProseMirror')
        await openFromTree(previous)
        await editor.filter({ hasText: '根上笔记的正文' }).waitFor()
        await openFromTree(slowNote)
        const body = editor.filter({ hasText: '这篇在断网期间被别的设备删掉' })
        await body.waitFor()
        const lastPage = () => page.evaluate(() => {
          const key = Object.keys(localStorage).find(k => k.startsWith('amadeus_last_page:') && k.endsWith(':default'))
          return key && localStorage.getItem(key)
        })
        check(await lastPage() === slowNote, '打开后记住当前笔记')
        const first = Promise.withResolvers(), final = Promise.withResolvers()
        fake.limit.holdWrites = [first.promise, final.promise]
        const nextWrite = () => page.waitForRequest(r => r.method() === 'PUT' && new URL(r.url()).pathname.endsWith('/file'))
        try {
          await body.click()
          await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End')
          await Promise.all([nextWrite(), page.keyboard.insertText('先输入第一段')])
          await page.keyboard.insertText('切回后仍在')
          fake.limit.slowPath = previous
          await openFromTree(previous)
          await progress.waitFor({ timeout: 1800 })
          await openFromTree(slowNote)
          const saving = page.getByText('正在等待笔记保存…', { exact: true })
          await saving.waitFor({ timeout: 3000 })
          const writingFinal = nextWrite()
          first.resolve()
          await writingFinal
          await page.waitForTimeout(500)
          check(await saving.isVisible() && !await editor.isVisible(), '第二次保存还没完成时不显示第一段正文')
          await page.screenshot({ path: path.join(SHOTS, 'note-saving.png') })
        } finally {
          first.resolve()
          final.resolve()
        }
        await editor.filter({ hasText: '先输入第一段切回后仍在' }).waitFor({ timeout: 8000 })
        check(!await page.locator('[data-save="draft"]').count(), '保存完成后读到新正文，没有提示恢复旧草稿')
        check(fake.hits.writes?.length === 2 && fake.hits.writes.every(p => p === slowNote), '切换前的输入只写到原笔记')
        check(fake.hits.left === 2 && await lastPage() === slowNote, '切回已编辑的笔记，取消另一篇的读取，保留上次阅读位置')
        await page.screenshot({ path: path.join(SHOTS, 'note-return.png') })

        await openFromTree(previous)
        await progress.waitFor({ timeout: 1800 })
        await page.locator('.amx-tree .t2s-srow[data-sel-id="Slow report.pdf"]:visible').first().click({
          modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'],
        })
        await editor.filter({ hasText: '根上笔记的正文' }).waitFor({ state: 'attached', timeout: 8000 })
        await pdf.waitFor({ timeout: 8000 })
        check(await lastPage() === slowNote, '另一个标签在前台时，后台读完的笔记不改变上次阅读位置')
      }
      if (fails.length || pageErrors.length) throw new Error(fails.concat(pageErrors).join(' | '))
      return
    }
    // ---- A. 不限流 ----
    const sample = (process.env.CLOUD_SEED ? pagesInSeed.filter((p) => needleOf(p)).slice(0, Number(process.env.SAMPLE || 6)) : ['根上笔记.md', 'WMOSv11/同步来的.md'])
    for (const p of sample) {
      try { await openFromTree(p) } catch (e) { fail(`A 打开 ${p}`, e.message); continue }
      const s = await waitState(needleOf(p), ['content', 'missing'])
      check(s === 'content', `A 不限流:${p} 正文装入`, s)
    }

    // ---- B. 限流中点一篇 ----
    const target = process.env.CLOUD_SEED ? pagesInSeed.filter((p) => needleOf(p) && !sample.includes(p))[0] : 'Fiary/20260719.md'
    fake.limit.file = !NEGATIVE
    try {
      await openFromTree(target)
      const s = await waitState(needleOf(target), ['missing', 'content', 'unreadable'], 4000)
      await page.screenshot({ path: path.join(SHOTS, 'b-limited.png') })
      check(s !== 'missing', `B 限流中点 ${target}:不显示「当前库里没有这篇笔记」`, `${s} · 429×${fake.hits.file429}`)
      fake.limit.file = false
      // 限流过去:自动重试或点「重试」后读出正文
      let s2 = await waitState(needleOf(target), ['content'], 8000)
      if (s2 !== 'content') {
        const retry = page.locator('.mb-main button', { hasText: /重试/ })
        if (await retry.count()) { await tap(retry); s2 = await waitState(needleOf(target), ['content'], 6000) }
      }
      check(s2 === 'content', `B 限流过去后 ${target} 正文装入`, s2)
    } catch (e) { fail(`B ${target}`, e.message) } finally { fake.limit.file = false }

    // ---- C. 断网冷启动(请求到不了服务端,服务器日志里也看不到;2026-11-09 用户实报那次就是这样)----
    const target2 = process.env.CLOUD_SEED ? pagesInSeed.filter((p) => needleOf(p) && !sample.includes(p) && p !== target)[0] : 'WMOSv11/MOC-Forsion.fd/Forsion-2.14.md'
    const gone = process.env.CLOUD_SEED ? null : '离线时被删.md'
    const rowOf = (p) => page.locator(`.mb-drawer--left .t2s-srow[data-sel-id="${p.replace(/"/g, '\\"')}"]`)
    /** 树上有没有这一行(按需逐级展开祖先文件夹;不点笔记本身)。 */
    const treeHas = async (p, ms = 0) => {
      const t0 = Date.now()
      for (;;) {
        await drawerOpen().catch(() => {})
        if (await rowOf(p).count()) return true
        const segs = p.split('/')
        for (let i = 0; i < segs.length - 1 && !(await rowOf(p).count()); i++) {
          const folder = page.locator('.mb-drawer--left .t2s-folder-row', { has: page.locator('.t2s-group-label', { hasText: new RegExp(`^${segs[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) })
          if (await folder.count()) { await tap(folder).catch(() => {}); await page.waitForTimeout(300) }
        }
        if (await rowOf(p).count()) return true
        if (Date.now() - t0 >= ms) return false
        await page.waitForTimeout(500)
      }
    }
    const dropSnapshot = () => page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('amadeus_tree_snap')) localStorage.removeItem(k) })
    const coldStart = async (mode) => {
      fake.limit.net = mode === 'net'
      fake.limit.hang = mode === 'hang'
      const t0 = Date.now()
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.waitForTimeout(mode === 'hang' ? 1500 : 4500)
      await enterAmadeus()
      return t0
    }
    const netBack = async (withOnline) => {
      fake.limit.net = false
      fake.limit.hang = false
      releaseHung()
      if (withOnline) await page.evaluate(() => window.dispatchEvent(new Event('online')))
    }
    const leaveAmadeus = async () => {
      await drawerOpen()
      const tabs = await page.$$eval('.mb-drawer-foot .mb-tab', (els) => els.map((e) => e.dataset.space || ''))
      // 别切去主页:主页没有顶栏的抽屉按钮,下一次冷启动会停在那里
      const idx = tabs.findIndex((x, i) => x && x !== 'amadeus' && i > 0 && !/home/i.test(x))
      if (idx < 0) throw new Error(`左抽屉底部没有别的 Space(现有: ${tabs.join(',')})`)
      console.log(`   (C3 先切去 ${tabs[idx]} 再回笔记)`)
      await tap(page.locator(`.mb-drawer-foot .mb-tab >> nth=${idx}`))
      await page.waitForTimeout(800)
    }
    try {
      // C1:有快照
      await openFromTree(target2)
      await waitState(needleOf(target2), ['content'], 6000)
      await coldStart('net')
      const s0 = await waitState(needleOf(target2), ['missing'], 3000)
      await page.screenshot({ path: path.join(SHOTS, 'c1-offline-restore.png') })
      check(s0 !== 'missing', 'C1 断网冷启动进笔记:不显示「当前库里没有这篇笔记」', `${s0} · 断掉的请求×${fake.hits.netDropped || 0}`)
      check(await treeHas(target2), `C1 断网时用树快照显示:树上有 ${target2}`)
      if (gone) {
        fake.remove(gone)
        try {
          await openFromTree(gone)
          const sg = await waitState(needleOf(gone), ['missing'], 3000)
          check(sg !== 'missing', `C1 断网时点快照里(云端已删的)${gone}:不判「没有这篇」`, sg)
        } catch (e) { fail(`C1 断网时点 ${gone}`, e.message) }
      }
      const treeBefore = fake.hits.tree200
      await netBack(true)
      // 不点任何东西:后台重连拉树 —— 删掉的那篇从树上消失
      let refetched = false
      for (let t = 0; t < 10000 && !refetched; t += 250) { refetched = fake.hits.tree200 > treeBefore; if (!refetched) await page.waitForTimeout(250) }
      check(refetched, 'C1 网络回来(online)不点任何东西:后台重新拉了树', `GET tree +${fake.hits.tree200 - treeBefore}`)
      if (gone) {
        let still = true
        for (let t = 0; t < 6000 && still; t += 500) { still = await rowOf(gone).count() > 0; if (still) await page.waitForTimeout(500) }
        check(!still, `C1 重连后树已刷新:云端删掉的 ${gone} 不在树上了`)
      }
      await openFromTree(target2)
      let s1 = await waitState(needleOf(target2), ['content'], 6000)
      if (s1 !== 'content') {
        const retry = page.locator('.mb-main button', { hasText: /重试/ })
        if (await retry.count()) { await tap(retry); s1 = await waitState(needleOf(target2), ['content'], 6000) }
      }
      await page.screenshot({ path: path.join(SHOTS, 'c1-back-online.png') })
      check(s1 === 'content', `C1 网络回来后 ${target2} 正文装入`, s1)

      // C2:没有快照,网络回来(online)自己打开
      await dropSnapshot()
      await coldStart('net')
      const s2 = await waitState(needleOf(target2), ['missing'], 3000)
      check(s2 !== 'missing', 'C2 无快照断网冷启动:不显示「当前库里没有这篇笔记」', s2)
      await drawerOpen()
      await netBack(true)
      const opened2 = await treeHas(target2, 10000)
      const s2b = await waitState(needleOf(target2), ['content'], 6000)
      await page.screenshot({ path: path.join(SHOTS, 'c2-back-online.png') })
      check(opened2, 'C2 无快照:网络回来(online)云端库自己打开,树上有笔记')
      check(s2b === 'content', `C2 无快照:库重开后正在看的 ${target2} 没被换掉`, s2b)

      // C3:没有快照,网络回来但没有 online 事件 —— 再进一次笔记 Space
      await dropSnapshot()
      await coldStart('net')
      await netBack(false)
      await page.waitForTimeout(1500)
      await leaveAmadeus()
      await enterAmadeus()
      const opened3 = await treeHas(target2, 8000)
      await page.screenshot({ path: path.join(SHOTS, 'c3-reenter.png') })
      check(opened3, 'C3 无快照、没有 online 事件:再进笔记 Space 云端库打开')

      // C4:网络挂住(不回不报错)冷启动 —— 快照不等请求超时
      const t4 = await coldStart('hang')
      const shown4 = await treeHas(target2, Math.max(0, 10000 - (Date.now() - t4)))
      const ms4 = Date.now() - t4
      await page.screenshot({ path: path.join(SHOTS, 'c4-hang.png') })
      check(shown4 && ms4 < 10000, 'C4 网络挂住冷启动:树快照 10 秒内上屏(请求超时是 30 秒)', `重载后 ${ms4}ms · 挂住的请求×${hung.length}`)
      await netBack(true)

      // C5:没有快照、首次打开挂在半路时网络回来(online 先到、挂住的请求随后才失败)—— online 不能被吞(Codex 评审 P2)
      await treeHas(target2, 6000) // 等 C4 那趟重连落定
      await dropSnapshot()
      await coldStart('hang')
      fake.limit.hang = false
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await page.waitForTimeout(500)
      releaseHung() // 挂住的请求这时才失败
      const opened5 = await treeHas(target2, 10000)
      await page.screenshot({ path: path.join(SHOTS, 'c5-online-while-pending.png') })
      check(opened5, 'C5 无快照、打开在途时网络回来:请求失败后自己补一次,云端库打开')
    } catch (e) { fail(`C ${target2}`, e.message) } finally { fake.limit.net = false; fake.limit.hang = false; releaseHung() }

    check(!(fake.hits.writes || []).length, '点开笔记没有往云端写任何文件', (fake.hits.writes || []).join(', '))
    if (pageErrors.length) console.log('页面异常:', pageErrors.slice(0, 5).join(' | '))
  } catch (e) {
    fail('台架', String(e && e.message || e))
  } finally {
    if (browser) await browser.close().catch(() => {})
    preview.kill()
    fake.close()
  }
  console.log(`截图: ${SHOTS}`)
  if (fails.length) { console.error(`❌ e2e:cloudnote${NEGATIVE ? '(负对照)' : ''} ${fails.length} 项失败`); process.exit(1) }
  console.log(`✅ e2e:cloudnote${NEGATIVE ? '(负对照)' : ''} —— 云端库点笔记:限流 / 断网中不判「没有这篇」,网络回来云端库自己重开`)
}

main()
