# A1 · B 小样 ｜ 随包日历的隔离世界

仅在这个 worktree 评估，基线 `84323b8b1`。不合并，不进发版。**尚未跑 Electron，以下没有实测的跨世界结论。**

## 掌舵复跑

从本 worktree 根执行。依赖已就位，保留原软链。构建不需要设置开关，探针为两个子进程分别设置。

```sh
cd desktop
npm run build
node ../../../.claude/hooks/devlock.cjs run --vehicle=e2e --what="Calendar isolated world" --eta=3 -- node scripts/spike-isolated-world.electron.cjs
```

在 `desktop/outputs/spike-isolated-world/` 查看 `result.json`、`main.png`、`isolated.png`。先核对两次 `sameBundle`、实际 Electron 版本、`setup.phase` 和 `ui`。截图可能是失败现场，以这次 JSON 的 `screenshot` 为准。每个进程各用临时 HOME、TANGU_HOME、工作区、空库、userData、本机桩后端、模拟钥匙串和静默窗口。只操作翻页，退出清理本次夹具。不要把开关加到日常实例。

`completed` 表示这一轮采集和操作走完，成员变形、某个样本被拒、断点未命中仍可有完整的观测。检查 `errors`、`pageErrors`、`probe.incomplete`、`debug` 和每项结果。两轮独立，失败仍尽量留 JSON 和窗口截图。本文表中「待填」由掌舵据实填写。

## 1. setup 和中转

选 `@forsion/calendar@0.1.15`（ID `forsion-calendar`）。本地包有五个视图、语言订阅、日历事件、数据库、笔记任务、列表源和小组件，自己带 React。插件只用 `window.tangu?.mobile` 判断平台，不调用 `ctx.tangu`。日历订阅的宿主实现可能轮询日程，因此台架仍用桩后端。测试依据为已安装包的 `main.js`。

- 未设置开关、其他 ID、开发副本、Agent 来源及非随包来源沿用原装载逻辑。主窗从构建产物的 file 页面启动。开关 `main:forsion-calendar` 计时原同步 `new Function('ctx', code)`，`forsion-calendar` 在 preload 里从 1001 起为每次激活创建新世界。
- `pluginStore.makeContext` 仍在主世界。preload 通过回调取整个 ctx，再用 `contextBridge.exposeInIsolatedWorld` 交给插件世界。只有整包传输抛错才再试日历使用的 13 个顶层成员（保留整个命名空间）。不重跑插件、不回退到主世界求值。JSON 中 `runs.isolated.probe.setup.full` 和 `projection` 分开标记。若两次都失败，仍按顶层组单独抽查，见 `retryByRoot`。
- `webFrame.executeJavaScriptInIsolatedWorld` 执行保留原始函数体的包装脚本。回传明确成功标记和日历同步返回的清理函数，交给原有异步生命周期。只验证这一种同步插件，不涵盖任意异步 setup。宿主 `CoreViewSlot` 能回退原生日历，故验证必须看到 `.forsion-calendar.fc-view-calendar .amx-cal`、插件样式、下一页标题变化、上一页复原和插件仍挂载。
- 本地 `desktop/node_modules/electron/electron.d.ts` 对应 **40.10.2**（依赖范围 ^40.8.0）。7055 行 API 入参为 `any`，18226 行附近明确脚本错误可能只返回 `undefined`，18305、18985、21157 行附近给出世界信息、脚本 URL 和名称类型。类型声明不能证明复制语义。Node VM 只验证生成代码、登记、清理及错误路径。

| 观察项 | 掌舵实测 |
|---|---|
| Electron / 同一包 / 整包或投影 / disposer | 待填 |
| 日历主区、两次翻页、侧栏与截图观感 | 待填 |

## 2. 逐成员表

完整逐行结果在 `runs.isolated.probe.members[]`。逐个取当前 ctx 的自有字符串顶层成员，补日历用到的 61 个显式路径和 `app.vaultKind`，去重。每行含路径、是否属于日历、主世界 `source`、中转 `via`、隔离世界 `target` 和原因。只记类型、访问器、冻结状态和下一级键名。未授权或缺席的成员为 `unknown`，不能算作桥丢失。整包被拒时逐组结果只说明该组单独经过桥的表现。

