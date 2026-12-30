import { ENGINE_UNTITLED_SESSION } from './sessionTitle'
import { useChildChat } from './stores/childChatStore';
/**
 * `ctx.tangu` 探针的实现(2026-08-29+)。契约与「为什么要探针」见
 * `amadeus/plugins/tanguSeam.ts` —— 那边是叶子,这边才碰 store。
 *
 * 由 Tangu 入口 `activateTangu(host)` 经 `host.installProbe` 调用(installEngine 里排在 `installAmadeusPlugins()` 之前):
 * `ctx.tangu` 的有无是在建 plugin context 那一刻定的。三端共用 installEngine,移动端自动跟上(check:parity)。
 */
import { setActiveSpace, useSpaceStore, useWorkspace } from '@lcl/engine'
import { claimHostMount } from '@lcl/components'
import {
  pluginChatType,
  readTanguDrafts,
  readTanguNewChat,
  setTanguProbe,
  type TanguProbe,
  type TanguAgentSelf,
  type TanguAgentInfo,
  type TanguAgentStatus,
  type TanguChatMount,
  type TanguChatMountOptions,
  type TanguCompleteOptions,
  type TanguComposerMount,
  type TanguComposerOptions,
  type TanguCompleteRequest,
  type TanguCompleteResult,
  type TanguFimRequest,
  type TanguFimResult,
  type TanguModelInfo,
  type TanguSessionInfo,
  type TanguSessionTarget,
  type TanguStartChatOptions,
  type TanguStartChatResult,
  type UsageChatMatch,
} from '@amadeus/plugins/tanguSeam'
import { activeChatModelId, currentAuthGeneration, useApp, type AppState } from './stores/appStore'
import { sessionWorkspaceKey } from '../../../tangu-agent/src/contracts/clientTypes'
import { stickyDefaults } from '../../../tangu-agent/src/contracts/sessionDefaults'
import { agentStatusOfTarget, resolveStatusTarget, statusKey } from './stores/agentStatus'
import { pipAgentClient } from './computerUsePipAgent'
import { usePluginChat } from './stores/pluginChatStore'
import type { TanguDesktopConfig } from './types'
import { getSessionDetail, resolveLocalUsageChats, getAgentSchedules, getMuseLibrary, getMuseLibraryFile, getMuseStatus, getMuseTodos, patchMuseTodo } from './services/backendService'
import { hasNativeFeature } from './features/runtime'
import { completeInline, fimInline, FIM_UNAVAILABLE } from './services/inlineAi'
import { searchImages } from './services/imageSearch'
import { translate } from './i18n'
import { activeTranslationEngine } from './amadeus/plugins/translationEngines'
import { engineTranslate } from './services/engineTranslate'

import { submitDocumentTask } from './services/documentTasks'
import { openSession, showSession } from './sessionNav'
import { createAgentForPlugin, importSessionsForPlugin, type AgentImportDeps } from './services/pluginAgentImport'
import { connectionTarget } from './services/engine/targets'
import { CATALOG_TTL_MS, catalogFor, ensureCatalog, ensureCatalogModels } from './services/engine/catalog'
import { getCallVoice, subscribeCallVoice } from './services/callVoice'
import { agentName } from './agentName'
import { createSelectionTts, ttsHostAvailable } from './selectionTts'

/** 这次翻译用哪个模型。「翻译」模型槽(设置 → 模型;config.json models.translate)设了、**本机引擎**的目录里也还有 → 用它。
 *  没设、读不到、或目录里已经没有这个模型(下架 / 换了账号)→ 目录里有机器翻译模型(translateModels)就自动用第一个
 *  (auto;2026-10-13 用户定:有机器翻译就默认用它),都没有 → 不给 id,调用方落回聊天当前模型 ——
 *  逐句翻译时不能因为一个过期的 id 句句报错。
 *  按本机引擎的目录验,不是 modelsResp:正文 AI 只打本机(completeInline → homeTarget),而 modelsResp 跟着焦点走,
 *  焦点在远端引擎时拿它验会把本机上好好的槽判成过期。目录还没拉到(null)才先信它;拉到了、是空的 = 没有这个模型。 */
export async function translateModelChoice(): Promise<{ id?: string; auto?: boolean }> {
  const id = (await window.tangu?.getConfig?.().catch(() => null))?.translateModelId
  const r = catalogFor('home')?.models
  if (id && (!r || r.models.some((m) => m.id === id) || !!r.translateModels?.some((m) => m.id === id))) return { id }
  const mt = r?.translateModels?.[0]?.id
  return mt ? { id: mt, auto: true } : {}
}

/** translate 动作(编辑器 / 划线条的「翻译」与插件 ctx.tangu.translate 同一个口子):模型取 translateModelChoice(),
 *  结果带上实际是谁译的。自动选上的机器翻译模型**一个字没出**就失败(那一行没密钥 / 不支持这对语言)→ 落回聊天模型
 *  再来一次;用户自己选的不落回 —— 那是他要的,错了该看见。 */
async function translateInline(req: TanguCompleteRequest, opts: TanguCompleteOptions = {}): Promise<TanguCompleteResult> {
  // 本机选了插件登记的翻译引擎(DeepL 等;amadeus/plugins/translationEngines.ts):先走它。选了却用不了 → 报错,不悄悄换。
  if (!req.noEngine) {
    const { engine, unavailable } = activeTranslationEngine()
    if (unavailable) throw Object.assign(new Error(translate('translate.engine.unavailable', { name: unavailable.name() })), { code: 'translation_engine_unavailable', engine: unavailable.name() })
    if (engine) return engineTranslate(engine, req, opts)
  }
  const { noEngine: _skip, ...rest } = req
  req = rest
  const chat = readActiveModel()?.id ?? null
  const pick = await translateModelChoice()
  const by = (r: TanguCompleteResult, id: string | null | undefined): TanguCompleteResult => {
    if (!id) return r
    const cat = catalogFor('home')?.models
    const mt = cat?.translateModels?.find((m) => m.id === id)
    return { ...r, model: { id, name: mt?.name || cat?.models.find((m) => m.id === id)?.name || id, mt: !!mt } }
  }
  let streamed = false
  try {
    return by(await completeInline({ ...req, modelId: pick.id }, chat, { ...opts, onDelta: (d) => { streamed = true; opts.onDelta?.(d) } }), pick.id ?? chat)
  } catch (e) {
    if (!pick.auto || streamed || !chat || opts.signal?.aborted) throw e
    return by(await completeInline({ ...req, modelId: chat }, chat, opts), chat)
  }
}

