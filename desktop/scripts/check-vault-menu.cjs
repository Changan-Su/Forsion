// check:vaultmenu —— 左栏底部「智库」菜单(多智库第 1 步)的真应用走查。先 npm run build。
// 隔离 home 起已构建的桌面端,老配置起步(只有 lastVault / localVault,没有清单):
//   菜单只列当前库且打勾 → 钉住的库「从清单移除」置灰 → 打开另一篇 → 新建「工作」并切过去(树为空)
//   → 菜单两行 → 切回原库,落在离开前那篇 → 配置:syncVault 钉在第一个库、两库都进清单、lastVault 跟着切。
// 段 A(智库同步第 3 步 U3a,先跑,单独一个隔离 home):盘上种一个形状合法的 activeVault、不登录 → 回落开的是本机库,
//   盘上的 activeVault 还在、lastVault 是真目录;window.amadeus 是转发壳(本机桥在 amadeusLocal);插件数据的库那一层
//   经主窗能写、hostPath 给本机路径 —— 宿主判「在线」只认渲染层的报告,不看盘(负对照:宿主改成看盘 → 这几步红);
//   之后切走再切回:activeVault 被清掉(切本机库同一次落盘清)。
// 段 B(坏配置,按 H3 12b #954 的语义):① 内容坏(截断的 JSON)→ 原样挪成 <原文件名>.corrupt-<时间戳>、字节一字不差,
//   从空配置起建默认库(不是 lastVault,那份读不出来);② I/O 读不了 → 宿主拒绝,配置字节没变、
//   不挪不新写。② 核宿主拒绝和逐字节不变,渲染层按读失败处理。
// 段 C:隔离账号和代发 IPC 桩,走真实转发壳、配置与界面,检查在线打开和回本机。
// 段 F5:先 npm run build:amadeus,再跑 --landing-cutover。走真封口、哈希 IPC 和切库,云端确认、定时轮及绑定查询使用夹具。
// 段 F7:当前本机 Work 解绑,等在线桥挂好后从清单移除,文件夹仍在。
// 截图(菜单亮 / 暗、两行、云端组、三个对话框和在线说明条亮 / 暗)落 SHOT_DIR,缺省临时目录。跑:node .claude/hooks/devlock.cjs run --vehicle=e2e -- node scripts/check-vault-menu.cjs
const fs = require('fs'); const os = require('os'); const path = require('path')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const selfCheck = process.argv.includes('--self-check-forwarding')
const landingCutover = process.argv.includes('--landing-cutover')
const electron = selfCheck ? null : require('./lib/launch-electron.cjs')
const DESK = path.join(__dirname, '..')
const SHOTS = selfCheck ? null : process.env.SHOT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'vaultmenu-shots-'))
const W = 1280, H = 820

