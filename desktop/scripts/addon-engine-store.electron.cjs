/**
 * 拓展带自己的工具和技能(插件二次拓展第 5 期第 7 步)从商店装 —— `npm run check:addons` 的最后一段(也可单跑
 * `node scripts/addon-engine-store.electron.cjs`)。先构建两边:`(cd ../tangu-agent && npm run build) && npm run build`。
 *
 * 真 Electron(out/)× 本机托管的真引擎(../tangu-agent/dist)× 本机回环上的假商店 × 临时 TANGU_HOME / user-data-dir / 工作区
 * (不改 HOME,带 --use-mock-keychain;不碰 ~/.forsion 和 ~/.forsion-dev;没登录账号;窗口照台架惯例静默)。
 * 夹具 = tangu-agent/scripts/lib/addon-fixtures/engine-kit:原插件 engine-kit-base 先放进 plugins/,拓展 engine-kit 打成 zip 放在假商店里
 * (一件工具 engine_kit_lookup、一个技能 engine-kit-guide,minAppVersion = 宿主门槛;商店卡片带 touches.engine)。
 *
 * 开关开着(pluginAddonsEnabled + pluginAddonEngineEnabled):
 *   M0 应用版本低于门槛 → 商店里这个拓展的安装按钮是灰的,写着需要的版本(旧版桌面靠最低版本显示「需要更新」)
 *   M1 版本到门槛 → 详情页有权限那一行和「带引擎代码」那一行
 *   M2 点「安装」(没登录 = 普通安装,走商店 onInstall → afterMarketInstall)→ 装进 plugins/market-<id>/ → 宿主点了名、
 *      工具和技能都在引擎里,回报归到这个拓展
 *   (Tangu 真调一次这件工具放在电脑操作走查里做,要真模型;这里只查引擎里有没有)
 *   M4 设置里关掉这个拓展 → 工具和技能都没了;再打开 → 回来
 *   M5 设置里卸载 → 没了,名单里也没有,目录没了
 * 开关关着(MO,另起一次,同一个假商店):
 *   MO1 点「安装」→ 装不上,报错说这台没开「拓展的工具和技能」,plugins/ 里没有这个目录
 * 结果写到 <临时目录>/result.json;KEEP=1 留下临时目录。截图在 <临时目录>/shots/。
 */
const { execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const http = require('http')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const { skipDisableReason } = require('./lib/disable-reason.cjs')

const ROOT = path.resolve(__dirname, '..')
const ENGINE = path.resolve(ROOT, '../tangu-agent/dist/standalone/main.js')
const FIXTURE = path.resolve(ROOT, '../tangu-agent/scripts/lib/addon-fixtures/engine-kit')
const BASE = 'engine-kit-base'
const TOOL = 'engine_kit_lookup'
const SKILL = 'engine-kit-guide'
const ITEM = '00000000-0000-4000-8000-0000000000f7'
const BASE_ITEM = '00000000-0000-4000-8000-0000000000f8'
const SLUG = `market-${ITEM}`
const KEEP = process.env.KEEP === '1'
const MIN = /ADDON_ENGINE_MIN_APP_VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'shared/amadeus/ipc.ts'), 'utf8'))?.[1]

const checks = []
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const waitFor = async (fn, timeout = 15000, step = 300) => {
  const end = Date.now() + timeout
  for (;;) {
    try { if (await fn()) return true } catch { /* 再等 */ }
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, step))
  }
}

/** 拓展包(zip,文件在包根),和商店真下发的一样。 */
async function addonZip() {
  const JSZip = require('jszip')
  const zip = new JSZip()
  const add = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) add(path.join(dir, e.name), r)
      else if (e.isFile()) zip.file(r, fs.readFileSync(path.join(dir, e.name)))
    }
  }
  add(path.join(FIXTURE, 'addon'), '')
  return zip.generateAsync({ type: 'nodebuffer' })
}

/** 假商店:只卖这一个拓展(和它叠在上面的原插件的条目)。 */
async function startStore() {
  const pkg = await addonZip()
  const manifest = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'addon', 'manifest.json'), 'utf8'))
  const hits = []
  const card = {
    id: ITEM, type: 'amadeus-plugin', name: 'Engine kit', summary: 'Test fixture: an add-on that brings one Tangu tool and one skill.',
    author: 'Fixture', installSlug: SLUG, latestVersion: manifest.version, version: manifest.version, source: 'zip',
    minAppVersion: manifest.minAppVersion, maxAppVersion: null, platforms: [], tags: [], downloads: 0, reviewed: true, hasCode: true,
    addon: { kind: 'feature', parents: [{ id: BASE_ITEM, name: 'Engine kit base', packageId: BASE, minVersion: null }] },
    touches: { code: true, engine: { tools: true, skills: true } },
  }
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    hits.push(`${req.method} ${u.pathname}`)
    const json = (v, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
    if (u.pathname === '/api/market/items') return json({ items: [], total: 0 })
    if (u.pathname === `/api/market/items/${ITEM}`) return json({ ...card, rawApprovedVersion: null, readme: '# Engine kit\n\nTest fixture.' })
    if (u.pathname === `/api/market/items/${ITEM}/install`) return json({ type: 'amadeus-plugin', installSlug: SLUG, downloadUrl: `${url}/pkg/engine-kit.zip`, source: 'zip', version: manifest.version, minAppVersion: manifest.minAppVersion })
    if (u.pathname === '/pkg/engine-kit.zip') { res.writeHead(200, { 'content-type': 'application/zip', 'content-length': pkg.length }); return res.end(pkg) }
    json({ error: 'not found' }, 404)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return { url, hits, close: () => server.close() }
}

