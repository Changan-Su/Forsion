---
title: 依赖、发行与性能验证
description: 说明哪些依赖、发行与性能检查已自动执行，哪些仍需用实际发行包或设备验证。
---

# 依赖、发行与性能验证契约

关联 #271–#279。以下区分已接入的自动门禁与仍须真实发行/设备验收的部分；源码测试通过不等于历史安装包已更新。

## 依赖输入

| 依赖 | 固定版本/来源 | 范围 |
| --- | --- | --- |
| SheetJS CE | `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`，0.20.3 | desktop/web/mobile |
| ProseMirror View | override 1.42.3 | 三端全部传递实例 |
| Capacitor android/core/cli | 7.6.9 | mobile 原生工程 |
| MCP SDK | 1.32.0 | desktop/tangu-agent |

SheetJS 来源遵循[厂商安装文档](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/)，npm 旧发布流不含补丁。lockfile 保存官方 tarball URL 与 SHA512 SRI；审核字节 SHA256 为 `8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8`。这是审核字节的固定值，不是独立签名认证。保留包内 Apache-2.0 LICENSE/NOTICE。

ProseMirror override 是为消除 Milkdown 传递树中的受影响版本；退出条件是三端新锁树自然满足 >=1.42.3，并通过相同剪贴板回归。不要在尚未核对全部实例时删除 override。

`desktop/scripts/dependency-security.test.cjs` 从三个实际依赖根加载 EditorView，通过真实 `pasteHTML` 路径覆盖恶意 slice context、handlePaste true/false 和合法富文本/表格/链接/任务框/图片。测试使用受控 schema 与 happy-dom，**不是三端完整 UI 或 Android WebView 验收**。

工作簿解析在独立 worker 内执行，输入上限 20 MiB、时间 5 秒、32 个 sheet、每 sheet 500 行/100 列、总 HTML 2 MiB；超预算拒绝预览，关闭预览终止 worker，不分离调用方原始 bytes。输出自行转义单元格，只允许 http/https/mailto 链接。合法中文表名、多 sheet、日期、公式缓存值、超链接和畸形输入有回归；厂商公告没有提供可直接下载的攻击回归样本，本仓合成样本不冒称厂商 PoC。

## 原生 Android 验收

使用 `cd mobile && npm ci && npm run build && npm run sync:android`。同步前验证安装树/lock 中三个 Capacitor 包均为 7.6.9，将来源、integrity、WebViewLocalServer 源码摘要写入 `dist/forsion-native-materials.json`；cap sync 后进入 APK 的 `assets/public/`。

完整原生验收需要 JDK 21、Android SDK 35、模拟器或真机：

1. `cd mobile/android && ./gradlew assembleDebug -PnativePreview --no-daemon`（Windows 用 `gradlew.bat`）生成包名 `com.forsion.tangu.nativepreview` 的并装 debug 包；记录 APK SHA256，解包检查 `assets/public/forsion-native-materials.json`。完整 JVM 单测另运行 `./gradlew testDebugUnitTest --no-daemon`。材料清单只能证明构建输入，不能替代下一步行为验证。
2. 安装到隔离测试设备，以自有测试服务器提供只写测试标志的页面。测试顶层与 iframe 导航到 `https://localhost/_capacitor_http_interceptor_?u=<encoded-test-url>`，以及关闭/启用 CapacitorHttp 的情况。远程脚本不得在 app origin 执行或获得 native bridge。修复版 `WebViewLocalServer` 会排除 document 请求。
3. 再验外部浏览器打开、`tangu://auth-callback` 登录回跳、已注册深链接、本地文件预览。不要为测试改变正式 appId 或签名身份。

本次已在用户授权的独立 `work/android-toolchain` 安装并校验 Microsoft JDK 21.0.13.0.2、Android SDK 35/Build Tools 34.0.0、Gradle 8.11.1，接受 SDK 许可；环境变量、Gradle 缓存和 debug 密钥均限于本次工作区。整合主分支后的干净源码 `8dc00f5a9f665aee42e9e0a64f1f543b4e0fd25e` 重新完成 mobile build/sync，再运行 `gradlew.bat assembleDebug -PnativePreview --no-daemon --max-workers=2 --console=plain`，234 个任务执行成功（3 分 34 秒）。构建起止源码摘要一致：`d5c768aebc9425f0d87f9b23657ce74011b77ed4f833069499aa8d31f0e8f8ec`。

