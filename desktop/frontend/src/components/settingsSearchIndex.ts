/**
 * 设置搜索的静态索引(U-15):搜「镜像」「字体」「休眠」这类**具体设置项**,而不只是分类名。
 *
 * 每一项指向一个真实落点:tab(+ sub)+ 可选的 `data-setting-anchor`。
 *  - 有 anchor:SettingsModal 在正文里找 `[data-setting-anchor="<anchor>"]`,滚过去并闪一下;
 *  - 没 anchor(page):整个子页就是落点(模型 / 提供方 这类整页设置)。
 * 可见性由 SettingsModal 按**与导航同一套**门控(tabItems / subItemsByTab)再加 `needs` 过滤 —— 本端没有的页,
 * 结果里就不出现,不会点进白板。完整性由 settingsSearchIndex.test.ts(静态:anchor 字面量在源码里)
 * 与 check:settingsmode(真 Electron:点每个结果,锚点真的可见)双重钉住。
 *
 * ⚠️ 模块作用域只存 **key**,标签在渲染期 t() 求值(切语言要跟着变)。`keywords` 是模糊搜索别名,
 *    中英混写属于「刻意留中文」一类,不进字典。
 * ⚠️ 这份表不 import 任何东西:check:settingsmode 在纯 Node 里用 sucrase(只认 .ts)直接 require 它。
 *    标签所在的文案片段(xxxCopy.ts → i18n.tsx)由渲染那一页的组件自己 import,别挂到这里。
 */

/** cloud = Forsion 账号面在(内置包 Forsion Extend 装载了,桥键 forsionLogin 在)。 */
/** hover = 设备有悬停(「外围淡出」靠悬停恢复,没有悬停时那一行不渲染);wide = 非窄版设置页(Ribbon 那一行窄版不渲染)。 */
/** host = 桌面宿主本机,不含设备页(设备页本机投射时 shim 也给 backendStatus,isDesktop 为真)。 */
export type SettingsSearchNeed = 'stored' | 'desktop' | 'host' | 'managed' | 'external' | 'cloud' | 'hover' | 'wide' | 'tangu'

export interface SettingsSearchEntry {
  /** 结果行的稳定 id(台架按它点)。 */
  id: string
  tab: string
  sub?: string
  /** 正文里的 `data-setting-anchor` 值;缺省 = 落到子页即可。 */
  anchor?: string
  /** 结果行标签的 i18n key。 */
  labelKey: string
  /** 模糊搜索别名(空格分隔,中英都写);首个词给台架当检索词。 */
  keywords: string
  /** 额外门控:stored = 桌面配置已读到;desktop = 仅桌面宿主;managed / external = 后端运行方式(按草稿)。 */
  needs?: SettingsSearchNeed[]
}

