---
title: Intelligent UI 与 MCP Apps、A2UI 和 AG-UI 的互操作
description: 评估在 Intelligent UI 中托管 MCP Apps 和映射 A2UI、AG-UI 的可行性，列出适合试点和暂缓的部分。
---

# Intelligent UI 互操作：MCP Apps 宿主与 A2UI / AG-UI 映射（ADR，2026-12-11）

对应 #1092（IUI-09，总计划 #1083）。本轮是限时的可行性报告与采用 / 暂缓决定：没有改生产依赖，没有写示例代码，也没有运行任何新实现；可运行的垂直示例放在下一步。代码基线为 `f0a32a731`（2026-12-11 的 main，已包含 #1172 的原生卡门禁拆分）；下文行号均以此为准，issue 正文里的行号（基线 `8e05189`）已有偏移。

外部事实一律取自一手来源，查阅日期均为 2026-12-11。版本与数字后面附来源；无法访问的来源列在文末。

## 1. 决定

| 对象 | 决定 | 一句话理由 |
| --- | --- | --- |
| MCP Apps 宿主（desktop / web） | **采用，限时试点**；生产化暂缓到第 5 节的前置项完成 | 稳定版协议（2026-01-26）已定稿，ChatGPT、Claude、VS Code 等都已实现；`ext-apps` 1.x 的 peer 依赖与现有 SDK 1.32.0 兼容，试点不用升级 SDK。但引擎现在会丢掉 `_meta`、`structuredContent` 和资源，沙箱的源模型也和规范不同，这两块必须先补 |
| A2UI 导入 / 导出适配 | **暂缓**（只保留第 3 节的映射表） | 1.0 刚稳定（2026-11），官方渲染器仍停在 0.9.x，没有具体的消费方；导入时布局原语与自由文本输入在原生契约里没有对应，只能有损降级 |
| AG-UI 事件桥 | **暂缓**（只保留第 4 节的映射表） | 事件大体能一一对应，但中断模型（结束 run 再新开 run 来恢复）与 Forsion 的审批 / 提问（在 run 内挂起）不同，而且 AG-UI 不支持断点续传，比现有的 `fromSeq` 重放能力弱。等有外部 AG-UI 客户端要驱动引擎时再做 |
| json-render | **不采用** | 与原生契约重叠度高，仍是 0.x；引入后要维护两套卡片 schema。它能带来的东西（按目录生成提示、JSON Patch 流式）都给不出可量化的改进，按 issue 的规则保留现有渲染器 |
| CopilotKit | **不采用** | 自带传输层（AG-UI）和 Node runtime，`react-core` 解包 11.3 MB，额外带一份 zod 3，有遥测要关；不经 runtime 的生产用法属于 Enterprise 授权。它与现有对话栈整体重叠，而本项明确不迁移对话栈 |

json-render 与 CopilotKit 的收益对比（npm 与 GitHub，2026-12-11）：

| | json-render（`@json-render/core` + `react`） | CopilotKit（`@copilotkit/react-core` + `runtime`） |
| --- | --- | --- |
| 版本 / 许可证 | 0.24.0（2026-12-09），Apache-2.0 | 1.92.0（2026-12-09），MIT；遥测走 Scarf / Segment，可关 |
| 解包大小 | core 1.47 MB，react 619 KB | react-core 11.3 MB，runtime 6.0 MB |
| peer 依赖 | zod `^4`；react 的 npm 范围是 `^18 \|\| ^19`，但文档写的是 `^19` | react 18 / 19，zod `>=3.25`；`core` / `shared` 又自带一份 zod `^3.25` |
| 新增能力 | 按 zod 目录生成提示，JSONL + JSON Patch 流式渲染，`$state` 绑定与可见性规则，devtools；`@json-render/mcp` 能把它包装成 MCP App（服务端侧） | 现成的聊天组件，HITL、前端工具与工具渲染 hooks，A2UI 和 MCP Apps 渲染器（后者要经 runtime 中间件） |
| 与现状的关系 | 与原生契约、`parseUIDraft` 草稿流式重叠；A2UI / AG-UI 适配页标的是 “Concept”，没有对应的包 | 传输换成 AG-UI，需要 Node runtime；与现有对话栈、事件流和卡片整体重叠 |

来源：<https://github.com/vercel-labs/json-render>、<https://github.com/CopilotKit/CopilotKit>、`npm view`。CopilotKit 的授权与遥测说法分别出自 <https://github.com/CopilotKit/CopilotKit/blob/main/showcase/shell-docs/src/content/docs/(shared)/concepts/oss-vs-enterprise.mdx>、同目录上级的 `backend/self-managed-agents.mdx`（不经 runtime 的生产用法属 Enterprise 计划）与 <https://github.com/CopilotKit/CopilotKit/blob/main/packages/runtime/README.md>（“Analytics & Privacy”）。

MCP SDK 升到 v2 单独立项（见 5.2），不放进 UI 试点。ChatKit 只当公开交互范式的参考：其指南（<https://developers.openai.com/api/docs/guides/chatkit.md>）写明 Agent Builder 已于 2026-11-30 关闭，本报告不引入任何依赖它的东西。

## 2. MCP Apps

### 2.1 协议与包的现状

- **规范**：`ext-apps` 仓库里有两份规范，均为 SEP-1865（Extensions track）。`specification/2026-01-26/apps.mdx` 的状态写的是 “Stable (2026-01-26)”，`specification/draft/apps.mdx` 是 Draft，最近一次修改是 ext-apps#717（2026-11-04，放宽了双层 iframe 的要求）。SEP-1865 于 2026-01-28 合入主规范仓，状态为 Final。来源：<https://github.com/modelcontextprotocol/ext-apps/tree/ceb8dba531/specification>（main@ceb8dba531）、<https://github.com/modelcontextprotocol/modelcontextprotocol/pull/1865>。
- **协议版本串**：1.7.5、2.0.4 和 2.1.0 三个版本打包产物里的 `app-bridge.js` 都是 `LATEST_PROTOCOL_VERSION = "2026-01-26"`。1.x 与 2.x 还都带了 draft 才有的方法（例如 `ui/download-file`），所以不能简单理解成「1.x 对应稳定版、2.x 对应 draft」。
- **1.x 与 2.x 的线上协议一致**：`docs/migrate-to-2.md` 原文说 `ui/*` 消息与 1.x “byte-identical”，2.x 的 View 能跑在 1.x 宿主里，反过来也行；v2.0.0 的发布说明提到，CI 会用已发布的 1.7.5 与 2.0 双向互测（ext-apps#770）。差别只在宿主侧几个错误码（例如 `-32603` 改成 `-32602`），以及 API 形状（`Protocol` 改从 `@modelcontextprotocol/client` 引入，handler 的上下文改为 `extra.mcpReq.*`）。来源：<https://github.com/modelcontextprotocol/ext-apps/blob/ceb8dba531/docs/migrate-to-2.md>、<https://github.com/modelcontextprotocol/ext-apps/releases>。

