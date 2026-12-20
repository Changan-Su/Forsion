/** 产品档案驱动的 electron-builder 配置(原 package.json build 段迁出至此)。
 *  FORSION_PRODUCT 选 products/<id>.json(缺省 forsion=全家桶,值与迁出前一致,零行为变化);
 *  agentBackend=false 的单品变体不捆 tangu-server 与内置 Python(约 -265MB),
 *  beforeBuild(fetch-python)/afterPack(better-sqlite3 重建)按同一档案短路。 */
const { selectProduct } = require('./build/product.cjs')
const { join } = require('path')
const { backendDependencyFilter } = require('./build/backend-dependencies.cjs')
const { sharedAssociationsFor, officeAssociationsFor, createNsisInclude } = require('./build/file-associations.cjs')
// builder 26.15.3's modern 7za auto-selects ARM64 for bundled ARM PE files, but
// NSIS's install-time decoder cannot read that filter (#9983). Pin every build
// entry (including cross-host --win) to the compatible lossless BCJ filter.
process.env.ELECTRON_BUILDER_7Z_FILTER = 'BCJ'
// 内置插件捆绑包清单(单一来源;electron/builtinPlugins.ts 播种、builtinUpdates 更新、release-content.check 核对都读它)。
const builtinBundles = require('./electron/builtinBundles.json')
const { bundleExtend, artifactSuffix, updateChannel } = require('./build/distribution.cjs')
const bundledDirName = (pkg) => pkg.replace(/^@[^/]+\//, '')
// Developer ID certificate AND complete notarization credentials → sign + notarize the mac app (see `mac` below).
// Either half missing keeps the ad-hoc path: a Developer ID signature without notarization is still blocked by
// Gatekeeper, and a half-configured CI would otherwise fail late inside electron-builder.
const macDeveloperId = Boolean(
  (process.env.CSC_LINK || process.env.CSC_NAME || process.env.CSC_KEYCHAIN) &&
    ((process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER) ||
      process.env.APPLE_KEYCHAIN_PROFILE),
)

const { product, icon, digest, pluginDir, logo } = selectProduct()
const isolated = product.isolated === true

// 设备互联的「设备页」web 构建(unitWeb 静态壳):agent 变体必捆。缺产物直接失败而不是静默跳过 ——
// 装机版出「本机未捆构建」提示页是死路(用户没有仓库脚本可跑)。dist/pack 链已前置 build:unitweb;
// 其他入口(手敲 electron-builder)由这里兜底。
const { existsSync } = require('fs')
if (product.agentBackend && !isolated && !existsSync(join(__dirname, 'unit-web-dist', 'index.html'))) {
  throw new Error('缺 unit-web-dist(设备页 web 构建):先跑 node scripts/build-unit-web.mjs')
}

// This CI path has a complete Developer ID identity, App Store Connect key and
// the Genesis artifact naming policy. Other local/product builds keep the stock targets.
const reuseNotaryZip = process.env.FORSION_MAC_UPDATE_ZIP === '1' && macDeveloperId &&
  product.id === 'forsion' && Boolean(process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER)

module.exports = {
  ...(reuseNotaryZip ? {
    afterSign: './build/notarize-update-zip.cjs',
    artifactBuildCompleted: './build/finalize-mac-dmg.cjs',
  } : {}),
  appId: product.appId,
  productName: product.productName,
  beforeBuild: 'build/beforeBuild.cjs',
  afterPack: 'build/afterPack.cjs',
  // 更新 feed:仅全家桶(M2 给各单品建独立 release 仓后按档案配置;无 publish 则不产 latest*.yml)。
  ...(product.id === 'forsion'
    ? { publish: { provider: 'github', owner: 'Changan-Su', repo: 'Forsion', channel: updateChannel } }
    : {}),
  // ⚠️ 这里**完全不产生 beta*.yml**,而且这是对的 —— 别照着「版本号带 -beta.1 就该写 beta.yml」去改。
  // 2026-07-31 发 v2.7.4-beta.1 时读源码 + 看真实产物实证的三段机制:
  //  ① electron-builder:`detectUpdateChannel`(默认开)确实从版本号 prerelease 段算出 'beta',但
  //     `PublishManager.getResolvedPublishConfig()` **只把它写回 generic(与暴露 checkAndResolveOptions 的
  //     provider)的 options.channel**;github 那条分支直接 return,`options.channel` 始终 undefined
  //     → `computeChannelNames()` 拿到 'latest' → **无论正式版还是 beta,产物都是 latest*.yml**。
  //  ② 客户端 electron-updater 自己补上:beta 用户(allowPrerelease=true)遇到 prerelease tag 会先试
  //     `beta.yml`,404 之后有一条显式回退到 `latest.yml`(GitHubProvider.js 里的注释原文
  //     "Allow fallback to `latest.yml`")。所以 beta 包照样装得上,也照样能升到后续正式版。
  //  ③ 正式版用户看不见 beta,靠的**不是**清单文件分流,而是 allowPrerelease=false 时走
  //     `getLatestTagName()` → GitHub 的 `/releases/latest` 端点按定义排除 prerelease。
  // 于是本开关对我们是空转的(`computeChannelNames()` 第一行就对 provider==='github' 返回单通道),
  // 留着只是为了将来换 generic 更新服务器时不必重想。
  generateUpdatesFilesForAllChannels: true,
  // forsion:// deep link:mac 写进 Info.plist CFBundleURLTypes;win 由运行时 setAsDefaultProtocolClient
  // 写注册表(NSIS 装机即生效);linux AppImage 无自动 .desktop 安装,用户需自行集成(appimaged 等)——
  // electron-builder 会把 protocols 合入生成的 .desktop 的 MimeType(x-scheme-handler/forsion)。
  protocols: isolated ? [] : [{ name: 'Forsion', schemes: ['forsion'] }],
  // 外部文件打开(Finder 打开方式 / 拖到 Dock / 双击):文件进 wsfile 临时标签页,不导入笔记库(main.ts deliverOpenFile)。
  // mac:.pdf 只登记成 Alternate(出现在「打开方式」里,不顶掉 Preview);.md 给 Default,没别的应用认领时 Forsion 就是默认。
  // .docx/.xlsx/.pptx 同 .pdf:Viewer + Alternate,只进「打开方式」,由认领这些后缀的插件只读打开;宏后缀与 .csv 不登记。
  // win:NSIS 装机写 HKCU\Software\Classes\.<ext> 的默认 ProgID + OpenWithProgids —— Win10+ 用户选过的(UserChoice,
  // 如 Edge 打 PDF)不受影响,.md 这种没人认领的会直接归 Forsion。name 即 ProgID,卸载时整键删除 → 必须带 Forsion 前缀免得撞别家,
  // 还得按产品分开(全家桶 / Amadeus / Basic 可同装,共用一个 ProgID 会互相覆盖命令、卸一个删掉另一个的)。
  // Office 三项只挂在 mac / win 上(Linux .desktop 的 MimeType 没有 rank,会成为无人认领时的兜底默认)。
  fileAssociations: isolated ? [] : sharedAssociationsFor(product.id),
  artifactName: product.artifactPrefix + artifactSuffix + '-${version}-${arch}.${ext}',
  extraMetadata: {
    forsionBundleExtend: bundleExtend,
    ...(isolated ? { name: 'isolated-' + product.id, productName: product.productName, isolatedProduct: digest } : {}),
  },
  files: [
    'out/**/*',
    'node_modules/**/*',
    '!node_modules/.bin',
    // MSVC incremental-link intermediates change on every Windows build.
    // node-pty loads the emitted .node/.dll/.exe files.
    '!node_modules/node-pty/build/**/*.{iobj,ipdb,tlog,obj}',
    '!node_modules/**/*.{d.ts,map,md,markdown}',
    '!node_modules/typescript/**',
    '!node_modules/vite/**',
    '!node_modules/vitest/**',
    '!node_modules/@vitest/**',
    '!node_modules/@vitejs/**',
    '!node_modules/electron/**',
    '!node_modules/electron-builder/**',
    '!node_modules/electron-vite/**',
    // 字体包只在 build/gen-fonts.cjs 生成阶段用到,产物已裁进 frontend/public/fonts(约 13M)。
    // 不排除的话整包会再进来约 130M(noto-sans-sc 75M + lxgw-wenkai 53M),体积目标全废。
    '!node_modules/@fontsource/**',
    '!node_modules/@fontsource-variable/**',
    '!node_modules/app-builder-lib/**',
    '!node_modules/dmg-builder/**',
    '!node_modules/esbuild/**',
    '!node_modules/@esbuild/**',
    '!node_modules/rollup/**',
    '!node_modules/@rollup/**',
    '!node_modules/@types/**',
    // 内置插件捆绑包走 extraResources(见下),不进 asar 双份。
    ...builtinBundles.map((b) => `!node_modules/${b.pkg}/**`),
  ],
  // sherpa-onnx-node(本地语音识别)是原生插件:.node + onnxruntime 动态库不能从 asar 内加载,整体解包。
  // node-pty(内置终端)同理,且它还要 **exec** spawn-helper / winpty-agent.exe —— asar 里的文件不能执行。
  asarUnpack: [
    '**/node_modules/sherpa-onnx-node/**',
    '**/node_modules/sherpa-onnx-{darwin,linux,win}-*/**',
    '**/node_modules/node-pty/**',
  ],
  // ⚠️extraResources 只能有这一处(对象字面量重复键=后者静默覆盖前者,v2.6.8 曾因此丢 LICENSE)。
  extraResources: [
    ...(isolated ? [
      { from: pluginDir, to: 'product-plugin' },
      { from: '../LICENSE', to: 'licenses/host/LICENSE' },
      { from: '../NOTICE', to: 'licenses/host/NOTICE' },
      { from: '../tangu-agent/LICENSE', to: 'licenses/engine/LICENSE' },
    ] : []),
    // remotesync 层含 Apache-2.0 改编代码(remotely-save):分发包必须携带其 LICENSE/NOTICE(License 4(a)/4(d))
    { from: 'electron/remotesync/LICENSE', to: 'licenses/remotesync/LICENSE' },
    { from: 'electron/remotesync/NOTICE.md', to: 'licenses/remotesync/NOTICE.md' },
    // 托盘/菜单栏图标:运行时主进程读 resources/tray.png(build/ 不进包,故显式复制)。
    { from: logo || 'build/icon.png', to: 'tray.png' },
    // 内置插件捆绑包(electron/builtinPlugins.ts 启动时播种进 <home>/plugins/):来源是 package.json 钉死的 npm
    // 精确版本装进 node_modules 的包;放 resources 而非 asar —— 引擎是独立 node 进程,原地读 asar 里的目录读不到。
    // 落点目录名 = 包名去 scope(builtinPlugins.bundledDirName),两边同一约定;清单里每个包都要在,少了
    // release-content.check 会红(不再静默漏包)。清单 requires: 'agentBackend' 的(电脑操作)只进带 agent 后端的档案;
    // Forsion Extend 缺省全档案都带;FORSION_BUNDLE_EXTEND=0 另出不捆云插件的安装包。
    ...builtinBundles.filter((b) => !isolated && (!b.requires || product[b.requires]) && (!b.requiresSpace || product.spaces.includes(b.requiresSpace)) && (bundleExtend || b.id !== 'forsion-extend')).map((b) => ({
      from: `node_modules/${b.pkg}`,
      to: `bundled-plugins/${bundledDirName(b.pkg)}`,
      // 电脑操作的 CI 原生编译会留下数百 MB 的 Rust 中间文件;只交付 prebuilt 和源码。别的包没有这个目录,过滤器无副作用。
      filter: ['**/*', '!native/**/target{,/**}'],
    })),
    ...(product.agentBackend
      ? [
          { from: '../tangu-agent/dist', to: 'tangu-server/dist' },
          {
            from: '../tangu-agent/node_modules',
            to: 'tangu-server/node_modules',
            filter: backendDependencyFilter(require('../tangu-agent/package-lock.json')),
          },
          { from: '../tangu-agent/package.json', to: 'tangu-server/package.json' },
          // The isolated target only needs the managed engine for local plugins.
          ...(isolated ? [] : [
          { from: '../extensions/forsion-luoshu', to: 'bundled-plugins/forsion-luoshu' },
          { from: '../tangu-agent/skills', to: 'tangu-server/skills' },
          { from: '../tangu-agent/agent-skills', to: 'tangu-server/agent-skills' },
          // Tangu 界面半身(scripts/build-tangu-ui.mjs 打的;界面热更新 4b):打包版的界面从这里求值
          { from: '../tangu-agent/ui', to: 'tangu-server/ui' },
          // 设置页按引擎路径打开随包的 Chrome 扩展，两个发行版都需要。扩展本体是 Forsion Clip(并入了 Tangu 浏览器控制),
          // 来源是 package.json 钉死的 npm 包 @forsion/clip;落点不变,引擎 extensionDir() 与用户已加载的路径都不用动。
          { from: 'node_modules/@forsion/clip/chrome-mv3', to: 'tangu-server/browser-extension' },
          { from: 'build/python', to: 'python' },
          { from: 'build/node', to: 'node' },
          // 便携 git(fetch-git.cjs):Windows=MinGit、mac=dugite-native 精简版、Linux 只有 .skipped 占位。
          { from: 'build/git', to: 'git' },
          // ⚠️这一条不是多余的:electron-builder 的拷贝过滤器(app-builder-lib util/filter.js)对每个
          // matcher **无条件丢弃 `from` 根下那一层 `node_modules`**(`relative === 'node_modules'` → false),
          // 深一层的 `lib/node_modules` 才放行。Windows 的官方 Node 包是平铺的 —— npm 就住在根下
          // `node_modules/npm` → 按此过滤器行为推断,上一条打出来的 Windows 包**有 node.exe 与 npx.cmd、
          // 没有 npm 本体**(过滤器行为本机实测,已发布的安装包未拆开核对),
          // `npx` 一跑就 MODULE_NOT_FOUND(2026-09-19 线上实报:codex 引擎空等 30s)。类 Unix 是
          // `lib/node_modules` 不受影响,所以这条只在 Windows 上救命,但三平台都带着无副作用
          // (fetch-node 保证目录恒在,非 Windows 为空)。删它之前先跑 desktop 的 bundled-node.test.ts。
          { from: 'build/node/node_modules', to: 'node/node_modules' },
          // LibreOffice 转换引擎(fetch-office.cjs):同上,from 直接指向 node_modules 才不被过滤器丢掉。
          { from: 'build/office/node_modules', to: 'office/node_modules' },
          // 设备页 web 构建(unitWeb 静态壳;webDistDir 读 resourcesPath/unit-web)
          { from: 'unit-web-dist', to: 'unit-web' },
          ]),
        ]
      : []),
  ],
  linux: { target: 'AppImage', icon: 'build/icon.png' },
  mac: {
    // dmg = 新用户 / 官网下载;zip = 应用内自动更新(Squirrel.Mac 只吃 zip,electron-builder 有 zip 才写 latest-mac.yml)。
    // 架构跟 CLI(CI 是 --mac --arm64),两个目标同一个架构;zip 里的 .app 与 dmg 里的是同一份已签名、已公证、钉了票据的包。
    target: reuseNotaryZip ? ['dmg'] : ['dmg', 'zip'],
    icon: 'build/icon.icns',
    fileAssociations: isolated ? [] : officeAssociationsFor(product.id),
    // Developer ID signing + notarization only when macDeveloperId (certificate: CSC_KEYCHAIN prepared by CI from the
    // MAC_CSC_LINK secret, or CSC_LINK / CSC_NAME locally; notarization: APPLE_API_KEY / _KEY_ID / _ISSUER or APPLE_KEYCHAIN_PROFILE).
    // Otherwise identity stays null and afterPack's ad-hoc signature is what ships, exactly as before.
    identity: macDeveloperId ? undefined : null,
    hardenedRuntime: true,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    ...(macDeveloperId ? { sign: './build/sign-mac.cjs' } : {}),
    notarize: macDeveloperId && !reuseNotaryZip,
    // 三条 TCC 用途说明。缺了对应那条 = 首次请求权限时**直接崩**(不是弹窗被拒,是进程挂掉)。
    // NSCamera 不写的话 Electron 基础 plist 里那句英文默认文案会顶上来,英文出现在中文界面里。
    extendInfo: {
      NSMicrophoneUsageDescription: 'Forsion 需要访问麦克风,用于语音输入与通话。',
      NSCameraUsageDescription: 'Forsion 需要访问摄像头,用于视频通话。',
      // 屏幕共享:macOS 的「屏幕录制」授权走系统设置,不经 plist 弹窗,但写清用途便于审核与用户理解。
      NSScreenCaptureUsageDescription: 'Forsion 需要录制屏幕,用于在通话中共享屏幕。',
    },
  },
  // 安装窗口的背景图与图标位置(含「窗口大小跟着背景图走」那条坑)见 build/dmg-layout.cjs。
  // 背景图和说明文件里写的是「Forsion」:单品变体(目前都不出 mac 安装包)用 dmg-builder 的缺省窗口,要发时各配一套。
  ...(product.id === 'forsion' ? { dmg: { ...require('./build/dmg-layout.cjs'), ...(reuseNotaryZip ? {format: 'ULFO', writeUpdateInfo: false} : {}) } } : {}),
  win: { target: 'nsis', icon: icon || 'build/icon.ico', fileAssociations: isolated ? [] : officeAssociationsFor(product.id) },
  // 卸载时询问是否清除用户数据(~/.forsion、~/Forsion、%APPDATA%\Forsion);见 build/installer.nsh。
  nsis: {
    // Undefined auto-discovers build/installer.nsh, including the shared data cleanup prompt.
    ...(isolated ? { include: null, deleteAppDataOnUninstall: false } : { include: createNsisInclude(product.id) }),
    oneClick: isolated,
    installerLanguages: ['en_US', 'zh_CN'],
    runAfterFinish: !isolated,
  },
}
