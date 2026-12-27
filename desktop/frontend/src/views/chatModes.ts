/**
 * Chat 模式的前端表(模式体系方案:一个模式 = 运行声明 + 渲染声明)。
 *
 * - 一条会话是什么模式,以引擎随会话发来的 `session.mode` 为准(tangu-agent/src/core/modeTable.ts computeSessionMode);
 *   老引擎不给时按存值自己推,只用来显示,不决定任何权限。
 * - 内置三个:任务、私聊、团队。插件加的模式由两半拼成:引擎那半(GET /agent/plugin-modes:名字、工具、记忆、契约,
 *   引擎校验过、只有它说了算)+ 界面那半(插件 `ctx.tangu.registerChatMode` 登记的渲染声明,只收数据)。
 *   引擎那半没有的模式,界面那半登记了也不出现在菜单里;界面那半没登记的,按宿主缺省画(文稿、完整输入区)。
 */
import type { AgentConfig } from '../../../../tangu-agent/src/contracts/clientTypes'
import { vocabIcon, type VocabIcon } from '../amadeus/plugins/pluginIcon'

export type BuiltinModeId = 'task' | 'direct' | 'team'

/** 引擎报来的插件模式(GET /agent/plugin-modes 的一项)。 */
export interface EnginePluginMode {
  id: string
  plugin: string
  mode: string
  name: { zh: string; en: string }
  fingerprint: string
  kind: 'fact' | 'fiction'
  tools: { host: string[]; own: string[] }
  memoryWrite: 'agent' | 'none'
  approvalCeiling: string
  facing: Array<'project' | 'none'>
  off: string[]
  contract: string
  /** 引擎按安装包签名判的。老引擎没有这两个字段 = 不是官方、没有名单。 */
  official?: boolean
  grant?: ModeGrant
}

/** 一份声明给了什么:实际能用的工具和审批上限。会话里存着用户点头的那份(agent_config.modeGrant)。 */
export interface ModeGrant { host: string[]; own: string[]; approvalCeiling: string }

/** 新版本比 `had` 多了哪些工具、审批上限是不是更松。`had` 读不出(老会话没存过)→ known: false,列出新版本的全部。 */
export function modeAdditions(had: unknown, mode: EnginePluginMode): { known: boolean; tools: string[]; ceiling: string | null } {
  const now = mode.grant ?? { host: mode.tools.host, own: mode.tools.own, approvalCeiling: mode.approvalCeiling }
  const h = had as Partial<ModeGrant> | null | undefined
  const names = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string')
  const known = !!h && names(h.host) && names(h.own) && (h.approvalCeiling === 'readonly' || h.approvalCeiling === 'auto-edit')
  const before = new Set(known ? [...h.host!, ...h.own!] : [])
  const looser = !known || (now.approvalCeiling === 'auto-edit' && h!.approvalCeiling !== 'auto-edit')
  return { known, tools: [...now.host, ...now.own].filter((x) => !before.has(x)), ceiling: looser ? now.approvalCeiling : null }
}

type Text = { zh: string; en: string }
/** 插件界面半登记的渲染声明(只收数据;画法都由宿主出)。 */
export interface ChatModeRender {
  id: string
  icon?: string
  views?: Array<'document'>
  process?: 'inline' | 'folded'
  prose?: Array<'steps' | 'hint' | 'terms' | 'cite'>
  /** 这条对话还没拍的生成单放哪。'above' = 输入区上方,不进对话末尾的卡片堆;'view' = 你的视图正摆着单子
   *  (ctx.media.mountVideo)时对话里不重复出,视图没开着、没露出来时照常进卡片堆。 */
  /** `make`(2.15.17+):宿主在输入框上方画图片 / 视频参数行,第一个是缺省的那一类;设置随消息带给引擎,补进生图、拍视频的工具。 */
  composer?: { placeholder?: Text; quick?: Array<{ id: string; label: Text; insert: Text }>; ticket?: 'above' | 'view'; make?: Array<'picture' | 'video'> }
  surround?: { head?: { kind: 'subject'; card: string }; rail?: { open?: 'auto' | 'closed'; cards?: string[] }; side?: { view: string }
    /** 这条对话的东西放上 Agent Desk。canvas = 这条对话的画布(「作品」);storyboard = 你画分镜的那个视图,
     *  params.sessionId = 这条对话。写了它就不看 side。 */
    desk?: { canvas?: true; storyboard?: string } }
  empty?: { card: string }
  /** 术语表(这条会话在学的那一章的知识点名):只读,宿主拿来在正文里垫底。 */
  terms?: (sessionId: string) => Promise<Array<{ term: string; def?: string }>>
}