| `@modelcontextprotocol/ext-apps` | 1.7.5（1.x 最后一版，2026-07-23） | 2.0.4（npm `latest`，2026-10-27） / 2.1.0（2026-10-27 发布到 npm，但 npm 的 `latest` 标签仍指向 2.0.4） |
| --- | --- | --- |
| SDK peer 依赖 | `@modelcontextprotocol/sdk ^1.29.0`（**Forsion 的 1.32.0 满足**） | `@modelcontextprotocol/core ^2.0.0`、`@modelcontextprotocol/client ^2.0.0`、`@modelcontextprotocol/server ^2.0.0`（可选） |
| zod / react | zod `^3.25.0 \|\| ^4.0.0`；react 17–19（可选） | zod `^4.2.0`；react 17–19（可选） |
| 许可证 | MIT | MIT（但其 peer 依赖 `client` / `core` 2.5.0 是 Apache-2.0） |
| 解包大小 | 1,363,724 B | 1,759,025 B（2.1.0） |
| 宿主桥 `app-bridge.js` | 42,938 B，运行时 import `@modelcontextprotocol/sdk/shared/protocol.js`、`sdk/types.js` 与 `zod/v4` | 34,286 B（2.0.4），import `@modelcontextprotocol/client`、`core` 与 `zod/v4` |
| 网络 | SDK 本身不发请求（产物里没有 `fetch(` 调用）；View 可以打包成单个 HTML，完全离线运行 | 同左 |

来源：`npm view`（registry.npmjs.org，2026-12-11）；npm pack 后用 grep 检查打包产物。SDK 1.x 的最新版是 1.32.2（`latest`）；v2 拆成了 `@modelcontextprotocol/client`、`core`、`server` 等多个包（另有 `node`、`express`、`hono` 适配包），`client` / `core` / `server` 当前为 2.5.0。

### 2.2 协议要点（稳定版 2026-01-26，标 [D] 的仅 draft 有）

- **工具与资源的关联**：工具上声明 `_meta.ui.resourceUri`。旧的扁平键 `_meta["ui/resourceUri"]` 已弃用，计划在 GA 前删除。`_meta.ui.visibility` 的取值是 `["model","app"]` 的子集，缺省两者都有。资源必须是 `ui://` 开头，MIME 类型为 `text/html;profile=mcp-app`，内容通过 `resources/read` 读取。资源的 `_meta.ui` 字段包括 `csp{connectDomains,resourceDomains,frameDomains,baseUriDomains}`、`permissions{camera,microphone,geolocation,clipboardWrite}`、`domain` 与 `prefersBorder`。
- **宣告支持**：客户端在 MCP `initialize` 里带 `capabilities.extensions["io.modelcontextprotocol/ui"] = { mimeTypes: ["text/html;profile=mcp-app"] }`。
- **握手**：View 先发 `ui/initialize`（请求，返回 `hostContext` 与 `hostCapabilities`），再发 `ui/notifications/initialized`。在收到后者之前，宿主不得向 View 发任何消息。
- **宿主 → View**：`ui/notifications/tool-input-partial`（可选）、`ui/notifications/tool-input`（必须，且在结果之前发一次）、`ui/notifications/tool-result`（载荷是标准的 `CallToolResult`）、`ui/notifications/tool-cancelled`、`ui/notifications/host-context-changed`（主题、`styles.variables`、`displayMode`、`locale`、`timeZone`、`platform`、`containerDimensions`、`safeAreaInsets` 等）、`ui/resource-teardown`（请求，宿主拆除前必须发，并应等待应答）。
- **View → 宿主**：`tools/call`、`resources/read` 和 `notifications/message`（经宿主代理到原 server）、`ui/update-model-context`（`content` / `structuredContent`，后一次覆盖前一次，宿主应在下一轮只给模型最新的一份）、`ui/message`（以用户身份发消息，宿主可以要求确认）、`ui/open-link`、`ui/request-display-mode`、`ui/notifications/size-changed`。仅 draft 有的：[D] `ui/download-file`、`ui/notifications/request-teardown`、`sampling/createMessage`、`tools/list`。
- **沙箱**：稳定版要求，宿主若是网页，必须经过中间的 sandbox proxy，且宿主与 sandbox 的源必须不同，sandbox 要有 `allow-scripts`、`allow-same-origin`。原生 / 桌面宿主在稳定版的生命周期图里是直接用 iframe 渲染。draft（ext-apps#717）改为不规定框架结构，但新增一条：承载 View 的文档必须由宿主控制的服务器提供，这样 CSP 才能通过 HTTP 头下发。未声明 `ui.csp` 时，缺省 CSP 为 `default-src 'none'` 加内联脚本和样式、`connect-src 'none'`。宿主可以收紧，但不得放行未声明的域名。
- **可见性**：不含 `"model"` 的工具不得列给模型；View 调用不含 `"app"` 的工具必须拒绝，跨 server 调用也一律拒绝。**`AppBridge` 拿到 client 后会直接转发 `tools/call`，本身不检查可见性**（研读 `src/app-bridge.ts` 的结论），所以这一步要由宿主自己做。
- **降级**：不支持 UI 的宿主把它当普通工具；工具即使有 UI 也必须返回有意义的 `content`。稳定版说 `structuredContent` 是给 UI 的，不进模型上下文。

来源：<https://github.com/modelcontextprotocol/ext-apps/blob/ceb8dba531/specification/2026-01-26/apps.mdx>（Sandbox proxy 一节）、同目录下的 `draft/apps.mdx`、`src/spec.types.ts`、`src/app-bridge.ts`；<https://modelcontextprotocol.io/extensions/apps/overview>。`basic-host` 在其 README 里自称参考实现；主 README 也说明仓库里除了这个示例没有「受支持的」宿主实现，所以本 ADR 不把它当生产宿主。

