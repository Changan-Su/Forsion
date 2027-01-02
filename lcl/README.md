# LCL：Space、View 与可复用 UI 组件

Genesis 当前使用这份 LCL。`apps/Archived/Forsion-LCL` 是早期组合引擎，不能作为当前 API。

| 层 | 职责 | 公共入口 |
| --- | --- | --- |
| Space | 组织 View 的位置、默认布局与导航 | `@lcl/engine` 的 SpaceDefinition |
| View | 可在主区、侧栏、浮窗等宿主独立打开的功能面 | `@lcl/engine` 的 ViewDefinition / ViewProps |
| UI component | View 内可独立组合的输入、控制和内容表面 | `@lcl/components`；需要业务服务的组件由应用层提供公共入口 |

第三层统一称 **UI component / UI 组件**。早期 LCL 使用过 Block；Amadeus Block 现在专指文档内容与存储，Dashboard Card 是 View 的卡片宿主，都不替代这层组件契约。组件不创建 Leaf、不改变 Space，不隐式操作活动会话。

## 复用纪律

1. 写 View 前先查公共组件。已有能力缺少插槽时扩展公共组件，不复制 View 内的 JSX / CSS。
2. 无业务依赖的组件放 `lcl/components`，只从 `@lcl/components` 导出；模型目录等业务适配放应用层。LCL 不反向导入 desktop。
3. 状态与副作用归宿主：输入值、选择、禁用、提交回调明确传入。不要用活动 View / session 单例作为隐式目标。
4. 对插件开放采用现有 `ctx.ui` 的 DOM 挂载协议，返回 `update` / `focus` / `dispose`；插件拿不到宿主的 React 实例和组件，`@lcl/components` 不对外发包(走查续八 8.22 定 A):宿主零件一律经 `ctx.ui.*` / 带类型的 `ctx.ui.mount(name, el, props)` 挂进插件给的元素，插件只传数据；插件不打包宿主组件的替身(菜单、浮层、对话框、图标、i18n),自己的画面若用框架画，React 留给它自己那块，不 import 宿主内部路径。禁用、重载、setup 失败由宿主统一清理。挂载一律走 `mountHostReact`,它返回句柄 `{ render, dispose }`,所有权跟着句柄走:树挂在宿主自己加进 `el` 的一层里(`display:contents`),`dispose` 同步摘掉这一层,`el` 立刻归还插件;原地更新调句柄的 `render`;同一个 `el` 上一份没 dispose 就再挂,前一份被收掉、它的句柄此后无效。挂在树外面的资源收在 `mountHostReact` 的 `onDispose` 里;真正挂载要等动态 import 的入口,调用时先 `claimHostMount(el)`,落地时确认还归自己。
5. 公共接口变更必须同步类型、作者手册、真实消费者与生命周期测试。CSS 同源，并覆盖明暗、窄容器、输入法和菜单。

## 侧栏与主区宽度

主区里有大画布的 View 可以通过 `layoutCoordinator(api)?.onWidthTransition(leafId, prepare)` 订阅宽度变化。动画开始时，如果分组起止宽度都大于零且相差至少 1 个逻辑像素，可见的主区 View 会收到宽度差值。拖动左栏或右栏分隔线时收到 `null`。主区内部分隔线和底栏分隔线的拖动不会触发这项通知。`prepare` 返回的清理函数在结束、中断或退订时执行。

首次创建左右侧栏时，主区在动画开始前保留原宽度，避免把分组过程中的临时等分宽度传给 View。白板只预留位图宽度，工具栏和纸张位置跟随可见区域。在 `desktop` 运行 `npm run check:board-resize` 检查首次建栏、画布和落笔，运行 `npm run check:view-preferences` 检查多窗口的偏好同步。

## Surface

`@lcl/components` 导出 `Surface`。独立信息用 `<Surface type="card">`，长列表用 `<Surface type="group"><div>{rows}</div></Surface>`，普通平铺用 `list`。只有分组为内层容器的直接子元素加行间距和分隔线。层级参数 `elevation` 可选 `flat`、`low`、`raised`。卡片默认 low，其他默认 flat。前景菜单和提起的拖动项由引擎和宿主决定。插件通过 `ctx.ui.mountSurface` 使用同一实现，见 [组件文档](../docs/customization/ui-components.md)。

## Chat Box