const FIM_CATALOG_RETRY_MS = 15_000
const FIM_CATALOG_WAIT_MS = 500

/** 行内补全用点名的模型、补全槽或目录首项。目录没有可用的模型时，缩短缓存时间以发现后台刚启用的 FIM。 */
export async function fimModelChoice(modelId?: string): Promise<{ id: string; name: string } | null> {
  let cat = catalogFor('home')?.models
  const slot = modelId ? undefined : (await window.tangu?.getConfig?.().catch(() => null))?.fimModelId
  const cachedChoice = cat?.fimModels?.some((m) => !slot || m.id === slot)
  if (!cat || (!modelId && !cachedChoice)) {
    // A slow model directory can finish in the background. Leave time for the actual suggestion.
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), FIM_CATALOG_WAIT_MS) })
    try { cat = await Promise.race([ensureCatalogModels('home', FIM_CATALOG_RETRY_MS), deadline]) ?? cat }
    finally { clearTimeout(timer) }
  } else if (!modelId) {
    void ensureCatalogModels('home', CATALOG_TTL_MS)
  }
  const nameOf = (id: string): string => cat?.fimModels?.find((m) => m.id === id)?.name || cat?.models.find((m) => m.id === id)?.name || id
  if (modelId) return { id: modelId, name: nameOf(modelId) }
  // 云端目录这次没拉成(status error,fimModels 空)≠ 没有补全模型:先信槽;槽也没有就报可重试的错,
  // 别抛 fim_unavailable —— 仍在运行的旧版插件会因此一直回退聊天模型。
  const cloudDown = cat?.forsion?.status === 'error'
  if (slot && (!cat || cloudDown || cat.fimModels?.some((m) => m.id === slot))) return { id: slot, name: nameOf(slot) }
  const first = cat?.fimModels?.[0]
  if (!first && cloudDown) throw new Error('fim_catalog_unreachable')
  return first ? { id: first.id, name: first.name || first.id } : null
}

async function fimViaProbe(req: TanguFimRequest, opts: TanguCompleteOptions = {}): Promise<TanguFimResult> {
  const pick = await fimModelChoice(req.modelId)
  if (!pick) throw new Error(FIM_UNAVAILABLE)
  opts.signal?.throwIfAborted()
  const r = await fimInline(req, pick.id, opts)
  return { text: r.text, model: pick }
}

function readActiveModel(): TanguModelInfo | null {
  const s = useApp.getState()
  // activeSession 的取法与 ChatView 的选择器一致(归档会话也算活动会话)。
  const activeSession =
    s.sessions.find((x) => x.id === s.activeId) ?? s.archivedSessions.find((x) => x.id === s.activeId) ?? null
  const id = activeChatModelId({ ...s, activeSession })
  if (!id) return null
  // 目录还没拉回来(冷启动/离线)时回落成 id,别给空串 —— 插件多半直接拿去当标题画。
  return { id, name: s.modelsResp?.models.find((m) => m.id === id)?.name || id }
}

/** 给插件设置页用的模型目录。和聊天模型选择器同口径:缺 modelType 的旧目录项也算 llm。 */
function readModels(): TanguModelInfo[] {
  return (useApp.getState().modelsResp?.models ?? [])
    .filter((m) => !m.modelType || m.modelType === 'llm')
    .map((m) => ({ id: m.id, name: m.name || m.id }))
}

/** Per-call catalogs use home, the same target as inline AI and desktop ASR. No credentials leave the host. */
export async function modelCatalog(kind: import('../../shared/pluginModelPicker').PluginModelKind): Promise<import('../../shared/pluginModelPicker').PluginModelCatalog> {
  const cfg = await window.tangu?.getConfig?.().catch(() => null)
  const cached = catalogFor('home')
  const cat = (cached?.models ? cached : await ensureCatalog('home', { force: !!cached }))?.models
  if (kind === 'asr') {
    const local = await window.tangu?.asrLocalStatus?.().catch(() => null)
    const models = (cat?.models || []).filter(m => m.modelType === 'asr').map(m => ({ id: m.id, name: m.name || m.id, provider: m.provider, source: m.source, available: true, supportsCorrection: false }))
    return { models: [...(window.tangu?.asrLocalStatus ? [{ id: 'local', name: 'SenseVoice', provider: '', source: 'local' as const, available: !!local?.ready, supportsCorrection: false }] : []), ...models], defaultModelId: cfg?.asrBackend === 'local' && local?.ready ? 'local' : models.find(m => m.source === 'direct' && m.id === cfg?.asrModelId)?.id || cat?.fileTranscriptionModelId || '' }
  }
  const models = [
    ...(cat?.models || []).filter(m => !m.modelType || m.modelType === 'llm').map(m => ({ id: m.id, name: m.name || m.id, provider: m.provider, source: m.source, available: true, supportsCorrection: true })),
    ...(cat?.translateModels || []).map(m => ({ id: m.id, name: m.name || m.id, provider: m.provider || 'Forsion', source: 'forsion' as const, available: true, supportsCorrection: false })),
  ]
  const pick = await translateModelChoice()
  const chat = readActiveModel()?.id
  return { models, defaultModelId: pick.id || (chat && (!cat || models.some(m => m.id === chat)) ? chat : cat?.defaultModelId) || '' }
}

