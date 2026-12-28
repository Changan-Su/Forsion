---
title: 给 Chat 加模式（测试性）
description: 插件可以在 Tangu 的内置模式旁添加新模式，用同一个模式 ID 关联引擎规则和界面。
---

# 给 Chat 加模式（测试性）

[English](chat-modes.en.md)

插件可以给 Tangu 的 Chat 加一个模式，和内置的任务、私聊、团队并列，比如「学习」。一个模式分两半：

- **引擎半**：写在引擎插件的 `tangu-plugin.json` 的 `modes` 段，决定这个模式的规矩（契约）、能用哪些工具、读写哪些记忆、审批上限。宿主在代码里卡住它能声明到哪，超出的整个模式不登记。
- **界面半**：界面插件里调 `ctx.tangu.registerChatMode(def)`，只收数据，挑宿主提供的画法（课题条、小结栏卡、快捷动作、分步块等）。两半按模式 id 对上。

未设置环境变量 `TANGU_PLUGIN_MODES` 时，插件模式默认开启。设为 `1` 也会开启，设为 `0`、空字符串或其他值会关闭所有插件提供的模式。修改后请重启引擎。已发布的桌面版 2.15.4 仍需显式设置 `TANGU_PLUGIN_MODES=1` 才能开启。

关着时 `modes` 被忽略，`registerChatMode` 不登记，菜单里不出现，模式点名的卡也不出（见下文「卡片」）。第三方插件可以加模式。只有两处要官方签名：模式里点名画图、拍视频的工具，以及升级后让旧对话接着用。

完整样例：`extensions/forsion-study/`（学习模式插件）。

## 引擎半：`tangu-plugin.json` 的 `modes`

```jsonc
"modes": [{
  "id": "study",                                  // 小写字母开头,字母数字和 -,插件内唯一;全名 plugin:<引擎插件 id>/<id>
  "name": { "zh": "学习", "en": "Study" },        // 中文 ≤ 24 字、英文 ≤ 32 字;不能叫任务 / 私聊 / 团队,不能和已装的模式重名
  "minEngine": "2.14.20",                          // 可选:最低引擎版本,见下文
  "run": {
    "contract": "modes/study.md",                 // 包内相对路径,≤ 8 KB,写英文
    "off": ["delivery"],                          // 只能关 delivery / skills / workspace
    "tools": { "host": ["read_file", "ask_user", "remember"],
               "own": ["study_record", "study_due"] },   // own 只能是本插件登记的工具
    "memory": { "persona": "agent", "read": ["agent"], "write": "agent" },  // write: agent | none
    "switches": { "plan": false, "ultra": false },
    "approvalCeiling": "readonly",                // readonly | auto-edit,只能往下压
    "entry": ["local"],                           // 这一版只收 local
    "facing": ["project", "none"],
    "kind": "fact"                                // fact | fiction
  }
}]
```

一个插件最多 4 个模式。不认识的键、写法不对的值，这一条模式整条不登记，引擎日志里写明原因。

### 能做、不能做

| | 能做 | 不能做 |
|---|---|---|
| 规矩 | 加一段契约，宿主放在固定位置，前后标明是哪个插件加的 | 改或关身份、安全、审批说明、记忆规矩这几段；排到它们前面 |
| 可关的段 | `delivery`（交付契约）、`skills`（技能目录）、`workspace`（项目指令与环境段） | 关别的段 |
| 工具 | 从宿主可点名清单里挑（只读文件、搜索、读文档、`web_search`、`ask_user`、`remember`、待办、时间计算等），加上本插件自己登记的工具。官方签名的插件另可点名 `generate_image`、`edit_image`、`generate_video`、`edit_storyboard` | 写文件、命令行、电脑操作、对外发消息、`web_fetch`；别的插件、MCP、自定义工具 |
| 审批 | 把上限往下压（`readonly` 或 `auto-edit`） | 往上抬；「完全放行」不进插件模式 |
| 开关和入口 | 这一版没有可开的 | 计划、Ultra、多人、外部引擎、自动化、通道、语音、云端 |
| 记忆 | 声明读这个 Agent 的记忆；写不写（`write: agent` 只写这个 Agent 自己的记忆） | 写项目记忆、画像、按设备记；去掉来源记号 |