- `@lcl/components`：`ChatBox`、`ChatBoxSurface`、`ChatBoxInput`、`ChatBoxToolbar`、`ChatBoxSubmit`。受控输入、伸缩、键盘提交与插槽；没有会话副作用。
- `desktop/frontend/src/components/chatbox`：接入共享 `ModelPill` 与宿主实时模型目录的 ChatBox、`useChatBoxSelection`。草稿选择局部保存，用户排序 / 隐藏偏好和模型思考档复用现有选择器。`ChatBoxEditor` 是带格式的输入（Milkdown 按档位组装 `inline` / `basic`，值是 Markdown），经 `ChatBox` 的 `input` 插槽替换文本框；同一套语法的读法 `parseInlineMarkdown` 在 `chatBoxMarkdown.ts`，插件经 `ctx.ui.parseInlineMarkdown` 拿到。
- `Composer2`：聊天会话编排器，组合上述基础组件并接入附件、引用、命令、语音、运行状态。首页复用该编排器；Coding 项目创建使用提示表单组件，在创建成功后显式移交模型与思考档。
- 插件：`ctx.ui.mountChatBox`；详见 [公共契约](../docs/customization/ui-components.md)。
- 桌面 / Web 卡内容宽 ≤480px 时，模型显示短名称与档位，模型 / 添加 / 模式入口展开不改变宽度；≤260px 时上下文与语音通过添加菜单访问。窄菜单用同层返回并保留完整模型名、审批说明和额度；原生手机沿用自身布局。`desktop` 的 `check:composernarrow` 与 `check:composernarrow:electron` 覆盖真实组件 / 构建后 ChatView。

## 长内容导航

前进/后退归每个主区 View。桌面/Web 桌面布局在每个主区分屏的标签栏提供一套箭头，绑定该组当前标签；`ViewHead`、`ViewModeSwitch` 与无头行插件均不在正文内追加导航。左栏折叠钮仍仅在最左上组。手机单栏布局保留原有活动 View 导航入口。历史按 Space 与稳定 leaf id 在本次运行内保留，关闭 View / 显式重置布局清理对应栈；不会写入文档。

`recordNav(leafId, key, restore, title?)` 的恢复回调返回真实 Promise，可接收 `NavRestoreContext`（`signal`、`isCurrent()`）。同 View 快速连续导航合并到最新目标，异步恢复按顺序结束；不同 View 不互相阻塞。异步读完、写入 View 状态之前须检查取消信号，不能在回调里 `void` 丢掉恢复 Promise。失败回滚历史索引并给出提示，旧 Space 的恢复结果不得写入新 Space。文件恢复保留全部用户参数；插件参数按 JSON 对象身份记录。台架：`desktop` 的 `npm run check:nav`，竞态负对照及回归：`lcl/engine/navStore.races.test.ts`。

Chat 的阅读位置按 Space / View / 会话 / 引擎分开记消息 ID、消息内偏移和是否跟随末尾。恢复旧消息时一次挂出完整消息序列，避免末尾分批渲染隐藏锚点；搜索、用户滚动、回到最新优先于未完成的恢复。新增计划与普通流式内容不强制拉走正在阅读旧消息的用户。构建后运行 `npm run check:chatscrollhold`，`CHAT_READING_SHOT` 可指定截图路径。

目录、搜索和画布定位使用 `@lcl/engine` 的 `scrollToElement`；它先在目标滚动容器派发内部 `SCROLL_TO_ELEMENT_EVENT`，再滚动并校正延迟布局。带自动跟随的宿主监听这个意图来暂停跟随，不能从 `scrollTop` 的变化猜测用户意图（`content-visibility` 与浏览器锚定也会改变位置）。恢复到底部前调用 `cancelScrollToElement`，避免旧跳转的校正覆盖新位置。此事件属于内置宿主协作，不改变插件 `ctx.ui.mountFloatingToc` 契约。

## 对象与动作(Objects)

同一个东西(Space、笔记……)在哪儿右键都该是同一份菜单。LCL 原来只按出口登记(Ribbon 图标、命令、视图),动作挂在出口上,离开就没了;现在按对象登记。

- `@lcl/engine` 的 `engine/objects.ts`:`registerObjectType`(它是谁:id 校验、名字图标缓存、怎么打开、执行前怎么核「还是那个」)、`registerObjectAction`(按类型登记一次;分组固定为 打开 → 编辑 → 整理 → 本处 → 分享 → 危险)、`executeAction`(唯一执行口:菜单弹出时冻结目标,执行前重验,确认后再验,防连点,失败交宿主上报)、`openObject`(= 点一下,窗口锁这类规矩写在类型里一次)、`setObjectHost`(宿主给能力 `caps`、确认框、失败上报)。`when` 只管列不列,不是授权。注册都返回 dispose,同 id 先到先得。
- `engine/objectMenu.tsx`:共用菜单渲染器 `openMenu` / `MenuSurface`(一份 `SheetMenu`,桌面画 `.ctx-menu`,Android 走原生半屏;行为照笔记树菜单:焦点进第一项、↑↓、Esc 还焦点、按外面关),对象接入 `useObjectMenu` / `bindObject` / `objectContextMenuHandler`。界面只给 `refs`、`place` 和本处项 `placeSections`;没有可列的项时不拦右键。
- `engine/objectFocus.ts`:焦点对象底座(按窗口 / View 范围、owner token 申领释放),第二期给命令面板与快捷键用。
- 宿主那半(Space、笔记的类型与动作)住应用层,装配期登记。新界面别再手写对象菜单。

