/**
 * 插件 ctx 的 Tangu 只读探针(叶子模块,2026-08-29+)。
 *
 * 为什么是探针而不是直接 import appStore:`pluginStore → appStore → SettingsModal → pluginStore`
 * 是一个真实的 import 环(appStore 顶部就 import 了 amadeus 的 pageStore)。做法同
 * `editorExtensions.ts` —— 叶子模块只存实现,由 `bootstrapEngine` 在装配时注入。
 *
 * 没注入(纯 Amadeus 壳 / unit 设备页 / 云端)→ `readTangu()` 恒 null,`ctx.tangu` 整个不注入,
 * 插件据此判断「这不是 Tangu 宿主」。这是**能力探测**,不是权限闸(模型名不敏感,不走 manifest
 * `capabilities` 白名单那道双闸)。
 */

import type { TanguSliceModule } from '../../stores/appStore'
import type { HostFactory } from '../../../../shared/pluginHostChannels'
import { Fragment, createContext, createElement, type ComponentProps, type ComponentType, type ReactElement, type ReactNode } from 'react'
import type { BtwSeed } from '@tangu/ui/views/chat2/btwStore'
import type { FilesPanel } from '@tangu/ui/views/chat2/FilesPanel'
import type { IntelligentUi, NativeDocument } from '@tangu/ui/components/IntelligentUi'
import type { tableCardTitle, tableUndoNote } from '@tangu/ui/views/chat2/TableChangeCards'
import type { TableRowsView } from '@tangu/ui/views/chat2/TableRowsView'
import type { SpecialKind } from '@tangu/ui/tangu/store/tanguSlice'
import type { mountPluginVideo, mountStoryboardBar } from '@tangu/ui/views/chat2/videoSurface'
import type { WorksPicking } from '@tangu/ui/views/chat2/worksPick'
import type { mountPluginPicture } from '@tangu/ui/views/chat2/PictureForm'
import type { actOnTicket, boardTurnOf, freshVideoTickets, quoteTicket, takeBoard, takeTicket, videosOf, watchVideos } from '@tangu/ui/views/chat2/videoTickets'
import type { CtxItem } from '../../components/RightPanel'
import type { ViewProps } from '@lcl/engine'
import type { Attachment } from '../../../../../tangu-agent/src/contracts/clientTypes'
import type { MuseStarter } from '../../types'
import type { PluginContactBar, PluginContactHero, PluginConversationList, PluginMessageList, PluginProfileCard } from './types'

export interface TanguModelInfo {
  /** 模型 id(引擎侧标识,如 `claude-opus-5`)。 */
  id: string
  /** 展示名(模型目录里查到的;查不到时回落成 id —— 目录还没拉回来时也不至于给空串)。 */
  name: string
}

/** 主区聊天此刻的**用量与档位**快照(2026-08-29+)。全部是「读一次拿走」的口径。 */
export interface TanguSessionInfo {
  /** 模型的上下文窗口(tokens);引擎报的真实预算优先于目录值。**未知给 0**,别当 128k 兜底用。 */
  contextWindow: number
  /** 当前上下文占用(最近一次 run 的 prompt tokens);没跑过给 0。 */
  contextTokens: number
  /** 本会话累计 tokens(历史 + 本次流式)。空态会话 = 0。 */
  sessionTokens: number
  /** 生效的思考档(`off`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`);不知道给 null。
   *  引擎报过 `thinkingEffective`(被能力表 clamp 后的真实档)就用它,否则用会话配置里的请求档。 */
  effort: string | null
}

/** Agent 在某个会话里**此刻在干什么**(2026-09-19+)。粗粒度状态机,专给「跟着 agent 做反应」的插件
 *  (Desk 伴随形象、状态栏小宠物)用;推导规则见 `stores/agentStatus.ts`。
 *  - idle     :没在跑(含新对话草稿、done/error 的余韵过期后)
 *  - thinking :在跑,但还没出字 / 在推理 / 工具结果回来等下一轮模型
 *  - speaking :正在流式输出正文
 *  - tool     :有工具在执行(或模型正在写工具参数,见 toolStage)
 *  - waiting  :等用户 —— 审批或提问(优先级最高:等人永远压过「在跑」)
 *  - error    :刚失败(余韵 ERROR_HOLD 后自动回 idle)
 *  - done     :刚成功结束(余韵 DONE_HOLD 后自动回 idle) */
export type TanguAgentPhase = 'idle' | 'thinking' | 'speaking' | 'tool' | 'waiting' | 'error' | 'done'

export interface TanguAgentStatus {
  phase: TanguAgentPhase
  /** 这份状态说的是哪个会话;新对话草稿 = null。 */
  sessionId: string | null
  runId: string | null
  /** tool:正在跑的工具名;waiting:待审批的工具名,或 'ask_user' / 'exit_plan_mode'。 */
  tool?: string
  /** tool 阶段细分:args = 模型还在写参数(未开始执行),exec = 正在执行。 */
  toolStage?: 'args' | 'exec'
  waitingFor?: 'approval' | 'inquiry'
  /** 本阶段开始时刻(ms,尽力而为)。 */
  since: number
  /** 仅 done / error:到这一刻回落 idle(订阅方会在那一刻收到 idle 回调)。 */
  until?: number
  /** 当前流式助手消息 id(speaking 期间用它区分「换了一条气泡」)。 */
  messageId?: string
  /** 当前流式助手消息正文 / 推理的累计字符数 —— 拉取式,插件自己按帧算增量做口型包络。 */
  textChars: number
  reasoningChars: number
  /** 这个会话用的是哪个 Agent(slug)。会话没显式选 → 用户的默认 Agent;草稿会话 → 新对话配置里选的那个。
   *  外部引擎会话 / 推导不出来 → undefined。 */
  agentSlug?: string
  /** 该 Agent 的展示名;名册里查不到(还没拉回来 / 已删)时省略。 */
  agentName?: string
  /** 语音通话里模型此刻的输出电平 0..1(2026-10-04+;RMS×4 截顶,正常说话多在 0.2–0.8)。
   *  **只在这个会话正在语音通话时出现**(模型没在出声 = 0)—— 出现就按它做口型(真实声音),别再用 textChars 的
   *  出字速度:通话中代办 run 在聊天区出字时,模型并没有出声。拉取式(~20Hz 更新),不进变更过滤。
   *  通话相位同时叠在 `phase` 上:模型出声 → speaking(压过其余一切);用户说完、模型还没开口且没有 run 在跑 → thinking。 */
  speechLevel?: number
}

/** Agent 名册的一条(2026-09-20+)。 */
export interface TanguAgentInfo { slug: string; name: string }

