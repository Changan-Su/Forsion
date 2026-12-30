#!/usr/bin/env node
/** Verify the packaged app, not the development output: v2.9.8 missed the CU/permission delivery chain. */
const fs = require('node:fs')
const path = require('node:path')
const asar = require('@electron/asar')
const { execFileSync, spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const os = require('node:os')
const { smokeImageWorker } = require('./image-worker-packaged.check.cjs')

const desktop = path.resolve(__dirname, '..')
// Computer Use's release signing team (Apple Developer ID), pinned here rather than read from the CU package: this
// check exists to stop a helper signed by anyone else from shipping, so a CU release that changed both its signer
// and its own pin must still fail here. macOS files the Accessibility and Screen Recording grants under bundle id +
// team, so changing this value costs every Mac user a new grant. (CU up to 0.7.x used a self-signed certificate,
// which Apple notarization rejects.)
const CU_RELEASE_TEAM_ID = 'F3DBC75233'
const CU_BUNDLE_ID = 'com.forsion.tangu-computer-use'
const CU_DESIGNATED = `identifier "${CU_BUNDLE_ID}" and anchor apple generic`
  + ' and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */'
  + ' and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */'
  + ` and certificate leaf[subject.OU] = ${CU_RELEASE_TEAM_ID}`
// The bundled-plugin list (electron/builtinBundles.json) is the single source: each included entry must be pinned, packaged,
// and (for packages with a main-process half) signed with the key pinned in that list. A package missing from
// extraResources used to ship silently; now it fails here.
const builtinBundles = require('../electron/builtinBundles.json')
const product = JSON.parse(fs.readFileSync(path.join(desktop, 'products', `${process.env.FORSION_PRODUCT || 'forsion'}.json`), 'utf8'))
const { bundleExtend } = require('../build/distribution.cjs')
const expectedVersion = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8')).version
const expectedEngineVersion = JSON.parse(fs.readFileSync(path.join(desktop, '..', 'tangu-agent', 'package.json'), 'utf8')).version
const errors = []
function check(ok, message) {
  if (!ok) errors.push(message)
}
/** Same rules as electron/bundleSignature.ts (kept in sync by hand: this script is CJS and cannot import it). */
function verifyBundleSignature(dir, publicKeyPem, required, exact = false) {
  let sig
  try { sig = JSON.parse(fs.readFileSync(path.join(dir, 'SIGNATURE'), 'utf8')) } catch (e) { return `no readable SIGNATURE: ${e.message}` }
  if (sig.alg !== 'ed25519' || typeof sig.sig !== 'string' || !sig.files || typeof sig.files !== 'object') return 'SIGNATURE is malformed'
  const entries = Object.entries(sig.files)
  if (entries.length === 0 || entries.length > 5000) return `SIGNATURE lists ${entries.length} files`
  for (const [rel, digest] of entries) {
    if (!/^(?!\/)(?!.*(^|\/)\.\.(\/|$))[^\0]+$/.test(rel) || rel === 'SIGNATURE' || !/^[0-9a-f]{64}$/.test(digest)) return `bad entry ${JSON.stringify(rel)}`
  }
  const canonical = JSON.stringify(Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))
  let ok = false
  try { ok = crypto.verify(null, Buffer.from(canonical, 'utf8'), crypto.createPublicKey(publicKeyPem), Buffer.from(sig.sig, 'base64')) } catch (e) { return `signature check failed: ${e.message}` }
  if (!ok) return 'signature does not match the pinned public key'
  const own = (k) => Object.prototype.hasOwnProperty.call(sig.files, k)
  for (const rel of required) if (!own(rel)) return `${rel} is not covered by SIGNATURE`
  if (exact) {
    // 只验签的随包包:目录里除 SIGNATURE 外不许有清单之外的条目(播种用 bundleSignature.ts 的 exact 拒收同样的东西)
    const parents = new Set(Object.keys(sig.files).flatMap((rel) => rel.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))))
    const walk = (rel) => {
      for (const e of fs.readdirSync(rel ? path.join(dir, ...rel.split('/')) : dir, { withFileTypes: true })) {
        const child = rel ? `${rel}/${e.name}` : e.name
        if ((!rel && e.name === 'SIGNATURE' && e.isFile()) || (e.isFile() && own(child))) continue
        if (e.isDirectory() && parents.has(child)) { const hit = walk(child); if (hit) return hit; continue }
        return child
      }
      return null
    }
    const extra = walk('')
    if (extra) return `${extra} is not covered by SIGNATURE`
  }
  for (const [rel, digest] of Object.entries(sig.files)) {
    const file = path.join(dir, ...rel.split('/'))
    let stat
    try { stat = fs.lstatSync(file) } catch { return `${rel} is missing` }
    if (!stat.isFile()) return `${rel} is not a regular file`
    if (crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== digest) return `${rel} does not match its signed hash`
  }
  return null
}
function findResources(dir, depth = 0) {
  if (fs.existsSync(path.join(dir, 'app.asar'))) return [dir]
  if (depth > 5 || !fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() && !['node_modules', 'app.asar.unpacked', 'tangu-server', 'bundled-plugins'].includes(e.name)
      ? findResources(path.join(dir, e.name), depth + 1) : [])
}
const resources = process.argv[2] ? [path.resolve(process.argv[2])] : findResources(path.join(desktop, 'dist'))
check(resources.length > 0, 'No packaged app.asar found')
for (const dir of resources) {
  const archive = path.join(dir, 'app.asar')
  const readArchive = (file) => {
    // asar 在 Windows 内部按 path.sep 分目录；只用 '/' 会把存在的文件误报为缺失。
    try { return asar.extractFile(archive, path.normalize(file)).toString('utf8') }
    catch { errors.push(`${dir}: missing ${file}`); return '' }
  }
  const readJson = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) }
    catch { errors.push(`Missing or invalid ${file}`); return {} }
  }
  let pkg = {}
  try { pkg = JSON.parse(readArchive('package.json')) } catch { errors.push(`${archive}: invalid package.json`) }
  check(pkg.version === expectedVersion, `App version ${pkg.version} != ${expectedVersion}`)
  check(pkg.forsionBundleExtend === bundleExtend, 'Packaged distribution metadata differs from FORSION_BUNDLE_EXTEND')
  if (!bundleExtend) {
    check(!asar.listPackage(archive).some((entry) => /(?:^|\/)node_modules\/@forsion\/extend(?:\/|$)/.test(entry.replace(/\\/g, '/'))), 'NoExtend asar contains Extend')
  }
  const main = readArchive('out/main/main.js')
  check(main.includes('latest-no-extend') === !bundleExtend, 'Main process updater variant differs from FORSION_BUNDLE_EXTEND; rebuild the shell with the same value used for packaging')
  const preload = readArchive('out/preload/preload.mjs')
  for (const channel of ['permissions:status', 'permissions:request', 'permissions:verify', 'permissions:closeGuide']) {
    check(main.includes(channel) && preload.includes(channel), `Permission IPC missing from main/preload: ${channel}`)
  }
  check(main.includes('[builtin-plugins]'), 'Builtin plugin seeding missing from main')
  check(main.includes('[builtin-updates]'), 'Builtin plugin npm updater missing from main')
  check(main.includes('[engine-updates]') && /["'`]boot["'`],\s*["'`]launch\.js["'`]/.test(main), 'Engine npm updater / launcher spawn missing from main')
  check(main.includes('[cloud-host]') && preload.includes('cloud:present'), 'Builtin desktop-entry loader (cloudHost) missing from main/preload')
  check(preload.includes('desktopPermissionsStatus'), 'Permission status bridge missing')

  // 每个内置包:npm 上钉死的精确正式版(Dependabot 提 PR 升级;范围或本地 file: 依赖都会让安装包内容不可复现;
  // 刻意不收预发布版:安装包只带正式版。10-25 之前的 cmpVersion 把 0.5.9-rc.1 排在 0.5.9 之上,内置过预发布版,
  // 老桌面上同号正式版就永远换不上去;现在排序已改对,这条照旧守着),
  // 随包那份的 id / 版本对得上,带主进程半身的还要过清单里钉的公钥。
  for (const bundle of builtinBundles) {
    const bundleDir = path.join(dir, 'bundled-plugins', bundle.pkg.replace(/^@[^/]+\//, ''))
    if ((bundle.requires && !product[bundle.requires]) ||
        (bundle.requiresSpace && !product.spaces.includes(bundle.requiresSpace)) ||
        (!bundleExtend && bundle.id === 'forsion-extend')) {
      check(!fs.existsSync(bundleDir), `Unexpected ${bundle.pkg} in ${product.id}: ${bundleDir}`)
      continue
    }
    const pinned = pkg.dependencies?.[bundle.pkg] ?? ''
    check(/^\d+\.\d+\.\d+$/.test(pinned), `${bundle.pkg} dependency must be an exact release version, got "${pinned}"`)
    // 宿主删掉某块原生实现后要求的最低包版本(builtinBundles.json minVersion):钉着旧版 = 安装包静默少功能
    if (bundle.minVersion) {
      const cmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0 }
      check(cmp(pinned, bundle.minVersion) >= 0, `${bundle.pkg} pinned ${pinned} is below the ${bundle.minVersion} this desktop requires`)
    }
    const manifest = readJson(path.join(bundleDir, 'manifest.json'))
    const bundlePkg = readJson(path.join(bundleDir, 'package.json'))
    check(manifest.id === bundle.id, `Packaged ${bundle.pkg} manifest id "${manifest.id}" != ${bundle.id}`)
    check(manifest.version === pinned && bundlePkg.version === pinned, `Packaged ${bundle.pkg} ${bundlePkg.version} (manifest ${manifest.version}) differs from the pinned dependency ${pinned}`)
    check(!fs.existsSync(path.join(bundleDir, 'node_modules')), `Packaged ${bundle.pkg} ships node_modules`)
    if (bundle.desktop) {
      check(fs.existsSync(path.join(bundleDir, ...bundle.desktop.entry.split('/'))), `${bundle.pkg} desktop entry ${bundle.desktop.entry} missing`)
      const reason = verifyBundleSignature(bundleDir, bundle.desktop.signingKey, [bundle.desktop.entry, 'manifest.json'])
      check(!reason, `Packaged ${bundle.pkg} is not signed with the pinned key: ${reason}`)
    }
    if (bundle.signingKey) {
      // 只验签、不载主进程:播种按 manifest.main(缺省 main.js)整包验,打包那份验不过 = 装出去就被播种拒掉、插件静默缺失
      // 与 builtinPlugins.rendererEntry 同口径:缺省 main.js;非字符串拒;字符串要求已是规范相对路径(运行时会规整的写法这里直接拒,宁严)
      const main = manifest.main === undefined || manifest.main === null || manifest.main === '' ? 'main.js' : manifest.main
      const entryOk = typeof main === 'string' && path.posix.normalize(main) === main && !main.startsWith('/') && !main.startsWith('../')
      check(entryOk, `Packaged ${bundle.pkg} manifest main ${JSON.stringify(manifest.main)} is not a plain relative path`)
      const reason = entryOk ? verifyBundleSignature(bundleDir, bundle.signingKey, ['manifest.json', main], true) : null
      check(!reason, `Packaged ${bundle.pkg} is not signed with the pinned key: ${reason}`)
    }
  }
  let renderer = ''
  try {
    for (const entry of asar.listPackage(archive)) {
      const normalized = entry.replace(/\\/g, '/').replace(/^\//, '')
      if (normalized.startsWith('out/renderer/assets/') && normalized.endsWith('.js')) renderer += readArchive(normalized)
    }
  } catch { errors.push(`Cannot list ${archive}`) }
  check(renderer.includes('desktopPermissions.title'), 'Permission UI missing from renderer')

  if (product.agentBackend) verifyBackend(dir, readJson)
  console.log(`Checked packaged content: ${dir}`)
}

function verifyBackend(dir, readJson) {
  const engine = readJson(path.join(dir, 'tangu-server', 'package.json'))
  const imageWorker = path.join(dir, 'tangu-server', 'native', 'image-worker', 'target', 'release', process.platform === 'win32' ? 'forsion-image-worker.exe' : 'forsion-image-worker')
  try {
    const binary = fs.readFileSync(imageWorker)
    check(binary.length > 100_000, 'Bundled Rust image worker is unexpectedly small')
    if (process.platform === 'win32') {
      check(binary.subarray(0, 2).toString('ascii') === 'MZ', 'Bundled Rust image worker is not a Windows executable')
    } else if (process.platform === 'linux') {
      check(binary.subarray(0, 4).toString('ascii') === '\x7fELF', 'Bundled Rust image worker is not an ELF executable')
      check((fs.statSync(imageWorker).mode & 0o111) !== 0, 'Bundled Rust image worker is not executable')
    } else {
      check(['cffaedfe', 'cefaedfe', 'feedfacf', 'feedface'].includes(binary.subarray(0, 4).toString('hex')), 'Bundled Rust image worker is not a Mach-O executable')
      check((fs.statSync(imageWorker).mode & 0o111) !== 0, 'Bundled Rust image worker is not executable')
    }
  } catch { errors.push(`Missing bundled Rust image worker: ${imageWorker}`) }
  try { smokeImageWorker(dir) } catch (error) { errors.push(`Rust image worker protocol smoke failed: ${error.message}`) }
  const extensionDir = path.join(dir, 'tangu-server', 'browser-extension')
  check(fs.existsSync(path.join(extensionDir, 'manifest.json')), 'Bundled Chrome extension manifest missing')
  check(fs.existsSync(path.join(extensionDir, 'background.js')), 'Bundled Chrome extension background script missing')
  // 扩展本体是 Forsion Clip(npm @forsion/clip):引擎只认 manifest.key 钉死的那个扩展 ID,丢了 key 就连不上
  check(!!readJson(path.join(extensionDir, 'manifest.json')).key, 'Bundled Chrome extension has no fixed key (Tangu engine only accepts its pinned ID)')
  check(engine.version === expectedEngineVersion, `Engine version ${engine.version} != ${expectedEngineVersion}`)
  const host = readJson(path.join(dir, 'tangu-server', 'desktop-host.json'))
  check(host.version === expectedVersion, `Engine host version ${host.version} != desktop ${expectedVersion}`)
  // 引擎的 npm 热更新:桌面与终端都经安装包里的启动器拉起引擎,由它在自带的 dist 与下载的新版之间挑。启动器或它的判定
  // 模块没进包 = 这条通道在这一版里静默不存在;验新版用的公钥编在 signingKey.js 里,必须是一把能解析的 ed25519 公钥。
  // Tangu 界面半身(界面热更新 4b):打包版从这里求值,缺了它就只能落到编进宿主的那份(最后一道兜底),热更新的界面也不会被换上
  const luoshu = path.join(dir, 'bundled-plugins', 'forsion-luoshu')
  for (const file of ['manifest.json', 'main.js', 'spaces/luoshu/space.json', 'tangu-plugins/luoshu/tangu-plugin.json', 'tangu-plugins/luoshu/index.mjs', 'tangu-plugins/luoshu/store.mjs']) {
    check(fs.existsSync(path.join(luoshu, file)), 'Luoshu bundle missing ' + file)
  }
  const ui = path.join(dir, 'tangu-server', 'ui', 'main.js')
  check(fs.existsSync(ui) && /\/\/# sourceURL=forsion-core:\/\/tangu\/main\.js\s*$/.test(fs.readFileSync(ui, 'utf8')), 'Tangu UI bundle missing or truncated: tangu-server/ui/main.js')
  const boot = path.join(dir, 'tangu-server', 'dist', 'boot')
  for (const file of ['launch.js', 'overlay.js', 'signingKey.js']) {
    check(fs.existsSync(path.join(boot, file)), `Engine launcher file missing: tangu-server/dist/boot/${file}`)
  }
  for (const file of ['standalone.js', 'LICENSES.txt']) {
    check(fs.existsSync(path.join(dir, 'tangu-server', 'dist', 'bundle', file)), `Single-file engine missing: tangu-server/dist/bundle/${file}`)
  }
  try {
    const pem = /-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/.exec(fs.readFileSync(path.join(boot, 'signingKey.js'), 'utf8'))
    check(!!pem && crypto.createPublicKey(pem[0]).asymmetricKeyType === 'ed25519', 'Engine update signing key is not an ed25519 public key')
  } catch (e) { errors.push(`Engine update signing key unreadable: ${e.message}`) }

  const cu = path.join(dir, 'bundled-plugins', 'tangu-computer-use')
  check(fs.existsSync(path.join(cu, 'tangu-plugins', 'computer-use', 'dist', 'index.js')), 'CU engine bundle missing')
  check(fs.existsSync(path.join(cu, 'scripts', 'setup-helper.mjs')), 'CU setup script missing')
  // Verify sealed App ZIPs, not only loose bridge files. ZIP transport prevents
  // afterPack --deep signing from replacing the helper's original identity.
  try { execFileSync(process.execPath, [path.join(cu, 'scripts', 'verify-macos-bundles.mjs')], { stdio: 'pipe' }) }
  catch (error) { errors.push(`Invalid sealed CU app bundle: ${error.stderr?.toString() || error.message}`) }
  // The bundled helper must be signed with CU's release Developer ID (releaseTeamId in its macos-bundle.mjs), with
  // the hardened runtime and a secure timestamp. Any other signer changes the designated requirement and every Mac
  // user would lose the Accessibility and Screen Recording grants; a helper without runtime / timestamp makes Apple
  // reject the whole app at notarization (forty minutes into a mac build). Never bundle a local `build:native` output.
  let packagePin
  try { packagePin = /releaseTeamId = '([A-Z0-9]{10})'/.exec(fs.readFileSync(path.join(cu, 'scripts', 'macos-bundle.mjs'), 'utf8'))?.[1] } catch { /* reported below */ }
  check(packagePin === CU_RELEASE_TEAM_ID, `CU package pins signing team ${packagePin ?? '(none)'}, Desktop expects ${CU_RELEASE_TEAM_ID}`)
  if (process.platform === 'darwin') {
    for (const arch of ['arm64', 'x64']) {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cu-signer-'))
      try {
        execFileSync('/usr/bin/ditto', ['-x', '-k', path.join(cu, 'prebuilt', 'macos', arch, 'tangu-computer-use.app.zip'), temp])
        const shown = spawnSync('/usr/bin/codesign', ['-d', '-vv', '-r-', path.join(temp, 'tangu-computer-use.app')], { encoding: 'utf8' })
        const out = `${shown.stdout}${shown.stderr}`
        const team = /^TeamIdentifier=(.*)$/m.exec(out)?.[1]?.trim() ?? '(none)'
        const designated = /^(?:# )?designated => (.*)$/m.exec(out)?.[1]?.trim() ?? '(none)'
        check(team === CU_RELEASE_TEAM_ID && designated === CU_DESIGNATED,
          `Bundled CU macOS ${arch} helper is not signed with the Developer ID of team ${CU_RELEASE_TEAM_ID} (team ${team}; designated => ${designated})`)
        check(/^CodeDirectory .*flags=\S*runtime/m.test(out), `Bundled CU macOS ${arch} helper lacks the hardened runtime; notarization would reject the app`)
        check(/^Timestamp=/m.test(out), `Bundled CU macOS ${arch} helper has no secure timestamp; notarization would reject the app`)
      } catch (error) {
        errors.push(`Cannot inspect bundled CU macOS ${arch} helper: ${error.message}`)
      } finally {
        fs.rmSync(temp, { recursive: true, force: true })
      }
    }
  }
  for (const platform of ['windows', 'linux']) {
    check(!fs.existsSync(path.join(cu, 'native', platform, 'bridge-rs', 'target')), `Rust build cache leaked into packaged CU (${platform})`)
  }
  for (const arch of ['arm64', 'x64']) {
    const file = path.join(cu, 'prebuilt', 'macos', arch, 'bridge')
    try {
      const binary = fs.readFileSync(file)
      check(binary.length > 100_000 && binary.includes(Buffer.from('permissionStatus')), `macOS ${arch} helper missing permission protocol`)
      if (process.platform !== 'win32') check((fs.statSync(file).mode & 0o111) !== 0, `macOS ${arch} helper is not executable`)
    } catch { errors.push(`Missing ${file}`) }
  }
  if (process.platform === 'win32') {
    const file = path.join(cu, 'prebuilt', 'windows', 'windows-bridge.exe')
    try {
      const binary = fs.readFileSync(file)
      check(binary.length > 100_000 && binary.subarray(0, 2).toString() === 'MZ', 'Windows native helper missing/invalid')
      // 导入表里的 DLL 名是明文:出现 VC++ 运行库那一族即动态链接了它,没装 VC++ 运行库的机器上 helper 起不来。
      const vcRuntime = binary.toString('latin1').match(/\b(?:vcruntime|msvcr|msvcp|concrt|vccorlib|vcomp|vcamp)\d+(?:_\w+)?\.dll/i)
      check(!vcRuntime, `Windows native helper needs ${vcRuntime?.[0]} (build with +crt-static)`)
    } catch { errors.push(`Missing ${file}`) }
  }
  if (process.platform === 'linux') {
    const file = path.join(cu, 'prebuilt', 'linux', process.arch, 'linux-bridge')
    try {
      const binary = fs.readFileSync(file)
      check(binary.length > 100_000 && binary.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'Linux native helper missing/invalid')
      check((fs.statSync(file).mode & 0o111) !== 0, 'Linux native helper is not executable')
    } catch { errors.push(`Missing ${file}`) }
  }
}
if (errors.length) {
  console.error(errors.map((e) => `✗ ${e}`).join('\n'))
  process.exit(1)
}
console.log(`Release content verified (${product.id}, ${expectedVersion}, ${bundleExtend ? 'default' : 'NoExtend'})`)
