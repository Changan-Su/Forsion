// macOS 系统桌面小组件:把 WidgetKit 扩展 + 写快照的小助手编进 .app,并按各自 entitlements 签名。
//   Contents/PlugIns/ForsionWidget.appex      扩展(沙盒 + App Group),源码 native/widget-macos/ForsionWidget.swift
//   Contents/MacOS/forsion-widget-helper      助手(App Group;写 group 容器 + reloadAllTimelines + placed),源码 WidgetHelper.swift
//   两者都带 WidgetShared.swift(配置意图「显示 / Show」)。扩展另要 App Intents 元数据(Contents/Resources/Metadata.appintents):
//   swiftc 只编不出它,得 -emit-const-values-path 再跑 Xcode 的 appintentsmetadataprocessor;没有它系统「编辑小组件」里不出选单。
//   本机单独编一遍看看:`node build/widget-macos.cjs <输出目录>`(不签名、不进包)。
// 只给全家桶(product.id === 'forsion')加。非 mac / 没有 swiftc → 跳过打一行日志;swiftc 在但编译 / 拷贝失败:
// Developer ID 构建(strict)直接失败,ad-hoc 本地构建打警告跳过。Developer ID 签名时扩展或助手缺失也失败。
// ⚠️ 扩展必须单独带自己的 entitlements 签:整包 `codesign --deep` 会把扩展按宿主参数重签、丢掉 app-sandbox,
//    WidgetKit 就不认它了(探针 probe/macos-widget-0 实测)。afterPack 的 ad-hoc 路径调 signAdhoc,
//    Developer ID 路径由 sign-mac.cjs 调 signDeveloperId(electron-builder 的 entitlementsInherit 会套到所有嵌套程序上)。
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')

const TEAM_ID = 'F3DBC75233'
const APPEX = 'ForsionWidget.appex'
const HELPER = 'forsion-widget-helper'
const SRC = path.join(__dirname, '..', 'native', 'widget-macos')

/** group id / 扩展 id / 助手签名 id 都从 product.appId 推出:扩展 id 必须以宿主 id 为前缀。 */
function widgetIds(appId) {
  return { group: `${TEAM_ID}.${appId}`, extId: `${appId}.widget`, helperId: `${appId}.widget-helper` }
}

const appexPath = (app) => path.join(app, 'Contents', 'PlugIns', APPEX)
const helperPath = (app) => path.join(app, 'Contents', 'MacOS', HELPER)

function plistEntitlements(group, sandbox) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${sandbox ? '<key>com.apple.security.app-sandbox</key><true/>\n' : ''}<key>com.apple.security.application-groups</key><array><string>${group}</string></array>
</dict></plist>
`
}

/** 扩展 / 助手各自的 entitlements 写到临时目录(group id 随产品变,不入库)。 */
function writeEntitlements(group) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-widget-ent-'))
  const ext = path.join(dir, 'extension.entitlements')
  const helper = path.join(dir, 'helper.entitlements')
  fs.writeFileSync(ext, plistEntitlements(group, true))
  fs.writeFileSync(helper, plistEntitlements(group, false))
  return { dir, ext, helper }
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function appexInfoPlist({ extId, group, version, build, sdk }) {
  const kv = (k, v) => `<key>${k}</key><string>${esc(v)}</string>`
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${kv('CFBundleIdentifier', extId)}
${kv('CFBundleExecutable', 'ForsionWidget')}
${kv('CFBundleName', 'ForsionWidget')}
${kv('CFBundleDisplayName', 'Forsion')}
${kv('CFBundlePackageType', 'XPC!')}
${kv('CFBundleShortVersionString', version)}
${kv('CFBundleVersion', build)}
${kv('CFBundleInfoDictionaryVersion', '6.0')}
${kv('CFBundleDevelopmentRegion', 'en')}
<key>CFBundleLocalizations</key><array><string>en</string><string>zh-Hans</string></array>
${kv('LSMinimumSystemVersion', '14.0')}
<key>CFBundleSupportedPlatforms</key><array><string>MacOSX</string></array>
${kv('DTPlatformName', 'macosx')}
${kv('DTSDKName', `macosx${sdk.version}`)}
${kv('DTPlatformVersion', sdk.version)}
${kv('DTSDKBuild', sdk.build)}
${kv('DTPlatformBuild', sdk.build)}
<key>NSExtension</key><dict>${kv('NSExtensionPointIdentifier', 'com.apple.widgetkit-extension')}</dict>
${kv('ForsionAppGroup', group)}
</dict></plist>
`
}

