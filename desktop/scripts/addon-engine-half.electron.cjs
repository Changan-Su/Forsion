/**
 * 拓展带自己的工具和技能(插件二次拓展第 5 期第 3 步)的真窗口故障注入 —— `npm run check:addon-engine`。
 * 先构建两边:`(cd ../tangu-agent && npm run build) && npm run build`。
 *
 * 真 Electron(out/)× 本机托管的真引擎(mode managed,跑 ../tangu-agent/dist)× 临时 TANGU_HOME / user-data-dir / 工作区
 * (不改 HOME,带 --use-mock-keychain;不碰 ~/.forsion 和 ~/.forsion-dev;沙箱、浏览器、Unit 都关着;窗口照台架惯例静默)。
 * 夹具 = tangu-agent/scripts/lib/addon-fixtures/engine-kit(第 5 步接着用):原插件 engine-kit-base + 拓展 engine-kit
 * (一件工具 engine_kit_lookup、一个技能 engine-kit-guide,minAppVersion = 宿主门槛)。
 * dev 构建的版本号低于门槛:起来后把应用版本设成门槛、重载窗口(只改这个进程的 app.getVersion())。
 *
 * 另放一个坏拓展 engine-kit-broken(tangu-plugins/ 里的入口文件不存在、没有技能):点了名也装不上,设置浮窗那一行要说「没装上」。
 * 台架从 Node 这一侧问引擎:按 TANGU_HOME 认出这次起的引擎子进程,读它的端口和本机令牌(macOS 的 ps -E;只认自己起的那个)。
 *
 * 配置里开着 pluginAddonsEnabled + pluginAddonEngineEnabled。依次:
 *   E0 起来 → 宿主点了名:引擎回报 nominated 里有 engine-kit,工具在 /agent/tools、技能在 /agent/skills;设置页那一行没有「没装上」,
 *      坏拓展那一行有(主窗口算的记录,浮窗读得到);
 *   E1 连续出错停住(熔断写的停住记录)→ 工具和技能都没了;重新启用 → 回来;
 *   E2 只跑原版 → 没了;关掉 → 回来;
 *   E3 停用原插件 → 没了;重新启用 → 回来;
 *   E4 引擎重启(换了一个进程,名单只在引擎内存里)→ 宿主重发,回来;
 *   E5 卸载拓展 → 没了,名单里也没有。
 * 清单不完整(第 3 步留下的):同一个拓展换成商店装的(market-<uuid>,包 id = engine-kit),再在造物里放一个同 id 的开发副本遮住它:
 *   F1 商店版装着 → 点了名;
 *   F2 开发副本加载(清单变不完整;主窗口只重载了开发副本那一行)→ 商店版的工具和技能从引擎里没了,坏拓展(看得见、在跑)还在名单里,
 *      设置页开发副本那一行写开发副本那一句;
 *   F3 关掉开发副本再打开 → 商店版仍然没有,坏拓展仍在;
 *   F3b 清单仍不完整时关掉坏拓展(看得见、点过名)→ 从名单里撤掉;再打开 → 回到名单;
 *   F4 引擎重启(名单清空)→ 宿主照样重新点名看得见且在跑的(坏拓展回到名单),商店版仍然没有;
 *   F5 撤下开发副本 → 商店版回来。
 * 每次说「没了」都要求引擎三处答 200(absent)。
 * 结果写到 <临时目录>/result.json;KEEP=1 留下临时目录。
 */
const { execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const { skipDisableReason } = require('./lib/disable-reason.cjs')

const ROOT = path.resolve(__dirname, '..')
const ENGINE = path.resolve(ROOT, '../tangu-agent/dist/standalone/main.js')
const FIXTURE = path.resolve(ROOT, '../tangu-agent/scripts/lib/addon-fixtures/engine-kit')
const ADDON = 'engine-kit'
const BROKEN = 'engine-kit-broken'
const BASE = 'engine-kit-base'
const TOOL = 'engine_kit_lookup'
const SKILL = 'engine-kit-guide'
const HOLD_PREFIX = 'forsion.pluginAddons.hold.'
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

function writeFixture(tmp) {
  const forsion = path.join(tmp, 'forsion')
  const home = path.join(forsion, 'tangu') // 目录名叫 tangu:共享 plugins/ 在它旁边(引擎和桌面同一个算法)
  const plugins = path.join(forsion, 'plugins')
  const ws = path.join(tmp, 'workspace')
  const vault = path.join(ws, 'vault')
  const userdata = path.join(tmp, 'userdata')
  for (const d of [home, plugins, vault, userdata, `${userdata}-dev`]) fs.mkdirSync(d, { recursive: true })
  fs.cpSync(path.join(FIXTURE, 'base'), path.join(plugins, BASE), { recursive: true })
  fs.cpSync(path.join(FIXTURE, 'addon'), path.join(plugins, ADDON), { recursive: true })
  // 坏拓展:同一个原插件上,引擎插件的入口文件不存在、不带技能
  const broken = path.join(plugins, BROKEN)
  fs.mkdirSync(path.join(broken, 'tangu-plugins', 'engine-kit-broken-tools'), { recursive: true })
  const am = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'addon', 'manifest.json'), 'utf8'))
  fs.writeFileSync(path.join(broken, 'manifest.json'), JSON.stringify({ ...am, id: BROKEN, name: 'Engine kit (broken)', description: 'Test fixture: engine half that cannot load.' }))
  fs.copyFileSync(path.join(FIXTURE, 'addon', 'main.js'), path.join(broken, 'main.js'))
  fs.writeFileSync(path.join(broken, 'tangu-plugins', 'engine-kit-broken-tools', 'tangu-plugin.json'),
    JSON.stringify({ id: 'engine-kit-broken-tools', name: 'Engine kit broken tools', version: '1.0.0', apiVersion: 1, entry: 'missing.js' }))
  const marker = `K${Math.random().toString(36).slice(2, 8).toUpperCase()}`
  fs.writeFileSync(path.join(plugins, ADDON, 'marker.txt'), `${marker}\n`)
  for (const d of [userdata, `${userdata}-dev`]) {
    fs.writeFileSync(path.join(d, 'tangu-desktop-config.json'), JSON.stringify({
      mode: 'managed', sandbox: 'none', browserEnabled: false, unitHostEnabled: false, defaultWorkspaceDir: ws, cloudUrl: 'http://127.0.0.1:9',
      pluginAddonsEnabled: true, pluginAddonEngineEnabled: true,
    }))
    fs.writeFileSync(path.join(d, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }))
  }
  return { home, plugins, ws, userdata, marker }
}