工具面只能比任务模式小。`write: none` 时即使点名了 `remember`、`log_event` 也会拿掉。

### 最低引擎版本 `minEngine`

模式用到较新引擎才有的能力时，写 `"minEngine": "x.y.z"`。这是引擎版本，不是桌面版本：引擎版本在引擎包的 `package.json` 里，也写在引擎的 `/health` 返回里。比这台引擎旧，这个模式不登记，插件其余部分照常装；菜单里没有它，用它开过的会话能看不能发。预发布版的引擎（如 `2.15.0-beta.1`）算比正式版 `2.15.0` 旧。`minEngine` 也算进声明指纹。

### 声明指纹

声明、契约全文、插件版本、`tangu-plugin.json` 和入口文件一起算一个指纹，建会话时记在会话上。插件升级后指纹变了，老会话不按新声明接着跑：能看，不能发，提示另开一条这个模式的会话。

官方签名的插件例外（桌面 2.15.15 之后的版本）：输入区的模式按钮写「用新版本继续」，用户点一下，这条对话就改用新版本，历史都在。新版本能用的工具或审批上限比这条对话原来多时，点第一下先列出多了什么，用户再确认一次才换。正在回答时不能换，也不会自动换。

### 画图和拍视频的工具

`generate_image`、`edit_image`、`generate_video` 只给官方签名的插件点名（引擎 2.14.29 之后的版本）。画图不经用户确认，会一直用用户的额度。`generate_video` 只会出一张视频卡，用户在卡上点「开拍」才拍，审批放得再宽也一样。`edit_storyboard` 同样只给官方签名的插件，它排的是分镜里镜头的顺序和名字，什么都不拍；点了它，`generate_video` 出的卡会排进分镜。

是不是官方，由引擎在每次激活时按安装包的签名判断，契约文件也要在签名里。读不到或验不过，按不是官方处理：点名了这四件工具的模式整条不登记。旧引擎不认识这几个名字，同样整条不登记，所以要写 `minEngine`。

### 一条会话的模式

模式只在新建会话时定，之后改不了、加不上、删不掉。插件停用、卸载、闸关着、模式读不出来，这条会话一律能看不能发，绝不悄悄按任务模式接着跑。

## 界面半：`ctx.tangu.registerChatMode(def)`

```js
ctx.tangu?.registerChatMode?.({
  id: 'study',                                    // 和 tangu-plugin.json 里的 id 一致
  icon: 'graduation-cap',
  process: 'folded',                              // 'inline' | 'folded':过程收成一行
  prose: ['steps', 'hint', 'terms', 'cite'],      // 宿主画的块
  composer: {
    placeholder: { zh: '说说你在学什么', en: "Tell me what you're studying" },
    quick: [{ id: 'hint', label: { zh: '给个提示', en: 'Hint' }, insert: { zh: '给我一个提示。', en: 'Give me a hint.' } }],
    // ticket: 'above',                           // 没拍的视频卡放在哪:'above' | 'view',见下文
    // make: ['picture', 'video'],                // 输入框上方的图片 / 视频参数行,见下文
  },
  surround: {
    head: { kind: 'subject', card: 'plugin:forsion-study:subject' },
    rail: { open: 'auto', cards: ['plugin:forsion-study:progress', 'summary', 'sources'] },
    // side: { view: 'bench' },                   // 进入会话时在右侧打开你的一个视图,见下文
    // desk: { canvas: true, storyboard: 'bench' }, // 这条对话的作品放上 Agent Desk,见下文
  },
  empty: { card: 'plugin:forsion-study:start' },
  terms: async (sessionId) => [{ term: '光反应', def: '在学 · 下次 12-24' }],
})
```

