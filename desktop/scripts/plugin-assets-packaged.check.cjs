#!/usr/bin/env node
/**
 * 插件包内资产(electron/pluginAssetProtocol.ts,ctx.assets.url)在「打包后的应用」里端到端走一遍。
 *
 * 夹具插件(运行时生成,不入库):main.js 很小;另带 ≥2 MB 的 JS 分块、一个小 wasm、一个字体,包根 SIGNATURE 用一次性
 * ed25519 密钥签。公钥经 FORSION_TEST_PLUGIN_ASSET_KEY 只对夹具 id(asset-fixture*)生效(单测钉住:不设不认、真实 id 不认)。
 *
 *   ① 冷启动到主界面稳定:协议处理器对夹具零次请求(FORSION_TEST_PLUGIN_ASSET_TRACE 的 jsonl),分块文件没被读
 *      (另用文件 atime 核:启动前把夹具文件的 atime 拨到 1970,启动后看谁被动过;同一仪器在 ② 里自校)。
 *   ② 触发插件的「打开」:分块 / wasm / 字体各取到一次,分块里的函数真执行(返回只有分块里才有的值),
 *      WebAssembly.instantiateStreaming 成功,document.fonts.check 为真。
 *   ③ 离线:重启应用(全新渲染进程,模块表 / 字体都是空的),session.enableNetworkEmulation({ offline: true }) 后先证外网
 *      fetch 确实失败,再做第一次「打开」,② 的断言全部照过。
 *   反例:同一夹具换成「启动时就 import 分块」的 main.js(重签),跑 ①,① 必须红;红的输出原样打印。
 *
 * 打包形态两种来源:
 *   · CI / 本机已有 electron-builder 产物:缺省在 desktop/dist 下找(同 penzor-packaged.check.cjs),要 GITHUB_ACTIONS=true;
 *   · 本机:--app <已装 .app 的可执行文件>(同 core-tangu-hotupdate.drill.cjs):把那份 .app 拷进临时目录,app.asar 解开后
 *     换上本检出的 desktop/out(先 npx electron-vite build)。app.isPackaged、asar 外的 resources、CSP 都是打包版的真路径。
 *     要求已装版本与本检出 package.json 的版本一致(依赖清单同一份)。
 * 家目录 / userData / appData / 插件目录全在临时目录;mac 带 mock 钥匙串参数。台架要上锁:
 *   node <仓根>/.codex/hooks/devlock.cjs run --vehicle=e2e --what=plugin-assets -- npm run check:pluginassets -- --app /Applications/Forsion.app/Contents/MacOS/Forsion
 * 报告写进 desktop/outputs/plugin-assets-packaged/report.json。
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

function findResources(dir, depth = 0) {
  if (fs.existsSync(path.join(dir, 'app.asar'))) return [dir]
  if (depth > 5 || !fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() && !['node_modules', 'app.asar.unpacked', 'tangu-server', 'bundled-plugins'].includes(e.name)
      ? findResources(path.join(dir, e.name), depth + 1) : [])
}
const largestFile = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => ({ file: path.join(dir, e.name), size: fs.statSync(path.join(dir, e.name)).size })).sort((a, b) => b.size - a.size)[0]?.file

/** 打包形态的可执行文件 + 启动前要插到主进程最前面的那几行(只有 --app 克隆那条能插:dist 产物的 asar 不动)。 */
function packagedApp(temp, profile, appData) {
  const src = option('--app')
  if (!src) {
    if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('Packaged startup changes OS integrations: use --app <installed exe> (isolated clone) locally, or run on a disposable CI runner')
    const resources = findResources(path.join(DESKTOP, 'dist'))[0]
    if (!resources) throw new Error('No packaged app under desktop/dist (run electron-builder first)')
    const exeDir = path.basename(resources) === 'Resources' ? path.join(resources, '..', 'MacOS') : path.dirname(resources)
    return { exe: largestFile(exeDir), source: resources }
  }
  if (process.platform !== 'darwin') throw new Error('--app clones an installed macOS app')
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
  // 打包版 Electron 不认 -r 预加载:主进程最前面改 home / appData(同 core-tangu-hotupdate.drill.cjs)
  const mainFile = path.resolve(appDir, appPackage.main)
  fs.writeFileSync(mainFile, `import { app as __assetsApp } from 'electron';\n__assetsApp.setPath('home', ${JSON.stringify(profile)});\n__assetsApp.setPath('appData', ${JSON.stringify(appData)});\n` + fs.readFileSync(mainFile, 'utf8'))
  return { exe: path.join(copy, 'Contents', 'MacOS', path.basename(src)), source: sourceApp }
}

