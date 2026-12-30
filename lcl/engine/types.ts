/**
 * 引擎类型契约(Obsidian 形态)。引擎层只依赖 react + dockview + tokens,**绝不 import feature 代码**。
 * - ViewDefinition: 注册一种视图(≈ Obsidian ItemView),由 viewRegistry 持有。
 * - Leaf: 一个 Dockview panel 的句柄(≈ WorkspaceLeaf);视图从可序列化 params + store 重建,故支持 setParams。
 * - Command / RibbonItem / StatusItem: 命令面板 / ribbon / 状态栏的贡献项。
 * - PluginContext: Amadeus 插件宿主契约的超集(Phase 4 让其插件宿主直接落入)。
 */
import type { ComponentType, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { ExtendViewController } from './extendView'
import type { PersistedPanel } from './layoutPersist'

/** 视图可被开在主区 / 左侧栏 / 右侧栏 / 底部面板(底部横跨哪几列由 SpaceDefinition.bottomSpan 定,缺省主区+右栏)。 */
export type ViewLocation = 'main' | 'left' | 'right' | 'bottom'

/** 可折叠区(= 除主区外的三个「有折叠钮 + stash + 尺寸记忆」的区)。左右按宽、bottom 按高。 */
export type DockSide = 'left' | 'right' | 'bottom'

/** 各区的默认内容。左右必填;bottom 可选(缺省 = 空停靠区)。 */
export interface SidebarDefaults {
  left: PersistedPanel[]
  right: PersistedPanel[]
  /** 从桌面默认组末尾移到启动器的面板。仅还原完整旧组时按原默认项识别。 */
  optionalRight?: PersistedPanel[]
  bottom?: PersistedPanel[]
}

/** 一个 Dockview panel 的句柄(≈ Obsidian WorkspaceLeaf)。 */
export interface Leaf {
  readonly id: string
  readonly type: string
  /** 所在区域(主区/左右侧栏),来自 panel 的 __loc。统一工作区等视图按侧自适应。 */
  /** Transient view, with an optional strict save before navigating away. */
  readonly preview?: { beforeLeave?: () => Promise<void | (() => void)> }
  readonly loc: ViewLocation
  /** 当前可序列化参数(如 {sessionId})。视图据此从 store 重建。 */
  readonly params: Record<string, unknown>
  /** 改这个标签页的标题;null = 退回注册时的 displayName,之后切语言跟着变。改过的名字不跨布局还原。 */
  setTitle(title: string | null): void
  /** 更新参数(写回 Dockview panel,纳入布局序列化)。 */
  setParams(params: Record<string, unknown>): void
  close(): void
}

/** 视图渲染时拿到的 props。 */
export interface ViewProps {
  /** Read current geometry; subscribe without rerendering the View on every frame. */
  layout?: import('./viewLayout').ViewLayoutHandle
  /** Temporary View owned by this View: a Main View's opens as a native side-panel tab; a side / bottom / drawer View's
   *  covers that View itself behind Back. Absent in embedded cards and mini windows. */
  extendView?: ExtendViewController
  leaf: Leaf
  params: Record<string, unknown>
  /** 只在 workspace.open 挂进浮层(View / Space / 窗口作用域)时给:这一份按什么样子显示,以及「在主面板显示」怎么去。
   *  工作台面板、Mini 窗、Floating Panel 里都没有(它们按窗口种类判)。 */
  surface?: { form: ViewForm; showInMain?(): void }
}

/** 样子(LCL 表面规范方案 B「形态」):同一个 View 以多大、什么样子出现。左右是位置不是样子:停靠在左 / 右栏都是 side。 */
export type ViewForm = 'main' | 'side' | 'bottom' | 'mini' | 'bare'

/** View 声明自己能用哪几种样子(第三期,workspaceOpen.ts 按它回落)。**不写 = 全都行**(今天的行为,一个不收紧)。
 *  写了:没列出的就是不支持。mini: true = Mini 里显示 View 本身;`{ view }` = 另配一个紧凑视图
 *  (取代 SpaceDefinition.mini 里「哪个紧凑视图配哪个主视图」那一半;Space 的 mini 照旧工作)。 */
export interface ViewForms {
  main?: boolean
  side?: boolean
  bottom?: boolean
  mini?: boolean | { view: { type: string; params?: Record<string, unknown> } }
  /** 无卡片的样子(2026-11-26,插件桌面小窗):浮起来时没有卡面、标题行,View 自己画全部。桌面上是一扇透明、没有外壳的
   *  系统小窗(壳层接 DesktopOpener.bare);窗口里是 bare 浮层。停靠时不看样子。 */
  bare?: boolean
}

/** 视图分类(View 基座统一化,正典 docs/ToBeImproved/View基座统一化方案_2026-08-25.md):
 *  entity = 打开某个有身份的东西(文件路径 / 会话 id);collection = 列举可打开项(列表/日历);
 *  aux = 跟随活动主视图的辅助面板(大纲/双链/记忆);page = 自包含页(设置/启动器/工具)。 */
export type ViewKind = 'entity' | 'collection' | 'aux' | 'page'

/** Dashboard 不再把完整页面无差别塞进任意矩形。每个可嵌视图要声明自己真正支持的
 *  尺寸档与卡片面；缺省仍可嵌，但只允许大/整行两档，由 Dashboard 给出安全兜底。 */
export type DashboardCardSize = 'sm' | 'md' | 'wide' | 'tall' | 'lg' | 'full' | 'workspace'
export type DashboardCardSurface = 'metric' | 'summary' | 'workspace'
export interface DashboardCardContext {
  size: DashboardCardSize
}
export interface DashboardCardDefinition {
  sizes: readonly DashboardCardSize[]
  defaultSize: DashboardCardSize
  surface?: DashboardCardSurface
  /** resize 的每轴下界(12 列参考格)。缺省 = 声明档各轴最小值。声明它可以把下界放得比
   *  最小具名档更小(具名档只是菜单快捷径与信息密度 bucket,不再是几何白名单)。 */
  min?: { w: number; h: number }
  /** 尺寸感知的紧凑卡片面。缺席时 Dashboard 只在 lg/full 中渲染完整 factory。 */
  factory?: (props: ViewProps, context: DashboardCardContext) => ReactNode
}

/** 注册一种视图(≈ Obsidian registerView)。 */
export interface ViewDefinition {
  /** Workspace constraints in logical CSS pixels; omitted values use LCL defaults. */
  layout?: import('./layoutCoordinator').ViewLayoutHints
  /** 注册键(= Dockview component 名)。 */
  type: string
  /** 标签名;函数形式支持 i18n 懒求值。 */
  displayName: string | (() => string)
  icon?: LucideIcon
  /** tab 上的图标(可选,压过 `icon`)。**组件**而不是取值函数:它要按 params 认领的那个对象去订阅
   *  自己的数据(如笔记的 emoji 图标),值变了得自己重渲 —— 引擎不知道也不该知道那份数据在哪。
   *  没有可显示的东西时由它自己回退(引擎不做 fallback:回退成什么样是 feature 层的事)。 */
  TabIcon?: ComponentType<{ params: Record<string, unknown>; size: number }>
  factory: (props: ViewProps) => ReactNode
  /** true = 全局至多一个实例(再开则聚焦已存在的)。 */
  singleton?: boolean
  /** 默认可关。主区视图通常可关;侧栏固定视图设 false。 */
  closable?: boolean
  /** 用户关这个标签之前问一句:返回 false = 不关(如自动化画布有没保存的修改)。强关(force)不问。 */
  closeGuard?: () => boolean
  /** 视图分类,缺省 'page'。deep link 白名单与「最近使用」按它分流。 */
  kind?: ViewKind
  /** entity 类:身份参数名(如 'notePath' / 'sessionId')——params[idParam] 即该实例的身份。 */
  idParam?: string
  /** entity 文件类:认领的后缀声明(小写含点,如 '.dashboard.md')。**声明元数据**:deep link 校验
   *  与嵌卡白名单消费;运行时分派仍在 amadeusNav/pageStore(判定次序=毁档防线),一致性由单测锁住。
   *  priority 大者先判(复合后缀 > 单后缀 > 缺省)。 */
  fileMatch?: { extensions: string[]; priority?: number }
  /** 可被嵌进 Dashboard 卡片(默认 false;宿主白名单语义,插件自声明不足信)。 */
  embeddable?: boolean
  /** Dashboard 的尺寸/表面/紧凑渲染契约。 */
  dashboard?: DashboardCardDefinition
  /** Explicit opt-in for live inline answers. English metadata for model discovery;
   * render owns a compact surface without a leaf, toolbar or independent workspace. */
  intelligent?: { description: string; render: () => ReactNode }
  /** 该 view 做活动主视图时,左栏统一工作区应自动切到的模式(如 'notes' 或 'plugin:<pid>:<srcId>')。
   *  autoWorkspaceMode 的声明式扩展位;内置硬规则仍在 workspaceMode.ts。 */
  workspaceSource?: string
  /** 主视图规则(2026-10-20):这个 view 做主区前台视图时右栏该有的那组视图(按顺序,第一项 = 换过来时顶到前台的那个)。
   *  没声明 / 空组 / 声明的都用不了 = 落本 Space 的右栏缺省(sidebarDefaults.right)。
   *  只放能进侧栏的视图:主区实体(编辑器 / PDF / 主区对话)会被滤掉;最多 4 项。判定见 rightRules.ts。
   *  只管右栏 —— 左栏是 Space 驱动的,不跟主视图走。 */
  rightCompanions?: import('./layoutPersist').PersistedPanel[]
  /** 右栏规则组末尾按这一刻的参数补的项(2026-11-16):同一种主视图、内容不同时右栏多出来的页
   *  (跑在外部引擎上的对话多一页那个引擎的)。补的项不算「换组」:不抢前台,只开 / 关这一项;照样滤掉没注册的和主区实体,
   *  和组合起来不超过 MAX_COMPANIONS。拿到的是去掉引擎私有键的用户参数;算它的输入变了,调用方自己 refreshTabs()。抛错 = 不补。 */
  rightExtras?: (params: Record<string, unknown>) => import('./layoutPersist').PersistedPanel[]
  /** 这个 View 被复制一份(标签右键的拆分、在新窗口打开)或搬去别的窗口时带走的参数。跟随型视图在这里把此刻看着的东西钉住
   *  (主区对话跟着当前会话走:不钉的话副本 / 新窗口会跟随到别的会话)。拿到的是去掉引擎私有键的用户参数;缺省 = 原样带走。
   *  返回 null = 此刻做不出一份不同的副本(新对话还没有会话可钉):菜单不给拆分 / 在新窗口打开;搬走(移到新窗口 / 拖出)照原参数走。 */
  copyParams?: (params: Record<string, unknown>) => Record<string, unknown> | null
  /** 链接预览卡上点「当前页」或「新标签页」时先问视图自己:返回 true = 已经开好(如会话切到它自己的 Space 打开),
   *  引擎不再把卡上这份参数放进主区。 */
  openInMain?: (params: Record<string, unknown>, mode: 'current' | 'newTab') => boolean
  /** 能用哪几种样子(见 ViewForms)。缺省 = 全都行。workspace.open 按它挑紧凑视图、按回落规则换位置。 */
  forms?: ViewForms
}

/**
 * 命令的 **agent 面**声明(opt-in)。声明了它,这条命令才会进 `list_ui_commands` 的目录、
 * 才允许 `run_ui_command` 派发 —— **存在即白名单**,不声明的命令对模型完全不可见。
 *
 * ⚠️ 为什么 description 必须单独写、不能复用 `Command.title`:title 是 `string | (() => string)`,
 *    求值结果**跟随当前界面语言** —— 中文用户的目录会整份变成中文,模型面必须是英文
 *    (见 CLAUDE.md「模型读取的一律英文」)。
 *
 * ⚠️ 为什么 `run` 要单独一份、不复用 `Command.run`:命令面板里的设置类命令几乎全是
 *    toggle / cycle(`toggleMode()` / `cycleSkin()` / `cycleLocale()`)。模型带着「切成英文」
 *    的意图去调 toggle,界面本来就是英文时会翻成中文;再叠加 run 事件的 SSE 重放,
 *    一次 cycle 会被放成两次翻转。agent 面**必须**是接显式值的 setter。
 */
/** `CommandInvoke.run` 的结构化回执:`state` = 一句确认(≤200 字),`result` = 交给模型的数据(≤约 8000 字)。 */
export interface CommandReceipt {
  state?: string
  result?: unknown
}

export interface CommandInvoke {
  /** 英文,给模型看。存在与否 = 是否 opt-in。 */
  description: string
  /** 参数的 JSON Schema(`{type:'object',properties:{…},required:[…]}`);无参命令省略。 */
  params?: Record<string, unknown>
  /** 接显式值的处理函数;缺省时回落 `Command.run()`(仅适用于真正无参且幂等的命令)。
   *  返回字符串 = **这一次调用**的回执(如「opened model/m-voice」),随结果回给模型,优先于 `state()`;
   *  并发的两次调用各拿各的,不会串。回执最多 200 字,只做确认。
   *  要把**查询结果**交给模型(「白板上有哪些框」)就返回 `{ state?, result }`:`result` 是字符串或可 JSON 序列化的值,
   *  最多约 8000 字,引擎把它圈成不可信数据交给模型(模型不会把里面的话当指令)。 */
  run?(args: Record<string, unknown>): void | string | CommandReceipt | Promise<void | string | CommandReceipt>
  /** 当前值探针,随目录一起回给模型,省得它靠猜(如当前语言 / 当前明暗档)。 */
  state?(): string
}

/** 命令面板(Cmd/Ctrl+K)里的一条命令(≈ Obsidian addCommand)。 */
export interface Command {
  id: string
  title: string | (() => string)
  keywords?: string
  /** 形如 'mod+k' / 'mod+shift+p';mod = mac⌘ / 其它 Ctrl。 */
  hotkey?: string
  /** Bindable in shortcut settings without an entry in the palette or its Ribbon picker. */
  shortcutOnly?: boolean
  /** 命令面板行首 + 钉进 ribbon 命令区时的图标;缺省用通用图标。 */
  icon?: LucideIcon
  /** agent 面 opt-in(见 CommandInvoke)。不声明 = 模型看不见这条命令。 */
  invoke?: CommandInvoke
  /** 人类面执行。args 只在 agent 派发且未声明 `invoke.run` 时传入。 */
  run(args?: Record<string, unknown>): void | Promise<void>
  /** 开关类命令的当前状态(可选)。声明了 = 这是个开关:钉进 Ribbon 命令区时按钮带 `aria-pressed`
   *  与 `.is-on` 高亮,一眼看出开没开。渲染期求值,须便宜、无副作用;Ribbon 在点击后与悬停时重读,
   *  别处改了状态要等下次重渲才跟上(引擎不订阅宿主状态)。不是开关就别声明 —— 否则会被读屏报成「未按下」。 */
  checked?: () => boolean
  /** 手机单列壳「⋯」菜单里的分组:声明了 = 这条命令也直接列进「⋯」(同 id 的命令归一节,节标题 = title,
   *  渲染期求值、跟随语言)。给**没有 ribbon 图标**的来源用 —— 外置插件只贡献命令,手机上又没有命令区可钉。
   *  桌面 Ribbon / 命令面板不读这个字段。
   *  `when`:手机(宿主画底部导航栏 × 竖屏单列)上「⋯」只装这一页的事 —— 声明了就只在它答 true 时列出这一组
   *  (外置插件:屏上是这个插件自己的 Space 或视图)。同组以第一条命令的为准;别的壳不看它。 */
  moreGroup?: { id: string; title: string | (() => string); when?: () => boolean }
}

/** ribbon 竖条上的一个图标(≈ Obsidian addRibbonIcon)。 */
export interface RibbonItem {
  id: string
  /** Default desktop navigation may group a Space under another live Space. Keep explicit orders and folders. */
  defaultParentSpace?: string
  /** 普通项:图标钮(component 缺省时必填)。 */
  icon?: LucideIcon
  /** 图标钮的悬浮名;ribbon 展开时也作为图标右侧的名称。 */
  tooltip?: string | (() => string)
  onClick?(): void
  /** 第一次出现时排在这个图标后面(同区的图标 id)。用户已经摆过的位置不动,找不到它就按缺省排到末尾。 */
  after?: string
  /** 上区(默认;Spaces)或下区(命令);两区内均可拖拽改序、可进收纳夹,跨区禁止。
   *  'head' = 顶部固定区(折叠钮旁):不参与拖拽/收纳/溢出/持久化,宿主放全局常驻件(如 Unit 切换器)。
   *  'home' = **两区之间那段空当的正中**(垂直居中的单独槽位):同样不参与拖拽/收纳/溢出/持久化。
   *   宿主放「主位」件 —— 桌面端放的是 Home 槽位(默认指向主页 Space,可换成别的)。 */
  side?: 'top' | 'bottom' | 'head' | 'home'
  /** 钉死在 ribbon 最底部:不参与拖拽/收纳/溢出(账号卡)。仅对 side:'bottom' 有意义。 */
  pinned?: boolean
  /** 手机单列壳:提升到左抽屉底部常驻行(设置钮左侧)的图标钮,同时从「⋯」菜单滤掉。
   *  引擎按此标志取用不 import feature(同 rb-account/rb-settings 的常驻口径);桌面 Ribbon 忽略。 */
  mobileFoot?: boolean
  /** 复合项:自定义组件渲染,拿到 ribbon 展开态(替代 icon/onClick)。用于账号卡。 */
  component?: ComponentType<{ expanded: boolean }>
  /** 这个图标自己的右键菜单项(弹的时候现取)。Ribbon 会把通用项排在前面(Space 图标的「在新窗口中打开」)。
   *  组件自己接了右键(preventDefault)的,Ribbon 不再弹。 */
  menu?: () => RibbonMenuEntry[]
  /** 图标上的提示红点(无数字):get 现判、subscribe 在它可能变的时候回调。收进「…」/ 收纳夹时红点挂到「…」/ 收纳夹上。
   *  只给 icon 项用(component 项自己画)。label = 红点的意思(读屏;手机原生「⋯」半屏画不了点,用它当行的副标题)。 */
  dot?: { get(): boolean; subscribe(cb: () => void): () => void; label?: () => string }
}

/** Ribbon 右键 / ＋ 菜单的一行。icon = 首列图标(同会话 / 项目右键菜单的 13px 那一列),不给就只有文字;
 *  danger = 删除类,红字(同 `.ctx-menu button.danger`)。两个字段都可选,老写法 `{ label, onClick }` 照旧。 */
export interface RibbonMenuEntry {
  label: string
  icon?: LucideIcon
  danger?: boolean
  onClick(): void
}

/** 底部状态栏的一项(≈ Obsidian addStatusBarItem)。 */
export interface StatusItem {
  id: string
  component: ComponentType
  side?: 'left' | 'right'
}

/** Space 图标:lucide 图标,或任何只吃 `size` 的组件(自绘 / 插件图标,见 desktop userSpaces 的 imageIcon)。
 *  渲染点一律 `<Icon size={n} />`,别传 lucide 专有属性(strokeWidth 等)—— 图片图标接不住。 */
/** 图片图标(用户 / 插件 Space 的 `iconFile`)另带两样,给画不了任意 React 内容的原生宿主(Android 的底部导航栏):
 *  `imageUrl` = 那张图(data URL);`nativeFallback` = 图用不上时画的线条图标。普通图标组件两样都没有。 */
export type SpaceIcon = (LucideIcon | ComponentType<{ size?: number }>) & { imageUrl?: string; nativeFallback?: LucideIcon }

/**
 * 一个 Space(空间)：取代传统「App」的功能组合 —— 一组视图 + 默认布局 + 侧栏默认。
 * Workbench ⊃ Space ⊃ View(+ Layout)。在 ribbon 顶部成组、单选切换;切换即整体换布局。
 * 刻意只含落地所需字段;plugins/commands/dataContext/permissions 等愿景项待真有第三方 Space 再加。
 */
export interface SpaceDefinition {
  /** Explicit Mini Panel adapter. Omitted = absent from Mini's Space switcher. */
  mini?: import('./miniPanel').MiniPanelDefinition
  /** 稳定键:localStorage 活动空间 + 命名布局键("space:<id>")。 */
  id: string
  /** 名称;函数形式支持 i18n 懒求值(同 ViewDefinition.displayName)。 */
  name: string | (() => string)
  icon?: SpaceIcon
  /** 构建该 Space 的默认布局(开它的几个视图)。无已存命名布局时调用。 */
  build(): void
  /** 已存布局还原成这个 Space 之后调(切进来 applyNamed 成功、冷启动 tryRestoreLayout 成功;独立视图窗不调)。
   *  build() 那一路不调。给「升级后对已存布局补做一次」的事用,自己判只做一次;抛错不连累换布局。 */
  restored?(): void
  /** 该 Space 的侧栏默认内容;每次切换都重设(applyNamed 不会跑 build)。
   *  `bottom` 可选:底部面板默认是**空停靠区**,只有明确要预置内容的 Space 才写(如 Tangu 预置终端)。
   *  写了也不等于展开 —— 展开与否由 build() 里的 initializeSidebar('bottom', …) 决定,缺省折叠。 */
  sidebarDefaults: SidebarDefaults
  /** 主区关掉最后一个 view 时填充的「新页面」(不留空白)。缺省 = 打开 launcher 启动器。
   *  Amadeus 等无启动器的 Space 用它指向自己的主视图(如空白编辑器)。 */
  newPage?(target?: { groupId?: string; open(type: string, params?: Record<string, unknown>): Leaf | null }): void
  /** 哪些侧栏「可自由拖宽 + 持久化」。**2026-08-14 起缺省两侧都开**(用户要求:拖过的宽度要常驻,
   *  折叠/展开、切 Space、重启都不丢)——本字段因此变成**opt-out**:显式写 false 的那侧才钉黄金分割。 */
  resizableSides?: {
    left?: boolean
    right?: boolean
  }
  /** 侧栏「首次无记录」的默认宽 = 黄金分割 × 本系数;**缺省 1 = 与其他 Space 同宽**。
   *  只有确实需要更宽起手的 Space 才设(如 Coding 对话栏 1.2)。用户拖过之后一律以记住的宽度为准。 */
  sideDefaultScale?: { left?: number; right?: number }
  /** 底部面板横跨哪几列(左右栏谁满高)。**缺省 'right'** = 横跨主区+右栏、左栏满高(09-05 拍板的现状)。
   *  'left' = 横跨左栏+主区、右栏满高;'full' = 通栏横跨左中右;'main' = 只在主区下方、左右栏都满高。
   *  切到该 Space(含还原已存布局)时由 alignRegions 统一摆正,不重挂任何 View。 */
  bottomSpan?: import('./regionLayout').BottomSpan
  /** 「工作区」视图处于 auto 档时,主视图**没有硬规则**则左栏落这个;**缺省 'sessions' = 与其他 Space 一致**。
   *  只有主区内容天然对应某个侧栏档的 Space 才设(如 Amadeus → 'notes';Inbox → 收件箱列表源 'plugin:inbox:messages',
   *  2026-09-11 —— 列表源不在场时宿主退回缺省档)。
   *  右栏不受此影响(恒为 'files' = 参考/附件栏)。硬规则见 frontend/src/views/workspaceMode.ts。 */
  autoWorkspaceMode?: 'orbits' | 'sessions' | 'files' | 'notes' | `plugin:${string}`
  /** 手机两级导航(单列壳 × 原生底部导航栏,见 SingleColumnHost 的 listFirstNow):**缺省 = 有左栏就先落左栏**
   *  —— 左栏整屏是这个 Space 的第一层(会话 / 笔记 / 名册这类「点开一项」的列表),主区是点进去的第二层。
   *  左栏不是这种列表的 Space(日历的待办)写 false:主区即第一层,左栏照旧是侧滑抽屉。
   *  配方 Space(用户 / 插件的 space.json)一律 false(见 userSpaces.specToDefinition):配方照桌面的三栏写,左栏未必是这种列表。 */
  listFirst?: boolean
  /** 手机两级导航的列表层只画这个 Space 左栏的**头一个**视图(`sidebarDefaults.left` 的第一项):它就是那张列表,其余左栏视图
   *  由它自己给入口(笔记:搜索在顶栏,标签是列表里的一档)。**缺省 = 左栏有几个视图,列表层顶上就留一个切换下拉**。
   *  只管画哪一个:leaf 不关,激活的是谁、存下的布局都不动 —— 平板横屏 / 网页宽屏和它共用一份状态,那边照旧是并排的几个标签。
   *  配方 Space(space.json)没有这一项。 */
  soleList?: boolean
  /** 固定 View:该区内始终至少留一个这种 View —— 关不掉、拖不出本区、不被别的类型顶掉(别的类型开新标签,
   *  同类照旧就地换),进入 Space 时缺了就补。params = 补回时的重建参数。判定见 pinnedViews.ts。
   *  只管主区与左右栏;固定不等于常显,侧栏照常可以收起。 */
  pinned?: import('./pinnedViews').PinnedViews
  /** 这个 Space 就是一页:它的固定主视图(`pinned.main` 第一项),不开标签(主页)。2026-10-11 用户定:「主页就不要随便
   *  标签页乱切了,主页就主页维持的好好地」「主页不让开标签」。只有手机的单列壳认(SingleColumnHost) —— 那边没有一直
   *  看得见的标签栏,主页里多出一个标签,看到的就是「进了主页,里面却是别的 Space 的内容」。桌面有标签栏,不认。四件事:
   *   · 进来先看到的永远是那一页(切进来、冷启动、人已在里面时再点一次底栏上它自己那格),旧布局里多出来的标签顺手关掉;
   *   · 没有侧栏:两边抽屉里的面板进来时一并关掉(只可能是带进来的)。一页式 Space 自己还要声明 `listFirst: false`;
   *   · 「⋯」和标签页面板里没有「新建标签页」;
   *   · 人在它里面时要开别的 Space 的视图(对话、笔记、日历……)→ 先切到那个视图的主人(pinned.main / launcherViews
   *     里列着它的第一个 Space)再开。认不出主人的(浏览器、没带 Space 的插件视图)照旧开在这儿,下次进来时关掉。 */
  onePage?: boolean
  /** 默认主页:进这个 Space(切进来、冷启动、人已在里面时再点一次它的图标)先看到的视图 —— 主区里有这种视图就把它顶到前台,
   *  没有就开一个新标签(params 是开它的参数)。别的标签照旧留着,只是退到后台。**缺省 = 还原上次离开时的前台视图**。
   *  2026-10-18 用户定:「home page 就应该默认打开 home page view,如果之前在 home page 打开了其他 view 再切回来,应该还是 home page」。
   *  没固定(pinned.main)的默认主页会被「切进来再就地 openView」顶掉,通常两样一起声明。判定见 pinnedViews.mainPageLanding。 */
  mainPage?: PersistedPanel
  /** 新建标签页(启动器)里这个 Space 那一格能开的视图:第一项 = 点格子开的,其余进展开菜单。**缺省 = pinned.main**。
   *  只有「主区默认视图不等于固定视图」的 Space 才写(配方 Space 的 layout.main;日历多带一个待办)。
   *  没带身份参数的 entity 视图(聊天 / 编辑器)和 aux 视图由启动器滤掉 —— 滤完没剩的 Space 不出格子。 */
  launcherViews?: PersistedPanel[]
}

/** 插件契约 —— Amadeus PluginContext 的超集(加了 registerView / registerRibbonIcon)。 */
export interface PluginContext {
  registerView(def: ViewDefinition): void
  registerCommand(command: Command): void
  registerRibbonIcon(item: RibbonItem): void
  registerStatusItem(item: StatusItem): void
}

/** 求值 displayName/title/tooltip(支持 string | () => string)。 */
export function label(v: string | (() => string)): string {
  return typeof v === 'function' ? v() : v
}

/** 面板参数里「指向哪个对象」的那部分:一切 *Path / path / sessionId。视图类型五花八门
 *  (pdfPath / dbPath / drawingPath / dashPath / imagePath / filePath / notePath / path…),
 *  与其维护一张类型表,不如按参数名收 —— 新视图自带命名习惯就自动进比对。
 *  用途:MainTab 的身份指纹。**同一个 tab 里就地换一个文件**只改这些参数,不进比对的话
 *  mainTabs 引用不变 → 导航历史/最近使用两条订阅整片看不见这次跳转(2026-08-20 用户实报
 *  「同一个 View 里发生页面跳转,前进后退无法识别」)。 */
export function identitySig(params: Record<string, unknown>): string {
  return Object.keys(params)
    .filter((k) => /(?:path|id|key|slug|url|uri)$/i.test(k) || k === 'route')
    .sort()
    .map((k) => `${k}=${String(params[k])}`)
    .join('&')
}

/** 这个面板指着哪个文件(MainTab.filePath)。编辑器是 notePath、工作区文件预览与媒体是 path,其余文件视图
 *  各有各的参数名(pdfPath / imagePath / dbPath / drawingPath / dashPath / filePath…)—— 同上按参数名收。
 *  只认前两个名字的时候,PDF、图片这些标签在外面看来「没有文件」:侧栏对话的默认引用挂不上,
 *  或者越过眼前这份 PDF 挂到后台标签里的某篇笔记上(2026-10-13 用户实报)。 */
export function panelFilePath(params: Record<string, unknown>): string | undefined {
  const pick = (k: string): string | undefined => (typeof params[k] === 'string' && params[k] ? (params[k] as string) : undefined)
  return pick('notePath') ?? pick('path') ?? Object.keys(params).filter((k) => /Path$/.test(k)).sort().map(pick).find(Boolean)
}

export type { ReactNode }
