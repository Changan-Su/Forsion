/**
 * 插件安装记录(electron/pluginInstallRecord.ts)的真窗口验收:真 Electron × 真主进程 × 真商店包 × 隔离 HOME。
 * 分两段跑同一个 ID_HOME(不碰 ~/.forsion-dev、不碰安装版):
 *   PHASE=seed   用旧构建(APP_ROOT 指向 main 检出的 desktop,先 npx electron-vite build)从商店装两个插件:
 *                一个落 market-<UUID> 目录(Forsion for Team),一个落旧式目录(Flashcard)。旧构建不写安装记录 = 升级前的老用户。
 *   PHASE=verify 用本检出构建在同一个 home 上启动:
 *                ① 两个照常加载,商店目录补记写出,有完成标记;
 *                ② 关掉,把 market-<UUID> 那份的 manifest id 改掉、删 SIGNATURE,重启 → blocked:'identity',设置页中英提示截图;
 *                ③ 从商店卸载再重装 → 恢复加载。
 * 商店是生产商店(api.forsion.net)的公开条目,只读下载,不登录。截图落 OUT(缺省 outputs/plugin-install-identity/)。
 * 用法(在本检出 desktop/ 下):
 *   ID_HOME=<空临时目录> APP_ROOT=<main 检出>/desktop PHASE=seed node scripts/plugin-install-identity.e2e.cjs
 *   ID_HOME=<同一目录> PHASE=verify node scripts/plugin-install-identity.e2e.cjs
 */
const fs = require('fs')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')

