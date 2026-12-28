#!/usr/bin/env node
/**
 * 插件包内资产(electron/pluginAssetProtocol.ts,ctx.assets.url)在「打包后的应用」里端到端走一遍。
 *
 * 夹具插件(运行时生成,不入库):只有渲染层(没有主进程半身),main.js 很小;assets/ 下带 ≥2 MB 的 JS 分块、一个小 wasm、一个字体,
 * 包根 SIGNATURE 用一次性 ed25519 密钥签。宿主没有「环境变量多信一把公钥」的口:台架在它自己那份应用副本的主进程包里,
 * 往钉公钥表(pinnedPluginKeys.json 内联进来的 pinnedKeysJson)前面插一条夹具 id + 这把公钥 —— 只进这张表,不进随包清单
 * (builtinBundles.json),所以不播种、不装主进程半身;资产协议验签走的是跟文档插件(docx-reader 等)同一条路
 * (文档插件另在随包清单里,所以还会播种)。
 * 另装一个同一把钥匙签的 asset-fixture-unpinned(表里没有),并带着旧的 FORSION_TEST_PLUGIN_ASSET_KEY 环境变量启动:它必须拿不到资产根、协议 404。
 *
 *   夹具装在商店目录身份下(plugins/market-<UUID>,运行 id ≠ 签过名的包 id asset-fixture),钉公钥表按包 id 认。
 *   ① 冷启动到主界面稳定:协议处理器对夹具零次请求(FORSION_TEST_PLUGIN_ASSET_TRACE=1 → userData/plugin-asset-trace.jsonl;
 *      读不到 / 有坏行算失败,不当零请求),分块 / wasm / 字体都没被取,分块文件没被读
 *      (另用文件 atime 核:启动前把夹具文件的 atime 拨到 1970,启动后看谁被动过;同一仪器在 ② 里自校)。
 *   ② 触发插件的「打开」:分块 / wasm / 字体各取到一次,分块里的函数真执行(返回只有分块里才有的值),
 *      WebAssembly.instantiateStreaming 成功,document.fonts.check 为真。
 *   ②' 改分块一个字节(不重签)再冷启动:启动仍不读分块、资产根照样下发(分块是「延后验」,启动不核);第一次打开时
 *      协议按 sha256 拒(404),import 失败。之后把原字节写回。
 *   ③ 离线:重启应用(全新渲染进程,模块表 / 字体都是空的),session.enableNetworkEmulation({ offline: true }) 后先证外网
 *      fetch 确实失败,再做第一次「打开」,② 的断言全部照过。
 *   反例 A(带主进程半身那一类):在应用副本里把同一个夹具改成「随包、带主进程半身」(随包清单插一条 desktop 条目 + Resources/bundled-plugins
 *   放一份同版本副本,整包重签)再冷启动:播种 / 云端半身装载照旧对全部文件全量哈希,① 的 atime 那条必须红。反例成立 = 前置全成立
 *   + 观测到安装目录里的分块被读;别的原因红不算。跑完复原副本。
 *   反例 B(插件写法):同一夹具换成「启动时就 import 分块」的 main.js(重签)。反例成立 = 前置(打包版、主界面、资产根已下发、trace 可读)全成立,
 *   且观测到分块的 200、渲染层拿到的确是分块里的值;别的原因红不算。① 那套断言的输出原样打印。
 * 这仍不是 CI 出的正式签名安装包:是已装版 .app 的副本换上本检出的 out/、改了钉公钥表、整包 ad-hoc 重签。
 *
 * 打包形态:--app <.app 里的可执行文件>(同 core-tangu-hotupdate.drill.cjs):把那份 .app 拷进临时目录,app.asar 解开后
 * 换上本检出的 desktop/out(先 npx electron-vite build)并插钉公钥那一条。app.isPackaged、asar 外的 resources、CSP 都是打包版的真路径。
 * 要求那份应用的版本与本检出 package.json 的版本一致(依赖清单同一份)。只在 macOS 上跑(CI 上可指向 desktop/dist 下打出的 .app)。
 * 家目录 / userData / appData / 插件目录全在临时目录;mac 带 mock 钥匙串参数。台架要上锁:
 *   node <仓根>/.codex/hooks/devlock.cjs run --vehicle=e2e --what=plugin-assets -- npm run check:pluginassets -- --app /Applications/Forsion.app/Contents/MacOS/Forsion
 * 报告写进 desktop/outputs/plugin-assets-packaged/<本次时间>/report.json,不覆盖上一轮。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash, generateKeyPairSync, sign } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const DESKTOP = path.resolve(__dirname, '..')
const option = (name) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const OUT = path.join(DESKTOP, 'outputs', 'plugin-assets-packaged')
const FIXTURE_ID = 'asset-fixture'
// 商店装的运行 id(目录名):路由用它,钉公钥表按签过名的包 id(FIXTURE_ID)认
const RUNTIME_ID = `market-${require('node:crypto').randomUUID()}`
const UNPINNED_ID = 'asset-fixture-unpinned'
const ASSETS = ['assets/chunk.js', 'assets/add.wasm', 'assets/fixture.woff2']
const SECRET = 'chunk-only-' + createHash('sha256').update(String(Date.now())).digest('hex').slice(0, 12)
const CHUNK_MIN = 2 * 1024 * 1024
// (module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
const WASM = Buffer.from('0061736d0100000001070160027f7f017f030201000707010361646400000a09010700200020016a0b', 'hex')

const results = []
const check = (stage, name, ok, detail = '') => {
  results.push({ stage, name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${stage}] ${name}${detail ? '  | ' + detail : ''}`)
  return !!ok
}

/** 打包形态的可执行文件 + 启动前要插到主进程最前面的那几行(只有 --app 克隆那条能插:dist 产物的 asar 不动)。 */
function packagedApp(temp, profile, appData, publicPem) {
  const src = option('--app')
  if (!src) throw new Error('use --app <Forsion.app/Contents/MacOS/Forsion> (an installed or electron-builder app; it is cloned, never modified)')
  if (process.platform !== 'darwin') throw new Error('--app clones a macOS app')
  const asar = require('@electron/asar')
  const out = path.join(DESKTOP, 'out', 'main', 'main.js')
  if (!fs.existsSync(out)) throw new Error('missing desktop/out (npx electron-vite build first)')
  const sourceApp = path.resolve(src, '../../..')
  const copy = path.join(temp, 'ForsionAssets.app')
  execFileSync('cp', ['-cR', sourceApp, copy])
  const resources = path.join(copy, 'Contents', 'Resources'), appDir = path.join(resources, 'app')
  asar.extractAll(path.join(resources, 'app.asar'), appDir)
  fs.rmSync(path.join(resources, 'app.asar'))
  const appPackage = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'))
  const ours = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'package.json'), 'utf8')).version
  if (appPackage.version !== ours) throw new Error(`installed app is ${appPackage.version}, this checkout is ${ours}: dependencies may differ`)
  fs.rmSync(path.join(appDir, 'out'), { recursive: true })
  fs.cpSync(path.join(DESKTOP, 'out'), path.join(appDir, 'out'), { recursive: true })
  // 钉公钥表只在这份副本里改:夹具 id + 一次性公钥。只进 pinnedPluginKeys 这张表,不进随包清单 → 不播种、不装,只让资产协议认它
  const bundled = path.join(appDir, 'out', 'main', 'main.js')
  const code = fs.readFileSync(bundled, 'utf8')
  const anchor = once(code, PINNED_ANCHOR)
  fs.writeFileSync(bundled, code.replace(anchor, anchor + JSON.stringify({ id: FIXTURE_ID, signingKey: publicPem }) + ','))
  // 打包版 Electron 不认 -r 预加载:主进程最前面改 home / appData(同 core-tangu-hotupdate.drill.cjs)
  const mainFile = path.resolve(appDir, appPackage.main)
  fs.writeFileSync(mainFile, `import { app as __assetsApp } from 'electron';\n__assetsApp.setPath('home', ${JSON.stringify(profile)});\n__assetsApp.setPath('appData', ${JSON.stringify(appData)});\n` + fs.readFileSync(mainFile, 'utf8'))
  // 已装版是 Developer ID 签名 + hardened runtime:换了 Resources 封条就破了,系统在 exec 时把它卡在 dyld 之前再杀掉
  // (12-18 实测:_dyld_start 停 90 秒后 Process failed to launch)。副本去掉来源标记、整包改成 ad-hoc 签名(同 afterPack 的本地包)。
  execFileSync('xattr', ['-cr', copy])
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', copy], { stdio: 'ignore' })
  return { exe: path.join(copy, 'Contents', 'MacOS', path.basename(src)), source: sourceApp, copy, bundled }
}