/** 这次起的引擎子进程(按 TANGU_HOME 认;重启过渡期取进程号最大的那个):进程号、端口、本机令牌。 */
function engineProc(home) {
  if (process.platform !== 'darwin') throw new Error('check:addon-engine reads the engine child via `ps -E` (macOS only)')
  const out = execFileSync('ps', ['-E', '-ww', '-axo', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 << 20 })
  // 桌面把 TANGU_HOME 解析成真实路径再交给引擎(macOS 的临时目录 /var → /private/var):两种写法都认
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

/** 从台架(Node)问这次起的引擎。 */
async function engine(home, p) {
  const e = engineProc(home)
  if (!e) return { status: 0, pid: 0 }
  try {
    const r = await fetch(`http://127.0.0.1:${e.port}${p}`, { headers: { Authorization: `Bearer ${e.token}` }, signal: AbortSignal.timeout(10000) })
    let body = null
    try { body = await r.json() } catch { /* 不是 JSON */ }
    return { status: r.status, body, pid: e.pid }
  } catch {
    return { status: 0, pid: e.pid }
  }
}

/** 此刻引擎里:点没点名、工具在不在、技能在不在(folder = 拓展的目录名)。 */
async function seen(home, folder = ADDON) {
  const [addons, tools, skills] = await Promise.all([engine(home, '/agent/plugin-addons'), engine(home, '/agent/tools'), engine(home, '/agent/skills')])
  const pkg = addons.body?.packages?.find((p) => p.folder === folder)
  const skillIds = JSON.stringify(skills.body || null)
  return {
    // 三处都答了 200、点名接口说支持:只有这样「没有」才算数(引擎掉线时读到的空不算)
    answered: addons.status === 200 && addons.body?.supported === true && tools.status === 200 && skills.status === 200,
    pid: addons.pid,
    nominated: (addons.body?.nominated || []).includes(folder),
    brokenNominated: (addons.body?.nominated || []).includes(BROKEN),
    list: addons.body?.nominated || [],
    reportTools: pkg?.tools || [],
    reportSkills: pkg?.skills || [],
    tool: JSON.stringify(tools.body || null).includes(`"${TOOL}"`),
    skill: skillIds.includes(`${SKILL}"`),
  }
}
const present = (s) => s.answered && s.nominated && s.tool && s.skill && s.reportTools.includes(TOOL) && s.reportSkills.some((x) => x === SKILL || x.endsWith(`:${SKILL}`))
const absent = (s) => s.answered && !s.nominated && !s.tool && !s.skill
const show = (s) => JSON.stringify({ ok: s.answered, n: s.nominated, tool: s.tool, skill: s.skill, rt: s.reportTools, rs: s.reportSkills, broken: s.brokenNominated, list: s.list })
/** 商店版装着的那份(market-<uuid>):包 id 和开发副本一样 = engine-kit。 */
const MARKET = 'market-00000000-0000-4000-8000-0000000000f6'

async function openSettings(app, win) {
  await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'amadeus-plugins', n: Date.now() } }))
  let fl
  await waitFor(async () => { fl = app.windows().find((p) => p.url().includes('window=floating')); return !!fl }, 10000)
  if (!fl) throw new Error('settings floating window missing')
  fl.on('dialog', (d) => { void d.accept() })
  await fl.locator('.settings-nav-subitem', { hasText: /已安装插件|Installed plugins/ }).click()
  await fl.waitForSelector(`[data-plugin-id="${BASE}"]`, { timeout: 30000 })
  return fl
}
async function openDetail(fl, id) {
  const back = fl.locator('[data-plugin-back]')
  if (await back.count()) await back.first().click().catch(() => {})
  await fl.locator(`.plugin-card[data-plugin-id="${id}"] b`).first().click()
  await fl.waitForSelector(`[data-plugin-detail="${id}"]`, { timeout: 10000 })
}

