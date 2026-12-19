---
title: 本地插件任务 SDK
description: 插件在桌面本地创建隐藏任务会话、Git 工作区与定时自动化的接口契约。
---
# 本地插件任务 SDK

这些接口用于桌面本地执行；需要包含本次 SDK 的宿主构建，已发布 2.12.2 不包含它们。插件必须按能力检测，不能只比较版本号。类型正典是 `tangu-agent/plugin-api/tangu-agent.d.ts`。

| API | 契约 |
| --- | --- |
| `ctx.tangu.request(engineId,path,options)` | 渲染端通过宿主调用同捆绑包内的引擎插件 JSON 路由。宿主认证、限制路由、停用时取消请求；不返回凭据。路由前缀由宿主按包的安装目录名拼;桌面 2.13.3 及更早按 manifest `id` 拼,安装目录名和 `id` 不一样的包在那些版本上每次调用都是 404。 |
| `ctx.tangu.openSession(id)` | 加载隐藏任务会话的真实模型/配置，再打开原生聊天；不自动开跑。 |
| `ctx.registerScopedRoutes(register)` | 路由挂到 `/extensions/<包的安装目录名>/<engineId>`(目录名以磁盘上的为准,不听包自己声明的 id)，校验本地来源、登录用户，停用时撤销。所有者用 `req.user.userId`，不要信请求体里传来的 owner。 |
| `ctx.paths.dataDir` | 宿主分配的稳定插件数据目录，与安装的代码分开。 |
| `sdk.runs.context(sessionId,userId)` | 读取该用户已有会话保存的 `sessionId/cwd/modelId/thinkingLevel/approvalMode`，缺项为 `null`。只读元数据，不读取聊天正文；会话不存在、属于其他用户或参数为空时抛错。停用、非本地引擎和远程发起的运行均拒绝。 |
| `sdk.runs.start(options)` | 创建插件拥有的隐藏 `kind=task` 会话。先保存意图，再使用固定 `requestId` 提交；结果未知时用同一 ID 重试。原生审批和提问照常生效。 |
| `runs.status/sessionRuns/events/subscribe/stop` | 都校验插件和用户所有权；`sessionRuns` 包含原生续聊，订阅在停用时清理；事件有条数上限。 |
| `runs.usage(sessionId,userId)` | token 合计与未报告运行数；外部缺少遥测时不能当作零。 |
| `runs.followupParent(options)` | 仅从子任务关联的、工具受限的总管会话续跑；固定请求 ID 防重复，仍走原生审批。 |
| `sdk.engines.list()` | 列出本机外部引擎与可用性，不证明 CLI 已登录。 |

`runs.start` 支持 `readOnly`、`toolNames` 和外部 `resumeSessionId`。工具列表只能包含所属插件的工具和显式 `ask_user`。原生只读任务使用精确的读取工具白名单，原生续聊不能自行解除。外部只读模式只接受明确适配的 Claude Code/Codex ACP 身份和能力；未知适配器拒绝。Claude 禁用内置工具与用户工具配置，受限 MCP 仍经宿主逐项审批（包括批准时修改过的参数）；Codex 使用原生 read-only 沙箱。恢复外部会话必须匹配引擎和工作目录，并要求适配器支持 session/load。申请了预授权（`preauthorizeOwnTools: true`，不论同意记录是否生效）的原生任务里，`toolNames` 列出的本插件按需工具会在开跑时直接装好，不用等模型去要；其他原生任务照旧不看这个列表。它不限制任务能用的核心工具。

### 任务预授权与插件回答审批