/** 构建产物里的锚点:必须恰好出现一次(变量名随打包器变,两种写法都认),否则直接报错,不静默跳过。 */
const PINNED_ANCHOR = [/const pinnedKeysJson\d* = \[/, /const pinnedPluginKeys\d* = \[/]
function once(code, patterns) {
  for (const re of patterns) {
    const hits = code.match(new RegExp(re.source, 'g')) || []
    if (hits.length === 1) return hits[0]
    if (hits.length > 1) throw new Error(`anchor ${re} found ${hits.length} times in out/main/main.js`)
  }
  throw new Error(`anchor ${patterns.join(' | ')} not found in out/main/main.js`)
}

/** 反例 A:同一个夹具改成「随包、带主进程半身」(随包清单插 desktop 条目 + Resources/bundled-plugins 放同版本副本),副本整包重签。
 *  返回复原函数(写回主进程包原字节、删掉那份随包副本、再重签)。 */
function pinAsBundleWithMainHalf(app, fixtureDir, publicPem) {
  const code = fs.readFileSync(app.bundled, 'utf8')
  const anchor = once(code, [/const bundlesJson\d* = \[/])
  const entry = { pkg: '@forsion-test/asset-fixture', id: FIXTURE_ID, platforms: [process.platform], desktop: { entry: 'main.js', signingKey: publicPem } }
  fs.writeFileSync(app.bundled, code.replace(anchor, anchor + JSON.stringify(entry) + ','))
  const source = path.join(app.copy, 'Contents', 'Resources', 'bundled-plugins', 'asset-fixture')
  fs.cpSync(fixtureDir, source, { recursive: true })
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app.copy], { stdio: 'ignore' })
  return () => {
    fs.writeFileSync(app.bundled, code)
    fs.rmSync(source, { recursive: true, force: true })
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app.copy], { stdio: 'ignore' })
  }
}

