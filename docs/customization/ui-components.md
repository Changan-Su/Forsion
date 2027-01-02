---
title: 可复用界面组件
description: 在 View 与插件中复用 Chat Box，明确草稿、模型选择与提交的归属。
---
# 可复用界面组件

Space 组织布局，View 是可独立打开的功能面，UI component 是 View 内可组合的部件。此处不使用 Amadeus 的文档 Block 或仪表盘 Card 作为组件名称。工程分层及维护规则见 [LCL](../../lcl/README.md)。

Chat Box 的卡面、输入、操作栏和提交按钮由 `@lcl/components` 维护。聊天与首页通过 `Composer2` 接会话行为；Coding 的新建项目通过 `components/chatbox` 接模型目录，并在创建完成后传递选定模型与思考档。项目详情与 Forsion 能力选择是宿主插槽。顺便问面板也用 `components/chatbox`，可选插槽 `leadingControls` 把附件「+」放在模型药丸前面；这个插槽只给内置宿主，插件的 `ctx.ui.mountChatBox` 仍不带附件。

## 插件使用

### 卡片与分组列表 · ctx.ui.mountSurface

在开发者模式下打开「设置 → 开发者选项 → 组件中心」，试用组件、切换配色、查看动效并复制代码。预览区不写入外观偏好。旧宿主需要先检查接口是否存在。

传入空挂载点和一个未挂到页面上的 HTML 元素 `content`。单条内容用 `card`，默认半浮。长列表用一个 `group`，把每行作为 `content` 的直接子元素。只需平铺时用 `list`，默认透明。后两者默认贴底。可选的 `elevation` 为 `flat`、`low` 或 `raised`。用户的扁平设置优先。

```js
function mountRows(ctx, root, labels) {
  const content = document.createElement('div')
  for (const label of labels) {
    const row = document.createElement('div')
    row.textContent = label
    content.append(row)
  }
  if (!ctx.ui?.mountSurface) {
    root.append(content)
    return () => content.remove()
  }
  const surface = ctx.ui.mountSurface(root, { type: 'group', content })
  return () => surface.dispose()
}
```

用 `handle.update({ elevation: 'low' })` 调整层级，仍保留同一批行与事件。也可以传新的独立 `content` 替换内容。视图卸载时调用 `dispose()`，同时清理自己注册的监听器。插件停用或挂载点被替换时宿主会清理原容器。菜单、弹窗和拖放反馈继续用宿主接口，它们自行处理前景与提起时的阴影。

`ctx.ui?.mountChatBox` 可挂到插件自己的 View 中，不需要 React。当前支持文本输入、模型选择、思考档、键盘提交，以及工具栏、补全和插入文字三个插槽；附件、命令、审批和运行控制属于会话编排器，未接线的行为不显示。

要整块「新对话」输入区（附件、模式、项目栏、运行位置、语音、通话）时用 `ctx.tangu?.mountComposer`：宿主组件是 `desktop/frontend/src/views/newChatComposer.tsx` 的 `NewChatComposer`，主页的时钟卡也用它，发送一律由宿主建会话、切到 Tangu。

```js
ctx.registerView({
  id: 'prompt', title: 'Prompt',
  mount(el) {
    const zh = ctx.getLocale?.() === 'zh'
    const box = ctx.ui?.mountChatBox?.(el, {
      label: zh ? '描述需求' : 'Describe your request',
      placeholder: zh ? '输入要处理的内容…' : 'Describe what to work on…',
      submitLabel: zh ? '保存草稿' : 'Save draft',
      async onSubmit({ text, modelId, thinkingLevel }) {
        // The plugin owns what happens next. This example only saves a draft.
        await ctx.saveData?.({ text, modelId, thinkingLevel })
        return true
      },
    })
    if (!box) el.textContent = zh ? '请更新 Forsion 以使用共享输入框。' : 'Update Forsion to use the shared input.'
    return () => box?.dispose()
  },
})
```

类型真源：`desktop/shared/chatBox.ts`。

| API | 约定 |
| --- | --- |
| `value`, `modelId`, `thinkingLevel` | 初始草稿；通过 handle.update 可局部修改。未指定模型时使用宿主默认；`agentSlug` 可提供该 Agent 的初始默认。 |
| `label`, `placeholder`, `submitLabel`, `disabled` | 展示与可操作状态，插件负责双语；update 不重挂、不丢输入。 |
| `submitOn` | 默认 `modifier-enter`（⌘/Ctrl+Enter）；可设 `enter`。Shift+Enter 换行，输入法确认不会提交。 |
| `onChange(draft)` | 文本或模型选择变化时返回 `{ text, modelId, thinkingLevel }`。只通知本组件的宿主。 |
| `onSubmit(draft)` | 返回 true 清空已提交文本；false 或异常保留草稿。等待期间防重复提交；异常显示可重试提示。 |
| `update(patch)`, `focus()`, `dispose()` | 更新、聚焦、幂等卸载。卸载后的异步回调不再修改 UI；宿主在插件禁用、重载、setup 失败时统一回收。 |
| `modelPicker` | 默认 true。设为 `false` 时不画模型和思考档，也不解析默认模型。回调里 `modelId` 是你传的值（没传是 `''`），`thinkingLevel` 同理（没传是 `'medium'`）。 |
| `toolbar(el)` | 卡片底排左侧的插槽，排在模型药丸前面。把自己的 DOM 放进 `el`，可返回清理函数；清理函数在 dispose 时调用，update 传入另一个函数时也会先清理再重挂。两处抛错都由宿主记录，不影响输入框。 |
| `suggest` | `{ trigger, items(query), mention? }`，光标旁的宿主补全浮层，外观和键盘行为与笔记里的 `#` 补全一致。 |
| `insertText(text)` | handle 方法。在光标处插入，有选区时替换选区，并聚焦输入框。给「#」按钮、语音转写用，不会弹补全；用户接着打字才会弹。 |
| `mentions`, `onMention` | 2026-11-20 起。打开宿主自带的 `@` 面板（和笔记里的同一个）：`'date'` 日期、`'page'` 当前库的笔记。见下面「@ 面板」。 |
| `format` | 2026-11-21 起。`'inline'` / `'basic'`：输入框显示加粗、列表这些格式，值是 Markdown。见下面「格式 format」。 |

`toolbar` 的 `el` 在宿主挂载层里，不吃插件视图的基础样式，里面的按钮要写 class，比如 `.btn.sm`。

### 补全 suggest

`trigger` 是非空字符串；光标前紧挨「`trigger` + 查询」时触发，`trigger` 前面须是行首或空白，查询非空，字符集是字母、数字、`_`、`/`、`-`。`items` 可以返回数组或 Promise，每项是 `{ label, hint?, value }`，最多显示 8 项；空数组不显示浮层，reject 只关闭浮层。新一次输入会作废还没返回的结果。

@ 提到人这类用法传 `mention: true`：只打 `trigger` 就开（此时 `query` 是空串），`trigger` 紧跟中文也开，只有紧贴拉丁字母或数字时不开（邮箱不会触发）。旧宿主忽略这个选项，仍按上面的规则。

2026-11-02 起 `suggest` 也可以是一组，例如 `#` 标签一份、`[[` 关联一份（后者传 `mention: true`，紧跟中文也开）；光标前同时对上几个时，离光标最近的那个打开。输入框在窗口下半部分时浮层朝上开，放不下再翻到下面。更早的宿主只认单个对象。

传数组前先看 `ctx.ui.chatBoxCapabilities?.includes('suggestMany')`（2026-11-04 起；朝上开对应 `'suggestAbove'`）。没有这个字段的宿主一律当不支持。别拿 `insertText` 或别的接口当暗号：2.13.8-beta.3 有 `insertText`，却不收数组。

```js
const box = ctx.ui?.mountChatBox?.(el, {
  modelPicker: false,
  submitOn: 'enter',
  toolbar(slot) {
    const hash = slot.appendChild(document.createElement('button'))
    hash.className = 'btn sm'
    hash.textContent = '#'
    const onClick = () => box.insertText('#')
    hash.addEventListener('click', onClick)
    return () => hash.removeEventListener('click', onClick)
  },
  suggest: {
    trigger: '#',
    items: (query) => myTags(query).map((tag) => ({ label: `#${tag.name}`, hint: String(tag.count), value: `#${tag.name}` })),
  },
  onSubmit: ({ text }) => saveMemo(text),
})
```

↑↓ 移动，Enter 或 Tab 选中，Esc 关闭。选中后把「`trigger` + 查询」换成 `value` 加一个空格，这次 Enter 不会提交；浮层开着时 ⌘/Ctrl+Enter 同样是选中。只在用户打字时弹：把光标挪到已有的 `#标签` 后面不弹，输入法组字时不弹，组字结束后再判断。Esc 之后，同一个词继续打字不再弹。

这四项一起加入。旧宿主会忽略三个选项，也没有 `insertText`，所以用 handle 探测：`typeof box.insertText === 'function'`。之后加入、handle 看不出来的行为（数组形式的 `suggest`、浮层朝上、`@` 面板）列在 `ctx.ui.chatBoxCapabilities`。不支持时自己隐藏 `#` 按钮，或者接受模型药丸照常显示。

### @ 面板 mentions

`mentions: ['date', 'page']` 打开宿主自带的 `@` 面板，外观、键盘、分组标签都和笔记里的 `@` 一样：日期在上（今天、明天，或者接着打 `@11/28`、`@2200` 这类写法出对应日期），笔记在下。数组决定开哪几种，顺序固定是日期在前。

- 触发规则同笔记：`@` 前是行首、空白或中文时开，紧贴字母数字（邮箱）不开；查询在同一行、不含空白和方括号、最多 30 字；输入法组字时不弹；Esc 之后同一个 `@` 不再弹。和 `suggest` 不同，查询可以带 `/`、`:`、`.`。
- 选中后默认插入：日期 `@YYYY-MM-DD `（带时刻是 `@YYYY-MM-DDTHH:mm `，同笔记里的日期标记），笔记 `[[名字]] `（重名时插路径）。
- `onMention(m)` 在插入前调用：`m` 是 `{ kind: 'date', value }` 或 `{ kind: 'page', path, link }`。返回 `true` 表示你自己接手（比如把日期设成截止日），宿主只删掉打的 `@查询`、不插任何字；返回别的或抛错都照默认插入。必须同步返回。
- 面板里没有「提醒我」和「不设日期」：那是笔记行上的标记，Chat Box 的使用方没地方存。
- 打开 `mentions` 时，`suggest` 里触发符是 `@` 的那一项不再生效；`#`、`[[` 照旧。
- 先看 `ctx.ui.chatBoxCapabilities?.includes('mentions')`，旧宿主会忽略这两个选项。

```js
const caps = ctx.ui?.chatBoxCapabilities ?? []
const box = ctx.ui?.mountChatBox?.(el, {
  modelPicker: false,
  submitOn: 'enter',
  mentions: caps.includes('mentions') ? ['date', 'page'] : undefined,
  onMention(m) {
    if (m.kind === 'date') { setDue(m.value); return true } // 日期进截止日，不写进标题
  },
  onSubmit: ({ text }) => addTask(text),
})
```

