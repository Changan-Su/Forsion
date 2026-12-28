/** 任务卡上那颗模型药丸:这件事点「开始」会用哪个模型、哪个思考档。
 *  规矩只有一条:**药丸上写的 = 点「开始」发给引擎的**。
 *   - AI 写在卡头的名字(`model: kimi`)由引擎认成具体模型(GET /agent/models?resolve=),这里不另写一套匹配;
 *     认不出、有歧义、没读到 → 药丸显示当前会话的模型,菜单里写原因,发出去的也是当前会话的模型,不发那个原串;
 *   - 用户改过的按卡记(键带上写卡的那条消息和卡头的模型 / 思考档):卡片堆翻页会重挂卡片,组件里存不住;只在内存里,不影响下一张,也不改当前会话;
 *   - 没人指定 → 当前会话的;收件箱没有当前会话 → 「聊天与任务」默认模型;
 *   - 连着老引擎时开子会话带不上思考档(modelsResp.childThinking 不在),药丸就不显示它。 */
import { useCallback, useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { ModelsResponse, ResolvedModelName, ThinkingLevel } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { stickyDefaults } from '../../../../../tangu-agent/src/contracts/sessionDefaults'
import { resolveModelName } from '../../services/backendService'
import { focusTarget, targetForSession } from '../../services/engine/targets'
import { activeChatModelId, newChatModelId, useApp } from '../../stores/appStore'
import type { TaskCard } from './suggest'

type App = ReturnType<typeof useApp.getState>
/** 用户在这张卡上改过的:pin = 列表顶上带来历的那两行之一,id = 另挑的一个。 */
export interface TaskPick { model?: { pin: 'card' | 'session' } | { id: string }; thinking?: ThinkingLevel }
export const useTaskPicks = create<Record<string, TaskPick>>(() => ({}))
const setPick = (key: string, patch: TaskPick): void => useTaskPicks.setState((s) => ({ [key]: { ...s[key], ...patch } }))

/** 引擎认名字的结果。null = 没确认成(请求失败 / 老引擎不认这个参数):不知道,不等于没有。 */
type Named = ResolvedModelName | null
const useNamed = create<Record<string, Named>>(() => ({}))
const inflight = new Map<string, Promise<Named>>()
const targetOf = (sessionId?: string) => (sessionId ? targetForSession(sessionId) : focusTarget())
/** 带上账号:同一台引擎换了账号,同一个名字可能对着另一个模型。 */
const namedKey = (sessionId: string | undefined, name: string): string => `${targetOf(sessionId).key}|${useApp.getState().authInfo?.accountId || ''}|${name}`
function askEngine(sessionId: string | undefined, name: string): Promise<Named> {
  const key = namedKey(sessionId, name)
  let p = inflight.get(key)
  if (!p) {
    p = resolveModelName(targetOf(sessionId), name).catch(() => null).then((r) => {
      inflight.delete(key)
      // 确认过的不被一次失败的重读冲掉
      if (r || !useNamed.getState()[key]) useNamed.setState({ [key]: r })
      return useNamed.getState()[key] ?? null
    })
    inflight.set(key, p)
  }
  return p
}

/** ultra:那边开着 Ultra(药丸写 Max)。没人点名思考档时不带档位,让新会话把 Ultra 整个接过去。 */
export interface TaskBase { modelId: string; thinking?: ThinkingLevel; ultra?: boolean }
/** 没人指定时用的:卡所在会话的模型与思考档(同输入框那颗,会话没存过就看它的 Agent);收件箱 = 新会话的默认。 */
export function baseOf(s: App, sessionId?: string): TaskBase {
  if (!sessionId) {
    const d = stickyDefaults(s.desktopConfig, true, s.sessionMode === 'chat' ? 'chat' : undefined, s.defaultAgentSlug)
    return { modelId: newChatModelId({ ...s, newChatModel: null }) || '', thinking: d.ultra ? 'max' : d.thinkingLevel, ultra: !!d.ultra }
  }
  const session = s.sessions.find((x) => x.id === sessionId) || s.archivedSessions.find((x) => x.id === sessionId) || null
  const cfg = s.configBySession[sessionId] || session?.agent_config
  const agent = s.agentDefs.find((a) => a.slug === (cfg?.agentSlug || s.defaultAgentSlug))
  return { modelId: activeChatModelId({ ...s, activeId: sessionId, activeSession: session }), thinking: cfg?.ultra ? 'max' : cfg?.thinkingLevel || agent?.thinkingLevel || undefined, ultra: !!cfg?.ultra }
}

export interface TaskModel {
  modelId: string
  thinking?: ThinkingLevel
  /** 思考档是人或 AI 点名的(不是跟着当前会话 / 默认来的)。 */
  thinkingSet: boolean
  /** 没人点名思考档,而当前会话 / 默认开着 Ultra。 */
  ultra?: boolean
  /** 勾着的是哪一行;null = 用户另挑了一个。 */
  active: 'card' | 'session' | null
  /** AI 写了名字、引擎还没答:此刻药丸写的是原话。 */
  pending: boolean
  /** AI 写的名字没用上的原因(菜单里那一句)。 */
  problem?: ResolvedModelName['reason'] | 'unchecked'
}
/** 纯函数:卡 + 用户改过的 + 引擎认出的 + 当前会话的 → 这张卡用什么。界面和「开始」共用这一份。 */
export function taskModelOf(card: Pick<TaskCard, 'model' | 'thinking'>, pick: TaskPick | undefined, named: Named | undefined, base: TaskBase): TaskModel {
  const set = pick?.thinking ?? card.thinking
  const thought = { thinking: set ?? base.thinking, thinkingSet: !!set, ultra: !set && !!base.ultra }
  const problem = card.model && named !== undefined && !named?.id ? named?.reason ?? 'unchecked' : undefined
  if (pick?.model && 'id' in pick.model) return { modelId: pick.model.id, ...thought, active: null, pending: false }
  const pinned = pick?.model && 'pin' in pick.model ? pick.model.pin : undefined
  if (card.model && pinned !== 'session') {
    if (named?.id) return { modelId: named.id, ...thought, active: 'card', pending: false }
    if (named === undefined) return { modelId: '', ...thought, active: 'card', pending: true }
  }
  return { modelId: base.modelId, ...thought, active: 'session', pending: false, problem }
}

export function useTaskModel(card: TaskCard, key: string, sessionId?: string) {
  const pick = useTaskPicks((s) => s[key])
  const name = card.model
  const named = useNamed((s) => (name ? s[namedKey(sessionId, name)] : undefined))
  const modelsResp = useApp((s) => s.modelsResp)
  const baseModel = useApp((s) => baseOf(s, sessionId).modelId)
  const baseThinking = useApp((s) => baseOf(s, sessionId).thinking)
  // 目录变了(加 / 删了服务商、换账号、重连上)就再问一次:同一个名字这时可能对着另一个模型
  useEffect(() => { if (name) void askEngine(sessionId, name) }, [name, sessionId, modelsResp])
  const base = useMemo(() => ({ modelId: baseModel, thinking: baseThinking }), [baseModel, baseThinking])
  const now = useMemo(() => taskModelOf(card, pick, named, base), [card, pick, named, base])
  return {
    ...now, base, cardModelId: named?.id, cardModelName: named?.name, candidates: named?.candidates,
    pickPin: useCallback((id: string) => setPick(key, { model: { pin: id === 'card' ? 'card' : 'session' } }), [key]),
    pickModel: useCallback((id: string) => setPick(key, { model: { id } }), [key]),
    pickThinking: useCallback((thinking: ThinkingLevel) => setPick(key, { thinking }), [key]),
  }
}

/** 点「开始」那一下定下来的:照药丸上写的发(改动也只认那一刻的,等的时候在分屏另一处改的不算)。changed = 那一刻药丸上还是 AI 写的原话,引擎随后没认出来:先不开始,让用户看见换成了什么。 */
export async function settleTaskModel(card: TaskCard, key: string, sessionId?: string): Promise<TaskModel & { changed?: boolean; candidates?: string[] }> {
  const named = (): Named | undefined => (card.model ? useNamed.getState()[namedKey(sessionId, card.model)] : undefined)
  const pick = useTaskPicks.getState()[key]
  const base = baseOf(useApp.getState(), sessionId)
  const read = (): TaskModel => taskModelOf(card, pick, named(), base)
  const before = read()
  if (!before.pending) return before
  await askEngine(sessionId, card.model!)
  const after = read()
  return after.problem && after.active === 'session' ? { ...after, changed: true, candidates: named()?.candidates } : after
}

/** 这台引擎开子会话时收不收思考档。 */
export const childThinkingOn = (resp: ModelsResponse | null | undefined): boolean => !!resp?.childThinking