// ── 夹具插件 ──
const lazyMain = `
const u = (rel) => (ctx.assets ? ctx.assets.url(rel) : null)
globalThis.__assetFixture = {
  loaded: true,
  hasAssets: !!ctx.assets,
  async open() {
    const chunkUrl = u('assets/chunk.js'), wasmUrl = u('assets/add.wasm'), fontUrl = u('assets/fixture.woff2')
    if (!chunkUrl || !wasmUrl || !fontUrl) return { error: 'null url', chunkUrl, wasmUrl, fontUrl }
    const t0 = performance.now()
    const mod = await import(chunkUrl)
    const chunkMs = Math.round((performance.now() - t0) * 10) / 10
    const value = mod.secret()
    const { instance } = await WebAssembly.instantiateStreaming(fetch(wasmUrl))
    const sum = instance.exports.add(20, 22)
    const face = new FontFace('AssetFixtureFont', 'url(' + JSON.stringify(fontUrl) + ')')
    await face.load()
    document.fonts.add(face)
    const fontOk = document.fonts.check('16px AssetFixtureFont')
    // 探针:跨 scheme 的 new Worker(url) 是不是被挡(决定 CSP 的 worker-src 要不要加 forsion-plugin:)
    let worker = 'constructed'
    try { const w = new Worker(chunkUrl, { type: 'module' }); await new Promise((res) => { w.onerror = (e) => { worker = 'error-event:' + (e.message || 'load failed'); res() }; setTimeout(res, 1500) }); w.terminate() } catch (e) { worker = 'throws:' + (e && e.name) + ':' + String(e && e.message).slice(0, 160) }
    // assets/ 之外(入口 main.js)直接拼地址去取也拿不到
    const mainStatus = await fetch(chunkUrl.slice(0, chunkUrl.lastIndexOf('assets/')) + 'main.js').then((r) => r.status, (e) => 'error:' + String(e))
    return { value, sum, fontOk, chunkMs, missingIsNull: u('assets/nope.js') === null, escapeIsNull: u('../main.js') === null, outsideIsNull: u('main.js') === null, mainStatus, chunkUrl, worker }
  },
}
`
// 反例:启动时就把分块取进来(正是 ① 要挡住的写法)
const eagerMain = lazyMain + `
globalThis.__assetFixture.eager = import(u('assets/chunk.js')).then((m) => m.secret(), (e) => 'error:' + String(e))
`

// 表里没钉的 id,同一把钥匙签:必须拿不到资产根
const unpinnedMain = `
globalThis.__assetUnpinned = { loaded: true, url: ctx.assets ? ctx.assets.url('assets/chunk.js') : 'no ctx.assets' }
`

function chunkSource() {
  const pad = 'x'.repeat(1024)
  const lines = []
  let bytes = 0
  for (let n = 0; bytes < CHUNK_MIN + 4096; n++) { const line = `  ${JSON.stringify(pad + n)},`; lines.push(line); bytes += line.length + 1 }
  return `const table = [\n${lines.join('\n')}\n]\nexport function secret() { return ${JSON.stringify(SECRET)} + ':' + table.length }\n`
}

function signDir(dir, privateKey) {
  const files = {}
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(child)
      else if (e.isFile() && child !== 'SIGNATURE') files[child] = createHash('sha256').update(fs.readFileSync(path.join(dir, child))).digest('hex')
    }
  }
  walk('')
  const canonical = JSON.stringify(Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))
  fs.writeFileSync(path.join(dir, 'SIGNATURE'), JSON.stringify({ alg: 'ed25519', files, sig: sign(null, Buffer.from(canonical), privateKey).toString('base64') }))
}

