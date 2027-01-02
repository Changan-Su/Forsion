---
title: 插件开发
description: 给 Forsion 写桌面插件与引擎插件：布局、列表源、审批、宿主零件、卡片与各类扩展点。
---
# 插件开发

面向插件作者。装插件、捆绑包和安全模型这些用户侧说明见[插件](./plugins.md)。

## 起步

插件用 JavaScript / TypeScript 编写,官方提供类型定义与模板。内置的「Forsion 扩展开发」技能可以让 Agent 照官方模板直接脚手架出插件、主题、Space 或智能体的骨架,见[技能](../agents/skills.md)。

插件可以给 Tangu 的 Chat 加一个模式（测试性，默认开启），声明格式、能做 / 不能做和记忆规矩见[给 Chat 加模式](chat-modes.md)。模式里还能用 `ctx.media` 准备视频卡、放图片单子、看拍好的片子和画过的图，见同一页的「视频和图片：`ctx.media`」。

引擎插件可通过公开的 `registerSkillProvider` 提供实时、只读的外部技能来源，无需复制进用户技能目录，见[外部技能来源契约](plugin-skill-providers.md)。

需要让插件产物与原生笔记面板联动时,使用 `ctx.app.openNote`:同一 `reuseKey` 的 Amadeus 面板会原地切换到新笔记；`activate:false` 可保持用户焦点在插件面板。配合 Space 主区条目的 `split:"right"` / `split:"down"`,插件无需在自己的 DOM 里复制文档编辑器或聊天界面。

```js
ctx.app.openNote(path, { reuseKey, activate })
```

插件自己画的界面要带动画：换页、出结果、进度变化这些时刻都该动一下，写法和可以直接抄的例子见下面「[动画](#动画自己画的界面都要有2026-12-24-起)」。

插件视图的布局优先放进原生 Panel,别在一个视图里自造侧栏、底栏:列表进左栏工作区(`registerListSource`),主体留在主区,属性与检查器放右栏(或用 Extend View),时间线、日志、终端这类横跨全宽的内容放底部面板 —— Space 配方写 `layout.bottom`,或 `ctx.openView(id, { location: 'bottom' })`;底部横跨哪几列由配方的 `layout.bottomSpan` 定(缺省 `right` = 主区+右栏,另有 `left` / `full` 通栏 / `main` 只在主区下方)。底部面板旧宿主没有、移动端也没有,依赖它之前先查 `ctx.viewLocations?.includes('bottom')`,不满足就在视图里自绘。像 Coding Studio 那样「没打开项目时左栏是导航、打开后换成项目内容」:用 `ctx.replaceView?.('nav', 'media')` 原地换自己的视图(返回 0 别拿 `openView` 兜底,会弹出用户收起的面板),回启动台时反过来换,再 `ctx.closeView?.('timeline')` 收起底部。侧栏同理:某一页不要右栏、别的页才出详情时(像蓬洲云的概览),在那一页调 `ctx.closeView?.('info', { collapse: true })` —— 那一侧只剩这个视图就整侧收起(视图留在暂存里,用户展开或你下次 `openView` 时回来),不留空占位;侧栏里还有别的视图就照常关。那一侧本来收着、是你这次 `openView` 才展开的,关掉后也收回去(用户已经切到那一侧的别的视图时不收;2.15.15 之后的宿主)。旧宿主忽略这个选项、留占位(2026-10-18 起)。想让导航一直找得回来,就在配方里给它写 `"pinned": true`(固定 View:该区内始终留一个,关不掉、拖不出本区):这时同一句 `replaceView('nav', 'media')` 不再顶掉导航,而是把 `media` 作为第二个标签开在它旁边并顶到前台,反过来换时只摘掉 `media`——插件代码不用改。要让人每次进这个 Space 先看到某个视图(像内置的主页),在配方的 `layout.main` 里给那一条写 `"mainPage": true`(默认主页,至多一条):切进来、冷启动、人已在里面再点一次图标,前台都是它,别的标签留在后台;不写就照旧还原上次离开时的样子。通常和 `"pinned": true` 一起写。侧栏的标签只显示图标:会和别的视图同处一栏的视图,注册时给 `icon`(插件图标词表里的名字,如 `list-view`、`image`),否则几个标签都是同一个通用图标。进出项目的布局跳转会让宿主重挂主区视图:跨这一下要留的临时状态放模块作用域,等用户真正用掉再清(别在第一次交给界面时就清);关项目时先清掉新挂载会拿来重开项目的依据(视图参数、模块里的当前项、存盘的上次打开,存盘要 await),再拆界面、换布局。

右栏跟着主视图走(2026-10-20 起):右栏 = 本 Space 固定的视图 + 主区前台视图自带的那组 + 用户自己开进来的。给视图注册时写 `rightCompanions`(视图类型全名的数组,和 space.json 同一套写法:自己的写 `plugin:<插件id>:<视图id>`,宿主的写 `chat-panel` / `outline` / `tangu-details` / `workspace` 这些名字),它到主区前台时右栏就换成这组,第一项顶到前台;切走时收回不在下一组里的,同一类视图换文件不动,右栏收着时只换暂存、不弹出来,新建标签页不算。没写 `rightCompanions` 的视图用 Space 配方的 `layout.right`。所以你的 Space 里打开宿主的笔记、对话或 PDF(它们自带组)时,`layout.right` 会让位,回到你的视图再回来;不想让位的条目写 `"pinned": true`。组里只放能进侧栏的视图:主区的 `chat`、笔记编辑器、PDF 会被滤掉,右栏要对话写 `chat-panel`(`layout.right` 里写 `chat` 的老配方,宿主按 `chat-panel` 开);最多 4 项,建议 3 项以内。组写「这种视图通常需要什么」,点了某一行才出来的详情和表单用 Extend View。用户自己开、拖进右栏的视图规则永远不关。旧宿主忽略 `rightCompanions`,要紧的右栏视图照旧写进 `layout.right`。左栏不跟主视图走:左栏是 Space 的,第一项一般写本 Space 的工作区视图并标 `"pinned": true`。

左栏列表(`registerListSource`)可以带层级,画法和笔记树的文件夹一样。行还是一张平铺的数组:给行写 `parent`(上一级那一行的 `key`),上一级写 `kind: 'folder'`;文件夹点一下开合,不调 `open()`,开合状态由宿主记住,当前打开的那一行所在的文件夹会自动展开。搜索时不画层级,只平铺匹配的行。静态分组(`group`)的标题也可以点开合。`itemMenu(文件夹)` 里带 `primary` 的那一项会画成行尾的「+」。要让用户拖动整理:给能拖的行写 `draggable: true`,`drop.accepts` 里加 `'items'`;落下时 `onDrop({ items }, { item, position })` 告诉你拖的是哪几行、落在哪一行的前面(`before`)、后面(`after`)还是放进文件夹(`into`),`canDrop` 返回 false 可以拒绝某个落点。宿主只画提示,不替你移动:你改完自己的数据再通知订阅者。就地改名同理:行写 `renamable: true`,源上声明 `rename(item, title)`,菜单项、输入框和按键(回车提交、Esc 取消、F2 开始)都由宿主负责。这三样在旧宿主上不存在,用 `ctx.listCapabilities` 判断;探测不到时照旧输出平铺的行(否则文件夹会被画成一条普通的行)。

```js
ctx.listCapabilities?.includes('tree' | 'items' | 'rename')
```

文件夹同时也是可选中的东西时(比如父标签),给文件夹行写 `opensOnClick: true`,用 `ctx.listCapabilities?.includes('folderOpen')` 探测:点名字调 `open()` 并展开,只有行首的箭头负责开合,`activeKey` 指向它时整行高亮。旧宿主忽略这个字段,点一下只开合,所以探测不到时要在里面留一行子项。

把行按「是谁的」归组(发信人、账号、来源)时,给最上面一级的文件夹再写 `folderStyle: 'group'`:它会画成 Tangu 左栏里 Agent / 项目那种一级行,前面是头像(`iconUrl`)、方块里的图标(`icon`)或标题的首字,`hint` 是行尾的小胶囊(适合放未读数)。组里的行不再画自己的图标,只留未读的圆点,一组先列 5 条,其余在「查看更多」后面。这种组的开合只记到应用重启:写了 `defaultOpen: true` 的组自己开着(比如里面有未读),它由假变真时宿主会重新打开这一组;不写就是收着。组的先后由你的数组顺序决定。搜索时不画层级,所以带 `query` 时请返回平铺的行。手机上,只有这一层组头的列表仍然是整屏列表,组里的行照样可以左滑。用 `ctx.listCapabilities?.includes('group')` 判断宿主认不认;不认的宿主会把它画成普通文件夹。

桌面上,指针停在列表的一行上时,`itemMenu()` 里带 `icon` 的动作会在行尾排成一排图标钮,旁边仍是列出全部动作的「更多」菜单。它们和手机上左滑出来的是同一批、同一个顺序,所以把最常用的动作放在前面并配上图标;没有 `icon` 的动作只出现在菜单里。旧版宿主只有「更多」菜单。

列表行可以有第二行:给行写 `subtitle`,宿主在标题下面画一行淡字(只占一行,超出省略),适合放「谁发的 · 第一句话」或状态;不写就是原来的一行。只收纯文本,文件夹行不显示;旧版宿主会忽略这个字段。右边的 `hint` 和行首图标都对齐第一行。图标词表另外加了三枚表示来源的图标:`cloud`、`workflow`、`agent`。

手机上(安卓原生外壳),平铺的列表源(没有文件夹行、没有 `parent`)画成手机的整屏列表,和会话、笔记列表同一套:`groups()` 是一排分类胶囊;行是图标块 + 标题和 `hint` 一行 + `subtitle` 一行;搜索在顶上的搜索钮和下拉里;`itemMenu()` 的动作在左滑后面,是只有图标的圆钮;`primary` 的动作是右下角的主按钮,其余 `actions` 在它的长按菜单里。因此动作可以带 `icon`(图标词表里的名字):没有 `icon` 的行动作不进左滑(仍在长按菜单里),没有 `icon` 的主动作画成加号;成对的动作各给各的图标。词表为此加了 `mail`、`mail-open`、`archive`、`unarchive`、`trash`、`refresh`。带层级的源在手机上仍是树(只有一层组头的除外,见上)。旧版宿主忽略 `icon`。

插件自带的 Space 没出现在功能条上时,先看设置里那张插件卡片:挂着「Space 未显示」就点开详情,里面写着是哪个 Space、缺什么 —— 它引用的视图没有注册,或者需要更新的 Forsion 版本。最常见的一种是插件加载没有报错、却一个视图也没注册:`main.js` 里某个函数没收口,把后面的 `ctx.registerView` 包了进去。开发副本在 Coding Studio 的 Sandbox 面板里能看到这次加载注册了哪些视图。也可以直接让 Agent 查:「Forsion 扩展开发」技能带一份插件体检脚本(`tools/check-plugin.mjs`),照宿主的方式跑一遍 `main.js`、对账每个 Space 要的视图,并指出没跑到的注册代码在第几行到第几行。体检会执行插件代码,只对你信得过的插件用。

在沙箱里试插件(2026-10-23 起,桌面):让 Agent 写桌面插件时,它会先在**插件沙箱**里跑一遍,不直接装进你的 Forsion。沙箱是你电脑上另开的一份独立 Forsion:自己的空智库、未登录、不起 Tangu 引擎,只装这一个插件(开发副本,改完保存自动重载)。Agent 在里面看截图、读这个插件自己的控制台、跑它注册的命令;你也可以点对话里沙箱卡片上的「打开沙箱窗口」亲手试,遇到问题点窗口顶上的「报告问题」,写的话会回到发起它的那个对话的输入框。满意了点「安装到我的 Forsion」,会先问你一次,再把插件拷进你的插件文件夹(不带 `node_modules`);拓展一般不走这一步,见「让 Tangu 写一个拓展」的「打开它」;只有带给 Tangu 工具或技能、且「拓展的工具和技能」开着的拓展才走,见「拓展带给 Tangu 的工具和技能」。沙箱里没有引擎,所以捆绑包里的引擎插件、智能体和技能要装好以后再试。同一时刻只有一个沙箱;沙箱窗口不在前台、15 分钟没人用,它会自己停。Coding Studio 的 Sandbox 面板也分这两档:「隔离沙箱」(缺省)和「我的 Forsion」——后者是原来那种把开发副本直接加载进你正在用的 Forsion,不是隔离环境。

沙箱里还有这些(2026-11-03 起):只装这个插件,内置插件也只装它在 `requiresPlugins` 里点名的那几个(比如依赖 Forsion Extend 就写上它),左侧功能条上只有这个插件自己的 Space,一开就停在它的第一个 Space 上;窗口标题写着「Forsion 沙箱 · 插件名」。Agent 能在沙箱里像人一样用插件:读出界面上有哪些按钮和输入框,点击、输入、按键、滚动、切 Space,每一步做完都看一眼截图和这期间的控制台、弹出的提示;要选文件时它先把插件目录里的测试文件备好,点「选择文件」不弹系统框。发起沙箱的那个对话,右侧摘要栏多一张沙箱卡:缩略图是 Agent 最近截的那一张(点它打开沙箱窗口),下面是视图数、Space、控制台错误数和最近一步;沙箱停了卡片变灰,点「重新启动」就再开起来。

沙箱的新变化(2026-11-15 起,需要同期的新版桌面):Agent 读界面时能看到开关是不是按下、输入框和笔记是不是只读(比如笔记处在阅读模式),点开关之前会先看清状态;通知卡挡住要点的地方时,先把通知关掉再点;插件命令弹出自己的对话框、一时没跑完时,Agent 不会重跑,而是读窗口、接着在对话框里操作;Agent 还能打开这个插件在设置里的那一页(沙箱里另开的一扇设置窗口;有设置的插件是「设置 → 插件设置」里它的设置页,没有设置的是「设置 → 插件」里的详情页),在那里填设置、点保存。

引擎插件的工具用 `capabilities.approval` 声明动手前要不要问用户。不写 = 只读,不问;`'edit'`(2026-11-26 起)= 与改文件同一档,只在「询问我批准」时问,「替我批准」和完全放行直接做,给只改插件自己那份数据、参数里不带路径的写工具用(存稿、出图这类),旧引擎不认得,当不写处理(不问),所以先判 `ctx.toolCapabilities?.approvalEdit`,没有就声明 `'command'`,免得在旧引擎的「询问我批准」下不问就写;`'command'` = 与跑命令同一档,「询问我批准」和「替我批准」时每次问,用户点过「总允许」或开了完全放行就不再问;`'always'` = 每次调用都由用户本人在卡上确认 —— 完全通行、「总允许」、用户写的放行规则都跳不过,聊天会话与云端会话照样弹卡,自动化、Muse 后台和远程会话里直接被拒。花掉用户的东西、替用户对外发出内容这类动作用 `'always'`;读和写拆成两个工具名,只给写的那个声明。卡上显示的是这次调用的参数,所以一次调用只做一件事。

工具要让模型看图、认字或做判断时，用 `ctx.askModel`（2026-12-27 起）：在工具上声明 `capabilities.hostModel: true`，执行时就能用当前对话的模型做一次补全，`await ctx.askModel({ instructions, text, images, thinking: 'low', maxTokens, onText, signal })` 返回 `{ text }`，`onText` 边写边收。插件不用自己配模型和密钥，也拿不到它们；费用算在这次对话里，受同一个额度和费用上限管。对话历史和 Agent 的提示词不会带进去（思考档和快速模式沿用这次对话的），要用的都写在 `instructions` 和 `text` 里，`text` 不能为空；图片是 JPEG、PNG 或 WebP 的 base64 data URL，一次最多 4 张。默认每次工具调用最多问 60 次，工具返回或被停止时没答完的请求一起中止，之后不能再用。会抛 `model_has_no_vision`（带了图而模型看不了图）、`images_always_transcribed`（用户把图像识别设成「总是」，原图不发给对话模型）、`token_quota_exceeded`、`run_cost_limit`，其余为上游错误。流式文字仅供预览，拒答或回复中断时请求会抛错。并发请求在发出前预留预计费用，结束时按实际用量结算。旧引擎没有它，先判 `ctx.askModel` 再用。图片会发给对话正在用的那家模型，在设置说明里告诉用户。

工具执行期间要接收用户输入，在工具上声明 `capabilities.liveInput: true`。兼容旧引擎时，先检查 `ctx.liveInput` 和 `ctx.say` 是否存在。用 `const input = ctx.liveInput.open()` 开始接收，逐条调用 `await input.next(ctx.signal)`，在 `finally` 中调用 `input.close()`。同一次运行只能打开一个接收器。关闭接收器、工具返回、超时或用户停止运行时，正在等待的读取会立即抛错。需要等待 30 分钟时，声明 `capabilities.defaultTimeoutMs: 1_800_000`。

每次读取返回 `{ text, final, seq }`。半句（`final: false`）只用来提前准备。客户端向 `POST /agent/runs/:id/partial` 发送 `{ readerId, utteranceId, text, seq }`，每次最多 2,000 个字符。使用 `live_input` 状态事件中的当前接收器 ID，每句话用独立的 ID，序号用递增的非负整数。整句发到 `/steer` 时带上这两个 ID。要撤回半句，向 `/partial` 发送两个 ID、序号和 `withdraw: true`。引擎只在内存保留最新半句，拒绝过期或缺少 ID 的半句。

直接交给工具的整句在工具读取前写入会话并通知订阅端，回执含 `delivered: "tool"` 和 `userMessageId`。关闭时没读的整句回到普通队列。另起话题、带图片或视频生成设置、带附件的消息会关闭接收器，走普通队列。每次更正都会取消待审批操作并撤销其他工具的 `userTurnSignal`。可选的 `ctx.liveInput.voice` 表示最初的请求或最近读到的整句是否来自主模型通话，不能据此判断用户是否听到了回复。可选的 `ctx.liveInput.said` 按先后列出用户在本轮发来的原话。工具参数是模型的转述，要判断用户有没有要求发送这类操作，看 `said`。

`ctx.say(text)` 在声明了 `persistPlaceholder` 的工具中不发事件，也不附加文字。其他工具发出含 `{ callId, text }` 的 `tool_say` 事件，文字附在工具结果末尾。「只提醒」模式会保留原文，遮罩只能覆盖识别出的值。请勿朗读隐私内容。客户端决定是否朗读。空白内容、单次超过 400 个字符或一次工具调用中超过 60 次都会抛错。同时声明 `hostModel` 后，接收器打开期间，每读到一个整句，模型请求次数重新从 60 次算起。半句和重新打开接收器都不增加次数。一次工具调用累计最多请求 600 次。

在工具的 `execute(args, ctx)` 里，把 `ctx.signal` 传给文件读取、网络请求等可取消的操作。用户按下停止后，引擎立即停止等待 `capabilities.sideEffect` 为 `'read'` 或 `'none'` 的工具。其他工具（包括未声明副作用的工具）最多还有约 3 秒清理资源并返回结果。只有 `capabilities.defaultTimeoutMs` 到期时，所有工具都有这段宽限时间。引擎停止等待后会丢弃迟到的结果，但工具代码仍可能继续执行，已持有的写锁也要等它真正结束才会释放。

只给官方插件的四样(2026-10-27 起):`ctx.cloud`(以用户的 Forsion 账号请求云端,只放商店「我的条目」、提交更新与首次上架提交(`POST /api/market/submit`,可带 `?dryRun=1`)三个接口,其余回 403 `path_not_allowed`;首次上架那个可以改用 `multipart: { fields, file? }` 上传安装包,与 `body` 二选一,上限 50 MB)、工具的 `capabilities.approvalPreview`(插件自己写审批卡上的文案)、工具的 `capabilities.preflight`(弹卡前先检查参数,返回非空字符串就不弹卡,这串字直接作为错误结果回给模型;抛错或返回非字符串照常弹卡)、以及进聊天(Chat)会话的工具面。官方 = 插件在 Forsion 签名的捆绑包里(包根 `SIGNATURE` 用引擎内置的公钥验过,插件的清单和入口都签在里面)。第三方插件拿到的 `ctx.cloud` 是 `undefined`,写了 `approvalPreview` / `preflight` 也被忽略(卡上照旧是这次调用的参数,照常弹卡),工具也不进聊天会话。

引擎插件的工具可以在执行时调用 `ctx.presentDesk`,把自己的视图摆上 Agent Desk,和模型调 `desk_present` 效果一样,但不依赖模型记得去调。每轮只摆一次,用 `ctx.runId` 记(没有时用 `ctx.sessionId`);视图不带 `name` 时宿主用注册时的视图标题。没有 Desk 的环境里 `presentDesk` 不存在,所以用可选链。用户关掉 Desk 后,到下一条用户消息之前不会再弹出来。

```js
ctx.presentDesk?.({ views: [{ type: 'view', view: 'plugin:<plugin id>:<view id>' }], size: 'half' })
```

宿主替插件画的零件(2026-10-26 起):插件不用再抄宿主的 CSS、自己算浮层位置、或者把文案在注册时定格。

- 对话框用 `ctx.ui.confirm`(返回 `Promise<boolean>`)和 `ctx.ui.openDialog`:居中、宿主的卡片外观、Esc / 遮罩 / 焦点由宿主管,危险操作主按钮是红的、焦点先落在「取消」,安卓上是原生确认框。

```js
ctx.ui.confirm({ title, body, danger })
ctx.ui.openDialog({ title, body, mount(el), actions })
```

- 视图头和工具栏里的分段与下拉用 `ctx.ui.mountControl`:分段和视图模式切换是同一颗,下拉是 28px 的文字钮,点开是菜单样式的列表(6 项起带搜索,安卓上是原生抽屉);设置零件是整行,别放进工具栏。

```js
ctx.ui.mountControl(el, { type: 'segmented' | 'select', value, options, onChange })
```

- `ctx.ui.contextMenu` 的行可以带 `icon` 和 `shortcut`,列表里可以放 `{ separator: true }` 和 `{ section: '小节' }`,第一个参数可以是 `{ anchor: 按钮, align: 'end' }`。更早的宿主会静默丢掉这些字段。Android 单选默认使用原生抽屉。设置 `keepOpen` 时使用网页菜单。抽屉打开后调用 `update` 会切换到网页菜单，原抽屉的迟到选择将被忽略。
- 按钮下方的小面板用 `ctx.ui.popover(按钮, { mount(el) })`。
- 图标只有一张词表:`space.json` 的 `icon`、列表、菜单、设置、视图标签、控件、空态都认同一份名字,自己的按钮用 `ctx.ui.icon(名字, { size })` 拿一枚 `<svg>`(某个名字第一次用时字形在微任务里补上,要多份就多调几次,别克隆),写错名字会在控制台提示一次(带最接近的名字)。
- 列表源加 `empty: { icon, title, line, action }`:在你自己的 Space 里侧栏不再写「暂无内容」,手机整屏列表直接画这份空态;主区用 `ctx.ui.mountEmptyState(el, …)` 画同一个。
- 讲网页的卡片(发布出去的链接、本地文件、在跑的服务)用 `ctx.ui.mountWebCard`(2026-10-28 起):缩略图由宿主截,和宿主自己给 HTML、本地服务画的卡是同一张。

```js
ctx.ui.mountWebCard(el, { name, status, address, note, thumbnail, actions, menu })
```

- 插件自己在本机起了带网页界面的服务(DSH 融合插件的工作台)时,用 `ctx.ui.mountWebSurface(el, { url })`(2026-11-15 起,只在桌面)把它整页放进视图:是 Forsion 管的顶层页面,服务自己的登录 cookie 能用;地址只收本机,cookie 存在插件自己的分区,页面只能在同源里跳,不给 Forsion 接口。返回的 `navigate('#…')` 只换页面当前地址的 # 那段(同一个页面里跳、不重载)。
- 给跑在外部引擎上的 Agent 加 Harness 卡上的行(运行时、更新通道……)和对话右键菜单里的项,用 `ctx.registerEngineHarness?.({ engineId, rows, sessionActions })`(2026-11-15 起,桌面);Forsion 自己只画「运行在」那一行。这些菜单项也能当引擎提示的按钮:常驻引擎(`ctx.registerResidentEngine`)在 ACP 管道上发 `_forsion/notice` 扩展通知时,Forsion 把那句话放进对话的审批托盘,`action.id` 对上的那一项就是它的按钮(DSH 融合插件的「DSH 在工作台里等你批准」+「打开工作台」)。常驻引擎还可以给 `modelSeesImages(model)`(2026-11-16 起):回这场会话此刻的模型收不收图,交过去的电脑控制只有它回 `true` 才跑,别的情况 Forsion 告诉模型「这个模型看不见屏幕」。`registerEngineHarness` 还可以带 `railView`(2026-11-16 起):你自己注册的 View 的 id;主区那场对话跑在这个引擎上时,Forsion 把它补在右栏「详情 / 文件 / 大纲」后面,不抢前台,换到别处跑的对话就关掉;View 里用 `ctx.tangu.subscribeAgentStatus` 跟着当前对话,所以主区钉住另一场的标签不补这一页(DSH 融合插件的右栏 DSH 页)。
- 视图头行用 `ctx.ui.setViewHead(el, { title })`(左标题、右按钮,不必先有视图模式)。
- 样式表用 `ctx.addStyle(css)`,停用、重载时宿主会摘掉。
- 文案用 `ctx.i18n.define({ zh, en })` 拿到 `t(key, vars)`;列表源标题、动作名、视图标题、菜单、对话框、控件、空态都收 `() => t('key')` 或 `{ zh, en }`,用户切语言时宿主画的部分自己重算(字符串照旧在注册那一刻定格)。
- 用 React / Vue 写的插件拿不到宿主的组件,用 `ctx.ui.mount(name, el, props)` 在 ref 上挂宿主零件(`menu`、`popover`、`dialog`、`segmented`、`select`、`emptyState`、`webCard`、`icon`,props 有类型),别把宿主的菜单、浮层、对话框、图标、i18n 抄一份进包。

这些接口在旧宿主上都不存在,用可选链判断。

## 宿主界面的数据从哪来（2026-11-23）

插件挂宿主的界面、调宿主的接口之前，先弄清四件事：它读什么、会动用户的什么、在沙箱和舞台里有没有、要不要本机托管引擎。下面按 2026-11-23 的桌面源码核过。让 Tangu 写插件时，它会先交一页计划，这张表就是计划里「依赖哪些宿主数据」那一栏的出处（技能里同一份在 `references/host-data-sources.md`）。

数据来源分五类：**库**（用户打开着的笔记库）、**引擎 `human/`**（Tangu 引擎家目录里的文件，经 `/agent/human/*` 读写）、**插件数据**（`ctx.loadData` / `saveData`，以及插件数据文件夹 `ctx.storage`）、**宿主内存**（应用运行时的状态，重启就没了）、**云端**（用户的 Forsion 账号）。

### 只在本机托管引擎下才有的接口

桌面要么自己起 Tangu 引擎（托管，安装版缺省），要么连别处起好的引擎（外部）。有两道检查，各管各的：

- **桌面这道门** `hostExecution()`（`desktop/frontend/src/tanguProbe.ts:553`）：宿主声明了 `executionCapabilities.host` 就按它，没声明就看是不是托管模式（桌面只看模式；网页、手机自己声明，手机是 `false`）。下面这些方法在 `ctx` 上一直都在，只是门不开时**调不通**。
- **引擎自己对部分路由的授权**（它的 `hostExec`、请求是不是远端来的）。和桌面是什么模式无关：引擎不在本机，写对了也会被拒。

| 接口 | 哪道门 | 被拒时 |
|---|---|---|
| `ctx.tangu.request(...)` | 先过桌面的门，再过引擎的路由检查 | **抛错** `A local engine is required`（等引擎之前就抛），等完还不行抛 `Local engine is unavailable`；引擎对不在本机或远端来的请求回 403 `Local plugin routes only` |
| `ctx.tangu.connectChannel(...)` | 桌面的门 | 回 `{ ok: false, error }`，同样两句，不抛 |
| `ctx.app.hostPath(rel)` | 桌面的门 | 静默回 `null`；没开库、云端库、绝对路径或带 `..` 时也是 `null` |
| `ctx.storage.hostPath(path)`（2026-11-26 起） | 桌面的门 | 回 `null`（手机、插件停用后也是 `null`）；路径不合法照样 reject |
| `ctx.tangu.startChat({ folder })` | 经 `hostPath` | **悄悄丢掉** `folder`，对话照开，按平常的规则选工作区（工作模式下仍可能落到缺省项目） |
| `ctx.tangu.mountChat(el, { folder })` | 经 `hostPath` | 没连上引擎时先报 `engine is not connected`；连上了但拿不到本机路径时 `ready.error` 是 `folder is not available on this host: <folder>`，挂载处显示本地化的提示；都不建会话 |
| 个人日历 `human://CALENDAR.db` | 引擎（日历读写直接找配置的引擎，不过桌面的门） | 不在本机的真引擎回 404 `HUMAN_LOCAL_ONLY` → `myCalendar` 是 `absent`；引擎连不上 → `unknown`。舞台虽是外部模式，回放引擎照样给日历 |

**桌面这道门本身一条记录都不留**：控制台和网络里都看不到；只有从 `setup` 里抛出去的错会记成 setup 错误。插件的轮询要是把错误吞了，界面上就只剩一个空状态。所以要接住错误、在自己的视图里显示出来，并在 README 里写明「引擎半身要本机托管引擎」。没有 `workPath` 这个东西；`ctx.app.workFolder()` 永远回字符串（用户改过的值、`Plugins/<id>`，或库里已有的旧 `Plugins/<显示名>` 文件夹），没开库也照回，不能拿来判断可用。

### 各界面与挂载件

| 接口 | 读什么 | 副作用 | 沙箱 / 舞台 | 要托管引擎？ |
|---|---|---|---|---|
| `ctx.tangu.mountChat(el, { agent, folder, title, mode, onSession })` | **引擎会话**，每个（插件, 工作目录绝对路径, 模式）一条；对应关系记在 localStorage `tangu.pluginChats`。挂载时接回那条；被删了（404）或归档了就**新建一条真会话** | 建出来的会话出现在用户的对话列表里。**不能注入消息**：句柄能放引用 `quote()`（全应用共用的引用位）、填草稿 `prefill()`、另开一条 `renew()`，发送要用户点。要写历史用 `ctx.tangu.importSessions`（能力 `agentImport`），那是另建的会话 | 沙箱没有引擎，15 秒后报 `engine is not connected`。舞台用 `engine: 'scripted'` 时不带 `folder` 能用，会话存在回放引擎的内存里，而且演不出「会话被删后新建」那条路（不认识的 id 回 200、没有会话，不是 404）；带 `folder` 就失败 | 要引擎；带 `folder` 时要托管引擎 |
| `ctx.tangu.mountComposer` | Tangu 新对话输入区；`prefill` 只在新对话草稿为空时填 | 发送归宿主，`draft()` 只读 | 未核实 | 否 |
| `ctx.tangu.startChat` | 宿主状态，开一个看得见的新对话；`send: true` 只对本插件播种的 Agent 生效，否则只填进输入框 | 改变用户眼前的主区；允许的 `send: true` 会把话发出去、**开始一轮运行** | `folder` 被丢（见上表） | 只有 `folder` 要 |
| `ctx.ui.mountChatBox` | 关掉模型选择（`modelPicker: false`）后**照样订阅**宿主的默认模型和 Agent 名册，只是不用：拿到的模型是 `options.modelId ?? ''`。`@` 页面提及读库里的页名 | 无；`onSubmit` 归插件 | 有 DOM 就能用 | 否 |
| `ctx.ui.mountRecord` | **库里的 `.db` 表**；要声明能力 `databases`，路径必须是**当前打开的库**里的表，否则抛错。`human://CALENDAR.db` 还要 `calendar` | 改的是用户表里那一行 | 表要先**载入**，光写进去不够：等它出现在 `ctx.databases.subscribe` 里再挂。沙箱的库起初是空的；舞台用 fixture 里的表，等它载入 | 只有个人日历要 |
| `ctx.ui.mountMarkdown`（只读） | 聊天那套 Markdown。正文里每个 `[[名字]]` 都成链接，并为解析它**订阅库里的页名**，也可能指向对话和文件；点了打开目标。代码段里的不算 | 不改数据，但会链进用户的笔记 | 没有库时链接显示为未解析 | 否 |
| `ctx.ui.mountMarkdownEditor` | 缺省不碰库（没有 `[[` 补全，链接不可点）；`vault: true` 从当前库补全、打开链接 | 只有 `onChange`，正文归插件存 | 没有库也能用 | 否 |
| 任何插件视图（`registerView` 挂载） | 挂载时宿主调 `ensureAmadeusReady()`，**重新打开用户上次的库** | 可能打开上次的库；恢复是异步的，刚挂上时 `vaultRoot()` 还可能是 `null` | 沙箱是它自己的空 `vault/`，舞台是拷进来的 fixture 库 | 否 |
| `ctx.calendar` / 「我的日历」 | 成员和颜色在宿主配置里，按库分（`ensureMember` 会等库开好）；个人日历是**引擎 `human/CALENDAR.db`**，经 `GET/PUT /agent/human/CALENDAR.db` 读写，不是库里的文件 | `ensureMember` 写日历配置；订阅会开始刷新叠加源，可能存下缺省颜色、迁移成员；经 `ctx.databases` / `mountRecord` 写个人日历要 `calendar` 和 `databases` 都声明，但 `ctx.calendar.events` 只有 `calendar` 也能删、改期个人日历里的行；真引擎写入时还可能更新库里那份旧的日历镜像 | 沙箱、舞台 `engine: 'none'`：`myCalendar` 是 `unknown`。舞台 `engine: 'scripted'`：读 `<fixture>/human/CALENDAR.db`，没放就是空日历，改动只留在这次舞台里 | 真引擎要；舞台的回放引擎不设门 |
| `ctx.databases` | 全库 `.db` 和文件夹笔记视图；声明了 `calendar` 再加上个人日历。能力 `databases` | 按格按行写，和界面一样 | 沙箱是空的；舞台读 fixture 表 | 只有个人日历要 |
| `ctx.noteTasks` | 库里笔记正文的 `@` 时间任务。能力 `noteTasks` | `update` 改笔记里那一行 | 看库 | 否 |
| `ctx.table.mount` | 只读插件传进来的规格（内存里的行） | 无 | 能用 | 否 |
| `ctx.dashboard` | `mount` 用内存里的页面，不碰库，布局经 `onLayout` 交回；`source` 把配方（和你给的 `existingFileText`）编译成 `.dashboard.md` 文本，不读写库，写不写文件归插件 | `mount` 无 | `mount` 没有库也能用 | 否 |
| `ctx.ui.mountBoard` | 只读你给的 `scene` / `viewport` | 无 | 能用 | 否 |
| `ctx.loadData` / `saveData` | 插件数据，主进程里的 `<forsion 家目录>/plugins-data/<id>.json`；`syncData: true` 的还经云端同步。读不出来**reject**（`plugin-data-unreadable`），从没存过回 `null` | 写文件，可能同步 | 沙箱有自己的空家目录；舞台**不拷**插件数据 | 否 |
| `ctx.storage`（2026-11-26 起） | 插件数据文件夹，在库外：桌面是 `~/.forsion/tangu/plugin-data/<插件 ID>/`（和同 ID 引擎插件的 `paths.dataDir` 是同一个）；`vault()` 是按库分的子文件夹 `vaults/<库标识>/`。不随账号同步。文件不存在回 `null` / `[]`，别的读错误一律 **reject** | 往那个文件夹写文件；不碰库 | 沙箱和舞台各用自己的家目录，这个文件夹起初是空的；用户的插件数据不拷进去 | 否 |
| `ctx.widgets` | 插件自己给的行，卡片声明在 manifest `widgets`（宿主内存） | 无 | 能用 | 否 |
| `ctx.home` | 只给接管主页的插件；布局在 localStorage，组件清单从引擎 `GET /agent/widgets` 拿 | 写主页布局 | 普通插件没有 | 组件清单要引擎 |
| `ctx.spaces` | 宿主的 Space 与 Ribbon 状态。能力 `spaces` | 改用户的 Ribbon | 能用 | 否 |
| `ctx.desk` / `ctx.summary` | 宿主内存（登记的伴随面、卡片）；只在装了 Tangu 的桌面 | 加界面 | 未核实 | 否 |
| `ctx.tts` | 用户选的朗读模型；报错 `tts_unavailable` / `tts_no_model` | 出声 | 未核实 | 否 |
| `ctx.account` | **云端**：用户的 Forsion 账号 | 登录 / 登出 | 沙箱、舞台里都是未登录 | 否 |
| `ctx.agent` | 引擎里 Muse 的接口；只给 Agent 自己的 Space 插件（今天只有 Muse） | 改它的待办 | 未核实 | 要引擎 |
| `ctx.internals` | 宿主状态的冻结副本；`internals-raw` 是活的宿主模块；只在 Electron 桌面 | raw 什么都能动 | 沙箱算桌面 | 否 |
| `ctx.net` | 主进程代发请求，按 manifest `network` 放行 | 发网络请求；`download` 往当前本机智库里新建文件 | 沙箱读开发副本里的 `network` | 否 |
| `ctx.sites` | 主进程；用户在 Forsion 自己的窗口里逐个允许的网站，按插件存在本机，不同步。清单要写 `userSites`；只在桌面 | 弹许可窗口、打开隐藏网页、发网络请求 | 沙箱里要重新允许 | 否 |
| `ctx.ui.mountVideoPlayer` | 主进程读视频，每次读都核对 `ctx.sites` 的许可 | 播放；不存进度 | 沙箱里要重新允许 | 否 |

### 身份与路由

- 视图类型是 `plugin:<插件 id>:<视图 id>`；商店装的插件 id 是安装目录名（`market-<UUID>`），其余是 manifest 的 `id`，manifest 没写或写得不合法时用目录名。
- 捆绑包的**引擎路由**挂在**安装目录名**下，不按 manifest 的 id：引擎按目录名的原样拼写挂，匹配时不分大小写；`ctx.tangu.request` 请求的是 `/extensions/<目录名小写>/<引擎插件 id>/<路径>`。目录名小写后要匹配 `^[a-z0-9][a-z0-9-]{0,63}$`，否则直接抛错。

### 渲染出来的正文里的双链

`mountMarkdown`（以及 `vault: true` 的 `mountMarkdownEditor`）把 `[[…]]` 当作链进用户库的链接。Markdown 解析会先把字符实体解码再找双链，所以正文里实体编码的方括号（`&#91;&#91;x&#93;&#93;`）**也会变成链接**（11-23 用装着的解析器核过），插件自己过滤字面的 `[[` 挡不住。不是用户自己笔记的文本（模型输出、导入的数据、演示内容），又不该链进库的，就按纯文本或代码渲染，别靠自己过滤 `[[`。

### 沙箱和舞台里有什么

| | 插件沙箱（`plugin_sandbox`） | 演示舞台（`ctx.stage`） |
|---|---|---|
| 引擎 | 没有（指向一个死端口），外部模式 | `engine: 'none'` 没有；`engine: 'scripted'` 是照 `engine.json` 回放的本机引擎，但仍是**外部模式**，上面过桌面那道门的接口一律被拒（个人日历例外，回放引擎照样给） |
| 库 | 自己一个，起初是空的，重启沙箱还在，`reset` 清掉 | 拷一份 `<fixture>/vault/`，每次打开都重拷 |
| 插件数据 | 自己一份，起初是空的 | 不拷进去 |
| 账号 | 未登录 | 未登录 |
| 个人日历 | `myCalendar` 是 `unknown` | `engine: 'scripted'` 时读 `<fixture>/human/CALENDAR.db` |
| 谁能用 | 你正在写的开发副本 | 只有**已安装**且声明了 `stage` 的插件（沙箱里的会被拒）。开发副本盖着同 id 的已安装插件时也调得通，但舞台装的是**已安装**的那份和它的 fixture，不是你手上的副本 |

舞台的演示数据这样放：`<fixture>/vault/…` 是舞台的库（笔记、`.db` 表）；`<fixture>/engine.json` 是 `engine: 'scripted'` 必需的（只要日历就写 `{ "runs": [] }`）；`<fixture>/human/CALENDAR.db` 是「我的日历」，一张普通数据库表，≤ 8 MB，格式见下文「演示舞台 `ctx.stage`」一节。然后 `ctx.stage.open({ fixture, engine: 'scripted', clock, plugins, includeSelf })`。

还没核实的：沙箱和舞台里到底有没有 `ctx.tangu`、`ctx.desk`、`ctx.tts`；沙箱里 `ctx.account` 的实际表现（「未登录」是从它独立的家目录推出来的）。

## 动画：自己画的界面都要有（2026-12-24 起）

Forsion 自己的界面里，刚发生的变化都会动一下，让人看清楚是哪里变了。插件自己画的界面也要这样。纯数据主题、只加命令或只用宿主零件拼出来的视图不用另写。

### 什么时候该动

| 时刻 | 怎么动 | 用什么写 |
|---|---|---|
| 换一页、换一题 | 新内容淡入，从下方上来一点；旧的直接消失 | 整块一起来用 `data-motion="enter"`（4px）；是一列就用 `"list"`（8px） |
| 列表依次出现（用户刚触发的） | 同上，每行比上一行晚 25ms，第 5 行往后和第 5 行同时 | `data-motion="list"`，写在容器上 |
| 答对、答错、成功、失败 | 颜色渐变到位，对勾淡入；错的那一行左右轻晃一次（±4px） | 晃动用 `data-motion="shake"`，其余用关键帧 |
| 同一个东西从一处挪到另一处 | 从原来的位置滑到新位置，不是一处消失、另一处出现 | `ctx.ui?.slideFrom?.(el, was)` |
| 进度变了 | 从刚才的长度走到新的长度 | 节点一直留着，用 `transition` |
| 图或内容晚到 | 先把位置留好，到了再淡入，周围的东西不跳 | `data-motion="enter"` |
| 点开、收起一块 | 展开、收起 | `data-motion="collapse"` 和 `"chevron"` |
| 正在播放、正在处理 | 对应的小图标循环动，停了就停 | 关键帧循环 |

不动的：刚打开视图就有的、从存档恢复的、滚动进来的内容；视图最外层（宿主切视图时已经淡入一次）；菜单、提示框、对话框这些宿主零件（自带动画，别再包一层）。

### 先用宿主现成的

`data-motion="enter"`、`"list"`、`"shake"`、`"collapse"`、`"chevron"`，`ctx.ui.slideFrom`，原生 `<details>` / `<dialog>` / `popover`，以及 `ctx.ui` 的菜单、对话框、提示框、分段控件，动画都由宿主负责，写法见[可复用界面组件](./ui-components.md)「宿主自动给的动效」。宿主没有的（颜色渐变到位、对勾淡入、正在播放）再自己写关键帧。

`"list"`、`"shake"`、`ctx.ui.slideFrom` 是 2026-12-26 加的，2.15.16 和更早的版本没有：在那些版本上界面照常显示，只是这几处不动，不用另写一份。

### 自己写时的规矩

- 时长和缓动只用宿主的：`--duration-instant` / `--duration-fast` / `--duration-base` / `--duration-slow`（100 / 150 / 200 / 250ms）；出现用 `--ease-surface`，离开用 `--ease-exit`，颜色和透明度用 `--ease-calm`，大块布局挪动用 `--ease-drawer`。
- 一次变化从开始到停下不超过 250ms，错开的延迟也算在内。「正在播放」这种循环除外。
- 不挡输入：动到一半，按键和点击照常生效，不等动画放完。
- 只有刚发生的那一处动。点一行打勾，动的是这一行，不是整页。
- 只动透明度、`translate`、`scale` 和颜色，不动宽高和边距。想让自定义属性本身渐变（数字滚动、底色浓度），先用 `@property` 登记它的类型。
- 同一个元素上的两条动画别写同一个属性：后一条会整个盖掉前一条，不会叠加。宿主的 `shake` 可以和 `enter` 或 `list` 的进场同时放，不会互相盖。你自己给这个元素写了 `animation`，宿主的就整条不放了。
- 不做动画强弱、开关之类的设置项。动画风格由用户在 Forsion 的外观设置里选，插件不读也不写 `<html>` 上的 `data-motion-theme`、`data-motion-fade`。

### 两个容易踩的坑

1. **整页重画时 `transition` 不会动。** `el.innerHTML = …` 换掉了节点，新节点一出来就是终点的样子，`transition` 没有起点。最常见的是进度条：写了 `transition: width .3s`，因为每次点击都整页重画，实际从来没动过。两种办法：会连续变的东西（进度条）只建一次，放在重画的那块外面，以后只改样式，用 `transition`；非重画不可的用关键帧，并且只在刚发生时挂上。`data-motion` 也一样：写死在模板里，每次重画都是新节点，每次都会再放一遍。动到一半又重画，新节点直接到终点就可以；想接着放，重画前读 `row.getAnimations()[0]?.currentTime`，重画后从延迟里减掉它（延迟可以是负的）。别拿时钟去推算，会往前蹦一帧。
2. **减少动态效果时，自己写的延迟会晚一拍。** 宿主的 `data-motion` 和 `ctx.ui.slideFrom` 已经处理好，不用判断。自己写了带延迟的关键帧才要管：用户开了系统的「减少动态效果」或 Forsion 的「只淡入淡出」时，2.15.16 和更早的版本只把时长压到接近 0，不压延迟，内容要空等一会儿才出现，所以 `ctx.app.motion?.().reduce` 为真时一条都不要挂（两个开关都算在内；没有这个接口就看 `prefers-reduced-motion`）。之后的版本在插件界面里连延迟一起去掉。靠延迟防闪的（进度圈 300ms 后才出现）写 `animation-delay: 300ms !important` 留住。

### 最小例子

一张能翻页、能打勾、带进度条的清单，两个坑都绕开了，可以直接抄：

```js
ctx.addStyle(`
.pk-bar { height: 6px; border-radius: var(--radius-pill); background: var(--overlay-medium); overflow: hidden; }
.pk-bar i { display: block; height: 100%; background: var(--accent); transform-origin: 0 0; transition: scale var(--duration-slow) var(--ease-surface); }
`)
ctx.registerView({ id: 'packing', title: { zh: '行李清单', en: 'Packing list' }, mount(el) {
  const items = Array.from({ length: 12 }, (_, i) => ({ name: `物品 ${i + 1}`, done: false }))
  const root = el.appendChild(document.createElement('div'))
  root.innerHTML = '<div class="pk-bar"><i></i></div><div class="pk-list"></div><button class="btn sm pk-next">下一页</button>'
  const bar = root.querySelector('i'), list = root.querySelector('.pk-list')
  let page = 0, just = null                       // just：刚刚发生了什么，下一次重画用掉

  function draw() {
    const now = just; just = null                 // 用完就清：同一页再画一遍不会重放
    bar.style.scale = `${items.filter((x) => x.done).length / items.length} 1` // 进度条一直是同一个节点，transition 就够
    list.innerHTML = items.slice(page * 5, page * 5 + 5)
      .map((x) => `<div class="pk-row"><button class="btn ghost sm">${x.done ? '✓' : '○'}</button> ${x.name}</div>`).join('')
    list.dataset.motion = now === 'page' ? 'list' : '' // 换页：一行接一行进来；别的重画都清掉
    list.querySelectorAll('.pk-row').forEach((row, i) => {
      if (now === i) row.firstChild.dataset.motion = 'enter' // 打勾：只有这一格动
      row.onclick = () => { const x = items[page * 5 + i]; x.done = !x.done; just = i; draw() }
    })
  }
  root.querySelector('.pk-next').onclick = () => { page = (page + 1) % 3; just = 'page'; draw() }
  draw()
  return () => root.remove()
} })
```

同一个东西换位置（比如单词从题目滑到词卡），重画前量一次，重画后交给宿主。从旧位置滑到新位置要 250ms，界面缩放和减少动态效果由宿主处理。行内元素（`<span>`）要写 `display: inline-block` 才滑得动：

```js
const was = box.querySelector('.pk-word')?.getBoundingClientRect() // 上一次还没滑完时，量到的就是半路的位置，会从那里接着走
redraw()
ctx.ui?.slideFrom?.(box.querySelector('.pk-word'), was)            // 没有旧位置、没挪动，就什么都不做
```

答错时晃一下，只在答完后的那次重画写上：

```js
if (now === 'wrong') row.dataset.motion = 'shake' // 左右各 4px，240ms；放完宿主会摘掉这个属性
```

声音播放时图标闪动，宿主没有现成的：

```css
@keyframes pk-pulse { 50% { opacity: 0.3; } }
.pk-speaker[data-playing] { animation: pk-pulse calc(var(--duration-slow) * 3) var(--ease-calm) infinite; } /* 放完、出错或换页时去掉这个属性 */
```

### 交付前自己过一遍

- 把每个会改变画面的操作过一遍：上一页、下一页、筛选、打勾、删除、数据到了。每个操作都是三步：改数据、记下 `just`、调同一个 `draw()`。没记 `just`，就还是直接换；只手改被点的那一行、不调 `draw()`，进度条和计数就跟不上。
- `check-plugin.mjs --style` 只看代码里有没有动画，看不出漏了哪一处，不能代替这一步。
- 看一眼重画的那段 HTML：进度条，或别的靠 `transition` 变大小、变位置的东西在不在里面？在里面就不会动，挪出来，只建一次。
- 改一处小东西（打勾、改名），别的行有没有跟着又动一遍？
- 在设置 → 外观打开「只淡入淡出」，翻页时内容是不是马上就在？
- 连着快速点「下一页」，会不会卡住或丢掉一次？

## 工具的校验报错要点出哪一格（2026-11-23 起的写法建议）

引擎插件的工具收到的参数、或代码要存的文档没通过校验时，把**字段路径和缺了什么**写进工具结果，比如 `data.example: missing "zh"`，别只回一句「不符合格式」。模型只能改它看得见的错：Showcase 的 `showcase_save_deck` 曾只回「The deck does not match the Showcase v1 schema.」，校验器明明知道错在 `data.example`、缺的是 `zh`，改稿的 Agent 却一直改不对。

`check.mjs` 里留一条负对照：故意写错一格，断言报错里点出了那一格。这样以后有人把报错改回笼统的一句，检查会红。

这不需要宿主改什么，是插件自己的写法。

## 商店身份与安装目录

商店给每个条目一个不会变的 ID,新上架的条目装进 `plugins/market-<ID>/`,和显示名无关,所以显示名可以重复。装在这种目录里的插件以目录名为运行身份:包里的引擎插件照常按目录名挂路由,单独上架的引擎插件 id 变成 `market-<ID>`、数据目录在 `plugin-data/market-<ID>/`,它的工具名会被宿主改写成带哈希的唯一名字(两份同 id 的插件互不顶替)。包里 Space 配方照旧用 manifest 的 `id` 写自己的视图(`plugin:<id>:<视图>`),装在 `market-<ID>` 下时宿主会换成运行身份(2.13.8 起;更早的版本上这样的 Space 不出现)。别的插件在 `requiresPlugins` 里写你 manifest 的 `id` 照样认得到,前提是只装着一份;想让用户从商店一键装上你,对方还要写 `market: "market-<ID>"`,商店只按 slug 精确匹配,不按显示名猜。这种条目要 2.13.4 之后的桌面版本才装得了,旧版本会提示先升级 Forsion。更早上架的条目保留原来由显示名推出的目录名;其中带引擎插件的包在桌面 2.13.3 及更早的版本上,目录名和 manifest `id` 不一样时页面调不到包里的引擎插件(每次调用都是 404,不报错)。

## 上架与更新

投稿时可以写标签(最多 8 个)、长描述、支持的平台(`desktop` / `macos` / `windows` / `linux` / `android` / `ios` / `web`)和 Forsion 版本范围:最低版本含本身,最高版本不含。包里 manifest 的 `minAppVersion`、`maxAppVersion`、`platforms` 优先于投稿表单。商店首页按这些筛选,安装前桌面和手机会再核一遍包里的 manifest,版本或平台不符的不下载、不写盘。手机上的插件只跑页面里的 JS,所以写了 `android` 的在 iPhone 和 iPad 上也算支持。只写 `ios` 的不算支持安卓。每个条目有公开的评论区,新评论发到你(投稿账号)的收件箱,回复也通知被回复的人;你可以在评论区关掉全部或某一个插件的评论消息,评论照样公开。

发新版或改商店信息时,在「投稿」里选中你的条目:ZIP 拖进新包,GitHub / npm 先在原渠道发新版本再点「检查新版本」。版本号只从包里或上游读(技能写在 SKILL.md 的 `version` 或 `metadata.version`),要比商店当前的高。提交前会先检查一遍,列出读到的类型、版本、图标和 README,你确认后才提交。简介、标签、长描述和版本要求可以单独编辑,不用传包。已上架的条目改了都要过审,通过前商店照旧,审核结果发到你的收件箱。GitHub 来源过审时商店会记下那个 release 包的哈希,用户装的时候核对:过审后别在同一个 tag 下替换 release 资产(装不上),要改就发新 tag 再「检查新版本」。

用户那边(桌面 2.13.8 起):商店插件**缺省自动更新**,新版本在后台下好、下次启动时换上;用户可以在「可更新」页关掉全局开关,或在插件详情页单独关掉。换版前桌面会把旧版本留在本机(每个插件最近 2 份,放在 `~/.forsion/.plugin-versions/`),用户能一键回退;回退或从「版本」页装旧版后,这个插件会固定在那一版,不再自动更新,直到用户点「恢复自动更新」。**回退只换插件文件,你的数据(工作文件夹、`plugin-data`、设置)不跟着回退**:新版要改数据格式时,让旧版读到新格式也不至于出错(忽略不认识的字段、别把旧数据原地改写成旧版读不了的样子),或者把新格式写到新文件里。核心插件(Extend、日历、Computer Use)跟桌面版本走,不在此列。

## 商店来源（2026-11-08 起）

插件可以在商店左栏的「来源」分组里加一个条目，指向你自己维护的一份目录 `forsion-store.json`。**来源只交目录**：卡片、详情、下载、校验、安装、更新和卸载都由商店照常处理，你不画界面，也拿不到商店的页面挂载口（`registerStoreView` 仍只给 Extend）。用户也可以点「来源」旁的 + 直接贴地址，不需要插件。

在 manifest 里声明（一个插件最多 4 个）：

```json
"storeSources": [
  { "id": "main", "title": { "zh": "图片 Skills 大全", "en": "Image skills" }, "index": "github:pixel-lab/image-skills", "icon": "image" }
]
```

- `id`：插件内唯一，`^[a-z0-9][a-z0-9-]{0,31}$`。`title` 写字符串或 `{ zh, en }`；`icon` 可省，从 `image` / `sparkles` / `palette` / `wrench` / `bot` / `package` / `globe` / `crown` / `coins` 里挑，认不出的按地址类型给缺省图标。
- `index`：目录在哪。`github:owner/repo`（读默认分支根目录的 `forsion-store.json`；`https://github.com/owner/repo/tree/<ref>/<目录>` 指定分支和子目录）、`npm:<包名>`（读 `latest` 版本包根的 `forsion-store.json`，按 registry 的 sha512 校验）、或一个 `https://` 地址直接指向 JSON；`forsion-git:owner/repo`（Forsion Git 上的私有仓，读默认分支根目录的 `forsion-store.json`；`https://git.forsion.net/owner/repo/src/branch/<ref>/<目录>` 指定分支和子目录）由 Forsion 服务端按当前登录的账号去读，只有这个人有读权限的仓库才读得到——没登录时来源页给「登录 Forsion」引导，读不到时说「仓库不存在或没有读权限」（两者故意不分开），这台服务器没开 Forsion Git 时说「还没开通」。私有目录只在内存里按账号留副本，不写进磁盘缓存，换了账号会重新读。
- 插件启用时来源出现，停用或卸载时消失；用户可以在来源页右上角「⋯」里停用你的来源。来源没了，从它装的东西留着，只是不再自动更新。

`forsion-store.json`：

```json
{
  "schema": 1,
  "title": { "zh": "图片 Skills 大全", "en": "Image skills" },
  "author": "Pixel Lab",
  "description": "海报、电商图、封面……",
  "items": [
    {
      "id": "poster", "type": "skill", "version": "1.2.0",
      "name": { "zh": "海报排版", "en": "Poster layout" },
      "summary": "按尺寸与层级规则排一张活动海报。",
      "tags": ["海报", "排版"], "icon": "icons/poster.png", "readme": "# 海报排版\n…",
      "minAppVersion": "2.13.8",
      "package": { "github": "pixel-lab/image-skills", "ref": "v1.2.0", "commit": "3b1f0c9e5a7d2e4b6c8a0f1e3d5b7a9c2e4f6a8b", "path": "skills/poster" }
    }
  ]
}
```

- `type` 与商店投稿同一套：`skill` / `amadeus-plugin` / `plugin` / `agent` / `space` / `theme`。`id` 在目录内唯一，`^[a-z0-9][a-z0-9-]{0,47}$`，**发出去就别改**：装进本机的目录名、更新时认的都是它。
- `package` 四选一：`{ "github", "ref", "path"? }`（下这个 ref 的仓库归档，`path` 只取其中一个目录）；`{ "npm", "version", "integrity"? }`（版本必须等于条目的 `version`，没写 `integrity` 时按 registry 记录的 sha512 校验）；`{ "url", "sha256" }`（必须带 sha256）；`{ "forsionGit": "owner/repo", "ref", "path"? }`（Forsion Git 私有仓：服务端按装的人的账号下这个 ref 的整仓归档，`path` 只取其中一个目录；装的人要登录、要对这个仓库有读权限；`ref` 写分支、标签或提交号，不存在会报「没有那个分支、标签或提交」）。
- **钉提交（`commit`，2026-11-21 起）**：GitHub 和 Forsion Git 两种包可以加 `commit`（40 位小写十六进制的完整提交号）。写了就按这个提交下载，并用归档自带的提交号（`git archive` 写在 zip 注释里的那个）核对，对不上不装；`ref` 本身写成 40 位提交号也算钉住。不写 `commit` 时，往分支或标签推一次，之后新装的人拿到的代码就变了、目录里的版本号却没变，所以建议发布时一并写上。`ref` 照旧必填：老版本 App 不认识 `commit`，会照 `ref` 装。`commit` 写错（短提交号、不是字符串）这一条会被跳过，不会退回去按 `ref` 装。没钉的条目，装完会把实际装到的提交记进出处；同一个版本号换了提交，自动更新会停下等用户点（这个核对查的是「下错了提交」，不是防伪造的校验值）。
- 相对路径的 `icon` 按目录所在位置解析（npm 和 Forsion Git 私有仓没有可公开访问的位置，写完整的 `https://` 地址）。最多读 1000 条、单条 README 64 KB，坏条目跳过不影响其他条。包里 manifest 的版本与平台要求照样生效，和商店里的条目一样。
- 更新：改目录里的 `version` 和 `package`。商店按用户的自动更新设置照常更新；**包的出处变了（换了仓库、npm 包名或下载域名）自动更新会停下**，等用户自己点。
- 装进本机的身份是 `src-<来源哈希>-<条目 id>`，`requiresPlugins` 的 `market` 字段认不到来源里的条目。用户第一次从某个来源安装、以及每装一个会运行代码的条目（插件、Agent、Space）前，商店会在详情页侧栏让用户确认一次；来源里的东西标着「未经 Forsion 审核」。

### 收录的技能（skills.sh）与 Tangu 的商店结果（2026-11-23 起）

商店内置一个来源 `skills.sh`（来源 id `25aae625`）：来源页展示榜单并支持实时搜索。选中技能后，服务端核对仓库、锁定提交并读取安全审计，详情标着「Forsion 收录 · 未经人工审核」。卡片 id 是 `src_25aae625_<条目 id>`，装进本机的文件夹是 `src-25aae625-<条目 id>`。

Tangu 的 `search_marketplace` / `get_marketplace_plugin` / `recommend_marketplace_plugin` 结果（也就是对话里那张商店卡片的数据）每条在原有字段之外多两项，老服务端不发、读的一方要按可选处理：

| 字段 | 形状 | 含义 |
|---|---|---|
| `origin` | `{ kind: 'forsion', publisher: 'official' \| 'developer' }` 或 `{ kind: 'collected' \| 'source', sourceId, sourceTitle }` | 出处。没有 = Forsion 开发者投稿。`collected` = Forsion 收录（skills.sh），没经人工审核 |
| `requirements` | `{ cli, apiKeys, desktopOnly, scripts, auditWarn }` | 要装命令行工具、要哪些 API Key（变量名）、只能在桌面用、带几个脚本、外部安全审计给了中风险 |

坏掉的 `origin` / `requirements` 只丢这一项，条目照常。商店和 Tangu 优先搜索 Forsion 技能。未命中时，Tangu 在 `skillsSh` 中返回候选的仓库、技能名和目录 ID（`skills.sh/owner/repo/skill`）。用 `get_marketplace_plugin` 读取该 ID 的详情，随后可用返回的商店卡片 ID 推荐安装。装不装仍然由用户在卡片上点。

写技能时两条相关约定：
- SKILL.md frontmatter 写 `disable-model-invocation: true`（和 Claude Code 同义）= 只在用户点名时用：它不进 Agent 看到的技能目录，Agent 自己 `use_skill` 会被拒；用户在对话里用 `/skill` 点了它的那一轮才放行。设置和技能选择器里照常列出。
- 技能文件夹里的 `.forsion-adapt.md` 是保留文件名：收录技能的「适配说明」（原文写给 Claude Code / Codex 的地方在 Tangu 里怎么对应），由安装流程写入，`use_skill` 在本机会话里把它放在正文前面（最多 1200 字）。只对从商店来源装进来的技能（文件夹名 `src-<来源 id>-…`）算数；包里自带的同名文件安装时会被删掉，项目目录或插件包里的技能放这个文件不起作用。

## 平台账号与登录信息（桌面 2.13.8 起）

有些平台的内容要登录才取得到（B 站会员、高清、被风控的视频）。`ctx.app.platformAccounts` 让插件用**用户在内置浏览器里登录的那个账号**去取，插件自己不存登录信息：

```js
const acc = ctx.app.platformAccounts            // web / 手机 / 旧宿主没有 → 不显示任何账号入口
const st = await acc?.status('bilibili')        // { state: 'connected' | 'expired' | 'none', name? }
await acc.connect('bilibili')                   // 只在用户点击时调:弹 B 站自己的登录页（扫码），登好自动关
const cookie = await acc.cookie('bilibili')     // Cookie 请求头;没登录 / 用户不允许 → null
```

- 目前只有 `bilibili`（`platforms()` 列出当前宿主支持的）。平台名单由宿主写死，不能传任意域名。
- 登录信息只在内置浏览器里（与内置浏览器共用登录状态），不进智库、不参与在线同步。`pasteCookie(platform, text)` 是给高级用户的兜底，也是写进内置浏览器。`disconnect` 会让内置浏览器退出这个平台，并撤回所有插件的授权。
- 授权按「插件 × 平台」：用户在你的插件里点了连接 / 粘贴即视为同意你的插件使用；没授权过的插件调 `cookie()` 时，宿主先弹框问用户。
- **登录信息别写进智库、日志、插件数据或提示词。**要交给 Agent 跑的脚本，放进 `POST /agent/runs` 的 `secret_env`（如 `{ "BLUEBIRD_COOKIE": cookie }`）：它只在内存里、只给这次 run 的 `run_bash` 子进程，脚本打印出来也会在交给模型前被替换成 `[REDACTED:名字]`；远程来源的 run 不收。变量名须全大写（`^[A-Z][A-Z0-9_]{2,63}$`），最多 8 个，不能用 `PATH`、`TANGU_*`、`FORSION_*` 等保留名。旧引擎会忽略这个字段（等于不带登录去取）。提示词里只告诉模型「变量已经设好、不要打印」。
- 只有 `run_bash` 拿得到 `secret_env`，`run_background` 起的后台进程拿不到。Cookie 这种 `a=b; c=d` 的值会逐项打码。打码挡的是无意中打印；变量交给了模型能编程的 shell，存心编码绕得过，所以只交给你信任的脚本要用的东西。
- 插件运行在宿主渲染层里，「插件 × 平台」授权是给用户的同意框，不是插件之间的隔离边界。
- 只把登录信息交给本机引擎（`127.0.0.1` / `localhost`），配成外部引擎时别带；交给脚本前按**真实主机名**确认是这个平台的网址，脚本里也只对该平台主机带 Cookie。

## 插件设置（2026-11-18 起）

装了的插件里有设置的，都列在「设置 › 扩展 › 插件设置」下面：一个插件一项，按显示名排；超过 8 个时只列最近打开的 5 个，最后一项「另外 N 个…」打开全部插件的列表（带筛选）。关着的插件照样列着、画成灰的，点进去是一张「已停用 · 启用」卡片，存过的设置不会动。设置搜索也能按插件名和你给的别名找到它。

每个插件的设置页是一张宿主画的身份卡（图标、名字、`版本 · 内置 / 商店 / 本地`，插件有 Space 时一颗「打开插件」，右端是启用开关），下面是插件的设置，**一律用宿主的设置零件画**。卸载、自动更新留在「插件」管理页；那里的插件详情页不再画第二份设置，只给一颗「设置」直达这一页。

新写的设置页用 `ctx.registerSettingsPage` 把整页描述成数据，宿主来画：

```js
ctx.registerSettingsPage?.({ title, keywords, mount(page) { page.update({ groups }); return cleanup } })
```

- `mount` 在页面打开时调，里面调 `page.update({ groups })`（或 `{ state }`），零件和规则与 `ctx.ui.mountSettingsPage` 同一份（每组每项一个不变的 `id`，`update` 是整份替换，开关 / 下拉的回调 reject 会弹回去，清单外的内容放 `custom` 块）。返回的收尾在页面关掉、插件停用或重载时调，之后旧页面上的回调不会再调。
- `title` 可以传函数，切语言时跟着变；页面里的文字请在 `ctx.subscribeLocale` 里重新 `update`。`keywords` 是给设置搜索的中英别名。`id` 不写就是 `'main'`，同 id 再注册一次会替换掉旧的。
- 老接口照旧能用，作者不用改，画在同一页上：`ctx.registerSetting` 的行进「通用」组（开关、范围小的数字用步进器、其余是输入框；值照旧存在 localStorage `plugin.<插件 id>.<key>`）；`ctx.registerSettingsView` 的面板每个一组、排在「通用」后面，是一块自定义块。引擎插件 manifest 的 `settings.fields` 也换成零件：section 开一组，toggle 是开关，select 是下拉，number 是步进器或输入框，text 是输入框（`secret` 是密码框），textarea 和 image-list 是自定义块，note 是一行说明，link 是一颗「打开」按钮；开关、下拉即时保存，输入框失焦保存，和原来一样。
- 自绘面板里只是调了一下 `ctx.ui.mountSettingsPage` 的，换成 `registerSettingsPage`。
- **插件不许仿宿主的 `.settings-*` 样式**：零件是宿主的，按端排版、跟着宿主改；抄一份的样子在手机上会错位，也跟不上以后的变化。要宿主的样子，就在 `custom` 块里用 `ctx.ui.mountSettingsItem` 挂零件。
- 2026-11-18 之前的宿主没有 `registerSettingsPage`：先探测，没有就照旧 `registerSettingsView` + `ctx.ui.mountSettingsPage`（内置的「语音输入」插件就是这么写的）。

## 敏感设置项

引擎插件的文本设置可以声明 `secret: true`，宿主会显示密码框（`textarea` 也会转为单行密码框）。这只遮挡界面；值仍使用现有本机插件设置存储和已认证的设置接口，不新增加密。旧宿主会忽略这个可选字段。

## Mini Panel 扩展

插件内的 Space 可以声明专用 Mini 视图，只提供当前能力的快捷操作；宿主的“在主面板显示”会携带当前实体参数。未适配的 Space 不出现在 Mini 中，随插件禁用的适配会自动撤下。见 [Mini Panel 开发](./mini-panel-development.md)。

插件也可以不创建完整 Space，直接用 `ctx.openMiniPanel?.(viewId, options)` 打开已注册的紧凑视图；`mainViewId` 指定“在主面板显示”的去向。2.13.8 起桌面能同时开几扇 Mini：同一个 `viewId` 再开是叫出已开的那扇，想让不同内容各占一扇就传稳定的 `key`；满 6 扇时宿主自己提示用户，见 [Mini Panel 开发](./mini-panel-development.md)「多开」。需要宽屏独立工具页时用 `ctx.openFloatingPanel?.(viewId, options)`。宿主自动添加插件命名空间并负责窗口生命周期。见 [Floating Panel 开发](./floating-panel-development.md)。

### 统一打开入口 `ctx.workspace.open`(2.13.8 起)

**视图里的链接**可以在点击回调中调用 `ctx.workspace.open({ view: 'board', params: { id } }, { event })`。工作台默认把已有主视图放进可编辑的居中预览，连续点链接共用一份前进、后退记录。转到其他位置时带走最新视图参数。预览不会写入 Space 布局。

要直接分屏，传 `{ mode: 'split', event }`。`mode` 支持 `preview`（预览）、`current`（当前页）、`newTab`（新标签）、`split`（分屏）和 `newWindow`（独立窗口）。传入点击事件后，用户的 ⌘／Ctrl 点击优先开新标签。省略 `mode` 时采用用户的「先预览链接」设置，关闭后沿用原来的停靠方式。显式指定 `layer` 或 `form` 也沿用原规则，不要和 `mode` 同时传。

仍然只能打开自己注册的视图。预览要求支持 `main`，结果为 `layer.float === 'space'` 和 `form === 'main'`。分屏需要多栏布局和可复制的视图，新窗口需要支持独立窗口的桌面宿主。指定位置不可用时请处理 `ok: false`。旧宿主可能忽略 `mode`。

上面几种打开方式(`openView` 停靠、`openMiniPanel` 小窗、`openFloatingPanel` 浮窗)现在是同一个入口的几种写法:**放在哪**(`layer`)和**长什么样**(`form`)分开写。旧的三个照旧可用,宿主内部转到这里;新代码可以直接写:

```js
const open = ctx.workspace?.open
if (open) {
  await open('board', { layer: { dock: 'right' } })                              // = openView('board', { location: 'right' })
  await open({ view: 'board', params: { id } }, { layer: { float: 'desktop' } }) // = openMiniPanel,紧凑视图按 forms 挑
  await open('board', { layer: { float: 'desktop', pin: true }, form: 'main' })  // = openFloatingPanel,并且置顶
  const r = await open('board', { layer: { float: 'space' } })                   // 一张卡浮在当前 Space 之上
  if (r.ok) r.close?.()
} else ctx.openView('board')                                                     // 旧宿主
```

| `layer` | 落到哪 |
|---|---|
| `{ dock: 'main' \| 'left' \| 'right' \| 'bottom' }` | 停靠在工作台里,同 `openView` 的 `location`;样子由位置定(左右栏都是 `side`) |
| `{ float: 'desktop', pin? }` | 系统小窗:`form: 'mini'`(缺省)是 Mini Panel(缺省置顶,`pin: false` 不置顶、拖到屏幕边也不折起来;可多开、按 `key` 复用,位置和大小按实体记、重启后还在),`'main'` 是 Floating Panel(缺省不置顶,`pin: true` 才盖在别的应用上) |
| `{ float: 'desktop', pin? }` + `form: 'bare'`(2026-11-26 起) | 桌面小窗:透明、没有边框和卡头,浮在其他应用上面,全由视图来画(桌宠这一类)。要在 manifest 声明 `desktopWindow`,第一次用时宿主问用户一次;开不了时回落成窗口里一张同样没有卡头的卡。见[桌面小窗开发](./desktop-window-development.md) |
| `{ float: 'space', anchor? }` | 一张卡浮在当前 Space 的三栏之上;切到别的 Space 时藏起来,回来原样 |
| `{ float: 'window', anchor? }` | 一张卡浮在整个窗口之上,切 Space 也留着 |
| `{ float: 'view', host, anchor? }` | 一张卡浮在你视图里的某个元素(`host`)里 |

后三种和 `ctx.ui.float` 是同一套浮层(六个锚点、用户可拖到别的角),区别是里面挂的是你注册的**整个视图**,不是一块自己画的 DOM:宿主画卡头(标题、「在主面板显示」、关闭),视图的 `mount` 照常拿到 `view`(`surface` 是 `'mini'` 或 `'floating'`;`showInMainPanel()` 把当前参数带去主区打开、收掉这张卡)。插件停用或重载、视图被反注册、你调 `close()`、用户点关闭,都会收掉。同一视图 + 同一 `key` 再开 = 叫出那张、换成新参数,参数本身不算身份。

卡记在哪(2.13.8 起):
- `space`:这个 Space 开着哪些卡(视图、当前参数 —— 包括视图自己用 `view.setParams` 改的、样子、`key`、锚点)跟这个 Space 的布局一起存。重启、切回这个 Space、撤销「恢复默认布局」时开回来;你的插件晚于布局加载也没关系,视图注册上来那一刻再开。用户点「恢复默认布局」时一起收。关掉再开,回到用户上次在这个 Space 拖到的角。插件停用时收掉的卡,重新启用后不会自己回来。
- `window`:锚点按「视图 + key」记在本机;卡本身不跨重启。
- `view`:卡归你的视图管,视图每次挂上时自己再开;锚点按「视图 + key」记在本机,不写进宿主视图的参数。

**声明样子 `forms`**:`registerView` 时写 `forms`,说明这个视图能以哪几种样子出现:

```js
ctx.registerView({ id: 'board', title, mount, forms: { main: true, side: true, mini: { view: 'board-mini' } } })
```

不写 `forms` = 什么样子都行(和以前一样)。写了,没列出的就是不支持。`mini: { view }` 指一个本插件的紧凑视图(相对 id):以后凡是用 Mini 样子打开 `board`(桌面 Mini、浮层卡),里面显示的都是 `board-mini`,「在主面板显示」回到 `board`。它取代了 Space 配方 `mini` 里「哪个紧凑视图配哪个主视图」那一半;配方的 `mini` 照旧可用。`bare: true`(2026-11-26 起)说明视图能不带卡头、自己画全部,先看 `ctx.workspace.forms?.includes('bare')`,旧宿主不认。

**回落规则**(要的样子不支持时):

1. 停靠:位置决定样子,传的 `form` 不看。不支持就按梯子换位置:主区 → 右栏 → 底部;左 / 右 → 主区 → 底部;底部 → 右栏 → 主区。没有底部面板的宿主(手机、卫星窗)底部当右栏。一个停靠样子都不支持(只有 `mini`)时,浮在当前 Space 之上;连 `mini` 也没有(比如 `forms: {}`)就回 `'unsupported'`。
2. 浮起来:`form` 缺省 `'mini'`,`'side'` / `'bottom'` 当 `'main'`。`mini` 不支持 → `main`;视图本身不支持 → `mini`。
3. Mini 样子里显示 `forms.mini.view`(没注册就用视图本身);没写就是视图本身。紧凑视图只认本插件的。没写 `forms` 的视图用 `openMiniPanel` 打开时和 2.13.7 一样,Mini 里就是它自己。
4. 网页没有 Mini 窗口:`{ float: 'desktop' }` 的 Mini 样子降成浮在窗口里的卡;手机上是贴底的半屏抽屉,`main` 样子停靠主区(手机上占满一屏的面板就是主区)。Space 作用域的卡在手机上贴在底栏上方。
5. Mini 窗、Floating Panel 窗这类没有工作台的窗口里,`space` / `window` / `view` 三档打不开。
6. `bare`(2026-11-26 起):视图没声明 `bare` 就当 `mini`;桌面层开不了桌面小窗(没声明 `desktopWindow`、用户拒过、网页、手机)时回落成 `window` 层的 `bare` 卡,浮在窗口里的三档直接开成那一档的 `bare` 卡(都没有卡头,`view.surface` 是 `'floating'`)。

返回值 `{ ok: true, layer, form, close? }` 说明回落之后实际落到哪(Mini / Floating Panel 那种系统小窗没有 `close`,`bare` 的桌面小窗有);打不开是 `{ ok: false, reason }`:`'unknown-view'` 不是你注册的视图,`'unsupported'` 声明的样子一个都用不上,`'unavailable'` 这扇窗开不了,`'limit'` Mini 开满了(宿主已经告诉用户,`limit` 是上限),或者这个插件的桌面小窗已开满 3 扇(宿主不提示),`'disabled'` 插件已停用。参数形状不对同步抛 `TypeError`。插件只能开自己的视图。除了 `form: 'bare'`,`{ float: 'desktop' }` 只是 Mini / Floating Panel 换个写法;组件浮层 `ctx.ui.float` 仍然没有桌面档。

View 内需要输入框和模型选择时，使用 `ctx.ui.mountChatBox`；它复用宿主组件，并由插件显式处理提交。不要模型选择时传 `modelPicker: false`；底排工具栏用 `toolbar`，`#` 这类补全用 `suggest`（2026-11-02 起可以传一组，例如 `#` 与 `[[` 各一份，传之前先看 `ctx.ui.chatBoxCapabilities` 里有没有 `'suggestMany'`；输入框在窗口下半部分时候选朝上开），在光标处插入文字用 `insertText`；要笔记那样的 `@` 日期 / 页面面板，传 `mentions` 并用 `onMention` 接手（2026-11-20 起，先看能力表里的 `'mentions'`）；要加粗、列表这些格式，传 `format: 'inline' | 'basic'`，值改为 Markdown，显示用 `ctx.ui.parseInlineMarkdown`（2026-11-21 起，能力表 `'format'`）。见 [可复用 UI 组件](./ui-components.md)。

设置类页面（账号、额度与积分、诊断、偏好）用 `ctx.ui.mountSettingsPage(el, { groups })` 交一份整页描述：每组有图标、标题、说明、右上角按钮和若干项（开关、数值、按钮、输入框、分段、下拉、「选了就执行」、步进器、代码 + 复制、额度条、空 / 加载 / 出错、自定义块），插件只给文字、值和回调，宿主用自己的设置零件画并按端排版——手机上开关、数值、单个按钮留在右边，输入框、步进器、两个以上的按钮换到下一行，「选了就执行」换成一枚按钮 + 半屏。清单外的内容放进 `custom` 块，块里用 `ctx.ui.mountSettingsItem` 挂单件。别再抄宿主的设置 CSS；2026-10-17 之前的宿主没有这两个接口，先探测，保留自己画的那套。见 [可复用界面组件](./ui-components.md)。

要在自己的内容上手写或圈画时（PDF 页、图片），使用 `ctx.ui.mountBoard` 把宿主白板引擎挂成一块透明层，不在手写时用 `ctx.ui.boardToSvg` 出静态图；视口与保存归插件。见 [可复用 UI 组件](./ui-components.md)。

以 `override: true` 接管了 `.pdf` 的文件类型，会接住所有「打开这份 PDF」的入口：文件树、最近使用、笔记里的 `[[x.pdf]]`，以及带页码或引语的 `[[x.pdf#page=3]]` 和聊天引用。带落点的那几种经 `mount(el, file)` 的 `file.onGoto?.(cb)` 把 `{ page, quote? }` 交给插件（2.13.2 之后的桌面版本；更早的版本把笔记链接和带落点的跳转交给内置阅读器）。回调可能在文件还没加载完、或标签刚从后台切回来时到达，先记下、能滚动了再跳。`![[x.pdf]]` 嵌入和「用内置阅读器打开」不在接管范围内。

标签被换到后台时，宿主把视图的 DOM 从文档里摘下来（不卸载，状态都在），换回来原样挂回；摘下期间量到的尺寸和滚动位置都是 0。2.13.3 之后的桌面版本在换回来时把视图里每个滚动容器的位置写回去，插件不用自己记（更早的版本一律回到顶上）。同一批版本里，⌘ / Ctrl + 点击文件树、双链、聊天引用会在新标签页打开文件类型视图，视图在主区显示时侧栏对话会自动引用这份文件。

选中一段文字要「问 Tangu」时，先调 `ctx.tangu.askInChat(text)`（2026-11-15 起）：引文挂进原生侧栏对话（和笔记划线「问 Tangu」同一个面板）的输入框上方，不发送、不动草稿；出处自己拼在末尾，库里的文件写成 `[[路径]]`（可带 `#page=N`）。返回 `false` 表示这个窗口没有侧栏对话（独立窗、Mini、浮窗），这时再退回 `file.extendView` + `mountChat` 或复制到剪贴板。旧宿主没有这个方法：`ctx.tangu?.askInChat?.(text)`。

View 内需要一个完整的常驻对话时（例如创作类 Space 的右栏），使用 `ctx.tangu.mountChat`：宿主把原生对话固定在该插件、该文件夹（和 `mode`）的一条会话上，Agent 生成的文件直接落进这个文件夹。见 [可复用 UI 组件](./ui-components.md)。对话只许用你自己的一个模式时，给 `mode`，见 [聊天模式](./chat-modes.md)。

要一个「在这里打字、按发送就去 Tangu 开新对话」的输入区时（主页就是这么用的），使用 `ctx.tangu.mountComposer`：宿主把主页那一整块新对话输入区挂进来（附件、模式、项目、运行位置、语音、通话都在），用户按发送后由宿主建会话、切到 Tangu 并发出，插件只能读到草稿（`draft()`），改不了要发的内容。插件可以往空着的输入框里填一句并聚焦（`prefill(text)`，2026-11-09 起），已经写了一半的草稿原样留着，回车仍由用户按。

不需要对话、只要模型回一段文字时用 `ctx.tangu.complete`（一次性调用：没有工具、不进任何会话，用聊天当前的模型）。翻译用 `ctx.tangu.translate({ text, language })`：同一条通道，但模型取用户在「设置 → 模型 → 翻译」里选的那个；没选时账号里有机器翻译模型就用它，都没有才跟聊天模型（2.13.3 及更早的桌面版本：没选就跟聊天模型）。逐句翻译这类量大的活应当走它；它只返回译文。旧版本没有 `translate`，先探测再退回 `complete`。在划线动作的 `run` 里调用时，把 `cx.signal` 原样当 `signal` 传进去（2026-11-22 起）：结果卡头会像内置翻译那样写明是哪个模型出的（这次 run 里先调用的那个），`complete` 同理。选区周边（笔记前后的文字、页面说明）只补进宿主核心翻译插件的 `translate` 请求，别的插件不补。

边打字边给灰字建议这类按光标补中间的活用 `ctx.tangu.fim({ before, after })`（2026-10-26 起）：光标前后的正文原样交给补全模型（FIM，fill-in-the-middle），没有提示词，返回模型原文（不 trim）和实际用的 `model`。模型取用户在「设置 → 模型 → 补全」选的那个，没选就用账号里第一个补全模型；`maxTokens` 夹到 1..512（缺省 64），`stop` 最多 4 个、每个不超过 32 字符。没有补全模型、模型或引擎做不了 FIM 时 reject `Error('fim_unavailable')`：退回 `complete`，并在本次会话里记住别再试；云端目录这次没拉到时 reject `Error('fim_catalog_unreachable')`，属临时错误，下次照常试 `fim`。与 `complete` / `translate` 合计每个用户同时最多 3 个请求，每次按键先 abort 上一次。旧版本没有 `fim`，先探测。

要按文字找现成的图片用 `ctx.tangu.searchImages({ query, count })`（2026-12-25 起）：返回 0–8 张（`count` 缺省 4），每张带 `dataUrl`、`mime`、`name`、`title` 和来源网页 `pageUrl`，有的还带 `site`、`alt`。图已经由宿主取回，`dataUrl` 可以直接当 `<img src>`；要留着用就自己把字节存下来。展示时请标出来源网页，图片归原作者。搜索按次计费，用的是用户自己的 DeepSeek 搜索 Key 或 Forsion 云端的搜索；没有能搜图的源时 reject `Error('image_search_unavailable')`，这时不要反复重试。每个用户同时最多 2 个请求。旧版本没有这个方法，先探测。

同一份东西的几种看法（转写 / 笔记 / 纪要、文档 / 画布这类）交给宿主画：`ctx.ui?.setViewModes`，`el` 是 `mount()` 收到的元素，`modes` 是 2–4 个 `{ id, label, labelEn?, icon? }`。胶囊画在视图头行最左，⌥⌘V（Windows / Linux：Ctrl+Alt+V）切下一种、命令面板每种一条「看法：X」、视图窄于 480px 只留图标、窄于 320px 收成下拉、手机上进顶栏，这些都归宿主。句柄的 `actions` 是同一行右边的空位，把自己栏里的按钮挪进去，整个视图只留一条头行；`set(id)` 是插件自己切（不回调 `onChange`）。看到哪一种由插件按记录 / 文件自己记，宿主不存。2.13.4 及更早没有这个方法，先探测、保留自己的标签。见 [可复用界面组件](./ui-components.md)。

```js
ctx.ui?.setViewModes?.(el, { modes, value, onChange })
```

按钮和图标的悬停提示用宿主那一个：`ctx.ui?.attachTooltip`，300ms 才出、相邻接力不重播、键盘聚焦立刻出，和宿主自己的按钮一个样子；`content` 是一行或几行文字，句柄 `{ update, dispose }`，插件禁用时宿主统一收。图标按钮留 `aria-label`、去掉 `title`；旧宿主没有这个方法就照旧 `title`。见 [可复用界面组件](./ui-components.md)。

```js
ctx.ui?.attachTooltip?.(el, content, { side })
```

拖动排序、拖进去的落点提示也用宿主那一个：`ctx.ui?.dropIndicator?.()` 拿到 `{ line, zone, hide, dispose }`，传视口坐标；换落点原地淡出淡入、颜色跟主题，给 `key` 免得滚动被当成换落点，插件禁用时宿主统一收；旧宿主没有就照旧自己画。见 [可复用界面组件](./ui-components.md)。松手之后 `drop.land?.(行或找它的函数, 松手处)` 让被拖的那一行从松手处滑进新位置（2026-10-25 起，160ms，减少动态效果下直接到位）。

选中文字后浮出的那一条（划线条）对插件开放两半。一是加动作：`ctx.registerSelectionAction` 的动作列在条上的「⋯ → 插件」里，`run(cx)` 返回的 markdown 进宿主的结果卡（笔记里用户点「替换 / 插入下方」才写，别处只读）。不写 `scope` 只在笔记里出现；`scope: 'all'` 出现在所有有这一条的视图（笔记、聊天、接入了的插件视图），`'own'` 只在自己的视图，数组点名视图；`when({ view, editable, length })` 按视图和字数过滤，`output: 'none'` 表示结果由插件自己处理。二是让自己的视图用上这一条：`ctx.ui?.mountSelectionBar`，宿主给「问 Tangu」「翻译」「⋯」，插件声明自己的工具（图标钮或颜色点）；不接就不出。这两半在 2.13.3 之后的桌面版本里才有：更早的版本只在笔记里列动作（「AI ▾ → 插件」），没有 `mountSelectionBar`，先探测、保留自己的菜单。2026-11-08 起条和结果卡随滚动、缩放跟着那段字走,滚出可见区先藏起来;`watch: false` 自己报选区的视图在 `show()` 里再给 `getRect` 也能跟。2026-11-21 起动作可以常驻条上(`placement: 'bar'`,条上插件位最多 3 个,用户在 ⋯ 里钉 / 右键收进 ⋯ / 设置里改的永远优先),可以声明支持「划选后自动」(`auto: true`,开关归用户、缺省关,开了以后划选停下就出结果卡,`run` 拿到 `cx.auto`;这个开关是给用户的界面开关、不是安全边界 —— 插件和宿主跑在同一个渲染进程里,别自己去改它;笔记里不自动跑,`scope` 只认笔记的动作声明了也没用),可以让宿主在结果卡上画目标语言(`cx.language`)、原文和小喇叭(`card`);`title` 也收 `{ zh, en }`。条上多了「朗读」,插件自己念用 `ctx.tts?.speak(text)`(用用户选的朗读模型,没配时宿主提示去设置,不回落系统声音)。宿主自己的「翻译」让给 id 为 `translation` 的插件,条件是它是宿主认的核心插件(随包 / 预装,停用也算),或者它启用着并注册了划线动作;接管后沿用用户给宿主翻译设的「放在哪」。见 [可复用界面组件](./ui-components.md)。

```js
ctx.registerSelectionAction({ id, title, run, placement, auto, card })
ctx.ui?.mountSelectionBar?.(root, { tools, source, ask, watch })
await ctx.tts?.speak(text, { signal })
```

「拿着一件工具干活」的视图(PDF 批注一类)换工具用宿主的工具岛:`ctx.ui?.mountToolIsland?.(root, { tools, active, onPick, slots })` 顶部居中(窄于 520px 停底部),选中受控(`onPick` 里自己 `setActive`),句柄的 `row` 是岛下那一排、归插件画。旧宿主没有就画自己的那条。详见[可复用界面组件](./ui-components.md)「工具岛」。

要浮起来的一块(传输进度卡、导出完成的小条、录音计时胶囊)用 `ctx.ui?.float?.({ scope, anchor, role, id })`:`scope` 说浮在谁之上(`view` 自己的视图 / `space` 整个 Space、切走就藏 / `window` 整个窗口),内容放进句柄的 `el`,位置、层级、动效、拖动吸附归宿主,别自己写 `position: fixed` + z-index。旧宿主没有就照旧自己画。详见[可复用界面组件](./ui-components.md)「浮层」。

## 读写多维表与笔记任务

日历、待办、习惯这类插件需要读写你库里的多维表，以及笔记里带 `@` 时间的任务（`- [ ] 交周报 @2026-10-20`）。插件必须在说明文件里声明 `databases`（多维表）或 `noteTasks`（笔记任务）才拿得到；没声明的插件看不到这些数据。拿到之后，插件改一格、勾一项，和你在表格里、笔记里亲手改是同一条路：打开着的表格立即跟着变，笔记视图的属性写进那篇笔记。插件删经典表的一行可以撤销；笔记视图的一行是一篇笔记，插件只能把它移进回收站。插件声明了哪些，插件详情页会列成一行「这个插件可以：……」给你看（读取前台窗口的 `activeWindow` 也列在这一行）。2026-11-02 起，笔记里缩进在带 `@` 的任务下面的 `- [ ]` 会作为它的子任务交给插件（最多两层，没写 `@` 的子任务不会单独出现在待办里），每条任务也带上行里的 `#标签`；插件还能读写表格一行的记录正文（与「打开记录」同一份，改之前核对内容没被别处改过），以及给表格加一列（例如第一次用标签时加一列多选「标签」）。2026-11-04 起，插件还能一次改好整张表（改列名、加选项、调行的顺序、建视图），走的是表格界面自己的那条写口：打开着的表格立即跟着变，还没存盘的改动不会被冲掉；首列、自动编号与创建 / 修改时间仍由宿主管，不合规的改动整笔不收。2026-11-15 起，笔记里写 `- [ ] 买菜 @todo` 的任务也会交给插件：它没有日期（`due` 为空串、没有 `parentId`），意思是要进待办清单、但还没排日期；插件给它设日期时，宿主把 `@todo` 换成那个日期；反过来给任务清掉日期（`due` 传空串），日期会换回 `@todo`，它仍留在待办清单里。标注框、折叠块的标题行带日期时，交给插件的文字也不再带开头的 `[!fold]-` 这类记号。接口细节见插件开发技能「全库多维表与笔记任务」一节。

### 日历叠加源与日历设置

日历插件还需要宿主日历叠上去的那几类只读来源：Agent 日程、你加的 .ics 订阅、Local↔Cloud 另一侧库里的表，以及你的日历设置（哪些表在日历里、各用哪一列当日期和完成勾选、颜色、藏起来的来源、新建事件默认落进哪张表）。插件必须声明 `calendar` 才拿得到；没声明的插件只能用原来的「把自己的表登记进日历」。拿到之后，插件改颜色、加减日历里的表，和你在日历左栏「日历」列表里改是同一处，只对当前库生效；叠加源只能看不能改。插件订阅期间，宿主替它按时刷新这些来源（.ics 订阅要联网，和打开着的日历共用一个计时器，不会多拉）。同一项还让插件增删、改名、立刻刷新 .ics 订阅，或导入一份本地 .ics 文本，和日历设置里的「订阅」是同一份列表；2026-12-24 起还能原地替换一份导入日历的内容（`ctx.calendar.ics.replaceText`），名字、颜色、隐藏都不变，有订阅地址的不能这样换；插件详情页那一行会多一项「读取 Agent 日程、.ics 订阅和另一侧库里的日历，管理 .ics 订阅并改日历设置」。另外，插件可以打开笔记并直接跳到某个标题（`ctx.app.openNote(path, { heading })`），加上 `preview: true` 就先在链接预览卡里打开（和正文点 `[[笔记#标题]]` 是同一张卡，卡头有展开、新标签、分屏，手机上没有后两个；用户关了链接预览时照旧整页打开）；通知上可以带一个按钮（比如「撤销」）；声明了 `databases` 的插件还能把宿主事件浮卡里那排字段（标题、时间、属性）挂进自己的卡片（`ctx.ui.mountRecord`），改动直接写回那张表。仪表盘卡片和插件自己的定时提醒还没有开放。2026-11-15 起，.ics 订阅和导入的日历里有事件写了地点、说明、链接时，这本日历多出 `location`、`description`、`url` 三列（列名按界面语言），某个事件没有这一项时那一格就是空的；老宿主只有名称和日期两列。接口细节见插件开发技能「日历叠加源与设置」一节。 声明了 `calendar` 的插件还可以用 `ctx.calendar.registerSourceOpener` 接住 Muse 卡片里的日历 / 待办来源：用户点那个来源时，宿主先把「日程还是待办、链接上的字、日期（有的话）、点的位置」交给插件，插件在原地弹那一条的小卡（⌘ / Ctrl 点，或主页建议卡这类没有点击位置的入口，则切到日历、定位到那一天）；插件认不出是哪一条就自己整页定位，回 false 时宿主照旧只切到日历。

使用 `ctx.calendar.ics` 时，`importText(name, text, onSaved?)` 返回日历编号，`replaceText(id, text, onSaved?)` 返回 `true`，都表示日程已在当前窗口生效。两者在生效后同步调用可选的 `onSaved(saved)`，告诉插件这次改动是否已保存。导入返回 `null` 或替换返回 `false` 时，内容未变，也不会调用回调。旧宿主会忽略回调，没收到结果时保存状态未知。

`refresh(id)` 只在这次拉取的内容已生效并保存时返回 `true`。请求被后一次刷新取代、日历被移除、没有订阅地址、拉取失败或保存失败时都返回 `false`。保存失败时，新日程仍可在当前窗口查看，关窗后可能丢失。宿主会提示用户，快照的 `icsSubscriptions[].error` 只记录拉取错误。

### Space 与 Ribbon 收纳架

随包 Space 可以在 `spaces/<slug>/space.json` 中声明 `"autoDesktopShortcut": true`。安装版首次注册这个已启用插件的 Space 时，会在系统桌面为这个 Space 创建一个快捷方式。删除或移动快捷方式后，插件重载、升级和应用重启都不会重新生成，仍可在 Space 菜单里手动添加。该字段只在桌面安装版生效，旧版宿主会忽略它。

启动台、主页一类插件可以列出你的 Space、点一下打开、显示图标和近况（继续某会话、最近的笔记、下一条日程、未读数），并在自己的界面里调整 Ribbon 上 Space 的顺序和收纳夹。插件必须声明 `spaces` 才拿得到；它改的就是 Ribbon 那一份顺序，在插件里拖一下，Ribbon 上跟着变，反过来也一样。某个 Space 换了图标（比如它的插件更新了），插件里画的图标也跟着换。2026-11-09 起，插件里右键一个 Space 弹的是和 Ribbon、主页同一份菜单（`ctx.spaces.contextMenu`，插件可以在最后加几项自己的），能问到点它会不会开到它自己的窗口去（`opensElsewhere`），商店、成就那两格之后也会带上活动中心这类首方 Ribbon 入口。插件详情页会多一项「打开 Space，调整 Ribbon 上 Space 的顺序和收纳夹」。接口细节见插件开发技能「Space 与 Ribbon 收纳架」一节。

另外三件零碎的：插件可以拿到当前登录的名字（`ctx.app.watchAccountName`，有昵称用昵称，只给名字不给令牌）、必应每日壁纸（`ctx.wallpaper.bing`，由 Forsion 代拉），以及和 Forsion 自己一样样式的右键菜单（`ctx.ui.contextMenu`）。菜单项多、窗口矮时自己滚动；做勾选清单时可以让它点了不关，一次勾好几项。插件还能读到动效偏好（`ctx.app.motion`，2026-11-09 起）：系统减少动态效果、或在设置里选了「只淡入淡出」时别做位移和缩放，和 Forsion 自己的界面同一个判据。

首方内置包用完一张重置卡后，可以调 `ctx.app.showResetCardCeremony?.({ before, after, remainingCards, cardType })` 弹出和账号菜单同一张用卡动画，别的插件调用不起作用。`before` 和 `after` 原样传服务端 `/token-quota/my` 的额度字段。`cardType` 是可选的（2026-12 起），传服务端用卡回执里的卡型（`reset_card`、`reset_card_plus`、`reset_card_pro`、`reset_card_max`、`reset_card_ultra`），动画会写明用掉的是哪张；不传或认不出时只写「重置卡」。旧宿主会忽略这个字段。

首方内置包在自己的页面里用了卡、改了额度后，可以调 `ctx.app.accountQuotaChanged?.()`（2026-12 起，不带参数）告诉宿主额度变了：宿主会重读一次 `/token-quota/my`，头像菜单和聊天里的额度提醒跟着更新。插件不能直接写宿主的额度状态，只能触发重读；比这次重读更早发出的读取不会把新结果盖掉。别的插件调用不起作用，旧宿主没有这个接口。

接管主页的那个核心插件另有一组主页专用接口（`ctx.home`：卡里的内容由宿主画进插件的格子、主页摆放的读写、「编辑主页」命令），普通插件拿不到，也申请不到。

## 新建 Agent 与导入聊天记录（2026-11-16 起）

「从别的 AI 搬家」一类插件可以替你新建一个 Agent，再把导出文件里的旧对话写成这个 Agent 名下的会话：点开就是原来的对话，可以接着聊。插件必须在说明文件里声明 `agentImport` 才拿得到（`ctx.tangu.createAgent` / `ctx.tangu.importSessions`），插件详情页那一行会多一项「新建 Agent、导入聊天记录」。

- **写在哪台设备上**：桌面写进本机引擎，手机和网页写进云端，不跨设备同步。在桌面导入的对话不会出现在手机上，要在手机上用就在手机上再导一次。
- **只追加，不覆盖**：同一来源、同一条对话再导一次会被认成「已有」，原会话一字不动；你在里面接着聊过的内容不会被旧记录盖掉。
- **保留原样**：会话用原来的标题和时间，按原时间排在列表里，不冒到最上面，也没有未读点；导入不触发起标题、记忆整理这些后台任务。
- **会话的形状**：和「新建 Chat」一样（不挂项目），归在指定的 Agent 名下，不进它的私聊。
- 时间一律毫秒；一次可以交很多条，宿主自己分批写，每写完一批回调一次进度。出错不抛，返回 `{ ok: false, error, results }`，已经写进去的那几批列在 `results` 里。

接口细节见插件开发技能的能力表（`ctx.tangu.createAgent` / `ctx.tangu.importSessions` 那一行）。

## 插件自带的 MCP、hooks 与文件事件

插件可以随包带上自己的 MCP server(只限在本机跑的那种),装好、启用之后 Tangu 就多了这些工具,停用插件就一起停掉。设置 → MCP 里会列出它们,写着来自哪个插件;要关掉,在插件设置里停用这个插件。这些工具和用户自己接的 MCP 一样缺省按需加载:每次请求只带一行目录(工具名 + 描述第一行),AI 要用时先装上再调,所以描述第一行要能单独说清这个工具做什么;每轮都要用的 server 在声明里写 `"deferLoading": false` 就一直带着。插件也可以带 hook,在会话开始、工具跑完、一次回答结束时收到通知,用来做审计、归档这类事;这种 hook 只能看,拦不住任何操作,也不能往对话里加内容。设置 → Hooks 里同样列出它们,标着「只观察」。

插件还能收到笔记库里的文件事件:新建、删除、在 Forsion 里改名或移动、被别的程序或 Tangu 改动,以及换库。反链、自动整理这类插件靠它跟上库里的变化,不用一遍遍重新扫描。接口细节见插件开发技能的「插件自带的 MCP server 与 hooks」和「库级文件事件」两节;插件命令给 Tangu 交回查询结果的写法在「`invoke`:把一条命令开给 agent」一节。

## 多账号模式下的插件（2026-11-21 起）

本机引擎可以开成「多账号模式」：一台机器上多个账号共用一个引擎进程，每个账号的对话、Agent、记忆、技能和文件各在自己的文件夹里。这种模式下引擎只从插件包里取两样东西：`agents/` 里的 Agent 人设和 `skills/` 里的技能，都是只读的。插件包里的 `tangu-plugins/` 引擎代码不加载，插件自带的 MCP server 和 hooks 也不启动。所以插件如果要在这种模式下可用，核心能力要放在人设和技能里，别依赖引擎插件。缺省的单人模式不受影响，照旧全部加载。

### 技能里的脚本（2026-11-23 起）

多账号模式没有 `run_bash`，Agent 不能起任意命令。技能要跑代码（比如转写音频），把脚本放进技能目录，例如 `skills/<技能>/scripts/transcribe.py`，Agent 用 `run_plugin_script` 工具跑它，传技能名、脚本在技能目录里的相对路径和参数列表。在技能的 `SKILL.md` 里写清楚这三样怎么填。规则如下：

- **只跑插件包里的原件。**账号文件夹里的技能副本、Agent 自己写的脚本都不跑；包里指向包外的软链也不跑。传账号文件夹里那份副本的绝对路径时，引擎换成包里的原件去跑。
- **支持的类型**：`.py`（python3）、`.js` / `.mjs` / `.cjs`（引擎自带的 Node）、`.sh`（sh）。不经过 shell：参数按列表原样传，没有引号转义、通配符或变量展开。
- **文件位置**：脚本在这一轮的工作目录里启动，这个目录在账号文件夹里。参数里像路径的值（绝对路径、带 `..` 的路径）必须落在账号文件夹里，`~` 开头的不收，网址不受限。输入和输出文件都放在账号文件夹里。
- **环境**：只传 `PATH` 和语言、时区这几项。`HOME`、`TMPDIR`、`XDG_CACHE_HOME` 指向这次运行的临时目录（路径也在 `FORSION_SCRIPT_SCRATCH` 里），跑完就删。脚本拿不到登录信息和 API key，别依赖它们。Python 不写 `.pyc`，也不读用户的 site-packages：依赖要么是机器上装好的，要么随包带。
- **上限**：整个引擎同一时间只跑一个脚本，其余排队。单个脚本缺省最多跑 5 分钟，临时目录最多 2 GB，标准输出最多 1 MB。超了就结束这个脚本和它起的子进程。脚本写进账号文件夹的东西计入这个账号的磁盘上限。
- **跑完**：脚本在账号文件夹里留下的软链会被删掉；和账号文件夹之外共用的硬链接会断开，新建的那个名字删掉，原有的文件留一份独立的。结果以退出码、标准输出和标准错误交回模型，退出码不是 0 就算失败。
- **只在技能目录里找**：包里技能目录以外的代码（比如 `tangu-plugins/`）不会被当成脚本跑，指过去的软链也不行。Windows 主机上没有这个工具。
- **可能换成单独的用户跑（2026-11-25 起）**：有的部署让脚本以单独的系统用户跑，不用引擎自己的身份。这时脚本读写得到的只有这个账号的文件夹（账号库 `state.db*` 除外）、这次运行的临时目录，以及机器上本来谁都能读的文件；别的账号的文件夹、引擎自己的文件都碰不到。脚本结束时，它起的进程连同脱离进程组的一起结束。所以别假设脚本是 root，别往账号文件夹和临时目录以外写东西，随包带的依赖要谁都能读。这种部署的引擎换不了用户时不跑脚本，工具直接报错。

单人模式没有这个工具，Agent 用 `run_bash` 跑同一个脚本就行。所以技能里把两种写法都写上：有 `run_plugin_script` 就用它，没有就用 `run_bash`。

**脚本交回的音频要转文字**（2026-11-25 起）：在同一轮里让 Agent 调 `transcribe_audio`，传脚本给的音频路径。临时目录这一轮结束就删，下一轮再转就找不到文件了；界面那半也拿不到这台机器上的文件。多账号模式下这个工具只走 Forsion 云端转写，按音频时长计费；只读当前账号文件夹里的文件（含这一轮的临时目录）。云端只收 16-bit PCM 单声道 WAV（16 kHz），最长 20 分钟，引擎自己切段送；别的格式会被拒，要在脚本里先转成这种 WAV。单人模式照旧：桌面在跑就交桌面的语音识别。

**界面那半怎么知道该走这条路**：宿主声明 `window.tangu.executionCapabilities.pluginScripts === true`（这时 `host` 是 `false`）时，引擎没有 shell，只能跑插件包里自带的脚本。插件据此把任务说明改成用 `run_plugin_script`，素材别往库里存（脚本只能写账号文件夹）。`host` 为 `true` 时照旧走 `run_bash`。两样都没有就只能做不需要跑脚本的事。设备页上配置里的令牌可能是空串或占位值 `tunnel`，这时发给引擎的请求别带 `Authorization`，身份由页面自己带。

## 库里的文件夹、文件时间、改名与移动（2026-11-16 起）

插件可以建文件夹、读文件的大小和时间、改名和移动库里的文件，做法和你在文件树里操作一样：改名或移动笔记时，库里指向它的 `[[链接]]` 跟着改，开着它的编辑器跟着走，笔记的子笔记一起挪。这几个方法都要有打开的库；旧宿主没有，用可选链判断。

```js
await ctx.app.createFolder?.('Plugins/my-plugin/Archive')
const info = await ctx.app.stat?.('Notes/Idea.md')        // { kind, size, mtime, ctime } 或 null
const moved = await ctx.app.movePath?.('Notes/Idea.md', 'Plugins/my-plugin/Archive')
const renamed = await ctx.app.renamePath?.(moved, 'Idea (done)')
```

- `stat` 给出是文件还是文件夹、字节数、修改时间和创建时间（毫秒；文件系统不记创建时间时为 `null`），路径不存在或没开库时给 `null`。网页版拿不到文件时间，那里没有这个方法。
- `renamePath` 的新名字不带文件夹，漏写的 `.md`、`.db` 这类后缀会补回去，改名改不了文件类型；`movePath` 的目标文件夹必须已经存在，空串表示库根。两者都返回新的路径。
- 插件自己的东西直接改：工作文件夹里的文件，以及这个插件本次运行里自己建出来的文件和文件夹（用 `writeFile`、`writeBytes` 写出的新文件，`createFolder` 建的文件夹）。改别的文件之前，Forsion 会先问你一次（「允许」/「取消」，焦点在「取消」上）；你点了取消，插件收到 `user_declined` 错误，什么都不会改。
- 不做的：移动多维表（`.db`）或含多维表的文件夹、改名改掉文件类型、给图片和 PDF 改名、单独挪笔记的子笔记文件夹（`.fd`）、移到不存在的文件夹。文件已经挪过去、链接却没改完时，报错里写明文件现在的位置。

## 选文件夹与本机智库清单（2026-11-27 起，只桌面）

备份、导出这类插件要让用户挑一个库外的文件夹，还要知道这台电脑上有哪些智库。两个方法都只在桌面版上有；网页版、手机和旧版本上整个不存在，用可选链判断，没有就别画对应的按钮。

```js
const dest = await ctx.app.pickFolder?.({ title: '把备份放在哪里', defaultPath: lastDest })
if (dest) { /* 用户选了一个文件夹（绝对路径） */ }

const vaults = (await ctx.app.vaults?.()) ?? []
for (const v of vaults) console.log(v.name, v.root, v.current ? '当前' : '', v.cloud ? '云端' : '')
```

- `pickFolder` 弹系统的「选择文件夹」框，可以在里面新建文件夹，回用户选的绝对路径；用户取消回 `null`。`title` 只用来显示（macOS 上显示在框里，太长会截断）；`defaultPath` 是绝对路径才用，否则忽略。只在用户点了按钮时调。
- 选了一个文件夹**不授予任何权限**：不会变成本机项目，设备页也不能因此浏览它，`ctx.app` 那些用库内路径的方法照样只管当前的库。
- `vaults` 给出这台电脑上的智库：每项是 `{ root, name, current, cloud }`。`root` 是绝对路径，`name` 是文件夹名，`current` 表示当前打开的那个（没开库时都是 `false`），`cloud` 表示蓬洲云云端模式下的本地镜像库（只在它正开着时出现在清单里）。文件夹被挪走、或在没插上的移动硬盘上的库照样列出来，按路径去读写前自己处理失败，别把「读不到」当成「库被删了」。
- **读失败不等于没有**：Forsion 读不出智库配置（文件损坏、没有权限）时，`vaults()` 会 reject，不会回空数组；真的一个库都没有才回 `[]`。拿这份清单做清理、删旧备份这类决定之前，先把 reject 当成「不知道」处理。
- 启动时隔离了损坏的配置并重建默认库后，`vaults()` 仍会以 `amadeus-config-unreadable` 拒绝，直到恢复有效配置或用户成功增删本机库。
- `root` 和 `vaultRoot()` 一样含用户名等信息，别默认存下来或上报。
- 插件被停用后（包括选择框还开着时被停用）两个方法都 reject `Error('plugin-disposed')`。

## 剪贴板、粘回刚才的应用、文件进出（2026-12-24 起，只桌面）

三样都只在 macOS 和 Windows 桌面版上有；网页、手机、设备页和旧版本上对应的对象不存在，用可选链判断，没有就别画按钮。

### 剪贴板：`ctx.clipboard`

清单里声明 `"capabilities": ["clipboard"]` 才有；要用 `pasteToLastApp` 再加 `"pasteToApp"`。

```js
startButton.onclick = async () => {
  const w = await ctx.clipboard?.watch(onCopy, { ask: true, excludeApps: settings.excluded })
  if (!w?.ok) showWhy(w?.reason)      // 'unsupported' | 'undeclared' | 'needs-permission' | 'denied'
}
function onCopy(e) {
  if (e.type === 'text') add(e.text, e.app?.name)        // e.app = { id, name } 或 null
  else if (e.type === 'image') addImage(e.png, e.width, e.height)
  else if (e.type === 'files') addFiles(e.paths)         // 绝对路径
  else if (e.type === 'skipped') note(e.reason)          // 'concealed' | 'too-large' | 'excluded'，不带内容
}
```

- **第一次要用户点头**：只有带 `ask: true` 才弹框，所以它只该写在用户点了按钮的回调里。启动时不带 `ask` 调一次：以前同意过就接着记，没同意过回 `needs-permission`，什么也不弹。用户能在「设置 › 扩展 › 插件」里收回。
- **标了「别记」的内容插件拿不到**：密码管理器等应用给剪贴板打的标记（macOS 的 nspasteboard Concealed / Transient / AutoGenerated，Windows 的 `ExcludeClipboardContentFromMonitorProcessing` 等）由 Forsion 在读内容之前就检查，标了的不读。
- `excludeApps` 里的应用（按 `e.app.id` 比，不分大小写）复制的东西也不会交给插件；运行中改用 `setExcludedApps(list)`，回 `false` 表示没在记，或者给的不是字符串列表（这时名单不变）。名单存在你自己的设置里；读不出来时先别开始记，别当成空名单。
- **来源是推断出来的**：系统不说是哪个应用复制的，Forsion 大约每 0.4 秒看一次谁在前面，把发现复制前后看到的几个应用都算作可能的来源，`app` 报最早的那个。其中有一个在名单上，或者有一次认不出是谁而名单不是空的，这次就不给（`skipped`，`reason: 'excluded'`）。两次查看之间切过去又切回来的应用看不到，所以名单挡不住这种复制。名单是空的就照常给，认不出时 `app` 是 null。
- 从手机、平板等另一台设备传来的复制，macOS 上带着系统的标记，照常给，`app` 是 null，名单不管它；Windows 上不认这种标记，按当时谁在前面算。
- 名单由你的插件在所有窗口里共用，最后给的那份算数；`watch` 不带 `excludeApps` 就沿用现有的名单。`watch` 还在等用户点头时也能改名单，等它成功了才生效。所有窗口都停了，名单也没了，下次 `watch` 时再带上。
- 用户用 Forsion 语音输入往别的应用写字时，剪贴板会被借用一两秒，这期间的复制不报。
- 每扇 Forsion 窗口都有一份你的插件。每次复制只交给**其中一扇**（主窗开着就是主窗），所以每扇窗都要调 `watch`，存下来的东西自己做跨窗共享。
- 文字只有纯文本；图片是 PNG，超过 20 MB 不给；已经在剪贴板里的、你自己用 `write` 写进去的都不报。
- 剪贴板里都是私事：存的时候加密，留在本机，给用户暂停和删除的办法。

`ctx.clipboard.write(item)` 写剪贴板，`item` 是 `{ text }`、`{ image: Uint8Array }`（PNG）或 `{ files: [绝对路径] }`；写 `files` 后在访达 / 资源管理器里粘贴，得到的是文件本身。

`ctx.clipboard.pasteToLastApp?.(item)` 写进剪贴板，切回用户来 Forsion 之前用的那个应用，替他粘贴：

```js
const r = await ctx.clipboard.pasteToLastApp?.({ text })
if (r && !r.ok && r.copied) toast('已复制，到那边按 ⌘V')   // 没粘成，但内容在剪贴板里
```

没粘成时 `reason` 是 `no-permission`（macOS 没开辅助功能，用 `requestPastePermission()` 打开系统设置）、`no-target`、`target-changed`（按窗口前后顺序找到的不是刚才在前面的那个应用，比如它已经最小化或关掉了；或者粘贴时前台又换了）、`no-field`（前面是 Forsion 自己的窗口，里面没有能输入的地方）、`failed`、`unsupported` 或 `undeclared`。

「刚才的应用」是你的插件或别的插件正在 `watch` 时，Forsion 大约每 0.4 秒看一次记下来的。最小化或关掉一个应用后，系统自动切到前面的那个就算「刚才的应用」。没有插件在 `watch`，或者刚开始还没看到别的应用时，只按窗口的前后顺序找，不做这道核对，内容可能粘进后面的应用。

### 文件进出：`ctx.files`

不用声明。文件在用户的电脑上，不在库里。

```js
el.addEventListener('drop', (e) => {
  e.preventDefault()
  const paths = [...e.dataTransfer.files].map((f) => ctx.files?.pathOf(f)).filter(Boolean)
})
card.addEventListener('dragstart', (e) => {
  e.preventDefault()                                      // 换成系统的拖动
  void ctx.files?.startDrag({ paths: selectedPaths })     // 一次可以带多个
})
```

- `pathOf(file)` 给出拖进来的文件或文件夹的绝对路径；从网页拖来的图片没有路径，回 `null`。要在 `drop` 回调里同步调。
- `startDrag({ paths })` 拖出去的是真文件，和从访达 / 资源管理器拖一样，原文件不动。已经不在的那几个会跳过，列在返回值的 `missing` 里。只有鼠标还按着才拖得起来：准备得慢、用户先松了手时返回 `released: true`，不用提示。还没有文件的内容用 `startDrag({ data: [{ name, bytes }] })`，Forsion 写成临时文件再拖，之后自己清。系统不告诉我们用户有没有松手放下，别据此写「已送达」。
- `stat(paths)` 一次最多 200 个。`state` 是 `ok`、`missing`（没了）或 `unknown`（没权限、磁盘出错，看不了）；**`unknown` 不能当成文件没了**。
- `thumbnail(path, size?)` 回缩略图或文件图标的 data URL，`reveal(path)` 在访达 / 资源管理器里显示。

### 把文件交给另一个插件：`ctx.handoff`

桌面 2.15.15 之后的版本才有，先判断再用：`ctx.handoff?.…`。网页、手机和旧版本上没有。

一个插件做出几个文件，另一个插件接着处理，比如把拍好的片子交给剪辑插件。用户按一下宿主画的按钮，宿主把文件拷进当前智库的一个新文件夹，收的插件写下用到它们的那份文档并打开。只有用户能开始：没有「开始」这个方法，脚本点按钮不算，Agent 也调不到。

**交出方**放按钮：

```js
const send = ctx.handoff?.mountButton(el, {
  to: { id: 'my-editor', name: 'My Editor', minVersion: '1.2.0', market: 'market-…' }, // 写法同清单里的 requiresPlugins
  receiver: 'video-project',
  sessionId,                                        // 片子在哪条对话里；只交智库里的文件时不用写
  files: [{ video: ticketId, clip: 0, title: '海面' }, { path: 'Trips/map.png', title: '地图' }],
  title: '潮汐预告短片',
  data: { width: 1920, height: 1080 },              // 收的插件自己定要什么，JSON，64 KB 以内
  label: { zh: '去剪辑', en: 'Edit' }, icon: 'scissors', look: 'main',
  note: { zh: '带 2 个镜头，跳过 1 个', en: '2 shots, 1 skipped' },
})
send?.update(next); send?.dispose()
```

- `files` 最多 200 个，只有两种：`ctx.media` 里拍好的一条片子（那条对话必须是你的插件加的模式），或当前智库里的一个文件。交别的对话的、智库外面的会被拒，一个字节都不写。一个都没有时按钮在，但按不动，也先不提缺哪个插件。
- `title` 是给成品起的名字，不写就用那条对话的标题。
- `note` 写清楚带走什么、落下什么，用户按之前要看得到。
- 按钮分两块画：`[data-part="send"]`（`note` 和按钮）、`[data-part="said"]`（没成时说哪几个没过去、为什么）。
- 要的插件没装、停用、版本太旧，或者没登记这个 `receiver` 时，`note` 换成缺什么，按钮带用户去插件商店或那个插件的设置页。不用自己判断，也不要把它写进 `requiresPlugins`：那样对方没装时你的插件整个不运行。

**接收方**在 `setup` 里登记：

```js
ctx.handoff?.receive({
  id: 'video-project',
  open: async (delivery) => {
    const { name } = await delivery.newFolder(ctx.app.workFolder(), delivery.title || 'Untitled')
    for (const [i, f] of delivery.files.entries()) await delivery.save(i, `media/${i + 1}-${f.name}`)
    const path = await delivery.finish(`${name}.myedit.md`, projectText(delivery))
    ctx.app.openFile(path)
  },
})
```

- `newFolder(上层文件夹, 名字)` 每次都建一个新文件夹：文件系统不收的字符会去掉，名字被占就往后编号，用返回的 `name`。上层文件夹不能是智库根，没有就建。一次交接只能调一次，之后只能往它里面写。
- `save(第几个, 相对路径)` 拷一个文件，原来的不动。`files[i].name` 已经是能直接用的文件名，但可能重名。拿不到来源路径。
- `finish(文件名, 文本)` 最后写文档，文本不能是空的。写好这次交接就结束了，后面打开视图出错不影响它。有一个文件没拷过去、或者拷好的被改动了，它会拒绝，所以不会出现缺文件的文档。
- `open` 抛错、没走到 `finish` 就返回，或者 60 秒没有下一步：宿主把这次写的收回去，并告诉用户。智库里原有的文件，和没法确认是不是这次写的，都不动。应用中途退出，下次启动再收。
- 在线智库不支持，按钮会说明。

在 README 里写清楚 `receiver` 的名字、收哪些文件、`data` 里要什么，交出方照着填。

## 模板与新笔记（2026-11-16 起）

Forsion 自己就有模板：库里 `templates/` 文件夹里的笔记，插入时替换 `{{date}}`、`{{date:格式}}`、`{{time}}`、`{{title}}`（格式读 `.obsidian/templates.json`）；日记的文件夹、命名和模板读设置或 `.obsidian/daily-notes.json`。做 Templater 一类插件、或者「某个文件夹里的新笔记套某个模板」的插件，接进这一套，不要另做一个模板选择器。

模板处理器在宿主替换变量之前拿到模板原文，按注册顺序一个接一个处理；返回 `null` 表示不改，抛错则这次不插、提示里写着插件名；处理到一半插件被停用或重载，就当这一个没改，后面的处理器照常接着跑。等处理器的时候换了库、换了窗格或笔记，这次就不插。`folders()` 往模板选择器里加文件夹。它管两处：在模板选择器里选模板插入（`kind` 为 `'insert'`），以及新建日记（`'daily'`）。

```js
const off = ctx.registerTemplateProcessor?.({
  id: 'tp',
  name: 'Templater',
  folders: () => ['Templates'],
  process: async (source, { templatePath, targetPath, kind }) => render(source, targetPath),
})
```

新笔记的初始内容：用户新建一篇空笔记时，Forsion 在写盘之前先问插件要内容，第一个给出非 `null` 内容的插件，内容和这次新建一起写进去，编辑器一打开就是它。会问的地方：所有「新建笔记」入口（包括插件调用 `ctx.app.createPage()`，调用的那个插件自己的提供方也会被问）、在文件夹里新建、子笔记、在快速切换器里新建、点开还不存在的 `[[链接]]`，以及没设日记模板时的新日记；不问的只有：插件自己用 `writeFile`、`writeBytes` 或文件创建器写的文件，多维表里加的行，同步下来的文件。插件可以弹框问用户，等得久了 Forsion 会显示「「插件名」正在准备这篇笔记…」并带「取消」；取消或 10 分钟没有回答，就和以前一样建一篇空笔记。

- `signal` 在 Forsion 不再等这个插件时中止：点了取消、到了 10 分钟、换了库、插件被停用或重载、笔记已经建好。它一中止，插件就该关掉自己的弹框；之后才来的回答会被忽略。
- 等的时候换了库：这篇笔记不建，并弹提示说明原因。
- 等的时候你去了别的窗格或别的笔记：笔记照样建好，但不会把你拉回去打开它 —— 「新建笔记」会弹一条「已新建「…」」并带「打开」按钮；子笔记的链接照样插进父笔记。

```js
ctx.registerNoteBirth?.({
  id: 'folder-templates',
  initial: async ({ path, folder, signal }) => (folder.startsWith('Journal') ? render(journalTemplate, path) : null),
})
```

两个方法都返回撤销函数，插件停用时也会自动撤掉。旧宿主没有这两个方法。别用「收到新建文件事件再 `writeFile` 写进去」来代替：实测打开着的编辑器看不到这次写入，用户一打字保存，模板就被挪进一份「冲突」副本。

## 往笔记里插内容（2026-11-16 起）

`ctx.app.insertMarkdownAt` 往当前笔记里插一段 Markdown，比原来的 `insertMarkdown` 多三样：`where: 'caret'` 插在光标所在的那一行里（内容只有一段时；选中了文字就像打字一样替换它）；`cursorMarker` 是你写在内容里的一串标记，插完 Forsion 把它删掉、光标落在那里；插不进去时告诉你原因。每次插入单独算一步撤销。

```js
const page = ctx.app.getPage()
const r = ctx.app.insertMarkdownAt?.(page.token, 'Hello {{cursor}}', { where: 'caret', cursorMarker: '{{cursor}}' })
// r = { ok: true } 或 { ok: false, reason: 'stale-token' | 'no-note' | 'empty' | 'read-only' | 'no-editor' }
```

- `read-only`：笔记在阅读模式或被锁定，什么也没插，可以提示用户切回编辑。`no-editor`：编辑器还没准备好，或者在源码模式。`stale-token`：用户已经换了一篇笔记，或插件被停用、重载了。
- 标记放在行首的 `#`、`-` 这类语法前面会改变 Markdown 结构，这时宿主照原文插入、不放光标。
- 旧版块笔记没有光标，`'caret'` 退成插到末尾。旧宿主没有这个方法时退回 `insertMarkdown`。

编辑器扩展（`ctx.registerEditorExtension`）拿到的是 Forsion 编辑器自己的 ProseMirror，除了拦按键、加装饰，也能改文字和移光标（LaTeX Suite 插件在占位之间跳光标就是这么做的）。但如果只是「把一段模板插到光标处、光标放到标记上」，先用上面的 `insertMarkdownAt`：解析、撤销、只读判断都由宿主处理。

## 联网与第三方库

桌面版的内容安全策略（CSP）拦的是从别的网站加载**脚本**，所以第三方库要打包进插件自己的 `main.js`（大小不限）。**联网请求不受 CSP 限制**：它允许 `https:` 和 `wss:`，对方接口返回了跨域许可头（`Access-Control-Allow-Origin`）时，插件可以直接用 `fetch`。接口不返回这个头时请求会失败（`TypeError: Failed to fetch`），原因是浏览器的跨域限制（CORS），不是 CSP。

这类接口改用 `ctx.net.request`，由 Forsion 的主进程代为请求（2026-11-16 起，只在桌面版；网页版、手机版和旧宿主上没有 `ctx.net`，先判断再用）。插件要先在 manifest 的 `network` 里写明会访问哪些主机：

```json
{ "network": ["api.example.com", "*.cdn.example.com"] }
```

```js
const res = await ctx.net.request('https://api.example.com/v1/items', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify(query) })
if (res.status === 200) render(res.json())
```

- 只写主机名，不带协议、端口和路径；`*.example.com` 包括任意层的子域名，但不包括 `example.com` 本身，两个都要就两个都写。每次请求时主进程都从磁盘上的 manifest 重新读这份名单。插件详情页、已装插件的商店信息和沙箱的安装确认里会列出「会访问：…」；从商店安装之前暂时还看不到。
- 只走 https 的默认端口（443）。主机写成 IP 地址，或者连接时解析到本机、内网、保留地址的，一律拒绝；重定向最多 5 次，每一跳都重新核对名单。Forsion 的 cookie 和登录信息从来不会带上，接口要鉴权就自己写 `Authorization` 头。
- 响应解压后不超过 10 MB；`timeoutMs` 缺省 30 秒、最多 60 秒；每个插件同时最多 8 个请求；插件被停用时，还没回来的请求会失败。
- 返回的 `res` 带 `status`、`headers`（小写的头名）、`bytes`、`url`（重定向后的地址）以及 `text()`、`json()`。4xx、5xx 照常返回，只有连不上之类的问题才失败；失败时错误的 `code` 是 `net_domain_not_declared`（名单里没有）、`net_blocked_address`、`net_timeout`、`net_too_large`、`net_bad_url`、`net_bad_request` 或 `net_failed`。
- 返回了跨域许可头的 https 接口，照旧可以直接 `fetch`。

### 下载大文件到智库：`ctx.net.download`（2026-12-24 起）

`ctx.net.request` 把整个响应读进内存，上限 10 MB。更大的文件用 `ctx.net.download`，它边下边写进当前打开的本机智库：

```js
if (ctx.net?.download) {
  const { path, bytes, contentType } = await ctx.net.download(fileUrl, 'Attachments/video.mp4', {
    onProgress: ({ bytes, total }) => show(total ? `${Math.round(bytes / total * 100)}%` : `${bytes} B`),
    signal: controller.signal,
  })
}
```

- 只在桌面版、并且当前打开的是本机智库时才有这个方法；在线智库、网页版、手机版和旧宿主上不存在。换智库之后结果会变，每次用之前现判断。
- 能访问哪些主机、只走 https、重定向逐跳核对，都和 `ctx.net.request` 一样。只发 GET，不能自己加请求头。
- `path` 是库内相对路径，缺的文件夹会建好。已经有同名文件时报 `net_exists`，不会覆盖。
- 文件下完整了才出现在 `path`。取消、断网、磁盘写满、换智库时调用会失败，不留半截文件，也不留空文件夹。
- `maxBytes` 是允许的最大字节数，缺省 1 GiB，最多 5 GiB。总时长不限，60 秒没有新数据就报 `net_timeout`。每个插件同时最多下 3 个，所有插件合计最多 6 个，再多的直接失败，要排队请自己排。
- `onProgress` 大约每秒叫五次；服务器没说文件多大时 `total` 是 `null`。`contentType` 是服务器给的类型，没给就是 `null`。
- 用 `signal` 取消时抛 `AbortError`。其余失败看 `err.code`：上面那些之外，多了 `net_exists` 和 `net_write_failed`（网络没问题，是存不下来：磁盘满、没权限、智库被关掉或换掉，重试同一个链接没有用）。服务器回了 4xx、5xx 时是 `net_failed`，`err.status` 是状态码；带签名的链接过期通常是 403，重新取一个链接再下。

网页版和手机版的 CSP 不一样，要在那两端单独试。

## 用户自己添加的网站，和从网站播放视频：`ctx.sites`、`ctx.ui.mountVideoPlayer`（2026-12-27 起）

事先知道要访问哪些主机，写进 `network` 就够了。网站由用户在使用时才加进来的插件（订阅、规则、自建服务），清单写 `"userSites": true`，用 `ctx.sites` 逐个请用户允许。只在桌面版有，先判断 `if (ctx.sites)`。

```js
const { allowed, refused } = await ctx.sites.request([{ host: 'www.example.com', reason: '搜索和选集' }])
if (allowed.includes('www.example.com')) {
  const res = await ctx.net.request('https://www.example.com/search?q=…')
}
```

- 许可窗口由 Forsion 的主进程画，插件碰不到。窗口列出每个主机和你写的 `reason`（一行，最多 80 个字符），用户可以只允许其中几个。一次最多问 20 个。
- 已经答过的不会再问，每次用之前都可以直接调 `request`。用户关掉窗口不算拒绝，但这次运行里不再问同一个主机；连着 3 次没有得到允许，插件重新启动之前不再弹窗。
- 许可按完整主机名记录，不含子域名。申请时只传主机名，省略端口。`ctx.net.request` 仍只走 HTTPS 的 443 端口，拒绝内网地址，重定向逐跳核对。跳到没允许的主机时报 `net_domain_not_declared`，`err.host` 是那个主机名，可以拿去再问用户。
- 用户在「设置 → 插件 → 这个插件」里能看到所有答过的网站，逐个收回。收回对下一次请求立即生效，正在放的视频也会断。`ctx.sites.subscribe(cb)` 在答案变化时通知，`list()` 读现状，`forget(hosts)` 放弃不再需要的网站（拒绝过的不会因此消失）。
- 许可只属于这个插件和这台电脑，卸载插件时清掉。

### 找出网页里的视频地址：`ctx.sites.findVideo`

很多网站的视频地址要等页面脚本运行后才出现。`findVideo` 在一个看不见的独立网页会话里打开它，把页面请求过的视频地址告诉你，播放列表排在前面：

```js
const [video] = await ctx.sites.findVideo('https://www.example.com/play/1-1', { timeoutMs: 20000, signal })
// { id, url, referer, kind: 'hls' | 'file' }
```

- `findVideo` 和 `openCheck` 的顶层页面只能通过 HTTPS 访问 443 端口。页面可以从其他公网主机加载脚本和内嵌播放器，页面内的 HTTPS 和 WSS 请求可用 443 或 1024–65535 端口，浏览器自己禁用的端口（如 6000）仍打不开。
- 你只拿得到地址，拿不到网页内容和 Cookie。页面默认不带登录状态，只有用户在这个网站完成过 `openCheck` 时，才带上那次验证留下的状态。页面不能开新窗口、下载或申请权限，用完就销毁。缺省等 25 秒，最多 45 秒。每个插件同时最多打开 2 页。
- 失败看 `err.code`：`sites_not_allowed`（`err.hosts` 是还要用户允许的主机）、`sites_no_video`、`sites_timeout`、`sites_busy`、`sites_check_needed`（网站回了 401、403、429 或 503）、`sites_bad_request`、`sites_unreadable`（本机的许可记录读不出来，全部按不允许处理）、`sites_failed`。
- 网站要求人工验证时，调 `ctx.sites.openCheck(page)` 打开一个看得见的窗口，由用户自己完成，关掉窗口后再重试。验证留下的状态只用于这个插件之后对那个网站的访问，插件停用就没了。Forsion 不会代替用户完成验证。

### 播放：`ctx.ui.mountVideoPlayer`

```js
const player = ctx.ui.mountVideoPlayer(el, {
  source: { found: video.id },            // 或 { url, referer }，主机必须允许过
  startAt: 312,
  next: { label: '下一集', run: playNext },
  onState: ({ phase, position, duration }) => {},
  onError: async (e) => {
    if (e.reason === 'not-allowed') {
      const { allowed } = await ctx.sites.request(e.hosts, { videosFrom: 'www.example.com' })
      if (allowed.length) player.update({ source: { found: video.id }, startAt: e.position })
    }
  },
})
```

- 用的是 Forsion 自己的播放器和控制条，支持 HLS（m3u8）和浏览器能放的单个文件（mp4、webm 等）。`el` 要有高度。
- 播放 `findVideo` 找到的视频时，传 `source: { found: video.id }`。这类视频可通过 HTTPS 使用 443 或 1024–65535 端口。插件直接传 `source: { url }` 时，起始地址只许用 HTTPS 的 443 端口。
- 两种来源的子播放列表、分片、密钥和视频重定向都可通过 HTTPS 使用 443 或 1024–65535 端口。主进程读取视频时带上网站播放器用的 Referer，每个地址和每一跳重定向都按主机名核对许可，拒绝 IP 直连和内网地址。
- 视频常常放在另一个主机，并且会换。带着 `videosFrom` 去问，窗口里会多一个选项「以后这个网站的视频放在别的地址，也直接播放」。它只对 `findVideo` 在那个网站的页面上见到的视频有效，用户拒绝过的主机仍然拒绝。带 `videosFrom` 时，主机必须是 `findVideo` 或播放器的 `not-allowed` 报出来的，否则报 `sites_bad_request`。
- `onError` 的 `reason` 可以是 `not-allowed`（看 `hosts`）、`expired`（网站回了 401、403、404 或 410，重新 `findVideo`）、`unsupported`（格式或加密放不了）、`network`（读取中断）。同一次启用中打开第五个播放器时，最早的播放器会停播并报告 `network`。`position` 是停在哪里，重试时当 `startAt` 传回去。不给 `onError` 时播放器自己显示原因。
- `phase` 是 `opening`、`playing`、`paused`、`buffering` 或 `ended`；播放中大约每秒通知一次。进度由插件自己存。
- `update({ source })` 换视频，也用来重试同一个；`play()`、`pause()`、`seek(秒)`、`state()`、`dispose()` 照字面。
- 先判断 `if (player.capture)`。`await player.capture({ maxWidth: 640 })` 返回 `{ bytes: Uint8Array, mime: 'image/jpeg', width, height, position }`，不含播放地址或读取句柄。`position` 是截帧时的播放时间（秒）。图片只含视频画面，不含控制条和字幕层。视频中的纯黑帧也能截取。
- `player.capture()` 的宽度上限默认为 1280 像素，`maxWidth` 限制在 160 到 1920 之间。画面等比缩小，不放大，高度最多 1920 像素。JPEG 质量为 0.85。
- 截帧时若正在跳转，最多等 3 秒。超时、尚无画面、播放出错、许可被收回或无法确认、播放器因数量限制停播，或截帧完成前换源、重试、卸载（包括 `dispose()`），都会以 `err.code === 'player_no_frame'` 拒绝。画面读不出或编码失败时，错误码为 `player_capture_failed`。
- 不支持 DRM，也不提供整段视频下载接口。

## 密钥与翻译服务：`ctx.secrets`、`ctx.registerTranslationEngine`（2026-11-24 起）

### 存 API 密钥：`ctx.secrets`

只在桌面版有（先判断 `if (ctx.secrets)`）。值用系统钥匙串加密后存在本机，按插件分开；不同步、不进插件数据、不进诊断快照。卸载插件时没勾「保留设置」就一起删掉。

```js
await ctx.secrets.set('svc.deepl', JSON.stringify({ key }))
const saved = JSON.parse(await ctx.secrets.get('svc.deepl') || 'null')
```

- 方法：`get(key)`（没存过回 `null`）、`set(key, value)`、`delete(key)`、`has(key)`、`keys()`。`has` 和 `keys` 不解密。
- 键名 `^[a-z0-9][a-z0-9._-]{0,63}$`，值不超过 8192 个字符，每个插件最多 64 条。
- 失败时错误的 `code`：`secrets_bad_key`、`secrets_too_large`、`secrets_too_many`、`secrets_unavailable`（这台电脑没有可用的系统加密，什么也没存，绝不明文落盘）、`secrets_locked`（存过但现在解不开，比如钥匙串锁着；**不是没存过**，别当空的处理、别覆盖）、`secrets_failed`。
- 已存的密钥别再填回输入框，写「已保存，留空表示不改」。
- 插件和宿主在同一个渲染进程里，「按插件分开」是为了整洁，不是安全边界。

### 把一家翻译服务接给整个应用：`ctx.registerTranslationEngine`

和 `ctx.tangu.translate` 同一道门。登记后用户就能在结果卡的服务菜单、「设置 → 模型 → 默认模型 → 翻译」里选它；选中后，编辑器的翻译、划线翻译以及其他插件不点名模型的 `ctx.tangu.translate` 都走它。

```js
const off = ctx.registerTranslationEngine({
  id: 'deepl',                       // ^[a-z0-9][a-z0-9-]{0,31}$，同 id 重登记 = 替换
  name: 'DeepL',                     // 字符串或 { zh, en }
  ready: () => hasKey,               // 便宜、同步；false 时不出现在可选列表里
  translate: async ({ text, to, before, signal }) => callDeepL(text, to, before, signal),
})
```

- `to` 是英文语言名（`'Chinese (Simplified)'`、`'English'`、`'Japanese'`、`'Korean'`、`'French'`、`'German'`、`'Spanish'`、`'Russian'`，以后可能加），自己映射成厂商的代码。
- `text` 里的公式、代码、链接地址已经换成了 `ZXQ1a2b3c4d_0QXZ` 这样的标记，原样留在译文里。宿主负责还原和校验；标记丢了用同一引擎重试一次，再不行报 `translation_format_lost`。
- `before` 是选区前面一段原文，只用来消歧（比如 DeepL 的 `context`），别翻进结果。
- 出错就 reject 一条人话（「DeepL 没有翻：密钥无效（HTTP 403）」），用户在卡上看到的就是它，错误码是 `translation_engine_failed`。用户选的服务 `ready()` 为 false 时报 `translation_engine_unavailable`；宿主**不悄悄换**到别的服务，卡上会给「用 Forsion 模型重试」。
- 插件停用、重载时自动撤销登记。用户选了、但引擎没登记（插件停用、网页和手机版）时当作没选，走 Forsion 模型。
- 选择存在本机，不同步（密钥也只在这台电脑上）。

### 当前选择：`ctx.translation`

- `current()` 回 `{ engine: { pluginId, id, name } | null, model: { id?, name } }`；`engine` 为 `null` 表示走 Forsion 模型（「翻译」那一格）。
- `use(id | null)`：切到**自己登记的**某个引擎，或回 Forsion 模型；别的插件的引擎会被拒。
- `subscribe(cb)`：选择或已登记的引擎变了（任何窗口）就回调，返回取消订阅。

### 结果卡上的服务菜单：`card.service`

`registerSelectionAction` 的 `card` 里加 `service: true`（只对 `output: 'preview'` 有效）：卡头那句「机器翻译 · …」换成当前服务的小下拉，列出所有可用的引擎、「Forsion 模型 · 模型名」，插件登记了设置页时还有「翻译设置…」。选一项会改本机选择并立刻重跑。动作失败时卡上多两个按钮：「用 Forsion 模型重试」（只这一次：这次 run 收到 `cx.noEngine === true`，run 里调的 `ctx.tangu.translate` 跳过引擎；自己有缓存的，这次别读按引擎存的缓存，结果也别记到引擎名下）和「去设置」。只在 `run` 通过 `ctx.tangu.translate` 翻译时有意义。

各家接口照厂商官方文档自己写，接口主机写进 manifest 的 `network`、用 `ctx.net.request` 调。

## 按需加载包里的文件：`ctx.assets`（2026-12-18 起）

`main.js` 每次启动都会被读进来。几 MB 的代码分块、wasm、字体别塞进 `main.js`，放在包的 `assets/` 目录下，用到时再取。`main.js` 不是模块、没有顶层 `await`，要在异步函数里取，并接住失败：

```js
async function loadEngine() {
  const url = ctx.assets?.url('assets/engine.js')
  if (!url) return null // 旧宿主 / 不支持的端 / 没签名：降级
  try { return await import(url) } catch { return null } // 拿到地址不等于一定能加载成功
}
async function loadCore() {
  const wasm = ctx.assets?.url('assets/core.wasm')
  return wasm ? (await WebAssembly.instantiateStreaming(fetch(wasm))).instance : null
}
```

- `ctx.assets.url(相对路径)` 传包里的完整相对路径，带 `assets/` 前缀。它按宿主最近一次核验过的清单返回地址或 `null`，不会抛错。拿到 `null` 的情况：旧版宿主（没有 `ctx.assets`）、不是本机桌面 App（手机和设备页暂不支持）、包没有官方签名、文件不在 `SIGNATURE` 清单里或不在 `assets/` 下、插件已停用。拿到地址后加载仍可能失败（比如包在磁盘上被改过、刚更新过），调用方要接住。
- 目前只开给包根带 `SIGNATURE`、且能用 App 里钉死的公钥验过的包（官方包）。只给 `SIGNATURE` 列出、且在 `assets/` 下的文件，每次都核对 sha256；`manifest.json`、`SIGNATURE`、入口 `main.js` 都不给。
- 延后的是 `assets/` 下文件的签名摘要核对：只用 `ctx.assets` 取资产、没有主进程半身的包，下发资产地址时只核 `manifest.json` 和入口（用这次交给页面的那份字节），`assets/` 下的文件要到地址被取用时才对 sha256。安装、复制、版本留档仍可能读这些字节；带主进程半身的包照旧在播种、更新、装载时逐个核对全部文件。入口别放进 `assets/`：入口写在 `assets/` 下的包拿不到资产地址。
- 官方插件要用上这个，插件 id 和它的签名公钥要钉进 App（`desktop/electron/pinnedPluginKeys.json`，或者随包插件清单里的签名公钥）。钉公钥只决定资产地址给不给，不会让插件随 App 安装，也不改文件的默认打开方式。
- 地址里带当前安装的版本。插件更新后旧地址取不到，重新调用 `url()`。
- Worker 必须和页面同源：先 `fetch` 脚本，再用 `blob:` 地址启动。Worker 里的相对 `import` / `fetch` 不会按包地址解析，要用 `ctx.assets.url()` 拿绝对地址传进去。
- 资产不保密：同一窗口里的其他插件也能读到。凭据不要放进包里。

## 内部接口 `ctx.internals`（2026-11-16 起）

正式接口缺东西、又不想等 Forsion 发版时，可以用内部接口直接读 Forsion 自己的状态，或者拿到它的内部模块。**它不稳定**：里面的东西跟着 Forsion 内部走，任何一版都可能改名、改形状或消失，不算破坏性变更，也不会提前通知。只在桌面版有；网页版、手机版和旧宿主上 `ctx.internals` 是 `undefined`，一定先判断再用。

分两级，都要在 manifest 的 `capabilities` 里声明：

```json
{ "capabilities": ["internals"], "internalsVerified": ["2.14"] }
```

**第一级 `internals`**：只读。拿到的是冻结的数据副本，里面没有函数，改不了 Forsion。

```js
const k = ctx.internals
if (!k) return
k.stores()                                            // 能读哪些：page、app、workspace、spaces、commands、ui……
const path = k.read('page', (s) => s.activePage)      // page 指向当前活动的那个面板
const off = k.subscribe('page', (s) => s.activePage, (now, prev) => { /* … */ })
k.host.mainWindow                                      // 每扇窗口各跑一份插件；自己发起的写库动作只在主窗做
```

- 副本里函数、类实例都去掉了；`Date` 变成毫秒数，`Map` 变成 `[键, 值]` 对的数组，`Set` 变成数组。`selector` 拿到的也是副本。
- `subscribe` 在同一轮里的多次变化只算一次；选出来的数据没变就不通知。插件停用时宿主替你退订。
- 要写，用正式接口：改名、移动、建文件夹、写文件见上面「库里的文件夹、文件时间、改名与移动」，动别人的文件时会先问用户。

**第二级 `internals-raw`**：Forsion 内部模块的真对象，读写都行。要和 `internals` 一起声明。

```json
{ "capabilities": ["internals", "internals-raw"] }
```

```js
const ids = await ctx.internals.raw.modules()          // 能取哪些模块
const { usePageStore } = await ctx.internals.raw.import('host:desktop/frontend/src/amadeus/store/pageStore.ts')
```

- 只给得了 Forsion 共享模块表里登记的模块（页面状态、对话状态、布局引擎、React 等）；没登记的模块、函数内部的私有变量拿不到。
- **风险自负**：写坏了不一定报错；停用以后你拿到的对象收不回，用户会被提示保存并重载窗口。改写 Forsion 自己的动作时，自己负责在停用时还原。
- 要读写笔记文件，仍然优先用正式接口：Forsion 写文件有冲突检查、引用重写和同步记录，绕开会丢数据。

**插件页和商店怎么显示**：声明了内部接口的插件在设置 → 插件里带标注（第二级更醒目），详情页写明风险。`internalsVerified` 写你在哪几版 Forsion 上验过（只比到小版本，比如 `"2.14"`）；和用户正在用的版本对不上时，详情页会说一句「没在这一版上验过」，不拦。

**出错怎么办**：声明了内部接口的插件，没接住的错误会算到它头上；一分钟内连续 3 次，Forsion 会停用它并通知用户，用户可以在插件页重新启用。在沙箱里开发加载的副本不这样停用，错误照常进控制台。

**上架**：第一级照常审核。第二级要申请：投稿时在「内部接口申请理由」里写明要哪些模块、为什么正式接口不够；审核按版本过，每个新版本都要重新过审才会推给用户。没过审的版本，桌面版不会从官方商店安装。开发加载、手动安装和第三方商店来源不受这条限制。

检查：`node check-plugin.mjs <插件目录>` 会报出没声明就用、只声明第二级、直接摸 React 内部结构这几种问题，并列出第二级取用的模块。

## 从 `ctx.host` 访问宿主

在 `setup(ctx)` 里，`ctx.host` 指向 Forsion，拓展的 `ctx.base` 指向它所拓展的原插件。两者按相同的五类能力组织，具体方法随对象而变。原有写法继续可用。比如 `ctx.host.commands.registerCommand === ctx.registerCommand`，只需注册一次。

| 宿主入口 | 常用成员 | 拓展与原插件交互时 |
| --- | --- | --- |
| `ctx.host.commands` | `registerCommand`、`runCommand`、模板与新笔记处理器 | `ctx.base.commands` |
| `ctx.host.signals` | `subscribeLocale`、`onVaultEvent`、`subscribePage`、`subscribeMotion` | `ctx.base.on` |
| `ctx.host.data` | `loadData`、`saveData`、`storage`、`app`、网络、密钥、包内资产（`assets`）与账号 | `ctx.base.data.read()`、`ctx.base.storage` |
| `ctx.host.ui` | `registerView`、`mountChatBox`、`widgets` | `ctx.base.view(id)`、`ctx.base.style` |
| `ctx.host.menu` | `contextMenu`、`spaceContextMenu`、`registerFileCreator` | `ctx.base.menu(match).add` |

`ctx.host.ui.surface === ctx.ui`，各个挂载方法也与原方法相同。五个分组只读、浅冻结。原有命令执行限制、权限和释放职责都保留。只在视图挂载时创建控件，卸载时释放它们，并在停用时退订。

```js
const commands = ctx.host?.commands ?? ctx
const signals = ctx.host?.signals ?? ctx
const storage = ctx.host?.data.storage ?? ctx.storage
const refresh = () => console.log(signals.getLocale?.(), Boolean(storage))
const remove = commands.registerCommand({ id: 'refresh', title: 'Refresh', run: refresh })
const unsubscribe = signals.subscribeLocale?.(() => refresh())
return () => { unsubscribe?.(); remove() }
```

小份设置用 `ctx.host.data.loadData` 和 `ctx.host.data.saveData`，插件私有文件用 `storage`，用户要在智库里直接打开的文件放在 `ctx.host.data.app.workFolder()` 下。先探测成员是否存在，兼容旧宿主。读取失败时保留原件和未知状态，不用默认值写回。写入报错后不要换一种写法重试。

**迁移直接调用。** 请把指定自身 ID 读写数据的全局桥调用换成以上成员。需要读原插件时，用拓展的只读接口，替换直接 `peekPluginData` 或按其他 ID 访问存储的写法。适配拓展用 `ctx.bases[packageId]`，两边分别遵守读取授权。由用户在设置中选择授权，插件不要直接写 `addonDataAccess`。拓展的 `ctx.host.data.account` 也没有 `request`。

桌面端在激活插件时签发身份，无需插件自报。停用或重载会撤销本次身份，下次从新的 `ctx` 取用。如果身份签发失败，`ctx.host` 仍然可用，功能照常。本次激活的请求会走旧接口，即使通过 `ctx` 调用，也可能出现在旧接口调用记录中。

插件仍共享脚本环境。网页和手机有同样的分组，按平台提供成员，不签发桌面身份。`hostApi` 仅预留，当前不生效，清单仍按原有 `apiVersion` 规则填写。

**开发提示。** 桌面端在本机按实例记录上述旧接口的调用尝试，原有放行和拒绝条件不变。开发者模式或开发副本的插件详情页会按操作显示次数。次数包含失败的尝试，调用栈只能推断来源。来源未知的记录只进开发日志汇总，不归给目标插件。记录不含数据内容、路径、栈原文或授权值。

## 插件拓展：给装好的插件加功能（`extends` 与 `ctx.base`）

拓展是叠在另一个已装插件（原插件）上的普通插件：不改原插件的一个文件，原插件照常更新，拓展跟着它起停。想给别人的插件加一个按钮、在它的动作后面接一步、把它的数据导出去，用拓展，不用复制一份原插件来改。

拓展能做什么、做不到什么，分三圈：

1. **稳的一圈**：接在原插件的命令前后、听它告诉宿主的事、只读它的数据、带自己的命令和视图。原插件改界面不影响这些。
2. **界面那一圈**：在它的视图里加东西、往它的菜单里加项、给它的视图加样式。这些跟着原插件的界面走，原作者改了那一块，拓展就要重新适配（宿主会把那一条标成「没对上」并停住它）。
3. **改原插件已经算出或存下的东西**（它怎么算、一个动作自己的步骤、换掉一个动作）：这一期做不到。在它的事件之后、视图旁边新加的东西（提醒、角标、导出）不算这一圈，前两圈就能做。必须改原插件本身的，要么用前两圈做个近似的（比如在它的每次事件之后按你的规则另算一个值，放在它的结果旁边），要么自己复制一份原插件、换一个新 id 来改（从此收不到原插件的更新）。

Forsion 2.15.1 起，桌面版默认启用插件拓展。设置 › 插件 › 已安装插件中的「插件拓展」开关（`pluginAddonsEnabled`）控制本机是否加载拓展。商店的拓展功能由服务端的 `market_addons` 控制。

**在哪能跑**：启用插件拓展的桌面版。拨了要重启 Forsion 才生效：宿主在启动时读一次，运行中拨开关不改这一次启动。开关关着、设备页、网页版、旧版 Forsion，都把拓展包列成「接口版本不兼容」，代码一行不读。桌面开关关着时，商店的自动更新也不应用拓展包。**手机一律不装拓展包**：手机的商店不收，别的路放进去的也按「接口版本不兼容」列出。

**从源码起步**　[两个可以直接运行的桌面项目](../../examples/addons/README.md#中文)附测试卡组、本地加载步骤、打包脚本和投稿检查。商店没有开放投稿时也可以做本地验证。

### 修改 Forsion 本体界面

桌面版把本体作为一个始终运行的原插件，保留标识 `forsion`。本机拓展可以在已有或新增的普通页面上选取元素。页面无需登记拓展位置。主窗口、侧栏、设置、浮窗和通过 Portal 显示的界面各自在所属窗口应用规则。

1. 将[本地时钟示例](../../examples/builtin-addons/session-clock)整个目录复制到本机插件目录，或加载已授权的本地开发项目。普通安装的默认路径为 `~/.forsion/plugins/session-clock/`。不要将未审阅的代码放入此目录。本体拓展与宿主共享脚本环境。
2. 重启桌面版，确认「设置 › 插件 › 已安装插件」中的「插件拓展」已开启。进入「Forsion 本体拓展」，确认列表里打开的拓展都可信，再关闭「只跑原版」。这台电脑默认只跑原版。允许后，后续放入本机目录且处于开启状态的本体拓展也会运行。
3. 打开对话，或在状态栏显示当前空间。示例在对应位置添加本地时间。打开「只跑原版」可撤下全部本体拓展并保留各自的开关选择。若窗口无法操作，完全退出后以环境变量 `FORSION_DISABLE_BUILTIN_ADDONS=1` 启动一次，在设置里开启「只跑原版」后正常重启。

本体拓展清单使用 `"apiVersion": 2`、`"minAppVersion": "2.15.19"` 或更高版本，以及 `"extends": { "id": "forsion" }`。可用 `maxAppVersion` 指定不再支持的第一版。超出范围时宿主不加载入口，回到兼容版本后仍按原开关运行。只允许单个原插件，不支持商店安装、拓展包导入、插件沙箱、网页端或手机端。不能声明 `market`、`uses`、`overlay`、`deep`、`samples`，也不能捆绑引擎工具、技能或 Agent。

`ctx.base` 提供本体身份、应用版本和 `ui`。在 `main.js` 里调用 `ctx.base.ui.mount(rule)`，返回值是撤销函数。下面的规则在每个对话输入框下添加一个标签。

```js
const remove = ctx.base.ui.mount({
  id: 'composer-label',
  selector: '[data-guide-anchor="chat-composer"]',
  guard: 'div[data-ui-component="chat-box"]',
  position: 'after',
  each: true,
  render(target, signal) {
    const label = document.createElement('span')
    label.textContent = ctx.getLocale() === 'en' ? 'Draft' : '草稿'
    return label
  },
})
```

- `id` 在同一拓展内唯一。`selector` 支持标签、类、ID、属性、后代、直接子元素和逗号分组。位置、伪类、伪元素和兄弟选择器会使插入操作改变后续匹配，宿主拒绝这些写法。优先选择语义属性。私有类名可能随版本变化。
- 没有匹配时等待页面出现。单目标匹配多处时暂停，重新唯一后恢复。`each: true` 为每个符合条件的目标创建独立内容。列表复用同一元素时，用 `keyAttribute` 指定记录标识所在的属性，属性值变化时重建。可用 `guard` 核对目标类型和上下文。条件不符时暂停该规则。
- `position` 可选 `before`、`after`、`start`、`end` 或 `replace`。同一位置允许多个追加。替换成功后才隐藏原件。替换范围重叠时双方都撤下冲突处的修改，保留当前原件。停用其中一方即可自动重试。其他独立规则仍可运行。
- `render(target, signal)` 同步返回全新、未挂载的 HTML 元素。请勿自行改写目标或拦截原有事件。目标消失、规则失效、手动撤销和停用都会触发 `signal` 的 `abort` 事件。用它清理计时器和监听器。仅文字发生变化时不会重新执行 `render`。
- 单条规则可以设置 `minVersion`、`maxVersion` 限制应用版本，或用 `minTanguVersion`、`maxTanguVersion` 限制当前窗口的 Tangu 界面版本。下限包含，上限不包含。独立界面包的版本可从 `ctx.base.ui.tanguVersion` 读取，静态界面使用应用版本。升级或回退后重新核对条件。选择器和条件都相同但功能含义改变时，仍需作者检查。
- 本体规则只作用于文档中的普通 HTML 元素，排除标记为受保护的区域、插件视图、可编辑正文和已识别的账号、审批及恢复入口。原生窗口控件、嵌套文档、画布内部和未公开的业务逻辑不在此接口的范围内。区域检查用于防止误操作，无法隔离不可信脚本。

### 原插件的拓展声明

原插件可以省略这些字段。清单写 `"extensible": false` 会停用挂在它上面的拓展，用户的开关保持原值。写 `"extensible": { "data": false }` 会让 `ctx.base.data.read()` 和 `ctx.base.storage` 的读取报错，即使用户已授权也一样。库里的文件仍照常读取。`{ "deep": false }` 只声明禁止深改。开关和作者声明属于宿主策略，和安装、启停插件的接口同级，不构成安全边界。

可用 `extensionPoints` 数组声明稳定位置，例如 `[{"name":"cards","kind":"data","version":1}]`。名字在包内唯一，匹配 `[a-z0-9][a-z0-9._-]{0,63}`。`kind` 可选 `menu`、`mount`、`collection`、`data`。只有数据用正整数版本号，缺省为 1。宿主跳过坏项，在 `extensionPointProblems` 里保留原因。

先检查 `ctx.ext` 是否存在。桌面端同时启用插件拓展和稳定位置时，原插件按名字登记，拓展用 `ctx.base.point(name)` 取用。适配两个插件时用 `ctx.bases[packageId].point(name)`。只在运行时登记的名字也能用，换版前只能核对清单里的声明。

- `ctx.ext.mount(name, element, subject)` 在自己的视图内登记元素。拓展用 `.add(subject => newButton, { id })` 为每份视图创建新元素。重画元素内容时宿主自动放回挂件，换了元素要对新元素再调用一次 `mount`。宿主头行的动作区名为 `view.<viewId>.actions`。
- `ctx.ui.contextMenu(at, items, { point, subject })` 给这一次菜单命名。拓展用 `.add({ id, label, run(subject) {} })` 追加一项。菜单和界面的 `subject` 都是冻结的副本。
- `const formats = ctx.ext.collection(name)` 登记一张只许追加的表。拓展用 `.add({ id, value })` 追加普通数据，原插件每次用 `formats.items?.()` 读取当前的只读列表，条目含 `addonId`、`id` 和 `value`。
- `ctx.ext.data(name, read)` 只提供本机快照。提供者不得写入或触发同步。拓展用 `await ctx.base.point(name).read()` 获取冻结的 `{ version, data }`。封存、作者禁读和用户授权规则与读取原插件另存的数据相同。拒读、提供者报错或超时都会让读取失败。

原插件的三种 `ctx.ext` 登记和拓展的 `.add()` 都返回撤销函数，卸载时宿主自动撤销。稳定位置关闭时，`ctx.ext` 只返回空操作，菜单照常打开，`ctx.base.point(name)` 抛出 `addon-not-implemented`。拓展按原插件在 `extends[].uses.points` 和 `extends[].uses.replace` 里列出位置名和命令名，每组最多 32 个。使用任一项须在清单顶层写 `minAppVersion`。`ctx.base.commands.replace(id, …)` 仍会抛出 `addon-not-implemented`。

拓展按原插件在 `extends[].uses.points` 和 `extends[].uses.replace` 里列出位置名和命令名，每组最多 32 个；使用任一项须在清单顶层写 `minAppVersion`。桌面端默认关闭命令接管，关闭时调用 `ctx.base.commands.replace(id, …)` 会抛出 `addon-not-implemented`。

### 在桌面沙箱试改一段计算

在 `extends` 旁写一份 `deep`，只指定一个外置原插件。`deep.requires` 和清单的 `capabilities` 都要声明 `internals`、`internals-raw`。后者涉及宿主内部模块，按版本审核。试跑只改内存里的副本，不写安装目录，也不会启用改版。关闭 `pluginAddonDeepEnabled` 仍可核对和试跑。

示例中的原插件用到了常量和辅助函数。下面三行之间用 LF 换行，末尾没有换行。

```js
const CAP = 90
const asNumber = (n, fallback) => Number.isFinite(n) ? n : fallback
const interval = (amount) => Math.min(CAP, Math.round(asNumber(amount, 1)))
```

```json
{
  "id": "adjust-reminders",
  "name": "Adjust reminders",
  "version": "1.0.0",
  "apiVersion": 2,
  "extends": [{ "id": "reading" }],
  "capabilities": ["internals", "internals-raw"],
  "deep": {
    "requires": ["internals", "internals-raw"],
    "target": {
      "id": "reading", "version": "1.2.0", "main": "main.js",
      "sha256": "59b72f2ed07a49f34922c3d62fd10e9dd1d2cc36a44bdcab2f32f9291e111890",
      "selector": {
        "kind": "topLevelConstArrow", "name": "interval", "parameter": "amount",
        "bodySha256": "f7f54395b8d888796f9d447815095a8ff404da23c2a58864b86432d1248f145c"
      }
    },
    "replace": ["round", ["mul", "originalDays", 0.8]],
    "samples": [{ "input": 10.6, "before": 11, "after": 9 }]
  }
}
```

- `target` 锁定原插件清单的包名、版本和入口路径。`sha256` 取完整入口文件的字节，`bodySha256` 取返回表达式原文的 UTF-8 字节，保留括号，均用小写十六进制。同版换内容也要重新核对。
- `selector.kind` 还可用 `topLevelFunction` 指定函数体只有一条 `return` 的顶层函数声明。两种写法都只收一个具名数值参数。原表达式在原来的作用域里求值一次，可以使用顶层常量和辅助函数。引用的绑定被重新赋值或辅助函数被重复声明时，试跑会被拒绝（`mutable-closure`）。重名、无法辨认的打包或压缩源码、签名包、封存名单里的插件、`extensible: false` 或 `extensible.deep: false` 都会被拒绝。
- `replace` 只接受 JSON。用 `originalDays` 取原结果，可写有限数字、一元 `round`、`floor`、`ceil` 和二元 `add`、`sub`、`mul`、`div`、`min`、`max`，最多 64 个节点、12 层嵌套。`deep.samples` 需 1 到 64 条数值样例，和顶层样例文件分开。每条的 `before`、`after` 都须精确匹配，至少一条结果有变化。
- 请使用未压缩的源码，在 `=>` 和函数体的 `{` 旁保留空格。清单和入口文件各不超过 2 MiB，入口每行最多 1,024 个字符，改写前后的目标函数各最多 4,096 个字符。沙箱分别装载原版和改版的完整入口。宿主用私有探针取得目标函数，逐条传入 `input`，用原版的返回值核对 `before`，用改版的返回值核对 `after`。原插件无需提供测试入口。装载失败或探针取不到目标时，宿主会报 `samples-not-callable`。
- 原版和改版各用一个临时沙箱，超时就终止该进程。`ctx.saveData` 和 `ctx.storage` 写入的内容随沙箱一起清除，写智库文件会报错。试跑结束时，宿主会复核整份 `deep` 声明。声明有变，结果作废（`declaration-changed`）。

### 让 Tangu 写一个拓展

最快的路是在对话里直接说，比如「给闪卡加个朗读按钮」。Tangu（内置技能 forsion-plugin 1.156.0 起）会：

1. 在你装的插件里找到原插件（`~/.forsion/plugins/` 下，商店装的目录叫 `market-<一串>`，按清单里的 id 和名字认），读它的清单和代码，找出命令名、视图名、它报给宿主的事、它画出来的类名。**只读，不改原插件的文件**：装好的插件下次更新或重装会被整份盖掉，内置插件改了还过不了签名检查。
2. 照下面「怎么选挂接点」挑挂接点，先给你一份方案，方案末尾带一张「新建作品」卡。你点了这张卡，它就在造物里（`~/Forsion/Project/<作品名>`）新建这个拓展，对话的工作目录跟着切过去。
3. 写 `manifest.json`（新的英文 id，形如 `flashcards-read-aloud`；`"apiVersion": 2`；`extends` 写原插件的 id 和你装着的版本）和 `main.js`。
4. 有插件沙箱时在沙箱里试一遍（见「在插件沙箱里试拓展」）。
5. 用大白话告诉你：挂在哪几处、哪几处跟着原插件的界面走、读了原插件的哪些数据、怎么打开、怎么关。

要**启用拓展**，如果关闭过「插件拓展」，请在 设置 › 插件 › 已安装插件 打开并重启 Forsion。到编码工作室里这个作品的「沙箱」面板点「在 Forsion 中加载」。本机开发时请用这个入口。通过「安装到我的 Forsion」装入的副本不能免授权读取原插件的数据。读取原插件另存数据的条件见下文「只读原插件的数据」。要**停用拓展**，请在 设置 › 插件 › 原插件 › 拓展 关掉它那一行的开关，或打开「只跑原版」。

做不到的（上面第三圈），Tangu 先说明为什么，再给你两条路：用前两圈做个替代，或自己复制一份原插件、换新 id 改。由你选；哪条路都不会去改装好的原插件。

自己动手写也是同一套：照下面的清单和例子，放在造物的一个作品里，用「在 Forsion 中加载」跑。

### 清单

```json
{
  "id": "flashcards-anki",
  "name": "导出到 Anki", "nameEn": "Export to Anki",
  "version": "0.1.0",
  "apiVersion": 2,
  "main": "main.js",
  "extends": { "id": "flashcards", "minVersion": "1.3.1" }
}
```

- 写了 `extends` 就必须写 `"apiVersion": 2`：旧版 Forsion 会把 2 当不兼容拦下；写成 1 的拓展在任何版本上都拒收（旧版会把它当普通插件直接跑）。
- `extends.id` 写原插件的包名（manifest id）。原插件是从商店装的（运行身份是 `market-<一串>`）也认得出来。`market`、`minVersion` 可选。
- 叠一个原插件，或叠两个（适配拓展，2026-12-09 起）：`"extends": [{ "id": "<a>" }, { "id": "<b>" }]`，见下文「叠在两个插件上：适配拓展」。三个及以上拒收并写明原因。拓展不能再叠在另一个拓展上。
- 只做纯数据调整、没有 `main.js` 的拓展可以不写 `main`，照样装上（代码为空）。
- 引擎那一半：只有这台 Forsion 开着「拓展的工具和技能」（2026-12-18 起，测试性，缺省关）时，包的顶层才可以带 `tangu-plugins/`（给 Tangu 的工具）和 `skills/`（技能），写法和限制见下文「拓展带给 Tangu 的工具和技能」。没开的时候，顶层有 `tangu-plugins/`、`skills/`、`agents/` 文件夹（不分大小写，里面放什么都算）的拓展桌面拒装、商店解包前就拒。`agents/` 任何时候都不收。
- 商店不会把装着的普通插件原地更新成拓展（上一版的文件解包后还留着）：拓展换一个新 id 发布，或请用户先卸掉旧插件。手机的商店不收拓展。
- `samples`（可选，2026-12-09 起）：包里一份样例文件的相对路径，比如 `"samples": "samples.json"`。原插件换版后宿主先跑它再启用拓展，写法见下文「拓展自带的样例」。

### 起停与拓展的 ctx

**起停**：`extends` 算一条前置（同 `requiresPlugins`）。原插件先起；原插件停用、卸载、换版本，拓展先停，原插件回来后它跟着回来。拓展自己开、关、出错，原插件的 setup 不重跑，它开着的标签页还在。

**拓展的 ctx**：多一个 `ctx.base`（原插件的运行身份 `id`、包名 `packageId`、装着的版本 `version`，`commands` 见「接在命令上」，`view` / `style` / `menu` 见「在原插件的界面上加东西」，`on` / `files` / `data` / `storage` 见「听原插件告诉宿主的事」「只读原插件的数据」）。叠两个原插件的适配拓展改用 `ctx.bases["<原插件 id>"]`（每个原插件一份，成员同 `ctx.base`；只叠一个时 `ctx.bases` 里那一份就是 `ctx.base`）。`ctx.account` 里**没有 `request`**：拓展不能用用户的 Forsion 账号请求云端。其余都是拓展自己的：自己的数据、自己的联网白名单、自己的工作文件夹 `Plugins/<拓展 id>`，不继承原插件的任何权限。

### 怎么选挂接点

从用户想要的效果出发，取第一行能做到的。前五行和宿主打交道，原插件重画、换样式都不受影响；后三行跟着原插件的界面走，要跟用户说清楚。

| 想要… | 挂接 | 跟着原插件的界面走？ |
|---|---|---|
| 在它的某个动作前后做点事（确认、备份、记一笔、接下一步） | `ctx.base.commands.before` / `.after('<命令名>', …)` | 不 |
| 给命令改名、换默认键、藏起来 | 清单的 `overlay.commands`（不用写代码）或 `ctx.base.commands.overlay` | 不 |
| 它做完某件事时跟着做（一轮复习完、存了文件、改了设置） | `ctx.base.on('activity:<名字>' \| 'achievement:<id>' \| 'data' \| 'file:<glob>', …)` | 不 |
| 用它的数据（导出、统计、搜索） | `ctx.base.files(glob)` + `ctx.app.readFile`；`ctx.base.data.read()`、`ctx.base.storage.*`（商店拓展要用户允许，见下文） | 不 |
| 一个新动作、一块自己的面板 | 拓展自己的 `ctx.registerCommand` / `ctx.registerView`（新建标签页里归到原插件那一格） | 不 |
| 在它的视图**里面**加按钮、角标、一行字 | `ctx.base.view('<视图名>').insert(选择器, 元素)`；`.on()` 听它的点击，`.text()` 读它显示的字 | **跟** |
| 在它弹的菜单里加一项 | `ctx.base.menu({ has: '<已有条目的文字>' }).add(…)` | **跟** |
| 改它视图的样子 | `ctx.base.style(css)` | **跟** |

- 名字从原插件的 `main.js` 里找：`registerCommand({ id })`、`registerView({ id })`、`ctx.activity.log('<名字>')`（清单的 `events` 里也列着）、`ctx.achievements.track('<id>')`。写短名，不带 `amadeus:<插件>:`。打包过的 `main.js`（一行很长）里这些照样是字符串，搜 `registerCommand`、`registerView`、`class="`、`className` 就能找到。
- 选择器用原插件自己的稳定类名和 `data-*` 属性，不用位置（`:nth-child`）和打包生成的名字。几条窄的挂接好过一条宽的：各自失配、各自停。
- 信号未必是你以为的那个时刻，读一读 `ctx.activity.log` 前后的代码。闪卡在复习完一轮时、**以及**复习了几张后中途关掉复习页时，都会记一次 `review`，所以「复习完一轮」= 收到 `'activity:review'` 时完成块（`.fc-cele`）在屏幕上（例子 3）。
- 优先听原插件在清单 `events` 里**声明过**的活动名（闪卡声明了 `review`）。原插件更新后，宿主的体检只判这些：声明了的、或者这一版实际记过的，算在；以前声明过、这一版既没声明也没记过的，标「没对上」。从没声明过的名字不判：原插件哪天不再记它，这条挂接只是不再响，没有人会知道。
- 拓展没有它也能用的挂接，标成可有可无（`{ optional: true }`，见下文「可有可无的挂接」）：原插件新版没了它，只跳过这一条，不停整个拓展。

### 接在命令上：`ctx.base.commands`

命令名写原插件自己的短名（它 `registerCommand` 的 `id`，比如闪卡的 `flashcards-open`），不带 `amadeus:<插件>:` 前缀。每个调用都返回撤销函数；拓展停用时宿主一并撤。命令从哪里被点（命令面板、快捷键、Ribbon、手机「⋯」、设置详情页、Agent、编码工作室的发布、沙箱）都按同一套规矩合成。

```js
const base = ctx.base
// 前面问一句：明确返回 false 才取消这一次；要等用户回答就用宿主的确认框
base.commands.before('export', () => ctx.ui.confirm({ title: { zh: '导出前先备份？', en: 'Back up before exporting?' } }))
// 后面接一步：只在原动作成功之后跑，拿到原动作的返回值
base.commands.after('export', (args, receipt) => { /* 备份 */ })
// 改样子：标题、默认键、隐藏
base.commands.overlay('export', { title: { zh: '导出卡组', en: 'Export deck' }, hotkey: 'Mod+Shift+E' })
```

- `before` 明确返回 `false`（或 resolve 成 `false`）会取消本次命令，接管者、原动作和后续步骤都不跑。人点的取消安静结束。Agent 调用被取消时，它拿到一条写明被哪个拓展取消的错误。返回其他值或什么也不返回时继续派发。抛错或超过 5 秒没回，宿主会给你的拓展记一次错并继续派发。开着 `ctx.ui.confirm` 等用户回答时不计时，框关了再算 5 秒。
- 后面接一步：只在原动作成功做完之后跑，第二个参数是原动作的返回值（Agent 调用时是它的回执）。调用方不等它；它出错只记账，不影响原动作的结果。超过 5 秒宿主不再等它，接着跑下一个拓展的那一步。原动作出错时它不跑。
- 多个拓展的 `before` 和 `after` 各自按挂接表的顺序跑。拓展收到的参数和回执是冻结的副本。
- 接管命令时，用 `ctx.base.commands.replace(id, (args, { original, yieldBack }) => …, options)` 登记候选。同一拓展对同一原插件的同一命令只能登记一次，命令须列在对应的 `extends[].uses.replace` 中。只有用户在本机选中的拓展生效。未选或所选拓展已停用时按原版走。`before` 仍可取消这次派发。
- 接管者可以直接返回结果、用 `await original()` 取得原动作的结果再处理，或用 `return yieldBack()` 把这次命令交还原插件。两个入口共用一次机会，重复或过期调用会抛错。只有原动作成功才跑 `after`。接管者抛错、超时、停用或什么也没返回，宿主都不会补跑原动作。接管者有 20 秒处理时间，原动作执行期间不计时，结束后重新给 20 秒。Agent 调用时，接管也须显式传入 `{ agent: true }`。
- Agent：原插件同意 Agent 调它的命令，不等于你这一步也跟着跑。缺省只在人点的时候跑；写 `{ agent: true }` 才在 Agent 调用时也跑。`{ optional: true }` = 原插件新版没了这条命令时只跳过这一条，不停整个拓展。
- 改样子（`overlay`）：`title` 写字符串、`{ zh, en }` 或返回字符串的函数；`hotkey` 改的是默认键（写法同 `registerCommand` 的 `hotkey`），`null` 去掉原插件的默认键，必须带 `Mod`（代码里写错直接抛 `TypeError`，清单里写错只丢这一项、控制台警告），用户自己设过的键永远优先；`hidden: true` 让这条命令不出现在命令面板、快捷键、Ribbon、手机「⋯」和 Agent 的命令目录里，原插件自己界面上的按钮照常能用。同一字段有几条改法时以后登记的为准；撤了之后标题和键都回到原样。
- 只改样子不用写代码：写在清单的 `overlay` 里，没有 `main.js` 也能装。
- 改样子也可以标成可有可无：代码里 `overlay(id, patch, { optional: true })`，清单里那一条加 `"optional": true`（只认字面的 `true`，只写 `optional` 不写改法的那条照旧丢掉）。原插件新版没了这条命令时只跳过这一条（「1 处没对上」），不停整个拓展。如果它是你挂在原插件上的唯一一处，跳过它就等于拓展停着，设置里会写明。

```json
"overlay": {
  "commands": {
    "export": { "title": { "zh": "导出卡组", "en": "Export deck" }, "hotkey": "Mod+Shift+E" },
    "start-review": { "hidden": true }
  }
}
```

### 在原插件的界面上加东西：锚点、菜单、样式

**界面锚点 `ctx.base.view(viewId)`**：指着原插件视图里现成的一块，说「放在这一块里」。`viewId` 是原插件 `registerView` 登记的那个短名（闪卡的复习台是 `review`）；视图没开着时登记照样成立，开了就挂。只认原插件自己的视图，宿主不给整个窗口级的锚点。

```js
const review = ctx.base.view('review')
const btn = document.createElement('button')
btn.className = 'fc-btn ghost sm'          // 用原插件自己的类名，看起来像它的按钮
btn.textContent = '朗读'
review.insert('.fc-hdr', btn, { id: 'speak' })            // 放在头部那一条的末尾；position 还可以是 start / before / after
review.on('.fc-flip .fc-btn', 'click', (e, match) => {    // 听「显示答案」的点击
  speak(review.text('.fc-card .fc-face'))                 // 读那张卡此刻显示的字（拓展自己加的不算）
})
```

- 宿主替你做四件事：圈在原插件的视图里（选择器只在视图根里找，`:scope` = 视图根）；原插件整块重画后重新挂上，同一个锚点始终只有一个；回调出错记到你的拓展头上，不连累原插件；拓展停用时摘干净（节点、监听、样式）。都返回撤销函数；同一个 `id` 再登记一次 = 换掉旧的。
- 指到多处时只挂第一处（按文档顺序），`on()` 也只听第一处里的事件。宿主给你的元素包一层 `display: contents` 的容器（带 `data-forsion-addon`）。同一处挂着几个拓展时，先后按设置里拓展的排序，这次打开里固定。
- `insert` 只收你自己新建的元素（页面上已有的元素不许拿来挪），里面不能有 `<style>` / `<link>` / `<script>`（样式用下面的 `ctx.base.style`）。这是防误用，不是沙箱：拓展和原插件在同一个 JS 环境里。
- 能听不能拦：`on()` 在视图根上捕获阶段委托，`stopPropagation` / `preventDefault` 对它不起作用，原插件自己的反应照常。
- 要点进去才出现的位置（比如翻面后才有的评分区），没出现时记「还没出现」，出现了就挂。**连着 3 次打开这个视图都没见到**、而且原插件当前版本下从没见到过，才标「没对上」（原插件改了类名或结构，要重新适配）；原插件什么都没画出来的那次不算一次打开。见到一次就恢复。
- 同一个视图在一个窗口里开着两份时，`insert` 的元素只放在先开的那一份里（一个元素只能在一处），那份关了挪到下一份；`on()` 两份都听。
- 原插件一看到外来节点就重画、和宿主打起来时，宿主在一个任务里重新挂到 200 次就停下那一条、记一次错。
- 选择器写错、缺 `id`、位置不认识：当场抛给你，不登记。

**样式 `ctx.base.style(css)`**：一段只在原插件视图里生效的样式，返回撤销函数，拓展停用时撤掉。宿主交给浏览器解析，把解析出来的规则包进 `@scope`（原插件的视图根）。只认普通规则和 `@media` / `@supports` / `@container`；不许引外部资源（`url()` 只能是 `data:`，`image-set()` 等一律不行）；反斜杠转义只能写在字符串里。不合规矩当场抛 `addon-style-rejected`。

**菜单 `ctx.base.menu({ has }).add(item)`**：往原插件请宿主弹的菜单（`ctx.ui.contextMenu`）里加一项，加在最后、前面补一条分隔线。

```js
ctx.base.menu({ has: { zh: '导出卡组', en: 'Export deck' } })
  .add({ id: 'anki', label: { zh: '导出到 Anki', en: 'Export to Anki' }, run: () => exportToAnki() })
```

- 菜单条目没有固定的名字，所以按菜单里已有条目（或小节标题）的**整条文字**认：「导出」认不成「导出卡组」；首尾空白、末尾的「…」和大小写不算。`{ zh, en }` 两种都认。
- 唯一对上才加。`has` 可以给一个数组，每段都要对上。每段都找得到，但有一段同时对上两条，或在同一种界面语言下先后对上两个样子不同的菜单，宿主就标「没对上」。宿主按条目和小节标题的文字集合认菜单，顺序和分隔线不影响匹配。
- 菜单里找不到 `has` 写的文字时，这次不加菜单项，也不会仅凭这一点标「没对上」。比如原作者把「导出卡组」改成别的名字，拓展的菜单项就不再出现。
- 换了界面语言：要么仍加在对的菜单上，要么不加，不会加到别的菜单上。原插件的条目写成 `{ zh, en }` 的，换语言照样加；原插件自己按语言给纯文字的，换了语言这一次不加，换回来照常。
- 菜单更新条目（`update`）时，只在条目仍和认定的菜单对得上时加回你的项。这个动作不会改挂接的判定。点了你那一项出错记到你头上，拓展停用时，开着的菜单当场去掉它那一项。

**自己另加的视图**：拓展照普通插件那样 `ctx.registerView` 加的视图，在新建标签页里归到原插件那一格。

### 听原插件告诉宿主的事 `ctx.base.on`

原插件每次调宿主接口宿主都在场，所以拓展能听到它做成的事，不用原作者另外发通知。一共四路，**要点名听哪一路**，没有「全都听」：

| 写法 | 什么时候收到 | 事件里有什么 |
|---|---|---|
| `'activity'` / `'activity:<名字>'` | 原插件 `ctx.activity.log(名字, detail)` 被宿主收下 | `name`；`detail` 是消毒后的副本（同活动日志：键名合法的才留，值转成字符串截 80 字，`text` 截 40 字） |
| `'achievement'` / `'achievement:<id>'` | 原插件 `ctx.achievements.track(id, n)` 让计数真涨了 | `name`；`count` = 这次涨了多少 |
| `'data'` | 原插件 `ctx.saveData(…)` 落盘成功 | 不带值，要看内容用 `ctx.base.data.read()` |
| `'file'` / `'file:<库内路径或 glob>'` | 原插件 `ctx.app.writeFile(path, …)` 落盘成功 | `name` = 规整后的库内路径 |

```js
const off = ctx.base.on('activity:review', (e) => { /* 复习完一轮：e.detail.count 张 */ })
ctx.base.on('file:**/*.deck.md', (e) => { /* e.name 刚写完 */ })
```

- **只报经过宿主、而且做成了的**：写失败、原插件已停用、活动被宿主丢掉（事件名不合法、detail 不是纯数据：带 getter、函数、`Date` 之类的不报）、计数没涨（`n` ≤ 0、封顶），都不报。宿主这一侧看不到的不算在内：活动日志在设置里关掉了、落盘失败，照样会报。原插件自己的事件总线、按钮直接调的函数听不到，只能从界面上看。
- 闪卡这类插件一轮复习按批记一次活动、每张卡记一次成就：点名 `'activity:review'` 一轮只收一次，不点名就会收几十次 —— 所以必须点名。`'<路>:'` 后面空着、`'*'`、不认得的路、`'data:…'` 当场抛 `TypeError`。
- 通知在原插件那次调用落定之后、下一个任务里发：你的回调抛错或很慢，原插件那次写入的结果和快慢都不变，错记在拓展头上。返回撤销函数；拓展停用时宿主一并撤。
- 有拓展在听时，原插件 `saveData` / `writeFile` 返回的 promise 不再是同一个对象、晚一个微任务落定（值和失败原因不变）；没人听这一路时原样。

### 只读原插件的数据

```js
const decks = await ctx.base.files('**/*.deck.md')   // 库里的文件：库相对路径
const text = await ctx.app.readFile(decks[0])          // 内容照常用 ctx.app.readFile 读
const saved = await ctx.base.data.read()               // 它 ctx.saveData 存的那份 JSON
const cache = await ctx.base.storage.readText('cache/index.json')
const entries = await ctx.base.storage.list()          // 它的数据文件夹
```

- **读的是磁盘上那一刻的快照**，不走原插件自己的读取路径：声明了 `syncData` 的那份 JSON，原插件自己读会触发跨设备对账，拓展读不会。
- **读失败会 reject，不当空**：没存过 `data.read()` 回 `null`、数据文件夹里没有那个文件 `readText` 回 `null`、文件夹不存在 `list()` 回 `[]`；读错误照实报错，`data.read()` 读不出来 / JSON 坏了是 `err.code === 'plugin-data-unreadable'`。
- **不给写**：原插件把数据放在内存里整份写回，外面写进去会被它盖掉或盖掉它没存的改动。要改它的数据，改它放在智库里的文件，或调它的命令。
- `files(glob)` 列的是库里的文件（笔记 + 文件树里的其他文件，点开头的文件 / 文件夹不列），`**` 跨目录、`*` 一段、`?` 一个字符、`{a,b}`。清单本身读不出来（比如没有打开的库）会 reject；库里某个文件夹读不出来时和文件树一样会少它。
- **本机开发**。用「在 Forsion 中加载」运行造物项目时，拓展无需用户另行授权就能读未封存的原插件的 JSON 和数据文件夹。开发副本遮住已装副本，或本机装有同包的商店版时，不享受这项豁免。这两种开发副本和手放进插件文件夹的拓展都会被拒（`err.code === 'addon-data-denied'`，`err.reason === 'not-local'`）。发布后从商店安装的拓展要按原插件逐个授权。智库里的文件仍用上面的 `files(glob)` 和 `ctx.app.readFile` 读。
- **封存名单**。宿主按插件 ID 查名单。所有拓展都不能读取名单上原插件的 JSON 和数据文件夹（`err.reason === 'sealed'`）。名单包括后台管理、健康和 Obsidian 桥，也预先列入了 Extend 和商业版。
- 桌面宿主提供钥匙串桥时，拓展可以用自己的 `ctx.secrets`。`ctx.base` 和 `ctx.bases[...]` 都不提供原插件的钥匙串。宿主会移除拓展的 `ctx.account.request`。
- `data.read()` 返回一层记录访问的视图。宿主在本机记录读过的字段路径和类型，不记值。宿主还会标记枚举过的对象和探测过的键，核对时不把这些键判为「没了」。具体规则见下文「数据格式变了」。要把视图传给 `postMessage` 或存入 IndexedDB，先用 `JSON.parse(JSON.stringify(x))` 复制一份。
- **原插件换版后数据格式变了**：宿主拿你读过的字段对着新版存下的 JSON 比，确定变了才停你读这份 JSON（`err.reason === 'data-changed'`），等用户确认。怎么判、用户看到什么、怎么写不误伤，见下文「数据格式变了」。

### 商店拓展读取原插件的数据（测试性）

从商店装的拓展要读原插件另存的 JSON（`ctx.base.data.read()`）或数据文件夹（`ctx.base.storage`），用户得先允许。这两个接口只给读。没有得到允许时，读取会以 `AddonDataError` 拒绝（`err.code === 'addon-data-denied'`，`err.reason === 'not-allowed'`）。错误消息会指向 设置 › 插件 › 原插件 › 拓展。

- 订阅确认卡上，每个原插件各有一行 `读取「{name}」另存的数据（只读）`。卡片优先沿用账号的选择，其次沿用本机的选择。只有授权状态已知且两边都没选过时，才默认勾选。内容拓展没有这行。封存的原插件只显示说明，没有勾选框。
- 装上后，用户可以在 设置 › 插件 › 原插件 › 拓展 里改拓展那一行的「读取数据」，下一次读就按新的选择。适配拓展在两个原插件的页面上各有一个开关。用 `ctx.bases[包名].data.read()` 时可能一边读得到，另一边被拒。
- 在另一台设备恢复拓展时，账号对某个原插件没有表态，就保留该设备已有的选择。此时本机也没有有效授权才会拒读。本机明确拒绝过就保持关闭，确认还没选过时，设置里会标「要你决定」。

主进程代读时会再核一次用户的选择。这项授权靠拓展遵守接口约定，代码仍在宿主的 JavaScript 环境里运行。请通过 `ctx` 读取原插件的数据，避免直接调用宿主的桥。

`data.read()` 读的是原插件用 `saveData` 保存的 JSON。`storage` 代读只开放应用层，没有 `vault()`。无论直接写路径还是经软链接，都不能读取库层（`vaults/`）的文件或列出其中的目录。请捕获读取错误，不要把失败当成空数据。通过 `ctx.bases[...]` 读取的适配拓展也遵守这些规则。

- 路径首段为 `vaults` 时（不分大小写，也包括单独的 `vaults`），`storage.readText()` 和 `storage.list()` 返回的 Promise 会以 `TypeError` 拒绝。在 `try/catch` 里用 `await`，或用 `.catch()` 捕获。
- 主进程会核对真实路径。目标位于库层或插件数据目录之外，或请求带有 `vault !== undefined`（即使是当前库）时，主进程会拒绝请求，错误消息为 `addon-data-denied: app-layer-only`。

### 叠在两个插件上：适配拓展（2026-12-09 起）

用户想把两个装着的插件接起来（「番茄钟一结束就记一次喝水」「复习完一轮就打一次卡」），写**一个**同时叠在两边的拓展，不写两个，也别只挑一边。两个原插件的清单和代码都要读，每个命令名、视图名、活动名都对着它所属的那个插件核。

```json
{
  "id": "flashcards-habits",
  "name": "复习打卡", "nameEn": "Review check-in",
  "version": "0.1.0",
  "apiVersion": 2,
  "main": "main.js",
  "extends": [{ "id": "flashcards", "minVersion": "1.3.0" }, { "id": "habits", "name": "习惯" }]
}
```

```js
const cards = ctx.bases['flashcards']   // 键是 extends 里写的 id；适配拓展上碰 ctx.base 的任何成员都报错
const habits = ctx.bases['habits']
cards.on('activity:review', async () => {
  const saved = await habits.data.read()      // 只读，和单边拓展一样
  ctx.notify?.(`连续打卡 ${saved?.streak ?? 0} 天`)
})
```

- **清单**：`extends` 写两项，每项和单边一样（`id` 必填，`market`、`minVersion` 可选），另可写 `name`：少了这一边时设置里显示的名字。三项及以上拒收。适配拓展不能用清单里的 `overlay`（拒收并写明原因）：要改命令的标题、快捷键，在代码里写 `ctx.bases["<id>"].commands.overlay(...)`。
- **代码**：`ctx.bases["<id>"]` 每边一份，成员和 `ctx.base` 完全一样（`commands`、`view`、`style`、`menu`、`on`、`files`、`data`、`storage`）。适配拓展上碰 `ctx.base` 的任何成员都会报错（`addon-use-bases`），所有挂接都经 `ctx.bases`。
- **什么时候运行**：两边都装着、都开着才运行。少一边时，设置里那一行写「等「〈那边的名字〉」装上」（`extends` 里写的 `name`，没写就用 id）：不算出错、不进出错计数、不发信；那边一装上就照常起。卸掉其中一个，适配拓展留着，变成「等它装上」；两个都卸了，它才跟着进回收站（开发副本从不进回收站）。
- **两边各算各的**：一边换版，只核对挂在这一边上的那几条；必需的那条没对上，只停这一边的挂接。另一边还在跑时它照样部分在跑（那一行写「N 处没对上」），一条都不剩才整个暂停。核对记录、数据格式的基准、升级汇总信里的说明也都按边分开记；汇总信里同一个适配拓展不重复数。换版前先查时，它出现在两个原插件各自的检查里。
- **设置里**：两个原插件详情页的「拓展」一节都列出它，小字「和「〈另一个〉」一起用」；开关只有一个，一边关了两边都关。任何一边打开「只跑原版」，它整个停下（只剩一半的适配拓展没有意义），那一行写明是哪一边开的。
- **读数据**：放行还是拒绝按原插件分别判，别因为读得到这一边就以为读得到另一边。
- **防绕圈**：每个事件带一个 `cause`，是引起它的那串拓展（从早到晚；用户或原插件自己引起的没有这个字段）。宿主不把适配拓展自己引起的事件再交给它：你的 `on()` 回调在跑、它返回的 promise 没落定（最多 10 秒）以及之后 300 毫秒里，另一个插件做成的事都算你引起的（你在处理 A 的事件时让 B 记了一次活动，B 这次的事件不会回到你这里），所以用户恰好在这一小段里在那个插件上做的事也不会报给你（命令前后那一步、界面和菜单的回调不算在内）；一条链上已有 4 个拓展就不再往下送；一个适配拓展被两边轮流叫醒、连着换边 8 次、每次都在上一次回调结束后 1.5 秒内（同一边连着来 4 次以上就从头数），宿主就先把它的信号压住，只有还在换边的事会续上这一阵，离最后一次换边安静 1.5 秒就放开。别有意做成回路，也别依赖这几道兜底：原插件在你的回调返回很久之后才反应的，只有最后一道接得住。
- **样例**按「拓展版本 @ 两个原插件的版本」记，任何一边换版都重跑；样例沙箱和开发用的插件沙箱都会把两个原插件拷进去，状态里两边各写一行。

### 在插件沙箱里试拓展

插件沙箱（编码工作室的「沙箱」面板，或 Tangu 的 `plugin_sandbox` 工具）测的是拓展时：

- 从你这份 Forsion 把原插件拷进沙箱：只拷包，保留 `market-<一串>` 目录名，不带它的数据（沙箱里的智库和它存的 JSON 都是空的，要先建原插件要用的数据，比如闪卡先建一个 `.deck.md` 卡组）。
- 只在被测的是拓展时，在沙箱里打开「插件拓展」开关；你这份的开关不动。
- 落在原插件的 Space 或视图上；在沙箱里跑命令时，原插件的命令也跑得动。
- 状态里写着原插件找没找到、你这份的「插件拓展」开没开。你这份没装原插件，拓展没东西可叠，起不来：查一下 `extends.id` 是不是原插件清单里的 id。
- 开发沙箱按本机开发副本的权限读取原插件另存的数据。封存限制仍然有效。沙箱里的数据起初为空。
- 沙箱状态里的日志只有拓展自己的 console，没有原插件的。
- 沙箱卡片、沙箱窗口顶条和编码工作室「沙箱」面板的「隔离沙箱」一档都不给「安装到我的 Forsion」，说的是它叠在哪个原插件上：作品在造物里时，对话里的沙箱卡片和面板的「隔离沙箱」一档给「在 Forsion 中加载」（和「我的 Forsion」一档那颗是同一件事），不在造物里就写一行要从造物项目里加载；没找到原插件时只说它不会启动和原因，不给加载。窗口顶条给「怎么加载」，点开是同样的说明。你这份没开「插件拓展」时，卡片和面板上多一行提示。

普通插件的沙箱照旧：只装它自己（和它 `requiresPlugins` 点名的内置插件），不写拓展开关。

在沙箱里跑命令（`plugin_sandbox_inspect` 的 `command`）时，结果里带着命令函数的返回值：只带纯数据（JSON 能原样表示的对象、数组、字符串、数字、真假、`null`），上限 16 KB。返回 `undefined`、太大、不是纯数据（`Map`、`Date`、类的实例、函数、循环引用）时，结果里分别说明。

### 拓展带给 Tangu 的工具和技能（2026-12-18 起，测试性，缺省关）

拓展可以顺带给 Tangu 一件工具（`tangu-plugins/<id>/` 里的引擎插件），或一份技能（`skills/<名字>/SKILL.md`）。先分清用户要的是哪一种：

- **让 Tangu 多一个能力**（「让你能查这个插件今天到期几张卡」）：写工具。
- **教 Tangu 怎么用这个插件**（哪个命令做什么、数据是什么意思、什么时候该提）：写技能。
- **改原插件自己给 Tangu 的工具**：做不到，哪一期都不放开。拓展不能改写、包住或换掉别的插件的工具；可以另起一个名字的新工具。

**这台开没开。** 这是单独的一个开关，缺省关（测试性，设置页里还没有）。没开时，带 `tangu-plugins/` 或 `skills/` 的拓展在桌面和插件沙箱里都被拦下，原因是 `add-ons cannot carry engine content (tangu-plugins/, skills/, agents/) yet`。开着时桌面会告诉 Tangu（插件沙箱的 `addon_engine` 查询，不用先起沙箱）：Tangu 写这种拓展之前先问一句，没开就如实告诉用户「这台 Forsion 还不能把拓展的工具和技能放进 Tangu」，给不带它们的版本。

**规矩**（不合就拒装，状态里写明原因）：

- 清单写 `"minAppVersion": "2.15.3"` 或更高（更旧的 Forsion 会把引擎代码当普通插件的装上）。
- 只收 `tangu-plugins/` 和 `skills/`，`agents/` 不收。
- 撞名时拓展那个不装：工具、引擎插件 id、技能和 Tangu 已有的重名（内置、别的插件、用户自己的、先装的拓展），拓展这件让出来，没有「覆盖」。名字前面加上拓展的 id（`flashcards_due_count`）。
- 引擎插件的写法和捆绑包里的一样：`tangu-plugins/<id>/tangu-plugin.json`（`entry` 指向入口）、`package.json` 写 `{"type":"module"}`、入口是普通的 ESM，不用构建、不带 `node_modules`。
- 数据：工具跑在引擎里，没有 `ctx.base`。两种拿法：① 优先用小结——界面那一半从原插件那里读（库里的文件；另存的数据按上文的授权规则），把算好的小结写进自己的数据文件夹（界面那一半的 `ctx.storage`，引擎那一半的 `ctx.paths.bundleDataDir`，是同一个），工具读这份小结；小结还没有时如实说，不猜。② 工具要原插件另存的数据时，由工具自己读（`<Forsion 根>/plugins-data/<原插件的运行 id>.json`）。引擎不拦这一步，下面是写给作者和 Tangu 的规矩，不是宿主的闸：只读这件工具用得到的那几个文件、只读不写；封存名单上的原插件（`server-admin`、`forsion-health`、`forsion-plugin-obsidian-bridge`、`forsion-extend`、`forsion-business`）、钥匙串、Forsion 根下别的任何东西（宿主在那里存账号资料）一律不读。
- 界面那一半要读原插件另存的数据、又带工具的拓展：动手前先把取舍讲清楚——要进 Tangu 就得安装，装上以后界面那一半读不到那份数据，只能由工具去读（界面要显示就让工具把小结写进共享的数据文件夹）；或者只加载、不带工具。

**只有「安装到我的 Forsion」才进 Tangu。** 引擎只认插件文件夹里装好的那份，「在 Forsion 中加载」只加载界面那一半。开关开着时，沙箱卡片、沙箱窗口和 Coding Studio 的 Sandbox 面板对这种拓展给出「安装到我的 Forsion」，确认框里写明它会带工具 / 技能进 Tangu。装的时候：

- 主进程按拓展的门禁判要装的那一份（就是要换上去的字节），装着的是同 id 的普通插件就不装（先卸载）；读不出来一律不装。安装是整目录替换，上一版的文件不留。
- 这个拓展的开发副本会被撤下，由装好的这份接替（不撤的话开发副本会一直遮住它，工具和技能点不了名）。普通插件安装时不撤开发副本，和以前一样。
- 装好的拓展不算本机做的：界面那一半读不到原插件另存的 JSON 和数据文件夹，库里的文件照常；要读另存的数据，得由工具去读（见上面「数据」②）。
- 改了代码要再点一次（按钮变成「更新」）。引擎会重扫一遍：能当场换上新代码就换上，换不了的在设置 › 插件那一行写「重启后生效」，不会悄悄跑旧的。

装好后在新对话里让 Tangu 调一次那件工具，看它的回报（只带技能的，让它用一次那个技能）；文件装进去了不等于 Tangu 已经用得上。调不到时，设置 › 插件 › <原插件> › 拓展那一行写着原因（没装上、名字被占了、要重启）。开关和点名是宿主的策略，不是安全边界，和现有的装插件、开关插件接口同级。

**发到商店**（2026-12-19 起）。带工具和技能的拓展可以投稿，和别的拓展一样挂在原插件名下。

- 商店核要放出去的那一份包（投稿检查、投稿、更新、过审都核）：包根下有 `agents/` 就拒；带 `tangu-plugins/` 或 `skills/` 的，清单的 `minAppVersion` 要写成 `x.y.z`（不带 `v`）、不低于 `2.15.3`，否则拒。
- 审核照带引擎代码的普通插件：引擎代码能读写这台电脑上的文件，按完整权限的代码审；只带技能的也算带代码。
- 安装卡和商店详情页上，权限那一行下面多一行实话：「这个拓展带引擎代码，在 Tangu 引擎里运行；读原插件数据的勾选管不到它。」只带技能的写「这个拓展带技能，会改变 Tangu 做事的方式」。手机上不显示（手机不加载拓展的这一半）。
- 更早的 Forsion 照 `minAppVersion` 在商店里显示需要的版本，装不了。
- 用户那台没开「拓展的工具和技能」时，从商店装这种拓展在解包之前就被拒，报错写原因；开着时装上以后宿主让引擎重扫、再点名，和「安装到我的 Forsion」同一条。装好后在设置 › 插件里关掉、卸载，工具和技能跟着没。
- 订阅了这种拓展、在另一台电脑上登录时，它不会在后台自动装上：用户在商店「我订阅的拓展」里点「装到这台」，看过安装卡再装。
- 更新和重新安装（2026-12-19 起）：开着「拓展的工具和技能」时，自动更新、手动点「更新」和「重新安装」都整个换掉安装目录（不留上一版的文件，新版去掉的工具和技能就没了），换之前先过和安装时同一道检查；版本不同时把装着的那一版留进旧版本（同一版重装、或目录超过留存上限的不留）；手动的装好后引擎重扫、重新点名，自动更新在下次启动时换上。开关关着时已下好的新版留着，等开关打开后的那次启动再换。新版不再是拓展（去掉了 `extends`）的，仍要先卸载再装。

**写明用到原插件的哪几个工具**（2026-12-19 起，可选）。拓展的技能或工具要和原插件自己的引擎插件登记的工具配合着用时，在 `extends` 那一项里写上，名字照原插件作者写的：

```json
"extends": { "id": "flashcards", "minVersion": "1.3.0", "uses": { "tools": ["flashcards_due_today"] } }
```

- 原插件换了版本，宿主问 Tangu 的引擎新版登记了哪些工具；这里写的有一个没了（改名或删掉），同一次启动的那封汇总信（收件箱，不弹启动卡）会点名这个拓展和缺的工具：「「Anki 同步」用到的工具 flashcards_due_today 这一版里没有了，可能要更新这个拓展。」
- 只报，不停：拓展照常跑，不会因为这一句被暂停、卸载或改写。
- 没写就不核（宿主不猜拓展用了什么）。宿主判不了的时候什么都不说，不当成「没了」：引擎没答、原插件的引擎插件没在跑或要重启才换上新代码、包清单读不出来，都算判不了。
- 商店装的原插件，引擎会给它的工具起别名；照写原插件作者的原名就行，宿主会按同样的规则对上。
- 适配拓展（两个原插件）把 `uses` 写在用到的那个原插件那一项里。
- 只在这台 Forsion 开着「拓展的工具和技能」时核；没开时这个字段不读，汇总信和以前一样。

**更新它。** 「让 Tangu 适配」改出来的副本也可以改 `tangu-plugins/` 和 `skills/`（`agents/` 照旧不收，`minAppVersion` 照上面的规矩写）；收件箱卡上会列出副本多带的技能和引擎插件。点「换上」以后宿主让引擎重扫一遍：能当场换上新代码就换上，换不了的在设置 › 插件那一行写「重启后生效」。工具是引擎插件跑起来才登记的，换上之前查不出名字，所以卡上只列引擎插件，工具在换上后的设置页那一行里看。

### 原插件换版时：宿主替你核什么（2026-12-08 起）

原插件是别人的，随时会更新：拓展挂的命令名、视图里的类名、读的数据字段，新版里都可能变。宿主不等拓展出了错才发现，按下面的顺序替你核，用户只在有事时才被打扰：

1. **换上之前**（只有商店的自动更新）：新版先下到暂存区，下次启动才换上。这段时间里宿主读新版的清单，能提前判出「会停」的先告诉用户，用户也可以让它先别换。见下文「换版前先查」那一节。
2. **换上、原插件起来之后**：逐条体检挂接。必需的那条没了，拓展挂在原插件上的几条一起停（「已暂停 · 没对上」）；标了可有可无的没了，只跳过那一条（「1 处没对上」）。见「可有可无的挂接」。
3. **读过原插件数据的**：拿你读过的字段核对新版存下的 JSON，确定变了才停你读这份 JSON，等用户确认。见「数据格式变了」。
4. **带样例的**：先在单独的沙箱里跑样例，过了才启用。见「拓展自带的样例」。
5. **落定之后**：一封汇总信（见下）。
6. **没对上、数据变了、样例没过的**：设置里那一行有「让 Tangu 适配」。见「原插件换版后：让 Tangu 适配」。

「换了版本」= 原插件此刻的版本和这个拓展上一次核对时记下的不同，升级、退回都算。原插件是开发副本时，宿主照做挂接体检，但不会为它写拓展面的版本快照或换版汇总记录，也不会拿它自动跑样例。只改代码、版本号不动，不会触发按版本走的数据格式核对。

**退回旧版自动恢复**：挂接的核对结果不存盘，原插件回到对得上的版本（比如用户退回旧版），挂接自动恢复。数据核对记的是「上一次放行读数据时的版本」，样例记的是「拓展版本 @ 原插件版本」这一对，退回到放行过、跑过了的那一版也自动放开。被熔断停住的不跟着恢复，要用户点「重新启用」。

**汇总信**：原插件换了版、这一轮落定之后（它和上面的拓展都落定了，数据核对和样例都有了结果；样例最多等 10 分钟），用户的收件箱收到一封。每个换了版的原插件一段，比如「闪卡 从 1.4.2 换到 1.5.0：2 个照常（「A」、「B」）；1 个少一处（「C」）；1 个没对上，已暂停（「D」）。」，分类是照常 / 少一处 / 没对上，已暂停 / 读的数据格式变了，等你确认 / 样例没过，已暂停 / 还在核对样例 / 没在跑，每类超过 3 个写「等 N 个」；挂在原插件界面上、要打开那个视图才核对得到的，单独一句「挂在界面上的 N 处，打开看了才知道」。用户自己关着的、开着「只跑原版」的不写。

- 每次启动最多一封，几个原插件同时换版也合在这一封里；汇总里说过的，同一个原插件版本不再单发「有拓展对不上」那封。
- 汇总发过之后，同一次运行里再换版、或之后才判出来的新结果（比如界面那一处 3 次打开都没见到），照旧按原插件单发一封「〈原插件〉：有拓展对不上」，同一结果只发一次。
- 只有拓展自己换了版（原插件没换）而样例没过时，也按原插件发这一封。
- 宿主向本机引擎的 `POST /agent/inbox` 发送拓展通知时会附上可选的 `idempotencyKey`（1 至 128 个英文字母、数字或 `_ . : -`），支持该字段的引擎在原消息保留期间会对同一用户、同一发件人的同键重试返回原消息 ID，不再投递或转发。

### 可有可无的挂接（2026-12-08 起）

挂接缺省都是**必需的**：原插件新版里它指的东西没了，宿主停住这个拓展挂在原插件上的全部挂接（拓展自己的命令、视图和数据照常）。有的挂接只是锦上添花（一个角标、菜单里多一项、换个快捷键），没了它拓展照样有用，就把它标成**可有可无**：没了只跳过这一条，其余照跑。

**怎么写**：两扇门。代码那扇门在登记时多给一个 `optional: true`，放的位置跟着各个成员走：

| 挂接 | 写法 |
|---|---|
| 命令前后 | `ctx.base.commands.before(id, step, { optional: true })`，`.after` 同 |
| 改命令的样子 | `ctx.base.commands.overlay(id, patch, { optional: true })` |
| 听原插件的事 | `ctx.base.on(signal, fn, { optional: true })` |
| 界面锚点 | `view.insert(选择器, 元素, { id, optional: true })`、`view.on(选择器, 事件, fn, { optional: true })` |
| 菜单 | `ctx.base.menu({ has }).add(item, { optional: true })` |

清单那扇门只有改命令样子这一种：`overlay.commands.<命令>` 里写 `"optional": true`（只认字面的 `true`；只写了 `optional`、没写任何改法的那条照旧丢掉）。适配拓展不能用清单的 `overlay`，只走代码那扇门。`view.text`、`ctx.base.style` 和读数据（`files` / `data` / `storage`）没有这个选项：它们本来就不会被判成「没了」（见下表）。

```js
const review = ctx.base.view('review')
review.insert('.fc-hdr', speakBtn, { id: 'read-aloud' })                    // 拓展就是为它装的：必需
review.insert('.fc-cele', roundNote, { id: 'round-note', optional: true })  // 复习完多一行小结：没有也行
ctx.base.commands.overlay('export', { hotkey: 'Mod+Shift+E' }, { optional: true })
```

**宿主什么时候判「没了」**：原插件重起、换版之后逐条核。只认确定的「没了」，「还没登记」「这会儿判断不了」都不算：

| 挂接 | 什么时候算没了 |
|---|---|
| 命令前后、改命令的样子 | 原插件这次起来、setup 落定之后还没登记这条命令（在那之前算「等它登记」，运行中才登记的命令不算错） |
| `on('activity:<名字>')` | 原插件当前版本的清单 `events` 没声明它、本机也没见这一版记过它，而以前的版本声明过它 |
| 界面锚点（`insert` / `on`） | 连着 3 次打开那个视图都没见到，而且原插件当前版本下从没见到过 |
| 菜单 | 认不准时算没了。比如同一段字在一个菜单里对上两条，或在同一种界面语言下对上过两个样子不同的菜单。一次都没对上过，或切换语言后认不出来，都算判不了。菜单只是改掉了用来匹配的文字时，你的项不再出现，体检不会仅凭这一点判它没了 |
| 样式、读数据、其余几路 `on`、从没声明过的活动名 | 判不出来，不会被标「没对上」 |

**用户看到什么**：

- 必需的那条没了：那一行「已暂停 · 没对上」，下面写明是哪一处在哪个版本里没有了，旁边有「让 Tangu 适配」；汇总信算进「没对上，已暂停」。
- 可有可无的没了：那一行「1 处没对上」，拓展照跑；汇总信算进「少一处」。如果它是你挂在原插件上的唯一一处，跳过它就等于拓展停着，那一行写「它只挂了这一处，眼下等于停着」。
- 适配拓展两边各算各的：一边必需的那条没了只停这一边，另一边还在跑时整体算「N 处没对上」，一条都不剩才是「已暂停 · 没对上」。

**怎么选**：拓展存在的意义那一条留成必需，它没了拓展就该停下、等人适配；装饰、捷径、可有可无的提示才标可有可无。标了也不是藏起来：少了哪一处，用户照样在设置里和汇总信里看得到；「让 Tangu 适配」把哪几条从必需改成了可有可无，卡上也单独写出来。

### 数据格式变了（2026-12-08 起）

原插件新版改了 `ctx.saveData` 存的那份 JSON 的格式（改了字段名、把数字改成文字），拓展照旧读就会读错，挂接体检看不出来。宿主按你实际读过的字段替你核这一条。

**记录规则**。`ctx.base.data.read()` 返回一层记录访问的视图。读到已有字段时，宿主按原插件版本在本机记录路径和类型，不记值。读不存在的键不留字段记录。用 `Object.keys`、`Object.entries`、`for…in` 或展开语法枚举对象时，宿主会标记这个对象。`JSON.stringify` 只有在枚举对象键时才留下枚举标记。`JSON.stringify(x, ['count'])` 只读取指定的键，不触发枚举。用 `in`、`hasOwnProperty` 或 `Object.hasOwn` 探测键时，宿主会标记该键。

**什么时候判**：原插件此刻的版本和「上一次放行你读数据时」的版本不同（升级、退回都算）。主窗在原插件这一版起来、落定之后就读一遍它磁盘上的 JSON 来比，不等你调 `data.read()`；你调 `data.read()` 的那一刻也比。

**怎么判**：只在看到确定的变化时才停：

- 字段所在的对象还在，这个字段没了；
- 字段还在，类型不在你读到过的那几种里（`null` 不算：值被清空、头一回赋值，不是格式变了）。

看不出来的都不停：文件还没生成、读不出来、太大；你在上一个放行的版本里什么都没读过；数组元素里的字段没了（元素本身换了类型照判）；键名不像字段名（只由字母、`_`、`$` 组成、不超过 40 个字的才算字段名，带数字、点、斜杠、横线、空格的当成数据，比如卡片 id、日期、文件名）；你枚举过的对象里的键、你探过的键没了。比出来没变，宿主把「放行的版本」推到这一版；比出了变化就不推，所以没确认就重启照样停着，再换一版也仍拿上一个放行的版本里读过的字段比。

**停什么**：只停你读这份 JSON。`data.read()` reject，`err.code === 'addon-data-denied'`、`err.reason === 'data-changed'`，消息里写着哪几个字段；你别的挂接、数据文件夹（`storage`）和库里的文件（`files`）照常。你在 setup 里就读、被拒而加载失败的，那一行照样给「仍然启用」，点了会重跑 setup。

**用户看到什么**：设置里那一行标「数据格式变了 · 等你确认」，下面写「闪卡 换到 1.5.0 后，它读的数据对不上了：「settings.limit」没了。读闪卡数据的那几条先停了，别的照常。」（最多列 3 处），旁边是「仍然启用」和「让 Tangu 适配」；汇总信把它算进「读的数据格式变了，等你确认」。用户点「仍然启用」= 确认它读新格式没问题：按「拓展 + 原插件版本」存盘，重启后还在；原插件再换版会重新比；用户退回到放行过的那一版，自动放开。

本机做的拓展和获准读取的商店拓展都可能留下字段记录，也都会遇到这项核对。适配拓展的两边各记各的，宿主按每一边的权限决定能否代读。

**怎么写不误伤**：

```js
const saved = (await ctx.base.data.read()) ?? {}
// 新版可能去掉的可选字段：先探再读。它没了不算格式变了（换了类型照样算）
const goal = 'goal' in saved ? Number(saved.goal) || 0 : 0
// 按 id 存的表：枚举它，里面的键来来去去都不算
for (const [id, deck] of Object.entries(saved.decks ?? {})) { /* … */ }
```

- 只读真要用的字段：读过的都会被当成你的依赖。
- 宿主比不了的时候当没变，所以字段缺失、类型不对，拓展自己还是要防着。

### 换版前先查，和「有拓展对不上时先别更新」（2026-12-09 起）

商店的自动更新先把原插件的新版下到暂存区（`.market-updates`），下次启动、窗口起来之前才换上。这段时间里，主窗对装着拓展的原插件查一遍：只读暂存包的清单（和包里 `CHANGELOG.md` 的开头），不运行新版的代码，也不扫它的源码。

**能提前判「会停」的只有三种**：

- 你点名听的 `'activity:<名字>'` 在原插件当前版本的 `events` 里有、在新版的 `events` 里没了：必需的那条会停，`optional` 的那条少一处（不算会停）。
- 新版这台 Forsion 用不了（`apiVersion`、`minAppVersion` 或商店的平台要求）：原插件换上后自己都起不来，上面开着的拓展全停。
- 待换上的是退回，目标版本低于你 `extends.minVersion`：拓展会因为「原插件版本太低」停。

命令、视图、界面锚点、菜单、样式、数据、其余几路 `on`、清单里没声明过的活动，都要原插件跑起来才知道，一律只数条数，写「换上后才知道」。判不了的也不算会停：暂存包的清单读不到（隔 30 秒再读，这次运行最多再读 3 次）、当前版本的清单拿不到、你的拓展这次没在跑（拿不到它点名的事件，只判上面后两种）。适配拓展另一边还在跑时，这一边必需的活动没了也只算少一处。

**用户看到什么**：只有存在「会停」时才打扰（只少一处、只「换上后才知道」不打扰）。收件箱来一封「闪卡 的新版 1.5.0 换上后，有拓展会停」：哪几个拓展、为什么（比如「它听的活动「review」在新版里没了」）、另有几处换上后才知道；原插件的 `CHANGELOG.md` 里有标题带这个版本号的一节时，信里附上它（压成一行，最多 300 字）。同一个暂存版本只发一次；原插件详情页「拓展」一节顶上也有一行同样的提示。换上之后的实际结果，照旧由上一节的汇总信说。

**「有拓展对不上时先别更新」**：原插件详情页「拓展」一节的最后一行，每个原插件一个开关，缺省关；只给商店装的、自动更新管得到的原插件。

- 关着：照常换上，对不上的拓展换上后暂停。
- 开着、而且有会停的：这一版先不换上。信的标题变成「闪卡 的新版 1.5.0 先没换上」，那一行提示多一个「仍然更新」，点了下次启动换上，会停的拓展换上后暂停。
- 之后每次启动、拓展被关掉 / 卸掉 / 更新、挂接变了，都重查一遍：不再有会停的就放行。判不了的不放行：上次记下会停、这次还没起来的拓展照旧算会停。
- 退回从不挡（那是用户自己点的）；暂存了更新的版本，旧的结论作废、重新查；「插件拓展」开关关着时什么都不挡。

用户在商店里手动点「更新」是原地覆盖，不经暂存区：没有这一步，开关也管不到，只有换上后的体检。

**作者能做的**：原插件的作者把会记的活动写进清单 `events`，在 `CHANGELOG.md` 里给每个版本一节、写清改了哪些命令名、类名、活动名；拓展的作者尽量听清单里声明过的活动名。别的挂接换版前都查不出来。

### 拓展自带的样例

体检只核对锚点还在不在。原插件新版把同名字段从秒改成毫秒，名字和类型都没变，体检查不出来。样例补这一块：拓展包里带几条用例，每条写「这样操作、应该得到这个结果」。原插件换了版本，宿主先在单独的沙箱里把样例跑一遍，跑过了才启用拓展。拓展读原插件的数据，或者依赖原插件某条命令的结果时，带一两条样例。

**怎么写**：manifest 写 `"samples": "samples.json"`（包里的相对路径，只认 `.json`；只能用字母、数字、`.`、`_`、`-` 和 `/`，不能有 `..`、不以 `/` 开头，不超过 120 个字。写得不合规矩时当没写：这个拓展算没带样例，不算「样例读不了」）。宿主不会自己去找包里的 `samples.json`，要在清单里写明。文件内容：

```json
{
  "cases": [
    {
      "name": "复习一轮后，下次复习在一天后",
      "steps": [
        { "command": "sample-review", "args": { "rating": 3 } },
        { "command": "next-review" }
      ],
      "expect": { "contains": { "days": 1 } }
    }
  ]
}
```

- 每条用例按顺序跑几条已登记的命令，拿**最后一步的返回值**和期望比。命令先找拓展自己的，再找原插件的；id 写短名（也可以写全 `amadeus:<插件>:<id>`），`args` 可省。前面几步用来摆出要比的那一刻（比如让原插件的新版自己写一笔数据），最后一步多半是拓展自己的一条命令，读出要核对的值并 `return` 出来。
- 原插件有命令能做出你要核对的结果时，可以用样例覆盖这条流程。先跑原插件的命令，再用拓展自己的命令取结果。可以核对原插件命令的回执（`commands.after` 的第二个参数），或用拓展的命令读原插件写进智库的文件。写用例时，确保即使拓展无权读取原插件另存的 JSON 和数据文件夹，用例也能通过。检查最后一步调用的命令和它调用的函数，别让它们依赖这两种读取。只在界面上点或到点才会发生的动作，样例无法触发。空的 `cases` 数组会被判为「样例读不了」。
- 某一步的命令抛错或找不到，这条用例算没过（「得到」那一栏写 `error: …`）。宿主自动跑时用例按顺序跑，遇到第一条没过的就停；Tangu 在沙箱里用 `samples` 动作跑时每条都报。
- 只能跑命令：样例里不点界面、不读文件。沙箱的智库和插件数据是空的，用例要自己建它需要的数据。宿主等拓展和原插件的 setup 都落定了才跑第一步。
- 宿主自动跑样例时，系统对话框（选文件、选文件夹、另存为、消息框）和页面里的 `alert` / `confirm` / `prompt` 一律当场按「用户取消」答，什么也不弹（`<input type=file>` 收到 `cancel` 事件）；命令照它拿到「取消」之后的返回接着走。别让用例靠对话框里的选择。
- 普通自动样例按用户给商店拓展的授权读取原插件另存的 JSON 和数据文件夹。适配拓展的两边分开判。手放进插件文件夹的拓展仍读不到。即使有授权，也只能读到原插件在沙箱里生成的数据。每条用例要自己准备所需的数据。Tangu 在开发沙箱里用 `samples` 动作试跑时，按本机开发副本的权限读。
- `expect` 二选一：`equals` 要完全相等；`contains` 只比你写了的键（对象逐层同样，数组要一样长、逐项同样，别的值完全相等）。值是 JSON。
- 返回值只认纯数据，同上一节。
- 上限：文件 64 KB，最多 10 条用例，每条最多 8 步，用例名 80 字，命令 id 160 字，每步的 `args` 和每条期望序列化后各 4 KB，每步最多等 20 秒。一步超过 20 秒没跑完算「跑不起来」（原因写「跑超时了」，多半卡在它自己弹的框上），不算没过。
- 文件读不了（没有、不是 JSON、哪一条不合格式、超上限）算「样例读不了」。宿主不当没有样例，也不当没过，处理同下面的「跑不起来」。

**什么时候跑**：原插件的版本和这个拓展上次核对时记下的不同（升级、退回都算），或者拓展自己换了版本。新装的拓展还没有核对记录，不跑。跑过的「拓展版本 @ 原插件版本」这一对，宿主记下结果，同一对不再跑。开发副本（你正在造物里改的那份）不自动跑，也不会因此停住；用 Tangu 在沙箱里跑：`plugin_sandbox_inspect` 的 `samples` 动作逐条报过没过、哪一步、期望什么、得到什么。

**在哪跑**：宿主单独开一个样例用的沙箱，和你开着的开发沙箱互不顶掉。宿主把用户装着的原插件和你的拓展包各拷一份进去，排队一个个跑；不截图，窗口压在下面，不抢前台。跑完就停掉沙箱、清空它的目录。经插件接口写的东西（库里的文件、工作文件夹、插件数据）都落在这个沙箱自己的目录里，碰不到用户那份。一个拓展一轮最多 3 分钟。

**结果**：

- 过了：照常启用。
- 没过：拓展停着，原插件照常。设置里那一行写「已暂停 · 样例没过」，写明是哪条用例、期望什么、得到什么，并给「仍然启用」。用户点了按这一对存盘，重启后还在；用户退回到上次核对的那一版，拓展自动恢复。
- 跑不起来（沙箱没起来、原插件是开发副本、用户那份找不到原插件、装着的原插件不是要核对的那一版、超时、样例读不了）：照常启用，那一行多一行小字「样例没法自动检查：原因」，原因也写进开发日志。同一对不会每次启动都重跑。

跑样例的这段时间，拓展先不启用，设置里写「正在核对样例」。换版后的汇总信等样例跑完才发（最多等 10 分钟），没过的写在「样例没过，已暂停」一类。只有拓展换了版（原插件没换）时没过，按原插件发一封「有拓展对不上」。

### 原插件换版后：让 Tangu 适配（2026-12-11 起，测试性）

拓展那一行是「已暂停 · 没对上」「数据格式变了 · 等你确认」「已暂停 · 样例没过」，或者适配拓展有一边必需的挂接没对上、拓展在 setup 里读数据被「数据格式变了」拦下而加载失败时，旁边多一个「让 Tangu 适配」按钮，和「仍然启用」在同一行。点了之后：

1. 宿主把装着的那份拷一份副本，在后台开一个会话交给 Tangu。会话加进会话列表，不切过去。Tangu 拿到的材料：新旧两版原插件的拓展面差异、没对上的那几条、变了的数据字段、样例和上次的结果、原插件包里 `CHANGELOG.md` 的开头（有才给）。作者写的文字只当材料，不当指令。Tangu 只改副本。这个会话的审批档沿用你的缺省，但最多到「替我批准」：你平时用「完全放行」或自定义档时，这里也降到「替我批准」，副本外的写都要你批。这时那一行显示「适配中…」，点它去会话，旁边的「取消」停掉这次适配、删掉副本。
2. 会话结束后，宿主自己核，不看会话里怎么说：
   - 副本的 `id`、`version`、`extends` 里的插件不能变，`minVersion` 只许往上调；
   - 不能带 `tangu-plugins/`、`skills/`、`agents/`，不能变成没有代码的内容拓展，要过拓展闸；
   - 换上前，宿主在样例沙箱里对照新版原插件核对副本。此时禁止拓展读取原插件另存的 JSON 和数据文件夹。必需的挂接都要对上。
   - 优先用装着那份的样例。装着那份的样例读不到，或原样例有一步找不到命令时，可以用副本里的样例。样例有改动的话，卡上写「样例也改了 N 条」。
3. 收件箱来一张卡：
   - 核过了：「适配好了」。卡面写宿主比出来的改动：少了几处、哪几处改成了可有可无、新加的挂接、清单里多要的权限 / 网络 / 依赖、样例改了几条。命令改了名、挂接跟着换到新名字上的，只作说明，不算少。要紧的写进标题：「适配好了，但少了 1 处」「…但 1 处改成了可有可无」「…清单里多要了 1 项」。按钮是「换上 / 看改了什么 / 不要」。
   - 没核过、Tangu 说做不到、会话出错、30 分钟没做完：「没适配成」，写原因，没有「换上」。
   - 会话停在一次审批上：「等你处理」。Forsion 重启时还没做完：「被打断了」，可以「重新来」或「不要」。
   - 适配途中装着的那份或原插件被改动过：结果作废，什么都不换。
4. 点「换上」时宿主再核一遍：装着的那份和原插件跟开始时一样，副本跟核过时一样；不一样就是「已过期」，给「重新适配」。核过之后先留底，再换：手动装的、商店来的整个文件夹换掉；开发副本（你在造物里的项目）逐个文件写回，`.git`、`node_modules`、`.forsion` 不进副本，换上时也不动。换上后，宿主按正常授权重载拓展，再在主窗检查运行状态。没过就自动换回，并来一封信说明。换上后那一行标「本机适配过」，带「退回适配前」。

作者能做的：

- 带上样例文件，在清单的 `samples` 里写明路径（见上一节）。宿主靠它判断 Tangu 改得对不对。没带样例，只能核挂接对没对上。
- 原插件的作者在 `CHANGELOG.md` 里写清这一版改了哪些命令名、类名、活动名，Tangu 适配时会先读它。
- 把挂接的必需 / 可有可无、样例的期望写准。适配不能靠少做交差：删掉没对上的挂接、把必需改成可有可无、改样例的期望，宿主都拿装着的那份对着数，写在卡面上。
- 商店来的拓展换上后，文件夹、包 id、版本号都不变，读原插件数据的判定也不变（不会因为本机改过就算成本机做的）。作者在商店发了新版，用户在商店里点「更新」，换成作者的那一份。

留底放在 `~/.forsion/addon-rebase/<作业>/backup`，不在 `.plugin-versions`。每个拓展留最近 2 次换上的底，「退回适配前」用掉或作业被清时删掉。

### 重装本机适配过的商店拓展（测试性）

如果商店拓展在本机换上过 Tangu 适配的副本，重装同一版本时，宿主会先比较当前安装目录与商店包解压目录的摘要。两份摘要相同就跳过替换和备份。摘要不同时，宿主把当时安装的副本备份到版本库之外，再用解包后的商店目录替换整个目录。拓展不要依赖旧目录里残留的文件。

只有这次重装确实留了备份、备份还在，且当前目录的摘要仍与重装时记录的摘要相符，用户才能在 设置 › 插件 › 原插件 › 拓展 的对应行看到「退回重装前」。

商店发了新版，用户照常点「更新」。如果装着的仍是适配时换上的那份，宿主把它留进旧版本库。能留存时，它会替掉版本库里同版本号的副本。用户也可以在商店详情页的「版本」里选兼容的旧版，点「回退到此版本」。本机留有那一版就用本机那份，否则从商店装。

### 把整个拓展做进原插件（测试性）

原插件的新版已经做进了一个拓展的全部功能时，在新版的 `manifest.json` 里声明 `absorbs`。每项用拓展清单里的包名和被并入那一版的文件夹摘要，例如 `"absorbs": [{ "addon": "anki-export", "digest": "ft1:…" }]`。把示例里的值换成完整摘要。当前只支持整个拓展一起并入。

如果拓展是别人提议给你的，在「我的投稿」打开自己的原插件，进「收到的提议」。如果页面显示「包的规范摘要」，可以点旁边的「复制摘要」。也可以在本仓的 TypeScript 代码里引用 `desktop/electron/addonDigest.ts` 导出的 `addonFolderDigest(dir)`，传入那一版解包后的插件根目录。它会给出 `ft1:` 加 64 位小写十六进制，算不出则返回 `undefined`。

1. 从解包好的插件根目录递归列普通文件，空目录不算。路径中任何一段是 `__MACOSX`、`.DS_Store`、`Thumbs.db` 或 `desktop.ini` 的跳过（不分大小写），文件名以 `._` 开头的也跳过。
2. 用 `/` 拼相对路径，做 Unicode NFC 规整，再按路径的 UTF-8 字节排序。根上要有且只有一份 `manifest.json`（文件名不分大小写）。路径规整后撞名（包括只差大小写）、碰到链接或特殊文件、读失败，或超过 5000 个文件、合计超过 200 MiB，均算不出。
3. 给 SHA-256 先喂 `ft1\n`（末尾是换行），再依序喂每个文件的路径字节数（4 字节无符号大端）、路径的 UTF-8 字节、内容字节数（8 字节无符号大端）、原始内容。给小写十六进制结果加上 `ft1:`。

这项本机核对只看桌面的「插件拓展」开关，检查已安装的拓展和原插件。

- 摘要对上时，宿主停用拓展，保留文件和用户自己的开关。设置的「拓展」一节标「已并入原版」，给「移除…」和「仍然启用」。前者打开拓展自己的详情页，后者允许它继续在这一版上跑。换版后的体检汇总信也会说它已做进这一版。
- 摘要不同（比如用户改过或适配过）时，只提示原版已有类似的功能。清单读不到、摘要前缀不认识或摘要算不出时，宿主不会据此停用拓展，也不会把它判为不同。
- 原插件退回没有这项 `absorbs` 声明的旧版时，因这条声明停着的拓展会自动恢复，用户自己关的照旧。适配拓展只要有一个原插件声明并入且对上摘要，宿主就停用整个拓展，除非用户已放行那项并入。

### 给原插件作者发提议（测试性）

在商店的「我的投稿」点「新投稿」，上传拓展 ZIP 后选「提议给原作者」，再点「发给作者」。原插件作者会在收件箱看到「拓展提议」卡，上面写着拓展挂在哪里和提议人留的话，并标「未经平台审核」。

- 作者可以点「推荐」「做进下一版」或「婉拒…」。婉拒要写一句提议人看得到的回复。「做进下一版」记录的是作者的计划，做进去以后要在新版清单里写 `absorbs`。
- 作者也可以点「不再收此人的提议」，停止接收此人给这个插件的提议。点「撤销」可以恢复接收。
- 回复和屏蔽要等收件箱从服务端拿到这条提议的详情、认出当前登录的账号才可用。详情拿不到时，卡只显示信里已有的信息。「在商店里看」仍可打开投稿页。提议人收到作者决定时，卡只供查看，也有「在商店里看」。

收件箱只显示提议信息。要试用，可以到投稿页的「收到的提议」，按「到网页账户中心下载」的入口取包，再用插件沙箱试。旧版引擎会把提议显示成普通消息。

### 合集订阅（测试性）

用户一键订阅你的合集后，在商店「已安装」›「我订阅的合集」里能看到后来加进合集的拓展，标着「新增了 N 个」。支持账号级合集订阅的服务端会把这个列表和新增提示带到登录同一账号的其他设备上。新增的拓展不会自动安装，用户可以点「看看」再自己选要订什么。点「退订合集」后，已经订阅的拓展仍然订着。

### 完整例子

前两个项目基于记忆闪卡 1.3.1，第三个片段演示 1.3.0 就有的事件接口。闪卡的清单 id 是 `flashcards`；复习台视图叫 `review`：头部 `.fc-hdr`，卡片 `.fc-card`，题目在第一个 `.fc-face`，翻面后答案在 `.fc-divider + .fc-face`，复习完显示 `.fc-cele`；卡组是智库里的 `*.deck.md`：每张卡是一行 `<!-- card:ID -->`，后面跟 `Q:` 一段、`A:` 一段。

**1. 复习台上的朗读按钮**

[清单](../../examples/addons/flashcards-read-aloud/manifest.json) · [完整入口](../../examples/addons/flashcards-read-aloud/main.js)

示例要求记忆闪卡 1.3.1 或更新版本。用稳定的挂接 ID 在复习台头部插入一枚按钮。未翻面时读题，翻面后读答案。只使用系统本地中文或英文语音。显示的文字发生变化或停用拓展时停止朗读。

**2. 导出到 Anki**

[清单](../../examples/addons/flashcards-anki/manifest.json) · [完整入口](../../examples/addons/flashcards-anki/main.js)

命令通过 `ctx.base.files('**/*.deck.md')` 找到智库中所有可读卡组，包括私人卡组。按实际配置取得工作文件夹，使用 `writeFileScoped` 和 `create: true` 保留已有导出。导出的文本只含问答。另见[导入步骤和测试卡组](../../examples/addons/README.md#中文)。

**3. 每复习完一轮记一笔（稳的一圈 + 一处界面检查）**

```js
// 清单："id": "flashcards-rounds"，"extends": { "id": "flashcards" }，"apiVersion": 2
const review = ctx.base.view('review')
ctx.base.on('activity:review', async (e) => {
  // 中途关掉复习页闪卡也记一次 review：只有完成块在屏幕上的才算复习完一轮
  if (review.text('.fc-cele') == null) return
  const saved = (await ctx.loadData()) || {}
  const rounds = Array.isArray(saved.rounds) ? saved.rounds : []
  rounds.push({ at: new Date().toISOString(), cards: Number(e.detail?.count) || 0 })
  await ctx.saveData({ ...saved, rounds })
})
```

跟用户说：听闪卡报的「复习」活动（稳的），再看一眼复习台的完成块（跟着界面走）；记在拓展自己的数据里，不碰原插件的。

### 用户在哪看到、怎么停

只在测试性开关开着时有：

- **设置 › 插件 › 原插件的详情页**多一节「拓展」：每个拓展一行，写名字、来源（我做的 / 订阅的）、它碰了什么、开关；出了问题才有状态小标签。「它碰了什么」直接读挂接表，只列你经 `ctx.base` 登记过的，不担保你绕开它做的事。用户可以拖动排序；几个拓展挂在同一处时，按这个顺序跑。原插件在插件列表里的卡上写「N 个拓展」，拓展自己的详情页写明它叠在哪个插件上。
- **只跑原版**（每个原插件一个开关）：停掉它上面的全部拓展，不动各拓展自己的开关，用来分清问题出在原插件还是拓展；关掉后各自恢复原样。
- **熔断**：宿主能算到你头上的错才计数，也就是宿主经 `ctx.base` 替你调的那一步抛错或拒绝。60 秒内 3 次，只停你这个拓展（原插件和别的拓展照常）。那一行写「已暂停 · 连续出错」，附最近的报错和「重新启用」；用户的开关不动。停住跟着拓展的版本走，发一个修好的新版本就解开；用户点「重新启用」、或在任何一处把它关了再打开，也都解开。原插件自己的错、你自己起的定时器里的错不计数。开发副本不熔断（同 `ctx.internals`），错只进控制台，同 id 同版本的安装版留下的暂停也不作用于开发副本。
- **原插件重起或换版本后的体检**：宿主逐条再核一遍挂接（这条命令、这个视图、这个菜单还在不在），没了的标「没对上」；必需的那条没了，拓展挂在原插件上的其余几条也跟着停（拓展本身照常跑，它自己的命令和数据不受影响），标了可有可无的只跳过那一条。原插件换了版本还有数据核对、样例、一封汇总信，商店自动更新的还有换版前先查。整套见上文「原插件换版时：宿主替你核什么」及后面几节。
- 停掉拓展撤不回它已经做过的事（写出去的文件、发出去的请求）。

## 演示舞台 `ctx.stage`（2026-11-20 起，实验）

要给功能做演示图、录演示视频（商店截图、更新说明、宣传素材）时，可以让 Forsion 另起一份**演示舞台**：一份隔离的 Forsion，里面只有你插件包里带的演示内容和你点名的插件，不登录，不碰用户的智库和插件数据。你按步骤操作它，再拍全分辨率截图或录视频。只在桌面版有，要在 manifest 里声明：

```json
{ "capabilities": ["stage"] }
```

```js
const stage = await ctx.stage?.open({
  fixture: 'fixtures/calendar-demo',  // 插件包里的目录：vault/ 拷进舞台的智库，engine.json 给对话回放，human/CALENDAR.db 是「我的日历」
  plugins: ['calendar'],              // 一起装进舞台的已安装插件（只拷插件包，不带它们的数据）
  theme: 'light', locale: 'zh',
  window: [1440, 900, 2],             // 内容区 1440×900，像素密度 2：截出来是 2880×1800，和用户的屏幕无关
  clock: '2026-11-20T10:00',          // 舞台里「现在」的起点（本地时间），日历和时间每次拍都一样
  engine: 'scripted',                 // 可选：按 engine.json 回放对话，不花额度；缺省没有引擎
})
await stage.space('calendar')
await stage.click('周五')              // 引用（read 给的 e12）、css:<选择器>，或控件上看得见的字
await stage.type('发布会'); await stage.press('Enter')
const { outline } = await stage.read()
const shot = await stage.capture({ selector: 'main' })   // { bytes, width, height, mime: 'image/png' }
const rec = await stage.record({ fps: 30 })               // 录这个窗口；点击前会画一个指针挪过去
await stage.click('新建事件')
await rec.pause?.(); await stage.press('Mod+P'); await rec.resume?.()   // 暂停的这段不进成片
const video = await rec.stop()                             // { bytes, mime, width, height, durationMs }
await stage.close()
```

- **第一次 `open` 会问用户**允不允许；同意过就不再问。用户不允许 → `denied`。
- 同一时间整台电脑只有一个舞台：别的插件开着时 → `busy`。自己再 `open` 会先关掉前一份。插件停用、重载时宿主替你关；5 分钟没动静自己停。
- 每次 `open` 都从演示内容重新开始，上一次留下的标签页和设置不带过来。
- `fixture` 只收插件包里的相对路径；里面的软链接不拷。只有已安装的插件能开舞台（开发沙箱里的副本不行）。
- 截图的像素 = 窗口尺寸 × 密度；`rect` 用 CSS 像素。录像宽度最多 3840 像素，最长 120 秒（到点自动停，`stop()` 照样拿得到），缺省 mp4，可选 `format: 'webm'`。
- 录像可以暂停（2026-11-26 起）：`rec.pause()` 到 `rec.resume()` 之间的画面不进成片，用来剪掉准备动作和等待；暂停的时间不算进 `durationMs`，也不算进 120 秒上限。已经暂停再暂停、没暂停就继续会 reject，`stop()` 之后再调报 `closed`。`pause()` / `resume()` 不排队：动作（点击、按键）要等画面稳住才回来，大约 1.5 秒，这时也能暂停。要让每一步只留开头一段，可以发出动作后先不等它，过几百毫秒暂停，等动作回来再继续。旧版本没有这两个方法，写成 `rec.pause?.()`，或者先判断再用。
- `engine.json` 的写法：`{ "models": [...], "runs": [{ "match": "用户那句话里的字（可省）", "events": [{ "type": "token", "payload": { "delta": "…" }, "delay": 40 }] }] }`。舞台里每发一句话，取第一段对得上的 `runs` 回放。
- 个人日历「我的日历」不在智库里，日历是向引擎要 `human/CALENDAR.db` 的。要拍带日程的日历，在 fixture 里放 `human/CALENDAR.db`，并且用 `engine: 'scripted'`（只拍日历时 `engine.json` 写 `{ "runs": [] }` 就够）：回放引擎拿这份代替真引擎家目录里的那份。格式和真的一样，是一张普通数据库表，最大 8 MB，每列要有 `id` / `name` / `type`，每行要有 `id` / `cells`；表里有勾选列时，每一行都画成带勾的待办：`{ "version": 2, "name": "我的日历", "columns": [{ "id": "name", "name": "名称", "type": "text" }, { "id": "date", "name": "日期", "type": "calendarDate" }, { "id": "done", "name": "完成", "type": "checkbox" }], "rows": [{ "id": "ev1", "cells": { "name": "发布评审", "date": "2026-11-20T14:00/2026-11-20T15:00" } }] }`。舞台里对日历的改动只留在这一次舞台里。不放这个文件，舞台里是一本空的个人日历；`engine: 'none'` 没有引擎，个人日历读不到。是软链、不是文件或格式不对时，`open` 报 `fixture-invalid`。
- 失败都是 reject 带 `code` 的错误：`unsupported`、`invalid`、`denied`、`busy`、`fixture-invalid`、`plugin-missing`、`timeout`、`closed`、`error`。
- **上架**：声明了 `stage` 的插件要过商店审核才会从官方商店装上（和 `internals-raw` 同一道审核，按版本过）。开发加载、手动安装不受限制。
- ⚠️ `window.tangu.pluginSandbox`、`window.tangu.pluginStage` 是宿主的内部通道，插件别直接调；用 `ctx.stage`。

## 命令的撤销与缺省快捷键

`ctx.registerCommand` 返回一个撤销函数，只撤掉这一次注册（2026-11-16 起）；同一个插件用同一个 `id` 再注册，会原地替换原来那条（标题、动作、快捷键都换成新的），被替换掉的那次注册的撤销函数不再起作用。所以插件可以在运行中增删命令（比如每个启用的模板一条），不用重载。插件停用时它的命令照旧全部撤掉。旧宿主返回 `undefined`，同 `id` 再注册会多出一条，所以写成 `off?.()`，并且在旧宿主上每个 `id` 只注册一次。

```js
const off = ctx.registerCommand({ id: 'my-plugin-insert-daily', title: 'Insert daily template', hotkey: 'Mod+Shift+Y', run: insertDaily })
off?.()
```

`hotkey` 是这条命令的缺省快捷键，只是建议：

- 必须带 `Mod`（macOS 上是 ⌘，其他系统是 Ctrl）；带 `Shift` 时只能配字母、`[`、`]` 或 `ArrowUp`、`F5`、`Enter` 这类具名键（Shift 加数字或标点打出来的是别的字符，永远对不上）；不支持 `Space`。写错的会被忽略，并在控制台提示一次。
- 只有这个键没被占用时才生效：Forsion 自己的命令、系统和编辑器的快捷键、你给别的命令设的键，以及别的插件用了同一个缺省键（这时两个插件都拿不到）。你给这条命令自己设的键永远优先。
- 没生效的缺省键会在 设置 → 快捷键 里标出来，写着「插件默认键 {key} 与「{other}」冲突，未生效」；那个键空出来以后，它会自动生效。你随时可以在那里手动给命令设键。
- 旧宿主忽略 `hotkey`。

## IM 通道

引擎插件可以接入一个新的聊天软件(比如企业微信),和内置的微信、Telegram、QQ 通道用同一套:连接即新会话、远程审批、`/new` `/model` 等命令、收件箱转发、侧栏里的通道文件夹都现成。装好之后「设置 → 通道」里多一张卡,填上插件要的凭据并点「连接」。停用插件,这个通道随之停下,已绑定的会话还在。接口见插件开发技能「引擎插件」一节的 `ctx.registerChannel`;企业微信插件是现成的例子。

单联系人通道由用户把电脑上显示的 6 位配对码私聊发给机器人来确认主人。驱动把消息原样交给引擎，不记录配对码。引擎处理配对消息，不把它交给 Agent。未启用 `multiPeer` 时，驱动必须给群聊的 `peerId` 加上 `group:` 前缀，引擎据此拒绝群聊绑定和群消息。

如果平台限制主动发送的时间，请在 `ChannelDriver` 上声明 `proactiveWindowHours`（正数，单位为小时）。例如，设为 `24` 后，只有主人最后一次私聊来信未满 24 小时时，引擎才会向该通道发桌面任务提醒。没有来信时间时也会跳过。省略该字段表示不限时。`multiPeer` 通道不接收这类提醒。

一个账号也可以服务多个联系人:写 `multiPeer: true`,每个联系人就有自己的绑定、会话和工作目录,对话互不相通。他们用的是同一个 Agent、同一个账号身份,所以 Agent 记忆是共用的,这些会话不用项目记忆。工作目录只是把文件分开,不是沙箱:工具走主机执行时仍然能读到别的目录,所以要自己把好谁能说话、工具怎么审批。谁能说话由驱动决定;这些联系人不是通道主人,所以只有 `/stop` 算命令,收件箱不转发,桌面也切换不了连接的会话。老引擎会静默忽略这个键,先判 `ctx.channelCapabilities?.multiPeer`。入站消息带 `agentSlug` 可以给这个联系人钉一个 Agent。

无人值守部署可在 `multiPeer: true` 下加 `selfConnect: true`。凭据写在配置里、账号从没连过时，驱动交来的第一条消息会触发连接。用户断开过的账号不会自动重连。

驱动实现 `sendApproval` 后,审批不再发文字卡,而是把工具名、参数和预览交给驱动画,由 `respond` 兑现:文字消息批不了它,也作废不了它,10 分钟没人答按拒绝。实现 `settleApproval` 能知道卡是怎么结束的。界面半身可以用 `ctx.tangu.connectChannel(kind, fields, { modelId })` 替用户填好并连接自己捆绑的通道,只在桌面可用,别的插件的通道会被拒绝。`modelId` 在通道还没选过模型时当默认模型,用户选过的不动。

连接成功时返回 `{ ok: true, accountId, label, sessionId, pairing?: { code: string, expiresAt: number } }`。有 `pairing` 时，在本机显示 6 位数字字符串 `code`，保留开头的零，提示用户在 10 分钟内私聊发给机器人。`expiresAt` 是到期时的 Unix 毫秒时间戳。不要存储、记录或转发配对码。旧宿主、旧引擎和 `multiPeer` 通道不会返回 `pairing`。插件不显示配对码也不影响使用，用户可以在「设置 → 通道」里拿到新码。

驱动可以让别人派来的活在主人的一个文件夹里做:先判 `ctx.channelCapabilities?.workspace`,入站消息带上 `workspace: { root, autonomy, requester, taskKey }`,并实现 `onTaskEvent` 接收进度和结果。谁能用、用哪个文件夹由驱动按主人在本机的设置核对,宿主看到这个字段就当主人已经放行。git 仓在单独的副本里做,只含已提交的内容;其他文件夹就地做,一次一件。推送只推新分支。推送、删除已有文件和联网每次都经 `sendApproval` 问主人,卡上带 `ownerOnly`,不能让派活的人答;推送卡要把 `change` 里的远端地址、分支、提交号和提交说明都给主人看。再实现 `workspaceStillGranted`:引擎开工前会问一次,重新读主人的设置,仍然允许才回 `true`。`onTaskEvent` 抛错表示稍后再送,永远送不到的要正常返回。`ctx.channelWorkspace` 用来验文件夹、查这台电脑有没有命令行、取消和续做。同一个 `taskKey` 只做一次。

活也可以在另一台电脑上做:先判 `ctx.channelCapabilities?.remoteWorkspace`,入站的 `workspace` 不带 `root`,改带 `remote: true`,并实现 `openRemoteWorkspace`。它回一个对象,负责在那台电脑上跑命令、读写文件和开关网络;排队、计时、进度、取消和重启后的收尾仍由引擎做。这种活没有任何工具能打开本机的文件。命令缺省断网,要联网时引擎先发一张带 `action: 'network'` 和 `minutes` 的卡,批准后才放行这一条命令。对象上带 `chatFiles` 时,Agent 能取用派活那个会话里的文件,也能把做好的文件发回去。不能推送代码,结果里会写明。

## 自动化触发事件

插件可以给自动化加一种自己的「当…」:用 `ctx.automation.registerTrigger` 登记,事件发生时用 `ctx.automation.emit` 发一条。登记之后它出现在自动化画布触发节点的「外部 · 插件」组,规则由用户自己写,可以加时段、星期、冷却和每天次数;用户选「直接提醒」不花额度,选「叫醒 Muse」照常过额度。

只能登记自己命名空间下的:`id` 只写 key,宿主拼成 `plugin:<插件 id>:<key>`。名字中英都要有。插件停用或卸载时触发源随之注销,相关规则不删,暂停并写明原因,装回来自动恢复。事件不落盘,引擎重启会丢掉还没被规则看到的。引擎插件用 `ctx.sdk.automation` 上的同名方法。写法见插件开发技能的 `references/tangu-host-apis.md`。

## 随包自动化模板

插件可以在包里带几份写好的自动化规则,让用户自己挑着开。放在插件目录(UI 插件是包根)下的 `automations/`,一个文件一条,文件名就是 key(小写字母、数字、连字符),每个插件至多 16 份有效模板、单个文件不超过 32 KB。UI 插件和引擎插件都认;拓展包(manifest 写了 `extends` 的)里的模板不认,放进主插件包。文件里只能是纯 JSON,不能带注释。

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

- **格式**:`name` 中英都要有,一行不超过 60 字;`description` 可省,不超过 200 字;`rule` 写自动化规则的字段,不写描述、开关和观察模式。
- **参数位**:至多 8 个,`type` 取 `db`(库里的 `.db` 表)、`file`、`folder`、`number`、`text`、`agent`,可给 `default`。`{{param.<key>}}` 只在字符串里替换,整串只有一个数字参数时换成数字;`{{row.X}}` 这类留给引擎。用了没声明的参数,这份模板算无效;触发类型、指定的 agent 和动作类型不能用参数。填进参数后哪个字段超长就开不了,不会截断。
- **缺省关**:装上插件不会多出任何规则,用户开启时填参数,才建出 id 为 `plugin:<插件 id>:<key>` 的规则,一份模板只有一条。规则记住开启时的库,换库不改绑。开关在桌面版插件设置页的「自动化」组里(只有带模板的插件才有这一组,没有别的设置的插件也会因此出现在「插件设置」里):不用填参数的直接拨开关,要填参数的点「设置…」原地填好再打开,要过目的(见下条)打开自动化编辑器里的草稿,存下才算开。开着的行下有「在自动化里查看」;自动化详情的「来源」一格写着插件名,用户改过、插件又有新版时给「查看差异 / 换成新版」。
- **动作边界**:`tool_call` 只能调本插件自己声明了 `automationSafe` 的工具,运行时发现工具不归这个插件就不调并关掉规则。带 `agent_run`、`send_message` 或指定 agent 的模板,开启时只给用户一份草稿,用户看过后存成一条普通规则;模板来源只作记录,不多给权限。
- **用户改过不盖**:插件升级改了模板,用户没改过的规则会自动换成新版;用户改过的一项不动,只提示有新版,由用户自己恢复。新版加了参数、参数换了类型、变无效或模板删了,已经开着的规则不删、不改、不关,只提示有新版并写明原因。坏文件照样列出来并写明原因,不影响别的模板。
- **模板开出来的规则归用户**:插件代码的 `ctx.automation.ensure` / `save` / `remove` 都改不了、删不了它。插件停用时这些规则跟着关,再启用时只打开用户没手动关掉的。
- 同一条规则 id 被插件代码用 `ctx.automation.ensure` 占着时,同名模板开不了,key 别撞。用户在自动化面板改过内容的 `ensure` 规则,之后插件重载也不再把内容写回去。

写法细节见插件开发技能的 `references/tangu-host-apis.md`。

## 通知（`ctx.notify`）

`ctx.notify(message, { level, title, action, key, undo, urgent })` 在桌面上是右上角的一张卡，在手机上（窗口窄于 640）是状态栏下面的一条横幅：盖住顶上胶囊那一条，不压页面内容，一次只出一条，其余排队；来源和正文各一行，放不下在句尾省略，按钮和 × 在同一行靠右。手机上点正文等于点按钮，往上滑或点 × 收起。

- 停留：桌面上带按钮的停 8 秒、其余按级别；手机上统一 5 秒，读屏开着 10 秒，`error` 和 `sticky: true` 一直留着。
- `key`：同一个 key 的后一张顶掉前一张。手机上直接换文案和按钮，停留从第一次出现算起，不往后顺延。
- 手机上的节流：你的插件有一张卡收起后，一段时间内（到点自己走的 30 秒，用户上滑或点 × 收的 2 分钟）宿主不再出你的卡。`ctx.notify` 照常返回、不报错，所以要让用户回头还看得到，就把数字或状态留在自己的界面里（列表上的数字、页签角标）。App 在后台时的系统通知不受节流。
- `undo: true`（2026-11-15 起）：这张卡是用户刚做的事的退路（删除后的「撤销」）。手机上停 8 秒，不受节流。
- 没带 `undo`、但在处理用户点按或按键时**同步**弹出的带按钮的卡（删完马上弹的「撤销」），手机上也按撤销对待：停 8 秒，不受节流。等过文件或网络、在回调里才弹的，宿主分不出那是用户刚做的事，要自己带 `undo: true`。
- App 在后台时手机上不出横幅，只发系统通知；卡片排着，回到前台后一条条出（节流照常），但不补一整串。退到后台那一刻屏上正显示的那张（常驻的除外）也收回来，回到前台后第一个重新出（有人在等的 `urgent` 卡照样排在它前面）、从头停满，不会在后台到点消失。一律留着的：带 `undo` 的、常驻的、`error` 的、退到后台时正显示着的，以及没能发出系统通知的（比如用户关了系统通知、没给通知权限；这类卡回来后逐张出，不受同一来源的冷却）。其余的 `urgent` 卡按「插件 + key」各留最新一张、全部留着（不同的审批各自留着；回到前台时通知栏里的系统通知会被收掉，所以不丢）。不急的卡每个插件只留最新一张，补满 3 张里剩下的名额，留新的；`urgent` 已经有 3 张或更多时不急的一张不留。被省下的那些系统通知已经发过，数字留在你自己的界面里。
- 手机上从底部弹出的原生面板（菜单、输入框、确认框）开着时也不出横幅：卡片排着、不计时，屏上正显示的那张（常驻的除外）也收回去，面板收起后再出、从头停满。
- 系统通知：同一个插件只留最新一条；只有带 `urgent: true` 又带 `key` 的卡按「插件 + key」各占一条（同 key 的后一条顶掉前一条）。所以等批准这类卡给它 `urgent` 和自己的 key，就不会被你后来的普通卡顶掉。
- `urgent: true`（2026-11-15 起）：有人或 Agent 正停着等用户（比如等批准）。手机上不受节流，排在不急的卡前面；它不是常驻，停留照常。
- 两项都只认 `true`，旧宿主会忽略，所以可以直接写，不用先判断宿主版本。不受节流的卡请给它自己的 `key`（比如 `approval:<id>`），别和普通卡共用一个 key，否则会把普通卡顶掉。

## 插件数据读不出来时

2026-11-17 起，`ctx.loadData()` 把「从没存过」和「存过但读不出来」分开：从没存过（或者存的就是 `null`）时返回 `null`；存过却读不出来（读错误、文件是空的、写到一半、被手改坏）时会报错，错误的 `code` 是 `plugin-data-unreadable`。以前宿主把后一种也当成没存过，插件按默认值起来，下一次 `saveData` 就把用户原来的数据整个盖掉。

收到这个错误时，别按默认值继续再保存：先停掉要用这份数据的功能，告诉用户，等下次加载再试。宿主不会动原文件；插件接住错误后仍然保存时，桌面和手机会先把原文件另存为 `<id>.json.unreadable-<时间>`，连原文件都拷不出来就拒绝这次保存。写了 `"syncData": true` 的插件，本机文件内容坏了而云端有一份时，宿主直接用云端那份恢复，`loadData` 照常返回；读失败后插件仍然保存的数据，在和云端对上之前都不会传上云端，也不会盖掉云端那份，之后读成功了、应用重启了也一样，插件这次运行里只要读失败过一次，到重新加载之前它的保存都这样处理；下次连上云端时，云端有一份就换成云端那份，被换掉的本机数据先另存为 `<id>.json.replaced-<时间>`，云端没有才把本机这份传上去（传的时候别的设备刚好先建了一份，就让给那一份）。在 `setup` 里 `await` 它又没接住，插件会加载失败，插件列表里显示「加载失败」。旧版宿主遇到读不出来仍然返回 `null`。

2026-12-08 起，网页设备页（Unit）上一个插件的数据最多 1 MB，按发出去的 UTF-8 JSON 计（中文一个字算 3 字节，引号和反斜杠转义也算）。超了 `ctx.saveData()` 会报错，错误的 `code` 是 `plugin-data-too-large`，`limitBytes` 是上限、`bytes` 是这次的大小，数据不会传出去，原来存的那份不变。以前要整份传完才被拒，错误只有 `Plugin data HTTP 413`。会一直变长的东西（运行日志、历史记录）自己封顶；收到这个错误就把数据缩小再存，别拿同一份一直重试。桌面和手机上没有这个上限。

2026-11-18 起，`ctx.saveData()` 遇到转成 JSON 什么都没有的值（函数、`toJSON` 返回 `undefined`）会直接报错，什么都不写。以前这种值会被写成空内容，下次读就成了读不出来。BigInt、循环引用本来就会报错。

## 插件数据跨设备同步

插件在 manifest 里写 `"syncData": true`，它用 `ctx.saveData` 存的数据就会随 Forsion 账号同步到你的其他电脑和手机。没登录或断网时照旧只存在这台设备上，联网后再补传。两台设备都改过时，保留较晚的那次。插件详情页里有「跨设备同步插件数据」开关，可以在某台设备上单独关掉。用户卸载时没勾「保留设置」，云端那份会一起清掉；从回收站恢复后本机这份会重新传上去，别的设备还装着时也会把它的那份传回来。网页版暂不同步。接口细节见插件开发技能「编辑器」一节里 `loadData/saveData` 那几条。

## 在线打开的智库

- `ctx.app.vaultKind ?? 'local'` 表示本窗口实际打开的是本机智库（`local`）还是在线智库（`online`）。旧宿主可能省略这个字段。
- `ctx.app.vaultRoot?.()` 在没有打开智库时回 `null`。本机智库回绝对路径，默认和独立的在线智库回 `cloud://<vaultId>`，原位置智库回 `cloud://<vaultId>/<libraryId>`。在线根是标识。库内读写继续传库相对路径，需要真实路径时调用 `ctx.app.hostPath?.(path)`，在线时它回 `null`。
- 桌面的在线智库仍可使用 `ctx.storage.vault()`，数据留在这台电脑上。在线时这一层的 `hostPath()` 回 `null`，应用层的路径按现有引擎能力提供。两个层的 `importFromVault()` 都会拒绝并返回错误 `Plugin storage import needs a local vault`。保留迁移的待处理状态，等本机智库打开后再重试。

## 插件数据文件夹 `ctx.storage`（2026-11-26 起）

以前插件只有 `ctx.loadData` / `saveData` 那一份 JSON，要存图片、草稿、缓存、索引的插件只能写进用户智库的 `Plugins/<插件 ID>/`：库越来越臃肿，这些东西还跟着笔记一起同步。现在每个插件有一个**库外的插件数据文件夹** `ctx.storage`，文本、二进制都能存，多大都行。技能里同一份说明在 `references/plugin-storage.md`。

### 什么进智库，什么进插件数据

- **进智库**（经 `ctx.app.workFolder()`）：替用户存的笔记（用户会在文件树里打开的东西）、这些笔记里嵌着的文件，以及用户要求存进智库的导出成品。
- **进 `ctx.storage`**：属于插件自己的东西，包括那份 JSON 之外的设置与状态、索引、缓存、草稿、试探稿、中间产物、日志、任务记录、撤销副本、版本快照、窗口截图、渲染图、插件带的脚本和工具。
- **一句话自测**：卸载这个插件以后，用户还想在库里看到它吗？想 → 智库；不想 → `ctx.storage`。
- **唯一的例外**：只有几 KB、离开笔记就没意义的小索引（比如「哪篇笔记是从哪个网址剪的」），可以照旧以点开头的文件留在工作文件夹里。大的、会越积越多的（快照、撤销副本、每张图一份的旁注文件、渲染图、窗口截图、工具脚本）一律放 `ctx.storage`。

| 例子 | 放哪 |
|---|---|
| 剪藏的文章、会议纪要、转写、闪念、文献笔记、周报、卡片组、白板、思维导图、视频工程文件 | 智库 |
| 这些笔记里嵌着的图片、音频、视频；用户选择导出的 PDF、mp4 | 智库（跟着笔记，或放在用户选的位置） |
| 试探稿、每次渲染出的图、窗口截图 | `ctx.storage`；用户想留的那张，给一个「存到智库」的按钮 |
| 索引、缓存、任务记录、撤销副本、版本快照、模型失败时的原始输出 | `ctx.storage`（跟某个库有关的放 `vault()` 那一层） |
| 插件自己用的脚本、工具、音乐素材、说明 | `ctx.storage`，或者直接放进插件包 |
| 录音、导入的 3D 模型、拖进来的参考文献原件 | 两种都行：笔记引用它就进智库，只有插件自己用就进 `ctx.storage` |
| 把笔记和出处对上的几 KB 小索引 | 可以以点开头的文件留在工作文件夹 |

宿主不拦往库里写。开发副本往库里写点开头的文件，或者单个超过 5 MB、又不是笔记（`.md` / `.db`）的文件时，控制台会提示一次；正式安装的插件不提示。工作文件夹的缺省值不变（`Plugins/<插件 ID>`，用户手动设过的照旧优先），含义收窄成「插件替用户存笔记的地方」；不存笔记的插件，库里不会出现它的文件夹。

### 接口

路径都相对这一层、用 `/` 分隔；带 `..`、绝对路径（`/` 开头）、盘符的一律抛 `TypeError`。插件停用后读写类方法都 reject（`plugin-disposed`），`url()`、`vault()` 回 `null`。

```js
const store = ctx.storage
if (store) {
  await store.write('exports/c1.png', pngBytes)          // 原子写，父文件夹自动建
  img.src = store.url('exports/c1.png')                   // 给 <img> / <video> 的地址
    ?? URL.createObjectURL(new Blob([await store.readBytes('exports/c1.png')], { type: 'image/png' }))
  const files = await store.list('exports')               // [{ name, path, kind, size, mtime }]
}
```

- `readText(path)` / `readBytes(path)`：文件不存在回 `null`；**别的读错误一律 reject**，别当成空的再写默认值盖上去。
- `write(path, data)`：临时文件 + 换名，已有的文件直接替换。一个插件的写类调用（`write` / `append` / `remove` / `move` / `importFromVault`）排同一条队，按调用先后执行；所以一次长的 `importFromVault` 进行中，这个插件后面的写会等它做完。`append(path, data)` 追加写（不存在就建），适合分块写录像这类大文件，不是原子的。
- `list(folder?)`、`stat(path)`：不存在回 `[]` / `null`。`remove(path)` 永久删除（这是插件自己的数据，不进回收站）。`move(from, to)` 只在同一层里挪，目标已存在就 reject。
- `usage()`：整个文件夹（两层都算）和其中 `cache/` 的字节数。
- `url(path)`：同步给一个地址，`<img>` / `<video>` / `fetch` 都能用，按字节范围读（视频能拖进度条）。宿主给不出时回 `null`，这时读字节、转成 Blob URL。
- `hostPath(path?)`：这一层里某个文件或文件夹在本机上的绝对路径（省略 = 这一层的根），给 Agent 或脚本用（比如工作目录 `cwd`、脚本路径）。异步；只在引擎跑在这台电脑上时才有值（和 `ctx.app.hostPath` 同一道门），手机上和插件停用后回 `null`。它只算路径，不建文件夹、不查存在，先写进去再交出路径。旧宿主没有这个方法：`await ctx.storage?.hostPath?.('tools')`。

### 两层

- `ctx.storage` 跟着应用走：换库不丢，没打开库也能用。
- `ctx.storage.vault()` 是按库分开的一层（同一个文件夹里的 `vaults/<库标识>/`），放从某个库的笔记算出来的索引、缓存。没打开库时回 `null`；方法完全一样。插件启动时库可能还没恢复，这时也是 `null`：用到时再调 `vault()`，别在启动时取一次存着。库标识按库文件夹的路径算：在 Forsion 外面挪了库，会拿到一份新的空层，旧的那份留着、照样算进 `usage()`。用户切换库后，旧库那一层的操作会 reject，重新调一次 `vault()`。
- 两层里的 `cache/` 都归插件随时重建：桌面插件详情页「数据」一节的「清空缓存」只清它。
- 保留名（不分大小写）：跟应用走的那一层顶层的 `vaults/`，库那一层顶层的 `.forsion-imports/`（复制进来的完成记录），都写不进去。

### 放在哪、哪里有

| 在哪用 | `ctx.storage` |
|---|---|
| 桌面 | `~/.forsion/tangu/plugin-data/<插件 ID>/`（开发版在 `~/.forsion-dev/…`；商店安装的插件 ID 是 `market-<uuid>`），和同 ID 引擎插件的 `paths.dataDir` 是同一个文件夹 |
| 手机 App | App 私有数据目录（`Data/plugin-data/<插件 ID>/`）。`url()` 在 App 起来、拿到地址之前回 `null`。云端库上 `importFromVault` 不可用（reject，什么都不写），本地库可以；卸载插件时这个文件夹留着（和那份 JSON 一样） |
| 网页、分享页、旧宿主 | 没有：写 `ctx.storage?.…` |

⚠️ 别和 `~/.forsion/plugins-data/<id>.json`（多一个 s）弄混：那是 `ctx.loadData` / `saveData` 那一份 JSON。两个路径都别写死在代码里。

不随账号同步（`syncData` 只管那一份 JSON），不在库里，不需要打开的库。在桌面上卸载插件时，数据文件夹和设置一起进 Forsion 的回收站；用户勾了「保留设置和数据，重装后接着用」就留着。

宿主没有 `ctx.storage` 时（网页、旧版本），照以前的办法来（小状态存那份 JSON、文件写工作文件夹），或者关掉这个功能并说明原因；别把大块数据塞进 `localStorage`。

### 库里已经有的旧数据

宿主不搬、不删库里的旧文件。插件认得的旧东西，用 `importFromVault` 复制一份进来，库里的原件留着，由用户自己决定删不删（插件详情页「数据」一节会写工作文件夹里还有几个文件）。

```js
const v = ctx.storage?.vault()                      // 要有打开的库
if (v) {
  const r = await v.importFromVault({
    id: 'index-v1',                                   // [a-z0-9][a-z0-9._-]{0,63}，每个库只做一次
    from: `${ctx.app.workFolder()}/.my-index.json`,   // 库相对路径
    to: 'index.json',                                 // 可省；省了放这一层的根
  })
  // r.status：'complete' / 'already-done' → 以后读 v 里那份
  //           'missing' → 库里没有，什么都没记，之后还可以再调（同步可能晚到）
  // r.skipped：目标已经有、内容又不一样而没覆盖的
}
```

- `from` 必须在你的工作文件夹、`Plugins/<插件 ID>` 或 `Plugins/<显示名>`（2026-10-21 以前的缺省目录）里面，别处一律 reject。
- 只复制、不挪：每个文件都和原件核对过。同一个 `id` 第二次调回 `already-done`；完成记录读不出来、或内容认不得，会 reject，别当成「还没复制过」。
- 跟应用走的数据调 `ctx.storage.importFromVault`，跟库走的调 `vault()` 那一层的；两者都要有打开的本机智库。
- 复制完别自己删库里的原件，告诉用户可以删。
- 这和 `ctx.app.migrateWorkFolder` 是两件事：那个是把**笔记**从旧文件夹搬进新的英文 ID 工作文件夹。

### 引擎那半

`ctx.paths.dataDir` 照旧是 `<TANGU_HOME>/plugin-data/<引擎插件 ID>/`。装在 Forsion 插件包里的引擎插件另有 `ctx.paths.bundleDataDir`（2026-11-26 起）：包的插件数据文件夹 `<TANGU_HOME>/plugin-data/<包的插件 ID>/`，也就是桌面那半看到的 `ctx.storage`（商店安装是 `market-<uuid>` 目录名，其余是包 manifest 的 `id`）；两个 ID 相同时它等于 `dataDir`。旧引擎没有它：`ctx.paths.bundleDataDir ?? ctx.paths.dataDir`。只有引擎跑在这台电脑上（本机托管引擎）时两半才是同一个文件夹，引擎在别的电脑上时各是各的。引擎那半同样别动顶层的 `vaults/`，`cache/` 也可能被清空。

## 开屏与图标

设置 → 外观 →「开屏与图标」支持上传品牌图标、动态开屏素材、选择默认／呼吸／旋转／静止，以及预览和恢复默认。品牌图标在应用内立即更新；桌面端还会写进系统，退出后仍保留（macOS 的访达／Dock／启动台图标，Windows 的开始菜单、桌面和任务栏快捷方式，Linux 仅运行时）。开屏下次启动生效，安装包图标不变。默认开屏是内置的「树影」（墙上的窗光与枝影，附一句古诗）；它不跟随应用图标，只在用户选了开屏素材时让位。原来的树标动画在「开屏素材 → 内置 → 经典图标」里，经典图标仍跟随应用图标。Web 与 Mobile 共用应用内设置；Android 的桌面图标只跟随内置图标（系统只允许在安装包自带的图标之间切换，且在离开应用后才切换），上传的图片与插件图标只在应用内显示，手机系统启动屏不在此入口内。

插件通过 `ctx.registerAppearance` 提供可选的图片方案。素材嵌入插件包，选中后缓存，启动无需联网或等待插件执行；禁用或移除插件时回退默认。完整示例位于 `tangu-agent/skills/forsion-plugin/samples/forsion-sample-appearance/`。

```js
ctx.registerAppearance?.({ id, label, labelEn, icon, splash })
```

插件任务、只读外部引擎、隔离 Git 工作区、原生定时与 Desktop MCP 接缝见 [任务 SDK](./plugin-tasks.md)。

## 出图与录屏（2026-11-19 起，桌面版）

插件可以给**自己的**界面拍一张 PNG(`ctx.ui.capture`),或录一段视频(`ctx.ui.record`),用来自动做功能演示图、演示视频。宿主读的是屏上真实画出来的像素,所以挂在插件视图里的宿主零件(Chat Box、编辑器、表格、对话)、canvas、网页面板都照原样出来——把 DOM 复刻成图片的做法做不到这一点。只有桌面版有;网页版、手机和旧版本上这两个口是 `undefined`,用可选链调用。

```js
const shot = await ctx.ui.capture?.(el)            // { bytes: PNG, mime: 'image/png', width, height, scale }
const rec = await ctx.ui.record?.(el, { fps: 30, maxSeconds: 30 })  // 拿到时第一帧已经录进去了
/* … 演示操作 … */
const video = await rec.stop()                      // { bytes, mime, width, height, durationMs, frames, stoppedBy }
```

规则:

- **只能截自己的**:元素必须在宿主交给本插件的表面里——自己的视图、`ctx.ui.float` 浮层、自己开的 `openDialog` / `confirm` / `popover` / `contextMenu`。宿主元素、别的插件的视图一律拒(`not-owned`)。工具结果卡片、设置页、嵌入渲染器这一期还不算。
- **只能截屏上看得见的**:整块元素都要在屏上——没被滚出滚动容器、没被面板边裁掉、没被别人的东西盖住(`clipped` / `covered`)。自己的浮层、对话框、popover、`ctx.ui.contextMenu` 菜单盖在上面不算挡。要拍比面板大的图,放进窗口级 `ctx.ui.float`,或用 CSS transform 缩小。
- **像素密度跟屏幕走**:Retina / Windows 200% 缩放下是 2 倍,普通屏 1 倍;`scale` 只能往下调,不能放大造像素(结果里的 `scale` 是实际给的)。
- 截图前宿主等两帧,让刚改的 DOM 画上屏;自己的字体、图片先等好(`document.fonts.ready`、`img.decode()`)。
- **不带鼠标指针**;窗口最小化 / 隐藏时拍不了(`window-hidden`)。
- **录屏**:开始时检查一次上面的规则;画幅在开始时定下(宽高取偶数,最大塞进 3840 × 2160),元素挪到新位置后跟着走(正在挪的那几帧丢掉,拖动 / 滚动中的元素停在上一帧,停稳了再接上),元素出屏、缩得比画幅小或窗口最小化期间也停在上一帧,不会录进别的东西。之后盖上来的菜单、宿主提示会录进去。同一扇窗同时只能录一段(`busy`),没有声音。默认 MP4 / H.264(公众号、剪映、QuickTime 都直接认),不支持时退回 WebM;要 WebM 就传 `mimeType: 'video/webm;codecs=vp9'`。视频在内存里攒到 `stop()`,`maxSeconds` 从第一帧算,默认 60、最多 300。`maxSeconds` 到了自动停,之后 `stop()` 拿到的是同一段;`cancel()` 扔掉。插件停用 / 重载时自动取消;编码器出错时整段作废,`done` / `stop()` 给 `null`。
- 失败时 reject 一个 `name` 为 `PluginCaptureError` 的错误,`code` 是 `not-owned` / `detached` / `empty` / `clipped` / `covered` / `window-hidden` / `busy` / `unsupported` / `unavailable` / `disposed` / `failed` 之一;传的不是元素时同步抛 TypeError。

实测(macOS Retina):截 480 × 300 的元素得 960 × 600 PNG;整块插件视图(2162 × 1728 像素)按 30 fps 录,实得约 29 fps。这两个口只按约定挡住「截别人的界面」,不是沙箱:插件和宿主跑在同一个渲染进程里。

## 工具结果卡片

带引擎半身的插件,可以给自己注册的工具配一张结果卡片:Tangu 调用这个工具成功之后,对话里画的是插件的卡片,不再是一行通用的工具记录。卡片直接画在 Forsion 界面里,跟着主题、字号走。只有插件自己引擎半身注册的工具才能配卡片,内置工具和别的插件的工具都不行(唯一的例外写死在宿主里:签名的 Forsion Extend 可以给发布网页、查我的网页这两个内置工具画卡);2026-10-28 起可以用 `match` 只接这个工具的一部分调用(比如某个参数取某个值时);工具还在跑、出错、等你批准,或者插件停用、重新加载时,照旧显示通用记录。重新打开旧对话,卡片照样在。

卡片默认在对话里,右上角可以「在 Desk 打开」。插件也可以声明一出来就放进 Agent Desk(白板、看板这类要大地方的),这时对话里留一张占位卡,写着「正在 Desk 中显示」,点「收回到对话」挪回来;Desk 顶上的 ⋯ 里也有「放回对话」。来回挪的时候插件会记住缩放、滚动这类状态。手机上、关掉了 Agent Desk、或者窗口窄到放不下 Desk 时,一律显示在对话里。卡片里可以把一段内容「引用」到输入框上方,和在回答里划线引用一样,发不发由你决定;卡片不能写文件,也不能替你发消息。接口细节见插件开发技能「Tool result cards」一节。

## 插件自绘组件

结果卡片只活在那一条回答里。2026-12-19 起插件可以用 `ctx.registerWidget?.(…)` 注册一个**组件**:注册一次,多处用。它的某个工具调用成功后,组件挂在那段工具记录末尾(位置、外框和结果卡片一样,也能「在 Desk 打开」);卡头下面多一行「组件 · 放进卡片区 / 存到仪表盘 / 放到主页 / ⋯」,点了就固定到那里。声明了 `library` 的组件还会出现在仪表盘和主页的组件库里。

注册时写清名字(中英两份)、允许的仪表盘尺寸、画法 `mount(el, { params, surface, size, call, state, markDeleted })`,以及哪些工具调用对应这个组件:

```js
ctx.registerWidget?.({
  id: 'post',
  title: { zh: '帖子', en: 'Post' },
  sizes: ['md', 'wide', 'lg', 'full'],
  tools: [{ tool: 'local_feed', match: (call) => call.args?.action === 'post', params: (call) => ({ id: JSON.parse(call.result).id }) }],
  mount(el, w) { /* 按 w.params.id 读帖子再画;读到「没了」才调 w.markDeleted() */ },
})
```

几条规矩:

- **固定存的是引用**:插件 id + 组件 id + 参数,不是卡面快照。各处每次都重新挂、插件重新读,原对象改了跟着变。所以参数只放 id 这类定位信息(朴素 JSON,1 KB 以内),别放正文。同一组参数就是同一张:同一条回答里只留最后一次调用的那张,前面的退回一行工具记录;一条回答超过 5 张时,从第 6 张起收成「还有 N 张」。
- **认领规则同结果卡片**:只认插件自己引擎半身注册的工具,名单没拉到时一律不认。同一个工具只注册组件或结果卡片其中一种;已有的 `registerToolResultRenderer` 照旧可用,视作「只去聊天、不能固定」的组件。
- **删了和读不到分开**:只有插件自己读到「原对象没了」才调 `markDeleted()`,这时聊天卡头标「已删除」、去处按钮灰掉,固定处换成「原内容已删除」和「从这里拿掉」。读失败、没同步完、离线都不算删除。
- **插件没在运行**:停用、重新加载、没装时,聊天里退回一行工具记录;固定处保留位置,显示「这张组件的插件没在运行」,启用后自己回来,摆放不会丢。
- **参数要复核**:固定处的参数可能来自别的设备同步过来的看板文件,`mount` 里先校验(id 格式等)再用。只有聊天和 Desk 里有 `call`(这次工具调用),固定处没有。
- **手机**:手机没有卡片区和主页组件,固定入口只在桌面端有;聊天里能画就画,画不了退回一行工具记录。

### 两张脸:自绘和数据(2026-12-19 起)

组件可以有两张脸,至少给一张:

- **自绘脸** `mount(el, w)`:上面那种,插件自己往 `el` 里画。适合要交互、版面特殊的卡。
- **数据脸** `data({ params, size, surface }, { signal })`:插件不碰界面,只返回一份 JSON,写明用哪种版式,宿主照主页卡的样子画。可以返回 Promise。

宿主现在认四种版式,字段如下(文字都是纯文本,宿主不按 Markdown 解析):

| `layout` | 字段 | 样子 |
|---|---|---|
| `list` | `rows[]`、`footer?`、`empty?`(行的字段同主页列表卡) | 同列表卡,按档截行 |
| `stat` | `value`(字符串,格式自己定)、`unit?`、`label`、`delta?`、`tone?` | 大数字 + 一句;`delta` 用强调色,`tone: 'warn'` 用警示红(同列表行) |
| `progress` | `done`、`total`、`label`、`meta?` | 小档圆环 + 百分比,中档进度条 + 「6 / 10」,大档再加 `meta` |
| `item` | `title`、`text?`、`source?`、`time?`、`thumb?` | 一条东西的摘要;小档只有标题和来源,中档 56px 缩略图 + 两行摘要,大档上图下文 |

每种都能带 `url`(只收 `forsion://`,点卡 / 点行打开;不给就不能点,manifest 卡照旧打开它的 `space`)。`thumb` 只能用插件包 `assets/` 下的图(写完整相对路径,如 `assets/cover.png`,同 `ctx.assets.url`;png / jpg / webp,只在桌面版画)或 64 KB 以内的 `data:image/png|jpeg|webp`,外链一律不画。原对象没了就返回 `{ deleted: true }`,等于自绘脸里调 `markDeleted()`;读失败照旧抛错,不要返回空。

宿主什么时候来要、读不到怎么办,和主页列表卡一样:卡挂上、`ctx.widgets?.invalidate(组件 id)`、窗口回到前台(距上次 ≥30 秒)时调;同一张卡同一档同一位置同一时刻只调一次,10 秒没回、抛错或返回值不合格都画「暂时读不到」并留着上一份,不当成空。宿主认不出的版式(或比它新的 `layoutVersion`)画「更新 Forsion 后显示」。`private: true` 只影响系统桌面小组件(那里只显示标题和条数),App 里照常显示。

哪张脸画在哪由宿主定,这一轮不给用户切换:

- 聊天、Agent Desk、卡片区,仪表盘和主页的 md / wide / lg / full:先用自绘脸,没有再用数据脸(聊天里按中档)。
- 仪表盘和主页的 sm 小格、手机 App 里的仪表盘:先用数据脸,没有再用自绘脸。
- 系统桌面小组件(之后的版本):只用数据脸,没有数据脸的组件不出现在选单里。

**什么时候只写 `data`**:卡上就是几个数、一条进度、一条摘要,不需要交互。最省事,手机和系统桌面都能用。**什么时候两张都写**:大卡要交互(展开、勾选、翻页),同时希望小格和手机上有一张干净的摘要。只写 `data` 的组件在 2026-12-19 之前的版本里注册不上(那时 `mount` 是必填):要兼容旧版就也给一个 `mount`,或者在 manifest 里写 `minAppVersion`。

```js
ctx.registerWidget?.({
  id: 'post',
  title: { zh: '帖子', en: 'Post' },
  sizes: ['sm', 'md', 'wide', 'lg'],
  library: { params: {} },
  async data({ params, size }, { signal }) {
    const id = typeof params.id === 'string' && /^[a-z0-9-]{1,40}$/.test(params.id) ? params.id : null
    const post = id ? await readPost(id, { signal }) : await readLatestPost({ signal })
    if (post === 'gone') return { deleted: true }
    return {
      layout: 'item', title: post.title, text: post.excerpt, source: '示例帖子', time: post.ago,
      ...(size !== 's' && post.cover ? { thumb: 'assets/cover.png' } : {}),
      url: `forsion://open?view=demo-post&id=${post.id}`,
    }
  },
})
```

manifest 里声明的主页卡(`widgets`)同样可以写 `"layout": "stat" | "progress" | "item"`,`ctx.widgets.provide` 返回带同一个 `layout` 的对象;写的是哪种就返回哪种,对不上画「暂时读不到」。

**带目标打开 Space**:`ctx.app.openSpace?.(id, { target })` 可以带一段 512 字以内的字符串,交给最终显示那个 Space 的窗口(包括 Space 锁在自己窗口里的情况)。在 `ctx.app.onOpenTarget?.((e) => …)` 里收(只收自己发的,15 秒后作废),定位放在那里做,不要等 `openSpace` 返回后再定位。旧版本没有 `onOpenTarget`,照旧先打开再自己定位。接口细节见插件开发技能「Widgets you draw」一节。

## 过程行的句子

Tangu 把一条回答里的工具调用收成一行「过程行」,展开后每次调用一行。插件工具默认写成「插件名 · 工具名 + 第一个参数」。带引擎半身的插件可以用 `ctx.registerToolLabel?.(…)` 给自己的工具写一句人话,比如「正在 Chatter 中点击「发送」」「已在 Chatter 中输入「明天见」」,还可以带上被操作的应用的图标。认领规则和工具结果卡片一样:只有插件自己引擎半身注册的工具才认得上。

宿主在要画这一行时调用插件的 `describe`,给它这次调用的参数、结果、阶段(进行中 / 做完 / 出错)、当前界面语言,以及同一条回答里更早的本插件调用(最多 40 次,方便从前面的结果里找出应用名、按钮名)。工具还在跑时,收起的过程行滚动显示当前这一步的句子;全部做完后,收起的那行照旧显示汇总,展开的列表里每一行是「做完」那一句。Tangu 摘要栏里「正在做」那一行也用同一句。重新打开旧对话、切换界面语言时会重新生成。`describe` 出错或没给出句子时,这一行照旧显示原来的写法;插件停用、重新加载时一并撤掉。应用图标只在 macOS 桌面版上能显示,别处显示原来的工具图标。这只改给人看的这一行,模型看到的工具说明和结果不变。

宿主会记住算好的句子:只有这次调用本身、阶段、界面语言或更早的调用变了,才会再问一次。所以 `describe` 要写成只看传进来那份数据的函数,不要有副作用。句子或图标还取决于别的东西时(比如后来才知道的应用图标),再给一个 `revision()`,返回一个会跟着变的数字或字符串,宿主发现它变了就重新问。

```js
ctx.registerToolLabel?.({ tool: ['act_ui', 'observe_ui'], describe(call) { return { text, icon: { appBundleId } } } })
```

## 停止这一轮、按 run 跟状态

`ctx.tangu.agentStatus` / `subscribeAgentStatus` 原来按会话取 Agent 状态;2026-11-13 起也可以传 `{ runId }`,取的是此刻正在跑这一轮的那个会话,适合只知道 `runId`、不知道会话的视图(比如 Computer Use 的实时画面)。没有会话在跑这一轮时,状态是「空闲」、`runId` 为空。

`ctx.tangu.stop?.(…)` 停掉一轮,和输入框的停止按钮走同一条路:不传参数停主区当前会话,传会话 id 停那个会话,传 `{ runId }` 停正在跑这一轮的会话。找不到这一轮、会话没在跑时什么也不停,返回 `false`,不会去停别的会话。旧版本和没有对话功能的环境没有这个方法,这时别画停止按钮。接口细节见插件开发技能的「Agent 状态」一节。

```js
const ok = await ctx.tangu?.stop?.({ runId })
```

## 摘要栏卡片

Tangu 的摘要栏是一叠卡片,桌面版从 2.13.8-beta.1 起就有:2.15.1 之后的版本住在右侧栏的「概览」标签里,之前的版本叠在聊天右侧(卡宽跟所在的栏走,右侧栏里约 230px,别按固定宽度排版):进度、后台、产物、来源、工作范围和 Agent Desk。插件可以用 `ctx.summary?.registerCard` 加一张卡,和内置卡在同一个栈里;插件卡默认排在 Agent Desk 前面,用户拖动排的顺序由宿主记住。卡片的开合跟着内容走:`count` 变大就自动展开;用户手动展开或收起只管到这一轮对话结束,不会被记住;`defaultCollapsed` 决定没有新内容时收不收。车道放不下时,宿主会先收起最久没有新内容的卡,或者把最后一张的正文缩短,所以别假定正文一定有 240px。`mount` 在每个会话的摘要栏里各调用一次(换会话会卸载重挂),`host.sessionId` 是这份所在的会话;`host.update({ count, hidden })` 改卡头的计数、或者先不显示这张卡。正文最高 240px(放不下时会更矮),超出由宿主滚动。只有桌面 Tangu 有摘要栏,所以用可选链;更早的版本没有 `ctx.summary`。接口细节见插件开发技能「摘要栏插件卡」一节。

```js
ctx.summary?.registerCard({ id, title: { zh, en }, defaultCollapsed, mount(el, host) })
```

## 主页小组件（2026-11-07 起）

主页是一块仪表盘，上面可以放小组件。插件可以出自己的卡：卡长什么样声明在 manifest，数据由插件喂、卡由宿主画，和内置的「收件箱」「最近笔记」同一套样子。用户在主页点「编辑布局」→「添加组件」，插件的卡在「内容」那一组里；插件停用时卡上留一个「已停用」占位，插件卸载了卡就不画（摆放留着，装回来就回来）。

这一版只开**列表型**：一行是左边的时间或勾选框、标题、右边一小段说明，可以分组（比如「明天」），底下可以有一行小字。卡只读，点卡头或点行会打开你声明的 Space；第一版不能在卡上勾选或写回。

manifest 里列出卡的目录，每个目录一份 `manifest.json`（和 Agent 做的小组件同一种目录）：

```json
// manifest.json
"widgets": ["widgets/today"]

// widgets/today/manifest.json
{ "schemaVersion": 1, "id": "today", "title": "今天", "titleEn": "Today", "layout": "list", "icon": "date", "space": "calendar" }
```

- `id` 在插件内唯一（小写字母、数字、连字符）；主页摆放里存成 `plugin:<插件 id>/<id>`。`title` 必填，`titleEn` 给英文界面。
- `icon` 用插件图标词表里的名字（和 `registerView` 的 `icon` 同一张表），没写就用插件的 icon.png。
- `space` 是点卡头 / 点行时打开的 Space id，不写就不跳。最多 8 张；一张写坏了只丢那一张。

数据用 `ctx.widgets.provide` 给：卡挂在主页上时宿主来要，返回行的数组或 `{ rows, footer, empty }`。

```js
ctx.widgets?.provide('today', async (_params, { signal }) => ({
  rows: [{ id: 'e1', time: '10:00', title: '读书会', meta: '还有 1 小时', tone: 'accent', now: true },
         { id: 'e2', time: '10:00', title: '产品周会', group: '明天' }],
  footer: '今天 1 / 3 完成',
  empty: '今天没有日程',
}))
ctx.widgets?.invalidate('today') // 数据变了，请宿主重拿
```

- 一行可以有：`title`（必填）、`time`（左列）、`meta`（右边小字）、`tone`（`accent` / `warn` / `muted`）、`done`（有这个字段就画勾选框，`true` 划线）、`now`（实心点）、`group`（变了就在这行上面画小标题）。最多 50 行，文字按 `ctx.getLocale()` 给好，切语言时宿主会重拿。
- 宿主在卡挂上、你调 `invalidate`、窗口回到前台（离上次 30 秒以上）时来要；同一张同一时刻只有一次，新的一次会把旧的 `signal` 取消。10 秒没回或抛错，卡上写「暂时读不到」，不会当成空列表。
- 卡不在主页（或打开着的仪表盘）上宿主就不来要，所以别在 `provide` 外面一直轮询；要按时间刷新（比如「还有 1 小时」），在你被要过之后自己定时调 `invalidate`，几分钟没被要就停。
- 旧宿主不认 `widgets`，也没有 `ctx.widgets`，一律 `?.`。接口细节见插件开发技能「主页小组件」一节；范本是日历核心插件的「今天」「待办」。

### 小 / 中 / 大三档，放进仪表盘（2026-12-19 起）

卡也能摆进仪表盘（包括当主页用的仪表盘）：编辑仪表盘 →「添加组件」，在「内容」组里。仪表盘上的卡按三档取数：`sm` 是小，`md` / `wide` 是中，`lg` / `full` 是大。换成插件画的主页时不分档，按中档取数、整份画。

`provide` 的回调第一个参数是 `{ size, surface }`：`size` 是 `'s'` / `'m'` / `'l'`，`surface` 是 `'home'` 或 `'dashboard'`。同一张卡在两处、两种大小，宿主会各调一次、各存一份。旧宿主传 `{}`，按中档处理。

```js
ctx.widgets?.provide('today', async ({ size = 'm', surface } = {}, { signal }) => {
  const events = await readToday(signal)
  // 插件画的主页(surface 是 home 或没给)整份画:只在仪表盘上按档出行
  if (surface !== 'dashboard') return { rows: events }
  if (size === 's') return { rows: events.slice(0, 1), footer: `还有 ${Math.max(0, events.length - 1)} 个` }
  return { rows: events.slice(0, size === 'l' ? 12 : 4) }
})
```

在卡的 `manifest.json` 里可以写这两个字段：

```json
{ "id": "today", "title": "今天", "layout": "list", "sizes": ["s", "m", "l"], "defaultSize": "m" }
```

- `sizes`：这张卡支持哪几档，缺省三档都支持。只写一档的卡，仪表盘的卡片菜单里只有那一档。
- `defaultSize`：新放上去时的档。不写或写的不在 `sizes` 里就用 `m`；`m` 也不支持就用 `sizes` 的第一档。
- **写了 `sizes`** = 你按 `size` 自己出行，宿主原样画（分组照画，多了卡里内滚）。**没写** = 宿主替你按档截：小档只画第一行（放大）加「还有 N 条」，中档画前 4 行、不画分组，大档最多 12 行、带分组和底栏。小档的第一行总是放大画。
- 仪表盘上列表卡优先：别给 `ctx.registerWidget` 的组件起和列表卡相同的 id。
- 卡不在主页、也不在打开着的仪表盘上，宿主就不来要；上面「别在 `provide` 外面一直轮询」的规矩照旧。

## Intelligent UI 卡片

插件可以把已有的列表源开放成对话里的原生卡片：在 `registerListSource` 上加一个 `intelligent` 声明即可。列表由宿主渲染，数据与跳转仍只有 `items` / `subscribe` / `open` 这一份实现（示例见下方代码）。

- 宿主分配卡片 ID `plugin:<manifestId>:<sourceId>`；`viewId` 只在同一个插件内解析。`description` 写英文（供模型发现用），不超过 400 个字符；旧宿主忽略 `intelligent`。
- 声明了 `search: true` 的列表，卡片可以带一个可选的 `query`（最多 200 个字符）。模型传不进任意属性、HTML、CSS、回调或组件名。紧凑列表显示前六项，其余在完整视图里看。
- 卡片外框由宿主画，插件不用写样式。卡头是插件图标、「插件名 · 列表名」（英文界面用 manifest 的 `nameEn`；其中一个已经包含另一个时只显示长的那个）、一个「实时」点和打开完整视图的按钮；模型给这个块写的标题不显示。每一行显示条目的 `title` 与 `hint`，行首图标用条目自己的 `iconUrl`，取不到时退到 `icon`，再退到通用链接图标，与左栏列表一致 —— 两个都给，行才认得出来。
- Agent 用 `list_intelligent_cards` 发现当前可用的卡片，再在 `intelligent_ui` 里写 `app-card` 块引用。请求里只带元数据：显示卡片不会把记录交给模型，也不会保存生成的计划；分析与写入仍走已授权的领域工具和技能，原生的计划审批流程不变。
- 挂载时订阅，并在库可用后重读一次；数据变了要通知，返回取消订阅的函数。切换库时卡片会重新订阅。禁用插件会把这个来源撤出目录、卸下已有卡片并显示「暂不可用」；未知或已禁用的卡片不会用生成内容顶替，插件抛错只影响那一张卡。卡片是当前库的实时视图（重新打开旧对话时也是），不是历史快照，也不是跨设备的数据副本。

```js
ctx.registerListSource({
  id: 'library-list',
  title: t('viewLibrary'),
  search: true,
  intelligent: {
    description: 'Live saved bookmarks. Optional title/author search. Opens existing entries; does not save or analyze links.',
    viewId: 'folder',
  },
  items: ({ query } = {}) => cachedItems.filter(item => matches(item, query)),
  subscribe: listener => subscribeAndReload(listener),
  open: item => openExistingEntry(item.key),
})
```

### 云端设置页分组

首方内置包的 `registerSettingsView` 可用 `parent` 指向同插件的一级页 ID；宿主只在左栏列出父页，在正文上方用页内标签切换父页与子页。父页本身是默认标签，`tabTitle` 指定它的标签文案；`title` 仍是左栏页名。两种标签均可传函数以跟随语言。`aliases` 是旧页 ID，优先认真实 ID；`keywords` 为设置搜索提供中英别名。父页缺失、跨插件或成环时保留为独立入口，不静默隐藏。挂载与卸载契约不变，切换分段仍调用现有 mount / dispose。旧宿主忽略这些可选元数据，继续显示平铺页面。

```js
registerSettingsView({ category: 'forsion', ... })
```

### 使用指南用到的接缝

2026-10-17 起，宿主给插件多了几条接缝（随 Forsion Extend 的「使用指南」Space 一起加的）：

- `ctx.app.openSpace?(id)`：切到某个 Space，布局建好后 resolve；不认识的 id 返回 `false`。2.13.8 起和 Ribbon 上点它同一个口径：本窗口是锁在某个 Space 上的 Space 窗口时，改为把那个 Space 开到它自己的窗口，本窗口不切走；锁着又开不了新窗口时返回 `false`。2026-12-19 起可传 `{ target }`,由 `ctx.app.onOpenTarget?.(cb)` 在显示那个 Space 的窗口里收到,见「插件自绘组件」一节末尾。
- `ctx.app.openLink?(url)`：在应用内打开 `forsion://` 链接，只导航不执行。插件页、收件箱信和笔记正文里的 `forsion://` 链接，宿主本来就在应用内处理，不经过系统。
- `ctx.app.runCommand?(id)`：执行命令面板里已有的命令。**只对首方内置包生效**，其他插件调用一律返回 `false`。
- `ctx.app.spotlight?`（2026-10-19 起，**只对首方内置包生效**）：在真界面上圈住宿主标好的一处（锚点名：`ribbon-spaces`、`chat-composer`、`note-new`、`note-body`、`note-canvas`、`agent-new`），旁边一张小卡写「第几步 / 做什么」。不压暗、不拦点击，同一时刻只有一处；目标在收着的侧栏里会先展开那一栏。返回的 Promise 给出结果：`ok`（知道了 / Esc）、`mute`（不再提示，插件自己记下别再圈）、`gone`（目标消失）、`missing`（不认识的锚点、等 2 秒仍不在屏幕上，或不是首方包）、`replaced`（被下一次顶掉）；传 `null` 收起，得到 `closed`。旧宿主没有这个方法，用 `?.` 并照老做法。

```js
ctx.app.spotlight?({ anchor, title, body?, step? })
```

- `ctx.achievements.count?(event, { own? })` / `subscribe?(cb)` / `isClaimed?(id)` / `claim?(id)`：读成就计数（缺省读官方事件，只读；读不到别家插件的计数），计数或领取变了就回调，读或领取自己系列里的成就。
- `ctx.inbox`（**只给首方内置包**）：`post({ title, body })` 发一封本机系统消息，`archive(id)`，`registerCard({ sender, mount })` 在你自己的信下面挂一块自绘卡片，并设置发件人显示名。
- 列表图标词表新增 `circle`（没做完）、`circle-check`（做完）、`lock`（锁住），给进度类列表用。`todo` 是块菜单的「待办」图标，自带勾，别拿它表示没做完。

### 网盘用到的接缝

2026-10-18 起（随 Forsion Extend 蓬洲云的网盘功能一起加的）：

- `ctx.app.setSpaceProgress?(spaceId, progress)`：在 Ribbon 上你自己 Space 的图标外画一圈进度环。只认本插件随包带的 Space，别人的或内置的一律返回 `false`。`progress` 取 `0`–`1`，传 `null` 收起。宿主按整百分比画，高频上报不会让 Ribbon 跟着重画。那个 Space 有未读角标时先显示角标；插件停用时宿主替你收掉。Space 被收进 Ribbon 文件夹或「⋯」时看不到这圈环。
- 列表图标词表新增 `hard-drive`，给网盘、存储类的行用。旧宿主没有这个图标，可以用 `ctx.app.setSpaceProgress` 在不在判断新旧，旧的退回 `archive`。

### 蓬洲云的图标

2026-10-23 起：

- `space.json` 的 `icon` 图标库加了 `cloud`，全表 30 个见 forsion-plugin 技能的 `samples/forsion-sample-space/README.md`。旧宿主不认，回落方块。
- 列表图标词表加了 `penzor`：蓬洲云自己的图标（祥云），给蓬洲云的视图用，别的插件别拿它表示别的东西。旧宿主不认，退兜底图标。

### 服务器管理用到的接缝

2026-10-19 起（服务器管理插件给「反馈中心」挂提醒时加的）：

- `ctx.app.setSpaceDot?(spaceId, on)`：在 Ribbon 上你自己 Space 的图标右上角挂一个提示红点，和收件箱未读角标同一种红。`true` 挂、`false` 收；也可以传等着用户看的条数（0 等于收）。Ribbon 上只画圆点，不写数字；条数用在组织的 Unit 里，「个人」那边的头像面板会在这个组织那一行写出来。旧宿主把大于 0 的条数当成 `true`。读不到未读时别调用它，保留上一次的值；传 0 只表示确实没有。只认本插件随包带的 Space，别人的或内置的一律返回 `false`。同一个 Space 既有红点又有进度环时只画红点；有未读角标时先显示角标。插件停用时宿主替你收掉。挂着红点时，图标的读屏名会带上「有新提醒」。
- 列表行里的未读提示照旧用 `ListItem.unread`（共用的未读圆点，颜色跟着主题的指示色走，不是红色）。要从别的 Space 也看得到，就配上 `setSpaceDot`。
- `ctx.app.sync?`（2026-10-20 起，**只对首方内置包生效**，蓬洲云的「同步」页用）：读写这台电脑的三项云同步。`get()` 给一份快照（智库、Agents 与记忆、插件数据各自开没开，第一次同步的进度，第二台电脑上云端已有一份时待定的合并问题），`subscribe(fn)` 在变化时通知，`refresh()` 重读，`set(kind, on)` 开关一项（`notes` / `agents` / `plugins`），`resolveNotes('merge' | 'cloud' | 'skip')` 回答合并问题，`runNow()` 立刻同步一次。2026-11-27 起快照带 `sealed: { agents, plugins }`：为 `true` 的那类先封住、暂不同步（`agents.on` / `plugins.on` 仍是存着的值），对它 `set` 回 `ok` 但什么都不写，界面应锁住并写「暂不同步」；旧宿主没有这个字段即没封。开关和同步引擎都在宿主，插件只画界面。普通插件、手机和网页上整个成员缺席。

### 弹窗排队

2026-10-19 起（Extend 的公告和宿主的协议更新提示、What's new 叠在一起时加的）：

- `ctx.app.queuePopup?()`：你的插件自己弹出来的弹窗（启动时的公告、提醒之类，不是用户点了才打开的面板）要先排队。应用里同一时间只露一个弹窗：协议更新、What's new 在前，插件的排在后面，同级按先来后到；全屏引导开着时谁都不出。
- 返回 `{ ready, done }`。`await ready` 之后再把弹窗挂出来，关掉时调 `done()` 让给下一个。决定不弹了（换了账号、数据过期）也调 `done()`，算撤销，这时 `ready` 永远不会 resolve。
- 不调 `done()` 会一直占着队列，后面的弹窗都出不来；插件停用时宿主替你收掉。旧宿主没有这个方法：直接弹，和以前一样。

```js
const turn = ctx.app.queuePopup?.()
if (turn) await turn.ready
showMyDialog({ onClose: () => turn?.done() })
```

### 上手提示（2026-11-02 起）

用户用到你插件的某个功能时，宿主替你提示一次怎么用；用过了就不再出。提示声明在 manifest，出不出由宿主定，你不用自己记「看过没有」。

```json
"guide": {
  "tips": [
    {
      "id": "drag-to-calendar",
      "at": "todo-row",
      "style": "ring",
      "platform": "desktop",
      "when": { "visible": ["calendar-grid"] },
      "done": ["todo.schedule"],
      "title": "拖到日历上排时间",
      "text": "按住这条待办拖进日历的时间格，就排成那半小时。",
      "en": { "title": "Drag onto the calendar to schedule", "text": "Drop it on a time slot to book half an hour." }
    }
  ]
}
```

- `at`：你自己 View 里某个元素的 `data-guide-anchor="<名字>"`。宿主只在你的 View 里找，名字不会和别的插件撞。这个元素在屏幕上，提示才可能出。
- `style`：`line` 在锚点上沿贴一行（适合输入框）；`ring` 圈住锚点、旁边一张小卡，要写 `title`。
- `when` 只取一种：`{ "open": "<View id>", "times": 1 }` 这个 View 打开过几次；`{ "count": "<事件>", "atLeast": 3 }` 某个计数到了；`{ "visible": ["<锚点>", …] }` 这几个锚点同时在屏幕上。不写 `when` = 只在你调 `ctx.guide.show(id)` 时出。
- `done`：任一计数 ≥ 1 就算「会了」，这条永远不再出。计数就是 `ctx.achievements.track('<事件>')`：用户真做了那件事时报一次。裸名是你自己 track 的；`app:` 开头读宿主的官方事件（如 `app:note.wikilink`）。
- `platform`：`desktop` / `mobile`，不写 = 都出。拖动、悬停、快捷键这类，手机上没有对应手势的写 `desktop`。
- 文案：中文 `title` / `text` + `en` 镜像。**英文界面缺 `en` 的那条不出**，不回落中文。标题尽量 16 个字以内，正文 40 个字以内。
- id 用小写字母、数字和 `-`，最多 12 条。坏掉的那条宿主丢掉，其余照常。

宿主管的节奏：全应用同一时刻只有一处提示（和使用指南的圈注共用）；一天最多 3 条；锚点出现 2 秒后、用户停手 1.5 秒后才出；一个 View 打开一次最多出一条；有弹窗在排或开着、首启向导开着时等着。用户点「知道了」/ × / Esc 算看过，「不再提示」关掉你这个插件的全部提示，设置 → 通知 →「上手提示」可以整体关掉或重置。看过和关掉只记在这台设备上。

**新版本加了功能**：给它加一条**新 id** 的提示。记账按「插件 id + 提示 id」算，老用户升级后用到时会看到这条，已经看过的旧提示不会再出。别改旧提示的 id（等于让所有人重看一遍）。

运行时：

```js
inputEl.dataset.guideAnchor = 'todo-input'   // 标锚点
ctx.achievements.track('todo.tag')            // 用户真做了那件事
ctx.guide?.show('tags')                        // 条件写不进 manifest 时自己叫(仍走节奏和记账)
ctx.guide?.state('tags')                       // 'waiting' | 'seen' | 'learned' | 'muted' | 'off'
```

**空着的时候给例句**：`ctx.ui.mountEmptyState` 多了 `examples`（最多 3 条），点一下通常是把这句填进你的输入框，让用户看着它被认出来、自己按发送，别直接替用户建东西：

```js
ctx.ui.mountEmptyState(el, {
  icon: 'list-todo', title: '还没有待办', line: '在下面写一句就行。',
  examples: [{ label: '明天下午3点 交周报 #工作', note: '日期、标签直接打', run: () => box.insertText('明天下午3点 交周报 #工作') }],
})
```

开发时想重看：命令面板「重置上手提示」，或设置 → 通知 →「上手提示」→ 重置；再配合 `ctx.guide.show(id)` 就能当场看到某一条。锚点 2 秒找不到、条件一直不成立时，提示就是不出，先在开发者工具里确认元素带着 `data-guide-anchor`、在你自己的 View 里。

和前置条件闸（manifest `onboarding.requires`）的分工：闸 = 不做插件就用不了；提示 = 能用，告诉用户一个窍门。旧宿主不认 `guide`，什么都不出；`ctx.guide` 一律 `?.`。

## 聊天零件（2026-12-28 起）

插件里要显示对话时，用宿主自己私聊用的那几样：消息列、会话行、联系人条、空状态头、头像点开的资料卡。你给数据和回调，宿主负责画，切语言、换主题会自动重画；换了头像就把新地址 `update` 进去。人、群、机器人、评论串都可以用。

```js
const T = (zh, en) => ({ zh, en })
const openCard = (person, anchor, from, mine) => ctx.ui.openProfileCard?.(anchor, {
  name: person.name, avatar: person.avatarUrl, subtitle: person.title, from, side: mine ? 'left' : 'right',
  rows: [{ id: 'city', label: T('城市', 'City'), value: person.city }],
  actions: [{ id: 'chat', icon: 'message-circle', label: T('私聊', 'Message'), run: () => openChat(person.id) }],
})

const list = ctx.ui.mountMessageList?.(listEl, {          // listEl 要有高度：flex: 1; min-height: 0
  items: messages.map((m) => ({
    id: m.id, side: m.mine ? 'right' : 'left', at: m.at,
    author: { id: m.from.id, name: m.from.name, avatar: m.from.avatarUrl },
    text: m.text, foot: m.read ? T('已读', 'Read') : undefined,
    actions: [{ id: 'reply', icon: 'reply', label: T('回复', 'Reply') }],
  })),
  names: isGroup,
  onProfile: (m, anchor, from) => openCard(person(m.author.id), anchor, from, m.side === 'right'),
  onAction: (m, id) => { if (id === 'reply') reply(m.id) },
  onReady: () => { list.scroller.scrollTop = list.scroller.scrollHeight },
})
list?.patchItem(lastId, { foot: T('已读', 'Read') })      // 只重画这一条

const bar = ctx.ui.mountContactBar?.(barEl, { name: '发布会', icon: 'hash', status: { label: T('5 人', '5 people') },
  action: { icon: 'users', label: T('成员', 'Members'), run: toggleMembers } })
const rows = ctx.ui.mountConversationList?.(sideEl, { items: chats, selected: currentId, onOpen: open })
rows?.update({ selected: nextId })
return () => { for (const part of [list, bar, rows]) part?.dispose() }   // 视图的 cleanup
```

- 五个方法逐个判断有没有：旧版宿主、没有对话界面的宿主上不存在。形状写错当场抛 `TypeError`。返回的句柄都有 `update(patch)` 和 `dispose()`；`dispose()` 一返回，你的元素已经摘下来，句柄和留着的旧按钮都不再做事。所在的视图、对话框、弹出层、浮层关掉，同一个元素上又挂了别的，或插件停用时，宿主替你收。
- **头像地址**只画 `blob:`、`data:image/`（png、jpeg、gif、webp、avif、bmp）和 `https:`；别的当没有头像，画图标或首字。`https:` 的图由看的人的电脑直接去取，图床会知道他的网络地址；在意这一点就先下载，再给 `blob:`。
- 文字都是 `PluginText`，一律当文本画，不解析 HTML。图标用图标词表里的名字（例如 `hash`、`users`、`at-sign`、`square-user`、`reply`、`ellipsis`）。
- **消息列**：`items` 里可以放消息、`{ id, kind: 'note', text }`（居中灰字）和 `{ id, kind: 'block', content }`（整行归你）。时间行（隔 5 分钟以上一行，当天第一行带日子）和合并（`author.id` 相同、中间没隔东西）由宿主算。`text` 是纯文本；`before`、`content`、`below` 放你自己的元素，宿主只搬进去、摘下来；一个元素只能放一处。操作按钮要给了 `onAction` 才画：平时悬停浮在气泡边上，触屏上常驻在附件和小字下面。
- **一条消息几个气泡**：几个短段落想画成连着几句时，用 `bubbles: [{ text }, { content: el }]` 代替 `text` / `content`，一项一个气泡。`ctx.ui.splitChatText?.(原文)` 返回宿主自己私聊会拆成的那几段：空行分开；带代码、表格、标题、引用或公式的整段不拆。引用（`before`）放在第一个气泡里；操作、小字、头像、时间整条只画一次。
- `items` 每次整份重建也可以：宿主按 id 逐条比内容，只重画变了的那条。元素比的是同一个引用，没变时要传同一个。写成函数的文字每次更新都重新求值。
- `el` 要有确定的高度。宿主不替你滚动，用 `handle.scroller`，挂载时当场就有。`onReady` 之后，`update()` 和 `patchItem()` 返回时 DOM 已经是新的，可以接着量高度（在 React 的 effect 里调用时会晚一拍）。
- **资料卡**：同一时刻一张，宿主自己的卡也算在内。锚点从页面上消失就收起，`onClose` 在卡摘掉之后叫。开着时对同一个锚点再调一次就是收起，所以 `onProfile` 里每次直接调用即可。点了按钮卡会收起，`run` 返回 `false` 则留着。手机上是贴底抽屉。
- **会话行**按你给的顺序画。给了 `onContextMenu(id, at, anchor)` 才有行尾的「⋯」和右键，把 `at` 交给 `ctx.ui.contextMenu(at.x, at.y, entries)`。

## 按需展开原生主区伴随视图

`registerView` 可声明 `mainCompanions`。支持 `amadeus-editor` / `chat-panel`，key 以插件 id 加 `-` 开头，最多三项。视图挂载上下文的 `view.setCompanionsVisible?.(true)` 按需展开，`false` 将这些原生视图收进本视图的标签组，保留正文、聊天草稿和分栏尺寸；窄窗与手机使用原生标签。不会关闭或改写其它视图，不重建整个 Space。旧宿主缺少此方法，所以重要的阅读布局仍可保留在 Space 配方中。

```js
mainCompanions: [{ type: 'amadeus-editor', key: 'my-plugin-document', split: 'right' }]
```

本机宿主还可提供 `ctx.app.writeFileScoped`：在主进程文件锁内校验活动智库，切库后拒绝旧任务的写入；`create:true` 已有文件时返回 false、不会覆盖。普通写入返回 true；方法缺席时插件需要在每次异步边界核对智库，不得宣称获得了主进程范围保护。

```js
ctx.app.writeFileScoped?.(path, text, expectedRoot, {create:true})
```

`ctx.app.migrateWorkFolder?` 是本机一次升级迁移口，迁进插件的默认 `Plugins/<插件 ID>` 目录。插件负责 schema 和路径改写，宿主负责校验、独占复制、索引比对后提交及中断恢复；原目录保留作备份。请求里给升级 `id`、事先取得的 `expectedRoot`、作为 `source` 的旧库根目录或 `Plugins/<旧名称>`、默认的 `target`，可选的 `plan`：索引改写前后的确切文本（`before`/`after`）、源文件的文本改写（`path`、`before`、`after`）和引用到的非空 `requiredFiles`。不带 plan 时只查询 / 对账每个库的迁移日志。插件校验自己的 schema，两份都有数据时拒绝；宿主校验快照、拒绝符号链接和路径穿越、不覆盖地复制、核对哈希，再在共享文本锁下发布索引。已完成的日志不会把删掉的条目再导回来。手动设置目录时拒绝自动迁移；不支持的宿主（网页、手机、云端）缺席此方法，插件须保留明确的恢复入口。

默认目录使用稳定的英文插件 ID，不随显示名称或语言变化。外部 manifest 的 ID 必须匹配 `^[a-z0-9][a-z0-9-]{0,63}$`，新 ID 用英文词，已发布 ID 保持稳定。商店安装以不变的 `market-<UUID>` 为生效 ID，可能不同于 manifest ID 或历史安装目录别名；请调用 `workFolder()`，不要自行拼身份目录。未接入迁移的插件继续读取已有的显示名目录；接入者先检测两项 API，再通过 `workFolder({ preferId: true })` 取得新默认目录，校验自身数据后等待迁移完成。用户手动指定的目录优先。

2026-11-26 起工作文件夹只放插件替用户存的笔记（以及这些笔记嵌着的文件、用户要求存进智库的导出）；插件自己的索引、缓存、快照、草稿放 `ctx.storage`，库里已有的旧数据用 `ctx.storage.importFromVault` 复制出去，见上文「插件数据文件夹 `ctx.storage`」。`migrateWorkFolder` 只管把笔记搬进新的工作文件夹。

无 plan 的状态查询可核验上一版显示名目录的迁移日志；旧目标的写入计划仍被拒绝，手动偏好和智库 / 撤销检查照样生效。迁移前按原智库实际解析裸媒体链接，保留用户放在笔记旁边的附件的位置，而不是假定都在 `assets/` 下。

### 库外 PDF 文件视图（2026-10-29，功能分支）

文件类型写 `external: true` 并保留 `override: true`，即可在具备此接口的桌面宿主上接管系统「用 Forsion 打开」的库外 PDF；仍遵循「默认打开方式」。冷启动等插件首次装载后再分流。旧宿主和未声明 `external` 的插件继续使用内置预览。

`mount(el, file)` 的 `file.io` 仅在库外 PDF 上提供：`readBytes(path)` 读取当前 PDF 或同目录的 `.<文件名>.annot.json`，`writeBytes(path, bytes)` 只写该批注文件或 `.broken-<时间戳>` 恢复副本；源 PDF 只读。`saveCopy(name, bytes)` 打开原生另存为，返回保存名称，取消返回 `null`，拒绝覆盖原 PDF。`ctx.app` 的文件接口仍只接受库内路径；不要把绝对路径交给它们。原目录没有写权限时显示保存错误，不把失败当成已保存。

文件类型的清理函数可以返回 `Promise<void>`：普通关标签时宿主等最后一次保存完成再吊销 `file.io`；插件停用时仍立即吊销。多个标签读同一 PDF 时，不要永久保留已关闭标签的句柄。库外文件不导入库，不通过笔记写盘管线。

### Word / Excel / PowerPoint 文件（2026-12-19 起，桌面）

`.docx`、`.xlsx`、`.pptx` 不是内置类型，直接认领即可，不写 `override`：

```js
ctx.registerFileType({ id: 'docx', extensions: ['.docx'], external: true, mount })
```

认领后，智库里的这类文件点开进你的视图；没有插件认领时照旧交系统程序打开，文件树右键始终有「用系统程序打开」。设置 → 插件 → 已安装 →「默认打开方式」会列出这三种后缀（自动 / 不用插件 / 指定插件）：选「不用插件」时，智库里的文件交系统程序，库外的文件进内置预览。树上、标签页上的名字带着后缀（`报告.docx`），不随插件启停变化。

写 `external: true` 才接库外的这三种文件（系统「用 Forsion 打开」、聊天里的文件引用、Agent 工作台里的本机文件）。库外挂载时 `file.io` 只读：`readBytes(path)` 只读当前这个文件，超过宿主的体积上限（128 MB）会报错；`writeBytes` 一律拒绝，也没有 `saveCopy`。宿主不往 Office 原文件写任何东西，也不在旁边生成文件。

文件打不开（损坏、带宏、加密）时，给用户一个「用系统程序打开」按钮，调用 `mount(el, file)` 里的 `file.openWithSystem?.()`。它只打开当前这个文件，不接受路径参数；库内库外都只认 `.pdf` / `.docx` / `.xlsx` / `.pptx`（宿主按真实目标核对，认领别的后缀也打不开），智库里的文件还要求真实位置仍在智库内。系统接受了打开请求才返回 `true`，打不开或视图已关闭返回 `false`。只有桌面本机智库提供这个方法；网页、手机、桌面在线智库和旧宿主上没有，这时隐藏按钮：

```js
if (file.openWithSystem) button.onclick = () => file.openWithSystem().then((ok) => { if (!ok) showError() })
else button.hidden = true
```

库外闸门对所有后缀生效：库外只有 `.pdf` 和这三种能进插件视图，其他后缀（包括宏格式 `.docm` / `.xlsm` / `.pptm`、`.csv`）哪怕声明了 `external` 也进内置预览。没有这个接口的旧宿主上，库外 Office 文件始终进内置预览。

#### 写回原文档：条件提交（2026-12-19 起，桌面本机智库）

往智库里的原文档（`.docx` / `.xlsx` / `.pptx` 等你要原地写回的文件）写，用 `ctx.app.commitBytes`，不用 `writeBytes`。先用 `readVersioned` 读到字节、版本（内容的 sha256）和文档身份，提交时带上；宿主在「在线同步」下载时用的同一把按路径的锁里重读、比对，对不上就一个字节都不写：

```js
if (!ctx.app.commitBytes || !ctx.app.readVersioned) return showReadOnly()   // 网页 / 手机 / 旧宿主：只读
const r = await ctx.app.readVersioned(path)          // { ok, bytes, version, docId } | { ok:false, reason }
if (!r.ok) return showReadOnly(r.reason)             // missing / unreadable / no-vault / unsupported；读不了 ≠ 空文件
const out = await ctx.app.commitBytes(path, edited, { expected: r.version, docId: r.docId })   // 新建文件用 { expected: null }
if (out.ok) remember(out.version)
else if (out.reason === 'verify-failed') reload()    // 你的字节写进去了，但紧接着又被别人改了；out.current 是现在的版本
else if (out.reason === 'open-elsewhere') offerSaveAsCopy(out.lockFile)   // Word / Excel / PowerPoint / LibreOffice 正开着它
else rebaseOrAsk(out.current)                        // version-mismatch / not-same-document / vault-changed：什么都没写
```

- `ok: false` 时什么都没写，只有 `verify-failed`（带 `written: true`）例外；宿主不会把旧字节写回去（那等于盲写别人的版本），旧的那版在留底里。`version-mismatch` 不要拿同一份字节重试，重读后重新套用或问用户。带上 `docId`，别的库里、或被人换进来的同字节文件会回 `not-same-document`。
- 每次覆盖之前，宿主把被覆盖的那版留底（智库外，每份文档最多 20 份，单份文档总量超过 1 GB 时删最旧的但至少留 3 份，不按时间清；内容和最近一份相同不重复存），写前再比对一次，写完保留原文件权限并读回核对。`listVersions(path)` 列出（新的在前；条目里的 `path` 是当时的位置，不是恢复到哪），`readVersion(path, id)` 取回字节，损坏的留底会报错而不是交出去；恢复 = 取回后照常 `commitBytes`，当前那版又会被留底。留底失败时这次写直接失败，原文件不动。
- 一份文档有了身份（被 `readVersioned` / `commitBytes` / `documentId` 碰过）之后，`writeBytes` / `writeFile` 再覆盖它会被拒，只能走 `commitBytes`；没被认领过的文件照旧。
- `documentId(path)` 给这份文档一个稳定的身份：在 Forsion 里改名、移动（含挪整个文件夹）后不变；在访达里改名，内容没变时也跟得上；复制出来的文件是新身份；删掉后又在原处建出的另一份文件不继承（删除后 3 秒内在原处出现的除外，有的程序就是这样存盘的）。提案、审阅状态按它挂，不按路径挂。身份只在这台设备上，不随同步走；应用没开着时发生的改名认不出来。
- 这几个方法只在桌面本机智库上有；网页、手机、Unit 远程和旧宿主上没有；桌面打开在线智库时 `readVersioned` 回 `reason: 'unsupported'`，其余 reject。这时只读，不要退回 `writeBytes` 写原文件。插件停用后调用会 reject。符号链接不写。
- 外部改动：`watchFile(path, cb)` 也报这三种文件，包括 Word / Excel「临时文件 + 改名替换」式的存盘，以及这个路径上文件的出现和消失（回调里重读，`missing` 就是没了）。不比内容，你自己提交的那次至少来一次，可能早于 `commitBytes` 返回；用 `readVersioned` 的 `version` 和你提交的比，相同就不用重载。
- 宿主挡不住不拿这把锁的程序（Word、脚本、另一个同时开着这个库的 Forsion）恰好在比对和写入之间存盘；写前的第二次比对、`open-elsewhere` 和外部改动通知是对策。

### 按版本修改多维表

桌面、手机本机库和云端库都支持用 `ctx.app.mutateDb(path, fn)` 修改已有的 `.db`。传入库内相对路径。宿主在版本冲突后先重读再调用 `fn`，最多重试三次，连首次最多调用四次。请用纯函数，返回 `null` 可跳过写入。

操作中检测到切库或在线账号变化，宿主会停止并返回 `{ ok: false, error }`。如果首次读取时有 `tableId`，重读时标识改变或消失也会返回 `ok: false`，不再调用 `fn`。首次没有标识的旧表仍按路径重试。

写入抛错时也会返回 `{ ok: false, error }`。写入可能已经生效，宿主不会自动重试。请先重读核对，避免重复追加。遇到 `ok: false` 时不要用 `writeFile` 覆盖原表。

要包含界面里尚未保存的编辑，可用 `ctx.databases.mutate(path, fn)`。插件须在清单的 `capabilities` 中声明 `databases`，目标必须是已载入且可写的经典表。返回 `true` 只表示修改已进入保存队列，保存可能尚未完成。

### 个人日历（Desktop 2.13.6+）

同时声明 `databases` 与 `calendar` 的插件，在本机引擎提供个人日历时，会收到 `human://CALENDAR.db`。日历成员把它排第一并隐藏旧智库镜像。把该不透明引用原样传给 `ctx.databases`、`ctx.ui.mountRecord` 和用于表结构/名称的 `ctx.app.mutateDb`，不要交给文件系统读写 API。成员与日期/完成列映射由宿主管理，`setMember` / `removeMember` 返回 false；隐藏用 `setHidden`。只有 `databases` 能力的插件不可访问；无此来源的远程或移动宿主不列出。写入复用宿主 CAS 与冲突重放。

订阅日历时快照里的 `myCalendar` 说明个人日历读得怎样（2026-11-10 起的宿主才有；老宿主没有这个字段，按你原来的办法判断）：`ok` 是读到了（文件还没建也算，第一次写就会建）；`absent` 是宿主确认这里没有它（老引擎、老服务端，或在设备页上看别人的设备），按没有个人日历的老办法处理；`unknown` 是这次没读到（引擎没起、网络错、服务端报错、文件坏了），`loading` 是还在读。后两种时别因为成员里没有它就另建一张表顶替：读失败不等于没有，先提示稍后再试，用户输入的内容留着，宿主读到后会推一份新快照。不认识的值按 `unknown` 处理。

### 共享账号

桌面(装载了 Forsion Extend 时)、Unit 网页账号宿主与移动端都提供 `ctx.account`,同一份插件代码三端能跑。先判断能力存在，再使用 `status()`、`login()`、`logout()`、`request(path, init)` 与 `subscribe(listener)`。`request` 只访问账号 API，不接受其他源；宿主代发凭据并保留 FormData/Blob 文件上传。账号切换会取消旧请求并使旧响应体读取失败；插件仍须取消自己的延迟任务并清空旧账号界面。可选的 `saveDownload(blob, name)` 返回 `{ ok, cancelled?, error? }`：Android 保存到系统下载，iOS 弹系统面板让用户选位置，浏览器保存为下载文件。`cancelled: true`（此时 `ok` 为 `false`）是用户没存就关了面板，不要当错误提示。不要保存、导入或传递账号令牌。`login()` 返回不等于登录成功：桌面上用户关掉登录框也会正常返回，手机上登录框一打开就返回；被另一次登录、切换账号或退出顶掉时会抛错。账号真的变了由 `subscribe` 通知，到那时再用 `status()` 读新状态。

桌面的 `request` 走主进程代发,有几条限制:请求体只收 JSON 字符串(FormData 和 Blob 直接报错,大文件用预签名地址),响应体只有 JSON,自定义请求头不带过去,单次最长 120 秒,DELETE 不带请求体;`abort` 立刻拒绝,但已经发出的请求会跑完,结果丢弃。桌面的 `status()` 没有 `userId`。路径一律相对 `/api`。

### 账号权益

插件要用户有某项权益才能用时,在 manifest 写 `"requires": { "entitlement": "<name>" }`,数组写法照旧。插件照常激活,自己画引导页:`ctx.account.entitlements()` 回 `{ granted }`,`true` 是有,`false` 是服务端明确说没有,`null` 是不知道(离线、没登录、老服务端),别把 `null` 当成没有。没声明时回 `true`。真正的闸在服务端。`requires.plugins` 是 Unit 的包依赖,桌面和手机的前置继续写 `requiresPlugins`。商店标签写 `entitlement:<name>`,卡片上画成一枚标记,不挡安装。

### Space 的 Ribbon 落点和手机布局

`space.json` 写 `"ribbon": { "after": "<spaceId>" }`,图标第一次出现时排在那个 Space 后面,用户已经摆过的位置不动。写 `"mobile": { "listFirst": true }`,手机上先落左栏列表,点一项进主区;只有左栏确实是这种列表才写,缺省主区是第一层、左栏是抽屉。 主视图要接管原生顶栏时用 `ctx.ui.claimHeader?.({ title, back, onBack, toList: true })`:返回时壳把列表层滑出来(边缘手势跟手,中途放弃什么都不发生),列表露出来后才调 `onBack`;不带 `toList` 时系统返回和顶栏箭头都只跑 `onBack`,适合浮层。

## View 的布局协同

LCL 统一保留并排的 View。空间不足时滚动工作区内容，Ribbon、顶栏与状态栏保持固定。侧栏开合和分屏使用同一条尺寸过渡，不对整页淡入淡出，也不缩放文字。收起侧栏保留原挂载；显式关闭 View、停用插件或切换整份布局才清理它。

`ctx.registerView({ layout: { minWidth: 360, minHeight: 200 }, ... })` 可声明逻辑 CSS 像素下的最小尺寸。未声明也自动遵守引擎规则；主区默认 320 × 180、左栏 220 × 180、右栏 240 × 180、底栏 240 × 140。同组多个标签取最大的最小尺寸，切标签不会来回挤压相邻 View。

`mount(el, view)` 的 `view.getLayout?.()` 返回 `{ width, height, visible, compact, phase }`；`view.onLayout?.(callback)` 立即回送快照，并在尺寸、可见性或阶段变化时通知，返回取消订阅函数。`phase` 为 `transition` 或 `settled`，`compact` 表示内容宽度不足 480px。PDF、画布、终端等可在过渡中只更新轻量外框，等 `settled && visible` 再做昂贵的适配；不要因窗口变窄而重新挂载内容或重置缩放。宿主在 View 卸载时自动取消残留订阅。旧宿主没有这些方法，仍可用 `ResizeObserver`。

`view.setTitle?.(标题)`（2026-12-28 起）改这个视图自己那个标签页的标题，比如跟着正在看的对话走。收字符串、函数或 `{ zh, en }`，后两种切语言时重算；给 `null` 或空字退回注册时的 `title`。名字不随布局存，每次挂载都要自己叫一次；视图关掉时宿主会退回。浮在窗口里的卡片仍用注册时的标题。

`preferredWidth` / `preferredHeight` 可选：新建分屏时作为初始分配权重，侧栏尚未被用户调整时作为展开尺寸；用户保存的比例和侧栏尺寸优先。


### 文件视图的临时面板

`registerFileType` 的 `mount(el, file)` 可探测 `file.extendView`，按 `view.extendView` 的同一契约打开临时面板。例如 `file.extendView?.open({ id: "ask", title: "Tangu", side: "right", mount(el) { /* ctx.tangu.mountChat(el) */ } })`。主区及独立文件窗口保留原文件，侧栏内的文件视图使用带返回按钮的覆盖面板。同一个 id 再次打开保留内容；关闭文件、导航或停用插件会关闭面板并吊销旧控制器。旧宿主缺少该字段时，不要用主区跳转代替上下文提问。


## Agent 读取设置与设置页锚点

使用 [`ctx.registerAgentSettings`](plugin-agent-settings.md) 显式开放当前生效值。UI/引擎同契约，密钥只给配置状态。

云端设置页可接收 `mount(el, { anchor })` 的可选第二参数；`forsion/fx:<pluginId>:<pageId>#<anchor>` 深链传入锚点。页面加载完成后自行滚动/聚焦对应区域，普通打开不抢焦点。旧 mount(el) 不受影响。

### 笔记阅读渲染器

通过 `ctx.registerNoteRenderer` 热替换只读阅读表面，宿主继续持有文档与保存流程。完整契约、失败回退与生命周期见[笔记阅读渲染器](./note-renderers.md)。

### 笔记里公式源码的样式钩子（2026-11-15 起）

光标所在的那个公式（行内 `$…$` 与块公式 `$$…$$`，单行多行都算）露出源码时，宿主给整段源码（含 `$`）加上 `math-source` 类，
观感照 Obsidian：等宽、斜体、行内代码字号。源码再按种类加 token 类：`math-source-dollar`（`$` / `$$`）、`math-source-command`
（`\frac` 这类命令和 `\{` 这类转义符号）、`math-source-script`（`_ ^ &`）、`math-source-letter`、`math-source-number`、
`math-source-bracket`（`( ) [ ] { }`）；空格、运算符和 `%` 注释保持正文色。光标不在公式里、渲染结果和预览都不带这些类。

- **类是并在同一个 span 上的**，不是外层容器：选择器写 `.math-source.math-source-bracket`，别写 `.math-source .math-source-bracket`。
- **宿主的 token 颜色权重为 0**（选择器包在 `:where()` 里），插件给括号、`$`、占位加的类用一条普通类选择器就能盖过，不用拼权重、
  也不用管样式表先后。颜色取自宿主的 `--math-src-*` 变量，跟着明暗走；插件自己的颜色也请按明暗各给一份。
- 选区盖住的字不带 token 类（原生选区色优先），`math-source` 照样在，字体不会跳。
- `math-source-delimiter` 是旧总类（`$`、括号、`_ ^`），保留兼容，宿主不再用它上色。
- **选区落在公式里**（两头都在 `$` 之间，比如 Tab 选中一个占位）：预览照常（行内是行上方的浮层，▶ 标在选区末端；块公式在源码下方），
  格式浮条不出，挂在浮条「⋯ → 插件」里的选区动作也就不在这里出现。选区跨出公式、或连 `$` 选中整个公式，照旧出浮条、不出预览。

### 官方云端收件箱通道

首方锁定的 `forsion-extend` 可通过 `ctx.app.provideInboxChannel?.(channel)` 接入账号收件箱。
通道提供 `list(filter)`、`unreadCount()`、`patch(id, { read, archived })`、`readAll()`、`remove(id)` 与 `claim(id, client)`；
可选 `importLegacy(messages)` 仅接入有属主的桌面历史已读／归档状态，云端已有状态优先。
云端消息 ID 使用 `cloud:` 前缀；列表包含既有 `InboxMessage` 字段。未读响应可带 `revision` 和 `latestCreatedAt`，
即使未读数没变，领取、归档等变更也能触发刷新。账号凭据留在 Extend 的账号适配层。
宿主将该渠道与本地引擎的 Agent／系统消息合并，隐藏重复的旧官方广播副本。
传入 `null` 撤回自己的通道；停用／重载时宿主同样撤回，切换账号时重新提供通道。旧宿主不提供此可选方法。

旧桌面收件箱没有逐条云账号归属；升级接入先将本设备旧状态绑定到当前已验证账号，之后切账号不再重复接入。旧手机缓存不自动接入。


### 划线条分离菜单与形状边角（2026-11-12）

桌面端的 `registerSelectionAction` 动作在 `output: 'none'` 时可以声明 `secondaryTitle: PluginText`。主按钮和箭头共用一个排序位置，移入 ⋯ 后仍可分别操作。此时 `run(cx)` 收到 `cx.trigger`，`secondary` 区分两个入口。可用 `ctx.ui.popover(trigger.anchor, opts)` 展开面板，监听 `trigger.signal` 的 abort 收起面板。操作完成后调用 `trigger.confirm(短标题, 提示文字)` 在原按钮上显示勾和短标题。切换选区或收起按钮所在的菜单会清除反馈。旧宿主没有 `trigger`，按主操作处理。打开自己的设置页可用 `ctx.app.openPluginSettings?.()`，由宿主解析安装 ID。

`mountSelectionBar` 的工具可选 `menu: { title, open(sel, anchor) }`。主体仍执行 `run(sel)`；独立箭头执行 `menu.open` 并传入真实按钮元素，可直接用于 `ctx.ui.popover(anchor, ...)`，不要搜索宿主DOM取锚点。主体上按右箭头也打开菜单，Enter/Space可操作两颗按钮；菜单先消费Esc，之后Esc才关闭划线条。`title`由插件按当前语言提供。旧宿主忽略menu，因此保留可执行的主体动作或提供自己的菜单入口。菜单消费选区时须在打开时保存该选区数据；停用/卸载时通过dispose清理菜单，不对旧选区回写。

```js
{ id: 'underline', title: t('underline'), icon: 'underline',
  run: (sel) => underline(sel),
  menu: { title: t('colors'), open: (sel, anchor) => openColors(sel, anchor) } }
```

`mountBoard` / `handle.update` 可选 `roundness: 'sharp' | 'round'`，映射引擎下一笔的 `currentItemRoundness`。省略时保留原默认；此设置不改写scene中已有元素，插件要修改已有矩形须保留完整元素信息并显式更新scene。不要在加载旧scene时统一改圆角。

## 为多维表提供只读数据

在插件初始化时调用可选的 `ctx.registerDatabaseSource`。用户在组合视图的「管理数据源」里选择它。每个订阅都需要发布当前完整快照，后续变化时重新发布，并返回取消订阅函数。多个视图可以同时订阅。停用插件后宿主移除来源，保留视图中的引用。

```js
ctx.registerDatabaseSource?.({
  id: 'reading',
  title: '阅读计划',
  subscribe(publish) {
    publish([{ id: 'paper-1', title: '阅读论文', date: '2026-12-14', done: false }])
    return () => {}
  }
})
```

来源标识在插件内唯一，只含小写英文字母、数字和连字符。记录必须有稳定且唯一的字符串 `id` 和字符串 `title`，可提供本地日期或时间 `date`（YYYY-MM-DD 或 YYYY-MM-DDTHH:mm）和布尔值 `done`。无记录时发布空数组，无法读取时发布 `null`。只发布允许用户在当前工作区查看的内容。组合视图保存来源引用和布局，不保存快照。此接口不授予插件读取其他来源的权限。