## 划线条(Selection bar)

选中文字后浮出来的那一条,全应用一份。

- `@lcl/components`:`SelectionBar`(一行 = 本视图的工具 + 动作,中间一道竖线;「⋯」展开的面板往远离选区的一侧长,那一行不动)、`SelectionBarActions`(只要动作那几枚,给自己画工具行的宿主嵌进去)。纯展示:选区怎么来、条放哪儿、每个按钮做什么都由宿主给;外壳是宿主套的 `.ui-popover.selbar`(定位用 `@lcl/engine` 的 `OverlayAt`)。
- `desktop/frontend/src/components/selectionBar/ViewSelectionBar`:应用层。看一个元素里的 DOM 选区,接上「带去对话 / 翻译 / 朗读 / 插件动作」和结果卡;聊天直接用。动作表(插件动作的 scope / when、排法偏好、放哪 / 排序 / 划选后自动,2026-11-21)在 `desktop/frontend/src/selectionActions.ts`,翻成条上按钮的一份在同目录 `barModel.tsx`(笔记格式栏也从它取)。`SelectionBar` 的 `plugins`(竖线后、条上的插件动作)、⋯ 里每行的 `pin` 与顶上的 `moreNotice`、按钮的 `onContextMenu` / `pressed` 都是 11-21 加的;`SelectionBarMoreList` 是 ⋯ 面板的里子,自己画面板的宿主(笔记)嵌它。
- `SelectionBarAction.split` 在同一个位置画主按钮和副操作，两者各有真实锚点，条上和 ⋯ 内都可用。`selection` 改变或移除时释放锚点并清掉确认文字。
- 笔记:`InlineToolbar` 保留自己的工具行和下拉,把 `SelectionBarActions` 嵌在行首或行尾。
- 插件:`ctx.ui.mountSelectionBar`(自己的视图用上这一条)、`ctx.registerSelectionAction`(往「⋯」里加动作);详见 [公共契约](../docs/customization/ui-components.md)。
- 不做全局选区监听:每个视图自己接,没接的视图不出。新视图接入时别再另画一条。
- 摆位(LCL 表面规范 · 用途「工具条」,2026-11-08):条、结果卡、笔记格式栏**归属**是那段字所在的视图(owner),**画在**窗口层(`--z-menu`,portal 到 body:聊天区的 `container-type` 圈住 fixed 后代)。锚点是 `@lcl/engine` 的 `engine/textAnchor.ts` —— `rangeAnchor(owner, range)`(DOM 选区,记起止节点 + 偏移,不存活 Range:Dockview 摘下视图时活 Range 会塌缩)/ `rectAnchor(owner, getRect)`(调用方现量:笔记的 coordsAtPos、插件 `show({ getRect })`)/ `createTextAnchor`。交给 `OverlayAt` 的 `anchor`(配 `gap`、`keep`、`bounds`):滚动、窗口尺寸、界面缩放、owner 尺寸 / 内容变化时每帧现量重摆,不加动画;那段字看不见(滚出可见区、视图被摘下)打 `data-anchor-hidden` 只藏不收;那段字没了(owner 还在、节点不在了)才 `onLost` 收。`keep` 给钉住的那一截(`.selbar-row` / `.itb-row`),其余往远离锚点的一侧长(`data-grow`)。只在选区清空、点别处、Esc、执行动作时收;换 Space 视图卸载,一并收。回归:`desktop` → `npm run check:selectionbar`。

## 设置零件(Settings parts)

设置页、商店页那批小零件:分组面板、设置行、开关、按钮、输入框、分段、下拉、数值、额度条、步进器、代码 + 复制、半屏选择 / 确认、空 / 加载 / 出错。