已交付 `forsion-nativepreview-debug-8dc00f5a.apk`（54,536,275 字节），SHA256 `7b42edfe991cbf628d5abd97f83b246acd74860491d895855ed957af0e6e096b`；`apksigner` 验证本地 Android Debug 证书/v2 签名通过，minSdk 26、target/compileSdk 35。内嵌 native 材料与同步资产逐字一致，三个 Capacitor 包为 7.6.9。`apkanalyzer dex code` 检查最终 APK：`Bridge.launchIntent` 在插件覆盖前拒绝代理前缀；`WebViewLocalServer.shouldInterceptRequest` 在 HTTP 代理前检查启用标志并排除文档；文档判定包含顶层请求和大小写无关的 `Upgrade-Insecure-Requests` 分支。另直接调用本次编译后的原生文档判定方法，5 个确定性输入均通过；该探针绕过 Android 服务构造，**不等于设备 WebView 行为测试**。APK 旁 `forsion-android-debug-validation.json` 保存工具链摘要、签名、DEX 反汇编、源码身份和边界。

尚无模拟器/真机验收，未运行完整 `testDebugUnitTest` 集合；顶层/iframe 实际导航、远程脚本/native bridge、登录回跳、深链接和本地文件预览仍需按上述步骤验证。产物仅为 debug 并装预览，未签生产包或发布；旧 APK 必须重新构建分发后才得到原生修复。

## 完整发行包与固定运行时

`desktop/build/runtime-manifest.json` 是受版本控制的 Node/Python/Git 平台输入清单，含固定 URL、版本、SHA256、来源证明与许可。Node 的摘要来自官方 SHASUMS256，Python/Git 来自官方 GitHub release asset digest；本次未验 Node checksum 的 detached signature。镜像只能返回同一固定字节。

三份下载器在写盘/解压前验证摘要。默认完整打包：网络失败、显式 skip、包内 `.skipped` 都拒绝；仅 `FORSION_ALLOW_INCOMPLETE_DEV_BUILD=1` 可允许本地开发降级，`FORSION_RELEASE_BUILD=1` 或 `TANGU_REQUIRE_*=1` 总是优先拒绝降级。摘要错误即使开发模式也拒绝。Linux Git 是明确的系统依赖；没有 agentBackend 的产品不会下载这些运行时。

afterPack 检查 Node 可执行文件及 npx 本体，运行 Python 原有库导入/渲染 probe 与 Git init/commit/HTTPS helper probe。已有 Python constraints、插件签名、引擎签名和 OIDC 发布链保留。

正式 workflow 使用 npm ci、固定 Node 24.22.1、锁文件内构建器版本；安装输入变更拒绝。高权限 action 钉 commit SHA；desktop workflow 仅 release job 有 contents:write/attestations/id-token。每个平台/发行版 build job 在本机生成唯一命名的材料清单（`materials-*` artifact，不直接挂 Release），`release-metadata` job 把它们原样并进一份 `build-materials.json`（`platforms[<平台>]`，构建机环境、输入与产物哈希都在）；各平台源锁 SBOM 字节相同时只记哈希、由 `release-sbom.json` 承载，release job 核对两者哈希一致，不同才逐平台保留。汇总 collector 另列自身环境，避免将汇总机器误写成构建机器。发布材料包括四份 lock、runtime manifest、Python requirements/constraints、源码 commit、构建器与产物摘要；`release-sbom.json` 明确是含开发依赖的 CycloneDX **源锁清单**，不是从安装包扫描的完整二进制 SBOM。GitHub release 额外用 OIDC 生成 artifact provenance。

不宣称 bit-for-bit reproducible：操作系统工具、pip 平台 wheel、签名/压缩时间戳及 runner 镜像仍可能变化。构建材料与实际安装包 probe 共同审查。

## PR 必需检查与独立引擎发布

