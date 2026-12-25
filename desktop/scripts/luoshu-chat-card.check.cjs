#!/usr/bin/env node
/**
 * 小洛书聊天卡片(local_feed 的 post / reply / draft 结果卡)的真 Electron 检查。
 * 真托管引擎(本检出 tangu-agent/dist)× 本检出的随包小洛书 × 本机假模型(OpenAI 兼容,写死的工具调用)× 隔离 TANGU_HOME。
 * 真 HOME 不换(换了 macOS 会弹登录钥匙串框),只隔离 TANGU_HOME / userData / 工作目录。
 *
 * 假模型按对话里已有几条工具结果出下一步,调用 id 固定为 call_luoshu_<序号>:
 *   0 post A(带封面图)· 1 post B · 2 reply(回 A)· 3 draft · 4 post C · 5 post 空正文(Error: content)
 *   6 post D(正文带双链、外链、图片、文件路径)· 7 post E · 8 post F · 之后收尾正文。
 * run 结束后在引擎库里把 7 的回执改成 {"ok":true}、8 的改成 kind 与 action 不符(都不是 isError),验证 mount 抛错回退。
 *
 * 断言(每条都锁定 callId 和帖子 id):
 *  C0 临时家目录里装的小洛书前后端入口文件与本检出逐字节一致
 *  C1 六张卡的 (callId, id, kind) 与回执逐一对上;callId 5 / 7 / 8 没有插件卡正文,各自的通用记录显示原回执
 *  C2 回复卡「回复 《原帖标题》」;草稿卡「草稿 · 待你审核」+「去小洛书审核」;帖子卡有作者、统计、封面
 *  C2b 帖子 D 的正文是纯文字:卡片里没有链接、图片、可点的双链
 *  C3 移到 Desk:Desk 里目标卡可见、聊天里是占位、旧挂载已卸载;收回时反向各一次
 *  C4 盘上删掉帖子 B(先断言删除成功、引擎回 missing)→ Desk 里新挂的卡和收回后的卡在自己的读取走完后标「已删除」、没有打开按钮
 *  C4b 写坏帖子 C 的文件(不重读目录,引擎回的不是 missing)→ 重挂并读完后不标「已删除」、保留按钮和原文
 *  C5 普通点帖子 A → 预览卡里读帖子、不切 Space,预览里「在小洛书中打开」→ 停在帖子 A;C5b 普通点回复卡 → 预览里原帖、标出这条回复
 *  C6 ⌘ 点回复卡 → 原帖里定位到这条回复;C7 点草稿卡 → 进到这份草稿的审核
 *  C8 草稿审核页开着时离开小洛书(Feed 卸载)后,⌘ 点帖子 A 的卡仍能打开小洛书并停在帖子 A
 *  C9 切到英文(不重载):卡片原位换文案,「已删除」保留
 * 截图(浅色一套、深色一套、Desk、英文帖子卡)按次写到 SHOT_DIR/<时间戳>/(缺省系统临时目录 luoshu-chat-card-shots)。
 *
 * 用法(cd desktop;先 npm run build,tangu-agent 里 npm run build;路径从本检出的 desktop 往上找到 Forsion 仓根):
 *   node <Forsion 仓根>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="luoshu chat card" --eta=5 -- npm run check:luoshu-card
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const zlib = require('zlib')
const crypto = require('crypto')
const { DatabaseSync } = require('node:sqlite')
const electron = require('./lib/launch-electron.cjs')
const { boot, activeSpace, sleep, SPACE_NAMES } = require('./lib/uiux-electron.cjs')

const ROOT = path.join(__dirname, '..')
const SHOT_DIR = path.join(process.env.SHOT_DIR || path.join(os.tmpdir(), 'luoshu-chat-card-shots'), new Date().toISOString().replace(/[:.]/g, '-'))
const PROVIDER = 'stubcard'
const MODEL = 'card-model'
const SLUG = 'scout'
const PROBE = 'LUOSHU-CARD-PROBE'
const TITLE_A = '雨后的小路'
const TITLE_B = '一张待删的便签'
const SOURCE_A = `# ${TITLE_A}\n\n傍晚下过一场雨，路边的水洼映着路灯。\n\n走到桥头的时候，风把云吹开了一点，能看见两三颗星。\n\n回来的路上买了一袋橘子，剥开的时候手指都是凉的。\n\n明天想早一点出门，看看河面上的雾。\n\n顺手记下：伞要放回门口。\n\n#散步 #雨天`
const SOURCE_B = `# ${TITLE_B}\n\n这条稍后会被删除。`
const SOURCE_REPLY = '同感，雨后的空气很好闻。'
const SOURCE_DRAFT = '# 周末的计划\n\n去河边走走，带上相机。'
const TITLE_C = '一条会读坏的帖子'
const SOURCE_C = `# ${TITLE_C}\n\n稍后把它的文件写坏，卡片不该说它被删了。`
const TITLE_D = '带链接的帖子'
const SOURCE_D = `# ${TITLE_D}\n\n参考 [[某笔记]] 和 [一个网页](https://example.com/x)。\n\n![外链图](https://example.com/a.png)\n\n文件在 /tmp/notes/a.md 里。\n\n\`\`\`\n# 代码里的井号行\n\`\`\``
const SOURCE_E = '# 普通帖子 E\n\n回执会被改成 ok。'
const SOURCE_F = '# 普通帖子 F\n\n回执的 kind 会被改错。'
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
    { action: 'reply', target: firstId, source: SOURCE_REPLY },
    { action: 'draft', source: SOURCE_DRAFT },
    { action: 'post', source: SOURCE_C },
    { action: 'post', source: '   ' },
    { action: 'post', source: SOURCE_D },
    { action: 'post', source: SOURCE_E },
    { action: 'post', source: SOURCE_F },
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
/** 所有卡片(聊天和 Desk),按 data-call 认。 */
const cardState = (win) => win.evaluate(() => [...document.querySelectorAll('.ls-card[data-call]')].map((c) => ({
  call: c.dataset.call,
  kind: c.dataset.luoshuCard,
  id: c.dataset.post,
  settled: c.dataset.settled === '1',
  desk: !!c.closest('[data-plugin-tool-card-desk]'),
  visible: c.getClientRects().length > 0 && !!c.offsetParent,
  context: c.querySelector('.ls-card-context')?.hidden ? '' : c.querySelector('.ls-card-context')?.textContent || '',
  title: c.querySelector('.ls-card-title')?.hidden ? '' : c.querySelector('.ls-card-title')?.textContent || '',
  body: c.querySelector('.ls-card-body')?.textContent || '',
  by: c.querySelector('.ls-card-by')?.hidden ? '' : c.querySelector('.ls-card-by')?.textContent || '',
  stats: c.querySelectorAll('.ls-card-stat').length,
  gone: c.querySelector('.ls-card-gone')?.hidden ? '' : c.querySelector('.ls-card-gone')?.textContent || '',
  open: c.querySelector('[data-action="open"]')?.textContent || '',
  cover: c.querySelector('.ls-card-media img.ls-cover')?.src || '',
  links: c.querySelectorAll('a, [href], [data-wikilink], [data-href], .wikilink').length,
  images: [...c.querySelectorAll('img')].filter((i) => !i.closest('.ls-avatar') && !i.classList.contains('ls-cover')).length,
  buttons: c.querySelectorAll('button').length,
  head: c.closest('[data-plugin-tool-card],[data-plugin-tool-card-desk]')?.querySelector('.sketch-card-title')?.textContent || '',
})))
const one = async (win, call, where) => (await cardState(win)).filter((c) => c.call === call && (where === undefined || c.desk === (where === 'desk')))
const chatCard = (call) => `[data-plugin-tool-card="local_feed"]:has(.ls-card[data-call="${call}"])`
async function shot(win, name, selector) {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const file = path.join(SHOT_DIR, name + '.png')
  try {
    if (selector) {
      // 对话底部的输入框浮在消息上面:先把卡片滚到中间再截,免得被盖住
      await win.locator(selector).first().evaluate((n) => n.scrollIntoView({ block: 'center' }))
      await sleep(300)
      await win.locator(selector).first().screenshot({ path: file })
    } else await win.screenshot({ path: file })
    console.log(`      截图 ${file}`)
  } catch (e) { console.log('  截图失败', name, e.message) }
}
/** 卡片移到 Desk 再收回,每一步都断言;返回 Desk 里那次挂载的状态。 */
async function moveRoundTrip(win, sid, call, label) {
  const old = await win.locator(`[data-chat-surface="chat"][data-session-id="${sid}"] .ls-card[data-call="${call}"]`).first().elementHandle({ timeout: 5000 }).catch(() => null)
  const btn = win.locator(`[data-chat-surface="chat"][data-session-id="${sid}"] ${chatCard(call)} [data-act="tool-card-desk"]`).first()
  const ready = await until(async () => (await btn.isVisible()) && (await btn.isEnabled()), 8000, 200)
  if (!ready || !old) { check(`${label} 移到 Desk 的按钮可用`, false, `按钮=${!!ready} 旧卡=${!!old}`); return null }
  let clicked = true
  await btn.click({ timeout: 4000 }).catch((e) => { clicked = false; console.log('  点移动按钮失败', e.message) })
  if (!clicked) { check(`${label} 点击移到 Desk`, false); return null }
  const there = await until(async () => {
    const [d] = await one(win, call, 'desk')
    const stub = await win.locator(`[data-chat-surface="chat"][data-session-id="${sid}"] [data-plugin-tool-stub="local_feed"]`).count()
    const inChat = (await one(win, call, 'chat')).length
    const detached = !(await old.evaluate((n) => n.isConnected))
    return d && d.visible && d.settled && stub === 1 && inChat === 0 && detached ? d : null
  }, 12_000, 250)
  check(`${label} 移到 Desk:Desk 里可见且读完、聊天里是占位、旧挂载已卸载`, !!there, JSON.stringify(there || { desk: await one(win, call, 'desk'), chat: await one(win, call, 'chat') }))
  return there && { desk: there, handle: await win.locator(`[data-plugin-tool-card-desk] .ls-card[data-call="${call}"]`).first().elementHandle() }
}
async function moveBack(win, sid, call, handle, label) {
  const back = win.locator(`[data-chat-surface="chat"][data-session-id="${sid}"] [data-plugin-tool-stub="local_feed"] [data-act="tool-card-back"]`)
  let clicked = (await back.count()) === 1
  if (clicked) await back.click({ timeout: 4000 }).catch((e) => { clicked = false; console.log('  点放回对话失败', e.message) })
  if (!clicked) { check(`${label} 点「放回对话」`, false); return null }
  const home = await until(async () => {
    const [c] = await one(win, call, 'chat')
    const stub = await win.locator(`[data-chat-surface="chat"][data-session-id="${sid}"] [data-plugin-tool-stub="local_feed"]`).count()
    const inDesk = (await one(win, call, 'desk')).length
    const detached = !handle || !(await handle.evaluate((n) => n.isConnected))
    return c && c.visible && c.settled && stub === 0 && inDesk === 0 && detached ? c : null
  }, 12_000, 250)
  check(`${label} 收回:聊天里重新挂且读完、占位消失、Desk 里的挂载已卸载`, !!home, JSON.stringify(home || { desk: await one(win, call, 'desk'), chat: await one(win, call, 'chat') }))
  return home
}
/** 小洛书阅读页当前停在哪个帖子:可见阅读区里的帖子正文 + 讨论。 */
const reading = (win) => win.evaluate(() => {
  const area = [...document.querySelectorAll('.luoshu .ls-reading')].find((n) => n.getClientRects().length)
  return area ? { text: area.textContent || '', top: [...document.querySelectorAll('.luoshu .ls-top strong')].filter((s) => s.getClientRects().length).map((s) => s.textContent) } : null
})

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) { console.error('缺 out/main/main.js —— 先 npm run build'); process.exit(1) }
  if (!fs.existsSync(path.join(ROOT, '../tangu-agent/dist'))) { console.error('缺 tangu-agent/dist —— 先在 tangu-agent 里 npm run build'); process.exit(1) }
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const STUB = `http://127.0.0.1:${server.address().port}`
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'luoshu-card-'))
  const userData = path.join(home, 'userdata')
  const ws = path.join(home, 'workspace')
  const vault = path.join(home, 'vault')
  for (const d of [userData, `${userData}-dev`, ws, vault]) fs.mkdirSync(d, { recursive: true })
  // 托管引擎的数据目录是 TANGU_HOME/tangu(Agent、插件数据都在那下面);只建 config.toml 就是一个本机 Agent
  for (const base of [home, path.join(home, 'tangu')]) {
    fs.mkdirSync(path.join(base, 'agents', SLUG), { recursive: true })
    fs.writeFileSync(path.join(base, 'agents', SLUG, 'config.toml'), 'name = "Scout"\n')
  }
  fs.writeFileSync(path.join(vault, 'welcome.md'), '# card\n')
  for (const dir of [userData, `${userData}-dev`]) {
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', sandbox: 'none', browserEnabled: false, unitHostEnabled: false, defaultWorkspaceDir: ws, modelId: `${PROVIDER}/${MODEL}` }))
  }
  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT],
    cwd: ROOT,
    env: {
      ...process.env, TANGU_HOME: home, FORSION_WORKSPACE_DIR: ws, TANGU_CLOUD_URL: 'http://127.0.0.1:1', TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1',
      TANGU_PROVIDER_ID: PROVIDER, TANGU_PROVIDER_BASE_URL: `${STUB}/v1`, TANGU_PROVIDER_API_KEY: 'stub-not-a-real-key', TANGU_PROVIDER_MODELS: MODEL,
    },
  })
  const pageErrors = []
  let finished = false
  try {
    const win = await app.firstWindow({ timeout: 30_000 })
    win.on('pageerror', (e) => pageErrors.push(e.message))
    await boot(app, win, { space: 'tangu', width: 1440, height: 900 })
    // 显式浅色 + 中文,重载后核对生效(不靠系统外观)
    await win.evaluate(() => { localStorage.setItem('tangu_locale', 'zh'); localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_theme', 'light') })
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    const lightMode = await until(() => win.evaluate(() => document.documentElement.dataset.mode === 'light' && !document.documentElement.classList.contains('dark')), 10_000)
    console.log('  浅色生效', !!lightMode)

    // C0 装的是本检出的小洛书(前后端入口逐字节比)
    const installed = path.join(home, 'plugins', 'forsion-luoshu')
    const own = path.join(ROOT, '../extensions/forsion-luoshu')
    const entries = ['main.js', 'manifest.json', 'tangu-plugins/luoshu/index.mjs', 'tangu-plugins/luoshu/store.mjs']
    const same = await until(async () => entries.every((f) => digest(path.join(installed, f)) && digest(path.join(installed, f)) === digest(path.join(own, f))), 20_000)
    check('C0 临时家目录里的小洛书前后端入口 = 本检出', !!same, entries.map((f) => `${f}:${digest(path.join(installed, f)) === digest(path.join(own, f)) ? 'same' : 'diff'}`).join(' '))

    // 灌历史:建 Agent 会话、发一轮,假模型依次调 local_feed
    const ready = await until(async () => (await engine(win, '/agent/sessions')).status === 200, 60_000, 1000)
    if (!ready) throw new Error('引擎没起来')
    const created = await engine(win, '/agent/sessions', 'POST', { title: '小洛书卡片检查', model_id: `${PROVIDER}/${MODEL}`, agent_config: { agentSlug: SLUG, approvalMode: 'full-auto', cwd: ws } })
    const sid = created.body?.id || created.body?.session?.id
    if (!sid) throw new Error('建会话失败 ' + JSON.stringify(created))
    const run = await engine(win, '/agent/runs', 'POST', { session_id: sid, model_id: `${PROVIDER}/${MODEL}`, message: `${PROBE} 把今天的散步记一下，发到小洛书。`, agent_config: { agentSlug: SLUG, approvalMode: 'full-auto', cwd: ws } })
    console.log('  run', run.status, JSON.stringify(run.body).slice(0, 160))
    const done = await until(async () => fake.requests.some((x) => x.step === 'text' && x.offered), 90_000, 500)
    if (!fake.offered) throw new Error('local_feed 没提供给会话(身份 / 审批 / 插件没装上)')
    if (!done) throw new Error('run 没在 90s 内走完九次调用')
    const receipts = fake.results.map((t) => { try { return JSON.parse(t) } catch { return null } })
    const [postA, postB, reply, draft, postC, , postD, postE, postF] = receipts
    console.log('  回执', JSON.stringify(receipts), '第六次', fake.results[5])
    // 等结果落库:九次调用的回执和收尾正文都在库里
    const dbFile = await until(async () => findDb(home), 20_000, 500)
    if (!dbFile) throw new Error('找不到引擎库')
    const stored = await until(async () => {
      const blob = sessionRows(dbFile, sid).map((r) => [r.content, r.tool_calls, r.tool_results].join('\n')).join('\n')
      return Array.from({ length: 9 }, (_, n) => callId(n)).every((c) => blob.includes(c)) && blob.includes('已经发好了。') && !!postF?.id && blob.includes(postF.id)
    }, 20_000, 400)
    check('C1 九次调用的回执和收尾正文已落库', !!stored)
    // 7 → {"ok":true};8 → kind 与 action 不符。都不是 isError,得靠 mount 抛错回退
    const okText = '{"ok":true}'
    const mismatchText = JSON.stringify({ id: postF?.id, kind: 'draft' })
    const swapped = [rewriteReceipt(dbFile, sid, callId(7), fake.results[7], okText), rewriteReceipt(dbFile, sid, callId(8), fake.results[8], mismatchText)]
    check('C1 改写两条回执(ok:true / kind 不符)成功', swapped.every((n) => n >= 1), JSON.stringify(swapped))

    // 打开会话(Agent 会话不在普通会话列表里,走 forsion://session 深链接,同用户从别处点进来)
    // 一条回复里超过 5 张组件会收成「还有 N 张」(小组件进聊天方案 C,12-19):这里六张卡,打开会话后先点开
    const expandFold = async () => {
      const fold = win.locator(`[data-chat-surface="chat"][data-session-id="${sid}"] [data-act="widget-fold"]`)
      if (await until(async () => (await fold.count()) > 0, 6000, 200)) await fold.first().click().catch(() => {})
    }
    const openChat = async () => {
      await app.evaluate(({ app }, url) => { app.emit('open-url', { preventDefault() {} }, url) }, `forsion://session/${sid}`)
      const ok = await win.waitForSelector(`[data-chat-surface="chat"][data-session-id="${sid}"]`, { timeout: 20_000 }).then(() => true, () => false)
      if (ok) await expandFold()
      return ok
    }
    if (!(await openChat())) throw new Error('深链接没打开检查会话')
    const expected = [[0, postA, 'post'], [1, postB, 'post'], [2, reply, 'reply'], [3, draft, 'draft'], [4, postC, 'post'], [6, postD, 'post']]
    await until(async () => { const s = await cardState(win); return expected.every(([n]) => s.find((c) => c.call === callId(n))?.settled) && s.find((c) => c.call === callId(0))?.cover }, 20_000, 400)

    // C1 六张卡逐一对上;5 / 7 / 8 没有插件卡
    let cards = await cardState(win)
    const at = (n) => cards.filter((c) => c.call === callId(n) && !c.desk)
    const pairs = expected.map(([n, r, kind]) => { const got = at(n); return { n, ok: got.length === 1 && !!r && got[0].id === r.id && got[0].kind === kind && r.kind === kind } })
    check('C1 六张卡的 (callId, 帖子 id, kind) 与回执逐一对上', pairs.every((p) => p.ok) && cards.filter((c) => !c.desk).length === 6, JSON.stringify(pairs.filter((p) => !p.ok).map((p) => p.n)) + ' 总数=' + cards.length)
    // 通用记录:展开本会话里的工具组,按回执原文找行(宿主的通用行没有 callId 属性,回执原文在这次会话里唯一)
    const surface = `[data-chat-surface="chat"][data-session-id="${sid}"]`
    const generic = async (text) => win.evaluate(({ surface, text }) => {
      for (const head of document.querySelectorAll(`${surface} .tool-group-head[aria-expanded="false"]`)) head.click()
      return true
    }, { surface, text }).then(() => sleep(400)).then(() => win.evaluate(({ surface, text }) => {
      for (const head of document.querySelectorAll(`${surface} .tool-row-head[aria-expanded="false"]`)) head.click()
      return true
    }, { surface, text })).then(() => sleep(400)).then(() => win.evaluate(({ surface, text }) => [...document.querySelectorAll(`${surface} .tool-row`)].filter((r) => (r.textContent || '').includes(text)).map((r) => ({ verb: r.querySelector('.tool-row-verb')?.textContent || '', inCard: !!r.closest('[data-plugin-tool-card]'), hasCard: !!r.closest('[data-plugin-tool-card]')?.querySelector('.ls-card') })), { surface, text }))
    const errRows = await generic('Error: content')
    check('C1 callId 5(Error: content)是通用记录、没有插件卡', /^Error: content/.test(fake.results[5] || '') && at(5).length === 0 && errRows.length === 1 && !errRows[0].hasCard, JSON.stringify(errRows))
    // 帖子卡改成插件组件后,mount 抛错退回的是宿主通用行本身,不再套在插件卡框里(只认一行、没有插件卡)
    const okRows = await generic(okText)
    check('C1 callId 7(isError:false 的 {"ok":true})mount 抛错 → 通用记录', at(7).length === 0 && okRows.length === 1 && !okRows[0].hasCard, JSON.stringify(okRows))
    const misRows = await generic(mismatchText)
    check('C1 callId 8(kind 与 action 不符)mount 抛错 → 通用记录', at(8).length === 0 && misRows.length === 1 && !misRows[0].hasCard, JSON.stringify(misRows))
    // 收起刚才展开的组,截图只看卡片
    await win.evaluate((surface) => { for (const h of document.querySelectorAll(`${surface} .tool-group-head[aria-expanded="true"]`)) h.click() }, surface)
    await sleep(300)

    cards = await cardState(win)
    const a = at(0)[0]
    check('C2 帖子卡:标题、正文、作者、统计、「查看」、卡头「帖子 · 小洛书」', a && a.title === TITLE_A && a.body.includes('水洼') && a.by.includes('Scout') && a.stats === 2 && a.open === '查看' && a.head.startsWith('帖子'), JSON.stringify(a))
    check('C2 帖子卡:封面缩略图读出来了(blob:)', a && a.cover.startsWith('blob:'), a?.cover)
    const rp = at(2)[0]
    check('C2 回复卡:「回复 《原帖标题》」', rp && rp.context === `回复 《${TITLE_A}》` && rp.body.includes('雨后的空气'), JSON.stringify(rp))
    const dr = at(3)[0]
    check('C2 草稿卡:「草稿 · 待你审核」+「去小洛书审核」', dr && dr.context === '草稿 · 待你审核' && dr.open === '去小洛书审核' && dr.title === '周末的计划', JSON.stringify(dr))
    const d = at(6)[0]
    check('C2b 正文带双链 / 外链 / 图片:卡片里只有纯文字,没有链接和外链图片', d && d.title === TITLE_D && d.body.includes('某笔记') && !d.body.includes('[[') && d.body.includes('/tmp/notes/a.md') && d.links === 0 && d.images === 0 && !d.cover && d.buttons === 1, JSON.stringify(d))

    // 浅色一套
    check('浅色主题生效(截图前)', !!lightMode)
    await shot(win, 'light-post', chatCard(callId(0)))
    await shot(win, 'light-reply', chatCard(callId(2)))
    await shot(win, 'light-draft', chatCard(callId(3)))

    // C3 移到 Desk 再收回
    const width = await win.evaluate((s) => document.querySelector(s)?.getBoundingClientRect().width || 0, surface)
    console.log('  聊天容器宽', width)
    if (width < 760) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1800, 1000))
      await sleep(800)
      const wider = await win.evaluate((s) => document.querySelector(s)?.getBoundingClientRect().width || 0, surface)
      console.log('  窗口放大后聊天容器宽', wider)
      if (wider < 760) check('C3 聊天容器宽度够 760(Desk 按钮的门槛)', false, `宽=${wider}`)
    }
    const moved = await moveRoundTripOrNull(win, sid, callId(0), 'C3')
    if (moved) {
      check('C3 Desk 里的帖子卡照样画出来', moved.desk.title === TITLE_A && moved.desk.stats === 2, JSON.stringify(moved.desk))
      await sleep(400)
      await shot(win, 'light-desk-post')
      await moveBack(win, sid, callId(0), moved.handle, 'C3')
    }

    // C4 删掉帖子 B 后重挂
    const dirs = []
    const walk = (dir, depth = 0) => { if (depth > 8) return; for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (!e.isDirectory() || e.name.startsWith('userdata') || e.name === 'node_modules') continue; const p = path.join(dir, e.name); if (e.name === postB?.id) dirs.push(p); else walk(p, depth + 1) } }
    walk(home)
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
    const refresh = await feedOp(win, { op: 'list', refresh: true })
    const missingB = await feedOp(win, { op: 'detail', target: postB?.id })
    check('C4 帖子 B 的目录已删、重读后引擎对 B 回 missing', dirs.length >= 1 && dirs.every((x) => !fs.existsSync(x)) && refresh.status === 200 && missingB.body?.error === 'missing', `目录=${dirs.length} 刷新=${refresh.status} detail=${JSON.stringify(missingB.body)}`)
    const movedB = await moveRoundTripOrNull(win, sid, callId(1), 'C4')
    if (movedB) check('C4 Desk 里新挂的 B 读完后标「已删除」、没有打开按钮', movedB.desk.gone === '已删除' && !movedB.desk.open, JSON.stringify(movedB.desk))
    const backB = movedB && (await moveBack(win, sid, callId(1), movedB.handle, 'C4'))
    check('C4 收回聊天的 B 读完后:标「已删除」、没有打开按钮、正文还在', backB && backB.gone === '已删除' && !backB.open && backB.title === TITLE_B && backB.body.includes('稍后'), JSON.stringify(backB))
    await shot(win, 'light-deleted', chatCard(callId(1)))

    // C4b 读坏 ≠ 删除:写坏帖子 C 的文件,不重读目录 → 引擎回的不是 missing,卡片不许标「已删除」
    const files = []
    const walkC = (dir, depth = 0) => { if (depth > 8) return; for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (!e.isDirectory() || e.name.startsWith('userdata') || e.name === 'node_modules') continue; const p = path.join(dir, e.name); if (e.name === postC?.id && fs.existsSync(path.join(p, 'post.md'))) files.push(path.join(p, 'post.md')); else walkC(p, depth + 1) } }
    walkC(home)
    for (const f of files) fs.writeFileSync(f, 'not a post')
    const brokenC = await feedOp(win, { op: 'detail', target: postC?.id })
    check('C4b 帖子 C 的文件已写坏、引擎对 C 回的错误不是 missing', files.length >= 1 && files.every((f) => fs.readFileSync(f, 'utf8') === 'not a post') && !!brokenC.body?.error && brokenC.body.error !== 'missing', `文件=${files.length} detail=${JSON.stringify(brokenC.body)}`)
    const movedC = await moveRoundTripOrNull(win, sid, callId(4), 'C4b')
    const backC = movedC && (await moveBack(win, sid, callId(4), movedC.handle, 'C4b'))
    check('C4b 读完后不标「已删除」,保留原文和打开按钮,只是没有统计', backC && !backC.gone && backC.title === TITLE_C && backC.stats === 0 && backC.open === '查看', JSON.stringify(backC))

    // C9 切英文(不重载):原位换文案,已删除保留
    await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('ui:sync', { prefs: { tangu_locale: 'en' } }) })
    const english = await until(async () => {
      const s = await cardState(win)
      const A = s.find((c) => c.call === callId(0) && !c.desk), B = s.find((c) => c.call === callId(1) && !c.desk), R = s.find((c) => c.call === callId(2) && !c.desk)
      return A?.open === 'View' && A.cover && B?.gone === 'Deleted' && !B.open && R?.context === `Reply to “${TITLE_A}”` ? { A, B, R } : null
    }, 8000, 250)
    check('C9 切英文:按钮和「回复」原位换成英文,封面和「已删除」(Deleted)保留', !!english, JSON.stringify(english || (await cardState(win)).filter((c) => [callId(0), callId(1)].includes(c.call))))
    await shot(win, 'en-post', chatCard(callId(0)))
    await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('ui:sync', { prefs: { tangu_locale: 'zh' } }) })
    await until(async () => (await cardState(win)).find((c) => c.call === callId(0))?.open === '查看', 8000, 250)

    // 深色一套(重载后卡片重挂)
    await win.evaluate(() => { localStorage.setItem('forsion_theme_pref', 'dark'); localStorage.setItem('forsion_theme', 'dark') })
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    if (!(await win.locator(surface).count())) await openChat()
    else await expandFold()
    await until(async () => { const s = await cardState(win); return expected.every(([n]) => s.find((c) => c.call === callId(n) && !c.desk)?.settled) }, 20_000, 400)
    cards = await cardState(win)
    check('C4 重载后删掉的 B 仍是「已删除」(深色)', at(1)[0]?.gone === '已删除' && document_dark(await win.evaluate(() => document.documentElement.dataset.mode)), JSON.stringify(at(1)[0]))
    await shot(win, 'dark-post', chatCard(callId(0)))
    await shot(win, 'dark-reply', chatCard(callId(2)))
    await shot(win, 'dark-draft', chatCard(callId(3)))
    await shot(win, 'dark-deleted', chatCard(callId(1)))
    await win.evaluate(() => { localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_theme', 'light') })

    // C5 点帖子 A
    SPACE_NAMES.luoshu = ['小洛书', 'Luoshu', 'luoshu']
    const landOnA = () => until(async () => {
      if ((await activeSpace(win)) !== 'luoshu') return null
      const r = await reading(win)
      return r && r.text.includes('水洼') && !r.text.includes(TITLE_B) && r.top.includes('帖子与讨论') ? r : null
    }, 15_000, 300)
    const spaceBefore = await activeSpace(win)
    const peek = () => win.evaluate(() => {
      const n = [...document.querySelectorAll('.lcl-preview .luoshu.ls-peek')].find((x) => x.getClientRects().length)
      return n ? { text: n.textContent || '', settled: n.dataset.settled === '1', arrival: n.querySelector('.ls-reply.ls-arrival')?.dataset.reply || '', full: !!n.querySelector('[data-action="open-full"]') } : null
    })
    await win.locator(`${surface} ${chatCard(callId(0))} [data-action="open"]`).click()
    const peekA = await until(async () => { const p = await peek(); return p?.settled && p.text.includes('水洼') ? p : null }, 15_000, 300)
    check('C5 普通点帖子 A 的「查看」→ 预览卡里读到帖子 A 正文和讨论,没有切走 Space', !!peekA && peekA.full && (await activeSpace(win)) === spaceBefore && !!(await win.locator(`${surface} ${chatCard(callId(0))}`).count()), `space=${await activeSpace(win)} ${JSON.stringify(peekA)}`)
    await shot(win, 'peek-post')
    await win.locator('.lcl-preview .luoshu.ls-peek [data-action="open-full"]').click()
    const landedA = await landOnA()
    const peekGone = await until(async () => !(await peek()), 4000, 200)
    check('C5 预览卡里点「在小洛书中打开」→ 小洛书打开并停在帖子 A,预览收起', !!landedA && !!peekGone, `space=${await activeSpace(win)} peek=${JSON.stringify(await peek())}`)
    await shot(win, 'open-in-luoshu')

    // C5b 回复卡普通点 → 预览里是原帖 A,这条回复标出来
    if (!(await openChat())) throw new Error('回不到检查会话')
    await win.locator(`${surface} ${chatCard(callId(2))} [data-action="open"]`).click()
    const peekR = await until(async () => { const p = await peek(); return p?.settled && p.text.includes('水洼') && p.arrival ? p : null }, 15_000, 300)
    check('C5b 普通点回复卡 → 预览里是原帖 A,标出的正是这条回复', peekR?.arrival === reply?.id, JSON.stringify(peekR))
    await shot(win, 'peek-reply')
    await win.keyboard.press('Escape')
    await until(async () => !(await peek()), 4000, 200)

    // C6 回复卡 → 停在原帖 A、那条回复高亮
    if (!(await openChat())) throw new Error('回不到检查会话')
    await win.locator(`${surface} ${chatCard(callId(2))} [data-action="open"]`).click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
    const arrived = await until(async () => (await activeSpace(win)) === 'luoshu' && win.evaluate(({ id }) => {
      const n = [...document.querySelectorAll(`.luoshu.ls-main [data-reply="${id}"]`)].find((x) => x.getClientRects().length)
      return !!n && n.classList.contains('ls-arrival') && (n.closest('.luoshu.ls-main')?.textContent || '').includes('水洼')
    }, { id: reply?.id }), 15_000, 300)
    const replyDiag = await win.evaluate((id) => [...document.querySelectorAll(`[data-reply="${id}"]`)].map((n) => ({ cls: n.className, vis: n.getClientRects().length, inMain: !!n.closest('.luoshu.ls-main'), mainHasA: (n.closest('.luoshu.ls-main')?.textContent || '').includes('水洼') })), reply?.id)
    check('C6 ⌘ 点回复卡 → 小洛书打开原帖 A 并定位到这条回复', !!arrived, `space=${await activeSpace(win)} ${JSON.stringify(replyDiag)}`)
    await shot(win, 'reply-open-in-luoshu')

    // C7 草稿卡 → 进到这份草稿的审核编辑处
    if (!(await openChat())) throw new Error('回不到检查会话')
    await win.locator(`${surface} ${chatCard(callId(3))} [data-action="open"]`).click()
    const review = await until(async () => (await activeSpace(win)) === 'luoshu' && win.evaluate(() => {
      const main = [...document.querySelectorAll('.luoshu.ls-main')].find((n) => n.getClientRects().length)
      if (!main) return false
      const fields = [...main.querySelectorAll('textarea, input, [contenteditable="true"]')].map((n) => n.value ?? n.textContent ?? '').join('\n') + (main.textContent || '')
      return (main.textContent || '').includes('协助起草 · 确认后以你的名义发布') && [...main.querySelectorAll('.ls-top strong')].some((s) => s.textContent === '发帖') && fields.includes('去河边走走')
    }), 15_000, 300)
    check('C7 点草稿卡 → 小洛书进到这份草稿(正文「去河边走走」)的审核编辑', !!review, `space=${await activeSpace(win)}`)
    await shot(win, 'draft-review-in-luoshu')

    // C8 从草稿审核页离开:回到对话会离开小洛书 Space,Feed 连同开着的审核页一起卸载(不是藏起来)
    if (!(await openChat())) throw new Error('回不到检查会话')
    const feedGone = await until(async () => (await win.locator('.luoshu.ls-main').count()) === 0, 6000, 200)
    check('C8 离开审核页后 Feed 已卸载(DOM 里没有 .luoshu.ls-main)', !!feedGone, `剩 ${await win.locator('.luoshu.ls-main').count()} 个`)
    await win.locator(`${surface} ${chatCard(callId(0))} [data-action="open"]`).click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
    check('C8 关掉审核页后 ⌘ 点帖子 A 的卡 → 小洛书仍打开并停在帖子 A', !!(await landOnA()), `space=${await activeSpace(win)}`)

    check('页面没有抛错', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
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
const document_dark = (mode) => mode === 'dark'
const moveRoundTripOrNull = (...a) => moveRoundTrip(...a).catch((e) => { check(`${a[3]} 移到 Desk`, false, e.message); return null })
main().catch((e) => { console.error(e); process.exit(1) })
