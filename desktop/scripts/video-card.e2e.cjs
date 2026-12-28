#!/usr/bin/env node
/**
 * 「任务模式里拍一段」整条链:真 Electron × 真托管引擎(本检出 tangu-agent/dist)× 假对话模型 × 假视频云端 × 隔离 home。
 *
 * 假对话模型按用户这句话走固定的几步工具(画首帧 → generate_video → 收尾),每一步取上一步的真返回(图片文件名、vt_ 编号);
 * 假视频云端 = tangu-agent 的 testing/videoBench(报价一次性、按 request_id 去重),成片换成 fixtures/video-card/clip.mp4(能放)。
 * 量的是:出卡时没拍;回车不拍;菜单每一档带预计;Agent 改的是同一张;点一次只交一次;在拍时输入框上方有提醒;
 * 成片落在工作区 generated/ 且播放器真的走;「再来一条 / 接着拍」只出卡;部分没拍成、额度不够;默认模型页那一格。
 *
 * 用法(cd desktop;先 npx electron-vite build + tangu-agent 里 npm run build,本脚本不替你 build;过设备锁):
 *   node <仓根>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="video card e2e" --eta=3 -- node scripts/video-card.e2e.cjs
 *   SHOT_DIR=<目录> 截图目录,缺省系统临时目录 forsion-video-card。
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

const ROOT = path.join(__dirname, '..')
const FIX = path.join(__dirname, 'fixtures', 'video-card')
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), 'forsion-video-card')
const PROVIDER = 'stubvideo', MODEL = 'chat-model', IMAGE_MODEL = 'stub-image'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms, every = 150) { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() > end) return null; await sleep(every) } }

let failed = 0
function check(name, ok, detail = '') {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  | ${String(detail).replace(/\s+/g, ' ').slice(0, 260)}` : ''}`)
}

// ── 假对话模型 ──
const PROMPT = '夜里的城市天际线，高处的窗户一扇扇亮起来，镜头缓慢向右平移，远处有薄雾。'
const ASK = { film: '帮我拍一段夜里城市天际线的视频，5 秒就够', change: '改成 8 秒吧', two: '再拍两条清晨版本的，不用先画图' }
const clipFrame = fs.readFileSync(path.join(FIX, 'frame.jpg'))
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p?.text || '').join('\n') : '')
const call = (name, args) => ({ call: name, args })
const seen = { ticket: '', image: '', results: [] }
/** 这一轮已经拿到的工具返回 → 下一步。要改的卡从 `earlier`(同一段对话里更早的内容)里认:Muse 的后台一轮也用这个模型、也会带着用户那句话出一张自己的卡。 */
function nextStep(ask, results, earlier) {
  const all = results.join('\n')
  const load = call('load_tools', { names: ['generate_image', 'generate_video'] })
  if (ask === ASK.film) {
    if (results.length === 0) return load
    if (results.length === 1) return call('generate_image', { prompt: 'City skyline at night, windows lighting up, thin mist', size: '16:9' })
    if (results.length === 2) {
      seen.image = (all.match(/[\w.-]+\.(?:jpg|jpeg|png|webp)/g) || []).pop() || ''
      return call('generate_video', { prompt: PROMPT, first_frame: path.basename(seen.image), duration: 5 })
    }
    seen.ticket = (all.match(/vt_[\w-]+/) || [])[0] || ''
    return { text: '首帧画好了，视频卡也放在下面了。看一眼参数，点「开拍」就会开始。' }
  }
  if (ask === ASK.change) {
    if (results.length === 0) return load
    if (results.length === 1) return call('generate_video', { ticket_id: (earlier.match(/vt_[0-9a-f]+/g) || []).pop() || '', duration: 8 })
    return { text: '改成 8 秒了，还是那张卡。' }
  }
  if (ask === ASK.two) {
    if (results.length === 0) return load
    if (results.length === 1) return call('generate_video', { prompt: '清晨的城市天际线，薄雾慢慢散开，镜头缓慢向右平移。', first_frame: 'none', aspect_ratio: '16:9', count: 2 })
    return { text: '两条清晨版本的卡放好了。' }
  }
  return { text: 'OK' }
}
const model = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => { raw += d })
  req.on('end', () => {
    const json = (o, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
    let body = {}
    try { body = JSON.parse(raw || '{}') } catch { /* 图片编辑是 multipart */ }
    if (/\/models$/.test(req.url)) return json({ object: 'list', data: [{ id: MODEL, object: 'model' }] })
    if (/\/images\/generations$/.test(req.url)) return json({ created: 1, data: [{ b64_json: clipFrame.toString('base64') }] })
    if (!/\/chat\/completions$/.test(req.url)) return json({ error: { message: 'no route' } }, 404)
    const messages = body.messages || []
    let at = -1
    messages.forEach((m, i) => { if (m.role === 'user' && Object.values(ASK).some((a) => textOf(m.content).includes(a))) at = i })
    const ask = at >= 0 && Object.values(ASK).find((a) => textOf(messages[at].content).includes(a))
    const results = messages.slice(at + 1).filter((m) => m.role === 'tool').map((m) => textOf(m.content))
    const step = body.tools?.length && ask ? nextStep(ask, results, JSON.stringify(messages.slice(0, at))) : { text: 'OK' }
    if (body.tools?.length && results.length) seen.results = results
    const base = { id: 'chatcmpl_stub', created: 1, model: MODEL }
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    const tool_calls = step.call && [{ index: 0, id: `call_${results.length}_${Math.random().toString(36).slice(2, 8)}`, type: 'function', function: { name: step.call, arguments: JSON.stringify(step.args) } }]
    const finish_reason = step.call ? 'tool_calls' : 'stop'
    if (!body.stream) return json({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: step.text || null, ...(tool_calls ? { tool_calls } : {}) }, finish_reason }], usage })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const chunk = (delta, finish = null, extra = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`)
    chunk({ role: 'assistant', content: step.text || '', ...(tool_calls ? { tool_calls } : {}) })
    chunk({}, finish_reason, { usage })
    res.end('data: [DONE]\n\n')
  })
})

// ── 应用 ──
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-video-card-'))
const userData = path.join(home, 'userdata')
const ws = path.join(home, 'workspace')
function prepareHome() {
  const vault = path.join(home, 'vault')
  for (const d of [`${userData}-dev`, ws, vault]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(vault, 'welcome.md'), '# video card\n')
  fs.writeFileSync(path.join(`${userData}-dev`, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
  fs.writeFileSync(path.join(`${userData}-dev`, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', sandbox: 'none', browserEnabled: false, unitHostEnabled: false, defaultWorkspaceDir: ws, modelId: `${PROVIDER}/${MODEL}` }))
}
const pageErrors = []
const shots = []
async function look(win, mode, skin) {
  await win.evaluate(([m, s]) => { const el = document.documentElement; el.dataset.mode = m; el.classList.toggle('dark', m === 'dark'); if (s) el.dataset.skin = s }, [mode, skin])
  await sleep(250)
}

async function main() {
  const bench = await import(pathToFileURL(path.join(ROOT, '..', 'tangu-agent', 'dist', 'testing', 'videoBench.js')).href)
  const cloud = await bench.startFakeVideoServer()
  cloud.video = fs.readFileSync(path.join(FIX, 'clip.mp4'))
  // 5 秒 720p 一条 = 本周的 15%,别的档按秒和清晰度算
  const RATE = { '480p': 1.5, '720p': 3, '1080p': 6, '4k': 14 }
  const priced = (p) => ({ source: 'quota', period: 'weekly', percent: Math.min(100, Math.ceil(p.duration * p.count * (RATE[p.resolution] || 3))), underOne: false })
  cloud.behave.estimate = priced
  let roll = 'running'
  cloud.behave.clip = (i) => (typeof roll === 'function' ? roll(i) : { state: roll })
  await new Promise((r) => model.listen(0, '127.0.0.1', r))
  prepareHome()
  fs.mkdirSync(SHOT_DIR, { recursive: true })

  const env = {
    ...process.env, TANGU_HOME: home, TANGU_CLOUD_URL: cloud.url, TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1',
    TANGU_PROVIDER_ID: PROVIDER, TANGU_PROVIDER_BASE_URL: `http://127.0.0.1:${model.address().port}/v1`, TANGU_PROVIDER_API_KEY: 'stub-not-a-real-key',
    TANGU_PROVIDER_MODELS: MODEL, TANGU_PROVIDER_IMAGE_MODELS: IMAGE_MODEL,
  }
  delete env.TANGU_BACKEND_URL
  const app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--use-mock-keychain', '--lang=zh-CN', ROOT], cwd: ROOT, env, timeout: 60_000 })
  let win
  const shot = async (name, locator) => { const file = path.join(SHOT_DIR, `${name}.png`); await (locator || win).screenshot({ path: file }); shots.push(file) }
  try {
    win = await app.firstWindow({ timeout: 60_000 })
    win.on('pageerror', (e) => pageErrors.push(String(e?.message || e).slice(0, 200)))
    win.setDefaultTimeout(12_000)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860)).catch(() => {})
    await win.waitForSelector('#root', { timeout: 40_000 })
    await skipOnboarding(win, 15_000)
    await win.waitForSelector('.rb', { timeout: 45_000 })
    await win.locator('#tangu-splash').waitFor({ state: 'detached', timeout: 30_000 }).catch(() => {})
    if (!await until(async () => (await win.evaluate(() => window.tangu.backendStatus())).state === 'ready', 90_000, 200)) throw new Error('托管引擎没有就绪')
    check('进 Tangu', await enterSpace(win, 'tangu'))
    await sleep(800)
    await win.getByText('新会话', { exact: true }).first().click()
    const ta = win.locator('.t2c-ta').last()
    const say = async (text) => { await until(() => ta.isEnabled(), 20_000, 200); await ta.click(); await ta.fill(text); await ta.press('Enter') }
    const card = win.locator('[data-video-card]')
    const shoot = card.locator('[data-video-shoot]')
    const estimate = () => card.locator('[data-video-estimate]').innerText()
    const chip = (id) => card.locator(`[data-video-param="${id}"]`)
    const idle = () => until(async () => !(await win.locator('.t2c-stop').count()), 20_000)

    // ① 出卡,没拍
    await ta.waitFor({ timeout: 15_000 })
    await say(ASK.film)
    await card.waitFor({ timeout: 60_000 })
    check('出了一张卡,云端没收到开拍', cloud.posts.length === 0 && await card.count() === 1, `ticket=${seen.ticket} image=${seen.image}`)
    check('左下写预计', !!await until(async () => (await estimate()).includes('15%'), 10_000), await estimate())
    check('卡上有首帧', !!await until(() => card.locator('.t2v-thumb img').evaluate((e) => e.naturalWidth > 0), 8_000))
    check('按钮只写「开拍」', (await shoot.innerText()).trim() === '开拍', await shoot.innerText())
    check('冷却过后开拍能点', !!await until(() => shoot.isEnabled(), 5_000))
    await idle(); await sleep(400)
    await shot('1-card')
    await look(win, 'dark'); await shot('1-card-dark'); await look(win, 'light', 'zhi'); await shot('1-card-zhi'); await look(win, 'light', 'cream')

    // ② 回车不拍;菜单每一档带预计
    await shoot.focus(); await win.keyboard.press('Enter'); await sleep(500)
    check('焦点在「开拍」上按回车不开拍', cloud.posts.length === 0)
    // 插件和界面同页:脚本点的、伪造的都不算
    await shoot.evaluate((b) => { b.click(); b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })) })
    await sleep(700)
    check('脚本点「开拍」不开拍', cloud.posts.length === 0 && await card.count() === 1 && await shoot.isEnabled())
    await chip('duration').click()
    const menu = win.locator('.ctx-video-param')
    await menu.waitFor()
    const rows = await menu.locator('[role^="menuitem"]').allInnerTexts()
    check('时长每一档后面写着预计', rows.length === 4 && rows.every((r) => /\d+%/.test(r)), rows.join(' / '))
    await sleep(250); await shot('2-menu')
    await win.keyboard.press('Escape')
    await chip('resolution').click()
    await menu.locator('[role^="menuitem"]', { hasText: '1080p' }).click()
    check('改清晰度,预计跟着变', !!await until(async () => (await estimate()).includes('30%'), 8_000), await estimate())
    await chip('resolution').click(); await menu.locator('[role^="menuitem"]', { hasText: '720p' }).click()
    await until(async () => (await estimate()).includes('15%'), 8_000)

    // ③ 跟 Agent 说:改同一张
    const before = await card.getAttribute('data-video-card')
    await say(ASK.change)
    check('Agent 改的是同一张卡', !!await until(async () => /8/.test(await chip('duration').innerText()) && (await estimate()).includes('24%'), 40_000) && await card.count() === 1 && await card.getAttribute('data-video-card') === before, seen.results.slice(-1)[0])
    check('卡头写着刚改了什么', (await win.locator('.t2c-apv-top').innerText()).includes('按你说的改了时长'), await win.locator('.t2c-apv-top').innerText())
    await idle(); await sleep(400); await shot('3-said')

    // ④ 开拍:只交一次;卡收走、原处在拍、输入框上方提醒
    await until(() => shoot.isEnabled(), 5_000)
    await shoot.dblclick()
    const taken = win.locator(`[data-video-ticket="${before}"][data-video-state="shooting"]`)
    check('卡收走,原处变成在拍', !!await until(() => taken.isVisible(), 12_000) && !!await until(async () => !(await card.count()), 3_000))
    check('双击也只交一次', cloud.posts.length === 1 && cloud.jobs.size === 1, `posts=${cloud.posts.length}`)
    check('交上去的就是卡上那组参数', cloud.posts[0]?.params?.duration === 8 && cloud.posts[0]?.prompt === PROMPT && !!cloud.posts[0]?.first_frame)
    check('输入框上方提醒 1 段在拍', !!await until(async () => (await win.locator('[data-video-strip]').getAttribute('data-video-strip')) === '1', 8_000))
    await until(async () => (await taken.innerText()).includes('正在拍'), 12_000)
    await sleep(1200); await shot('4-filming')
    const ring = () => taken.evaluate((el) => {
      const arc = el.querySelector('.t2v-arc'), box = el.querySelector('.t2v-screen').getBoundingClientRect(), r = el.querySelector('.t2v-ring').getBoundingClientRect()
      return { time: el.querySelector('.t2v-ring time')?.textContent, turn: getComputedStyle(arc).transform, off: Math.round(Math.abs(r.x + r.width / 2 - box.x - box.width / 2)), stage: el.querySelector('.t2v-filming').dataset.stage, frame: el.querySelector('.t2v-filming').hasAttribute('data-frame') }
    })
    const r1 = await ring(); await sleep(1300); const r2 = await ring()
    check('首帧上一个圈:弧线在转,时间在走,不写百分比', r1.frame && r1.off <= 1 && r1.stage === 'running' && r1.turn !== r2.turn && /^\d+:\d\d$/.test(r1.time) && r1.time !== r2.time && !/%/.test(await taken.innerText()), JSON.stringify([r1, r2]))
    await look(win, 'dark'); await shot('4-filming-dark'); await look(win, 'light')
    await win.evaluate(() => { window.__reveal = []; new MutationObserver(() => { const v = document.querySelector('[data-video-player]'), s = v && (v.dataset.reveal ?? 'off'); if (s && window.__reveal.at(-1) !== s) window.__reveal.push(s) }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-reveal'] }) })
    // 逐帧看等待换成成片的那一刻:首帧没断过(没露出底下的淡光、没有空图),慢慢推近的位置也没跳
    await win.evaluate((id) => {
      const seen = window.__hand = { frames: 0, bare: 0, jump: 0 }
      let last = null
      const look = () => {
        const wait = document.querySelector(`[data-video-ticket="${id}"] .t2v-wait`)
        if (wait) {
          const img = wait.querySelector('.t2v-frame > img')
          seen.frames++
          if (!img?.naturalWidth) seen.bare++
          else { const at = new DOMMatrix(getComputedStyle(img).transform).a; if (last !== null) seen.jump = Math.max(seen.jump, Math.abs(at - last)); last = at }
        }
        if (window.__reveal.at(-1) !== 'off') requestAnimationFrame(look)
      }
      look()
    }, before)

    // ⑤ 拍好:落盘、能放
    roll = 'ready'
    const done = win.locator(`[data-video-ticket="${before}"][data-video-state="done"]`)
    check('拍好了,提醒收走', !!await until(() => done.isVisible(), 25_000) && !!await until(async () => !(await win.locator('[data-video-strip]').count()), 5_000))
    const player = done.locator('[data-video-player]')
    check('播放器读到了成片', !!await until(() => player.evaluate((v) => v.videoWidth === 640 && v.readyState >= 1), 12_000))
    await until(async () => (await win.evaluate(() => window.__reveal)).at(-1) === 'off', 5_000)
    const reveal = await win.evaluate(() => window.__reveal)
    check('拍好那一下:等第一帧,再由虚变清,然后收掉等待的画面', reveal.join() === 'wait,play,off' && !(await done.locator('.t2v-filming').count()), reveal.join())
    const hand = await win.evaluate(() => window.__hand)
    check('等待换成成片时,后面那张首帧没有断、没有跳', hand.frames > 30 && !hand.bare && hand.jump < 0.01, JSON.stringify(hand))
    await sleep(500); await shot('5-done')
    await look(win, 'dark'); await shot('5-done-dark'); await look(win, 'light')
    await done.locator('[data-video-play]').click()
    check('点播放,画面真的在走', !!await until(() => player.evaluate((v) => v.currentTime > 0.3), 8_000))
    await player.evaluate((v) => v.pause())
    const found = []
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.mp4')) found.push(p) } }
    walk(home)
    check('成片存进 generated/,字节和云端给的一样', found.length === 1 && path.basename(path.dirname(found[0])) === 'generated' && fs.readFileSync(found[0]).equals(cloud.video), found.map((f) => path.relative(home, f)).join(', '))

    // ⑥ 接着拍 / 再来一条:只出卡
    await done.locator('[data-video-derive="next"]').click()
    await card.waitFor()
    check('「接着拍」出新卡,首帧是上一段的末尾', await card.getAttribute('data-video-card') !== before && !!await until(() => card.locator('.t2v-thumb img').evaluate((e) => e.naturalWidth === 640), 8_000) && cloud.posts.length === 1)
    await sleep(500); await shot('6-next')
    await card.locator('[data-video-dismiss]').click()
    await until(async () => !(await card.count()), 8_000)
    await done.locator('[data-video-derive="again"]').click()
    await card.waitFor()
    check('「再来一条」只出卡', cloud.posts.length === 1 && (await card.locator('[data-video-prompt]').innerText()).includes('天际线'))

    // ⑦ 额度不够
    cloud.behave.estimate = () => ({ source: 'insufficient', canEnablePoints: false })
    await chip('count').click(); await menu.locator('[role^="menuitem"]', { hasText: '2 条' }).click()
    check('额度不够:写明,开拍按不动', !!await until(async () => await card.locator('[data-video-estimate="insufficient"]').count() && await shoot.isDisabled(), 8_000), await estimate())
    await sleep(500); await shot('7-short')
    cloud.behave.estimate = priced
    await card.locator('[data-video-dismiss]').click()
    await until(async () => !(await card.count()), 8_000)

    // ⑧ 两条里有一条没拍成
    roll = () => ({ state: 'running' })
    await say(ASK.two)
    await card.waitFor({ timeout: 40_000 })
    await until(() => shoot.isEnabled(), 10_000)
    const second = await card.getAttribute('data-video-card')
    await shoot.click()
    const bare = win.locator(`[data-video-ticket="${second}"][data-video-state="shooting"]`)
    check('没给首帧的两条:共用一个圈,写着 2 条,后面是淡淡的光', !!await until(async () => await bare.locator('.t2v-filming[data-stage="running"]').count() === 1 && /2 条/.test(await bare.locator('.t2v-filming').innerText()) && await bare.locator('.t2v-mist').count() === 1, 20_000))
    await sleep(600); await shot('8-filming-bare'); await look(win, 'dark'); await shot('8-filming-bare-dark'); await look(win, 'light')
    roll = (i) => (i === 0 ? { state: 'ready' } : { state: 'failed', error: { code: 'content_rejected', message: '' } })
    const mixed = win.locator(`[data-video-ticket="${second}"][data-video-state="done"]`)
    check('一条拍好、一条没过审:都写出来', !!await until(async () => await mixed.locator('[data-video-player]').count() === 1 && await mixed.locator('.t2v-fail').count() === 1, 25_000), await mixed.locator('.t2v-fail').innerText().catch(() => ''))
    await idle(); await sleep(600); await shot('8-partial')
    check('全程只交了两次', cloud.posts.length === 2, `posts=${cloud.posts.length}`)

    // ⑨ 窄列:收起左侧列表,只剩对话
    await win.click('.dv-edge-toggle:not(.dv-edge-right)')
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setMinimumSize(300, 400); w.setContentSize(390, 780) }).catch(() => {})
    await sleep(900)
    await mixed.locator('[data-video-derive="edit"]').click().catch(() => {})
    await card.waitFor().catch(() => {})
    await sleep(900); await shot('9-narrow')
    const box = await card.boundingBox().catch(() => null)
    check('390 宽:卡不出界', !!box && box.x >= 0 && box.x + box.width <= 390.5, JSON.stringify(box))
    const column = await win.locator('[data-approval-tray]').boundingBox().catch(() => null)
    const screen = await mixed.locator('.t2v-screen').boundingBox().catch(() => null)
    check('390 宽:成片画面不出对话列', !!column && !!screen && screen.width > 100 && screen.x + screen.width <= column.x + column.width + 0.5, JSON.stringify([screen, column]))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860)).catch(() => {})
    await win.click('.dv-edge-toggle:not(.dv-edge-right)').catch(() => {})
    await sleep(600)

    // ⑩ 默认模型页
    await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'model/m-models', n: Date.now() } }))
    const settings = await until(async () => { const w = app.windows().find((x) => !x.isClosed() && x.url().includes('window=floating')); return w && await w.locator('.settings-sub[data-settings-sub="m-models"]').count() ? w : null }, 30_000)
    const row = settings.getByText('视频生成', { exact: true }).first()
    check('默认模型页有「视频生成」一格', !!await until(() => row.isVisible(), 10_000))
    await row.scrollIntoViewIfNeeded(); await sleep(500)
    const file = path.join(SHOT_DIR, '10-settings.png'); await settings.screenshot({ path: file }); shots.push(file)
  } catch (e) {
    check('台架走完', false, e?.stack || e)
    if (win) await shot('failure').catch(() => {})
    console.log('  工具返回:', JSON.stringify(seen.results).slice(0, 900))
    console.log((await win?.evaluate(() => window.tangu.backendLogs()).catch(() => []))?.slice(-12).join('\n'))
  } finally {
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