- **暂在应用层**(第 2 条的例外,有意为之):`desktop/frontend/src/components/SettingsPrimitives`(面板 / 行 / 开关 / 状态)与 `components/SettingsPage`(整页描述的渲染与新零件)。它们本身不依赖业务,但 CSS 真源是 `base.css` 的 `.settings-*`,web / mobile 经 `@/` 复用同一份;搬进 `lcl/components` 要连样式一起拆,等第二批(卡片网格、表格)时再定。
- 排法归宿主:行上的 `data-fit`(`SettingsRow` 的 `fit`)声明窄屏怎么排 —— `inline` 紧凑控件留右、`wrap` 宽控件换行占满;没声明的旧行照旧一律换行。手机上「选了就执行」换成一枚按钮 + 半屏(`openNativeSheetMenu`,缺省 `mb-sheet`)。
- 宿主自己的设置页逐页换成整页描述(先换了「通知」);新写的设置类页面直接用 `SettingsPage`,不再手拼行。
- 插件:`ctx.ui.mountSettingsPage`(整页)、`ctx.ui.mountSettingsItem`(单件);详见 [公共契约](../docs/customization/ui-components.md)。

## 视图模式(View modes)

同一份东西换一种看法的胶囊,全应用一个摆法:视图头行(32px,在纸里、不随正文滚)最左。

- `@lcl/engine`:`useViewModes(leafId, spec)` 登记、`ViewModeSwitch`(给 `leafId` 画登记的那份;给 `spec` 当普通零件)、`ViewHead`(整条头行)、`installViewModeCommands()`(宿主装配期调一次:⌥⌘V 与命令面板「看法：X」)、`inSingleColumnShell()`。真身在 `engine/viewModes.tsx`,不在 components:手机顶栏(SingleColumnHost)也要画它;`@lcl/components` 只转出口。
- 窄宽按头行自己的宽度(container `lcl-viewhead`):< 480 只留图标,< 320 下拉。手机单列壳里视图不画,顶栏两颗胶囊中间画活动视图那份。
- 插件:`ctx.ui.setViewModes`;详见 [公共契约](../docs/customization/ui-components.md)。
- 标签栏不再给视图留空位(原 `useViewChromeSlot` 已删):视图的东西放视图自己的头行。

## 提示框、悬停卡与浮层退场(Motion base)

动效规矩见仓根 `DESIGN.md` §3「动效」;token 在 `desktop/frontend/src/styles/base.css :root`,LCL 样式只写同值兜底。

- `engine/hoverSurface.ts`:提示框 / 悬停卡的唯一真源(时序、接力、定位、键盘聚焦不做动画),Ribbon 浮签与侧栏行提示都走它。`@lcl/components` 出口:`tooltipProps`(React 摊 props)、`attachTooltip`(DOM)、`hideTooltip`、`useHoverCard`(React 内容的悬停卡;`longPress` 选项给手机:按住 0.5 秒出、松手收);事件委托版 `delegateTooltips` 留在引擎里给 Ribbon。插件:`ctx.ui.attachTooltip`。
- `engine/menuAnchor.tsx` 的 `useExitGhost`:条件渲染的浮层卸载时留一份 inert 替身放完退场再摘;`OverlayAt` 自带,命令面板 / ⌘P 接了。退不退由 base.css 那张名单决定(进场名单 == 退场名单,`check:motion` 钉着)。
- 方向性按压:按钮写 `data-press="back|forward|reload"`(engine.css)。
- 仪器:`npm run check:motion`(进 `npm test`;写死时长与不经 OverlayAt 的菜单走棘轮基线 `scripts/motion-baseline.json`)。
- `engine/dropIndicator.ts`:落点提示(拖动排序 / 拖入时的那根线、那圈「放进去」描边)的唯一真源。换落点 = 旧的原地淡出 90ms、新的在新位置淡入 130ms 并从近端展开;同一个落点只是坐标变了(自动滚动、重排)就直接跟。新代码用 `createDropIndicator()`(视口坐标,fixed 包含块与祖先 zoom 已补偿);已经自己画线的地方在定位前调 `dropRetarget(el, key)`、藏之前调 `dropHide(el)`(Amadeus 编辑器三根线、标签条竖线);每行自带伪元素线的列表用 `dropIndicator.css` 的 `--lcl-drop-enter` / `--lcl-drop-leave` / `--lcl-drop-fade`(写法见该文件顶注)。颜色一律 `--signal-line`。插件:`ctx.ui.dropIndicator`。自己量祖先、摆 `position: fixed` 浮层的地方,包含块判定一律用这里导出的 `createsFixedContainingBlock(cs)`(全仓只此一份;`container-type` 不算),别再各抄一份清单(11-02 编辑器那份多算了 container-type,落点线整条偏出一个 `.wb-view`)。入场只动 `opacity` 和独立的 `scale`,不碰 `transform`(各处靠内联 transform 定位)。方案页:仓根 `docs/ToBeImproved/落点过渡动效方案_2026-10-24/`(选 B 原地淡入)。**松手落位**(2026-10-25,借鉴 Comma 方案 2.5):`land(el, from, { with?, unclip? })` 让被拖的那一个从松手处(`releasePoint(dropEvent, dragGrab(el, dragstartEvent))`)滑进新位置,160ms(`--land-duration`,LCL 兜底 `--lcl-land`)× `--lcl-drop-ease`,阴影淡出,邻居不让位;FLIP 用内联 transform + `transition` 回 0,不写关键帧;缩放按 `currentCSSZoom` 补偿;减少动态效果直接到位。重渲要等(写盘 / 插件回调)用 `landWhenMoved(find, from)`:每次 DOM 有增删就问一次,等元素重新挂载或换了父节点 / 前一个兄弟才落。宿主调用处:Tangu 会话档项目组、插件列表行、内置待办视图换组(日历插件自带的待办视图不经这里);插件走 `ctx.ui.dropIndicator().land`。台架 `npm run check:dropland`,单测 `dropLand.test.ts`。