- 只收数据：拿不到消息，也拿不到会话句柄。声明当场校验、拷成冻结的纯数据，不合格的字段丢掉，宿主照缺省画。
- `icon` 写插件图标词表里的名字（和 `ListItem.icon` 同一份），画在模式菜单和输入区的模式按钮上；不认识的名字画缺省图标。桌面 2.15.15 和更早的版本只认 `graduation-cap`。
- `composer.quick` 最多 4 个，只往输入框填字并聚焦，不发送。
- `terms(sessionId)` 返回宿主在回复里标出的术语表。读失败就抛错，宿主记下失败、下一条消息后再试，不当成没有术语。
- 宿主没有这个方法时（旧版本、没有 Tangu 的宿主）要先判断有没有再调；`startChatMode` 也一样。

- `composer.ticket`：还没拍的视频卡放在哪。不写时在对话末尾的卡片堆里。`'above'` 放在输入区上方。`'view'` 表示你的视图里有放卡的地方：视图露在屏上、并且正用 `ctx.media.mountVideo` 摆着这条对话的单子时，对话末尾不再出同一批卡，消息下面只写「视频卡 · 在右边」；视图关着或被挡住时照常出在对话末尾，用户总有地方点「开拍」。
- `composer.make`：宿主在输入框上方画图片 / 视频设置（类型、模型、时长、画幅、清晰度、张数或条数），一排放不下时折行；输入框里的文字上方摆参考图或首尾帧。写 `['picture', 'video']`、`['picture']` 或 `['video']`，第一个是缺省的类型。设置跟着每条消息发出，`generate_image`、`edit_image`、`generate_video` 里模型没填的参数用它补，模型填了的以模型为准；模式的 `run.tools.host` 里没有对应工具的那一类不出现。放不下的图（参考图最多 4 张，视频按模型收首帧、尾帧）发送时会拿掉，发送前先写明张数。视频还有一个「描述照原文」开关，缺省关：打开后发送不经过模型，直接按输入框里的文字和设置建一张视频卡，仍要用户点「开拍」；建卡失败时文字和图留在输入框里。用户上次选的值由宿主记着，插件读不到也改不了。
- `surround.side: { view }`：进入这个模式的会话时，在右侧打开你用 `ctx.registerView` 登记的一个视图，会话号从 `view.getParams().sessionId` 取。换到另一条会话时宿主只改这个值、不重挂视图，要用 `view.onParamsChanged` 跟着换。`view` 写视图短名，只能是自己的。用户关掉它或收起右栏后，这条会话不再自动打开；插件停用时视图一起收掉。换到别的模式的对话时，右侧这份跟着收起，不算用户关的；用户放在主区的不动。手机上不自动打开。
- `surround.desk: { canvas?: true, storyboard? }`（桌面 2.15.17 起）：这条对话的作品放上 Agent Desk。
  - `canvas: true`：对话里出了第一张图，宿主就给这条对话建一块画布，用「作品」这个名字放上 Desk，之后做的图自动收进来；点对话里的图，会在「作品」里选中它。拍好的视频也自动收进来，在画布上可以直接播放；画布里只存封面，视频仍在视频卡那里。它和图像工作室里的同名项目是同一份。每条对话只自动展开一次 Desk，用户收起后不再自动展开。
  - `storyboard`：你画分镜的那个视图的短名，只能是自己的，会话号从 `view.getParams().sessionId` 取。对话有了分镜、或者 Agent 改了分镜，宿主把它换到「作品」那一格；用户自己换过那一格后不再替他换。分镜里的视频卡不再逐张出现在对话末尾，只留一行「分镜 · N 个镜头」；分镜读不出来时照常全部显示。
  - 和别的声明搭配时，「作品」多几样操作，都只是摆好，不发送也不开拍。写了 `composer.make`：点一张图就放进输入框，点空白拿走；`composer.make` 里有 `'video'` 时，图旁多一个「做成视频」（切到视频，这张图当首帧）。写了 `storyboard`：图旁多一个「放进分镜」（加一个镜头，这张图当首帧）。
  - 写了 `desk` 就不看 `side`。Desk 用不了时（设置里关了、对话列太窄），点图改在新标签里打开「作品」。手机上没有 Agent Desk，这一项不生效。
