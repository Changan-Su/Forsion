#!/usr/bin/env node
/**
 * 收件箱「拓展提议」卡的真宿主检查(插件拓展第 3 期 C5,2026-12-11)。不进 check:addons,不改 market-addons.check.cjs。
 *
 * 链路全是真的:本机临时服务端(c4-bed,开关开着)× 本仓 tangu-agent 构建出来的 standalone 引擎(真 routes/inbox.ts 的 parseThread,
 * 不是 stub-engine)× 构建好的 desktop(外部模式连那个引擎)。
 * ⚠️ 两条信路:dev 构建会从 node_modules 播种内置的 Forsion Extend。它在跑时,收件箱里的官方信是云端那份(/brain/inbox/messages,
 * thread 原样),引擎拉下来的同一封被藏起来,卡由桌面的 addonProposalOf 核;卡的按钮走 cloudFetch,那也是 Extend 主进程半身给的。
 * 停用 Extend 时收件箱是引擎那份(经引擎 parseThread),但没有 cloudFetch,卡降级为普通消息。所以「引擎 parseThread → 带按钮的卡」
 * 在桌面上不存在,下面分开验:
 *   1. mori 给 demo-lin 的 Flashcards 提一个拓展(真 POST /market/proposals,带说明和自述的挂接)→ 服务端给 lin 发一封广播;
 *   2. P1 lin 的引擎拉广播:GET /agent/inbox 里那封的 thread 是 addon-proposal(引擎核过、重建的那份);
 *   3. P2–P4 lin 的桌面(中文,Extend 在跑)点开 → 卡:未经平台审核、谁提的 / 给哪个插件 / 拓展名 / 挂在哪里 → 点「推荐」→ 服务端 recommended;
 *      P2s 记下点开的是哪一份(看「点开即已读」落在引擎还是云端);
 *   4. P5–P6 kai 再提一个,lin 的桌面(英文)点开 →「婉拒」写一句话 → 服务端 declined、带那句话;
 *   5. P7 mori 的引擎 + 桌面(中文):收到「推荐了」那封 → 只读的提议人卡,没有推荐 / 婉拒 / 屏蔽;
 *   6. P8 lin 停用 Extend 的桌面:点开的是引擎那份,照普通消息显示,不挂卡。
 * 桌面和引擎连的云端经一层本机转发(holdProxy,原样转到台架):P2 / P7 点开信之前把那条提议的详情 GET 扣住,先核「详情回来之前卡只读」
 * (角色 unverified、只有「在商店里看」),再放行、等角色判出来(C5 复核:原来按 `role !== 'unverified'` 等,旧卡从首帧就按信给角色,也会过)。
 * `--off`(先 `node flag.mjs off`):lin 的新桌面拉到同样的信,卡不挂、按钮一个没有,信照普通消息显示。
 *
 * 环境变量:ADDONS_SERVER=http://127.0.0.1:<C4_API_PORT>  ADDONS_FIXTURES=<C4_STATE>(tokens.json / ids.json)
 *          [ADDONS_ENGINE=<tangu-agent 检出>,缺省 ../../tangu-agent;要先 npm run build]
 * 参数:--out=<目录>(截图与 result.json)[--app=<desktop 目录>,缺省本目录,要先 npm run build] [--off] [--keep]
 * --narrow 在 880 × 600 的深色主窗中检查长提议、作者回复和卡片末尾的按钮。
 * 真窗口要上锁:node <仓根>/.claude/hooks/devlock.cjs run --vehicle=e2e --what=addon-proposals --eta=6 -- npm run check:addon-proposals -- --out=…
 * 指向 *.forsion.net 的请求一律取消并列出。台架账号、令牌都是 c4-bed 种出来的夹具。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const net = require('net')
const http = require('http')
const { spawn } = require('child_process')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const arg = (name) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : null }
const OFF = process.argv.includes('--off')
const NARROW = process.argv.includes('--narrow')
const KEEP = process.argv.includes('--keep')
const OUT = path.resolve(arg('out') || path.join(os.tmpdir(), 'forsion-addon-proposals'))
const APP = path.resolve(arg('app') || path.join(__dirname, '..'))
const SERVER = (process.env.ADDONS_SERVER || '').replace(/\/+$/, '')
const FIXTURES = process.env.ADDONS_FIXTURES || ''
const ENGINE = path.resolve(process.env.ADDONS_ENGINE || path.join(__dirname, '..', '..', 'tangu-agent'))
const LOCAL_TOKEN = 'addon-proposals-local'
if (!SERVER || !FIXTURES) { console.error('要 ADDONS_SERVER 和 ADDONS_FIXTURES(c4-bed 的 C4_STATE)'); process.exit(2) }
if (/:3001\b/.test(SERVER)) { console.error('3001 是开发者自己的服务端,不用它'); process.exit(2) }
if (!fs.existsSync(path.join(APP, 'out/main/main.js'))) { console.error(`缺 ${APP}/out/main/main.js —— 先 npm run build`); process.exit(2) }
if (!fs.existsSync(path.join(ENGINE, 'dist/standalone/main.js'))) { console.error(`缺 ${ENGINE}/dist/standalone/main.js —— 先在 tangu-agent 里 npm run build`); process.exit(2) }
fs.mkdirSync(OUT, { recursive: true })
const T = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'tokens.json'), 'utf8'))
const IDS = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'ids.json'), 'utf8'))
const JSZip = require('jszip')

const results = []
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail: ok ? undefined : detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      ${String(detail || '').slice(0, 1500)}`}`) }
const waitFor = async (fn, timeout = 10000, step = 200) => { const end = Date.now() + timeout; while (Date.now() < end) { try { if (await fn()) return true } catch { /* 再等 */ } await new Promise((r) => setTimeout(r, step)) } return false }
const T0 = Date.now()
/** 每一步打个时间戳,卡住时看日志就知道停在哪。 */
const mark = (s) => console.log(`  [${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}`)
/** Playwright 的 evaluate / close 没有超时:页面里的 Promise 不落地就永远等着,这里给每个一个上限。 */
const within = (p, ms, label) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${label} 超过 ${ms}ms`)), ms) })]).finally(() => clearTimeout(t)) }
/** 起过的子进程(引擎、Electron);看门狗到点时全部 SIGKILL,不留孤儿。 */
const LIVE = new Set()
const WATCHDOG_MS = 6 * 60_000
setTimeout(() => {
  console.error(`看门狗:跑了 ${WATCHDOG_MS / 60_000} 分钟还没完,停掉自己起的进程`)
  for (const pid of LIVE) { try { process.kill(pid, 'SIGKILL') } catch { /* 已经停了 */ } }
  results.push({ name: '台架跑完', ok: false, detail: 'watchdog' })
  try { fs.writeFileSync(path.join(OUT, `result${OFF ? '-off' : ''}.json`), JSON.stringify({ watchdog: true, results }, null, 2)) } catch { /* 写不了就算了 */ }
  process.exit(1)
}, WATCHDOG_MS).unref()
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })

/** 桌面和引擎连的云端:开着那半经 holdProxy(main 里起),关着那半直连台架。 */
let CLOUD = SERVER
/** 原样转到台架的一层本机转发;`hold(id)` 之后那条提议的详情 GET(/api/market/proposals/<id>)先扣着,`release(id)` 才放行。
 *  扣着的那一下记 seen(卡真发了这个 GET)。WebSocket 升级照样转。 */
async function startHoldProxy() {
  const target = new URL(SERVER)
  const holds = new Map()
  const forward = (req, res) => {
    const up = http.request({ host: target.hostname, port: target.port, method: req.method, path: req.url, headers: { ...req.headers, host: target.host } }, (r) => { res.writeHead(r.statusCode || 502, r.headers); r.pipe(res) })
    up.on('error', () => { try { res.writeHead(502); res.end() } catch { /* 已经回过了 */ } })
    req.pipe(up)
  }
  const server = http.createServer((req, res) => {
    const m = /^(?:\/api)?\/market\/proposals\/([0-9a-f-]{36})$/.exec((req.url || '').split('?')[0])
    const h = req.method === 'GET' && m ? holds.get(m[1]) : null
    if (!h) return forward(req, res)
    h.seen++
    void h.wait.then(() => forward(req, res))
  })
  server.on('upgrade', (req, socket, head) => {
    const up = net.connect(Number(target.port), target.hostname, () => {
      const headers = Object.entries({ ...req.headers, host: target.host }).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => `${k}: ${x}`) : [`${k}: ${v}`]))
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`)
      if (head && head.length) up.write(head)
      socket.pipe(up).pipe(socket)
    })
    up.on('error', () => socket.destroy())
    socket.on('error', () => up.destroy())
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  mark(`云端转发 ${url} → ${SERVER}`)
  const release = (id) => { const h = holds.get(id); if (h) { holds.delete(id); h.release() } }
  return {
    url,
    hold(id) { let done; const wait = new Promise((r) => { done = r }); const h = { seen: 0, wait, release: done }; holds.set(id, h); return h },
    release,
    close: () => new Promise((resolve) => { for (const id of [...holds.keys()]) release(id); server.close(() => resolve()); server.closeAllConnections?.() }),
  }
}
/** 点开信之前扣住详情 GET:卡挂出来、GET 发到了以后读一眼卡(这一刻详情还没回来)、拍一张(`shotName`),再放行。回那一眼。 */
async function earlyCard(win, proxy, h, id, shotName) {
  await waitFor(async () => h.seen > 0 && !!(await readCard(win, id)), 10000)
  await win.waitForTimeout(600) // 让卡把手上能画的(信里的)都画完
  const early = await readCard(win, id)
  if (shotName) await shot(win, shotName, id, ['store']) // 放行之前拍:拍到的是详情回来之前那一帧
  proxy.release(id)
  return { seen: h.seen, card: early }
}

