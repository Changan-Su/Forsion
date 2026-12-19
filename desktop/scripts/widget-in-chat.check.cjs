#!/usr/bin/env node
/**
 * 小组件进聊天(方案 C 第一步,插件自绘组件 ctx.registerWidget)的真 Electron 检查,用小洛书的帖子组件当第一个真用例。
 * 起法同 luoshu-chat-card.check.cjs:真托管引擎 × 本检出的随包小洛书 × 本机假模型 × 隔离 TANGU_HOME(真 HOME 不换)。
 *
 * 假模型调七次 local_feed:0 帖子 A(带封面)· 1 帖子 B · 2–5 帖子 C–F · 6 回复 A;落库后把 5 的回执改成 4 的(同一参数)。
 *  W1 聊天挂载:5 张(call 0 1 2 3 5),call 4 被同参数的 call 5 顶掉、退回通用记录;第 6 张收成「还有 1 张」,点开画出;每张卡头下有去处一行
 *  W2 固定:A 放到主页 + 存到仪表盘、B 放到主页 → 主页摆放和「今天」仪表盘文件里存的是引用(组件 + 帖子 id),没有正文
 *  W3 重启应用:主页上 A、B 都在、读完;打开「今天」仪表盘,A 在、读完(固定的没有 call,是插件按参数重读画的)
 *  W4 删掉帖子 B(引擎回 missing):主页上 B 那张换成「原内容已删除」+「从这里拿掉」,摆放不动
 *  W5 停用小洛书:主页两张都是「插件没在运行」,摆放不丢;聊天退回通用记录;启用回来又画出
 *  W6 主页上那张「在小洛书中查看」→ 小洛书停在帖子 A(带目标打开 Space 的就地那条路)
 * 没覆盖:Space 锁在别的窗口时的跨窗定位(单测 openTargets.test.ts 覆盖,真窗口没跑)。
 *
 * 用法(cd desktop;先 npm run build,tangu-agent 里 npm run build):
 *   node <Forsion 仓根>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="widget in chat" --eta=6 -- npm run check:widget-chat
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const zlib = require('zlib')
const crypto = require('crypto')
const { DatabaseSync } = require('node:sqlite')
const electron = require('./lib/launch-electron.cjs')
const { boot, activeSpace, enterSpace, sleep, SPACE_NAMES } = require('./lib/uiux-electron.cjs')

const ROOT = path.join(__dirname, '..')
const SHOT_DIR = path.join(process.env.SHOT_DIR || path.join(os.tmpdir(), 'widget-in-chat-shots'), new Date().toISOString().replace(/[:.]/g, '-'))
const PROVIDER = 'stubcard'
const MODEL = 'card-model'
const SLUG = 'scout'
const PROBE = 'WIDGET-CHAT-PROBE'
const TITLE_A = '雨后的小路'
const TITLE_B = '一张待删的便签'
const SOURCE_A = `# ${TITLE_A}\n\n傍晚下过一场雨，路边的水洼映着路灯。\n\n走到桥头的时候，风把云吹开了一点，能看见两三颗星。\n\n回来的路上买了一袋橘子，剥开的时候手指都是凉的。\n\n明天想早一点出门，看看河面上的雾。\n\n顺手记下：伞要放回门口。\n\n#散步 #雨天`
const SOURCE_B = `# ${TITLE_B}\n\n这条稍后会被删除。`
const SOURCE_REPLY = '同感，雨后的空气很好闻。'
const callId = (n) => `call_luoshu_${n}`
/** 240×135 的渐变 PNG(帖子 A 的封面,缩略图那条路要有图可画)。 */
function coverPng(w = 240, h = 135) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = 90 + (x * 120) / w; raw[o + 1] = 120 + (y * 80) / h; raw[o + 2] = 170 }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  | ${String(detail).replace(/\s+/g, ' ').slice(0, 300)}` : ''}`)
}
async function until(fn, ms, every = 250) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn().catch(() => null)
    if (v) return v
    if (Date.now() > end) return null
    await sleep(every)
  }
}
const digest = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') } catch { return null } }