function writeFixture(tmp, storeUrl, engineOn) {
  const forsion = path.join(tmp, 'forsion')
  const home = path.join(forsion, 'tangu') // 目录名叫 tangu:共享 plugins/ 在它旁边(引擎和桌面同一个算法)
  const plugins = path.join(forsion, 'plugins')
  const ws = path.join(tmp, 'workspace')
  const vault = path.join(ws, 'vault')
  const userdata = path.join(tmp, 'userdata')
  for (const d of [home, plugins, vault, userdata, `${userdata}-dev`]) fs.mkdirSync(d, { recursive: true })
  fs.cpSync(path.join(FIXTURE, 'base'), path.join(plugins, BASE), { recursive: true })
  for (const d of [userdata, `${userdata}-dev`]) {
    fs.writeFileSync(path.join(d, 'tangu-desktop-config.json'), JSON.stringify({
      mode: 'managed', sandbox: 'none', browserEnabled: false, unitHostEnabled: false, defaultWorkspaceDir: ws, cloudUrl: storeUrl,
      pluginAddonsEnabled: true, pluginAddonEngineEnabled: engineOn,
    }))
    fs.writeFileSync(path.join(d, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }))
  }
  return { home, plugins, ws, userdata }
}

/** 这次起的引擎子进程(按 TANGU_HOME 认;重启过渡期取进程号最大的那个):进程号、端口、本机令牌。同 addon-engine-half。 */
function engineProc(home) {
  if (process.platform !== 'darwin') throw new Error('this check reads the engine child via `ps -E` (macOS only)')
  const out = execFileSync('ps', ['-E', '-ww', '-axo', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 << 20 })
  const homes = [...new Set([home, fs.realpathSync(home)])]
  let best = null
  for (const line of out.split('\n')) {
    if (!line.includes('dist/standalone/main.js') || !homes.some((h) => ` ${line} `.includes(` TANGU_HOME=${h} `))) continue
    const pid = Number(line.trim().split(/\s+/)[0])
    const port = Number(/ --port[= ](\d+)/.exec(line)?.[1])
    const token = / TANGU_LOCAL_TOKEN=(\S+)/.exec(line)?.[1]
    if (pid && port && token && (!best || pid > best.pid)) best = { pid, port, token }
  }
  return best
}
async function engine(home, p) {
  const e = engineProc(home)
  if (!e) return { status: 0 }
  try {
    const r = await fetch(`http://127.0.0.1:${e.port}${p}`, { headers: { Authorization: `Bearer ${e.token}` }, signal: AbortSignal.timeout(15000) })
    let body = null
    try { body = await r.json() } catch { /* 不是 JSON */ }
    return { status: r.status, body }
  } catch {
    return { status: 0 }
  }
}
async function seen(home) {
  const [addons, tools, skills] = await Promise.all([engine(home, '/agent/plugin-addons'), engine(home, '/agent/tools'), engine(home, '/agent/skills')])
  const pkg = addons.body?.packages?.find((p) => p.folder === SLUG)
  return {
    answered: addons.status === 200 && addons.body?.supported === true && tools.status === 200 && skills.status === 200,
    nominated: (addons.body?.nominated || []).includes(SLUG),
    list: addons.body?.nominated || [],
    reportTools: pkg?.tools || [],
    reportSkills: pkg?.skills || [],
    tool: JSON.stringify(tools.body || null).includes(`"${TOOL}"`),
    skill: JSON.stringify(skills.body || null).includes(`${SKILL}"`),
  }
}
const present = (s) => s.answered && s.nominated && s.tool && s.skill && s.reportTools.includes(TOOL) && s.reportSkills.some((x) => x === SKILL || x.endsWith(`:${SKILL}`))
const absent = (s) => s.answered && !s.nominated && !s.tool && !s.skill
const show = (s) => JSON.stringify({ ok: s.answered, n: s.nominated, tool: s.tool, skill: s.skill, rt: s.reportTools, rs: s.reportSkills, list: s.list })