`runs.start({ ..., preauthorizeOwnTools: true })` 是申请，不是授权：只在这一个原生任务的主循环里，本插件自己实现、且同时声明了 `approval: 'command'` 和 `capabilities.confirmRequired` 的工具跳过逐次审批（审批模式按「自动编辑」算）。归属和声明都取实际执行的那份实现，核心或别的插件的同名工具一律不算。每个任务最多问一次：第一次走到这类工具时（哪怕这次调用 `confirmRequired` 要求确认）先出一张宿主同意卡（只能在本机界面上答，插件答不了），答完再轮到这次调用自己的确认；拒绝后这个任务不再问，照用户的审批档走；同意记录读不到或保存失败都按没同意处理。只读任务、外部引擎任务不生效，也不写进会话，后续任务不继承。插件被停用时，引擎会停掉它申请了预授权的任务。用 `runs.preauthConsent(userId)` 查（`granted` / `granted-all` / `none` / `unknown`），`runs.revokePreauthConsent(userId)` 撤回；撤回时还开着的同意卡按拒绝关掉。

`preauthorizeOwnTools: 'all'` 再多申请一级「全不问」：这个任务里，上面那些工具的 `confirmRequired` 要求确认的调用也直接执行（发送、删除、付款、输密码都不再问）。它要用户另给一次「全不问」级的同意，同意卡是另一段明说这些动作会不经询问直接做的文案，时机和规矩同上（只能本机答，插件答不了）；没拿到这一级就按标准预授权走，`confirmRequired` 照问；拒绝这张卡不影响已有的标准同意。这一级只对申请了 `'all'` 的任务生效，只申请标准的任务看到的照旧是 `granted`。`runs.revokePreauthConsent(userId, { level: 'all' })` 只撤这一级。旧引擎不认 `'all'`（整个预授权不生效）。没有专门的能力标志：旧引擎也有 `preauthConsent`，只有它答过 `granted-all` 才说明这台引擎认级别；在那之前别带 `{ level: 'all' }` 去撤，旧引擎会忽略这个参数、把标准同意一起撤掉（方向是收紧，用户要重新同意）。只认 `granted` 的旧写法要改成 `granted` 和 `granted-all` 都算同意。

### 语音通话「实时操控」

本机引擎上，插件可以经 `ctx.sdk.voice.provideLiveControl(provider)` 接手语音通话里的「实时操控」：用户在通话小窗里打开这个开关后，通话里交给 Tangu 的事改由你的 provider 起任务。整台引擎只有一个 provider（已有别的启用中的插件登记过就抛错），插件停用时自动注销。provider 要实现四个方法：`availability(userId)` 回 `ready` / `companion-off` / `unavailable`（2 秒内没答、抛错或别的值都按 `unavailable`，通话里的开关灰掉；开关打开时答话的是哪个插件就钉住哪个）；`start(task, sink)` 起这件事（这通电话已有一件在做时先确认停掉旧的再起新的），带 `runId` 返回；`stop(userId, callId)` 停掉这通电话在做的事，确认停了回 `true`（这通电话有正在做的操控任务、用户整句只说「停下」「取消」「stop」这类停止词时，引擎不等通话模型判断就直接调它；等你确认最多 10 秒，过了算没确认）；`callEnded(userId, callId)` 在挂断 / 断线时调，停掉它的事、收起你的界面。`sink.progress(line)` 回一句很短的进度（通话模型可能念出来，太密的会被丢掉；别放屏幕上的内容或审批卡的细节，它们会先于审批送到语音模型），`sink.hangUp()` 表示用户在你的原生界面上挂断了，整通电话结束。

起任务用 `runs.start({ ..., voiceGrant: task.grant })`：凭证由引擎一次性铸给你的插件，60 秒内、建出任务前有效，一张只建一个任务，挂断 / 停 / 关开关时作废，交回的 `runId` 必须是用它建的；任务不会在引擎重启后续跑，插件被停用时会被停掉；任务落在这通电话自己的会话里（审批卡、同意卡出在那里），本轮用户消息就是通话里那句话，你的 `prompt` 只作为这个任务的附加指令给模型，会话设置一个字不改。`sessionId` 只能不给或给通话的会话；`agentSlug`、`engineId`、`planMode`、`readOnly`、`resumeSessionId`、`parentSessionId` 一律拒。`toolNames`、`modelId`、`preauthorizeOwnTools` 照常（不给 `modelId` 就用这通电话所在对话的模型，没有再用 Forsion 的缺省模型）。手机 / 网页经服务端网关的通话没有这条路，开关不出现。


