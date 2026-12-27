# Tangu host APIs: ctx.tangu, ctx.desk, ctx.summary, ctx.automation

Split out of the forsion-plugin SKILL.md (1.63.0) because the model only sees the head and tail of a long tool result (capToolResult keeps 34k + 12k of anything over 48k chars). All of these are missing on non-Tangu hosts: always use optional chaining (`ctx.tangu?.`, `ctx.desk?.`, `ctx.summary?.`, `ctx.automation?.`). A 见「…」 that is not in this file points back to SKILL.md.

## 当前模型与当前 Space:ctx.tangu(2026-08-29 起)

```js
const m = ctx.tangu?.activeModel()        // {id, name} | null —— 输入栏药丸显示的那个
const sp = ctx.tangu?.activeSpace()       // 'tangu' / 'home'(主页)/ 用户 Space id | null
const off = ctx.tangu?.subscribe(() => rerender())   // 只在这两个值**真变了**时回调,不是每次 store 变更
```

```js
const models = ctx.tangu?.models?.()   // 全部对话模型(只含 llm)—— 逐模型设置用
const s = ctx.tangu?.session?.()       // {contextWindow, contextTokens, sessionTokens, effort} | null
```

- ⚠️**`ctx.tangu` 在非 Tangu 宿主上整个不存在**(纯 Amadeus 壳 / unit 设备页 / 云端)—— 一律可选链 + 降级路径。
- `session()` **拉取式**:这几个值流式回答里每帧都在动,**故意不进 `subscribe` 的变更键**(进去 = 把订阅插件按帧敲一遍)。要跟着动就自己定时拉,或"开面板那一刻读一次"。`contextWindow` 未知给 **0**、`effort` 未知给 **null** —— 别把 0/空串当档位画出来。
- **能力探测,不是权限闸**:模型名不敏感,**不用**写 manifest `capabilities`(那道双闸给 `system.activeWindow` 那类)。
- 只读。要换模型,走引擎侧 agent(通用纪律 5),别指望这里;要**开一个对话**见下「开新对话」。

### Saved project/model context: engine sdk.runs.context (2026-10-31)

For a third-party panel that reuses the current native session's project and model:

1. Read `ctx.tangu?.agentStatus?.()?.sessionId` in the renderer; a draft may have no ID.
2. Send the ID through `ctx.tangu.request(engineId, path, options)` to a route in the same bundle registered with `ctx.registerScopedRoutes`.
3. In that authenticated engine handler call `await ctx.sdk.runs.context(req.body.sessionId, req.user.userId)`. Never trust a user ID from the request body.

Feature-detect `typeof ctx.sdk.runs?.context === 'function'`. The result is exactly `{sessionId, cwd, modelId, thinkingLevel, approvalMode}`; the last four fields are nullable saved metadata. It does not read chat messages or expose the full agent config. Missing/foreign sessions and empty IDs throw. Disabled plugins, non-local engines and remotely initiated runs are denied; disabling during the lookup also rejects it. Unknown nonempty approval modes become `readonly` under the native rules.

No session ID or `cwd: null` means the user must select a project; never infer home. Unsaved composer selections are not included. Context access does not make the original session a plugin-owned task. Create a separate task via `sdk.runs.start`, without reusing the source `sessionId`; approval metadata is informational and cannot grant a new task authorization. Task creation continues to use project settings and native approvals. Full API contract: `plugin-api/tangu-agent.d.ts`; author guide: `docs/customization/plugin-tasks.en.md` in the Genesis repository.

### Agent 状态:agentStatus / subscribeAgentStatus(2026-09-19 起)

「跟着 agent 做反应」的插件(Desk 伴随形象、状态栏小宠物)用这一对:

```js
const st = ctx.tangu?.agentStatus?.()   // 省略参数 = 主区活动会话;传 null = 新对话草稿(恒 idle);传 id = 那个会话
// → { phase, sessionId, runId, tool?, toolStage?, waitingFor?, since, until?, messageId?, textChars, reasoningChars,
//     agentSlug?, agentName?, speechLevel? }
const off = ctx.tangu?.subscribeAgentStatus?.((s) => avatar.play(s.phase), /* sessionId? */)
```

| phase | 含义 |
|---|---|
| `idle` | 没在跑(草稿 / 空会话 / 用户已点停止 / done·error 的余韵过期) |
| `thinking` | 在跑,但在推理 / 等模型首帧 / LLM 重试 / 工具结果回来等下一轮 |
| `speaking` | 正在流式输出正文 |
| `tool` | 有工具在跑:`tool` = 工具名,`toolStage` = `'args'`(模型还在写参数)/ `'exec'`(执行中) |
| `waiting` | 等用户:`waitingFor` = `'approval'`(`tool` = 待批的工具名)/ `'inquiry'`(`tool` = `'ask_user'` / `'exit_plan_mode'`)。**优先级最高** |
| `done` / `error` | 刚结束 / 刚失败;带 `until`,到点自动回 `idle`(约 4s / 6s) |

- **订阅是变更过滤的**:只在 `phase / tool / toolStage / waitingFor / sessionId / agentSlug` 变了时回调,done/error 余韵到期再回调一次;
  **每个 token 不回调**(流式期间 store 每个增量都在动,裸转发 = 把你按帧敲一遍)。宿主在禁用/重载时统一退订,你自己也 dispose。
- **口型 / 说话量**:`speaking` 期间自己按帧(或 ~15Hz)拉 `agentStatus()`,对 `textChars` 做差分 + ~150ms 平滑;
  `messageId` 变了(换了一条气泡)重置基线,负增量钳 0。这是 token 速率包络,不是语音响度。
- **语音通话的真实口型(`speechLevel`,2026-10-04 起)**:会话正在语音通话时状态里多一个 `speechLevel`(0..1,模型输出的真实电平,
  ~20Hz 更新,正常说话多在 0.2–0.8,没出声 = 0)。**有这个字段就按它张嘴,别走 `textChars`**:`typeof st.speechLevel === 'number'`
  → 张嘴量 = 平滑后的 `speechLevel × 增益`(上升 ~40ms、回落 ~90ms;音节起伏已经在信号里,别再叠正弦开合)。通话相位也叠在 `phase` 上:
  模型出声 → `speaking`(压过包括 `waiting` 在内的其余相位);用户说完、模型还没开口且没有 run 在跑 → `thinking`;通话里交给 Agent 代办的
  run 照常报 `tool` / `waiting` / `speaking`(此时 `speechLevel` 是 0 —— 聊天区在出字但没有声音,嘴别动)。拉取式,不进变更过滤;
  不在通话 / 旧宿主 → 字段不存在,照旧用 `textChars`。朗读(TTS)的响度目前仍拿不到。
- 已知空档(宿主没有状态可给,别当 bug 报):按下发送到 run 真正开始之间是 `idle`(新对话的 `sessionId` 会先从 null 变成新 id);
  发送失败只有一个 toast、没有状态;委派出去的子代理子会话读出来是 `idle`。