async function main() {
  if (!MIN) throw new Error('ADDON_ENGINE_MIN_APP_VERSION not found in shared/amadeus/ipc.ts')
  for (const f of [ENGINE, path.join(ROOT, 'out', 'main')]) if (!fs.existsSync(f)) throw new Error(`missing ${f}: build tangu-agent and desktop first`)
  const fixtureMin = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'addon', 'manifest.json'), 'utf8')).minAppVersion
  if (fixtureMin !== MIN) throw new Error(`fixture minAppVersion ${fixtureMin} ≠ desktop gate ${MIN}`)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-engine-half-'))
  const fx = writeFixture(tmp)
  console.log('临时目录', tmp)
  let app
  const errors = []
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${fx.userdata}`, '--lang=zh-CN', '--use-mock-keychain', ROOT],
      cwd: ROOT,
      env: { ...process.env, TANGU_HOME: fx.home, FORSION_WORKSPACE_DIR: fx.ws, TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1' },
    })
    let win = await app.firstWindow({ timeout: 60000 })
    win.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    await win.waitForSelector('#root', { timeout: 60000 })
    await app.evaluate(({ app }, v) => app.setVersion(v), MIN)
    await win.reload()
    await win.waitForSelector('#root', { timeout: 60000 })
    await skipOnboarding(win)
    const boot = await win.evaluate(() => ({ addons: window.tangu.pluginAddonsEnabled?.(), engine: window.tangu.pluginAddonEngineEnabled?.() }))
    const listed = await win.evaluate(async (id) => (await window.amadeus.listPlugins()).find((p) => p.id === id) || null, ADDON)
    check('E0a 开关在这次启动生效;拓展列着、没挡下、标了带引擎那一半', boot.addons === true && boot.engine === true && listed && !listed.blocked && listed.addonEngineHalf === true,
      JSON.stringify({ boot, blocked: listed?.blocked, reason: listed?.blockedReason, half: listed?.addonEngineHalf }))

    const settle = async (want, timeout = 30000) => { let s; const ok = await waitFor(async () => { s = await seen(fx.home); return want(s) }, timeout, 500); return { ok, s: s || await seen(fx.home) } }
    let r = await settle(present, 90000)
    check('E0b 起来 → 点了名:工具和技能都在引擎里,回报归到这个拓展', r.ok, show(r.s))
    const brokenPkg = (await engine(fx.home, '/agent/plugin-addons')).body?.packages?.find((p) => p.folder === BROKEN)
    check('E0c 坏拓展也点了名,但引擎里没有它的引擎插件', !!brokenPkg?.nominated && !(brokenPkg.enginePlugins || []).some((e) => e.state === 'active'), JSON.stringify(brokenPkg || null))
    const fl = await openSettings(app, win)
    await openDetail(fl, BASE)
    const brokenNote = await fl.waitForSelector(`[data-addon-engine-note="${BROKEN}"]`, { timeout: 15000 }).then((h) => h.textContent(), () => null)
    const rowNote = await fl.locator(`[data-addon-engine-note="${ADDON}"]`).count()
    check('E0d 设置浮窗:坏拓展那一行说「没装上」,好的那一行没有', !!brokenNote && /没装上|not installed/i.test(brokenNote) && rowNote === 0, JSON.stringify({ brokenNote, rowNote }))

    // E1 连续出错停住:熔断写的就是这条停住记录(各窗口共用),主窗按 storage 事件对齐
    await win.evaluate(([k]) => {
      localStorage.setItem(k, JSON.stringify({ reason: 'faulted', version: '1.0.0', at: Date.now(), errors: ['probe boom (1)', 'probe boom (2)', 'probe boom (3)'] }))
      window.dispatchEvent(new StorageEvent('storage', { key: k }))
    }, [`${HOLD_PREFIX}${ADDON}`])
    r = await settle(absent)
    check('E1a 连续出错停住 → 工具和技能都没了', r.ok, show(r.s))
    await openDetail(fl, BASE)
    await fl.locator(`[data-addon-reenable="${ADDON}"]`).click()
    r = await settle(present)
    check('E1b 重新启用 → 回来', r.ok, show(r.s))

    // E2 只跑原版
    await openDetail(fl, BASE)
    await fl.locator('[data-addon-original-only]').first().click()
    r = await settle(absent)
    check('E2a 只跑原版 → 没了', r.ok, show(r.s))
    await fl.locator('[data-addon-original-only]').first().click()
    r = await settle(present)
    check('E2b 关掉只跑原版 → 回来', r.ok, show(r.s))

    // E3 停用原插件(拓展跟着停)
    const back = fl.locator('[data-plugin-back]')
    if (await back.count()) await back.first().click().catch(() => {})
    const sw = fl.locator(`.plugin-card[data-plugin-id="${BASE}"] [data-plugin-switch]`)
    await sw.click()
    await skipDisableReason(fl)
    r = await settle(absent)
    check('E3a 停用原插件 → 没了', r.ok, show(r.s))
    await sw.click()
    r = await settle(present)
    check('E3b 重新启用原插件 → 回来', r.ok, show(r.s))

    // E4 引擎重启:名单只在引擎内存里,宿主在重连边沿重发
    const pidBefore = engineProc(fx.home)?.pid || 0
    await win.evaluate(() => window.tangu.backendRestart())
    const swapped = await waitFor(async () => { const p = engineProc(fx.home)?.pid; return !!p && p !== pidBefore }, 60000, 300)
    r = await settle((s) => present(s) && s.pid !== pidBefore, 90000)
    check('E4 引擎重启(换了进程)后 → 宿主重发,回来', swapped && r.ok, `pid ${pidBefore}→${r.s.pid} ${show(r.s)}`)

    // E5 卸载拓展
    await openDetail(fl, ADDON)
    await fl.locator(`[data-plugin-detail="${ADDON}"] [data-plugin-uninstall]`).first().click()
    const dlg = fl.locator('[data-uninstall-dialog] .un-dlg')
    await dlg.waitFor({ timeout: 10000 })
    await dlg.locator('.dialog-btn[data-danger]').click()
    r = await settle(absent)
    const gone = !fs.existsSync(path.join(fx.plugins, ADDON))
    check('E5 卸载 → 没了,名单里也没有', r.ok && gone, `${show(r.s)} folderGone=${gone}`)

    // F 清单不完整:商店版被同 id 的开发副本遮住
    const settleM = async (want, timeout = 30000) => { let s; const ok = await waitFor(async () => { s = await seen(fx.home, MARKET); return want(s) }, timeout, 500); return { ok, s: s || await seen(fx.home, MARKET) } }
    fs.cpSync(path.join(FIXTURE, 'addon'), path.join(fx.plugins, MARKET), { recursive: true })
    await win.reload()
    await win.waitForSelector('#root', { timeout: 60000 })
    r = await settleM(present, 90000)
    check('F1 商店版(market-<uuid>)装着 → 点了名', r.ok, show(r.s))

    const made = await win.evaluate(() => window.tangu.productsCreate('engine-kit-dev'))
    for (const f of fs.readdirSync(path.join(FIXTURE, 'addon'))) fs.cpSync(path.join(FIXTURE, 'addon', f), path.join(made.dir, f), { recursive: true })
    const prod = await win.evaluate((dir) => window.tangu.productsEnsure(dir), made.dir)
    await win.evaluate((id) => window.tangu.productsUpdate(id, { devLoad: true }), prod.id)
    const devListed = await waitFor(async () => {
      const all = await win.evaluate(async () => (await window.amadeus.listPlugins()).map((p) => ({ id: p.id, dev: !!p.dev, inc: !!p.inventoryIncomplete, sh: p.shadowedDirs || null })))
      return all.some((p) => p.id === ADDON && p.dev && JSON.stringify(p.sh) === JSON.stringify([MARKET])) && all.some((p) => p.inc) && !all.some((p) => p.id === MARKET)
    }, 20000)
    // 商店版没了、坏拓展(看得见、在跑)还在;开发副本自己的目录名(engine-kit / 项目目录)也没被点名
    const devAbsent = (s) => absent(s) && s.brokenNominated && !s.list.includes(ADDON) && !s.list.includes(path.basename(made.dir))
    r = await settleM(devAbsent)
    check('F2a 开发副本加载(清单不完整)→ 商店版的工具和技能没了,坏拓展还在名单里', devListed && r.ok, `listed=${devListed} ${show(r.s)}`)
    await openDetail(fl, BASE)
    const devNote = async () => (await fl.locator(`[data-addon-engine-note="${ADDON}"]`).first().textContent().catch(() => null)) || ''
    const devNoteOk = await waitFor(async () => /开发副本不在插件文件夹里/.test(await devNote()), 15000)
    check('F2b 设置页开发副本那一行写开发副本那一句', devNoteOk, JSON.stringify(await devNote()))

    const backF = fl.locator('[data-plugin-back]')
    if (await backF.count()) await backF.first().click().catch(() => {})
    const devSw = fl.locator(`.plugin-card[data-plugin-id="${ADDON}"] [data-plugin-switch]`)
    await devSw.first().click()
    await skipDisableReason(fl)
    // 关掉之后开发副本不该点名,那一行的小字跟着没了(证明这一轮点名确实跑过,不是停在旧的那一份)
    await openDetail(fl, BASE)
    const noteGone = await waitFor(async () => (await fl.locator(`[data-addon-engine-note="${ADDON}"]`).count()) === 0, 15000)
    r = await settleM(devAbsent)
    const offOk = noteGone && r.ok
    const offShow = `noteGone=${noteGone} ${show(r.s)}`
    if (await backF.count()) await backF.first().click().catch(() => {})
    await devSw.first().click()
    await openDetail(fl, BASE)
    const noteBack = await waitFor(async () => /开发副本不在插件文件夹里/.test(await devNote()), 15000)
    r = await settleM(devAbsent)
    check('F3 关掉开发副本再打开 → 商店版仍然没有,坏拓展仍在;开发副本那一行的小字跟着去而复返', offOk && noteBack && r.ok, `off ${offShow} on noteBack=${noteBack} ${show(r.s)}`)

    // F3b 清单不完整时关掉一个看得见、点过名的拓展:要从引擎名单里撤掉(不再卡住);再打开 → 回来
    if (await backF.count()) await backF.first().click().catch(() => {})
    const brokenSw = fl.locator(`.plugin-card[data-plugin-id="${BROKEN}"] [data-plugin-switch]`)
    await brokenSw.first().click()
    await skipDisableReason(fl)
    r = await settleM((s) => absent(s) && !s.brokenNominated)
    const brokenOff = r.ok
    const brokenOffShow = show(r.s)
    await brokenSw.first().click()
    r = await settleM(devAbsent)
    check('F3b 清单不完整时关掉看得见、点过名的拓展 → 从名单里撤掉;再打开 → 回来', brokenOff && r.ok, `off ${brokenOffShow} on ${show(r.s)}`)

    const pidF = engineProc(fx.home)?.pid || 0
    await win.evaluate(() => window.tangu.backendRestart())
    const swappedF = await waitFor(async () => { const p = engineProc(fx.home)?.pid; return !!p && p !== pidF }, 60000, 300)
    r = await settleM((s) => devAbsent(s) && s.pid !== pidF, 90000)
    check('F4 引擎重启(名单清空)→ 看得见且在跑的重新点名(坏拓展回来),商店版仍然没有', swappedF && r.ok, `pid ${pidF}→${r.s.pid} ${show(r.s)}`)

    await win.evaluate((id) => window.tangu.productsUpdate(id, { devLoad: false }), prod.id)
    r = await settleM(present, 60000)
    check('F5 撤下开发副本 → 商店版回来', r.ok, show(r.s))
    check('E9 主窗口没有页面报错', errors.length === 0, errors.slice(0, 3).join(' | '))
  } catch (e) {
    check('EX 台架没跑完', false, String(e?.stack || e).slice(0, 600))
  } finally {
    if (app) await app.close().catch(() => {})
    const failed = checks.filter((c) => !c.ok)
    fs.writeFileSync(path.join(tmp, 'result.json'), JSON.stringify({ checks, failed: failed.length }, null, 2))
    console.log(`\n${checks.length - failed.length}/${checks.length} 通过${failed.length ? `;没过:${failed.map((c) => c.name.split(' ')[0]).join(', ')}` : ''}`)
    if (!KEEP && !failed.length) fs.rmSync(tmp, { recursive: true, force: true })
    process.exitCode = failed.length || !checks.length ? 1 : 0
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1 })