## 浮层与层级(Floats)

「浮」是层级属性,不是一种窗口(2026-11-07,LCL 表面规范方案 B 第一期,方案页在仓根 `docs/ToBeImproved/LCL表面规范方案_2026-11-07/`)。

- `engine/floatLayer.ts`:`openFloat({ scope, host?, space?, anchor?, role?, id?, label?, bare?, onAnchorChange? })` 是唯一入口,返回 `{ el, anchor, closed, move, close }`。作用域三档:`view`(挂在 `host` 里的一层)、`space`(`SpaceFloatLayer`,WorkspaceHost 与 SingleColumnHost 各放一份,在 `.shell-host` 的 isolation 封箱里、分隔条之上;切走那个 Space 就藏)、`window`(挂 body)。没有 Space 层的窗口里 `space` 退到窗口层。锚点六个;用途 `panel` 停在锚点、`notice` 同锚点叠放并 `role=status`。用途只管行为,不排 z 次序。
- 拖动:带 `data-float-drag` 的子元素是把手,松手吸到最近的锚点并用 `dropIndicator` 的 `land` 从松手处滑过去;给了 `id` 的锚点记在 localStorage(`lcl.float.anchor.<id>`,读失败 = 不知道)。入场退场走统一动效 `data-motion="toast"` + `removeOverlayWithExit`。
- z 只有一张表:`desktop/frontend/src/styles/base.css :root` 的 `--z-view-float / --z-space-float / --z-window-float / --z-menu / --z-hint / --z-dialog / --z-palette`(值等于原来的梯子),LCL 样式只写同值兜底。新写的字面 z-index 被 `npm run check:zindex` 的棘轮挡住(基线 `scripts/zindex-baseline.json`,进 `npm test`)。
- 插件:`ctx.ui.float`;详见 [公共契约](../docs/customization/ui-components.md)「浮层」。宿主自己的第一个用户:蓬洲云传输卡(Extend,Space 作用域)。
- 上手提示不是浮层:宿主自己的一次性提示(如通话键首次提示)走 `guideTips.ts` 的 `registerHostTip`,和插件提示同一套节奏。
- Mini 多开(第二期)在主进程;桌面级浮层(第四期,`desktop/electron/desktopFloat.ts`)只给宿主。

## 链接预览和打开方式

`workspace.open({ type, params }, { event })` 让链接跟随用户的「先预览链接」偏好，默认在当前工作台的可编辑浮层中显示已注册的主视图。`event` 传点击事件，⌘／Ctrl 点击优先开新标签。插件通过 `ctx.workspace.open({ view, params }, options)` 使用同一入口。

`mode` 可以直接指定 `preview`、`current`、`newTab`、`split` 或 `newWindow`。它和底层布局参数 `layer`、`form`、`dock` 互斥。只有支持 `main` 的视图能预览。单栏不分屏，网页和手机没有独立窗口。点名不可用的位置时返回 `ok: false`。没有指定去向时沿用宿主回落规则。

预览工具栏的「新标签页」会保留发起预览的标签，在同一分栏打开并激活预览中的内容。桌面应用内可按 `⌘/Ctrl + T`，网页端保留浏览器的快捷键。单栏布局沿用标签切换器的规则。

`SpaceFloatLayer` 统一挂载 `LinkPreview`，同一窗口内复用一个临时历史栈，切换 Space 时清理，布局存档不记录。内容复用注册工厂，正常用 `leaf.setParams` 更新参数。需要在离开时确认保存的编辑器可注册 `leaf.preview.beforeLeave`，拒绝时保留当前预览。

在 `desktop` 构建后运行 `npm run e2e:linkpreview`，可验证笔记预览里拖选的文字、高亮是否覆盖选中的各行，以及切换预览时高亮是否清除。

## 统一打开入口 `workspace.open`(第三期,2026-11-08)