### 格式 format

`format: 'inline'` 或 `'basic'` 把输入框换成能显示格式的编辑器（和笔记同一套写法和快捷键，删减过），`value`、`onChange`、`onSubmit` 里的文字都是 Markdown。不传就是原来的纯文本框，文字原样。

- `'inline'`：一行内的格式。加粗 `**x**`、斜体 `*x*`、删除线 `~~x~~`、行内代码 `` `x` ``、链接 `[x](url)`；快捷键 ⌘/Ctrl+B、I、E，⌘/Ctrl+Alt+X 删除线。只有一行：`submitOn: 'enter'` 时 Enter 提交，Shift+Enter 什么都不做，粘贴多行合成一行。适合标题、待办这类一行的东西。
- `'basic'`：`inline` 加上无序 / 有序 / 任务列表、引用、代码块，Shift+Enter 换行；列表和代码块里的 Enter 同笔记（列表续一项，代码块里换行）。
- 两档都没有标题、表格、标注、嵌入、图片、HTML 和裸网址自动成链接：`# 标题`、`![图](x.png)`、`https://…` 原样是字。
- 纯文字一字不差：`snake_case`、网址、`5*3`、`1. 买菜`、`# 不是标题` 存下来和打的一样，不会多出反斜杠；只有本来会变成格式的字才留一个 `\`（比如想要字面的 `**`）。所以没用格式的值，老读者（旧版本、Agent、直接读库）看到的和以前一样。值的首尾空白不保留（Markdown 本来不认）：选完补全后屏幕上的那个空格还在，`onChange` 的文字里没有。
- `#`、`[[`、`@` 补全和 `insertText` 照旧。`insertText` 插的是字面文字，不按 Markdown 解析。
- 显示存下来的值用 `ctx.ui.parseInlineMarkdown(md)`：和输入框同一套语法，同步、不抛错，返回 `{ text, strong?, em?, strike?, code?, href?, wiki?, from, to }[]`。`[[名字|别名]]` 那段带 `wiki`（原文）、`text` 是显示名；`from` / `to` 是这段字在原文里的位置（不含定界符），自己再解析原文时（比如从标题里认日期）可以绕开带格式的段。读屏标签、悬停、通知、排序用纯文字：把每段的 `text` 连起来。`href` 打开前自己查协议。
- 先看 `ctx.ui.chatBoxCapabilities?.includes('format')`。旧宿主忽略 `format`，也没有 `parseInlineMarkdown`，输入框是纯文本框、写不出格式，存量的值照旧按纯文字显示就对。手机端暂时也不报 `'format'`、忽略这个选项（编辑器在手机输入法上还没验过），但有 `parseInlineMarkdown`，存下的值照样能按格式显示。
- 挂载时定好；`update({ format })` 会重建输入框（草稿保留，撤销历史清空）。

```js
const caps = ctx.ui?.chatBoxCapabilities ?? []
const formatted = caps.includes('format') && typeof ctx.ui?.parseInlineMarkdown === 'function'
const box = ctx.ui?.mountChatBox?.(el, {
  modelPicker: false,
  submitOn: 'enter',
  format: formatted ? 'inline' : undefined,
  onSubmit: ({ text }) => addTask(text), // text 是 Markdown，如 '**重要** 交周报'
})
// 显示：formatted ? ctx.ui.parseInlineMarkdown(title) 逐段画 : title 原样
```

模型目录与聊天共用，主模型只展示 LLM，遵守用户的排序和隐藏设置，不额外按品牌限制。选择停留在此组件，不修改全局默认或当前会话。提交回调拿到的是当次选择；插件必须将它们传给自己的业务流程，不能展示了选择却丢弃它。挂载和编辑不发起模型请求、不自动创建会话。旧宿主必须 feature-detect，不复制内部 CSS 伪装支持。

## Android 宿主展示

Android 的共享 `ModelPill` 可通过 `modelPickerHost` 接口使用 Kotlin / Jetpack Compose 半屏选择器。
插件继续调用 `ctx.ui.mountChatBox`，不用创建原生 View，也不用访问 Capacitor。
宿主将模型目录、已选值、双语标签和主题传给原生层，用户点击完成后才原子更新该输入框的模型和思考档。
取消与卸载不写回；宿主不可用时保留 Web 菜单。插件独立绘制的选择器不会自动获得该能力。

通用底单与顶栏同理：`@lcl/engine` 的 `presentNativeMenu` / `presentNativePrompt` / `presentNativeConfirm`
在 Android 上用 Compose 半屏底单展示菜单、输入与确认，其余平台返回 `{ handled: false }`，由调用方继续渲染 Web UI。
共享原语已接入：`ContextMenu`、`askString`、无 children 的 `ConfirmDialog` 在 Android 上自动走原生底单，插件经这些原语即可获得。
顶栏由外壳通过 `setNativeChromeShell` 推送；全屏层用 `useNativeChromeClaim({ mode: 'hidden' })` 临时收起，
自带返回语义的页面（如设置）用 `mode: 'page'`。

```js
{ mode: 'page', title, back, onBack, close?, onClose? }
```

Space 切换在 Android 上是原生底部导航栏（宿主声明 `spaces: true`）：插件注册的 Space 自动出现在里面，图标取 `SpaceDefinition.icon`，不需要额外接线。
有左栏的 Space 在 Android 上是两级导航：进来先看左栏（全屏列表），点条目进主区，返回回到列表。左栏不是这种列表的 Space 在定义里写 `listFirst: false`，主区就是第一层、左栏仍是抽屉。左栏有几个视图时列表上方有一个切换下拉；头一个视图自己就给了其余几个的入口的 Space 写 `soleList: true`，列表层只画头一个、不出下拉（只换画哪一个，不关视图、不改存下的布局）。
视图可以往这条原生顶栏上加两样东西：`useNativeChromeExtras` —— 右胶囊里的搜索钮、标题的第二段（给了 `run` 就可点）；不声明就没有，只有当前这一层的声明生效。

```js
useNativeChromeExtras({ where: 'list' | 'main', search?: { label, run }, title?: { sub, run? }, more?: [{ id, label, run, icon?, detail?, on?, danger?, section? }] })
```

`more` 是这一页自己的「⋯」菜单项（这条对话的置顶 / 重命名 / 归档这类）：`section` 相同的排在一节，`on` 画成勾选态。手机竖屏上「⋯」只装这一页的事 —— 视图没声明 `more`、也没有自己的命令组时，这一页就没有「⋯」这颗钮；平板横屏和抽屉形态不认 `more`。

视图要知道自己是不是正作为「列表层」整屏显示（好换成手机的摆法：一颗主按钮、左滑操作），用 `useListFirst()`；没有原生宿主时恒为 `false`。内置的那套手机列表件（分类胶囊、左滑一行、主按钮、下拉搜索）在应用层的 `components/phoneList`，目前不对插件开放。
自绘菜单想同时支持原生底单时，把条目写成一份 `SheetMenu`（文案 + `run` 回调），Web 渲染与原生底单共用：
点击触发用 `openNativeSheetMenu(build, { onFallback })`，状态驱动（右键 / 长按）用 `useNativeSheetMenu(open, build, onClose)`。
单列壳的「⋯」菜单除 ribbon 底部项外，还列出声明了 `Command.moreGroup = { id, title, when? }` 的命令（同组一节、节标题 = `title`）；
外置插件经 `ctx.registerCommand` 注册的命令由宿主自动按插件分节放进去（节标题 = 插件名），插件无需改代码。
手机竖屏（宿主画底部导航栏）上 ribbon 底部项不在「⋯」里：设置、明暗、命令面板在头像菜单，其余入口在 Dock「全部」半屏的「更多」一组（`lcl/engine/moreSheet.ts`）；命令组声明了 `when` 的只在它返回真时列出 —— 宿主给外置插件的那一组填的是「屏上是这个插件自己的 Space 或视图」。应用市场全屏页与设置同款走 `page` 模式。

此接口只改变交互的展示层，不改变插件安装、DOM View 或编辑器扩展机制。
移动端外部插件加载的支持情况需独立确认，详见 [Android 试点与验收](../../mobile/README.md)。

## API 文档的 Amadeus 编辑器

`ctx.ui?.mountMarkdownEditor` 挂载原生 Amadeus / Milkdown 编辑器，支持可视编辑、Markdown 源码和发布预览。正文完全由调用方保存，不读写活动智库、不修改当前笔记、不自动请求模型。句法沿用 CommonMark、GFM、CJK 强调、`![[视频链接]]` 与 Obsidian callout；折叠 callout 使用 `> [!note]- 标题`。

```js
ctx.ui?.mountMarkdownEditor(el, { value, label, readOnly, modes, vault, onChange })
```

`modes: false`（2026-10-12 起）不画顶上那排「Amadeus 编辑 / Markdown 源码 / 预览」切换按钮，只留可视编辑器，用在把编辑器放进自己的卡片、单元格或表单项里的场合；缺省三档都在。`update({ modes })` 可以随时开关，关掉的那一刻停在源码或预览档会回到可视编辑器。2.13.2 及更早的宿主不认这个字段、照样画那一排：要兼容它们，就在自己的样式里藏掉那一排当兜底，别的宿主节点不要选。

```css
.your-box .amx-publishing-editor > div:has(> button[aria-pressed]) { display: none !important }
```

`handle.getValue()` 同步取最新事务，保存前必须调用；`update({value})` 切换文档，`insertMarkdown(text)` 追加上传附件或嵌入，`focus()` 聚焦，`dispose()` 幂等清理。插件禁用/重载与主视图卸载也会收回挂载，旧句柄不能再改内容。旧宿主缺少此 API 时应明确要求升级，不能伪装成原生编辑器。不自动保存；编辑器和发布渲染共用同一套 Amadeus Markdown 语义。

`vault: true`（2.13.8 起）让编辑器接上当前打开的笔记库：打 `[[` 补全笔记和文件名，点双链在视图旁边打开那篇笔记（⌘ / Ctrl 点击在新标签页），解析不到的双链显示成灰色。正文照旧归调用方保存，编辑器不往库里写东西；没打开库时双链就是普通文字。缺省关。老宿主不认这个字段，也没法单独检测它：它和下面的 `ctx.ui.mountMarkdown` 同一版到，有 `mountMarkdown` 就说明 `vault` 有效。

### 只读 Markdown ctx.ui.mountMarkdown（2.13.8 起）

```js
const md = ctx.ui?.mountMarkdown?.(el, { markdown })
md?.update({ markdown: next }); md?.dispose()
```

按聊天回答的画法渲染一段 Markdown：GFM、`$公式$` / `$$公式$$`、`[[双链]]`（在视图旁边打开当前库里那篇笔记，解析不到的显示成灰色）。段内单个换行就是换行，和 `mountMarkdownEditor` 写出来的一致。代码块有复制按钮，没有运行按钮；`![[嵌入]]` 只显示成链接，不展开。足够轻，列表里每行挂一个也行。和其它挂载一样，`dispose()` 之后 `el` 立刻归还插件，插件停用时宿主会收回。外层带 `.md-body`，要收紧段距就在自己的容器里覆盖。