// ── 夹具插件 ──
const lazyMain = `
const u = (rel) => (ctx.assets ? ctx.assets.url(rel) : null)
globalThis.__assetFixture = {
  loaded: true,
  hasAssets: !!ctx.assets,
  async open() {
    const chunkUrl = u('dist/chunk.js'), wasmUrl = u('dist/add.wasm'), fontUrl = u('fonts/fixture.woff2')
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
    return { value, sum, fontOk, chunkMs, missingIsNull: u('dist/nope.js') === null, escapeIsNull: u('../main.js') === null, chunkUrl }
  },
}
`
// 反例:启动时就把分块取进来(正是 ① 要挡住的写法)
const eagerMain = lazyMain + `
globalThis.__assetFixture.eager = import(u('dist/chunk.js')).then((m) => m.secret())
`

function chunkSource() {
  const pad = 'x'.repeat(1024)
  const lines = []
  for (let n = 0; lines.length * 1040 < CHUNK_MIN + 4096; n++) lines.push(`  ${JSON.stringify(pad + n)},`)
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

function writeFixture(dir, main, privateKey) {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'fonts'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: FIXTURE_ID, name: 'Asset fixture', version: '1.0.0', apiVersion: 1, main: 'main.js' }, null, 2))
  fs.writeFileSync(path.join(dir, 'main.js'), main)
  fs.writeFileSync(path.join(dir, 'dist', 'chunk.js'), chunkSource())
  fs.writeFileSync(path.join(dir, 'dist', 'add.wasm'), WASM)
  fs.copyFileSync(path.join(path.dirname(require.resolve('katex/package.json')), 'dist', 'fonts', 'KaTeX_Main-Regular.woff2'), path.join(dir, 'fonts', 'fixture.woff2'))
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

const readTrace = (file) => {
  try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] }
}