新工作流 `.github/workflows/critical-contracts.yml` 的稳定 job 名是 **`critical-contracts`**。PR 无 paths 过滤，文档 PR 也会产生结论。`desktop/scripts/critical-contracts.cjs` 显式列举数据身份、CAS、watcher、切库 flush、HTTP、MCP、诊断、取消及依赖/发行回归；缺少任何文件即失败，避免拼错路径被 vitest 忽略。

管理员须在 main 分支的 ruleset 或 branch protection 中要求通过 PR 合并，并将 `critical-contracts` 和 `unit-tests` 的 `engine`、`desktop` 作业都设为必需检查（按实际运行的 app/context 选择）。合并前核对同一提交的三项结果，检查须基于最新 main。按团队政策配置所需批准数和管理员绕过权限，紧急绕过时记录原因。

在候选 PR 中分别让桌面缓存身份断言和引擎 HTTP 重定向断言失败，确认前者使 `desktop` 失败，后者使 `engine` 失败。保留清单条目并移走对应文件，确认 `critical-contracts` 报出缺失路径。每次都要确认 GitHub 阻止合并，再恢复改动。

2026-10-28 connector 读到 rulesets `[]`，经典 protection 查询 403。当前连接不能验证/修改该后台设置，未通过其他路径绕过权限；YAML 本身不会启用分支保护。上述后台步骤与真实 PR 负对照仍需管理员权限，不能标成已完成。

publish-engine 在准确 `$GITHUB_SHA` checkout 上执行 npm ci、完整 `npm run typecheck`（含同步契约）、完整 `npm test`、锁文件不变检查，再 build、sign、overlay E2E 和 publish。回归静态检查会捕获门禁被挪到签名之后；实际失败候选 tag 的 GitHub run 尚未触发（本轮未发布）。

## 性能基线

`CHROMIUM_EXE=<固定浏览器路径> HARNESS_URL=http://localhost:5297/harness.html npm run bench:baseline -- --out=<绝对路径>`，Windows 使用 PowerShell `$env:` 设置。通过现有 harness 启动器运行；测试时冻结 frontend 改动，避免 HMR 假结果。

报告记录 HEAD、dirty 状态、包含未跟踪代码的源码摘要、仪器摘要、CPU/系统/Node/浏览器、固定数据集 hash、热身和原始分布。场景是 1k/10k 内存笔记 corpus、两个浏览器 page、30 个输入样本、100 次切页、每 10 次强制 GC 的 renderer heap、long tasks 与后 50 次 heap 斜率。它不是 Electron 完整冷启动、真实磁盘大库、两个 OS 窗口或整机 RSS；模型/网络时间完全排除。

默认报告写入已忽略的 `desktop/outputs/performance/`；自定义报告必须位于仓库外或 Git 忽略目录，避免报告自身污染下一轮源码摘要。运行结束再次校验源码摘要，中途改码则报告无效。同源码同环境再跑，传 `--baseline=<第一份报告>`。比较拒绝源码/环境/数据集不一致；15% 是待校准的初始相对阈值，报告保留重复测量变化及样本方差，不把它当外部标准。负对照 `--inject-block-ms=80` 应返回失败并保留报告。异常内存增长会保存 `.heapsnapshot`；初始启发式阈值不代表泄漏已被排除。

搜索单独运行 `node tangu-agent/scripts/session-search-bench.mjs --synthetic 10000 10 --json <报告路径>`（cwd 为 tangu-agent 时省掉目录前缀），记录 3 次热身、15 次样本、LIKE/FTS 分开分布、固定 seed/hash 和源码身份；不用真实用户库。真实模型延迟与完整 Electron 启动/RSS 另建基线，不能混入以上局部结果。

从仓根分别运行以下命令。

- `cd desktop && npm run test:security-deps` 验证依赖和发布规则。
- `cd desktop && npm run check:critical` 只检查登记文件是否存在并运行两批 Node 测试。Vitest 用例须另行运行。
- `cd tangu-agent && npm run build && npm test` 运行引擎全量单测。先构建才能执行 dist 测试。
- `cd desktop && npm test` 运行桌面全量单测，包含工作簿测试 `frontend/src/services/workbookParser.test.ts` 和 `workbookPreview.test.ts`。