### 插件 Chat Box 选择与总管交接 (2026-09-30)

`ctx.tangu.chatSelection === true` 时，`startChat` 接受来自原生 `ctx.ui.mountChatBox` 提交的可选 `modelId` 与 `thinkingLevel`。宿主先按实时模型目录和支持的思考档校验，再改界面；显式选择在 Agent 缺省之后、预填 / 发送之前生效。认不出的选择返回 `ok:false`，保留草稿以便重试。旧宿主没有这项能力：保留普通的提示词适配，不要展示一个选了也兑现不了的模型选择器。捆绑包归属、库相对的 `folder`、插件存活检查与发送门控都不变。

编辑器挂在桌面或跨源的后台宿主里时，可以传 `previewBaseUrl` 来解析相对路径的公开媒体。

### 插件视图里的原生对话 (2026-10-04)

`ctx.tangu?.mountChat` 把宿主的原生对话（输入框、模型与思考档、消息流、工具展示、审批）挂进插件自己的视图，固定在一条会话上。一个（插件，`folder`）对应一条会话：宿主记在本机，下次挂载接回同一条，用户删除或归档后新开。`folder` 是库相对路径，宿主在后端就绪后解析并钳在库内，作为会话的工作目录，Agent 生成的文件直接落进这个文件夹；给了 `folder` 却落不到本机路径时 `ready` 返回失败，不会悄悄退成沙箱对话（不给 `folder` 才是沙箱对话）。宿主永不替用户送出：句柄只提供 `ready`、`quote(text)`（挂成输入框上方的引用条）、`prefill(text)`（放进输入框草稿，回车由用户按）和 `dispose()`。插件禁用、重载时宿主统一卸载。旧宿主没有这个方法，退回 `startChat`。

```js
ctx.tangu?.mountChat?.(el, { agent, folder, title })
```

`mode` 把这条对话定死在本包自己的聊天模式上，`renew()` 原地另开一条，见 [聊天模式](chat-modes.md)。先看 `ctx.tangu.chatModeLock === true` 再传。

### 卸载之后容器归还插件 (2026-10-04)

`ctx.ui.mount*`、`ctx.tangu.mountChat`、`ctx.table.mount`、`ctx.dashboard.mount`、`ctx.app.mountBlocks` 与文件视图的 `mountNoteView` 都把宿主的界面挂进宿主自己加到 `el` 里的一层（`display:contents`，不出盒子，`el` 的高度与 flex 照旧作用在内容上）。`dispose()` 同步摘掉这一层，之后 `el` 立刻还给插件：清空它、放自己的内容、在同一个 `el` 上再挂都不用等。再挂的是一份新实例；只换数据或参数时用句柄的 `update()`。一个 `el` 同一时刻只有一份宿主界面：上一份没 dispose 就在同一个 `el` 上再挂，宿主先把上一份完整收掉（等同于 dispose，它的句柄此后不再生效），谁后调用谁留下。`mountFloatingToc` 例外：它叠在 `shell` 上，不占用 `shell`，不收掉也不被收掉。不要用 `el > .x` 或 `el.firstElementChild` 去取宿主渲染的节点。2.12.2 及更早的宿主没有这条保证，要兼容就把宿主内容挂进插件自己建的子节点，换内容时连子节点一起换掉。

### 给悬浮目录留沟 (2026-10-30)

`ctx.ui.mountFloatingToc` 的刻度住在滚动区左边一条沟里，宽度是 CSS 变量 `--lcl-ftoc-gutter`（36px）。正文左边的空白比这条沟窄时，你的内容要自己让开，否则刻度会压在字上。

宿主在你传的 `scrollContainer` 上打 `data-lcl-ftoc` 属性（值是 `side`）。滚动区窄到目录隐藏时属性会摘掉，这时不用让；属性和有没有标题无关，所以第二个标题出现时正文不会横跳。

```css
.my-article[data-lcl-ftoc] { padding-left: max(24px, var(--lcl-ftoc-gutter)); }
```

内容居中、两边本来就有空白时，只补差额，宽窗口下不会多缩进（`720px` 换成你的内容宽度）：

```css
.my-article[data-lcl-ftoc] > .column {
  padding-left: max(24px, calc(var(--lcl-ftoc-gutter) - max(0px, (100% - 720px) / 2)));
}
```

目录展开成列表后（悬停 120ms，或键盘聚焦）才有 `.lcl-ftoc-item` 行，收起时这些节点不在 DOM 里。这些类名不是公共接口，不要依赖。老宿主没有这个变量和属性，上面的写法不生效，不影响显示。

### 跟随宿主的外观开关 (2026-10-05)

设置 → 外观有三个可以逐项开关的开关（「宽松正文」「舒缓过渡」默认开，「外围淡出」默认关；哪个开着由用户定）：「外围淡出」（Ribbon 图标、未选中的标签、左侧栏文字平时退后，指针或键盘焦点进来恢复）、「宽松正文」（笔记与对话正文的行距、段距放宽）、「舒缓过渡」（切换视图的淡入、外围恢复慢一点）。插件不需要调用任何接口，按下面几条写样式就会跟着走：

- 文字与线性图标只用 `var(--text)`、`--text-light`、`--text-muted`、`--text-faint`，不写死颜色，也不自己叠 `opacity` 表示次要。左侧栏的淡出是宿主调淡这几个变量实现的；状态（未读、出错、进行中）用 `--accent-ink`、`--danger` 这类语义色，它们不淡。
- 左侧栏列表的选中行用 `aria-selected="true"` 或 `aria-current` 标出来（类名 `.active` / `.on` / `.is-on` 也认），宿主让它保持全亮。别把 `.on` 挂在包着整块面板的容器上，否则里面的内容都不会退后。`registerListSource` 的行由宿主画，不用处理。
- 整段阅读的正文用 `line-height: var(--reading-line-height, 1.6)` 和段间距 `var(--reading-paragraph-gap, 0.3em)`，兜底值是开关关着时的数。列表、表单、卡片、表格属于界面文字，不用这两个 token。`ctx.ui.mountMarkdownEditor`、`ctx.app.mountBlocks`、`ctx.tangu.mountChat` 挂出来的正文自动跟随。
- 视图根上不加自己的入场动画（宿主切主视图时已经淡入一次）；视图内的过渡用 `--duration-fast`、`--duration-base`、`--duration-slow`、`--ease-surface`，减少动态效果时留颜色和透明度，去掉位移、缩放和带延迟的动画。
- 这三个开关属于用户：不读写 `forsion_calm_*` 与 `<html data-calm-*>`，不做同类的私有开关。iframe 或 webview 里的页面拿不到宿主变量，不会跟着淡。

### 盖在自己内容上的白板层 (2026-10-10)

`ctx.ui?.mountBoard?.(el, opts)` 把宿主的白板引擎（和 `.excalidraw.md` 白板同一个，同样的七支笔）挂成一块透明、没有工具栏的层，盖在插件自己的内容上（PDF 页、图片、时间轴），用来手写和圈画。画出来的是白板元素：`scene.elements` 原样（JSON）保存、原样交回，能和真白板互相粘贴。

```js
const board = ctx.ui?.mountBoard?.(layerEl, {
  scene: { elements: saved },
  viewport: { scrollX, scrollY, zoom },   // 画布上的点落在 (点 + scroll) × zoom 处，相对 layerEl 左上角，CSS 像素
  tool: 'freedraw', pen: 'fountain', theme: 'light',
  onChange: (scene) => saveSoon(scene.elements),
  onWheel: (ev) => scroller.scrollBy(ev.deltaX, ev.deltaY),
})
scroller.addEventListener('scroll', () => board?.update({ viewport: currentViewport() }))
```

- 视口归调用方：这层自己不滚不缩，滚动容器或缩放变了就 `update({ viewport })`；滚轮和捏合事件原样交给 `onWheel`，不传就丢弃。
- 界面缩放（用户把界面调到 110% 之类）由宿主抵消：`viewport` 仍按 `el` 自己的 CSS 像素给；从 `getBoundingClientRect()` 换算时除以 `el.currentCSSZoom`。
- `tool` 取 `selection`、`freedraw`、`eraser`、`text`、`rectangle`、`ellipse`、`arrow`、`line`；`pen`（只对 `freedraw` 有意义）取 `default`、`finetip`、`fountain`、`marker`、`highlighter`、`thick-thin`、`thin-thick-thin`；`strokeColor`、`strokeWidth` 覆盖这支笔自带的颜色和粗细。
- `theme` 缺省跟随宿主明暗。底下的内容在深色模式下仍是浅色（PDF 页）时传 `'light'`，否则引擎会给笔迹反色。
- `onChange` 只在元素变了时触发（画完一笔、擦除、撤销），视口变化和调用方自己推进去的 `scene` 不触发；落笔途中每帧都会来，保存要自己攒。
- 句柄：`update(patch)`、`getScene()`（不含已删除的元素）、`undo()`、`redo()`、`dispose()`。`update({ scene })` 整份替换且不进撤销栈。这层不接管全局快捷键。
- 参数不对（缺 `scene.elements`，或 `viewport` 不是三个有限数且 `zoom > 0`）同步抛 `TypeError`。`dispose()` 幂等，之后 `el` 归还；插件禁用或重载时宿主统一卸载。
- 不在手写时用 `ctx.ui.boardToSvg` 出静态图，得到 `{ svg, x, y, width, height }`（空场景是 `null`）；`x`、`y`、`width`、`height` 是画布坐标里的包围盒，把 `svg` 放在 `(x + scrollX) × zoom`、宽 `width × zoom` 处即与白板层里的位置重合。

```js
await ctx.ui.boardToSvg({ elements }, { theme, padding })
```

- 旧宿主没有这两个方法：先特性探测，没有就不出手写入口，不要仿一个。

### 划线条 (2026-10-13)

选中一段文字之后浮出来的那一条,聊天、笔记和接入了的插件视图是同一条:当前视图自己的工具,加上每个视图都有的几样 —— 「问 Tangu」(把这段文字作为引用交给侧栏对话)、「翻译」(结果在选区下面的一张卡里)、「朗读」(2026-11-21 起,能配朗读模型的宿主才有),一道竖线后是放在条上的插件动作(最多 3 个),最后是「⋯」(其余的插件动作)。哪一块排在前面由用户在「设置 → 外观 → 划线菜单」里定,缺省是视图自己的工具在前。条上的按钮由 `@lcl/components` 的 `SelectionBar` / `SelectionBarActions` 维护;聊天和插件视图经应用层的 `components/selectionBar/ViewSelectionBar` 接选区与动作,笔记的格式工具栏把动作区嵌进自己那一行。

插件视图用 `ctx.ui?.mountSelectionBar?.(root, opts)` 接入,不接就什么都不出(宿主不做全局的选区监听):