/** forsion:// 现在交给哪个 App 打开(克隆的副本与已装版同一个 bundle id:跑前跑后各记一次,看有没有被换走)。 */
function forsionHandler() {
  if (process.platform !== 'darwin') return null
  try {
    return execFileSync('osascript', ['-l', 'JavaScript', '-e',
      "ObjC.import('AppKit'); const u = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString('forsion://probe')); u.isNil() ? '' : u.path.js"], { encoding: 'utf8' }).trim()
  } catch { return null }
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true })
  fs.mkdirSync(OUT, { recursive: true })
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-plugin-assets-')))
  const forsionHome = path.join(temp, 'forsion'), userData = path.join(temp, 'userdata'), profile = path.join(temp, 'profile'), appData = path.join(temp, 'appdata'), vault = path.join(temp, 'vault')
  for (const d of [forsionHome, userData, profile, appData, vault]) fs.mkdirSync(d, { recursive: true })
  const handlerBefore = forsionHandler()
  const { exe, source } = packagedApp(temp, profile, appData)
  console.log(`packaged app: ${exe}\nfrom: ${source}\ntemp: ${temp}`)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' })
  const fixtureDir = path.join(forsionHome, 'plugins', FIXTURE_ID)
  const trace = path.join(temp, 'asset-trace.jsonl')
  for (const d of [userData, `${userData}-dev`]) {
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, 'amadeus-config.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
    // 不起引擎(外部模式指到一个没人听的口)、不开设备互联 / 屏幕记录;随包的两个主进程半身不装
    fs.writeFileSync(path.join(d, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: 'http://127.0.0.1:9', token: 'none', unitHostEnabled: false, computerHistoryEnabled: false, activeWindowEnabled: false, disabledBundles: ['forsion-extend', 'tangu-computer-use'] }))
    fs.writeFileSync(path.join(d, 'core-prefetch-version'), JSON.parse(fs.readFileSync(path.join(DESKTOP, 'package.json'), 'utf8')).version)
  }
  const env = { ...process.env, HOME: profile, TANGU_HOME: path.join(forsionHome, 'tangu'), TANGU_HARNESS_QUIET: '1', TANGU_PLUGINS: 'off',
    FORSION_TEST_PLUGIN_ASSET_KEY: publicPem, FORSION_TEST_PLUGIN_ASSET_TRACE: trace }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'TANGU_BACKEND_URL', 'TANGU_UI']) delete env[k]
  const args = [`--user-data-dir=${userData}`, '--lang=zh-CN', ...(process.platform === 'darwin' ? ['--use-mock-keychain', '--password-store=basic'] : [])]
  const report = { exe, source, secret: SECRET, runs: {} }

  /** 起一次应用,等到主界面稳定 + 夹具 main.js 跑过 + 再静置 3 秒;返回 { app, win, startup }。 */
  async function boot(label, { offline = false } = {}) {
    const atimes = resetAtimes(fixtureDir)
    const traceStart = readTrace(trace).length
    const app = await electron.launch({ executablePath: exe, args, env, timeout: 90_000 })
    let log = ''
    app.process().stdout?.on('data', (d) => { log += d })
    app.process().stderr?.on('data', (d) => { log += d })
    if (offline) await app.evaluate(async ({ session }) => { session.defaultSession.enableNetworkEmulation({ offline: true }) })
    const runtime = await app.evaluate(({ app: a }) => ({ packaged: a.isPackaged, version: a.getVersion(), resources: process.resourcesPath }))
    const win = await app.firstWindow({ timeout: 120_000 })
    win.setDefaultTimeout(15_000)
    const errors = []
    win.on('pageerror', (e) => errors.push(String(e)))
    const shell = await skipOnboarding(win, 30_000)
    const loaded = await win.waitForFunction(() => globalThis.__assetFixture?.loaded === true, null, { timeout: 60_000 }).then(() => true, () => false)
    await new Promise((r) => setTimeout(r, 3000))
    const lines = readTrace(trace).slice(traceStart)
    const requests = lines.filter((l) => !l.kind && l.id === FIXTURE_ID)
    const list = lines.filter((l) => l.kind === 'list' && l.id === FIXTURE_ID)
    const touched = atimes()
    const startup = { runtime, shell, loaded, requests, list, touched, bytesRead: touched.reduce((n, f) => n + f.size, 0), errors }
    fs.writeFileSync(path.join(OUT, `${label}-main.log`), log)
    return { app, win, startup, atimes, traceStart, log: () => log }
  }

  /** ① 的断言(反例里也跑这一套,期望它红)。 */
  function assertStartup(stage, s) {
    check(stage, '运行的是打包版', s.runtime.packaged, JSON.stringify(s.runtime))
    check(stage, '主界面离开引导、夹具 main.js 已跑', s.shell && s.loaded)
    check(stage, '夹具拿到了资产根(main 进程下发 + 渲染层 ctx.assets 在)', s.list.some((l) => l.assets))
    const a = check(stage, '冷启动协议处理器对夹具零次请求', s.requests.length === 0, `requests=${JSON.stringify(s.requests.map((r) => `${r.rel}:${r.status}`))}`)
    const b = check(stage, '冷启动分块文件未被读(atime)', !s.touched.some((f) => f.rel === 'dist/chunk.js'), `touched=${JSON.stringify(s.touched)}`)
    return a && b
  }

  async function openAndAssert(stage, run) {
    const before = readTrace(trace).length
    const r = await run.win.evaluate(() => globalThis.__assetFixture.open().catch((e) => ({ error: String(e && e.stack || e) })))
    await new Promise((res) => setTimeout(res, 300))
    const hits = readTrace(trace).slice(before).filter((l) => !l.kind && l.id === FIXTURE_ID)
    const count = (rel) => hits.filter((h) => h.rel === rel && h.status === 200).length
    check(stage, '打开返回无错', !r.error, r.error || '')
    check(stage, '分块里的函数真执行(返回只有分块里才有的值)', typeof r.value === 'string' && r.value.startsWith(SECRET + ':'), String(r.value))
    check(stage, 'WebAssembly.instantiateStreaming 成功(add(20,22)=42)', r.sum === 42, String(r.sum))
    check(stage, 'document.fonts.check 为真', r.fontOk === true)
    check(stage, '分块 / wasm / 字体各取到一次', count('dist/chunk.js') === 1 && count('dist/add.wasm') === 1 && count('fonts/fixture.woff2') === 1, JSON.stringify(hits.map((h) => `${h.rel}:${h.status}:${h.bytes}`)))
    check(stage, '清单外 / 越界路径 ctx.assets.url 返回 null', r.missingIsNull === true && r.escapeIsNull === true)
    const touched = run.atimes()
    check(stage, '(仪器自校)打开后分块 atime 确实变了', touched.some((f) => f.rel === 'dist/chunk.js'), JSON.stringify(touched.map((f) => f.rel)))
    return { ...r, hits }
  }

  const close = async (run) => { await run.app.close().catch(() => {}) }
  try {
    // ── ①② 常规冷启动 ──
    writeFixture(fixtureDir, lazyMain, privateKey)
    const sizes = { main: fs.statSync(path.join(fixtureDir, 'main.js')).size, chunk: fs.statSync(path.join(fixtureDir, 'dist/chunk.js')).size, wasm: WASM.length, font: fs.statSync(path.join(fixtureDir, 'fonts/fixture.woff2')).size }
    report.sizes = sizes
    check('夹具', `分块 ≥2 MB`, sizes.chunk >= CHUNK_MIN, `${sizes.chunk} B`)
    let run = await boot('cold')
    assertStartup('①冷启动', run.startup)
    report.runs.cold = { startup: run.startup }
    console.log(`  冷启动主进程为夹具读的文件(atime):${run.startup.touched.map((f) => `${f.rel}=${f.size}B`).join(', ')};合计 ${run.startup.bytesRead} B;main.js ${sizes.main} B`)
    report.runs.cold.open = await openAndAssert('②打开', run)
    console.log(`  第一次打开分块 import 耗时 ${report.runs.cold.open.chunkMs} ms`)
    await close(run)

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

    // ── 反例:启动就加载分块的 main.js,① 必须红 ──
    writeFixture(fixtureDir, eagerMain, privateKey)
    run = await boot('negative')
    console.log('--- 反例(eager main.js)跑 ① 的输出 ---')
    const before = results.length
    const green = assertStartup('反例①', run.startup)
    const negOut = results.slice(before)
    // 反例里的行不算这一轮的成败:它们要红。成败只看「① 红了」这一条。
    results.splice(before)
    report.runs.negative = { startup: run.startup, assertions: negOut }
    console.log('--- 反例结束 ---')
    check('反例', '启动就加载分块时 ① 变红(零请求 / 分块未读至少一条失败)', !green, negOut.filter((x) => !x.ok).map((x) => x.name).join('; '))
    await close(run)
  } finally {
    const handlerAfter = forsionHandler()
    report.forsionHandler = { before: handlerBefore, after: handlerAfter }
    if (handlerBefore !== null) console.log(`forsion:// 处理者:跑前 ${handlerBefore || '(无)'} → 跑后 ${handlerAfter || '(无)'}`)
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 })
    report.forsionHandler.afterCleanup = forsionHandler()
    if (handlerBefore !== null) console.log(`forsion:// 处理者:删掉临时副本后 ${report.forsionHandler.afterCleanup || '(无)'}`)
    report.results = results
    fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2))
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? '; FAILED: ' + failed.map((f) => `[${f.stage}] ${f.name}`).join(', ') : ''}`)
  process.exitCode = failed.length ? 1 : 0
}

main().catch((e) => { console.error(e); process.exitCode = 1 })
