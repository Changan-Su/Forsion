#!/usr/bin/env node
/**
 * 三端功能同步防线(check:parity)。
 *
 * 为什么需要它:web 与 mobile 都经 vite alias 复用 desktop/frontend/src,但**复用的深度不同**——
 *   - web/src/main.tsx  → `import('@/main')`,整份借走 desktop 的启动 + Root,新功能自动到位;
 *     它唯一的丢功能通道 = bootstrapEngine 里的 host 门控(`window.tangu?.X`)。
 *   - mobile/src/mobileEntry.tsx + MobileRoot.tsx → **各自重写了一份** desktop main.tsx / Root.tsx。
 *     desktop 那两个文件里新加一行,移动端不会自动跟上,也不报错——功能就这么静默消失。
 *     typecheck 抓不到(不是类型错,是「少写了一行」),boot smoke 也抓不到(不崩)。
 *
 * 历史实证:installSmoothCaret 漏装过一轮(用户实报「移动端没生效」);2026-07-30 的
 * applyUiFonts / installScrollFade 落地当天就只进了 desktop。
 *
 * 本脚本做六件事(纯正则,不引 TS parser):
 *   A. 启动序列对齐  desktop/frontend/src/main.tsx  ↔ mobile/src/mobileEntry.tsx
 *   B. 根组件对齐    desktop/frontend/src/Root.tsx  ↔ mobile/src/MobileRoot.tsx
 *   C. 外壳替换边界  lcl/engine/Shell.tsx ↔ (MobileRoot.tsx ∪ SingleColumnHost.tsx)
 *   D. 门控台账      bootstrapEngine.tsx 里的 host 门控名单必须与 KNOWN_GATES 一致
 *   E. MainTab 字段  lcl/engine/dockviewStore.ts ↔ lcl/engine/singleColumnStore.ts(两份接口同字段)
 *   F. 替身 export   lcl/engine/index.ts 经被换模块 re-export 的名字 ↔ mobile 替身(emptyHost 等)的同名 export
 *
 * C 是 2026-07-30 Codex 评审补的:移动端 vite.config 把 `Shell.tsx` 整个换成空壳,于是 Shell 承载的
 * 东西(命令面板、热键、engine.css)一起消失,而 A/B 两对都看不见这条边界。实证:ribbon 的 `rb-cmd`
 * 无条件注册、经单列壳「⋯」菜单在移动端可点,点完只把 paletteOpen 置 true —— 渲染它的 <CommandPalette/>
 * 随 Shell 一起没了,于是成了静默死按钮,而当时的 A/B 检查全绿。
 *
 * 红灯 = 「desktop 有、移动端没有、也没人声明过这是故意的」。修法二选一:
 *   1) 移动端补上;  2) 加进下面的 SKIP 表并写清理由(理由本身就是文档)。
 *
 * ⚠️ 已知天花板(别把绿灯当「三端已对齐」的证明):判据是**局部标识符名**,不是功能身份。
 *   假阴性:`import * as boot` 后 `boot.run()`、经注册表/回调传递的组件、两侧同名但来自不同模块。
 *   假阳性:两侧用不同 alias 导入同一个东西。
 *   要根治得换成显式 feature-id manifest 或 TS AST 比对 —— 现在没做,因为当前三端都是
 *   「同名静态导入 + 直接调用/直接 JSX」这一种形态,换 AST 的收益还不抵复杂度。形态一变就该换。
 *
 * 用法:cd desktop && npm run check:parity
 */
const fs = require('fs')
const path = require('path')

const GENESIS = path.resolve(__dirname, '../..')
const F = {
  deskBoot: path.join(GENESIS, 'desktop/frontend/src/main.tsx'),
  mobBoot: path.join(GENESIS, 'mobile/src/mobileEntry.tsx'),
  deskRoot: path.join(GENESIS, 'desktop/frontend/src/Root.tsx'),
  mobRoot: path.join(GENESIS, 'mobile/src/MobileRoot.tsx'),
  deskShell: path.join(GENESIS, 'lcl/engine/Shell.tsx'),
  mobShell: path.join(GENESIS, 'lcl/engine/SingleColumnHost.tsx'),
  engine: path.join(GENESIS, 'desktop/frontend/src/bootstrapEngine.tsx'),
}

/** D 段扫「host 门控」的文件集。原先只有 bootstrapEngine —— 但门控并不只住在启动期:
 *  功能面里「这个端有没有这条 IPC」的判断同样是一条「移动端会静默少一块」的通道,写在哪里都得进台账。
 *  2026-09-02 加入 csvExport.ts(导出 CSV 的落盘门控:desktop=IPC / web=浏览器下载 / mobile=不渲染按钮)。
 *  新增文件的规矩:门控字面量必须**逐字**写成 `window.tangu?.X` / `window.amadeus?.X`(别解构、别起别名),
 *  否则正则扫不到 = 假登记。 */
