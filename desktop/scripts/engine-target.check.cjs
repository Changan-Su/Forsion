/**
 * 手机把「在哪运行」切到一台电脑(P1-K6 S2 = 设计文档「最小切片」)+ 会话按绑定路由(S4)的真浏览器台架 —— `npm run check:enginetarget`。
 *
 * 为什么要它:单测(appStore.target / agentRunService.target / backendService.target)各自钉住一段契约,
 * 但「手机渲染层 × 真 SSE 流 × hub 隧道前缀 × 离线续订 × 审批卡 × 切回本端」只有整条链一起跑才看得见;
 * 连接态提示 / 远端只读审批卡是观感类改动,DESIGN.md §8 要真实截图。
 *
 * 链路(全在本机,不碰生产):
 *   Playwright(390×844 触屏,zh-CN)→ mobile 的 dev 风味构建(vite preview,/api 代理到 ↓)
 *   → 假 hub(本文件):/api/auth/me、/api/units 名册、/api/units/<id>/proxy/engine/* 转给「那台电脑」的桩引擎,
 *      /api/units/<id>/proxy/unit/config|hostfile 给设备辅助面,/api/agent/* 转给「本端(云端)」的桩引擎;
 *      可切离线(断掉在途流 + 回 503 UNIT_OFFLINE)。两个桩引擎 = scripts/lib/stub-engine.cjs。
 *   焦点经 dev 构建的 window.__forsionEngineTargets 切(选择器 UI 归 K8);store 经 window.__forsionStore 读。
 *
 * 断言:切焦点 → 目录换成那台的、家目录取那台的,会话列表仍只列本端(S4 / R-17:不把那台的整张列表并进来);
 *      新会话建在那台(绑到那台)且是 host 执行、没有整对象 PUT;
 *      run 的 SSE 走隧道前缀;审批卡远端只读(无改命令框、无「总允许」)、批准打到那台;
 *      断线 → 连接态提示「不在线」、恢复后按 fromSeq 续订、不把消息标错;
 *      **空闲时**断线(没有在飞的 run,只有轮询撞上)→ 恢复后不点重试也回 ready、提示消失、带外消息照到(评审 F1);
 *      切回本端 → 列表回来;离开一台离线的电脑后不再经 hub 探它(评审 F2);
 *      调用方身份取不到(终局)→ 不自动重试,但提示条给「重试」,点了就连上(评审 F3);
 *      每条隧道请求都带 Bearer、不带 x-forsion-remote*、URL 不含 token=。
 *      **两台并存(S4)**:会话建在 A、焦点换到 B → 那条会话留在列表里、仍绑在 A;打开它批审批 / 跑完 / 再发一句全打 A,B 一条都收不到;
 *      焦点 B 上的空白新对话建在 B;B 断线不影响 A 上的会话。负对照:把 targetForSession 改回「恒 = 焦点」→ 这一段红。
 * 截图(自己看):已切到那台电脑的对话 / 远端只读审批卡 / 不在线提示 / 终局态的「重试」,落 SHOT_DIR 或临时目录。
 *
 * 用法:cd desktop && npm run check:enginetarget
 *   ENGINE_TARGET_DIST=<目录>  复用已有的 dev 风味构建(缺省在临时目录现构建,约 1 分钟)
 *   CHROMIUM_EXE=<路径>        指定 chromium
 */
const http = require('http')
const os = require('os')
const fs = require('fs')
const path = require('path')
const { spawn, spawnSync } = require('child_process')
const { chromium } = require('playwright-core')
const { startStubEngine } = require('./lib/stub-engine.cjs')

const GENESIS = path.resolve(__dirname, '../..')
const MOBILE = path.join(GENESIS, 'mobile')
// 避开 mobile 台架的 5274–5299;别的会话的 vite 可能占着 → ENGINE_TARGET_PORT 覆盖,占用时起跑前就报错(否则页面落到别人的服务上,只见 connState 等不到的假红)
const PORT = Number(process.env.ENGINE_TARGET_PORT) || 5303
const ORIGIN = `http://localhost:${PORT}`
const U = '7f0e8a52-1b2c-4d3e-8f40-5a6b7c8d9e0f'
const U2 = '3c9d1e2f-4a5b-4c6d-8e7f-90a1b2c3d4e5' // S4 两台并存:第二台电脑「Office PC」
const SHOT_DIR = process.env.SHOT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-enginetarget-'))
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const TOKEN = `${b64({ alg: 'none' })}.${b64({ userId: 'e2e-user' })}.sig`
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  for (const root of [path.join(os.homedir(), 'Library/Caches/ms-playwright'), path.join(os.homedir(), '.cache/ms-playwright')]) {
    if (!fs.existsSync(root)) continue
    for (const d of fs.readdirSync(root).filter((x) => x.startsWith('chromium-')).sort().reverse()) {
      for (const rel of [
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
        'chrome-linux/chrome', 'chrome-linux64/chrome',
      ]) { const e = path.join(root, d, rel); if (fs.existsSync(e)) return e }
    }
  }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE')
}

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  | ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── 两台桩引擎 + 假 hub ──
const now = new Date().toISOString()
const session = (id, title, extra = {}) => ({ id, title, created_at: now, updated_at: now, ...extra })