`.github/workflows/unit-tests.yml` 在每个 PR（含文档 PR）、相关改动合入 main 时及发布门禁中运行全量单测，逐项核对引擎和桌面报告中的登记路径。引擎作业另核对 dist 测试和 Linux 沙箱中的 `gitCopy` 测试确实执行。`macos` 作业补跑只在 macOS 上执行的用例。

## 本轮验收状态（2026-10-28）

| Issue | 已实现/自动验证 | 尚不在本轮证据内 |
| --- | --- | --- |
| #271 | 三端固定 SheetJS；worker 大小/时间/输出预算；7 个解析/生命周期/预算回归 | 厂商攻击样本、三端完整 GUI |
| #272 | 三根安装树与真实 EditorView pasteHTML 默认/自定义路径；合法富文本样本 | 三端真实用户 UI 粘贴 |
| #273 | 7.6.9 三包同步；mobile build/sync；隔离 debug APK 构建及签名/内嵌材料/真实 DEX 检查；5 个编译后文档判定输入通过 | 真机/模拟器导航、原生桥攻击和完整 JVM 单测集合 |
| #274 | 两份 SDK 锁与安装树 1.32.0；HTTP/MCP 契约由对应实现包提供 | 没有将 stdio 写为受公告影响 |
| #275 | 默认完整、显式dev降级、发行拒skip；三下载器故障/skip/篡改注入 | 三平台完整新安装包在干净设备的能力探针 |
| #276 | 固定16资产/来源/摘要；npm ci；最小权限；每构建机材料、源锁SBOM与provenance配置 | 真正发布执行及完整二进制SBOM；不声称逐字节可重现 |
| #277 | `critical-contracts` 稳定无路径过滤；最终131 runtime +78 desktop +17 Node，共226测试绿 | 管理员必需检查/审查规则启用与真实PR阻止合并 |
| #278 | 准确候选 SHA 的完整typecheck/test在签名前；保留签名与overlay门禁 | 未推失败候选tag或触发真实发布 |
| #279 | 同源码重复实测、分布与100切页heap斜率；80ms负对照正确失败；SQLite两规模JSON | 完整Electron启动/RSS、磁盘库、流式模型、多OS窗口长期基线 |

最终类型/构建：desktop typecheck（含契约同步）、desktop build、mobile build、native-materials 和 cap sync 全部通过。四根独立锁副本通过 `npm ci --dry-run --ignore-scripts`；故意让 manifest 要求 SDK1.29、lock 为1.32 时准确以 EUSAGE 拒绝。i18n 新键的键集/英文/使用检查通过，额外全扫描有4项疑似既有 Windows 路径归一化差异，未扩大本任务修改。

性能采样绑定候选工作树：base `5631b9a3569f6afee7e41f3657791a7129d46d17`，dirty=true，source SHA256 `83f3c07545695854eedb9ae991b204de17e2cf003ac5acd17126e924fba46fbb`；两份正常报告和负对照均通过结束源码复验。原始报告保存在本次工作目录（`performance-accepted1.json`、`performance-accepted2.json`、`performance-blocked80.json`、`search-accepted1000.json`、`search-accepted10000.json`），发布时须与此源码身份一并归档。

- 第一轮输入到两次rAF的 p95：1k场景11.4ms、10k场景11.6ms；样本变异系数约6.18%/4.85%。第二轮 p95 为11.5ms/11.4ms，变化+0.88%/-1.72%，没有超过暂定15%阈值。
- 注入80ms阻塞后两场景 p95 均81.6ms，比较器以exit1拒绝，报告保留失败原因。
- 100次切页后 renderer V8 heap净增加约1.63/1.64MB，后50次斜率约8.9/9.2KB每次。保留原始样本用于后续长期比较，不能据此宣布无泄漏或整个Electron内存已收敛。
- 搜索为1k/10k会话、每会话10消息；每条LIKE/FTS各15样本，模型网络完全排除。不要拿局部SQL或浏览器数据推断全应用速度。