const GATE_FILES = [
  F.engine,
  path.join(GENESIS, 'desktop/frontend/src/amadeus/blocks/database/csvExport.ts'),
  // 2026-09-07 加入 agentRunService.ts:端判定单源 currentPlatform()(chat/work 新会话默认档据此派生)。
  path.join(GENESIS, 'desktop/frontend/src/services/agentRunService.ts'),
  // 2026-09-15 加入 features/runtime.ts:Inbox/Muse 的能力判定(inboxAvailable/museAvailable)从 bootstrapEngine 搬到这里,门控随之搬家。
  path.join(GENESIS, 'desktop/frontend/src/features/runtime.ts'),
  // 2026-09-15 加入 bootstrap.ts:启动期的 host 门控也住在这儿(更新检查、收件箱打开事件)。
  // 实证:`checkForUpdates`/`onUpdaterStatus` 移动端 shim 一直没实现 → 装了旧版永远没有更新提醒,
  // 而 A/B/C 三段全绿(useBootstrap 两边都调),D 段又扫不到这个文件 = 整条通道没有台账。
  path.join(GENESIS, 'desktop/frontend/src/stores/bootstrap.ts'),
  // 2026-09-28 加入 amadeus/lib/hostCaps.ts(评审 G2-13):编辑器「⋯」/ 附件卡上桌面专属动作的宿主能力门控单源。
  path.join(GENESIS, 'desktop/frontend/src/amadeus/lib/hostCaps.ts'),
  // P1-K6
  // 2026-09-28 加入 platform.ts:端判定单源 currentPlatform() 从 agentRunService.ts 搬到这个叶子模块(解开与引擎目标解析层的循环依赖),门控随之搬家。
  path.join(GENESIS, 'desktop/frontend/src/services/platform.ts'),
  // 2026-09-28 加入 services/engine/targets.ts:引擎目标解析层按宿主标志推 home 目标的来路(设备页 unitPage),S2 起还有 unit 目标的调用方头接缝。
  path.join(GENESIS, 'desktop/frontend/src/services/engine/targets.ts'),
  // P1-DL:原生「存到下载」的门控住在这个叶子模块(downloadWorkspaceFile 经它分流)。
  path.join(GENESIS, 'desktop/frontend/src/services/nativeDownload.ts'),
]