### 2.3 OpenAI Apps SDK 的增补与分歧

来源：<https://developers.openai.com/plugins/build/chatgpt-ui.md> 与 <https://developers.openai.com/plugins/reference.md>（2026-12-11 可访问）。

- 新 UI 优先用 MCP Apps 的标准字段和 `ui/*` 桥；`window.openai` 只覆盖标准没有的能力（原文：“New UI should use the shared fields and bridge methods”）。两边的对照包括：`openai/outputTemplate` ↔ `_meta.ui.resourceUri`，`window.openai.callTool` ↔ `tools/call`，`sendFollowUpMessage` ↔ `ui/message`。
- ChatGPT 独有的能力：`widgetState` / `setWidgetState`（按单个渲染实例保存的快照，分 `modelContent` / `privateContent` / `imageIds`；不是数据源，也不保证持久），以及 `requestModal`、`uploadFile`、`selectFiles`、`getFileDownloadUrl`、`requestCheckout`。MCP Apps 稳定版把「状态持久化」列为未来工作。
- **分歧一（`structuredContent`）**：OpenAI 说模型会原样读到 `toolOutput`，也就是 `structuredContent`；MCP Apps 稳定版则说它不进模型上下文。
- **分歧二（`_meta.ui.domain`）**：在 ChatGPT 里它表示应用自己的域名，sandbox 源由 MCP URL 的哈希派生（`…web-sandbox.oaiusercontent.com`）；而规范里 `domain` 是用来选择 sandbox 源的。另外 CSP 里没有对应 `redirect_domains` 的字段。
- 显示模式有内联卡片、内联轮播、全屏和画中画；移动端的画中画可能退化为全屏。

**对 Forsion 的取舍**：只实现标准的 `ui/*` 与 `_meta.ui.*`，不模拟 `window.openai`；`structuredContent` 按稳定版处理（只给 UI），模型看 `content`。

### 2.4 Forsion 现状（逐项对照）

**引擎 MCP 客户端**（`tangu-agent/src/mcp/`）：

- `manager.ts` L432、L487：`new Client({ name: 'tangu-agent', version: '1.0.0' })` 没有传 capabilities，所以**没有宣告 `io.modelcontextprotocol/ui`**。SDK 1.32.0 的 `ClientCapabilitiesSchema` 已经有 `extensions` 字段（包内 `dist/esm/types.js` L456），也有 `readResource`，补上这些**不需要升级 SDK**。
- `toolBridge.ts` L59–87 `bridgeTool`：只读工具的 `name` / `description` / `inputSchema`，**`_meta` 整个丢掉**。直接后果是 `visibility: ["app"]` 的工具也会被列给模型。
- `toolBridge.ts` L136–154 `contentToResult`：只取 `text` / `image` 两种块，**`structuredContent`、`_meta` 和资源块都丢掉**。整个目录里没有任何 `readResource` / `listResources` 调用。
- `toolBridge.ts` L9–10：第三方自报的 `annotations` **刻意不读**（「只许收紧不许放宽」）。MCP 工具已经在最严档：`sideEffect` 未知、串行执行、每次调用都过审批闸。`_meta.ui` 也是第三方自报，沿用同一条规则。
- `manager.ts` L589：开启本机沙箱时 MCP 整体不可用。L614–618：调用会带超时与中止信号；L635：结果文本放进一次性 nonce 围栏。

**原生契约**（`tangu-agent/src/contracts/intelligentUi.ts`）：

- L1–37 是纯数据契约，不含 HTML、样式、网络动作，也不允许任意组件名。
- L39–41：`UI_VERSION = 2`，文档上限 64 KiB。L72–79 `safeUIUrl`：只放行公网 HTTPS，引擎从不抓取模型给的 URL。
- 未知的 input / resource / action / block 类型一律整份拒绝（L130、L173、L259、L262）。各类节点按已知字段重新构造，原对象不展开，所以**未知字段会被静默丢弃，不会被透传**。
- 表达式只能调用固定函数表里的函数（`intelligentUiExpr.ts` L189–224，现为 20 个），应用卡 ID 限定为 `native:` / `plugin:` 两种前缀（`intelligentCards.ts` L3–4）。

**工具门禁**：

- 原生文档对 `desktop|web|mobile` 三端都开放，并要求客户端报了 `intelligent-ui.v1`（`tangu-agent/src/tools/builtin/intelligentUi.ts` L12–24）。
- HTML 卡只对 `desktop|web` 开放（`sketch.ts` L26、L84–86）。
- 子代理、计划模式、通道会话、可视化关闭时两种卡一起关（`sketch.ts` L90–97 `visualSurfaceOpen`）。

**能力握手**：

- `desktop/frontend/src/services/uiRendererCapabilities.ts` L15–25 按端上报。原生 v1 / v2 三端都报；`intelligent-ui-libs.v1` 不报给手机；`widget.v1` 只在桌面报。
- 这些值随 `startRun` 的 `client_capabilities` 发出（`agentRunService.ts` L179–180）。

**HTML 卡沙箱**（`desktop/frontend/src/components/`）：

- **两层 iframe**：外层是壳，CSP 只写一条 `frame-src 'none'`，用来挡导航；内层是 `srcdoc`。两层都是 `sandbox="allow-scripts allow-forms"`，**刻意不加 `allow-same-origin`**，所以卡片运行在不透明源里（`sketchWrapper.ts` L1–18、L59–62、L176–184）。
- **内层 CSP**：`default-src 'none'`，只放行内联脚本和样式，图片 / 媒体 / 字体只允许 `data:` / `blob:`，加上 `form-action 'none'`（L34–36）。随包可视化库额外放行一个来源（L49–52）。
- **WebRTC**：CSP 和 sandbox 都挡不住，由 `sketchGuard.js` 在卡内封堵（L18、L154）。
- **桥**：宿主为每张卡生成一个 nonce，卡内运行时把它存在闭包里，然后删掉自己的 `<script>`（`sketchRuntime.js` L4–12、L40）。`ask` / `copy` 先在**子帧**里检查 `navigator.userActivation`（L23–35）；宿主再核对三件事：nonce、焦点在这张 iframe 上、父文档有瞬时激活（`SketchCard.tsx` L43–51、L150–165）。宿主以 `event.source` 配对消息，因为 srcdoc 的 `origin` 恒为 `"null"`。
- **手机不跑模型 HTML**：Capacitor 的 `addJavascriptInterface` 原生桥对子 iframe 可见，sandbox / CSP 拦不住桥对象，卡内脚本能直接删文件、清 token（`sketch.ts` L10–12；`SketchCard.tsx` L30–38）。手机上改为显示惰性解析出的只读文字（`sketchReadable.ts` L1–7；`SketchCard.tsx` L213–221）。