const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function sdkInfo() {
  try {
    return {
      path: sh('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path']),
      version: sh('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version']),
      build: sh('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-build-version']),
      swiftc: sh('/usr/bin/xcrun', ['--find', 'swiftc']),
    }
  } catch { return null }
}

/** 两种架构各编一遍再 lipo(同 space-launcher:Intel 包换成 Apple Silicon 包也照用)。constValues:arm64 那遍顺带出 App Intents 常量表。 */
function compileUniversal(swiftc, sdk, work, name, srcs, args, minOs, constValues) {
  const slices = ['arm64', 'x86_64'].map((arch) => {
    const out = path.join(work, `${name}-${arch}`)
    const extra = constValues && arch === 'arm64'
      ? ['-wmo', '-emit-const-values-path', constValues, '-Xfrontend', '-const-gather-protocols-file', '-Xfrontend', writeConstProtocols(work)]
      : []
    execFileSync(swiftc, ['-O', '-target', `${arch}-apple-macos${minOs}`, '-sdk', sdk, ...args, ...extra, ...srcs, '-o', out],
      { stdio: ['ignore', 'inherit', 'inherit'] })
    return out
  })
  const out = path.join(work, name)
  execFileSync('/usr/bin/lipo', ['-create', ...slices, '-output', out])
  return { out, arm64: slices[0] }
}

/** App Intents 要收集常量的协议(同 Xcode 生成的 const_extract_protocols.json)。 */
const CONST_PROTOCOLS = ['AppIntent', 'EntityQuery', 'AppEntity', 'TransientEntity', 'AppEnum', 'AppShortcutProviding', 'AppShortcutsProvider',
  'AnyResolverProviding', 'AppIntentsPackage', 'DynamicOptionsProvider', 'WidgetConfigurationIntent', '_IntentValueRepresentable', '_AssistantIntentsProvider', 'IntentValueQuery']
function writeConstProtocols(work) {
  const f = path.join(work, 'const-protocols.json')
  if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(CONST_PROTOCOLS))
  return f
}

/** 扩展的 App Intents 元数据 → <outDir>/Metadata.appintents。核一遍里面有配置意图和它的「choice」参数,没有就抛错。 */
function extractIntentsMetadata({ sdk, work, srcs, constValues, binary, outDir }) {
  const toolchain = path.dirname(path.dirname(path.dirname(sdk.swiftc)))
  let xcodeVersion = ''
  try { xcodeVersion = (sh('/usr/bin/xcodebuild', ['-version']).match(/Build version (\S+)/) || [])[1] || '' } catch { /* 只装了命令行工具 */ }
  const srcList = path.join(work, 'intents-sources.txt')
  const constList = path.join(work, 'intents-consts.txt')
  fs.writeFileSync(srcList, srcs.join('\n') + '\n')
  fs.writeFileSync(constList, constValues + '\n')
  fs.mkdirSync(outDir, { recursive: true })
  execFileSync('/usr/bin/xcrun', ['appintentsmetadataprocessor', '--output', outDir, '--toolchain-dir', toolchain, '--module-name', 'ForsionWidget',
    '--sdk-root', sdk.path, '--xcode-version', xcodeVersion || '0', '--platform-family', 'macOS', '--deployment-target', '14.0',
    '--target-triple', 'arm64-apple-macos14.0', '--source-file-list', srcList, '--swift-const-vals-list', constList, '--binary-file', binary],
  { stdio: ['ignore', 'pipe', 'pipe'] })
  const actions = path.join(outDir, 'Metadata.appintents', 'extract.actionsdata')
  const data = JSON.parse(fs.readFileSync(actions, 'utf8'))
  const intent = data.actions && data.actions.ShowWidgetIntent
  if (!intent || !(intent.parameters || []).some((p) => p.name === 'choice')) throw new Error('App Intents 元数据里没有 ShowWidgetIntent.choice')
}

/** 配置意图的文案(「显示 / Show」等;选单里的分组名、组件名跟 Forsion 界面语言,来自宿主写的清单)。 */
const INTENT_STRINGS = {
  en: { Show: 'Show', Forsion: 'Forsion', Widget: 'Widget', 'Choose which Forsion widget to show': 'Choose which Forsion widget to show' },
  'zh-Hans': { Show: '显示', Forsion: 'Forsion', Widget: '小组件', 'Choose which Forsion widget to show': '选择显示哪个 Forsion 小组件' },
}
function writeIntentStrings(resources) {
  const q = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  for (const [lang, table] of Object.entries(INTENT_STRINGS)) {
    const dir = path.join(resources, `${lang}.lproj`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'Localizable.strings'), Object.entries(table).map(([k, v]) => `${q(k)} = ${q(v)};`).join('\n') + '\n')
  }
}