/** `agentStatus` / `subscribeAgentStatus` / `stop` 的会话参数(2026-11-13+ 起可传对象)。
 *  字符串 / null / 不传 = 会话 id(不传 = 主区活动会话,null = 草稿);
 *  对象里**只要有 `runId` 这个键**就按 run 找:当前正在跑这个 run 的会话,找不到就当没有(绝不回落到活动会话)。 */
export type TanguSessionTarget = string | null | undefined | { sessionId?: string | null; runId?: string | null }

/** 「什么都不知道」时的状态:草稿、没有探针的宿主、探针缺 agentStatus 的旧台架都回它。 */
export const idleAgentStatus = (sessionId: string | null): TanguAgentStatus =>
  ({ phase: 'idle', sessionId, runId: null, since: 0, textChars: 0, reasoningChars: 0 })

/** `startChat` 入参(2026-09-19+)。 */
export interface TanguStartChatOptions {
  /** Agent slug;不给 = 用户默认 Agent。不存在的 slug → ok:false。 */
  agent?: string
  /** 用户消息正文(送出或预填进输入框)。 */
  prompt: string
  /** true = 直接送出(只对**插件自己捆绑包里**的 Agent 生效,宿主在 pluginStore 那层把关);
   *  false / 不给 = 只预填进输入框,由用户按回车。 */
  send?: boolean
  /** Pictures for the input box, checked by pluginStore (shared/chatHandoff.ts). With any, the chat is only drafted. */
  images?: import('../../../../shared/chatHandoff').ChatHandoffFile[]
  /** Explicit Chat Box selection; applied after Agent defaults and before draft/send. */
  modelId?: string
  thinkingLevel?: import('../../../../shared/chatBox').ChatBoxSelection['thinkingLevel']
  /** 新会话的工作目录:**本机绝对路径**(pluginStore 已把插件给的库相对路径解析、钳在库内)。 */
  cwd?: string
  /** 宿主内部:调用方(pluginStore)的活性闸。探针在每个 await 之后、任何副作用之前复查,
   *  false → 不再动界面、返回 ok:false —— 等 Agent 名册的那几秒里插件被禁用,不许再替它开对话。 */
  alive?: () => boolean
}

export interface TanguStartChatResult {
  ok: boolean
  /** send:true 且成功时是新会话 id;预填时 undefined。 */
  sessionId?: string
  error?: string
}

/** `mountChat` 入参(2026-10-04+)。放行规则(cwd 钳在库内)在 pluginStore;探针只执行。 */
export interface TanguChatMountOptions {
  /** 归属的插件 id:与 cwd 一起定「接哪一条会话」,也是引用通道的目标名。 */
  owner: string
  /** Agent slug;不给 = 用户默认 Agent。不存在的 slug → ready 给 ok:false。 */
  agent?: string
  /** 插件给的工作文件夹(库相对,已去尾斜杠)。只用来给引用通道起目标名;落到哪个绝对路径由 resolveCwd 说了算。 */
  folder?: string
  /** folder → **本机绝对路径**(pluginStore 的放行规则:钳在库内、须本机执行)。探针等后端就绪之后才调 ——
   *  应用刚启动时桌面配置与笔记库都还没回来,当场解析会把「还没就绪」错当成「不能在本机跑」。解析不出来给 null。 */
  resolveCwd?: () => string | null
  /** 新建会话时的标题(重连既有会话时不改它)。 */
  title?: string
  /** 把对话定死在插件自己的一个模式上(2026-12-27+):模式全名的候选(`plugin:<引擎插件>/<模式>`,pluginStore 只拼本包的)。
   *  给了(哪怕是空数组)就必须是这个模式:引擎清单里一个都没有 → ready 给 ok:false,绝不退成普通对话。 */
  modes?: string[]
  /** 每次接上一条会话时调(第一次、重试、另开一条)。 */
  onSession?: (sessionId: string) => void
}

/** 挂载出来的对话在引用通道里的目标名(也是它的 `data-chat-surface`)。跟着(插件, 工作文件夹, 模式)走、不跟着挂载实例走:
 *  视图卸了重挂的那一拍里投的引用,新挂上的对话照样接得住。 */
export const pluginChatType = (o: Pick<TanguChatMountOptions, 'owner' | 'folder' | 'modes'>): string =>
  `plugin-chat:${o.owner}:${o.folder ?? ''}${o.modes ? `#${o.modes[0] ?? ''}` : ''}`

/** `mountComposer` 入参(2026-10-18+,主页插件化 S2)。新对话输入区整块挂进插件的 DOM;建会话、切到 Tangu、发送都由宿主做。 */
export interface TanguComposerOptions {
  /** 输入区(含模型 / 模式 / 附件这些控件和它们的菜单)获得 / 失去焦点。主页拿它做聚焦景深。 */
  onFocusChange?(focused: boolean): void
  /** 宿主发送之前先等它(插件放退场动效,最多 2 秒)。明确回 false = 这次不发;抛错、超时、或插件这时被停用 / 视图被卸,宿主照样发。 */
  beforeSend?(): Promise<boolean | void> | boolean | void
  /** 要不要通话按钮。给了 = 挂载时所在的 Space 是当前 Space 时才画(同一时刻只该有一个通话接收方)。 */
  call?: boolean
}

/** `mountComposer` 的句柄。 */
export interface TanguComposerMount {
  /** 把光标放进输入框。 */
  focus(): void
  /** 开始录音(按的就是输入区里那颗话筒)。要在用户的点击处理里同步调:麦克风权限只认用户那一下。 */
  startVoice(): void
  /** 输入框里此刻的草稿(只读;草稿归宿主)。 */
  draft(): string
  /** 往输入框里填一句并聚焦(2026-11-09+):只在输入框空着时填,已经写了一半的草稿原样留着;回车由用户按。旧宿主没有:`m.prefill?.(…)`。 */
  prefill?(text: string): void
  dispose(): void
}

/** `mountChat` 的句柄。同步返回;会话是异步接上的,`quote` / `prefill` 在接上之前调用也不丢。 */
export interface TanguChatMount {
  /** 会话接上(重连或新建)→ ok + sessionId;后端没连上 / Agent 不存在 / 建会话失败 → ok:false(不抛)。 */
  ready: Promise<TanguStartChatResult>
  /** 把一段文字挂成输入框上方的引用条:不发送、不动草稿,由用户接着打字。 */
  quote(text: string): void
  /** 把一段文字放进输入框(接在已有草稿后面)并聚焦:不发送,由用户按回车。对话要看得见才落进去。 */
  prefill(text: string): void
  /** 在原地另开一条(2026-12-27+):同样的 Agent / 文件夹 / 模式,换掉这个位置记住的那条;原来那条还在会话列表里。
   *  没开成 → ok:false,原来那条照旧显示。 */
  renew(): Promise<TanguStartChatResult>
  dispose(): void
}