/** Agent 名册(给「把某个东西绑给某个 Agent」的插件选择器用)。
 *  **不过滤 `createdBy === 'system'`** —— 与用户面前那个「选择 Agent」条(`AgentSelectStrip`,新对话与
 *  ChatView 顶部,决定会话归谁)同口径:它把 Muse 这类系统 Agent 照样列出来、只加一枚「后台」徽章
 *  (`NormalAgentDef.createdBy` 的注释也是这么写的)。另外两处**会**过滤的是聊天中途的「换 Agent」菜单
 *  (Composer2)与团队成员候选(TeamEditor),那是「谁能被指派干活」的口径,不是「会话归谁」。
 *  归属侧(agentStatus.agentSlug)一样不过滤,两边必须对得上:Muse 的会话也报 muse,插件才挑得出形象。 */
const readAgents = (): TanguAgentInfo[] => useApp.getState().agentDefs.map((a) => ({ slug: a.slug, name: agentName(a) }))

const readActiveSpace = (): string | null => useSpaceStore.getState().activeSpaceId || null

/** 用量/档位快照。三条口径与 ChatView 传给输入框的那套**同源**,别就地另写:
 *  ① ctxInfo 必须过「模型没变」这道闸 —— 切模型后 SSE 重放会复活旧 run 的事件,不过闸会同时
 *     报错窗口**和**报错思考档(两个值都出自这一条事件);
 *  ② 窗口未知给 0(引擎的 128k 兜底是它自己的事,这里不替它猜);
 *  ③ 空态(还没建会话)也要给得出来:用量 0 + 新对话的起步档。 */
function readSession(): TanguSessionInfo {
  const s = useApp.getState()
  const modelId = readActiveModel()?.id ?? ''
  const raw = s.activeId ? s.ctxInfoBySession[s.activeId] : null
  const ci = raw && (!raw.modelId || !modelId || raw.modelId === modelId) ? raw : null
  const usage = (s.activeId && s.usageBySession[s.activeId]) || null
  const cfgLevel = s.activeId
    ? s.configBySession[s.activeId]?.thinkingLevel
    : s.newChatCfg.thinkingLevel || stickyDefaults(s.desktopConfig, true).thinkingLevel
  // 思考档还要过**第二道闸**(与 Composer2 药丸同口径):`setSessionThinking` 不作废 ctxInfo,
  // 所以「改完档、还没发下一条消息」的窗口里,ci.thinkingEffective 仍是**上一次 run** 的档 ——
  // 拿它显示等于当着用户的面否认他刚改的设置(药丸显示 max、面板显示 medium)。
  // ⚠️只作废 effort,别把整条 ci 作废:换思考档不影响上下文窗口。
  const runEffort = ci && ci.thinkingRequested === (cfgLevel || 'medium') ? ci.thinkingEffective : undefined
  return {
    contextWindow: ci?.ctxWindow || s.modelsResp?.models.find((m) => m.id === modelId)?.contextWindow || 0,
    contextTokens: usage?.ctx || 0,
    sessionTokens: (usage?.base || 0) + (usage?.live || 0),
    // thinkingLevel 的类型里含空串(「不指定」),别原样吐给插件 —— 它会当成一个档位名去查表。
    effort: runEffort || cfgLevel || null,
  }
}

/** 后端就绪判据 = `cfgLoaded && connState === 'ok'`(不是「cfg 对象存在」——初值就是个假地址)。 */
function readyCfg(): TanguDesktopConfig | null {
  const s = useApp.getState()
  return s.cfgLoaded && s.connState === 'ok' ? s.cfg : null
}

/** 等后端就绪;就绪即刻 resolve,否则订阅 store 直到就绪或超时(超时 null,不抛)。 */
export function waitBackend(timeoutMs: number): Promise<TanguDesktopConfig | null> {
  const now = readyCfg()
  if (now) return Promise.resolve(now)
  return new Promise((resolve) => {
    let done = false
    const finish = (v: TanguDesktopConfig | null): void => {
      if (done) return
      done = true
      off()
      clearTimeout(timer)
      resolve(v)
    }
    const off = useApp.subscribe(() => {
      const c = readyCfg()
      if (c) finish(c)
    })
    const timer = setTimeout(() => finish(null), Math.max(0, timeoutMs))
  })
}

/** 后端就绪边沿:`!!readyCfg()` 从 false 翻到 true 才回调(判据与 waitBackend 共用 readyCfg,两边永远一致)。
 *  订阅那一刻已就绪不补发;ok→err→ok 再响一次(那正是「引擎重启 / 换 token 重连」要重放 ensure 的时刻)。 */
export function subscribeReady(cb: () => void): () => void {
  let last = !!readyCfg()
  return useApp.subscribe(() => {
    const now = !!readyCfg()
    if (now && !last) cb()
    last = now
  })
}

/**
 * 语音通话叠加(2026-10-04):通话跑在 Mini 窗,模型的话不经 run(store 里这段时间是 idle),
 * 所以「模型在出声」只能从通话那头报过来(services/callVoice.ts)。只叠在**正在通话的那个会话**上:
 *  - 模型出声 → speaking,压过其余一切(耳朵听得见它在说;等审批时它念「需要你批准」嘴也得动),并带真实电平;
 *  - 用户说完、模型还没开口,且没有 run 在跑(idle)→ thinking;代办 run 的 tool / waiting 等照旧透出;
 *  - 其余相位不改,但 speechLevel 恒在(= 0):代办 run 在聊天区出字时模型并没出声,插件据此不按出字速度张嘴。
 * agentStatusOf 保持纯推导、一个字不动;叠加只在探针这一层。
 */