async function launchApp(fx, errors, version) {
  const app = await electron.launch({
    args: [`--user-data-dir=${fx.userdata}`, '--lang=zh-CN', '--use-mock-keychain', ROOT],
    cwd: ROOT,
    env: { ...process.env, TANGU_HOME: fx.home, FORSION_WORKSPACE_DIR: fx.ws, TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1' },
  })
  // 每个窗口(主窗、商店浮窗、设置浮窗)的页面报错都记下;有一条整轮就算红
  app.on('window', (w) => w.on('pageerror', (e) => errors.push(`pageerror (${w.url().split('?')[1] || 'main'}): ${e.message}`)))
  const win = await app.firstWindow({ timeout: 60000 })
  win.on('pageerror', (e) => errors.push(`pageerror (main): ${e.message}`))
  await win.waitForSelector('#root', { timeout: 60000 })
  await app.evaluate(({ app }, v) => app.setVersion(v), version)
  await win.reload()
  await win.waitForSelector('#root', { timeout: 60000 })
  await skipOnboarding(win)
  return { app, win }
}
/** 商店浮窗开在这个拓展的详情页(没登录:拓展页给的是普通的安装按钮)。 */
async function openDetail(app, win) {
  await win.evaluate((id) => window.tangu.openFloatingPanel({ id: 'market', title: 'Store', builtin: 'market', params: { itemId: id, nonce: Date.now() } }), ITEM)
  let sp = null
  await waitFor(async () => {
    for (const w of app.windows()) {
      if (!w.url().includes('window=floating')) continue
      if (await w.locator(`[data-market-install="${ITEM}"]`).count()) { sp = w; return true }
    }
    return false
  }, 30000, 300)
  if (!sp) throw new Error('store detail never showed the install button')
  await sp.waitForTimeout(600)
  return sp
}
async function openSettings(app, win) {
  await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'amadeus-plugins', n: Date.now() } }))
  let fl
  await waitFor(async () => { fl = app.windows().find((p) => p.url().includes('window=floating') && p.url().includes('settings')); return !!fl }, 10000)
  if (!fl) fl = app.windows().filter((p) => p.url().includes('window=floating')).pop()
  fl.on('dialog', (d) => { void d.accept() })
  await fl.locator('.settings-nav-subitem', { hasText: /已安装插件|Installed plugins/ }).click()
  await fl.waitForSelector(`[data-plugin-id="${BASE}"]`, { timeout: 30000 })
  return fl
}

async function runOn(tmp, store, shots) {
  const fx = writeFixture(path.join(tmp, 'on'), store.url, true)
  const errors = []
  let app
  try {
    // M0 版本低于门槛:装不了,按钮上写需要的版本
    const below = MIN.replace(/(\d+)$/, (n) => String(Math.max(0, Number(n) - 1)))
    let win
    ;({ app, win } = await launchApp(fx, errors, below))
    let sp = await openDetail(app, win)
    const btn0 = sp.locator(`[data-market-install="${ITEM}"]`).first()
    const page = await sp.locator('.mk-detail').first().innerText().catch(() => '')
    const old = { disabled: await btn0.isDisabled(), text: (await btn0.innerText().catch(() => '')).trim(), needs: page.includes(`${MIN}+`) }
    await sp.screenshot({ path: path.join(shots, 'm0-needs-update.png') }).catch(() => {})
    check('M0 应用版本低于门槛 → 安装按钮是灰的(版本不兼容),页面写着要求的版本', old.disabled && /版本不兼容|Incompatible/i.test(old.text) && old.needs, JSON.stringify({ below, ...old }))
    await app.close().catch(() => {})

    ;({ app, win } = await launchApp(fx, errors, MIN))
    sp = await openDetail(app, win)
    const notes = {
      permission: await sp.locator(`[data-market-permission-note="${ITEM}"]`).count(),
      engine: (await sp.locator(`[data-market-addon-engine-note="${ITEM}"]`).first().innerText().catch(() => '')).trim(),
    }
    await sp.screenshot({ path: path.join(shots, 'm1-detail.png') }).catch(() => {})
    check('M1 详情页有权限那一行和「带引擎代码」那一行', notes.permission === 1 && /引擎代码/.test(notes.engine), JSON.stringify(notes))

    await sp.locator(`[data-market-install="${ITEM}"]`).first().click()
    const installed = await waitFor(() => fs.existsSync(path.join(fx.plugins, SLUG, 'tangu-plugins')), 30000)
    const settle = async (want, timeout = 30000) => { let s; const ok = await waitFor(async () => { s = await seen(fx.home); return want(s) }, timeout, 500); return { ok, s: s || await seen(fx.home) } }
    let r = await settle(present, 60000)
    await sp.screenshot({ path: path.join(shots, 'm2-installed.png') }).catch(() => {})
    check('M2 商店装上 → 点了名,工具和技能登记进引擎(/agent/tools、/agent/skills),回报归到这个拓展', installed && r.ok, `installed=${installed} ${show(r.s)}`)

    // M4 设置里关掉 / 打开
    const fl = await openSettings(app, win)
    const back = fl.locator('[data-plugin-back]')
    if (await back.count()) await back.first().click().catch(() => {})
    const sw = fl.locator(`.plugin-card[data-plugin-id="${SLUG}"] [data-plugin-switch]`)
    await sw.first().click()
    await skipDisableReason(fl)
    r = await settle(absent)
    check('M4a 关掉拓展 → 工具和技能都没了', r.ok, show(r.s))
    await sw.first().click()
    r = await settle(present)
    check('M4b 再打开 → 回来', r.ok, show(r.s))

    // M5 卸载
    await fl.locator(`.plugin-card[data-plugin-id="${SLUG}"] b`).first().click()
    await fl.waitForSelector(`[data-plugin-detail="${SLUG}"]`, { timeout: 10000 })
    await fl.screenshot({ path: path.join(shots, 'm5-settings-detail.png') }).catch(() => {})
    await fl.locator(`[data-plugin-detail="${SLUG}"] [data-plugin-uninstall]`).first().click()
    const dlg = fl.locator('[data-uninstall-dialog] .un-dlg')
    await dlg.waitFor({ timeout: 10000 })
    await dlg.locator('.dialog-btn[data-danger]').click()
    r = await settle(absent)
    const gone = await waitFor(() => !fs.existsSync(path.join(fx.plugins, SLUG)), 10000)
    check('M5 卸载 → 没了,名单里也没有,目录没了', r.ok && gone && !r.s.list.includes(SLUG), `${show(r.s)} folderGone=${gone}`)
  } finally {
    if (app) await app.close().catch(() => {})
  }
  return errors
}