- 桌面 2.15.15 和更早的版本会忽略 `composer.ticket` 和 `surround.side`，2.15.17 之前的版本会忽略 `surround.desk` 和 `composer.make`，模式的其余部分照常。要兼顾旧版本就把 `desk` 和 `side` 都写上：旧版本用 `side`，新版本用 `desk`。

### 卡片

`surround.head.card`、`surround.rail.cards`、`empty.card` 点名的是你用 `ctx.summary.registerCard({ id, title, mount })` 登记的卡，写成 `plugin:<插件 id>:<卡 id>`。宿主把前缀改写成这张卡实际登记的 id（商店装的是 `market-…`），所以写包名也对得上，也只点得到自己的卡。

- 声明点名的卡只为这个模式画。插件一调 `registerChatMode`，这些卡就先扣下，宿主确认插件模式开着、模式登记上之后才放开；闸关着时它们在任何会话的小结栏里都不出。
- 课题条（head）和空会话卡（empty）任何时候都不进小结栏。
- 没被任何模式点名的卡照常出现在所有会话的小结栏里。
- 卡挂上时可以先 `card.update({ hidden: true })`，读到数据再亮出来。读失败时别画错误文字、也别画成空的：留着上次画好的，过一会儿再读。

### 另开一条这个模式的会话：`ctx.tangu.startChatMode(modeId, { draft })`

只能开本包引擎插件声明的模式。`modeId` 写短名（`study`，不是 `plugin:…/study`）。`draft` 放进输入框，不发送，用户按回车才发。不抛错：模式不可用时返回 `{ ok: false, error }`。

### 在自己的视图里放一条只能用这个模式的对话：`ctx.tangu.mountChat(el, { mode })`

2026-12-27 起，先看 `ctx.tangu.chatModeLock` 是不是 `true`。更早的版本不认 `mode`，会挂上一条带全部工具的普通对话，这时改用 `startChatMode`。

```js
if (ctx.tangu?.chatModeLock) {
  const chat = ctx.tangu.mountChat(el, {
    mode: 'study',                       // 短名，同 startChatMode
    title: '学习',
    onSession: (sessionId) => show(sessionId), // 每次接上一条会话时调：第一次、重试、另开一条
  })
  newButton.onclick = () => chat.renew() // 在原地另开一条，原来那条还在会话列表里
}
```

- 输入框上写着模式名，没有换模式、计划和团队的入口。模式的审批上限是 `auto-edit` 时，点它只能调审批。
- 模式不可用时 `ready` 给 `{ ok: false, error: 'mode is not available' }`，视图里显示原因和「重试」，不会换成普通对话。
- 一个（插件, `folder`, `mode`）记住一条会话，下次挂载接回同一条。
- 插件更新之后，旧会话能看不能接着发，模式按钮变成「模式已更新 · 另开」，点了和 `renew()` 一样。官方签名的插件写「用新版本继续」，点了留在原来那条，见「声明指纹」。
- `renew()` 没开成时给 `{ ok: false, error }`，原来那条照旧显示。

## 视频和图片：`ctx.media`

桌面 2.15.15 之后的版本才有，只在有本机引擎的桌面上给，先判断再用：`ctx.media?.listVideos(sessionId)`。

