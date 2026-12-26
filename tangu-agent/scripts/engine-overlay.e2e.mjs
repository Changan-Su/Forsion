#!/usr/bin/env node
/**
 * 引擎热更新整条链的端到端核对:真打包 + 真签名 + 真启动器 + 真引擎。先 `npm run build`。
 *
 *   node scripts/engine-overlay.e2e.mjs [--root <自带引擎的包根>] [--exe <拿来当 node 跑的 Electron>]
 *
 * 缺省核本仓这份 dist + 当前 node。--root / --exe 用来核打包后的真实运行时(desktop/scripts/engine-overlay-packaged.check.cjs):
 * 自带引擎 = 安装包里的 resources/tangu-server,解释器 = 安装包里的 Electron(ELECTRON_RUN_AS_NODE),原生依赖是 Electron ABI 的那份。
 *
 * 做法:把当前 dist 打成「比自带高一个补丁号」的热更新包,放到临时家目录的 engine/<版本>/,再经 dist/boot/launch.js
 * 起 standalone,看 /health 报的是哪个版本。每条负对照都要退回自带版本并说出原因。
 *
 * 不需要发版私钥:脚本先搭一份「临时安装包包根」—— dist 照抄、node_modules 用目录链接指回原处,只把编在
 * dist/boot/signingKey.js 里的公钥换成一把当场生成的测试钥匙。启动器、判定、解析钩子、引擎本体都是真的。
 * (发版私钥与钉死的公钥对不对得上,由 pack-engine.mjs 签完后的回验把关。)
 * 要 Node ≥ 22.15(module.registerHooks);桌面安装包自带的是 Node 24。
 */
import { execFileSync, spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, sign as signBytes } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import * as nodeModule from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const arg = (name) => {
  const i = process.argv.indexOf(name)
  return i > 0 ? process.argv[i + 1] : undefined
}
const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..') // 打包脚本与被打的 dist 都取本仓这份
const root = path.resolve(arg('--root') || source)
const exe = arg('--exe') ? path.resolve(arg('--exe')) : process.execPath
const runAsNode = arg('--exe') ? { ELECTRON_RUN_AS_NODE: '1' } : {}
if (!existsSync(path.join(root, 'dist', 'boot', 'launch.js'))) { console.error(`${root}/dist/boot/launch.js is missing; run \`npm run build\` first.`); process.exit(1) }
if (!arg('--exe') && typeof nodeModule.registerHooks !== 'function') { console.error(`Node ${process.versions.node} has no module.registerHooks (need ≥ 22.15).`); process.exit(1) }

const bundled = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version
const hostSource = path.join(root, 'desktop-host.json')
const hostText = existsSync(hostSource) ? readFileSync(hostSource, 'utf8') : null
const desktop = hostText ? JSON.parse(hostText).version : bundled
const [major, minor, patch] = bundled.split('.').map(Number)
const next = `${major}.${minor}.${patch + 1}`
const tmp = mkdtempSync(path.join(os.tmpdir(), 'engine-overlay-e2e-'))
const tanguHome = path.join(tmp, 'tangu') // 目录名叫 tangu → 共享域 = tmp,新版放 tmp/engine/
const engineRoot = path.join(tmp, 'engine')