```js
const bar = ctx.ui?.mountSelectionBar?.(el, {
  view: 'reader',                                   // 划线动作看到的视图 id 是 '<插件 id>:reader'
  tools: [
    { id: 'yellow', title: zh ? '高亮' : 'Highlight', color: '#ffd400', run: (sel) => { highlight(sel.text); getSelection()?.removeAllRanges() } },
    { id: 'note', title: zh ? '写批注' : 'Add a note', icon: 'annotate', run: (sel) => openNote(sel.text) },
  ],
  source: () => ({ title: doc.title, path: doc.vaultPath, page }),
})
if (!bar) drawOwnMenu(el)                           // 2.13.3 及更早的宿主:保留自己的菜单
```

- 缺省由宿主看 `root` 里的 DOM 选区:松开鼠标时出;选区收起、点到别处、按 Esc 时收。输入框和可编辑区里的选区不出。内容滚动、视图尺寸或界面缩放变了时,条和从它打开的结果卡跟着那段字走;那段字滚出可见区时先藏起来,回来再出现;视图被换到后台时选区没了、条随之收起,开着的结果卡藏起、切回来还在(2026-11-08 起;更早的宿主一滚就收)。
- 普通 DOM 阅读选区与聊天、笔记、翻译预览共用连续行带底色；公式按整体测量，保持原生拖选、键盘扩选和复制。绘制层在内容 DOM 外，滚动与缩放后重算，`dispose()` 清理；触屏、PDF 与代码编辑器的专用选区保留原生显示，`watch: false` 继续由插件自己绘制。
- 宿主看不到的内容(iframe、画布、自己定位的 PDF 文字层)传 `watch: false`,自己调 `bar.show({ text, rect })` 和 `bar.hide()`。`rect` 是选区外接矩形的视口像素(`range.getBoundingClientRect()` 原样给;界面缩放由宿主抵消,不要自己除)。
- 想让自己报的选区也跟着走,`show` 里再给一个 `getRect`(2026-11-08 起,可选):`bar.show({ text, rect, getRect: () => 那段字现在的外接矩形 })`。宿主在滚动、缩放、视图尺寸或内容变化的那一帧调它,按返回值摆条和结果卡;那段字不在屏上(滚走了、页还没渲染)就返回 `null`,条先藏起来,再返回矩形时回来。它要便宜、没有副作用,抛错按 `null` 算。不给 `getRect` 时宿主只知道 `rect`,视图滚动或尺寸变了要自己 `hide()`。旧宿主忽略这个字段。
- `tools` 是声明式的:一个图标钮(`icon` 取插件图标词表里的名字;为此加了 `highlight`、`underline`、`strikethrough`、`annotate`、`copy`、`cite`),或一个颜色点(`color`)。宿主只画按钮,做什么由 `run` 决定;工具用掉了选区就在 `run` 里清掉选区或调 `bar.hide()`。没有下拉,要更多界面就在 `run` 里开自己的。
- `ask` 接管「问 Tangu」点了之后做什么(比如带上页码),`false` 去掉这一格;不写就由宿主把文字和 `source` 交给侧栏对话(没有侧栏对话的宿主不画这一枚)。
- 条不往 `root` 里加任何东西,也不接管它(条浮在页面上方),和 `mountFloatingToc` 等别的挂载互不影响。句柄有 `show` / `hide` / `update(opts)` / `dispose()`;插件停用或重载时宿主统一收掉。

往条里加动作用 `ctx.registerSelectionAction`(列在「⋯ → 插件」)。不写 `scope` 时只在笔记里出现,和以前一样;`scope: 'all'` 出现在所有接入了的视图,`'own'` 只在这个插件自己的视图,数组点名视图(`'note'`、`'chat'`、`'<插件 id>:<视图 id>'`)。`when({ view, editable, length })` 返回真才列出,它拿不到选中的文字,文字在用户点了动作之后才经 `run(cx)` 交给插件。`run` 返回的 markdown 进宿主的结果卡:可编辑的笔记里是「替换 / 插入下方 / 复制 / 丢弃」,点了才写;别处只读(「复制 / 关闭」)。`output: 'none'` 表示插件自己处理结果,宿主不出卡。`cx.pagePath` 只在笔记里有。2.13.3 及更早的宿主忽略这些新字段:动作只在笔记里、列在「AI ▾ → 插件」。

2026-11-21 起又加了几样(都可选,旧宿主忽略):`placement: 'bar'` 要一个条上的位置(缺省 `'more'` 在 ⋯ 里)。这只是缺省:用户在 ⋯ 里每行右边的钉、条上按钮右键「收进 ⋯ / 管理划线菜单…」、「设置 → 外观 → 划线菜单」下面的管理表(条上 / ⋯ / 不显示、拖排序)里改的永远优先、记住。条上插件位最多 3 个,放不下的按装的先后进 ⋯,⋯ 顶上写「还有 N 个放不下 · 去管理」;核心插件和宿主那几样站在竖线前,不占插件位。`auto: true` 只声明**支持**划选后自动跑:开关在结果卡卡头(「划选后自动」)和管理表里,按动作记、缺省关,插件自己打不开;开了以后,鼠标划选停下 400ms(1–2000 字、输入框里不算)条和结果卡一起出,`run` 拿到 `cx.auto === true`,换一段划选在同一张卡里重跑并中止旧请求,同一段同一种语言这次会话里不重复请求;开了几个只跑排最前那个。手机和笔记里不自动跑。`card: { language, source, speak }` 让宿主在结果卡上画目标语言下拉(值经 `cx.language` 交给 `run`,初值按选区猜、之后记住这个动作上次选的)、原文(收成 3 行,点了展开)、原文 / 结果旁的小喇叭。`title` 收字符串、函数或 `{ zh, en }`,后两种跟着切语言;更早的宿主只收字符串,别的形状整个动作被丢掉,用 `minAppVersion` 挡。

### 工具岛 (2026-11-04)

「拿着一件工具干活」的视图(PDF 批注、白板一类)换工具的那颗胶囊。宿主管位置和皮:`root` 顶部居中,`root` 窄于 520px(Mini 卡片、手机、Pad 竖屏)停到底部居中;皮同 Mini 窗顶栏的胶囊(`--bg-card` + 细描边 + 胶囊圆角 + 卡片阴影,不做毛玻璃);当前工具底下是一枚滑过去的底块,按钮右下角的小字母是快捷键。按钮条由 `@lcl/components` 的 `ToolIsland` 维护,布局类在同目录的 `toolIsland.css`。

```js
const isle = ctx.ui?.mountToolIsland?.(pageArea, {
  tools: [
    { id: 'hand', icon: 'hand', title: zh ? '抓手' : 'Hand' }, 'separator',
    { id: 'select', icon: 'mouse-pointer-2', title: zh ? '选择' : 'Select', key: 'V' }, 'separator',
    { id: 'highlight', icon: 'highlighter', title: zh ? '高亮' : 'Highlight', key: 'H' },
    { id: 'ink', icon: 'pen-line', title: zh ? '手写' : 'Draw', key: 'P' },
  ],
  active: 'select',
  onPick: (id) => { setTool(id); isle.setActive(id); isle.showRow(id === 'highlight' || id === 'ink') },
  slots: { topRight: findButton, bottomLeft: zoomControls, bottomRight: pager },
})
if (!isle) drawOwnBar(pageArea)                     // 没有这个接口的旧宿主:保留自己的那条
else isle.row.append(colorDots)                     // 岛下那一排归插件画
```

- 选中是受控的:点按钮只调 `onPick`,宿主不自己换;切了工具就调 `setActive(id)`(按住空格临时抓手、松开回原工具也走它)。`key` 只画字母,按键由插件自己绑。
- `icon` 取插件图标词表里的名字;为此加了 `hand`、`mouse-pointer-2`、`highlighter`、`sticky-note`、`type`、`shapes`、`pen-line`、`eraser`(旧的 `highlight` / `annotate` 照旧可用)。`'separator'` 画一道分组竖线。
- `row`:岛下那一排(停底部时在岛上方),放当前工具要的东西 —— 色点、笔型、粗细。句柄一返回就能往里放;只放子元素,别换它的 class。`showRow(true/false)` 开合:进 180ms 减速、出 80ms 加速,减少动态效果时不位移。
- `slots`:四角(离边 12px)放插件自己的元素,宿主只包同一张胶囊皮、定好位置;`update({ slots })` 能换。停到底部时底边两角和岛挤在一条线上,窄的时候少放点。
- 点按钮不抢焦点(焦点留在视图里,视图的快捷键照样有人听);键盘用户 Tab 进来的焦点在 `setActive` / `update` 之后还在同一颗按钮上。
- 和 `mountFloatingToc` 一样是叠在 `root` 上的一层,不接管它(`root` 是 static 时挂载期间设成 `relative`,`dispose()` 还原),和别的挂载互不影响。内容顶上留出约 56px 给岛。`root` 传不滚动的那一层框(岛是 `root` 里的一层,传滚动容器它会跟着内容滚走);岛和四角上的指针事件会冒泡到 `root`,自己的拖动 / 落笔处理里跳过 `e.target.closest('.lcl-isle-layer')`。句柄有 `row` / `showRow` / `setActive` / `update(opts)` / `dispose()`;形状不对(没有 `tools` 数组、没有 `onPick`、`slots` 不是元素)同步抛 `TypeError`;插件停用或重载时宿主统一收掉。
- 白板(Excalidraw)自带的工具岛不换,位置本来就一样。

### 浮层 ctx.ui.float (2026-11-07,2.13.8 起)

「浮」是层级属性,不是一种窗口:一块东西浮起来时说清浮在谁之上(`scope`)、停在哪个角(`anchor`)、算什么用途(`role`),位置、层级、入场退场和拖动吸附归宿主。传输进度卡、导出完成的小条、录音时的计时胶囊都用它,别再自己写 `position: fixed` + 一个 z-index。

```js
const f = ctx.ui?.float?.({
  scope: 'space',              // 'view' | 'space' | 'window'
  anchor: 'bottom-end',        // 四角 + 'top-center' / 'bottom-center',缺省 bottom-end
  role: 'panel',               // 'panel'(缺省)| 'notice'
  id: 'transfers',             // 给了 id:用户拖到哪个角,本机记住
  label: zh ? '传输' : 'Transfers',
})
if (!f) drawOwnCard(viewRoot)  // 没有这个接口的旧宿主:保留自己画的
else { f.el.append(card); card.querySelector('.head').dataset.floatDrag = '' }
// 不要了:f.close()(淡出再摘);插件停用 / 重载时宿主统一收掉
```