/** 移动端**故意**不要的东西:名字 → 理由。理由留空 = 视为未声明,照样红灯。 */
const SKIP = {
  homeTarget: 'Root 仅为桌面 dev 命令的 listSkills 预取使用;Web/mobile 收件箱拉取已收口到共享 inboxStore,MobileRoot 不再直接调用',
  SyncQuitCard: '退出卡问的是桌面主进程的退出门禁(window.remoteSync.quitGate,智库同步第 2 步 5C);手机不落盘、没有本机同步引擎,退出不用等',
  UnitOpening: '从头像切到「个人」或组织时的等待提示:要两份桌面进程原地交接,手机上没有本机 Unit',
  StartupHold: '组织的 Unit 启动时等商业版 Space 的骨架;组织的 Unit 只有桌面有(window.tangu.orgUnit),手机从不进入等待',
  useStartupHold: '同 StartupHold:是否在等',
  whenWorkspaceReady: 'Root 只在 StartupHold 期间用它把 mainAction 推迟到工作区挂上;手机没有这段等待,也没有 mainAction',
  SyncSetupHost: '首登同步卡片管的是本地库远程同步(window.remoteSync,桌面专属);手机没有同步引擎、直接读云端(云同步开启方案 2026-10-20 第六节)',
  openAsideSpace: '商业版归组织的 Unit 以后,桌面快捷方式等还指着个人这边的入口时切过去;只在桌面主进程的 mainAction open-space 里用。手机没有 window.tangu.localUnits,商业版的入口从不收起',
  pluginOfSpace: '只给 mainAction open-plugin 用(插件沙箱「在我的 Forsion 打开」):这条只由桌面主进程从沙箱安装流程发出,手机没有插件沙箱',
  DesktopWidgetHost: '给 macOS 系统桌面小组件(WidgetKit 扩展)写今日待办快照,经 Electron 主进程的原生助手写进 App Group;手机没有这个扩展,安卓 / iOS 的系统小组件另走原生外壳',
  revealHere: '只给 mainAction reveal-in-tree 用(商店浮窗放好内容拓展后「在文件树里看看」,C7):放内容拓展只在桌面(手机商店只读,写不了本机智库)',
  // —— 启动序列 ——
  loadTanguEntry: 'Tangu 界面热更新只做桌面(落地计划 §2):桌面 / 网页经它在界面包与编进宿主的那份之间挑;手机照旧静态编进 APK,mobileEntry 直接静态 import activateTangu 交给 installEngine',
  installMultiWindow: '移动端无卫星窗;实现本身对非 electron 天然 no-op',
  installTabTitleBar: 'Windows Electron 主窗与独立窗的原生窗口按钮叠加;手机无桌面标题栏,其余平台在模块入口 no-op',
  installLocalUnitTaskbarIcon: '只给 Windows 本机文件夹 Unit 的主窗设置任务栏图标，移动端无此窗口',
  installMacTrafficLights: 'macOS Electron 主窗 / 独立窗 / 浮窗的原生红绿灯跟顶条中线重摆;手机没有红绿灯,其余平台在模块入口 no-op',
  installAccountTransition: 'Electron 多窗口切号前保存握手;web/mobile 通过登录跳转和整页重载清理账号缓存,没有 auth:will-change IPC',
  startDesktopOnlineVault: '桌面在线智库恢复及跨窗口接线依赖 amadeusLocal 和主进程代发；网页与手机在自己的入口安装云桥。',
  installTelemetryReport: '帮助改进 Forsion 这一版只有桌面:事件经主进程 CloudHost.telemetry 交给 Extend 的主进程半身,手机 / 网页不装载它;实现本身缺 window.tangu.telemetryReport 即 no-op',
  installKeepAwakeReport: '「有会话运行时不休眠」靠主进程 powerSaveBlocker,手机 WebView 没有对应能力;实现本身缺 window.tangu.reportRunningSessions 即 no-op',
  installCreationAutoVersion: '造物的 git 版本由桌面主进程在托管根(~/Forsion/Project)上做,手机端既没有这个目录也没有 codeStudio git IPC;实现本身缺 window.tangu.codeStudioGitCommit 即 no-op',
  peekSession: '会话链接进迷你会话小窗(12-19「随用随走」,sessionNav.peekSession):小窗挂在桌面 / 网页主区聊天右侧;手机没有这块右侧小窗,ChatView 在手机上不给挂点(SessionPeekHost = null),会话链接照旧 openSession 整页打开。名字不在 Root 里,登记在这里只当说明',
  windowKind: '多窗分流(?window=detached/mini);移动端只有一个 WebView',
  DetachedRoot: '同上:拖出来的独立窗',
  UnitWindowRoot: '设备的 Unit 窗:主进程开的独立窗(一台设备一扇),手机 / 网页没有多窗口',
  unitWindowId: '同上:判这扇独立窗是不是 Unit 窗(?unit=)',
  MiniRoot: '同上:悬浮 mini 卡片',
  SyncFocusCapability: '桌面主窗为 Extend 声明设置浮窗的智库定位能力；手机没有设置浮窗和本机落盘 IPC',
  FloatingRoot: '第六种 Panel 的 Electron 原生子窗口根;移动端按产品约定继续使用全屏二级页面,不模拟桌面窗口',
  PipRoot: 'Computer Use 悬浮小画面(?window=pip)的根:一扇置顶的 Electron 系统小窗,只有桌面主进程开得出来;手机没有 window.tangu.computerUsePip,插件就不画「移到悬浮窗」',
  installComputerUsePipHost: '同上:非 pip 窗口替 pip 回答停止 / 状态的应答方,靠主进程的 pipAgent 转发桥;手机只有一个 WebView、没有这座桥,实现本身缺 window.tangu.pipAgentHost 即 no-op',
  readTanguChatViews: '#preview 设计预览页(样例对话,截图评审用;核心插件化 2e-7 起经 tanguSeam 从 Tangu 取 ChatPreview)',
  resolveInitialEffectiveMode: '移动端用 resolveInitialMode(无「跟随系统」的 electron 通道)',
  // —— 根组件 ——
  Root: '移动端的对位物就是 MobileRoot 自己',
  syncDevCommands: '开发者选项三个 ⌘K 入口的**跨窗重算**(设置浮窗拨开关 → 主窗重新注册,09-20 Floating Panel 化后的回归修复)。移动端没有卫星窗、也没有 onMainAction 通道,不存在「命令注册到了另一个窗口」这个问题;启动时那次 syncDevCommands() 在 bootstrapEngine 里,两端共用(移动端三个开关均未开 → 三条命令都不注册)',
  sendTestNotification: '设置浮窗「发送测试通知」经 onMainAction 转给主窗弹(通知卡只有主窗渲染,09-21)。移动端没有卫星窗、也没有 onMainAction 通道,设置页里那个按钮原地发,本来就看得见',
  debugFireToast: '设置浮窗(开发者选项)「触发成就弹窗」经 onMainAction 转给主窗播(成就弹窗只有主窗挂,09-21)。移动端没有卫星窗 / onMainAction,按钮原地调',
  draftInMainChat: '反馈浮窗「让 Tangu 帮我诊断」经 onMainAction 把草稿交给主窗聊天(09-21)。移动端反馈与聊天同一渲染进程,按钮原地调',
  forgetUserSpace: '设置浮窗卸载用户 Space 后经 onMainAction 让主窗撤注册 / ribbon(09-21)。移动端没有用户自建 Space(spacesList 只给插件包里带的,生命周期随插件、不可单独删)、也没有卫星窗',
  listSkills: 'Root 里仅用于接收设置浮窗的 skills-changed 广播后重读主窗技能清单；移动端设置与 Agent 档案共用一个渲染进程，改动后在原窗口刷新',
  openAgentProfile: 'Root 里仅用于接收设置浮窗的 open-agent 请求并切回主窗 Agent Space；移动端没有卫星窗，设置内直接导航到 Agent 档案',
  adoptDraftHandoff: 'Root 里仅用于接收 Agent 资料浮动面板「在 Agents 中打开」带来的未保存草稿(open-agent);移动端没有卫星窗,头像资料卡的「资料」直接进 Agent 档案,草稿就在同一渲染进程里',
  openSolo: 'Root 里仅用于接收 Agent 资料浮动面板「发消息」的 open-agent-solo 请求,在主窗开私聊;移动端没有卫星窗,资料页里的「发消息」原地调 openSolo',
  openHumanProfile: 'Root 里仅用于接收设置浮窗「设置 › 记忆 › 画像 · 管理」的 open-me 请求；移动端没有卫星窗，设置在窗里直接跳(且画像只在本机引擎有，手机上那一行不画)',
  getLanguage: 'soft 主题的 panelGap 只喂给 Dockview Shell;单列壳不消费',
  UnitRemoteSurface: '设备远程面(整个主区切过去)是 <webview>+Electron 分区注入,纯 host 概念;移动端拍板不做被连方/内嵌面,App 互联入口 = UnitsSheet 开外部浏览器引导页(2026-08-25)',
  runUnitRoutePayload: 'Root 里只接设置浮窗(设置 › 设备)发来的 unit-route 去处,在主窗开远程面 / 切 vaultSide;移动端没有卫星窗也没有远程面(见上一条)',
  Shell: '单列壳 SingleColumnHost 取而代之(mobile/vite.config engineSwap)',
  TopBar: 'Dockview tab 栏专属;单列壳自带导航',
  DesktopStatusBar: '单列壳无 footer 槽',
  installStatusBarItems: '同上:没有状态栏就没有状态栏内置项',
  installFileDropGuard: '移动端无 OS 文件拖放',
  MobilePreviewFrame: '桌面/web 的「手机预览框」;真机走 MobileRoot 不经此处',
  FloatingPanelFrame: 'Web 的固定居中 Floating 容器;移动端继续由 MobileRoot 渲染全屏二级页面',
  FloatingViewSurface: 'Floating 插件视图宿主;移动端不注入 openFloatingPanel,插件 feature-detect 后回退 openView',
  UI_MODE: '预览框判定用,同上',
  PREVIEW_SIZES: '预览框常量',
  // —— 外壳替换边界(Shell.tsx ↔ SingleColumnHost + MobileRoot) ——
  Ribbon: '单列壳用底部导航 + 「⋯」弹层承接 ribbon 项,不渲染竖条 Ribbon 本体',
  WorkspaceHost: 'Dockview 分栏宿主;单列壳自己就是它的对位物',
  installHotkeys: '移动端无物理键盘;命令一律经「⋯」菜单/命令面板点选',
  installSashAffordance: '无分栏缝 = 无缝拖拽提示',
  // —— 插件沙箱(tangu-agent/docs/plugin-sandbox.md):沙箱是桌面主进程另起的一份 Forsion,手机 / web 不起沙箱 ——
  installSandboxHook: '同上:沙箱窗口给主进程调的 window.__forsionSandbox 钩子',
  installPluginSandboxSurface: '插件沙箱能力面 plugin.sandbox:引擎门控只给 desktop/ 客户端(toolRegistry CLIENT_FOR_NS),手机 / web 不声明;卡片在手机上照常渲染并提示到电脑上打开',
  SandboxChrome: '沙箱窗口标题栏的标识与按钮,只在桌面沙箱子进程里挂',
}