- Desk 伴随面里**别用这两个方法**,用 `mount` 递给你的 `host.status()` / `host.onStatus()` —— 那一份绑的是这张 Desk 所属的会话
  (被钉住的分屏聊天,会话 ≠ 主区活动会话)。
- 旧宿主 / 台架假探针没有 → 方法不存在或恒 `idle`;按 idle 处理即可。

**按 run 跟状态、停掉一轮(2026-11-13 起)** —— 给「跟着某一轮 run 画进度」的插件用(例:Computer Use 的实时画面知道 helper 报来的 `runId`,但不知道它属于哪个会话):

```js
const st = ctx.tangu?.agentStatus?.({ runId })               // 当前正在跑这个 run 的会话的状态
const off = ctx.tangu?.subscribeAgentStatus?.((s) => draw(s), { runId })
const stopped = await ctx.tangu?.stop?.({ runId })           // true = 确实停了一个在跑的 run
```

- 会话参数可以是字符串 / `null` / 不传(和以前一样),也可以是 `{ sessionId?, runId? }`。对象里**有 `runId` 这个键**就按 run 找:找的是此刻**正在跑**这个 run 的会话;没有会话在跑它 → 状态是 `idle`、`runId: null`,`stop` 回 `false`。宿主**绝不**回落到主区活动会话(`{ runId: undefined }` 也算按 run 找,同样找不到)。
- 按 run 订阅时,run 出现、结束各响一次;结束那次是 `idle`(不报 `done` 余韵 —— 那一刻已经没有会话在跑它)。用「`runId` 从你的值变成 `null`」判这一轮结束。
- `stop(target?)` 和输入框的停止按钮走同一条路(引擎确认停下后才 resolve)。字符串 / 不传 = 那个会话 / 主区活动会话。会话没在跑、找不到 run、引擎没确认 → `false`。插件停用后调用一律 `false`。
- 没有对话能力的档案和旧宿主没有 `stop` → 不画停止按钮;旧宿主的 `agentStatus` 不认对象参数,先确认有 `stop` 再用 `{ runId }`(两者同一版加的)。

**这个会话归哪个 Agent(`agentSlug` / `agentName`,2026-09-20 起)** —— 给「每个 Agent 一套设置」的插件用(Live3D 让每个 Agent 有自己的形象):

- `agentSlug` = 这个会话的 Agent。没显式选过 → 用户的默认 Agent;草稿会话(`sessionId: null`)→ 新对话界面上选中的那个。**外部引擎会话**(Claude Code 等 ACP 引擎,根本没有 Tangu agent)与推导不出来时**整条不给** —— 退回通用外观,别自己编一个 slug。
- `agentName` 是展示名,名册还没拉回来 / Agent 已删时**省略**。别把 `agentSlug` 当名字画出去,用你自己的兜底文案。
- 团队(群聊)会话报的是会话**配置的** Agent,不是当前发言的成员 —— 有意做成稳定的,免得形象在成员之间忽闪。
- `agentSlug` **进**变更过滤:用户换会话的 Agent 时 `subscribeAgentStatus` 正好醒一次;改 Agent 的展示名**不会**(要新名字就自己拉一次 `agentStatus()`)。

### Agent 名册:agents(2026-09-20 起)

要做「每个 Agent 用哪个形象」这类选择器,光有当前会话不够,得要名册:

```js
const list = ctx.tangu?.agents?.() ?? []   // → [{ slug, name }, …];旧宿主给 [] —— 退化成「只认当前会话的 Agent」
```

- 是快照不是订阅:打开设置页时读一次即可。含 Muse 这类系统 Agent(与主界面「选择 Agent」条同一份名单);Agent 没有展示名时 `name` 回落成 `slug`。
- 你自己存的 per-Agent 设置一律**按 `slug`** 建索引 —— 它就是 `agentStatus().agentSlug` 会还给你的那个稳定 id。名册里查不到的 slug = Agent 被删了(或名册还没拉回来):**留着那条设置**,只是别在选择器里列出来。

### 开新对话:startChat(2026-09-19 起)

插件的某个流程需要 **agent 接手**(例:「让 Agent 帮我导入这个模型」)时,用它开一个**用户看得见**的新对话,而不是后台偷跑:

```js
const r = await ctx.tangu?.startChat?.({
  agent: 'live3d-importer',            // 你捆绑包 agents/<slug>/ 里的 slug;不给 = 用户默认 Agent
  prompt: `Import the model at ${ctx.app.workFolder()}/incoming/a.vrm …`,   // 英文:模型读的
  send: true,                          // 直接送出 —— ⚠️只对你**自家捆绑包**的 Agent 生效
  folder: ctx.app.workFolder(),        // 库相对路径 → 新会话的工作目录(可选)
})
if (!r) copyToClipboard(prompt)        // 旧宿主 / 非 Tangu 宿主:没有这个方法,自己退化
else if (!r.ok) ctx.notify(r.error)    // 'unknown agent: x' / 'send failed' / 'prompt is required' …
```

- 宿主做的事 = 用户点「新对话」同一套:离开主页 Space → 主区聊天清成空白草稿 → 选 Agent → 打开聊天 → 送出或预填。
  `send:true` 成功时返回新会话 `sessionId`;**预填**(`send` 为假,或被降级)返回 `{ ok:true }` 不带 `sessionId`,由用户按回车。
- **`send:true` 只放行本插件捆绑包真正播种的 Agent**;别家 Agent / 不指定 Agent 一律**静默降级为预填** —— 插件不能替用户花
  别人 Agent 的 token、开别人的 host 工具。判据 = 清单里有(`agents/<slug>/config.toml`)**且**引擎当初是从你这个包播种的它
  (新播种时引擎写 `agents/<slug>/.bundle-origin` = 你的插件目录名)。⚠️**撞名拿不到直发权**:同 slug 在装你之前就已存在
  (用户自建的、默认 `xyra`、`muse`、别家插件先播的)时引擎永不覆盖,那个 Agent 不是你的 → 只预填。slug 起得独特些
  (带上插件名前缀,如 `live3d-importer`);非本机桌面宿主(web / 移动端)问不到播种标记,一律预填。
- 在线库（`ctx.app.vaultKind === 'online'`）的 `ctx.app.hostPath()` 回 `null`；向本机工具传工作目录时只用实际的路径能力。
- `folder` 是**库相对**路径,宿主经与 `ctx.app.hostPath` 同一个函数解析成本机绝对路径;没有库 / 引擎不在本机
  (云端、web)/ 路径带 `..`、以 `/` 开头、带盘符 → **忽略**(用默认工作区),不报错。目录首写即现 —— 先把文件
  `writeBytes` 进去再开对话。工作区内的写入不会触发「工作区外写入」的升级审批(仍按用户自己的审批档)。
- Agent 名册里没有这个 slug 时,宿主会先刷一次名册再等最多 3s(插件刚装、捆绑 Agent 刚播种进引擎的情况),仍没有才回
  `unknown agent`。提示词上限 20000 字符,超了直接拒(不截断)。