- **作用域**:`'view'` 浮在你给的 `host` 里(通常是视图根,static 时设成 `relative`),视图没了它就没了;`'space'` 浮在整个 Space 的三栏之上(盖得住分隔条),用户切到别的 Space 时藏起来、回来原样出现,`space` 缺省 = 调用时所在的 Space;`'window'` 浮在整个窗口之上,切 Space 也留着。没有 Space 区的窗口(Mini、设置这类浮窗、拆出的视图窗)里 `'space'` 退到窗口层。能用小的就别用大的:只和一个视图有关的用 `'view'`。
- **用途**:`'panel'` 停在锚点,和别的面板重叠时后开的在上;`'notice'` 和同一层同一锚点的其他通知竖着叠放(间距 8px,第一条离角最近),读屏会念(`role="status"`)。内容一直在变的(进度数字)用 `'panel'`,免得读屏一直念。
- **皮**:缺省是宿主的卡面(`--bg-card`、圆角、细描边、卡片阴影);`bare: true` 不给皮,内容自己画。离边 12px;Space 层顶上让开标签栏(44px),底下让开状态栏和手机的底栏。
- **拖动**:`f.el` 里带 `data-float-drag` 的元素是把手(按在按钮、输入框上不算),拖过 4px 才开始,松手吸到最近的锚点、从松手处滑过去;给了 `id` 的记在本机(按插件 id 分开,读不到当没记过)。`onAnchorChange(anchor)` 告诉你换了角;`f.move(anchor)` 自己换。
- 浮层不抢焦点,也不自己关;`f.anchor` / `f.closed` 可读。入场退场走宿主的统一动效(`data-motion="toast"`),减少动态效果时不位移。
- 层级只有一张表(DESIGN §3「浮层与层级」):视图内浮层 < Space 浮层(在 Space 区那一层里,只比分隔条高)< 窗口浮层 < 菜单 / 弹出 < 上手提示 < 弹窗 < 命令面板。别写字面 z-index,要用就用 `var(--z-*)`。
- 形状不对(`scope` 不认识、`'view'` 没给挂在文档里的 `host`、`anchor` / `role` 不认识)同步抛 `TypeError`。插件已停用时返回一个什么都不做的句柄。
- 桌面级浮层(盖在别的应用之上的胶囊)只给宿主,插件这里没有 `'desktop'` 档,也别自己开系统窗口做。
- 链接指向注册视图时，用 `ctx.workspace.open(viewId, { event })` 把点击交给工作台。宿主提供可编辑预览、前进后退和打开方式。指定 `mode` 见[插件开发](./plugin-development.md)。
- 要浮起来的是你注册的**整个视图**(不是一块自己画的卡)时,用 `ctx.workspace.open(viewId, { layer: { float: 'space' } })`:同一套作用域与锚点,卡头和「在主面板显示」由宿主画,见[插件开发](./plugin-development.md)「统一打开入口」(2.13.8 起)。

### 设置零件 (2026-10-17)

设置页、商店页用的那批小零件（分组面板、设置行、开关、按钮、输入框、分段、下拉，以及新加的数值、额度条、步进器、代码 + 复制、半屏选择 / 确认、空 / 加载 / 出错）对插件开放。主接法是 `ctx.ui.mountSettingsPage(el, schema)`：插件交一份整页描述（有哪些组、每组有哪些项、值和回调），宿主按端去画；`ctx.ui.mountSettingsItem(el, item)` 一次挂一件，用来补位（例如放进 `custom` 块里）。宿主自己的「设置 → 通知」用的是同一份画法。类型真源：`desktop/shared/settingsPage.ts`；渲染在应用层的 `components/SettingsPage`。

```js
const zh = ctx.getLocale?.() === 'zh'
const page = ctx.ui?.mountSettingsPage?.(el, { groups: [
  { id: 'quota', icon: 'gauge', title: zh ? 'AI 额度' : 'AI quota', items: [
    { type: 'meters', id: 'm', meters: [{ label: zh ? '今日' : 'Today', value: 0.69 }] },
    { type: 'button', id: 'reset', title: zh ? '额度重置卡' : 'Reset card', buttons: [{ label: zh ? '使用一张' : 'Use one', onClick: useCard }] },
  ] },
  { id: 'bg', icon: 'clock', title: zh ? '后台额度' : 'Background quota', items: [
    { type: 'switch', id: 'fallback', title: zh ? '用完后改用 AI 额度继续' : 'Fall back to AI quota', value: true, onChange: save },
    { type: 'choice', id: 'convert', title: zh ? '从 AI 额度转入' : 'Convert from AI quota', button: zh ? '转入…' : 'Convert…',
      options: [{ value: '5', label: '5%' }, { value: '10', label: '10%' }, { value: '20', label: '20%' }], onPick: convert },
  ] },
] })
if (!page) drawOwnPage(el)
```

| 项 `type` | 画成 | 手机上（≤820 px） |
| --- | --- | --- |
| `switch` | 开关；回调返回的 promise 失败会弹回去 | 留在标题右边 |
| `value` | 只读数值（插件格式化好的字符串） | 留在右边 |
| `button` | `buttons: [...]`，`kind` 为 `primary` / `ghost`（缺省）/ `danger`，可带 `confirm` | 一枚留右；两枚以上换到下一行并占满 |
| `input` | 输入框，可带一枚按钮（`onClick(text)`） | 换到下一行并占满 |
| `segmented` | 切换设置的分段选择，画成和看法胶囊同一颗的胶囊；某一项给 `disabled: true` 只置灰这一格 | 放得下就照画分段 |
| `select` | 下拉 | 换到下一行并占满 |
| `choice` | 「选了就执行」：桌面一排按钮 | 一枚按钮（文字 = `button`）+ 半屏；Android 走原生半屏，网页手机壳走宿主半屏 |
| `stepper` | − 数值 +，可带一枚按钮（`onClick(n)`） | 换到下一行 |
| `code` | 代码 + 复制按钮 | 留在右边 |
| `meters` | 额度条，桌面两列、手机一列；填充用宿主的 `--action-fill` | — |
| `state` | `empty` / `loading` / `error`，可带重试 `action`；页面级 `{ state }` 整页只画它 | — |
| `custom` | 宿主给一块空元素，`mount(el)` 每个 id 只调一次，块没了 / 整页卸载时调它返回的收尾 | — |

- **文字和颜色**：零件不带文字，全部由插件传入（中英文跟插件自己的词条）；宿主只提供读屏名（步进器 ± ）和确认框的「取消」。零件只用宿主变量，跟明暗与配色走，插件不传颜色。分组 `icon` 取图标词表的名字，这次加了 `bell`、`gauge`、`coins`、`clock`、`gift`、`user`、`shield`、`package`、`activity`、`message`、`plug`、`list-checks`。
- **触屏**：按钮、输入框、步进器高 36。
- **身份与更新**：每个组和项都要稳定的 `id`，宿主按它认行。`update(schema)` 整份替换。给了的 `value` 每次 update 都以它为准；输入框 / 步进器不给 `value` 就保留用户已经输入的，要清空就传 `value: ''`。开关、分段、下拉的回调失败会弹回去；按钮回调返回 promise 时按钮禁用到它结束；按钮带 `confirm` 时先问一次（Android 上是原生半屏）。
- **生命周期**：与其他 `ctx.ui.mount*` 同一套（挂在宿主加进 `el` 的一层里；`dispose()` 后 `el` 立刻归还；同一个 `el` 后调用的挂载收掉前一份）。插件停用、重载时宿主统一收，之后回调不再调用；形态不对（`el` 不是元素、`groups` 不是数组、两样都没给）同步抛 `TypeError`。
- **旧宿主**：2026-10-17 之前的宿主没有这两个方法。先 `ctx.ui?.mountSettingsPage` 探测，没有就继续用自己画的那套，别抄宿主的设置 CSS 冒充。
- **插件自己的设置页**：2026-11-18 起用 `ctx.registerSettingsPage` 交同一份描述，宿主把它放进「设置 › 插件设置」里这个插件的那一页（身份卡下面），见[插件开发](./plugin-development.md)「插件设置」。
- **不在这一批**：卡片网格、表格（背包、商店、用量记录要用）放第二批；平板两栏等平板档定稿，零件本身不变。

### 记录中的模型选择 (2026-10-14)

`ctx.ui?.mountModelPicker` 挂载现成的原生 ModelPill 菜单，不带输入框。`kind` 是 `asr` 或 `translation`；`value: ''` 跟随对应的全局槽位，ASR 的 `value: 'local'` 选本机 SenseVoice。它读 home 引擎的目录，包含专用翻译模型，遵守原生的模型排序与分组偏好。选择是经 `onChange` 交出的局部草稿；宿主从不改全局设置，也不发起模型调用。句柄是 `{ update(patch), dispose() }`；切换记录时更新 `scopeKey`；与 `ctx.tangu.modelCatalog` 一起做特性探测。没就绪的本机模型会给出说明、不能被选中，要到「设置 → 语音」下载。插件禁用或重载时宿主收掉选择器，并中止已打开的菜单。

```js
ctx.ui?.mountModelPicker?.(el, { kind, value, label, followLabel, scopeKey, onChange })
```

`ctx.tangu?.modelCatalog?.(kind)` 返回 `{ models, defaultModelId }`，来源与桌面 ASR 和行内 AI 用的是同一个 home 目标。每个模型有 `id`、`name`、`provider`、`source`、`available` 和 `supportsCorrection`；专用机器翻译模型的 `supportsCorrection` 为 `false`。不返回凭据。`ctx.tangu.complete` 与 `ctx.tangu.translate` 接受可选的 `modelId` 覆盖，并返回可选的来源信息 `model: { id, name, mt? }`。显式覆盖从不写全局模型槽位；不传时沿用原来的全局槽位行为。桌面的 `window.tangu.transcribeAudio` 除 `modelId` 外还接受逐次的 `backend: 'local' | 'cloud'`；显式指定离线 ASR 时，本机模型不可用也不会落到云端 Provider。知道说的是哪种语言就传 `language`（`zh`、`en`、`ja`、`ko`、`yue`…）：不传时本机模型逐句猜语言，可能把远场英语转成中文或日文；云端模型把它当提示。混合语言的音频不要传。

这组接口复用原生模型选择器，选择保持为插件的局部草稿；模型调用和记录级持久化仍由插件负责。空值跟随全局设置，ASR 的 `local` 代表本机 SenseVoice。目录来自实际执行调用的 home 引擎；专用翻译模型通过 `supportsCorrection` 标明只支持翻译。切换记录更新 `scopeKey`，通过 `dispose()` 收回宿主挂载；插件禁用或重载也会自动清理。旧宿主没有这些可选方法时，保留跟随全局设置的界面，不显示无法兑现的记录级覆盖。

### 一行记录的编辑字段 (2026-10-17)

`ctx.ui?.mountRecord` 把宿主日历事件浮卡里那排字段（标题、时间摘要和展开编辑、其余属性）画进插件自己的卡片。组件是应用层的 `views/calendar/EventCard` 里的 `RecordFields`，内置日历的浮卡用的是同一个。改动直接写那张表，与 `ctx.databases.setCell` 同一条写口，和打开着的表格是同一份数据。外框、关闭、「打开 / 删除」、定位都归插件。只有声明了 `databases` 的插件才有；`path` 不是库里的表或缺 `rowId` 时同步抛 `TypeError`。`dateCol` 必须是日期类列，否则忽略。行被删或换了库就什么都不画；叠加源（只读表）和 `readOnly: true` 只显示值。句柄是 `update(patch)` 和 `dispose()`，`dispose()` 后 `el` 归还，插件禁用或重载时宿主统一卸载。2026-10-24 起：`body: true` 在字段下面挂这条记录的 Markdown 正文编辑器，和表格「打开记录」是同一份正文、同一条写口，只对可写的经典表生效（笔记视图、叠加源和 `readOnly` 不画）；正文里的页面链接能补全、能点开（2026-12 起，笔记开在旁边半屏）；`hideColumns` 列出不想显示的属性列 id，例如插件自己已经画了勾选框的完成列。`ctx.databases` 快照里正文非空的行带 `hasBody: true`。旧宿主忽略这三项。