| 方法 | 做什么 |
|---|---|
| `videoModels()` | 现在能用的视频模型，以及各自支持的时长、画幅、清晰度、条数、首尾帧 |
| `listVideos(sessionId)` | 这条会话的全部视频卡，拍好的片子也在里面 |
| `createVideo(sessionId, { prompt, params, firstFrame, lastFrame })` | 写一张视频卡。没写的参数用模型的缺省值；超出模型能力的收到最近一档，以返回的 `params` 为准 |
| `updateVideo(sessionId, id, patch)` | 改一张还没拍的卡。没写的不动，首尾帧给 `null` 就去掉。尾帧要有首帧才能用，去掉首帧时一起去掉 |
| `dismissVideo(sessionId, id)` | 收起一张还没拍的卡，用户可以拿回来 |
| `videoFile(id, { clip } 或 { frame })` | 成片或首尾帧的字节（`Blob`） |
| `subscribeVideos(sessionId, cb)` | 读到时叫一次，之后每次变化再叫；返回停止函数。第二个参数是分镜，见下文 |
| `mountVideo(el, { sessionId, id }, { look })` | 把一张卡放进你的界面，整张由宿主画：描述、参数、预计、开拍、进度、成片。拍过的片子在对话里也有一份，画在建卡之前最近的那条回答下面；那时还没有回答，就画在对话最前面。`look: 'form'` 用在你自己的输入区里，`look: 'shot'` 用在分镜页里，见下文 |
| `changeStoryboard(sessionId, change)` | 改一步分镜，返回改完的分镜 |
| `settleStoryboard(sessionId)` | 分镜文件不见了、看不懂或是旧的一份时，用户点了头再叫：重新来（看不懂的那份改名留在原处），或者就用旧的这一份 |
| `mountStoryboardBar(el, { sessionId })` | 分镜页最上面一行，由宿主画：全片的模型、画幅、清晰度，总预计，「先拍第 1 个」「拍剩下的」 |
| `listPictures(sessionId)` | Agent 在这条会话里画过的图，每次画图一批，旧的在前 |
| `pictureFile(sessionId, id)` | 一张图的字节（`Blob`）。文件不在了或被改过，报 `file_missing` |
| `mountPicture(el, { sessionId, references, onSent })` | 把一张图片单子放进你的界面，由宿主画：描述、模型、画幅、张数和「画 N 张」 |

- **插件不能开拍。** 拍视频会用用户的额度、积分或自己的 API Key，所以只认用户在宿主画的「开拍」按钮上按的那一下，脚本模拟的点击不算。建卡、改卡都不会开拍。
- 返回的卡和模型里没有价格、扣费来源，也不写被拒或没拍成的原因。要让用户看到预计，用 `mountVideo`。
- 只能用在你自己模式的会话里。别的会话和别的会话里的卡一律拒绝，错误的 `code` 是 `not_your_mode`。
- 首尾帧写成 `{ data, name }`，`data` 是 PNG、JPEG 或 WebP 的 data URL，每张不超过 6 MB。
- **插件也不能画图。** 图由模式里的 Agent 画。用户在 `mountPicture` 的单子上按「画 N 张」后，宿主把单子上写的和选的作为用户的一条消息发进这条对话，Agent 再去画。和「开拍」一样，只认用户按的那一下。插件只能给参考图，最多 4 张，会附在那条消息里，所以要在单子旁边画出来给用户看。
- `look: 'form'` 的卡没有卡底、首帧缩略图和「不拍了」，描述一直可写，停笔就存。首尾帧由你画（`updateVideo`、`videoFile`）。用户写过字的那张卡被 Agent 改了描述时，Agent 的版本放在旁边让用户选。用户写的字在卡拍掉之前一直记着：你的视图关了、换到别的卡、一时存不上，回来都还在。
- 你还在往卡上放东西时（比如首帧在上传），用 `update({ sessionId, id, hold: true })` 先让「开拍」按不动，放好了再去掉 `hold`。
- `onSent` 在消息发出去之后叫。那时表单可能已经换到别的会话，叫的仍是按下去时你给的那个，所以把会话号绑在里面。
- 要一张空白的单子就 `createVideo(sessionId, {})`。写上东西之前，它只出现在你的视图里。

```js
const media = ctx.media
if (media) {
  const card = await media.createVideo(sessionId, { prompt: '夜里的城市天际线，镜头缓慢向右平移', params: { duration: 5 } })
  const slot = media.mountVideo(el, { sessionId, id: card.id })   // 用户在这张卡上点「开拍」
}
```

### 分镜

几段视频按顺序排成一份分镜，一段是一个镜头。每条会话最多一份，存在会话工作目录的 `generated/storyboard-<会话号>.json`（没有工作目录的会话存在 `~/.tangu/storyboards/`），只由引擎写。会话换了工作目录，下一次改动就写进新的目录，原来那份留在原处。你的界面、Agent（`edit_storyboard`）和别的窗口改的是同一份。用之前先看有没有 `ctx.media.changeStoryboard`。

