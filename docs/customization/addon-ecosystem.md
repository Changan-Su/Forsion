---
title: 插件拓展指南
description: 给插件留稳定位置，登记命令接管者，试算并确认本机深改。
---
# 插件拓展指南

拓展有自己的目录和清单，用 `extends.id` 指向原插件的包 ID。给复习台加按钮，优先用原作者留的稳定位置。想改变用户点「导出」时执行的动作，可以登记为接管候选。只有要改复习间隔这样的独立计算时，才需要深改。三种做法都保留原插件的安装文件。

## 给按钮留一个稳定位置

原插件作者给一处界面起一个固定名字，例如 `toolbar`。在 `manifest.json` 中声明它，宿主就能在换版前检查。下例是原插件清单的片段。

```json
{
  "id": "review-desk",
  "extensionPoints": [{ "name": "toolbar", "kind": "mount" }]
}
```

在视图的 `mount(root)` 里创建工具栏，把当前元素交给宿主。只要名字和用途不变，布局和类名都可以换。替换了元素就用新元素重新登记。视图卸载时调用返回的撤销函数。

```js
const toolbar = document.createElement('header')
root.append(toolbar)
return ctx.ext?.mount('toolbar', toolbar)
```

位置名在包内唯一，匹配 `^[a-z0-9][a-z0-9._-]{0,63}$`。除了挂元素的 `mount`，还有菜单项 `menu`、只追加条目的集合 `collection` 和只读快照 `data`。只有 `data` 带正整数 `version`，缺省为 1。原插件改变数据格式时要更新这个版本号。

拓展作者在自己的清单中列出用到的位置。下例的最低应用版本取自复习台示例。声明 `uses.points` 或 `uses.replace` 都需要顶层的 `minAppVersion`，每组最多 32 项。达到最低版本也要考虑开关关闭的情况。

```json
{
  "id": "review-help",
  "name": "Review help",
  "version": "1.0.0",
  "apiVersion": 2,
  "minAppVersion": "2.15.3",
  "extends": { "id": "review-desk", "uses": { "points": ["toolbar"] } }
}
```

在拓展的 `main.js` 中为每个视图实例创建一个新按钮。只在宿主明确表示接口未开放时跳过登记，其他错误照常抛出。

```js
try {
  ctx.base.point('toolbar').add(() => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = ctx.getLocale() === 'zh' ? '帮助' : 'Help'
    button.onclick = () => ctx.notify(ctx.getLocale() === 'zh' ? '先选一张卡。' : 'Select a card first.')
    return button
  }, { id: 'help' })
} catch (error) {
  if (error.code !== 'addon-not-implemented') throw error
}
```

原作者没留位置时，仍可用 `ctx.base.view('review').insert(...)` 按选择器加按钮。改用稳定位置后，撤掉同一按钮的选择器登记，以免显示两次。

### 换版时宿主检查什么

- 新版进入暂存区后，宿主对照两版清单，检查原来用到的位置是否被明确撤掉、种类是否改变、数据版本是否改变。只在运行时登记的位置要等插件运行才能核对。
- 换版后，必需位置对不上时，宿主暂停受影响的拓展或适配的一侧。给 `.add()` 的选项加 `optional: true`，缺了这个位置就只跳过这一项。清单明确写 `extensionPoints: []` 表示撤掉全部声明。省略字段不能证明位置已撤，读不出声明也不会覆盖上次的体检记录。
- 对不上时，先核对原作者保留的名字、种类和数据版本，再修改拓展并重新加载。只跟着界面走的按钮还要打开对应视图检查。

## 让用户选择谁执行命令

在拓展清单的 `extends.uses.replace` 中写 `["export"]`，再用 `ctx.base.commands.replace('export', handler)` 登记一次。用户在「设置 › 插件 › 已安装插件」打开原插件详情，在「拓展」里选择「导出」交给谁。选择只在本机生效，缺省由原版执行。候选的排列顺序不决定谁接管。默认只接管手动调用，允许接管 Agent 调用需要第三个参数 `{ agent: true }`。