**run 事件**：

- `publish(runId, type, payload)` 会落库并分配递增的 seq（`eventBus.ts` L53–55 起）。
- SSE 订阅是 `GET /agent/runs/:id/events?fromSeq=`，支持按 seq 重放与去重（`routes/runs.ts` L341–344）。
- 卡片状态回传：用户改过的原生卡状态通过 `ui_state` 随下一条消息带上。引擎把它当**数据**、不当指令，并回报 `uiStateSeen`（`intelligentUiSnapshot.ts` L1–24；`routes/runs.ts` L281、L320）。

### 2.5 MCP Apps 功能表（Forsion 现状 → 试点目标）

状态取值：✅ 已支持　🟡 需改造（有可复用的部件）　❌ 不支持。「试点」列写的是第 6 节试点结束时要达到的状态。

| 功能 | 规范 | 现状 | 试点 | 说明 |
| --- | --- | --- | --- | --- |
| `extensions["io.modelcontextprotocol/ui"]` 宣告 | 2026-01-26 | ❌ | ✅ | 改 `manager.ts` L432/L487 两处；SDK 1.32 已支持 |
| 读取工具的 `_meta.ui.resourceUri` | 2026-01-26 | ❌（`bridgeTool` 丢弃） | ✅ | 只认 `ui://`；旧扁平键只读、不写 |
| `_meta.ui.visibility`：仅 `app` 的工具不列给模型 | 2026-01-26 | ❌（会泄给模型） | ✅ | 只许收紧，与 `annotations` 规则一致 |
| `resources/read` 读 `ui://`、MIME 校验 | 2026-01-26 | ❌ | ✅ | 加大小上限；HTML 不进事件日志（见第 6 节） |
| 保留 `structuredContent`（只给 UI） | 2026-01-26 | ❌（丢弃） | ✅ | 模型仍看围栏里的 `content` 文本；`content` 为空时把 `structuredContent` 的 JSON 当文本兜底 |
| 沙箱：不同源，加 `allow-scripts allow-same-origin` | 2026-01-26 | 🟡 不透明源（`allow-scripts allow-forms`） | 🟡 | 试点沿用不透明源，偏离规范；生产需要独立源（桌面用专用 scheme，网页用独立的 sandbox 域名） |
| CSP 由宿主控制的服务器以 HTTP 头下发 | [D] | ❌（meta CSP，srcdoc） | ❌ | 生产项 |
| 缺省 CSP / `ui.csp` 声明扩展 | 2026-01-26 | 🟡（`SKETCH_CSP` 比规范缺省更严） | 🟡 | 试点拒绝所有声明的外部域，只跑内联资源 |
| `permissions`（相机 / 麦克风 / 定位 / 剪贴板） | 2026-01-26 | ❌ | ❌（一律不授予） | 在 `hostCapabilities.sandbox` 里如实回报 |
| `ui/initialize` / `initialized` 握手 | 2026-01-26 | ❌ | ✅ | 对接现有卡片桥的事件模型 |
| `tool-input` / `tool-result` | 2026-01-26 | ❌ | ✅ | `tool-input-partial` 可以复用 `tool_stream` 事件，试点不做 |
| `tool-cancelled` / `ui/resource-teardown` | 2026-01-26 | ❌ | ✅ | 对接 run 中止与卡片卸载 |
| View 发起 `tools/call` | 2026-01-26 | ❌ | ✅ | 只限同一 server、visibility 含 `app`、工具未被关闭，且过现有审批闸 |
| View 发起 `resources/read` / 日志 | 2026-01-26 | ❌ | ❌（回 -32601） | 生产项 |
| `ui/update-model-context` | 2026-01-26 | 🟡（`ui_state` 通道语义相同） | ✅ | 复用 `ui_state` 的上限和「当数据不当指令」语义，再套一层第三方围栏 |
| `ui/message` | 2026-01-26 | 🟡（`sketch-ask` 模式） | 🟡 | 宿主侧要有用户手势 + 限长限频；第三方 View 不跑我们注入的运行时，nonce 闸不适用 |
| `ui/open-link` | 2026-01-26 | 🟡（原生 `open` 动作） | ✅ | 只允许 http(s)，由宿主打开外部浏览器 |
| `host-context-changed`（主题 / 语言 / 平台） | 2026-01-26 | 🟡（`--fs-*` 主题桥） | ✅ | 需要把 `--fs-*` 映射到规范的 `styles.variables` 键名 |
| `size-changed` | 2026-01-26 | 🟡（`sketch-height`） | ✅ | 沿用 `SKETCH_MIN_H` / `SKETCH_MAX_H` 夹断 |
| `ui/request-display-mode`（全屏 / 画中画） | 2026-01-26 | ❌ | ❌（只报 `inline`） | 生产项 |
| `ui/download-file` / `request-teardown` / `sampling/createMessage` | [D] | ❌ | ❌（不宣告） | 等进入稳定版再评估 |
| 历史重开 | — | 🟡（HTML 卡按存档重渲） | ✅ | 显示存下的结果；用户显式点「重新连接」才重新读资源，不恢复应用内状态 |
| 手机（Capacitor） | — | ❌ | ❌ | 给文字 / `structuredContent` 摘要，不渲染 iframe |

## 3. A2UI ↔ 原生契约映射

A2UI 1.0 于 2026-11 定为稳定版（官方博客 2026-11-11，称其为 “the first stable version”）。仓库是 `a2ui-project/a2ui`，许可证 Apache-2.0，`specification/versions.json` 把 v1.0 标为 current。规范发布后仍在修订：2026-12-07 新增了 MCP 扩展。官方渲染器还落后于规范：博客写明 Gemini 支持到 0.9.1，Compose 渲染器停在 0.9.1、1.0 “coming soon”。来源：<https://developers.googleblog.com/en/a2ui-10-build-delightful-fast-reliable-agentic-experiences/>、<https://github.com/a2ui-project/a2ui/tree/main/specification/v1_0>、`catalogs/basic/v1/catalog.json`。