function writeFixture(dir, main, privateKey, id = FIXTURE_ID) {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id, name: 'Asset fixture', version: '1.0.0', apiVersion: 1, main: 'main.js' }, null, 2))
  fs.writeFileSync(path.join(dir, 'main.js'), main)
  if (id === FIXTURE_ID) {
    fs.writeFileSync(path.join(dir, 'assets', 'chunk.js'), chunkSource())
    fs.writeFileSync(path.join(dir, 'assets', 'add.wasm'), WASM)
    fs.copyFileSync(path.join(path.dirname(require.resolve('katex/package.json')), 'dist', 'fonts', 'KaTeX_Main-Regular.woff2'), path.join(dir, 'assets', 'fixture.woff2'))
  } else {
    fs.writeFileSync(path.join(dir, 'assets', 'chunk.js'), 'export const x = 1\n')
  }
  signDir(dir, privateKey)
}

/** 夹具文件 atime 拨到 1970(mtime 不动):之后谁的 atime 变了 = 被读过。 */
function resetAtimes(dir) {
  const files = []
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(child)
      else { const f = path.join(dir, child); fs.utimesSync(f, new Date(0), fs.statSync(f).mtime); files.push(child) }
    }
  }
  walk('')
  return () => files.filter((rel) => fs.statSync(path.join(dir, rel)).atimeMs > 1000)
    .map((rel) => ({ rel, size: fs.statSync(path.join(dir, rel)).size }))
}

/** trace 读不到 / 有坏行 → ok:false(当失败,不当「零请求」)。 */
const readTrace = (file) => {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (e) { return { ok: false, error: String(e && e.code || e), lines: [] } }
  const lines = []
  for (const l of text.split('\n').filter(Boolean)) {
    try { lines.push(JSON.parse(l)) } catch { return { ok: false, error: 'bad line: ' + l.slice(0, 80), lines } }
  }
  return { ok: true, lines }
}
const traceLen = (file) => { const t = readTrace(file); return t.ok ? t.lines.length : 0 }

/** forsion:// 现在交给哪个 App 打开(克隆的副本与已装版同一个 bundle id:跑前跑后各记一次,看有没有被换走)。 */
function forsionHandler() {
  if (process.platform !== 'darwin') return null
  try {
    return execFileSync('osascript', ['-l', 'JavaScript', '-e',
      "ObjC.import('AppKit'); const u = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString('forsion://probe')); u.isNil() ? '' : u.path.js"], { encoding: 'utf8' }).trim()
  } catch { return null }
}