```js
ctx.ui?.mountRecord?.(el, { path, rowId, dateCol, readOnly })
```

### 视图模式 (2026-10-19)

同一份东西换一种看法（对话 / 画布、文档 / 画布、转写 / 笔记 / 纪要、日 / 周 / 3 日 / 月）全应用一个摆法：胶囊在**视图头行的最左**，头行 32px、在纸卡里、不随正文滚；视图自己的标题排在胶囊后面。一个视图最多一颗，2–4 种；超过 4 种的用标签（数据库视图）。筛选、换来源的胶囊长相一样，但不放进这个位置。方案与取舍见仓根 `docs/ToBeImproved/视图模式切换标准方案_2026-10-19`。

- 原生视图：`useViewModes`（`@lcl/engine`）登记，再在头行最左放 `<ViewModeSwitch leafId={leaf.id} />`；没有自己顶栏的视图整行用 `<ViewHead leafId>{按钮}</ViewHead>`。已有顶栏的（Amadeus `.amx-toolbar`、日历 `.amx-cal-bar`）给那一行加 `container: lcl-viewhead / inline-size`，窄时的退化才认得这一行的宽度。
- 桌面/Web 桌面布局的每个主区分屏在标签栏提供前进/后退，绑定该组当前 View；插件无需适配或重复绘制，正文不追加导航行。手机单栏保留原有活动 View 导航入口。历史在本次运行内随 Space 保存，关闭 View 时释放。

```js
useViewModes(leaf.id, { modes, value, onChange })
```

- 宿主统一管：⌥⌘V（Windows / Linux：Ctrl+Alt+V）切到下一种；命令面板里每种一条「看法：X」；悬停提示「X（⌥⌘V）」（选项自带键的如日历「D」写自己的）；视图宽度 < 480 只留图标（每种都给了图标时），< 320 收成「当前 ▾」下拉；手机单列壳里视图自己不画，胶囊在顶栏两颗胶囊中间，原生顶栏下进「⋯」的「看法」一节。
- 记忆归视图：笔记按篇、对话按树根、谛听按记录、日历全局、Code Studio 按项目；宿主不替它存。
- 当普通零件用（不进 ⌥⌘V，比如浮窗里的预览 / 源码）：`ViewModeSwitch`（`@lcl/components`）；`compact` 恒只留图标。

```jsx
<ViewModeSwitch spec={{ modes, value, onChange }} />
```

原生组件直接传 `spec` 时，可用 `onReselect(value)` 处理用户再次选择当前项的操作。此时不会调用 `onChange`。

插件视图用 `ctx.ui?.setViewModes?.(el, spec)`：`el` 是 `mount()` 收到的那个元素，`spec` 的形状见下，`icon` 用插件图标词表里的名字（新增 `audio-lines` / `notebook-pen` / `list-checks`）。句柄 `{ set(id), update(patch), actions, dispose() }`：`set` 只改胶囊、不回调 `onChange`；`actions` 是同一行右边的空位，把自己栏里的按钮放进去，整个视图只剩一条头行。同一视图再调一次 = 覆盖；插件禁用 / 重载 / 视图关闭时宿主收回。少于 2 或多于 4 种同步抛错。旧宿主没有这个方法：保留自己的标签。

```js
spec = { modes: [{ id, label, labelEn?, icon? }], value, onChange(id) }
```

```js
mount(el) {
  const modes = ctx.ui?.setViewModes?.(el, {
    modes: [{ id: 'transcript', label: '转写', labelEn: 'Transcript', icon: 'audio-lines' }, { id: 'summary', label: '纪要', labelEn: 'Summary', icon: 'list-checks' }],
    value: memo[recordId] || 'transcript',
    onChange: (id) => { memo[recordId] = id; show(id) },
  })
  if (modes) modes.actions.append(myMoreButton)
  else drawOwnTabs(el)
  return () => modes?.dispose()
}
```

### 提示框与动效 token (2026-10-23)

宿主按钮、侧栏行、Ribbon 用的是同一个提示框（LCL `hoverSurface`）：悬停 300ms 才出；弹着的时候移到旁边那个也带提示的元素，同一张提示直接挪过去、不重播；离开 80ms 后才收（这 80ms 里回来不收）；键盘聚焦（`:focus-visible`）立刻出、不做动画；按下或滚动即收。插件不用自己写：

- 原生视图：`tooltipProps(content, { side })` 摊到触发元素上（`@lcl/components`），`content` 是一行、几行（第一行标题、其余次要色）或到点才算的函数（可异步，返回 null 不弹）；DOM 写法 `attachTooltip(el, content, opts)`；临时收起用 `hideTooltip()`。悬停卡（内容是 React，比如应用引用卡、聊天链接卡）用 `useHoverCard(content, opts)`，返回 `triggerProps` 和 `portal`，时长走 `--hovercard-*`；`opts.longPress` 打开后触屏按住 0.5 秒立刻出卡、松手收（手机端用）。
- 插件：`ctx.ui?.attachTooltip`，`content` 是字符串或字符串数组，`side` 是 `top`（缺省）/ `bottom` / `left` / `right`，放不下自己翻面。句柄 `{ update(content), dispose() }`；插件禁用 / 重载时宿主统一收。提示不给元素起名：图标按钮留 `aria-label`，同时去掉 `title`，免得两层提示叠在一起。旧宿主没有这个方法：照旧用 `title`。

```js
ctx.ui?.attachTooltip?.(el, content, { side })
```

```js
const tip = ctx.ui?.attachTooltip?.(exportBtn, ['导出', '另存一份 Markdown'], { side: 'bottom' })
if (!tip) exportBtn.title = '导出'
// …元素拿走时
tip?.dispose()
```