// 临时安装包包根:与 root 只差一把公钥。node_modules 用目录链接(Windows 上是 junction,不要特权)指回 root 那份。
const installer = path.join(tmp, 'installer', 'tangu-server')
const depsLink = path.join(installer, 'node_modules')
const hostFile = path.join(installer, 'desktop-host.json')
mkdirSync(installer, { recursive: true })
for (const name of ['dist', 'skills', 'agent-skills', 'package.json']) cpSync(path.join(root, name), path.join(installer, name), { recursive: true })
if (hostText) writeFileSync(hostFile, hostText)
// 界面半身(4c):CI 先跑了 desktop 的 build-tangu-ui.mjs,用真的那份;本机没打过就放一份形状对的占位(这里只验引擎那半怎么挑)
const realUi = existsSync(path.join(root, 'ui', 'main.js'))
if (realUi) cpSync(path.join(root, 'ui'), path.join(installer, 'ui'), { recursive: true })
else { mkdirSync(path.join(installer, 'ui')); writeFileSync(path.join(installer, 'ui', 'main.js'), '"use strict";\nreturn { exports: {}, css: "" };\n//# sourceURL=forsion-core://tangu/main.js\n') }
symlinkSync(path.join(root, 'node_modules'), depsLink, 'junction')
const testKey = generateKeyPairSync('ed25519')
writeFileSync(path.join(installer, 'dist', 'boot', 'signingKey.js'), `export const ENGINE_SIGNING_KEY = ${JSON.stringify(testKey.publicKey.export({ type: 'spki', format: 'pem' }))};\n`)
const signingEnv = { ...process.env, TANGU_ENGINE_SIGNING_KEY: testKey.privateKey.export({ type: 'pkcs8', format: 'pem' }) }
const launch = path.join(installer, 'dist', 'boot', 'launch.js')
const oneFile = '[engine-overlay] running the single-file build; compile cache on'
let failed = 0
const check = (ok, what, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `\n    ${detail}`}`)
  if (!ok) failed++
}

/** 签好名的包的暂存目录(= 解到用户目录后的样子)。 */
function pack(version, minDesktop) {
  const out = path.join(tmp, `pack-${version}-${minDesktop}`)
  execFileSync(process.execPath, [path.join(source, 'scripts', 'pack-engine.mjs'), '--root', installer, '--stage-only', '--version', version, '--min-desktop', minDesktop, '--for-desktop', desktop, '--out', out], { env: signingEnv, stdio: ['ignore', 'ignore', 'inherit'] })
  return path.join(out, 'package')
}
function install(stage, version) {
  const dir = path.join(engineRoot, version)
  rmSync(dir, { recursive: true, force: true })
  cpSync(stage, dir, { recursive: true })
  return dir
}
const freePort = () => new Promise((resolve, reject) => {
  const srv = createServer().listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)) })
  srv.on('error', reject)
})

/** 起一次 standalone,等 /health;返回它报的版本与全部输出。 */
async function boot(extraEnv = {}) {
  const port = await freePort()
  const env = { ...process.env, TANGU_HOME: tanguHome, TANGU_TOKEN: 'e2e', TANGU_LOCAL_TOKEN: 'e2e-local', TANGU_PLUGINS: 'off', ...extraEnv }
  delete env.ELECTRON_RUN_AS_NODE
  Object.assign(env, runAsNode)
  const child = spawn(exe, [launch, 'standalone', '--port', String(port), '--host', '127.0.0.1', '--data-dir', path.join(tanguHome, 'state.db'), '--sandbox', 'none'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', (d) => { output += d })
  child.stderr.on('data', (d) => { output += d })
  const exited = new Promise((resolve) => child.on('exit', resolve))
  let version = null
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) })
      if (r.ok) { version = (await r.json()).version; break }
    } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 200))
  }
  child.kill('SIGTERM')
  await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))])
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  return { version, output }
}

try {
  console.log(`bundled ${bundled} → update ${next}   (home: ${tmp})`)
  // The engine as delivered, before pack() below rebuilds the bundle in this copy. A packaged app must contain one.
  const shipsBundle = existsSync(path.join(installer, 'dist', 'bundle', 'standalone.js'))
  if (arg('--root')) check(shipsBundle, 'the installed engine contains its single-file build')
  // 干扰项:新版目录上层的野 node_modules。引擎的第一批 import 里就有 express,解析被它劫走的话直接起不来。
  mkdirSync(path.join(tmp, 'node_modules', 'express'), { recursive: true })
  writeFileSync(path.join(tmp, 'node_modules', 'express', 'package.json'), '{"name":"express","version":"0.0.0","main":"index.js"}')
  writeFileSync(path.join(tmp, 'node_modules', 'express', 'index.js'), 'throw new Error("stray node_modules/express was loaded")')
  // The bundle contains express; better-sqlite3 is what it still loads from node_modules.
  mkdirSync(path.join(tmp, 'node_modules', 'better-sqlite3'), { recursive: true })
  writeFileSync(path.join(tmp, 'node_modules', 'better-sqlite3', 'package.json'), '{"name":"better-sqlite3","version":"0.0.0","main":"index.js"}')
  writeFileSync(path.join(tmp, 'node_modules', 'better-sqlite3', 'index.js'), 'throw new Error("stray node_modules/better-sqlite3 was loaded")')
  const none = await boot()
  check(none.version === bundled, `没有新版 → 跑自带的 ${bundled}`, `got ${none.version}\n${none.output.slice(-600)}`)
  check(none.output.includes(oneFile) === shipsBundle, `the installed engine runs from its ${shipsBundle ? 'single-file build' : 'separate files (no single-file build here)'}`, none.output.slice(-600))

  // An installed bundle that cannot load: the engine still starts, from its separate files.
  mkdirSync(path.join(installer, 'dist', 'bundle'), { recursive: true })
  writeFileSync(path.join(installer, 'dist', 'bundle', 'standalone.js'), 'import "./missing.js"\n')
  const damaged = await boot()
  check(damaged.version === bundled && damaged.output.includes('failed to load, running the separate files'), 'an installed single-file build that cannot load → its separate files run', damaged.output.slice(-600))

  const stage = pack(next, desktop) // rebuilds the installed bundle too
  const packedManifest = JSON.parse(readFileSync(path.join(stage, 'package.json'), 'utf8'))
  check(existsSync(path.join(stage, 'dist', 'contracts', 'releaseVersion.mjs')), 'signed engine package includes the shared version contract')
  check(packedManifest.repository?.url === 'git+https://github.com/Changan-Su/Forsion.git', 'npm package identifies the repository required by trusted publishing')
  // 一个包两半(界面热更新 4c):ui/main.js 原样带上、manifest.json 写明对着哪版桌面打的,两份都在签名表里、也在 npm 的 files 里
  const uiManifest = JSON.parse(readFileSync(path.join(stage, 'manifest.json'), 'utf8'))
  const signed = JSON.parse(readFileSync(path.join(stage, 'SIGNATURE'), 'utf8')).files
  check(uiManifest.id === 'tangu' && uiManifest.main === 'ui/main.js' && uiManifest.forDesktop === desktop, `manifest.json: tangu / ui/main.js / forDesktop ${desktop}`, JSON.stringify(uiManifest))
  check(readFileSync(path.join(stage, 'ui', 'main.js'), 'utf8') === readFileSync(path.join(installer, 'ui', 'main.js'), 'utf8') && 'ui/main.js' in signed && 'manifest.json' in signed,
    `界面半身${realUi ? '' : '(占位)'}原样进包、被签名覆盖`)
  check(['ui', 'manifest.json'].every((f) => packedManifest.files?.includes(f)), 'npm files 白名单带上 ui/ 与 manifest.json', JSON.stringify(packedManifest.files))
  const dir = install(stage, next)
  const good = await boot()
  check(good.version === next && good.output.includes(`[engine-overlay] running ${next}`), `放进签好名的 ${next} → 跑新版(上层野 node_modules 不干扰)`, `got ${good.version}\n${good.output.slice(-800)}`)

  check(good.output.includes(oneFile), 'the update runs from its single-file build', good.output.slice(-600))
  check([...(shipsBundle ? [bundled] : []), next].every((v) => existsSync(path.join(engineRoot, 'compile-cache', v))), 'the compile cache is kept per engine version')
  // What a launcher from before the single-file build does with this update: run dist/standalone/main.js.
  const separate = await boot({ TANGU_ENGINE_BUNDLE: 'off' })
  check(separate.version === next && !separate.output.includes('single-file'), 'the update also runs from its separate files (older launchers, TANGU_ENGINE_BUNDLE=off)', separate.output.slice(-600))
  // An update published before the single-file build existed.
  const legacy = path.join(tmp, 'legacy-stage')
  cpSync(stage, legacy, { recursive: true })
  rmSync(path.join(legacy, 'dist', 'bundle'), { recursive: true })
  const legacyTable = Object.fromEntries(Object.entries(signed).filter(([rel]) => !rel.startsWith('dist/bundle/')))
  const legacySig = signBytes(null, Buffer.from(JSON.stringify(legacyTable), 'utf8'), testKey.privateKey).toString('base64')
  writeFileSync(path.join(legacy, 'SIGNATURE'), JSON.stringify({ alg: 'ed25519', files: legacyTable, sig: legacySig }))
  install(legacy, next)
  const old = await boot()
  check(old.version === next && !old.output.includes('single-file'), 'an update without a single-file build still runs', old.output.slice(-600))
  install(stage, next)
  // A signed update whose bundle does not load is remembered as bad; the next start uses the installed engine.
  const broken = path.join(tmp, 'broken-stage')
  cpSync(stage, broken, { recursive: true })
  writeFileSync(path.join(broken, 'dist', 'bundle', 'standalone.js'), 'import "./missing.js"\n')
  const brokenTable = { ...signed, 'dist/bundle/standalone.js': createHash('sha256').update('import "./missing.js"\n').digest('hex') }
  writeFileSync(path.join(broken, 'SIGNATURE'), JSON.stringify({ alg: 'ed25519', files: brokenTable, sig: signBytes(null, Buffer.from(JSON.stringify(brokenTable), 'utf8'), testKey.privateKey).toString('base64') }))
  install(broken, next)
  const firstTry = await boot()
  const secondTry = await boot()
  check(firstTry.version === null && /failed to load and will not be used again/.test(firstTry.output) && secondTry.version === bundled,
    'an update whose bundle cannot load is marked bad, the next start uses the installed engine', `${firstTry.output.slice(-500)}\n${secondTry.version}`)
  rmSync(path.join(engineRoot, 'bad.json'), { force: true })
  install(stage, next)

  // Prove that shell compatibility and engine update ordering use separate identities, through the real launcher.
  const independentHost = `${major + 2}.0.0`
  writeFileSync(hostFile, JSON.stringify({ version: independentHost }))
  install(pack(next, independentHost), next)
  const independent = await boot()
  check(independent.version === next, `壳 ${independentHost} / 自带引擎 ${bundled} → 收下引擎 ${next}`, independent.output.slice(-800))

  const tui = spawn(exe, [launch, 'tui', 'plugins'], { env: { ...process.env, TANGU_HOME: tanguHome, TANGU_PLUGINS: 'off', TANGU_ENGINE_OVERLAY: 'verbose', ...runAsNode }, stdio: ['ignore', 'pipe', 'pipe'] })
  let tuiOut = ''
  tui.stdout.on('data', (d) => { tuiOut += d })
  tui.stderr.on('data', (d) => { tuiOut += d })
  const tuiCode = await new Promise((resolve) => tui.on('exit', resolve))
  check(tuiCode === 0 && tuiOut.includes(`[engine-overlay] running ${next}`), `终端入口(tangu plugins)也跑新版`, `exit ${tuiCode}\n${tuiOut.slice(-600)}`)

  writeFileSync(hostFile, JSON.stringify({ version: `${major}.0.0` }))
  const oldShell = await boot()
  check(oldShell.version === bundled && /skipped \(host\)/.test(oldShell.output), '新引擎版本不能代替较旧的壳满足 minDesktop', oldShell.output.slice(-800))

  writeFileSync(hostFile, JSON.stringify({ version: `${independentHost}+build.2` }))
  install(pack(next, `${independentHost}+build.1`), next)
  const revisionHost = await boot()
  check(revisionHost.version === next, 'revision host accepts a signed engine requiring an earlier revision', revisionHost.output.slice(-800))
  writeFileSync(hostFile, JSON.stringify({ version: independentHost }))
  const earlierRevision = await boot()
  check(earlierRevision.version === bundled && /skipped \(host\)/.test(earlierRevision.output), 'base host cannot satisfy a higher revision minimum', earlierRevision.output.slice(-800))
  writeFileSync(hostFile, JSON.stringify({ version: `${independentHost}-rc.1` }))
  install(pack(next, independentHost), next)
  const prereleaseHost = await boot()
  check(prereleaseHost.version === bundled && /skipped \(host\)/.test(prereleaseHost.output), 'prerelease host cannot satisfy the same-core stable minimum', prereleaseHost.output.slice(-800))
  if (hostText) writeFileSync(hostFile, hostText)
  else rmSync(hostFile)
  install(stage, next)

  const off = await boot({ TANGU_ENGINE_OVERLAY: 'off' })
  check(off.version === bundled, 'TANGU_ENGINE_OVERLAY=off → 跑自带的', `got ${off.version}`)

  // —— 负对照:每条都必须退回自带版本,并说出原因 ——
  const main = path.join(dir, 'dist', 'standalone', 'main.js')
  const original = readFileSync(main)
  appendFileSync(main, '\n// tampered\n')
  const tampered = await boot()
  check(tampered.version === bundled && /skipped \(signature\).*does not match its signed hash/.test(tampered.output), '改了新版里一个文件 → 退回自带的(签名)', `got ${tampered.version}\n${tampered.output.slice(-600)}`)
  writeFileSync(main, original)
  const bundleFile = path.join(dir, 'dist', 'bundle', 'standalone.js')
  const originalBundle = readFileSync(bundleFile)
  appendFileSync(bundleFile, '\n// tampered\n')
  const tamperedBundle = await boot()
  check(tamperedBundle.version === bundled && /skipped \(signature\).*dist\/bundle\/standalone\.js does not match its signed hash/.test(tamperedBundle.output), 'a changed single-file build → the installed engine runs', tamperedBundle.output.slice(-600))
  writeFileSync(bundleFile, originalBundle)

  writeFileSync(path.join(dir, 'dist', 'extra.js'), 'export {}\n')
  const extra = await boot()
  check(extra.version === bundled && /skipped \(signature\).*dist\/extra\.js is not covered/.test(extra.output), '新版目录里多了一个没签过的文件 → 退回自带的', `got ${extra.version}\n${extra.output.slice(-600)}`)
  rmSync(path.join(dir, 'dist', 'extra.js'))

  const restored = await boot()
  check(restored.version === next, '恢复原样后又跑新版(上面两条不是别的原因造成的)', `got ${restored.version}\n${restored.output.slice(-600)}`)

  writeFileSync(path.join(engineRoot, 'bad.json'), JSON.stringify({ [next]: 'e2e' }))
  const bad = await boot()
  check(bad.version === bundled, '记成坏版本 → 跑自带的', `got ${bad.version}`)
  rmSync(path.join(engineRoot, 'bad.json'))

  install(pack(next, `${Number(desktop.split('.')[0]) + 1}.0.0`), next)
  const tooNew = await boot()
  check(tooNew.version === bundled && /skipped \(host\)/.test(tooNew.output), `新版要求更高的壳版本 → 退回自带的`, `got ${tooNew.version}\n${tooNew.output.slice(-600)}`)

  // 依赖清单不同:签名是对的,但这份安装包的 node_modules 不是它要的那套。
  const depsDir = path.join(tmp, 'deps-stage')
  cpSync(stage, depsDir, { recursive: true })
  const pkg = JSON.parse(readFileSync(path.join(depsDir, 'package.json'), 'utf8'))
  pkg.dependencies = { ...pkg.dependencies, 'left-pad': '^1.3.0' }
  writeFileSync(path.join(depsDir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
  rmSync(path.join(engineRoot, next), { recursive: true, force: true })
  cpSync(depsDir, path.join(engineRoot, next), { recursive: true })
  const deps = await boot()
  check(deps.version === bundled && /skipped \(deps\)/.test(deps.output), '新版的依赖清单与自带的不同 → 退回自带的', `got ${deps.version}\n${deps.output.slice(-600)}`)
} finally {
  // 先单独摘掉指向真 node_modules 的那个链接,再递归删临时目录:删除绝不能顺着链接走进去。
  try { rmdirSync(depsLink) } catch { try { unlinkSync(depsLink) } catch { /* 已经不在了 */ } }
  if (!existsSync(depsLink)) rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) // Windows 上刚退出的进程还占着文件
  else console.error(`left ${tmp} in place: could not remove the node_modules link`)
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)