const PLUGIN_MODE_RE = /^plugin:([a-z0-9][a-z0-9-]{0,63})\/([a-z][a-z0-9-]{0,31})$/

export function isPluginModeId(v: unknown): v is string {
  return typeof v === 'string' && PLUGIN_MODE_RE.test(v)
}

/** 会话的模式名:引擎给的优先;没给(老引擎)按存值推,规则同引擎。 */
export function sessionModeId(session: { mode?: string } | null | undefined, cfg: AgentConfig | null | undefined): string {
  if (session?.mode) return session.mode
  const c = (cfg || {}) as Record<string, unknown>
  if (isPluginModeId(c.mode)) return c.mode as string
  if (c.soloAgentSlug || c.soloEngineId) return 'direct'
  if ((c.teamSlug && c.groupChat !== false) || c.groupChat === true) return 'team'
  return 'task'
}

// ── 插件界面半的登记处(按插件撤:停用 / 卸载时 pluginStore 的 scope 调撤销函数) ──
const renders = new Map<string, ChatModeRender & { plugin: string }>()
const listeners = new Set<() => void>()
const emit = (): void => { for (const l of [...listeners]) l() }

const textOk = (t: unknown): t is Text => !!t && typeof t === 'object' && typeof (t as Text).zh === 'string' && typeof (t as Text).en === 'string'
  && (t as Text).zh.length <= 80 && (t as Text).en.length <= 120

/** 来件只取纯数据:按属性描述符逐层拷,访问器(getter)不读、函数丢掉,不调用来件的任何方法;深度和条目数有上限。 */
function plainData(v: unknown, depth = 0): unknown {
  if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v
  if (typeof v !== 'object' || depth > 6) return undefined
  const isArr = Array.isArray(v)
  const out: Record<string, unknown> | unknown[] = isArr ? [] : {}
  let n = 0
  for (const [k, desc] of Object.entries(Object.getOwnPropertyDescriptors(v))) {
    if (++n > 64) break
    if (!('value' in desc) || typeof desc.value === 'function') continue
    if (isArr && !/^\d+$/.test(k)) continue
    const c = plainData(desc.value, depth + 1)
    if (c !== undefined) (out as Record<string, unknown>)[k] = c
  }
  return out
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object') { for (const x of Object.values(v)) deepFreeze(x); Object.freeze(v) }
  return v
}

/** 校验一份渲染声明,得出每个所有者名下那一份(冻结,只含数据;terms 单独取,必须是函数本身,不经访问器)。
 *  owners = 同一个包的全部名字(界面插件 id、包目录名、包内引擎插件 id):模式名按每个名字各登记一份,
 *  卡片前缀 `plugin:<名字>:` 属于其中任何一个都算这个包自己的卡。
 *  cardOwner = 这次激活的生效插件 id(商店装的是 `market-…`,和 `ctx.summary.registerCard` 登记卡片用的同一个):
 *  给了就把声明里每个 `plugin:<名字>:<卡>` 都改写成 `plugin:<cardOwner>:<卡>`。商店目录的 owners 里没有包 id
 *  (目录名和引擎插件 id 都不是它),所以前缀不再拿 owners 比;改写后只能指向本插件自己登记的卡,指不到别家的。 */