自己写动效时用宿主的动效 token，不写死时长（宿主的 `check:motion` 对内置样式按这条把关）：`--ease-surface`（进场）/ `--ease-exit`（退场，加速离开）/ `--ease-calm` / `--ease-drawer`，`--duration-instant` / `--duration-fast` / `--duration-base` / `--duration-slow`（100 / 150 / 200 / 250ms），折叠用 `--collapse-duration` / `--collapse-ease`，`--menu-enter-duration` 180ms / `--menu-exit-duration` 80ms。退场比进场短；节点一直在、会被打断的状态用 `transition` 不用 `keyframes`，节点每次重画都换新的则相反（`transition` 没有起点，不会动），用 `keyframes` 并且只在刚发生时挂；不要补间宽高和内外边距（尺寸变化用下面的折叠或 `transform`）；不要写 `transition: all`；新建、恢复、滚进视口的东西不做入场；减少动态效果时留颜色和透明度、去掉位移和缩放，自己写的带延迟的动画整条不挂（2.15.16 和更早的版本只压时长、不压延迟）。哪些时刻该动、可以直接抄的例子见[插件开发](./plugin-development.md#动画自己画的界面都要有2026-12-24-起)「动画」。

### 宿主自动给的动效 (2026-10-25)

插件视图和宿主在同一个页面里，下面这几样用标准写法就自动是 Forsion 的动效，不用自己写关键帧、不用读 token。宿主这几条都是零特异性（`:where()`），你自己给同一个元素写了 `animation` / `transition` 就以你的为准；系统开了「减少动态效果」时宿主一并收掉。iframe / webview 里的页面拿不到。

- **原生 `<details>`**：展开时内容淡入、收起时淡出，与下面的折叠同一对时长和曲线（200ms）。只动透明度、不补间高度，放在会滚动的列表里也不抖。
- **折叠 `data-motion="collapse"`**（2026-10-26 起）：可以开合的一块（文件夹的子项、展开的详情）外层写 `data-motion="collapse"`，开着写 `data-open="true"`、收着写 `"false"`，**里面只套一层**元素放内容。宿主用 `grid-template-rows` 让它从 0 长到内容高、同时淡入，收起同样 200ms；中途反悔会从当前位置接着走，不用量高度。收着时内容 `visibility: hidden`，Tab 走不进去。旁边的箭头写 `data-motion="chevron"` 加同一个 `data-open`，开着转 90°（用朝右的箭头），和内容一起开始、一起停。展开好了里层仍会裁切探出去的内容；需要放开就在外层加 `data-settled`（React 用宿主的 `AnimatedCollapse`，它自己处理：从 `@lcl/components` 导入，用法见下，收起时放完动画再卸载）。不要自己量 `scrollHeight` 补间 `height`。

```jsx
<AnimatedCollapse open={open}>{open && …}</AnimatedCollapse>
```

- **原生 `<dialog>`（`showModal()`）和 `popover`**：打开时与命令面板同一档进场（120ms，淡入并从 0.985 放大到 1），遮罩一起淡入。
- **`data-motion="enter"`**：给「用户刚点了才出现」的那块内容写上这个属性（点开的清单、展开的分区、换出来的另一版），它挂上时淡入并从下方 4px 上来（180ms）。只写在刚发生的东西上：一打开视图就有的、从存档恢复的、滚进视口的不要写。动的是独立的 `translate` 属性，不会打乱你用 `transform` 做的定位。
- **`data-motion="list"`**（2026-12-26 起，2.15.16 和更早的版本没有）：写在容器上，它的直接子元素依次淡入并从下方 8px 上来，每行比上一行晚 25ms，第 5 行往后和第 5 行同时，250ms 内全部停下。容器里整批换了新行（换页、筛选出结果）时写上，别的重画清空。
- **`data-motion="shake"`**（同上）：答错时左右轻晃一次，±4px，240ms。和 `enter`、`list` 的进场可以同时放；元素自己的 `transform` 定位不受影响。
- `list` 和 `shake` 放完，宿主会把这个值从 `data-motion` 上摘掉：面板藏起来再显示不会重放，同一个节点再写一次就再放一次。写死在每次重画的模板里仍然每次都放，只在刚发生的那次写。React 里连着两次都是 `"shake"` 时属性没变，不会再晃，给元素换一个 `key`。
- **`ctx.ui.slideFrom(el, from)`**（同上）：同一个东西换了位置时，从旧位置滑到新位置，250ms。`from` 是重画前量的 `getBoundingClientRect()`，`el` 是重画后的那个元素，新旧节点都行。界面缩放和减少动态效果由宿主处理；没有旧位置、没挪动就不动。行内元素（`<span>`）要写 `display: inline-block` 才滑得动。
- 菜单、提示框、落点提示、Chat Box 用宿主的组件就自带进退场（见上文和下一节），不要自己再包一层动画。

```js
const more = document.createElement('div')
more.dataset.motion = 'enter'        // 用户点了「展开」才挂上
list.after(more)
```

```js
const was = box.querySelector('.word')?.getBoundingClientRect() // 重画前
redraw()
ctx.ui?.slideFrom?.(box.querySelector('.word'), was)                 // 下面也一样：重画后再查，旧节点已经不在页面上
box.querySelector('.list').dataset.motion = turnedPage ? 'list' : '' // 只有刚换页的这次依次出现
if (answeredWrong) box.querySelector('.row.wrong').dataset.motion = 'shake'
```

```js
// 折叠:外层一个属性,里面只套一层
section.innerHTML = '<button class="head"><span data-motion="chevron" data-open="false">›</span> 详情</button>' +
  '<div data-motion="collapse" data-open="false"><div class="body">…</div></div>'
const box = section.querySelector('[data-motion="collapse"]'), chev = section.querySelector('[data-motion="chevron"]')
section.querySelector('.head').onclick = () => { const open = box.dataset.open !== 'true'; box.dataset.open = chev.dataset.open = String(open) }
```

### 落点提示 (2026-10-24)

拖动排序、拖进文件夹时那根「会落在这里」的线和那圈「放进去」的描边，宿主各处用的是同一个（LCL `dropIndicator`）：颜色是主题的 `--signal-line`；换落点时旧的在原地淡出（90ms）、新的在新位置淡入并从近端展开（130ms）；同一个落点只是跟着滚动挪了坐标，就直接跟过去、不重播；系统开了「减少动态效果」就不做动画。不要自己画线：

- 原生视图：`createDropIndicator({ host?, className? })`（`@lcl/components` 或 `@lcl/engine`），句柄 `line(rect, { key?, axis? })`、`zone(rect, { key? })`、`hide()`、`destroy()`；坐标一律视口 px。已经有自己落点元素的，在写新位置**之前**调 `dropRetarget(el, key, { axis? })`，藏之前调 `dropHide(el)`。每行自己用伪元素画线的列表，照 `lcl/engine/dropIndicator.css` 顶注写：伪元素常驻、平时透明，落点类只把它亮起来（`--lcl-drop-enter` / `--lcl-drop-leave`）；描边、底色类用 `transition: box-shadow var(--lcl-drop-fade)`。
- 插件：`ctx.ui?.dropIndicator?.({ host? })`，句柄 `{ line, zone, hide, dispose }`。`line({ x, y, w })` 是横线（`y` 是线的上沿），`line({ x, y, h }, { axis: 'v' })` 是竖线，`zone({ x, y, w, h })` 是「放进去」的描边。给 `key`（你的行 / 槽位 id），滚动时才不会被当成换了落点。dragleave / drop / dragend 时 `hide()`；视图拿走时 `dispose()`，插件禁用 / 重载时宿主统一收。旧宿主没有这个方法：照旧画自己的线。

```js
const drop = ctx.ui?.dropIndicator?.()
list.addEventListener('dragover', (e) => {
  const row = e.target.closest('[data-row]'); if (!row) return
  e.preventDefault()
  const r = row.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2
  drop?.line({ x: r.left + 4, y: (after ? r.bottom : r.top) - 1.5, w: r.width - 8 }, { key: `${row.dataset.row}:${after}` })
})
list.addEventListener('dragleave', (e) => { if (!list.contains(e.relatedTarget)) drop?.hide() })
list.addEventListener('drop', () => drop?.hide())
```

**松手落位（2026-10-25）**：松手后被拖的那一个从松手的位置（拖影所在处）滑进新位置，160ms 减速（曲线同落点线 `--lcl-drop-ease`，时长 token `--land-duration`），一路带着淡下去的阴影；邻居不让位；「减少动态效果」下直接到位。宿主的 Tangu 会话档项目组、插件列表的行、内置待办视图换组都用它（主页卡片是 dnd-kit 排序，不走这里；日历插件自带的待办视图要它自己调 `drop.land`）。

- 原生视图：拖起时 `grab = dragGrab(el, e)`，松手时 `from = releasePoint(e, grab)`；重渲之后（绘制之前：`useLayoutEffect` / `requestAnimationFrame`）调 `land(el, from, { with?, unclip? })`——`with` 是跟着同一段位移走的元素（展开的组底下那块），`unclip` 是飞行时临时放开裁剪的折叠容器。数据要过一会儿才重渲（写盘、插件回调之后）就用 `landWhenMoved(() => 找到那一行, from, opts)`：每次 DOM 有增删就问一次，等它重新挂载或换了父节点 / 前一个兄弟才落，1.2 秒没动就作罢。只写被拖元素自己的内联 `transform` / `transition` / `box-shadow`，飞完原样还回去；动的是 `transition`，不是关键帧。
- 插件：句柄上的 `drop.land?.(target, from)`。`target` 是已经重渲到新位置的那一行；还没重渲就传一个找它的函数，宿主等它换了地方再落。`from` 同上（视口 px 的左上角）。旧宿主没有 `land`：照旧瞬时到位。

```js
let grab = null
list.addEventListener('dragstart', (e) => { const r = e.target.getBoundingClientRect(); grab = { x: e.clientX - r.left, y: e.clientY - r.top } })
list.addEventListener('drop', async (e) => {
  drop?.hide()
  const from = grab && { x: e.clientX - grab.x, y: e.clientY - grab.y }
  await moveRow(id, target)             // 你自己的挪动 + 重渲
  if (from) drop?.land?.(() => list.querySelector(`[data-row="${id}"]`), from)
})
```

### 宿主替插件画的零件 (2026-10-26)

插件拿不到宿主的 React 组件(一份 React 不跨插件共享),所以宿主把常用零件做成 `ctx.ui` 上的挂载,插件只传数据和回调。文案字段都收 PluginText(字符串 / `() => string` / `{ zh, en }`),宿主在画的那一刻求值,切语言自动重算。宿主侧实现都在 `desktop/frontend/src/amadeus/plugins/`(`partsSurface.tsx`、`contextMenuSurface.tsx`、`pluginIcon.tsx`、`pluginText.ts`、`pluginParts.css`),复用的是原生那一份。2026-10-26 之前 `ctx.ui.contextMenu` 只认 `label` / `run` / `checked` / `disabled` / `danger`，其余字段一律静默丢掉:

| 接口 | 宿主那一份 | 约定 |
| --- | --- | --- |
| `ctx.ui.contextMenu(x, y \| { anchor, align, side }, entries, opts?)` | `.ctx-menu` 外壳 + `OverlayAt`。Android 单选默认使用原生抽屉。设置 `keepOpen` 时使用网页菜单。抽屉打开后调用 `update` 会切换到网页菜单，原抽屉的迟到选择将被忽略。 | 行 `{ label, run, icon?, shortcut?, checked?, disabled?, danger? }`、`{ separator: true }`、`{ section }`;有一项带图标,没图标的留同宽空位;首尾 / 相邻分隔与空小节自动去掉;`opts.keepOpen` + 句柄 `update(entries)`;`opts.onClose`。 |
| `ctx.ui.confirm(opts)` / `ctx.ui.openDialog(opts)` | 原生 `<dialog>` + `showModal`,外观同笔记的 ConfirmDialog(420 / 560px、`--radius-lg`、卡片底、`--card-shadow-front`);Android 确认走 `presentNativeConfirm` | 主按钮在右,`danger` 时红、焦点落「取消」;Enter = 主按钮;Esc / 遮罩 = 取消;`run` 返回 `false` 不关;`mount(el)` 的清理在关闭时跑。 |
| `ctx.ui.mountControl(el, { type, size: 'toolbar', … })` | 分段 = `ViewModeSwitch`(看法胶囊);下拉 = 28px 文字钮 + `.ctx-menu` listbox(Android 原生抽屉) | 分段 2–5 项;下拉 6 项起带搜索;点了先挪过去再回调 `onChange`,`update({ value })` 以插件为准。 |
| `ctx.ui.popover(anchor, { mount, side, align })` | `.ui-popover` 外壳,`clampMenu` + `zoomOf` 落位 | 锚定、夹边、界面缩放、Esc / 点外面 / 失焦关;同一时刻一个。 |
| `ctx.ui.icon(name, { size })` | `PLUGIN_ICONS` 词表(Space 那 30 个名字已并入) | 返回新 `<svg>`;词表外 → null + 控制台警告一次(插件 id + 名字,带近似名);Space / 列表照旧回落(方块堆 / 文件)。某个名字第一次用时返回的是尺寸已对的空壳,字形在微任务里补上(下一次绘制之前,2026-11-15 起):照常 append;要多份就再调一次,别在同一拍里 `cloneNode` / 读 `outerHTML`。 |
| `ctx.ui.mountEmptyState(el, …)`、`ListSourceContribution.empty` | `components/EmptyState`;列表源经 `views/hostListEmpty.ts` 登记 | 桌面:插件自己的 Space 里侧栏不写「暂无内容」;手机整屏列表画同一份空态。 |
| `ctx.ui.openProfileCard`、`mountContactBar`、`mountMessageList`、`mountConversationList`、`mountContactHero` | `views/chat2/parts/`：`chatParts.tsx`（消息行、时间行、联系人条、会话行、空状态头）和 `ProfileCardFrame.tsx`（资料卡）。宿主的私聊、团队对话、侧栏用的是同一份 | 样式在 `chat2.css`、`orbits.css`、`profileCard.css`，改一处两边都变。`chatParts.css` 只有插件那边才有的：角标、消息列的间距、名字、浮出的操作。没有对话界面的宿主不给这五个方法。 |
| `ctx.ui.mountWebCard(el, …)` | `components/WebCard`(宿主自己的本地网页卡 / 服务卡 `views/chat2/WebCards.tsx` 也用它);缩略图走主进程 `electron/pageThumb.ts` | 只收 http(s) 缩略图,按 url + version 缓存;`layout: 'row'` 是列表一行;update 带了键、值为 undefined / [] / null = 清掉。 |
| `ctx.ui.setViewHead(el, { title, actions })` | `ViewHead`(`title` 插槽)+ `plugin-viewhead-actions` | 与 `setViewModes` 并存:胶囊、标题、两份按钮。 |
| `ctx.ui.mount(name, el, props)` | 上面这些的同一入口(`PluginUiParts` 类型) | 给 React / Vue 插件在 ref 上挂;返回 `{ update, dispose }`。 |
| `ctx.addStyle(css)`、`ctx.i18n.define({ zh, en })` | `<style data-plugin>`、`pluginText.ts` 的 `defineMessages` | 停用 / 重载时摘掉;回退链 当前语言 → zh → key,缺 en 键警告一次。 |

生命周期同其它 `ctx.ui.mount*`:插件停用 / 重载 / setup 失败时宿主统一收,回调此后不再调;形态错同步抛 `TypeError`。仪器:`desktop/frontend/src/amadeus/plugins/partsSurface.test.ts`(单测)、`desktop/scripts/r8dx-shots.cjs`(真 Electron:装样例插件 `scripts/fixtures/r8dx-sample-v2`,明 / 暗 / 现场切英文 / 窄窗格拍图并量几何)。

### 样式契约 (2026-10-26)

插件可以依赖的宿主类名和 CSS 变量发布在 forsion-plugin 技能的 `tools/plugin-contract.json`（每个带用途，随 `apiVersion` 升级）；清单外的宿主类名和变量随时可能改名或删掉。

- 公开类名：`.btn`（`.primary` / `.ghost` / `.danger` / `.sm`）、`.ctx-menu` 外壳（直接子 `<button>` 是菜单项，另有 `button.danger`、`.ctx-separator`、`.ctx-shortcut`、`.ctx-head`、`.ctx-menu-scroll`）、`.empty-state` / `.empty-title`。不要借用 `.amx-*`、`.fc-*`、`.t2-*` 这些宿主私有类名。
- 公开 token：色、圆角 `--radius-*`、阴影、菜单尺寸 `--menu-*`、界面字号 `--ui-font-*` / `--ui-line-*`、动效 `--duration-*` / `--ease-*` / `--collapse-*`，以及 `--focus-ring`。只列名字不列值，值跟着设计语言、主题色和背景色变。`--ease-out`、`--ease-spring`、`--ease-apple`、`--dur-*`、`--radius-xl` 已弃用。
- 圆角按尺寸选档：短边 ≤ 18px 的小件（徽标、计数、kbd、行内代码、色块）用 `--radius-xs`；按钮、输入框、下拉、菜单项、芯片用 `--radius-sm`；菜单、浮层和普通卡片用 `--radius-md`；面板和对话框用 `--radius-lg`；胶囊用 `--radius-pill`，圆形写 `50%`。和外框成对的内圆角写成 `calc(var(--radius-md) - 4px)` 这样的算式，不另写数字。`--radius-xl` 换成 `--radius-lg`。
- 不写兜底：写 `var(--radius-md)`，不写 `var(--radius-md, 10px)`。只有 token 比插件的 `minAppVersion` 新（契约里的 `since` 表）时才给老宿主留兜底；`--reading-line-height` / `--reading-paragraph-gap` 本来就带兜底。
- 不写死颜色、阴影和圆角：浅底用 `color-mix()`。画面本身要固定的颜色（视频黑边、压在画面上的白字）写关键字 `black` / `white`。

```css
color-mix(in srgb, var(--green) 14%, transparent)
```

- 检查：`node check-plugin.mjs <插件目录> --style` 扫 `main.js` 和目录里的 `.css`，报私有类名、清单外或已弃用的 token、多余兜底、写死的颜色、4px 及以上的圆角和带颜色的阴影。只报告，不改变退出码。给另一份文档用的 CSS（iframe 里的页面、导出文件）在同一行写 `/* forsion-style: off */` 跳过。缺省只列前 300 条；要逐条清零时加 `--all`（`node check-plugin.mjs <插件目录> --style --all`）列出全部，接管道（`| grep -c border-radius`）也是全数，最后一行是 `RESULT:`。

`ctx.ui.popover` 的 DOM 外壳关闭时与 `OverlayAt` 共用 `ui-menu-exit` 和退场 token；业务清理立即执行，只有 inert 的视觉副本留到动画结束。减少动态效果遵循宿主规则。

### 宿主有零件的界面别自己画 (2026-10-29)

插件视图里自己画下拉、菜单、对话框、标签栏，在 Forsion 里看着就是外来的，也跟不上用户的主题、语言、界面缩放和宿主之后的修复。先找上面那几样零件，零件管不到的（列表行、卡片、图表这些内容本身）才自己画。

| 要做的 | 用 | 别 |
| --- | --- | --- |
| Space 里几栏 / 几个标签 | `space.json` 的原生 Panel；一个 panel 放几个视图就是原生标签 | 在一个视图里画标签栏 |
| 标题行 + 按钮 | `ctx.ui.setViewHead` | 自己画顶栏 |
| 下拉 / 2–5 个模式 | `ctx.ui.mountControl({ type: 'select' })` / `{ type: 'segmented' }` | `<select>`、自己摆的 listbox |
| ⋯ / 右键菜单 | `ctx.ui.contextMenu({ anchor })` | 自定类名的菜单 div |
| 确认 / 问一句话 / 小表单 | `ctx.ui.confirm`;要输入时用 `ctx.ui.openDialog`,输入框放在 `mount` 里 | `window.prompt`(桌面版里不起作用)、`window.confirm`、`<dialog>`、自画遮罩 |
| 跟着按钮弹出的面板 | `ctx.ui.popover` | `position: fixed` 自己算位置 |
| 空的时候 | `ctx.ui.mountEmptyState`、列表源的 `empty` | 居中一行字 |
| 对话、联系人、资料卡 | `ctx.ui.mountMessageList`、`mountConversationList`、`mountContactBar`、`mountContactHero`、`openProfileCard` | 自己画气泡、头像、会话行 |
| 按钮 | 公开类 `.btn`（`.primary` / `.ghost` / `.danger` / `.sm`） | 手写样式的 `<button>` |
| 样式 | `ctx.addStyle(css)` + 公开 token | 往 `document.head` 塞 `<style>` |

- 检查：`node check-plugin.mjs <插件目录> --style` 在「UI parts」下列出插件还在自己画、而宿主有零件的地方，每类一行，带位置和该换成哪个零件；Tangu 用插件沙箱（`plugin_sandbox`）验插件时，每次回来的状态后面也附同一份。只报告，不改退出码，也不拦安装和上架；界面本身是网页（iframe）的插件照样可以，那份页面的 CSS 在同一行写 `/* forsion-style: off */`。
- 规则在 `forsion-plugin` 技能的 `tools/ui-reinvent.mjs`，按写法认：`<select>` / `role="listbox"`、自定 `menu` / `dropdown` / `popup` 类名或 `role="menu"`、`<dialog>` / `showModal` / `window.confirm`、`tab` 类名或 `data-tab` / `role="tab"`、`position: fixed`、`<iframe>` / `<webview>`、`document.head.append…`，以及整个插件没用过 `.btn` 时的手写按钮。压缩成一行的库代码（超过 2000 字的行）整行跳过。
- 捆绑包模板 `samples/forsion-sample-bundle` 的计数器视图是照这张表写的（视图头、工具栏下拉、⋯ 菜单、确认框、空状态、`.btn`），可以照抄。

### 裸写的控件跟着宿主，挂载失败有卡片 (2026-10-29)

插件视图的挂载点里，没写 `class` 的 `<button>`、`<table>`、`<h1>`–`<h4>` 不写样式也是宿主的样子：按钮同不带修饰的 `.btn`（描边、悬停转墨色、禁用变淡）；表格同笔记和会话里的 Markdown 表格（表头灰字、中等字重、不垫底，格线淡一半）；`<h1>` / `<h2>` / `<h3>`、`<h4>` 分别用界面的 title / heading / body 字号档，半粗。`<input>`、`<select>`、`<textarea>` 本来就走宿主的表单控件基线。

```js
el.innerHTML = '<h2>本周</h2><button>新建</button> <input placeholder="搜索">' +
  '<table><thead><tr><th>任务</th><th>状态</th></tr></thead><tbody><tr><td>导出</td><td>进行中</td></tr></tbody></table>'
```

- 你写的样式优先：写了 `class` 的元素这一层不管；没写 `class` 的，你写的任何规则都压得过它，哪怕是零权重的 `:where(…)`——这一层整条是零权重，`ctx.addStyle` 的样式又排在宿主后面。
- 主按钮、危险按钮仍写 `.btn.primary` / `.btn.danger`，工具栏小按钮写 `.btn.sm`。视图头（`setViewHead` / `setViewModes`）里的按钮不在挂载点里，不吃这一层。
- 宿主替你画的零件（`ctx.ui.mount*`、`ctx.table.mount` 等）里面、你自己搭的 `.ctx-menu` 里面不受影响；iframe / webview 里的页面拿不到。
- 实现在 `desktop/frontend/src/styles/base.css` 末尾的 `plugin-view-base` 一段，只用公开 token（`pluginContract.test.ts` 逐个核对）。仪器：`desktop/scripts/plugin-base-shots.cjs`（真 Electron，装 `scripts/fixtures/plugin-base-sample`，明 / 暗拍图并量计算样式）。

**挂载失败卡**：`mount` 同步抛错，或返回的 Promise 被 reject 时，视图里显示一张卡：「插件视图加载失败」、报错的第一行（完整堆栈在控制台）和「重试」。重试只重新运行这一个视图的 `mount`，不重载插件，同一插件的其它视图和面板照常运行。所以 `mount` 要能再跑一次：抛错之前挂上的监听和定时器宿主收不到，你自己收好，或者放到可能出错的步骤之后再挂。改了代码照旧走插件重载或沙箱热重载。

### Amadeus 阅读表面

`UnifiedPage` 的 `onReadingMode` 提供 `{ on, busy, toggle }`，笔记 View 用 `ReadingModeButton` 展示阅读/编辑入口；`initialReading` 与 `onReadingChange` 对接 View 参数。只有显式接收该控制接口的笔记 View 登记阅读命令，收件箱和 Muse 的只读预览不占用活动笔记的命令。`ReadingSurface` 只消费不可变快照，由宿主保留编辑器与保存状态。插件替换契约见[笔记阅读渲染器](./note-renderers.md)。


### 划线条分离菜单与形状边角（2026-11-12）

桌面端的 `registerSelectionAction` 动作在 `output: 'none'` 时可以声明 `secondaryTitle: PluginText`。主按钮和箭头共用一个排序位置，移入 ⋯ 后仍可分别操作。此时 `run(cx)` 收到 `cx.trigger`，`secondary` 区分两个入口。可用 `ctx.ui.popover(trigger.anchor, opts)` 展开面板，监听 `trigger.signal` 的 abort 收起面板。操作完成后调用 `trigger.confirm(短标题, 提示文字)` 在原按钮上显示勾和短标题。切换选区或收起按钮所在的菜单会清除反馈。旧宿主没有 `trigger`，按主操作处理。打开自己的设置页可用 `ctx.app.openPluginSettings?.()`，由宿主解析安装 ID。

`mountSelectionBar` 的工具可选 `menu: { title, open(sel, anchor) }`。主体仍执行 `run(sel)`；独立箭头执行 `menu.open` 并传入真实按钮元素，可直接用于 `ctx.ui.popover(anchor, ...)`，不要搜索宿主DOM取锚点。主体上按右箭头也打开菜单，Enter/Space可操作两颗按钮；菜单先消费Esc，之后Esc才关闭划线条。`title`由插件按当前语言提供。旧宿主忽略menu，因此保留可执行的主体动作或提供自己的菜单入口。菜单消费选区时须在打开时保存该选区数据；停用/卸载时通过dispose清理菜单，不对旧选区回写。

```js
{ id: 'underline', title: t('underline'), icon: 'underline',
  run: (sel) => underline(sel),
  menu: { title: t('colors'), open: (sel, anchor) => openColors(sel, anchor) } }
```

`mountBoard` / `handle.update` 可选 `roundness: 'sharp' | 'round'`，映射引擎下一笔的 `currentItemRoundness`。省略时保留原默认；此设置不改写scene中已有元素，插件要修改已有矩形须保留完整元素信息并显式更新scene。不要在加载旧scene时统一改圆角。
