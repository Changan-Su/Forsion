---
title: Floating Panel 开发
description: 第六种面板表面、跨端行为与插件 API。
---
# Floating Panel 开发

Floating Panel 是工作区的第六种面板表面，适合设置、商店、成就、反馈和插件的独立工具页。它不参与 Dockview 布局，也不占用主区标签：

桌面 Floating、Mini 与从 Dockview 拖出的独立窗口都是已运行应用的卫星窗口，必须直接显示目标内容，不得重播只属于 Forsion 主窗口首次启动的品牌 Splash。

- macOS / Windows：宿主创建独立的原生顶层窗口（不随主窗口最小化或隐藏），可拖动、缩放、最小化和关闭；相同 `id` 再次打开会聚焦并更新现有窗口。
- Web：宿主在当前页面上方显示固定居中的面板，不支持拖动；主工作台仍留在后方。
- 移动端：不模拟桌面窗口，继续使用全屏二级页面。

插件先用 `ctx.registerView()` 注册普通 DOM 视图，再用相对 view id 打开 Floating Panel。宿主负责添加 `plugin:<pluginId>:` 命名空间，并负责原生窗口 / 网页浮层的外框，插件不能打开或覆盖其他插件的视图。

```js
ctx.registerView({
  id: 'inspector',
  title: 'Inspector',
  mount(el, view) {
    el.textContent = `Surface: ${view?.surface}`
  },
})

ctx.registerCommand({
  id: 'open-inspector',
  title: 'Open Inspector',
  run() {
    ctx.openFloatingPanel?.('inspector', {
      title: 'Inspector',
      params: { source: 'command' },
      width: 880,
      height: 640,
    })
  },
})
```

`openFloatingPanel` 选项：

| 字段 | 含义 |
| --- | --- |
| `title` | 窗口/面板标题；缺省使用注册视图的标题 |
| `params` | 可序列化的实例参数 |
| `width` / `height` | 桌面原生窗口的期望尺寸 |
| `minWidth` / `minHeight` | 桌面原生窗口的最小尺寸 |

`mount(el, view)` 在该表面收到 `view.surface === 'floating'`。`getParams`、`setParams`、`onParamsChanged` 与主面板一致；`showInMainPanel()` 把当前参数交回主工作区。Floating 不提供 `extendView`。窗口关闭或插件停用时，宿主调用 `mount` 返回的清理函数，所有订阅都要在这个函数里清掉；已打开的插件视图被反注册后，对应窗口/网页浮层自动关闭。

2.13.8 起也可以写成 `ctx.workspace.open(viewId, { layer: { float: 'desktop' }, form: 'main' })`,开的是同一扇(窗口 id 同为视图类型,带 `key` 时再加上 key)。Floating Panel 缺省**不置顶**:要盖在别的应用的窗口上,写 `layer: { float: 'desktop', pin: true }`;之后不带 `pin` 再开这一扇会撤掉置顶。视图声明了 `forms` 且不支持 `main` 时,这一句按回落规则开成 Mini。规则见[插件开发](./plugin-development.md)「统一打开入口」。

`size: { width, height }` 定窗口大小。开在窗口里的浮层(`layer: { float: 'window' }`、`form: 'main'`)也认这个 `size`(缺省 640 × 480),窗口放不下时宿主把卡片夹在浮层可用区内;老版本宿主会忽略它。

要一扇透明、没有卡头、浮在其他应用上面的小窗(桌宠、悬浮挂件),用 `form: 'bare'`,见[桌面小窗开发](./desktop-window-development.md)。

插件应 feature-detect `ctx.openFloatingPanel?.(...)` 以兼容旧宿主。当前桌面和 Web 都支持 Floating；移动端没有桌面悬浮语义，插件应继续提供正常主视图作为回退。

## 验证

```bash
cd desktop && npm run typecheck
cd desktop && npm run build && npm run check:floatingpanel
cd desktop && npm run check:parity && npm run check:cssvar && npm run check:shadowcontract
```

真机检查至少覆盖：原生窗口拖动/最小化/关闭、同 id 复用、Web 不可拖动、明暗主题、插件禁用后清理，以及参数通过“在主面板显示”完整交接。

### 从内容里关闭

插件内容的关闭、返回和确认成功使用 `view.close?.()`，由所属宿主关闭桌面浮窗或网页浮层。卸载后回调失效，不直接调用 `window.close()`，也不去操作别的窗口。