`handler(args, { original, yieldBack })` 可以自己处理、调用 `await original()` 后处理结果，或用 `return yieldBack()` 交还这一次执行。后两个入口合计只能用一次。接管者出错或超时，可能已经写入部分内容。如果接管者在出错前已调用 `yieldBack()` 交还执行，本次结果由原动作决定。如果接管者未交还就出错或超时，宿主会停止本次执行。宿主绝不补跑或重复执行原动作。检查已有结果后，用户可选「原版」收回接管，下次导出由原插件处理。

## 试算、确认和关闭本机深改

深改只替换一个外置原插件中一段独立的数值计算。原作者可以用 `"extensible": { "deep": false }` 禁止深改。拓展在 `capabilities` 和 `deep.requires` 中都声明 `internals`、`internals-raw`。完整清单见[插件开发](plugin-development.md)。

1. 用 `deep.target` 指定包 ID、版本、入口路径、入口摘要和函数选择器。选择器锁定一个顶层单参数函数及其返回表达式的摘要。`deep.replace` 是 JSON 计算式。例如 `["round", ["mul", "originalDays", 0.8]]` 将原结果乘以 0.8 后四舍五入。
2. 在 `deep.samples` 中给出输入、原结果和新结果。宿主在独立沙箱试算两版。所有结果都要吻合，且至少一例有变化。用户在「查看深改」里核对试算和即将关闭的页面，保存工作后点「启用深改」。原插件重启，再打开复习台，原来的 14 天变为 11 天。
3. 原插件换版后，深改暂停，复习台先用原版的 14 天。保留的开关状态只表示用户曾经启用。拓展作者核对新版源码，更新目标版本及变化的摘要和样例，重新加载。核对通过后，用户点「仍然启用」并再次确认才会使用新计算。关闭拓展并确认「关闭深改」，重新打开复习台就回到 14 天。

## 启用商店深改

从商店安装深改拓展和它指定的原插件。桌面端在安装时核对下载包和解压后的文件，加载和确认启用时联网核对所装版本的审核记录。原插件条目、包名、版本、入口摘要和深改声明都必须与审核记录相符。试算通过后，仍需在「查看深改」里单独确认。

原插件或拓展更新、重装或回退后，旧确认不再适用。离线或审核已撤销时，重新加载会恢复原版计算。开关仍记住你的选择，可以把它关掉。联网后重新加载插件，若仍无法核实，请从商店重装通过审核的版本。

## 开关关闭时

桌面端在启动时读取开关。以下四项缺省关闭，都依赖插件拓展总开关 `pluginAddonsEnabled`。商店的两项开关也缺省关闭，都依赖 `feature_market_addons_enabled`。

| 开关 | 关闭时的行为 |
| --- | --- |
| `pluginAddonPointsEnabled` | 原插件的 `ctx.ext` 登记不生效，`ctx.base.point()` 抛出 `addon-not-implemented`。详情页不单列稳定位置。原有的界面选择器仍可用。 |
| `pluginAddonPointSuggestionsEnabled` | 不生成位置建议。开启还需要稳定位置开关。对符合条件的商店插件，至少三个不同拓展用到同一处未声明的位置时，用户可预览建议并选择是否发送。 |
| `pluginAddonReplaceEnabled` | 不显示接管选择，命令由原版执行。`commands.replace()` 抛出 `addon-not-implemented`，原有的 `before` 和 `after` 仍可用。 |
| `pluginAddonDeepEnabled` | 不显示「查看深改」，原插件使用原计算。仍可在沙箱主动试算，试算不会启用深改。 |
| `feature_market_addon_point_suggestions_enabled` | 商店不接收稳定位置建议。 |
| `feature_market_addon_deep_enabled` | 商店拒绝清单中带 `deep` 的 ZIP 投稿。商店插件拓展开启时，GitHub 和 npm 来源仍按普通拓展流程投稿和审核。深改开关关闭期间，任何来源都拿不到深改审核凭据，之后打开开关也不会自动补发。 |