**传输**：A2UI 不绑定传输，只要求有序可靠投递、分帧和可选的回传通道（规范 “Transport decoupling” 一节）。A2A 扩展用 DataPart 承载，MIME 为 `application/a2ui+json`；MCP 扩展（`specification/v1_0/extensions/mcp/`）用工具的 `_meta["org.a2ui/ui"]` 和 `a2ui://` 资源，可以与 MCP Apps 的 `_meta.ui` 挂在同一个工具上。对 Forsion 的 MCP 客户端来说，`org.a2ui/ui` 就是又一个未知的 `_meta` 键，按 5.4 的规则忽略、不提权。

**消息与字段**

| A2UI 1.0 | Forsion 原生（`UIDocument`） | 差异 |
| --- | --- | --- |
| `createSurface{surfaceId, catalogId, components, dataModel, sendDataModel}` | 一次 `intelligent_ui` 调用 = 一份文档（`id`, `title`, `inputs`, `state`, `derived`, `resources`, `blocks`） | 能对上。Forsion 没有显式的 `catalogId`：块类型集合固定，按 `intelligent-ui.v1` / `v2` 能力分级 |
| `updateComponents{surfaceId, components[]}` | 无（文档一次成型；流式只有草稿预览 `parseUIDraft`） | 缺：没有对已渲染界面的增量更新 |
| `updateDataModel{surfaceId, path, value}` | 无（`state` 只在本地；模型下一轮通过 `ui_state` 读到） | 缺：agent 不能在渲染后推送数据 |
| `deleteSurface` | 无 | 缺 |
| `callRendererFunction` / `agentFunctionResponse` | 无 | 缺（1.0 新增的双向函数调用） |
| 渲染端 → agent 的 `action{name, surfaceId, sourceComponentId, context}` | `actions` 块的 `model` 动作：把 `prompt` 当作用户下一条消息发出 | 语义接近，但 Forsion 不带结构化的 `context`，只发文本 |
| `error{VALIDATION_FAILED…}` | 工具返回 `Error: …`，模型改了再调 | 渲染前在引擎侧校验，渲染端不回报错误。IUI-05 的回执会补上 `error` 状态 |
| `a2uiRendererCapabilities{supportedCatalogIds, inlineCatalogs}` | `client_capabilities` + `ui_cards`（应用卡目录） | 概念相同；Forsion 的目录只描述应用卡，不描述组件 |
| 绑定 `{"@path": "/ptr"}`、`{"@call": fn}`、模板 `ChildList{componentId, path}` | 按名字引用 `state` / `inputs`，`{{ }}` 插值，`expr` 只能用固定函数表（20 个） | 有表达能力，但没有 JSON Pointer 和数据模板；导入时需要翻译 |
| `@checks`（校验规则） | 无（没有自由文本输入，所以不需要） | 缺 |

**组件**（A2UI 基础目录 v1 共 18 个）

| A2UI | Forsion | 备注 |
| --- | --- | --- |
| Text | `text`（Markdown） | A2UI 的标题也写在 Markdown 里，一致 |
| Card | 每个 block 自带 `title` 的卡片段 | 近似 |
| Row / Column / List | 无 | 布局归渲染器管，契约里不暴露；导入时只能拍平 |
| Image | `resources[kind=image]` + `gallery` | 只放行公网 HTTPS（`safeUIUrl`） |
| Icon / Video / AudioPlayer | 无 | 缺 |
| Tabs / Modal | `disclosure`（折叠）部分覆盖 | 缺 |
| Divider | 无 | 可以忽略 |
| Button | `actions` 项：`model` / `copy` / `open` / `set` | `openUrl` 在 A2UI 里要求用户激活（`requiresUserActivation`），与 Forsion 一致 |
| CheckBox | `checklist` 项 | Forsion 多了 `quantity` / `scaleBy` |
| ChoicePicker | `inputs[kind=choice]` | 近似（最多 8 个选项） |
| Slider | `inputs[kind=number]` | 近似 |
| TextField / DateTimeInput | 无 | 缺：原生契约刻意不收自由输入 |
| — | `comparison` / `stats` / `table` / `sources` / `app-card` | Forsion 独有；导出时需要自定义目录 |

**结论**：导出（Forsion → A2UI）大体可行，用基础目录加一个 Forsion 自定义目录即可；导入（A2UI → Forsion）有损，因为缺布局原语、自由输入和增量更新。两个方向都没有具体的消费方，所以暂缓。如果将来做导入，遇到未知组件或未知字段，处理方式是**整份退化为文字摘要**，不扩充权限（见第 5.4 节规则）。

## 4. AG-UI ↔ Forsion run 事件映射

AG-UI 当前版本：`@ag-ui/core` 1.0.5，MIT，解包 1,148,434 B，2026-11-17 发布；`EventType` 枚举有 31 个成员；规范的 schema 是 `spec/1.0/schema.json`。传输上，HTTP SSE 必须支持，protobuf 可选。来源：<https://github.com/ag-ui-protocol/ag-ui/tree/main/spec/1.0>、`sdks/typescript/packages/core/src/generated/types.ts`、`npm view @ag-ui/core`。