`engine/workspaceOpen.ts`:`workspace.open({ type, params }, { layer, form, key?, title? })`,位置(`layer`)和样子(`form`)分开写。
- `{ dock: 'main' | 'left' | 'right' | 'bottom' }` → `useWorkspace.openView`(样子由位置定,左右 = `side`)。
- `{ float: 'desktop', pin? }` → 壳层接缝 `setDesktopOpener({ mini, panel })`(桌面 = `window.tangu.openMini` / `openFloatingPanel`,网页只有 panel;接线在 `desktop/frontend/src/workspaceOpenHost.ts`,用的时候现装)。没接上 = 降级:Mini → 窗口作用域(手机 = 半屏抽屉),main → 停靠主区。
- `{ float: 'view' | 'space' | 'window', anchor?, host? }` → `openFloat` 开一块浮层,`FloatViews.tsx`(随 `SpaceFloatLayer` 挂)用合成 leaf 把 View 经 portal 渲染进去:卡头(标题、在主面板显示、关闭)+ View。不进布局、不进 singleton 计数,View 类型反注册就收;同 View + key 再开 = 同一张卡换参数。没挂 FloatViews 的窗口(Mini、Floating Panel)回 `unavailable`。
- `ViewDefinition.forms`(`{ main?, side?, bottom?, mini?: true | { view } }`)声明能用的样子;**不写 = 全都行**。回落规则全在纯函数 `planOpen` 与文件头注里,单测 `desktop/frontend/src/workspaceOpen.test.ts`;Mini 样子的紧凑视图取法:`forms.mini.view` → 某个 Space 的 `mini.mainView` 是它就走那个 Space → 视图本身(紧凑视图只认同一个主人:插件视图不落到别的插件的紧凑视图上)。
- 旧入口一个不删:插件 `ctx.openView` / `openMiniPanel` / `openFloatingPanel` 内部转到这里;插件新入口 `ctx.workspace.open`。真 Electron 台架 `desktop` → `npm run check:workspaceopen`。
- 置顶:Mini 缺省置顶、`pin: false` 不置顶(主进程 `MiniEntry.pinned`;不置顶的不贴边折叠);Floating Panel 缺省不置顶、`pin: true` 置顶。
- 位置记忆(§7):Space 作用域的卡跟 Space 布局一起存 —— 信封可选键 `floats`(`layoutPersist.PersistedFloat`,不升版本,坏条目逐条丢),
  经 `floatPersistSeam` 两头接(dockviewStore 存 / 换布局时 collect / restore,用户「恢复默认布局」clear;workspaceOpen 的卡开 / 关 / 拖 / 改参数请存)。
  视图没注册或浮层宿主没挂上的先挂起、存布局照带(读不到 ≠ 没有)。布局里记的锚点盖过本机记忆;本机记忆按 Space + View + key。
  View 作用域不写进宿主 View 参数(改参数会让宿主整个重渲染),窗口作用域不跨重启;Mini 位置按实体键落 `userData/mini-windows.json`(读失败不回写)。

## English contract

File reading state in Genesis is stored locally by vault, path and view kind in
`desktop/frontend/src/amadeus/lib/fileViewMemory.ts`, separately from document content.
After changing file-view mount/restoration behavior, build Desktop and run
`npm run check:fileviewmemory` (isolated Electron: Space switches, reload, drawing zoom/pan,
Markdown scroll, image size/pan, PDF page/zoom across pane widths, media position/rate).

Compact desktop/Web Chat Boxes keep trigger widths stable and show a short model/effort label. At a content width of 260px or less, Context/quota and voice remain available in Add. Compact submenus replace their parent, support keyboard entry/return, and keep full model names in the picker and accessible label. Native phone layouts retain their existing presentation. Regression commands: `desktop` → `check:composernarrow` and, after a build, `check:composernarrow:electron`.

`OverlayAt` and `useClampedMenu` accept an optional DOM `boundary`. Portalled menus are clamped to its intersection with the viewport, with width/height caps and the existing cumulative zoom compensation. Callers provide scrolling on constrained surfaces. Omit it to retain viewport placement. Resize and scroll observers are removed on unmount.

`followAnchor(el, anchor, { prefer, alignEnd, gap, margin })` is the imperative counterpart for overlays React does not own (native `popover`, `ctx.ui.popover`, imperative DOM): it keeps `el` attached to `anchor` and re-places it whenever its size changes (content that renders after the toggle, async lists), on resize, UI zoom and scroll. It flips to the other side when the preferred one is too short and, when neither side fits, caps `max-height` to the roomier side (the overlay scrolls), never raising the overlay's own CSS cap. The pure part is `fitAnchored`. Do not measure an overlay once after opening it: the content is usually not rendered yet, so it always "fits below" and falls off the window from an anchor at the bottom. `overlayPlacement.guard.test.ts` ratchets raw `innerHeight` / `showPopover(` use outside `menuAnchor.tsx`. Regression: `desktop` → `npm run check:followanchor` (real Chromium, zoom 1 and 1.1; `FOLLOW_ANCHOR_NEG=1` swaps in the measure-once version and must fail).

