# Host UI mounts for desktop plugins

Split out of the forsion-plugin SKILL.md (1.63.0) because the model only sees the head and tail of a long tool result (capToolResult keeps 34k + 12k of anything over 48k chars). Read the section for the API you are about to use; the contribution table in SKILL.md links here. A 见「…」 that is not in this file points back to SKILL.md.

### 可复用 UI 组件：ctx.ui.mountChatBox（2026-09-24 起）

Space 管布局，View 管独立功能面，**UI component** 是 View 内可组合的部件；不要与 Amadeus 文档 Block / Dashboard Card 混用。
开发插件 View 前先查宿主组件目录；已经公开的组件通过 `ctx.ui` 挂载，不复制聊天 JSX/CSS，也不打包第二份 React。

`ctx.ui?.mountChatBox?.(el, opts)` 挂载与原生聊天同源的输入卡和模型选择器，返回 `{ update(patch), focus(), insertText(text), dispose() }`。
`opts` 支持 `value`、`modelId`、`thinkingLevel`、`agentSlug`（初始默认）、`label`、`placeholder`、`submitLabel`、`disabled`、
`submitOn: 'modifier-enter' | 'enter'`、`modelPicker`、`toolbar`、`suggest`、`onChange(draft)`、`onSubmit(draft)`。`draft = { text, modelId, thinkingLevel }`。
提交返回 true 清空已提交内容；false / reject 保留，等待中防重复。默认 ⌘/Ctrl+Enter，Shift+Enter 换行，输入法确认不提交。
模型目录与聊天共用，只展示 LLM；模型与思考档是组件局部草稿，不改全局默认/当前会话，不自动开会话或调用模型。
**调用方必须使用回调里的模型与思考档**，不能只接 text。附件、命令、审批与运行控制属于会话编排器，不是此提示表单 API。
三个可选插槽和一个方法（2026-10-31 起，不传时行为不变）：
- `modelPicker: false`：不画模型和思考档，也不解析默认模型。`draft.modelId` 是传入值（没传是 `''`），`draft.thinkingLevel` 没传是 `'medium'`。
- `toolbar(el)`：往卡片底排左侧（模型药丸前）放自己的 DOM，可返回清理函数；dispose 时调用，update 换函数时先清理再重挂，抛错由宿主隔离。`el` 在宿主挂载层里，不吃插件视图基础样式，按钮写 `.btn.sm`。
- `suggest: { trigger, items(query), mention? }`：`mention: true` 时只打 `trigger` 就开（`query` 为空串），紧跟中文也开，紧贴拉丁字母或数字不开。宿主补全浮层，外观和键盘与笔记 `#` 补全一致（↑↓ / Enter / Tab / Esc，输入法组字时不弹，Enter 选中不提交）。`items` 回数组或 Promise，每项 `{ label, hint?, value }`，最多显示 8 项；选中把 trigger + 查询换成 `value` 加一个空格。
- `suggest` 也可以是数组（2026-11-02+）：几种触发各给一份（例如 `#` 标签 + `[[` 关联），离光标最近的那个打开；更早的宿主只认单个对象。传数组前看 `ctx.ui.chatBoxCapabilities?.includes('suggestMany')`（2026-11-04+，没有这个字段 = 不支持）；别拿 `insertText`、`setBody` 这类别的接口当暗号（2.13.8-beta.3 有 `insertText` 却不收数组）。输入卡在窗口下半部分时浮层朝上开（放不下再翻到下面）。
- `insertText(text)`：在光标处插入（有选区则替换）并聚焦，给「#」按钮、语音转写用。
- `mentions` / `onMention`（2026-11-20+，能力表 `'mentions'`）：打开宿主自带的 `@` 面板，同笔记：`['date', 'page']` 日期在上（今天、明天、打 `@11/28` / `@2200` 出对应日期）、当前库笔记在下。默认插 `@YYYY-MM-DD `（带时刻 `@YYYY-MM-DDTHH:mm `）或 `[[名字]] `（重名插路径）。`onMention(m)` 同步返回 `true` = 插件自己接手（如设截止日），宿主只删掉 `@查询`；`m` 为 `{ kind: 'date', value }` / `{ kind: 'page', path, link }`。没有「提醒我」「不设日期」行。开着时 `suggest` 里 `@` 那项不生效，`#` / `[[` 照旧。触发同笔记：邮箱里的 `@` 不弹，查询可带 `/ : .`、不含空白、≤30 字。
- `format: 'inline' | 'basic'`（2026-11-21+，能力表 `'format'`）：输入框换成显示格式的编辑器（笔记那套的删减版），`value` / `onChange` / `onSubmit` 的文字变成 Markdown。`inline` = 一行内的加粗 / 斜体 / 删除线 / 行内代码 / 链接（⌘B / ⌘I / ⌘E，⌘⌥X 删除线；Shift+Enter 不换行，粘贴多行并成一行）；`basic` 再加列表 / 任务列表 / 引用 / 代码块，Shift+Enter 换行。两档都没有标题、表格、标注、嵌入、图片、HTML、裸网址成链接（`# x`、`![a](b)`、`https://…` 原样是字）。纯文字存得一字不差（`snake_case`、网址、`5*3`、`1. x` 不加反斜杠），只有本会变成格式的字留 `\`;值不带首尾空白(选完补全屏幕上有空格、`onChange` 里没有)。`insertText` 插字面文字。显示用 `ctx.ui.parseInlineMarkdown(md)` → `{ text, strong?, em?, strike?, code?, href?, wiki?, from, to }[]`（同步、不抛错；`[[a|b]]` 那段带 `wiki`、`text` 是显示名；`from`/`to` 是字在原文里的位置、不含定界符，自己从原文认日期 / 标签时绕开带格式的段）；读屏 / 悬停 / 排序把 `text` 连起来。旧宿主忽略 `format`、没有 `parseInlineMarkdown`，存量值照纯文字显示;手机端暂不报 `'format'`、忽略该选项,但有读法。挂载时定，`update({ format })` 重建输入框。
旧宿主忽略这三个选项，也没有 `insertText`，用 `typeof box.insertText === 'function'` 探测，四项同时到位。
插件主动在 View 卸载时 dispose（之后 `el` 立刻归还，见上「dispose 契约」）；宿主仍会在插件禁用/重载/setup 失败时统一回收，卸载后晚到的异步结果无效。
完整双语示例与契约：`docs/customization/ui-components.md`；类型真源：`desktop/shared/chatBox.ts`。
新增公共组件时一起维护类型、本文、原生消费者和生命周期测试，`contractDocs.test.ts` 覆盖 `ctx.ui` 嵌套方法。

### 原生 Markdown 编辑器 ctx.ui.mountMarkdownEditor(2026-09-30 起)

`ctx.ui?.mountMarkdownEditor?.(el, opts)` 挂载与笔记同源的 Amadeus 编辑器(可视 / Markdown 源码 / 发布预览三档),
返回 `{ getValue(), update(patch), insertMarkdown(md), focus(), dispose() }`。
`opts` 支持 `value`(必填字符串)、`label`、`readOnly`、`previewBaseUrl`(预览里相对路径图片/视频的源)、`onChange(markdown)`、`modes`。
**`modes: false` = 不画顶上那排「编辑 / 源码 / 预览」切换按钮,只留可视编辑器**(2026-10-12 起):编辑器放进自己的卡片、单元格、表单项里时用;
缺省是三档都在。`update({ modes })` 可以随时开关(关掉的那一刻停在源码或预览档,会回到可视编辑器)。
2.13.2 及更早的宿主不认这个字段、照样画那一排 —— 要兼容它们就在自己的样式里把那一排藏掉当兜底
(`.你的容器 .amx-publishing-editor > div:has(> button[aria-pressed]) { display: none !important }`),别的宿主节点一律不要选。
**正文与持久化归调用方**:不读写活动库、不改当前笔记、不自动保存、不调模型。保存前必须同步调 `getValue()`(含最新一笔编辑事务)。
`update({ value })` 换文档,`insertMarkdown` 追加附件/嵌入(只读时无效),`dispose()` 幂等(之后 `el` 立刻归还,见上「dispose 契约」);宿主在插件禁用/重载/setup 失败时统一回收,旧句柄不再改内容。
老宿主没有此方法时明确提示升级,不要拿 textarea 冒充原生编辑器。完整契约:`docs/customization/ui-components.md`;类型真源:`desktop/shared/markdownEditor.ts`。
**`vault: true`(2.13.8 起)接上当前库**:`[[` 补全笔记 / 文件名,点双链在视图旁边打开那篇笔记(⌘ / Ctrl 点击 = 新标签页),解析不到的显示成灰色;正文仍归调用方,编辑器不往库里写。缺省关;老宿主不认、也没法单独检测 —— 它和 `ctx.ui.mountMarkdown` 同版到,有 `mountMarkdown` 就说明 `vault` 有效。

### 只读 Markdown ctx.ui.mountMarkdown(2.13.8 起)

`ctx.ui?.mountMarkdown?.(el, { markdown })` → `{ update({ markdown }), dispose() }`:按聊天回答的画法渲染(GFM、`$公式$` / `$$公式$$`、`[[双链]]` 点开当前库那篇笔记)。
段内单个换行就是换行(和编辑器写出来的一致);代码块只有复制、没有运行;`![[嵌入]]` 只显示成链接。够轻,列表每行挂一个也行;外层带 `.md-body`,要收紧段距在自己容器里覆盖。dispose 契约同上。

### 原生悬浮目录 ctx.ui.mountFloatingToc(2026-09-07 起)

长内容视图不用复制 Chat View 的目录实现。`ctx.ui.mountFloatingToc(shell, opts)` 在插件自己的
`shell` 上叠一层宿主原生 Floating TOC(默认左侧刻度条,悬停 120ms 或键盘聚焦时从当前项流出列表),正文 DOM 与滚动仍归插件。
宿主负责 MutationObserver 增量扫描、当前段高亮、平滑跳转、窄栏隐藏、明暗 / 配色 / 扁平模式与键盘可达性。

```js
ctx.registerView({ id: 'manual', title: 'Manual', mount(el) {
  el.innerHTML = `
    <div data-role="shell" style="height:100%;min-height:0">
      <article data-role="scroll" style="height:100%;overflow:auto">
        <h1>Getting started</h1><p>…</p>
        <h2>Configuration</h2><p>…</p>
      </article>
    </div>`
  const shell = el.querySelector('[data-role="shell"]')
  const scroll = el.querySelector('[data-role="scroll"]')
  const toc = ctx.ui?.mountFloatingToc(shell, {
    scrollContainer: scroll,
    contentRoot: scroll,               // 省略时就是 scrollContainer
    selector: 'h1, h2, h3',
    label: ctx.getLocale?.() === 'en' ? 'Table of contents' : '目录',
    minItems: 2,                       // 缺省 2;只有一个标题时不占边栏
    hideBelow: 520,                    // 缺省 520 CSS px
    topOffset: 24,
    side: 'left',                      // 也可 right
  })
  return () => toc?.dispose()
} })
```

- `shell` 是**非滚动**定位外壳,`scrollContainer` 是里面真正滚动的元素;宿主只在 `shell` 追加覆盖层,
  不会清空或接管插件正文。两者写成同一个滚动元素会让覆盖层跟着正文滚,不要这样搭。
- 普通标题不用额外标记。非 `h1-h3` 条目可加 `data-lcl-toc-title="显示名"`、
  `data-lcl-toc-level="2"`;需要强层级样式再加空属性 `data-lcl-toc-primary`。
- 特殊 DOM 可传 `itemFromElement(element, index) → {text, level, primary?, onSelect?} | null`。
  回调抛错会被宿主隔离;不传 `onSelect` 就按元素位置在 `scrollContainer` 内平滑滚动。
- DOM 的增删和文字变化会自动重扫;只有 Shadow DOM / 第三方画布等观察不到的变化才调返回句柄的 `refresh()`。
  内容一直在变(流式输出、打字)时最多每 500ms 扫一次,安静之后的第一处变化下一帧就扫(2026-10-16 起);
  懒挂的重件(代码高亮、嵌入体)可以包在带 `data-lcl-toc-ignore` 的元素里,里面的变化不触发重扫。
  跳转落地后宿主会再量一次、差得多就补,正文用了 `content-visibility: auto` 也落得准。
  `dispose()` 幂等,同步摘掉宿主加在 `shell` 里的那层(你的正文不动);插件禁用 / 重载时宿主也会统一卸载。
- 刻度住在滚动区左边一条 `--lcl-ftoc-gutter`(36px)宽的沟里(2026-10-30 起)。正文左边空白比沟窄时要自己让开,否则刻度压字:
  宿主在 `scrollContainer` 上打 `data-lcl-ftoc`(值是 `side`,窄到目录隐藏时摘掉,和有没有标题无关),写
  `.my-article[data-lcl-ftoc] { padding-left: max(24px, var(--lcl-ftoc-gutter)); }`。内容居中时的写法见手册 `ui-components.md`。
- 行节点 `.lcl-ftoc-item` 只在展开时存在,这些类名不是公共接口。
- 旧宿主整个 `ctx.ui` 不存在,一律 `ctx.ui?.mountFloatingToc(...)`;缺席时可继续显示正文,不必仿一份目录。

### View modes: ctx.ui.setViewModes (2026-10-19+)

Two to four ways to look at the **same thing** (Transcript / Notes / Summary, Document / Canvas, Day / Week / Month)
are a *view mode* switch. Every view puts it in the same place: the left end of the view's 32px head row. Do not
draw your own tabs for this on new hosts — report the modes and let the host draw them:

```js
ctx.registerView({ id: 'session', title: 'Session', mount(el) {
  const memo = loadMemo()                                     // remember per thing you show (record, file) — the host stores nothing
  const modes = ctx.ui?.setViewModes?.(el, {                  // el = the element mount() received
    modes: [
      { id: 'transcript', label: '转写', labelEn: 'Transcript', icon: 'audio-lines' },
      { id: 'notes',      label: '笔记', labelEn: 'Notes',      icon: 'notebook-pen' },
      { id: 'summary',    label: '纪要', labelEn: 'Summary',    icon: 'list-checks' },
    ],
    value: memo[recordId] || 'transcript',                    // a newly opened thing starts on the first mode
    onChange: (id) => { memo[recordId] = id; saveMemo(memo); show(id) },  // click, ⌥⌘V and the command palette all land here
  })
  if (modes) modes.actions.append(targetSelect, moreButton)  // your toolbar buttons: right end of the same row
  else drawOwnTabs(el)                                         // hosts up to 2.13.4: keep your tabs
  return () => modes?.dispose()
} })
```

- The host owns ⌥⌘V (Ctrl+Alt+V) to the next mode, one "View: X" command per mode in the palette, the hover hint,
  icons only under 480px of view width (only if every mode has a known `icon`), a "Current ▾" menu under 320px,
  and the phone top bar. `modes.set(id)` moves the switch when *you* switch (it does not call `onChange`);
  `modes.update(patch)` changes labels or the mode list (call it on a locale change if you pass one language only).
- `icon` is a name from the plugin icon vocabulary (`audio-lines` / `notebook-pen` / `list-checks` were added for
  this; `layout`, `page`, `code`… work too). `labelEn` is used in the English UI; otherwise `label` is shown.
- One switch per view, 2–4 modes; fewer or more throws (more than four belongs in tabs). Calling it again on the same
  view replaces the previous switch. The host removes it on disable / reload / view close.
- Filters ("All / Mine") and source switches are not view modes: draw those in your own content, not in this slot.

### Tooltips and motion tokens: ctx.ui.attachTooltip (2026-10-23+)

Hover hints use the host's own tooltip — the one on the host's buttons, sidebar rows and Ribbon — not `title` and not
a hand-made one. It appears after 300ms; while it shows, moving to a neighbouring element that also has one hands the
same tooltip over without replaying the animation; it closes 80ms after you leave; keyboard focus (`:focus-visible`)
shows it at once without animation; pressing or scrolling hides it.

```js
const tip = ctx.ui?.attachTooltip?.(exportBtn, ['Export', 'Saves a Markdown copy'], { side: 'bottom' })  // first line = title
if (!tip) exportBtn.title = 'Export'                          // older hosts: keep title
exportBtn.setAttribute('aria-label', 'Export')               // the tooltip does not name the element
// later: tip?.update('Export again'); tip?.dispose()        // the host also disposes on disable / reload
```

- `side`: `top` (default) / `bottom` / `left` / `right`; it flips when there is no room. Drop `title` on elements
  that have a host tooltip, or two tooltips stack.
- Your own motion (which moments need it, with code to copy: [motion.md](motion.md)): use the host tokens, not literal durations — `--ease-surface` (enter), `--ease-exit` (leave,
  accelerating), `--ease-calm`, `--ease-drawer`, `--duration-instant` / `fast` / `base` / `slow` (100 / 150 / 200 / 250ms),
  `--collapse-duration` / `--collapse-ease`, `--menu-enter-duration` 180ms / `--menu-exit-duration` 80ms. Leaving is shorter than entering;
  a state that can be interrupted uses `transition`, not `keyframes`, as long as its node stays; when each redraw replaces the
  node, a `transition` never runs: use `keyframes`, attached only to what just happened; don't tween width / height / padding / margin (use the collapse
  below or `transform`) and don't write `transition: all`; created / restored / scrolled-in content doesn't animate in;
  under reduced motion keep colour and opacity, drop translation and scale, and attach nothing of your own that has a delay (app
  2.15.16 and earlier cut durations, not delays).
- Motion the host applies for you (2026-10-25+, same page, standard markup, no keyframes or tokens needed): native
  `<details>` fades its content in / out (200ms, the collapse tokens) — opacity only, height is not tweened; native `<dialog>`
  (`showModal()`) and `popover` open like the command palette (120ms fade + 0.985 → 1 scale, backdrop fades in);
  `data-motion="enter"` on content that appears because the user just did something (a list they opened, a section
  they expanded) fades it in and lifts it 4px when it mounts (180ms). Don't put `data-motion` on what is there when the
  view opens, is restored or scrolls in. It animates the separate `translate` property, so your `transform` positioning
  is untouched. These host rules have zero specificity: your own `animation` / `transition` on the element wins; the
  host turns them off under reduced motion. Pages inside an iframe / webview don't get them.
- Rows one after another, a shake, a move (2026-12-26+, not in app 2.15.16 and earlier: there nothing moves, no fallback needed).
  `data-motion="list"` on a container: its direct children fade in and rise 8px, 25ms apart, from the sixth on together with
  the fifth, at rest within 250ms. `data-motion="shake"`: one sideways shake for a wrong answer (±4px, 240ms); it can run
  together with `enter` / `list` and adds to your `transform`. Set either only on the redraw where it just happened: in a
  template that is redrawn each time it plays each time. The host takes the value off `data-motion` when it is over.
  `ctx.ui?.slideFrom?.(el, from)`: slides `el` from `from` (its `getBoundingClientRect()` before the redraw) to where it is
  now in 250ms; interface zoom and reduced motion are handled, and without an old position it does nothing.
- Collapse (2026-10-26+): `data-motion="collapse"` + `data-open="true|false"` on the outer element, content in exactly
  one inner element. The host animates `grid-template-rows` 0fr ↔ 1fr with a fade (200ms both ways, interruptible, no
  height measuring); closed content is `visibility: hidden`. A chevron with `data-motion="chevron"` + the same
  `data-open` turns 90° when open (use a right-pointing one). The inner element clips while open; add `data-settled` to
  release it. React: `import { AnimatedCollapse } from '@lcl/components'`, `<AnimatedCollapse open={open}>{open && …}
  </AnimatedCollapse>` — keeps the last content while closing, unmounts after, skips the animation on first mount, sets
  `data-settled` itself. Don't measure `scrollHeight` and tween `height`.

### Drop indicators: ctx.ui.dropIndicator (2026-10-24+)

While dragging to reorder or into something in your own view, show the host's drop indicator — the same line and
"drop into" outline as the host editor, sidebar and tab bar, in the theme's `--signal-line` — instead of drawing one.
Moving to another drop point fades the old one out where it is and the new one in (unfolding from its near end); the
same drop point moving with a scroll follows without replaying; reduced motion turns the fades off.

```js
const drop = ctx.ui?.dropIndicator?.()                       // opts.host defaults to document.body
list.addEventListener('dragover', (e) => {
  const row = e.target.closest('[data-row]'); if (!row) return
  e.preventDefault()
  const r = row.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2
  drop?.line({ x: r.left + 4, y: (after ? r.bottom : r.top) - 1.5, w: r.width - 8 }, { key: `${row.dataset.row}:${after}` })
})
list.addEventListener('dragleave', (e) => { if (!list.contains(e.relatedTarget)) drop?.hide() })
list.addEventListener('drop', () => drop?.hide())
// a folder that takes the dragged item: drop?.zone({ x, y, w, h }, { key: folderId })
// later: drop?.dispose()  — the host also disposes it on disable / reload
```

- Coordinates are viewport px (clientX/Y, getBoundingClientRect); zoom and transformed ancestors are handled.
  `line({ x, y, w })` is horizontal with its top edge at `y`; `line({ x, y, h }, { axis: 'v' })` vertical.
- `key` names the drop point (row / slot id + side). Without it any coordinate change counts as a new drop point,
  so a scroll would replay the fade.
- Older hosts lack the method: keep your own line there.

**Landing after the drop (2026-10-25+, `drop.land`)**: after your drop handler has moved the row, let the host glide it
from where it was let go into its new place (160ms, decelerating, its lift shadow fading out; neighbours don't move;
reduced motion = it just appears). Record the grab point at dragstart and turn it into the release point at drop:

```js
let grab = null
list.addEventListener('dragstart', (e) => { const r = e.target.getBoundingClientRect(); grab = { x: e.clientX - r.left, y: e.clientY - r.top } })
list.addEventListener('drop', async (e) => {
  drop?.hide()
  const from = grab && { x: e.clientX - grab.x, y: e.clientY - grab.y }   // viewport top-left of the drag image
  await moveRow(id, target)                                               // your move + re-render
  if (from) drop?.land?.(() => list.querySelector(`[data-row="${id}"]`), from)
})
```

- `target` is the row element already in its new place, or a function that finds it: the host then checks on every DOM change (a MutationObserver, before paint)
  for up to ~1.2s and lands it once it is re-mounted or has a new parent / previous sibling (before it is painted there).
- Only the row's inline `transform` / `transition` / `box-shadow` are touched for the flight, then restored; disabling
  the plugin cancels pending and in-flight landings. Feature-detect `drop.land` — older hosts lack it.

### Selection bar: ctx.ui.mountSelectionBar and registerSelectionAction scopes (2026-10-13+)

Watched ordinary DOM reading surfaces share continuous line selection bands with chat, notes and result previews. Math is measured as a unit, while native Selection, keyboard extension and copying remain intact. Paint is outside the content DOM and is removed on dispose. Touch pointers and custom PDF/code-editor selection layers retain native paint; `watch: false` continues to use the plugin's own paint and manual `show()` / `hide()`.

The **selection bar** is the strip that appears over selected text. Chat, notes and any plugin view that opts in
show the same one: the view's own tools plus the shared actions — **Ask Tangu** (hands the text to the side chat
as a quote), **Translate** (result in a card under the selection), **Read aloud** (2026-11-21+, hosts with a
read-aloud setting), then a divider and up to three plugin actions placed on the bar, then **⋯** (the rest). Which
block comes first is the user's setting (Settings → Appearance → Selection menu); do not depend on the order.

**Give your own view the bar.** Do not draw your own popup menu on new hosts.

```js
ctx.registerView({ id: 'reader', title: 'Reader', mount(el) {
  el.innerHTML = '<div class="acme-reader" style="height:100%;overflow:auto">…</div>'
  const bar = ctx.ui?.mountSelectionBar?.(el, {
    view: 'reader',                                  // selection actions see 'acme:reader' as cx.view
    tools: [                                         // your own tools: icon buttons, or colour swatches
      { id: 'yellow', title: 'Highlight', color: '#ffd400', run: (sel) => { highlight(sel.text); window.getSelection()?.removeAllRanges() } },
      { id: 'note', title: 'Add a note', icon: 'annotate', run: (sel) => openNoteEditor(sel.text) },
    ],
    source: () => ({ title: doc.title, path: doc.vaultPath, page: currentPage }),   // optional: where the text is from
    // ask: (sel) => askWithPageNumber(sel.text),    // optional: replace what "Ask Tangu" does; false removes it
  })
  if (!bar) drawOwnSelectionMenu(el)                 // hosts up to 2.13.3: keep your old menu
  return () => bar?.dispose()
} })
```

- By default the host watches the DOM selection inside the element you pass: the bar shows on mouse-up and goes
  away when the selection collapses, the user clicks elsewhere or presses Esc. Selections in `<input>` /
  `<textarea>` / `contenteditable` never show it. On scroll, resize or zoom the bar (and a result card opened from
  it) follows the text, hides while the text is off screen and comes back with it; behind another tab the
  selection is lost so the bar closes, while an open result card hides until the view returns (2026-11-08+; older
  hosts close it on scroll).
- Content the host cannot see into (an `<iframe>`, a canvas, a PDF text layer you position yourself): pass
  `watch: false` and drive it — `bar.show({ text, rect })` with the selection's bounding box in **viewport pixels**
  (`range.getBoundingClientRect()` works as is; do not divide by zoom, the host compensates), `bar.hide()` when it
  is gone. `bar.update({ tools })` changes options on a live bar.
- To make a reported selection follow the text, also pass `getRect` (optional, 2026-11-08+):
  `bar.show({ text, rect, getRect: () => currentBoxOrNull })`. The host calls it whenever something may have moved
  and places the bar and its result card against it; return `null` while the text is off screen (the bar hides and
  returns with the next box). Cheap and side-effect free; a throw counts as `null`. Without it, `hide()` on scroll /
  resize yourself. Older hosts ignore the field.
- A tool is `{ id, title, icon?, color?, on?, run(sel) }`. `icon` is a name from the plugin icon vocabulary
  (`highlight` / `underline` / `strikethrough` / `annotate` / `copy` / `cite` were added for this; `edit`, `pin`,
  `bookmark`, `trash`… also work); `color` draws a round swatch instead. The host only draws the button — clear
  the selection (or call `bar.hide()`) in `run` once your tool has consumed it. No dropdowns: open your own UI
  from `run` if a tool needs more.
- The bar adds nothing to your DOM and takes nothing over (it floats above the page), so it coexists with
  `mountFloatingToc` and other mounts on the same element. The host disposes it on disable / reload.
- A view that never calls `mountSelectionBar` gets no bar: the host does not sniff selections globally.

**Add an action to the bar.** `ctx.registerSelectionAction` entries are listed behind "⋯" under "Plugins" unless
they ask for a spot on the bar (`placement: 'bar'`, below). With no `scope` they appear in notes only, exactly as
before; opt into more with the new optional fields:

```js
ctx.registerSelectionAction({
  id: 'define',
  title: ctx.getLocale?.() === 'en' ? 'Define' : '查词',
  icon: 'bookmark',
  scope: 'all',                                      // 'note' (default) | 'all' | 'own' | ['chat', 'acme:reader']
  when: (cx) => cx.length <= 40,                     // { view, editable, length } — not the text itself
  run: async (cx) => (await lookUp(cx.text, { signal: cx.signal })).markdown,
})
```

| `scope` | Listed in |
|---|---|
| omitted / `'note'` | v4 notes only |
| `'all'` | every view that shows the bar: notes, chat, plugin views that mounted one |
| `'own'` | only this plugin's own views (those that called `mountSelectionBar`) |
| `['chat', 'acme:reader']` | the named views. `'note'`, `'chat'` (main chat, side chat, Mini) or `'<pluginId>:<view>'`; a bare `'<pluginId>'` matches all of that plugin's views |

- `when` runs every time the bar opens: keep it synchronous and cheap. It gets the view, whether the selection
  can be replaced and its length — the text only reaches you in `run`, after the user picked your action. A throw
  or a non-true return leaves the action out; when nothing is listed the "⋯" button is not drawn.
- `run(cx)`: `cx.text`, `cx.markdown` (equals `text` outside notes), `cx.view`, `cx.editable`, `cx.source`
  (`{ title?, path?, sessionId?, page? }` when the view knows), `cx.signal` (aborted when the card closes),
  `cx.onDelta(chunk)` to stream into the card. **`cx.pagePath` is only set in notes** — an action that opted into
  other views must not assume it.
- The returned markdown goes to the host's result card. In an editable note the card offers Replace / Insert
  below / Copy / Discard and nothing is written until the user confirms; everywhere else the card is read-only
  (Copy / Close). You cannot bypass the card to write into a note.
- `output: 'none'`: you handle the result yourself (open a view, save a clipping) — the host shows no card and
  ignores the return value. Report failures yourself or throw: the host shows a toast with the error message.
- On desktop, a manual action with `output: 'none'` can set `secondaryTitle` to add an arrow beside the
  primary button. Both buttons share one slot, including under ⋯. In `run(cx)`, check `cx.trigger?.secondary`.
  Older hosts omit `trigger` and run the primary action. With a trigger, use `ctx.ui.popover(trigger.anchor, opts)`
  for a picker and dispose it when `trigger.signal` aborts. Call `trigger.confirm(label, tooltip)` after the
  operation succeeds. The label resets when the selection changes or the button unmounts.
- `ctx.app.openPluginSettings?.()` opens the settings page for the active installation ID.
  A database snapshot with `readonly: true` cannot be edited with `databases.mutate`. Check write results
  even when the flag is missing.

**On the bar, running by itself, card controls (2026-11-21+).** All optional; older hosts ignore them.

```js
ctx.registerSelectionAction({
  id: 'translate',
  title: { zh: '翻译', en: 'Translate' },             // string | () => string | { zh, en } — drawn in the current language
  icon: 'languages',
  scope: 'all',
  placement: 'bar',                                  // default spot: on the bar ('more' = behind ⋯, the default)
  auto: true,                                        // supports "Run on select" — the user turns it on, never you
  card: { language: true, source: true, speak: true },
  run: async (cx) => (await ctx.tangu.translate({ text: cx.markdown, language: cx.language ?? 'English', signal: cx.signal, onDelta: cx.onDelta })).text,
})
```

- `placement: 'bar'` is a default only. The user pins / unpins in ⋯ (a pin on each row), right-clicks a bar button
  ("Move to ⋯", "Manage selection menu…") or uses the table under Settings → Appearance → Selection menu
  (Bar / ⋯ / Hidden, drag to reorder); their choice always wins and is remembered. At most **3** plugin actions sit
  on the bar; the rest go behind ⋯ in install order and ⋯ says "N more did not fit · Manage". Core plugins sit with
  the host's actions before the divider and don't use those slots.
- `auto: true` only declares support (needs output `'preview'`). The switch is per action, off by default, in the
  card head ("Run on select") and the Settings table. It is a user-facing setting, not a security boundary (plugins run
  in the host's renderer): never flip it yourself. Your `scope` must reach a non-note view, or there is no switch at
  all. When on, a mouse selection that
  rests 400 ms (1–2000 characters, not in inputs) opens the bar and your card together and `run` gets
  `cx.auto === true`; a new selection retargets the same card and aborts the previous `cx.signal`; the same text in
  the same language is not requested twice in a session. With several switched on only the first in the user's
  order runs. Desktop only for now (phones don't run actions automatically). Notes don't run actions automatically
  either: there the card can write into the note. Disabling or reloading the plugin closes its open card and aborts
  the in-flight `cx.signal`.
- The host's own Translate gives way to plugin id `translation` when it is a host-shipped core plugin (even while
  disabled) or when it is enabled and has registered a selection action; it keeps the placement the user gave the
  host's Translate.
- `card.language` draws a target-language picker in the card head; the value reaches `run` as `cx.language` (English
  language names: `'English'`, `'Chinese (Simplified)'`, `'Japanese'`…). Initial value = the host's guess from the
  selection, then the user's last pick for this action. `card.source` shows the selection above the result (3 lines,
  click to expand). `card.speak` adds speaker buttons next to the original and the result (hidden where read-aloud
  is not available).
- `title` as a function or `{ zh, en }` needs this host: older hosts drop the whole action (console warning) when
  `title` is not a string. Set `minAppVersion`, or pass a string on older hosts.
- Read aloud yourself with `ctx.tts?.speak(text, { signal })` (see the host APIs reference).
- Hosts up to 2.13.3 ignore the new fields: the action stays note-only, sits under "AI ▾ → Plugins", and `cx`
  has only `text` / `markdown` / `pagePath`. Write `run` so it works with just those.

### Tool island: ctx.ui.mountToolIsland (2026-11-04+)

The capsule a "hold a tool and work" view (PDF annotation and the like) switches tools with — the same skin as the Mini window's top bar, a highlight that slides to the current tool, the shortcut letter in each button's corner. Centred at the top of `root`; docked at the bottom centre when `root` is narrower than 520 px.

```js
const isle = ctx.ui?.mountToolIsland?.(pageArea, {
  tools: [
    { id: 'hand', icon: 'hand', title: zh ? '抓手' : 'Hand' }, 'separator',
    { id: 'select', icon: 'mouse-pointer-2', title: zh ? '选择' : 'Select', key: 'V' }, 'separator',
    { id: 'highlight', icon: 'highlighter', title: zh ? '高亮' : 'Highlight', key: 'H' },
  ],
  active: 'select',
  onPick: (id) => { setTool(id); isle.setActive(id); isle.showRow(id === 'highlight') },
  slots: { topRight: findButton, bottomRight: pager },      // your own elements; the host wraps and places them
})
if (!isle) drawOwnBar(pageArea)                               // older hosts
else isle.row.append(colorDots)                               // the row under the island is yours
```

- Controlled: a click only calls `onPick`; call `setActive(id)` yourself (also for a temporary Space-held hand). `key` is display only — bind keys yourself.
- `icon` names: `hand`, `mouse-pointer-2`, `highlighter`, `underline`, `sticky-note`, `type`, `shapes`, `pen-line`, `eraser` (plus the rest of the vocabulary). `'separator'` draws a divider.
- `row` is usable at once; add children, don't replace its class. `showRow(open)`: in 180 ms, out 80 ms, no slide under reduced motion. It sits above the island while docked at the bottom.
- Clicks don't steal focus from your view; keyboard focus stays on the same button across `setActive` / `update`.
- Overlays `root` without taking it over (static `root` → `relative` while mounted, restored on `dispose()`). Leave ~56 px at the top of your content. Pass the non-scrolling frame as `root`; pointer events on the island bubble to `root`, so skip `e.target.closest('.lcl-isle-layer')` in pan / draw handlers. Wrong shapes throw `TypeError`; the host disposes it on disable / reload.

### Floats: ctx.ui.float (2026-11-07+)

Floating is a layer attribute: say what the thing floats over (`scope`), which corner (`anchor`) and what it is for (`role`); the host owns placement, stacking, enter/exit motion and drag-to-snap. Use it instead of your own `position: fixed` + z-index (transfer cards, "export finished" strips, a recording capsule).

```js
const f = ctx.ui?.float?.({ scope: 'space', anchor: 'bottom-end', role: 'panel', id: 'transfers', label: zh ? '传输' : 'Transfers' })
if (!f) drawOwnCard(viewRoot)                                   // older hosts
else { f.el.append(card); head.dataset.floatDrag = '' }         // content goes in f.el; data-float-drag = drag handle
// f.close() when done; the host closes all of yours on disable / reload
```

- `scope`: `'view'` = inside `host` (required, connected; static → `relative`), gone with the view. `'space'` = over the whole Space (all columns, above the splitters), hidden while another Space is open, back as it was; `space` defaults to the current one. `'window'` = over the whole window, kept across Space switches. Windows without a Space area (Mini, floating panels, view windows) show `'space'` at window level. Use the smallest scope that fits.
- `anchor`: `top-start | top-center | top-end | bottom-start | bottom-center | bottom-end` (default `bottom-end`), 12 px from the edges; the Space layer clears the tab bar (44 px) and the status / phone bottom bar.
- `role`: `'panel'` (default) stays at its anchor, later panels on top. `'notice'` stacks with other notices at the same anchor (8 px apart, first nearest the corner) and is announced (`role="status"`). Changing numbers (progress) → `'panel'`.
- `bare: true` = no host card skin. `id` = remember the user's dragged corner on this device (namespaced by plugin id). Drag needs 4 px, ignores buttons / inputs, snaps to the nearest anchor on release; `onAnchorChange(a)` reports it, `f.move(a)` moves it.
- Never takes focus, never closes itself. Enter/exit use the shared toast motion. Stacking: view floats < Space floats < window floats < menus < guide tips < dialogs < palette — never write literal z-index, use `var(--z-*)`.
- Wrong shapes throw `TypeError`; a disabled plugin gets a no-op handle. Desktop-level floats (over other apps) are host-only: no `'desktop'` scope for plugins.
- To float a whole registered **view** (not DOM you draw), use `ctx.workspace.open(viewId, { layer: { float: 'space' | 'window' | 'view', anchor } })` (2.13.8+; `'view'` needs `host`). Same layers and anchors; the host draws the card head (title, "Show in main panel", close) and your `mount` gets `view.surface` `'mini'` (Mini look, default) or `'floating'` (`form: 'main'`). Same view + `key` reopens that card with new params. Closed on disable / reload / unregister / `close()`. `space` cards are saved with that Space's layout (view, current params, look, key, anchor) and reopen after restart / on returning / on undoing "Reset layout" (late-registering views open when they register); "Reset layout" closes them. `window` / `view` cards are not restored (a `view` card is reopened by its host view on mount); their anchor is remembered per view + key.

### Pictures and videos of your own UI: ctx.ui.capture / ctx.ui.record (2026-11-19+)

For screenshots and demo videos made by a plugin (feature demos, "concept card + real UI" figures). The host reads the real composited pixels on screen, so host parts mounted in your view (Chat Box, Markdown editor, table, `tangu.mountChat`), canvases and web surfaces come out as drawn. **Desktop app only**: on web / mobile / older hosts both are `undefined` — always `ctx.ui.capture?.(…)`.

```js
const shot = await ctx.ui.capture?.(stage)                 // { bytes, mime: 'image/png', width, height, scale }
if (shot) await ctx.app.writeBytes?.(`${dir}/demo.png`, shot.bytes)    // into the vault (needs an open vault), or upload it
const rec = await ctx.ui.record?.(stage, { fps: 30, maxSeconds: 30 })   // resolves when the first frame is in
await runDemoSteps()                                       // drive your own UI; draw your own pointer if the demo needs one
const video = await rec?.stop()                            // { bytes, mime, width, height, durationMs, frames, stoppedBy }
```

- **Only your own surfaces**: the element must be inside your views (`registerView`), `ctx.ui.float` floats, your `openDialog` / `confirm` / `popover` / `contextMenu`. Host elements and other plugins' views → `not-owned`. Tool result cards, settings pages, embed renderers don't count yet. The host keeps this list itself; `data-*` attributes don't make anything yours.
- **Only what is on screen**: the whole element must be visible — not scrolled out of its scroller, not cut by a panel edge, not larger than the window (`clipped`), nothing that isn't yours on top (`covered`; your own floats, dialogs, popovers and `ctx.ui.contextMenu` menus are fine). For a figure bigger than a panel, stage it in a window-scope `ctx.ui.float` (or scale it down with a CSS transform) and capture that.
- **Density = the screen's** (2× on Retina / Windows 200%, 1× on a standard display). `opts.scale` only lowers it; read the result's `scale` for what you got. No upscaling.
- Waits two frames for your last DOM change to paint; await `document.fonts.ready` / `img.decode()` yourself first. No mouse cursor. Minimized / hidden window → `window-hidden`.
- **record**: checked once at the start; frame size fixed at the start (even, fitted into 3840 × 2160); follows the element once it has moved (frames taken mid-move are dropped: a dragged / scrolling element holds its last frame until it settles); while it is off screen, smaller than that frame, or the window is minimized the last frame is held (nothing else is recorded). Later overlays over it (menus, host toasts) are in the video. One per window (`busy`), no audio. Default MP4 / H.264 (`video/mp4;codecs=avc1`), WebM where H.264 is missing; `mimeType` picks one, unknown → `unsupported`. `fps` 1–60 (default 30; measured ~29 fps for a 2162 × 1728 region on an M-series Mac), `maxSeconds` 1–300 from the first frame (default 60; the video sits in memory until `stop()`). Auto-stop at `maxSeconds` → `done` resolves and `stop()` returns the same video; `cancel()` → `null`; disable / reload cancels; an encoder error drops it (`null`). `stoppedBy`: `stop` | `maxSeconds` | `detached`.
- Errors: rejection named `PluginCaptureError` with `code` ∈ `not-owned` `detached` `empty` `clipped` `covered` `window-hidden` `busy` `unsupported` `unavailable` `disposed` `failed`; a non-element / bad option type throws `TypeError` synchronously.
- It is a contract guard, not a sandbox (plugins share the renderer); don't try to capture host UI around it.

### Opening views: ctx.workspace.open (2.13.8+)

Where (`layer`) and what it looks like (`form`) written apart; `openView` / `openMiniPanel` / `openFloatingPanel` are fixed forms of it and keep working. Feature-detect `ctx.workspace?.open`.

```js
await ctx.workspace?.open('board', { layer: { dock: 'right' } })                     // = openView(…, { location: 'right' })
await ctx.workspace?.open({ view: 'board', params }, { layer: { float: 'desktop' } }) // Mini window (on top; pin: false = not on top, no edge folding; reused by view + key)
await ctx.workspace?.open('board', { layer: { float: 'desktop', pin: true }, form: 'main' }) // Floating Panel, on top only with pin
const r = await ctx.workspace?.open('board', { layer: { float: 'space' } })           // card over the current Space
await ctx.workspace?.open('pet', { layer: { float: 'desktop' }, form: 'bare' })       // desktop window (2026-11-26+, manifest desktopWindow; see references/desktop-window.md)
// r: { ok: true, layer, form, close? } (where it actually went) | { ok: false, reason: 'unknown-view' | 'unsupported' | 'unavailable' | 'limit' | 'disabled' }
```

- `registerView({ …, forms: { main: true, side: true, mini: { view: 'board-mini' } } })`: which looks the view supports. No `forms` = everything (as before). `mini.view` = this plugin's compact view (relative id) shown whenever the view opens in the Mini look; "Show in main panel" goes back to the view.
- Fallback: docked → the place decides the look (`form` ignored); unsupported → main → right → bottom / left·right → main → bottom / bottom → right → main; no bottom panel = right; mini-only views float over the current Space; no usable look at all (e.g. `forms: {}`) → `'unsupported'`. Compact views must belong to your plugin; a view without `forms` opened with `openMiniPanel` still shows itself (as in 2.13.7). Floating → `form` defaults to `'mini'` (`side` / `bottom` = `main`); mini unsupported → main, the view itself unsupported → mini.
- Web has no Mini window: `{ float: 'desktop' }` + mini becomes a window card. Phones: a half-height sheet; `form: 'main'` docks in the main area. Mini / Floating Panel windows cannot open the in-window layers (`unavailable`).
- `form: 'bare'` (2026-11-26+; check `ctx.workspace.forms?.includes('bare')`): no card head, the view draws everything. On the desktop layer it is a transparent desktop window ([references/desktop-window.md](desktop-window.md)); in-window layers, or when the desktop window is not allowed / possible, a bare card (`surface` `'floating'`). A view without `forms.bare` is treated as `mini`.
- Only your own views. Apart from `form: 'bare'`, `{ float: 'desktop' }` is just Mini / Floating Panel; `ctx.ui.float` still has no desktop scope. Bad shapes throw `TypeError`.

### Cards and grouped rows with ctx.ui.mountSurface

Open Settings → Developer options → Component gallery in developer mode to preview colors, motion and component options, and copy examples. Preview settings stay local. Feature-detect the method on older hosts.

Provide an empty mount point and one detached HTML element as `content`. Choose `card` for an individual item (low by default), `group` for a long list (each direct child of `content` is a row), or `list` for a transparent stack. Groups and lists default to flat. Optional `elevation` accepts `flat`, `low`, or `raised`. The user's flat mode takes priority.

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

Use `handle.update({ elevation: 'low' })` to keep the current rows and listeners or supply a new detached `content` to replace them. Call `dispose()` and clean up your own listeners on view teardown. Replacement at the same mount point and plugin disable also release the old surface. Use the host APIs for menus, dialogs and drag feedback so the host manages their temporary elevation.

### Settings parts: ctx.ui.mountSettingsPage / mountSettingsItem (2026-10-17+)

For any settings-like page (account, quota, diagnostics, preferences — inside `registerSettingsView`, `registerStoreView` or your own view) describe the page as data and let the host draw it with its own settings parts. Do **not** copy the host's `.settings-*` CSS into your plugin: the copy breaks on phones (blank gaps, controls pushed off the row) and never follows later host changes.

```js
const zh = ctx.getLocale?.() === 'zh'
const page = ctx.ui?.mountSettingsPage?.(el, { groups: [
  { id: 'quota', icon: 'gauge', title: zh ? 'AI 额度' : 'AI quota', desc: zh ? '今日和本周' : 'Today and this week',
    actions: [{ label: zh ? '充值' : 'Top up', kind: 'primary', onClick: () => openTopUp() }],
    items: [
      { type: 'meters', id: 'm', meters: [{ label: zh ? '今日' : 'Today', value: 0.69, caption: zh ? '每天 0:00 重置' : 'Resets daily' }] },
      { type: 'switch', id: 'fallback', title: zh ? '用完后继续' : 'Continue when used up', value: state.fallback,
        onChange: async (on) => { await save({ fallback: on }) } },            // reject → the switch flips back
      { type: 'choice', id: 'convert', title: zh ? '转入' : 'Convert', button: zh ? '转入…' : 'Convert…',
        options: [{ value: '5', label: '5%' }, { value: '10', label: '10%' }], onPick: (v) => convert(v) },
      { type: 'input', id: 'code', title: zh ? '兑换码' : 'Redeem code', placeholder: 'XXXX',
        button: { label: zh ? '兑换' : 'Redeem', onClick: (text) => redeem(text) } },
    ] },
] })
if (!page) drawOwnPage(el)            // hosts before 2026-10-17: keep your own page for one release
return () => page?.dispose()
```

- Item types: `switch`, `value` (read-only figure), `button` (`buttons: [...]`; `kind` primary / ghost / danger; optional `confirm: { title, message, confirmLabel, danger }`), `input` (+ optional `button` that receives the text), `segmented` (a setting with a few options; drawn as the view-mode pill, and an option with `disabled: true` greys out just that one), `select`, `choice` (picking **runs** something: a row of buttons on desktop, one button labeled `button` + a half sheet on phones), `stepper` (+ optional `button` that receives the number), `code` (code + copy button), `meters` (fractions 0–1, filled with the host action color), `state` (`empty` / `loading` / `error` with an optional retry `action`), and `custom` (`mount(el)` returns a cleanup; mount parts into it with `ctx.ui.mountSettingsItem`). A page-level `{ state }` replaces the groups (loading / signed out / failed).
- Every group and item needs a stable `id`. `update(schema)` replaces the whole description; rows keep their identity by id.
- Values: a defined `value` you pass is applied on every `update()`. Leave an `input` / `stepper` `value` out to keep what the user typed; pass `value: ''` to clear it. Callbacks may return a promise: buttons stay disabled until it settles; a rejected switch / segmented / select flips back.
- No colors, no text from the host: every label comes from you (both languages). `icon` takes vocabulary names; settings pages gained `bell`, `gauge`, `coins`, `clock`, `gift`, `user`, `shield`, `package`, `activity`, `message`, `plug`, `list-checks`.
- Layout is the host's: in a narrow pane switches, values, codes and single buttons stay at the right of the title; inputs, selects, steppers and two or more buttons move under it and fill the row; touch targets grow to 36 px on phones. Hosts before the round-8 fix decide this by **window** width (≤820 px), so in a 280 px right panel of a wide window the title is squeezed to one character per line — test your page in a narrow side panel. On Android the choice sheet is native; on the mobile web it is the host's sheet.
- Settings parts are rows (56 px with padding). Don't put them in a toolbar or a view head — use `ctx.ui.mountControl` there (next section). Their schema stays plain strings (it crosses to the native half-sheet): call `update(schema)` from `ctx.subscribeLocale` to follow a language switch.
- Lifecycle: same mount protocol as the other `ctx.ui.mount*` (element returned to you after `dispose()`, one mount per element, host disposes on disable / reload, callbacks stop after that). Malformed calls throw `TypeError` synchronously.

### Plugin settings page: ctx.registerSettingsPage (2026-11-18+)

Every installed plugin that has settings is listed under **Settings › Extensions › Plugin settings** (one sub-item per plugin, sorted by name; more than 8 → the 5 most recently opened plus "N more…"). Disabled plugins stay listed, greyed; their page is a "Disabled · Enable" card and stored values are kept. A plugin's page is: an identity card the host draws (icon, name, `version · Built-in / Store / Local`, "Open plugin" when the plugin has a Space, the on/off switch), then the plugin's settings drawn **only with host settings parts**. Uninstall and auto-update stay on the Plugins page; the plugin's detail page there only has a "Settings" button.

```js
ctx.registerSettingsPage?.({
  title: () => t('settingsTitle'),            // shown where the host lists your pages; functions follow the language
  keywords: 'timer 计时 pomodoro',            // Settings search finds your plugin by these
  mount(page) {
    const render = () => page.update({ groups: [
      { id: 'timer', icon: 'clock', title: t('timer'), items: [
        { type: 'stepper', id: 'focus', title: t('focus'), value: prefs.focus, min: 5, max: 60, step: 5, onChange: (n) => save({ focus: n }) },
        { type: 'switch', id: 'auto', title: t('autoNext'), value: prefs.auto, onChange: (on) => save({ auto: on }) },
      ] },
    ] })
    render()
    const off = ctx.subscribeLocale?.(render)
    return () => off?.()                       // page closed, plugin disabled or reloaded
  },
})
```

- Same part shapes and rules as `ctx.ui.mountSettingsPage` (stable ids, `update` replaces the whole description, rejected switch / select flips back, `custom` blocks for anything else). The host mounts your page when it opens and calls the cleanup when it closes or your plugin is disabled / reloaded; callbacks from an old page are not called after that.
- `id` defaults to `'main'`; registering the same id again replaces the page. One page is normal.
- Older interfaces still work and land on the same page: `registerSetting` rows → a "General" group (switch / stepper / text field, values in localStorage `plugin.<id>.<key>` as before); `registerSettingsView` panels → one group each with a `custom` block after "General". Engine plugins' manifest `settings.fields` are converted too (section → group, toggle → switch, select → select, number → stepper or text field, text → text field, textarea / image-list → custom blocks, note → a text line, link → an "Open" button). If a `registerSettingsView` panel only mounts `ctx.ui.mountSettingsPage`, switch to `registerSettingsPage`.
- **Don't imitate the host's `.settings-*` styles** in your own DOM: the parts are the host's and follow its layout per device; a copy breaks on phones and drifts.
- Older hosts lack it: `ctx.registerSettingsPage?.(…)`; else keep `registerSettingsView` + `ctx.ui.mountSettingsPage` (the built-in Voice input plugin does exactly this).

### Host parts: dialogs, toolbar controls, menus, popovers, empty states, icons, view head, i18n (2026-10-26+)

The host draws these for you so a plugin looks native without copying host CSS, hand-placing overlays or freezing strings. All of them are feature-detected (`ctx.ui?.confirm`, …), stop calling you after disable / reload, are cleaned up by the host on disable / reload, and throw `TypeError` synchronously on malformed input. Text fields take **PluginText**: a string, `() => string` (evaluated whenever the host draws) or `{ zh, en }` — the last two follow a language switch at once.

```js
const t = ctx.i18n.define({ zh: { title: '清单', newItem: '新建条目', del: '删除', delQ: '删除全部条目?' },
                            en: { title: 'Items', newItem: 'New item', del: 'Delete', delQ: 'Delete all items?' } })
const T = (k) => () => t(k)                               // a PluginText that follows the language
ctx.addStyle(`.my-card { border-radius: var(--radius-md); background: var(--bg-card); }`)   // removed on disable / reload

ctx.registerListSource({ id: 'items', title: T('title'), /* … */
  empty: { icon: 'list-checks', title: T('empty'), line: T('emptyLine'), action: { label: T('newItem'), icon: 'plus', run: add } },
  actions: [{ id: 'new', label: T('newItem'), icon: 'plus', primary: true, run: add }] })

ctx.registerView({ id: 'main', title: { zh: '清单', en: 'Items' }, mount(el) {
  const head = ctx.ui.setViewHead(el, { title: T('title') })           // the 32 px head row, title left, buttons right
  const body = el.appendChild(document.createElement('div'))
  const seg = document.createElement('span'), sort = document.createElement('span')
  ctx.ui.mountControl(seg, { type: 'segmented', value: 'all', onChange: setFilter,
    options: [{ value: 'all', label: T('all') }, { value: 'open', label: T('open') }] })
  ctx.ui.mountControl(sort, { type: 'select', value: 'new', label: T('sort'), onChange: setSort,
    options: [{ value: 'new', label: T('newest') }, { value: 'name', label: T('name') }] })
  const more = document.createElement('button')
  more.append(ctx.ui.icon('more', { size: 16 }))
  more.onclick = () => ctx.ui.contextMenu({ anchor: more, align: 'end' }, [
    { section: T('item') },
    { label: T('rename'), icon: 'pencil', shortcut: 'F2', run: rename },
    { separator: true },
    { label: T('del'), icon: 'trash-2', danger: true, run: async () => {
      if (await ctx.ui.confirm({ title: T('delQ'), danger: true })) removeAll() } },
  ])
  head.actions.append(seg, sort, more)
  // empty main area: the same empty state as the list source's
  const empty = ctx.ui.mountEmptyState(body, { icon: 'list-checks', title: T('empty'), line: T('emptyLine'),
    action: { label: T('newItem'), icon: 'plus', run: add } })
  return () => { empty.dispose(); head.dispose() }
} })
```

- **Dialogs.** `ctx.ui.confirm({ title, body?, ok?, cancel?, danger? })` → `Promise<boolean>` (true only for the main button; Escape, the backdrop, Cancel and plugin disable are false). `ctx.ui.openDialog({ title, body?, mount?(el), actions?, width?: 'sm' | 'md', onClose? })` → `{ update, close, dispose }`: 420 / 560 px, centered, the host's card surface and buttons (main one rightmost; `danger` + `primary` = red). Enter presses the main button (not from a textarea / another button / IME composition); focus starts on it, or on Cancel for `danger`. An action's `run` may return `false` (or a promise of it) to keep the dialog open; no `run` = just close. `mount(el)` returns a cleanup that runs when the dialog closes. On Android `confirm` is the native confirm sheet. Replaces `window.confirm` and hand-made `<dialog>`s (if you still use your own `<dialog>`: append it to `document.body`, and on hosts before the round-8 fix set `margin: auto` yourself or it opens in the top-left corner).
- **Toolbar controls.** `ctx.ui.mountControl(el, { type: 'segmented' | 'select', size?: 'toolbar', value, options: [{ value, label, icon? }], onChange, label?, disabled? })` → `{ update, dispose }`. Segmented = the same pill as view modes (2–5 options, 24 px). Select = a 28 px text button + ▾ without a border; it opens a listbox in the menu shell (current option ticked in `--accent-ink`, ↑↓ / Home / End / Enter / Escape, a search field from 6 options on); Android opens the native sheet. Picking moves the control at once and then calls `onChange`; `update({ value })` sets it from your side. Settings parts are not for toolbars.
- **Menus.** Menu sections become groups on the native sheet. `ctx.ui.contextMenu(x, y, entries, opts?)` or `ctx.ui.contextMenu({ anchor, align?: 'start' | 'end', side?: 'bottom' | 'top' }, entries, opts?)`. Entries: rows `{ label, run, icon?, shortcut?, checked?, disabled?, danger? }`, `{ separator: true }`, `{ section: 'Heading' }`. Icons are 13 px and muted; once any row has one, rows without keep the gap. Leading / trailing / doubled separators and headings with no rows under them are dropped. `opts.onClose` runs once however it closed; clicking the anchor again closes it. Android uses the native sheet for single picks. With `keepOpen`, the host renders a web menu. Calling `update` while the sheet is open switches to the web menu and discards any late sheet result. Before 2026-10-26 the host dropped every field but label / run / checked / disabled / danger, and took only (x, y).
- **Popovers.** `ctx.ui.popover(anchor, { mount(el), side?, align?, label?, onClose? })` → `{ update, dispose }`: the host's `.ui-popover` surface (same material as menus, so themes that frost overlays apply to it too), placed under / above the anchor, kept on screen, UI zoom handled, Escape / click outside / window blur close it, one open at a time. `update()` re-measures the anchor. Don't position overlays yourself: `OverlayAt` / `clampMenu` are host internals a plugin can't import.
- **Icons.** One vocabulary (`PluginIconName` in the types) for Spaces (`space.json` `icon`), list rows and actions, menus, settings groups, view tabs, view modes, toolbar controls, empty states and `ctx.ui.icon(name, { size })`, which returns a fresh `<svg>` in `currentColor`. The first call for a given name returns it sized but empty and fills the paths in a microtask, before the next paint (2026-11-15+): append it as it is, and call `icon` again for each copy instead of cloning or serializing it in the same tick. It now includes the Space names (`bot`, `inbox`, `book-open`, `calendar-days`, `file-text`, `folder-open`, `layout-grid`, `sparkles`, `boxes`, `list-todo`, `server`, …) and `pencil`, `trash-2`, `download`, `upload`, `search`, `check`, `x`, `settings`, `external-link`. An unknown name falls back where it is used and is reported once per plugin in the console (`[my-plugin] unknown icon "list-check" (did you mean list-checks?)`). Before 2026-10-26 `space.json` only knew 30 names of its own and fell back to a stack of boxes silently.
- **Empty states.** `ListSourceContribution.empty = { icon?, title, line?, action?: { label, icon?, run } }`: on a desktop the sidebar then writes nothing while one of your Spaces is open (your main view explains it — draw the same with `ctx.ui.mountEmptyState(el, { icon?, title, line?, action?, secondary?: { label, run }, examples?: [{ label, note?, run }] })`; `examples` (2026-11-02+, up to 3) are sample lines people can click, usually to put that sentence into your input rather than create something); on a phone, where the list is the whole page, the host draws this empty state in the list. Without it the sidebar says "Nothing here yet". Don't borrow the host's `.empty-state` class names: they only look right when some host view happened to load that CSS first.
- **Web page card (2026-10-28+).** `ctx.ui.mountWebCard(el, { name, status?: { label, tone?: 'neutral' | 'ok' | 'muted' | 'danger', dot?: 'running' | 'stopped' | 'failed' }, address?: { text, icon?: 'globe' | 'file', struck?, muted? }, note?, thumbnail?: { url, version? } | null, placeholderIcon?, actions?, trailing?, menu?, layout?: 'card' | 'row' })` → `{ update, dispose }`: the body the host draws for HTML files and local servers in chat (thumbnail, name with a status pill, one address line, one note line, buttons left and right, a ⋯ menu). Buttons are `{ label, icon?, variant?: 'primary' | 'danger', disabled?, run }` (at most 6 per side); `menu` takes `contextMenu` entries. The host captures `thumbnail.url` (http(s) only) in a hidden window and caches it by `url` + `version` — change `version` when the page changes; without a picture it draws `placeholderIcon`. `layout: 'row'` is one list row (small thumbnail, two lines, ⋯; no note or buttons). `update(patch)` merges: a key you pass with `undefined`, `[]` or `null` clears it (drop the ⋯ with `menu: undefined`). Use it inside a tool result card, a view or a list rather than copying its look.
  ```js
  const card = ctx.ui.mountWebCard?.(body, {
    name: page.name, status: { label: T('live'), tone: 'ok' }, address: { text: page.url },
    thumbnail: { url: page.url, version: page.updatedAt },
    actions: [{ label: T('open'), icon: 'external-link', run: () => open(page.url) }],
    menu: [{ label: T('takeDown'), icon: 'trash-2', danger: true, run: takeDown }],
  })
  ```
- **View head.** `ctx.ui.setViewHead(el, { title?, actions? })` → `{ update, actions, dispose }`: the same 32 px row `setViewModes` draws, without needing view modes. Title left (after the mode switch if any), your buttons right (`handle.actions` or `actions: [el, …]`). Both can be used together; the switch comes first.
- **Styles.** `ctx.addStyle(css)` → `{ update(css), dispose }` instead of `document.head.append(style)`: removed on disable / reload.
- **Bare elements (2026-10-29+).** Inside a view's mount element, a `<button>`, `<table>` or `<h1>`–`<h4>` with no `class` takes the host look with no CSS of yours: a button looks like a plain `.btn` (outline, ink on hover, dimmed when disabled), a table like the Markdown table of notes and chat (muted medium-weight header, half-strength rules), headings use the UI title / heading / body sizes. `<input>` / `<select>` / `<textarea>` already followed the host's form baseline. Your styles always win: a classed element is left alone, and the layer has zero specificity, so any rule from `ctx.addStyle` (even `:where(button)`) beats it. Main and destructive actions stay `.btn.primary` / `.btn.danger`. Not covered: buttons in the view head (outside the mount element), anything inside a host part or a `.ctx-menu` you build, iframe / webview pages.
- **Failed mount card (2026-10-29+).** When a view's `mount` throws, or the Promise it returns rejects, the host shows a card in that view: "Plugin view failed to load", the error's first line (the full stack is in the console) and Retry. Retry runs only that view's `mount` again; the plugin isn't reloaded and its other views and panels keep running. The host can't clean up listeners or timers you set before the throw, so clean them up yourself or set them after the step that can fail.
- **Messages.** `ctx.i18n.define({ zh, en })` → `t(key, vars)`: current language → Chinese → the key (the host's chain), `{name}` placeholders from `vars`; keys present in `zh` but missing in `en` are reported once. Pass `() => t('key')` wherever a PluginText is taken; read `t()` in your own drawing code and redraw from `ctx.subscribeLocale`. Before 2026-10-26 list-source titles, action names and view titles took strings only, frozen at registration.
- **React / Vue plugins: `ctx.ui.mount(name, el, props)`** → `{ update(patch), dispose() }` for `'menu' | 'popover' | 'dialog' | 'segmented' | 'select' | 'emptyState' | 'webCard' | 'icon'`, with props typed by `PluginUiParts`. Mount on a ref and dispose in the effect cleanup:

  ```tsx
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => { const h = ctx.ui.mount('select', ref.current!, { value, options, onChange }); return () => h.dispose() }, [])
  ```

  `'menu'` / `'popover'` open anchored at `el` (or `props.anchor`) while mounted; `'dialog'` ignores `el`. Plugins never get the host's React components (a second React can't share the host's instance): don't bundle copies of the host's menus, overlays, dialogs, icons or i18n — they freeze at the day you copied them and miss later fixes (exit motion, materials, edge clamping).

### 白板层 ctx.ui.mountBoard / ctx.ui.boardToSvg(2026-10-10 起)

要在自己的内容上**手写 / 圈画**(PDF 页、图片、时间轴)时,不要自己做笔迹:`ctx.ui.mountBoard(el, opts)` 把宿主的白板引擎
(和 `.excalidraw.md` 白板同一个,同样的七支笔与笔触)挂成一块**透明、没有工具栏**的层,盖在你的内容上。
画出来的就是白板元素 —— 原样(JSON)存、原样交回,能和真白板互相粘贴。

```js
if (ctx.ui?.mountBoard) {                                  // 老宿主没有:不出「手写」入口,别仿一个
  const board = ctx.ui.mountBoard(layerEl, {
    scene: { elements: saved },                            // 上次存的元素,原样交回
    viewport: { scrollX, scrollY, zoom },                  // 画布上的点落在 (点 + scroll) × zoom 处(相对 layerEl 左上角,CSS 像素)
    tool: 'freedraw', pen: 'fountain', theme: 'light',     // 底下的内容深色模式也是浅色的(PDF 页)就钉 'light',否则引擎会给笔迹反色
    onChange: (scene) => saveSoon(scene.elements),         // 落笔途中每帧都来 → 自己攒一下再存
    onWheel: (ev) => scroller.scrollBy(ev.deltaX, ev.deltaY), // 这层吃指针、不吃滚轮:滚轮 / 捏合原样交给你
  })
  scroller.addEventListener('scroll', () => board.update({ viewport: currentViewport() }))
  // board.update({ tool: 'eraser' }) / board.update({ pen, strokeColor, strokeWidth }) / board.undo() / board.redo()
  // 视图卸载、或退出手写:board.dispose()
}
```

- **视口归你。** 这层自己不滚不缩:你的滚动容器、缩放控件变了就 `update({ viewport })`;引擎自己挪了视口会被拉回你给的值。
- **界面缩放宿主替你抵消了。** 用户把界面调到 110% 之类(⌘+)时,`viewport` 仍按 `el` 自己的 CSS 像素给;你自己从 `getBoundingClientRect()` 换算视口时要除以 `el.currentCSSZoom`(矩形是缩放后的,`offsetWidth` 这类不是)。
- **坐标系归你。** 元素的 `x` / `y` 是画布坐标。想让笔迹跟着内容走(换缩放、换窗口宽度都不偏),存之前换成你内容自己的坐标(PDF 用页内 pt),挂载时再换回来;只平移 `x` / `y` 即可,别动 `points`。
- `tool`:`selection` `freedraw` `eraser` `text` `rectangle` `ellipse` `arrow` `line`;`pen`(仅 `freedraw`):`default` `finetip` `fountain` `marker` `highlighter` `thick-thin` `thin-thick-thin`。`strokeColor` / `strokeWidth`(引擎线宽 0.5 / 1 / 2 / 4)覆盖这支笔自带的。
- `onChange` 只在**元素**变了时来(画完一笔、擦掉、撤销),视口变化和你自己 `update({ scene })` 推进去的不算。`getScene()` 不含已删除的元素。
- `update({ scene })` 是「从盘上重载」:整份替换、不进撤销栈。
- 不接管全局快捷键:撤销 / 重做由你接按键(或放按钮)再调 `undo()` / `redo()`。
- `dispose()` 幂等,之后 `el` 立刻归还(见上「dispose 契约」);插件禁用 / 重载时宿主统一卸载。**退出手写前先 `getScene()` 存一次。**
- 参数不对(没给 `scene.elements` / `viewport` 不是三个有限数且 `zoom > 0`)同步抛 `TypeError`。

**不在手写时怎么显示笔迹**:`await ctx.ui.boardToSvg({ elements }, { theme: 'light', padding: 4 })` → `{ svg, x, y, width, height } | null`(空场景是 `null`)。
`x` / `y` / `width` / `height` 是这幅画在画布坐标里的包围盒(含 `padding`):把 `svg` 放在 `(x + scrollX) × zoom`、宽 `width × zoom`,就和白板层里的位置重合。
荧光笔要和底下的内容「正片叠底」才不盖字:给白板层的容器和静态 SVG 都加 `mix-blend-mode: multiply`,并保证它们到内容之间没有新的层叠上下文。

参考实现:`forsion-plugin-pdf-reader` 的 `src/ink.ts`(整份文档一张连续画布、按页拆存、静态图与导出)。
仪器:宿主 `frontend/src/amadeus/plugins/boardSurface.test.ts` / `boardCtx.test.ts`;真 Electron 见 PDF 阅读器插件仓的 `npm run verify`。

### 仪表盘 ctx.dashboard(2026-09-01 起)

插件能拿到**真的** Dashboard(dashboard3 网格 / 卡片 / 排版台,不是自己画的仿制品)。
**两条路线,按「要不要住进笔记库」分**:`ctx.dashboard.mount(el, opts)` 渲在插件自己的容器里、**不依赖笔记库**;
`ctx.dashboard.source(recipe, opts)` 把配方编译成真 `.dashboard.md` 字节、**需要已打开的笔记库**。

```js
// 路线 A —— 在插件自己的视图容器里渲染,**不依赖笔记库**(库开没开、有没有库都能用)
ctx.registerView?.({ id: 'overview', title: '总览', mount(el) {
  return ctx.dashboard?.mount?.(el, {
    recipe,                                   // 配方见下
    layoutText: saved,                        // 上次存下的整页文本;首次传 null
    onLayout: (text) => ctx.saveData?.({ layout: text }),   // 用户在排版台手排后交出整页文本
    locked: true,                             // true=成品页(只看);false=排版台(可拖可改)
  })                                          // 返回卸载函数 —— 正好当 mount 的 disposer(调用后 el 立刻归还,见「dispose 契约」)
}})

// 路线 B —— 编译成一份真 `.dashboard.md` 字节,落进库、用原生 tab 打开(**需要已打开的笔记库**)
const r = ctx.dashboard?.source(recipe, { existingFileText })   // {ok:true,text} | {ok:false,error}
if (r?.ok) {
  const p = `${ctx.app.workFolder()}/总览.dashboard.md`
  await ctx.app.writeFile(p, r.text)          // ⚠️无库会 reject,见上表
  ctx.app.openFile?.(p)                       // amadeusNav 把 .dashboard.md 路由到原生 Dashboard tab
}
```

**配方(`recipe`)的卡片只有四种**:

| kind | 字段 | 说明 |
|---|---|---|
| `stat` | `id / label / value / unit?` | 数字卡。`value` 是**字面值**(插件自己算好的字符串),不是查询表达式 |
| `section` | `id / label` | 分节标题 |
| `text` | `id / md` | 一段 markdown |
| `view` | `id / type / params?` | 嵌一个视图 |

- ⚠️**卡 `id` 是跨次稳定契约**:手排布局按卡 id 保留。id 变了 = 那张卡的位置/尺寸丢失,用户白排一次。
  别拿数组下标或本地化字符串当 id。
- 路线 B 再生成时**把现有文件字节传 `existingFileText`**:用户手排的布局(`dashboard3`/`dashboard3x`)与页面筛选会存活;
  读不懂的现有布局会**拒编译**(`ok:false`)—— 宿主绝不拿默认值覆盖用户布局,所以 `ok:false` 要如实报给用户,别静默重写。
- 围栏格式与 frontmatter 词表**留在宿主**(格式无版本契约,手抄 = 将来破兼容)—— 只出配方,别自己拼 `.dashboard.md` 文本。
- 旧宿主没有,两条都要可选链:`ctx.dashboard?.mount?.(…)` / `ctx.dashboard?.source(…)`,并备一条降级 UI。

### 原生多维表 ctx.table.mount(2026-09-05 起)

面板里的表格不用再手搓 `<table>`:给**一份规格**,宿主用真的多维表渲(筛选 / 搜索 / 隐藏列 / 排序 / 统计
一样不少),**不依赖笔记库** —— 与 `ctx.dashboard.mount` 同一路线(远程系统面板也能用)。
表是**只读**的:没有加行 / 加列 / 删行,单元格也编辑不了。

```js
const spec = {
  id: 'models',                                   // 槽位键:同 id 再来 = 更新,不是重挂
  columns: [
    { key: 'name',  label: '模型', kind: 'text', width: 200 },
    { key: 'calls', label: '调用', kind: 'number' },
    { key: 'state', label: '状态', kind: 'select', options: [{ value: 'on', label: '启用', color: 'green' }] },
  ],
  rows: models.map((m) => ({
    id: m.id,
    attrs: { 'data-id': m.id },                   // 落到行元素上,既有的事件委托照常收得到
    cells: {
      name:  { text: m.name, sub: m.slug, avatar: { src: m.icon, letter: m.name[0] } },
      calls: { text: '58.5 万', sortValue: 585000 },   // 显示归 text,排序归 sortValue
      state: m.enabled ? 'on' : 'off',
    },
  })),
  actionsLabel: '操作',
  actions: (row) => [{ act: 'm-edit', label: '编辑', attrs: { 'data-id': row.id } }],  // 真 <button data-act>
  empty: '还没有模型',
  onRowOpen: (row) => openDetail(row.id),         // 行点击 / Enter(点在按钮、链接上时不触发)
  onSort: (s) => { state.sort = s },              // 用户改了排序 → 面板自己记一份
}

const h = ctx.table.mount(el, spec)               // 同步返回 { update, dispose }
refresh = (rows) => h.update({ ...spec, rows })   // 数据刷新走 update:排序/筛选/列宽存活
// 视图卸载时 h.dispose()(幂等,之后 el 立刻归还;插件禁用时宿主也会统一卸掉)
```

- **数据刷新一律 `update(spec)`,不要 dispose 了重挂** —— 用户当前的排序 / 筛选 / 隐藏列 / 列宽住在表自己的
  状态里,重挂就全没了(面板每次重绘都清一次 = 用户没法用)。
- **单元格里不许出现 HTML 字符串**:`text` 只收字符串/数字,装饰走 `sub` / `tone` / `dot` / `mono` / `title` /
  `avatar` / `href` 这些字段。规格非法(没列 / 行缺 id / `text` 不是基元)**当场同步抛**。
- `sortValue` 是给复合文案用的:显示 `58.5 万`、排序按 `585000`。不给就按字面排(「585000 < 9」那种)。
- `onRender(root)` 是**只读**回调(挂懒加载观察器一类):表是宿主的 React 树,**往里塞/删节点会在下一次
  `update()` 的对账里被抹掉**。头像懒加载的正确姿势是「拿到 src → 改规格 → `update()`」。
- `sort` 只吃首份规格;之后用户在表头改的排序归表自己记,`update()` 不冲掉它(所以要在 `onSort` 里同步面板状态)。
- 列的 `align` / `nowrap` 只有降级路径认(原生表有自己的列宽 / 对齐语汇);`row.className` 两条路径都认(原生路径并进行的 className)。
- 行只是分页 / 截断的一片(服务端分页、按页切)就标 `partial: true`:原生表整条工具栏(筛选 / 搜索 / 导出 / 视图设置)不给 —— 它们只会看到本页并给出错误的数据视图;表头排序照留(本页内)。
- 规格里的 `attrs`(行 / 格 / 头像 / 动作)只放行 `data-*` / `aria-*` / `title` / `id` / `role` / `tabindex` / `lang` / `dir` / `hidden` / `class`;`on*` / `style` / `src` / `href` 一律丢弃,`data-act` / `type` / `disabled` 这类固定属性不可被 attrs 覆盖。
- **规则行折叠 `fold`(2026-09-21 起,先查 `ctx.table.caps?.fold`)**:`fold: { by: ['user'], time: 'at', minutes: 30 }` =
  `by` 各列值全等、且 `time` 列落在同一个 30 分钟**本地时钟**窗口(:00 / :30)的行收成一条**汇总行**,点开展开成员行
  (`by` / `time` 至少给一个;`minutes` 缺省 30)。通用汇总:数字求和、日期画「最早 – 最晚」、其余列出包含的值与次数;
  想自己定某几列的汇总格就给 `fold.summary = (rows) => ({ cost: { text: '-2.62', tone: 'amber' } })`(`text` 原样显示,
  没给的列走通用汇总;回调在渲染期被调,别做重活)。表头排序作用在**汇总值**上。`update()` 里改了 `fold` 会立即重折
  (与 `sort` 相反:折叠规则跟宿主走,面板的时间窗控件靠它)。`partial` 的表要**按折叠单元分页**、把整单元的成员行一起给,
  否则一个单元会被页边切成两半。宿主不认 `fold`(没有 `caps.fold`)时字段被静默忽略 = 成员行平铺。
- 旧宿主没有:`if (ctx.table && ctx.table.mount) { … } else { 画自己的经典表格 }`。整个 `ctx.table` 会**不存在**
  (不是空壳),抛出来的错也当「宿主不收」处理 —— 两种情况都走降级 UI。


### Split selection tools and shape corners (2026-11-12)

A `mountSelectionBar` tool may declare `menu: { title, open(sel, anchor) }`. The primary button still calls `run(sel)`. Its separate arrow calls `menu.open` with the actual button element, ready for `ctx.ui.popover(anchor, ...)`; never find anchors by inspecting host DOM. ArrowRight on the primary also opens its menu; Enter/Space operate either button. A child menu consumes Escape before the bar closes. Supply `title` in the current locale. Older hosts ignore menu, so retain a usable primary action or a fallback menu entry. Capture selection data when opening a menu that consumes it, and dispose menus when the view unloads or the plugin stops; never apply a stale selection.

```js
{ id: 'underline', title: t('underline'), icon: 'underline',
  run: (sel) => underline(sel),
  menu: { title: t('colors'), open: (sel, anchor) => openColors(sel, anchor) } }
```

`mountBoard` and `handle.update` accept optional `roundness: 'sharp' | 'round'`, forwarded to the engine's next-shape `currentItemRoundness`. Omission preserves the existing default. It never rewrites elements already in the scene. To edit an existing rectangle, preserve its complete element data and explicitly update the scene; do not normalize old scenes to a new corner style.

## Chat parts (2026-12-28+)

The pieces the host's own chats are made of. Use them for any conversation your plugin shows: people, groups, a bot, a comment thread. You pass data and callbacks; the host draws and redraws on a language or theme change; for a new picture, `update` with its address.

```js
const T = (zh, en) => ({ zh, en })
const openCard = (person, anchor, from, mine) => ctx.ui.openProfileCard?.(anchor, {
  name: person.name, avatar: person.avatarUrl, subtitle: person.title, from, side: mine ? 'left' : 'right',
  rows: [{ id: 'city', label: T('城市', 'City'), value: person.city }],
  actions: [{ id: 'chat', icon: 'message-circle', label: T('私聊', 'Message'), run: () => openChat(person.id) }],
})

const list = ctx.ui.mountMessageList?.(listEl, {          // listEl: flex: 1; min-height: 0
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
list?.patchItem(lastId, { foot: T('已读', 'Read') })      // redraws that message only

const bar = ctx.ui.mountContactBar?.(barEl, { name: 'Launch', icon: 'hash', status: { label: T('5 人', '5 people') },
  action: { icon: 'users', label: T('成员', 'Members'), run: toggleMembers } })
const rows = ctx.ui.mountConversationList?.(sideEl, { items: chats, selected: currentId, onOpen: open })
rows?.update({ selected: nextId })
return () => { for (const part of [list, bar, rows]) part?.dispose() }   // the view's cleanup
```

- Feature-detect each method on its own; older hosts, and hosts without the chat interface, lack them. A wrong shape throws `TypeError` at the call. Every handle has `update(patch)` and `dispose()`; once `dispose()` returns, your elements are out and the handle and any button you kept do nothing. The host disposes for you when the view, dialog, popover or float around the part closes, when something else is mounted on the same element, and when the plugin is disabled.
- **Avatar addresses**: only `blob:`, `data:image/` (png, jpeg, gif, webp, avif, bmp) and `https:` are drawn; anything else counts as no picture, so the icon or the first letter shows. An `https:` picture is fetched by the viewer's own computer, so the image host learns their network address; if that matters, download it first and pass a `blob:`.
- Text is a `PluginText` and is always drawn as text, never parsed as HTML. Icons are names from the icon vocabulary (`hash`, `users`, `at-sign`, `square-user`, `reply`, `ellipsis` and so on).
- **Message list.** Items are messages, `{ id, kind: 'note', text }` (a centred grey line) or `{ id, kind: 'block', content }` (a row of your own). The host works out the time lines (a gap of 5 minutes, the day on the first one) and the grouping (same `author.id`, nothing in between). `text` is plain text; `before`, `content` and `below` take your own elements, which the host only moves in and takes out; one element has one place. Actions are drawn only when you pass `onAction`: beside the bubble on hover, and always visible under the attachment and the small text on touch screens.
- **Several bubbles, one message.** When someone writes a few short paragraphs, pass `bubbles: [{ text }, { content: el }]` instead of `text` / `content`, one entry per bubble. `ctx.ui.splitChatText?.(raw)` gives the strings the host's own chats would split into: blank lines separate bubbles, and text with code, a table, a heading, a quote or a formula stays whole. The quote (`before`) goes into the first bubble; actions, small text, picture and time are drawn once.
- Rebuilding `items` from scratch is fine: the host compares by id and value and redraws what changed. Elements compare by identity, so keep passing the same one while nothing changed. Texts written as functions are read again on every update.
- `el` needs a definite height. The host never scrolls: use `handle.scroller`, which is there as soon as you mount. After `onReady`, `update()` and `patchItem()` return with the DOM up to date, so you can measure right away (not from inside a React effect: the draw then happens a moment later).
- **Profile card.** One at a time, the host's own cards included. It closes when its anchor leaves the page, and `onClose` runs once the card is off the page. Calling it again for the same anchor while it is open closes it, so `onProfile` can call it every time. An action closes the card unless `run` returns `false`. On a phone it is a bottom sheet.
- **Conversation rows** keep the order you give. The "more" button and right-click appear only when you pass `onContextMenu(id, at, anchor)`; hand `at` to `ctx.ui.contextMenu(at.x, at.y, entries)`.