- **带图片:`images`(2026-12-24 起,先看 `ctx.tangu.chatImages`)**:`[{ bytes: Uint8Array, name?, mime? }]`,PNG / JPEG / WebP / GIF,最多 8 张、每张 20 MB,有一张不合格整次拒绝。
  图片落在输入框里等用户发,`prompt` 可以是空串;带了图就一律是草稿,`send` 不生效。同一版起,在 Mini 小窗里调 `startChat` 会把草稿开在主窗。
- **别在 `setup` 里调**,只在用户点了按钮之后调 —— 它会切走用户当前的主区聊天。

### 把对话挂进自己的视图:mountChat(2026-10-04 起)

`startChat` 是把用户**送去**主区聊天。你的 Space 自己就需要一个常驻对话时(创作类工作台右栏那种:边看作品边让 Agent 改,
生成的东西直接落进项目文件夹),把宿主的原生对话**挂进你自己的视图**:

```js
let chat = null
ctx.registerView({ id: 'chat', title: 'Chat', mount(el) {
  el.style.height = '100%'                        // 对话撑满容器,容器得有确定的高度
  chat = ctx.tangu?.mountChat?.(el, {
    agent: 'my-director',                         // 名册里有就行;不给 = 用户默认 Agent
    folder: 'Video/My film',                      // 库相对路径 → 这条会话的工作目录(可选)
    title: 'My film',                             // 只在新建会话时用(可选)
  })
  if (!chat) { el.textContent = 'Chat needs a newer Forsion'; return }   // 旧宿主:没有这个方法,退回 startChat
  return () => { chat.dispose(); chat = null }
} })
ctx.openView('chat', { location: 'right' })

// 别处(时间线的右键菜单之类):把选中的东西引用进对话,由用户接着打字提问
chat?.quote('Scene "intro" · <h1 data-in="0.4" data-fx="rise">Hello</h1>')
// 一键任务:先把对话揭到前台,再把一句请求放进输入框,回车由用户按
ctx.openView('chat', { location: 'right' }); chat?.prefill('Write an original score for this video.')
```

- 挂进去的是**同一个**对话:输入框、模型 / 思考档、消息流、工具展示、审批都是原生的,只是固定在一条会话上(不跟随主区)。
- **会话**:一个(插件, `folder`, `mode`)一条,宿主记在本机。下次挂载先问引擎它还在不在 —— 在就接回(历史照常在);用户把它删了 / 归档了
  就新开一条;换了 `folder` 或 `mode` 就是另一条。它是一条普通会话,主区的会话列表里也看得到(用户想重新开始:在那里删掉它)。
- **`folder`**:库相对,宿主解析并钳在库内(与 `ctx.app.hostPath` 同一个函数)。给了它,会话在本机执行、相对路径都落在这个
  文件夹里 —— `generate_image` 写进 `<folder>/generated/`,Agent 改的就是你的项目文件。宿主**等后端就绪后才解析**,所以应用
  刚启动、桌面配置和笔记库还没回来时就挂载也没问题(别自己拿 `hostPath` 抢先判断,那一刻它可能还是 null)。
  ⚠️与 `startChat` 不同:给了 `folder` 却落不到本机路径(没有库 / 引擎不在本机 / 路径越界)→ `ready` 给 `ok:false`,
  **不会悄悄退成沙箱对话** —— 常驻对话接错目录比开不了更糟。不给 `folder` 才是不带工作目录的沙箱对话。
- **永不替用户送出**,回车由用户按。句柄给两条路:`quote(text)` 挂成输入框上方的引用条(不动草稿,适合「引用这个元素再提问」);
  `prefill(text)` 接在输入框草稿后面并聚焦(适合一键任务,同 Image Studio)。两条在对话还没接上时调用都不丢;
  `prefill` 在你的视图还压在后台标签里时也照样落进输入框,连调几次按先后都接上;想让用户马上看见,先 `ctx.openView`
  把视图揭到前台。都只有文字,没有附件。
  所以 `agent` 不要求是你捆绑的(与 `startChat` 的预填档同一口径)。
- `ready` → `{ ok:true, sessionId }`;后端没连上 / `unknown agent` / 建会话失败 → `{ ok:false, error }`,不抛,界面上自带「重试」。
  拿到的 `sessionId` 可以喂给 `agentStatus(sessionId)` / `subscribeAgentStatus(cb, sessionId)`,跟着这条对话的状态做反应。
- **已知限制**:同一个(插件, `folder`, `mode`)同一时刻只挂一处 —— 挂两处是同一条会话的两个输入框,`prefill` 落到先接走的那个;
  `quote` 走的是全应用共用的一个引用位,连着引用两次只留后一次。
- **定死在自己的一个模式上**(2026-12-27 起,先判 `ctx.tangu.chatModeLock === true`):`mountChat(el, { mode: '短名', onSession })`,
  句柄多一个 `renew()`(原地另开一条)。旧宿主不认 `mode`、会挂上带全部工具的普通对话,所以没有这个标记时用 `startChatMode`。见 chat-modes.md。
- 视图卸载时自己 `dispose()`;插件被禁用 / 重载时宿主统一卸掉,旧句柄的 `quote` / `prefill` 不再生效。
  `dispose()` 之后 `el` 立刻还给你(宿主只动自己挂进去的那一层,见「dispose 契约」):换一个 `folder` 时先 `dispose()`,再在同一个 `el` 上挂新的即可。
  **只在有对话能力的宿主上存在**:`ctx.tangu?.mountChat`,缺席时退回 `startChat`。

### 把引文交给侧栏对话:askInChat(2026-11-15 起)

「问 Tangu」类入口(划线、批注卡)先走这条,别自己开一个对话面板:

```js
const ok = ctx.tangu?.askInChat?.(`${text}\n— [[${path}#page=${page}|${label}]]`)
if (!ok) { /* 这个窗口没有侧栏对话:退回 file.extendView + mountChat,或复制到剪贴板 */ }
```

- 引文挂进**原生侧栏对话**(笔记划线「问 Tangu」那一个)的输入框上方并揭开右栏;不发送、不动草稿。
- 回 `false`:独立窗 / Mini / 浮窗、没有对话能力的宿主、空引文。插件被禁用后同样回 `false`。
- 宿主的划线条(`ui.mountSelectionBar`)不传 `ask` 时,缺省的「问 Tangu」走的就是这条。

### 新对话输入区:mountComposer(2026-10-18 起)

要一个「在这里打字、按发送就去 Tangu 开新对话」的输入区(主页就是这么用的),别自己拼 `mountChatBox` + `startChat`:
那样没有附件、模式、项目栏、运行位置、额外文件夹、Agent 条、语音、通话和技能。`mountComposer` 挂的就是这一整块。

```js
const box = ctx.tangu?.mountComposer?.(el, {
  onFocusChange: (focused) => root.classList.toggle('typing', focused),   // 输入区连同它的菜单拿到 / 失去焦点
  beforeSend: () => playLeaveAnimation(),   // 宿主发送前先等它;回 false = 这次不发
  call: true,                               // 要通话按钮(只在挂载时所在的 Space 是当前 Space 时画)
})
// 句柄:box.focus() / box.startVoice()(在点击处理里同步调,麦克风权限只认用户那一下)/ box.draft()(只读)/ box.prefill?.(text) / box.dispose()
```

- **发送归宿主**:用户按发送 → 宿主建新会话、切到 Tangu、发出去。插件改不了要发的内容(`draft()` 只读);和 `ui.mountChatBox` 正好相反(那个草稿和提交都归插件)。
- `beforeSend` 抛错、超过 2 秒、或者插件这时被停用 / 视图被卸,宿主**照样发**:用户按下的那一下不能因为动画丢掉(它是放动效用的,别在里面弹确认框)。发送和开通话共用一把锁,同一时刻只放一次,动效没放完又按 = 不动。
- 没有 Tangu Space 的宿主(单品档案)上按发送不动;没有对话能力的宿主 / 旧宿主上整个缺席:`ctx.tangu?.mountComposer`。
- `prefill?(text)`(2026-11-09 起):往输入框里填一句并聚焦;只在输入框空着时填,写了一半的草稿原样留着,回车由用户按。旧宿主没有 → `box.prefill?.(…)`。
- `dispose()` 之后 `el` 立刻还给你;插件被禁用 / 重载时宿主统一卸掉。

### 代填通道凭据:connectChannel(2026-10-31 起)

`ctx.tangu.connectChannel?.(kind, fields, { modelId })` 给**本包捆绑的引擎插件**注册的通道存凭据并连接,回 `{ ok: true, accountId, label, sessionId, pairing?: { code: string, expiresAt: number } }` 或 `{ ok: false, error }`，不抛。`fields` 只收通道 `fields` 声明过的键。只在有本机引擎的桌面上有,先判存在;别的插件的通道一律拒绝,判定在宿主。

单联系人通道每次连接都会新建会话并换码。收到 `pairing` 时，只在本机显示 6 位数字字符串 `code`，保留开头的零。提示用户 10 分钟内把数字单独私聊发给机器人，别发到群里。`expiresAt` 是到期时的 Unix 毫秒时间戳。驱动将消息原样交给引擎，不存储、记录或转发配对码。引擎负责核对和回复，配对消息不进入会话。旧宿主、旧引擎和 `multiPeer` 通道不返回 `pairing`。`multiPeer` 重复连接保留已有联系人和会话。

## 正文 AI:ctx.tangu.complete 与 registerSelectionAction(2026-09-28 起)

**别再直连 `POST /agent/runs` 做「改写这段」**:那是 Agent 的 run(带工具、落会话、slash 结果还有 8192 字符上限),又重又会
在用户的会话列表里留痕。正式接口是一次性补全(引擎 `POST /agent/inline`:**无工具、不落库、不进任何会话**):

```js
const r = await ctx.tangu?.complete?.({
  prompt: 'Turn this into a checklist',   // 给模型的指令(英文最稳;模型读的)
  selection: cx.markdown,                 // 可选:要处理的正文(按数据对待,不当指令)
  before, after,                          // 可选:前后文
  signal: ac.signal,                      // 可选:取消
  onDelta: (d) => preview.append(d),      // 可选:流式增量
})                                        // → { text } —— 待插入的 markdown;旧宿主 / 非 Tangu 宿主没有这个方法
```

写进笔记**必须经用户确认**:把「拿结果」包进 `registerSelectionAction`,宿主替你开预览面板(与内置的「润色 / 翻译…」同一块),
用户点「替换 / 插入下方」才写,Esc / 丢弃 = 一个字不动。入口在选中文字后那一条的「⋯ → 插件」,`placement: 'bar'` 可以要条上的位置(2026-11-21 起;桌面 2.13.3 及更早在「AI ▾ → 插件」);
想让它在聊天或别的视图里也出现、按视图过滤、带图标,见上「Selection bar」:

```js
ctx.registerSelectionAction({
  id: 'checklist',
  title: ctx.getLocale?.() === 'en' ? 'To checklist' : '转成清单',
  run: async (cx) => (await ctx.tangu.complete({ prompt: 'Turn this into a markdown checklist', selection: cx.markdown })).text,
})
```

- `cx` = `{ text, markdown, pagePath }`:选区纯文本、选区的 markdown(保留加粗 / 链接 / 列表符)、笔记库相对路径
  (`pagePath` 只有笔记里有;新宿主另给 `view` / `editable` / `source` / `signal` / `onDelta`)。
- `run` 返回 `''` = 什么都不提议;返回值按 slash `run` 同一套校验(必须是字符串、不许控制字符)。
- 模型缺省 = 主区聊天当前用的那个;额度与用量照主聊天口径扣、记。插件被停用时在飞的 `complete` 会被中止并 reject。
- 笔记里宿主做不了正文 AI(探针没有 `complete`)时「AI ▾」「翻译」「⋯」都不出现,你的项也不会出现。

### 朗读:ctx.tts(2026-11-21 起)

用用户在「设置 → 模型 → 语音」里选的朗读模型 / 音色 / 语速念一段。和 `ctx.tangu` 同一道门:非 Tangu 宿主、旧宿主整个没有 → `ctx.tts?.`。

```js
const tts = ctx.tts
if (tts?.available()) {
  try { await tts.speak(text, { signal: ac.signal }) }      // 念完 / 被停 / 被别的顶掉时兑现
  catch (e) { if (e.message !== 'tts_no_model') showError(e) }   // tts_no_model:宿主自己出「去设置」提示
}
tts?.stop()                                                  // 只停你自己起的那段
```

- 全应用**一个**播放器,和聊天朗读、划线条「朗读」共用:新的 `speak` 顶掉正在放的那段(被顶掉的那次兑现,不 reject)。
- 没配朗读模型 reject `Error('tts_no_model')`,宿主同时弹一条「还没选朗读模型 · 去设置」;这个宿主配不了朗读(网页端)reject `Error('tts_unavailable')`。**不回落系统声音。**
- markdown 剥成纯文本(代码块跳过),上限 4000 字;合成走宿主的模型和额度,插件拿不到密钥。
- `stop()` 只停你起的那段,别人(聊天朗读)在放的不碰;插件停用 / 重载时宿主中止你在飞的合成、停掉你在放的那段。停用 / 重载之后旧 `ctx` 上的 `stop()` 什么都不做,停不到新一代起的那段。`signal` 只收真的 `AbortSignal`,别的直接拒。
- 划线条结果卡里的小喇叭不用自己画:`registerSelectionAction({ card: { speak: true } })`(见 host-ui-mounts「Selection bar」)。

### 翻译:ctx.tangu.translate(2026-10-13 起)

逐句翻译、批量翻译这类**量大**的活别用 `complete`:那条恒用主区聊天当前的模型(往往是最贵的一档)。`translate` 走同一条
一次性通道,但模型取用户在「设置 → 模型 → 翻译」里选的那个;没选时目录里有机器翻译模型就用它,都没有才跟聊天模型
(桌面 2.13.3 及更早:没选就跟聊天模型):

```js
const tr = ctx.tangu?.translate
  ? (text) => ctx.tangu.translate({ text, language: 'Simplified Chinese', before: prev, signal })   // → { text } = 译文本身
  : (text) => ctx.tangu.complete({ prompt: 'Translate the text in <selection> into Simplified Chinese. Output only the translation.', selection: text })
```

- `language` 是写给模型看的目标语言(自由文本,英文名最稳);`before` 是原文前面的一段上下文,只供消歧、不翻。
- **只做翻译**:返回的就是译文,不会顺带改错字、不会按你的格式回话。要这些请另外用 `complete` 自己写指令(隔一段做一次,别逐句做)。
- 引擎每个用户同时最多 3 个一次性请求(`complete` + `translate` 合计),超出回 429。自己排队,并发开 2 就够。
- 旧宿主没有这个方法,先特性探测再退回 `complete`(上面的写法);不要为它抬 `minAppVersion`。
- 额度与用量按所用模型照常扣、记;插件被停用时在飞的请求被中止并 reject。
- **划线动作的 `run` 里**(2026-11-22 起):把 `cx.signal` 原样当 `signal` 传(`translate` / `complete` 都行),结果卡头就会像内置翻译
  那样写明是哪个模型出的(这次 run 里先调用的那个)。自己另建 AbortController 就对不上这次 run。选区周边(笔记前后文、页面说明)
  只补进宿主核心翻译插件 `translation` 的 `translate` 请求,别的插件不补(模型可能把没选中的原文回给插件)。

### 行内补全:ctx.tangu.fim(2026-10-26 起)

边打字边给灰字建议(ghost text)这类**按光标补中间**的活用 `fim`:光标前后的正文原样交给**补全模型**(FIM,fill-in-the-middle),
没有提示词、没有指令,比 `complete` 快、便宜,也不会回一段「好的,以下是……」。模型取用户在「设置 → 模型 → 补全」选的那个,
没选就用账号里第一个补全模型:

```js
let fimOff = false                                     // 本次会话里 fim 不可用过一次就别再试
async function suggest(before, after, signal) {
  if (ctx.tangu?.fim && !fimOff) {
    try {
      return (await ctx.tangu.fim({ before, after, maxTokens: 64, stop: ['\n\n'], signal })).text   // 模型原文,别 trim
    } catch (e) {
      if (e?.message !== 'fim_unavailable') throw e
      fimOff = true
    }
  }
  return (await ctx.tangu.complete({ prompt: 'Continue the text at the cursor. Output only the continuation.', before, after, signal })).text
}
```

- `before` = 光标前的正文(引擎只留最后 16k 字符),`after` = 光标后的(只留前 8k);至少一个非空。空白、缩进、换行都是补全的依据,**别 trim**。
- 返回 `{ text, model }`:`text` 是模型原文(不 trim、不剥围栏),`model` = 实际用的 `{ id, name }`。`modelId` 可点名本次用哪个(不改槽)。
- `maxTokens` 夹到 1..512(缺省 64);`stop` 最多 4 个、每个 ≤32 字符。行内补全一般 32–64 就够。
- 账号里没有补全模型、选的模型做不了 FIM、引擎 / 云端太老 → reject `Error('fim_unavailable')`。这时退回 `complete`,并**记住整场会话别再试**
- 云端目录这次没拉到 → reject `Error('fim_catalog_unreachable')`:临时错误,**别**据此落回 complete,下次照常试 `fim`。
  (上面的 `fimOff`),否则每敲一个键都白打一次。
- 和 `complete` / `translate` 合计每个用户同时最多 3 个请求(超出 429):每次按键先 `abort` 上一次的 `signal`,停顿一会儿(200–400ms)再发。
- 额度与用量按所用模型照常扣、记;插件被停用时在飞的请求被中止并 reject。旧宿主 / 非 Tangu 宿主没有:`ctx.tangu?.fim`,不要为它抬 `minAppVersion`。

### 按文字搜图:ctx.tangu.searchImages(2026-12-25 起)

```js
if (ctx.tangu?.searchImages) {
  try {
    const images = await ctx.tangu.searchImages({ query: 'red panda in a tree', count: 4, signal })
    for (const p of images) { /* p.dataUrl 直接当 <img src>;旁边标 p.site || p.pageUrl */ }
  } catch (e) {
    if (e?.message !== 'image_search_unavailable') throw e   // 没有能搜图的源:换别的办法,别反复试
  }
}
```

- 返回 0–8 张(`count` 缺省 4),按相关度排:`{ name, mime, dataUrl, title, pageUrl, site?, alt? }`。图已由宿主取回并核过格式,单张不超过 1.5 MB、一次合计不超过 6 MB;要留着用就自己存字节。
- `title` / `alt` 是网页写的,当纯文本显示,不拼进 HTML。展示时标出来源网页;图片归原作者,别对用户说可以随便用。
- 每次搜索都计费(用户自己的 DeepSeek 搜索 Key,或 Forsion 云端的),别在渲染循环或每次按键时调。每个用户同时最多 2 个请求(超出 429)。
- 插件被停用时在飞的请求被中止并 reject。旧宿主 / 非 Tangu 宿主没有这个方法,不要为它抬 `minAppVersion`。

## Agent Desk 伴随面:ctx.desk(2026-09-19 起)

往 Tangu 聊天右侧的 **Agent Desk**(右栏那张卡片 + 展开后的侧板)里挂一块自绘区域,典型用法是会跟着 agent 状态做反应的 3D 形象:

```js
const h = ctx.desk?.registerCompanion({
  id: 'avatar',                          // 宿主拼成 plugin:<pluginId>:avatar
  mode: 'idle',                          // 'idle' | 'always',见下表;之后可 h.update({ mode }) 就地切,不重挂
  mount(el, host) {                      // el 已撑满可用区域、position:relative;返回卸载函数
    // host.surface: 'desk-card'(卡片,只读预览)| 'desk-panel'(展开侧板,可交互)
    // host.sessionId(): 这张 Desk 的会话;新对话草稿 = null。首条消息发出(null → 真 id)与切会话都**不重挂**
    // host.status() / host.onStatus(cb): 这张 Desk 所属会话的 agent 状态(同 ctx.tangu.agentStatus 的形状与变更过滤)
    const off = host.onStatus((s) => avatar.play(s.phase))
    return () => { off(); avatar.detach() }
  },
})
// 设置页切模式:h?.update({ mode: 'always' });撤下:h?.dispose()。禁用/重载时宿主统一收。
```

| 模式 | 卡片 | 展开侧板 | Desk 的文件展示 |
|---|---|---|---|
| `idle` | Desk **没有任何展示条目**时(草稿 / 空会话 / 清空后)显示伴随面;agent 一往 Desk 上放东西就让位,卡片与侧板头部出现「清空 Desk」把它请回来 | 照旧显示文件 | 照旧 |
| `always` | 永远只显示伴随面 | 只显示伴随面 | **整体停用**:`desk_present` / 编辑自动上台 / 直播格不再落状态,聊天里点引用、概览里点「正在编辑」一律走新标签页 |

- **同一时刻只有一个生效者**:最后注册的那个(栈顶),它 `dispose` 后退回前一个。用户在设置里关掉了 Agent Desk 时伴随面也不出现(注册照常成功)。
- 伴随面在场时(`always` 下,以及 idle 模式 Desk 为空)agent 的 `desk_screenshot` **照截你画出来的形象**,工具结果会写明「这是插件伴随面 `plugin:<你的 id>:<id>`,不是你放上来的内容」—— 所以别画会被误读成「agent 的产出」的东西(比如仿文件预览)。想让 agent 判读形象,在你的技能里写明它能 `load_tools(["desk_screenshot"])` 自己看。
- ⚠️**两个挂载点、可能同时多份**:卡片与侧板是两次独立的 `mount`,收起/展开在两者间切换;主区、右侧 chat-panel、分屏钉住的
  会话各有一张卡片。重资源(解析好的模型、贴图)**缓存在模块级**,每次 mount 只建自己的 renderer;卸载时
  `renderer.dispose()` + `renderer.forceContextLoss()` —— Chromium 同时存活的 WebGL 上下文上限约 16 个。
- **卡片正文是 `zoom: 0.75` + `pointer-events: none`**:卡片里收不到任何指针事件(点正文 = 展开侧板),旋转视角 / 戳模型这类交互只能
  放在 `desk-panel`。卡片宽约 280px、正文高 380px(2026-10-25 起 Desk 是摘要栏栈里的一张卡,原来是「聊天列高的一半」),底部圆角裁切。
- **卡片可以被用户收起**(2026-10-25 起):收起时 `desk-card` 挂载点**卸载**,再展开重挂 —— 和换会话、换面板一样,别假设卡片一直挂着。
- **WebGL 尺寸(zoom 下最容易错)**:canvas 的 CSS 保持 `width/height:100%`,绘图缓冲按**视觉尺寸**设:
  `renderer.setPixelRatio(devicePixelRatio); renderer.setSize(rect.width, rect.height, false)`,`rect = el.getBoundingClientRect()`。
  ⚠️第三个参数 **必须 `false`**:three 默认会把 278 这种视觉像素写回 style,在 zoom 0.75 里只铺满约 75%;用 `clientWidth`
  (局部像素 371)能铺满但多渲染约 1.33 倍像素。别信 ResizeObserver 的 `devicePixelContentBoxSize`(zoom 下给错值)。
- **resize 合并到 rAF**:侧板有 0.45s 的宽度过渡,拖宽把手逐帧改尺寸。指针换 NDC 一律用 `getBoundingClientRect()` 的比例(对 zoom 免疫),
  别把 `offsetX` 局部像素和视口 `clientX` 混用。
- **隐身但仍挂载**:聊天列窄于 760px 时卡片 `display:none`,组件却还在 —— canvas 变 0×0 而 rAF 照跑。尺寸为 0 / IntersectionObserver
  不相交 / `document.hidden` 时暂停渲染循环;`prefers-reduced-motion` 下减弱待机动画。
- 贴图 / glTF 的 CSP 注意事项见下「库内二进制资源」。

## 摘要栏插件卡:ctx.summary(2026-10-25 起)

Tangu 的**摘要栏**是一叠卡片(2.15.1 之后住在右侧栏的「概览」标签里,之前叠在聊天右侧):进度、后台(后台进程)、产物、来源、工作范围、Agent Desk。插件可以加一张卡,和内置卡同一个栈 ——
用户能拖动排序(鼠标停在卡头上,计数那一格换成拖动把手,按住卡头拖;右键卡头有「移到最上 / 最下 / 恢复默认」),顺序由宿主按卡片记住。
插件卡按注册顺序排在 Agent Desk 前面。**开合跟着内容走(2026-10-29 起)**:`count` 变大 = 来了新东西,卡自己展开;用户手动开 / 收只管到这一轮对话结束,
不落盘;车道放不下时宿主先收掉最久没来新东西的卡,只剩一张还放不下就缩它的正文封顶。

```js
const h = ctx.summary?.registerCard({
  id: 'today',                               // 宿主拼成 plugin:<pluginId>:today,顺序按它记
  title: { zh: '今天', en: 'Today' },        // 跟随界面语言;也可以给一个字符串
  defaultCollapsed: false,                   // 没有新内容时收不收(切到会话、或卡在 Agent 没跑时出现);count 变大照样自动展开;缺省展开
  mount(el, host) {                          // 每个会话的摘要栏各挂一份,返回卸载函数
    // host.sessionId: 这份挂在哪个会话(恒定:换会话 = 卸载重挂);host.cwd: 会话默认目录或 null
    // host.update({ count, hidden }): 只改这一份 —— 卡头计数(null = 不显示)、hidden = 先不画这张卡(仍挂着,之后可再亮出)
    const render = (events) => { el.replaceChildren(...events.map(rowOf)); host.update({ count: events.length, hidden: !events.length }) }
    const off = subscribeToday(render)
    return () => off()
  },
})
// 撤卡:h?.dispose()。禁用 / 重载时宿主统一收。
```

- **只在桌面 Tangu 上存在**(同 `ctx.desk`):web / 移动端 / 纯 Amadeus 壳整个没有 `ctx.summary`,一律可选链。
- **挂载次数**:概览只跟主区前台那一格对话,同一时刻一份;侧栏里的对话(chat-panel)、Mini 窗、子会话面板不挂;换会话、换主区前台那格都卸载重挂。新对话草稿(还没有会话)不挂插件卡。
- **想让卡在有新内容时自己展开,就让 `count` 跟着条数走**:宿主只看「比上一次多」,数字变小不会收起卡。没有计数的卡只按 `defaultCollapsed`。
- **正文高度上限 240px**(车道放不下时宿主会再缩短,最低约 90px),超出宿主内滚,底部自动渐隐;宽约 252px(卡宽 280 减内边距)。别在正文里再套一层滚动。
- **没内容就藏起来**:`host.update({ hidden: true })` 不画这张卡(栈里不留空位),有内容了再 `hidden: false`。不要靠渲染空 div 让卡片「消失」。
- 概览不在右侧栏前台、或右侧栏收起时,卡可能卸载、也可能只是藏着(仍挂着)—— 别在不可见时跑重活(`IntersectionObserver` 判)。
- 正文是普通 DOM:用宿主的 CSS 变量(`--text` / `--text-muted` / `--ui-font-meta` …),行样式可以借 `.t2-tsum-row`(图标 + 文字的一行)。

## 自动化规则播种:ctx.automation(2026-09-02 起)

插件给一批**多维表触发**(`db_changed`)的规则,宿主幂等 upsert 到引擎(`POST /agent/special/muse/triggers`),
每次 `setup` 重放即可 —— 同 `key` = 同一条规则(更新),不会越种越多。

```js
// setup 里:别 await —— ensure 会等后端与库就绪(最多 60s),阻塞 setup 等于把整个插件挂住
void ctx.automation?.ensure([
  {
    key: 'out-added',                       // [a-z0-9-]+;宿主拼成 plugin:<pluginId>:out-added
    desc: '出库新增 → 扣库存',
    cond_type: 'db_changed',
    path: `${ctx.app.workFolder()}/出库记录.db`,   // 库相对路径,**自己拼** workFolder,宿主不替你前缀
    event: 'row_added',                     // 或 'cell_changed' + column_id(+ equals)
    where: [{ column: '配件', op: 'notempty' }],   // 可选,≤10 条,与 equals AND;op: eq/ne/empty/notempty
    actions: [                              // 只许 notify / db_row_add / db_row_edit(agent_run / tool_call 该条被拒)
      { type: 'db_row_edit', path: `${ctx.app.workFolder()}/库存表.db`, rowFrom: '配件',
        cells: { 数量: '{{= {target.数量} - {row.出库数量} }}' } },
    ],
    // cooldown_hours 可省略:纯动作链缺省 0(链式规则需要);要冷却就显式给
  },
]).then(({ ok, errors }) => { if (!ok) console.warn('[pc-erp] automation', errors) })
```

- **返回** `{ ok, errors }`,永不抛。单条坏规则(key 形态 / path 不是库内 .db / where 超限 / actions 含 agent_run|tool_call /
  `skipIfEmpty` 不在 cells 键里)只拒那一条,其余照发;**没开库(等 60s 仍没有)→ 整批不发**,errors 里是 `No vault is open`;
  后端没起来(托管后端启动中)→ 整批不发。**失败的 ensure 宿主会自动重放**:后端下次从「未就绪」翻到「就绪」
  (托管引擎起来 / 重连 / 换 token 后重新连通)时,对上次失败且插件仍启用的规则集原样再发一次(同插件两次重放至少隔
  30s,最多 3 次);成功过的不重发。插件不必自己盯后端状态重试。
- `vault` 由宿主绑**当前库**,规则只在那个库里触发;`path` 归一与引擎同口径(反斜杠→正斜杠、去首尾斜杠与空段),
  拼法要稳定 —— path 一变引擎就认为条件变了、重新播种游标,期间新增的行不再触发。
- **恒 `enabled:true`**:用户在自动化面板里单独关掉你的某条规则,下次插件重载 ensure 会把它开回来;要"可关"就把开关做成自己的设置项、按设置项决定发不发。
- 用户**禁用或卸载插件** → 宿主把 `plugin:<id>:` 前缀的规则全部 `enabled=false`(不删;引擎不在时下次启动补上);再启用 / 恢复 / 重装时 setup 里的 ensure 置回 true,所以 ensure 要放在 setup 里,引擎重新播种游标(停用期间加的行**不会**一次性爆发)。
- 聊天里的 agent 经 `manage_automation` **不能改/删** `plugin:` 前缀的规则;用户能在自动化 Space 里看、编辑(构建器认得 where / rowFrom / match / skipIfEmpty)。
- 动作字段速查:`db_row_add.skipIfEmpty`(cells 的一个键,展开为空则跳过本步);`db_row_edit` 目标行 `rowId` > `rowFrom`(触发行的关联列,多值逐行)> `match {column, value}`(目标表全部命中行)> 触发行;
  单元格值支持 `{{row.X}}` / `{{target.X}}` / `{{= 算术 }}`。形状正典 = `desktop/frontend/src/types.ts` 的 `MuseTriggerUpsert` / `AutomationActionSpec`。

## 随包自动化模板:`automations/<key>.json`(2026-12-18 起,引擎侧)

`ensure` 是插件代码替用户种、恒开着的规则;模板是**给用户挑的**:插件包里放几份写好的规则,用户开启才生效,缺省全关
(开关放在插件设置里,桌面端入口随后续版本上线;引擎这一侧已经认得)。UI 插件和引擎插件都认,放在插件目录
(UI 插件 = 包根)下的 `automations/`,一个文件一条,文件名就是 key。拓展包(manifest 写了 `extends` 的)里的模板不认,
放进主插件包。下面是 `automations/new-order.json`(文件里只能是纯 JSON,不能带注释):

```json
{
  "formatVersion": 1,
  "name": { "zh": "新订单提醒", "en": "Remind me of new orders" },
  "description": { "zh": "订单表新增一行时提醒", "en": "Notify when a row is added to the order table" },
  "params": [
    { "key": "table", "type": "db", "name": { "zh": "订单表", "en": "Order table" } },
    { "key": "perDay", "type": "number", "name": { "zh": "每天至多", "en": "At most per day" }, "default": 20 }
  ],
  "rule": {
    "cond_type": "db_changed",
    "path": "{{param.table}}",
    "event": "row_added",
    "max_per_day": "{{param.perDay}}",
    "actions": [{ "type": "notify", "title": "新订单", "body": "{{row.客户}}:{{row.数量}} 件" }]
  }
}
```

- **格式**:`key` 匹配 `^[a-z0-9][a-z0-9-]{0,62}$`;每个插件至多 16 份,单个文件 ≤32 KB;`name` 中英都要有、一行 ≤60 字,
  `description` 可省、≤200 字;`rule` 就是 `POST /agent/special/muse/triggers` 的规则字段(不写 `desc` / `enabled` / `observe`,
  宿主拿当前语言的 `name` 当描述;用户不开启就没有这条规则,开启时建出来就是开着的)。`params` 写了就必须是数组。
  坏文件**照样列出来并写明原因**,不影响别的模板和已经开出来的规则;16 份的名额只数有效模板。
- **参数位**:`params` 至多 8 个,`key` 匹配 `^[a-zA-Z][a-zA-Z0-9_]{0,31}$`,`type` 取 `db` / `file` / `folder` / `number` /
  `text` / `agent`,`default` 可省。`{{param.<key>}}` 只在字符串值里替换,整串就是一个 `number` 参数时替换成数字;
  别的 `{{…}}`(`{{row.X}}`、`{{= … }}`)原样留给引擎。用了没声明的参数 = 模板无效;`cond_type`、`agent_slug`、
  `actions[].type` 不能用参数(定规则形状和权限的字段要写死)。代入后哪个字段超长就开不了,不会悄悄截断。
  `db` 参数要填库里的 `.db` 表,建出来的规则记住开启时的库,换库不改绑。
- **动作边界**:`tool_call` 只能调**本插件自己**声明了 `automationSafe` 的工具(UI 插件 = 同一包里的引擎插件的工具;
  同 id 的另一个独立引擎插件不算),运行时解析到的工具不归这个插件就不调、并把规则关掉。
  含 `agent_run` / `send_message` 或指定 `agent_slug` 的模板,开启时只交回规则草稿,用户看过后存成一条普通规则(`w-` 开头的 id),
  模板来源只作记录,不给任何额外权限;`plugin:` 开头的 id 一律不许带这三样。
- **开出来的规则**:不用人看的模板建出 `plugin:<插件 id>:<key>`(和 `ensure` 共用命名空间,key 别撞:被代码规则占着的 key 开不了模板)。
  一份模板只有一条实例。插件升级改了模板,用户没动过的实例在引擎启动和打开设置时自动换成新版(按开启时的库重建,
  没开库就先不换);**用户改过(edited)的一项不盖**,只提示「有新版」,由用户自己点「恢复模板」。新版加了参数、参数换了类型、
  参数对不上、要人看过、变无效、监听列预检不过或模板删了,已开的实例都不删不改不关,只提示有新版并写明原因。
- **模板实例归用户**:插件代码的 `ensure`、`ctx.automation.save`、`ctx.automation.remove` 碰到从模板开出来的规则一律报错,不改不删。
  用户在自动化面板改过内容的 `ensure` 规则会记 edited,之后 `ensure` 重放只管开关簿记,不再把内容写回去;`ctx.automation.save` 的保存不算用户改。
- **插件停用 / 启用**:引擎插件停用时宿主关掉它的模板实例(不记成用户关的),再启用时只把没被用户关掉的重新打开。
- 列表、开启、恢复、停用、启用五个接口(`GET /agent/special/automation/plugin-templates?plugin=<id>`、`POST …/enable`、
  `POST …/reset`、`POST …/pause`、`POST …/resume`)只给这台电脑上的桌面界面用:远程、手机本地引擎都拿不到,插件不必自己调。

## 插件自己的触发事件:ctx.automation.registerTrigger / emit(2026-10-30 起)

`ensure` 替用户种规则;这一对是给用户一种新的「当…」:登记之后,它出现在自动化画布触发节点的「外部 · 插件」组,规则怎么写由用户定。

```js
// setup 里,别 await:宿主会等后端就绪(最多 60s)
void ctx.automation?.registerTrigger({
  id: 'build-finished',                     // [a-z0-9-]+;宿主拼成 plugin:<pluginId>:build-finished
  name: { zh: '构建完成', en: 'Build finished' },  // 中英都要有
  params: [                                 // 规则要填的参数,可省略;至多 8 个
    { key: 'project', type: 'text', name: { zh: '项目', en: 'Project' } },   // type: app / number / text
  ],
  // requires: ['computer_history'],        // 电脑历史关着时灰掉、已有规则暂停
})

ctx.automation?.emit('build-finished', { project: 'site', status: 'ok' })
```

- **命名空间**:`id` 只是 key,带冒号或别家前缀直接被拒,碰不到别的插件。
- **命中**:规则里填了的参数要和 payload 同名字段相等,payload 没这个字段不比。payload 只留字符串 / 数字 / 布尔,至多 20 个字段,每个值 500 字以内;动作模板里写 `{{row.status}}`。
- **节奏**:规则缺省冷却 1 小时,用户可改,也可加时段、星期、每天几次。连发的事件 2 秒内合并,一次巡检只认最新一条。没有启用的插件规则时不起巡检,`emit` 没有成本,但也别在循环里发。
- **内存**:事件不落盘,引擎重启丢掉还没被规则看到的。登记宿主会在后端重启后自动补,不用自己盯。
- **卸载**:插件停用或卸载 = 注销,相关规则不删,暂停并写明原因;装回来自动恢复。
- **Muse**:Muse 能提议在你的事件上提醒用户,不能建「叫醒自己」的规则(工具能发事件,等于它能自己叫醒自己)。
- **返回**:`registerTrigger` 返回 `{ ok, error? }`,永不抛;`emit` 无返回,登记失败或没登记时只在控制台记一行。
- **引擎插件**:用 `ctx.sdk.automation.registerTrigger(spec)` / `ctx.sdk.automation.emit(id, payload)`,形状相同;`registerTrigger` 校验不过会抛错,插件停用时宿主自动注销。

### `ctx.agent`:读写你自己的数据(2026-09-27 起,**只有 agent 自建 Space 有**)

Space 应该**从数据渲染**,别把状态、时间、待办写死在 main.js 里、每个周期改一遍 —— 那既浪费你的额度,用户看到的也永远是旧的。
`ctx.agent` 只在 `agent-<slug>` 插件上存在、只能碰你自己这个 agent(普通插件整个没有)。
⚠️ 2026-11-08 起 **Muse 的 Space 不再是插件**:主区是宿主画的「今日简报」,Muse 改的是 `Space/space.json`(用 `muse_space` 工具),
`agent-muse` 不再装载(旧 main.js 留在原处不删)。这一节的接口留给以后自建 Space 的 agent;今天没有 agent 用它。

| 成员 | 说明 |
|---|---|
| `slug` | 你的 agent slug(如 `'muse'`) |
| `status()` | `{ running, lastCycleAt, sleepUntil, sleepReason, mode, heartbeatMinutes, pendingApprovals }` 或 null |
| `todos(status?)` | 你提过的 TODO:`{ id, title, detail, status, createdAt }[]`;`status` 缺省 = 全部(`'pending'` / `'done'` / `'dismissed'` / `'injected'`) |
| `updateTodo(id, 'done' \| 'dismissed')` | **只在用户刚在你自己的视图里点过之后生效**(在你 Space 上按钮的 click 处理函数里调;宿主只认本视图里 1.5 秒内的真实点击 / 按键),挂载时 / 定时器 / 订阅回调 / 借别处的点击调一律 reject;效果同 Muse 面板的按钮,会以「用户处理了」的 `[feedback]` 回到你的日志;只改仍是 pending 的 |
| `schedule()` | 你 SCHEDULE.db 的条目:`{ id, name, date, repeat, auto, description, lastRun }[]` |
| `library.list()` / `library.read(path)` | 你的 Library:目录树 / 读一个文本文件(相对路径如 `'Journal/2026-09-27.md'`,≤1MB;越界、隐藏文件、不存在 → reject) |
| `subscribe(cb)` | 周期结束、睡醒、待批数或待办数变化、`updateTodo` 之后回调(宿主约 20 秒查一次);返回退订,禁用/重载宿主统一收 |

数据调用(status / todos / schedule / library / updateTodo)是 Promise,后端没就绪会 reject —— 自己画空态,别让 mount 抛错(mount 抛错也会以 `[feedback]` 回到你);`subscribe` 同步返回退订。
**挂载之后没接住的错也回到你**(2026-09-27 起):宿主给你当前这一版的代码打了 `sourceURL`,异步回调 / 事件处理 / 定时器 / 订阅回调里没接住的错,栈里有你的帧就以 `[feedback]` 回写、带 `main.js` 的行号(同一条只报一次,每版最多 3 条)—— 包括你 `await` 的宿主接口 reject 了你没接(异步栈里有你那一帧,行号落在 `await` 那行)。旧版漏清的定时器在重载后抛的不算。
手势闸防的是「顺手写个定时器 / 挂载时就标掉」这类失误,**不是安全边界**(插件与宿主同一个渲染进程);审批队列不开放。

```js
ctx.registerView({ id: 'home', title: 'Muse', mount(el) {
  const draw = async () => {
    const [st, todos] = await Promise.all([ctx.agent.status(), ctx.agent.todos('pending')]).catch(() => [null, []])
    el.replaceChildren()
    for (const t of todos) {
      const b = document.createElement('button')
      b.textContent = `✓ ${t.title}`
      b.onclick = () => ctx.agent.updateTodo(t.id, 'done').then(draw, () => {}) // 只能在点击里调
      el.append(b)
    }
  }
  draw()
  return ctx.agent.subscribe(draw) // 退订函数正好当 disposer
} })
```