/** bootstrapEngine 里已知的 host 门控。新增门控 = 又一条「web/移动端会静默少一块」的通道,必须登记。 */
const KNOWN_GATES = {
  'window.tangu?.onViewNavigation': '原生鼠标侧键与系统前进/后退命令由 Electron 窗口接收，浏览器和手机沿用各自的导航入口。',
  'window.tangu?.marketSourcesResolveSkillsSh': '桌面 Electron 提供实时来源解析和本机安装桥；网页及手机可查询技能详情，客户端不声明桌面安装能力。',
  'window.tangu?.unitPublicEntry': '服务器 Unit 的公共网页入口以访客账号接入 Extend 云端收件箱;配对设备投影继续只用该设备引擎,手机浏览器装共享 mobile 壳也沿用此边界',
  'window.tangu?.restartForUpdate': '桌面宿主的待重启更新入口与本机任务退出保护；web / mobile 不替换 Electron 或本机核心插件，不提供该 IPC。',
  'window.tangu?.account': '共享账号能力：Unit 网页投射安装账号提供方时也显示原生 AccountCard；desktop/mobile 常规产品由 window.tangu?.authStatus 显示相同组件。',
  'window.tangu?.authStatus': '账号卡 rb-account 随 Forsion Extend 出现(auth:* 五通道住在 Extend,authStatus 是桥键;缺包 / 验签失败就没有账号卡;桌面主窗有本机多 Unit 时没 Extend 也挂,见 AccountCard 的 accountCardWanted)。2026-11-14 判别式搬进 features/runtime.ts 的 accountBridgeAvailable。web / mobile 的 shim 都自带 authStatus,三端照常显示。',
  'window.amadeus': 'Amadeus Space 整体;desktop=IPC 桥 / web=云桥 / mobile=Capacitor 桥,三端都有',
  'window.tangu?.engineInbox': 'Unit Web may expose an account-isolated engine mailbox. Native mobile continues using the client inbox.',
  'window.tangu?.backendStatus': '桌面壳语义(含 external 模式);2026-09-15 起 Inbox/Muse 的判定单源在 features/runtime.ts(inboxAvailable/museAvailable),bootstrapEngine 不再直接写它',
  'window.tangu?.mobile': '移动端标志',
  'window.tangu?.cloudWeb': 'web 云壳标志(cloudWeb shim 注入)— 端判定单源 services/agentRunService.ts 的 currentPlatform();web 有、desktop/mobile 天然无。新会话现已全端默认 Work，此标志用于工作区落点等端差异，不是功能门控',
  'window.tangu?.spacesList': 'Space 配方读盘(用户自建 + 各插件包里带的)— 桌面 = Electron IPC;Android App 自 2026-10-09 起也有(mobile/src/plugins/pluginHost.ts 的 listSpaces,由 mobile/src/main.tsx 在启动模块求值前挂上):只有插件包里带的那一半,装了带 Space 的插件,它的 Space 才进底部导航栏(此前装上只有命令 / 视图,Space 不出现);设备页 = 对端主机的清单(unitShim);web 无此方法 → 不装载',
  'window.tangu?.spacesUserExists': '桌面用户 Space 删除中断后核对本机目录,移动端与设备页无自建目录',
  'window.tangu?.spacesSave': '用户自定义 Space 写盘 — 仅桌面',
  'window.tangu?.marketList': '应用市场入口(ribbon 图标 + open-market 命令)— 桌面 = Electron IPC;Android App 自 2026-10-02 起也有(mobile/src/plugins/mobileMarket.ts,只装 Forsion 插件,由 mobile/src/main.tsx 在启动模块求值前挂上 → rb-market 经「⋯」菜单可点,MobileRoot 挂了 MarketModal)。web / 设备页无此方法 → 不注册',
  'window.tangu?.submitFeedback': '反馈入口(ribbon 图标 rb-feedback + 命令面板 open-feedback + 输入框 /feedback)— 桌面 = Electron IPC,启动时就在;网页主入口 / Android App 自 2026-11-09 起由 Forsion Extend 装好后经 ctx.app.provideFeedbackChannel 交来(feedbackChannel.ts 把它挂成这个键并补注册入口),MobileRoot 渲染 FeedbackModal 全屏页。没有 Extend 的宿主(开源版网页 / 设备页)照旧没有',
  'window.tangu?.openMini': 'Mini 卡片命令 — 仅桌面',
  // P1-K8
  'window.tangu?.unitsList': 'Unit 切换器(Ribbon 命令区 rb-unit;移动端注册在 head)— 桌面 = Electron IPC 名册;mobile 也有 unitsList(mobileShim cloudJson,是移动端 UnitsSheet「在哪运行 / 打开设备界面」的数据面,入口 rb-units-mobile 由 mobileEntry 的 installUnitsEntry 装),rb-unit 在移动端注册为 side=head,而 SingleColumnHost 只渲染 side=bottom 的项 → 不可见,无害(桌面 10-02 起改 side=bottom;移动端刻意留 head,免得它冒进 MoreSheet);webShim / unitShim 无此方法 → 两端都不注册。vault 切换仍走 VaultSideSwitch mobile 分支。P1-K7a:features/runtime.ts 的 rosterAvailable() 也读它 —— 手机的跨设备会话分组 / 「在哪运行」选择器的名册(Electron IPC + mobileShim cloudJson;webShim / unitShim 无 → 网页版与设备页不显示,K7 U2 与 §4.7 b6)',
  'window.tangu?.unitHostStatus': 'Unit 切换器(rb-unit)的第二个上架条件,与 unitsList 取或:名册(unitsList)自 Forsion Extend 0.6 起随包出现,unitHostStatus 留在宿主 → 没有 Extend 的桌面切换器照样上架,只是不列账号名下的设备(本地 / 按地址直连 / 允许其他设备连接本机 / 已配对设备都不经云端)。两者同在产品档案的 AGENT_KEYS 里,amadeus / basic 单品照旧都没有;mobileShim / webShim / unitShim 都没有 unitHostStatus → 三端行为不变(mobile 仍凭 unitsList 注册、不可见)。',
  'window.tangu?.localUnits': '本机多 Unit(features/runtime.ts 的 localUnitsAvailable:头像面板「这台电脑」组里的文件夹 Unit 行、「添加 Unit…」、文件夹 Unit 里头像的角标)— 只在桌面 Electron 主窗由 preload 给;手机上没有本机多 Unit(mobileShim / webShim / unitShim 都没有这个键),网页与设备页同理',
  'window.tangu?.unitPage':'unit 设备页标志(unitShim 注入)— 设备页无 vault 桥仍须装插件宿主;desktop/web/mobile 天然无此标志,行为不变。P1-K7a:它还**无条件**关掉「在哪运行」选择器、设备会话分组与逐台拉会话(features/runtime.ts rosterAvailable,不得经 A 的隧道再驱动 B;设备页在手机视口加载 @mobile/mobileEntry 也同样关)',
  'window.tangu?.checkForUpdates': '启动静默检查更新 — 桌面 electron-updater / 移动端 shim 自己查(网关 /website/config + GitHub releases,见 mobileShim);web 恒最新,天然无',
  'window.tangu?.onUpdaterStatus': '更新状态订阅(启动自动弹「更新」页 + 设置-关于的按钮)— 同上,桌面与移动端都有,web 无',
  'window.tangu?.onInboxOpen': '系统通知点开收件箱 — 仅 Electron(webContents.send);移动端通知未接,点角标进 Space',
  'window.amadeus?.hostCaps': 'Amadeus 桥声明「做不了」的 OS 动作(评审 G2-13):导出 PDF / 在文件管理器中显示 / 系统程序打开附件,对应键**不渲染**。desktop 主进程桥不声明 = 全能做;移动本地库三件 false;云桥与 Unit 网页桥 revealInFileManager=false;移动端(window.tangu?.mobile)导出 PDF 除非桥显式声明 true 否则不给(云桥导出 = window.print,Android WebView 里是空操作,真机未验)。PDF 卡的「打开」走应用内阅读器不受限。判据单源 amadeus/lib/hostCaps.ts',
  'window.amadeus?.listPageHistory': '页面版本历史(评审 C-20)的「⋯ → 版本历史」:快照存在桌面主进程的库外目录(tanguDataDir()/amadeus-history),只有 desktop 的 preload 桥实现这组可选成员;web 云桥、移动本地库、Unit 网页桥都没有 → 入口**不渲染**(没有本地快照可列,出个空列表比没有更糟)。云端版本接口在 Forsion Extend 里,另议。判据单源 amadeus/lib/hostCaps.ts 的 canPageHistory()',
  // P1-K3
  'window.tangu?.onApprovalOpen': '远程会话待批的系统通知被点击 → 打开会话 — 仅 Electron:通知由桌面主进程 approvalDelivery 订阅本机引擎待批流后发出(webContents.send approval:open)。移动端没有本机引擎、P1 没有原生通知(方案 P2),手机侧走收件箱审批提醒信的「打开会话」按钮(InboxReaderView,共享)与会话列表「等你处理」点(attentionStore,经 useBootstrap 三端共用);web 无此 IPC',
  // P1-K6
  'window.tangu?.unitCallerHeaders': 'unit 目标(手机 / 网页版经 hub 打「我的电脑」)的调用方头接缝(INTEGRATION R-05),读在 services/engine/targets.ts:每个请求现取、只放行 X-Forsion-Caller、抛错即失败关闭不发请求。只有 K8 手机原生**桥模式**实现它;K8 缺省中继模式(原生层自己附头)与 web 都不实现 → 不带头(hub 眼里的账号级未识别调用方),桌面 / 设备页根本没有 unit 目标。缺席是设计,不是移动端漏了功能',
  'window.tangu?.unitRelay': '桌面作为调用方(2026-10-14):把新会话建到「我的另一台电脑」上时,unit 目标的基址换成主进程的本机中转口(electron/unitRelay.ts),云端凭据与调用方票由主进程盖,渲染层只拿本次启动的口令。读在 services/engine/targets.ts 的 refreshDesktopRelay — **仅 Electron 主窗口**:手机 / 网页版手里本来就有 forsion_token,直接打 hub(手机另有原生中继);设备页显式不取(§4.7 b6:不得经 A 的隧道再驱动 B)。缺席是设计,不是移动端漏了功能',
  // P1-DL
  'window.tangu?.saveDownload': '工作区文件下载的落盘分流(services/nativeDownload.ts,downloadWorkspaceFile / InlineFiles / FilesPanel / RightPanel 共用)— **只有移动端 native 有**(mobileShim → 原生 DownloadsPlugin:安卓写 MediaStore.Downloads,iOS 弹系统面板让用户选位置):Capacitor WebView 没有 DownloadListener,`<a download>` 在 App 里是哑弹。desktop / web / 移动端 dev 缺席 → 照旧 `<a download>`(真浏览器 / Electron 会存)。反向的缺席:多维表导出 CSV(下面 exportCsv)在移动端仍不渲染,日后可改走本接缝',
  'window.amadeus?.exportCsv': '多维表「导出 CSV」的落盘通道(保存对话框)— 仅 Electron 桌面。web 无此 IPC → 降级成浏览器 Blob 下载;移动端(window.tangu?.mobile)WebView 里 `<a download>` 不落盘 → **整个按钮不渲染**(留个点了没反应的按钮比没有更糟)。判据单源 blocks/database/csvExport.ts 的 csvExportMode()',
}