| 日历涉及的 ctx 成员（按前缀展开） | 观察重点 | 掌舵实测 |
|---|---|---|
| getLocale、subscribeLocale、registerView、registerListSource、openView、notify | 同步值、注册的回调、卸载函数 | 待填 |
| app 下的 vaultRoot、listPages、listTags、openNote、openFile、workFolder、writeFile、mutateDb | 函数形状，另看 vaultKind 访问器 | 待填 |
| achievements.track、widgets.provide、widgets.invalidate | 句柄、提供器、取消信号 | 待填 |
| databases 下的 subscribe、setCell、readBody、setBody、addColumn、addRow、deleteRow | 订阅、快照、函数形状 | 待填 |
| noteTasks.subscribe、noteTasks.update | 订阅、更新入口 | 待填 |
| calendar 下的 subscribe、ensureMember、setColor、setDefault、setHidden、setMember、removeMember、ics、events | 能力组、订阅 | 待填 |
| calendar.ics 下的 add、importText、refresh、rename、remove | 仅抽查形状，不请求外部日历 | 待填 |
| calendar.events 下的 scope、clipboard、subscribe、clearClipboard、copy、clone、paste、remove、reschedule、rescheduleNote、canUndo、canRedo、undo、redo | 同步读、订阅、函数形状 | 待填 |
| ui 下的 mountChatBox、mountRecord、chatBoxCapabilities、parseInlineMarkdown、claimHeader、haptic、setViewModes | 挂载点、头栏 actions 节点和回调 | 待填 |
| 其余实际注入顶层项（含 viewLocations） | 见 calendar 为 false 的行 | 待填 |

`same-shape` 只说明浅层形状一致，`changed` 标出访问器、可变性、键或类型变化，`failed` 表示该跳报错或丢失，`unknown` 留给未观测项。函数存在不证明参数、返回值和副作用可用。没有为了测签名去调用写入、删除、联网或引擎接口。

`probe.cases` 逐个将合成值送过两跳，记录 `passed / changed / failed` 与事实或失败位置。类实例查原型和方法，Promise 查接收方类型和兑现值，回调查实参和返回值，dispose 查源端计数，React 元素查类型、props 与符号标记，DOM 元素查接收方类型及源端能否看见同一处文本变化，Uint8Array 查类型和字节，AbortSignal 查事件和状态，getter 查描述符和二次读取，Symbol 查注册符号身份，this 查正常调用及改绑。日历自己的 React 树留在插件世界。元素抽样只用游离节点。

**样本逐项结论**　待填。

## 3. 性能

`runs.{main,isolated}.setup.loadMs` 从宿主调用前到拿到清理函数为止。各一次冷激活，含求值和 setup，隔离组还含创建世界、传输、回执以及发生时的投影重试。排除构造 ctx、诊断、调试器和首帧。一次比较只能给量级。

`probe.latency` 在调用方世界用同一段函数量同步 `ctx.getLocale()`，包含一致性检查。每组先预热 50 个样本。single 单次计时 1000 次，amortized 每批 64 次取均值再统计 1000 批。中位数取中间两个样本均值，p95 取第 950 个，单位 µs。保留 `zeroSamples`，零值受计时器粒度影响，批均值的 p95 不等于单次尾延迟。

| 世界 | load ms | 单次 median / p95 µs | 零样本 | 每批均摊 median / p95 µs |
|---|---|---|---|---|
| 主 | 待填 | 待填 | 待填 | 待填 |
| 隔离 | 待填 | 待填 | 待填 | 待填 |

## 4. 全局可见性与页面策略

对照 `probe.globals` 和 `probe.isolatedGlobals` 中的类型，覆盖 tangu、amadeusLocal、amadeus、remoteSync、syncRecords 和主世界观测对象。各轮 `cspMeta` 只收集当前文档的 CSP meta；没有替换页面策略或给世界指定额外 CSP。两个世界仍共用页面。消息探针从隔离世界发送带随机标识的消息，主世界监听只记录是否收到。超时记为 unknown。动态求值分别记录 eval 和 Function 是否执行及其读到的 tangu 类型。三种 DOM 执行路径仍为 `not-tested`。仅凭全局不可见或策略文本无法确认安全边界，也没有实现身份签发或主进程鉴权。