export function parseChatModeRender(owners: string | readonly string[], def: unknown, cardOwner?: string): Array<ChatModeRender & { plugin: string }> {
  const names = [...new Set(typeof owners === 'string' ? [owners] : owners)].filter((x) => typeof x === 'string' && !!x)
  if (!names.length || !def || typeof def !== 'object') return []
  let d: Record<string, any>
  let terms: ChatModeRender['terms']
  try {
    const td = Object.getOwnPropertyDescriptor(def, 'terms')
    if (td && 'value' in td && typeof td.value === 'function') terms = td.value
    const raw = plainData(def)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
    d = structuredClone(raw) as Record<string, any>
  } catch { return [] }
  if (typeof d.id !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(d.id)) return []
  const PLUGIN_CARD = /^plugin:[a-z0-9][a-z0-9-]{0,63}:(.+)$/
  const own = (card: unknown): card is string => typeof card === 'string'
    && ((cardOwner ? PLUGIN_CARD.test(card) : names.some((n) => card.startsWith(`plugin:${n}:`))) || ['summary', 'sources', 'scope', 'desk'].includes(card))
  const rehome = (card: string): string => {
    const m = cardOwner ? PLUGIN_CARD.exec(card) : null
    return m ? `plugin:${cardOwner}:${m[1]}` : card
  }
  const body: Omit<ChatModeRender, 'id'> = {}
  if (typeof d.icon === 'string' && /^[a-z0-9-]{1,40}$/.test(d.icon)) body.icon = d.icon
  body.views = ['document']
  if (d.process === 'folded' || d.process === 'inline') body.process = d.process
  if (Array.isArray(d.prose)) body.prose = d.prose.filter((p: unknown) => p === 'steps' || p === 'hint' || p === 'terms' || p === 'cite')
  const c = d.composer
  if (c && typeof c === 'object') {
    body.composer = {}
    if (textOk(c.placeholder)) body.composer.placeholder = { zh: c.placeholder.zh, en: c.placeholder.en }
    if (Array.isArray(c.quick)) body.composer.quick = c.quick
      .filter((q: any) => q && typeof q.id === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(q.id) && textOk(q.label) && textOk(q.insert))
      .slice(0, 4).map((q: any) => ({ id: q.id, label: { zh: q.label.zh, en: q.label.en }, insert: { zh: q.insert.zh, en: q.insert.en } }))
    if (c.ticket === 'above' || c.ticket === 'view') body.composer.ticket = c.ticket
    const make = Array.isArray(c.make) ? [...new Set<'picture' | 'video'>(c.make.filter((k: unknown) => k === 'picture' || k === 'video'))] : []
    if (make.length) body.composer.make = make
  }
  const sr = d.surround
  if (sr && typeof sr === 'object') {
    body.surround = {}
    if (sr.head && sr.head.kind === 'subject' && own(sr.head.card) && sr.head.card.startsWith('plugin:')) body.surround.head = { kind: 'subject', card: rehome(sr.head.card) }
    if (sr.rail && typeof sr.rail === 'object') body.surround.rail = {
      ...(sr.rail.open === 'auto' || sr.rail.open === 'closed' ? { open: sr.rail.open } : {}),
      ...(Array.isArray(sr.rail.cards) ? { cards: sr.rail.cards.filter(own).slice(0, 6).map(rehome) } : {}),
    }
  }
  // 只写自己视图的短名,宿主拼成 plugin:<生效插件 id>:<视图>:点不到别家的,也点不到宿主的视图
  const ownView = (view: unknown): string | null => typeof view === 'string' && /^[A-Za-z0-9][\w.-]{0,63}$/.test(view) ? `plugin:${cardOwner ?? names[0]}:${view}` : null
  if (body.surround && sr.desk && typeof sr.desk === 'object') {
    const storyboard = ownView(sr.desk.storyboard)
    if (sr.desk.canvas === true || storyboard) body.surround.desk = { ...(sr.desk.canvas === true ? { canvas: true as const } : {}), ...(storyboard ? { storyboard } : {}) }
  }
  const side = body.surround && !body.surround.desk && sr.side && typeof sr.side === 'object' ? ownView(sr.side.view) : null
  if (side) body.surround!.side = { view: side }
  if (d.empty && own(d.empty.card) && d.empty.card.startsWith('plugin:')) body.empty = { card: rehome(d.empty.card) }
  const out: Array<ChatModeRender & { plugin: string }> = []
  for (const plugin of names) {
    const id = `plugin:${plugin}/${d.id}`
    if (!isPluginModeId(id)) continue
    const item = deepFreeze({ ...structuredClone(body), id, plugin }) as ChatModeRender & { plugin: string }
    // terms 是插件的函数:冻结对象上只挂引用,宿主调用时才执行;登记时不调用
    out.push(terms ? Object.freeze({ ...item, terms }) : item)
  }
  return out
}