/**
 * 读源码并剥注释 —— 否则文档注释里提到的名字/门控会被当成真实代码(实测误报过 `window.tangu?.X`)。
 *
 * ⚠️ 只剥**独占整行**的注释,不碰行尾注释。正则不知道自己是否身处字符串/模板串/正则字面量里,
 * 全局剥除会切坏合法代码:`"//cdn.test/x"`、`/[//]/`、`/[/*]/` 都会被吃掉半行乃至跨行吞代码 ——
 * 那是**假阴性**(真调用消失 → 该红没红),比行尾注释造成的假阳性危险得多。
 * 本检查的失败方向必须偏向假阳性:误报只花一条 SKIP 说明,漏报会静默发出一个少功能的移动端版本。
 */
const read = (p) =>
  fs.readFileSync(p, 'utf8')
    .replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*$/gm, '') // 独占行的块注释(JSDoc 文件头等)
    .replace(/^[ \t]*\/\/.*$/gm, '')                 // 独占行的行注释

/** 取本地模块 import 进来的标识符(含 `X as Y` 的 Y、默认导入),排除 type-only import。 */
function importedNames(src) {
  const out = new Set()
  const re = /import\s+(?!type\s)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g
  let m
  while ((m = re.exec(src))) {
    const [, clause, mod] = m
    if (!/^[.@]/.test(mod)) continue // 只看本地/别名模块,忽略 react/framer-motion 等
    for (const raw of clause.replace(/[{}]/g, ',').split(',')) {
      const s = raw.trim()
      if (!s || s.startsWith('type ')) continue
      const name = (s.includes(' as ') ? s.split(' as ').pop() : s).trim()
      if (/^[A-Za-z_$][\w$]*$/.test(name)) out.add(name)
    }
  }
  return out
}