单轮评审发现两项并已修复：输出HTML预算漏算标签/UTF-8字节；默认性能报告污染下一轮源码摘要。对应负对照/回归均保留。无本轮提交、推tag或发布行为。

## 2026-10-28 合并后验收补充

以下是后续验收，前文的第一轮证据及当时未覆盖范围保留其时间与源码边界。

- PR #286 已合并为 `c10d469a`，最后候选 `774a3fd6` 的六项 PR 检查全部通过。合并前 Windows 全量 runtime 为 4693 通过、88 失败、125 跳过；desktop 为 7957 通过、71 失败、33 跳过及两个未捕获错误，**不声称全量全绿**。同环境旧 main 对照复现所有 88 个 runtime 失败；desktop 的差异经定向复跑及 Windows rename/socket 负对照分类。人员字段旧测试误数引用/identity 别名；新增重叠消费者测试还发现并修复了真实的重复在途读取，23 项相关测试及 Astra 复核通过。
- #267/#268：真实 standalone、生产 loop/registry、SQLite/SSE 与完整 Electron 界面串联验证。401/403/404/429/503 的三次失败触发恢复保护，204 空响应成功；服务端已收到 POST 后点击实际 Stop，仅一次请求且不自动重试，当前及刷新后的工具卡保留可能已完成/结果未知提示。模型端点为确定性夹具，未冒称真实模型测试。
- #272：Windows Electron、生产 Unit Web/Chromium、Android 原 APK 均完成真实系统剪贴板与 trusted paste 事件验证，富文本、表格、链接、任务框、图片落盘；恶意上下文属性输入不执行。
- #273：隔离 AOSP API35 / WebView124 的原 APK 与 HTTP-enabled 测试配置合计 26 项检查通过；顶层/iframe 代理文档无法取得应用 origin 或原生桥。实际产品 AppUrlOpen 登录回跳处理、Space 深链、外部浏览器及原生本地文件图片预览通过。登录是合成 OS Intent，不代表真实账号/浏览器 OAuth 全链路。变体仅改配置/测试签名，DEX 与第一轮原 APK 相同；没有发布 APK。
- #271：官方测试 corpus 的 comments stress、XML bomb、quadratic blowup 样本在隔离生产 worker/GUI 中通过；这些是官方通用回归样本，未确证为两项 CVE 的专属 PoC。合法中文多 sheet、日期、公式缓存值与链接显示正常。真实 GUI 发现 WsFileView 漏接工作簿专属错误及取消信号，本次补上 AbortController 和文案分流；两项入口回归先红后绿，相关 14 项、desktop build/typecheck/生成契约通过。实际关闭预览后 532 ms 终止原生 Worker，尚未发送延迟的解析数据；格式/大小/复杂度失败展示可理解提示并保留下载。
- #279：在干净 `774a3fd6` 及相同 bundle/固定 1k、10k 磁盘语料上，完整 Electron 两轮各 100 次页面生命周期、两次切库，200 次编辑全部落盘、零页面错误。剔除 trace 区间后，第二轮页面周期 p95 相对第一轮为 -3.07%（1k）/-3.34%（10k）。回到 1k 后两轮堆约 49.8 MiB，DOM 19799、主进程句柄 1007；末期堆变化约 2.3%，仍记录 +22–31 KB/轮斜率，不宣称零泄漏。10k 页面周期约 8–9 秒的异常保留 timeline 与 renderer/main heap。此前 80 ms 阻塞负对照属于未改 benchmark 工具的第一轮源码，未冒充新完整 Electron 注入；模型/网络等待与本地 UI 成本分开。
- #275/#276 非发布候选：[build run 40623862298](https://github.com/Changan-Su/Forsion/actions/runs/40623862298) 精确绑定 `63940707`；三平台 no-extend 包通过内置运行时及真实能力检查，材料记录源码、构建器、源锁清单、输入和产物摘要。默认发行版的云扩展升级验收出现随包 0.9.4 被运行中 0.9.5 替换的状态差异，不能把 no-extend 成功写成六个发行组合全部成功。Windows [clean probe 40625405464](https://github.com/Changan-Su/Forsion/actions/runs/40625405464) 绑定确切 run/job/artifact；一次性 runner 隐藏系统 VC++ DLL 后，包内 Python、Office、Git 探针通过，移除包内 VC++ 的负对照失败。本机系统 DLL 从未修改。
- 新的 `desktop` 手动构建选项跳过 Android 签名；现有清洁探针改为准确 run/commit/distribution 绑定。默认要求成功构建；只有显式 `candidate_only` 且非发布 workflow_dispatch 才允许整体验收失败但目标打包 job 成功的产物，仍严格核对 SHA、job、唯一未过期 artifact，结果明确 `releaseEligible=false`。
- #277 仍需管理员设置后台必需检查：准确 context 为 `critical-contracts`、GitHub Actions app 15368；目前 main 未保护、rulesets 空、连接器保护 API 为 403。没有绕过权限。
- #278 仍保留真实候选 tag 的签名前失败注入验收：本地同步契约正负对照及三平台 packaged overlay E2E 只是部分证据。当前源码的依赖/桌面发行线不构成合法热更新候选；manual workflow 仍会读取生产签名 secret，不能为补验收而随意触发。桌面候选还被 2.13.11 低于已发布 2.13.13 的发行身份门禁拒绝；门禁保留。