/** `ctx.tangu.createAgent` 的入参(2026-11-16+,声明 `"agentImport"` 才有):在本端新建一个 Agent。 */
export interface TanguCreateAgentInput {
  /** 显示名;全中文的名字要同时给 `slug`(或 `nameEn`),引擎不转拼音 */
  name: string
  nameEn?: string
  /** Agent id(文件夹名,kebab-case);不给由名字推,撞了自动加后缀,不会盖掉已有的 Agent */
  slug?: string
  description?: string
  /** 系统提示主体(必填) */
  systemPrompt: string
  /** 人设(SOUL.md) */
  soul?: string
  /** 这个 Agent 缺省用的模型 id(模型目录里的);不给 = 跟随会话 */
  model?: string
}
export type TanguCreateAgentResult = { ok: true; slug: string } | { ok: false; error: string }

/** 一条外部对话。`id` 是来源那边的会话 id:同一来源、同一 id 再导入会被认成「已有」,原会话不动。 */
export interface TanguImportConversation {
  id: string
  title?: string
  /** 毫秒时间戳;秒级时间戳会被拒(先乘 1000) */
  createdAt?: number
  updatedAt?: number
  messages: Array<{ role: 'user' | 'assistant'; content: string; reasoning?: string; timestamp?: number; model?: string }>
}
export interface TanguImportSessionsInput {
  /** 挂到哪个 Agent 名下(slug) */
  agent: string
  /** 来源标识,如 `deepseek`(`^[a-z0-9][a-z0-9-]{0,31}$`) */
  source: string
  conversations: TanguImportConversation[]
  /** 这批会话用的模型;缺省 = 主区聊天此刻用的那个 */
  modelId?: string
  /** 每写完一批回调一次(已处理条数 / 总条数) */
  onProgress?(done: number, total: number): void
  signal?: AbortSignal
}
export interface TanguImportSessionResult {
  id: string
  status: 'created' | 'exists' | 'error'
  sessionId?: string
  error?: string
}
export type TanguImportSessionsResult = { ok: true; results: TanguImportSessionResult[] } | { ok: false; error: string; results: TanguImportSessionResult[] }

export interface UsageChatMatch {
  key: string
  sessionId: string
  title: string | null
  projectKey: string | null
  projectName: string | null
}

/** pluginStore 交给聊天零件的几样宿主能力:插件回调的隔离、文案求值、图标词表、表面归属。 */
export interface ChatPartsHost {
  guard<T>(fn: () => T): T | undefined
  text(v: unknown): string
  icon(name: unknown): ComponentType<{ size?: string | number; className?: string }> | undefined
  /** 肯画的头像地址原样返回,别的 = undefined(当没有头像)。 */
  avatar(url: unknown): string | undefined
  /** 画在 body 上的那张卡记作本插件的表面;返回撤销。 */
  mark(el: HTMLElement): () => void
}
type ChatPart<V> = { update(next: V): void; dispose(): void }
/** 插件用的聊天零件。值都是整份(补丁由 pluginStore 先合好、查过形状)。
 *  `gone`:这次挂载结束时叫一次,不管是谁结束的(后来的挂载接走了同一个 el 也算)。 */
export interface TanguChatParts {
  card(anchor: HTMLElement, card: PluginProfileCard, host: ChatPartsHost, on: { /** 开始收了,句柄从这一刻起作废。 */ gone(): void; /** 已经从页面上摘掉。 */ closed(): void }): { update(next: PluginProfileCard): void; close(): void }
  bar(el: HTMLElement, bar: PluginContactBar, host: ChatPartsHost, gone: () => void): ChatPart<PluginContactBar>
  hero(el: HTMLElement, hero: PluginContactHero, host: ChatPartsHost, gone: () => void): ChatPart<PluginContactHero>
  /** frame:挂载那一刻就同步建好的外框和滚动容器(插件当场要用 scroller)。 */
  list(el: HTMLElement, frame: { wrap: HTMLElement; scroller: HTMLElement }, list: PluginMessageList, host: ChatPartsHost, gone: () => void): ChatPart<PluginMessageList> & { element(id: string): HTMLElement | null }
  conversations(el: HTMLElement, v: PluginConversationList, host: ChatPartsHost, gone: () => void): ChatPart<PluginConversationList> & { element(id: string): HTMLElement | null }
}