async function main() {
  const OUT_RUN = path.join(OUT, new Date().toISOString().replace(/[:.]/g, '-'))
  fs.mkdirSync(OUT_RUN, { recursive: true })
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-plugin-assets-')))
  const forsionHome = path.join(temp, 'forsion'), userData = path.join(temp, 'userdata'), profile = path.join(temp, 'profile'), appData = path.join(temp, 'appdata'), vault = path.join(temp, 'vault')
  for (const d of [forsionHome, userData, profile, appData, vault]) fs.mkdirSync(d, { recursive: true })
  const handlerBefore = forsionHandler()
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' })
  const appCopy = packagedApp(temp, profile, appData, publicPem)
  const { exe, source } = appCopy
  console.log(`packaged app: ${exe}\nfrom: ${source}\ntemp: ${temp}\nreport: ${OUT_RUN}`)
  const fixtureDir = path.join(forsionHome, 'plugins', RUNTIME_ID)
  const unpinnedDir = path.join(forsionHome, 'plugins', UNPINNED_ID)
  // 宿主把 trace 写在 userData 下的固定文件名(--user-data-dir 指到这里);启动后再用 app.getPath('userData') 核一次
  const trace = path.join(userData, 'plugin-asset-trace.jsonl')
  for (const d of [userData, `${userData}-dev`]) {
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, 'amadeus-config.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
    // 不起引擎(外部模式指到一个没人听的口)、不开设备互联 / 屏幕记录;随包的两个主进程半身不装
    fs.writeFileSync(path.join(d, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: 'http://127.0.0.1:9', token: 'none', unitHostEnabled: false, computerHistoryEnabled: false, activeWindowEnabled: false, disabledBundles: ['forsion-extend', 'tangu-computer-use'] }))
    fs.writeFileSync(path.join(d, 'core-prefetch-version'), JSON.parse(fs.readFileSync(path.join(DESKTOP, 'package.json'), 'utf8')).version)
  }
  const env = { ...process.env, HOME: profile, TANGU_HOME: path.join(forsionHome, 'tangu'), TANGU_HARNESS_QUIET: '1', TANGU_PLUGINS: 'off',
    // 旧的测试公钥口:宿主已经不认了,带着它启动,下面断言表里没钉的 id 拿不到资产根
    FORSION_TEST_PLUGIN_ASSET_KEY: publicPem, FORSION_TEST_PLUGIN_ASSET_TRACE: '1' }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'TANGU_BACKEND_URL', 'TANGU_UI']) delete env[k]
  const args = [`--user-data-dir=${userData}`, '--lang=zh-CN', ...(process.platform === 'darwin' ? ['--use-mock-keychain', '--password-store=basic'] : [])]
  const report = { exe, source, secret: SECRET, runs: {} }

  /** 起一次应用,等到主界面稳定 + 夹具 main.js 跑过 + 再静置 3 秒;返回 { app, win, startup }。 */
  let current = null
  async function boot(label, { offline = false, fixture = true } = {}) {
    const atimes = fixture ? resetAtimes(fixtureDir) : () => []
    const traceStart = traceLen(trace)
    const app = await electron.launch({ executablePath: exe, args, env, timeout: 240_000 })
    current = { app }
    let log = ''
    app.process().stdout?.on('data', (d) => { log += d })
    app.process().stderr?.on('data', (d) => { log += d })
    if (offline) await app.evaluate(async ({ session }) => { session.defaultSession.enableNetworkEmulation({ offline: true }) })
    const runtime = await app.evaluate(({ app: a }) => ({ packaged: a.isPackaged, version: a.getVersion(), resources: process.resourcesPath, userData: a.getPath('userData') }))
    runtime.traceFileMatches = path.join(runtime.userData, 'plugin-asset-trace.jsonl') === trace
    const win = await app.firstWindow({ timeout: 120_000 })
    win.setDefaultTimeout(15_000)
    const errors = []
    win.on('pageerror', (e) => errors.push(String(e)))
    const shell = await skipOnboarding(win, 30_000)
    const loaded = fixture ? await win.waitForFunction(() => globalThis.__assetFixture?.loaded === true, null, { timeout: 60_000 }).then(() => true, () => false) : false
    if (offline) {
      // 断网:窗口自己的 session 也拨(主窗不一定用 defaultSession),再在页面上用 CDP 拨一次;下面另用外网 fetch 证明确实断了
      await app.evaluate(async ({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.session.enableNetworkEmulation({ offline: true }) })
      const cdp = await win.context().newCDPSession(win)
      await cdp.send('Network.enable')
      await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    }
    await new Promise((r) => setTimeout(r, 3000))
    const t = readTrace(trace)
    const lines = t.lines.slice(traceStart)
    const requests = lines.filter((l) => l.kind === 'request' && l.id === RUNTIME_ID)
    const list = lines.filter((l) => l.kind === 'list' && l.id === RUNTIME_ID)
    const unpinned = fixture ? {
      list: lines.filter((l) => l.kind === 'list' && l.id === UNPINNED_ID),
      page: await win.evaluate(() => globalThis.__assetUnpinned ?? null),
      fetch: await win.evaluate(async (u) => fetch(u).then((r) => r.status, (e) => 'error:' + String(e)), `forsion-plugin://${UNPINNED_ID}/1.0.0/assets/chunk.js`),
    } : null
    const touched = atimes()
    const startup = { runtime, shell, loaded, trace: { ok: t.ok, error: t.error }, requests, list, unpinned, touched, bytesRead: touched.reduce((n, f) => n + f.size, 0), errors }
    fs.writeFileSync(path.join(OUT_RUN, `${label}-main.log`), log)
    current = { app, win, startup, atimes, traceStart, log: () => log }
    return current
  }

  /** ① 的断言(反例里也跑这一套,期望它红)。 */
  /** 前置:不成立时 ① / 反例都不作数。 */
  function assertPreconditions(stage, s) {
    return [
      check(stage, '运行的是打包版', s.runtime.packaged, JSON.stringify(s.runtime)),
      check(stage, 'trace 写在 userData 的固定文件、可读且无坏行', s.runtime.traceFileMatches && s.trace.ok, JSON.stringify(s.trace)),
      check(stage, '主界面离开引导、夹具 main.js 已跑', s.shell && s.loaded),
      check(stage, '夹具拿到了资产根(main 进程下发 + 渲染层 ctx.assets 在)', s.list.some((l) => l.assets)),
    ].every(Boolean)
  }
  function assertStartup(stage, s) {
    const pre = assertPreconditions(stage, s)
    const fetched = (rel) => s.requests.filter((r) => r.rel === rel).map((r) => `${r.rel}:${r.status}`)
    const a = check(stage, '冷启动协议处理器对夹具零次请求(分块 / wasm / 字体都没取)', ASSETS.every((rel) => fetched(rel).length === 0) && s.requests.length === 0, `requests=${JSON.stringify(s.requests.map((r) => `${r.rel}:${r.status}`))}`)
    const b = check(stage, '冷启动分块 / wasm / 字体文件未被读(atime)', !s.touched.some((f) => ASSETS.includes(f.rel)), `touched=${JSON.stringify(s.touched)}`)
    return pre && a && b
  }
  /** 表里没钉的 id(同一把钥匙签,带着旧测试公钥环境变量):拿不到资产根,协议 404。 */
  function assertUnpinned(stage, s) {
    const u = s.unpinned
    check(stage, '没钉公钥的夹具:页面跑了、ctx.assets.url 返回 null', u?.page?.loaded === true && u.page.url === null, JSON.stringify(u?.page))
    check(stage, '没钉公钥的夹具:主进程没下发资产根', u?.list.length > 0 && u.list.every((l) => !l.assets), JSON.stringify(u?.list))
    check(stage, '没钉公钥的夹具:直接拼地址取 → 404', u?.fetch === 404, String(u?.fetch))
  }

  /** 关掉自己起的应用:先正常关,10 秒没关掉就杀进程。 */
  async function close(run) {
    if (!run?.app) return
    const proc = run.app.process()
    await Promise.race([run.app.close().catch(() => {}), new Promise((r) => setTimeout(r, 10_000))])
    if (proc && proc.exitCode === null && proc.signalCode === null) { try { proc.kill('SIGKILL') } catch { /* 已退 */ } }
    if (current === run || current?.app === run.app) current = null
  }

  async function openAndAssert(stage, run) {
    const before = traceLen(trace)
    const r = await run.win.evaluate(() => globalThis.__assetFixture.open().catch((e) => ({ error: String(e && e.stack || e) })))
    await new Promise((res) => setTimeout(res, 300))
    const t = readTrace(trace)
    check(stage, 'trace 可读且无坏行', t.ok, t.error || '')
    const hits = t.lines.slice(before).filter((l) => l.kind === 'request' && l.id === RUNTIME_ID)
    const count = (rel) => hits.filter((h) => h.rel === rel && h.status === 200).length
    check(stage, '打开返回无错', !r.error, r.error || '')
    check(stage, '分块里的函数真执行(返回只有分块里才有的值)', typeof r.value === 'string' && r.value.startsWith(SECRET + ':'), String(r.value))
    check(stage, 'WebAssembly.instantiateStreaming 成功(add(20,22)=42)', r.sum === 42, String(r.sum))
    check(stage, 'document.fonts.check 为真', r.fontOk === true)
    check(stage, '分块 / wasm / 字体各取到一次', ASSETS.every((rel) => count(rel) === 1), JSON.stringify(hits.map((h) => `${h.rel}:${h.status}:${h.bytes}`)))
    check(stage, '清单外 / 越界 / assets 之外的路径 ctx.assets.url 返回 null', r.missingIsNull === true && r.escapeIsNull === true && r.outsideIsNull === true)
    check(stage, '直接拼地址取入口 main.js → 404', r.mainStatus === 404, String(r.mainStatus))
    console.log(`  new Worker(forsion-plugin:…) 探针:${r.worker}`)
    const touched = run.atimes()
    check(stage, '(仪器自校)打开后分块 atime 确实变了', touched.some((f) => f.rel === 'assets/chunk.js'), JSON.stringify(touched.map((f) => f.rel)))
    return { ...r, hits }
  }

  try {
    // ── 预热:这份临时配置第一次开机(播种随包插件、首启迁移……)不装夹具,跑完关掉 ──
    // 12-18 实测:配置第一次开机那一轮,夹具包里每个文件(含没人请求的 wasm / 字体)的 atime 都变了,第二次开机就没有;
    // 「冷启动」量的是插件已装好之后再开 App 的那一次,首启的一次性动作另算(下面 firstBoot 单独记一份供对照)。
    const warm = await boot('warmup', { fixture: false })
    check('预热', '配置首启到主界面', warm.startup.shell)
    await close(warm)
    // ── ①② 常规冷启动 ──
    writeFixture(fixtureDir, lazyMain, privateKey)
    writeFixture(unpinnedDir, unpinnedMain, privateKey, UNPINNED_ID)
    {
      // 启动前的静置对照:不开 App,3 秒内夹具文件也不该被谁读(排除系统扫描新文件)
      const idle = resetAtimes(fixtureDir)
      await new Promise((r) => setTimeout(r, 3000))
      check('静置对照', '不开 App 时夹具文件无人读', idle().length === 0, JSON.stringify(idle()))
    }
    const sizes = { main: fs.statSync(path.join(fixtureDir, 'main.js')).size, chunk: fs.statSync(path.join(fixtureDir, 'assets/chunk.js')).size, wasm: WASM.length, font: fs.statSync(path.join(fixtureDir, 'assets/fixture.woff2')).size }
    report.sizes = sizes
    check('夹具', `分块 ≥2 MB`, sizes.chunk >= CHUNK_MIN, `${sizes.chunk} B`)
    // 插件装好后第一次开机:插件版本留档(marketPluginUpdates.ts keepLocalVersions:手动放进来的插件每个新版本拷一份,
    // 以便日后撤销替换)会把整包读一遍 —— 宿主原有的一次性动作,与资产协议无关。这一轮只记数字、核协议零请求、核留档确有其事。
    let run = await boot('first-sight')
    {
      const s = run.startup
      const kept = (() => { try { return fs.readdirSync(path.join(forsionHome, '.plugin-versions'), { recursive: true }).filter((f) => String(f).endsWith(path.join('1.0.0', 'assets', 'chunk.js'))) } catch { return [] } })()
      check('首次见到', '协议处理器对夹具零次请求', s.requests.length === 0, JSON.stringify(s.requests))
      check('首次见到', '分块没被读,或被读的那次是版本留档(.plugin-versions 里有这一版的副本)', !s.touched.some((f) => f.rel === 'assets/chunk.js') || kept.length > 0, `kept=${JSON.stringify(kept)}`)
      report.runs.firstSight = { startup: s, kept }
      console.log(`  首次见到这一版时主进程读的文件(atime):${s.touched.map((f) => `${f.rel}=${f.size}B`).join(', ')};合计 ${s.bytesRead} B`)
    }
    await close(run)
    run = await boot('cold')
    assertStartup('①冷启动', run.startup)
    assertUnpinned('①冷启动', run.startup)
    report.runs.cold = { startup: run.startup }
    console.log(`  冷启动主进程为夹具读的文件(atime):${run.startup.touched.map((f) => `${f.rel}=${f.size}B`).join(', ')};合计 ${run.startup.bytesRead} B;main.js ${sizes.main} B`)
    report.runs.cold.open = await openAndAssert('②打开', run)
    console.log(`  第一次打开分块 import 耗时 ${report.runs.cold.open.chunkMs} ms`)
    await close(run)

    // ── ②' 分块改一个字节(不重签):启动不核它,资产根照发;打开时协议按 sha256 拒 ──
    {
      const chunkFile = path.join(fixtureDir, 'assets/chunk.js')
      const original = fs.readFileSync(chunkFile)
      const tampered = Buffer.from(original)
      const at = original.indexOf('xxxx')
      tampered[at] = 'y'.charCodeAt(0)
      fs.writeFileSync(chunkFile, tampered)
      run = await boot('tampered')
      const s = run.startup
      assertPreconditions('②\'改一字节', s)
      check('②\'改一字节', '冷启动没读分块(延后验,启动不核)', !s.touched.some((f) => f.rel === 'assets/chunk.js'), `touched=${JSON.stringify(s.touched)}`)
      const before = traceLen(trace)
      const r = await run.win.evaluate(() => globalThis.__assetFixture.open().then((x) => x, (e) => ({ error: String(e && e.message || e) })))
      await new Promise((res) => setTimeout(res, 300))
      const hits = readTrace(trace).lines.slice(before).filter((l) => l.kind === 'request' && l.id === RUNTIME_ID && l.rel === 'assets/chunk.js')
      check('②\'改一字节', '第一次取分块被拒(404),import 失败', hits.length > 0 && hits.every((h) => h.status === 404) && !!r.error && r.value === undefined, `hits=${JSON.stringify(hits.map((h) => h.status))} r=${JSON.stringify(r).slice(0, 200)}`)
      report.runs.tampered = { startup: s, open: r, hits }
      await close(run)
      fs.writeFileSync(chunkFile, original)
    }

    // ── ③ 离线(全新渲染进程)──
    run = await boot('offline', { offline: true })
    check('③离线', '启动阶段仍零次请求', run.startup.requests.length === 0)
    const net = await run.win.evaluate(async () => {
      try { const r = await fetch('https://www.example.com/?' + Date.now(), { cache: 'no-store' }); return { ok: true, status: r.status } } catch (e) { return { ok: false, error: String(e) } }
    })
    check('③离线', '外网请求确实失败(session.enableNetworkEmulation offline)', net.ok === false, JSON.stringify(net))
    report.runs.offline = { net, startup: run.startup }
    report.runs.offline.open = await openAndAssert('③离线打开', run)
    console.log(`  离线第一次打开分块 import 耗时 ${report.runs.offline.open.chunkMs} ms`)
    await close(run)

    // ── 反例 A:同一夹具改成随包、带主进程半身(全量哈希那一类),① 的 atime 那条必须红 ──
    const restoreStartupClass = pinAsBundleWithMainHalf(appCopy, fixtureDir, publicPem)
    run = await boot('negative-startup-class')
    {
      console.log('--- 反例 A(随包带主进程半身)跑 ① 的输出 ---')
      const before = results.length
      const pre = assertPreconditions('反例A前置', run.startup)
      assertStartup('反例A①', run.startup)
      const negOut = results.slice(before)
      results.splice(before)
      console.log('--- 反例 A 结束 ---')
      const chunkRead = run.startup.touched.some((f) => f.rel === 'assets/chunk.js')
      report.runs.negativeStartupClass = { startup: run.startup, assertions: negOut }
      console.log(`  反例 A 冷启动主进程为夹具读的文件(atime):${run.startup.touched.map((f) => `${f.rel}=${f.size}B`).join(', ')};合计 ${run.startup.bytesRead} B`)
      check('反例A', '前置全成立(打包版、trace 可读、主界面、资产根已下发)', pre, negOut.filter((x) => !x.ok && x.stage === '反例A前置').map((x) => x.name).join('; '))
      check('反例A', '冷启动观测到分块被读(atime)', chunkRead, JSON.stringify(run.startup.touched))
      check('反例A', '于是 ① 变红', negOut.some((x) => !x.ok && x.stage === '反例A①'), negOut.filter((x) => !x.ok && x.stage === '反例A①').map((x) => x.name).join('; '))
    }
    await close(run)
    restoreStartupClass()

    // ── 反例 B:启动就加载分块的 main.js,① 必须红(宿主已复原成正常的副本)──
    writeFixture(fixtureDir, eagerMain, privateKey)
    run = await boot('negative')
    const eager = await run.win.evaluate(() => Promise.race([globalThis.__assetFixture?.eager ?? Promise.resolve('no eager'), new Promise((r) => setTimeout(() => r('timeout'), 15000))]))
    console.log('--- 反例(eager main.js)跑 ① 的输出 ---')
    const before = results.length
    const pre = assertPreconditions('反例前置', run.startup)
    assertStartup('反例①', run.startup)
    const negOut = results.slice(before)
    // 反例里 ① 的行不算这一轮的成败(它们要红);前置另外照算。成败看「前置全成立 + 观测到分块 200 + 值来自分块」。
    results.splice(before)
    report.runs.negative = { startup: run.startup, eager, assertions: negOut }
    console.log('--- 反例结束 ---')
    const chunk200 = run.startup.requests.some((r) => r.rel === 'assets/chunk.js' && r.status === 200)
    check('反例', '前置全成立(打包版、trace 可读、主界面、资产根已下发)', pre, negOut.filter((x) => !x.ok && x.stage === '反例前置').map((x) => x.name).join('; '))
    check('反例', '启动阶段观测到分块的 200', chunk200, JSON.stringify(run.startup.requests.map((r) => `${r.rel}:${r.status}`)))
    check('反例', '启动阶段拿到的值确实来自分块', typeof eager === 'string' && eager.startsWith(SECRET + ':'), String(eager))
    check('反例', '于是 ① 变红', negOut.some((x) => !x.ok && x.stage === '反例①'), negOut.filter((x) => !x.ok && x.stage === '反例①').map((x) => x.name).join('; '))
    await close(run)
  } finally {
    // 先关掉自己起的应用(哪怕上面抛了),再删临时目录
    await close(current)
    const handlerAfter = forsionHandler()
    report.forsionHandler = { before: handlerBefore, after: handlerAfter }
    if (handlerBefore !== null) console.log(`forsion:// 处理者:跑前 ${handlerBefore || '(无)'} → 跑后 ${handlerAfter || '(无)'}`)
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 })
    report.forsionHandler.afterCleanup = forsionHandler()
    if (handlerBefore !== null) console.log(`forsion:// 处理者:删掉临时副本后 ${report.forsionHandler.afterCleanup || '(无)'}`)
    report.results = results
    fs.writeFileSync(path.join(OUT_RUN, 'report.json'), JSON.stringify(report, null, 2))
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? '; FAILED: ' + failed.map((f) => `[${f.stage}] ${f.name}`).join(', ') : ''}`)
  process.exitCode = failed.length ? 1 : 0
}

main().catch((e) => { console.error(e); process.exitCode = 1 })