/** 这些 import 里,哪些在正文中真的被「用起来」了(调用 `x(` 或渲染 `<X`)。 */
function usedNames(src, names) {
  const body = src.replace(/import[\s\S]*?from\s+['"][^'"]+['"]/g, '') // 去掉 import 段自身
  const out = new Set()
  for (const n of names) {
    const call = new RegExp(`\\b${n}\\s*\\(`)
    const jsx = new RegExp(`<${n}[\\s/>]`)
    if (call.test(body) || jsx.test(body)) out.add(n)
  }
  return out
}

/** mobFiles 可给多份:移动端一件事拆到两个文件时(如 Shell 的活由 MobileRoot + SingleColumnHost 分担),
 *  取并集才是它真正的对位面。 */
function diff(deskFile, mobFiles, label, problems) {
  const dSrc = read(deskFile)
  const desk = usedNames(dSrc, importedNames(dSrc))
  const mob = new Set()
  for (const f of mobFiles) {
    const s = read(f)
    for (const n of usedNames(s, importedNames(s))) mob.add(n)
  }
  const missing = [...desk].filter((n) => !mob.has(n) && !SKIP[n]).sort()
  if (missing.length) problems.push({ label, deskFile, mobFile: mobFiles.join(' + '), missing })
  return { deskCount: desk.size, mobCount: mob.size, desk, missing }
}