async function runOff(tmp, store, shots) {
  const fx = writeFixture(path.join(tmp, 'off'), store.url, false)
  const errors = []
  let app
  try {
    let win
    ;({ app, win } = await launchApp(fx, errors, MIN))
    const sp = await openDetail(app, win)
    await sp.locator(`[data-market-install="${ITEM}"]`).first().click()
    // 装不上:主进程拒(解包之前),界面报错
    const toastText = async () => (await sp.locator('.toast, [role="status"], [role="alert"]').allInnerTexts().catch(() => [])).join(' | ')
    const said = await waitFor(async () => /拓展的工具和技能/.test(await toastText()), 30000)
    await sp.screenshot({ path: path.join(shots, 'mo1-refused.png') }).catch(() => {})
    const none = !fs.existsSync(path.join(fx.plugins, SLUG))
    check('MO1 开关关着:商店装带工具的拓展 → 装不上,报错说是开关没开,plugins/ 里没有它', said && none, JSON.stringify({ said, none, toast: (await toastText()).slice(0, 300) }))
  } finally {
    if (app) await app.close().catch(() => {})
  }
  return errors
}

async function main() {
  if (!MIN) throw new Error('ADDON_ENGINE_MIN_APP_VERSION not found in shared/amadeus/ipc.ts')
  for (const f of [ENGINE, path.join(ROOT, 'out', 'main')]) if (!fs.existsSync(f)) throw new Error(`missing ${f}: build tangu-agent and desktop first`)
  const fixtureMin = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'addon', 'manifest.json'), 'utf8')).minAppVersion
  if (fixtureMin !== MIN) throw new Error(`fixture minAppVersion ${fixtureMin} ≠ desktop gate ${MIN}`)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-engine-store-'))
  const shots = path.join(tmp, 'shots')
  fs.mkdirSync(shots, { recursive: true })
  console.log('临时目录', tmp)
  const store = await startStore()
  const errors = []
  try {
    errors.push(...await runOn(tmp, store, shots))
    errors.push(...await runOff(tmp, store, shots))
  } catch (e) {
    check('台架本身', false, String(e && e.stack || e))
  } finally {
    store.close()
  }
  check('页面没有报错(所有窗口)', !errors.length, errors.slice(0, 5).join(' | '))
  const failed = checks.filter((c) => !c.ok)
  fs.writeFileSync(path.join(tmp, 'result.json'), JSON.stringify({ checks, errors, storeHits: store.hits }, null, 2))
  console.log(`\n${checks.length - failed.length}/${checks.length} 通过${errors.length ? `;页面报错 ${errors.length} 条` : ''}  结果:${path.join(tmp, 'result.json')}`)
  if (!KEEP && !failed.length) fs.rmSync(tmp, { recursive: true, force: true })
  process.exit(failed.length ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