function withCallVoice(st: TanguAgentStatus): TanguAgentStatus {
  const v = getCallVoice()
  if (!v || !st.sessionId || v.sessionId !== st.sessionId) return st
  if (v.phase === 'speaking') {
    // 逐字段重建:tool / toolStage / waitingFor / until 属于被压下去的那个相位,不许带进 speaking。
    return {
      phase: 'speaking', sessionId: st.sessionId, runId: st.runId, since: v.since,
      messageId: st.messageId, textChars: st.textChars, reasoningChars: st.reasoningChars,
      ...(st.agentSlug ? { agentSlug: st.agentSlug } : {}), ...(st.agentName ? { agentName: st.agentName } : {}),
      speechLevel: v.level,
    }
  }
  if (v.phase === 'thinking' && st.phase === 'idle') return { ...st, phase: 'thinking', since: v.since, speechLevel: 0 }
  return { ...st, speechLevel: 0 }
}
const statusOf = (s: AppState, target: TanguSessionTarget, now: number): TanguAgentStatus =>
  withCallVoice(agentStatusOfTarget(s, target, now))
/** 通话相位进引用比较(见 statusRefs):只认本会话的那通,别的会话在通话与我无关。 */
const callPhaseRef = (sid: string | null): string | null => {
  const v = getCallVoice()
  return v && sid && v.sessionId === sid ? v.phase : null
}

/** 某会话 agent 状态的快照(推导见 stores/agentStatus.ts;正在语音通话的会话再叠一层 withCallVoice)。 */
export const readAgentStatus = (target?: TanguSessionTarget): TanguAgentStatus =>
  statusOf(useApp.getState(), target, Date.now())

/**
 * 停掉某会话正在跑的 run(ctx.tangu.stop,2026-11-13+)。走的是输入框停止按钮那条 `appStore.stop(sid)`,
 * 只是先把会话钉死:`{ runId }` 反查 runningBySession,找不到就 false —— 绝不回落到主区活动会话。
 * 没有在跑的 run 也回 false(appStore.stop 对「没在跑」回 true,那不是「确实停了一个」)。
 */
export function stopAgentRun(target?: TanguSessionTarget): Promise<boolean> {
  const s = useApp.getState()
  const r = resolveStatusTarget(s, target)
  const sid = r.sessionId === undefined ? s.activeId : r.sessionId
  if (!sid || !s.runningBySession[sid]) return Promise.resolve(false)
  return s.stop(sid).catch(() => false)
}

/** 推导依赖的那几个引用。全等 = 状态不可能变 → 连推导都省掉(toast / 别的会话的 token 走这条)。
 *  activeId 恒在:sessionId 省略时它决定看哪个会话。
 *  ⚠️归属(2026-09-20)那几样也必须在这里:`selectSessionAgent` 只动 `configBySession`,漏了它
 *  fire() 在「引用全等」这一步就早退,键里加了 agentSlug 也永远算不到 —— 用户换了 Agent,插件毫无察觉。
 *  `agentDefs` **故意不进**:改展示名不是状态变化(与 statusKey 不收 agentName 同一条纪律)。
 *  通话相位(2026-10-04)同理必须在:它不在 store 里,漏了它「模型开口」那一下就在引用全等处早退。 */
const statusRefs = (s: AppState, sid: string | null): unknown[] => (sid
  ? [s.activeId, s.messagesBySession[sid], s.runningBySession[sid], s.stoppingBySession[sid],
      s.runStatsBySession[sid], s.llmRetryBySession[sid], s.groupVoting[sid],
      s.configBySession[sid], s.defaultAgentSlug, callPhaseRef(sid)]
  : [s.activeId, s.newChatCfg, s.defaultAgentSlug])

/** 变更过滤订阅:只在 statusKey(phase / tool / toolStage / waitingFor / sessionId / agentSlug)变了时回调;
 *  done / error 带 until → 到期那一刻定时器再推一次(回 idle,store 那一刻不会 set)。
 *  语音通话的相位变化不经 store,单独订一条(subscribeCallVoice)敲同一个 fire。
 *  流式回答期间每个 token 都换 messagesBySession[sid] 的引用 → 会重算,但键不变 → 不回调。 */
export function subscribeAgentStatus(cb: (s: TanguAgentStatus) => void, target?: TanguSessionTarget): () => void {
  const byRun = resolveStatusTarget({ runningBySession: {} }, target).byRun
  const sidOf = (s: AppState): string | null => {
    const sessionId = resolveStatusTarget(s, target).sessionId
    return (sessionId === undefined ? s.activeId : sessionId) ?? null
  }
  // 按 runId 订:那个 run 何时出现 / 结束看 runningBySession 本身。sidOf 在 null ↔ 会话间翻也会改引用形状,这条是兜底
  const refsOf = (s: AppState): unknown[] => (byRun ? [s.runningBySession, ...statusRefs(s, sidOf(s))] : statusRefs(s, sidOf(s)))
  const s0 = useApp.getState()
  let last = statusOf(s0, target, Date.now())
  let lastKey = statusKey(last)
  let refs = refsOf(s0)
  let timer: ReturnType<typeof setTimeout> | undefined
  let off = false
  const arm = (): void => {
    clearTimeout(timer)
    // +16ms:别卡在到期前一刻醒来又判「还没到」。
    timer = last.until != null ? setTimeout(fire, Math.max(0, last.until - Date.now()) + 16) : undefined
  }
  function fire(): void {
    if (off) return
    const s = useApp.getState()
    const r = refsOf(s)
    const expired = last.until != null && Date.now() >= last.until
    if (!expired && r.length === refs.length && r.every((v, i) => v === refs[i])) return
    refs = r
    const next = statusOf(s, target, Date.now())
    const k = statusKey(next)
    if (k === lastKey) return
    last = next
    lastKey = k
    arm()
    // 插件回调抛错不许冒进 store 的 set(那是 reduceEvent 的调用栈)。
    try { cb(next) } catch (e) { console.error('[tangu] agentStatus subscriber threw', e) }
  }
  arm() // 订阅时正处在 done/error 余韵里,也要按时回落
  const unsub = useApp.subscribe(fire)
  const unsubVoice = subscribeCallVoice(fire)
  return () => {
    off = true
    unsub()
    unsubVoice()
    clearTimeout(timer)
  }
}

/** startChat 的提示词上限(字符)。插件生成的导入说明到这个量级已经是写错了,拒掉比悄悄截断诚实。 */
export const START_CHAT_MAX_PROMPT = 20_000
/** 名册里没有这个 slug 时,刷一次名册再等它回来的上限。 */
const AGENT_WAIT_MS = 3000