| AG-UI 事件 | Forsion 事件（出处） | 差异 |
| --- | --- | --- |
| `RUN_STARTED{threadId, runId}` | 无事件，由 `POST /agent/runs` 的响应给出 `runId`（`routes/runs.ts` L320） | 桥接时需要合成 |
| `RUN_FINISHED{outcome: success}` | `done{content}`（`agentLoop.ts` L1087） | 能对上；`usage` 单独发（L4817） |
| `RUN_FINISHED{outcome: cancelled}` / `RUN_ERROR` | `error{aborted, reason}` / `error{error, errorKind}`（L1114、L1208） | Forsion 用一个事件、靠 `aborted` 区分两种情况 |
| `STEP_STARTED` / `STEP_FINISHED` | `status{phase, iteration}`（约 48 处）、`turn_boundary`（L3605） | 粒度不同，近似映射为 step 或 `CUSTOM` |
| `TEXT_MESSAGE_START` / `CONTENT` / `END` | `token{delta}`（L4569） | Forsion 没有消息级的开始 / 结束和 `messageId`，需要用 `assistantMessageId` 合成 |
| `REASONING_MESSAGE_CONTENT` 等 | `reasoning{delta}`（L4570） | 同上 |
| `TOOL_CALL_START` / `ARGS` / `END` | `tool_stream{id, name, delta}`（L4586）、`tool_call`（L3849） | 能对上 |
| `TOOL_CALL_RESULT` | `tool_result{id, name, result, isError}`（L4023） | 能对上；原生卡、HTML 卡以及将来的 MCP App 引用都挂在这里 |
| `STATE_SNAPSHOT` / `STATE_DELTA` / `MESSAGES_SNAPSHOT` | 无（没有共享的 agent 状态；历史在会话库里） | 缺；`ui_state` 是逐张卡回传的，不是共享状态 |
| `ACTIVITY_SNAPSHOT` / `DELTA` | 无专门事件 | 社区中间件用 `activityType: "a2ui-surface"` / `"mcp-apps"` 承载 UI，Forsion 可以对应到 `tool_result` |
| `SUBAGENT_*` | `subagent`、`team_*` 一族 | 近似 |
| `RUN_FINISHED{outcome: interrupt}` + 下一个 run 的 `resume[]`（<https://github.com/ag-ui-protocol/ag-ui/blob/main/docs/concepts/interrupts.mdx>） | `approval_request`（`approvals.ts` L713）、`inquiry_request`（`inquiries.ts` L90），答复走 `POST /agent/runs/:runId/inquiries/:inquiryId`（`approvals.ts` L202） | **模型不同**：AG-UI 结束 run、在新 run 里恢复；Forsion 在同一个 run 里挂起 |
| `CUSTOM` / `RAW` | `ui_cmd`（`uiAck.ts` L102）、`display_file`、`session_title`、`desk_*` 等 | 只能走 `CUSTOM`，对外部客户端没有语义 |
| （没有续传）SSE 断开后不能重新接入 | `fromSeq` 重放 + seq 去重（`routes/runs.ts` L344） | **Forsion 更强**；桥接会丢掉这个能力，除非作为扩展保留 |

**结论**：做一个只出不进的 AG-UI 适配路由（把事件流翻译成 AG-UI SSE）工作量可控，但目前没有需要它的外部客户端，而且有三处要额外设计：中断、消息边界、续传。所以暂缓。AG-UI 不能替 Forsion 解决持久化、重连或幂等：它的 SSE 绑定明确说断开的流不能重新进入，也不定义认证（<https://github.com/ag-ui-protocol/ag-ui/blob/main/docs/spec/1.0/basic/transports/http-sse.mdx>、同目录 `index.mdx`）。

## 5. 生产化成本与前置条件

工时都是规划假设（单人·日），由接手的人实测后重估。包体和冷启动这一轮**都没有实测**，表里写的是要在试点里测的量和测法。

### 5.1 MCP Apps 生产宿主（不含 SDK v2）

| 项 | 人日 | 说明 |
| --- | --- | --- |
| 引擎：能力宣告、`_meta.ui` 与 visibility、`resources/read`、保留 `structuredContent` | 1.5–2 | 第 6 节的试点已覆盖主体，这里是加固：大小上限、缓存、旧键兼容 |
| 引擎：View 调 `tools/call` 的路由，加同 server / visibility / 审批 / 限频 / 审计 | 1.5–2 | run 结束之后的调用没有 run 内审批卡可用，需要一个卡内（iframe 外，宿主画的）确认面 |
| 独立 sandbox 源：桌面用专用 scheme，以 HTTP 头下发 CSP | 1.5–2 | 可以参考现有 `forsion-iui:` 库 scheme 的注册方式；满足稳定版的 `allow-same-origin` 和 draft 的头部 CSP |
| 独立 sandbox 源：网页端独立域名 + 头部 CSP | 2–3 | 含部署配置；在此之前网页端只给文字降级 |
| `ui.csp` 声明域的策略（白名单、用户提示、日志） | 1–2 | 缺省全拒 |
| `ui/message`、`ui/update-model-context` 接入 `ui_state` 与对话 | 1–1.5 | 第三方围栏、限长、手势 |
| 显示模式（全屏 / 画中画） | 1–2 | 可选 |
| 历史重开 + 显式重连；回执接入（IUI-05） | 1–1.5 | 见下 |
| 双语文案、无障碍、DESIGN 观感验收、真实截图 | 1–2 | — |
| 测试：单测、e2e、真模型 live 台架（工具定义变了，必须跑） | 1.5–2 | — |
| **合计** | **13–20** | 不含 SDK v2；网页端可以晚于桌面 |

### 5.2 单独立项：MCP SDK v2 迁移

这件事不放进 UI 试点。`ext-apps` 2.x 要求 `@modelcontextprotocol/client` / `core` 2.x（`server` 2.x 可选）。迁移涉及以下几块：

- 引擎的客户端、传输、OAuth 与连接器（`tangu-agent/src/mcp/*`）。
- 桌面主进程的 MCP 端点（`desktop/electron/mcpServer.ts`，要改用 `@modelcontextprotocol/server`）。
- 错误类型（`ProtocolError` / `SdkError`）和 handler 上下文改名。
- zod `^4.2`。引擎的 `package.json` 现在没有直接声明 zod，由 SDK 间接带入。
- Node 20+。
- 许可证：v2 的 `client` / `core` 是 Apache-2.0（1.x 的 SDK 是 MIT），需要在依赖安全检查里登记。

粗估 3–5 人日，另加 OAuth 和连接器的回归。npm 上 `latest` 指向 2.0.4，但 2.1.0 已经发布（WebMCP 互通，没有新的线上消息）；迁移时以 GitHub release 标的 Latest 为准再核一次。线上协议 1.x 与 2.x 一致，所以试点用 1.7.5 不会锁死将来的 View 兼容性。

### 5.3 运行成本与边界（试点要测）