**可见性及 CSP 记录**　待填。**消息可达性及动态求值**　待填。**DOM 执行路径**　未测。

## 5. 调试体验

设置世界名 `Forsion spike / forsion-calendar` 和 `forsion-spike://forsion-calendar/main.js`。采样后才连接本次页面的 DevTools 协议，按脚本的上下文 ID 匹配世界、在已装版本的下一页回调上解析断点，翻页时记录是否命中并立即继续。看 `runs.isolated.debug` 的 context、sourceURL、hasSourceURL、resolved、hit；`probe.setup.stack` 为包装脚本内构造的 Error 或实际 setup 异常，只留插件位置。协议可见、断点可解析和实际命中是三项独立证据。手工 DevTools 下拉菜单是否可选须另验。

**协议与栈实测**　待填。**DevTools 手选**　待填。

## Measured results (Electron 40.10.2, forsion-calendar 0.1.15)

- 插件：forsion-calendar 0.1.15。隔离世界 1001 里 setup ready、界面操作（翻周）正常，main.png 与 isolated.png 逐字节相同。
- 装载：主世界 10.5 ms，隔离世界 47.4 ms（含建世界 + 两跳暴露）。
- 调用往返：同步 getLocale 1000 次中位 0 µs（计时精度以下），批 64 均摊 p95 ≈1.6 µs → 可忽略。
- 宿主全局（tangu / amadeusLocal / amadeus / remoteSync / syncRecords）在插件世界全部 undefined。
- 121 个成员路径：89 同形、30 变形、2 未知。变形类：对象被冻结（插件不能往 ctx 子对象上挂东西）；类实例丢原型和方法；getter 变成一次性快照（`viewLocations` 等不再 live）；`this` 重绑定；AbortSignal 跨不过（TypeError）。Promise / 回调 / dispose 函数 / React 元素标记 / DOM 元素（共享同一节点）/ Uint8Array / Symbol 都能过。
- 调试：世界有名字（DevTools 可选）、sourceURL 生效、栈帧认得出插件、断点命中。
- 边界：CSP `script-src` 含 `'unsafe-inline' 'unsafe-eval'` → 插件经 DOM 插脚本 / on* 属性极可能回到主世界。逃逸四项第一轮未测，第二轮返修补测（a1-b-spike-r2.md）。

## 第二轮：边界自测（12-13 00:1x，spike 分支 @ 9cf3a7968）
- 四项 DOM 逃逸**全部成功**：插 `<script>`、`onclick` 字符串属性、`<img onerror>`、`<a href="javascript:">` 都在**主世界**留下标记（可拿到 window.tangu）。原因：主窗 CSP `script-src` 含 `'unsafe-inline'`（从首个提交就有；`'unsafe-eval'` 是因为插件在主世界 `new Function` 求值，index.html:8 注释）。
- `postMessage` 主世界能收到（可达，不等于执行）。插件世界里 `eval` / `new Function` 留在插件世界（tangu 仍 undefined）。
- 即便收紧 CSP：插件和宿主共享 DOM（element 案例 shared: true），能读宿主界面文字、对宿主按钮 `.click()`（例如设置里的授权开关）。
- **结论**：隔离世界本身只做到「宿主全局变量看不见」，**不是安全边界**。要成边界还得 ① 主窗 CSP 去掉 `'unsafe-inline'`（插件全进隔离世界后 `'unsafe-eval'` 也可去，隔离世界可经 `setIsolatedWorldInfo({csp})` 单设），要先排查宿主自己的内联脚本 / 事件属性；② 授权等敏感界面不放在插件够得着的 DOM 里（挪到独立窗口，`addonDataAccess.set` 已只收主窗 / 设置窗 / 商店窗，需去掉主窗）。①② 都做才接近边界；真边界是 iframe / 独立进程（方案页第 5 节排除过，破坏性大）。