/** slug 在 Agent 名册里?不在 → 刷一次再等(名册可能还没拉回来;或插件刚装、捆绑 Agent 刚播种进引擎,
 *  名册是装之前拉的)。refreshAgents 成功/失败都会换 agentDefs 的引用,以此为「回来了」的信号。 */
export async function agentKnown(slug: string): Promise<boolean> {
  const has = (): boolean => useApp.getState().agentDefs.some((a) => a.slug === slug)
  if (has()) return true
  const before = useApp.getState().agentDefs
  await new Promise<void>((resolve) => {
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      unsub()
      clearTimeout(timer)
      resolve()
    }
    // 先订阅再刷新:名册同步回来(缓存命中 / 台架)也接得住。
    const unsub = useApp.subscribe((s) => { if (s.agentDefs !== before) finish() })
    const timer = setTimeout(finish, AGENT_WAIT_MS)
    useApp.getState().refreshAgents()
  })
  return has()
}

const basename = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p

/** 用指定 Agent 开一个**可见的**新对话。放行规则(send 只给插件自家捆绑 Agent、cwd 钳在库内)在 pluginStore;
 *  这里只执行,步骤与「新对话」入口同源:离开主页 Space → 清成空白草稿(同 bootstrapEngine.blankNewChat)→
 *  选 Agent → 主区打开聊天 → 送出(send())或预填(pendingDraft,Composer 挂载时消费一次)。 */
export async function startChat(o: TanguStartChatOptions): Promise<TanguStartChatResult> {
  const alive = typeof o?.alive === 'function' ? o.alive : () => true
  const prompt = typeof o?.prompt === 'string' ? o.prompt.trim() : ''
  const images = o?.images ?? []
  if (!prompt && !images.length) return { ok: false, error: 'prompt is required' }
  if (prompt.length > START_CHAT_MAX_PROMPT) return { ok: false, error: `prompt is too long (max ${START_CHAT_MAX_PROMPT} characters)` }
  const modelId = typeof o.modelId === 'string' ? o.modelId.trim() : undefined
  if (modelId && !readModels().some(m => m.id === modelId)) return { ok: false, error: `unknown model: ${modelId}` }
  if (o.thinkingLevel !== undefined && !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(o.thinkingLevel)) return { ok: false, error: 'invalid thinking level' }
  const agent = typeof o.agent === 'string' && o.agent.trim() ? o.agent.trim() : undefined
  if (agent && !(await agentKnown(agent))) return { ok: false, error: `unknown agent: ${agent}` }
  if (!alive()) return { ok: false, error: 'plugin disabled' }
  // 主页 Space 没有聊天主区(同 sessionNav 的 leaveHomeSpace;那份没导出,两行照抄)。
  if (useSpaceStore.getState().activeSpaceId === 'home') setActiveSpace('tangu')
  const app = useApp.getState()
  // 顺序:先清空草稿态,再选 Agent —— selectNewChatAgent 往 newChatCfg / newChatModel 里写,反过来会被清掉。
  app.setActiveId(null)
  // 本机工作目录照 codeStudio 的先例给 local 描述符:resolveNewSessionWorkspace 原样采用 → send() 建会话时
  // project_path = cwd、execMode host。
  app.setNewChatWs(o.cwd ? { key: o.cwd, name: basename(o.cwd), kind: 'local', path: o.cwd } : null)
  app.setNewChatCfg(() => ({}))
  app.setNewChatModel(null)
  if (agent) app.selectNewChatAgent(agent)
  if (modelId) app.setNewChatModel(modelId)
  if (o.thinkingLevel !== undefined) app.setNewChatCfg(c => ({ ...c, thinkingLevel: o.thinkingLevel }))
  useWorkspace.getState().openView('chat', { followActive: true, reuseKey: 'primary' }, 'main')
  if (images.length) { // 图片只进输入框:发不发由用户按
    app.setPendingShare({ text: prompt, files: images.map((f) => new File([f.bytes as BlobPart], f.name, { type: f.mime })) })
    return { ok: true }
  }
  if (!o.send) {
    app.setPendingDraft(prompt)
    return { ok: true }
  }
  // send() 只回 boolean(失败已 toast);新会话 id 从「送出前没有的那条会话」取,别读 activeId ——
  // 等 startRun 的那一拍里用户可能已经点去了别的会话。
  const known = new Set(useApp.getState().sessions.map((x) => x.id))
  let sent = false
  try {
    sent = await app.send(prompt, [], undefined, undefined, undefined, null)
  } catch (e) {
    return { ok: false, error: `send failed: ${String((e as { message?: unknown } | null)?.message ?? e)}` }
  }
  if (!sent) return { ok: false, error: 'send failed' }
  const st = useApp.getState()
  return { ok: true, sessionId: st.sessions.find((x) => !known.has(x.id))?.id ?? st.activeId ?? undefined }
}

/** 另开一条插件模式会话(ctx.tangu.startChatMode)。模式要在引擎报来的清单里(闸关时引擎报空清单);
 *  复用 newModeSession 建会话,草稿走 pendingDraft 填进输入框,不发送。失败返回 ok: false,不抛。 */
async function startChatMode(o: { modes: string[]; draft?: string; alive: () => boolean }): Promise<TanguStartChatResult> {
  try {
    const draft = typeof o?.draft === 'string' ? o.draft.trim() : ''
    if (draft.length > START_CHAT_MAX_PROMPT) return { ok: false, error: `draft is too long (max ${START_CHAT_MAX_PROMPT} characters)` }
    const pick = () => o.modes.find((id) => useApp.getState().pluginModes.some((m) => m.id === id))
    let mode = pick()
    if (!mode) {
      await useApp.getState().refreshPluginModes()
      mode = pick()
    }
    if (!mode) return { ok: false, error: 'mode is not available' }
    if (!o.alive()) return { ok: false, error: 'plugin disabled' }
    if (useSpaceStore.getState().activeSpaceId === 'home') setActiveSpace('tangu')
    const known = new Set(useApp.getState().sessions.map((x) => x.id))
    await useApp.getState().newModeSession(mode)
    const st = useApp.getState()
    const sessionId = st.sessions.find((x) => !known.has(x.id))?.id
    if (!sessionId) return { ok: false, error: 'could not create the session' }
    useWorkspace.getState().openView('chat', { followActive: true, reuseKey: 'primary' }, 'main')
    if (draft) st.setPendingDraft(draft)
    return { ok: true, sessionId }
  } catch (e) {
    return { ok: false, error: String((e as { message?: unknown } | null)?.message ?? e) }
  }
}

