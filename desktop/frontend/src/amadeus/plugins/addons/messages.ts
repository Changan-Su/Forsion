/**
 * 插件拓展第 5 步(设置页、熔断、体检)的界面文案。放在 addons/ 里而不是设置组件里:熔断和体检的通知在主窗发,
 * 主窗不一定 import 过设置组件,词条得跟着 control.ts 一起进字典。
 */
import { registerMessages } from '../../../i18n'

registerMessages({
  // 设置 › 插件 › 详情页「拓展」一节
  'settings.amadeusPlugins.addons.head': { zh: '拓展', en: 'Add-ons' },
  // 拓展带自己的工具和技能(第 5 期):那一行下面的名字小标签、没装上 / 要重启的小字和右侧标记(engineView.ts addonEngineRowView)
  'settings.amadeusPlugins.addons.engine.missing': { zh: '工具和技能没装上：{reason}', en: 'Tools and skills not installed: {reason}' },
  'settings.amadeusPlugins.addons.engine.restart': { zh: '工具和技能要重启 Forsion 后才生效', en: 'Tools and skills take effect after you restart Forsion' },
  'settings.amadeusPlugins.addons.engine.why.old-engine': { zh: '引擎版本不够', en: 'the engine is too old' },
  'settings.amadeusPlugins.addons.engine.why.unsupported': { zh: '这种运行方式不装', en: 'this way of running the engine doesn’t load them' },
  'settings.amadeusPlugins.addons.engine.why.unreachable': { zh: '没连上引擎，稍后自动重试', en: 'couldn’t reach the engine, retrying shortly' },
  'settings.amadeusPlugins.addons.engine.why.not-local': { zh: '引擎不在这台电脑上', en: 'the engine isn’t on this computer' },
  'settings.amadeusPlugins.addons.engine.why.dev-copy': { zh: '开发副本不在插件文件夹里，引擎装不了', en: 'development copies aren’t in the plugins folder, so the engine can’t load them' },
  'settings.amadeusPlugins.addons.engine.why.shadowed': { zh: '开发副本正顶替它', en: 'a development copy is standing in for it' },
  'settings.amadeusPlugins.addons.engine.why.not-recognized': { zh: '找不到它带的工具（入口缺了或还没构建）', en: 'its tools couldn’t be found (entry missing or not built yet)' },
  'settings.amadeusPlugins.addons.engine.why.engine-failed': { zh: '它带的工具没跑起来', en: 'its tools didn’t start' },
  'settings.amadeusPlugins.addons.engine.why.not-found': { zh: '引擎没认这个包', en: 'the engine didn’t accept this package' },
  'settings.amadeusPlugins.addons.engine.why.unknown': { zh: '状态读不出来', en: 'its state couldn’t be read' },
  // 名字小标签那几组的标题;一组多于 8 个时只显示前 6 个
  'settings.amadeusPlugins.addons.engine.tools': { zh: '工具', en: 'Tools' },
  'settings.amadeusPlugins.addons.engine.skills': { zh: '技能', en: 'Skills' },
  'settings.amadeusPlugins.addons.engine.mcp': { zh: 'MCP 服务', en: 'MCP servers' },
  'settings.amadeusPlugins.addons.engine.more': { zh: '还有 {n} 个', en: '{n} more' },
  // 装上了、但带的工具没起来(技能照样在)/ 只起来一部分
  'settings.amadeusPlugins.addons.engine.toolsMissing': { zh: '工具没装上：{reason}', en: 'Tools not installed: {reason}' },
  'settings.amadeusPlugins.addons.engine.toolsPartial': { zh: '部分工具没装上：有一组工具没跑起来', en: 'Some tools not installed: one set of its tools didn’t start' },
  // 右侧标记
  'settings.amadeusPlugins.addons.engine.badge.skipped': { zh: '{n} 个没装上', en: '{n} not installed' },
  'settings.amadeusPlugins.addons.engine.badge.tools': { zh: '工具没装上', en: 'Tools not installed' },
  'settings.amadeusPlugins.addons.engine.badge.toolsPartial': { zh: '部分工具没装上', en: 'Some tools not installed' },
  'settings.amadeusPlugins.addons.engine.badge.oldEngine': { zh: '要更新引擎', en: 'Engine update needed' },
  // 撞名没装上:{name} 是工具 / 技能 / MCP 服务的名字(原样),{owner} 是占着这个名字的插件或拓展
  'settings.amadeusPlugins.addons.engine.skip.tool.owner': { zh: '{name} 没装上：{owner}里已有同名的工具', en: '{name} not installed: {owner} already has a tool with this name' },
  'settings.amadeusPlugins.addons.engine.skip.tool.other': { zh: '{name} 没装上：已有同名的工具', en: '{name} not installed: a tool with this name already exists' },
  'settings.amadeusPlugins.addons.engine.skip.tool.core': { zh: '{name} 没装上：Tangu 自带同名的工具', en: '{name} not installed: Tangu has a built-in tool with this name' },
  'settings.amadeusPlugins.addons.engine.skip.tool.reserved': { zh: '{name} 没装上：这个名字留给 Tangu 自己用', en: '{name} not installed: this name is reserved for Tangu' },
  'settings.amadeusPlugins.addons.engine.skip.skill.owner': { zh: '{name} 没装上：{owner}里已有同名的技能', en: '{name} not installed: {owner} already has a skill with this name' },
  'settings.amadeusPlugins.addons.engine.skip.skill.other': { zh: '{name} 没装上：已有同名的技能', en: '{name} not installed: a skill with this name already exists' },
  'settings.amadeusPlugins.addons.engine.skip.skill.builtin': { zh: '{name} 没装上：Tangu 自带同名的技能', en: '{name} not installed: Tangu has a built-in skill with this name' },
  'settings.amadeusPlugins.addons.engine.skip.skill.bundle': { zh: '{name} 没装上：别的插件里已有同名的技能', en: '{name} not installed: another plugin already has a skill with this name' },
  'settings.amadeusPlugins.addons.engine.skip.skill.user': { zh: '{name} 没装上：你自己的技能里已有同名的', en: '{name} not installed: one of your own skills has this name' },
  'settings.amadeusPlugins.addons.engine.skip.skill.disabled': { zh: '{name} 没装上：这个名字的技能被停用了', en: '{name} not installed: a skill with this name is turned off' },
  'settings.amadeusPlugins.addons.engine.skip.skill.unknown': { zh: '{name} 没装上：技能的状态读不出来', en: '{name} not installed: skill state couldn’t be read' },
  'settings.amadeusPlugins.addons.engine.skip.mcp.owner': { zh: '{name} 没装上：{owner}里已有同名的 MCP 服务', en: '{name} not installed: {owner} already has an MCP server with this name' },
  'settings.amadeusPlugins.addons.engine.skip.mcp.other': { zh: '{name} 没装上：已有同名的 MCP 服务', en: '{name} not installed: an MCP server with this name already exists' },
  'settings.amadeusPlugins.addons.engine.skip.mcp.user': { zh: '{name} 没装上：你自己加的 MCP 服务里已有同名的', en: '{name} not installed: you already added an MCP server with this name' },
  'settings.amadeusPlugins.addons.engine.skip.mcp.unknown': { zh: '{name} 没装上：MCP 服务的状态读不出来', en: '{name} not installed: MCP server state couldn’t be read' },
  'settings.amadeusPlugins.addons.overview': { zh: '原版 {version} · {n} 个拓展', en: 'Original {version} · {n} add-ons' },
  'settings.amadeusPlugins.addons.overviewOne': { zh: '原版 {version} · 1 个拓展', en: 'Original {version} · 1 add-on' },
  'settings.amadeusPlugins.addons.originalOnly': { zh: '只跑原版', en: 'Original only' },
  'settings.amadeusPlugins.addons.originalOnlyHint': {
    zh: '暂时停掉这个插件上的全部拓展，用来分清问题出在原插件还是拓展。',
    en: 'Pause every add-on on this plugin to tell whether a problem comes from the plugin or an add-on.',
  },
  'settings.amadeusPlugins.addons.empty': { zh: '还没有拓展', en: 'No add-ons yet' },
  'settings.amadeusPlugins.addons.emptyHint': {
    zh: '拓展叠在这个插件上，不改它的文件；哪个拓展出错，只停那一个。',
    en: 'Add-ons sit on top of this plugin without changing its files. If one breaks, only that one stops.',
  },
  'settings.amadeusPlugins.addons.ofBase': {
    zh: '这是「{base}」的拓展。排序和「只跑原版」在「{base}」的详情页里。',
    en: 'This is an add-on for “{base}”. Reorder it or switch to Original only on the “{base}” page.',
  },
  'settings.amadeusPlugins.addons.count': { zh: '{n} 个拓展', en: '{n} add-ons' },
  'settings.amadeusPlugins.addons.countOne': { zh: '1 个拓展', en: '1 add-on' },
  'settings.amadeusPlugins.addons.source.mine': { zh: '我做的', en: 'Mine' },
  'settings.amadeusPlugins.addons.source.subscribed': { zh: '订阅的', en: 'Subscribed' },
  'settings.amadeusPlugins.addons.grip': { zh: '拖动排序（也可以按 Alt + ↑ / ↓）', en: 'Drag to reorder (or press Alt + ↑ / ↓)' },
  // 「它碰了什么」:直接读挂接表
  'settings.amadeusPlugins.addons.touch.before': { zh: '接在命令「{name}」前面问一句', en: 'Asks before the “{name}” command' },
  'settings.amadeusPlugins.addons.touch.after': { zh: '接在命令「{name}」后面多做一步', en: 'Adds a step after the “{name}” command' },
  'settings.amadeusPlugins.addons.touch.overlay': { zh: '改了命令「{name}」的标题、快捷键或显示', en: 'Changes the title, shortcut or visibility of “{name}”' },
  'settings.amadeusPlugins.addons.touch.signal': { zh: '听「{name}」', en: 'Listens for “{name}”' },
  // 信号按路说人话(ctx.base.on 的四路;名字是原插件 manifest events 里声明的说明,没有就用事件名)
  'settings.amadeusPlugins.addons.touch.signalActivity': { zh: '听它记下「{name}」', en: 'Listens when it logs “{name}”' },
  'settings.amadeusPlugins.addons.touch.signalActivityAny': { zh: '听它记的活动', en: 'Listens to its activity' },
  'settings.amadeusPlugins.addons.touch.signalAchievement': { zh: '听成就「{name}」', en: 'Listens for the “{name}” achievement' },
  'settings.amadeusPlugins.addons.touch.signalAchievementAny': { zh: '听它的成就', en: 'Listens to its achievements' },
  'settings.amadeusPlugins.addons.touch.signalData': { zh: '听它存数据', en: 'Listens when it saves data' },
  'settings.amadeusPlugins.addons.touch.signalFile': { zh: '听它写「{name}」', en: 'Listens when it writes “{name}”' },
  'settings.amadeusPlugins.addons.touch.signalFileAny': { zh: '听它写文件', en: 'Listens when it writes files' },
  'settings.amadeusPlugins.addons.touch.data': { zh: '读{base}的数据（只读）', en: 'Reads {base}’s data (read-only)' },
  'settings.amadeusPlugins.addons.touch.viewInsert': { zh: '在「{name}」里加了东西', en: 'Adds to the “{name}” view' },
  'settings.amadeusPlugins.addons.touch.viewOn': { zh: '听「{name}」里的点击', en: 'Listens to clicks in the “{name}” view' },
  'settings.amadeusPlugins.addons.touch.viewText': { zh: '读「{name}」上的字', en: 'Reads text in the “{name}” view' },
  'settings.amadeusPlugins.addons.touch.menu': { zh: '往「{name}」菜单里加了一项', en: 'Adds an item to the “{name}” menu' },
  'settings.amadeusPlugins.addons.touch.style': { zh: '改了样式', en: 'Restyles it' },
  'settings.amadeusPlugins.addons.touch.followsUi': { zh: '（跟着界面走）', en: ' (follows its UI)' },
  'settings.amadeusPlugins.addons.touch.nothing': { zh: '还没在{base}上登记任何东西', en: 'Hasn’t hooked into {base} yet' },
  'settings.amadeusPlugins.addons.touch.off': { zh: '关着', en: 'Off' },
  'settings.amadeusPlugins.addons.touch.originalOnly': { zh: '「只跑原版」开着，暂时没在跑', en: 'Paused while Original only is on' },
  'settings.amadeusPlugins.addons.touch.authorClosed': { zh: '原插件的作者关掉了拓展', en: "The plugin's author turned off add-ons" },
  'settings.amadeusPlugins.addons.touch.baseOff': { zh: '{base}没在跑，拓展跟着停', en: '{base} isn’t running, so this add-on is stopped too' },
  'settings.amadeusPlugins.addons.touch.faulted': { zh: '最近的错：{message}', en: 'Last error: {message}' },
  'settings.amadeusPlugins.addons.touch.missing': { zh: '它挂着的「{name}」在 {version} 里没有了', en: '“{name}”, which it hooks into, is gone in {version}' },
  'settings.amadeusPlugins.addons.touch.missingCommand': { zh: '它接着的命令「{name}」在 {version} 里没有了', en: 'The “{name}” command it hooks into is gone in {version}' },
  // 点名听的活动:这一版清单没声明、也还没见它记过(原插件真记一次就自动恢复,所以不说死「没有了」)
  'settings.amadeusPlugins.addons.touch.missingActivity': { zh: '它听的活动「{name}」在 {version} 里没有声明，也还没记过', en: 'The “{name}” activity it listens for isn’t declared in {version} and hasn’t been logged yet' },
  // 状态小标签(正常运行时不显示)
  'settings.amadeusPlugins.addons.badge.faulted': { zh: '已暂停 · 连续出错', en: 'Paused · kept failing' },
  'settings.amadeusPlugins.addons.badge.mismatch': { zh: '已暂停 · 没对上', en: 'Paused · no longer matches' },
  'settings.amadeusPlugins.addons.badge.partial': { zh: '{n} 处没对上', en: '{n} not matched' },
  'settings.amadeusPlugins.addons.badge.tooOld': { zh: '原插件版本太低', en: 'Base plugin too old' },
  'settings.amadeusPlugins.addons.badge.originalOnly': { zh: '只跑原版中', en: 'Original only' },
  // 读不到(第 2 期第 1 步:整体状态里有这一格;拓展或原插件的声明、判断要用的记录读不出来 → 当不知道,先不启用)
  'settings.amadeusPlugins.addons.badge.unreadable': { zh: '读不到', en: 'Can’t read' },
  'settings.amadeusPlugins.addons.touch.unreadable': {
    zh: '读不出它或原插件的声明，先不启用，记录也不动。',
    en: 'Couldn’t read this add-on or its base plugin, so it stays off and nothing is changed.',
  },
  // 详情页顶部的提示
  'settings.amadeusPlugins.addons.notice.faulted': {
    zh: '「{name}」1 分钟内出错 {count} 次，已暂停。{base}本身不受影响。',
    en: '“{name}” failed {count} times within a minute and was paused. {base} itself isn’t affected.',
  },
  'settings.amadeusPlugins.addons.notice.showErrors': { zh: '看报错', en: 'Show errors' },
  'settings.amadeusPlugins.addons.notice.hideErrors': { zh: '收起报错', en: 'Hide errors' },
  'settings.amadeusPlugins.addons.notice.reenable': { zh: '重新启用', en: 'Turn back on' },
  'settings.amadeusPlugins.addons.notice.checkup': {
    zh: '{base} {version} 起来后核对了上面的拓展：{list}。{base}本身照常。',
    en: 'Forsion checked the add-ons on {base} {version}: {list}. {base} itself works as usual.',
  },
  'settings.amadeusPlugins.addons.notice.itemMismatch': { zh: '「{name}」没对上，已暂停', en: '“{name}” no longer matches and is paused' },
  'settings.amadeusPlugins.addons.notice.itemPartial': { zh: '「{name}」少了一处', en: '“{name}” lost part of what it hooks into' },
  // 第 2 期第 2 步:数据格式变了 · 等你确认(只停读原插件 JSON 的那几条,别的照跑)
  'settings.amadeusPlugins.addons.notice.itemDataChanged': {
    zh: '「{name}」读的数据格式变了，读数据的那几条先停了，等你确认',
    en: '“{name}” stopped reading data because its format changed, until you confirm',
  },
  'settings.amadeusPlugins.addons.badge.dataChanged': { zh: '数据格式变了 · 等你确认', en: 'Data format changed · Needs your OK' },
  'settings.amadeusPlugins.addons.touch.dataChanged': {
    zh: '{base} 换到 {version} 后，它读的数据对不上了：{fields}。读{base}数据的那几条先停了，别的照常。',
    en: 'After {base} moved to {version}, the data it reads no longer matches: {fields}. Its reads of {base}’s data are paused; everything else keeps running.',
  },
  'settings.amadeusPlugins.addons.field.gone': { zh: '「{path}」没了', en: '“{path}” is gone' },
  'settings.amadeusPlugins.addons.field.retyped': { zh: '「{path}」换成了{type}', en: '“{path}” is now {type}' },
  'settings.amadeusPlugins.addons.type.string': { zh: '文字', en: 'text' },
  'settings.amadeusPlugins.addons.type.number': { zh: '数字', en: 'a number' },
  'settings.amadeusPlugins.addons.type.boolean': { zh: '真假值', en: 'true / false' },
  'settings.amadeusPlugins.addons.type.object': { zh: '对象', en: 'an object' },
  'settings.amadeusPlugins.addons.type.array': { zh: '列表', en: 'a list' },
  'settings.amadeusPlugins.addons.type.null': { zh: '空值', en: 'empty' },
  'settings.amadeusPlugins.addons.confirmData': { zh: '仍然启用', en: 'Turn on anyway' },
  'settings.amadeusPlugins.addons.confirmDataHint': {
    zh: '你确认它读新格式没问题：放开读数据；原插件再换版本时会重新核对。',
    en: 'Confirm it copes with the new format: its data reads resume, and it is checked again when the plugin changes version.',
  },
  // 第 2 期第 4 步:拓展自带的样例(samples.ts)
  'settings.amadeusPlugins.addons.badge.sampleChecking': { zh: '正在核对样例', en: 'Checking samples' },
  // F2 返修第二轮:商店拓展的样例要按这台设备的「读取数据」选择跑,那份读不出来 → 核对不了,照旧停着
  'settings.amadeusPlugins.addons.badge.sampleStalled': { zh: '已暂停 · 核对不了', en: 'Paused · Can\'t check' },
  'settings.amadeusPlugins.addons.touch.sampleStalled': {
    zh: '{base} 换到 {version} 了。它的样例要按这台设备上的「读取数据」选择来跑，可那份选择读不出来，核对不了，先停着；读得出来后会自动接着核对。',
    en: '{base} moved to {version}. Its samples run with this device\'s "Read data" choices, which can\'t be read, so they can\'t be checked and it stays paused. The check picks up on its own once they can be read.',
  },
  'settings.amadeusPlugins.addons.badge.sampleFailed': { zh: '已暂停 · 样例没过', en: 'Paused · Samples failed' },
  'settings.amadeusPlugins.addons.touch.sampleChecking': {
    zh: '{base} 换到 {version} 了，正在单独的沙箱里跑它自带的样例，跑完就启用。',
    en: '{base} moved to {version}. Its samples are running in a separate sandbox; it turns on when they finish.',
  },
  'settings.amadeusPlugins.addons.touch.sampleFailed': {
    zh: '在 {base} {version} 上，样例「{case}」没过：期望 {expected}，得到 {got}。',
    en: 'On {base} {version}, the sample “{case}” failed: expected {expected}, got {got}.',
  },
  'settings.amadeusPlugins.addons.touch.sampleUnrunnable': { zh: '样例没法自动检查：{reason}', en: 'Samples couldn’t be checked automatically: {reason}' },
  'settings.amadeusPlugins.addons.sampleReason.unreadable': { zh: '样例文件读不了', en: 'the samples file can’t be read' },
  'settings.amadeusPlugins.addons.sampleReason.baseMissing': { zh: '没找到装着的原插件', en: 'no installed copy of the base plugin was found' },
  'settings.amadeusPlugins.addons.sampleReason.baseDev': { zh: '原插件是开发副本', en: 'the base plugin is a development copy' },
  'settings.amadeusPlugins.addons.sampleReason.baseVersion': { zh: '装着的原插件不是这一版', en: 'the installed base plugin is a different version' },
  'settings.amadeusPlugins.addons.sampleReason.sandbox': { zh: '沙箱没起来', en: 'the sandbox didn’t start' },
  'settings.amadeusPlugins.addons.sampleReason.timeout': { zh: '跑超时了', en: 'they took too long' },
  'settings.amadeusPlugins.addons.sampleReason.error': { zh: '出了点问题', en: 'something went wrong' },
  'settings.amadeusPlugins.addons.confirmSamplesHint': {
    zh: '你确认它在这一版上没问题：启用它；原插件或它自己再换版本时会重新跑样例。',
    en: 'Confirm it works with this version: it turns on, and its samples run again when either plugin changes version.',
  },
  'settings.amadeusPlugins.addons.notice.itemSampleFailed': { zh: '「{name}」的样例没过，已暂停', en: '“{name}” failed its samples and is paused' },
  // 少一处、而它只挂了这一处:等于停着(文案说清)
  'settings.amadeusPlugins.addons.touch.partialOnly': { zh: '它只挂了这一处，眼下等于停着。', en: 'That was all it hooked into, so it does nothing for now.' },
  'settings.amadeusPlugins.addons.touch.sentenceSep': { zh: '。', en: '. ' },
  // 通知与收件箱(熔断在出事的那个窗口发;体检只主窗发,同一原插件版本同一结果只发一次)
  'pluginhost.addonFaulted.title': { zh: '拓展「{name}」已暂停', en: 'Add-on “{name}” paused' },
  'pluginhost.addonFaulted': {
    zh: '它 1 分钟内出错 {count} 次。{base}本身不受影响；在 设置 › 插件 › {base} 里可以重新启用。',
    en: 'It failed {count} times within a minute. {base} itself isn’t affected; turn it back on in Settings › Plugins › {base}.',
  },
  // 第 2 期第 2 步:原插件换版后的汇总信(同一次启动一封,跨原插件合在一起;summary.ts 拼)
  'pluginhost.addonSummary.title': { zh: '{base} 换到 {version} 后，核对了上面的拓展', en: 'Add-ons checked after {base} moved to {version}' },
  'pluginhost.addonSummary.titleMany': { zh: '{n} 个插件换了版本，核对了上面的拓展', en: 'Add-ons checked after {n} plugins changed version' },
  'pluginhost.addonSummary.base': { zh: '{base} 从 {from} 换到 {to}：{list}。', en: '{base} moved from {from} to {to}: {list}.' },
  'pluginhost.addonSummary.baseOnlyUi': { zh: '{base} 从 {from} 换到 {to}。', en: '{base} moved from {from} to {to}.' },
  'pluginhost.addonSummary.ok': { zh: '{n} 个照常（{names}）', en: '{n} working as usual ({names})' },
  'pluginhost.addonSummary.partial': { zh: '{n} 个少一处（{names}）', en: '{n} running with a hook skipped ({names})' },
  'pluginhost.addonSummary.mismatch': { zh: '{n} 个没对上，已暂停（{names}）', en: '{n} paused because they no longer match ({names})' },
  'pluginhost.addonSummary.dataChanged': { zh: '{n} 个读的数据格式变了，等你确认（{names}）', en: '{n} waiting for you to confirm a data format change ({names})' },
  'pluginhost.addonSummary.sampleFailed': { zh: '{n} 个样例没过，已暂停（{names}）', en: '{n} paused because their samples failed ({names})' },
  'pluginhost.addonSummary.sampleChecking': { zh: '{n} 个还在核对样例（{names}）', en: '{n} still checking their samples ({names})' },
  'pluginhost.addonSummary.stopped': { zh: '{n} 个没在跑（{names}）', en: '{n} not running ({names})' },
  'pluginhost.addonSummary.ui': { zh: '挂在界面上的 {n} 处，打开看了才知道（{names}）。', en: ' Hooks in screens get checked when you open them: {n} ({names}).' },
  'pluginhost.addonSummary.sep': { zh: '；', en: '; ' },
  'pluginhost.addonSummary.name': { zh: '「{name}」', en: '“{name}”' },
  'pluginhost.addonSummary.more': { zh: '{names}等 {n} 个', en: '{names} and others ({n} in all)' },
  'pluginhost.addonSummary.footer': {
    zh: '原插件本身照常；在 设置 › 插件 里点开对应的插件，能看到每个拓展是哪几处。',
    en: 'The plugins themselves work as usual; open one in Settings › Plugins to see each add-on’s details.',
  },
  // 第 2 期第 3 步:换版前先查(新版在暂存区、还没换上;只有「会停」时才发,同一个暂存版本一封;preswap.ts 拼)
  'pluginhost.addonPreswap.title': { zh: '{base} 的新版 {version} 换上后，有拓展会停', en: 'Some add-ons will stop when {base} {version} is applied' },
  'pluginhost.addonPreswap.titleHeld': { zh: '{base} 的新版 {version} 先没换上', en: '{base} {version} is on hold' },
  'pluginhost.addonPreswap.stop': { zh: '{base} 的新版 {version} 下次启动换上。换上后 {n} 个拓展会停：{list}。', en: '{base} {version} will be applied the next time Forsion starts. Then {n} add-ons will stop: {list}.' },
  'pluginhost.addonPreswap.stopOne': { zh: '{base} 的新版 {version} 下次启动换上。换上后 {n} 个拓展会停：{list}。', en: '{base} {version} will be applied the next time Forsion starts. Then {n} add-on will stop: {list}.' },
  'pluginhost.addonPreswap.held': { zh: '{base} 的新版 {version} 先没换上：换上后 {n} 个拓展会停：{list}。', en: '{base} {version} has not been applied: {n} add-ons would stop: {list}.' },
  'pluginhost.addonPreswap.heldOne': { zh: '{base} 的新版 {version} 先没换上：换上后 {n} 个拓展会停：{list}。', en: '{base} {version} has not been applied: {n} add-on would stop: {list}.' },
  'pluginhost.addonPreswap.partial': { zh: '{n} 个会少一处：{list}。', en: ' {n} will run with a hook skipped: {list}.' },
  'pluginhost.addonPreswap.later': { zh: '另有 {n} 处要换上后才知道。', en: ' {n} other hooks can only be checked after the update is applied.' },
  'pluginhost.addonPreswap.heldHow': { zh: '要换上，在 设置 › 插件 › {base} 里点「仍然更新」。', en: ' To apply it anyway, click “Update anyway” in Settings › Plugins › {base}.' },
  'pluginhost.addonPreswap.changelog': { zh: '这一版的更新说明：{text}', en: 'What’s new in this version: {text}' },
  'pluginhost.addonPreswap.item': { zh: '「{name}」（{reason}）', en: '“{name}” ({reason})' },
  'pluginhost.addonPreswap.more': { zh: '{list}等，另有 {n} 个', en: '{list}, and {n} more' },
  'pluginhost.addonPreswap.reason.eventGone': { zh: '它听的活动「{event}」在新版里没了', en: 'the activity “{event}” it listens to is gone in the new version' },
  'pluginhost.addonPreswap.reason.baseGate': { zh: '这台 Forsion 用不了新版，{base}自己也起不来', en: 'this Forsion can’t run the new version, so {base} itself won’t start' },
  'pluginhost.addonPreswap.reason.tooOld': { zh: '它要 {base} {minVersion} 以上', en: 'it needs {base} {minVersion} or later' },
  // 设置页「拓展」一节:按插件的「有拓展对不上时先别更新」(缺省关)+ 挡着时那行提示上的「仍然更新」
  'settings.amadeusPlugins.addons.holdUpdates': { zh: '有拓展对不上时先别更新', en: 'Hold updates when an add-on won’t match' },
  'settings.amadeusPlugins.addons.holdUpdatesHint': {
    zh: '新版下好后先查一遍：查出有拓展会停，就先不换上，等你点「仍然更新」。关着时照常更新，对不上的拓展暂停。',
    en: 'Each downloaded version is checked first. If an add-on would stop, the update waits until you click “Update anyway”. When off, updates go ahead and add-ons that no longer match pause.',
  },
  'settings.amadeusPlugins.addons.updateAnyway': { zh: '仍然更新', en: 'Update anyway' },
  'settings.amadeusPlugins.addons.updateAnywayHint': { zh: '下次启动换上新版；会停的拓展换上后暂停。', en: 'The new version is applied the next time Forsion starts; the add-ons that stop will pause.' },
  'settings.amadeusPlugins.addons.holdFailed': { zh: '没能保存：{error}', en: 'Couldn’t save: {error}' },
  'pluginhost.addonCheckup.title': { zh: '{base}：有拓展对不上', en: '{base}: some add-ons no longer match' },
  // 第 2 期第 5 步:适配拓展(叠在两个插件上)
  'settings.amadeusPlugins.addons.with': { zh: '和「{other}」一起用', en: 'Works with “{other}”' },
  'settings.amadeusPlugins.addons.ofBases': {
    zh: '这是叠在「{a}」和「{b}」上的拓展（适配拓展），两个都装着、都开着才运行。排序和「只跑原版」在它们各自的详情页里。',
    en: 'This add-on sits on both “{a}” and “{b}” (an adapter). It runs only while both are installed and on. Reorder it or switch to Original only on their own pages.',
  },
  'settings.amadeusPlugins.addons.badge.waiting': { zh: '等「{base}」装上', en: 'Waiting for “{base}”' },
  'settings.amadeusPlugins.addons.touch.waiting': {
    zh: '它要和「{base}」一起用，装上「{base}」就照常运行。',
    en: 'It works together with “{base}” and starts as usual once “{base}” is installed.',
  },
  'settings.amadeusPlugins.addons.touch.originalOnlyOther': {
    zh: '「{base}」开着「只跑原版」，它两边都暂时没在跑',
    en: 'Paused on both plugins while “{base}” has Original only on',
  },
  'settings.amadeusPlugins.addons.touch.onSide': { zh: '{base}：{text}', en: '{base}: {text}' },
  'settings.amadeusPlugins.addons.adapterTrashed': { zh: '适配拓展「{name}」也移到了回收站', en: 'Adapter add-on “{name}” was moved to the Trash too' },
  'pluginhost.addonCheckup.body': {
    zh: '{base} {version} 起来后核对了上面的拓展：{list}。{base}本身照常；在 设置 › 插件 › {base} 里能看到是哪几处。',
    en: 'Forsion checked the add-ons on {base} {version}: {list}. {base} itself works as usual; see which hooks in Settings › Plugins › {base}.',
  },
  // 第 3 期 C5:已并入原版(原插件这一版声明已含这个拓展,absorbs.ts)
  'pluginhost.addonSummary.merged': { zh: '{n} 个已做进这一版，已停用，可以移除（{names}）', en: '{n} now built into this version and turned off, so you can remove them ({names})' },
  'pluginhost.addonSummary.similar': {
    zh: '这一版已经有类似的功能（{names}），你那份改过，照常在用。',
    en: ' This version already has features similar to {names}; your changed copies keep running.',
  },
  // 第 5 期第 6 步:拓展声明用到的原插件工具这一版没了(只报,不停;engineTools.ts)
  'pluginhost.addonSummary.toolsMissing': {
    zh: '「{name}」用到的工具 {tools} 这一版里没有了，可能要更新这个拓展。',
    en: ' “{name}” uses tools this version no longer has: {tools}. The add-on may need an update.',
  },
  'pluginhost.addonSummary.tool': { zh: '{tool}', en: '{tool}' },
  'settings.amadeusPlugins.addons.badge.merged': { zh: '已并入原版', en: 'Built into the original' },
  'settings.amadeusPlugins.addons.touch.merged': {
    zh: '「{name}」已做进「{base}」{version}，已停用，可以移除。',
    en: '“{name}” is now built into “{base}” {version}, so it is turned off. You can remove it.',
  },
  'settings.amadeusPlugins.addons.remove': { zh: '移除…', en: 'Remove…' },
  'settings.amadeusPlugins.addons.removeHint': { zh: '到它自己的详情页卸载（会进回收站）', en: 'Uninstall it from its own page (it goes to the Trash)' },
  'settings.amadeusPlugins.addons.keepMergedHint': {
    zh: '原版这一版已经有这个功能；仍然启用就两份一起跑。',
    en: 'This version already has it built in; keeping it on runs both.',
  },
  'settings.amadeusPlugins.addons.note.similar': {
    zh: '「{base}」{version} 已经有类似的功能；你这份改过，照常在用。',
    en: '“{base}” {version} already has a similar feature; your copy was changed, so it keeps running.',
  },
  'settings.amadeusPlugins.addons.note.waived': {
    zh: '「{base}」{version} 已经有这个功能；你选了仍然启用。',
    en: '“{base}” {version} already has this built in; you chose to keep it on.',
  },
  // Codex 12-12:「仍然启用」那份记录读不出来 —— 不知道用户放没放行:不停、照常跑,请用户重新确认一次
  'settings.amadeusPlugins.addons.note.unsure': {
    zh: '「{base}」{version} 已经有这个功能；读不出你之前是否选了仍然启用，先照常在用。要继续用就再点一次「仍然启用」。',
    en: '“{base}” {version} already has this built in. Your earlier choice to keep it on can’t be read, so it keeps running for now. Choose “Turn on anyway” again to keep it.',
  },
  // #1203 走查:适配好了、卡已经进了收件箱,那一行别再回到「让 Tangu 适配」(换上 / 不要都在卡上)
  'settings.amadeusPlugins.addons.rebaseReady': { zh: '适配好了，去收件箱看卡', en: 'Adapted. See the card in your inbox' },
  'settings.amadeusPlugins.addons.rebaseReadyHint': {
    zh: '换上还是不要，在收件箱那张卡上选。',
    en: 'Choose whether to switch to it on that inbox card.',
  },
})