// ── 本机假模型 ──────────────────────────────────────────────────────────────
const fake = { requests: [], offered: false, results: [] }
const toolText = (m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => p?.text || '').join('') : '')
function nextStep(body) {
  const tools = (body.messages || []).filter((m) => m.role === 'tool').map(toolText)
  fake.results = tools
  const firstId = (tools[0] || '').match(/"id"\s*:\s*"([^"]+)"/)?.[1] || ''
  const steps = [
    { action: 'post', source: SOURCE_A, attachments: [{ ext: 'png', base64: coverPng().toString('base64') }] },
    { action: 'post', source: SOURCE_B },
    { action: 'post', source: '# 帖子 C\n\n第三条。' },
    { action: 'post', source: '# 帖子 D\n\n第四条。' },
    { action: 'post', source: '# 帖子 E\n\n第五条。' },
    { action: 'post', source: '# 帖子 F\n\n回执会被改成 E 的。' },
    { action: 'reply', target: firstId, source: SOURCE_REPLY },
  ]
  return steps[tools.length] ? { n: tools.length, args: steps[tools.length] } : null
}
const server = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => { raw += d })
  req.on('end', () => {
    let body = null
    try { body = raw ? JSON.parse(raw) : null } catch { body = null }
    const p = (req.url || '').split('?')[0]
    const json = (o, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
    if (req.method === 'GET' && /\/models$/.test(p)) return json({ object: 'list', data: [{ id: MODEL, object: 'model' }] })
    if (!(req.method === 'POST' && /\/chat\/completions$/.test(p))) return json({ error: { message: `stub: no route ${p}` } }, 404)
    // 只认本检查那条 run(用户话里带探针串);Muse 周期等后台 run 同样拿得到 local_feed,一律只回正文
    const mine = JSON.stringify(body?.messages || []).includes(PROBE)
    const offered = mine && (body?.tools || []).some((t) => t?.function?.name === 'local_feed')
    if (offered) fake.offered = true
    const step = offered ? nextStep(body) : null
    fake.requests.push({ mine, offered, step: step?.args.action || 'text' })
    const base = { id: `chatcmpl_${fake.requests.length}`, created: Math.floor(Date.now() / 1000), model: body?.model || MODEL }
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    const content = offered ? '已经发好了。' : 'OK'
    const call = step ? { index: 0, id: callId(step.n), type: 'function', function: { name: 'local_feed', arguments: JSON.stringify(step.args) } } : null
    if (!body?.stream) {
      const message = call ? { role: 'assistant', content: null, tool_calls: [{ id: call.id, type: 'function', function: call.function }] } : { role: 'assistant', content }
      return json({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: call ? 'tool_calls' : 'stop' }], usage })
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const chunk = (delta, finish = null, extra = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`)
    chunk({ role: 'assistant', content: '' })
    if (call) chunk({ tool_calls: [call] }, null)
    else chunk({ content })
    chunk({}, call ? 'tool_calls' : 'stop', { usage })
    res.write('data: [DONE]\n\n')
    res.end()
  })
})

// ── 引擎库:等结果落库、改写两条回执 ─────────────────────────────────────────
function findDb(home) {
  const out = []
  const walk = (d, depth = 0) => {
    if (depth > 4) return
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { if (!e.name.startsWith('userdata') && e.name !== 'node_modules' && e.name !== 'plugins') walk(p, depth + 1) }
      else if (/\.(db|sqlite)$/.test(e.name)) out.push(p)
    }
  }
  walk(home)
  for (const f of out) {
    try {
      const db = new DatabaseSync(f, { readOnly: true })
      const has = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='chat_messages'").get()
      db.close()
      if (has) return f
    } catch { /* 不是引擎库 */ }
  }
  return null
}
function sessionRows(dbFile, sid) {
  const db = new DatabaseSync(dbFile, { readOnly: true })
  try { return db.prepare('SELECT id, role, content, tool_calls, tool_results FROM chat_messages WHERE session_id = ?').all(sid) } finally { db.close() }
}
/** 把这次会话里所有等于 from 的字符串(回执原文)改成 to;返回改了几处。只动含该 callId 的行。 */
function rewriteReceipt(dbFile, sid, id, from, to) {
  const db = new DatabaseSync(dbFile)
  let changed = 0
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    for (const row of db.prepare('SELECT id, content, tool_results FROM chat_messages WHERE session_id = ?').all(sid)) {
      if (!String(row.tool_results || '').includes(id) && !String(row.content || '').includes(id)) continue
      const swap = (v) => {
        if (typeof v === 'string') { if (v === from) { changed++; return to } return v }
        if (Array.isArray(v)) return v.map(swap)
        if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]))
        return v
      }
      let results = row.tool_results
      try { if (results) results = JSON.stringify(swap(JSON.parse(results))) } catch { /* 原样 */ }
      const content = row.content === from ? (changed++, to) : row.content
      db.prepare('UPDATE chat_messages SET tool_results = ?, content = ? WHERE id = ?').run(results, content, row.id)
    }
  } finally { db.close() }
  return changed
}


// ── 页面里的小工具 ──────────────────────────────────────────────────────────
const engine = (win, p, method = 'GET', body) => win.evaluate(async ({ p, method, body }) => {
  const c = await window.tangu.getConfig()
  const r = await fetch(`${c.backendUrl}${p}`, { method, headers: { Authorization: `Bearer ${c.token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: r.status, body: await r.json().catch(() => null) }
}, { p, method, body })
const feedOp = (win, body) => engine(win, '/extensions/forsion-luoshu/luoshu/feed', 'POST', body)
const HOME_KEY = 'forsion.homepage.widgets.desktop.v1'
const chatCard = (call) => `[data-plugin-tool-card="local_feed"]:has(.ls-card[data-call="${call}"])`
/** 聊天里的卡(按 data-call)与固定处的卡(按去处 + 帖子 id)。 */
const chatCards = (win, sid) => win.evaluate((sid) => [...document.querySelectorAll(`[data-chat-surface="chat"][data-session-id="${sid}"] .ls-card[data-call]`)].map((c) => ({
  call: c.dataset.call, id: c.dataset.post, settled: c.dataset.settled === '1',
  meta: !!c.closest('[data-plugin-tool-card]')?.querySelector('[data-widget-meta] [data-widget-place]'),
})), sid)
const pinned = (win, surface) => win.evaluate((surface) => [...document.querySelectorAll(`[data-widget-surface="${surface}"]`)].map((h) => {
  const c = h.querySelector('.ls-card')
  return { key: h.dataset.widgetId, id: c?.dataset.post || '', call: c?.dataset.call || '', settled: c?.dataset.settled === '1', title: c?.querySelector('.ls-card-title')?.textContent || '', visible: h.getClientRects().length > 0 }
}), surface)
const placeholders = (win) => win.evaluate(() => [...document.querySelectorAll('[data-widget-placeholder]')].filter((n) => n.getClientRects().length).map((n) => n.textContent || ''))
async function shot(win, name, selector) {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const file = path.join(SHOT_DIR, name + '.png')
  try {
    if (selector) {
      await win.locator(selector).first().evaluate((n) => n.scrollIntoView({ block: 'center' }))
      await sleep(300)
      await win.locator(selector).first().screenshot({ path: file })
    } else await win.screenshot({ path: file })
    console.log(`      截图 ${file}`)
  } catch (e) { console.log('  截图失败', name, e.message) }
}

async function start(dirs, stub) {
  const app = await electron.launch({
    args: [`--user-data-dir=${dirs.userData}`, '--lang=zh-CN', ROOT],
    cwd: ROOT,
    env: {
      ...process.env, TANGU_HOME: dirs.home, FORSION_WORKSPACE_DIR: dirs.ws, TANGU_CLOUD_URL: 'http://127.0.0.1:1', TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1',
      TANGU_PROVIDER_ID: PROVIDER, TANGU_PROVIDER_BASE_URL: `${stub}/v1`, TANGU_PROVIDER_API_KEY: 'stub-not-a-real-key', TANGU_PROVIDER_MODELS: MODEL,
    },
  })
  const win = await app.firstWindow({ timeout: 30_000 })
  win.on('pageerror', (e) => dirs.pageErrors.push(e.message))
  dirs.console = []
  // 诊断:先开好调试器,渲染进程卡死时才能从外面暂停拿到调用栈(卡住之后再 enable 是送不进去的)
  if (process.env.WIDGET_DIAG) {
    try {
      dirs.cdp = await win.context().newCDPSession(win)
      await dirs.cdp.send('Debugger.enable')
    } catch (e) { console.log('  调试器没开成', e.message) }
  }
  win.on('console', (m) => { dirs.console.push(`${m.type()}: ${m.text()}`.slice(0, 300)); if (dirs.console.length > 200) dirs.console.shift() })
  return { app, win }
}
/** 切到主页,等组件挂上(主页三栏要宽窗口)。 */
async function toHome(win) {
  const ok = await enterSpace(win, 'home', { timeout: 8000 })
  await sleep(1200)
  return ok
}
const openNote = (app, rel) => app.evaluate(({ app }, url) => { app.emit('open-url', { preventDefault() {} }, url) }, `forsion://note/${encodeURI(rel)}`)

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) { console.error('缺 out/main/main.js —— 先 npm run build'); process.exit(1) }
  if (!fs.existsSync(path.join(ROOT, '../tangu-agent/dist'))) { console.error('缺 tangu-agent/dist —— 先在 tangu-agent 里 npm run build'); process.exit(1) }
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const STUB = `http://127.0.0.1:${server.address().port}`
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'widget-chat-'))
  const dirs = { home, userData: path.join(home, 'userdata'), ws: path.join(home, 'workspace'), vault: path.join(home, 'vault'), pageErrors: [] }
  for (const d of [dirs.userData, `${dirs.userData}-dev`, dirs.ws, dirs.vault]) fs.mkdirSync(d, { recursive: true })
  for (const base of [home, path.join(home, 'tangu')]) {
    fs.mkdirSync(path.join(base, 'agents', SLUG), { recursive: true })
    fs.writeFileSync(path.join(base, 'agents', SLUG, 'config.toml'), 'name = "Scout"\n')
  }
  fs.writeFileSync(path.join(dirs.vault, 'welcome.md'), '# widget\n')
  for (const dir of [dirs.userData, `${dirs.userData}-dev`]) {
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: dirs.vault, localVault: dirs.vault }))
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', sandbox: 'none', browserEnabled: false, unitHostEnabled: false, defaultWorkspaceDir: dirs.ws, modelId: `${PROVIDER}/${MODEL}` }))
  }
  let { app, win } = await start(dirs, STUB)
  let finished = false
  try {
    await boot(app, win, { space: 'tangu', width: 1700, height: 1000 })
    await win.evaluate(() => { localStorage.setItem('tangu_locale', 'zh'); localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_theme', 'light') })
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })

    // 灌历史:七次 local_feed(六帖 + 一条回复)
    const ready = await until(async () => (await engine(win, '/agent/sessions')).status === 200, 60_000, 1000)
    if (!ready) throw new Error('引擎没起来')
    const created = await engine(win, '/agent/sessions', 'POST', { title: '组件进聊天检查', model_id: `${PROVIDER}/${MODEL}`, agent_config: { agentSlug: SLUG, approvalMode: 'full-auto', cwd: dirs.ws } })
    const sid = created.body?.id || created.body?.session?.id
    if (!sid) throw new Error('建会话失败 ' + JSON.stringify(created))
    await engine(win, '/agent/runs', 'POST', { session_id: sid, model_id: `${PROVIDER}/${MODEL}`, message: `${PROBE} 发几条到小洛书。`, agent_config: { agentSlug: SLUG, approvalMode: 'full-auto', cwd: dirs.ws } })
    const done = await until(async () => fake.requests.some((x) => x.step === 'text' && x.offered), 90_000, 500)
    if (!fake.offered || !done) throw new Error('run 没走完(local_feed 没提供或超时)')
    const receipts = fake.results.map((t) => { try { return JSON.parse(t) } catch { return null } })
    const [postA, postB, , , postE, postF, reply] = receipts
    const dbFile = await until(async () => findDb(home), 20_000, 500)
    const stored = dbFile && await until(async () => {
      const blob = sessionRows(dbFile, sid).map((r) => [r.content, r.tool_calls, r.tool_results].join('\n')).join('\n')
      return Array.from({ length: 7 }, (_, n) => callId(n)).every((c) => blob.includes(c)) && blob.includes('已经发好了。') && !!reply?.id && blob.includes(reply.id)
    }, 20_000, 400)
    check('W0 七次调用落库', !!stored, JSON.stringify(receipts))
    // 去重:把 F 的回执改成 E 的(同一参数)→ 只留后一次(call 5),call 4 退回通用记录
    const swapped = rewriteReceipt(dbFile, sid, callId(5), fake.results[5], fake.results[4])
    check('W0 F 的回执改成 E 的', swapped >= 1 && !!postE && !!postF, `${swapped}`)

    const openChat = async () => {
      await app.evaluate(({ app }, url) => { app.emit('open-url', { preventDefault() {} }, url) }, `forsion://session/${sid}`)
      return win.waitForSelector(`[data-chat-surface="chat"][data-session-id="${sid}"]`, { timeout: 20_000 }).then(() => true, () => false)
    }
    if (!(await openChat())) {
      const cpu = await app.evaluate(({ app }) => app.getAppMetrics().map((m) => `${m.type}:${m.cpu.percentCPUUsage.toFixed(0)}%`)).catch((e) => String(e))
      const alive = await Promise.race([win.evaluate(() => 1).then(() => 'responsive'), new Promise((r) => setTimeout(() => r('HUNG'), 5000))])
      console.log('  渲染进程', alive, 'CPU', JSON.stringify(cpu))
      if (alive === 'HUNG' && dirs.cdp) {
        const name = (f) => `${f.functionName || '(anon)'}@${f.url.split('/').pop()}:${f.location.lineNumber + 1}`
        for (let k = 0; k < 12; k++) {
          const got = new Promise((r) => dirs.cdp.once('Debugger.paused', (e) => r(e.callFrames)))
          dirs.cdp.send('Debugger.pause').catch(() => {})
          const frames = await Promise.race([got, new Promise((r) => setTimeout(() => r(null), 10_000))])
          if (!frames) { console.log('  采样', k, '没停下来'); break }
          const hook = frames.find((f) => f.functionName === 'commitHookEffectListMount' || f.functionName === 'commitHookEffectListUnmount' || f.functionName === 'renderWithHooks')
          let comp = ''
          if (hook) {
            const expr = hook.functionName === 'renderWithHooks' ? 'String(Component?.displayName || Component?.name)' : '(() => { const n = []; for (let f = finishedWork; f && n.length < 14; f = f.return) { const t = f.type; const s = typeof t === "string" ? t : (t?.displayName || t?.name || (t?.render?.name) || ""); if (s) n.push(s + (f.key != null ? "#" + f.key : "")) } return n.join(" < ") + " || props " + JSON.stringify({ now: finishedWork.memoizedProps?.watchKey, prev: finishedWork.alternate?.memoizedProps?.watchKey, sameWatch: finishedWork.memoizedProps?.watch === finishedWork.alternate?.memoizedProps?.watch }) + " || " + [...document.querySelectorAll("[data-chat-surface]")].map((x) => x.getAttribute("data-session-id")).join(",") })()'
            const r = await dirs.cdp.send('Debugger.evaluateOnCallFrame', { callFrameId: hook.callFrameId, expression: expr, returnByValue: true }).catch((e) => ({ result: { value: 'ERR ' + e.message } }))
            comp = String(r.result?.value ?? r.result?.description).slice(0, 400)
          }
          const stackDepth = frames.length
          console.log(`  采样 ${k} 深 ${stackDepth} | ${frames.slice(0, 6).map(name).join(' ← ')} | ${hook ? hook.functionName : '-'} ${comp}`)
          await dirs.cdp.send('Debugger.resume').catch(() => {})
          await new Promise((r) => setTimeout(r, 120))
        }
      }
      if (alive === 'HUNG' && process.env.WIDGET_DIAG) { console.log('  卡前的错误\n    ' + dirs.console.filter((l) => !/ERR_CONNECTION_REFUSED|ERR_FILE_NOT_FOUND|Security Warning/.test(l)).slice(-30).join('\n    ')); try { app.process().kill('SIGKILL') } catch { /* */ } process.exit(3) }
      console.log('  最后的控制台', dirs.console.slice(-25).join('\n    '))
      await shot(win, 'deeplink-fail')
      const diag = await win.evaluate(() => ({ space: document.querySelector('[data-active-space]')?.getAttribute('data-active-space'), surfaces: [...document.querySelectorAll('[data-chat-surface]')].map((n) => `${n.getAttribute('data-chat-surface')}:${n.getAttribute('data-session-id')}`), text: document.body.innerText.slice(0, 600) })).catch((e) => String(e))
      console.log('  诊断', JSON.stringify(diag), '页面错误', dirs.pageErrors.slice(0, 5).join(' | '))
      throw new Error('深链接没打开检查会话')
    }
    const surface = `[data-chat-surface="chat"][data-session-id="${sid}"]`

    // W1 聊天挂载:同一参数只留最后一张、超过 5 张收成「还有 N 张」;每张带去处一行
    const first = await until(async () => {
      const cards = await chatCards(win, sid)
      const fold = await win.locator(`${surface} [data-act="widget-fold"]`).count()
      return cards.length === 5 && cards.every((c) => c.settled) && fold === 1 ? cards : null
    }, 25_000, 400)
    const calls = (first || []).map((c) => c.call).sort()
    check('W1 聊天里画 5 张(call 0 1 2 3 5)、call 4 被同参数的 call 5 顶掉、第 6 张收进「还有 1 张」', !!first && calls.join() === [0, 1, 2, 3, 5].map(callId).join(), JSON.stringify(await chatCards(win, sid)))
    check('W1 每张卡头下一行有去处(放进卡片区 / 存到仪表盘 / 放到主页)', !!first && first.every((c) => c.meta))
    const foldText = await win.locator(`${surface} [data-act="widget-fold"]`).first().textContent().catch(() => '')
    check('W1 折叠按钮写「还有 1 张」', foldText.includes('还有 1 张'), foldText)
    await shot(win, 'chat-cards', chatCard(callId(0)))
    await shot(win, 'chat-fold', `${surface} [data-act="widget-fold"]`)
    await win.locator(`${surface} [data-act="widget-fold"]`).first().click()
    const opened = await until(async () => { const c = await chatCards(win, sid); return c.length === 6 && c.some((x) => x.call === callId(6) && x.settled) ? c : null }, 10_000, 300)
    check('W1 点开后第 6 张(回复卡)画出来', !!opened, JSON.stringify(await chatCards(win, sid)))

    // W2 固定:帖子 A 放到主页 + 存到仪表盘;帖子 B 放到主页
    const pinBtn = (call, label) => win.locator(`${surface} ${chatCard(call)} [data-widget-place] button`, { hasText: label }).first()
    await pinBtn(callId(0), '放到主页').click()
    await pinBtn(callId(0), '存到仪表盘').click()
    await pinBtn(callId(1), '放到主页').click()
    const layout = await until(async () => {
      const raw = await win.evaluate((k) => localStorage.getItem(k), HOME_KEY)
      const l = raw ? JSON.parse(raw) : null
      const ids = l ? [...l.left, ...l.right, ...l.row.map((c) => c.id)] : []
      const pw = ids.filter((x) => x.startsWith('pw:forsion-luoshu/post~'))
      return pw.length === 2 ? { raw, pw } : null
    }, 8000, 300)
    check('W2 主页摆放里多了两条引用键(pw:forsion-luoshu/post~…),不是快照', !!layout && !layout.raw.includes(TITLE_A), layout?.raw)
    const dashFile = path.join(dirs.vault, 'Dashboards', '今天.dashboard.md')
    const dash = await until(async () => { try { const t = fs.readFileSync(dashFile, 'utf8'); return t.includes('component: forsion-luoshu/post') ? t : null } catch { return null } }, 8000, 300)
    check('W2 「今天」仪表盘文件里写的是 component + params(帖子 id),没有正文', !!dash && dash.includes(`"id":"${postA?.id}"`) && !dash.includes(TITLE_A), dash?.slice(0, 400))
    const onLabels = await win.locator(`${surface} ${chatCard(callId(0))} [data-widget-place] button[aria-pressed="true"]`).allTextContents()
    check('W2 卡头按钮变成「已在主页」「已在仪表盘」', onLabels.some((x) => x.includes('已在主页')) && onLabels.some((x) => x.includes('已在仪表盘')), JSON.stringify(onLabels))

    // W3 重启后仍在:主页两张、仪表盘一张,都是插件重读画出来的
    await app.close()
    ;({ app, win } = await start(dirs, STUB))
    await win.waitForSelector('.dv-groupview', { timeout: 40_000 })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1700, 1000))
    await sleep(1500)
    check('W3 重启后进主页', await toHome(win))
    const homeCards = await until(async () => { const p = await pinned(win, 'home'); return p.length === 2 && p.every((x) => x.settled) ? p : null }, 20_000, 400)
    check('W3 重启后主页上帖子 A、B 两张都在,读完了', !!homeCards && homeCards.some((x) => x.id === postA?.id && x.title === TITLE_A) && homeCards.some((x) => x.id === postB?.id) && homeCards.every((x) => !x.call), JSON.stringify(await pinned(win, 'home')))
    await shot(win, 'home-pinned')
    await openNote(app, 'Dashboards/今天.dashboard.md')
    const dashCards = await until(async () => { const p = await pinned(win, 'dashboard'); return p.length === 1 && p[0].settled ? p : null }, 20_000, 400)
    check('W3 重启后仪表盘上帖子 A 在,读完了', !!dashCards && dashCards[0].id === postA?.id && dashCards[0].title === TITLE_A, JSON.stringify(await pinned(win, 'dashboard')))
    await shot(win, 'dashboard-pinned')

    // W4 删掉帖子 B → 主页那张换成「原内容已删除」;读坏不算删(见 luoshu-chat-card 的 C4b,这里不重复)
    const gone = []
    const walk = (dir, depth = 0) => { if (depth > 8) return; for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (!e.isDirectory() || e.name.startsWith('userdata') || e.name === 'node_modules') continue; const p = path.join(dir, e.name); if (e.name === postB?.id) gone.push(p); else walk(p, depth + 1) } }
    walk(home)
    for (const d of gone) fs.rmSync(d, { recursive: true, force: true })
    const miss = await feedOp(win, { op: 'list', refresh: true }).then(() => feedOp(win, { op: 'detail', target: postB?.id }))
    check('W4 帖子 B 删了、引擎回 missing', gone.length >= 1 && miss.body?.error === 'missing', JSON.stringify(miss.body))
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await toHome(win)
    const goneState = await until(async () => {
      const ph = await placeholders(win)
      const p = await pinned(win, 'home')
      return ph.some((t) => t.includes('原内容已删除')) && p.length === 1 && p[0].id === postA?.id && p[0].settled ? { ph, p } : null
    }, 20_000, 400)
    check('W4 主页上 B 那张显示「原内容已删除」(有「从这里拿掉」),A 照常', !!goneState && goneState.ph.some((t) => t.includes('从这里拿掉')), JSON.stringify({ ph: await placeholders(win), p: await pinned(win, 'home') }))
    const keptB = await win.evaluate((k) => localStorage.getItem(k), HOME_KEY)
    check('W4 删除后摆放里两条引用都还在(不替用户拿掉)', (keptB.match(/pw:forsion-luoshu\/post~/g) || []).length === 2, keptB)
    await shot(win, 'home-deleted')

    // W5 停用小洛书 → 主页两张都是「插件没在运行」占位,摆放不丢;启用回来又画出来
    await win.evaluate(() => localStorage.setItem('amadeus.plugins.disabled', JSON.stringify(['forsion-luoshu'])))
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await toHome(win)
    const off = await until(async () => { const ph = await placeholders(win); return ph.filter((t) => t.includes('插件没在运行')).length === 2 ? ph : null }, 15_000, 400)
    check('W5 停用后主页两张都是「这张组件的插件没在运行」', !!off, JSON.stringify(await placeholders(win)))
    const kept = await win.evaluate((k) => localStorage.getItem(k), HOME_KEY)
    check('W5 停用后摆放里两条引用都还在', (kept.match(/pw:forsion-luoshu\/post~/g) || []).length === 2, kept)
    await shot(win, 'home-plugin-off')
    await openChat()
    const offChat = await until(async () => (await chatCards(win, sid)).length === 0 && (await win.locator(`${surface} [data-act="widget-fold"]`).count()) === 0, 10_000, 400)
    check('W5 停用后聊天里退回通用工具记录(没有组件卡、没有折叠)', !!offChat)
    await win.evaluate(() => localStorage.setItem('amadeus.plugins.disabled', '[]'))
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await toHome(win)
    const back = await until(async () => { const p = await pinned(win, 'home'); return p.some((x) => x.id === postA?.id && x.settled) ? p : null }, 20_000, 400)
    check('W5 启用回来,主页上 A 又画出来', !!back)

    // W6 固定的那张「在小洛书中查看」照样能打开并停在帖子 A(就地打开 → 带目标交给本窗口)
    SPACE_NAMES.luoshu = ['小洛书', 'Luoshu', 'luoshu']
    await win.locator(`[data-widget-surface="home"]:has(.ls-card[data-post="${postA?.id}"]) [data-action="open"]`).first().click()
    const landed = await until(async () => {
      if ((await activeSpace(win)) !== 'luoshu') return null
      return win.evaluate(() => { const a = [...document.querySelectorAll('.luoshu .ls-reading')].find((n) => n.getClientRects().length); return !!a && (a.textContent || '').includes('水洼') })
    }, 15_000, 300)
    check('W6 主页上那张点「在小洛书中查看」→ 小洛书停在帖子 A', !!landed, `space=${await activeSpace(win)}`)

    check('页面没有抛错', dirs.pageErrors.length === 0, dirs.pageErrors.slice(0, 3).join(' | '))
    finished = true
  } finally {
    await app.close().catch(() => {})
    server.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (finished) console.log(`截图目录 ${SHOT_DIR}`)
  process.exit(failed.length || !finished ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