/** 视频单子在界面这半的共用状态和卡片(ctx.media,mediaApi.ts):和对话里的卡是同一份。没有开拍。 */
export interface TanguVideoCards {
  quoteTicket: typeof quoteTicket; actOnTicket: typeof actOnTicket; takeTicket: typeof takeTicket
  takeBoard: typeof takeBoard; boardTurnOf: typeof boardTurnOf; freshVideoTickets: typeof freshVideoTickets
  videosOf: typeof videosOf; watchVideos: typeof watchVideos; mount: typeof mountPluginVideo; mountPicture: typeof mountPluginPicture; mountBar: typeof mountStoryboardBar
}
export interface TanguProbe {
  usageChats?(keys: readonly string[]): Promise<readonly UsageChatMatch[]>
  /** 建 Agent / 导入会话(2026-11-16+):写进**本端**的引擎(桌面 = 本机引擎,手机 / 网页 = 云端)。 */
  createAgent?(input: TanguCreateAgentInput, alive: () => boolean): Promise<TanguCreateAgentResult>
  importSessions?(input: TanguImportSessionsInput, alive: () => boolean): Promise<TanguImportSessionsResult>
  openSession?(sessionId: string, alive?: () => boolean): Promise<void> | void
  /** 一条对话的标题(ctx.handoff 起名用),不在列表里、还没起过名 → ''。不随 ctx.tangu 交给插件。 */
  sessionTitle?(sessionId: string): string
  /** True only when the active engine executes against this host filesystem. */
  hostExecution?(): boolean
  /** hostExecution() 为假时的原因(11-23,插件请求被拒时给开发者留诊断用):
   *  'external-engine' = 桌面连的是外部引擎;'no-local-engine' = 这个宿主本来就没有本机引擎(网页 / 手机);
   *  'pending' = 配置还没读到。为真时 null。 */
  hostExecutionBlock?(): 'external-engine' | 'no-local-engine' | 'pending' | null
  /** 主区聊天此刻**实际会用**的模型;一个都没有 → null。 */
  activeModel(): TanguModelInfo | null
  /** 当前模型目录里的全部对话模型(只含 llm,不混入生图 / 语音模型)。 */
  models(): TanguModelInfo[]
  modelCatalog?(kind: import("../../../../shared/pluginModelPicker").PluginModelKind): Promise<import("../../../../shared/pluginModelPicker").PluginModelCatalog>
  /** 用户的 Agent 名册(给「把某个东西绑给某个 Agent」的选择器用)。可选:旧宿主 / 台架假探针不给 →
   *  插件退回「只认当前会话的 Agent」。 */
  agents?(): TanguAgentInfo[]
  localPortrait?(slug: string | null): string | undefined
  /** Native roster consumers; separate from the model/Space-only subscription. */
  subscribeAgents?(cb: () => void): () => void
  /** 当前 Space id(`tangu` / `home` / 用户 Space …);无 Space 时 null。 */
  activeSpace(): string | null
  /** 用量/档位快照。**纯拉取,永远不进 `subscribe` 的变更键** —— 这些值在流式回答里每个
   *  SSE 增量都在动,放进订阅等于把浮层插件按帧敲一遍(那正是变更过滤器存在的理由)。
   *  插件要"实时"就自己定时拉。
   *  可选:台架的假探针可以整条不给,插件那边表现得与旧宿主一致(`session` 返回 null)。 */
  session?(): TanguSessionInfo
  /** 仅在 (模型 id, Space id) 这对值**真的变了**时回调。返回退订。 */
  subscribe(cb: () => void): () => void
  /** 等引擎后端可用(cfg 已从主进程回填且连通检查通过),给出那一刻的连接配置;超时给 null(2026-09-02+)。
   *  `ctx.automation` 的有无就看这条在不在 —— 台架假探针 / 旧宿主不给 = 非 Tangu 宿主口径。
   *  为什么是等待而不是同步读:插件 setup 在 `installEngine()` 模块期就跑完了,那一刻 appStore 的 cfg
   *  还是 localhost:8787 + 空 token 的初值(boot() 在 React effect 里才回填)。**调用时才读 store**,别在装配时捕获。 */
  waitBackend?(timeoutMs: number): Promise<import('../../types').TanguDesktopConfig | null>
  /** 后端就绪**边沿**(与 waitBackend 同一判据:cfgLoaded && connState 'ok',从「非就绪」翻到「就绪」那一刻)回调;
   *  订阅时已就绪不补发,只认边沿。返回退订。宿主用它重放上次失败的 `ctx.automation.ensure`(2026-09-02+);
   *  可选:台架假探针 / 旧宿主不给 = 没有自动重放,ensure 的语义不变。 */
  subscribeReady?(cb: () => void): () => void
  /** 某会话的 agent 状态快照(2026-09-19+)。sessionId 省略 = 全局活动会话(`activeId`);null = 草稿(恒 idle)。
   *  可选:台架假探针 / 旧宿主不给 = 插件那边拿不到状态(按 idle 处理)。 */
  agentStatus?(sessionId?: TanguSessionTarget): TanguAgentStatus
  /** 同一会话口径的**变更过滤**订阅:只在 phase / tool / toolStage / waitingFor / sessionId / agentSlug
   *  变了时回调,done/error 余韵到期那一刻再回调一次(回 idle)。token / 推理增量、改 Agent 展示名**不**回调。
   *  返回退订。 */
  subscribeAgentStatus?(cb: (s: TanguAgentStatus) => void, sessionId?: TanguSessionTarget): () => void
  /** 停掉某会话正在跑的 run(2026-11-13+),走输入框停止按钮同一条路(appStore.stop)。
   *  true = 确实对一个在跑的 run 发出了停止且引擎确认;没有在跑的 / `{ runId }` 找不到 → false。 */
  stop?(target?: TanguSessionTarget): Promise<boolean>
  /** 用指定 Agent 开一个新对话(离开主页 Space → 新对话草稿 → 选 Agent → 预填或送出)。
   *  放行规则(send 只给自家捆绑 Agent、cwd 钳在库内)在 pluginStore 那层,这里只执行。 */
  startChat?(o: TanguStartChatOptions): Promise<TanguStartChatResult>
  /** 在本机另开一条插件模式的新会话(ctx.tangu.startChatMode),draft 只填进输入框、不发送。
   *  modes = 候选的完整模式 id(只含本包引擎插件名下的),取引擎清单里有的第一个;一个都没有(闸关 / 没登记)→ ok: false。
   *  放行(只许本包的模式)在 pluginStore 那层。 */
  startChatMode?(o: { modes: string[]; draft?: string; alive: () => boolean }): Promise<TanguStartChatResult>
  /** 只在有 Tangu 对话能力的宿主上给;用到时才装。没有 = 不给插件 ctx.media。 */
  videoCards?(): Promise<TanguVideoCards>
  /** 聊天零件(ctx.ui.openProfileCard / mountContactBar / mountMessageList / mountConversationList / mountContactHero)。
   *  只在有 Tangu 对话界面的宿主上给;没有 = 插件的 ctx.ui 上没有这五个方法。 */
  chatParts?(): Promise<TanguChatParts>
  /** 本机私聊把一段正文拆成几个气泡的规则(ctx.ui.splitChatText)。当场就要结果,所以不跟 chatParts 一起懒装。 */
  splitChatText?(text: string): string[]
  /** 把原生对话挂进插件自己的 DOM(2026-10-04+):一个(插件, 工作目录)接一条会话,本机记住、下次重连。
   *  只在有 Tangu 对话能力的宿主上给;台架假探针 / 旧宿主不给 = 插件退回 startChat。 */
  mountChat?(el: HTMLElement, o: TanguChatMountOptions): TanguChatMount
  /** 新对话输入区(ctx.tangu.mountComposer)。只在有 Tangu 对话能力的宿主上给。 */
  mountComposer?(el: HTMLElement, o: TanguComposerOptions): TanguComposerMount
  /** Native document actions only; never exported into the plugin context. */
  submitDocumentTask?(o: {
    key: string; agent?: string; prompt: string; vaultRoot: string
    alive: () => boolean
    /** Bind and strictly save the session before any model run is submitted. */
    onCreated: (sessionId: string) => Promise<void>
  }): Promise<TanguStartChatResult>
  openDocumentTask?(sessionId: string): void
  /** agent 自建 Space 读写自家数据(2026-09-27+);slug 没有数据源 → null(今天只有 muse)。
   *  可选:台架假探针 / 纯 Amadeus 壳不给 = 插件那边整个没有 `ctx.agent`。 */
  agentSelf?(slug: string): TanguAgentSelf | null
  /** 编辑器「问 Tangu」(评审 G3-04,2026-09-28):把一段引用交给侧栏对话(挂成输入框上方的引用,不发送),
   *  侧栏没在前台就把它揭出来。**宿主内部接缝,不进 `ctx.tangu`**(pluginStore 按字段挑着暴露)。
   *  存在性 = 宿主注册了 `chat-panel` 视图(与 features/tangu.tsx 同一个谓词);没有侧栏对话的宿主不给 →
   *  编辑器里整个入口不出现,不画一个点了没反应的按钮。 */
  askInChat?(text: string): void
  /** 正文生成式 AI 的一次性补全(评审 G3-07,2026-09-28):引擎 `POST /agent/inline`(不落库、无工具)。
   *  编辑器的「AI ▾」/ `/ai` / 空行空格与插件的 `ctx.tangu.complete` / `translate` 都走这一条。模型缺省 = 主区聊天此刻用的那个;
   *  `action: 'translate'` 没点名模型时先取「翻译」模型槽(设置 → 模型 → 翻译)。
   *  可选:纯 Amadeus 壳 / 台架假探针不给 = 编辑器里没有 AI 入口、插件那边没有 `ctx.tangu.complete`。 */
  complete?(req: TanguCompleteRequest, opts?: TanguCompleteOptions): Promise<TanguCompleteResult>
  /** 「设置 → 模型 → 默认模型 → 翻译」这一格现在解析到的模型(没设就是自动选的机翻模型或聊天模型)。给 ctx.translation.current()
   *  和结果卡的服务菜单写「Forsion 模型 · <名字>」。和 complete 同时给。 */
  translateModelInfo?(): Promise<{ id?: string; name: string }>
  /** 行内补全(FIM,2026-10-26+):引擎 `/agent/inline` 的 `fim` 动作,光标前后文原样交给补全模型,无提示词。
   *  模型:`req.modelId` → 「补全」模型槽(还在目录里)→ 目录 fimModels 第一个 → 都没有 reject `Error('fim_unavailable')`;
   *  引擎 / 云端回 fim_unsupported 也 reject 成 `fim_unavailable`(插件据此落回 `complete`)。只在给得出 `complete` 的宿主上有。 */
  fim?(req: TanguFimRequest, opts?: TanguCompleteOptions): Promise<TanguFimResult>
  /** 按文字搜图(2026-12-25+):引擎 `/agent/image-search`,图已取回核过,给的是字节不是外链。
   *  没有能搜图的源 / 引擎太老 → reject `Error('image_search_unavailable')`。 */
  searchImages?(req: { query: string; count?: number }, opts?: { signal?: AbortSignal }): Promise<TanguFoundImage[]>
  /** 朗读(2026-11-21+):划线条的「朗读」、结果卡里的小喇叭和插件的 `ctx.tts` 都走这一个(全应用一个播放器,和聊天朗读共用)。
   *  只在能配朗读模型的宿主上给(桌面、手机;网页端没有地方配,不给 → 那里不出朗读按钮、插件拿到 `tts_unavailable`)。 */
  tts?: TanguTts
}

