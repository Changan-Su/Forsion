#!/usr/bin/env node
/**
 * 插件在自己的模式里拍视频,整条链:真 Electron × 真托管引擎 × 签过名的测试插件(fixtures/plugin-media)× 假对话模型 × 假视频云端 × 隔离 home。
 *
 * 走一遍:进模式 → 右侧视图自己打开 → 插件建单(ctx.media)→ 卡放在输入区上方、同一张也在插件视图里 → 插件自己点「开拍」不算 →
 * 真点开拍 → 拍好 → 插件升到新版本(多了画图、审批上限变高)→ 旧对话「用新版本继续」先列多了什么 → 历史和片子都在 → 关掉插件,卡和视图收走。
 * 「官方」靠 lib/official-test-app.cjs 现场签名,检出里的引擎不改。
 *
 * 用法(cd desktop;先 npx electron-vite build + tangu-agent 里 npm run build,本脚本不替你 build;过设备锁):
 *   node <仓根>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="plugin media e2e" --eta=3 -- node scripts/plugin-media.e2e.cjs
 *   --unsigned = 负对照:同一个包不签名,模式不该登记上(只跑这一条)。
 *   SHOT_DIR=<目录> 截图目录,缺省系统临时目录 forsion-plugin-media。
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
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), 'forsion-plugin-media')
const UNSIGNED = process.argv.includes('--unsigned')
const PROVIDER = 'stubvideo', MODEL = 'chat-model', IMAGE_MODEL = 'stub-image', ID = 'forsion-mediatest'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms, every = 150) { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() > end) return null; await sleep(every) } }

let failed = 0
function check(name, ok, detail = '') {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  | ${String(detail).replace(/\s+/g, ' ').slice(0, 260)}` : ''}`)
}

const SAID = '好的，先看看这段短片想要什么。'
/** 假对话模型:只回一句话,记下每次给了它哪些工具。 */
const offered = []
const model = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => { raw += d })
  req.on('end', () => {
    if (/\/models$/.test(req.url)) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL, object: 'model' }] })) }
    let body = {}
    try { body = JSON.parse(raw || '{}') } catch { /* 不是对话请求 */ }
    if (body.tools?.length) offered.push({ said: JSON.stringify(body.messages), tools: body.tools.map((t) => t.function?.name) })
    const base = { id: 'chatcmpl_stub', created: 1, model: MODEL }, usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    const text = SAID
    if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage })) }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const chunk = (delta, finish = null, extra = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`)
    chunk({ role: 'assistant', content: text }); chunk({}, 'stop', { usage })
    res.end('data: [DONE]\n\n')
  })
})

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-plugin-media-'))
const userData = path.join(home, 'userdata')
const key = testKey()
function installPlugin(edit) {
  const dir = path.join(home, 'plugins', ID)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.cpSync(path.join(FIX, 'plugin-media'), dir, { recursive: true })
  edit?.(dir)
  if (!UNSIGNED) signBundle(dir, key.privateKey)
}
/** 新版本:多一件画图、审批上限变高、契约换一句。 */
function upgrade(dir) {
  const json = (file, change) => { const v = JSON.parse(fs.readFileSync(file, 'utf8')); change(v); fs.writeFileSync(file, JSON.stringify(v, null, 2)) }
  json(path.join(dir, 'manifest.json'), (m) => { m.version = '0.2.0' })
  json(path.join(dir, 'tangu-plugins', 'mediatest', 'tangu-plugin.json'), (m) => { m.version = '0.2.0'; m.modes[0].run.tools.host.push('generate_image'); m.modes[0].run.approvalCeiling = 'auto-edit' })
  fs.appendFileSync(path.join(dir, 'tangu-plugins', 'mediatest', 'modes', 'film.md'), '- Draw the first frame before writing a card.\n')
}
function prepareHome() {
  const vault = path.join(home, 'vault'), ws = path.join(home, 'workspace')
  for (const d of [`${userData}-dev`, ws, vault]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(vault, 'welcome.md'), '# plugin media\n')
  fs.writeFileSync(path.join(`${userData}-dev`, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
  fs.writeFileSync(path.join(`${userData}-dev`, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', sandbox: 'none', browserEnabled: false, unitHostEnabled: false, defaultWorkspaceDir: ws, modelId: `${PROVIDER}/${MODEL}` }))
  installPlugin()
}

const pageErrors = [], shots = []
async function main() {
  const bench = await import(pathToFileURL(path.join(ROOT, '..', 'tangu-agent', 'dist', 'testing', 'videoBench.js')).href)
  const cloud = await bench.startFakeVideoServer()
  cloud.video = fs.readFileSync(path.join(FIX, 'video-card', 'clip.mp4'))
  cloud.behave.estimate = (p) => ({ source: 'quota', period: 'weekly', percent: Math.min(100, Math.ceil(p.duration * p.count * 3)), underOne: false })
  let roll = 'running'
  cloud.behave.clip = () => ({ state: roll })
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
  let app, win
  async function start() {
    app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--use-mock-keychain', '--lang=zh-CN', appDir], cwd: ROOT, env, timeout: 60_000 })
    win = await app.firstWindow({ timeout: 60_000 })
    win.on('pageerror', (e) => pageErrors.push(String(e?.message || e).slice(0, 200)))
    win.setDefaultTimeout(12_000)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900)).catch(() => {})
    await win.waitForSelector('#root', { timeout: 40_000 })
    await skipOnboarding(win, 15_000)
    await win.waitForSelector('.rb', { timeout: 45_000 })
    await win.locator('#tangu-splash').waitFor({ state: 'detached', timeout: 30_000 }).catch(() => {})
    if (!await until(async () => (await win.evaluate(() => window.tangu.backendStatus())).state === 'ready', 90_000, 200)) throw new Error('托管引擎没有就绪')
    if (!await enterSpace(win, 'tangu')) throw new Error('没进 Tangu')
    await until(async () => await win.evaluate(() => !!window.__mediaTest?.media), 20_000)
    await sleep(600)
  }
  const shot = async (name) => { const file = path.join(SHOT_DIR, `${name}.png`); await win.screenshot({ path: file }); shots.push(file) }
  const t = (fn, arg) => win.evaluate(fn, arg)
  const pill = () => win.locator('.mode-pill-btn').last()
  /** 左侧列表里那条旧对话:标题先是用户那句话,之后可能换成假模型起的(就是它那句话)。 */
  const oldChat = () => win.getByText(/雨夜街角的短片|先看看这段短片/).first()
  /** 别的 Agent 主动发来的提醒会盖住右侧视图的按钮:先收掉。 */
  const clearNotices = () => t(() => { for (const el of document.querySelectorAll('button')) { const around = el.parentElement?.textContent ?? ''; if (!el.textContent.trim() && around.length < 80 && around.includes('主动发来了一条新消息')) el.click() } }) // 长度限住:窗口自己的关闭钮,父元素包着整页的字
  try {
    await start()
    await win.getByText('新会话', { exact: true }).first().click()
    await win.locator('.t2c-ta').last().waitFor({ timeout: 15_000 })
    await pill().click()
    const entry = win.getByText('短片', { exact: true })
    if (UNSIGNED) {
      await sleep(1500)
      check('没签名的包点名了拍视频,模式不登记', !(await entry.count()))
      return
    }
    // ① 进模式,右侧视图自己打开
    check('模式在菜单里', !!await until(() => entry.first().isVisible(), 8_000))
    await entry.first().click()
    // 升级时应用会重开一次,窗口换了:定位器都现取,别绑在第一个窗口上
    const create = () => win.locator('[data-media-create]')
    check('右侧视图自己打开,拿到这条会话', !!await until(() => create().isVisible(), 15_000) && !!await t(() => window.__mediaTest.sessionId))
    const sid = await t(() => window.__mediaTest.sessionId)
    check('别的会话插件碰不到', await t(() => window.__mediaTest.probe('some-other-chat')) !== 'got 0', await t(() => window.__mediaTest.probe('some-other-chat')))
    const ta = win.locator('.t2c-ta').last()
    await ta.fill('想拍一段雨夜街角的短片'); await ta.press('Enter')
    check('对话在模式里跑起来', !!await until(() => win.getByText('先看看这段短片想要什么').first().isVisible(), 40_000))
    const asked = await until(async () => offered.filter((x) => x.said.includes('雨夜街角')).at(-1), 15_000)
    check('契约和点名的工具给到了模型,没点名的不给', !!asked && asked.said.includes('plan and film short clips') && asked.tools.includes('generate_video') && !asked.tools.includes('generate_image') && !asked.tools.includes('run_bash'), JSON.stringify(asked?.tools))

    // 再开一条:右侧还是那个视图,会话号跟着换;回来再换回去
    await pill().click(); await sleep(400); await entry.last().click()
    check('换到另一条会话,右侧视图拿到新的会话号', !!await until(async () => { const now = await t(() => window.__mediaTest.sessionId); return now && now !== sid }, 10_000) && await create().count() === 1)
    await oldChat().click()
    check('回到原来那条,会话号跟着回来', !!await until(async () => await t(() => window.__mediaTest.sessionId) === sid, 10_000))
    await until(() => win.getByText('先看看这段短片想要什么').first().isVisible(), 10_000)

    // ② 插件建单:没拍;卡在输入区上方,插件视图里也是同一张
    await clearNotices(); await create().click()
    const card = () => win.locator('[data-video-card]')
    const placed = () => win.locator('[data-video-placed]')
    check('插件建了一张单', !!await until(() => t(() => window.__mediaTest.created?.id), 12_000), await t(() => window.__mediaTest.error || ''))
    const id = await t(() => window.__mediaTest.created?.id)
    check('建单没有开拍', cloud.posts.length === 0)
    check('插件拿到的单子不带价格和来源', !/estimate|quota|points|percent|source|price/i.test(JSON.stringify(await t(() => window.__mediaTest.created))), JSON.stringify(await t(() => window.__mediaTest.created)))
    const above = win.locator(`.t2c-apv-top, [data-video-card="${id}"]`)
    check('卡放在输入区上方,插件视图里也有同一张', !!await until(async () => await above.count() > 0 && await placed().count() === 1 && await win.locator(`[data-video-card="${id}"]`).count() === 2, 12_000), `card=${await card().count()} placed=${await placed().count()}`)
    const shoot = win.locator(`[data-video-card="${id}"] [data-video-shoot]`)
    check('预计由宿主画在卡上', !!await until(async () => (await win.locator('[data-video-estimate]').allInnerTexts()).every((s) => s.includes('24%')), 10_000), (await win.locator('[data-video-estimate]').allInnerTexts()).join(' / '))
    check('冷却过后开拍能点', !!await until(() => shoot.first().isEnabled(), 6_000))
    await sleep(400); await shot('1-made')

    // ③ 插件自己点「开拍」不算;人点一下才拍
    const hit = await t(() => window.__mediaTest.forge()); await sleep(900)
    check('插件自己点「开拍」不开拍', hit >= 2 && cloud.posts.length === 0, `点了 ${hit} 颗`)
    await clearNotices(); await placed().locator('[data-video-shoot]').click()
    check('用户在插件视图里的卡上真点开拍 → 只交一次', !!await until(async () => cloud.posts.length === 1, 10_000) && cloud.posts[0].params.duration === 8, `posts=${cloud.posts.length}`)
    check('输入区上方那张收走', !!await until(async () => !(await win.locator('[data-video-card]').count()), 8_000))
    await sleep(900); await shot('2-filming')
    roll = 'ready'
    check('拍好了,插件收到变化', !!await until(() => t(() => window.__mediaTest.videos?.some((v) => v.state === 'done')), 25_000))
    check('插件视图里的卡变成片子', !!await until(() => placed().locator('[data-video-player]').isVisible(), 12_000))
    check('对话里也留着这段片子', !!await until(() => win.locator(`[data-video-ticket="${id}"] [data-video-player]`).nth(1).isVisible(), 8_000))
    await sleep(600); await shot('3-done')

    // ④ 升级插件 → 用新版本继续
    await app.close()
    installPlugin(upgrade)
    await start()
    await until(() => oldChat().isVisible(), 15_000)
    await oldChat().click()
    check('旧对话的药丸写「用新版本继续」', !!await until(async () => (await pill().innerText()).includes('用新版本继续'), 20_000), await pill().innerText().catch(() => ''))
    await shot('4-updated')
    // 脚本点药丸不算
    await pill().evaluate((b) => b.click()); await sleep(500)
    const dialog = win.locator('[data-mode-continue]')
    check('脚本点药丸不弹框也不换', !(await dialog.count()) && (await pill().innerText()).includes('用新版本继续'))
    await pill().click()
    const words = await dialog.locator('ul').innerText().catch(() => '')
    check('先列出多了什么:画图和审批上限,只列多的', words.includes('画图') && words.includes('不逐个问你') && !words.includes('读'), words)
    await sleep(300); await shot('5-continue')
    await win.getByRole('button', { name: '用新版本继续', exact: true }).last().click()
    check('换好了,药丸回到模式名', !!await until(async () => !(await dialog.count()) && (await pill().innerText()).includes('短片') && !(await pill().innerText()).includes('继续'), 10_000), await pill().innerText())
    offered.length = 0
    await until(() => win.locator('.t2c-ta').last().isEnabled(), 10_000)
    const again = win.locator('.t2c-ta').last()
    await again.fill('接着刚才那段'); await again.press('Enter')
    check('同一条对话接着跑:历史在、契约和工具是新版本的', !!await until(async () => offered.some((x) => ['接着刚才那段', '想拍一段雨夜街角的短片', 'Draw the first frame'].every((w) => x.said.includes(w)) && x.tools.includes('generate_image')), 40_000), `请求 ${offered.length}`)
    check('会话没换', await t(() => window.__mediaTest.sessionId) === sid)
    check('片子还在对话里', !!await until(async () => await win.locator(`[data-video-ticket="${id}"]`).count() > 0, 8_000))

    // 右栏本来收着:进这个模式打开,换到别的对话再收回去
    const wide = async () => await win.locator('.dv-edge-right').getAttribute('aria-pressed') === 'false'
    const rightBar = () => win.locator('.dv-edge-right').click()
    /** 左栏最上面那颗。没名字的会话和标签也叫「新会话」,按字找会点到它们。 */
    const newChat = async () => { const at = await t(() => [...document.querySelectorAll('span,div,button')].filter((e) => !e.children.length && e.textContent.trim() === '新会话').map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.right < 330).sort((a, b) => a.y - b.y).map((r) => [r.x + r.width / 2, r.y + r.height / 2])[0]); await win.mouse.click(...at) }
    const another = async () => { await newChat(); return until(async () => !(await create().filter({ visible: true }).count()), 8_000) }
    await clearNotices(); await another(); await rightBar()
    const folded = !!await until(wide, 6_000)
    await pill().click(); await win.getByText('短片', { exact: true }).last().click()
    const opened = !!await until(() => create().filter({ visible: true }).first().isVisible(), 12_000)
    await sleep(400); await another()
    check('右栏本来收着:进这个模式打开,离开后收回去', folded && opened && !!await until(wide, 6_000), `folded=${folded} opened=${opened} wide=${await wide()}`)
    await rightBar()
    await oldChat().click(); await until(() => create().isVisible(), 10_000)

    // ⑤ 关掉插件:它的视图和它放的卡收走
    await clearNotices(); await create().click(); await until(() => placed().isVisible(), 10_000)
    await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'amadeus-plugins' } }))
    // 备用的浮窗会换掉:认已经画出设置页的那一扇
    const panel = await until(async () => { for (const w of app.windows()) if (w.url().includes('window=floating') && await w.locator('.settings-page').count().catch(() => 0)) return w; return null }, 15_000)
    await panel.getByRole('button', { name: '已安装插件', exact: true }).click()
    await panel.locator(`[data-plugin-id="${ID}"] [role="switch"]`).first().click()
    check('关掉插件后,它的视图和它放的卡都收走', !!await until(async () => !(await create().count()) && !(await placed().count()), 12_000))
    check('关掉插件后,拍好的片子还在对话里', await win.locator(`[data-video-ticket="${id}"]`).count() > 0)
    await sleep(500); await shot('6-off')
  } catch (e) {
    check('脚本走完', false, e.stack || e)
    if (win) await shot('error').catch(() => {})
  } finally {
    check('渲染层没有抛错', !pageErrors.length, pageErrors.join(' | '))
    await app?.close().catch(() => {})
    await cloud.close?.()
    model.close()
    if (failed) console.log(`home 留着:${home}`)
    else fs.rmSync(home, { recursive: true, force: true })
    console.log(shots.length ? `截图:${SHOT_DIR}` : '')
  }
}
main().then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