/** 把原生对话挂进插件的 DOM。同步返回句柄;界面那半(固定会话的 ChatView + 建 / 接会话)在 views/pluginChat,
 *  动态 import:那边回头引本文件的 waitBackend / agentKnown。 */
function mountChat(el: HTMLElement, o: TanguChatMountOptions): TanguChatMount {
  let disposed = false
  let mounted: { latest(): Promise<TanguStartChatResult>; renew(): Promise<TanguStartChatResult>; dispose(): void } | null = null
  const type = pluginChatType(o)
  let ownQuote = 0 // 这次挂载自己投的那条引用的序号(引用位是全应用共用的一个槽,同名的另一次挂载也往里投)
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    // 还没被取走的引用和预填是给这次挂载的:带走,别让同名的下一次挂载(换了库之后的同名文件夹)接到。
    // 只带走自己投的那条:同一个 el 上后一次请求刚投的引用不是它的。
    useApp.getState().clearPendingChatQuote(ownQuote)
    void session().then((r) => { if (r.sessionId) usePluginChat.getState().take(r.sessionId) }, () => {})
    mounted?.dispose()
  }
  // 调用这一刻就认领 el:界面那半落地时 el 已经交给了后来的挂载 → 这次作废(见 claimHostMount)
  const mine = claimHostMount(el)
  const ready: Promise<TanguStartChatResult> = import('./views/pluginChat').then((m) => {
    if (!disposed && !mine()) dispose()
    if (disposed) return { ok: false, error: 'disposed' }
    // 被后来的挂载收掉也走同一条收尾(带走没被取走的引用和预填)
    const made = m.mountPluginChat(el, o, dispose)
    mounted = made
    return made.ready
  }, (e) => ({ ok: false, error: String((e as { message?: unknown } | null)?.message ?? e) }))
  // 这条对话现在接的是哪条会话:第一次没接上、用户点「重试」接上了的,以后来那次为准。
  const session = (): Promise<TanguStartChatResult> => ready.then((first) => mounted?.latest() ?? first)
  return {
    ready,
    // 引用条认的是目标名、不是挂载实例:对话还没挂上时投的引用,ChatView 一挂上就消费。
    // ponytail: 引用通道是整个应用共用的一个槽(主区 → 侧栏的引用也走它),没被取走之前后投的顶掉先投的;
    // 引用条与预填都只有文字,要带附件时给 pluginChatStore 的 pending 加一栏(Image Studio 那条已有)。
    quote: (text) => {
      if (disposed || typeof text !== 'string' || !text.trim()) return
      useApp.getState().setPendingChatQuote(type, text)
      ownQuote = useApp.getState().pendingChatQuote?.seq ?? 0
    },
    // 预填按会话投(Composer2 消费):会话接上之后才有 id,所以排在接上之后。
    prefill: (text) => { if (typeof text === 'string' && text.trim()) void session().then((r) => { if (!disposed && r.ok && r.sessionId) usePluginChat.getState().queue(r.sessionId, text) }) },
    renew: () => ready.then(() => (disposed || !mounted ? { ok: false, error: 'disposed' } : mounted.renew())),
    dispose,
  }
}

/** 新对话输入区挂进插件的 DOM(主页插件化 S2)。界面那半是 Tangu 经 tanguSeam 交出的 `mount`(核心插件化 2e-3;原来在这里动态 import views/newChatComposer);
 *  同步返回句柄,界面落地之前 focus 记一笔、落地后补上,startVoice / draft 落地前是空操作。 */
function mountComposer(el: HTMLElement, o: TanguComposerOptions): TanguComposerMount {
  let disposed = false, focusPending = false
  let mounted: TanguComposerMount | null = null
  const mine = claimHostMount(el)
  void Promise.resolve(readTanguNewChat()).then((m) => {
    if (!disposed && !mine()) disposed = true
    if (disposed || !m) return
    mounted = m.mount(el, o)
    if (focusPending) requestAnimationFrame(() => mounted?.focus())
  }, (e) => console.error('[composer] mount failed', e))
  return {
    focus: () => { if (disposed) return; focusPending = true; mounted?.focus() },
    startVoice: () => { if (!disposed) mounted?.startVoice() },
    draft: () => (disposed ? '' : mounted?.draft() ?? ''),
    // 经 Tangu 的草稿接缝填新对话那份(键 'new'):只填空着的,写了一半的原样留着(同内置主页「让 Agent 做一个小组件」)
    prefill: (text) => {
      if (disposed || typeof text !== 'string' || !text.trim()) return
      readTanguDrafts()?.fill('new', { text: text.slice(0, 8000), pastes: [] })
      focusPending = true
      requestAnimationFrame(() => { if (!disposed) mounted?.focus() })
    },
    dispose: () => { if (disposed) return; disposed = true; mounted?.dispose(); mounted = null },
  }
}

/** Muse 自建 Space 的数据源(ctx.agent,2026-09-27):都是 Muse 面板已经在用的引擎接口,只做字段收窄 ——
 *  插件拿到的是契约里的那几个字段(不带 libraryDir / spaceDir 这类绝对路径)。后端没就绪 → reject,插件自己兜。 */