- **包体**：渲染层现在不 import SDK（只有 `desktop/electron/mcpServer.ts` 在主进程里用）。如果用 `ext-apps@1.7.5` 的 `app-bridge`，渲染层会带进 SDK 的 `Protocol`、`types` 和 `zod/v4`。参考量级：`app-with-deps` 单文件在 1.7.5 是 337,419 B，2.0.4 是 541,828 B；这是 View 侧的包，**不等于**宿主的增量。试点要在 `vite build` 前后对比 renderer chunk 的 gzip 大小；如果增量明显，就换成自写的最小桥（协议在 1.x / 2.x 间字节一致，可以拿 `schema.json` 做一致性测试）。
- **冷启动**：每张卡要多一次 `resources/read` 往返，加上 iframe 解析 HTML，再加 `ui/initialize` 握手。按会话缓存资源（规范允许预取和缓存）。试点要记录从 `tool_result` 到 `initialized` 的耗时。
- **额外网络 / 模型调用**：默认不增加模型调用。`ui/message` 等于用户发了新的一轮；`ui/update-model-context` 会在下一轮增加 token，上限沿用 `UI_STATE_LIMITS.text`（16000 字符）。View 自己的网络在缺省 CSP 下为零；每次 `tools/call` 是一次 MCP 往返。
- **状态恢复的边界**：MCP Apps 稳定版没有状态持久化。历史重开只显示存档的结果（`content` 文本和 `structuredContent` 摘要），用户点「重新连接」后重新读资源，再用存档补发 `tool-input` / `tool-result`，**不重新执行工具，也不恢复应用内状态**。如果 server 已经不在或资源取不到，就停在文字。
- **不支持的场景**：
  - 手机 App（Capacitor 原生桥，同 HTML 卡）：给文字摘要。
  - CLI / TUI、通道会话、子代理、计划模式、可视化关闭：沿用 `visualSurfaceOpen`，只给文字。
  - 开启本机沙箱时 MCP 整体不可用（`manager.ts` L589）。
  - 生产环境里，desktop / web 各自的独立 sandbox 源上线之前：只给文字（试点仅在开发开关下例外，见第 6 节）。
- **能力粒度不一致**：MCP 的 `initialize` 是按连接宣告的，渲染能力却是按 run 上报的。处理办法：功能开关打开时，所有连接都宣告 UI 扩展；每个 run 再看客户端有没有新增的 `mcp-apps.v1` 能力，没有就只走文字。风险是有的 server 在判断「宿主有 UI」后会返回更简短的文本。稳定版要求工具必须返回有意义的 `content`，试点把这一点写进示例 server 的测试。

### 5.4 安全边界

| 资源 / 动作 | MCP App iframe 能否触达 | 依据 / 做法 |
| --- | --- | --- |
| 宿主 DOM、`localStorage`、cookie | 否 | 试点用不透明源；生产用与宿主不同的独立源 |
| Node、preload（`window.tangu`）、Electron IPC | 否 | 与 HTML 卡同一道 iframe 边界；试点加一条断言：卡内 `window.tangu` 为 `undefined` |
| Capacitor 原生桥 | **会被触达**，所以手机上一律不渲染 | `sketch.ts` L10–12；`SketchCard.tsx` L30–38 |
| 网络（fetch、XHR、WebSocket、外链资源） | 否（试点） | 缺省 CSP 是 `connect-src 'none'`；`ui.csp` 里声明的域在试点全部拒绝，生产走白名单并提示用户 |
| WebRTC | 否 | CSP 挡不住，沿用 `sketchGuard.js` 注入 |
| 导航、弹窗、顶层跳转 | 否 | 壳的 `frame-src 'none'`，不给 `allow-popups` / `allow-top-navigation`；外链只能经 `ui/open-link` 由宿主打开 |
| 剪贴板、相机、麦克风、定位 | 否 | `permissions` 一律不授予，在 `hostCapabilities.sandbox` 里如实回报 |
| `tools/call` | 有条件 | 必须同 server、visibility 含 `"app"`、工具未被关闭、参数按 `inputSchema` 校验、过现有审批闸，并且限频。`AppBridge` 不替宿主检查 visibility |
| `resources/read`（由 View 发起） | 否（试点） | 回 -32601；生产只允许同 server 的 `ui://` |
| `ui/message` | 有条件 | 宿主侧检查焦点 + 用户激活、限长、限频，以可见的用户消息发出。nonce 闸只对我们自己注入的运行时有效，不适用于第三方 View |
| `ui/update-model-context` | 只能作为数据 | 进 `ui_state` 通道，加 nonce 围栏，标注为不可信的第三方数据，绝不当指令 |
| `sampling/createMessage`、`ui/download-file` | 否 | 不宣告这些能力 |

**不提权规则（试点与生产都适用）**：未知的节点、字段、方法和 `_meta` 键一律只能让权限变少，不能变多。

- 原生契约遇到未知类型就整份拒绝，未知字段在重新构造时丢掉（`intelligentUi.ts` L130、L173、L259、L262）。
- MCP 工具的 `_meta.ui` 和 `annotations` 一样只许收紧（`toolBridge.ts` L9–10）：`visibility` 只能把工具从模型列表里拿掉；`csp`、`permissions`、`domain` 只能比宿主的缺省更严。
- View 发来未知的 `ui/*` 方法，回 -32601，不做任何副作用。
- 将来若做 A2UI 导入，遇到未知组件就整份退化为文字；将来若做 AG-UI 桥，未知事件一律忽略，`CUSTOM` / `RAW` 永远不会触发执行。

## 6. 试点计划（满足验收第一项的最小垂直示例）

**目标链路**：资源加载 → 显示 → 用户在卡内操作 → `tools/call` → 结果 → UI 更新。先做桌面，网页端在同一份渲染代码上验证。试点期间 desktop / web 都用现有的不透明源壳，`mcp-apps.v1` 只在开发开关打开时上报；正式开放前要先完成 5.1 的独立 sandbox 源（桌面专用 scheme、网页独立域名），在那之前生产环境只给文字。

不透明源会让访问 `localStorage` / cookie 的 View 报错，所以试点**不能证明第三方 View 的兼容性**，只证明链路与边界。

**示例 server**（测试夹具，不随包发布）：一个 stdio MCP server，用 SDK 1.32.0 实现，提供以下内容：

- `counter_show`：visibility 为 `["model","app"]`，`_meta.ui.resourceUri = "ui://counter/app.html"`，返回文本 `content` 和 `structuredContent{count}`。
- `counter_add`：visibility 为 `["app"]`，模型看不到。
- `ui://counter/app.html`：内联 HTML。用户点击后调用 `counter_add`，把新值渲染出来，再发一次 `ui/update-model-context`。

**数据流**：

1. 引擎在 `tool_result` 的载荷里附上 `mcpApp{server, resourceUri, toolName}` 引用，HTML 本身不进事件日志。
2. 渲染层通过新的引擎路由取资源，搭好 iframe 并完成握手，依次推送 `tool-input` 和 `tool-result`。
3. View 的 `tools/call` 经过新路由，由引擎检查同 server 与 visibility，再走审批，然后执行。
4. 结果回到 View。