## 随包插件签名（2026-12-19）

随包插件（`desktop/electron/builtinBundles.json`）在首启播种和 npm 更新时换上新字节。registry 的 sha512 只能证明「下的就是 registry 上那份」，证不了是官方发的，所以入口会被执行的包要在清单里钉一把 ed25519 公钥，进场前用包根 `SIGNATURE` 验过（格式见 `desktop/electron/bundleSignature.ts`）。

| 声明 | 用于 | 验什么 | 验不过 |
| --- | --- | --- | --- |
| `desktop: { entry, signingKey }` | 有主进程半身的包（cloudHost 会 import 入口） | 主进程入口 + `manifest.json` 必须签到，签过的文件哈希一致 | 不装、不换；已装副本验不过也换成可信那份 |
| `signingKey` | 只验签、不载主进程：没有主进程半身，`main.js` 交给渲染层执行 | `manifest.json` + 它点名的渲染入口必须签到，入口和 id 取自摘要对得上的那份 manifest，id 必须等于清单项；随包来源、暂存区和换位前的拷贝都要整包验，多一个未签的文件也不行 | 不装、不换，保留已装旧版，日志写明哪份、为什么；已装的同 id 副本（商店 / 开发者装的）不因验签被驱逐 |
| 都不写 | 还没签名的包 | 不验（只靠 registry sha512） | — |

**入口加载时验签**（2026-12-19）：播种和更新只管进场字节，已装副本在运行期被改由列插件那一轮拦（`desktop/electron/amadeus/ipc.ts` 的 `readExternalPlugins` → `pluginAssetProtocol.ts` 的 `verifyDeclaredEntry`）。运行 id、manifest 自称的包 id、物理目录名（及它们的小写形式）任一是上表两种声明之一的包，用这一轮实际读到、要交给渲染层的 `manifest.json` 与入口字节对 `SIGNATURE` 摘要（验签结果按 SIGNATURE 字节缓存）；对不上就不交代码，列成 `blocked: 'signature'`（「加载失败：官方签名核对不过」），资产根、小组件、`ctx.net` 白名单随之不给，日志一行写明哪个目录、为什么。商店 `market-<UUID>` 那份按 manifest 里的包 id 绑钥匙；它的 manifest id 被整个改成别的包时由下面的安装记录拦。**没签名的同 id 副本（开发者 install.sh、商店未签包）也拒载**：能改 `main.js` 的人也能删 `SIGNATURE`，放行未签副本这道闸就没用；开发者改这几个包走开发态来源（先扫、遮蔽安装版，不经这道闸）。恢复：普通目录删掉后重启，随包那份会种回来；商店那份卸载即可。只核 manifest 与入口，`assets/` 下的分块仍由资产协议送出时核。钉公钥表不参与（它只管资产协议）。不带 assets 的调用方（inspect、Unit 自服面）同一条路径，也不交出代码。