export interface TanguTts {
  /** 此刻配没配朗读模型(按 store 里那份配置算,随登录 / 后台默认走 effectiveTtsConfig)。 */
  available(): boolean
  /** 念一段(markdown 会剥成纯文本,上限 4000 字):念完 / 被停 / 被顶掉时兑现。没配模型 reject `Error('tts_no_model')`
   *  (调用时现读配置,刚在设置里选好的也认)。key 带上自己的前缀(`sel:` / `plugin:<id>:`)。 */
  speak(key: string, text: string, o?: { signal?: AbortSignal }): Promise<void>
  /** 停:给了 key 只停它(正念着别的就不动)。 */
  stop(key?: string): void
  state(): { key: string; phase: 'loading' | 'playing' } | null
  subscribe(cb: () => void): () => void
  /** 打开「设置 → 模型 → 语音」。 */
  openSettings(): void
}

export interface TanguFoundImage {
  /** 可直接当文件名用(带扩展名)。 */
  name: string
  mime: string
  /** `data:<mime>;base64,…`,可直接当 `<img src>`。 */
  dataUrl: string
  /** 来源网页的标题。 */
  title: string
  /** 来源网页,展示时要标出来。 */
  pageUrl: string
  site?: string
  alt?: string
}

export interface TanguFimRequest {
  /** 光标前的正文(引擎留尾 16k 字符)。 */
  before: string
  /** 光标后的正文(引擎留头 8k 字符)。 */
  after?: string
  /** 输出上限,引擎夹到 1..512,缺省 64。 */
  maxTokens?: number
  /** 停止串,引擎留前 4 个、每个前 32 字符。 */
  stop?: string[]
  /** 不给 = 「补全」模型槽 / 目录里第一个补全模型。 */
  modelId?: string
}
export interface TanguFimResult {
  /** 模型原文(不 trim、不剥围栏)。 */
  text: string
  model?: { id: string; name: string }
}

/** 正文 AI 的动作(与引擎 services/inlineAi.ts 的 INLINE_ACTIONS 同表,只差 'fim' —— 那一档走 TanguProbe.fim,不进 complete)。改写类(前六个)必须带 selection。 */
export type TanguInlineAction = 'improve' | 'fix' | 'shorter' | 'longer' | 'summarize' | 'translate' | 'continue' | 'custom'
export interface TanguCompleteRequest {
  action: TanguInlineAction
  /** 自定义指令(custom 必填)。 */
  instruction?: string
  selection?: string
  /** 光标 / 选区前后的一段正文(上下文,不改写)。 */
  before?: string
  after?: string
  /** 笔记标题。 */
  title?: string
  pageInstructions?: string
  pagePath?: string
  /** translate 的目标语言(如 "English")。 */
  language?: string
  /** 不给 = 主区聊天当前模型(translate:先取「翻译」模型槽)。 */
  modelId?: string
  /** 宿主内部(不给插件):translate 这一次跳过本机选的翻译引擎、直接用 Forsion 模型(结果卡「用 Forsion 模型重试」)。 */
  noEngine?: boolean
}
export interface TanguCompleteOptions {
  signal?: AbortSignal
  /** 流式增量(整段累计请自己拼);done 前可能回调多次,也可能一次都不回(网关缓冲)。 */
  onDelta?: (delta: string) => void
}
export interface TanguCompleteResult {
  /** 待插入的 markdown(引擎已剥掉整段包裹的 ```markdown 围栏)。 */
  text: string
  /** 模型把工具调用写成了文本(它没有工具,什么都没执行)。 */
  toolCallText: boolean
  /** translate:这次实际是谁译的(结果卡上写出来;mt = 机器翻译模型)。别的动作不给;不随 ctx.tangu 交给插件。 */
  model?: { id: string; name: string; mt: boolean; engine?: boolean }
}