const put = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body)) }
let failed = 0
const check = (ok, what, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${extra ? ` — ${extra}` : ''}`); if (!ok) failed++ }

/** 起一个隔离实例(老配置 cfg 种进四份配置文件),进到笔记 Space、树出来为止;run(ctx) 跑完关掉并删临时目录。 */
async function withApp(cfgOf, run, opts = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-vaultmenu-')))
  const A = path.join(home, 'Forsion', 'Amadeus')
  put(path.join(A, '日记.md'), '上午把周报发出去。\n')
  put(path.join(A, '项目/路线图.md'), '## 本季度\n\n多设备同步体验\n')
  const ud = path.join(home, 'userdata')
  const cfgFiles = []
  for (const d of [ud, `${ud}-dev`]) for (const f of ['amadeus-config.json', 'amadeus-config.dev.json']) {
    cfgFiles.push(path.join(d, f)); put(path.join(d, f), cfgOf(A))
  }
  const readCfg = () => cfgFiles.map((f) => { try { return { f, mtime: fs.statSync(f).mtimeMs, v: JSON.parse(fs.readFileSync(f, 'utf8')) } } catch { return null } })
    .filter(Boolean).sort((a, b) => b.mtime - a.mtime)[0].v
  if (opts.prep) opts.prep(cfgFiles)
  const workspace = `${home}-workspace`
  const env = { ...process.env, TANGU_HOME: home, FORSION_WORKSPACE_DIR: workspace, TANGU_BACKEND_URL: 'http://127.0.0.1:1', TANGU_HARNESS_QUIET: '1' }
  const app = await electron.launch({ args: [`--user-data-dir=${ud}`, '--lang=zh-CN', DESK], cwd: DESK, env })
  try {
    const win = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }, s) => { BrowserWindow.getAllWindows()[0].setContentSize(s.W, s.H) }, { W, H })
    await win.waitForSelector('#root', { timeout: 30_000 }); await win.waitForTimeout(2500)
    if (opts.noTree) { await win.waitForTimeout(6000); await run({ win, app, A, home, cfgFiles }); return }
    for (const label of ['跳过引导', 'Skip']) { const b = win.locator(`text=${label}`).first(); if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break } }
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await win.evaluate(`localStorage.setItem('forsion_default_space', 'amadeus')`)
    await win.reload({ waitUntil: 'domcontentloaded' }); await win.waitForSelector('.amx-tree .t2s-scroll', { timeout: 30_000 }); await win.waitForTimeout(2000)
    await run({ win, app, A, home, workspace, readCfg, cfgFiles })
  } finally {
    await app.close().catch(() => {})
    if (opts.cleanup) opts.cleanup(cfgFiles)
    for (const d of [home, workspace]) fs.rmSync(d, { recursive: true, force: true })
  }
}

// 形状合法(H3 12a 修订第 7 条)、但不属于任何登录账号的在线库:不登录时宿主 get 回 fallback,渲染层开 lastVault
const SAVED_ONLINE = { kind: 'online', account: 'ab'.repeat(32), libraryId: 'vault-lab:Amadeus/Lab/', vaultId: 'vault-lab', prefix: 'Amadeus/Lab/', name: 'Lab' }

async function segmentA() {
  console.log('— 段 A:盘上有 activeVault、不登录 → 回落本机库,插件数据按本机库')
  await withApp((A) => ({ lastVault: A, localVault: A, lastPage: '日记.md', activeVault: SAVED_ONLINE }), async ({ win, app, A, home, readCfg }) => {
    const shell = await win.evaluate(() => ({ local: !!window.amadeusLocal, shell: !!window.amadeus && window.amadeus !== window.amadeusLocal }))
    const probe = { folder: 'Probe', result: [{ path: 'Probe/Note.md', title: 'Note', fm: {} }] }
    const target = await app.browserWindow(win)
    await target.evaluate((w, fixture) => {
      const wc = w.webContents
      const calls = []
      w.__vaultMenuForwardCalls = calls
      wc.ipc.handle('vault:page-props', (_event, folder) => { calls.push(folder); return fixture })
    }, probe.result)
    let answer, calls
    try { answer = await win.evaluate((folder) => window.amadeus.listPageProps(folder), probe.folder) }
    finally {
      calls = await target.evaluate((w) => {
        w.webContents.ipc.removeHandler('vault:page-props')
        const captured = w.__vaultMenuForwardCalls
        delete w.__vaultMenuForwardCalls
        return captured
      })
    }
    check(shell.local && shell.shell && forwardingMatches(calls, answer, probe), 'A: 转发壳向本机桥传一次正确参数并返回原结果')
    // window.amadeus 这个键的属性跟 contextBridge 暴露的键一样(只读 / 删不掉 / 可枚举),换成壳以后插件改不了、删不掉它
    const keys = await win.evaluate(() => {
      const f = (k) => { const d = Object.getOwnPropertyDescriptor(window, k); return d ? { w: !!d.writable, c: !!d.configurable, e: !!d.enumerable } : null }
      return { local: f('amadeusLocal'), shell: f('amadeus'), frozen: Object.isFrozen(window.amadeusLocal) }
    })
    check(!!keys.local && JSON.stringify(keys.shell) === JSON.stringify(keys.local), 'A: window.amadeus 键的属性同 contextBridge 暴露的键', JSON.stringify(keys))
    const foot = (await win.locator('.amx-tree .t2s-foot button[aria-haspopup="menu"]').textContent())?.trim()
    check(/Amadeus/.test(foot ?? ''), 'A: 打开的是本机库 Amadeus', foot)
    check(await win.$$eval('.amx-tree .t2s-srow[data-sel-id="日记.md"]', (e) => e.length) === 1, 'A: 树里是本机库的笔记')
    const read = await win.evaluate(() => window.amadeus.activeVaultGet().then((r) => r, (e) => ({ error: String(e?.message ?? e) })))
    check(read?.ref === null && read?.fallback?.reason === 'account' && read?.fallback?.name === 'Lab', 'A: 宿主读到在线库但账号对不上 → fallback(经转发壳)', JSON.stringify(read))
    let cfg = readCfg()
    check(JSON.stringify(cfg.activeVault) === JSON.stringify(SAVED_ONLINE), 'A: 盘上的 activeVault 还在(回落不清)', JSON.stringify(cfg.activeVault))
    check(cfg.lastVault === A && fs.statSync(cfg.lastVault).isDirectory(), 'A: lastVault 是本机库的真目录', cfg.lastVault)
    // 插件数据:请求里的 vault 用主进程挂着的根本身(macOS 临时目录有 /var 与 /private/var 两种写法,别用脚本里的 A)
    const ps = await win.evaluate(async () => {
      const root = (await window.amadeus.restoreVault(true))?.root
      const id = 'vaultmenu-probe'
      const out = { root }
      const t = async (k, f) => { try { out[k] = await f() } catch (e) { out[k] = { error: String(e?.message ?? e) } } }
      await t('write', () => window.amadeus.pluginStorage({ id, vault: root, op: 'write', path: 'probe.txt', data: 'ok' }).then(() => true))
      await t('read', () => window.amadeus.pluginStorage({ id, vault: root, op: 'readText', path: 'probe.txt' }))
      await t('hostPath', () => window.amadeus.pluginStorage({ id, vault: root, op: 'hostPath', path: 'probe.txt' }))
      await t('appHostPath', () => window.amadeus.pluginStorage({ id, op: 'hostPath', path: 'probe.txt' }))
      return out
    })
    check(ps.write === true && ps.read === 'ok', 'A: 插件数据的库那一层能写能读(按本机库)', JSON.stringify({ write: ps.write, read: ps.read }))
    const hp = typeof ps.hostPath === 'string' ? ps.hostPath : ''
    check(!!hp && path.isAbsolute(hp) && (hp.startsWith(fs.realpathSync(home)) || hp.startsWith(home)), 'A: 库那一层的 hostPath 给本机绝对路径', JSON.stringify(ps.hostPath))
    check(!!hp && /[\\/]vaults[\\/][0-9a-f]{16}[\\/]probe\.txt$/.test(hp) && fs.existsSync(hp) && fs.readFileSync(hp, 'utf8') === 'ok', 'A: 那个路径上就是刚写的文件', hp)
    check(typeof ps.appHostPath === 'string' && path.isAbsolute(ps.appHostPath), 'A: 跟应用那一层的 hostPath 照旧', JSON.stringify(ps.appHostPath))
    // 新接缝接上了、且这一包不改任何东西:主窗报 null 收下;按需迁移要主窗报过 online-capable,配置一字不动
    const before = JSON.stringify(readCfg())
    const wired = await win.evaluate(async () => {
      const r = {}
      try { r.opened = (await window.amadeusLocal.onlineOpened(null)) ?? 'ok' } catch (e) { r.opened = { error: String(e?.message ?? e) } }
      try { r.migrate = await window.amadeus.activeVaultMigrate() } catch (e) { r.migrate = { error: String(e?.message ?? e) } }
      return r
    })
    // 这个实例没有 Extend 的代发通道、主窗没报 online-capable:migrate 由宿主拒(renderer_unsupported),不迁不写
    check(wired.opened === 'ok' && /renderer_unsupported/.test(String(wired.migrate?.error)) && JSON.stringify(readCfg()) === before, 'A: online-opened / migrate 通道在;没有代发通道时 migrate 被宿主拒、什么都不改', JSON.stringify(wired))
    // 在线库代发通道的推送口(window.tangu.onCloudVaultEvent):Extend 注册了代发通道才有这个键;有的话主进程 send 的那一包原样到订阅者
    const relay = await win.evaluate(() => {
      if (typeof window.tangu?.onCloudVaultEvent !== 'function') return { present: false }
      window.__cvPushes = []
      window.__cvOff = window.tangu.onCloudVaultEvent((p) => window.__cvPushes.push(p))
      return { present: true, off: typeof window.__cvOff === 'function' }
    })
    if (!relay.present) console.log('     (这个实例没有 Extend 的代发通道:onCloudVaultEvent 不在,跳过推送那一步)')
    else {
      const push = { subscriptionId: 's-1', event: { type: 'change', data: { path: 'a.md', extra: [1, { x: null }] } } }
      check(relay.off, 'A: onCloudVaultEvent 回取消函数')
      await app.evaluate(({ BrowserWindow }, p) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('cloudvault:event', p) }, push)
      await win.waitForTimeout(300)
      const got = await win.evaluate(() => { window.__cvOff(); return window.__cvPushes })
      check(JSON.stringify(got) === JSON.stringify([push]), 'A: cloudvault:event 原样转发给订阅者', JSON.stringify(got))
    }
    // 切走再切回:切本机库同一次落盘清掉 activeVault,lastVault 始终是真目录
    const sw = await win.evaluate(async (a) => {
      try { await window.amadeus.createVault('工作'); return { ok: true, back: (await window.amadeus.switchVault(a))?.root ?? null } } catch (e) { return { error: String(e?.message ?? e) } }
    }, ps.root)
    cfg = readCfg()
    check(sw.ok && !('activeVault' in cfg), 'A: 切到「工作」再切回 → activeVault 清掉', JSON.stringify({ sw, activeVault: cfg.activeVault }))
    check(cfg.lastVault === ps.root || cfg.lastVault === A, 'A: 切回后 lastVault = 本机库', cfg.lastVault)
  })
}

// 截断的 JSON:内容确定坏了(解析不了)
const BROKEN = '{"lastVault": "/tmp/somewhere", "localVault'

async function segmentB() {
  console.log('— 段 B①:配置内容坏了 → 原样挪成 .corrupt-*、从空配置起')
  await withApp(() => BROKEN, async ({ win, A, workspace, cfgFiles }) => {
    const moved = []
    for (const f of cfgFiles) for (const n of fs.readdirSync(path.dirname(f))) {
      if (n.startsWith(`${path.basename(f)}.corrupt-`)) moved.push({ f, n, body: fs.readFileSync(path.join(path.dirname(f), n), 'utf8') })
    }
    check(moved.length >= 1, 'B①: 用到的那份配置挪成了 <原文件名>.corrupt-*', JSON.stringify(moved.map((m) => m.n)))
    check(moved.length >= 1 && moved.every((m) => m.body === BROKEN), 'B①: 挪走的文件逐字节就是原来的坏内容')
    const live = moved.map((m) => { try { return JSON.parse(fs.readFileSync(m.f, 'utf8')) } catch { return null } })
    check(moved.length >= 1 && live.every((v) => v && typeof v === 'object'), 'B①: 原位置现在是一份能解析的新配置', JSON.stringify(live))
    const root = await win.evaluate(() => window.amadeus.restoreVault(true).then((r) => r?.root ?? null, (e) => ({ error: String(e?.message ?? e) })))
    const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }
    check(typeof root === 'string' && fs.statSync(root).isDirectory() && real(root).startsWith(real(workspace)), 'B①: 开的是新建的默认库(真目录),不是读不出来的那份', JSON.stringify(root))
    check(typeof root === 'string' && real(root) !== real(A), 'B①: 没把种子里的库当成 lastVault', JSON.stringify(root))
  })

  console.log('— 段 B②:配置 I/O 读不了 → 宿主拒绝,不挪不写')
  const seeded = JSON.stringify({ lastVault: '/tmp/forsion-vaultmenu-unreadable', localVault: '/tmp/forsion-vaultmenu-unreadable' })
  const sid = process.platform === 'win32'
    ? execFileSync(`${process.env.SystemRoot}\\System32\\whoami.exe`, ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).match(/\bS-1-[\d-]+\b/)?.[0] : null
  if (process.platform === 'win32' && !sid) throw new Error('Could not determine the Windows test account SID')
  const protect = (file, deny) => {
    if (sid) execFileSync('icacls.exe', [file, deny ? '/deny' : '/remove:d', deny ? `*${sid}:(RD)` : `*${sid}`])
    else fs.chmodSync(file, deny ? 0o000 : 0o600)
  }
  let before = []
  await withApp(() => seeded, async ({ win, cfgFiles }) => {
    const r = await win.evaluate(() => (window.amadeus?.restoreVault ? window.amadeus.restoreVault(true).then(() => 'ok', (e) => String(e?.message ?? e)) : 'no-bridge'))
    check(/amadeus-config-unreadable|EACCES|permission/i.test(String(r)), 'B②: restoreVault 拒绝(读不了配置)', String(r))
    for (const f of cfgFiles) protect(f, false)
    const after = cfgFiles.map((f) => fs.readFileSync(f, 'utf8'))
    check(after.every((body, i) => body === before[i]), 'B②: 四份配置逐字节没变(没被盖)')
    const stray = cfgFiles.flatMap((f) => fs.readdirSync(path.dirname(f)).filter((n) => n.startsWith(`${path.basename(f)}.corrupt-`)))
    check(stray.length === 0, 'B②: 读不了的不当内容坏了挪走', JSON.stringify(stray))
  }, {
    noTree: true,
    prep: (files) => {
      before = files.map((f) => fs.readFileSync(f, 'utf8'))
      for (const f of files) {
        protect(f, true)
        if (sid) {
          require('node:assert/strict').throws(() => fs.readFileSync(f), { code: /^(EACCES|EPERM)$/ })
          // A bad implementation must still be capable of moving the original aside.
          const probe = `${f}.acl-probe`
          fs.renameSync(f, probe)
          fs.renameSync(probe, f)
        }
      }
    },
    cleanup: (files) => { for (const f of files) { try { protect(f, false) } catch {} } },
  })
}

async function runVaultMenuMode(cutover, segments) {
  if (cutover) return segments.walkthrough(true)
  await segments.a()
  await segments.b()
  await segments.walkthrough(false)
}
async function main() {
  await runVaultMenuMode(landingCutover, { a: segmentA, b: segmentB, walkthrough })
  console.log(failed ? `\n${failed} 项没过` : '\n全部通过', '截图:', SHOTS)
  process.exit(failed ? 1 : 0)
}

const CUTOVER_READY = '.amx-tree .t2s-foot button[aria-haspopup="menu"]:visible'
const CUTOVER_CLOUD_TEXT = '# Downloaded online edit\n'
const CUTOVER_STALE_TEXT = '# Older on-disk content\n'
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

async function captureVaultMenuShot(win, file) {
  await win.waitForTimeout(350)
  // The startup splash can still cover an already-mounted result after a reload.
  await win.locator('#tangu-splash').waitFor({ state: 'hidden', timeout: 30_000 })
  await win.screenshot({ path: file })
}

async function waitForCutoverMenu(app, win) {
  await win.waitForSelector('#root', { state: 'attached', timeout: 30_000 })
  const version = await app.evaluate(({ app }) => app.getVersion())
  // Seed the onboarding markers and open the notes space on reload in this fixture.
  const seeded = await win.evaluate((appVersion) => {
    // The preload only exposes backendStatus in builds with an agent backend, which cannot seal.
    if (typeof window.tangu?.backendStatus === 'function') return false
    localStorage.setItem('forsion_tangu_onboarding_done', '1')
    localStorage.setItem('forsion_tangu_onboarding_version', appVersion)
    localStorage.setItem('forsion_default_space', 'amadeus')
    return true
  }, version)
  if (!seeded) throw new Error('F5 requires an Amadeus build without the agent backend. Run npm run build:amadeus first.')
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.locator(CUTOVER_READY).waitFor({ timeout: 30_000 })
}

async function expectCutoverMismatch(win) {
  const result = win.locator('[data-online-landing-result]').first()
  await result.waitFor({ timeout: 30_000 })
  const review = await result.textContent()
  if (!review?.includes('Welcome.md')) throw new Error('F5 expected Welcome.md in the landing result, received: ' + review)
}

function installVaultMenuFixture(app, options) {
  return app.evaluate(
    ({ ipcMain, BrowserWindow }, { notes, work, reading, accountNamespace, cutover }) => {
      const cloud = { id: 'cloud-notes', vaultId: 'cloud-notes', name: 'Notes', kind: 'own', prefix: 'Amadeus/', files: 312, bytes: 1_800_000_000, devices: [{ deviceId: 'desk-a', name: 'Desk A' }] }
      const bound = { id: 'cloud-work', vaultId: 'cloud-work', name: '工作', kind: 'own', prefix: 'Amadeus/', files: 8, bytes: 8000, devices: [] }
      const sameName = { id: 'cloud-reading', vaultId: 'cloud-reading', name: 'Reading', kind: 'own', prefix: 'Amadeus/', files: 4, bytes: 9000, devices: [] }
      const fallback = { id: 'default', vaultId: 'default', name: 'My Vault', kind: 'default', prefix: 'Amadeus/', files: 50, bytes: 5000, devices: [] }
      const binding = {
        id: 'work-binding', root: work, name: '工作', role: 'primary', enabled: true, state: 'active', paused: false,
        target: { kind: 'penzor', vaultId: bound.id, vaultName: bound.name, placement: 'own', prefix: bound.prefix },
        scope: { mode: 'all' }, status: { pendingChanges: 2, deletesPending: 0, failures: 0, held: 1 },
      }
      const status = { version: 2, mode: 'full', device: { id: 'desk-b', name: 'Desk B' }, bindings: [binding] }
      const data = {
        ...status, cadence: { kind: 'manual' }, localVaults: [{ root: notes, name: 'Amadeus' }, { root: work, name: '工作' },
          ...(reading ? [{ root: reading, name: 'Reading', libraryId: sameName.id }] : [])],
        cloudVaults: null, serverCaps: { vaults: true, realMove: false }, sealed: { agents: true, plugins: true }, takeover: [], recoveryCount: 0,
      }
      const fixture = globalThis.__vaultMenuLanding = { status, data, cloud, binding, allowStop: false, receipt: null, runCount: 0 }
      let reportedOnline = false
      ipcMain.on('amadeus:online-capable', () => { reportedOnline = true })
      const replies = {
        'vaultsync:get': () => ({ ...data, onlineCapable: reportedOnline }),
        'vaultsync:status': () => ({ mode: status.mode, bindings: status.bindings.map(({ generation, ...row }) => row) }),
        'vaultsync:libraries': () => ({ list: { libraries: [cloud, bound, sameName, fallback], generatedAt: new Date().toISOString() }, fetchedAt: Date.now(), stale: false }),
        'vaultsync:resolveName': () => ({ candidates: [] }),
        'vaultsync:downloadCheck': ({ parent }) => ({ ok: true, root: parent + '/Notes', name: 'Notes', kind: 'own', files: cloud.files, bytes: cloud.bytes, freeBytes: 46_000_000_000, state: 'new' }),
        'vaultsync:download': () => ({ ok: true, bindingId: 'downloaded-notes' }),
        'vaultsync:create': () => ({ ok: false, error: 'offline' }),
        'vaultsync:unbind': ({ bindingId }) => {
          if (!fixture.allowStop) return { ok: false, error: 'pending', pending: 2, held: 1, failures: 0 }
          const found = status.bindings.findIndex((b) => b.id === bindingId)
          if (found < 0) return { ok: false, error: 'binding_not_found' }
          const [removed] = status.bindings.splice(found, 1)
          return { root: removed.root }
        },
        'vaultsync:run': ({ bindingId } = {}) => {
          if (bindingId !== 'downloaded-notes') return
          const selected = status.bindings.find((b) => b.id === bindingId)
          if (!selected || selected.status.phase !== 'idle') return
          selected.status.phase = 'checking'
          // Extend acknowledges first, opens a round after refresh, then publishes it at completion.
          setTimeout(() => {
            const startedAt = Date.now()
            selected.status.phase = 'transferring'
            setTimeout(() => {
              const endedAt = Date.now()
              selected.lastRound = { startedAt, endedAt, completed: true, failures: 0, skipped: 0, held: 0 }
              selected.status.phase = 'idle'
              selected.status.lastSyncAt = endedAt
              fixture.runCount++
            }, 1_050)
          }, 5)
        },
      }
      const generation = 'fixture.1'
      const libraries = [cloud, bound, sameName, fallback]
      const relay = {
        'cloudvault:fetch': (_event, method, requestPath, init) => {
          // Extend src/desktop/cloudVault/relay.ts clientOf accepts an omitted or valid client id.
          if (init?.client !== undefined && (typeof init.client !== 'string' || !/^[A-Za-z0-9._:-]{1,64}$/.test(init.client) || /^desk-/i.test(init.client) || init.client.toLowerCase() === 'agent')) {
            return { status: 0, json: null, headers: {}, accountGeneration: generation, error: 'bad_client' }
          }
          if (method !== 'GET' && init.accountGeneration !== generation) return { status: 409, json: { code: 'ACCOUNT_CHANGED' }, headers: {}, accountGeneration: generation }
          const note = { id: 'page1', path: 'Welcome.md', kind: 'page', content: '# Online fixture\n', seq: 1, hash: 'fixture' }
          const body = requestPath === '/amadeus/libraries' ? { libraries }
            : requestPath.endsWith('/tree') ? { pages: [note.path], folders: [], files: [], seq: 1 }
            : requestPath.endsWith('/file') && init?.query?.path === note.path ? note : null
          return { status: body ? 200 : 404, json: body, headers: {}, accountGeneration: generation }
        },
        'cloudvault:upload': () => ({ status: 200, json: {}, headers: {}, accountGeneration: generation }),
        'cloudvault:asset-url': () => ({ ok: true, url: 'https://example.invalid/api/amadeus/vaults/cloud-notes/asset?ref=Amadeus&at=fixture', expiresAt: Date.now() + 60_000, accountGeneration: generation }),
        'cloudvault:events:open': () => ({ ok: true, state: 'open', subscriptionId: 'fixture-sub', accountGeneration: generation }),
        'cloudvault:events:close': () => ({ ok: true }),
      }
      ipcMain.removeAllListeners('cloud:present')
      ipcMain.on('cloud:present', (e) => { e.returnValue = ['auth:status', 'vaultsync:openOnline', ...Object.keys(replies), ...Object.keys(relay)] })
      for (const [channel, handler] of Object.entries(relay)) {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, handler)
      }
      const setChannel = 'amadeus:active-vault:set'
      const setActive = ipcMain._invokeHandlers.get(setChannel)
      const opens = new Map()
      ipcMain._invokeHandlers.set(setChannel, async (event, ref, id) => {
        const finish = opens.get(id)
        try {
          const result = await setActive(event, ref, id)
          finish?.({ ok: true })
          return result
        } catch (error) {
          finish?.({ ok: false, error: 'switch_failed' })
          throw error
        }
      })
      const sealChannel = 'amadeus:landing-seal'
      const sealLanding = ipcMain._invokeHandlers.get(sealChannel)
      ipcMain._invokeHandlers.set(sealChannel, async (event, ref) => {
        const sealed = await sealLanding(event, ref)
        return sealed && fixture.receipt ? { ...sealed, receipts: [fixture.receipt] } : sealed
      })
      if (cutover) {
        // Binding replies in this harness are fixtures. The true Extend handler captured by the
        // host is covered by the guard unit cases; this adapter substitutes only the binding decision.
        const localSwitch = ipcMain._invokeHandlers.get('vaults:switch')
        ipcMain._invokeHandlers.set('vaults:switch', (event, root, proof) => {
          if (!proof) return localSwitch(event, root)
          const target = status.bindings.find((b) => b.id === proof.binding?.id)
          if (!target || target.root !== root || target.root !== proof.binding.root ||
            target.generation !== proof.binding.generation || target.target.vaultId !== proof.ref?.vaultId) throw new Error('vault-scope-changed')
          return localSwitch(event, root)
        })
      }
      ipcMain.removeHandler('vaultsync:openOnline')
      ipcMain.handle('vaultsync:openOnline', (_event, { libraryId }) => {
        const chosen = libraries.find((lib) => lib.id === libraryId)
        if (!reportedOnline || !chosen) return { ok: false, error: 'renderer_unsupported' }
        const target = BrowserWindow.getAllWindows().find((w) => !new URL(w.webContents.getURL()).searchParams.has('window'))
        if (!target) return { ok: false, error: 'no_main_window' }
        const requestId = 'fixture-open-' + Math.random()
        return new Promise((resolve) => {
          const timeout = setTimeout(() => {
            opens.delete(requestId)
            resolve({ ok: false, error: 'switch_timeout' })
          }, 5000)
          opens.set(requestId, (result) => { clearTimeout(timeout); opens.delete(requestId); resolve(result) })
          target.webContents.send('amadeus:open-online', {
            requestId, ref: { kind: 'online', account: accountNamespace, libraryId, vaultId: chosen.vaultId, prefix: chosen.prefix, name: chosen.name },
          })
        })
      })
      ipcMain.removeHandler('auth:status')
      ipcMain.handle('auth:status', () => ({ loggedIn: true, accountId: 'fixture', cloudUrl: 'http://127.0.0.1:1', username: 'fixture' }))
      for (const [channel, reply] of Object.entries(replies)) {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, async (_event, arg) => ({ ok: true, value: await reply(arg) }))
      }
    }, options,
  )
}

function seedCutoverBinding(_electron, { downloaded, digest }) {
  const f = globalThis.__vaultMenuLanding
  const at = Date.now()
  const bindingId = 'downloaded-notes'
  f.receipt = { path: 'Welcome.md', fileId: 'fixture-file', seq: 2, hash: digest }
  f.status.bindings.push({
    id: bindingId, root: downloaded, name: f.cloud.name, generation: 1,
    enabled: true, paused: false, role: 'primary', state: 'active', scope: { mode: 'all' },
    target: { kind: 'penzor', vaultId: f.cloud.vaultId, vaultName: null, placement: 'own', prefix: f.cloud.prefix },
    status: { phase: 'idle', lastSyncAt: at, held: 0, pendingChanges: 0, deletesPending: 0, failures: 0 },
    lastRound: { startedAt: at, endedAt: at, completed: true, failures: 0, skipped: 0, held: 0 },
  })
  f.data.localVaults.push({ root: downloaded, name: f.cloud.name, bindingId, libraryId: f.cloud.id })
}

async function walkthrough(cutover) {
  console.log(cutover ? '— F5 前置:本机智库与云端代发夹具' : '— 菜单走查:老配置起步')
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-vaultmenu-')))
  const A = path.join(home, 'Forsion', 'Amadeus')
  put(path.join(A, '日记.md'), '上午把周报发出去。\n')
  put(path.join(A, '项目/路线图.md'), '## 本季度\n\n多设备同步体验\n')
  const ud = path.join(home, 'userdata')
  const cfgFiles = []
  for (const d of [ud, `${ud}-dev`]) for (const f of ['amadeus-config.json', 'amadeus-config.dev.json']) {
    cfgFiles.push(path.join(d, f)); put(path.join(d, f), { lastVault: A, localVault: A, lastPage: '项目/路线图.md' })
  }
  const readCfg = () => cfgFiles.map((f) => { try { return { f, mtime: fs.statSync(f).mtimeMs, v: JSON.parse(fs.readFileSync(f, 'utf8')) } } catch { return null } })
    .filter(Boolean).sort((a, b) => b.mtime - a.mtime)[0].v // 应用写的是其中一份(dev / 正式),取最新那份
  // 工作区显式给临时目录:不继承外面的 FORSION_WORKSPACE_DIR,收尾只删自己建的(Codex 评审:继承了会删掉真实工作区)
  const workspace = `${home}-workspace`
  const env = { ...process.env, TANGU_HOME: home, FORSION_WORKSPACE_DIR: workspace, TANGU_BACKEND_URL: 'http://127.0.0.1:1', TANGU_HARNESS_QUIET: '1' }
  const B = path.join(workspace, 'Vaults', '工作')
  const app = await electron.launch({ args: [`--user-data-dir=${ud}`, '--lang=zh-CN', DESK], cwd: DESK, env })
  try {
    const win = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }, s) => { BrowserWindow.getAllWindows()[0].setContentSize(s.W, s.H) }, { W, H })
    if (cutover) {
      await waitForCutoverMenu(app, win)
    } else {
      await win.waitForSelector('#root', { timeout: 30_000 }); await win.waitForTimeout(2500)
      for (const label of ['跳过引导', 'Skip']) { const b = win.locator(`text=${label}`).first(); if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break } }
      await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
      await win.evaluate(`localStorage.setItem('forsion_default_space', 'amadeus')`)
      await win.reload({ waitUntil: 'domcontentloaded' }); await win.waitForSelector('.amx-tree .t2s-scroll', { timeout: 30_000 }); await win.waitForTimeout(2000)
    }

    const footBtn = win.locator('.amx-tree .t2s-foot button[aria-haspopup="menu"]')
    const footText = async () => (await footBtn.textContent())?.trim()
    const rows = () => win.$$eval('.ctx-menu [role="menuitemradio"]', (els) => els.map((e) => ({ name: e.getAttribute('aria-label'), on: e.getAttribute('aria-checked') === 'true' })))
    const openMenu = async () => { await footBtn.click(); await win.waitForSelector('.ctx-menu [role="menuitemradio"]', { timeout: 5000 }) }
    const closeMenu = async () => { await win.keyboard.press('Escape'); await win.waitForTimeout(250) }
    const setMode = (m) => win.evaluate((mode) => { const r = document.documentElement; r.dataset.mode = mode; r.classList.toggle('dark', mode === 'dark') }, m)
    const shot = async (name) => {
      const p = path.join(SHOTS, `${name}.png`)
      await captureVaultMenuShot(win, p)
      console.log('shot', p)
    }
    const bodyHas = (s) => win.evaluate((t) => document.body.innerText.includes(t), s)

    let cfg
    if (!cutover) {
      check(await footBtn.count() === 1, '底部是智库菜单按钮')
      check(/Amadeus/.test(await footText()), '按钮写当前库名', await footText())
      await openMenu()
      let r = await rows()
      check(r.length === 1 && r[0].name === 'Amadeus' && r[0].on, '老配置:清单只有当前库且打勾', JSON.stringify(r))
      await shot('menu-light'); await setMode('dark'); await shot('menu-dark'); await setMode('light')
      await closeMenu()

      await openMenu()
      await win.click('.ctx-menu [role="menuitemradio"][aria-label="Amadeus"]', { button: 'right' })
      await win.waitForSelector('.ctx-menu button[aria-label="从清单移除"]', { timeout: 5000 })
      check(await win.$eval('.ctx-menu button[aria-label="从清单移除"]', (b) => b.disabled), '当前 / 同步库「从清单移除」置灰')
      await closeMenu()

      await win.click('.amx-tree .t2s-srow[data-sel-id="日记.md"]'); await win.waitForTimeout(1200)
      check(await bodyHas('上午把周报发出去'), '在原库打开「日记」')

      await openMenu()
      await win.click('.ctx-menu button[aria-label="新建智库…"]')
      await win.waitForSelector('.dialog-input', { timeout: 5000 })
      await win.fill('.dialog-input', '工作'); await win.keyboard.press('Enter')
      await win.waitForFunction(() => /工作/.test(document.querySelector('.amx-tree .t2s-foot button[aria-haspopup="menu"]')?.textContent ?? ''), null, { timeout: 10_000 }).catch(() => {})
      check(/工作/.test(await footText()), '新建后切到「工作」', await footText())
      check(fs.existsSync(B), '文件夹建在 <工作区>/Vaults/工作', B)
      check(!(await bodyHas('上午把周报发出去')) && await win.$$eval('.amx-tree .t2s-srow', (e) => e.length) === 0, '新库树为空、旧库笔记不残留')
      cfg = readCfg()
      check(cfg.syncVault === A, '同步库钉在第一个库', cfg.syncVault)
      check(cfg.localVault === B && cfg.lastVault === B, 'localVault / lastVault 跟着切(Tangu 读 lastVault)', `${cfg.localVault} | ${cfg.lastVault}`)
      check(JSON.stringify((cfg.vaults ?? []).map((v) => v.root)) === JSON.stringify([A, B]), '两库都进清单', JSON.stringify(cfg.vaults))
      check(cfg.vaults?.find((entry) => entry.root === A)?.lastPage === '日记.md', '离开的库记下末次页', cfg.vaults?.find((entry) => entry.root === A)?.lastPage)

      await openMenu()
      r = await rows()
      check(r.length === 2 && r.find((x) => x.name === '工作')?.on && !r.find((x) => x.name === 'Amadeus')?.on, '菜单两行,勾在「工作」', JSON.stringify(r))
      await shot('menu-two')
      await win.click('.ctx-menu [role="menuitemradio"][aria-label="Amadeus"]')
      await win.waitForFunction(() => /Amadeus/.test(document.querySelector('.amx-tree .t2s-foot button[aria-haspopup="menu"]')?.textContent ?? ''), null, { timeout: 10_000 }).catch(() => {})
      await win.waitForTimeout(1500)
      check(/Amadeus/.test(await footText()), '切回 Amadeus', await footText())
      check(await bodyHas('上午把周报发出去'), '切回后落在离开前那篇(日记)')
      cfg = readCfg()
      check(cfg.lastVault === A && cfg.syncVault === A, '切回后 lastVault = 原库、同步库不动', `${cfg.lastVault} | ${cfg.syncVault}`)
      await shot('back')
    }

    // Keep the real window, preload, host registry and settings handoff. Only the Extend replies are fixture data.
    fs.mkdirSync(path.join(workspace, 'Vaults'), { recursive: true })
    const reading = cutover ? null : await win.evaluate(() => window.amadeus.vaultCreate({ name: 'Reading', existing: 'refuse' }))
    if (!cutover) await win.evaluate(() => localStorage.setItem('forsion.sync.decided.fixture', '1'))
    await installVaultMenuFixture(app, { notes: A, work: B, reading: reading?.root, cutover, accountNamespace: sha256('http://127.0.0.1:1::vault-menu-fixture') })
    const fixtureToken = 'header.' + Buffer.from(JSON.stringify({ userId: 'vault-menu-fixture' })).toString('base64url') + '.signature'
    put(path.join(home, 'auth.json'), { cloudUrl: 'http://127.0.0.1:1', token: fixtureToken })
    await win.reload({ waitUntil: 'domcontentloaded' })
    if (cutover) await win.locator(CUTOVER_READY).waitFor({ timeout: 30_000 })
    else await win.waitForSelector('.amx-tree .t2s-scroll', { timeout: 30_000 })
    const shotsFor = async (name) => {
      await setMode('light'); await shot(`${name}-light`)
      await setMode('dark'); await shot(`${name}-dark`)
      await setMode('light')
    }
    if (cutover) {
      console.log('— 段 F5:核对未过 → 说明条第二行 → 重试后切到已登记本机根')
      const downloaded = await win.evaluate(async () =>
        (await window.amadeus.vaultCreate({ name: 'Notes', existing: 'refuse' })).root)
      await win.waitForFunction(async () => {
        const reply = await window.tangu?.cloudInvoke?.('vaultsync:get')
        return reply?.value?.onlineCapable === true
      })
      const opened = await win.evaluate(() => window.tangu.cloudInvoke('vaultsync:openOnline', { libraryId: 'cloud-notes' }))
      check(opened?.ok === true, 'F5: 夹具在线库已打开')
      await win.locator('[data-online-vault-notice]').first().waitFor()
      const file = path.join(downloaded, 'Welcome.md')
      put(file, CUTOVER_STALE_TEXT)
      await app.evaluate(seedCutoverBinding, { downloaded, digest: sha256(CUTOVER_CLOUD_TEXT) })
      await win.evaluate(async (root) => {
        await window.amadeus.onlineLandingTrack({ libraryId: 'cloud-notes', bindingId: 'downloaded-notes', root })
        window.dispatchEvent(new Event('focus'))
      }, downloaded)
      await expectCutoverMismatch(win)
      check(readCfg().activeVault?.libraryId === 'cloud-notes' && readCfg().lastVault === A, 'F5: 哈希不符时保持在线和已选根')
      await shotsFor('landing-mismatch')
      put(file, CUTOVER_CLOUD_TEXT)
      await win.getByRole('button', { name: '再核对一次', exact: true }).first().click()
      await win.locator('[data-online-vault-notice]').first().waitFor({ state: 'hidden' })
      check(!readCfg().activeVault && readCfg().localVault === downloaded, 'F5: 哈希相同后通过原切库路径提交本机根')
      check(await app.evaluate(() => globalThis.__vaultMenuLanding.runCount) === 2, 'F5: 每次核对都踢一轮')
      await win.getByText('「Notes」已经落盘到这台，现在打开的是本机那份。', { exact: true }).waitFor()
      check(await bodyHas('「Notes」已经落盘到这台，现在打开的是本机那份。'), 'F5: 出现切到本机的 toast')
      return
    }

    const cancelDialog = async () => {
      await win.keyboard.press('Escape')
      await win.locator('form[data-vault-landing]').waitFor({ state: 'hidden' })
    }
    await openMenu()
    await win.locator('.ctx-vault-menu .ctx-head', { hasText: '云端' }).waitFor()
    await shotsFor('cloud-menu')
    await win.locator('.ctx-menu button[aria-label="Notes"]').click({ button: 'right' })
    await win.getByRole('menuitem', { name: '落盘到这台…', exact: true }).click()
    await win.locator('form[data-vault-landing="download"] button[type="submit"]:enabled').waitFor()
    await shotsFor('download')
    await cancelDialog()

    await openMenu()
    await win.getByRole('menuitemradio', { name: '工作', exact: true }).click({ button: 'right' })
    await win.getByRole('menuitem', { name: '停止落盘（只留云端）', exact: true }).click()
    await win.locator('form[data-vault-landing="stop"]').waitFor()
    await shotsFor('stop-download')
    await cancelDialog()

    await openMenu()
    await win.getByRole('menuitem', { name: '新建智库…', exact: true }).click()
    const newForm = win.locator('form[data-vault-landing="new"]')
    await newForm.locator('.dialog-input').fill('Ideas')
    check(await newForm.getByRole('checkbox').isChecked(), '完整模式新建缺省勾选上传到云端')
    await shotsFor('new-vault')
    await cancelDialog()

    // This fixture has no connected engine to load authInfo during appStore.connect.
    // Deliver the host's auth notification so appStore reads the fixture's auth:status.
    const mainWindow = await app.browserWindow(win)
    await mainWindow.evaluate((w) => w.webContents.send('auth:changed', { loggedIn: true }))
    await win.waitForFunction(() => globalThis.__forsionSyncFocus === 1)
    const settingsWindow = app.waitForEvent('window', { predicate: (w) => w !== win, timeout: 15_000 })
    await win.evaluate(() => window.tangu.openFloatingPanel({
      id: 'settings', builtin: 'settings', title: 'Settings',
      params: { tab: 'sync', nonce: Date.now(), syncFocus: { libraryId: 'cloud-notes', intent: 'download' } },
    }))
    const settings = await settingsWindow
    await settings.locator('[data-ssync-library="cloud-notes"]').waitFor()
    await settings.locator('form[data-vault-landing="download"] button[type="submit"]:enabled').waitFor()
    check(true, '通过 libraryId 落到设置浮窗的云端库行，并打开落盘对话框')
    await settings.getByRole('button', { name: '落盘', exact: true }).click()
    await settings.locator('form[data-vault-landing="download"]').waitFor({ state: 'hidden' })
    const downloaded = path.join(workspace, 'Vaults', 'Notes')
    cfg = readCfg()
    check(fs.existsSync(downloaded) && cfg.vaults?.some((v) => v.root === downloaded) && cfg.localVault === A,
      '设置浮窗经主窗登记新文件夹，当前库不切换')


    console.log('— 段 C:在线打开 → 说明条及底部状态 → 回本机')
    await settings.close()
    await win.evaluate(() => { window.__vaultMenuOldMethod = window.amadeus.listPages })
    const requestsWithAuth = []
    win.on('request', (request) => { if (request.headers().authorization) requestsWithAuth.push(true) })
    await openMenu()
    // 落盘桩只回 bindingId，没在后续状态里发布 Notes 的本机绑定或库映射。
    // 本机目录已登记，台架未模拟首轮完成，所以同名的在线库仍可打开。
    await win.locator('.ctx-vault-menu button[aria-label="Notes"]:has(> svg.lucide-cloud)').click()
    await win.locator('[data-online-vault-notice]').first().waitFor()
    await win.waitForFunction(() => document.querySelector('.amx-tree .amx-online-status')?.textContent === '在线 · 已保存')
    await win.waitForFunction(() => document.querySelector('.amx-editor')?.textContent.includes('Online fixture'))
    check(await bodyHas('Online fixture'), 'C: 说明条出现，打开的是在线笔记')
    check(readCfg().activeVault?.libraryId === 'cloud-notes' && readCfg().lastVault === A, 'C: 在线引用落盘，lastVault 仍指本机目录')
    check(await win.locator('[data-online-vault-notice]').getByRole('button', { name: '落盘到这台…' }).first().isEnabled(), 'C: 说明条可打开落盘对话框')
    check(await win.locator('button[title="共享 / 发布"]').count() === 0, 'C: 在线库隐藏分享入口')
    check(await win.evaluate(async () => {
      try { await window.__vaultMenuOldMethod(); return false }
      catch (e) { return String(e?.message ?? e) === 'vault-scope-changed' }
      finally { delete window.__vaultMenuOldMethod }
    }), 'C: 切库后旧代次的方法调用被拒')
    await shotsFor('online')
    await openMenu()
    await win.getByRole('menuitemradio', { name: 'Amadeus', exact: true }).click()
    await win.locator('[data-online-vault-notice]').first().waitFor({ state: 'hidden' })
    check(!readCfg().activeVault && readCfg().lastVault === A, 'C: 回本机清除在线引用')
    check(requestsWithAuth.length === 0, 'C: 在线打开期间渲染层网络请求没有 Authorization')
    await shotsFor('online-back-local')



    console.log('— 段 F7:停止当前库的落盘 → 同库在线打开 → 移出清单')
    await app.evaluate(() => {
      const f = globalThis.__vaultMenuLanding
      f.allowStop = true
      f.binding.status = { ...f.binding.status, phase: 'idle', pendingChanges: 0, held: 0 }
    })
    await openMenu()
    await win.getByRole('menuitemradio', { name: '工作', exact: true }).click()
    await win.waitForFunction(() => document.querySelector('.amx-tree .t2s-foot button[aria-haspopup="menu"]')?.textContent.includes('工作'))
    const keptFile = path.join(B, 'Keep.md')
    put(keptFile, '# Keep this file\n')
    await openMenu()
    await win.getByRole('menuitemradio', { name: '工作', exact: true }).click({ button: 'right' })
    await win.getByRole('menuitem', { name: '停止落盘（只留云端）', exact: true }).click()
    const stop = win.locator('form[data-vault-landing="stop"]')
    await stop.getByRole('button', { name: '停止落盘', exact: true }).click()
    await stop.waitFor({ state: 'hidden' })
    await win.locator('[data-online-vault-notice]').first().waitFor()
    const afterStop = readCfg()
    check(afterStop.activeVault?.libraryId === 'cloud-work' && !afterStop.vaults?.some((v) => v.root === B), 'F7: 同库在线着，原根已移出清单')
    check(fs.readFileSync(keptFile, 'utf8') === '# Keep this file\n', 'F7: 原文件逐字节保留')
  } finally {
    await app.close().catch(() => {})
    for (const d of [home, workspace]) fs.rmSync(d, { recursive: true, force: true })
  }
}
function forwardingMatches(calls, answer, probe) {
  return Array.isArray(calls) && calls.length === 1 && calls[0] === probe.folder &&
    JSON.stringify(answer) === JSON.stringify(probe.result)
}
if (selfCheck) {
  const assert = require('node:assert/strict')
  const probe = { folder: 'Probe', result: [{ path: 'Probe/Note.md' }] }
  assert.equal(forwardingMatches(['Probe'], [{ path: 'Probe/Note.md' }], probe), true)
  assert.equal(forwardingMatches(['Probe', 'Probe'], probe.result, probe), false)
  assert.equal(forwardingMatches(['Other'], probe.result, probe), false)
  assert.equal(forwardingMatches(['Probe'], [], probe), false)
  console.log('ok   vault-menu forwarding assertions (4 checks)')
  ;(async () => {
    for (const [cutover, expected] of [[false, ['A', 'B', 'normal']], [true, ['F5']]]) {
      const steps = []
      await runVaultMenuMode(cutover, {
        a: () => steps.push('A'), b: () => steps.push('B'),
        walkthrough: (onlyF5) => steps.push(onlyF5 ? 'F5' : 'normal'),
      })
      assert.deepEqual(steps, expected)
    }
    assert.equal(CUTOVER_READY, '.amx-tree .t2s-foot button[aria-haspopup="menu"]:visible')
    console.log('ok   vault-menu mode assertions (3 checks)')

    // Exercise the cutover preflight without Electron. Capture the storage visible to the next boot.
    const { runInNewContext } = require('node:vm')
    const version = '2.99.0-beta.4'
    const storage = new Map()
    let bootStorage
    let waitedForMenu = false
    const startupApp = { evaluate: (fn) => fn({ app: { getVersion: () => version } }) }
    const startupWindow = {
      waitForSelector(selector, options) {
        assert.equal(selector, '#root')
        assert.equal(options.state, 'attached', 'the onboarding overlay can hide the shell')
      },
      reload() { bootStorage = new Map(storage) },
      locator(selector) {
        assert.equal(selector, CUTOVER_READY)
        return { waitFor() {
          assert.ok(bootStorage, 'cutover must reload after seeding startup storage')
          assert.equal(bootStorage.get('forsion_tangu_onboarding_done'), '1', 'first-run onboarding must be dismissed before waiting for the menu')
          assert.equal(bootStorage.get('forsion_tangu_onboarding_version'), version, 'update onboarding must be dismissed for the running version')
          assert.equal(bootStorage.get('forsion_default_space'), 'amadeus', 'cutover must boot into the notes space before waiting for the menu')
          waitedForMenu = true
        } }
      },
    }
    const evaluateStartup = (tangu) => (fn, arg) => runInNewContext(`(${fn})(version)`, {
      version: arg, window: { tangu }, localStorage: { setItem: (key, value) => storage.set(key, value) },
    })
    await assert.rejects(waitForCutoverMenu(startupApp, { ...startupWindow, evaluate: evaluateStartup({ backendStatus() {} }) }), /npm run build:amadeus/)
    assert.equal(storage.size, 0)
    assert.equal(bootStorage, undefined)
    await waitForCutoverMenu(startupApp, { ...startupWindow, evaluate: evaluateStartup({}) })
    assert.ok(waitedForMenu, 'cutover must wait for the visible menu after startup')
    console.log('ok   vault-menu cutover startup assertions (Amadeus and agent-backed builds)')

    const reviewWindow = (text) => ({ locator(selector) {
      assert.equal(selector, '[data-online-landing-result]')
      return { first: () => ({ waitFor: () => {}, textContent: () => text }) }
    } })
    await expectCutoverMismatch(reviewWindow('Welcome.md'))
    await assert.rejects(expectCutoverMismatch(reviewWindow('这次还没能核实落盘结果，继续在线打开。')), /received: 这次还没能核实/)
    console.log('ok   vault-menu cutover result assertions (mismatch and unverified)')

    const handlers = new Map()
    const ipcMain = {
      _invokeHandlers: handlers,
      handle: (channel, fn) => handlers.set(channel, fn),
      removeHandler: (channel) => handlers.delete(channel),
      on() {}, removeAllListeners() {},
    }
    let now = 100
    const timers = []
    const context = { electron: { ipcMain }, Date: { now: () => now }, setTimeout: (fn, ms) => timers.push({ fn, ms }) }
    const fixtureApp = { evaluate(fn, input) {
      context.input = input
      return runInNewContext(`(${fn})(electron, input)`, context)
    } }
    const downloaded = '/workspace/Notes'
    const bindingId = 'downloaded-notes'
    const ref = { kind: 'online', account: 'a'.repeat(64), vaultId: 'cloud-notes', libraryId: 'cloud-notes', prefix: 'Amadeus/', name: 'Notes' }
    const digest = sha256(CUTOVER_CLOUD_TEXT)
    let sealId
    let localText = CUTOVER_STALE_TEXT
    let online = true
    let switchCount = 0
    let hashes = 0
    let releases = 0
    // The callbacks installed below are shared with Electron. Here only their host IPC delegates are in memory.
    handlers.set('amadeus:landing-seal', (_event, target) => {
      assert.deepEqual(target, ref)
      assert.ok(online && !sealId)
      const sealedAt = ++now
      sealId = 'seal-' + sealedAt
      return { id: sealId, sealedAt, receipts: [], hidden: [], uncertain: [] }
    })
    handlers.set('amadeus:landing-release', (_event, id) => {
      assert.equal(id, sealId)
      sealId = undefined
      releases++
    })
    handlers.set('vaults:hash-files', (_event, root, paths) => {
      assert.ok(online && sealId)
      assert.equal(root, downloaded)
      assert.deepEqual(paths, ['Welcome.md'])
      hashes++
      return [sha256(localText)]
    })
    handlers.set('vaults:switch', (_event, root) => {
      assert.ok(online && sealId)
      assert.equal(root, downloaded)
      online = false
      switchCount++
      return { root }
    })
    await installVaultMenuFixture(fixtureApp, { notes: '/workspace/Amadeus', work: '/workspace/Work', cutover: true })
    await fixtureApp.evaluate(seedCutoverBinding, { downloaded, digest })
    const invoke = async (channel, ...args) => structuredClone(await handlers.get(channel)({}, ...args))
    const readBinding = async () => {
      const { value: get } = await invoke('vaultsync:get')
      const { value: status } = await invoke('vaultsync:status')
      const binding = get.bindings.find((row) => row.id === bindingId)
      const { generation, ...statusBinding } = binding
      assert.equal(generation, 1)
      assert.deepEqual(status.bindings.find((row) => row.id === bindingId), statusBinding)
      return binding
    }
    assert.deepEqual(await readBinding(), {
      id: bindingId, root: downloaded, name: 'Notes', generation: 1,
      enabled: true, paused: false, role: 'primary', state: 'active', scope: { mode: 'all' },
      target: { kind: 'penzor', vaultId: 'cloud-notes', vaultName: null, placement: 'own', prefix: 'Amadeus/' },
      status: { phase: 'idle', lastSyncAt: 100, held: 0, pendingChanges: 0, deletesPending: 0, failures: 0 },
      lastRound: { startedAt: 100, endedAt: 100, completed: true, failures: 0, skipped: 0, held: 0 },
    })
    assert.deepEqual((await invoke('vaultsync:get')).value.localVaults.find((row) => row.root === downloaded),
      { root: downloaded, name: 'Notes', bindingId, libraryId: 'cloud-notes' })
    const advanceRoundTimer = () => {
      assert.equal(timers.length, 1)
      const { fn, ms } = timers.shift()
      now += ms
      fn()
    }
    const verify = async () => {
      const lastRound = (await readBinding()).lastRound
      const seal = await invoke('amadeus:landing-seal', ref)
      try {
        assert.deepEqual(seal.hidden, [])
        assert.deepEqual(seal.uncertain, [])
        assert.deepEqual(seal.receipts, [{ path: 'Welcome.md', fileId: 'fixture-file', seq: 2, hash: digest }])
        assert.ok(lastRound.endedAt < seal.sealedAt)
        const assertAwaitingRound = async (phase) => {
          const binding = await readBinding()
          assert.equal(binding.status.phase, phase)
          assert.deepEqual(binding.lastRound, lastRound)
          assert.ok(binding.lastRound.startedAt <= seal.sealedAt)
        }
        await assertAwaitingRound('idle')
        assert.deepEqual(await invoke('vaultsync:run', { bindingId }), { ok: true, value: undefined })
        await assertAwaitingRound('checking')
        advanceRoundTimer()
        const startedAt = now
        await assertAwaitingRound('transferring')
        advanceRoundTimer()

        const completed = await readBinding()
        assert.equal(completed.status.phase, 'idle')
        assert.equal(completed.status.lastSyncAt, now)
        assert.ok(seal.sealedAt < completed.lastRound.startedAt && completed.lastRound.startedAt < completed.lastRound.endedAt)
        assert.deepEqual(completed.lastRound, { startedAt, endedAt: now, completed: true, failures: 0, skipped: 0, held: 0 })
        const mismatches = []
        for (const receipt of seal.receipts) {
          const [hash] = await invoke('vaults:hash-files', downloaded, [receipt.path])
          if (hash !== receipt.hash) mismatches.push(receipt.path)
        }
        if (!mismatches.length) {
          assert.deepEqual(await readBinding(), completed)
          const proof = { id: seal.id, ref, binding: { id: bindingId, root: downloaded, generation: completed.generation } }
          assert.deepEqual(await invoke('vaults:switch', downloaded, proof), { root: downloaded })
        }
        return mismatches
      } finally {
        await invoke('amadeus:landing-release', seal.id)
      }
    }
    assert.deepEqual(await verify(), ['Welcome.md'])
    assert.ok(online && !sealId)
    assert.equal(switchCount, 0)
    assert.equal(releases, 1)
    localText = CUTOVER_CLOUD_TEXT
    assert.deepEqual(await verify(), [])
    assert.ok(!online && !sealId)
    assert.equal(switchCount, 1)
    assert.equal(releases, 2)
    assert.equal(hashes, 2)
    assert.equal(context.__vaultMenuLanding.runCount, 2)
    console.log('ok   vault-menu cutover fixture assertions (2 post-seal rounds, hash mismatch, retry, local switch)')

    for (const splash of ['visible', 'hidden', 'absent']) {
      let dismissSplash
      const dismissed = new Promise((resolve) => { dismissSplash = resolve })
      let screenshots = 0
      const capture = captureVaultMenuShot({
        waitForTimeout: () => {},
        locator(selector) {
          assert.equal(selector, '#tangu-splash')
          return { waitFor({ state }) {
            assert.equal(state, 'hidden')
            if (splash === 'visible') return dismissed
          } }
        },
        screenshot() { screenshots++ },
      }, 'fixture.png')
      if (splash === 'visible') {
        await new Promise(setImmediate)
        assert.equal(screenshots, 0, 'the startup splash must disappear before taking the screenshot')
        dismissSplash()
      }
      await capture
      assert.equal(screenshots, 1)
    }
    console.log('ok   vault-menu startup splash assertions (3 cases)')
  })().catch((error) => { console.error(error); process.exitCode = 1 })
} else main().catch((e) => { console.error(e); process.exit(1) })