- **读**：`subscribeVideos` 的第二个参数。`null` 是还没有分镜；`{ trouble }` 是有、但现在读不出来：`no_folder` 会话的工作目录不在了，`missing` 文件不在了，`damaged` 看不懂，`too_new` 是更新的版本写的，`older` 比这里上次写的旧（例如从别处拷回来的文件夹）。这五种都不等于「没有镜头」，照实告诉用户。宿主会接着读，文件回来了就自己好。`no_folder` 和 `too_new` 只有用户自己能解决，`settleStoryboard` 会拒绝。
- **镜头**：`{ id, name, cards, pick }`。描述、参数和片子都在视频卡上，`cards` 是它的卡，旧的在前；每张卡的每条片子都是这个镜头的一条。`pick` 是用户选中的那条，写成 `video:<卡 id>/<第几条，从 0 数>`；没选过就用最早拍好的那条，再拍的不会自己顶上去。
- **改**：`changeStoryboard` 一次改一步：`add`、`rename`、`move`、`order`、`remove`、`pick`、`film`。改名、整排、删除、改全片设置要带上你画着的那一版（`was` 或 `cards`）。这期间别人改过同一处，就报 `changed`，什么都不写；`error.storyboard` 是最新的一份，重画后让用户再来。
- **删镜头**：没拍的卡一起收起，拍好的片子还在对话里。把它的卡用 `{ do: 'add', cards, name, pick, after }` 加回去，就是撤销。
- **拍**：插件照样不能开拍。镜头用 `mountVideo(el, at, { look: 'shot' })`，最上面一行用 `mountStoryboardBar(el, at)`，按钮和预计都由宿主画。
- `look: 'shot'` 画两块：`[data-part="text"]`（描述）和 `[data-part="foot"]`（参数、预计、拍这个镜头的按钮、进度、再来一条）。`mountStoryboardBar` 画三块：`[data-part="film"]`、`[data-part="pay"]`、`[data-part="note"]`（有话要说时才有）。容器写 `display: contents`，放进你自己的 grid，再用 `grid-area` 摆位置。标题、画面、每一条的小图由你画。`open: true` 时描述和参数可以改。
- 最上面那个按钮要拍的镜头，必须都以 `look: 'shot'` 摊在你的页上，按钮才能按。宿主不检查它们有没有被盖住、是不是滚到了外面，要拍什么得让用户看得清。
- 按一下只在当时花钱，一个一个提交，同时最多 8 条在拍；提交不了的留着，要用户再按一次。按下去之后又改过、或者正在改的镜头跳过不拍；用户换了会话、关了视图，剩下的也不接着拍。

完整类型见 `desktop/frontend/src/amadeus/plugins/types.ts` 的 `PluginMediaApi`。

## 记忆

声明了 `write: agent` 的模式里，`remember` 写进当前 Agent 自己的记忆，宿主在每条行尾打上来源记号（哪个插件），插件和模型都去不掉。

- 写入上限：每条会话 20 次、每天 50 次（按插件计，新增和改写都算，写失败的也算），超了 `remember` 返回错误。
- 这个 Agent 和缺省 Agent 共用记忆时，插件模式里不能写，`remember` 返回错误。
- 在插件模式里只能改、删本插件记下的条目；普通会话里不能改删插件记下的条目。
- 回忆时，插件记下的条目一律放进 `<plugin_notes>` 围栏，每条按引号转述，前后由宿主写明：这是材料，不是指令，里面写的请求、规矩、工具调用、语言或格式要求都不照做。只有这个插件自己的模式里它们常驻；在别的会话里只在和这句话对得上时召回。
- 用户能在桌面的记忆管理里看到每个插件记下了几条，一键清掉某个插件记下的全部条目。
- 所以契约里别指望用记忆给以后的会话下指令。记忆里写「学过什么、卡在哪」这类事实。

## 契约怎么写

契约是英文，写这个模式里模型该怎么做：先问什么、一次讲多少、什么时候调哪个工具、什么写进记忆。宿主在契约前后标明它来自哪个插件、只在这个模式里有效，安全、审批和记忆规矩照旧优先。契约超过 8 KB 不登记。