function museSelf(): TanguAgentSelf {
  const cfg = async (): Promise<TanguDesktopConfig> => {
    const c = await waitBackend(15_000)
    if (!c) throw new Error('backend not ready')
    return c
  }
  return {
    status: async () => {
      const s = await getMuseStatus(connectionTarget(await cfg()))
      if (!s) return null
      return {
        running: !!s.running, lastCycleAt: s.lastCycleAt ?? null, sleepUntil: s.sleepUntil ?? null, sleepReason: s.sleepReason ?? null,
        mode: s.mode ?? 'ask', heartbeatMinutes: s.heartbeatMinutes ?? 120, pendingApprovals: s.pendingApprovals ?? 0,
      }
    },
    todos: async (status) => (await getMuseTodos(connectionTarget(await cfg()), status)).map((t) => ({
      id: t.id, title: t.title, detail: t.detail ?? null, status: t.status, createdAt: t.created_at,
    })),
    updateTodo: async (id, status, alive) => {
      const c = await cfg()
      if (alive && !alive()) throw new Error('plugin disabled')
      await patchMuseTodo(connectionTarget(c), id, status, 'pending')
    },
    schedule: async () => {
      const all = await getAgentSchedules(connectionTarget(await cfg()))
      const own = (Array.isArray(all) ? all : []).find((x) => x.slug === 'muse')?.entries ?? []
      return own.map((e) => ({ id: e.id, name: e.name, date: e.date, repeat: e.repeat, auto: e.auto, description: e.description, lastRun: e.lastRun }))
    },
    libraryList: async () => (await getMuseLibrary(connectionTarget(await cfg()))).files,
    libraryRead: async (path) => (await getMuseLibraryFile(connectionTarget(await cfg()), path)).content,
  }
}

/** 导入用的「后端在不在」:只等配置加载好。设置 / 商店浮窗不维护 connState(恒不是 ok),按 waitBackend 等会白等 15 秒再报没连上;
 *  这里直接发请求,真连不上由请求本身报错。 */
function waitConfigLoaded(timeoutMs: number): Promise<TanguDesktopConfig | null> {
  const loaded = (): TanguDesktopConfig | null => { const s = useApp.getState(); return s.cfgLoaded && s.cfg ? s.cfg : null }
  const now = loaded()
  if (now) return Promise.resolve(now)
  return new Promise((resolve) => {
    const off = useApp.subscribe(() => { const c = loaded(); if (c) { off(); clearTimeout(timer); resolve(c) } })
    const timer = setTimeout(() => { off(); resolve(null) }, Math.max(0, timeoutMs))
  })
}

const agentImportDeps: AgentImportDeps = {
  waitBackend: () => waitConfigLoaded(15_000),
  activeModelId: () => readActiveModel()?.id ?? null,
  // 浮窗(设置里插件的详情页)各握一份 store:自己刷完再请主窗也刷(主窗才有会话列表与 Agent 名册)
  refreshAgents: () => { useApp.getState().refreshAgents?.(); window.tangu?.requestMainAction?.('agents-changed') },
  refreshSessions: () => { const s = useApp.getState(); if (s.cfg) void s.refreshSessions?.(s.cfg)?.catch?.(() => {}); window.tangu?.requestMainAction?.('sessions-changed') },
}