`confirmRequired(args, call)` 只在申请了预授权的本插件任务里、对本插件自己的实现调用，别处不调用、照用户的审批设置走。返回非空字符串就必须有人确认（字符串显示在卡上），抛错或返回其他值也按要确认处理；它压过预授权、会话「总是允许」、自定义放行规则和完全自动，无人值守 / 远程任务直接拒绝这次调用。这种卡在任务主循环里只能经插件批准（`runs.answerApproval(..., 'approve', { source: 'native-gesture' })`，只用于用户在你自己的原生界面上的真实点击或按键），宿主卡只给拒绝；子代理里的调用照样检查，但出的是普通宿主卡，插件答不了。`call.preauthorized` 用的就是引擎跳过逐次审批的同一个判断。批准后执行时 `ctx.userConfirmedCall === true`，动手前再核一次目标。

`runs.approvals(runId, userId)` 列出本插件任务里待答的审批，`canApprove` / `canReject` 和 `answerApproval` 的判断完全一致。这些方法在旧引擎上没有：先判断是否存在，没有就请用户在 Forsion 里处理审批。

## 沿用当前会话的项目与模型

渲染端从 `ctx.tangu?.agentStatus?.()?.sessionId` 取得活动会话 ID，经 `ctx.tangu.request` 交给本包引擎路由。路由必须把宿主认证的 `req.user.userId` 传给 `ctx.sdk.runs.context`，不能接受请求体里的用户 ID：

```js
// Inside a handler registered with ctx.registerScopedRoutes:
const context = await ctx.sdk.runs.context(req.body.sessionId, req.user.userId)
res.json(context)
```

旧宿主先检测 `typeof ctx.sdk.runs?.context === 'function'`。新对话草稿没有会话 ID，或返回的 `cwd` 为 `null`，应让用户选择项目，不可猜测 home 或默认工作目录。结果是保存的会话快照，不含未保存的输入栏草稿；没有值时不自动补模型、思考档或审批档，未知非空审批档按宿主规则收紧到 `readonly`。读取普通会话元数据不授予插件执行或读取该会话正文的权限；新任务仍经 `runs.start` 创建独立会话，不可把来源 ID 当成插件任务的 `sessionId`。`approvalMode` 仅供展示，不会给新任务授权；执行沿用 `runs.start` 自身的项目审批设置与原生审批。

如果要让外部来源提供推理并保留原生循环，请注册[插件模型来源](plugin-model-providers.md)，再在 `runs.start` 选择它的完整模型 ID。

## 工作区与自动化

`sdk.workspaces.prepare` 创建插件拥有的 Git worktree；`inspect(id,userId)` 返回 diff 和 revision；`merge(id,userId,revision)` 仅合并用户检查过的内容，要求干净且未变化的目标，冲突留在任务 worktree 里；`archive(id,userId)` 移动工作区并保留忽略/未跟踪文件，移动中断后可以恢复。合并和归档在源目录与目标目录取得原生任务维护锁，无法取得就拒绝。本机多个引擎进程之间不构成分布式锁。

```js
sdk.workspaces.prepare({id,userId,cwd,baseRef?,trust?})
```

`sdk.automation.save(key,input)` 只允许本地 UI 授权，使用原生触发器存储和调度历史，只能调用本插件声明 `automationSafe` 的工具；ID 固定为 `plugin:<owner>:<key>`。`remove(key)` 允许撤销本插件的触发器，包括已批准的 Stop 工具。`notify(userId,title,body)` 写入 Inbox，不转发到外部消息通道。插件负责校验触发来源、授权 nonce、错过时段与重叠运行。

## Desktop MCP

Desktop MCP 的 `plugin_tools` / `plugin_call` 只枚举和执行最终解析结果中由启用插件提供、显式声明 `capabilities.externalMcp` 的工具；还要求宿主外部 MCP 开关打开。只读工具直接执行；写工具创建原生待批 run，支持停止、修改批准参数与调用前再次校验是否撤销。不允许同名核心工具因禁用插件的声明而被间接暴露。
