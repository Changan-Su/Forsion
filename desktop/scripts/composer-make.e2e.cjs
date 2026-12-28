#!/usr/bin/env node
/**
 * 输入卡上方的图片 / 视频参数行,整条链:真 Electron × 真托管引擎 × 签过名的测试插件(fixtures/composer-make)× 假对话模型 × 假生图 × 假视频云端 × 隔离 home。
 *
 * 量的是:只有点名 composer.make 的模式出这一行;切类型字和图都在;选择记住、下一条对话接着用;窄了折行不裁字;
 * 设置随消息补给画图和拍视频的工具;插话、排队、没发出去的重发都用发出那一刻的;描述照原文只建单、建不成字还在;全程没有开拍。
 *
 * 用法(cd desktop;先 npm run build + tangu-agent 里 npm run build,本脚本不替你 build;过设备锁):
 *   node <仓根>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="composer make e2e" --eta=3 -- node scripts/composer-make.e2e.cjs
 *   SHOT_DIR=<目录> 截图目录,缺省系统临时目录 forsion-composer-make。
 * 退出码:任一断言 FAIL 或渲染层抛错 → 1。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const { pathToFileURL } = require('url')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const { enterSpace } = require('./lib/uiux-electron.cjs')
const { testKey, signBundle, trustedApp } = require('./lib/official-test-app.cjs')

const ROOT = path.join(__dirname, '..')
const FIX = path.join(__dirname, 'fixtures')
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), 'forsion-composer-make')
const PROVIDER = 'stubmake', MODEL = 'chat-model', IMAGE_MODEL = 'stub-image', ID = 'forsion-maketest'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms, every = 120) { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() > end) return null; await sleep(every) } }

let failed = 0
function check(name, ok, detail = '') {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  | ${String(detail).replace(/\s+/g, ' ').slice(0, 300)}` : ''}`)
}

// ── 假对话模型:话里有「画」就调一次画图,有「拍」就写一张视频单,都只给描述;有「等一等」就停住,等台架放行 ──
const FRAME = fs.readFileSync(path.join(FIX, 'video-card', 'frame.jpg'))
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p?.text || '').join('\n') : '')
const asked = [] // 每次对话请求里最后一条用户消息
const drawn = [] // 生图请求
let release = null
const model = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (d) => chunks.push(d))
  req.on('end', async () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    const json = (o, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
    let body = {}
    try { body = JSON.parse(raw || '{}') } catch { /* 改图是 multipart */ }
    if (/\/models$/.test(req.url)) return json({ object: 'list', data: [{ id: MODEL, object: 'model' }] })
    if (/\/images\/(generations|edits)$/.test(req.url)) { drawn.push(body); return json({ created: 1, data: Array.from({ length: Number(body.n) || 1 }, () => ({ b64_json: FRAME.toString('base64') })) }) }
    if (!/\/chat\/completions$/.test(req.url)) return json({ error: { message: 'no route' } }, 404)
    const messages = body.messages || []
    // 引擎把本轮的说明另放一条用户消息跟在原话后面:连着的几条合起来才是这一轮
    const at = messages.map((m) => m.role).lastIndexOf('user')
    let from = at
    while (from > 0 && messages[from - 1].role === 'user') from--
    const said = at >= 0 ? messages.slice(from, at + 1).map((m) => textOf(m.content)).join('\n\n') : ''
    const used = messages.slice(at + 1).some((m) => m.role === 'tool')
    const chat = !!body.tools?.length && !/^Start this round/.test(said) // 后台自己跑的那一轮不算
    if (chat && !used) asked.push(said)
    if (chat && /等一等/.test(said) && !used) await new Promise((r) => { release = r })
    const step = !chat || used ? null : /画一片海/.test(said) ? ['generate_image', { prompt: 'a quiet bay at dusk' }] : /拍一段海/.test(said) ? ['generate_video', { prompt: '海面，镜头慢慢推近。', first_frame: 'none' }] : null
    const base = { id: 'chatcmpl_stub', created: 1, model: MODEL }, usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    const tool_calls = step && [{ index: 0, id: `call_${Math.random().toString(36).slice(2, 9)}`, type: 'function', function: { name: step[0], arguments: JSON.stringify(step[1]) } }]
    const text = step ? '' : '好了。', finish = step ? 'tool_calls' : 'stop'
    if (!body.stream) return json({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: text || null, ...(tool_calls ? { tool_calls } : {}) }, finish_reason: finish }], usage })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const chunk = (delta, end = null, extra = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: end }], ...extra })}\n\n`)
    chunk({ role: 'assistant', content: text, ...(tool_calls ? { tool_calls } : {}) }); chunk({}, finish, { usage })
    res.end('data: [DONE]\n\n')
  })
})

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-composer-make-'))
const userData = path.join(home, 'userdata')
const key = testKey()
function prepareHome() {
  const vault = path.join(home, 'vault'), ws = path.join(home, 'workspace'), plugin = path.join(home, 'plugins', ID)
  for (const d of [`${userData}-dev`, ws, vault]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(vault, 'welcome.md'), '# composer make\n')
  fs.writeFileSync(path.join(`${userData}-dev`, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
  fs.writeFileSync(path.join(`${userData}-dev`, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', sandbox: 'none', browserEnabled: false, unitHostEnabled: false, defaultWorkspaceDir: ws, modelId: `${PROVIDER}/${MODEL}` }))
  fs.cpSync(path.join(FIX, 'composer-make'), plugin, { recursive: true })
  signBundle(plugin, key.privateKey)
}

const pageErrors = [], shots = []
async function main() {
  const bench = await import(pathToFileURL(path.join(ROOT, '..', 'tangu-agent', 'dist', 'testing', 'videoBench.js')).href)
  const cloud = await bench.startFakeVideoServer()
  await new Promise((r) => model.listen(0, '127.0.0.1', r))
  prepareHome()
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const appDir = trustedApp(ROOT, path.join(home, 'app'), { [ID]: key.pem })
  const env = {
    ...process.env, TANGU_HOME: home, TANGU_CLOUD_URL: cloud.url, TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1',
    TANGU_PROVIDER_ID: PROVIDER, TANGU_PROVIDER_BASE_URL: `http://127.0.0.1:${model.address().port}/v1`, TANGU_PROVIDER_API_KEY: 'stub-not-a-real-key',
    TANGU_PROVIDER_MODELS: MODEL, TANGU_PROVIDER_IMAGE_MODELS: IMAGE_MODEL,
  }
  delete env.TANGU_BACKEND_URL
  delete env.TANGU_PLUGIN_MODES
  const app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--use-mock-keychain', '--lang=zh-CN', appDir], cwd: ROOT, env, timeout: 60_000 })
  let win
  const shot = async (name) => { const file = path.join(SHOT_DIR, `${name}.png`); await win.screenshot({ path: file }); shots.push(file) }
  const size = (w, h) => app.evaluate(({ BrowserWindow }, [a, b]) => { const x = BrowserWindow.getAllWindows()[0]; x.setMinimumSize(300, 400); x.setContentSize(a, b) }, [w, h]).catch(() => {})
  try {
    win = await app.firstWindow({ timeout: 60_000 })
    win.on('pageerror', (e) => pageErrors.push(String(e?.message || e).slice(0, 200)))
    win.setDefaultTimeout(12_000)
    await size(1280, 860)
    await win.waitForSelector('#root', { timeout: 40_000 })
    await skipOnboarding(win, 15_000)
    await win.waitForSelector('.rb', { timeout: 45_000 })
    await win.locator('#tangu-splash').waitFor({ state: 'detached', timeout: 30_000 }).catch(() => {})
    if (!await until(async () => (await win.evaluate(() => window.tangu.backendStatus())).state === 'ready', 90_000, 200)) throw new Error('托管引擎没有就绪')
    if (!await enterSpace(win, 'tangu')) throw new Error('没进 Tangu')
    await sleep(800)

    const ta = () => win.locator('.t2c-ta').last()
    const row = () => win.locator('[data-composer-make]')
    const kind = () => row().getAttribute('data-composer-make')
    const chip = (id) => row().locator(`[data-video-param="${id}"]`)
    const chips = async () => (await row().locator('[data-video-param]').allInnerTexts()).map((s) => s.trim())
    const menu = () => win.locator('.ctx-video-param')
    const items = () => menu().locator('[role^="menuitem"]')
    const pick = async (id, text) => { await chip(id).click(); await menu().waitFor(); await items().filter({ hasText: text }).first().click(); await menu().waitFor({ state: 'detached' }); await sleep(150) }
    const to = async (k) => { await row().locator(`[data-make-kind="${k}"]`).click(); await until(async () => await kind() === k, 3000); await sleep(150) }
    const tiles = () => win.locator('[data-make-slot]')
    const slots = () => tiles().evaluateAll((all) => all.map((e) => e.dataset.makeSlot))
    const files = (n, name = 'pic') => Array.from({ length: n }, (_, i) => ({ name: `${name}${i + 1}.jpg`, mimeType: 'image/jpeg', buffer: FRAME }))
    const addFiles = (list) => win.locator('.t2c-tilerow input[type=file]').setInputFiles(list)
    const idle = () => until(async () => !(await win.locator('.t2c-stop').count()), 25_000)
    const say = async (text) => { await ta().click(); await ta().fill(text); await ta().press('Enter') }
    const lineOf = (words) => asked.filter((s) => s.includes(words)).at(-1)?.split(words)[1]?.match(/\[Composer set to [^\]]*\]/)?.[0] ?? ''
    const heard = (words, n = 1) => until(async () => asked.filter((s) => s.includes(words)).length >= n, 25_000)
    const enter = async (name) => {
      await win.locator('.mode-pill-btn').last().click()
      const entry = win.getByText(name, { exact: true })
      if (!await until(() => entry.last().isVisible(), 10_000)) throw new Error(`菜单里没有「${name}」`)
      await entry.last().click(); await sleep(700)
    }

    // ① 只在点名的模式里出现
    await win.getByText('新会话', { exact: true }).first().click()
    await ta().waitFor({ timeout: 15_000 })
    check('任务模式里没有这一行', !(await row().count()) && !(await win.locator('.mk-add').count()))
    await enter('普通台架')
    check('没点名的插件模式里也没有', !(await row().count()))
    await enter('创作台架')
    check('点名的模式里有,停在第一个', !!await until(async () => await kind() === 'picture', 10_000))
    check('图片这一行:模型、画幅、清晰度、张数', !!await until(async () => (await chips()).length === 4, 8_000) && (await chips()).slice(1).join('|') === '16:9|清晰度自动|1 张', (await chips()).join('|'))
    const above = () => row().evaluate((el) => {
      const r = el.getBoundingClientRect(), c = document.querySelector('.t2c-inner:has([data-composer-make]) .t2c-card').getBoundingClientRect(), man = document.querySelector('.t2-xyra-snowman')?.getBoundingClientRect()
      const parts = [...el.querySelectorAll('button, .mk-verbatim')].map((b) => b.getBoundingClientRect())
      return { inside: !!el.closest('.t2c-card'), gap: Math.round(c.top - r.bottom), left: Math.round(r.left - c.left), man: !!man, hit: !!man && parts.some((p) => p.right > man.left && p.left < man.right && p.bottom > man.top && p.top < man.bottom) }
    })
    const at = await above()
    check('这一行在输入卡外面、紧贴上沿、左边对齐,不压到卡沿上的小人', !at.inside && at.gap >= 4 && at.gap <= 12 && at.left === 0 && !at.hit, JSON.stringify(at))
    const used = await row().evaluate((el) => {
      const card = el.parentElement.querySelector('[data-element-target]')
      card.removeAttribute('data-element-used-at'); el.querySelector('[data-video-param="ratio"]').focus()
      const at = !!card.getAttribute('data-element-used-at'); document.activeElement.blur(); return at
    })
    check('焦点在参数上也算在用这张输入框', used)
    await sleep(300); await shot('1-picture')

    // ② 切换与记住
    await ta().fill('海边的黄昏')
    await pick('ratio', '9:16'); await pick('count', '2 张'); await pick('quality', '精细')
    await to('video')
    check('视频这一行:模型、时长、画幅、清晰度、条数', !!await until(async () => (await chips()).length === 5, 10_000), (await chips()).join('|'))
    check('首帧、尾帧两个位置都在,先放首帧', await win.locator('[data-make-add="first"]').isEnabled() && await win.locator('[data-make-add="last"]').isDisabled())
    await sleep(900) // 等价钱问回来
    await chip('duration').click(); await menu().waitFor()
    const rows = await items().allInnerTexts()
    check('价钱写在菜单每一档后面', rows.length === 4 && rows.every((r) => /\d+%/.test(r)), rows.join(' / '))
    await sleep(200); await shot('2-video-menu')
    await items().filter({ hasText: '8 秒' }).first().click(); await menu().waitFor({ state: 'detached' })
    check('输入框上不写价钱', !/%|积分/.test(await row().innerText()), await row().innerText())
    await pick('ratio', '9:16'); await pick('count', '2 条')
    check('切类型字还在', await ta().inputValue() === '海边的黄昏')
    await to('picture')
    check('图片和视频各记各的', (await chips()).slice(1).join('|') === '9:16|精细|2 张', (await chips()).join('|'))

    // ③ 设置补给画图工具
    await say('画一片海')
    check('说一句画面 → 带着设置画', !!await until(async () => drawn.length > 0, 30_000) && drawn.reduce((n, d) => n + (Number(d.n) || 1), 0) === 2 && drawn[0].quality === 'high', JSON.stringify(drawn[0] && { size: drawn[0].size, n: drawn[0].n, quality: drawn[0].quality, model: drawn[0].model, times: drawn.length }))
    check('那一行说明写在这条消息末尾', /^\[Composer set to picture: .*9:16, high quality, 2 images\./.test(lineOf('画一片海')), lineOf('画一片海'))
    await idle(); await sleep(500)
    check('气泡里看不到那行说明', !(await win.locator('.t2-user').allInnerTexts()).join().includes('Composer set'))

    // ④ 插话、排队、重发:都用发出那一刻的
    await to('video')
    await say('等一等，先想想这段')
    await heard('先想想这段')
    await say('镜头慢一点')
    await sleep(600)
    await pick('duration', '15 秒')
    await say('/compact'); await sleep(300)
    await say('最后说一句颜色'); await sleep(400)
    await pick('duration', '5 秒'); await to('picture')
    release?.(); release = null
    check('插话带着它自己的设置', !!await heard('镜头慢一点') && /video: .*8 seconds, 9:16/.test(lineOf('镜头慢一点')), lineOf('镜头慢一点'))
    check('排队的带着排队时的设置', !!await heard('最后说一句颜色') && /video: .*15 seconds/.test(lineOf('最后说一句颜色')), lineOf('最后说一句颜色'))
    await idle(); await sleep(600)
    // 没发出去的那条(引擎回 400):换了设置再点重试。编辑重发和重新生成在插件模式里被引擎挡着(要先分出一份旧版),那两条路由单测看
    await to('video'); await pick('duration', '10 秒')
    await app.context().route((u) => u.pathname.endsWith('/agent/runs'), (r) => r.request().method() === 'POST' ? r.fulfill({ status: 400, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"detail":"stub refused"}' }) : r.continue())
    await say('这句先没发出去')
    const failedRow = win.locator('.t2-failed').last()
    await failedRow.waitFor({ timeout: 15_000 })
    await app.context().unrouteAll({ behavior: 'ignoreErrors' })
    await pick('duration', '5 秒'); await to('picture')
    await failedRow.locator('.t2-failed-btn').last().click()
    check('没发出去的重发,用原来那份', !!await heard('这句先没发出去') && /video: .*10 seconds/.test(lineOf('这句先没发出去')) && await kind() === 'picture', lineOf('这句先没发出去'))
    await idle(); await sleep(400)

    // ⑤ 图:首帧、尾帧、参考图
    await to('video')
    await addFiles(files(1, 'first')); await until(async () => (await slots()).length === 1, 5000)
    check('放进首帧,画幅跟着它', (await slots()).join() === 'first' && (await chips()).includes('画幅跟首帧') && await win.locator('[data-make-add="last"]').isEnabled(), (await chips()).join('|'))
    await addFiles(files(1, 'last')); await until(async () => (await slots()).length === 2, 5000)
    check('第二张是尾帧', (await slots()).join() === 'first,last')
    const names = () => tiles().locator('.att-tile').evaluateAll((all) => all.map((e) => e.title))
    await win.locator('[data-make-swap]').click(); await sleep(200)
    check('首尾帧能对调', (await names()).join() === 'last1.jpg,first1.jpg', (await names()).join())
    await ta().fill('有人从窗前慢慢走过，镜头不动。'); await sleep(300)
    await shot('3-video')
    await to('picture')
    check('切到图片,图留着当参考图', (await slots()).join() === 'reference,reference')
    await addFiles(files(1, 'extra')); await until(async () => (await slots()).length === 3, 5000)
    await to('video')
    check('放不下的先说明', (await slots()).join() === 'first,last,out' && (await win.locator('[data-make-note]').innerText()).includes('1 张'), await win.locator('[data-make-note]').innerText().catch(() => ''))
    await sleep(300); await shot('4-left-out')
    await to('picture')
    check('切回来三张都在', (await slots()).join() === 'reference,reference,reference' && !(await win.locator('[data-make-note]').count()))
    await to('video')

    // ⑥ 描述照原文
    const verbatim = win.locator('[data-make-verbatim]')
    check('描述照原文缺省关', await verbatim.getAttribute('aria-checked') === 'false')
    await verbatim.click()
    const before = asked.length
    cloud.behave.onQuote = () => ({ status: 503, body: { error: { code: 'upstream_failed', message: 'busy' } } })
    await ta().press('Enter'); await sleep(1500)
    check('建单失败:字和图都在,没有单子', await ta().inputValue() === '有人从窗前慢慢走过，镜头不动。' && (await slots()).length === 3 && !(await win.locator('[data-video-card]').count()))
    await shot('5-card-failed')
    cloud.behave.onQuote = undefined
    await ta().press('Enter')
    const card = win.locator('[data-video-card]').last()
    check('照原文建了一张单', !!await until(() => card.isVisible(), 12_000) && (await card.innerText()).includes('有人从窗前慢慢走过，镜头不动。'))
    check('单上有首帧,参数是这一行的', !!await until(() => card.locator('.t2v-thumb img').evaluate((e) => e.naturalWidth > 0), 8_000) && (await card.innerText()).includes('5 秒') && (await card.innerText()).includes('2 条'), await card.innerText())
    check('没经过 AI,也没有开拍', asked.length === before && cloud.posts.length === 0, `对话 ${asked.length - before} 次`)
    check('建成后输入框清空', await ta().inputValue() === '' && !(await tiles().count()))
    await sleep(500); await shot('6-card')
    await verbatim.click()

    // ⑦ 下一条对话接着用;一句视频
    await win.getByText('新会话', { exact: true }).first().click(); await sleep(600)
    await enter('创作台架')
    check('下一条对话:从第一类开始,选择还在', !!await until(async () => await kind() === 'picture', 10_000) && (await chips()).slice(1).join('|') === '9:16|精细|2 张', (await chips()).join('|'))
    await to('video')
    check('视频那份也还在', (await chips()).slice(1).join('|') === '5 秒|9:16|720p|2 条', (await chips()).join('|'))
    await say('拍一段海')
    const made = win.locator('[data-video-card]').last()
    check('说一句视频 → 单子上是这几项', !!await until(() => made.isVisible(), 30_000) && /5 秒[\s\S]*9:16[\s\S]*2 条/.test(await made.innerText()), await made.innerText().catch(() => ''))
    await idle(); await sleep(400)

    // ⑧ 窄了折行,不裁字;暗色
    await addFiles(files(1, 'a')); await addFiles(files(1, 'b')); await ta().fill('有人从窗前慢慢走过，镜头不动。')
    await win.evaluate(() => { document.documentElement.dataset.mode = 'dark'; document.documentElement.classList.add('dark') }); await sleep(900)
    const ink = await row().locator('[data-make-kind]').evaluateAll((all) => all.map((b) => getComputedStyle(b).color))
    check('暗色里看得出选了哪个', ink[0] !== ink[1], ink.join(' / '))
    await shot('7-dark')
    await win.evaluate(() => { document.documentElement.dataset.mode = 'light'; document.documentElement.classList.remove('dark') })
    await win.click('.dv-edge-toggle:not(.dv-edge-right)').catch(() => {})
    await size(390, 780); await sleep(1000)
    const fit = await row().evaluate((el) => {
      const box = document.querySelector('.t2c-inner:has([data-composer-make]) .t2c-card').getBoundingClientRect()
      const parts = [...el.querySelectorAll('button, .mk-verbatim')].map((b) => { const r = b.getBoundingClientRect(), s = b.querySelector('span'); return { t: b.innerText, out: r.left < box.left || r.right > box.right + 0.5, cut: !!b.dataset.videoParam && !!s && s.scrollWidth > s.clientWidth + 1 } })
      return { height: el.getBoundingClientRect().height, bad: parts.filter((p) => p.out || p.cut), over: el.scrollWidth - el.clientWidth }
    })
    check('390 宽:折行,没有东西出框或被裁', fit.height > 50 && !fit.bad.length && fit.over <= 0, JSON.stringify(fit))
    await shot('8-narrow')
    check('全程没有开拍', cloud.posts.length === 0)
  } catch (e) {
    check('台架走完', false, e?.stack || e)
    if (win) await shot('failure').catch(() => {})
    console.log('  说过的话:', JSON.stringify(asked.slice(-6)).slice(0, 900))
    console.log((await win?.evaluate(() => window.tangu.backendLogs()).catch(() => []))?.slice(-12).join('\n'))
  } finally {
    release?.()
    await Promise.race([app.close().catch(() => {}), sleep(8_000)])
    try { app.process()?.kill('SIGKILL') } catch { /* 已退 */ }
    await cloud.close().catch(() => {})
    model.closeAllConnections(); model.close()
  }
  check('渲染层没有抛错', !pageErrors.length, pageErrors.join(' / '))
  console.log(`截图:${SHOT_DIR}(${shots.length} 张)`)
  if (!failed) fs.rmSync(home, { recursive: true, force: true }); else console.log(`home 留着查:${home}`)
  console.log(failed ? `FAILED ${failed}` : 'ALL PASS')
  process.exit(failed ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