export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchEntry[] = [
  { id: 'owner-notice', tab: 'channels', anchor: 'owner-notice', labelKey: 'channels.notice.enable', keywords: '主动找你 离开电脑 提醒 任务等你 proactive messages away reminder', needs: ['host', 'managed'] },
  { id: 'owner-notice-channel', tab: 'channels', anchor: 'owner-notice-channel', labelKey: 'channels.notice.sendTo', keywords: '提醒通道 发到 自动 send to reminder channel', needs: ['host', 'managed'] },
  { id: 'agent-messages', tab: 'channels', anchor: 'agent-messages', labelKey: 'channels.agentMessages.enable', keywords: 'Agent 主动消息 通道 手机 proactive agent messages phone', needs: ['host', 'managed'] },
  { id: 'workspace-dir', tab: 'general', sub: 'g-basic', anchor: 'workspace-dir', labelKey: 'settings.workspace.label', keywords: '工作目录 工作区 目录 workspace folder directory', needs: ['stored'] },
  { id: 'keep-awake', tab: 'general', sub: 'g-basic', anchor: 'keep-awake', labelKey: 'settingsmodal.keepAwake.title', keywords: '休眠 睡眠 唤醒 sleep awake', needs: ['stored'] },
  { id: 'muse-cache-keepalive', tab: 'agents', labelKey: 'musePref.heart', keywords: '卜算子 定时心跳 云端默认 跟随云端 运行时段 权限 通知 续缓存 提示词 前缀 频率 间隔 muse cache keepalive heartbeat prefix', needs: ['host','tangu'] },
  { id: 'auto-resume', tab: 'agents', sub: 'ag-roster', anchor: 'auto-resume', labelKey: 'settingsmodal.autoResume.title', keywords: '续跑 接着做 中断 重启 恢复 resume interrupted restart', needs: ['stored', 'desktop'] },
  { id: 'close-action', tab: 'general', sub: 'g-basic', anchor: 'close-action', labelKey: 'settingsmodal.closeAction.title', keywords: '关闭 退出 托盘 后台 close quit tray background', needs: ['stored'] },
  { id: 'cloud-routes', tab: 'general', sub: 'g-conn', anchor: 'cloud-routes', labelKey: 'cloudRoutes.title', keywords: '云服务 后端连接 线路 香港 北京 中转 自动 cloud service routes relay Hong Kong Beijing', needs: ['desktop', 'cloud'] },
  { id: 'backend-mode', tab: 'general', sub: 'g-conn', anchor: 'backend-mode', labelKey: 'settings.backend.modeLabel', keywords: '后端 托管 外部 backend managed external', needs: ['desktop'] },
  { id: 'sandbox', tab: 'general', sub: 'g-runtime', anchor: 'sandbox', labelKey: 'settings.sandbox.label', keywords: '沙箱 docker sandbox', needs: ['stored', 'managed'] },
  { id: 'python', tab: 'general', sub: 'g-runtime', anchor: 'python', labelKey: 'settings.python.label', keywords: 'python 解释器 interpreter', needs: ['stored', 'managed'] },
  { id: 'mirror', tab: 'general', sub: 'g-runtime', anchor: 'mirror', labelKey: 'settings.mirror.label', keywords: '镜像 国内 加速 mirror china', needs: ['stored', 'managed'] },
  { id: 'external-backend', tab: 'general', sub: 'g-conn', anchor: 'external-backend', labelKey: 'settings.external.title', keywords: '外部地址 令牌 url token', needs: ['external'] },
  { id: 'forsion-account', tab: 'forsion', sub: 'fx:forsion-extend:account', labelKey: 'settings.forsion.accountLabel', keywords: '账号 登录 account login sign', needs: ['desktop', 'cloud'] },
  { id: 'forsion-submissions', tab: 'forsion', sub: 'fx:forsion-extend:submission', labelKey: 'settingsmodal.forsionCloud.submissions', keywords: '投稿 插件 发布 审核 npm github submissions publish review', needs: ['desktop', 'cloud'] },
  { id: 'cloud-url', tab: 'forsion', sub: 'f-conn', anchor: 'cloud-url', labelKey: 'settings.forsion.cloudUrlLabel', keywords: '云端 服务器 cloud server', needs: ['stored', 'cloud'] },
  { id: 'memory-sync', tab: 'forsion', sub: 'f-sync', anchor: 'memory-sync', labelKey: 'settings.forsion.syncLabel', keywords: '记忆 同步 memory brain sync', needs: ['stored', 'cloud'] },
  { id: 'inbox-notify', tab: 'general', sub: 'g-inbox', anchor: 'inbox-notify', labelKey: 'settings.inbox.notifyLabel', keywords: '收件箱 inbox notification', needs: ['stored'] },
  // 设置 › 记忆(12-05 史官退场第 2 步):本机引擎才有的几行(记住你 / 过去的对话 / 画像 / 项目 / 工作方法 / 自动整理 / 摘要 / 随对话改标题)标 desktop
  { id: 'memory-remember', tab: 'memory', anchor: 'memory-remember', labelKey: 'memoryUi.remember', keywords: '记住 记忆 关掉记忆 不记 remember memory forget', needs: ['desktop'] },
  { id: 'memory-past-sessions', tab: 'memory', anchor: 'memory-past-sessions', labelKey: 'memoryUi.pastSessions', keywords: '过去的对话 历史会话 搜索对话 引用 past sessions history search cite', needs: ['desktop'] },
  { id: 'memory-portrait', tab: 'memory', anchor: 'memory-portrait', labelKey: 'memoryUi.portrait', keywords: '画像 关于我 portrait profile', needs: ['host'] },
  { id: 'memory-agents', tab: 'memory', anchor: 'memory-agents', labelKey: 'memoryUi.agents', keywords: 'Agent 记忆 各 Agent agent memory' },
  { id: 'memory-projects', tab: 'memory', anchor: 'memory-projects', labelKey: 'memoryUi.projects', keywords: '项目记忆 project memory', needs: ['host'] },
  { id: 'memory-fillin', tab: 'memory', anchor: 'memory-fillin', labelKey: 'memoryUi.fillIn', keywords: '补记 卜算子 史官 没记 fill in muse historian' },
  { id: 'memory-harness', tab: 'memory', anchor: 'memory-harness', labelKey: 'memoryUi.harness', keywords: '工作方法 进化 自进化 提名 working method evolution', needs: ['desktop'] },
  { id: 'memory-rounds', tab: 'memory', anchor: 'memory-rounds', labelKey: 'memoryUi.rounds', keywords: '轮数 每几轮 rounds every' },
  { id: 'memory-tidy', tab: 'memory', anchor: 'memory-tidy', labelKey: 'memoryUi.tidy', keywords: '整理 Dream 合并 tidy consolidate', needs: ['desktop'] },
  { id: 'memory-fallback', tab: 'memory', anchor: 'memory-fallback', labelKey: 'memoryUi.fallback', keywords: '额度用完 后台额度 对话模型 quota runs out fallback', needs: ['desktop'] },
  { id: 'memory-model', tab: 'memory', anchor: 'memory-model', labelKey: 'memoryUi.model', keywords: '补记模型 后台额度 model background quota' },
  { id: 'memory-title', tab: 'memory', anchor: 'memory-title', labelKey: 'memoryUi.autoTitle', keywords: '标题 起标题 会话标题 title' },
  { id: 'memory-emoji', tab: 'memory', anchor: 'memory-emoji', labelKey: 'memoryUi.autoEmoji', keywords: '图标 emoji 会话图标 icon' },
  { id: 'memory-summary', tab: 'memory', anchor: 'memory-summary', labelKey: 'memoryUi.summary', keywords: '摘要 会话摘要 summary', needs: ['desktop'] },
  { id: 'memory-title-follows', tab: 'memory', anchor: 'memory-title-follows', labelKey: 'memoryUi.titleFollows', keywords: '更新标题 随对话 title update', needs: ['desktop'] },
  { id: 'default-models', tab: 'model', sub: 'm-models', labelKey: 'modelsettings.defaults', keywords: '默认模型 后台任务 图像识别 图像生成 视频生成 翻译 跟随 default model background vision image video translate 额度用完 后备 换模型 quota fallback 通道 并发 同时请求 限流 排队 channel concurrency rate limit' },
  // 提供方、联网搜索 11-26 并进「模型与服务」(m-display);id 不变 —— 引擎的提示词与 Agent 的 open-settings 清单按 id 找
  { id: 'model-providers', tab: 'model', sub: 'm-display', anchor: 'model-sources', labelKey: 'modelsettings.providers', keywords: '提供方 服务商 连接 apikey provider connection 添加模型 add model' },
  { id: 'masking', tab: 'model', sub: 'm-display', anchor: 'masking', labelKey: 'maskset.title', keywords: '脱敏 遮住 密钥 令牌 隐私 占位符 mask redact secret privacy placeholder' },
  { id: 'web-search', tab: 'model', sub: 'm-websearch', labelKey: 'settings.sub.webSearch', keywords: '联网 搜索 search web' },
  { id: 'voice', tab: 'model', sub: 'm-voice', labelKey: 'settings.sub.voice', keywords: '语音 朗读 音色 通话 打电话 听写 voice tts speech call realtime dictation' },
  { id: 'theme-language', tab: 'theme', anchor: 'theme-language', labelKey: 'settings.theme.langLabel', keywords: '设计语言 主题 theme language' },
  { id: 'startup-appearance', tab: 'theme', anchor: 'startup-appearance', labelKey: 'startupAppearance.title', keywords: '开屏 启动 加载 动画 图标 splash startup loading animation icon dock taskbar' },
  { id: 'palette', tab: 'theme', anchor: 'palette', labelKey: 'settings.theme.skinLabel', keywords: '配色 颜色 color palette accent' },
  { id: 'color-mode', tab: 'theme', anchor: 'color-mode', labelKey: 'settings.theme.modeLabel', keywords: '深色 浅色 暗色 明暗 dark light' },
  { id: 'ui-zoom', tab: 'theme', anchor: 'ui-zoom', labelKey: 'settings.theme.zoomLabel', keywords: '缩放 界面大小 zoom scale' },
  { id: 'glass', tab: 'theme', anchor: 'glass', labelKey: 'settings.theme.glassLabel', keywords: '毛玻璃 透明 glass blur' },
  { id: 'glass-window', tab: 'theme', anchor: 'glass-window', labelKey: 'settings.theme.glassWindow', keywords: '侧栏 透明 桌面 窗口玻璃 亚克力 sidebar window glass acrylic vibrancy translucent' },
  { id: 'ambient', tab: 'theme', anchor: 'ambient', labelKey: 'settings.theme.ambient', keywords: '取色 染色 外壳 内容 颜色 ambient tint chrome color' },
  { id: 'visuals', tab: 'model', sub: 'm-models', anchor: 'visuals', labelKey: 'settings.theme.visuals', keywords: 'Intelligent UI 智能界面 可视化 图文 图片 来源 图表 Sketch visuals interactive display' },
  { id: 'smooth-caret', tab: 'theme', anchor: 'smooth-caret', labelKey: 'settings.theme.smoothCaret', keywords: '光标 caret cursor' },
  { id: 'selection-bar', tab: 'theme', anchor: 'selection-bar', labelKey: 'settingsmodal.selectionBar', keywords: '划线 选中 划词 工具栏 引用 翻译 朗读 插件 钉 常驻 自动 划选后自动 selection toolbar highlight quote translate read aloud pin plugin run on select' },
  // 2026-10-14 从「外观」搬到 高级 → 界面与会话。行的位置不动:这份表的顺序原样进给模型看的落点清单(settingsTarget.ts agentSettingsTargets)。
  { id: 'prompt-suggest', tab: 'advanced', sub: 'a-ui', anchor: 'prompt-suggest', labelKey: 'settings.promptSuggest', keywords: '输入建议 下一句 预测 补全 灰字 Tab suggestion autocomplete predict next prompt', needs: ['tangu', 'host', 'hover', 'wide'] },
  { id: 'chat-avatars', tab: 'theme', anchor: 'chat-avatars', labelKey: 'settings.theme.chatAvatars', keywords: '头像 聊天 avatar chat', needs: ['tangu'] },
  { id: 'calm-dim', tab: 'theme', anchor: 'calm-dim', labelKey: 'settings.theme.calmDim', keywords: '外围淡出 呼吸感 变淡 退后 侧栏 标签 dim fade quiet calm surroundings sidebar ribbon', needs: ['hover'] },
  { id: 'calm-reading', tab: 'theme', anchor: 'calm-reading', labelKey: 'settings.theme.calmReading', keywords: '宽松正文 呼吸感 行距 段距 行高 阅读宽度 line height spacing reading relaxed calm' },
  { id: 'calm-motion', tab: 'theme', anchor: 'calm-motion', labelKey: 'settings.theme.calmMotion', keywords: '舒缓过渡 呼吸感 动画 节奏 慢 transition animation motion gentle calm' },
  { id: 'motion-theme', tab: 'theme', anchor: 'motion-theme', labelKey: 'settings.motionTheme.title', keywords: '动效主题 动画 动效 水滴 拉伸 平移 液滴 风格 motion theme animation droplet stretch glide genesis' },
  { id: 'motion-fade', tab: 'theme', anchor: 'motion-fade', labelKey: 'settings.motionTheme.fadeOnly', keywords: '只淡入淡出 减少动态效果 淡入 淡出 晕动 无障碍 fade only reduce motion accessibility' },
  { id: 'ribbon-auto-home', tab: 'spaces', anchor: 'ribbon-auto-home', labelKey: 'settings.theme.ribbonAutoHome', keywords: '归位 Ribbon 滚动 复位 滚轮 scroll reset', needs: ['wide'] },
  { id: 'fonts', tab: 'theme', anchor: 'fonts', labelKey: 'settings.theme.typographyTitle', keywords: '字体 font typography 小字增强 字重 dpi weight' },
  { id: 'notes-attachments', tab: 'notes', anchor: 'notes-attachments', labelKey: 'settings.notes.modeLabel', keywords: '附件 图片 attachment image', needs: ['stored'] },
  { id: 'daily-notes', tab: 'notes', anchor: 'daily-notes', labelKey: 'settings.notes.dailyLabel', keywords: '日记 每日 daily journal', needs: ['stored'] },
  { id: 'notebook-scroll', tab: 'notes', anchor: 'notebook-scroll', labelKey: 'settings.notes.notebookScrollLabel', keywords: '笔记本 滚动 翻页 上下 scroll notebook pages vertical turn' },
  { id: 'agent-browser', tab: 'browser', anchor: 'agent-browser', labelKey: 'settings.browser.agentBrowser', keywords: '浏览器 browser chrome', needs: ['stored'] },
  { id: 'browser-sites', tab: 'browser', anchor: 'browser-sites', labelKey: 'settings.browserSites.title', keywords: '已放行 放行 网站 允许 撤销 审批 浏览器 allowed sites site permissions approve revoke browser', needs: ['host'] },
  // 电脑操作(引擎插件 computer-use)的表单由插件 schema 渲染,锚点落在整页;插件没启用时这一页不在,结果也不出。
  { id: 'jev', tab: 'computer-use', anchor: 'computer-use', labelKey: 'settings.search.jev', keywords: 'jev 加速 置信度 视觉 定位 typesafe 电脑操作 acceleration confidence vision computer use' },
  // 设置 › 设备(原 Ribbon 胶囊菜单)
  { id: 'units-switch', tab: 'units', anchor: 'units-switch', labelKey: 'unit.switchTitle', keywords: '设备 切换 本地 云端 直连 中转 P2P 通过地址连接 devices switch local cloud lan relay address unit' },
  { id: 'units-host', tab: 'units', anchor: 'units-host', labelKey: 'unit.hostToggle', keywords: '允许其他设备连接 互联 直连地址 来访设备 配对 回收 allow connect host lan address visiting paired revoke' },
  // P1-K4:设置 › 远程会话(只在有主进程 API 的本机列,tab 门控即可)
  { id: 'remote-sessions-switch', tab: 'remote-sessions', anchor: 'remote-sessions-switch', labelKey: 'remoteSessions.switch', keywords: '远程会话 手机 远程 允许 remote session phone allow' },
  { id: 'remote-approval-cap', tab: 'remote-sessions', anchor: 'remote-approval-cap', labelKey: 'remoteSessions.cap', keywords: '远程审批档 全自动 审批 remote approval full auto' },
  { id: 'remote-trusted-devices', tab: 'remote-sessions', anchor: 'remote-trusted-devices', labelKey: 'remoteSessions.trusted', keywords: '信任设备 已允许 撤销 浏览器 网页版 P2P trusted allowed devices revoke browser web app' },
  // P1-K2:急停与远程锁定(经 K4 扩展槽挂在远程会话页末尾)
  { id: 'remote-safety', tab: 'remote-sessions', anchor: 'remote-safety', labelKey: 'remoteSafety.title', keywords: '急停 紧急停止 锁定 解锁 快捷键 停止远程任务 emergency stop lock unlock shortcut hotkey stop remote tasks' },
  { id: 'computer-history', tab: 'computer-history', anchor: 'computer-history', labelKey: 'settingsmodal.tab.computerHistory', keywords: '电脑历史 活动记录 隐私 排除 暂停 computer history activity privacy recording exclude pause' },
  { id: 'connectors', tab: 'connectors', labelKey: 'settings.tab.connectors', keywords: '连接器 Notion Linear Figma 高德 登录 授权 Key connectors connector sign in oauth', needs: ['desktop'] },
  { id: 'mcp-json', tab: 'mcp', labelKey: 'mcpImport.open', keywords: 'JSON 导入 粘贴 配置 MCP import paste config', needs: ['host'] },
  { id: 'mcp-server', tab: 'advanced', sub: 'a-mcp', labelKey: 'settings.sub.mcpServer', keywords: '对外 端点 endpoint mcp' },
  { id: 'reset-layout', tab: 'advanced', sub: 'a-ui', anchor: 'reset-layout', labelKey: 'settingsmodal.advanced.resetLayout', keywords: '布局 恢复 layout reset' },
  { id: 'clear-data', tab: 'advanced', sub: 'a-data', labelKey: 'settings.sub.data', keywords: '清空 卸载 重置 clear reset data' },
  { id: 'update-source', tab: 'about', anchor: 'update-source', labelKey: 'about.update.source', keywords: '更新来源 下载来源 官网 新版本 update source download from website github' },
  { id: 'language', tab: 'about', anchor: 'language', labelKey: 'common.language', keywords: '语言 中文 英文 language english chinese' },
]

/** 插件表单仍提供这一项时,把兼容入口加入当前搜索。 */
export function strictBackgroundSearchEntry(fields: readonly { key: string }[] | undefined): SettingsSearchEntry | undefined {
  if (!Array.isArray(fields) || !fields.some((field) => field?.key === 'headless')) return undefined
  return { id: 'strict-background', tab: 'computer-use', anchor: 'strict-background', labelKey: 'settings.search.strictBackground', keywords: '严格后台 绝不抢前台 strict background never take the foreground headless' }
}

/** 纯匹配:标签(已 t() 求值)或别名包含查询串(不分大小写)。 */
export function matchesSettingsQuery(entry: SettingsSearchEntry, label: string, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return false
  return label.toLowerCase().includes(q) || entry.keywords.toLowerCase().includes(q)
}