**安装记录**（2026-12-19，`desktop/electron/pluginInstallRecord.ts`）：宿主按安装目录在 `<forsionHome>/.plugin-installs/<目录名>.json` 记下「装的是哪个包 id、来源（随包 / 商店 / 手动）」——不放插件目录里，一个目录一个小文件。商店首装 / 重装（`market:install`，id 取**下载包**里的 manifest）、随包播种与 npm 更新、本地 zip 手动安装写记录；商店卸载（`market:uninstall`）清掉；设置页卸载进回收站、可还原，不清。列插件时（入口验签之后）核：**商店目录**的 manifest id 必须等于记录（包里没写 id 记成 null，照样要一致），没有记录 / 记录读不出 / 对不上 = 不知道，列成 `blocked: 'identity'`、不交代码不给资产根，设置页提示「卸载后从商店重新安装」；**随包目录**有记录就核，没记录照旧（已按物理目录名绑签名）；**手动目录**不核（改它的 id 等同放一个新插件，运行 id 跟着换）。旧安装第一次列插件时补记一次：按目录里的 manifest 推断，`.plugin-versions` 留底的旧版写着别的 id 就不补（之后拒载，重装恢复），补完写 `.backfill-done` 标记，之后再冒出来的没记录商店目录一律不补。商店重装时目录还在、记录是别的包 → `install: plugin identity changed`（先卸再装）；更新器换版 / 回退比的是记录里的 id（被改过 id 的副本能被正常更新换回）。不防：能改整个 `<forsionHome>` 的本机写入者（记录同在一个 home）；安卓宿主没有这份记录；被拒的商店副本仍按 supersede 规则遮住同包的普通目录（同 #1508）。

两种声明不并存。两种声明的包换位前都会对 staging 拷贝再验一次。npm 更新器对全部随包包（声明与否）在写盘前拒绝重复落点（含只差大小写）和带 `:` 的路径段。钉公钥表 `pinnedPluginKeys.json` 里的 id 一旦进了随包清单，必须声明同一把公钥（`builtinBundles.test.ts` 核）；打包产物由 `release-content.check.cjs` 用同一口径验。

### 现状盘点

| 包 | 主进程半身 | 发布包带 SIGNATURE | 声明 |
| --- | --- | --- | --- |
| `@forsion/extend` | 有 | 有（官方钥匙） | `desktop` |
| `@forsion/docx-reader` / `xlsx-reader` / `pptx-reader` | 无 | 有（同一把官方钥匙） | `signingKey` |
| `@forsion/calendar` / `translation` / `xuan` | 无 | 无 | 暂不声明，行为不变 |
| `@forsion/tangu-computer-use` | 无（引擎插件 + 原生 helper） | 无 | 暂不声明；它的风险在引擎半身和 helper，另议 |
| `@forsion/luoshu`（从本仓 `extensions/` 构建、npm 热更新） | 无（界面 + 引擎两半） | 无 | 不在清单 JSON 里（`sourceBundles()`），签名要在 `publish-luoshu.yml` 里做，单独迁移 |

### 迁移一个未签名的包

顺序不能反，否则播种会拒掉随包那份、插件在新安装里静默缺失：

1. 插件仓的发布流程加签名步骤，口径与 Forsion-Extend 仓 `scripts/sign.mjs` 相同（对包内除 `SIGNATURE` 外的每个文件签名，含 `package.json`；npm 包里不要带签名清单之外的文件）。私钥只放在发布 CI 的密钥里。
2. 发一个签好的版本。用 `verifyBundleSignature(<解包目录>, <公钥>, ['manifest.json', 'main.js'], undefined, { exact: true })` 核一次。
3. Genesis 里把 `desktop/package.json` 钉到这个版本（不低于 npm 上当时的 latest），并在同一个 PR 给清单项加 `signingKey`。`builtinBundles.test.ts` 会验 `node_modules` 里那份。
4. 之后每次发版都要签：没签的新版会被更新器拒在暂存区之外（日志 `signature: …`），用户停在上一版。

已经装在用户机器上的旧版（未签）不受影响：随包新版或签好的 npm 新版版本更高，照常换上。