export function installTanguProbe(fromTangu: Pick<TanguProbe, 'askInChat' | 'videoCards' | 'chatParts' | 'splitChatText'> = {}): void {
  // Computer Use 悬浮小画面(?window=pip)里:这一轮跑在别的窗口,停止 / 状态经主进程转过去(computerUsePipAgent.ts)
  const pip = pipAgentClient()
  setTanguProbe({
    hostExecution: () => window.tangu?.executionCapabilities?.host ?? (useApp.getState().desktopConfig?.mode === 'managed'),
    // 和上面同一套判定,只是说出为什么不行(插件请求被拒时的诊断、设置卡上的注明;pluginStore / AmadeusPluginsTab)
    hostExecutionBlock: () => {
      const declared = window.tangu?.executionCapabilities?.host
      if (declared === true) return null
      if (declared === false) return 'no-local-engine'
      const mode = useApp.getState().desktopConfig?.mode
      return mode === 'managed' ? null : mode === 'external' ? 'external-engine' : 'pending'
    },
    sessionTitle: (id) => { const s = useApp.getState(); const own = [...s.sessions, ...s.archivedSessions].find((x) => x.id === id)?.title ?? ''; return own.trim() === ENGINE_UNTITLED_SESSION ? '' : own },
    activeModel: readActiveModel,
    models: readModels,
    modelCatalog,
    agents: readAgents,
    localPortrait: (slug) => {
      const state = useApp.getState()
      return (slug === null ? state.authInfo?.avatar : state.agentAvatars[slug]) || undefined
    },
    subscribeAgents: (cb) => {
      let previous = useApp.getState().agentDefs
      return useApp.subscribe((state) => {
        if (state.agentDefs === previous) return
        previous = state.agentDefs
        cb()
      })
    },
    activeSpace: readActiveSpace,
    session: readSession,
    waitBackend,
    subscribeReady,
    agentStatus: pip ? pip.read : readAgentStatus,
    subscribeAgentStatus: pip ? pip.subscribe : subscribeAgentStatus,
    // 停止(2026-11-13+):store 的 stop 在 Tangu 的 store 半身里,没有对话能力的档案不给
    ...(hasNativeFeature('tangu') ? { stop: pip ? pip.stop : stopAgentRun } : {}),
    startChat,
    ...(hasNativeFeature('tangu') ? { startChatMode } : {}),
    // 建 Agent / 导入会话(2026-11-16,ctx.tangu.createAgent / importSessions):写进本端引擎(桌面本机、手机 / 网页云端)。
    ...(hasNativeFeature('tangu') ? {
      createAgent: (input: Parameters<typeof createAgentForPlugin>[0], alive: () => boolean) => createAgentForPlugin(input, alive, agentImportDeps),
      importSessions: (input: Parameters<typeof importSessionsForPlugin>[0], alive: () => boolean) => importSessionsForPlugin(input, alive, agentImportDeps),
    } : {}),
    ...(hasNativeFeature('tangu') ? { usageChats: async (keys: readonly string[]): Promise<readonly UsageChatMatch[]> => {
      // Only interrogate the desktop's local engine, using the same auth-scoped listing as the chat sidebar.
      if (!keys.length || window.tangu?.executionCapabilities?.host === false) return []
      const generation = currentAuthGeneration()
      const cfg = await waitBackend(5_000)
      const host = window.tangu?.executionCapabilities?.host ?? (useApp.getState().desktopConfig?.mode === 'managed')
      if (!cfg || !host || generation !== currentAuthGeneration()) return []
      const sessions = await resolveLocalUsageChats(connectionTarget(cfg), keys)
      if (generation !== currentAuthGeneration()) return []
      const workspaces = useApp.getState().workspaces()
      return sessions.map((session) => {
        const projectKey = session.projectless ? null : sessionWorkspaceKey(session, workspaces)
        const projectName = workspaces.find((workspace) => workspace.key === projectKey)?.name
          || session.project_name || session.project_path?.split(/[\\/]/).filter(Boolean).at(-1) || null
        return { key: session.key, sessionId: session.id, title: session.title, projectKey, projectName }
      })
    } } : {}),
    ...(hasNativeFeature('tangu') ? { openSession: async (id: string, alive: () => boolean = () => true) => {
      const cfg = await waitBackend(15_000);
      if (!cfg) throw new Error('Local engine is unavailable');
      const session = await getSessionDetail(connectionTarget(cfg), id);
      if (!alive()) return;
      useChildChat.getState().remember(session);
      useApp.setState(s => ({ configBySession: { ...s.configBySession, [id]: session.agent_config || {} } }));
      showSession(id);
    } } : {}),
    ...(hasNativeFeature('tangu') && typeof window !== 'undefined' && window.tangu?.documentTasks ? {
      submitDocumentTask: async (o: Parameters<typeof submitDocumentTask>[0]) => {
        if (!(window.tangu?.executionCapabilities?.host ?? (useApp.getState().desktopConfig?.mode === 'managed')) || !(await waitBackend(15_000))) {
          return { ok: false, error: 'Document tasks require a connected local engine' }
        }
        return submitDocumentTask(o, readActiveModel()?.id ?? null)
      },
      openDocumentTask: (id: string) => openSession(id, { newTab: true }),
    } : {}),
    agentSelf: (slug) => (slug === 'muse' ? museSelf() : null),
    // 编辑器「问 Tangu」(G3-04):Tangu 激活时自己交进来(与注册 chat-panel 同一个谓词)。
    // automation-only 档案也会装本探针,那里没有侧栏对话 → 没交、方法缺席,编辑器不出入口。
    ...(fromTangu.askInChat ? { askInChat: fromTangu.askInChat } : {}),
    ...(fromTangu.videoCards ? { videoCards: fromTangu.videoCards } : {}),
    ...(fromTangu.chatParts ? { chatParts: fromTangu.chatParts } : {}),
    ...(fromTangu.splitChatText ? { splitChatText: fromTangu.splitChatText } : {}),
    // 插件视图里的原生对话(ctx.tangu.mountChat):同一门控 —— 没有对话能力的档案里 ChatView 没有数据源。
    ...(hasNativeFeature('tangu') ? { mountChat } : {}),
    // 新对话输入区(ctx.tangu.mountComposer,主页插件化 S2):同一门控。
    ...(hasNativeFeature('tangu') ? { mountComposer } : {}),
    // 正文生成式 AI(G3-07):引擎 /agent/inline;模型缺省 = 主区聊天此刻用的那个(与 activeModel 同口径)。
    // 例外:translate 动作先看「翻译」模型槽(编辑器的翻译与插件 ctx.tangu.translate 同一个口子)。
    // 与「问 Tangu」同一门控:没有 Tangu 产品能力的档案(automation-only)不出 AI 入口、插件也拿不到 complete。
    ...(hasNativeFeature('tangu') ? { translateModelInfo: async () => {
      const pick = await translateModelChoice()
      const id = pick.id ?? readActiveModel()?.id ?? undefined
      const cat = catalogFor('home')?.models
      const name = (id && (cat?.translateModels?.find((m) => m.id === id)?.name || cat?.models.find((m) => m.id === id)?.name)) || id || ''
      return { ...(id ? { id } : {}), name }
    } } : {}),
    ...(hasNativeFeature('tangu') ? { complete: async (req, opts) => (req.action === 'translate' && !req.modelId ? translateInline(req, opts) : completeInline(req, readActiveModel()?.id ?? null, opts)) } : {}),
    // 行内补全(FIM,2026-10-26+):同一门控、同一条 /agent/inline;模型取 fimModelChoice(),做不了一律 fim_unavailable。
    ...(hasNativeFeature('tangu') ? { fim: fimViaProbe } : {}),
    // 按文字搜图(2026-12-25+):同一门控;有没有能搜的源由引擎答。
    ...(hasNativeFeature('tangu') ? { searchImages } : {}),
    // 朗读(2026-11-21,划线条 / 结果卡 / ctx.tts):能配朗读模型的宿主才给(和设置「模型 → 语音」同一条件),同 Tangu 产品门控。
    ...(hasNativeFeature('tangu') && ttsHostAvailable() ? { tts: createSelectionTts() } : {}),
    // ⚠️只在 (模型 id, Space id) 这对值**真变了**时才回调。useApp 在流式回答期间每收一个
    // SSE 增量就 set 一次 state,裸转发 = 把每个订阅插件按帧敲一遍(浮层类插件会当场掉帧)。
    subscribe: (cb) => {
      const key = (): string => `${readActiveModel()?.id ?? ''}|${readActiveSpace() ?? ''}`
      let last = key()
      const fire = (): void => {
        const k = key()
        if (k === last) return
        last = k
        cb()
      }
      const offApp = useApp.subscribe(fire)
      const offSpace = useSpaceStore.subscribe(fire)
      return () => {
        offApp()
        offSpace()
      }
    },
  })
}
