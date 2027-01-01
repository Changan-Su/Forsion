# Tangu Mobile(Android / iOS)

移动端 Tangu:复用 `../desktop/frontend` 渲染层(Vite 别名,不复制源码),换单列 `MobileShell` 外壳,
Capacitor 打 Android APK 和 iOS App,走 Forsion 网关云连(手机控云会话)。两端是同一份页面代码,iOS 的差别见「iOS」一节。

## 架构

- 渲染层经 `@ → ../desktop/frontend/src` 别名复用。共享组件保留可选宿主展示接口；Android 可接原生交互，桌面和浏览器继续使用 Web 展示。
- `vite.config.ts` 的 `resolveId` 插件按绝对路径把引擎 3 个 Dockview 模块换成移动版:
  `engine/workspaceStore → src/engine/mobileWorkspaceStore`、`engine/{Shell,WorkspaceHost} → src/engine/emptyHost`。
- `src/engine/MobileShell.tsx` = 顶栏 + 全屏主 leaf + **底部 Space 切换栏** + 侧滑抽屉。
- `src/mobileShim.ts` + `src/capacitorAuth.ts`:native 用 Preferences 存 token + 深链登录;web(dev)用 localStorage + /auth。

## 开发(浏览器窄屏联调,不出包)

```bash
npm i
npm run dev   # http://localhost:5274,同源经 vite proxy 到 BACKEND_URL(缺省 localhost:3001)
```

浏览器检查(`npm run e2e:*`,先 `npm run build`)各自起一个 `vite preview`,经 `scripts/lib/preview.cjs`:端口由系统分配,
几个会话同时跑同一条互不相干;只认答出**本检出** `dist/index.html` 的服务,自己的预览起不来就报错退出,不会接到别人的构建上。
要固定端口(比如想自己开浏览器看)用 `E2E_PORT=<端口> npm run e2e:boot`(`e2e:runon` 原先单独的 `PORT_RUNON` 不再认,一样用 `E2E_PORT`)。
一条例外:`e2e:localasset` 还没走这个库,内联着更早的同款做法(端口同样由系统分配、自己的预览一退出就报错,
但不核对端口上答的是不是本检出的构建,也不能固定端口)。
另一条:`e2e:phoneguide`(手机首次引导)不用先 build,自己起 `vite dev`(要从 app 自己那份模块里读状态);
`ONLY=s1,s15` 只跑几段、`OUT=<目录>` 放截图。真的系统权限框、登录前那一屏、返回键收起 App 在模拟器上验:`npm run emu:phoneguide`(用法见脚本头)。

### 旧内核（系统 WebView 低于 Chrome 128）

手机页面有 CSS zoom（`body` 1.15，左侧列表里再叠 1.15）。Chrome 128 起 `getBoundingClientRect` 给屏上的位置，并有
`currentCSSZoom`；更早的内核给「屏上的位置 ÷ 累计 zoom」，也没有这个属性。`src/legacyZoom.ts` 在入口实测口径，是旧的就把
Element 和 Range 的矩形乘回来、补上 `currentCSSZoom`。渲染层和插件只按现行口径写，不用照顾旧内核；网页版不装它。
没有统一的一处：`IntersectionObserver` 条目里的矩形在旧内核上仍是除过 zoom 的，要用位置就对元素现量。

```bash
npm run build && npm run e2e:oldkernel                          # 在 Chromium 里模拟旧口径，和不模拟的逐个比位置，约 40 秒
MOBILE_ROOT=<另一份 mobile/> npm run e2e:oldkernel              # 量别的构建（要有 dist/）；没有 legacyZoom.ts 的会红
```

模拟器自带的 WebView 是 124，正好是旧内核。模拟器脚本里把矩形换成设备像素时，先看 `'currentCSSZoom' in Element.prototype`：
有就只乘 dpr，没有（装的是没有 `legacyZoom.ts` 的包）才再乘累计 zoom。

## 出 Android APK

后端地址:**native 缺省烤入生产网关 `https://api.forsion.net`**(`src/capacitorAuth.ts` 的 `PROD_ORIGIN`),
直接 build 即产生产包;连 dev/自托管网关才需覆盖 `VITE_API_ORIGIN`(纯源不含 /api,约定见
`docs/Function/前端环境变量约定.md`):

```bash
npm ci
npm run build                                # 生产包;自托管:VITE_API_ORIGIN=https://<网关> npm run build
                                             # 登录页不同源再加 VITE_AUTH_ORIGIN=https://<站点>
npx cap sync android
cd android && ./gradlew assembleDebug
# 产物:android/app/build/outputs/apk/debug/app-debug.apk
```

需本机/CI 具备 Android SDK + JDK 21 + gradle。`android/` 已入库(含深链 intent-filter),CI 直接 build 即可。

### Android 公开链接分享

发布笔记、文件夹、多维表视图或问卷后，在链接旁点「分享卡片」。协作邀请仍能复制或更换链接，不提供卡片入口。系统会在调用对应 SDK 前显示确认框，取消后仍能复制链接。发出后由微信、QQ 决定显示样式，打开分享窗口不能证明对方收到了消息。