/** agent 自建 Space 读写自家数据(2026-09-27+):`ctx.agent` 的宿主实现。字段都是插件可见的契约,别塞绝对路径。 */
export interface TanguAgentSelfStatus {
  running: boolean
  lastCycleAt: number | null
  /** 自己定的休眠(心跳暂停到这个时刻);null = 醒着 */
  sleepUntil: number | null
  sleepReason: string | null
  mode: 'ask' | 'agent' | 'auto'
  heartbeatMinutes: number
  pendingApprovals: number
}
export type TanguAgentTodoStatus = 'pending' | 'injected' | 'done' | 'dismissed'
export interface TanguAgentTodo { id: string; title: string; detail: string | null; status: TanguAgentTodoStatus; createdAt: string }
export interface TanguAgentScheduleEntry { id: string; name: string; date: string; repeat: string; auto: boolean; description: string; lastRun: string }
export interface TanguAgentLibraryEntry { path: string; size: number; mtime: number; dir: boolean }
export interface TanguAgentSelf {
  status(): Promise<TanguAgentSelfStatus | null>
  todos(status?: TanguAgentTodoStatus): Promise<TanguAgentTodo[]>
  /** 只改 pending 的(CAS):别处已处理过的不许被一个旧界面改回去。alive() 为 false(插件等后端期间被停用)→ 不发请求、reject */
  updateTodo(id: string, status: 'done' | 'dismissed', alive?: () => boolean): Promise<void>
  schedule(): Promise<TanguAgentScheduleEntry[]>
  libraryList(): Promise<TanguAgentLibraryEntry[]>
  libraryRead(path: string): Promise<string>
}

/** 宿主交给 Tangu 入口 `activateTangu(host)` 的东西(界面热更新 3b):只放入口 import 不到的宿主私有件,
 *  其余宿主模块照共享模块表直接 import。**宿主内部接缝,不进 `ctx.tangu`**。 */
export interface TanguHost {
  /** Read-only Muse model row, shown while the admin manages the model. */
  MuseManagedModel?: ComponentType<{ control: import('../../types').MuseControlView; label: string }>
  MusePreferences?: ComponentType<{cfg:import('../../types').TanguDesktopConfig;group:'heart'|'activity'|'permissions'|'records';
    modelId:string;enabled?:boolean;localHost?:boolean;onOpenMemory?:()=>void}>
  /** 把 Tangu 的 store 半身装进 useApp(宿主 stores/appStore.ts 的 installTanguSlice;界面热更新 3c)。入口第一件事就做。 */
  installSlice(mod: TanguSliceModule): void
  /** 装 ctx.tangu 探针(宿主 tanguProbe.ts)。`tangu` = Tangu 自己交进去的那几块,Tangu 没激活时为空。 */
  installProbe(tangu: Pick<TanguProbe, 'askInChat' | 'videoCards' | 'chatParts' | 'splitChatText'>): void
  /** 用户按着「开拍」的那一下调,换来给单子签凭证的函数(宿主 hostRuntime.ts 的 claimShootPress)。Tangu 界面只把它留在
   *  views/chat2/videoTickets.ts 的模块变量里,不进状态、props 和 ctx。外壳太旧时没有。 */
  takeShootPress?(): HostFactory['signShoot'] | null
}

let probe: TanguProbe | null = null

/** 由 `installEngine()` 注入(desktop / web / mobile 三端共用那一处装配 → 天然对齐)。
 *  必须早于 `installAmadeusPlugins()`:`ctx.tangu` 的有无是在建 context 那一刻定的。 */
export function setTanguProbe(p: TanguProbe | null): void {
  probe = p
}

export function readTangu(): TanguProbe | null {
  return probe
}

/** 收件箱里 agent 信末尾的任务卡(核心插件化 2e,方案第 5 节 9 号接缝的仓内版):Tangu 在激活时交出来
 *  (features/tangu.tsx),宿主的收件箱只管放。**宿主内部接缝,不进 `ctx.tangu`**。
 *  没交(Tangu 没激活)→ 收件箱不切卡,正文原样显示。 */
export interface TanguInboxTasks {
  /** 切出正文与卡:只认 forsion-task / forsion-approval 两种围栏;todo = 这封是 Muse 自己的信(`todo:` 头才生效)。 */
  split(body: string, opts: { todo: boolean }): { text: string; tasks: readonly unknown[]; approvals: string[] }
  /** 画任务卡:落点新会话 / 交给 Muse / 忽略(收件箱没有当前会话),Muse 待办的真状态现拉回写。 */
  Cards: ComponentType<{ tasks: readonly unknown[]; ownerId: string }>
}

let inboxTasks: TanguInboxTasks | null = null

export function setTanguInboxTasks(p: TanguInboxTasks | null): void {
  inboxTasks = p
}

export function readTanguInboxTasks(): TanguInboxTasks | null {
  return inboxTasks
}

/** Tangu 自己的界面偏好(核心插件化 2e-2,方案第 4.5 节「聊天偏好」的仓内版):Tangu 在激活时交出读写口,
 *  宿主的设置页照原位置摆开关。**宿主内部接缝,不进 `ctx.tangu`**。没交(Tangu 没激活)→ 两个开关连同搜索结果都不摆。 */
export interface TanguPref { get(): boolean; set(on: boolean): void }
export interface TanguPrefs {
  /** 聊天消息头像(主题页)。 */
  chatAvatars: TanguPref
  /** 输入建议(高级 › 界面与会话);桌面宿主之外 get() 恒 false。 */
  promptSuggest: TanguPref
}

let prefs: TanguPrefs | null = null

export function setTanguPrefs(p: TanguPrefs | null): void {
  prefs = p
}

export function readTanguPrefs(): TanguPrefs | null {
  return prefs
}

/** 输入框里没发出去的纯文本(手机系统还原用,mobile/src/restoreSnapshot.ts):Tangu 在激活时交出来。**宿主内部接缝**。
 *  只有文字和长粘贴 —— 附件是 base64,读不出这道缝(attach 只往里放)。key 同 Composer2 的草稿键(会话 id / 'new')。没交 → 不还原草稿。 */
export interface TanguDraftText { text: string; pastes: string[] }
export interface TanguDrafts {
  /** For isolated handoffs, reject drafts containing attachments, references or other user input. */
  fillBlank?(key: string, text: string, account: string): boolean
  read(): Record<string, TanguDraftText>
  /** 只填空着的那份:那个会话里已经有字 / 长粘贴就不动。 */
  fill(key: string, d: TanguDraftText): void
  /** 整份换掉文字和长粘贴(附件、引用芯片不动)。只给调用方自己先问过用户、或确认里面是它自己填的那句时用;fill 照旧不覆盖。 */
  replace(key: string, d: TanguDraftText): void
  /** 往那份草稿的附件末尾加一件(看图器 / 对话缩略条的「用这张继续」,11-23)。只进不出:读还是只给文字。 */
  attach?(key: string, att: Attachment): void
  subscribe(fn: () => void): () => void
}

let drafts: TanguDrafts | null = null