function checkGates(problems) {
  const found = new Set()
  // ⚠️ 交替分支的**顺序**是有意义的:`window.amadeus?.X` 必须排在裸 `window.amadeus` 前面,
  //    否则正则先命中裸的那支,`?.exportCsv` 被吞掉 → 细粒度门控永远登记不上(假绿)。
  const RE = /window\.tangu\?\.[A-Za-z_$][\w$]*|window\.amadeus\?\.[A-Za-z_$][\w$]*|window\.amadeus(?![\w$?])/g
  for (const f of GATE_FILES) {
    if (!fs.existsSync(f)) continue // 文件被重构掉 → 由下面的自检报「解析失效」,不在这里静默
    for (const m of read(f).matchAll(RE)) found.add(m[0])
  }
  const undeclared = [...found].filter((g) => !(g in KNOWN_GATES)).sort()
  if (undeclared.length) problems.push({ label: 'D. host 门控台账', deskFile: GATE_FILES.join(' + '), mobFile: null, missing: undeclared })
  const stale = Object.keys(KNOWN_GATES).filter((g) => !found.has(g)).sort()
  return { found, undeclared, stale }
}

// —— 跑 ——
const problems = []
const a = diff(F.deskBoot, [F.mobBoot], 'A. 启动序列(main.tsx ↔ mobileEntry.tsx)', problems)
const b = diff(F.deskRoot, [F.mobRoot], 'B. 根组件(Root.tsx ↔ MobileRoot.tsx)', problems)
const c = diff(F.deskShell, [F.mobRoot, F.mobShell], 'C. 外壳替换边界(Shell.tsx ↔ MobileRoot + SingleColumnHost)', problems)
const d = checkGates(problems)

// 自检:正则解析一旦失效(重构成 export default、换导入写法、改成 `import * as x` 成员调用…),
// 两边都会解析成空集 → 静默全绿,这是本脚本最危险的失败模式。
// 只看数量不够(留十个普通调用、把关键启动逻辑搬进 namespace 成员调用即可蒙混,codex 评审指出),
// 所以同时钉几个**具名锚点**:这些名字在各自文件里必然存在,抽不到就等于解析器已经瞎了。
const ANCHORS = [
  [a, 'installEngine', 'desktop main.tsx'],
  [b, 'SettingsModal', 'desktop Root.tsx'],
  [c, 'CommandPalette', 'lcl Shell.tsx'],
]
const blind = ANCHORS.filter(([r, name]) => !r.desk.has(name)).map(([, name, where]) => `${name}(${where})`)
if (blind.length || a.deskCount < 10 || b.deskCount < 10 || d.found.size < 5) {
  console.error('❌ 解析失效:正则与源码结构已脱节 —— 先修本脚本,别当绿灯。')
  if (blind.length) console.error(`   抽不到的具名锚点:${blind.join(', ')}`)
  console.error(`   boot=${a.deskCount} root=${b.deskCount} shell=${c.deskCount} gates=${d.found.size}`)
  process.exit(2)
}

/** E. 两份 MainTab 接口的字段集合必须一致 —— 桌面用 dockviewStore,移动端整份换成 singleColumnStore
 *  (vite alias 换模块)。往桌面那份加字段、移动端不加,是**静默少功能**:读者读的是可选属性,
 *  typecheck 不红;A-D 段只扫 main/Root/Shell,也照不到 store。2026-08-14 的 filePath/front
 *  就是这么漏过一轮的(侧栏对话「引用主区文件」在移动端整条失效)。 */