**要改的文件**：

| 层 | 文件 | 改动 |
| --- | --- | --- |
| 契约 | `tangu-agent/src/contracts/mcpApps.ts`（新） | `mcp-apps.v1` 能力常量、`mcpApp` 引用类型、visibility 判定（纯函数，三端共用） |
| 引擎 | `tangu-agent/src/mcp/manager.ts` | L432/L487 宣告扩展；`refreshTools`（L341 起）保留 `_meta.ui`；新增 `readUiResource`、`callToolFromApp` |
| 引擎 | `tangu-agent/src/mcp/toolBridge.ts` | `LoadedMcpTool.ui`；`bridgeTool` 只许收紧；`contentToResult` 把 `structuredContent` 单独带出 |
| 引擎 | `tangu-agent/src/services/agentLoop.ts` | `tool_result` 载荷（约 L4023）在客户端报了 `mcp-apps.v1` 时附上引用；仅 `app` 可见的工具不下发给模型 |
| 引擎 | `tangu-agent/src/routes/mcpApps.ts`（新）+ 路由注册 + `tangu-agent/src/standalone/multiAccount.ts`（L95 同款的归属表） | `GET` 取资源、`POST` 调工具，都按会话 / 调用归属校验 |
| 渲染 | `desktop/frontend/src/services/uiRendererCapabilities.ts` | 开发开关打开时对 `desktop|web` 报 `mcp-apps.v1`，手机不报 |
| 渲染 | `desktop/frontend/src/components/McpAppCard.tsx`、`mcpAppBridge.ts`（新） | 外壳沿用 `sketchWrapper.ts` 的壳和 `sketchGuard`，但不注入 `sketchRuntime`；宿主侧 `ui/*` 桥；主题映射；尺寸；teardown |
| 渲染 | `desktop/frontend/src/views/chat2/EditorialMessage.tsx` | 在 `partitionToolSegment`（L171）的卡片认领处接入 MCP App 卡（与 `PluginToolCard` 的 `ToolCardClaim` 同一套） |
| 文案 | `desktop/frontend/src/i18n.tsx` | 中英成对：重新连接、仅文字、确认调用等 |
| 测试 | `tangu-agent/test/mcpAppsBridge.test.ts`、夹具 `tangu-agent/test/fixtures/mcp-app-counter/` | visibility 过滤、资源 MIME / 大小校验、跨 server 拒绝、`structuredContent` 不进模型、无 UI 客户端仍能完成任务 |
| 验证 | `desktop/scripts/` 下新加一份 check 脚本，加 live 台架 `--only tool` | 真实点击链路截图；真模型确认工具与文字降级都正常 |

**依赖策略**：示例 server 的 View 一律用官方 ext-apps 的 App SDK（`app-with-deps`）构建，否则自写的宿主桥只是在对照我们自己对规范的理解。宿主侧试点要么只加 `@modelcontextprotocol/ext-apps@1.7.5`（精确锁定；peer 依赖由现有 SDK 1.32.0 满足，属于新增依赖而不是升级，只用 `app-bridge`，以 `AppBridge(null, …)` 自己接各个 handler），要么完全自写桥。按 5.3 测出的包体二选一。

**回执（IUI-05 / #1089，进行中，尚未合并）**：卡片的回执状态是 accepted → first-visible → ready / error / cancelled，通过 `POST /agent/runs/:runId/inquiries/rr_<callId>` 上报。MCP App 的对应关系是：

- 收到 `ui/notifications/initialized` 并送达 `tool-result` 时报 ready；
- 资源读取失败、握手超时或 CSP 拦截时报 error；
- `tool-cancelled` 或 teardown 时报 cancelled。

run 结束之后发生的卡内交互不走 run 回执。

**试点工时（规划假设）**：只做桌面 3–4 人日，加上网页端验证 1 人日，比 issue 原估的 2–3 日多。多出来的部分主要是 `_meta` / `structuredContent` / 资源这条引擎通路，以及 View 调用工具时的审批接入。

## 7. 验收清单（#1092）

| 验收项 | 本报告 | 剩余 |
| --- | --- | --- |
| desktop/web 示例走通「资源 → 显示 → 动作 → 结果 → 更新」；历史重开显示存档结果并显式重连 | 只给出方案（第 6 节、5.3） | **全部**：试点实现与截图 |
| 列清 supported / unsupported 及版本；未知节点 / 字段不提权 | 功能表（2.5）、安全表与规则（5.4） | 规则还要落进代码，加单测 |
| 无 UI 客户端能完成同一任务；HTML 禁用的客户端得到摘要 | 降级设计（2.5、5.3） | 试点测试与 live 台架 |
| 采用 / 暂缓 ADR、A2UI / AG-UI 映射、生产化成本 | ✅ 第 1、3、4、5 节 | 试点后按实测重估工时 |
| 不引入已关闭的 Agent Builder 依赖；ChatKit 只作参考 | ✅（第 1 节） | — |
| ext-apps 1.x / 2.x 互通与 SDK v2 迁移成本；依赖、许可证、包体、网络 | ✅ 2.1、5.2；包体只给了解包大小 | 试点实测 bundle 增量与冷启动 |

## 8. 未能访问或未核实的来源

- MCP Apps 文档站 `apps.extensions.modelcontextprotocol.io`、OpenAI 指南链接到的 `modelcontextprotocol.io/docs/extensions/apps`，以及 OpenAI 的 widget 源迁移指南：均未抓取。
- `ext-apps` 1.0.0–1.6.x 的打包内容没有检查；`@modelcontextprotocol/client` 2.x 的主入口能否在浏览器里不加垫片直接用，也没有核实。
- 规范文本自身有几处矛盾，本报告未作裁定：
  - `ui/message` 的 `content` 在示例里是单个对象，在类型定义里是 `ContentBlock[]`；
  - 稳定版把 `ui/resource-teardown` 称作 notification，示例里却带了 id；
  - draft 的无 SDK 示例写的协议版本是 `2025-06-18`。
- `basic-host` 只读了源码和 README，没有运行。
- 其余来源（A2UI 博客与规范、AG-UI 仓库与 npm、json-render、CopilotKit、ChatKit 指南、OpenAI 的两页文档）在 2026-12-11 都访问成功。