const EXT_SRCS = ['ForsionWidget.swift', 'WidgetShared.swift'].map((f) => path.join(SRC, f))
const HELPER_SRCS = ['WidgetHelper.swift', 'WidgetShared.swift'].map((f) => path.join(SRC, f))

/** 编扩展(含 App Intents 元数据)与助手到 work 下;返回各自路径。任一步失败抛错。 */
function compileWidget(sdk, work) {
  const constValues = path.join(work, 'ForsionWidget.swiftconstvalues')
  const ext = compileUniversal(sdk.swiftc, sdk.path, work, 'ForsionWidget', EXT_SRCS,
    ['-parse-as-library', '-application-extension', '-module-name', 'ForsionWidget', '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain'], '14.0', constValues)
  const resources = path.join(work, 'Resources')
  extractIntentsMetadata({ sdk, work, srcs: EXT_SRCS, constValues, binary: ext.arm64, outDir: resources })
  writeIntentStrings(resources)
  // 助手和扩展同一个模块名:decode 桌面实例的配置要认得同一个意图类型(placed 低于 macOS 14 直接退出 1)
  const helper = compileUniversal(sdk.swiftc, sdk.path, work, HELPER, HELPER_SRCS, ['-parse-as-library', '-module-name', 'ForsionWidget'], '11.0')
  return { ext: ext.out, helper: helper.out, resources }
}

/** 扩展 id 以宿主**写进 Info.plist 的** CFBundleIdentifier 为前缀(打包器会规范化 appId,如 _ → -;= product.appId 时两者一致)。
 *  编好放进 .app;放进去了返回 true。非 mac / 非全家桶 / 没 swiftc → 跳过返回 false;编译 / 拷贝失败:strict 抛错,否则警告返回 false。 */