const HERE = path.join(__dirname, '..')
const APP_ROOT = path.resolve(process.env.APP_ROOT || HERE)
const HOME = path.resolve(process.env.ID_HOME || '')
const PHASE = process.env.PHASE
const OUT = path.resolve(process.env.OUT || path.join(HERE, 'outputs', 'plugin-install-identity'))
const TEAM = { id: '8f2a49a8-9de7-462d-864b-576c2bf1981d', slug: 'market-8f2a49a8-9de7-462d-864b-576c2bf1981d' }
const FLASH = { id: 'c77997d1-2c46-4c9b-9ea5-de9b5afa3043', slug: 'flashcard' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, ok, detail) => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`) }

if (!HOME || !fs.existsSync(HOME) || !['seed', 'verify'].includes(PHASE)) { console.error('need ID_HOME (existing dir) and PHASE=seed|verify'); process.exit(2) }
if (!fs.existsSync(path.join(APP_ROOT, 'out/main/main.js'))) { console.error(`missing ${APP_ROOT}/out — run npx electron-vite build there first`); process.exit(2) }
fs.mkdirSync(OUT, { recursive: true })

async function start(lang = 'zh-CN') {
  const userData = path.join(HOME, 'userdata')
  const vault = path.join(HOME, 'vault')
  for (const d of [userData, `${userData}-dev`, vault, path.join(HOME, 'ws')]) fs.mkdirSync(d, { recursive: true })
  const stub = await startStubEngine({ agents: [], sessions: [] })
  for (const dir of [userData, `${userData}-dev`]) {
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e', defaultWorkspaceDir: path.join(HOME, 'ws'), cloudUrl: 'https://api.forsion.net', unitHostEnabled: false }))
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }))
  }
  const env = { ...process.env, TANGU_HOME: HOME, TANGU_BACKEND_URL: stub.url, FORSION_WORKSPACE_DIR: path.join(HOME, 'ws') }
  const logs = []
  const app = await electron.launch({ args: [`--user-data-dir=${userData}`, `--lang=${lang}`, APP_ROOT], cwd: APP_ROOT, env })
  app.process().stderr?.on('data', (b) => logs.push(String(b)))
  app.process().stdout?.on('data', (b) => logs.push(String(b)))
  const win = await app.firstWindow({ timeout: 60000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await win.waitForSelector('#root', { timeout: 30000 })
  await sleep(2000)
  const skip = win.getByRole('button', { name: /^(Skip onboarding|跳过引导)$/ }).first()
  await skip.waitFor({ timeout: 8000 }).then(() => skip.click()).catch(() => {})
  await sleep(1500)
  const close = async () => { await app.close().catch(() => {}); try { stub.close() } catch { /* ignore */ } }
  return { app, win, close, logs }
}
const list = (win) => win.evaluate(() => window.amadeus.listPlugins())
const brief = (p) => p && { id: p.id, dir: p.dir, blocked: p.blocked, reason: p.blockedReason, code: (p.code || '').length }
const pluginsDir = path.join(HOME, 'plugins')
const recordFile = (dir) => path.join(HOME, '.plugin-installs', `${dir}.json`)

async function openInstalled(app, win, lang) {
  await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'amadeus-plugins', n: Date.now() } }))
  let fl
  for (let i = 0; i < 100 && !fl; i++) { fl = app.windows().find((p) => p.url().includes('window=floating')); if (!fl) await sleep(100) }
  if (!fl) throw new Error('settings window missing')
  await fl.waitForSelector('.settings-main', { timeout: 20000 })
  await fl.locator('.settings-nav-subitem', { hasText: lang === 'en' ? /^Installed plugins$/ : /^已安装插件$/ }).first().click()
  await fl.waitForSelector('.plugin-card[data-plugin-id]', { timeout: 20000 })
  await sleep(800)
  return fl
}

async function seed() {
  const s = await start()
  try {
    for (const it of [TEAM, FLASH]) {
      const r = await s.win.evaluate((id) => window.tangu.marketInstall(id), it.id).catch((e) => ({ error: String(e) }))
      check(`seed: 旧构建从商店装 ${it.slug}`, r && r.ok && r.slug === it.slug, JSON.stringify(r).slice(0, 200))
    }
    const all = await list(s.win)
    for (const it of [TEAM, FLASH]) {
      const p = all.find((x) => x.dir === it.slug)
      check(`seed: ${it.slug} 加载`, p && !p.blocked && p.code, JSON.stringify(brief(p)))
    }
    check('seed: 旧构建不写安装记录(= 升级前的老用户)', !fs.existsSync(path.join(HOME, '.plugin-installs')))
  } finally { await s.close() }
}

async function verify() {
  // ① 升级后首启:照常加载、补记、完成标记
  let s = await start()
  try {
    const all = await list(s.win)
    for (const it of [TEAM, FLASH]) {
      const p = all.find((x) => x.dir === it.slug)
      check(`① ${it.slug} 升级后照常加载`, p && !p.blocked && p.code, JSON.stringify(brief(p)))
    }
    const rec = fs.existsSync(recordFile(TEAM.slug)) ? JSON.parse(fs.readFileSync(recordFile(TEAM.slug), 'utf8')) : null
    const man = JSON.parse(fs.readFileSync(path.join(pluginsDir, TEAM.slug, 'manifest.json'), 'utf8'))
    check('① 商店目录补记写出(id = 目录里 manifest 的 id,inferred)', rec && rec.id === man.id && rec.source === 'store' && rec.inferred === true, JSON.stringify(rec))
    check('① 补记完成标记', fs.existsSync(path.join(HOME, '.plugin-installs', '.backfill-done')))
    console.log(`NOTE  旧式目录 ${FLASH.slug} 有没有记录: ${fs.existsSync(recordFile(FLASH.slug))}(非 UUID 目录不补记,照旧加载)`)
    const fl = await openInstalled(s.app, s.win, 'zh')
    await fl.screenshot({ path: path.join(OUT, '1-upgraded-zh.png') })
  } finally { await s.close() }

  // ② 改 id + 删 SIGNATURE,重启:拒载,设置页中英提示
  const mf = path.join(pluginsDir, TEAM.slug, 'manifest.json')
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'))
  const original = m.id
  m.id = 'my-thing'
  fs.writeFileSync(mf, JSON.stringify(m, null, 2))
  fs.rmSync(path.join(pluginsDir, TEAM.slug, 'SIGNATURE'), { force: true })
  for (const lang of ['zh', 'en']) {
    s = await start(lang === 'en' ? 'en-US' : 'zh-CN')
    try {
      if (lang === 'en') await s.win.evaluate(() => { try { localStorage.setItem('forsion_locale', 'en') } catch { /* ignore */ } })
      const p = (await list(s.win)).find((x) => x.dir === TEAM.slug)
      check(`② [${lang}] 改 id + 删签名后拒载(identity,不交代码)`, p && p.blocked === 'identity' && !p.code, JSON.stringify(brief(p)))
      const fl = await openInstalled(s.app, s.win, lang)
      const card = fl.locator(`.plugin-card[data-plugin-id="${TEAM.slug}"]`)
      const text = (await card.innerText().catch(() => '')).replace(/\s+/g, ' ')
      const want = lang === 'en' ? /Not loaded: this copy is no longer the package installed from the Store/ : /没有加载：这份插件和当初从商店装的不是同一个包了/
      check(`② [${lang}] 设置页卡片上看得到提示`, want.test(text), text.slice(0, 240))
      await card.scrollIntoViewIfNeeded().catch(() => {})
      await fl.screenshot({ path: path.join(OUT, `2-refused-${lang}.png`) })
      check(`② [${lang}] 主进程日志写明`, s.logs.join('').includes('安装身份对不上'), '')
    } finally { await s.close() }
  }

  // ③ 从商店卸载后重装:恢复
  s = await start()
  try {
    const un = await s.win.evaluate((slug) => window.tangu.marketUninstall('amadeus-plugin', slug), TEAM.slug).catch((e) => ({ error: String(e) }))
    check('③ 商店卸载', un && un.ok, JSON.stringify(un).slice(0, 200))
    check('③ 卸载清掉记录', !fs.existsSync(recordFile(TEAM.slug)))
    const r = await s.win.evaluate((id) => window.tangu.marketInstall(id), TEAM.id).catch((e) => ({ error: String(e) }))
    check('③ 从商店重装', r && r.ok && r.slug === TEAM.slug, JSON.stringify(r).slice(0, 200))
    const rec = fs.existsSync(recordFile(TEAM.slug)) ? JSON.parse(fs.readFileSync(recordFile(TEAM.slug), 'utf8')) : null
    check('③ 重装写出正式记录(不是推断的)', rec && rec.id === original && rec.source === 'store' && !rec.inferred, JSON.stringify(rec))
    const p = (await list(s.win)).find((x) => x.dir === TEAM.slug)
    check('③ 重装后照常加载', p && !p.blocked && p.code, JSON.stringify(brief(p)))
    const fl = await openInstalled(s.app, s.win, 'zh')
    await fl.screenshot({ path: path.join(OUT, '3-reinstalled-zh.png') })
  } finally { await s.close() }
}

;(PHASE === 'seed' ? seed() : verify()).then(() => {
  const failed = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - failed}/${results.length} 通过;截图 ${OUT}`)
  process.exit(failed ? 1 : 0)
}, (e) => { console.error(e); process.exit(1) })