export function setTanguDrafts(p: TanguDrafts | null): void {
  drafts = p
}

export function readTanguDrafts(): TanguDrafts | null {
  return drafts
}

/** 小组件的渲染件(小组件第 3 步):卡怎么画在 Tangu 里,宿主的 WidgetHost(卡片区、仪表盘、主页)经这里取。没交 → 画「读不到」占位。 */
export interface TanguIntelligentUi {
  IntelligentUi: typeof IntelligentUi
  NativeDocument: typeof NativeDocument
  /** 改动卡的零件:小组件把旧记录搬进多维表之后,用的是和 Agent 改表同一张卡(components/WidgetTable) */
  tableChange?: { title: typeof tableCardTitle; undoNote: typeof tableUndoNote; Rows: typeof TableRowsView }
}
let intelligentUi: TanguIntelligentUi | null = null
export function setTanguIntelligentUi(p: TanguIntelligentUi | null): void {
  intelligentUi = p
}
export function readTanguIntelligentUi(): TanguIntelligentUi | null {
  return intelligentUi
}

/** Muse 的开场建议(主页「卜算子·建议」卡,11-07 方案 A):数据、填进草稿(连引用芯片)、× 回写都在 Tangu 里,宿主只画行、只管摆。
 *  没交(Tangu 没激活)→ 宿主当没有建议。**宿主内部接缝**。 */
export interface TanguMuseStarters {
  list(): MuseStarter[]
  subscribe(fn: () => void): () => void
  /** 后台拉一次(同一分钟内不重复拉)。 */
  refresh(): void
  /** 整句填进那份草稿(不发;笔记 / 会话同时挂成引用芯片),真发出去才算采纳。
   *  输入框里有用户自己写的字时不填、回 false(不冲掉人写到一半的话)。 */
  fill(draftKey: string, id: string): boolean
  /** 不感兴趣:先从眼前拿掉,再告诉 Muse。 */
  dismiss(id: string): void
  /** 句子里所指的那个东西(日程 / 笔记 / 会话 / 网页):打开它。打不开的回 false。 */
  open(id: string): boolean
}
let museStarters: TanguMuseStarters | null = null
let museUnsub: (() => void) | null = null
const museListeners = new Set<() => void>()
const museNotify = (): void => { for (const f of [...museListeners]) f() }
export function setTanguMuseStarters(p: TanguMuseStarters | null): void {
  museUnsub?.()
  museUnsub = null
  museStarters = p
  if (p) museUnsub = p.subscribe(museNotify)
  museNotify()
}
export function readTanguMuseStarters(): TanguMuseStarters | null {
  return museStarters
}
/** 接缝交出 / 收回、建议列表变了都通知(宿主 useSyncExternalStore 用)。 */
export function subscribeTanguMuseStarters(fn: () => void): () => void {
  museListeners.add(fn)
  return () => { museListeners.delete(fn) }
}

/** 新对话输入区发出第一句(核心插件化 2e-3)。 */
export type TanguNewChatDispatch = (
  text: string,
  attachments: Attachment[],
  workspaceFiles?: Attachment[],
  skillIds?: string[],
  mentions?: { priorityAgent?: string; mentionAgents?: string[] },
) => Promise<boolean>

/** 新对话输入区(核心插件化 2e-3,方案第 5 节 9 号接缝 `mountComposer` 的仓内版):Tangu 在激活时交出来,
 *  `ctx.tangu.mountComposer` 挂的是 `mount`,画的就是 `Composer`。**宿主内部接缝**。
 *  没交(Tangu 没激活)→ 主页不摆输入区、探针不给 mountComposer。 */
export interface TanguNewChat {
  Composer: ComponentType<{
    onDispatch: TanguNewChatDispatch
    onStartCall?: () => Promise<string | null>
    onInputModeChange: (focused: boolean) => void
    /** 通话按钮只在这个 Space 是当前 Space 时画;不给 = 不画。 */
    liveSpaceId?: string
  }>
  /** 切到 Tangu 再按新对话发出去;没有 Tangu Space → false。 */
  send: TanguNewChatDispatch
  /** 切到 Tangu、建新会话,resolve 新会话 id;没建成 → null。 */
  startCall(): Promise<string | null>
  /** 清成空白新对话(⌘N 那条;手机「分享到 Forsion → 新对话」也用)。 */
  blank(): void
  mount(el: HTMLElement, o: TanguComposerOptions): TanguComposerMount
}

let newChat: TanguNewChat | null = null

export function setTanguNewChat(p: TanguNewChat | null): void {
  newChat = p
}

export function readTanguNewChat(): TanguNewChat | null {
  return newChat
}

/** 工作区侧栏的会话列表与名册由 Tangu 在激活时交出,宿主的 WorkspaceView 只管放。宿主内部接缝。 */
export interface TanguSidebarModes {
  Orbits: ComponentType<{ sideFilter?: 'local' | 'cloud' }>
  Sessions: ComponentType<{ sideFilter?: 'local' | 'cloud' }>
  Agents?: ComponentType
  /** 自动化下钻的「← 自动化」头;列表体由宿主放进 children(原生列表源 PluginListBody)。 */
  Automation?: ComponentType<{ children: ReactNode }>
}

let sidebarModes: TanguSidebarModes | null = null

export function setTanguSidebarModes(p: TanguSidebarModes | null): void {
  sidebarModes = p
}

export function readTanguSidebarModes(): TanguSidebarModes | null {
  return sidebarModes
}

/** 「大纲」视图在主区是对话时画的会话目录(核心插件化 2e-6,方案第 5 节 8 号接缝 `registerOutlineProvider` 的仓内版):
 *  Tangu 在激活时交出,宿主的 OutlineView 只管放。**宿主内部接缝**。没交 → 落空态。 */
let chatOutline: ComponentType | null = null

export function setTanguChatOutline(p: ComponentType | null): void {
  chatOutline = p
}

export function readTanguChatOutline(): ComponentType | null {
  return chatOutline
}

/** 被 Agent Desk 托管的视图拿到的悬浮胶囊(10-17 用户选方案 B,方案页 docs/ToBeImproved/AgentDesk方案_2026-10-17/)。
 *  格子里的视图不再画自己的顶栏:读到本 context 就把视图专属控件(编辑/源码、换行、缩放…)portal 进胶囊槽,
 *  次要动作写进 more(⋯ 菜单打开那一刻才读,写 ref 不触发重渲染)。Desk(Tangu)提供,宿主的 WsFileView 读
 *  (核心插件化 2e-6 从 chat2/deskChrome 挪来;放这里是因为两边本来都依赖本文件,也不必为一个 context 拉起文件视图)。 */