| 构建变量 | 对应的 Android 应用 | 渠道 |
| --- | --- | --- |
| `FORSION_WECHAT_APP_ID` | [微信开放平台移动应用](https://developers.weixin.qq.com/doc/oplatform/Mobile_App/Share_and_Favorites/Android.html) | 微信好友、朋友圈 |
| `FORSION_QQ_APP_ID` | [QQ 互联移动应用](https://wiki.connect.qq.com/android_sdk功能列表/) | QQ 好友、QQ 空间 |

只配置公开 AppID，不在客户端放 AppSecret。核对平台登记的 `com.forsion.tangu` 和分发包签名，完成相应隐私披露后，在 Gradle 属性、构建环境或 GitHub Actions 仓库变量中配置并重新打包。每个渠道独立启用，缺少 AppID 时省略对应 SDK 和入口。QQ 的官方压缩包由 Gradle 下载并校验，升级时同步核对版本、文件名和摘要。

先部署[公开分享页](../web/README.md#公开分享卡片)及后端。原生发送仅接受 `ai.forsion.net` 和 `ai2.forsion.net` 下的 HTTPS 公开链接。自托管仍可复制链接。停用发布会阻止继续访问，第三方已缓存的预览可能保留。

## iOS

页面代码与安卓同一份,`ios/` 只有一层薄壳。改功能改 `src/` 和 `desktop/frontend`,两端一起变;不要在 iOS 另写一份界面。

```bash
npm ci && npm run build && npm run sync:ios
open ios/App/App.xcodeproj        # 或 xcodebuild -scheme App;依赖走 Swift 包,不用 CocoaPods
```

谁来做什么:

| | Android | iOS |
|---|---|---|
| 顶部胶囊、Dock、半屏菜单 | 原生画(`NativeChrome*` / `NativeSheet*`) | 页面画,与手机网页版同一套(`browserChrome.tsx` / `browserSheet.tsx`) |
| 返回 | 系统返回 → Capacitor `backButton` | 左边缘侧滑 → `Native/NativeBackPlugin.swift`;之后同走 `MobileRoot` 那条链 |
| 键盘 | `NativeChromePlugin` 报 `ime` | `@capacitor/keyboard` → `src/iosKeyboard.ts`;跟手动画同一份 `keyboardRise.ts` |
| 状态栏避让 | 原生层吃掉,页面里 `env(safe-area-inset-*)` 恒为 0 | 页面自己让:整页浮层要写 `env(safe-area-inset-top)` |
| 接收分享 | 系统直接打开 App（`ShareInboxPlugin.kt`） | 扩展先把内容放进共享容器，App 到前台时取（见下） |
| 运行状态、通知 | 常驻通知 + 前台服务保活（`LiveIsland*`） | 实时活动（`RunActivity/`）+ 本地通知（`Native/LiveIslandPlugin.swift`），没有保活（见下） |
| 保存文件 | `DownloadsPlugin.java` 写进系统「下载」 | `Native/DownloadsPlugin.swift` 弹系统面板让用户选位置:相册收得下的图片和视频走分享面板(「存储图像」「存储到文件」),其余走「文件」 |
| 长按图标出 Space 列表 | `SpaceShortcutsPlugin.java`;每个 Space 开自己的任务,也能固定到桌面 | `Native/SpaceShortcutsPlugin.swift`;在当前窗口切过去,没有「固定到桌面」 |
| 换桌面图标 | `LauncherIconPlugin.kt`,离开应用后才换 | `Native/LauncherIconPlugin.swift`,当场换,系统每次都弹提示,所以只在用户改了选择时换 |
| 更新 | 查官网 / GitHub 的 APK | 不查,经 App Store / TestFlight |

- `SceneDelegate.swift` 不能删:用 iOS 27 SDK 编的 App 不采用 UIScene 会在启动时被系统终止,登录回跳 `tangu://auth-callback` 也从它进来。
- `capacitor.config.ts` 里安卓的 `includePlugins` 是点名收的,新加两端都用的 Capacitor 插件要补进去。
- 连自己的电脑:`Native/Unit/`。`Core/` 是纯逻辑,与安卓 `Unit*.java` 逐个对应,不许引用 UIKit 和 Capacitor;`npm run test:iosunit` 用 `ios/Package.swift` 单独编译它来测(应用本身不用这个包)。
  密钥在钥匙串里:只限本机、解锁时可读。iOS 删掉应用后钥匙串还在,重装会接着用原来的身份。在应用里打开电脑页面(安卓的 `openOwnPage`)还没有,走 `openUnitPage`。
- `Native/MainPageOnly.swift` 不能删:iOS 版 Capacitor 接受任何框架发来的调用,没有它,笔记或对话里嵌的网页就能调用原生插件。安卓的桥自己挡了。
- 模拟器台架:`npm run sim:iosunit`(假服务,查登记、换票、流、重载、退到后台、换账号),用法见 `scripts/unit-relay-ios.cjs` 文件头。
- iOS 真机待验:「文件」里已有同名文件时选「保留两者」。iOS 27.2 模拟器上原文件仍被替换,系统自己的分享面板也一样,App 改不了;真机若也这样,要先想好怎么提醒用户。
- 手机操控和本机引擎在 iOS 上做不了。

接收分享（`ios/App/ShareExtension/` 是扩展，`Shared/ShareInbox.swift` 两边都编译，`Native/ShareInboxPlugin.swift` 是 App 这边）：

- iOS 不给分享扩展打开 App 的公开接口，所以扩展只存下内容并提示「打开 Forsion 继续」；App 启动或回到前台时取走，弹出和安卓一样的「放到哪」。
- 攒了几份就一份一份问，用户答完（`done`）才删。没答就关掉 App，下次启动再问。
- 两个 target 都要有 App Group `group.com.forsion.tangu`。模拟器构建也要签名：传了 `CODE_SIGNING_ALLOWED=NO` 就拿不到共享容器。
- 个数和大小上限在 Kotlin、Swift、TypeScript 里各写了一遍，`npm run test:shareinbox` 核对三处一致。

实时活动和通知：

- 退到后台后，iOS 给的时间用完（通常不到半分钟，没有保证）App 就停了。停掉之后才出现的审批、提问和「已完成」都报不出来，要靠服务器推送（APNs），现在没有。实时活动到点改显示「打开 Forsion 查看」。
- 通知上的「允许 / 拒绝」会把 App 打开到那个会话再作答，认不认仍由页面的 `shadeAnswer` 判。
- 通知权限在 agent 第一次开跑时问。
- 台架：`npm run sim:ios` 起来后，访问同一端口的 `/stage/start`、`/stage/ask`、`/stage/done`、`/stage/fail`。

模拟器里用假账号看登录后的界面(不碰真实账号):`npm run sim:ios`,用法见 `scripts/ios-stage.cjs` 文件头。

## Android 原生交互试点（2026-10-01）

首个交付是 Kotlin + Jetpack Compose 模型选择半屏面板。聊天与插件共用的 `ModelPill`
通过 `modelPickerHost.ts` 展示协议调用 Capacitor `NativeModelPicker`；模型目录、中文/英文文案、
模型 ID 和业务回调仍由调用方负责。搜索聚焦时面板展开；完成时一次提交模型与思考档，
系统返回、下滑或点击遮罩取消。高级默认模型与上下文入口按原调用方能力展示。
上下文窗口只适用于打开面板时的模型；切换模型后重新打开面板才能修改该模型的窗口。

- `ctx.ui.mountChatBox` 的插件无需新增 Android UI 代码即可共用此面板。
- 现有 DOM View、Amadeus 编辑器、ProseMirror 扩展继续运行在 WebView；本次没有重写编辑器或全部页面。
- 切换会话/执行目标、模型目录变化、输入框卸载、插件禁用或页面重载会取消旧请求。
  结果按请求目录校验；原生插件缺失/调用失败时回退现有 Web 菜单。
- Android 15 的系统栏与刘海间距使用 Capacitor `adjustMarginsForEdgeToEdge: auto`，避免内容被状态栏覆盖。
- **验证范围**：示例插件实际经过 `pluginStore` 注册、挂载共享输入框和卸载。
  外部插件的安装与装载见下面「Android 插件」一节。
  预览消息和模型是样本，无登录、后端会话或模型请求。

### 并装预览 APK（真 App，独立包名）

给人试用的预览包：**真 App**（与正式版同一份代码、同一个生产网关），包名 `com.forsion.tangu.nativepreview`、
桌面名「Forsion Preview」，与已装正式版（`com.forsion.tangu`）及其数据并存，互不覆盖。

```bash
rm -rf dist && npm run build && npx cap sync android
./android/gradlew -p android :app:assembleDebug -PnativePreview
cp android/app/build/outputs/apk/debug/app-debug.apk outputs/forsion-nativepreview-debug.apk   # 与普通 debug 包同一输出路径,先拷走
adb install -r outputs/forsion-nativepreview-debug.apk
adb shell am start -n com.forsion.tangu.nativepreview/com.forsion.tangu.MainActivity
```

- 这是 **debug 签名**的包（WebView 可远程调试、`src/debug` 的网络配置只对 localhost / 10.0.2.2 放行明文），只给内部试用，
  不发外;**不用、也不碰正式 keystore**。`-PnativePreview` 只挂在 `debug {}` 上，`assembleRelease` 不受影响。
- **手感要按正式包的速度看时再加 `-PnativePreviewFast`**（2026-10-13）：可调试的包里 ART 不做优化，原生那几块（半屏、Dock、胶囊）第一次出现明显更慢，
  拿它判断「点了有没有卡」会冤枉原生那一半。加上它 = `debuggable false`，仍是 debug 签名、同一个包名：
  `./android/gradlew -p android :app:assembleDebug -PnativePreview -PnativePreviewFast`。
  WebView 的远程调试照旧开着（`BuildConfig.WEBVIEW_INSPECTABLE`，只在 debug 这一档里能为真；台架要连页面）—— 开了 USB 调试的电脑能看到页面，
  以前的预览包（可调试）一直如此，没有更松。台架里要 `run-as` 的那几条（读应用私有目录）在这种包上跑不了。
- 两个包都注册了 `tangu://auth-callback`：在预览包里登录时系统会弹「用哪个应用打开」，选 Forsion Preview。
  scheme 是深链绑定身份，**不改**。
- 插件、笔记缓存、设置都在各自包的私有目录里，两边互不可见。

### 审阅样本页（模型面板截图台架）

```bash
FORSION_NATIVE_PREVIEW=1 npm run build
npx cap sync android
./android/gradlew -p android :app:assembleDebug :app:testDebugUnitTest -PnativePreviewSample
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n com.forsion.tangu.nativepreview/com.forsion.tangu.MainActivity
# 等待应用出现后；仅连接一台设备，Node 22+
OUT=/absolute/review-output node scripts/native-picker-emu.cjs
```

`-PnativePreviewSample` 与上面同一包名，但启动直接进 `native-preview.html` 样本页（`BuildConfig.NATIVE_PREVIEW_SAMPLE`）。
`native-preview.html` 只在 `FORSION_NATIVE_PREVIEW=1` 构建中包含；发布前用普通 `npm run build` 再 `npx cap sync android`，
并去掉 Gradle 的预览参数。原生模型面板也接入普通应用入口，样本开关只控制样本页面。
台架自己会跳到 `/native-preview.html`，所以装的是 `-PnativePreview` 包也能跑，只要 dist 带了样本页。

验收脚本通过真实 Compose 无障碍节点操作面板，并检查 Web 侧的草稿结果；输出浅色、深色、
英文、搜索键盘与插件截图，以及 `acceptance.json`。当前已覆盖 Android 15 模拟器；
真机、其他 Android 版本和完整外部插件目录仍待后续验收。

## Android 原生外壳：顶栏 + 通用底单（2026-10-02）

WebView 仍是内核，外壳换原生：两个可选宿主接缝在 `lcl/engine`，Android 宿主在 `src/nativeChrome.ts` / `src/nativeSheet.ts`，
Kotlin 在 `NativeChrome*` / `NativeSheet*`。没装宿主（桌面、Web、浏览器调试）时一切照旧走 Web UI。

- **`NativeChrome`**：原生顶栏取代 `.mb-topbar`（左抽屉 / 标题 / 右抽屉 / 标签页数 / 更多）。
  外壳（`shell` 模式）下它是**浮在页面上的两颗胶囊**，WebView 顶到屏幕上下缘（见下一条「悬浮胶囊 + 毛玻璃」）；
  `page` / `hidden` 仍是老布局：WebView 夹在上下两条实底之间，`--mb-top` 为 0。引导、成就、互联设备、旁聊等自带头部的全屏层用 `useNativeChromeClaim({ mode: 'hidden' })` 收起顶栏；
  **设置**改用 `page` 模式（标题 + 返回，分类页再加 `close` ×），Web 头部只在 `data-native-chrome` 时隐藏。
  **底部导航栏**：Space 切换由同一插件画成原生底栏（外壳把 Space 列表随 `spaces` 推过去，图标由宿主按 Space 的图标组件序列化）。
  图标是一张图的 Space（插件 Space 的 `iconFile`）：PNG 在页面里缩成 72px 随状态发过去、原色显示；图还没好、是 SVG 或超出体积预算时画配方 `icon` 的线条图标（`SpaceIcon.nativeFallback`）。
  点 = 切 Space；点当前那格不做事；长按 = 固定到桌面。2026-10-09 起它是一颗 **Dock 胶囊**，当晚按用户选的方案 ③ 定成
  **五个等宽的格子、图标在上名字在下、不滚动**：Space 不超过五个就全放进去；超过时是「主页 + 用户固定的三个」，最后一格是「全部」。
  当前 Space 不在 Dock 里时选中的是「全部」，它身上的小圆点取后面那些 Space 里最要紧的一个（等你处理 > 运行中 > 未读）。
  「全部」点开是原生半屏：所有 Space 排成四列的格子，末尾一行进「选择固定在 Dock 的 Space」（勾选清单：勾的时候半屏不动，关上时生效；满了先取消一个再选）；
  选了哪几个只存在这台设备上（`lcl/engine/spaceDock.ts`）。
  只在 `shell` 模式的**第一层页面**且 Space ≥ 2 时出现，键盘弹起、`page` / `hidden` 时收起；WebView 的下边距由插件一并管理。当前 Space 镜像在 `.mb-shell[data-space]`（仪器锚点）。
- **悬浮胶囊 + 毛玻璃**（2026-10-09，用户选定方案 B）：顶部左右两颗胶囊（左：返回 / 抽屉 + 标题；右：右栏 / 标签页数 / 更多 / 头像），
  底部一颗 Dock，胶囊之间和两侧露出页面。**谁画什么**：胶囊的底色、细边、图标、文字和触摸在原生层（Compose）；
  **模糊和投影在页面里** —— 原生视图糊不了 WebView 的内容，所以页面在每颗胶囊正后方垫一块 `backdrop-filter` 的板（`#nc-plates > .nc-plate`）。
  **几何以原生层为准**：每颗胶囊把自己的矩形报给插件，插件发 `layout` 事件（dp：`floating` / `top` / `bottom` / `status` / `plates[]`），
  `src/nativeChrome.ts` 的 `applyChromeLayout` 把它写成 `<body>` 上的 `--nc-top` / `--nc-bottom` / `--nc-status` 和那几块板的位置；
  外壳样式（`lcl/engine/singleColumn.css` 末尾）再换算成 `--mb-top` / `--mb-bottom`（除以 `--uiz`：`body` 有 1.15 的 zoom）。
  - **让位**：顶部沿用网页版那套（`--mb-top` + `base.css`「移动端内容顶满」名单）；底部是新的 —— 默认主区视图、抽屉和宽屏并排的侧栏**整块止于 Dock 之上**
    （失败方向是多留一条，不是被盖住）。想让内容从 Dock 底下穿过去的视图，在**最底下那个滚动器**上标 `data-under-dock`：
    面板铺到屏幕底，让位变成该滚动器的 `padding-bottom`（原有的底部留白写进 `--under-dock-pad`）。滚动器下面还有钉底按钮 / 脚注的视图不能标
    （会话列表是先把脚注排进滚动器才标的，见 `SidebarPane` 的 `dockHost`）。
  - **胶囊下面再钉一条**（通话条）：不逐页让位。应用在壳上设 `--mb-top-extra`（那一条占的高度），它并进 `--mb-top`，
    凡是给胶囊让位的页面一起让。通话条的那一份在 `desktop/frontend/src/mini/voiceCall.css` 末尾；`npm run stage:phone` 的 `call-bar` 逐页核对。
  - **挂在壳外的浮层**（通知卡片 `.ntf-wrap`、通话条 `.vc-bar`）：`--mb-top` 只在壳里有值，它们够不着，要自己用 `<body>` 上的 `--nc-top`
    （屏幕 dp，除以 `--uiz`）让到胶囊之下 —— 原生胶囊和 Dock 画在页面之上，压在底下的那一截会被盖掉。通知卡片的那一条在 `base.css` 的 `.ntf-wrap` 之后
    （日历里原本放底部的卡片在手机上也回到顶上，底部是 Dock）；`npm run stage:phone` 的 `notify-card` 核对。
  - **触摸**：两条原生条是透明的，只有胶囊接触摸；胶囊之间、Dock 两侧的触摸落到页面上（从两颗胶囊中间起手的右滑照样拉出列表）。
  - **关掉毛玻璃**（设置 → 外观，`data-glass='off'`）：板不再模糊，原生层把胶囊填成实色（状态里的 `frosted`）。
  - **只在外壳里悬浮**：进了主区（Dock 收起）WebView 底边回到导航条之上，输入区等贴底的 Web 界面不用改；键盘弹起同理。
  - 尺寸：胶囊区 58dp（6 + 46 + 6），Dock 区 80dp（6 + 68 + 6；图标 26dp），两侧 12dp；填充不透明度 0.5，模糊 18px、饱和 1.8。
  - **Dock 的手感**（2026-10-31，规矩在仓根 `DESIGN.md` §3「液滴展开 · Dock 选中块」，几何在 `DockDroplet.kt`）：选中块是 Dock 上**一整颗**同心胶囊（28dp），点按时流到新格，
    手指沿 Dock 横滑时跟着手指拉出尾巴，**松手才切**（过格轻震；滑到「全部」只开半屏）。选中不等页面：`rememberSelected` 先选，1.5 秒页面没跟上就退回。
    横滑在 Dock 的 `pointerInput` 上以 Initial 轮截走（格子的点按被取消），没动的长按照旧归格子。Compose 把系统取消合成成「已消费的抬起」，只有未消费的抬起才算选。
    进主区时 Dock 下沉 40dp 并淡出（380ms）：`NativeDockHost` 留住上一份状态直到走完，`dockMotion` 让视图保持可见，走的途中不接触摸，手指落到页面上；
    页面的模糊底板跟着走（`layout` 里 Dock 那块带 `motion: in/out`，`movePlate`）。键盘弹起、非悬浮模式、宽窗不播，还是当场切。
- **两级导航**（2026-10-04；只在画底栏的原生宿主下生效，Web / 桌面手机框 / 手机浏览器仍是抽屉）：有左栏的 Space 进来先看左栏 —— 全屏、标题 = Space 名、带底栏；
  点条目进主区（顶栏左侧变返回箭头、底栏收起）；系统返回 = 这一趟里走过的页往回退 → 回列表 → 回主页 → 在主页再按一次退到后台。冷启动、切 Space、重置布局都落在列表层。
  - **返回落在哪**（2026-10-13 改，用户实报「侧滑返回逻辑有些诡异，一不小心就返回桌面了」）：每个 Space 的第一层（列表、日历这类固定主视图）按返回先回主页（排第一个的 Space，和底栏认的是同一个），
    只有主页才退到后台，而且要**两秒内再返回一次**：第一次只弹系统 Toast「再返回一次退出」。之前是哪个第一层都一次退到桌面，而全面屏的返回是左右两条边往里滑，在列表上起手靠边划一下就中。
    用提示而不用系统的「缩小预览」：预览只有 Android 15 才默认有，提示在哪个版本上都一样（用户定：不看机型，安卓上要有基本一致的体验）。
    从列表点进去的那一页是「这一趟」的起点：返回回列表，不翻出进来之前看过的那一页（`lcl/engine/listTrips.ts`，单测同名）；一趟里面自己走出来的页（笔记 → 链接 → 另一篇）照旧能退。
  - **边缘返回跟手**（2026-10-13，用户实报「不跟手」）：从屏幕边缘起手的返回归系统，页面只收到一个 touchcancel。Android 14 起系统把手势走到哪告诉 App ——
    `NativeBackPlugin.kt` 转成 `gesture` 事件，`MobileRoot` 先问清这一下返回会不会滑动一侧面板（`planBack()`，不许有副作用），会的话用页内横滑同一套画法逐帧画出来（lcl 的 `drawerPreview`），
    松手落定、中途放弃弹回。系统不报进度的版本（Android 13 及以下）没有这三个事件：过程中不动，松手时走同一段过渡动画 —— 落点、提示、动画都一样，只少了跟手。
    ⚠️ 浮层接返回靠 `forsion:mobile-back`；带 `detail.probe` 的那一种只是问「你接不接」，监听方 `preventDefault` 作答、**不许动手**（新加监听方照 SingleColumnHost 头注写）。
    ⚠️ Android 14 起按返回**键**也会先来一个「开始」再来「完成」，没有中间的进度。
    ⚠️ 这一下返回做什么在**松手那一刻**重新算，起手时那一份只用来决定画不画预览：手指按着的时候可能弹出了别的浮层，那就该先关它（不报进度的版本本来就只在松手时算一次，两边结果一样）。
    一个手势没等到收尾（系统没报取消、App 被切到后台）时，下一次起手 / 页面转入后台会先把它弹回去；松手后的清理排在下一帧，下一次起手时取消它，不然会清掉新这一次的中间态。
  - 仪器：`ONLY='back: the first' npm run emu:nativeshell` —— 用返回键、也用真的从左右边缘往里滑，把每一步落在哪走一遍，整趟打印并存成 `OUT/back-trace.txt`；
    `BACK_TRACE=1` 只记不判（拿来读一个旧包）。滑到一半停住量页面动没动（Android 14+ 要动），中途放弃要回到原位；最后一段把手势事件拦在页面外面再走一遍，
    当作「系统不报进度」的版本：落点和提示必须一样，过程中不许动。再往后一段（H）把手指掐不准的顺序经插件说话的那条桥重放：一帧里连着三次起手、按着的时候上面弹出了要接返回的东西。⚠️ 本机只有 Android 15 的模拟器镜像能起（28 / 32 的镜像缺 system.img），旧系统没有真跑过。
  左栏不是「点开一项进主区」的列表时，在 Space 定义里写 `listFirst: false`（日历的待办）：主区是第一层，左栏仍是抽屉。
  左栏有几个视图时，列表层顶上留一个切换下拉；左栏的头一个视图自己就给了其余几个的入口时，在 Space 定义里写 `soleList: true`（笔记：搜索在顶栏，标签是列表里的一档）：列表层只画头一个，不留下拉。只换画谁，leaf 与存下的布局不动。
  配方 Space（插件包里带的 `space.json`）一律主区是第一层：配方照桌面三栏写，它的左栏未必能把人带进主区。
  没有左栏的 Space（主页、Muse…）主区就是第一层。层级镜像在 `.mb-shell[data-nav]` = `list` / `detail` / 缺省（仪器锚点）；**样式挂 `.mb-shell[data-list-first]`**（两级导航生效时恒在、值不变），别挂 `[data-nav]` —— 它的值每次进出主区都变，挂在它下面的规则每次都要重新匹配，其中几条会让整页样式重算。
- **第一层的主区晚一拍挂**（2026-10-13，用户实报「迟钝」）：进一个「先看列表」的 Space 时，列表后面那张主区视图（屏外）不再同步挂 —— 实测底栏点 Tangu 要先把看不见的对话页整个装一遍才出列表。
  现在列表先上屏，主区视图随后作为一次可打断的后台渲染挂上（`SingleColumnHost` 的 `LateMount`）；人先点了条目，主区带着空页先滑进来、内容挂好即现。不在列表层出生的视图照旧同步挂。
- **进出主区不整页 / 整列重算样式**（2026-10-13，用户实报「迟钝」；`MODE=trace npm run emu:perf` 量出）：两处都是「会继承的量每进出一次翻一下」。
  ① 底部让位 `--nc-bottom` 写在 `<body>` 上：主区层 Dock 收起时不再清它（`src/nativeChrome.ts` 的 `applyChromeLayout`），主区和右侧面板（它只在主区层打得开）自己的让位在 `[data-list-first]` 下恒为 0。
  ② 列表面板收起时不再走 `.mb-drawer` 的 `visibility: hidden` + `pointer-events: none`（两个都继承，60 条会话 ≈ 1400 个元素每开合一次重算两遍，占了点会话到开始滑动那一帧的一半以上）：
  两级导航下钉成常量，改由不继承的办法顶上 —— 收起时盖一层 `::after`（滑出途中点不到条目）、`aria-hidden`（读屏跳过；只在开着读屏时挂，见下）、焦点请出去并且不许落进来（`SingleColumnHost` 的 `Drawer`）。
  外接键盘的 Tab：焦点第一次落进收起的面板时才给它挂 `inert`（之后整块被跳过）—— 不一上来就挂，因为 `inert` 和那两个属性一样会让整棵子树重算，这笔只让真在用键盘的人付。别的抽屉不变。
  数（降速 4 倍）：返回那一下的样式重算 330~460 → 约 20 ms，最长一帧 260~470 → 170~220 ms；点会话后主区出现 240~530 → 185~430 ms。
  ⚠️ **滑动期间不许顺手做善后**（同日，用户上手后说「动画有点卡顿」）：`aria-hidden` 原先和 `.open` 同一次提交，在开着无障碍服务的手机上（读屏、自动点击 / 跳过广告、密码填充都算；台架的界面树读取也会把它打开）
  要把列表那 1400 个节点的无障碍树整个重建，正好落在滑动的头一帧 —— 合成提交从个位数变成 110~160 ms（降速 4 倍），动画的钟照走、画面晚出来，开头被吃掉一截。
  先改成等滑完（`PARK_SETTLE_MS`）再挂：进主区干净了，返回那个方向滑动前后仍各有一笔 ~137 ms。所以最后是**只在开着读屏时才挂**：需要这个标记的只有读屏（它按顺序一个个念，会念进收起的列表）。原生外壳把「触摸浏览开没开」随 `layout` 报上来（`NativeChromePlugin.reportLayout` 的 `reader`，开关变了会再报一次），
  `applyChromeLayout` 写到 `<html data-reader>`，`Drawer` 认它；没开读屏的手机这个属性从不出现，进出主区一笔都不付。⚠️ 认的是触摸浏览，不是「有没有无障碍服务」—— 后者把密码填充、自动点击也算进去，等于没筛。开关控制这类不走触摸浏览的辅助服务看得到收起的列表（点不到、焦点进不去），是已知的上限。
  台架：两级导航那条先在读屏关着时判「没有 `aria-hidden`」，再把经桥进来的 `layout` 报告都改成 `reader: true` 判「滑完后挂上、回列表摘掉」（系统的读屏开关不动，Kotlin 读开关那一行没被覆盖）。
  找这类问题：`MODE=trace npm run emu:perf` 每段末尾的「slide … commits」一行（滑动前后有没有长提交、滑动期间主线程干了多少活），
  再用 `INJECT_JS=<file.js>` 在装好的包上把嫌疑的那一行顶掉对比（当天的两份脚本：让 `setAttribute('aria-hidden')` 不生效 / 让 `blur()` 不生效）。
  模拟器的显卡是电脑的：毛玻璃、光栅化在真手机上的开销这里量不出来。
- **贴底的东西跟着键盘走**（2026-10-13，用户实报「应该有过渡动画，而不是突然闪现上去」）：输入区、笔记编辑器底部那条工具栏不再一下子跳到键盘要去的位置。
  元素用 `data-kb-rise` 报名（`src/keyboardRise.ts`）；`data-kb-rise="end"` 给整列用（聊天那一列）：里面标了 `data-kb-end` 的滚动器停在末尾时整列一起走（对话跟着输入区，像原生聊天），
  往上翻着看的时候整列不动、只有输入区自己走。现在报名的：聊天列 / 输入区（`ChatView`）、笔记的底部工具栏（`.amx-mbar`）。新加贴底的条，标上这个属性即可。
  - **所有 Android 版本的基础表现**（页面自己做，不靠原生）：键盘一动，页面高度一步变到位，页面当场把报名的元素从原来的位置滑到新位置 ——
    键盘收起时页面先变高，元素滑下去；Android 15 以前键盘弹起时系统先把窗口变矮，输入条从页面新的底边下面滑上来（只滑条，不滑整列：整列从那么低起步会在顶上露出一截）。
  - **Android 15+（外壳自己管边距的地方）弹起时更进一步**：`NativeChromePlugin` 在键盘滑上来的过程中不动 WebView 的高度（`imeMoving`），动画开始时发一条 `ime` 事件
    （要走多远 `rise`、多久 `ms`、键盘自己的曲线 `ease`、发出的时刻 `at`），元素按这条曲线跟键盘同步上去；键盘到位后 WebView 才变矮，页面在变矮的那一帧把位移撤掉，此后由排版站在那里。
    事件到页面有几毫秒到一两帧的延迟，动画用负的 delay 从键盘已经走到的进度起步。键盘变高（切到表情面板）同理；变矮不发事件、边距当场给回。
    收起也发一条（`rise` 0）：键盘还没到位就被收起时页面从没变矮过，看不到高度变化，靠这一条把正在上升的元素从当前位置放下来。
  - 一段没走完的位移被下一段接上时，下一段从元素此刻画在哪儿起步（键盘半路掉头不跳）。
  - 不动的情况：系统关了动画（`prefers-reduced-motion`，或时长 0）、不是键盘引起的高度变化（小于 120、转屏、没有输入框在焦点上）。
    ponytail: 分屏里拖分隔条、输入框又正好有焦点时，高度变化会被当成键盘（输入区滑一下到新位置）；要分清得让原生先报键盘状态，事件和 resize 的先后没有保证，没做。
  - 仪器：`npm run test:kbrise`（不用设备：哪个元素在哪种高度变化下从哪滑到哪）；模拟器 `ONLY='keyboard: the input travels'`（逐帧采：页面变矮之前输入区已经走完全程、变矮那一帧不跳、对话和输入区的间距不变；收起方向同理）。
  - ⚠️ Android 15 以前的那条路只有单测、没有真机看过（本机只有 15 的镜像）。⚠️ 第一层页面（有 Dock）弹键盘时 Dock 仍是当场消失，输入区会先落下 Dock 那一段再跟键盘上去。
- **按压水波纹**（2026-10-13，用户实报「没有原生安卓的触感」）：Android App 里按压反馈是从手指落点散开的一圈（`src/tapRipple.ts`），画在 `<html>` 下唯一一张浮层里、盖在被按元素上，不碰元素自己的样式；
  能滚的容器里先等 80ms 再画（滑列表起手不闪）。别的端仍是 `base.css` 那层整块变灰，两边认「能按」的名单是同一份。台架：`ONLY='touch feedback'`。
- **手机整屏列表与主页（布局「二」，2026-10-09 用户选定）**：列表层不再是桌面侧栏原样铺满，换成手机自己的一套 ——
  顶上一排分类胶囊（点一下切换），下面是按最近活动排的两行的行（标题 + 一句近况、行尾是时间，按 今天 / 昨天 / 这一周 / 更早 分段，置顶的在最前），
  **向左滑一行**露出操作，右下角**一颗主按钮**（点 = 这一页最常用的新建，长按 = 其余的新建，走原生半屏），**在顶上再往下拉 = 搜索**
  （与右胶囊里的搜索钮同一个动作），第一次进来有一条说明手势的提示。共用件在 `desktop/frontend/src/components/phoneList.tsx` / `.css`
  （分类胶囊、分段、`SwipeRow`、`ListFab`、`usePullToSearch`、`ListHint`），闸是 lcl 的 `useListFirst()`（= 两级导航的列表层），
  样式全部挂在 `.mb-shell[data-list-first]` 之下 —— 桌面、网页、手机浏览器一行都不渲染。已接：Tangu 会话列表（`SidebarPane` 的 `timeline`）、
  笔记列表（最近 / 文件夹 / 白板）；主页是今日安排。
  - 行尾没有「⋯」了：行的菜单 = 长按（WebView 的 `contextmenu` → 原来那份原生半屏菜单）。
  - 左滑一行（2026-10-14 起）：行本体和那排钮在一条横轨上，手指拖的是轨的 `translateX`（`touch-action: pan-y`，纵向仍是列表的滚动），
    松手按手指速度接一条带一点回弹的弹簧（`lcl/engine/spring.ts`，采样成 CSS `linear()` 缓动，过渡跑在合成线程上）；点别处 / 点行本体收回走同一条弹簧。
    之前是浏览器的横向滚动 + `scroll-snap`：吸附那一下是 Chromium 固定的缓动、不管手指多快，用户说「线性、没有原生那种灵动感」。
    页面 / 抽屉的跟手拖拽松手同样接弹簧（`SingleColumnHost` 的 `release`，不回弹）；不支持 `linear()` 的旧 WebView 沿用原曲线、时长按剩下的路程缩短。
    **分类之间不做左右滑切换**（和滑一行是同一个手势）。台架 `ONLY='phone list: a left swipe'`（逐帧打出行的位移，并钉着「落定走的是弹簧」）。
    ⚠️ 露出来的操作按钮**不做跟着滑动进度的渐显 / 放大**（`animation-timeline: view()`；2026-10-13 删掉，用户实报「滑出置顶 / 重命名 / 归档时卡」）：
    挂上滚动驱动的动画后每一帧都要主线程重新更新图层 —— 降速 4 倍下滑动头一帧多一次 30 ms 的提交，
    整段滑动里图层更新 524 次（去掉后 28 次）。别加回来；量法 `MODE=trace STEPS=row-swipe npm run emu:perf`，台架钉着「按钮上没有动画」。
  - 滑出来的是一排**只有图标的圆钮**（2026-10-10 用户定：不带文字）。名字在读屏标签上（`aria-label`），首次提示按顺序说过一遍；
    所以成对的动作要各用各的图标（置顶 / 取消置顶、收藏 / 取消收藏）。
  - 尺寸按屏幕 dp 写：`--pl-dp` = 1dp 在当前容器里折合多少 CSS px（外壳 1.15 的 zoom、抽屉里再 1.15）；字号只用六档界面角色。
  - 笔记没有修改时间和正文摘要可读，所以「最近」是「这台手机上最近打开过的」，第二行是所在文件夹。
- **账号 / 设置 / Forsion Unit 切换**（2026-10-04，10-05 改）：原生宿主下左栏底部那一排不再渲染。账号是第一层页面顶栏最右的头像（有头像图用图，否则首字母；未登录是人形图标），
  点开是同一份账号菜单 —— 账号卡隐身挂在 `MobileRoot`，经 `@/services/accountChip` 把「显示什么 / 点了做什么」交给 `src/nativeChrome.ts`；头像图在 JS 侧裁方、缩到 96px 再过桥。
  **设置与「Forsion Unit 切换」是这张菜单里的两行**（同微信「我 → 设置」；10-04 那一版排在「⋯」最前，一天后按用户意见搬走），所以只在第一层页面点得到；
  未登录 / 登录过期时点头像同样开菜单（登录是其中一行），不再直接跳登录。判据只有一份：`lcl/engine/moreSheet.ts` 的 `accountMenuItems` / `moreItems`
  —— 一项要么在头像菜单、要么在「⋯」；宿主没有账号项（没有头像）时这两项留在「⋯」最前。
- **手机竖屏的「⋯」只装这一页的事**（2026-11-18；判据 `SingleColumnHost` 的 `phoneNow()` = 宿主画底部导航栏 × 不是并排的宽屏）：
  原来住在「⋯」里的全局项各有一个去处 —— 明暗、命令面板跟着设置进头像菜单；商店、成就、反馈、首方的 Ribbon 入口进 Dock「全部」半屏的「更多」一组
  （亮着红点的，点挂在 Dock「全部」那一格上，状态字段 `allDot`；半屏里那一格的图标角上也有一个点，红点的意思经 `detail` 传过去、读屏时念出来）；没处去的（带 `component` 的项、没有头像时的设置和开关、Dock 没有「全部」格时的入口）才留在「⋯」。
  三处的口径在 `lcl/engine/moreSheet.ts`（`MoreSeats`），一项恰好在其中一处。页面自己的项由视图经 `useNativeChromeExtras` 的 `more` 声明（对话页：置顶 / 重命名 / 归档 / 在这条对话里查找）；
  这一页什么都没有时状态里带 `more: false`，原生顶栏不画这颗钮（右胶囊空了也不画）。手机上也没有「新建标签页」和前进后退那一行（系统返回走同一份页内历史）；
  已有的多个标签照旧能切、能关。平板横屏、抽屉形态（网页 / 手机框）一概不变。台架：`stage:phone` 的 `page-more` 场景。
- **本地 / 云端**（2026-10-05）：原先占着每个左栏顶部一行的「本地 | 云端」胶囊，手机上并进了「Forsion Unit 切换」弹层最前面的「智库」一段（桌面 08-23 就并进了 Unit 切换器，同样排在最前）。
  它只换笔记库（`window.amadeusVaultMode.switch`），与同一弹层里的「在哪运行」是两根轴。弹层没上架（无 `unitsList` 桥）时 `VaultSideSwitch` 仍画胶囊，库切换不会两头都没有。
- **`NativeSheet`**：通用 Compose 半屏底单，四种 `kind`：`menu`（分组 / 勾选 / 子菜单 / 搜索 / 行尾按钮）、`checklist`、`prompt`、`confirm`。
  调用方用 `presentNativeMenu` / `presentNativeChecklist` / `presentNativePrompt` / `presentNativeConfirm`，拿到 `{ handled: false }` 就渲染自己的 Web UI。
  - `checklist`（2026-10-14）：勾选在原生那边就地翻转、半屏不动，怎么关上（完成 / 下滑 / 点外面 / 返回）都一次答回勾了哪些（按勾的先后）。
    ⚠️ 要「点一下变一下」的半屏别再用 `menu` + 每点一下按新状态重弹：原生答复是一次性的，重弹 = 半屏落下再升起，用户实报「选一个闪一下」。
    还在重弹的只剩标签页底单的「×」关标签。
  已接入：标签页底单、更多底单（无自定义组件项时）、`ContextMenu` 原语（`pickNativeCtxItem`）、`askString`、无 children 的 `ConfirmDialog`。
- **「⋯」里的插件命令**：命令声明 `moreGroup = { id, title }` 就按组列进「⋯」（Web sheet 与原生底单同一份整形，`lcl/engine/moreSheet.ts`）；
  外置插件的命令由 `pluginCommandBridge.ts` 的桥按插件分节（节标题 = 插件名，开关命令带勾选态）。手机没有 ribbon，这是插件命令的一键入口；
  手机竖屏上这一节只在插件自己的页面出现（`moreGroup.when`，桥填的是 `pluginOwnsPage`：屏上是它带的 Space 或它注册的视图），别的页面走命令面板。
- **应用市场**与设置同款走 `page` 模式：列表页「返回」= 退出市场；详情页标题 = 条目名，「返回」= 回列表、「×」= 退出市场。
- **`SheetMenu`**（`lcl/engine/nativeSheetMenu.ts`）：一份条目（文案 + `run` 回调）同时喂 Web 菜单与原生底单。
  点击触发的菜单用 `openNativeSheetMenu(build, { onFallback })`（无宿主同步返回 false，走原 Web 路径）；
  状态驱动的右键/长按菜单用 `useNativeSheetMenu(open, build, onClose)`（返回是否该渲染 Web 菜单）。
  已接入：输入框模式菜单（审批档走同一个 `setApproval`）、添加菜单（会话 / View 二级页带搜索）、回退菜单、项目选择器、
  账号卡片（额度 + 切换账号 + 退出）、侧栏会话 / 工作区菜单、Orbits「+」与行菜单、设备会话菜单、Workspace 模式、主页收纳夹菜单、
  笔记列表的「新建」菜单（空白处右键 / 手机主按钮长按；笔记列表其余的行菜单仍是 Web 菜单）。
  刻意留 Web：斜杠面板、@ 提及、`[[` 弹层、选区工具栏、上下文环、审批托盘、Ultra 确认、群聊设置、审批规则、壁纸面板、收纳层。
- **`NativeFilePicker`**：底单里选「添加文件」时 WebView 没有用户激活，`<input type=file>.click()` 会被 Chromium 静默丢弃；
  改走系统文档选择器（`window.tangu.pickFiles`，单个 25MB / 合计 60MB / 最多 20 个，超限的列名提示，不静默丢）。
  「＋」底单里它拆成三行：**拍照**（`takePhoto`：系统相机 App 拍进本应用缓存的 `camera/`，经自家 FileProvider 读回；
  清单声明了 CAMERA，所以拍之前先申请这一项，被拒有提示）、**相册**（`pickPhotos`：系统照片选择器，只列图片，
  文件名是系统给的编号 —— 选择器不透露原名）、**文件**（原来那条）。同一时刻只开一个选择器 / 相机（原生 `busy` 闸）。
- **下拉框**（`lcl/engine/nativeSelect.ts`）：`<select>` 点开的是 WebView 自带的白底对话框、不跟主题。原生宿主在场时，
  一只捕获阶段监听把这次按下接过去，选项走同一张原生底单，选中后写回元素并派发 `input` + `change`（React 的 `onChange` 照常走），
  组件一处不用改。不接管的：多选 / 列表框、超过底单条数上限的、插件 iframe 里的；宿主呈现失败过一次的那个下拉此后交还浏览器。
- 文案、图标、主题全部由 Web 侧传入（i18n 跟随当前语言）；Kotlin 不持有用户可见字符串，只做载荷校验（大小 / 深度 / id 唯一）。

真机验收（一台模拟器/设备，debug APK，后端全由 CDP 桩住，不碰真服务器；结束时还原 token / 语言 / 主题）：

```bash
rm -rf dist && npm run build && npx cap sync android
./android/gradlew -p android :app:assembleDebug :app:testDebugUnitTest
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
OUT=/absolute/out npm run emu:nativeshell   # ONLY=tabs,prompt 只跑子集
```

负对照在 `e2e:boot`：浏览器里没有原生宿主时必须仍是 `.mb-topbar` + Web 标签页底单。

悬浮胶囊那几条单独跑：`ONLY='native top bar,hidden overlay,floating chrome'`（前两条给后面的量状态栏高度；约 3 分钟）。
其中「on every Space's first level…」会把 Dock 上每个 Space 走一遍、把能滚的都滚到底，报出还压在 Dock 后面的文字和按钮，
并打印每个面板是默认让位还是标了 `data-under-dock` —— 新加 Space 或改左栏之后先看它。
哪条红了，产物目录里除了 `fail-<n>.png` 还有 `fail-<n>.xml`（失败那一刻的界面树：读屏标签和矩形截图里看不出来）。
⚠️ 界面树里按钮的矩形是**触摸范围里没被邻居占走的那部分**：胶囊里 40dp 的按钮报出来高 48dp、宽度在下一颗按钮处被切掉，
带内容的按钮（标签页计数）的读屏标签挂在子节点上、矩形却是按钮自己的 40dp —— 找子节点按中心点判，别按「整个在里面」。

### 先跑快的，整套只在合并前跑（2026-10-09）

改原生栏或台架时按这个顺序，别每改一下就把整套跑一遍：

1. **不用模拟器的布局测试**（几秒）：`npm run test:nativebar`。两颗胶囊和 Dock 单独拿出来在 JVM 上排版（Robolectric，
   `NativeChromeBarLayoutTest.kt`）：尺寸与触摸范围、读屏标签、搜索钮和标题第二段只在页面声明时才有、Dock 五格怎么排
   （放得下全放、放不下是固定的四个 +「全部」、不在 Dock 里时选中「全部」、「全部」的圆点取最要紧的）。
   改 `NativeChromeBar.kt` 先跑它。推送动到 `mobile/android/` 时 CI 的 `android-unit` 跑全部 Kotlin 单测。
2. **手机列表和主页的版式**（半分钟，不用模拟器）：`npm run stage:phone`（`scripts/phone-stage.cjs`）。App 的页面这一半（vite dev，改了即热更新，
   不用出包装包）跑在 411×914 的触屏浏览器里，后端由脚本里的夹具作答，原生外壳由一份替身顶上（只把胶囊和 Dock 的位置告诉页面，画成半透明的块），
   于是两级导航、列表层、让位都按真机那样生效。逐屏量尺寸并截图（`OUT=` 指定目录，`ONLY=home,tangu-list` 只跑几屏，`THEME=dark`）。
   收件箱也在里面（`inbox-list` / `inbox-swipe` / `inbox-search` / `inbox-open` / `inbox-reward`：手机版式的列表、左滑出已读 / 归档 / 删除、搜索、信、带领取条件的奖励信；信是按手机本地收件箱的存法种进去的）。
   收件箱走的是宿主的列表源,所以这几屏也就是「平铺的列表源在手机上怎么画」的验收。
   主页用 `ONLY=home,home-trip,home-status npm run stage:phone`，覆盖今日安排、未读点和从主页打开笔记再返回。
   原生底栏和键盘再用 `ONLY='phone Home:,dock droplet:' npm run emu:nativeshell` 复核。
   它没有真手指：左滑、长按、下拉、键盘这些在第 3 步的模拟器上测。
   **点发送后各段耗时**：`npm run time:send`（`scripts/send-timeline.cjs`，约一分钟）。同一个页面接到另一个源上的真 HTTP 服务，每次应答压一个往返，
   打出点击 → 发送键转圈 → 请求发出 → 到服务端 → 确认 → 消息上屏 → 事件流接通 → 答复上屏的毫秒数，外加屏上什么都没有的时长（`blank`）。
   `RTT=` 改往返时间，`HOLD=` 给服务端加处理时间，`CPU=` 改降速倍数。发送的两个场景单跑：`ONLY=chat-send,chat-first-send npm run stage:phone`。
   云端文件的下载进度（百分比、离开、断线、重试）用 `E2E_PROGRESS=1 npm run e2e:cloudnote`，先 `npm run build`。
3. **受影响的那一组**（一两分钟到几分钟）：`ONLY='…' npm run emu:nativeshell`，写法见上。
   手机列表这一组：`ONLY='phone list,phone notes list,phone inbox list,notification card'`（后两条 2026-10-13 加：收件箱 =
   「平铺的列表源」在真机上 —— 主按钮拉信、真手指左滑出圆钮、长按出原生菜单、下拉出搜索行并弹键盘、点开信；
   通知卡片对着真胶囊和 Dock 量位置，并用真触摸点它的关闭钮）。
4. **整套**（70 条，约 15 分钟）：只在合并前跑一遍。

- ⚠️ **共用的模拟器上先看装上的是谁的包**：`adb install -r` 遇到版本号比设备上低的包会被拒（`INSTALL_FAILED_VERSION_DOWNGRADE`），
  设备上留着别人的构建，台架照跑、照出结果。装包用 `adb install -r -d`，并核对输出里有 `Success`（别接 `| tail` 之后再 `&&`，
  那样拿到的是 `tail` 的退出码）；台架开头的 `package:` 一行写着这一场测的是哪个版本、几点装的。

台架读界面树走一个常驻的读取器（`scripts/lib/UiTreeServer.java`：第一次读的时候现编、推到设备上用 `app_process` 起，
不往 App 里装任何东西）。原来每读一次都是 `uiautomator dump` —— 起一个进程、再干等满一秒，一次 2 秒，占一场运行的五分之四；
常驻之后界面安静时一次 0.03 秒。2026-10-09 同一个包上实测：受影响的 13 条 490 秒 → 133 秒，整套 62 条 43.6 分钟 → 12.9 分钟。
读出来的节点和属性值与 `uiautomator dump` 一致，`npm run emu:treecompare` 把两种读法并排比（改了读取器或换了模拟器镜像之后跑）。
每场运行最后的 `time:` 一行是时间花在了哪 —— 现在剩下的大头是脚本里写死的等待，不是读树。

- ⚠️ 设备上**只有一个 UI 自动化的位置**：读取器连着的时候别人的 `uiautomator dump` 会失败。所以它 30 秒没人问就自己退出
  （台架被强杀也不会一直占着），台架结束或被 Ctrl-C 时会叫它退。手动清：`adb shell "pkill -f 'UiTree[S]erver'"`。
  同一台设备上的两场台架本来就不能同时跑（共用 App、调试端口），共用的模拟器照旧排队。
- ⚠️ 和 `uiautomator dump` 一样，它连着的时候**其他无障碍服务是暂停的** —— 只是从「每次读的那一下」变成了整场。
  要测无障碍服务本身的用例加 `EMU_TREE=dump`，走老办法。
- `EMU_IDLE_MS`（默认 500）：读之前等界面安静多久，从最后一次变化算起。某条在慢机器上读到半截动画就调大。
- 编不出来或起不来（没有 `javac`、镜像不让）时台架说一句，然后自动退回 `uiautomator dump`，不会因此变红。
- ⚠️ **台架的假登录不带账号身份，所以每次启动布局都是空的**：布局按账号存（`lcl_sc_layout_v1:account:…`），假令牌解不出账号，
  App 每次启动都当成一个新的匿名账号 —— 「启动时还原了什么」在缺省状态下根本测不到（2026-10-12：手机主页启动后套着上一个
  Space 的布局，这个问题就躲在这里，两轮都没被台架看见）。要测跨启动的行为，照「launch: left in another Space…」那一条的做法：
  换一个带 `userId` 的令牌再重启，结束时换回来。往已存布局里塞东西的检查用 `leaveHomeForItsSlot()` 找当前账号的那一格，
  别取「第一个有主页布局的格子」（那多半是以前某次启动留下的，改了等于没改，检查在哪个包上都绿）。
- 启动时的布局交接（2026-10-16）：在用的那份记着它是哪个 Space 的（`space`），启动时先归档进它自己的槽、再把启动 Space 的槽搬进来
  （`singleColumnStore.adoptSingleColumnLayoutCold`，经 `adoptSpaceLayoutCold` 调到）。「launch: left in another Space…」那一条钉着
  两个后果：停在 Tangu 退出后 Tangu 还带着上次的两个标签；「启动时进入」设成 Agents 时它是自己的布局、不穿 Tangu 的。
- **给人上手看**：`HOLD=40 npm run emu:nativeshell` 不跑检查，把 App 停在演示数据状态（假账号、几条会话、带一个测试插件的商店），
  留 40 分钟；到点或删掉产物目录里的 `holding` 文件就收尾、把设备还原。演示数据挂在这次启动上，App 被划掉重开就没了。
  要让人自己点，模拟器得带窗口起（去掉 `-no-window`）。

### 白板手写：墨迹在不在手指下面、有没有断（`emu:boardink`）

```bash
PKG=com.forsion.tangu.nativepreview npm run emu:boardink   # 约 1.5 分钟；要先装好能调试 WebView 的包
```

用 `adb shell input` 滑两笔，拿屏幕像素比对墨迹和手指经过的范围，再核对采样有没有全部存进文件、有没有被取消。
接着用真的手写笔事件打开笔模式，在画笔工具下双指张开：要放大、内容贴着手指、不留笔画（B5，要 0.2.5 之后的 Forsion-Xuan）。
再连着离开、打开白板五次，每次写一笔，墨迹都要在手指下面（B6，也要 0.2.5 之后的）：页面是滑进来的，滑到一半装好的白板会记住半路上的位置，
每次记没记错要看时机，所以跑五次。竖屏平板走同一套滑入，横屏平板的列表停在旁边，没有这个问题。
模拟器的系统 WebView 是 Chrome 124，页面整体又放大到 1.15 倍，正好是墨迹会偏离手指的那种组合：白板靠 `src/cssZoom.ts`
（Forsion-Xuan）抵消页面缩放，`currentCSSZoom` 要 Chrome 128 才有。桌面 Chromium 上的手指用例是 `check:boardfinger` 和 `check:boardphone`。

### 白板上贴着屏幕边起笔（`src/boardEdge.ts`）

开着手势导航的安卓把贴边的横滑当成返回：页面只收到一两个 `pointermove` 就被取消。画图工具激活时（Xuan 在 `.amx-boardhost` 上写
`data-draws`，要 0.2.4 之后的版本；没有这个标记时一切照旧）分两层处理：

- **让边**（Android 10 起）：`NativeBackPlugin.edges` → `setSystemGestureExclusionRects`。系统每条边最多让 200dp，让的是上一笔起笔那一行的上下，
  跟着书写走；顶栏、工具岛、弹出的浮层所在的行不让。换成选择 / 抓手工具、离开白板、切后台时收回。
- **兜底**（所有版本）：让不出来的地方笔画仍会被系统打断，已写的部分留着，但这一下返回不离开白板。
  ⚠️ 返回事件到的时候笔画早已被取消，所以认的是「从画布的边上落下、以取消收尾、之后没有新的落点」；落在原生顶栏上的手指页面收不到，
  由 `AppActivity.dispatchTouchEvent` 补报（`gesture` 事件的 `elsewhere`）。

从工具岛两侧、顶栏侧滑仍是返回，顶栏的返回钮不受影响。仪器：`npm run test:boardedge`（不用设备）；`emu:boardink` 的 B3 / B4 在模拟器上真滑，
要手势导航。B3c 把让边请求和手势进度拦在页面外，当作更早的系统；本机只有 Android 15 的镜像，旧系统没有真跑过。
预览包遇到装着的伴随包 `com.forsion.tangu.hands` 启动会崩，跑之前先 `adb shell pm disable-user --user 0 com.forsion.tangu.hands`，跑完 `pm enable`。

### 手写笔侧键

白板把笔上的键映射成工具（默认侧键 = 橡皮：按一下切换、再按一下切回，按住时临时使用；第二个键 = 撤销）。映射和手势规则在 Xuan 的
`src/penButton.ts`，原生只管报按下和松开：`AppActivity` 的三个 `dispatch*` 覆写把事件先给 `PenButtonPlugin.kt` 看，
笔自带的按键状态和按键码两路合成一路（`PenButtons.kt`），经 `src/penButton.ts` 变成页面事件 `forsion:penbutton`。
白板开着时才听；那时笔发来的翻页键归白板，平时和键盘上的翻页键一律不动。只有厂商自家应用能读到的键（如部分笔的双击）收不到。
仪器：`npm run test:penbutton`、`PenButtonsTest.kt`，都不用设备。

### 量帧：哪一下卡、卡在哪（`emu:perf`）

「手感像网页」「点了要等一下才动」这类反馈先跑它，拿到数再改（2026-10-11 建）：

```bash
PKG=com.forsion.tangu.nativepreview npm run emu:perf     # 约 4 分钟；RATES=1,4 REPS=3 ONLY=open,scroll,drag,back,list,space
```

它像 `emu:nativeshell` 一样接管后端（60 条会话、一段 60 条消息的长对话，页面上约 4800 个元素），然后逐个做手势：
点列表行进对话、滑对话、手指拖着页面返回、系统返回、滑列表、在 Dock 上切 Space。每一行报：主线程在输入之后那段时间里出了几帧、
最长卡住多久（以及在输入后第几毫秒）、主线程的时间花在脚本 / 样式 / 排版上各多少、Android 实际画了几帧。
每次运行还报一行「插入一个元素要多久」—— 正常是几毫秒；到了 50 毫秒上下，就是又有选择器让每次插入都重算整页样式
（见 `desktop/frontend/src/cssHasGuard.test.ts`）。

- **看 4 倍降速那一半**（`4x` 开头的行）：模拟器跑在很快的电脑上，`1x` 比旗舰手机还快；`4x` 大致是一台中端手机。
- ⚠️ 机器负载高于 6 左右数字就不可信：先看 `uptime`，别和打包、别的台架同时跑。
- ⚠️ 模拟器的显卡是电脑的：毛玻璃、光栅化在真手机上要多少，这里量不出来。
- `MODE=land`（可加 `MSGS=short`）：长对话是先挂最后 12 条、再分批往上补的，这一项逐帧看补的过程中页面是不是一直贴着底部
  （「偏离底部的帧数」必须是 0；改吸底逻辑、分批挂载、滚动容器的样式之后跑它）。
- `MODE=trace` 默认追「列表 ↔ 对话」来回那五段；`STEPS=row-swipe,model-key,keyboard` 换成别的手势（2026-10-13 加）：左滑一行出操作、
  点模型键（附页面是在输入后第几毫秒才去叫原生半屏的 `native calls`，以及 Android 自己的逐帧记录里半屏那个窗口的第一帧何时画出、几帧超时）、输入框得焦 / 返回（键盘升降）。
  `MODELS_N=60` 把模型目录撑到真实账号的量级。
- 找原因：`MODE=trace`（每一段长任务由什么组成，含每次样式重算涉及多少元素）、`MODE=profile`（CPU 剖析 + 单个改动的样式代价）、
  `MODE=exp EXP=<模块>`（自己写的页面内测量）、`INJECT_CSS=<文件>`（不重打包先试一段样式）。用法在脚本开头。
- 只量首次点开长对话用 `RATES=4 REPS=3 ONLY=open npm run emu:perf`。用 `MODE=trace RATE=4 STEPS=open-cold ROW=0 npm run emu:perf` 和 `MODE=profile RATE=4 ONLY=open npm run emu:perf` 分别采集到各自的 `OUT`，再用 `node scripts/perf-emu-report.cjs trace <OUT>` 或 `node scripts/perf-emu-report.cjs profile <OUT> [source-map 目录]` 汇总。
- 隔离跑分包用 `PKG=com.forsion.tangu.phonefirstopen PERF_TEST_ORIGIN=https://api.forsion.invalid`，APK 的构建网关 `VITE_API_ORIGIN` 要一致。装包、核对版本和采样放在同一次 `devlock.cjs run` 内。
- 已经量出来、定成规矩的几条：进度 / 让位这类**逐帧或每次切页都变的量不要写成会继承的自定义属性**（整棵子树重算）；
  两级导航的样式挂 `[data-list-first]` 不挂 `[data-nav]`；`:has(…)` 后面不接没有类名可认的结尾；探针元素别往 `<body>` 下插。

### 列表 ↔ 对话的整屏切换：由系统推（`emu:slide`）

安卓上这一处切换由系统推：先拍整屏盖住，网页在底下一步换好，再由原生同时推快照和真页面（`NativeSlidePlugin.kt` + `src/nativeSlide.ts` + `lcl/engine/pageSlide.ts`）。
边缘返回手势走同一条路；页面中间横滑返回仍由网页推。拍不了屏、键盘弹着、系统关了动画、开着读屏、通知横幅在屏上时，原生不接，走网页自己的过渡。

新一帧没到就先起跑，空着的一侧要有东西垫：回列表时盖板上屏 60 ms 后用离开时拍下的列表画面，进对话时等到 200 ms 才用纯色底。列表画面只给同一次进出用，Space、账号、外观、语言、尺寸变了或内存紧张就不用。

台架要并装预览包（`-PnativePreview -PnativePreviewFast`；正式包里仪器全关）。`STEP=probe,smoke npm run emu:slide` 量抓屏耗时并走一遍；`STEP=check` 逐个走进出，
`STEP=breaks` 逐个走打断和不接的情况，`STEP=edges` 反复边缘滑，`STEP=compare REPS=10` 交替跑系统推和网页推并出对照表（`OUT/compare.md`），`THROTTLE=4` 给页面降速。预览包在真机上看 `adb logcat -s ForsionSlide`，每切一次一行：
`lift` 抬手到开始动，`capture` 抓屏，`page` / `wait` 盖板上屏到页面换好 / 新一帧就绪，`board` 垫没垫（`no` / `list` / `plain`）。不碰设备的部分：`npm run test:boardedge`、lcl 的 `pageSlide.test.ts`。

### 桌面图标（应用图标的入口别名）

「设置 → 外观 → 应用图标」选内置图标时，桌面图标跟着换。桌面上的图标是清单里的一个入口（`activity-alias`），Android 只允许在安装包声明过的入口之间切换，所以上传的图片 / 插件图标只在应用内显示。真正的 Activity 是 `AppActivity`；默认入口沿用旧组件名 `.MainActivity`（用户桌面上已有的图标认这个名字）。原生半身 `LauncherIconPlugin.kt`，页面半身 `src/launcherIcon.ts`。

两条模拟器上实测出来的规矩（都写在 `LauncherIconPlugin.kt` 顶部）：在前台不切、离开应用才切（否则系统约一秒后把正在用的任务移除）；先把快捷方式搬到新入口再关旧入口（否则桌面把已固定的 Space 快捷方式摘掉）。

新增内置图标：清单加一个 `android:enabled="false"` 的别名 + 图标资源，`LauncherIconPlugin.ENTRIES` 加一行。 iOS：`Assets.xcassets` 加一套 `.appiconset`（1024 见方、不透明、不带圆角），名字写进 build setting `ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES`（Debug 和 Release 各一处），`LauncherIconPlugin.swift` 的 `icons` 加一行。

```bash
ONLY='app icon:' OUT=/absolute/out npm run emu:nativeshell
# 升级验收：先装旧包固定一个 Space 快捷方式，再覆盖装新包（旧包 = 入口还是 Activity 本身的版本，≤ 2.13.x）
OLD_APK=/absolute/old.apk NEW_APK=android/app/build/outputs/apk/debug/app-debug.apk npm run emu:launchericon
```

只在 API 35 模拟器的 Pixel 桌面上看过；各家定制桌面（MIUI / ColorOS 等）切换入口后的表现没有验证。

同一台架也跑 Android 插件的真机链路：假市场（CDP 桩）+ 宿主上的真 HTTP 下载服务（`PLUGIN_PORT`，缺省 5317），
经原生下载器（`ForsionMarketDownload`，台架核对请求 UA 不是 WebView）装进 `files/plugins/<slug>`，
「⋯」里插件分节运行命令 → 插件视图（CSP `'unsafe-eval'` + 插件自己的 `new Function`）、冷启动（force-stop + 重开）后仍启用且数据在、
设置 → 插件卸载后目录消失。模拟器在飞行模式下到不了 `10.0.2.2`（台架不改设备设置），所以缺省用 `adb reverse` 把宿主端口映射成设备 `localhost`；
网络通时可 `PLUGIN_HOST=http://10.0.2.2:5317`。结束时删掉 e2e 插件目录与私有数据、撤掉 reverse。

评审修复的真机核对也在这一台架里（2026-10-02，负对照：对修复前的包跑 `replaced menu / rewind: leaving / prompt: input past` 三条必红）：

- **系统文件选择器**：往设备 `Download/`、`Documents/` 推三个夹具文件（结束时删掉），经「＋ → 添加文件」真选：
  小文件与 1 MB 文件进输入框（名字、字节数、sha256 逐一核对；`_capacitor_content_` 响应全 200、logcat 无 `Unable to open content URL`），
  26 MB 那个被提示条点名且不进输入框，多选走 clipData，取消什么都不发生。需要系统语言为英文（按 DocumentsUI 的文案找根目录）。
- **封顶下载**：声明 30 MB 与不给长度的无尽流都以 `too large` 失败，下载期间缓存里的临时文件从不超过 25 MB，结束后 `cache/` 里没有 `forsion-market-*`。
- **覆盖安装**：已装时在市场里再装一次（1.0.1），目录切到新版，`files/plugins` 下没有 `.staging-*` / `.backup-*`。
- **输入长度封顶**：往原生输入框贴 12 万字，确定后回 10 万字的文本（修复前是静默取消）。
- **回退请求作废**：统计未回时切走会话 → 不弹；半屏开着时切会话 → 自动收起；两种都不写任何请求。
- **菜单互相顶替**：一个原生菜单开着时再开第二个，第二个留在屏上且绑定的是第二个对象。

`PKG=com.forsion.tangu.nativepreview` 可对并存预览包跑同一台架。模拟器建议 `-gpu host` 启动：软件 GL（SwiftShader）下 WebView 的
半透明描边圆角卡片会花屏（与 App 无关，系统 HTML 查看器里的静态页同样复现），宿主 GPU 下正常。

## 系统通知（2026-10-05）

都只在进程活着时有（刚退到后台的那一阵，或有 agent 在跑、灵动岛的前台服务在保活）；进程被系统收走之后的推送要服务器来发，不在这里。
实现在 `src/liveIsland.ts` / `src/liveIslandDerive.ts`（纯函数）与 `LiveIslandPlugin.java`，三个通知 id：`7201` 常驻的岛、`7202` 事件（每类一个 tag）、`7203` 完成态。

- **岛上的「拒绝 / 允许」**：岛上显示的是待批审批时带按钮，点了走审批卡同一个 `decideApproval`，不用回 App。
  - 放哪个按钮、点下去认不认，都由 `shadeAsk` / `shadeAnswer` 一处判（单测 `npm run test:liveisland`）。
  - 「允许」只给普通审批（档位本就要问 / 你自己写的规则要问）里的命令类工具（`run_bash` / `run_background`：只有它们的预览是命令原文，
    写文件 / 改文件 / 补丁的预览是一行摘要），而且命令得短到通知展开后能整段显示（≤120 字、≤3 行，进 `BigTextStyle`）；
    看不全的、越界写入、受保护路径、设备操控、只能在执行设备上批的，只给「拒绝」，要批准得进会话看完整的审批卡。远程来源的审批不放按钮。
  - 两个按钮都要求设备已解锁（`setAuthenticationRequired`，Android 12+）；更老的系统不放按钮。「允许」永远只是这一次，不是「总是允许」。
  - 按钮背后是一条只发给本应用的广播，接收器运行时注册、不导出；页面收到后照当时的 store 重判，通知是旧的就什么都不做。
- **应用内通知跟发系统通知**：`window.tangu.notify`（与桌面同一座桥，`notificationStore` 调）。只在 App 不在前台时贴，同类只留最新一条，回到前台即撤；
  「跑完了」不走这条（由岛报）。设置 → 通知里现有的开关照旧管着。通知权限只在第一次上岛时问，这里不另问。
- **完成态**：run 结束时常驻那条随服务撤掉，另贴一条「已完成 · 用时」（用时与会话里末条回复下面那行同源）。
  以前是同一个 id 原地覆盖：系统在服务松手时会把旧通知再贴一遍，落在后面就把「已完成」盖回「思考中…」且一直挂着（API 35 模拟器 6 轮里 3 轮）。

台架：`ONLY='island:,notifications:' npm run emu:nativeshell`（三条，约 4 分钟；需要模拟器的 root shell）。岛在的时候通知栏读不了无障碍树
（岛上的计时器每秒一跳，`uiautomator dump` 永远等不到空闲）：按钮背后的意图改从 `dumpsys notification` + `dumpsys activity intents` 核对，
岛在通知栏里的位置从系统界面自己的 dump 取；「拒绝」用 root shell 发同一条广播，「允许」真点。
通知权限回执的两条路（第一发 `show` 弹权限框，答之前 run 已结束 → 不把旧岛贴回来；没结束 → 岛出现）：`node scripts/live-island-emu.cjs perm`
（会撤掉本包的通知权限并冷启两次，不在上面那套里：那套要先把权限给上）。

## 语音通话（2026-10-10）

和桌面是同一套通话：输入框空着时发送键就是通话键，接通后双方的话写进这个会话，要动手的事交给 Tangu 办。手机上不一样的只有三处：

- **连的是云网关**：`wss://<云端>/api/agent/realtime`（Forsion 服务端 `microserver/agent-core/realtime.ts`，通话服务就是引擎里那一份）。
  登录令牌放在 WebSocket 子协议里（`forsion.bearer, <令牌>`），不进 URL。会话在「我的电脑」上时不能打（没有 WebSocket 转发），按了会说明。
- **没有 Mini 窗**：通话卡是页面顶上的一条（`VoiceCallBar`，`MobileRoot` 挂，开关在 `services/realtimeCall.ts` 的 `openCallLayer`）。
  聊天区照常用：看得到双方的话、批得了 Tangu 要做的操作、打的字直接进电话。条上没有设备与思考档位那几行（听筒 / 扬声器归系统管，档位跟这个会话的设置走）。
- **离开 App 就挂断**：切到别的 App 或锁屏时系统会把麦克风静音，而通话还在按时长计费。通话期间请系统别熄屏（Screen Wake Lock，API 35 模拟器的系统 WebView 支持）。
  要在后台接着打得加麦克风类型的前台服务，没做。

默认开：登录着、云端目录里有通话模型（`GET /api/agent/models` 的 `realtimeModel`）、用户从没动过那个开关（`mobileShim` 的 `realtimeModelUnset`）。
手机上还没有「语音通话」设置页（那一页按桌面主进程的能力门控），要关只能等这一页补上。

台架：

```bash
npm run build && npm run e2e:voicecall                 # 浏览器：假通话端点 + 假麦克风，29 条；SHOT_DIR 指定截图目录
ONLY='voice call:' OUT=/absolute/out npm run emu:nativeshell   # 模拟器：原生外壳下条的位置、麦克风、出声、切后台挂断、重拨
```

两条都不连真模型。引擎那一半（真百炼 × 委派 × 落库）在 `tangu-agent` 的 `npm run check:realtime` 与 live 台架 `--only realtime`，
网关那一半在 server 的 `microserver/agent-core/realtime.test.ts`。

## Android 插件(2026-10-02)

外部 Forsion 插件(`amadeus-plugin`)可从应用市场装进 App 并直接运行,与桌面同一份 `pluginStore` / `ctx`。

- **存储**:`Directory.Data/plugins/<slug>/{manifest.json, main.js, README.md, CHANGELOG.md, icon.png}`,
  私有数据 `Directory.Data/plugins-data/<id>.json(.alt)`。应用级,不在任何笔记库里(云端库 / 本地库同一份)。
- **装配**:`src/plugins/installMobilePlugins.ts`,由 `main.tsx` 在 `import('./mobileEntry')` 之前调用:
  `window.amadeus` 转发壳上叠 `listPlugins / uninstallPlugin / readPluginData / writePluginData`(`pluginHost.ts`)
  并声明 `hostCaps.pluginsFolder=false`;`window.tangu` 挂 `marketTypes` + `market*` 六个方法(`mobileMarket.ts`)。
  只有这一处引用 `@capacitor/filesystem`(`capacitorPluginFs.ts`),web 包图不经过它。
- **下载**:真机走 `Filesystem.downloadFile`(原生 HTTP,不受 CORS 限制、流式落 Cache、先看大小再读);
  浏览器 / 台架走 `fetch`(下载主机要给 CORS)。
- **校验**(全部发生在写盘之前):ZIP 魔数、下载 ≤25 MB、解压 ≤64 MB、≤2000 个文件、slug / type / 下载地址、
  穿越条目整包拒、按最浅的 manifest 重定根、`isDesktopOnly: true` 拒装、与内置插件同 id 拒装、有 `integrity` 就校验 SRI。
  解包规则与桌面共用 `desktop/shared/marketPackage.ts`。落盘时先清旧目录,`manifest.json` 最后写(半截目录没有 manifest,不会被当成插件)。
- **私有数据防写坏**:双槽(`.json` / `.json.alt`)+ 带序号的 JSON 信封,每次写较旧的那一槽;写到一半被杀只坏那一槽,
  读取取序号最大的有效槽 —— 不依赖 rename / 覆盖语义。
- **CSP**:`index.html` 的 `script-src` 带 `'unsafe-eval'`,插件代码经 `new Function` 求值(同桌面)。
- **包里带的 Space**(2026-10-09):`plugins/<slug>/spaces/<目录>/space.json` 由 `pluginHost.ts` 的 `listSpaces` 读出,经
  `window.tangu.spacesList` 交给渲染层的 `userSpaces.loadUserSpaces`(形状同桌面 `spaces:list` 里插件那一半)—— 装完 / 启停 / 卸载 / 冷启动
  之后 Space 跟着进出底部导航栏。`iconFile` 的查找次序与门禁同桌面(`desktop/shared/spaceIcon.ts`)。装不起来的插件(版本门禁 / 仅桌面)不贡献 Space。
  此前这座桥不存在:商店里的插件大多把 Space 写在包里,装上以后命令和视图都在,Space 不出现。
- **云端库下的旁挂文件**(2026-10-09):手机缺省用云端库。插件经 `ctx.app.writeFile / readFile` 读写的索引、缓存、快照
  (多为点开头的 `.json`)在云端是**二进制行** —— 服务端只把 `.md` / `.db` 当文本,桌面同步引擎也是按二进制把它们传上去的。
  云端桥(`web/src/amadeus/cloudBridge.ts` 的 `writeBinaryText` / `fetchAssetExact`)因此把非 `.md` / `.db` 的文本读写落到
  `POST /binary` 与 `GET /asset?ref=`:手机写的和桌面传的是同一行。插件直接写是原地覆盖、后写胜(与桌面写本地盘同语义);
  桌面同步引擎推送时发现云端已被改过,云端那版留在原路径、桌面那版另存为冲突副本(引擎既有行为)。
  读取一律按精确路径(`ref` 末尾带 `/`)—— 服务端的资源端点对不带目录的名字会按文件名全库兜底;
  文件不存在给 null,行在而字节一时取不到(别的设备正在覆盖)重取一次、仍取不到就抛,不当成「不存在」。
  此前文本端点对这类路径一律答 400:记忆闪卡的索引、青鸟收藏夹的旁挂 json、园丁的快照等全写不下,`readBytes` 也恒读不到。
- **手机暂不支持**:插件状态栏项(没有状态栏)、捆绑包里的引擎插件 / Agent / 技能(没有本机引擎)、主题 / Space / 技能 / Agent 类市场条目、
  用户自建 Space(没有 `spacesSave` / `spacesDelete`)、npm 来源的条目(桌面同样不支持)。
- **安全**:插件代码与 App 渲染层同一个 JS 作用域 —— 能调 `window.tangu` / `window.amadeus` 的一切,包括已登录账号的云端接口
  (与桌面一样:安装 = 信任)。手机上额外的约束只有市场这一个来源和上面的包体校验;没有可见的插件目录,侧载不了。

```bash
npm run test:plugins                 # 宿主 / 市场纯逻辑单测(内存文件系统,不用 build)
rm -rf dist && npm run build && npm run e2e:plugins   # 真浏览器:市场 → 安装 → 运行 → 包里带的 Space → 云端库下的旁挂文件 → 刷新 → 停用 → 卸载
npm run e2e:plugins -- --negative    # 负对照:去掉 'unsafe-eval' 后必须红
(cd ../desktop && npx vitest run frontend/src/services/cloudBridgeSidecar.test.ts)   # 云端桥:旁挂文件的仅新建 / 比对写两条分支
```

`e2e:plugins` 里的云端库由脚本自带的假云端库扮演(`startFakeCloud`,判据镜像 server 的 amadeus 模块:只有 `.md` / `.db` 走文本端点)。
要对着真服务端的路由跑:在 server 仓用 `microserver/amadeus/services/shareLifecycle.test.ts` 的 `mountRouter` 那套(真路由 + PGlite + 内存对象存储)
起一个本机服务,再 `E2E_AMADEUS_API=http://127.0.0.1:<端口> npm run e2e:plugins`。

## 深链登录(需服务端确认一处)

native 无 nginx 的同源 `/auth` 代理 → 系统浏览器打开 `${VITE_AUTH_ORIGIN}/auth?redirect=tangu://auth-callback&app=tangu-mobile`,
登录成功后 Forsion 须 302 回 `tangu://auth-callback?token=…`(Manifest intent-filter 已接收 → 存 Preferences → reload)。

⚠️ 若 Forsion `/auth` 只放行 http(s) 作 redirect 目标,需其一:
1. 服务端把 `tangu://` 加入 redirect 白名单;或
2. 用一个 https bounce 中转页 302 到 `tangu://auth-callback?token=…`;或
3. 改用 Android App Links(https + `assetlinks.json` 域名校验)。

## 里程碑

- **M0**(本 app):Tangu Space 会话控制 + APK。骨架 + 承重 spike 已验证(见 `docs/Log`)。
- **M1**:Inbox Space —— 需服务端把 inbox 从 hostExec 解耦成云端 user-scoped。
- **M2**:Amadeus Space —— 触屏笔记 UI + 数据后端(Capacitor FS 本地 → 云笔记 API 同步)。

### Bundled Forsion Extend

Mobile uses the signed renderer in `vendor/extend-mobile.tgz`, pinned by SHA-512 and version in `extend-bundle.json`. The build verifies the official Ed25519 public key from Desktop's `builtinBundles.json`, all signed file hashes, package identity and `mobileHostApi: 1`. It never downloads plugin code at runtime. A local signed archive may be selected with `FORSION_EXTEND_PACKAGE`; `FORSION_EXTEND_INTEGRITY` can additionally pin its SHA-512.

For source compatibility tests only, use `FORSION_EXTEND_TEST_ROOT=<Extend checkout> npm run build -- --mode extend-test`. Other build modes reject that override. These builds contain `forsion-extend-test-only.json`; Android release builds refuse to package them. `npm run test:account`, `npm run test:extendbundle` and `npm run e2e:extend` cover account boundaries, bundle verification and the real bundled account/store/drive UI. The browser test uses isolated API fixtures and verifies uploaded and downloaded bytes; it does not use a real account.

原生验收可使用只读 AVD 与并装预览 APK；`FORSION_ANDROID_PACKAGE=com.forsion.tangu.nativepreview ANDROID_SERIAL=<serial> npm run emu:savedl` 验证原生系统下载。正式签名包构建与 `extend-test` 源码台架必须分别报告；源码台架不代表正式 APK 已验证。