function checkMainTab(problems) {
  const f1 = path.join(GENESIS, 'lcl/engine/dockviewStore.ts')
  const f2 = path.join(GENESIS, 'lcl/engine/singleColumnStore.ts')
  const fields = (file) => {
    const src = fs.readFileSync(file, 'utf8')
    const m = /export interface MainTab \{([\s\S]*?)\n?\}/.exec(src)
    if (!m) return null
    // 两份写法不同:桌面那份一行一个字段(靠换行分隔),移动端那份是分号挤一行 —— 都要认。
    // 先剥注释:字段名正则本身不会命中中文,但剥掉更稳。
    const body = m[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    return new Set([...body.matchAll(/(?:^|[;{])\s*([a-zA-Z_][a-zA-Z0-9_]*)\??\s*:/gm)].map((x) => x[1]))
  }
  const a = fields(f1)
  const b = fields(f2)
  if (!a || !b || a.size < 4) {
    console.error('❌ E 解析失效:抽不到 MainTab 接口 —— 先修本脚本,别当绿灯。')
    process.exit(2)
  }
  const missing = [...a].filter((k) => !b.has(k))
  const extra = [...b].filter((k) => !a.has(k))
  if (missing.length || extra.length) {
    problems.push({
      label: 'E. MainTab 字段两端不一致(桌面 dockviewStore ↔ 移动 singleColumnStore)',
      deskFile: f1,
      mobFile: f2,
      missing: [...missing.map((k) => `移动端缺:${k}`), ...extra.map((k) => `移动端多:${k}`)],
    })
  }
  return { desk: a.size, mob: b.size }
}
const e = checkMainTab(problems)

/** F. 移动端把几个引擎模块整份换成替身(mobile/vite.config.ts 的 engineSwap MAP):barrel 从它们 re-export 的
 *  每个名字,替身里都得有同名 export。少一个,mobile `vite build` 就 rollup 报 "X is not exported by …",
 *  而 desktop 的 tsc/vitest 碰不到这条路径,只有推 tag 才跑的 build-android 会红 —— v2.7.0 缺 startOpenDrag、
 *  10-19 PR #55 缺 useViewChromeSlot / VIEW_CHROME_ATTR 都是这么挂的。这一段没有 SKIP:缺了就是构建坏。
 *  ponytail: 只看 barrel 的 `export { … } from`(lcl/engine/index.ts);`export * from` 被换模块、以及少数
 *  直接 import 这几个模块的文件没扫,哪天从那条路挂了再扩。 */
function checkSwapStubs(problems) {
  const vite = fs.readFileSync(path.join(GENESIS, 'mobile/vite.config.ts'), 'utf8')
  const roots = { __dirname: path.join(GENESIS, 'mobile'), HERE: path.join(GENESIS, 'mobile/src') }
  const swaps = [...vite.matchAll(/\[['"]\/engine\/(\w+)\.tsx?['"],\s*resolve\((__dirname|HERE),\s*['"]([^'"]+)['"]\)\]/g)]
    .map(([, mod, root, rel]) => ({ mod, file: path.resolve(roots[root], rel) }))
  /** 替身真正导出的运行期名字:声明式 export + `export { a, b as c }` 的对外名(c),不算 type-only。 */
  const exportedNames = (src) => {
    const out = new Set()
    for (const m of src.matchAll(/export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/g)) out.add(m[1])
    for (const m of src.matchAll(/export\s*\{([^}]*)\}/g))
      for (const s of m[1].split(',')) {
        const t = s.trim()
        if (t && !t.startsWith('type ')) out.add(t.split(/\s+as\s+/).pop())
      }
    return out
  }
  const barrelFile = path.join(GENESIS, 'lcl/engine/index.ts')
  const barrel = read(barrelFile)
  let names = 0
  for (const { mod, file } of swaps) {
    const wanted = []
    // `export type { … }` 不进 bundle,正则要求 `export {` 紧挨,天然跳过;`X as Y` 要的是源名 X
    for (const m of barrel.matchAll(new RegExp(`export\\s*\\{([^}]*)\\}\\s*from\\s*['"]\\./${mod}['"]`, 'g')))
      for (const s of m[1].split(',')) {
        const n = s.trim().split(/\s+as\s+/)[0]
        if (n && !n.startsWith('type ')) wanted.push(n)
      }
    const exported = exportedNames(read(file))
    const missing = wanted.filter((n) => !exported.has(n))
    names += wanted.length
    if (missing.length) problems.push({ label: `F. 移动替身缺同名 export(barrel 从 ./${mod} re-export,替身里要补 stub)`, deskFile: barrelFile, mobFile: file, missing })
  }
  if (!swaps.some((s) => s.mod === 'WorkspaceHost') || !swaps.some((s) => s.mod === 'Shell') || names < 3) {
    console.error('❌ F 解析失效:抽不到 mobile/vite.config.ts 的 engineSwap 映射或 barrel 的 re-export —— 先修本脚本,别当绿灯。')
    console.error(`   swaps=${swaps.map((s) => s.mod).join(',')} names=${names}`)
    process.exit(2)
  }
  return { swaps: swaps.length, names }
}
const f = checkSwapStubs(problems)

const rel = (p) => path.relative(GENESIS, p)
console.log('=== 三端功能同步检查 (check:parity) ===')
console.log(`A. 启动序列  desktop ${a.deskCount} 项 / mobile ${a.mobCount} 项`)
console.log(`B. 根组件    desktop ${b.deskCount} 项 / mobile ${b.mobCount} 项`)
console.log(`C. 外壳边界  desktop ${c.deskCount} 项 / mobile ${c.mobCount} 项`)
console.log(`D. host 门控 ${d.found.size} 处,已登记 ${Object.keys(KNOWN_GATES).length} 条`)
console.log(`E. MainTab 字段 desktop ${e.desk} 个 / mobile ${e.mob} 个`)
console.log(`F. 替身 export ${f.swaps} 个替身模块,barrel 经它们 re-export ${f.names} 个名字`)
if (d.stale.length) console.log(`   ⚠ KNOWN_GATES 里有 ${d.stale.length} 条已在代码中消失(可删):${d.stale.join(', ')}`)

if (!problems.length) {
  console.log('\n✅ 通过:desktop 的每一项在移动端要么有、要么已声明为故意不要。')
  process.exit(0)
}

console.log('')
for (const p of problems) {
  console.log(`❌ ${p.label}`)
  console.log(`   ${rel(p.deskFile)}${p.mobFile ? ` → ${rel(p.mobFile)}` : ''}`)
  for (const n of p.missing) console.log(`     · ${n}`)
  console.log('')
}
console.log('修法二选一:')
console.log('  1) 在移动端补上(mobileEntry.tsx / MobileRoot.tsx),或在 bootstrapEngine 里登记门控;')
console.log('  2) 确认是故意不要 → 加进 scripts/platform-parity.check.cjs 的 SKIP / KNOWN_GATES,并写清理由。')
console.log('  F 段没有豁免:去替身文件(如 mobile/src/engine/emptyHost.tsx)补同名 stub。')
const skippable = problems.filter((p) => !p.label.startsWith('F'))
if (skippable.length) console.log('\n可直接粘贴的骨架:')
for (const p of skippable) {
  const target = p.label.startsWith('D') ? 'KNOWN_GATES' : 'SKIP'
  for (const n of p.missing) console.log(`  ${target}: ${JSON.stringify(n)}: '',   // ← 填理由`)
}
process.exit(1)