function embedMacWidget({ appPath, product, appId = product.appId, strict = false }) {
  if (process.platform !== 'darwin' || product.id !== 'forsion') return false
  const sdk = sdkInfo()
  if (!sdk) {
    console.log('[widget-macos] 没有 swiftc / macOS SDK(未装 Xcode 命令行工具?)→ 跳过系统桌面小组件')
    return false
  }
  const hostPlist = path.join(appPath, 'Contents', 'Info.plist')
  const readHost = (key) => { try { return sh('/usr/bin/plutil', ['-extract', key, 'raw', hostPlist]) } catch { return '' } }
  const { group, extId } = widgetIds(readHost('CFBundleIdentifier') || appId)
  const version = readHost('CFBundleShortVersionString') || '1.0.0'
  const build = readHost('CFBundleVersion') || version
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-widget-build-'))
  const appex = appexPath(appPath)
  try {
    const { ext, helper, resources } = compileWidget(sdk, work)
    fs.rmSync(appex, { recursive: true, force: true })
    fs.mkdirSync(path.join(appex, 'Contents', 'MacOS'), { recursive: true })
    fs.cpSync(resources, path.join(appex, 'Contents', 'Resources'), { recursive: true })
    fs.copyFileSync(ext, path.join(appex, 'Contents', 'MacOS', 'ForsionWidget'))
    fs.chmodSync(path.join(appex, 'Contents', 'MacOS', 'ForsionWidget'), 0o755)
    fs.writeFileSync(path.join(appex, 'Contents', 'Info.plist'), appexInfoPlist({ extId, group, version, build, sdk }))
    fs.copyFileSync(helper, helperPath(appPath))
    fs.chmodSync(helperPath(appPath), 0o755)
    console.log(`[widget-macos] 已放入 ${APPEX}(${extId})与 ${HELPER},App Group ${group}`)
    return true
  } catch (error) {
    fs.rmSync(appex, { recursive: true, force: true })
    fs.rmSync(helperPath(appPath), { force: true })
    if (strict) throw new Error(`[widget-macos] Developer ID 构建里系统桌面小组件编译 / 拷贝失败:${error.message}`)
    console.warn(`[widget-macos] ⚠️ 编译 / 拷贝失败,本地 ad-hoc 包跳过系统桌面小组件:${error.message.split('\n')[0]}`)
    return false
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

/** 包里有扩展就从它的 Info.plist 读 group(签名阶段不依赖 FORSION_PRODUCT)。没有 → null。 */
function bundledWidget(appPath) {
  const appex = appexPath(appPath)
  if (!fs.existsSync(path.join(appex, 'Contents', 'Info.plist'))) return null
  const plist = path.join(appex, 'Contents', 'Info.plist')
  const group = sh('/usr/bin/plutil', ['-extract', 'ForsionAppGroup', 'raw', plist])
  const extId = sh('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', plist])
  return { appex, helper: helperPath(appPath), group, helperId: extId.replace(/\.widget$/, '.widget-helper') }
}

/** ad-hoc 路径(afterPack 在整包 --deep 之后调):扩展、助手带各自 entitlements 重签,再不带 --deep 重签外壳封进新的 CDHash。 */
function signAdhoc(appPath) {
  const w = bundledWidget(appPath)
  if (!w) return false
  const ent = writeEntitlements(w.group)
  try {
    if (fs.existsSync(w.helper)) execFileSync('codesign', ['--force', '--sign', '-', '--identifier', w.helperId, '--entitlements', ent.helper, w.helper], { stdio: 'inherit' })
    execFileSync('codesign', ['--force', '--sign', '-', '--entitlements', ent.ext, w.appex], { stdio: 'inherit' })
    execFileSync('codesign', ['--force', '--sign', '-', appPath], { stdio: 'inherit' })
  } finally { fs.rmSync(ent.dir, { recursive: true, force: true }) }
  console.log('[widget-macos] ad-hoc:扩展 / 助手已按各自 entitlements 重签,外壳重封')
  return true
}

/** Developer ID 路径(sign-mac.cjs 在 electron-builder 签外壳前调):hardened runtime + 时间戳,签完的路径记进 signed
 *  让上游签名器跳过(它对扩展里的可执行文件会套 entitlementsInherit)。 */
async function signDeveloperId({ app, identity, keychain, signed, run, expected = (process.env.FORSION_PRODUCT || 'forsion') === 'forsion' }) {
  const w = bundledWidget(app)
  if (!w) {
    if (expected) throw new Error(`[mac-sign] 全家桶 Developer ID 包里缺系统桌面小组件扩展 ${APPEX}(afterPack 没放进去)`)
    return
  }
  if (!fs.existsSync(w.helper)) throw new Error(`[mac-sign] 包里有 ${APPEX} 却缺助手 Contents/MacOS/${HELPER}`)
  const ent = writeEntitlements(w.group)
  const base = ['--force', '--sign', identity, '--timestamp', '--options', 'runtime']
  if (keychain) base.push('--keychain', keychain)
  try {
    await run('codesign', [...base, '--identifier', w.helperId, '--entitlements', ent.helper, w.helper])
    signed.add(w.helper)
    await run('codesign', [...base, '--entitlements', ent.ext, w.appex])
    signed.add(w.appex)
    signed.add(path.join(w.appex, 'Contents', 'MacOS', 'ForsionWidget'))
  } finally { fs.rmSync(ent.dir, { recursive: true, force: true }) }
  // 签完核一遍:团队对得上 group 前缀,entitlements 是该有的值(别的团队的证书签出来扩展进不了这个 group)
  for (const [target, sandbox] of [[w.appex, true], [w.helper, false]]) {
    const detail = spawnSync('/usr/bin/codesign', ['-dv', target], { encoding: 'utf8' }).stderr || '' // -dv 写在 stderr
    const ents = sh('/usr/bin/codesign', ['-d', '--entitlements', '-', '--xml', target])
    const team = (detail.match(/TeamIdentifier=(\S+)/) || [])[1]
    if (team !== TEAM_ID) throw new Error(`[mac-sign] ${path.basename(target)} 的签名团队是 ${team || '无'},App Group ${w.group} 要求 ${TEAM_ID}`)
    if (!ents.includes(`<string>${w.group}</string>`) || ents.includes('com.apple.security.app-sandbox') !== sandbox) {
      throw new Error(`[mac-sign] ${path.basename(target)} 的 entitlements 不对:${ents}`)
    }
  }
  console.log('[mac-sign] 系统桌面小组件扩展 / 助手已按各自 entitlements 签名')
}

module.exports = { widgetIds, writeEntitlements, appexInfoPlist, embedMacWidget, compileWidget, sdkInfo, bundledWidget, signAdhoc, signDeveloperId, APPEX, HELPER }

// 本机单独编一遍(不签名、不进包):node build/widget-macos.cjs [输出目录]
if (require.main === module) {
  const sdk = sdkInfo()
  if (!sdk) { console.error('[widget-macos] 没有 swiftc / macOS SDK'); process.exit(1) }
  const out = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-widget-out-')))
  fs.mkdirSync(out, { recursive: true })
  const r = compileWidget(sdk, out)
  console.log(`[widget-macos] 扩展 ${r.ext}\n[widget-macos] 助手 ${r.helper}\n[widget-macos] 元数据 ${r.resources}`)
}
