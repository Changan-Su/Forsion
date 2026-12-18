#!/usr/bin/env node
/**
 * 小洛书聊天卡片(local_feed 的 post / reply / draft 结果卡)的真 Electron 检查。
 * 真托管引擎(本检出 tangu-agent/dist)× 本检出的随包小洛书 × 本机假模型(OpenAI 兼容,写死的工具调用)× 隔离 TANGU_HOME。
 * 真 HOME 不换(换了 macOS 会弹登录钥匙串框),只隔离 TANGU_HOME / userData / 工作目录。
 *
 * 假模型按对话里已有几条工具结果出下一步: post A(带封面图)→ post B → reply(回 A)→ draft → post C → post 空正文(Error: content)→ 收尾正文。
 * 会话经引擎 HTTP 建(带 agentSlug,local_feed 只给有身份的 Agent),run 也经 HTTP 发,不走真模型。
 *
 * 断言:
 *  C0 临时家目录里装的小洛书是本检出的版本(0.1.11 起)
 *  C1 post / reply / draft 都出卡(5 张:三条帖子、一条回复、一份草稿);Error: content 那次是通用工具记录
 *  C2 回复卡顶上是「回复 《原帖标题》」;草稿卡标「草稿 · 待你审核」、主按钮「去小洛书审核」;帖子卡有作者和统计
 *  C3 卡片移到 Agent Desk 重新挂(surface=desk)后照样画出来
 *  C4 在盘上删掉帖子 B 后重挂:标「已删除」、没有打开按钮,正文还在
 *  C4b 帖子文件读坏(store 也回 missing,但 activity.incomplete)→ 不标「已删除」,内容照旧
 *  C5 点帖子 A 的「在小洛书中查看」→ 小洛书 Space 打开并停在该帖
 *  C6 点回复卡 → 停在原帖并定位到这条回复;C7 点草稿卡 → 进到这份草稿的审核编辑
 * 截图(浅色 / 深色各一套 + Desk 一张)写到 SHOT_DIR(缺省系统临时目录 luoshu-chat-card-shots)。
 *
 * 用法(cd desktop;先 npm run build,tangu-agent 里 npm run build):
 *   node ../../.claude/hooks/devlock.cjs run --vehicle=e2e --what="luoshu chat card" --eta=4 -- npm run check:luoshu-card
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const zlib = require('zlib')
const crypto = require('crypto')
const electron = require('./lib/launch-electron.cjs')
const { boot, activeSpace, sleep, SPACE_NAMES } = require('./lib/uiux-electron.cjs')

const ROOT = path.join(__dirname, '..')
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), 'luoshu-chat-card-shots')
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
  ]
  return steps[tools.length] || null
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
    fake.requests.push({ mine, offered, step: step?.action || 'text' })
    const base = { id: `chatcmpl_${fake.requests.length}`, created: Math.floor(Date.now() / 1000), model: body?.model || MODEL }
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    const content = offered ? '已经发好了。' : 'OK'
    const call = step ? { index: 0, id: `call_${fake.requests.length}`, type: 'function', function: { name: 'local_feed', arguments: JSON.stringify(step) } } : null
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

// ── 页面里的小工具 ──────────────────────────────────────────────────────────
const engine = (win, p, method = 'GET', body) => win.evaluate(async ({ p, method, body }) => {
  const c = await window.tangu.getConfig()
  const r = await fetch(`${c.backendUrl}${p}`, { method, headers: { Authorization: `Bearer ${c.token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: r.status, body: await r.json().catch(() => null) }
}, { p, method, body })
const cardState = (win) => win.evaluate(() => [...document.querySelectorAll('[data-plugin-tool-card="local_feed"] .ls-card, [data-plugin-tool-card-desk="local_feed"] .ls-card')].map((c) => ({
  kind: c.dataset.luoshuCard,
  id: c.dataset.post,
  desk: !!c.closest('[data-plugin-tool-card-desk]'),
  context: c.querySelector('.ls-card-context')?.hidden ? '' : c.querySelector('.ls-card-context')?.textContent || '',
  title: c.querySelector('.ls-card-title')?.textContent || '',
  body: c.querySelector('.ls-card-body')?.textContent || '',
  by: c.querySelector('.ls-card-by')?.hidden ? '' : c.querySelector('.ls-card-by')?.textContent || '',
  stats: c.querySelectorAll('.ls-card-stat').length,
  gone: c.querySelector('.ls-card-gone')?.hidden ? '' : c.querySelector('.ls-card-gone')?.textContent || '',
  open: c.querySelector('[data-action="open"]')?.textContent || '',
  cover: c.querySelector('.ls-card-media img.ls-cover')?.src || '',
  head: c.closest('[data-plugin-tool-card],[data-plugin-tool-card-desk]')?.querySelector('.sketch-card-title')?.textContent || '',
})))
async function shot(win, name, selector) {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const file = path.join(SHOT_DIR, name + '.png')
  if (selector) {
    // 对话底部的输入框浮在消息上面:先把卡片滚到中间再截,免得被盖住
    await win.locator(selector).first().evaluate((n) => n.scrollIntoView({ block: 'center' })).catch(() => {})
    await sleep(300)
  }
  if (selector) await win.locator(selector).first().screenshot({ path: file }).catch((e) => console.log('  截图失败', name, e.message))
  else await win.screenshot({ path: file }).catch(() => {})
  console.log(`      截图 ${file}`)
}
const cardSel = (id) => `[data-plugin-tool-card="local_feed"]:has(.ls-card[data-post="${id}"])`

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
  try {
    const win = await app.firstWindow({ timeout: 30_000 })
    win.on('pageerror', (e) => pageErrors.push(e.message))
    await boot(app, win, { space: 'tangu', width: 1440, height: 900 })
    await win.evaluate(() => localStorage.setItem('forsion_locale', 'zh'))

    // C0 装的是本检出的小洛书
    const manifest = await until(async () => JSON.parse(fs.readFileSync(path.join(home, 'plugins', 'forsion-luoshu', 'manifest.json'), 'utf8')), 20_000)
    const own = JSON.parse(fs.readFileSync(path.join(ROOT, '../extensions/forsion-luoshu/manifest.json'), 'utf8'))
    check('C0 临时家目录里的小洛书 = 本检出版本', manifest && manifest.version === own.version, `${manifest?.version} vs ${own.version}`)

    // 灌历史:建 Agent 会话、发一轮,假模型依次调 local_feed
    const ready = await until(async () => (await engine(win, '/agent/sessions')).status === 200, 60_000, 1000)
    if (!ready) throw new Error('引擎没起来')
    const created = await engine(win, '/agent/sessions', 'POST', { title: '小洛书卡片检查', model_id: `${PROVIDER}/${MODEL}`, agent_config: { agentSlug: SLUG, approvalMode: 'full-auto', cwd: ws } })
    const sid = created.body?.id || created.body?.session?.id
    if (!sid) throw new Error('建会话失败 ' + JSON.stringify(created))
    const run = await engine(win, '/agent/runs', 'POST', { session_id: sid, model_id: `${PROVIDER}/${MODEL}`, message: `${PROBE} 把今天的散步记一下，发到小洛书。`, agent_config: { agentSlug: SLUG, approvalMode: 'full-auto', cwd: ws } })
    console.log('  run', run.status, JSON.stringify(run.body).slice(0, 160))
    const done = await until(async () => fake.requests.some((x) => x.step === 'text' && x.offered), 90_000, 500)
    await sleep(2000) // 收尾正文落库
    console.log('  假模型请求', JSON.stringify(fake.requests), '工具结果', JSON.stringify(fake.results))
    if (!fake.offered) throw new Error('local_feed 没提供给会话(身份 / 审批 / 插件没装上)')
    if (!done) console.log('  run 没在 90s 内结束,照现状往下查')
    const receipts = fake.results.map((t) => { try { return JSON.parse(t) } catch { return null } })
    const [postA, postB, reply, draft, postC] = receipts
    console.log('  回执', JSON.stringify(receipts), '第六次', fake.results[5])

    // 打开会话(Agent 会话不在普通会话列表里,走 forsion://session 深链接,同用户从别处点进来)
    const openChat = async () => {
      await app.evaluate(({ app }, url) => { app.emit('open-url', { preventDefault() {} }, url) }, `forsion://session/${sid}`)
      return win.waitForSelector(`[data-chat-surface="chat"][data-session-id="${sid}"]`, { timeout: 20_000 }).then(() => true, () => false)
    }
    if (!(await openChat())) throw new Error('深链接没打开检查会话')
    await until(async () => (await cardState(win)).filter((c) => c.by || c.kind === 'draft').length >= 5 && (await cardState(win)).some((c) => c.cover), 15_000, 400)
    await sleep(800)

    // C1 / C2
    let cards = await cardState(win)
    const byId = (id) => cards.find((c) => c.id === id)
    const groups = win.locator('.tool-group-head')
    for (let i = 0; i < await groups.count(); i++) await groups.nth(i).click().catch(() => {})
    await sleep(500)
    const generic = await win.evaluate(() => [...document.querySelectorAll('.tool-row-verb')].length)
    check('C1 post / reply / draft 都出卡(5 张)', cards.length === 5 && ['post', 'post', 'reply', 'draft'].every((k, i) => cards.filter((c) => c.kind === k).length >= (k === 'post' ? 2 : 1)), JSON.stringify(cards.map((c) => c.kind)))
    check('C1 Error 那次是通用工具记录', /^Error:/.test(fake.results[5] || '') && generic >= 1, `第六次回执=${fake.results[5]} 通用行=${generic}`)
    for (let i = 0; i < await groups.count(); i++) await groups.nth(i).click().catch(() => {})
    const a = postA && byId(postA.id)
    check('C2 帖子卡:标题、正文、作者、统计、「在小洛书中查看」、卡头「帖子 · 小洛书」', a && a.title === TITLE_A && a.body.includes('水洼') && a.by.includes('Scout') && a.stats === 2 && a.open === '在小洛书中查看' && a.head.startsWith('帖子'), JSON.stringify(a))
    check('C2 帖子卡:封面缩略图读出来了(blob:)', a && a.cover.startsWith('blob:'), a?.cover)
    const rp = reply && byId(reply.id)
    check('C2 回复卡:「回复 《原帖标题》」', rp && rp.context === `回复 《${TITLE_A}》` && rp.body.includes('雨后的空气'), JSON.stringify(rp))
    const dr = draft && byId(draft.id)
    check('C2 草稿卡:「草稿 · 待你审核」+「去小洛书审核」', dr && dr.context === '草稿 · 待你审核' && dr.open === '去小洛书审核' && dr.title === '周末的计划', JSON.stringify(dr))

    // 浅色一套
    await shot(win, 'light-post', cardSel(postA?.id))
    await shot(win, 'light-reply', cardSel(reply?.id))
    await shot(win, 'light-draft', cardSel(draft?.id))

    // C3 移到 Desk 重挂
    await win.locator(`${cardSel(postA?.id)} [data-act="tool-card-desk"]`).click().catch(() => {})
    const desk = await until(async () => (await cardState(win)).find((c) => c.desk && c.id === postA?.id && c.by), 10_000, 300)
    check('C3 帖子卡移到 Agent Desk 后重新挂、照样画出来', desk && desk.title === TITLE_A && desk.stats === 2, JSON.stringify(desk))
    await sleep(600)
    await shot(win, 'desk-post')
    await win.locator('.agent-desk.open .desk-cap button[aria-haspopup="menu"]').last().click().catch(() => {})
    await sleep(400)
    await win.locator('text=放回对话').first().click().catch(() => {})
    await sleep(1000)

    // C4 删掉帖子 B 后重挂
    const dirs = []
    const walk = (d, depth = 0) => { if (depth > 8) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (!e.isDirectory() || e.name.startsWith('userdata') || e.name === 'node_modules') continue; const p = path.join(d, e.name); if (e.name === postB?.id) dirs.push(p); else walk(p, depth + 1) } }
    walk(home)
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
    const refresh = await engine(win, '/extensions/forsion-luoshu/luoshu/feed', 'POST', { op: 'list', refresh: true })
    console.log('  删除帖子 B 目录', dirs.length, '刷新', refresh.status)
    await win.locator(`${cardSel(postB?.id)} [data-act="tool-card-desk"]`).click().catch(() => {})
    await sleep(1200)
    await win.locator('.agent-desk.open .desk-cap button[aria-haspopup="menu"]').last().click().catch(() => {})
    await sleep(400)
    await win.locator('text=放回对话').first().click().catch(() => {})
    const goneCard = await until(async () => (await cardState(win)).find((c) => !c.desk && c.id === postB?.id && c.gone), 10_000, 300)
    check('C4 帖子删除后重挂:标「已删除」、没有打开按钮、正文还在', goneCard && goneCard.gone === '已删除' && !goneCard.open && goneCard.title === TITLE_B && goneCard.body.includes('稍后'), JSON.stringify(goneCard || (await cardState(win)).find((c) => c.id === postB?.id)))
    await shot(win, 'light-deleted', cardSel(postB?.id))

    // 深色一套(重载后卡片重挂)
    await win.evaluate(() => { localStorage.setItem('forsion_theme_pref', 'dark'); localStorage.setItem('forsion_theme', 'dark') })
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await sleep(1500)
    if (!(await win.locator(`[data-chat-surface="chat"][data-session-id="${sid}"]`).count())) await openChat()
    await until(async () => (await cardState(win)).filter((c) => c.by || c.gone || c.kind === 'draft').length >= 5, 15_000, 400)
    await sleep(800)
    cards = await cardState(win)
    check('C4 重载后删掉的那条仍是「已删除」(深色)', cards.find((c) => c.id === postB?.id)?.gone === '已删除', JSON.stringify(cards.find((c) => c.id === postB?.id)))
    await shot(win, 'dark-post', cardSel(postA?.id))
    await shot(win, 'dark-reply', cardSel(reply?.id))
    await shot(win, 'dark-draft', cardSel(draft?.id))
    await shot(win, 'dark-deleted', cardSel(postB?.id))
    await win.evaluate(() => { localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_theme', 'light') })

    // C4b 读坏 ≠ 删除:把帖子 C 的文件写坏,store 同样回 missing,但目录读不全 → 卡片不许标「已删除」
    const files = []
    const walkC = (d, depth = 0) => { if (depth > 8) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (!e.isDirectory() || e.name.startsWith('userdata') || e.name === 'node_modules') continue; const p = path.join(d, e.name); if (e.name === postC?.id && fs.existsSync(path.join(p, 'post.md'))) files.push(path.join(p, 'post.md')); else walkC(p, depth + 1) } }
    walkC(home)
    for (const f of files) fs.writeFileSync(f, 'not a post')
    await engine(win, '/extensions/forsion-luoshu/luoshu/feed', 'POST', { op: 'list', refresh: true }) // 同信息流刷新:重读目录
    const broken = await engine(win, '/extensions/forsion-luoshu/luoshu/feed', 'POST', { op: 'detail', target: postC?.id })
    const health = await engine(win, '/extensions/forsion-luoshu/luoshu/feed', 'POST', { op: 'activity' })
    console.log('  写坏帖子 C', files.length, 'detail', JSON.stringify(broken.body), 'incomplete', health.body?.incomplete)
    await win.locator(`${cardSel(postC?.id)} [data-act="tool-card-desk"]`).click().catch(() => {})
    await sleep(1200)
    await win.locator('.agent-desk.open .desk-cap button[aria-haspopup="menu"]').last().click().catch(() => {})
    await sleep(400)
    await win.locator('text=放回对话').first().click().catch(() => {})
    await sleep(2500)
    const damaged = (await cardState(win)).find((c) => !c.desk && c.id === postC?.id)
    check('C4b 帖子文件读坏(重读目录后 detail 也回 missing、activity.incomplete):不标「已删除」,内容照旧,只是没有统计', broken.body?.error === 'missing' && health.body?.incomplete === true && damaged && !damaged.gone && damaged.title === TITLE_C && damaged.stats === 0 && !!damaged.open, JSON.stringify(damaged))

    // C5 点「在小洛书中查看」
    SPACE_NAMES.luoshu = ['小洛书', 'Luoshu', 'luoshu']
    await win.locator(`${cardSel(postA?.id)} [data-action="open"]`).click()
    const landed = await until(async () => {
      if ((await activeSpace(win)) !== 'luoshu') return null
      return win.evaluate((title) => {
        const reading = [...document.querySelectorAll('.luoshu .ls-reading')].find((n) => n.getClientRects().length)
        return reading && reading.textContent.includes('水洼') && [...document.querySelectorAll('.luoshu .ls-top strong')].some((s) => s.textContent === '帖子与讨论') ? title : null
      }, TITLE_A)
    }, 15_000, 300)
    check('C5 点「在小洛书中查看」→ 小洛书打开并停在该帖', !!landed, `space=${await activeSpace(win)}`)
    await shot(win, 'open-in-luoshu')

    // C6 回复卡「在小洛书中查看」→ 停在原帖、那条回复高亮
    if (!(await openChat())) throw new Error('回不到检查会话')
    await win.locator(`${cardSel(reply?.id)} [data-action="open"]`).click()
    const arrived = await until(async () => (await activeSpace(win)) === 'luoshu' && win.evaluate((id) => {
      const n = document.querySelector(`.luoshu [data-reply="${id}"]`)
      return !!n && n.classList.contains('ls-arrival') && n.getClientRects().length > 0
    }, reply?.id), 15_000, 300)
    check('C6 点回复卡 → 小洛书打开原帖并定位到这条回复', !!arrived, `space=${await activeSpace(win)}`)
    await shot(win, 'reply-open-in-luoshu')

    // C7 草稿卡「去小洛书审核」→ 进到这份草稿的审核编辑处(放最后:写作面板开着时别的卡不抢)
    if (!(await openChat())) throw new Error('回不到检查会话')
    await win.locator(`${cardSel(draft?.id)} [data-action="open"]`).click()
    const review = await until(async () => (await activeSpace(win)) === 'luoshu' && win.evaluate(() => {
      const text = [...document.querySelectorAll('.luoshu')].filter((n) => n.getClientRects().length).map((n) => n.textContent).join('')
      return text.includes('协助起草 · 确认后以你的名义发布') && [...document.querySelectorAll('.luoshu .ls-top strong')].some((s) => s.textContent === '发帖')
    }), 15_000, 300)
    check('C7 点草稿卡 → 小洛书进到这份草稿的审核编辑', !!review, `space=${await activeSpace(win)}`)
    await shot(win, 'draft-review-in-luoshu')
    check('页面没有抛错', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
  } finally {
    await app.close().catch(() => {})
    server.close()
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