/** 收下 parseChatModeRender 的结果;返回撤销函数(停用 / 卸载时 pluginStore 的 scope 调)。 */
export function installChatModeRenders(items: ReadonlyArray<ChatModeRender & { plugin: string }>): () => void {
  if (!items.length) return () => {}
  for (const it of items) renders.set(it.id, it)
  emit()
  return () => {
    let changed = false
    for (const it of items) if (renders.get(it.id) === it) { renders.delete(it.id); changed = true }
    if (changed) emit()
  }
}

// ── 模式点名、但模式还没登记的卡(闸关着,或还在等引擎回话) ──
// 课题条、空会话卡、小结栏卡是插件专为自己的模式画的;模式不在时它们哪里都不出,内置模式的小结栏也不出。
// 插件一调 registerChatMode 就当场扣下(不等引擎),闸开了登记上模式再放开:闸关着不出,开着也不会先闪一下。
// 按插件记:同一插件调几次 registerChatMode 就有几笔,任何一次登记上模式时这个插件的全部扣留一起放开(不然闸关着时那一笔永远放不掉)
const held = new Map<symbol, { owner: string; keys: ReadonlySet<string> }>()

/** 替插件 `owner` 扣下这几份声明点名的卡;返回放开这一笔的函数。 */
export function holdModeCards(owner: string, items: ReadonlyArray<ChatModeRender>): () => void {
  const keys = new Set<string>()
  for (const it of items) for (const k of [it.surround?.head?.card, it.empty?.card, ...(it.surround?.rail?.cards ?? [])]) if (k && k.startsWith('plugin:')) keys.add(k)
  if (!keys.size) return () => {}
  const id = Symbol('held')
  held.set(id, { owner, keys })
  emit()
  return () => { if (held.delete(id)) emit() }
}

/** 放开插件 `owner` 的全部扣留(它的模式登记上了)。 */
export function releaseModeCards(owner: string): void {
  let changed = false
  for (const [id, h] of held) if (h.owner === owner) { held.delete(id); changed = true }
  if (changed) emit()
}

/** 此刻被扣下的卡 key(快照)。 */
export function heldModeCards(): Set<string> {
  const out = new Set<string>()
  for (const { keys } of held.values()) for (const k of keys) out.add(k)
  return out
}

/** 校验并收下一份渲染声明;不合格的字段丢掉(不报错整份拒,宿主照缺省画)。返回撤销函数。 */
export function registerChatModeRender(owners: string | readonly string[], def: unknown, cardOwner?: string): () => void {
  return installChatModeRenders(parseChatModeRender(owners, def, cardOwner))
}

export function chatModeRender(modeId: string): (ChatModeRender & { plugin: string }) | undefined {
  return renders.get(modeId)
}

/** 模式的图标(图标词表里的名字);没写、不认识的名字 = undefined。 */
export const chatModeIcon = (modeId: string): VocabIcon | undefined => vocabIcon(renders.get(modeId)?.icon)

/** 全部已登记的渲染声明(快照)。 */
export function chatModeRenders(): Array<ChatModeRender & { plugin: string }> {
  return [...renders.values()]
}

export function subscribeChatModeRenders(cb: () => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}