async function api(who, method, p, body) {
  const r = await fetch(`${SERVER}/api${p}`, { method, headers: { Authorization: `Bearer ${T[who].token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, json: await r.json().catch(() => null) }
}
/** 提一个拓展(真的 multipart);包名每次随机,重跑不撞「婉拒后 7 天才能再提」。 */
async function propose(who, name, message, hooks) {
  const id = `c5-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Math.random().toString(36).slice(2, 8)}`
  name += ' ' + id.slice(-6) // 同一个台架重跑时，按标题也能认出这一轮的信。
  const z = new JSZip()
  z.file('manifest.json', JSON.stringify({ id, name, version: '0.1.0', main: 'main.js', apiVersion: 2, extends: { id: 'flashcards' }, overlay: { commands: { [`${id}.open`]: { title: { zh: `打开${name}`, en: `Open ${name}` } } } } }, null, 2))
  z.file('main.js', `export default { /* ${id} */ }`)
  const fd = new FormData()
  for (const [k, v] of Object.entries({ publish: 'false', parents: JSON.stringify({ flashcards: IDS.flashcards }), message, hooks: JSON.stringify(hooks) })) fd.append(k, v)
  fd.append('zip', new Blob([await z.generateAsync({ type: 'nodebuffer' })], { type: 'application/zip' }), `${id}.zip`)
  const r = await fetch(`${SERVER}/api/market/proposals`, { method: 'POST', headers: { Authorization: `Bearer ${T[who].token}` }, body: fd })
  const j = await r.json().catch(() => null)
  if (!r.ok) throw new Error(`POST /market/proposals → ${r.status} ${JSON.stringify(j)}`)
  return { id: j.proposals[0].id, name, packageId: id }
}

/** 重跑前撤回夹具账号上一轮留下、还在等作者回复的提议(服务端每人每个插件最多 3 条 open,中断过的轮次会占满)。 */
async function withdrawOpen(who) {
  const mine = (await api(who, 'GET', '/market/mine/proposals?pageSize=100')).json?.items || []
  const open = mine.filter((p) => p.status === 'open' && p.parentId === IDS.flashcards)
  for (const p of open) await api(who, 'POST', `/market/proposals/${p.id}/withdraw`)
  if (open.length) mark(`${who}:撤回上一轮留下的 ${open.length} 条提议`)
}

/** 本仓构建的 standalone 引擎,登录成某个夹具账号(拉它的广播)。 */
async function startEngine(who) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `forsion-proposals-engine-${who}-`))
  const port = await freePort()
  const log = fs.openSync(path.join(OUT, `engine-${who}${OFF ? '-off' : ''}.log`), 'w')
  const child = spawn(process.execPath, [path.join(ENGINE, 'dist/standalone/main.js')], {
    cwd: ENGINE, stdio: ['ignore', log, log],
    env: { ...process.env, TANGU_HOME: home, TANGU_DATA_DIR: path.join(home, 'data'), TANGU_PORT: String(port), TANGU_HOST: '127.0.0.1', TANGU_LOCAL_TOKEN: LOCAL_TOKEN, TANGU_CLOUD_URL: CLOUD, TANGU_TOKEN: T[who].token, TANGU_SANDBOX: 'none' },
  })
  LIVE.add(child.pid); child.once('exit', () => LIVE.delete(child.pid))
  mark(`引擎(${who})pid ${child.pid} 端口 ${port}`)
  const url = `http://127.0.0.1:${port}`
  const call = async (method, p, body) => { const r = await fetch(url + p, { method, headers: { Authorization: `Bearer ${LOCAL_TOKEN}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json().catch(() => null) } }
  const up = await waitFor(async () => (await call('GET', '/agent/inbox/unread-count')).status === 200, 40000, 400)
  if (!up) throw new Error(`引擎没起来(${who}),看 ${OUT}/engine-${who}.log`)
  return { who, home, url, pid: child.pid, call, stop: () => new Promise((r) => { if (child.exitCode !== null) return r(); child.once('exit', () => r()); child.kill('SIGTERM'); setTimeout(() => { try { child.kill('SIGKILL') } catch { /* 已经停了 */ } r() }, 5000) }) }
}
/** 拉广播,直到引擎里有这条提议的那封(event 对得上)。回那封(引擎序列化后的原样)。 */
async function pulled(engine, proposalId, event) {
  let hit = null
  await waitFor(async () => {
    await engine.call('POST', '/agent/inbox/pull')
    const r = await engine.call('GET', '/agent/inbox?filter=all&limit=200')
    hit = (r.json?.messages || []).find((m) => m.thread && m.thread.kind === 'addon-proposal' && m.thread.proposalId === proposalId && m.thread.event === event)
    return !!hit
  }, 30000, 1000)
  return hit
}

/** 构建好的桌面,外部模式连 `engine`、账号登录成 `who`(cloudFetch 打台架)。 */
async function launchDesktop(engine, who, lang, { extendOff = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `forsion-proposals-desk-${who}-`))
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ cloudUrl: CLOUD, token: T[who].token }))
  const udDev = path.join(home, 'userdata-dev')
  fs.mkdirSync(udDev, { recursive: true })
  // extendOff = 用户在插件页停用了内置的 Forsion Extend(桌面配置 disabledBundles):没有云端收件箱通道,也没有 cloudFetch
  fs.writeFileSync(path.join(udDev, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: engine.url, token: LOCAL_TOKEN, pluginAddonsEnabled: true, ...(extendOff ? { disabledBundles: ['forsion-extend'] } : {}) }))
  const app = await electron.launch({
    args: [`--user-data-dir=${path.join(home, 'userdata')}`, `--lang=${lang}`, '--use-mock-keychain', APP],
    cwd: APP,
    env: { ...process.env, TANGU_HOME: home, TANGU_CLOUD_URL: CLOUD, TANGU_BACKEND_URL: engine.url, TANGU_HARNESS_QUIET: '1' },
  })
  const pid = app.process()?.pid
  if (pid) LIVE.add(pid)
  mark(`桌面(${who} ${lang})pid ${pid} 起来了`)
  await within(app.evaluate(({ session }) => {
    globalThis.c5Blocked = []
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['*://*.forsion.net/*', '*://forsion.net/*'] }, (d, cb) => { globalThis.c5Blocked.push(d.url); cb({ cancel: true }) })
  }), 10_000, '主进程挂拦截')
  const win = await app.firstWindow()
  const errors = []
  win.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  await win.waitForSelector('#root', { timeout: 40_000 })
  if (NARROW) {
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark' })
    const handle = await app.browserWindow(win)
    await handle.evaluate(w => w.setContentSize(880, 600))
    await handle.dispose()
    await win.setViewportSize({ width: 880, height: 600 })
    await win.evaluate(locale => {
      localStorage.setItem('tangu_locale', locale)
      localStorage.setItem('forsion_theme_pref', 'dark')
    }, lang.startsWith('en') ? 'en' : 'zh')
    await win.reload()
    const locale = lang.startsWith('en') ? 'en' : 'zh-CN'
    await win.locator(`html[data-mode="dark"][lang="${locale}"]`).waitFor({ state: 'attached' })
  }
  mark('#root 在了')
  const onboarded = await within(skipOnboarding(win), 40_000, '跳过引导')
  await win.waitForSelector('.dv-groupview', { timeout: 40_000 })
  const later = win.locator('.sync-setup-acts').getByRole('button', { name: /^(稍后|Later)$/ })
  await win.addLocatorHandler(later, () => later.click())
  const notice = win.locator('.terms-backdrop button.primary').first()
  await win.addLocatorHandler(notice, () => notice.click())
  await win.waitForTimeout(1500)
  mark(`主窗就绪(引导 ${onboarded ? '已跳过' : '没见到'})`)
  const close = async () => {
    const blocked = await within(app.evaluate(() => globalThis.c5Blocked), 5_000, '读拦截记录').catch(() => [])
    await within(app.close(), 15_000, '关桌面').catch(() => { if (pid) { try { process.kill(pid, 'SIGKILL') } catch { /* 已经停了 */ } } })
    if (pid) LIVE.delete(pid)
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
    mark(`桌面(${who})关了`)
    return blocked
  }
  return { app, win, home, errors, onboarded, close }
}
async function openInbox(win) {
  await within(win.evaluate(() => { const b = [...document.querySelectorAll('button.rb-space')].find((x) => /收件箱|inbox/i.test(x.getAttribute('aria-label') || x.getAttribute('title') || x.textContent || '')); if (b) b.click() }), 5_000, '点收件箱')
  await win.waitForTimeout(1200)
}
/** 收件箱里点开标题含 `text` 的那封(收着的组先摊开;没有就点「拉取新消息」)。 */
async function openLetter(win, text, shotName) {
  // 速览和完整阅读器都显示提议卡。铃铛小窗点开后再展开，只认完整阅读器里的标题。
  const list = win.locator('.act-pop:visible, .act-side:visible, .lcl-preview .act-list:visible').first()
  const bell = win.locator('button[data-activity]:visible').first()
  if (!await list.isVisible() && await bell.isVisible()) {
    await bell.click({ timeout: 10000 })
    await list.waitFor({ timeout: 10000 })
  }
  if (await list.isVisible()) {
    try {
      const item = list.locator('button.act-item:visible', { hasText: text }).first()
      await item.waitFor({ timeout: 12000 })
      const popup = await item.evaluate(el => !!el.closest('.act-pop'))
      await item.click({ timeout: 5000 })
      if (popup) {
        const peek = win.locator('.act-pop .act-peek')
        await peek.locator('[data-peek-expand]').click({ timeout: 5000 })
        await peek.waitFor({ state: 'hidden', timeout: 5000 })
      }
      await win.locator('.act-reader .ibx-reader-title:visible', { hasText: text }).first().waitFor({ timeout: 7000 })
      return true
    } catch (error) {
      await win.screenshot({ path: path.join(OUT, shotName + '-not-found.png') })
      throw error
    }
  }
  await openInbox(win)
  mark(`收件箱开了,找「${text}」`)
  // 每次点击都给短超时:Playwright 缺省 30 秒,一个点不动的「查看更多」× 20 次就是十分钟(12-11 卡过两轮)
  const CLICK = { timeout: 1500 }
  for (let i = 0; i < 6; i++) {
    for (let k = 0; k < 20; k++) {
      const shut = win.locator('.t2sw-plug-list .t2sw-plug-ghead[aria-expanded="false"], .t2sw-plug-list .t2s-viewmore').first()
      if (!(await shut.count())) break
      if (!(await shut.click(CLICK).then(() => true, () => false))) break
      await win.waitForTimeout(80)
    }
    const row = win.locator('.t2sw-plug-list .t2s-srow', { hasText: text }).first()
    if (await row.count()) {
      await row.click(CLICK).catch(() => {})
      if (await waitFor(async () => (await win.locator('.ibx-reader-title', { hasText: text }).count()) > 0, 3000, 150)) { mark('信点开了'); return true }
    }
    const pull = win.locator('button', { hasText: /拉取新消息|Check for new/ }).first()
    if (await pull.count()) await pull.click(CLICK).catch(() => {})
    await win.waitForTimeout(1200)
  }
  // 没找到:把列表里看得见的标题和组头状态打出来、整窗截一张,再判失败
  const seen = await within(win.evaluate(() => ({
    rows: [...document.querySelectorAll('.t2sw-plug-list .t2s-srow')].map((r) => (r.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80)),
    heads: [...document.querySelectorAll('.t2sw-plug-list .t2sw-plug-ghead')].map((h) => `${(h.textContent || '').trim().slice(0, 30)}:${h.getAttribute('aria-expanded')}`),
    more: document.querySelectorAll('.t2sw-plug-list .t2s-viewmore').length,
  })), 5_000, '列信').catch((e) => ({ error: String(e.message || e) }))
  mark(`没找到「${text}」:${JSON.stringify(seen)}`)
  await win.screenshot({ path: path.join(OUT, `${shotName || 'letter'}-not-found.png`) }).catch(() => {})
  return false
}
/** 点开的是哪一份:引擎那份(经引擎 parseThread)还是云端那份(Extend 接管收件箱时,经桌面自己的解析)。
 *  不改产品代码,看「点开即已读」落在了哪边:引擎 GET /agent/inbox 里那封的 read_at,或服务端 /brain/inbox/messages 里那封的 read_at。 */
async function letterSource(engine, who, proposalId, event) {
  // 按云端那份认这封(thread 原样带 proposalId / event),不靠引擎核出来的 thread —— 负对照里引擎不认这种 thread 时照样判得出
  // 引擎那份 read_by = 'cloud' 是从云端那份抄回来的已读(/agent/inbox/mirror),不算「点开的是引擎那份」
  const threadOf = (m) => { try { return typeof m.thread === 'string' ? JSON.parse(m.thread) : m.thread } catch { return null } }
  let out = { engine: null, engineReadBy: null, cloud: null }
  await waitFor(async () => {
    const c = ((await api(who, 'GET', '/brain/inbox/messages?filter=all')).json?.messages || []).find((m) => { const t = threadOf(m); return t?.proposalId === proposalId && t?.event === event })
    const e = c ? ((await engine.call('GET', '/agent/inbox?filter=all&limit=200')).json?.messages || []).find((m) => m.origin_broadcast_id === c.origin_broadcast_id) : null
    out = { engine: e ? !!e.read_at && e.read_by !== 'cloud' : null, engineReadBy: e ? e.read_by : null, cloud: c ? !!c.read_at : null, cloudThreadType: c ? typeof c.thread : null }
    return out.engine || out.cloud
  }, 6000, 500)
  return { ...out, source: out.cloud && !out.engine ? 'cloud' : out.engine && !out.cloud ? 'engine' : out.engine && out.cloud ? 'both' : 'unknown' }
}
const readCard = (win, id) => within(win.evaluate((id) => {
  const c = document.querySelector(`[data-addon-proposal="${id}"]`)
  if (!c) return null
  return {
    role: c.getAttribute('data-proposal-role'), status: c.getAttribute('data-proposal-status'),
    unreviewed: (c.querySelector('[data-proposal-unreviewed]')?.textContent || '').trim(),
    hooks: (c.querySelector('[data-proposal-hooks]')?.textContent || '').trim(),
    decision: (c.querySelector('[data-proposal-decision]')?.textContent || '').trim(),
    note: c.querySelector('.ibx-prop-note')?.innerText.trim(),
    text: (c.textContent || '').replace(/\s+/g, ' ').trim(),
    actions: [...c.querySelectorAll('[data-proposal-action]')].map((b) => b.getAttribute('data-proposal-action')),
  }
}, id), 5_000, '读卡')
const authorActions = ['recommend', 'plan', 'decline', 'store', 'block']
const shot = async (win, name, id, expected = authorActions) => {
  if (NARROW && id) {
    const card = win.locator(`.ibx-reader-wrap:visible [data-addon-proposal="${id}"]`)
    await card.waitFor({ timeout: 5000 })
    const size = await card.evaluate((el, expected) => {
      const reader = el.closest('.ibx-reader-wrap')
      const { left, right, width } = el.getBoundingClientRect()
      const actions = [...el.querySelectorAll('.t2-taskcard-actions button')]
      const key = button => button.dataset.proposalAction || 'cancel'
      const missing = expected.filter(k => !actions.some(button => key(button) === k))
      // 元素仍在 DOM 里并不保证可见。逐个滚到可见范围，再检查文字完整性和按钮中心。
      const clipped = []
      for (const item of [...el.querySelectorAll('.ibx-prop-msg, .ibx-prop-note'), ...actions]) {
        item.scrollIntoView({ block: 'center', behavior: 'instant' })
        const r = item.getBoundingClientRect()
        if (!item.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || !r.width || !r.height
          || r.left < left - 1 || r.right > right + 1 || item.scrollWidth > item.clientWidth + 1 || item.scrollHeight > item.clientHeight + 1
          || !item.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) {
          clipped.push(item.tagName === 'BUTTON' ? key(item) : item.className)
        }
      }
      actions.at(-1)?.scrollIntoView({ block: 'end', behavior: 'instant' })
      return { width, reader: reader.clientWidth, scale: devicePixelRatio, missing, clipped,
        fits: innerWidth === 880 && innerHeight === 600 && reader.scrollWidth <= reader.clientWidth + 1 && el.scrollWidth <= el.clientWidth + 1 }
    }, expected)
    mark(`${name} ${JSON.stringify(size)}`)
    check(name + ' 窄窗能读完提议并看到全部操作', size.fits && !size.missing.length && !size.clipped.length, JSON.stringify(size))
    await win.screenshot({ path: path.join(OUT, name + '-bottom.png'), animations: 'disabled' })
    await card.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
    await win.screenshot({ path: path.join(OUT, name + '.png'), animations: 'disabled' })
    return
  }
  const el = win.locator('.ibx-reader-wrap').first()
  await (await el.count() ? el : win).screenshot({ path: path.join(OUT, `${name}.png`) }).catch(() => {})
}
const anyCard = (win) => within(win.evaluate(() => ({ cards: document.querySelectorAll('[data-addon-proposal]').length, actions: document.querySelectorAll('[data-proposal-action]').length })), 5_000, '数卡')
const pluginIds = (win) => within(win.evaluate(async () => (await window.amadeus.listPlugins()).map((p) => p.id)), 10_000, '列插件').catch((e) => { mark(String(e.message || e)); return null })

async function main() {
  const report = { server: SERVER, app: APP, engine: ENGINE, off: OFF, steps: {} }
  const engines = []
  const feat = await fetch(`${SERVER}/api/features`).then((r) => r.json()).catch(() => ({}))
  let proxy = null
  try {
    if (OFF) {
      check('PO0 台架开关关着(/features 不报 market_addons)', feat.market_addons !== true, JSON.stringify(feat))
      const lin = await startEngine('lin'); engines.push(lin)
      const rows = await (async () => { await lin.call('POST', '/agent/inbox/pull'); return (await lin.call('GET', '/agent/inbox?filter=all&limit=200')).json?.messages || [] })()
      const letter = rows.find((m) => m.thread && m.thread.kind === 'addon-proposal')
      report.steps.off = { letters: rows.length, letter: letter && { title: letter.title, thread: letter.thread.kind } }
      check('PO1 引擎照样拉到提议信、thread 照样核出来(开关是桌面那头的事)', !!letter, JSON.stringify(report.steps.off))
      if (letter) {
        const d = await launchDesktop(lin, 'lin', 'zh-CN')
        try {
          const opened = await openLetter(d.win, letter.title.slice(0, 18), 'off')
          await d.win.waitForTimeout(2500)
          const c = await anyCard(d.win)
          const body = await within(d.win.evaluate(() => (document.querySelector('.ibx-reader-body')?.textContent || '').trim().slice(0, 200)), 5_000, '读正文')
          report.steps.off.desktop = { opened, ...c, body, plugins: await pluginIds(d.win) }
          await shot(d.win, 'off-zh-letter')
          check('PO2 服务端开关关着:信照普通消息显示(标题、正文都在),不挂卡、一个按钮都没有', opened && c.cards === 0 && c.actions === 0 && body.length > 0, JSON.stringify(report.steps.off.desktop))
        } finally { report.steps.off.blocked = await d.close() }
      }
      return report
    }
    check('P0 台架开关开着', feat.market_addons === true, JSON.stringify(feat))
    proxy = await startHoldProxy()
    CLOUD = proxy.url
    for (const who of ['mori', 'kai']) await withdrawOpen(who)
    // 1. mori 提一个(说明 + 自述的挂接)
    const extra = NARROW ? ' GroupCardsByCategoryAndUpdateAllTagsInSelectedReviewSessionsWithOneClick.' : ''
    const p1 = await propose('mori', 'Anki 同步', '把复习结果同步到 Anki。\n只读复习记录，不改你的卡片。' + extra, [{ kind: 'command', id: 'flashcards-from-note', where: 'after' }, { text: 'Listens to the review-finished event' }])
    report.steps.p1 = p1
    const lin = await startEngine('lin'); engines.push(lin)
    const e1 = await pulled(lin, p1.id, 'created')
    report.steps.engine = e1 && { title: e1.title, sender_kind: e1.sender_kind, thread: e1.thread }
    check('P1 真引擎拉到广播:GET /agent/inbox 里那封的 thread 是 addon-proposal(引擎核过、按服务端形状重建;未审核、event created、提议人 mori)',
      !!e1 && e1.sender_kind === 'server' && e1.thread.reviewed === false && e1.thread.proposer.name && e1.thread.parent.id === IDS.flashcards && e1.thread.addon.name === p1.name
        && Array.isArray(e1.thread.hooks.reported?.items) && e1.thread.hooks.reported.items.length === 2, JSON.stringify(report.steps.engine))
    // 2. lin 的桌面(中文):点开 → 卡 → 推荐
    {
      const d = await launchDesktop(lin, 'lin', 'zh-CN')
      const s = report.steps.authorZh = {}
      try {
        s.plugins = await pluginIds(d.win)
        mark(`插件:${JSON.stringify(s.plugins)}`)
        const held = proxy.hold(p1.id) // 详情 GET 先扣着:看详情回来之前卡是不是只读(C5 复核)
        s.opened = await openLetter(d.win, p1.name, 'author-zh') // 不看 e1:Extend 在跑时信是云端那份,和引擎核没核过无关
        s.early = await earlyCard(d.win, proxy, held, p1.id, 'card-zh-author-before-detail')
        check('P2a 详情回来之前:卡挂着、只读 —— 角色还没判(unverified)、只有「在商店里看」(旧卡首帧就按信给作者角色和全部按钮,这条红)',
          s.early.seen > 0 && !!s.early.card && s.early.card.role === 'unverified' && JSON.stringify(s.early.card.actions) === JSON.stringify(['store']), JSON.stringify(s.early))
        await waitFor(async () => { const c = await readCard(d.win, p1.id); return !!c && c.role !== 'unverified' }, 10000) // 角色按鉴权后的详情 + 本机账号判出来才算挂好(Codex 12-12)
        await d.win.waitForTimeout(800)
        s.card = await readCard(d.win, p1.id)
        s.from = await letterSource(lin, 'lin', p1.id, 'created')
        mark(`点开的是:${JSON.stringify(s.from)}`)
        await shot(d.win, 'card-zh-author', p1.id)
        // dev 构建从 node_modules 播种内置的 Forsion Extend,它在跑时收件箱里的官方信是云端那份(/brain/inbox/messages,
        // thread 原样),引擎拉下来的同一封被藏起来 —— 这张卡由桌面自己的 addonProposalOf 核,不经引擎 parseThread。
        check('P2 lin 的桌面(中文,内置 Extend 在跑):卡挂上 —— 作者那一侧、醒目的「未经平台审核」、谁提的 / 给哪个插件 / 拓展名、挂在哪里、提议人的话;有推荐 / 做进下一版 / 婉拒 / 在商店里看 / 不再收此人的提议',
          !!s.card && s.card.role === 'author' && s.card.status === 'open' && s.card.unreviewed === '未经平台审核' && s.card.text.includes(p1.name) && s.card.text.includes('给「')
            && /叠在 flashcards 上/.test(s.card.hooks) && /改写命令/.test(s.card.hooks) && /提议人自述 2 处/.test(s.card.hooks) && s.card.text.includes('只读复习记录')
            && authorActions.every((a) => s.card.actions.includes(a)), JSON.stringify(s))
        check('P2s Extend 在跑时点开的是云端那份(引擎那份没被直接读),所以上面这张卡不经引擎 parseThread —— 引擎那一侧看 P1 / P8',
          (s.plugins || []).includes('forsion-extend') && s.from?.source === 'cloud', JSON.stringify({ plugins: s.plugins, from: s.from }))
        await d.win.locator(`[data-addon-proposal="${p1.id}"] [data-proposal-action="recommend"]`).click()
        await waitFor(async () => (await readCard(d.win, p1.id))?.status === 'recommended', 10000)
        s.after = await readCard(d.win, p1.id)
        s.server = (await api('lin', 'GET', `/market/proposals/${p1.id}`)).json
        await shot(d.win, 'card-zh-author-recommended', p1.id)
        check('P3 点「推荐」→ 卡上变「作者推荐」、推荐那颗按下了;服务端那条提议是 recommended', s.after?.status === 'recommended' && s.server?.status === 'recommended', JSON.stringify({ after: s.after, server: s.server && { status: s.server.status } }))
        check('P4 主窗没有页面错误', d.errors.length === 0, d.errors.join('\n'))
      } finally { s.blocked = await d.close() }
    }
    // 3. kai 再提一个,lin 的桌面(英文)婉拒
    const p2 = await propose('kai', 'Deck colors', 'Colour each deck differently.' + extra, [{ kind: 'view', id: 'deck-list' }])
    const reply = 'Colours are coming in the next theme update.' + extra
    report.steps.p2 = p2
    const e2 = await pulled(lin, p2.id, 'created')
    {
      const d = await launchDesktop(lin, 'lin', 'en-US')
      const s = report.steps.authorEn = {}
      try {
        s.opened = await openLetter(d.win, p2.name, 'author-en')
        await waitFor(async () => { const c = await readCard(d.win, p2.id); return !!c && c.role !== 'unverified' }, 10000) // 角色按鉴权后的详情 + 本机账号判出来才算挂好(Codex 12-12)
        await d.win.waitForTimeout(800)
        s.card = await readCard(d.win, p2.id)
        await shot(d.win, 'card-en-author', p2.id)
        check('P5 英文界面:卡上的字都是英文(拓展名、提议人的话照原样)', !!s.card && s.card.unreviewed === 'Not reviewed by Forsion' && /proposed an add-on for/.test(s.card.text) && !/[一-鿿]/.test(s.card.text.replace(/Flashcards|闪卡/g, '')), JSON.stringify(s.card))
        await d.win.locator(`[data-addon-proposal="${p2.id}"] [data-proposal-action="decline"]`).click()
        await d.win.locator(`[data-addon-proposal="${p2.id}"] [data-proposal-note]`).fill(reply)
        await shot(d.win, 'card-en-author-declining', p2.id, ['decline-send', 'cancel', 'store', 'block'])
        await d.win.locator(`[data-addon-proposal="${p2.id}"] [data-proposal-action="decline-send"]`).click()
        await waitFor(async () => (await readCard(d.win, p2.id))?.status === 'declined', 10000)
        s.after = await readCard(d.win, p2.id)
        s.server = (await api('lin', 'GET', `/market/proposals/${p2.id}`)).json
        await shot(d.win, 'card-en-author-declined', p2.id)
        check('P6 婉拒写一句话 → 服务端 declined、带那句话;卡上显示作者的话', s.after?.status === 'declined' && s.server?.status === 'declined' && s.server?.statusNote === reply
          && s.after?.note === `Note from the author: ${reply}`, JSON.stringify({ after: s.after, server: s.server && { status: s.server.status, note: s.server.statusNote } }))
      } finally { s.blocked = await d.close() }
    }
    // 4. mori(提议人)的桌面:收到「推荐了」那封 → 只读卡
    {
      const mori = await startEngine('mori'); engines.push(mori)
      const e3 = await pulled(mori, p1.id, 'recommended')
      const d = await launchDesktop(mori, 'mori', 'zh-CN')
      const s = report.steps.proposer = { engine: e3 && { title: e3.title, event: e3.thread.event, status: e3.thread.status } }
      try {
        const held = proxy.hold(p1.id)
        s.opened = await openLetter(d.win, p1.name, 'proposer-zh')
        s.early = await earlyCard(d.win, proxy, held, p1.id, 'card-zh-proposer-before-detail')
        check('P7a 详情回来之前:提议人那封也只读、角色还没判(旧卡首帧就按信给提议人角色,这条红)',
          s.early.seen > 0 && !!s.early.card && s.early.card.role === 'unverified' && JSON.stringify(s.early.card.actions) === JSON.stringify(['store']), JSON.stringify(s.early))
        await waitFor(async () => { const c = await readCard(d.win, p1.id); return !!c && c.role !== 'unverified' }, 10000) // 角色按鉴权后的详情 + 本机账号判出来才算挂好(Codex 12-12)
        await d.win.waitForTimeout(800)
        s.card = await readCard(d.win, p1.id)
        await shot(d.win, 'card-zh-proposer', p1.id, ['store'])
        check('P7 提议人那封(推荐了):只读卡 —— 说作者推荐了它、有「在商店里看」,没有推荐 / 做进下一版 / 婉拒 / 屏蔽',
          !!s.card && s.card.role === 'proposer' && s.card.status === 'recommended' && s.card.decision === '作者推荐了它。' && JSON.stringify(s.card.actions) === JSON.stringify(['store']), JSON.stringify(s))
      } finally { s.blocked = await d.close() }
    }
    // 5. 引擎那份接到桌面:lin 停用了内置的 Extend(没有云端收件箱通道)→ 收件箱里是引擎那份(经引擎 parseThread 重建的 thread);
    //    这时也没有 cloudFetch(由 Extend 的主进程半身提供),卡的按钮一个都按不了,所以降级为普通消息 —— 不是挂卡。
    {
      const p3 = await propose('mori', '离线小记', '复习时顺手记一句。', [{ text: 'Adds a note field to the review view' }])
      const e4 = await pulled(lin, p3.id, 'created')
      const d = await launchDesktop(lin, 'lin', 'zh-CN', { extendOff: true })
      const s = report.steps.engineCopy = { engine: e4 && { title: e4.title, thread: e4.thread && { kind: e4.thread.kind, event: e4.thread.event } } }
      try {
        s.plugins = await pluginIds(d.win)
        s.cloudFetch = await within(d.win.evaluate(() => typeof window.tangu?.cloudFetch), 5_000, '看 cloudFetch').catch(() => 'error')
        s.opened = await openLetter(d.win, p3.name, 'engine-copy')
        await d.win.waitForTimeout(2500)
        s.cards = await anyCard(d.win)
        s.body = await within(d.win.evaluate(() => (document.querySelector('.ibx-reader-body')?.textContent || '').trim().slice(0, 200)), 5_000, '读正文').catch(() => '')
        s.from = await letterSource(lin, 'lin', p3.id, 'created')
        mark(`停用 Extend:${JSON.stringify({ plugins: s.plugins, cloudFetch: s.cloudFetch, from: s.from, cards: s.cards })}`)
        await shot(d.win, 'engine-copy-zh-letter')
        check('P8 停用 Extend 的桌面:信是引擎那份(经引擎 parseThread),标题正文照普通消息显示;没有 cloudFetch,不挂卡、一个按钮都没有',
          !!e4 && e4.thread?.kind === 'addon-proposal' && s.opened && s.from?.source === 'engine' && s.cloudFetch === 'undefined' && s.cards.cards === 0 && s.cards.actions === 0 && s.body.length > 0,
          JSON.stringify(s))
      } finally { s.blocked = await d.close() }
    }
    // 指向 *.forsion.net 的请求都被取消了(只列出,不判)
    report.blocked = [report.steps.authorZh?.blocked, report.steps.authorEn?.blocked, report.steps.proposer?.blocked].flat().filter(Boolean)
  } catch (e) {
    console.error(e && e.stack || e)
    check('台架跑完', false, String(e && e.message || e))
  } finally {
    for (const e of engines) { await e.stop(); if (!KEEP) fs.rmSync(e.home, { recursive: true, force: true }) }
    if (proxy) await proxy.close().catch(() => {})
    report.results = results
    fs.writeFileSync(path.join(OUT, `result${OFF ? '-off' : ''}.json`), JSON.stringify(report, null, 2))
  }
  return report
}

main().then(() => {
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} PASS → ${path.join(OUT, `result${OFF ? '-off' : ''}.json`)}`)
  process.exit(failed.length ? 1 : 0)
})