async function startWorld() {
  const archivedEmpty = ({ path: p, method, url }) => (p === '/agent/sessions' && method === 'GET' && url.searchParams.get('archived') === 'true' ? { sessions: [] } : undefined)
  const home = await startStubEngine({
    sessions: [session('home-1', '手机本端的会话')],
    models: [{ id: 'cloud-model', name: 'Cloud Model', provider: 'forsion', contextWindow: 128000 }],
    agents: [{ slug: 'xyra', name: 'Tangu' }],
    override: archivedEmpty,
  })
  const mac = await startStubEngine({
    sessions: [session('mac-1', 'Mac 上的会话', { project_path: '/Users/studio/Forsion/demo', project_name: 'demo' })],
    messages: [],
    models: [{ id: 'mac-model', name: 'Mac Model', provider: 'stub', contextWindow: 200000 }],
    agents: [{ slug: 'xyra', name: 'Tangu' }, { slug: 'mac-only', name: 'Mac Agent' }],
    sessionConfigs: { 'mac-1': { execMode: 'host', approvalMode: 'auto-edit', cwd: '/Users/studio/Forsion/demo' } },
    override: archivedEmpty,
  })

  // 第二台电脑(S4 两台并存):新会话 id 与 Mac 的错开(真引擎是 uuid,不会撞;桩的 s-new-N 会撞 → 先到先得的 conflict)
  let pcNew = 0
  const pc = await startStubEngine({
    sessions: [session('pc-1', 'PC 上的会话')],
    models: [{ id: 'pc-model', name: 'PC Model', provider: 'stub', contextWindow: 128000 }],
    agents: [{ slug: 'xyra', name: 'Tangu' }],
    override: (ctx) => {
      if (ctx.path === '/agent/sessions' && ctx.method === 'POST') return { session: session(`pc-new-${++pcNew}`, 'New Chat') }
      return archivedEmpty(ctx)
    },
  })

  // callerDown:模拟 K8 中继换不到调用方票(合成 503 CALLER_UNAVAILABLE,请求没到那台);终局态,渲染层不得自动重试
  // offline2:第二台单独断线(S4:一台断线不影响另一台上的会话)
  const hub = { offline: false, offline2: false, callerDown: false, seen: [], streams: new Set() }
  const unitPrefix = `/api/units/${U}/proxy`
  const unitPrefix2 = `/api/units/${U2}/proxy`
  const forward = (req, res, base, subPath) => {
    const target = new URL(subPath, base)
    const up = http.request(target, { method: req.method, headers: { 'content-type': req.headers['content-type'] || 'application/json', accept: req.headers.accept || '*/*', authorization: 'Bearer stub' } }, (r) => {
      res.writeHead(r.statusCode || 502, r.headers)
      if (!String(r.headers['content-type'] || '').includes('event-stream')) { r.pipe(res); return }
      // 事件流:桩引擎续订时不管 fromSeq 一律从头回放,这里按真引擎语义滤掉 seq ≤ fromSeq 的帧
      const fromSeq = Number(target.searchParams.get('fromSeq') || 0)
      let buf = ''
      r.on('data', (chunk) => {
        buf += String(chunk)
        const frames = buf.split('\n\n')
        buf = frames.pop() || ''
        for (const f of frames) {
          const m = /^data: (.*)$/m.exec(f)
          let seq = 0
          try { seq = m ? JSON.parse(m[1]).seq || 0 : 0 } catch { /* 心跳 */ }
          if (!seq || seq > fromSeq) res.write(`${f}\n\n`)
        }
      })
      r.on('end', () => res.end())
      const entry = { res, up: r, unit: base === pc.url ? 'B' : 'A' }
      hub.streams.add(entry)
      res.on('close', () => { hub.streams.delete(entry); r.destroy() })
    })
    up.on('error', () => { try { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ code: 'UNIT_DISCONNECTED' })) } catch { /* 已开写 */ } })
    req.pipe(up)
  }
  const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://hub')
    const p = u.pathname
    if (p.startsWith('/api/units/')) hub.seen.push({ method: req.method, url: req.url, headers: { ...req.headers }, at: Date.now(), offline: hub.offline, unit: p.startsWith(`/api/units/${U2}/`) ? 'B' : p.startsWith(`/api/units/${U}/`) ? 'A' : '?' })
    if (p === '/api/auth/me') return json(res, 200, { id: 'e2e-user', username: 'e2e', nickname: 'E2E' })
    if (p === '/api/units') return json(res, 200, { units: [
      { id: U, name: 'Studio Mac', kind: 'desktop', platform: 'darwin', online: !hub.offline, capsLive: true, caps: { engine: 'ready' } },
      { id: U2, name: 'Office PC', kind: 'desktop', platform: 'win32', online: !hub.offline2, capsLive: true, caps: { engine: 'ready' } },
    ] })
    if (p.startsWith(unitPrefix2)) {
      if (hub.offline2) return json(res, 503, { code: 'UNIT_OFFLINE', detail: 'Unit offline' })
      const rest = p.slice(unitPrefix2.length)
      if (rest === '/unit/config') return json(res, 200, { config: { homeDir: 'C:\\Users\\office', defaultWorkspaceDir: 'C:\\Users\\office\\Forsion' } })
      if (rest === '/engine' || rest.startsWith('/engine/')) return forward(req, res, pc.url, (rest.slice('/engine'.length) || '/') + u.search)
      return json(res, 403, { code: 'LOCAL_ONLY' })
    }
    if (p.startsWith('/api/units/') && !p.startsWith(`/api/units/${U}/`)) return json(res, 404, { code: 'UNIT_NOT_FOUND', detail: 'Unit not found' })
    if (p.startsWith(unitPrefix)) {
      if (hub.offline) return json(res, 503, { code: 'UNIT_OFFLINE', detail: 'Unit offline' })
      if (hub.callerDown && p.startsWith(`${unitPrefix}/engine`)) return json(res, 503, { code: 'CALLER_UNAVAILABLE', detail: 'Caller token unavailable' })
      const rest = p.slice(unitPrefix.length)
      if (rest === '/unit/config') return json(res, 200, { config: { homeDir: '/Users/studio', defaultWorkspaceDir: '/Users/studio/Forsion' } })
      if (rest === '/unit/hostfile') return json(res, 200, { mimeType: 'image/png', content: PNG_B64, size: 68 })
      if (rest === '/engine' || rest.startsWith('/engine/')) return forward(req, res, mac.url, (rest.slice('/engine'.length) || '/') + u.search)
      return json(res, 403, { code: 'LOCAL_ONLY' })
    }
    if (p === '/api/brain/inbox/broadcasts') return json(res, 200, { broadcasts: [] })
    if (p === '/api/token-quota/my') return json(res, 404, { detail: 'n/a' })
    if (p.startsWith('/api/agent/') || p === '/api/health') return forward(req, res, home.url, p.slice('/api'.length) + u.search)
    return json(res, 200, {})
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return {
    home, mac, pc, hub,
    url: `http://127.0.0.1:${server.address().port}`,
    setOffline(on) {
      hub.offline = on
      // 隧道断:hub 收掉在途的流(客户端看到的是非终态的断流 → 800ms 后续订 → 503 UNIT_OFFLINE → 暂停等恢复)
      if (on) for (const s of hub.streams) { if (s.unit === 'A') { try { s.res.end(); s.up.destroy() } catch { /* ignore */ } } }
    },
    setOffline2(on) {
      hub.offline2 = on
      if (on) for (const s of hub.streams) { if (s.unit === 'B') { try { s.res.end(); s.up.destroy() } catch { /* ignore */ } } }
    },
    close() { server.close(); home.close(); mac.close(); pc.close() },
  }
}