export interface DeskChrome {
  /** 胶囊里给视图留的槽;首帧为 null(ref 还没挂上),视图此时什么都不画,也不画自带顶栏。 */
  slot: HTMLElement | null
  more: { current: CtxItem[] }
}
export const DeskChromeContext = createContext<DeskChrome | null>(null)

/** Tangu 的对话视图(核心插件化 2e-7):宿主嵌固定会话的地方(图像工作室、插件聊天 pluginChat、mini 卡片)和
 *  外观预览窗口(#preview)用。Tangu 在激活时交出,**宿主内部接缝**。没交 → 这几处不画对话。 */
export interface TanguChatViews {
  OperationPreview?: ComponentType<{ sid: string; run: string; pip: boolean }>
  /** 就是注册成 `chat` 的那个视图;props 同注册视图(leaf + params,嵌固定会话传 followActive: false + sessionId)。 */
  Chat: ComponentType<ViewProps>
  /** 外观预览窗口里的样例对话。 */
  Preview: ComponentType
  /** 套在对话的「作品」画布外面,交出画布和输入框、分镜之间的几件事。没交 → 画布照常,只是没有这几件。 */
  WorksPicking?: typeof WorksPicking
}

let chatViews: TanguChatViews | null = null

export function setTanguChatViews(p: TanguChatViews | null): void {
  chatViews = p
}

export function readTanguChatViews(): TanguChatViews | null {
  return chatViews
}

/** Tangu 交给宿主外壳的界面件(界面热更新 3d):宿主不再直引 Tangu 模块,Tangu 激活时交进来。不看档案一律交 ——
 *  这些以前是宿主静态 import 的,任何档案都有。**宿主内部接缝,不进 `ctx.tangu`**。没交(不走激活的台架页)→ 外壳不画旁聊 / 文件树。 */
export interface TanguShell {
  PersonaMigration?: ComponentType<{ manual?: boolean; onboarding?: boolean }>
  GithubSkillImport?: ComponentType<{ source?: string }>
  /** 旁聊:主窗 / 手机挂的宿主(page = 手机全屏页)、设置浮窗式的独立旁聊窗口、浮窗参数 → 种子、把回答投成主区对话的引用 */
  BtwHost: ComponentType<{ page?: boolean }>
  BtwPanel: ComponentType<{ seed: BtwSeed; onClose?: () => void }>
  btwSeedOf(params: Record<string, unknown> | undefined): BtwSeed | null
  quoteInMainChat(text: string): void
  /** 手机:旁聊全屏页此刻是否盖在最上面(切了会话而隐着时不算)、关掉它、变化时回调 */
  btwPageVisible(activeId: string | null): boolean
  closeBtwPage(): void
  subscribeBtw(cb: () => void): () => void
  /** 工作区侧栏的「文件」模式;bumpDir = 让某个目录重新列一次 */
  FilesPanel: ComponentType<ComponentProps<typeof FilesPanel>>
  bumpDir(dir: string): void
  /** 打开 Agents / 项目详情这类特殊视图(新建标签页里的入口) */
  openSpecial(kind: SpecialKind, wsKey?: string): void
  /** 项目详情 › 配置 › 项目记忆(设置 › 记忆「项目记忆」那行;桌面设置浮窗经主窗代办) */
  openProjectMemory?(path: string): void
  /** 头像以外的 Agent 名字入口开的资料卡(agentProfileNav.showAgentCard 的接收方),跟旁聊挂在同一处 */
  AgentCardHost?: ComponentType
}

let shell: TanguShell | null = null

export function setTanguShell(p: TanguShell | null): void {
  shell = p
}

export function readTanguShell(): TanguShell | null {
  return shell
}

/** 宿主外壳里挂旁聊的那一处(Root / MobileRoot 同名,check:parity 按名字对齐):Tangu 没交就不画。
 *  名字入口的资料卡(AgentCardHost)也挂在这里:同样是主窗 / 手机各一份的外壳浮层,不必两边各加一处。 */
export function TanguBtwHost(props: { page?: boolean }): ReactElement | null {
  if (!shell) return null
  const btw = createElement(shell.BtwHost, props)
  return shell.AgentCardHost ? createElement(Fragment, null, btw, createElement(shell.AgentCardHost)) : btw
}

/** 往输入框预填的来源(核心插件化 2e-8,方案第 5 节 10 号接缝「Composer2 扩展槽」的仓内版):造物、图像工作室、插件聊天
 *  这些宿主功能往这里登记,Composer2 只在自己的输入卡上问一遍「有没有给我的」,不再反读它们的 store。
 *  来源的待填变了就 notifyComposerPrefill();输入卡等这一轮渲染提交之后再认领(和原来按 store 订阅的 effect 同一时机)。 */
export interface ComposerPrefillTarget {
  /** 认领的那张输入卡;来源按它所在的 DOM(data-image-studio-chat / data-plugin-chat)和是否可见决定给不给。 */
  card: HTMLElement
  /** 卡上的会话;新对话草稿 = null。 */
  sessionId: string | null
}
export interface ComposerPrefill { texts: string[]; attachments?: Attachment[] }
export interface ComposerPrefillSource {
  /** 有给这张卡的就当场取走(只取一次)并返回;没有 = null。 */
  claim(t: ComposerPrefillTarget): ComposerPrefill | null
}

const prefillSources = new Set<ComposerPrefillSource>()
const prefillListeners = new Set<() => void>()

/** 来源登记(通常在它的 store 模块里);返回注销。登记本身也算一次「待填变了」。 */
export function registerComposerPrefill(src: ComposerPrefillSource): () => void {
  prefillSources.add(src)
  notifyComposerPrefill()
  return () => { prefillSources.delete(src) }
}

export function notifyComposerPrefill(): void {
  for (const l of [...prefillListeners]) l()
}

export function subscribeComposerPrefill(l: () => void): () => void {
  prefillListeners.add(l)
  return () => { prefillListeners.delete(l) }
}

/** 按登记顺序问一遍,把给这张卡的都取走。 */
export function claimComposerPrefill(t: ComposerPrefillTarget): ComposerPrefill[] {
  return [...prefillSources].flatMap((src) => src.claim(t) ?? [])
}

// 外部引擎的 Harness 行与对话右键菜单项(ctx.registerEngineHarness,2026-11-15,DSH 融合插件第 1 档):登记表留在宿主,
// Tangu 界面(Agent 配置页、对话侧栏)经这条缝读 —— 它在 check:tanguboundary 的基线里,不另开新的宿主依赖。
export { collectHarnessRows, engineRailViewType, engineSessionActions, subscribeEngineHarness, useEngineHarnessVersion, type HostEngineHarness } from './engineHarness'
export { pluginText } from './pluginText'

// Shared URI builder. Navigation and target validation stay on the desktop host.
export { activityLink } from '../../views/activity/references'