`engine/lineSelection.ts` provides opt-in `mountLineSelection(root, options)`. It paints continuous visual-line bands outside the content DOM while preserving native Selection, focus and clipboard behavior. Chat and watched plugin readers mount it through ViewSelectionBar; Markdown editors also supply composition suspension and pending AI ranges. Dispose the handle with its owning view. Custom selection layers and coarse pointers keep native paint. Regression: `desktop` → `npm run check:selectionlines` at 100% and 110% zoom after a fresh build.

After building `desktop`, run `npm run e2e:linkpreview` to verify the selected text in a note preview, the highlight over each selected line and its removal on navigation.

Objects: `engine/objects.ts` registers object types (identity, cached info, open, execution-time verify) and per-type actions; every action runs through `executeAction` (targets frozen when the menu opens, re-verified before and after confirmation, double-run guarded, failures reported by the host). `engine/objectMenu.tsx` is the shared menu renderer (`openMenu`, web `.ctx-menu` or the Android native sheet) plus `useObjectMenu` / `bindObject`; surfaces pass only `refs`, `place` and place-specific sections. `when` decides listing, not authorization.

Floats are a layer attribute (`engine/floatLayer.ts`, `openFloat`): scope `view` (inside a host element), `space` (over the whole Space, inside `.shell-host` isolation, hidden while another Space is open; `SpaceFloatLayer` in WorkspaceHost and SingleColumnHost) or `window` (body); six anchors; role `panel` or `notice` (stacked, `role=status`). Roles govern behaviour, not stacking. Stacking comes from one token table in `base.css :root` (`--z-view-float` … `--z-palette`); `npm run check:zindex` ratchets literal z-index values. Plugins use `ctx.ui.float`.

`engine/workspaceOpen.ts` is the single way to open a view: `workspace.open({ type, params }, { layer, form })` writes where (`{ dock }`, `{ float: 'desktop', pin? }`, `{ float: 'view' | 'space' | 'window' }`) apart from what it looks like (`main | side | bottom | mini`). Docking calls `openView`; the desktop layer goes through the shell seam `setDesktopOpener` (Mini / Floating Panel; web and phones fall back to an in-window card, a half-height sheet on phones); in-window layers render the view with a synthetic leaf in a float (`FloatViews.tsx`). `ViewDefinition.forms` declares supported looks (absent = all); the fallback rules live in the pure `planOpen`. Plugin `openView` / `openMiniPanel` / `openFloatingPanel` forward to it; plugins also get `ctx.workspace.open`. Space-scope cards are saved in the layout envelope (optional `floats`, via `floatPersistSeam`) and reopened when the layout is restored; unregistered views stay pending and are still saved. Mini windows are on top unless `pin: false`, and remember their bounds per entity in `userData/mini-windows.json`. Electron harness: `desktop` → `npm run check:workspaceopen`. `mode: 'preview'` opens the link preview card instead (`from` is the label in the card header). A view whose main-area form lives elsewhere sets `ViewDefinition.openInMain` to take over the card's current-page and new-tab actions; split and new-window still copy the view through `copyParams`.

Space owns layout; View owns a navigable feature; UI components compose the inside of a View. Amadeus document Blocks and Dashboard Cards have different responsibilities. Use `@lcl/components` for host-independent primitives and application adapters for services. Inputs and callbacks are explicit; a component must not implicitly target the active session. DOM plugins consume `ctx.ui` mounts, with lifecycle cleanup owned by the host. Settings parts (panels, rows, switches, buttons, inputs, meters, steppers, sheets) currently live in the application layer (`components/SettingsPrimitives`, `components/SettingsPage`) because their CSS source of truth is `base.css`; plugins reach them through `ctx.ui.mountSettingsPage` / `mountSettingsItem`. Keep types, documentation, consumers, and lifecycle coverage together when changing public APIs.

Main splits opened by file links or the split command preserve sidebar sizes and user split preferences. The coordinated workspace scrolls when it cannot fit their minimum sizes; legacy bare-Dockview adapters retain their previous constrained sizing behavior. Regression: build `desktop`, then run `npm run check:mainsplitwidth` under the repository's `devlock.cjs run --vehicle=e2e`; it clicks real Excalidraw/database links and checks geometry on every frame, saved widths, closing, and subsequent sidebar dragging in an isolated Electron profile. `desktop/frontend/src/mainSplitWidth.test.ts` uses real Dockview to cover narrow containers and overlapping split/sidebar-collapse operations.