function buildDist() {
  const out = process.env.ENGINE_TARGET_DIST || path.join(os.tmpdir(), 'forsion-enginetarget-dist')
  if (process.env.ENGINE_TARGET_DIST && fs.existsSync(path.join(out, 'index.html'))) return out
  console.log(`… 构建 mobile(dev 风味,带 __forsionStore / __forsionEngineTargets)→ ${out}`)
  const r = spawnSync('npx', ['vite', 'build', '--mode', 'development', '--outDir', out, '--emptyOutDir'], {
    cwd: MOBILE, env: { ...process.env, NODE_ENV: 'development' }, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8',
  })
  if (r.status !== 0) throw new Error(`mobile 构建失败:\n${String(r.stderr).slice(-1500)}`)
  return out
}

const ping = () => new Promise((res) => {
  const req = http.get(`${ORIGIN}/`, (r) => { res(r.statusCode === 200); r.resume() })
  req.on('error', () => res(false)); req.setTimeout(1500, () => { req.destroy(); res(false) })
})

async function main() {
  if (await ping()) throw new Error(`端口 ${PORT} 已有服务在应答(多半是别的会话的 vite)—— 换一个:ENGINE_TARGET_PORT=<空闲端口> npm run check:enginetarget`)
  const dist = buildDist()
  const world = await startWorld()
  const preview = spawn('npx', ['vite', 'preview', '--outDir', dist, '--port', String(PORT), '--strictPort'], {
    cwd: MOBILE, env: { ...process.env, BACKEND_URL: world.url }, stdio: ['ignore', 'ignore', 'pipe'], detached: true,
  })
  let previewErr = ''
  preview.stderr.on('data', (d) => { previewErr += String(d) })
  const killPreview = () => { try { process.kill(-preview.pid, 'SIGTERM') } catch { try { preview.kill() } catch { /* 已退出 */ } } }
  let browser = null
  try {
    let up = false
    for (let i = 0; i < 60 && !up; i++) { await sleep(500); up = await ping() }
    if (!up) throw new Error(`vite preview 没起来(${PORT} 被占?)\n${previewErr.slice(-800)}`)

    browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-sandbox'] })
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'zh-CN' })
    await ctx.addInitScript((token) => {
      try {
        localStorage.setItem('forsion_token', token)
        localStorage.setItem('forsion_tangu_onboarding_done', '1')
        localStorage.setItem('forsion_tangu_onboarding_dismissed', '1')
        localStorage.setItem('tangu-locale', 'zh')
      } catch { /* ignore */ }
    }, TOKEN)
    const page = await ctx.newPage({ locale: 'zh-CN' })
    const pageErrors = []
    page.on('pageerror', (e) => pageErrors.push(e.message))
    await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.waitForSelector('.mb-shell', { timeout: 60_000 })
    await page.waitForFunction(() => window.__forsionStore?.getState().connState === 'ok', null, { timeout: 30_000 })
    const st = (fn) => page.evaluate(fn)
    /** 换焦点 / 重载会让手机停在主页;主页「就是一页」(10-11),输入框回车不再跳进对话视图(原来 E2 / E4 靠的就是这一下)。
     *  要看输入框顶上的提示条 → 点主页上的 Tangu 进对话视图。已经在对话视图里就不动。 */
    const openTanguChat = async () => {
      if (await page.$('.t2-target-health')) return
      const tile = page.locator('.hp-tile', { hasText: 'Tangu' }).first()
      if (await tile.count()) await tile.click().catch(() => {})
      await page.waitForSelector('.t2-target-health', { timeout: 10_000 }).catch(() => {})
    }

    // ── A. 起点:本端(云端)──
    const homeIds = await st(() => window.__forsionStore.getState().sessions.map((s) => s.id))
    check('起点:会话列表是本端的', JSON.stringify(homeIds) === '["home-1"]', JSON.stringify(homeIds))

    // ── B. 切到那台电脑 ──
    await page.evaluate((u) => window.__forsionEngineTargets.setFocusTarget({ kind: 'unit', unitId: u }, { name: 'Studio Mac' }), U)
    await page.waitForFunction(() => window.__forsionStore.getState().connState === 'ok', null, { timeout: 20_000 })
    await page.waitForFunction(() => window.__forsionStore.getState().agentDefs.some((a) => a.slug === 'mac-only'), null, { timeout: 10_000 }).catch(() => {})
    const b = await st(() => {
      const s = window.__forsionStore.getState()
      return { ids: s.sessions.map((x) => x.id), conn: s.connState, models: s.modelsResp?.models?.map((m) => m.id), agents: s.agentDefs.map((a) => a.slug), homeDir: s.homeDir, ws: s.defaultWsDir, health: window.__forsionEngineTargets.health() }
    })
    // S4(R-17):列表只拉本端,不把那台的整张列表并进 appStore.sessions(设备分组归 K7);焦点只管「新会话建在哪」。
    // P1-K7a 起手机侧栏的「我的电脑」分组会经隧道拉那台的列表(只进 deviceSessionsStore,打开哪条才注入哪条)—— 所以这里不再断言
    // 「没有 /engine/agent/sessions 请求」,只断言 appStore.sessions 里没有那台自己的会话(mac-1)。
    check('切焦点:会话列表仍只列本端(不并进那台的整张列表)', JSON.stringify(b.ids) === '["home-1"]', JSON.stringify(b.ids))
    check('切焦点:连上了,健康 ready', b.conn === 'ok' && b.health[`unit:${U}`]?.state === 'ready', `${b.conn} ${JSON.stringify(b.health)}`)
    check('切焦点:目录(模型 / Agent)是那台的', JSON.stringify(b.models) === '["mac-model"]' && b.agents.includes('mac-only'), `${JSON.stringify(b.models)} ${JSON.stringify(b.agents)}`)
    await page.waitForFunction(() => window.__forsionStore.getState().defaultWsDir === '/Users/studio/Forsion', null, { timeout: 10_000 }).catch(() => {})
    const prof = await st(() => ({ h: window.__forsionStore.getState().homeDir, w: window.__forsionStore.getState().defaultWsDir }))
    check('切焦点:家目录 / 默认工作区取那台的(/unit/config)', prof.h === '/Users/studio' && prof.w === '/Users/studio/Forsion', JSON.stringify(prof))

    // ── C. 新会话 + run + 审批(远端只读卡)──
    world.mac.script([
      { type: 'token', payload: { delta: '我先看一下目录。' } },
      { type: 'approval_request', payload: { approvalId: 'ap1', name: 'run_bash', arguments: JSON.stringify({ command: 'ls -la' }), preview: '$ ls -la', reason: { kind: 'mode', mode: 'auto-edit' }, remote: { via: 'tunnel' } } },
      { type: 'approval_result', payload: { approvalId: 'ap1', decision: 'approved' }, delay: 7000 },
      { type: 'token', payload: { delta: '\n目录里有 demo/。' }, delay: 400 },
      { type: 'done', payload: {} },
    ])
    const beforeRuns = world.mac.seen.runs.length
    // 真 UI 路径:主页输入框打字 + 回车 → 主页把整段动作交给 Tangu Space 的对话视图(setActiveSpace → openView('chat') → send)
    const ta = page.locator('.t2c-ta').first()
    await ta.click()
    await ta.fill('看看我的项目目录')
    await page.keyboard.press('Enter')
    const sent = Promise.resolve()
    await page.waitForFunction(() => document.querySelector('.approval-card'), null, { timeout: 20_000 }).catch(() => {})
    const newSid = await st(() => window.__forsionStore.getState().activeId)
    const created = world.mac.seen.runs.length > beforeRuns ? world.mac.seen.runs[world.mac.seen.runs.length - 1] : null
    check('新会话建在那台电脑、run 打到那台', !!created && created.sessionId === newSid, JSON.stringify(created && { sid: created.sessionId, newSid }))
    check('那台电脑的新会话 = host 执行,工作目录 = 那台的默认工作区', created?.agentConfig?.execMode === 'host' && created?.agentConfig?.cwd === '/Users/studio/Forsion', JSON.stringify(created?.agentConfig && { e: created.agentConfig.execMode, c: created.agentConfig.cwd }))
    check('建会话没有整对象 PUT(远端 deny-remote)', !world.hub.seen.some((r) => r.method === 'PUT'), world.hub.seen.filter((r) => r.method === 'PUT').map((r) => r.url).join(','))
    check('本端桩没收到 run(没有打错引擎)', world.home.seen.runs.length === 0, String(world.home.seen.runs.length))
    const bound = await page.evaluate((sid) => ({ loc: window.__forsionEngineTargets.locationOf(sid), tag: window.__forsionStore.getState().sessions.find((s) => s.id === sid)?.location }), newSid)
    check('新会话绑到那台电脑(路由真源),列表里的记录经 withLocation 打标', bound.loc?.kind === 'unit' && bound.loc.unitId === U && bound.tag?.kind === 'unit' && bound.tag.unitId === U, JSON.stringify(bound))
    const card = await page.evaluate(() => {
      const c = document.querySelector('.approval-card')
      if (!c) return null
      return { edit: !!c.querySelector('textarea.approval-edit, .approval-cmd-edit') /* 12-19 起命令块上的「改」= 可编辑 */, buttons: [...c.querySelectorAll('.approval-choices .cr-label')].map((x) => (x.textContent || '').trim()), readonly: !!c.querySelector('[data-remote-readonly]') }
    })
    check('审批卡远端只读:没有改命令框、没有「总允许」', !!card && !card.edit && card.buttons.length === 2 && card.readonly, JSON.stringify(card))
    await page.screenshot({ path: path.join(SHOT_DIR, 'enginetarget-approval.png') })
    await sleep(600) // 托盘换卡冷却(ApprovalTray ARM_MS = 350ms):冷却里的点击按设计不送
    const approveBtn = page.locator('.approval-card .approval-choices [data-choice="approve"]').first()
    if (await approveBtn.count()) await approveBtn.click()
    for (let i = 0; i < 30 && !world.mac.seen.approvals.length; i++) await sleep(100)
    const appr = world.mac.seen.approvals[0]
    check('批准打到那台电脑(不改参数)', !!appr && appr.approvalId === 'ap1' && appr.action === 'approve' && !appr.argsOverride, JSON.stringify(appr))
    await sent.catch(() => {})
    await page.waitForFunction((sid) => (window.__forsionStore.getState().messagesBySession[sid] || []).some((m) => m.role === 'assistant' && m.status === 'done'), newSid, { timeout: 20_000 }).catch(() => {})
    const done = await st(() => { const s = window.__forsionStore.getState(); return (s.messagesBySession[s.activeId] || []).filter((m) => m.role === 'assistant').map((m) => ({ st: m.status, c: m.content })) })
    check('run 在那台电脑上跑完(SSE 走隧道前缀)', done.some((m) => m.st === 'done' && /demo/.test(m.c)), JSON.stringify(done))
    await page.screenshot({ path: path.join(SHOT_DIR, 'enginetarget-chat.png') })

    // ── D. 断线 → 暂停 → 恢复续订 ──
    world.mac.script([
      { type: 'token', payload: { delta: '第一段。' } },
      { type: 'token', payload: { delta: '断线之后才到的第二段。' }, delay: 6000 },
      { type: 'done', payload: {} },
    ])
    const ta2 = page.locator('.t2c-ta').first()
    await ta2.click()
    await ta2.fill('再跑一个长任务')
    await page.keyboard.press('Enter')
    const sent2 = Promise.resolve()
    await page.waitForFunction(() => { const s = window.__forsionStore.getState(); return (s.messagesBySession[s.activeId] || []).some((m) => m.role === 'assistant' && /第一段/.test(m.content)) }, null, { timeout: 15_000 }).catch(() => {})
    world.setOffline(true)
    await page.waitForSelector('.t2-target-health[data-target-health="offline"]', { timeout: 15_000 }).catch(() => {})
    const notice = await page.evaluate(() => { const n = document.querySelector('.t2-target-health'); return n ? { state: n.getAttribute('data-target-health'), text: n.textContent } : null })
    check('断线:输入框顶上出「不在线,恢复后自动继续」提示', notice?.state === 'offline' && /Studio Mac/.test(notice.text || '') && /不在线/.test(notice.text || ''), JSON.stringify(notice))
    const midStatus = await st(() => { const s = window.__forsionStore.getState(); return (s.messagesBySession[s.activeId] || []).filter((m) => m.role === 'assistant').pop()?.status })
    check('断线期间消息不被标错(仍在 streaming)', midStatus === 'streaming', String(midStatus))
    // 首次对话的「成就达成」吐司恰好盖在输入框上沿:截图前藏掉它(只影响截图,不影响断言)
    await page.addStyleTag({ content: '.ach-toast{display:none!important}' })
    await page.screenshot({ path: path.join(SHOT_DIR, 'enginetarget-offline.png') })
    const box = await page.locator('.t2c-card').last().boundingBox().catch(() => null)
    if (box) await page.screenshot({ path: path.join(SHOT_DIR, 'enginetarget-offline-composer.png'), clip: { x: 0, y: Math.max(0, box.y - 12), width: 390, height: Math.min(844 - Math.max(0, box.y - 12), box.height + 24) } })

    await sleep(4000)
    world.setOffline(false)
    await page.waitForFunction(() => { const s = window.__forsionStore.getState(); return (s.messagesBySession[s.activeId] || []).some((m) => m.role === 'assistant' && /第二段/.test(m.content) && m.status === 'done') }, null, { timeout: 45_000 }).catch(() => {})
    await sent2.catch(() => {})
    const resumed = await st(() => { const s = window.__forsionStore.getState(); return (s.messagesBySession[s.activeId] || []).filter((m) => m.role === 'assistant').pop() })
    check('恢复后按 fromSeq 续订、跑完', resumed?.status === 'done' && /第一段/.test(resumed.content) && /第二段/.test(resumed.content), JSON.stringify(resumed && { st: resumed.status, c: resumed.content }))
    const evUrls = world.hub.seen.filter((r) => r.url.includes('/events?')).map((r) => r.url.replace(/^.*\/runs\//, ''))
    check('续订没有从 0 重来(fromSeq 前进)', evUrls.some((x) => /fromSeq=[1-9]/.test(x)), evUrls.join(' '))
    await page.waitForFunction(() => !document.querySelector('.t2-target-health'), null, { timeout: 10_000 }).catch(() => {})
    check('恢复后连接态提示消失', !(await page.$('.t2-target-health')))

    // ── D2. 空闲时断线(评审 F1)──
    // 上面那段恢复靠的是 SSE 暂停时挂着的等待者;这里没有在飞的 run,只有 12s 一次的轮询撞上 503 —— 原先健康写成离线后
    // 再没人探,轮询(不健康时暂停)永久停摆,「恢复后会自动继续」是假的,那台本机新打的消息也再不会到手机。
    await page.waitForFunction(() => { const s = window.__forsionStore.getState(); return !s.runningBySession[s.activeId] }, null, { timeout: 10_000 }).catch(() => {})
    world.setOffline(true)
    await page.waitForSelector('.t2-target-health[data-target-health="offline"]', { timeout: 35_000 }).catch(() => {})
    const idleOff = await st(() => ({ h: window.__forsionEngineTargets.health(), run: (() => { const s = window.__forsionStore.getState(); return !!s.runningBySession[s.activeId] })() }))
    check('空闲断线:没有在飞的 run,轮询撞上 → 出「不在线」提示', !idleOff.run && idleOff.h[`unit:${U}`]?.state === 'offline' && !!(await page.$('.t2-target-health[data-target-health="offline"]')), JSON.stringify(idleOff))
    world.setOffline(false)
    const idleBackAt = Date.now()
    await page.waitForFunction(() => !document.querySelector('.t2-target-health'), null, { timeout: 45_000 }).catch(() => {})
    const idleHealth = await st(() => window.__forsionEngineTargets.health())
    check('空闲断线恢复:不点重试、不发消息,健康自己回 ready、提示消失', !(await page.$('.t2-target-health')) && idleHealth[`unit:${U}`]?.state === 'ready', `${Math.round((Date.now() - idleBackAt) / 1000)}s ${JSON.stringify(idleHealth)}`)
    world.mac.state.messages.push({ id: 'oob-1', role: 'user', content: '在 Mac 本机打的一句', created_at: new Date().toISOString() })
    await page.waitForFunction(() => { const s = window.__forsionStore.getState(); return (s.messagesBySession[s.activeId] || []).some((m) => m.id === 'oob-1') }, null, { timeout: 30_000 }).catch(() => {})
    const oob = await st(() => { const s = window.__forsionStore.getState(); return (s.messagesBySession[s.activeId] || []).some((m) => m.id === 'oob-1') })
    const idlePolls = world.hub.seen.filter((r) => r.at > idleBackAt && /\/messages\?/.test(r.url)).length
    check('空闲断线恢复:轮询续上,那台本机新打的消息自己到手机', oob && idlePolls > 0, `oob=${oob} polls=${idlePolls}`)

    // ── E. 切回本端 ──
    await page.evaluate(() => window.__forsionEngineTargets.setFocusTarget({ kind: 'home' }))
    await page.waitForFunction(() => window.__forsionStore.getState().modelsResp?.models?.some((m) => m.id === 'cloud-model'), null, { timeout: 20_000 }).catch(() => {})
    const back = await st(() => ({ ids: window.__forsionStore.getState().sessions.map((s) => s.id), models: window.__forsionStore.getState().modelsResp?.models?.map((m) => m.id), focus: window.__forsionEngineTargets.focusRef() }))
    // S4:那台上建的会话留在列表里(已注入,仍绑在那台);本端的列表照旧
    check('切回本端:目录回到本端;列表 = 本端的 + 那台上建的那条(仍在)', JSON.stringify(back.models) === '["cloud-model"]' && back.focus.kind === 'home' && back.ids.includes('home-1') && back.ids.includes(newSid) && !back.ids.includes('mac-1'), JSON.stringify(back))
    const stillA = await page.evaluate((sid) => window.__forsionEngineTargets.locationOf(sid), newSid)
    check('焦点回本端后,那台上建的会话仍绑在那台(R-19:不跟焦点走)', stillA?.kind === 'unit' && stillA.unitId === U, JSON.stringify(stillA))

    // ── E2. 重启后的「在哪运行」+ 选了一台不在线的电脑(深色主题截图)──
    // 2026-10-14 改写:K7 之前这一段测「焦点落盘 → 开机恢复到那台;那台离线就停在离线态」。K7 U3(runLocationStore.ts 文件头)起
    // 每份新草稿对账一次:记住的是**亲手选的**那台且它此刻 ready → 过去;否则 → 本端。旧写法在 main 上红了 5 条(台架落后于语义,
    // 不是回退:那台离线时开机本来就该回本端)。现在:① 亲手选 + 在线 → 重载仍在那台;② 离线 → 重载回本端、记忆不丢;
    // ③ 离线态的提示 / 占位 / 自动恢复改由「选了一台此刻不在线的电脑」触发(同 E3 的造法)。
    await page.evaluate((u) => window.__forsionEngineTargets.setRunLocation({ kind: 'unit', unitId: u }, 'Studio Mac'), U)
    await page.waitForFunction(() => window.__forsionStore.getState().connState === 'ok', null, { timeout: 20_000 }).catch(() => {})
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.mb-shell', { timeout: 60_000 })
    await page.waitForFunction(() => window.__forsionEngineTargets?.focusRef().kind === 'unit' && window.__forsionStore.getState().connState === 'ok', null, { timeout: 30_000 }).catch(() => {})
    const restored = await st(() => window.__forsionEngineTargets.focusRef())
    check('重载后:亲手选过的那台在线 → 新对话仍在那台(K7 U3)', restored.kind === 'unit' && restored.unitId === U, JSON.stringify(restored))
    world.setOffline(true)
    await page.evaluate(() => { try { localStorage.setItem('forsion_theme', 'dark') } catch { /* ignore */ } })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.mb-shell', { timeout: 60_000 })
    await page.waitForFunction(() => window.__forsionEngineTargets?.focusRef().kind === 'home' && window.__forsionStore.getState().connState === 'ok', null, { timeout: 45_000 }).catch(() => {})
    const bootOffline = await st(() => ({
      focus: window.__forsionEngineTargets.focusRef(), conn: window.__forsionStore.getState().connState, notice: !!document.querySelector('.t2-target-health'),
      memory: Object.keys(localStorage).filter((k) => k.startsWith('forsion_run_location:')).map((k) => localStorage.getItem(k)),
    }))
    check('开机时记住的那台不在线:这份草稿回到本端、连得上、不挂不在线提示;记住的仍是那台(K7 U3)', bootOffline.focus.kind === 'home' && bootOffline.conn === 'ok' && !bootOffline.notice && bootOffline.memory.some((v) => String(v).toLowerCase().includes(U)), JSON.stringify(bootOffline))
    // S4:焦点那台连不上不妨碍本端会话 —— 列表照样拉;重载后绑定从落盘读回(那台上建的会话仍认那台)
    await page.waitForFunction(() => window.__forsionStore.getState().sessions.some((s) => s.id === 'home-1'), null, { timeout: 15_000 }).catch(() => {})
    const bootList = await page.evaluate((sid) => ({ ids: window.__forsionStore.getState().sessions.map((s) => s.id), loc: window.__forsionEngineTargets.locationOf(sid) }), newSid)
    check('开机时那台不在线:本端会话列表照样在;重载后那条会话的绑定从落盘读回', bootList.ids.includes('home-1') && bootList.loc?.kind === 'unit' && bootList.loc.unitId === U, JSON.stringify(bootList))
    // ③ 选了一台此刻不在线的电脑 → 连接失败 + 输入框顶上的不在线提示(新对话空态也挂着同一个输入框)
    await page.evaluate((u) => window.__forsionEngineTargets.setFocusTarget({ kind: 'unit', unitId: u }, { name: 'Studio Mac' }), U)
    await page.waitForFunction(() => window.__forsionStore.getState().connState === 'err', null, { timeout: 30_000 }).catch(() => {})
    const pickedOffline = await st(() => ({ conn: window.__forsionStore.getState().connState, msg: window.__forsionStore.getState().connMessage, h: window.__forsionEngineTargets.health() }))
    check('选了一台不在线的电脑:连接失败、健康 offline、给人话', pickedOffline.conn === 'err' && /不在线/.test(pickedOffline.msg) && Object.values(pickedOffline.h).some((x) => x.state === 'offline'), JSON.stringify(pickedOffline))
    // 主页输入框也说「等那台连上」(10-14 修:原来退回本端的「先在设置里连接后端」,与它头上写着「离线」的胶囊对不上)
    const homePh = await page.locator('.t2c-ta:visible').first().getAttribute('placeholder').catch(() => null)
    check('主页输入框占位同样说「等那台连上」', /Studio Mac/.test(homePh || ''), String(homePh))
    await openTanguChat()
    await page.addStyleTag({ content: '.ach-toast{display:none!important}' })
    await page.screenshot({ path: path.join(SHOT_DIR, 'enginetarget-offline-dark.png') })
    check('深色主题下同样出提示', !!(await page.$('.t2-target-health[data-target-health="offline"]')))
    const ph = await page.locator('.t2c-ta:visible').first().getAttribute('placeholder').catch(() => null)
    check('没连上时输入框占位说「等那台连上」(不是本端的「先在设置里连接后端」)', /Studio Mac/.test(ph || ''), String(ph))
    // 提示说了「恢复连接后会自动继续」:那台回来后必须**不点重试**就自己连上(健康探针退避 ≤ 30s)
    world.setOffline(false)
    await page.waitForFunction(() => { const s = window.__forsionStore.getState(); return s.connState === 'ok' && s.agentDefs.some((a) => a.slug === 'mac-only') }, null, { timeout: 45_000 }).catch(() => {})
    const healed = await st(() => ({ conn: window.__forsionStore.getState().connState, agents: window.__forsionStore.getState().agentDefs.map((a) => a.slug) }))
    check('那台回来后不点重试也自己连上(选时离线 → 自动恢复,目录拉到那台的)', healed.conn === 'ok' && healed.agents.includes('mac-only'), JSON.stringify(healed))
    await page.waitForFunction(() => !document.querySelector('.t2-target-health'), null, { timeout: 5_000 }).catch(() => {})
    check('自动恢复后连接态提示消失', !(await page.$('.t2-target-health')))
    await page.evaluate(() => { try { localStorage.setItem('forsion_theme', 'light') } catch { /* ignore */ } })
    await page.evaluate(() => window.__forsionEngineTargets.setFocusTarget({ kind: 'home' }))

    // ── E3. 离开一台离线的电脑后不再经 hub 探它(评审 F2)──
    // connect 失败时挂的等待者原先不带中止信号:切回本端后探针环照转(退避封顶 30s,回前台 / 联网再加探),手机开一夜 = 一夜空探。
    world.setOffline(true)
    await page.evaluate((u) => window.__forsionEngineTargets.setFocusTarget({ kind: 'unit', unitId: u }, { name: 'Studio Mac' }), U)
    await page.waitForFunction(() => window.__forsionStore.getState().connState === 'err', null, { timeout: 20_000 }).catch(() => {})
    await page.evaluate(() => window.__forsionEngineTargets.setFocusTarget({ kind: 'home' }))
    const leftAt = Date.now()
    await sleep(6500) // 越过 2s + 4s 两档退避
    const stray = world.hub.seen.filter((r) => r.at > leftAt && r.url.startsWith(`/api/units/${U}/`))
    const leftHealth = await st(() => window.__forsionEngineTargets.health())
    check('离开离线的那台:不再经 hub 探它,健康表不留旧的离线格', stray.length === 0 && !leftHealth[`unit:${U}`], `${stray.map((r) => r.url.replace(`/api/units/${U}/proxy`, '')).join(',')} ${JSON.stringify(leftHealth)}`)
    world.setOffline(false)

    // ── E4. 终局态(调用方身份取不到)不自动重试,但提示条给「重试」(评审 F3)──
    world.hub.callerDown = true
    await page.evaluate((u) => window.__forsionEngineTargets.setFocusTarget({ kind: 'unit', unitId: u }, { name: 'Studio Mac' }), U)
    await page.waitForFunction(() => window.__forsionStore.getState().connState === 'err', null, { timeout: 20_000 }).catch(() => {})
    await page.waitForSelector('.t2-target-health[data-target-health="caller-unavailable"]', { timeout: 8_000 }).catch(() => {})
    await openTanguChat() // 换焦点清了 activeId,移动端可能停在主页
    await page.waitForSelector('.t2-target-health[data-target-health="caller-unavailable"]', { timeout: 10_000 }).catch(() => {})
    const callerNotice = await page.evaluate(() => { const n = document.querySelector('.t2-target-health'); return n ? { state: n.getAttribute('data-target-health'), text: n.textContent, retry: !!n.querySelector('button') } : null })
    check('身份取不到:提示条说清楚、给「重试」', callerNotice?.state === 'caller-unavailable' && callerNotice.retry, JSON.stringify(callerNotice))
    await page.addStyleTag({ content: '.ach-toast{display:none!important}' })
    await page.screenshot({ path: path.join(SHOT_DIR, 'enginetarget-caller-retry.png') })
    const cbox = await page.locator('.t2c-card').last().boundingBox().catch(() => null)
    if (cbox) await page.screenshot({ path: path.join(SHOT_DIR, 'enginetarget-caller-retry-composer.png'), clip: { x: 0, y: Math.max(0, cbox.y - 12), width: 390, height: Math.min(844 - Math.max(0, cbox.y - 12), cbox.height + 24) } })
    world.hub.callerDown = false // 换票的抖动过去了
    const callerOkAt = Date.now()
    await sleep(4500)
    const autoTried = world.hub.seen.filter((r) => r.at > callerOkAt && r.url.startsWith(`/api/units/${U}/proxy/engine`)).length
    const stillErr = await st(() => window.__forsionStore.getState().connState)
    check('终局态不自动重试(R-32):恢复了也不自己打那台', autoTried === 0 && stillErr === 'err', `requests=${autoTried} conn=${stillErr}`)
    const retryBtn = page.locator('.t2-target-health button').first()
    if (await retryBtn.count()) await retryBtn.click()
    await page.waitForFunction(() => window.__forsionStore.getState().connState === 'ok', null, { timeout: 15_000 }).catch(() => {})
    await page.waitForFunction(() => !document.querySelector('.t2-target-health'), null, { timeout: 5_000 }).catch(() => {})
    const retried = await page.evaluate((u) => ({ conn: window.__forsionStore.getState().connState, h: window.__forsionEngineTargets.health()[`unit:${u}`]?.state }), U)
    check('点「重试」→ 连上、健康 ready、提示消失', retried.conn === 'ok' && retried.h === 'ready' && !(await page.$('.t2-target-health')), JSON.stringify(retried))
    await page.evaluate(() => window.__forsionEngineTargets.setFocusTarget({ kind: 'home' }))

    // ── G. 两台并存(S4):会话建在 A,焦点换到 B,那条会话的一切仍打 A ──
    // 负对照(实跑过):把 targets.ts 的 targetForSession 改回「恒 = 焦点」(S2 语义)重新构建 → 本段红。
    world.mac.script([
      { type: 'token', payload: { delta: 'A 上的活。' } },
      { type: 'approval_request', payload: { approvalId: 'apA', name: 'run_bash', arguments: JSON.stringify({ command: 'pwd' }), preview: '$ pwd', reason: { kind: 'mode', mode: 'auto-edit' }, remote: { via: 'tunnel' } } },
      { type: 'approval_result', payload: { approvalId: 'apA', decision: 'approved' }, delay: 12_000 },
      { type: 'token', payload: { delta: '\nA 跑完了。' }, delay: 300 },
      { type: 'done', payload: {} },
    ])
    await page.evaluate((u) => window.__forsionEngineTargets.setFocusTarget({ kind: 'unit', unitId: u }, { name: 'Studio Mac' }), U)
    await page.waitForFunction(() => window.__forsionStore.getState().connState === 'ok', null, { timeout: 20_000 }).catch(() => {})
    const macRunsBefore = world.mac.seen.runs.length
    const taA = page.locator('.t2c-ta').first()
    await taA.click()
    await taA.fill('在 A 上干活')
    await page.keyboard.press('Enter')
    await page.waitForFunction((n) => window.__forsionStore.getState().activeId && document.querySelector('.approval-card'), macRunsBefore, { timeout: 20_000 }).catch(() => {})
    const sidA = await st(() => window.__forsionStore.getState().activeId)
    const runA = world.mac.seen.runs[world.mac.seen.runs.length - 1]
    check('G:会话建在 A、run 打到 A', world.mac.seen.runs.length > macRunsBefore && runA?.sessionId === sidA, JSON.stringify({ sidA, runA: runA?.sessionId }))

    // 焦点换到 B:A 上的会话不被掐(SSE 仍挂着、run 仍在跑),留在列表里、仍绑 A
    // 亲手选 B(K7:只改焦点不算亲手选 —— 之后的新草稿会被对账拉回记住的 A,「焦点 B 上的空白新对话建在 B」那条就红)
    await page.evaluate((u) => window.__forsionEngineTargets.setRunLocation({ kind: 'unit', unitId: u }, 'Office PC'), U2)
    await page.waitForFunction(() => window.__forsionStore.getState().connState === 'ok' && window.__forsionStore.getState().modelsResp?.models?.some((m) => m.id === 'pc-model'), null, { timeout: 20_000 }).catch(() => {})
    const g2 = await page.evaluate((sid) => {
      const s = window.__forsionStore.getState()
      return { listed: s.sessions.some((x) => x.id === sid), running: !!s.runningBySession[sid], loc: window.__forsionEngineTargets.locationOf(sid), known: window.__forsionEngineTargets.known(), focus: window.__forsionEngineTargets.focusRef() }
    }, sidA)
    check('G:焦点换到 B → A 上的会话留在列表、仍绑 A、run 仍在跑(SSE 没掐)', g2.listed && g2.running && g2.loc?.unitId === U && g2.focus.unitId === U2, JSON.stringify(g2))
    check('G:已知目标 = home + 焦点 B + 有绑定会话的 A(R-20)', g2.known.includes('home') && g2.known.includes(`unit:${U2}`) && g2.known.includes(`unit:${U}`), JSON.stringify(g2.known))

    // 打开 A 上的会话,批审批 → 打到 A;B 一条都收不到;审批卡按会话判远端只读(不看焦点)
    await page.evaluate((sid) => window.__forsionStore.getState().setActiveId(sid), sidA)
    await page.waitForSelector('.approval-card', { timeout: 10_000 }).catch(() => {})
    const cardA = await page.evaluate(() => { const c = document.querySelector('.approval-card'); return c ? { edit: !!c.querySelector('textarea.approval-edit, .approval-cmd-edit') /* 12-19 起命令块上的「改」= 可编辑 */, readonly: !!c.querySelector('[data-remote-readonly]') } : null })
    check('G:A 上会话的审批卡远端只读(按会话的绑定判,焦点在 B 也一样)', !!cardA && !cardA.edit && cardA.readonly, JSON.stringify(cardA))
    await page.screenshot({ path: path.join(SHOT_DIR, 'enginetarget-two-targets.png') })
    await sleep(600)
    const approveA = page.locator('.approval-card .approval-choices [data-choice="approve"]').first()
    if (await approveA.count()) await approveA.click()
    else await page.evaluate((sid) => { const s = window.__forsionStore.getState(); const m = (s.messagesBySession[sid] || []).find((x) => x.approvals?.some((a) => a.approvalId === 'apA')); if (m) void s.decideApproval(m.id, 'apA', 'approve', undefined, sid) }, sidA)
    for (let i = 0; i < 40 && !world.mac.seen.approvals.some((a) => a.approvalId === 'apA'); i++) await sleep(100)
    check('G:焦点在 B 时批 A 上会话的审批 → 打到 A,B 一条都没收到', world.mac.seen.approvals.some((a) => a.approvalId === 'apA' && a.action === 'approve') && world.pc.seen.approvals.length === 0, JSON.stringify({ mac: world.mac.seen.approvals.map((a) => a.approvalId), pc: world.pc.seen.approvals.length }))
    await page.waitForFunction((sid) => (window.__forsionStore.getState().messagesBySession[sid] || []).some((m) => m.role === 'assistant' && m.status === 'done' && /A 跑完了/.test(m.content)), sidA, { timeout: 25_000 }).catch(() => {})
    const doneA = await page.evaluate((sid) => (window.__forsionStore.getState().messagesBySession[sid] || []).filter((m) => m.role === 'assistant').map((m) => ({ st: m.status, c: m.content })), sidA)
    check('G:A 上的 run 照常跑完(事件流一直走 A 的隧道)', doneA.some((m) => m.st === 'done' && /A 跑完了/.test(m.c)), JSON.stringify(doneA))

    // B 断线不影响 A 上的会话:在 A 的会话里再发一句 → 打 A
    world.setOffline2(true)
    world.mac.script([{ type: 'token', payload: { delta: 'B 断了,A 照常。' } }, { type: 'done', payload: {} }])
    const macRunsMid = world.mac.seen.runs.length
    const taA2 = page.locator('.t2c-ta').first()
    await taA2.click()
    await taA2.fill('B 断了还能在 A 上说话吗')
    await page.keyboard.press('Enter')
    await page.waitForFunction((sid) => (window.__forsionStore.getState().messagesBySession[sid] || []).some((m) => m.role === 'assistant' && /A 照常/.test(m.content) && m.status === 'done'), sidA, { timeout: 20_000 }).catch(() => {})
    const runA2 = world.mac.seen.runs[world.mac.seen.runs.length - 1]
    check('G:B 断线时 A 上的会话照常收发(第二个 run 打 A、B 没收到 run)', world.mac.seen.runs.length > macRunsMid && runA2?.sessionId === sidA && world.pc.seen.runs.length === 0, JSON.stringify({ runA2: runA2?.sessionId, pcRuns: world.pc.seen.runs.length }))
    world.setOffline2(false)

    // 焦点 B 上的空白新对话建在 B
    world.pc.script([{ type: 'token', payload: { delta: 'B 上的新会话。' } }, { type: 'done', payload: {} }])
    await page.evaluate(() => window.__forsionStore.getState().setActiveId(null))
    await page.waitForFunction(() => window.__forsionEngineTargets.health()[`unit:${'3c9d1e2f-4a5b-4c6d-8e7f-90a1b2c3d4e5'}`]?.state !== 'offline', null, { timeout: 20_000 }).catch(() => {})
    const taB = page.locator('.t2c-ta').first()
    await taB.click()
    await taB.fill('在 B 上开个新的')
    await page.keyboard.press('Enter')
    for (let i = 0; i < 100 && !world.pc.seen.runs.length; i++) await sleep(100)
    const sidB = await st(() => window.__forsionStore.getState().activeId)
    const locB = await page.evaluate((sid) => window.__forsionEngineTargets.locationOf(sid), sidB)
    check('G:焦点 B 上的空白新对话建在 B、run 打到 B', world.pc.seen.runs[0]?.sessionId === sidB && locB?.unitId === U2, JSON.stringify({ sidB, run: world.pc.seen.runs[0]?.sessionId, locB }))
    const leakedToB = world.hub.seen.filter((r) => r.unit === 'B' && r.url.includes(String(sidA)))
    check('G:B 从没收到 A 上那条会话的任何请求', leakedToB.length === 0, leakedToB.map((r) => `${r.method} ${r.url}`).slice(0, 3).join(','))
    await page.evaluate(() => window.__forsionEngineTargets.setFocusTarget({ kind: 'home' }))

    // ── F. 隧道请求的不变量 ──
    const tunnel = world.hub.seen.filter((r) => r.url.startsWith(`/api/units/${U}/proxy/`) || r.url.startsWith(`/api/units/${U2}/proxy/`))
    check('有隧道请求', tunnel.length > 10, String(tunnel.length))
    check('每条隧道请求都带 Bearer(forsion_token)', tunnel.every((r) => r.headers.authorization === `Bearer ${TOKEN}`), tunnel.filter((r) => r.headers.authorization !== `Bearer ${TOKEN}`).map((r) => r.url).slice(0, 3).join(','))
    check('不带 x-forsion-remote*(来源标记只许 unitWeb 盖,C1)', tunnel.every((r) => !Object.keys(r.headers).some((k) => k.startsWith('x-forsion-remote'))))
    check('URL 不含 token=(凭据只走头)', tunnel.every((r) => !/token=/.test(r.url)))
    check('设置 / 收件箱类没有进隧道', !tunnel.some((r) => /\/agent\/(inbox|channels|providers|hooks|approval-rules|plugins)/.test(r.url)), tunnel.filter((r) => /\/agent\/(inbox|channels|providers|hooks|approval-rules|plugins)/.test(r.url)).map((r) => r.url).join(','))
    check('页面无未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
    if (process.env.ENGINE_TARGET_DEBUG) for (const r of world.hub.seen) console.log(`  [hub] ${new Date(r.at).toISOString().slice(11, 23)} ${r.offline ? 'OFF' : 'on '} ${r.method} ${r.url.replace(`/api/units/${U}/proxy`, '')}`)
    console.log(`screenshots → ${SHOT_DIR}`)
  } finally {
    if (browser) await browser.close().catch(() => {})
    killPreview()
    world.close()
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => { console.error('✗', e?.stack || e); process.exit(1) })