Plugin native companions use the same host sizing guard when adding, folding or reopening Main groups. `npm run check:mainsplitwidth -- --extended` adds the built-in PDF reader, actual Better PDF / Notebook / Bluebird packages, a generic plugin file contribution, and public companion API operations; plugin checks run at 110% zoom. Set `SPLIT_PLUGIN_ROOT` to the package directory if it differs from `~/.forsion-dev/plugins`. Only package files are copied into the isolated profile; plugin user data is excluded. `pluginCompanions.geometry.test.ts` covers real Dockview widths, narrow containers and interleaved sidebar animations.

## Workspace coordination

`layoutCoordinator.ts` owns desktop/web split geometry. All docked Views remain side by side; the workspace viewport scrolls when their combined minimum size exceeds the window. Ribbon, chrome and status stay outside it. `ViewDefinition.layout` optionally declares minimum width/height in logical CSS pixels. Defaults apply to existing and future Views (main 320 × 180; left 220 × 180; right 240 × 180; bottom 240 × 140).

A single interruptible transaction uses `--collapse-duration` / `--collapse-ease`. It updates real Dockview group geometry and persistent content containers together, without fading or scaling content. Entering/leaving content keeps readable dimensions behind the moving boundary, including reversal; neighbouring Views reflow to their real sizes. Side toggles park live tabs; only explicit close/disposal or layout replacement destroys them. User split ratios are stored separately in the optional v4 `layoutRatios` field; viewport clamps never become user preferences. Sash gestures update only their own split branch.

Native Views can subscribe to `ViewProps.layout`; DOM plugins receive `view.getLayout()` / `view.onLayout()`. Check `visible` and `phase` before expensive fit/redraw work. The engine does not change document zoom or reading state on a resize. Subscription callbacks do not require rerendering the whole View. Unsubscribe when the owner closes.

The group header's New tab passes its `groupId`. Space `newPage(target)` callbacks should use `target.open(type, params)` after asynchronous creation: it captures the originating group and revalidates it at open time. Global commands fall back to the last focused main group. Old callbacks remain callable.

Validation: `cd desktop && npm run check:lcl-layout` mounts the real WorkspaceHost/Dockview in a browser; `vitest run ../lcl/engine/layoutCoordinator.test.ts ../lcl/engine/layoutGeometry.test.ts` covers native allocation and persistence. The stable content adapter targets Dockview 7.0.2's `dv-render-overlay` / content reference geometry; run the browser instrument when upgrading Dockview, especially at 110% / 125% zoom.

## 媒体会话

内置 View 从 `@lcl/engine` 使用 `mediaCapabilities` 与 `mediaForOwner`。应用启动时通过 `setMediaHost` 装配实现，未装配时查询返回空数组，获取客户端返回 null。使用每次挂载独有的所有者对象，`client.open(request, element)` 将一个会话交给显示元素，`client.release()` 关闭该所有者的全部会话。再次使用同一元素会先关闭旧会话。订阅时先收到当前状态，时间以毫秒计。能力查询只反映候选，解码和定位还要检查实际状态及可定位区间。

共享运行时和驱动见 `desktop/frontend/src/media`。内置文件引用沿用宿主已解析的资源 URL，不能持久化到布局或作为插件权限。笔记中的 HTTPS MP4、WebM 和 m3u8 嵌入在点击后加载。三类来源都需允许跨域读取，无需凭据且禁止重定向。远程 MP4 在支持 MediaSource 的环境优先按 1 MiB 读取。服务端需支持 Range，允许跨域并暴露 Content-Range。不支持重新分段的 MP4 可以回退到整文件预览。整文件预览和 WebM 限 64 MiB。HLS 使用按需载入的 hls.js 与平台媒体源，要求清单及子资源同源。没有可用驱动时保留原链接。普通插件没有驱动注册权。本阶段不提供插件 API 或跨设备历史。


在命令面板选择「打开媒体播放器」可在同一 View 打开本地文件或 HTTPS 视频。清晰度、音轨和字幕以会话状态的 `tracks` 为准。通过 `command({ type: 'select', kind, index })` 切换，`level` 的 -1 恢复自动，`subtitleTrack` 的 -1 关闭字幕。授权拒绝不切驱动。只有宿主提供了同源、带版本和到期时间的解析器时才允许续期，普通链接的 403 直接报告拒绝。

切 Space 时，独立播放器在内存短暂保留会话，最多 3 个，最长两分钟。移动到其他桌面窗口时先准备目标、暂停原播放，再允许目标继续。窗口之间的临时消息不进布局，布局中只包含一次性移交标识。Android 离开前台时暂停，返回后由用户继续。
