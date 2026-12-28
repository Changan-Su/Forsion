/** 任务卡(```forsion-task)的渲染 + 落点按钮 —— 聊天(EditorialMessage)与收件箱(InboxBody)共用这一份。
 *  卡片本身什么也不做,点了才经 onTask 发消息 / 建 Muse 日程;做成了定格成「已…」(失败保留按钮)。
 *  任务书默认折叠但**必须可展开**:点下去发出的是任务书而不是标题,不能让用户看不见自己在同意什么。 */
import { useContext, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { Activity, ArrowDown, Calendar, Check, ClipboardList, ChevronDown, ChevronRight, Clock, FileText, Globe, MessageCircle, Quote, X, Zap } from 'lucide-react'
import { registerMessages, useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { getMuseTodo } from '../../services/backendService'
import { homeTarget } from '../../services/engine/targets'
import type { MuseTodoEvidence, MuseTodoEvidenceKind, UiMessage } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { splitSuggestions, type TaskCard } from './suggest'
import { ChildSessionsBlock } from './ChildSessions'
import { baseOf, childThinkingOn, settleTaskModel, useTaskModel, type TaskModel } from './taskModel'
import { ModelPill, modelNameById, useModelLockText } from '../../components/ModelPill'
import { groupPickerModels, useModelPickerPreferences } from '../../modelPickerPreferences'
import { selectableChatModels } from '../chatModelCatalog'
import { CardTop, ChoiceDeck, ChoiceRows, type Choice } from '../../components/ChoiceRows'
import { markTaskHandled, refreshCardMarks, taskDoneKey, taskHandled, useTaskHandledVersion, TASK_CARD_TTL_MS, type TaskLanding } from './pendingTasks'
import './chat2.css'
import '../../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)

registerMessages({
  'chat.task.start': { zh: '开始', en: 'Start' },
  'chat.task.startTip': { zh: '开个子会话做，做完把结果送回这里', en: 'Runs in a child session and brings the result back here' },
  'chat.task.newTip': { zh: '在新会话里做', en: 'Runs in a new session' },
  'chat.task.hereTip': { zh: '在这里做，用当前会话的模型 {model}', en: 'Do it here with this chat’s model, {model}' },
  'chat.task.museShort': { zh: '交给 Muse', en: 'Hand to Muse' },
  'chat.task.brief': { zh: '任务书', en: 'Brief' },
  'chat.task.pillTitle': { zh: '新开会话时用的模型', en: 'Model for the new session' },
  'chat.task.pinCard': { zh: 'Tangu 选的', en: 'Picked by Tangu' },
  'chat.task.pinSession': { zh: '跟当前会话', en: 'Same as this chat' },
  'chat.task.pinDefault': { zh: '默认模型', en: 'Default model' },
  'chat.task.modelUnknown': { zh: 'Tangu 写的「{name}」没有对应的模型，已改用{fallback}。', en: 'No model matches “{name}”, which Tangu picked. Using {fallback} instead.' },
  'chat.task.modelAmbiguous': { zh: 'Tangu 写的「{name}」对得上好几个模型（{list}），已改用{fallback}。', en: '“{name}”, which Tangu picked, matches several models ({list}). Using {fallback} instead.' },
  'chat.task.modelUnchecked': { zh: '没能确认 Tangu 写的「{name}」是哪个模型，已改用{fallback}。', en: 'Couldn’t check which model “{name}”, picked by Tangu, refers to. Using {fallback} instead.' },
  'chat.task.fallbackSession': { zh: '当前会话的模型', en: 'this chat’s model' },
  'chat.task.fallbackDefault': { zh: '默认模型', en: 'the default model' },
  'chat.task.modelChanged': { zh: '还没开始：{why}确认后再点一次。', en: 'Not started yet. {why} Click again to confirm.' },
  'chat.task.modelSwapped': { zh: '没能用上 {want}，这次用的是 {got}', en: 'Couldn’t use {want}. This run uses {got}' },
  'chat.task.askNew': { zh: '新会话', en: 'New session' },
  'chat.task.askTag': { zh: '等你选', en: 'Your call' },
  'chat.task.askNote': { zh: '你选之前什么都不会开始。', en: 'Nothing starts until you choose.' },
  'chat.task.valid': { zh: '7 天内有效', en: 'Valid for 7 days' },
  'chat.task.expired': { zh: '已过期 · 7 天没开始。要做就跟我说一声，我重新写一张。', en: 'Expired · not started within 7 days. Ask me and I’ll write a fresh one.' },
  'chat.task.withdrawn': { zh: '已撤回', en: 'Withdrawn' },
  'chat.task.childFail': { zh: '子会话没开起来：{e}', en: 'Couldn’t start the child session: {e}' },
  'chat.task.inDeck': { zh: '{n} 张任务卡 · 在对话最下面', en: '{n} task cards · at the end of the chat' },
  'chat.task.inDeck1': { zh: '任务卡「{title}」· 在对话最下面', en: 'Task card “{title}” · at the end of the chat' },
  'chat.task.traceDone': { zh: '任务卡「{title}」· {state}', en: 'Task card “{title}” · {state}' },
  'chat.task.redo': { zh: '要做就跟我说一声', en: 'Ask me to write a fresh one' },
  'chat.task.expiredShort': { zh: '已过期 · 7 天没开始', en: 'Expired · not started within 7 days' },
  'chat.task.todoHandled': { zh: '已处理', en: 'Handled' },
  'chat.task.todoGone': { zh: '已不存在', en: 'No longer exists' },
  'chat.task.todoReadFail': { zh: '状态读取失败', en: 'Couldn’t load its status' },
  'chat.task.evidence': { zh: '依据 · {n} 条', en: 'Evidence · {n}' },
})

export { TASK_CARD_TTL_MS, type TaskLanding }

/** 已处理的任务卡记在 pendingTasks(落 localStorage,按会话 + 内容哈希):切走再切回、重启之后,卡片都不能又长出按钮 ——
 *  那是第二次建同一条日程的入口。从卡开出的子会话也记在那里:卡原地变成子会话行。
 *  进行中的卡(模块级):同一会话分屏 / 新标签挂了两份视图(或卡片堆里一张、流里一张)时,一处点了另一处也必须拒绝,药丸也一起锁住 —— busy 是组件私有状态挡不住。 */
const useTaskInFlight = create<Record<string, true | undefined>>(() => ({}))
const setInFlight = (key: string, on: boolean): void => useTaskInFlight.setState({ [key]: on || undefined })
function hashStr(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}
export function taskCardKey(ownerId: string, index: number, c: TaskCard): string {
  return `${ownerId}:${index}:${hashStr(`${c.title}|${c.prompt}`)}`
}
/** 用户在药丸上改过什么按这个键记:标题和任务书相同、只有模型 / 思考档不同的两张卡各记各的。 */
export const taskPickKey = (ownerId: string, index: number, c: TaskCard): string => `${taskCardKey(ownerId, index, c)}|${c.model || ''}|${c.thinking || ''}`

/** 一条消息里的撤回标记(`withdraw: <id>`):按消息对象缓存 —— 消息不可变,没变的消息不重扫;流式中的那条不算(还没写完)。 */
const withdrawCache = new WeakMap<UiMessage, string[]>()
function withdrawalsOf(m: UiMessage): string[] {
  if (m.role !== 'assistant' || m.status === 'streaming' || !m.content.includes('withdraw')) return []
  let hit = withdrawCache.get(m)
  if (!hit) {
    hit = splitSuggestions(m.content).tasks.filter((c) => c.withdraw).map((c) => `${c.withdraw}\u0000${c.reason || ''}`)
    withdrawCache.set(m, hit)
  }
  return hit
}
const withdrawnIn = (sessionId: string | undefined, id: string | undefined): boolean =>
  !!sessionId && !!id && (useApp.getState().messagesBySession[sessionId] || []).some((m) => withdrawalsOf(m).some((x) => x.startsWith(`${id}\u0000`)))
/** 同会话里被撤回的卡:id → 理由。选择器回一个串(没变就不重渲染)。 */
function useWithdrawn(sessionId?: string): Map<string, string> {
  const sig = useApp((s) => (sessionId ? (s.messagesBySession[sessionId] || []).flatMap(withdrawalsOf).join('\u0001') : ''))
  return new Map(sig ? sig.split('\u0001').map((x) => x.split('\u0000') as [string, string]) : [])
}

/** Muse TODO 卡按待办的真状态(按 id 现拉)决定给不给按钮:确认 pending 才给;还在查 / 读失败 / 已不存在 / 已处理都不给
 *  —— 否则一张旧卡(应用重启后模块级记录没了)能把已交给 Muse 的待办改成忽略、或再发一遍(Codex 09-11 P1)。
 *  收件箱里 Muse 的信与 Muse 私聊里它提的待办(10-18 方案 B)共用。没有 todo 卡 → status 为 undefined(TaskCards 不锁)。 */
/** 各处按 id 读到的 Muse 待办真状态(流里那行、卡片堆里那张、收件箱):卡片堆按它收不收这张卡 —— 谁读到新状态,
 *  卡片堆跟着进出(重试、换到这张卡时的重读、在别处处理掉)。按钮给不给仍按各自那一代的结果(见下),不读这份。 */
export const useMuseTodoSeen = create<Record<string, string>>(() => ({}))
const todoInflight = new Map<string, Promise<string>>()
/** Muse 待办的依据(借鉴 dsh-superagent 第 2 条,11-20):和状态同一次按 id 读到,只记在这里 —— 卡片画的「依据 · N 条」
 *  只认引擎库里那一列,不从信件正文 / forsion-task 围栏里解析(那是模型写的,冒充得了)。没有依据的老待办不记,卡上不画这一行。 */
export const useMuseTodoEvidence = create<Record<string, MuseTodoEvidence[]>>(() => ({}))
/** 读一条待办的状态并记进 useMuseTodoSeen(依据记进 useMuseTodoEvidence);同一 id 并发只发一次。 */
export function fetchMuseTodoStatus(id: string): Promise<string> {
  let p = todoInflight.get(id)
  if (!p) {
    p = getMuseTodo(homeTarget(), id)
      .then((t): string => {
        if (Array.isArray(t.evidence) && t.evidence.length) useMuseTodoEvidence.setState({ [id]: t.evidence })
        return t.status
      }, (e: any): string => (e?.code === 'todo_not_found' ? 'missing' : 'error'))
      .then((st) => { todoInflight.delete(id); useMuseTodoSeen.setState({ [id]: st }); return st })
    todoInflight.set(id, p)
  }
  return p
}

export function useMuseTodoStatus(ownerId: string, tasks: TaskCard[]): { status: Record<string, string> | undefined; retry: () => void } {
  const cfg = useApp((s) => s.cfg)
  const todoKey = tasks.map((c) => c.todo || '').filter(Boolean).join(',')
  const [tick, setTick] = useState(0)
  // 结果按「归属 + 这组 id + 第几次拉」分代:换信 / 重拉的第一帧就当「还在查」,不会先闪出上一代的 pending 按钮。
  const gen = `${ownerId}|${todoKey}|${tick}`
  const [res, setRes] = useState<{ gen: string; map: Record<string, string> }>({ gen: '', map: {} })
  useEffect(() => {
    if (!todoKey) return
    let alive = true
    for (const id of todoKey.split(',')) {
      void fetchMuseTodoStatus(id).then((st) => { if (alive) setRes((p) => ({ gen, map: { ...(p.gen === gen ? p.map : {}), [id]: st } })) })
    }
    return () => { alive = false }
  }, [cfg, gen, todoKey])
  return { status: todoKey ? (res.gen === gen ? res.map : {}) : undefined, retry: () => setTick((n) => n + 1) }
}

const EVIDENCE_ICON: Record<MuseTodoEvidenceKind, typeof Quote> = {
  chat: MessageCircle, file: FileText, calendar: Calendar, activity: Activity, rule: Zap, web: Globe, other: Quote,
}
/** 卡上展开的依据:图标按 kind(认不出的落引用号),来源灰、短摘正文色,都按纯文本画。 */
function EvidenceList({ items }: { items: MuseTodoEvidence[] }) {
  return (
    <ul className="t2-taskcard-evidence" data-motion="enter">
      {items.map((e, i) => {
        const Icon = EVIDENCE_ICON[e.kind] || Quote
        return (
          <li key={i} data-evidence-kind={e.kind}>
            <Icon size={13} aria-hidden="true" />
            <span><span className="t2-taskcard-evsrc">{e.source}</span>{e.quote}</span>
          </li>
        )
      })}
    </ul>
  )
}

export function doneTextOf(done: TaskLanding | undefined, c: TaskCard): string {
  return done === 'here' ? 'chat.task.doneHere' : done === 'new' || done === 'child' ? 'chat.task.doneNew' : done === 'muse' ? (c.todo ? 'chat.task.doneMuseDo' : 'chat.task.doneMuse') : 'chat.task.doneIgnore'
}

/** 写卡那条回答下面:卡本身进了对话末尾的卡片堆(方案「待确认卡片」B),这里只留一行 —— 还在等你选的并成一行
 *  「N 张任务卡 · 在对话最下面」(点了滚过去),处理过 / 撤回 / 过期的各一行结局;从卡开出的子会话照旧原地变成子会话行。
 *  Muse 提的待办(todo 卡)按引擎里的真状态(todoStatus,MuseTodoTraces 传入):还 pending 才算在卡片堆里,还在查的先不画。 */
export function TaskTraces({ tasks, ownerId, sessionId, createdAt, onJump, todoStatus, onTodoRetry }: {
  tasks: TaskCard[]
  ownerId: string
  sessionId: string
  createdAt?: number
  /** 滚到对话末尾的卡片堆。 */
  onJump?: () => void
  todoStatus?: Record<string, string>
  onTodoRetry?: () => void
}) {
  const { t } = useI18n()
  const withdrawn = useWithdrawn(sessionId)
  useTaskHandledVersion()
  const expired = !!createdAt && Date.now() - createdAt > TASK_CARD_TTL_MS
  const rows: React.ReactNode[] = []
  const pending: TaskCard[] = []
  const line = (key: string, icon: React.ReactNode, text: string, state: string): React.ReactNode => (
    <div key={key} className="t2-dim t2-tasktrace" data-task-trace={state}>{icon}<span>{text}</span></div>
  )
  tasks.forEach((c, i) => {
    if (c.withdraw) return
    const key = taskCardKey(ownerId, i, c)
    const rec = taskHandled(taskDoneKey(sessionId, c))
    if (rec?.landing === 'child' && rec.childId) rows.push(<ChildSessionsBlock key={key} parentId={sessionId} ids={[rec.childId]} />)
    else if (rec) rows.push(line(key, <Check size={13} />, t('chat.task.traceDone', { title: c.title, state: t(doneTextOf(rec.landing, c)) }), rec.landing))
    else if (c.id && withdrawn.has(c.id)) rows.push(line(key, <X size={13} />, t('chat.task.traceDone', { title: c.title, state: `${t('chat.task.withdrawn')}${withdrawn.get(c.id) ? ` · ${withdrawn.get(c.id)}` : ''}` }), 'withdrawn'))
    else if (expired) rows.push(line(key, <Clock size={13} />, `${t('chat.task.traceDone', { title: c.title, state: t('chat.task.expiredShort') })} · ${t('chat.task.redo')}`, 'expired'))
    else if (c.todo && todoStatus) {
      const st = todoStatus[c.todo]
      if (st === 'pending') pending.push(c)
      else if (st === 'injected') rows.push(line(key, <Check size={13} />, t('chat.task.traceDone', { title: c.title, state: t('chat.task.doneMuseDo') }), 'muse'))
      else if (st === 'missing') rows.push(line(key, <X size={13} />, t('chat.task.traceDone', { title: c.title, state: t('chat.task.todoGone') }), 'missing'))
      else if (st === 'error') rows.push(
        <div key={key} className="t2-dim t2-tasktrace" data-task-trace="error">
          <X size={13} /><span>{t('chat.task.traceDone', { title: c.title, state: t('chat.task.todoReadFail') })}</span>
          {onTodoRetry && <button type="button" className="t2-taskcard-toggle" onClick={onTodoRetry}>{t('inbox.approval.retry')}</button>}
        </div>,
      )
      else if (st) rows.push(line(key, <Check size={13} />, t('chat.task.traceDone', { title: c.title, state: t('chat.task.todoHandled') }), 'handled'))
    }
    else pending.push(c)
  })
  if (pending.length) {
    rows.unshift(
      <button key="pending" type="button" className="t2-dim t2-tasktrace t2-tasktrace-jump" data-task-trace="pending" onClick={onJump}>
        <ClipboardList size={13} />
        <span>{pending.length === 1 ? t('chat.task.inDeck1', { title: pending[0].title }) : t('chat.task.inDeck', { n: pending.length })}</span>
        <ArrowDown size={12} />
      </button>,
    )
  }
  return rows.length ? <div className="t2-tasks t2-tasks--trace">{rows}</div> : null
}

/** 任务卡顶行「为什么问你」那半句:先问卡 = 等你选;有写卡时间 = 7 天内有效。 */
export function taskCardWhy(c: TaskCard, createdAt: number | undefined, t: (k: string) => string): string {
  return c.ask ? t('chat.task.askTag') : createdAt ? t('chat.task.valid') : ''
}

/** 焦点停在药丸 / 「任务书」/ ✕ 上时,数字键和 Esc 照样归那排按钮(用键盘选完模型,焦点会回到药丸上)。菜单开着、在输入框里不管。 */
function toChoices(e: React.KeyboardEvent<HTMLElement>): void {
  const from = e.target as HTMLElement
  if (!/^([1-9]|Escape)$/.test(e.key) || e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing) return
  if (from.closest('.cr') || !from.matches('.t2-taskcard-toggle, [data-task-landing], .model-pill-btn[aria-expanded="false"]')) return
  const cr = e.currentTarget.querySelector<HTMLElement>('.cr')
  if (!cr) return
  e.preventDefault()
  cr.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, bubbles: true, cancelable: true }))
}

/** 卡上那颗药丸为什么没写 AI 点名的那个模型。没有问题 = 空串。 */
function modelProblemText(m: Pick<TaskModel, 'problem'>, name: string | undefined, candidates: string[] | undefined, hasSession: boolean, t: (k: string, v?: Record<string, unknown>) => string): string {
  if (!m.problem || !name) return ''
  const fallback = t(hasSession ? 'chat.task.fallbackSession' : 'chat.task.fallbackDefault')
  return m.problem === 'ambiguous' ? t('chat.task.modelAmbiguous', { name, fallback, list: (candidates || []).join(' / ') })
    : t(m.problem === 'unknown' ? 'chat.task.modelUnknown' : 'chat.task.modelUnchecked', { name, fallback })
}

/** 底行左边那颗模型药丸:和输入框同一个控件、同一份菜单,只管「开始 / 新会话」。改的只算这一张卡(taskModel.ts)。 */
function TaskModelPill({ card, pickKey, sessionId, withThinking, aside, disabled }: { card: TaskCard; pickKey: string; sessionId?: string; withThinking: boolean; aside: boolean; disabled: boolean }) {
  const { t } = useI18n()
  const m = useTaskModel(card, pickKey, sessionId)
  const resp = useApp((s) => s.modelsResp)
  const prefs = useModelPickerPreferences()
  const groups = useMemo(() => groupPickerModels(selectableChatModels(resp?.models || []), prefs).map((g) => ({
    key: g.key, label: g.provider, source: g.source, options: g.models.map((x) => ({ ...x, description: `${x.provider} · ${x.id}` })),
  })), [resp, prefs])
  return (
    <span className={`t2-taskcard-model${aside ? ' is-aside' : ''}`} data-task-model={m.modelId} data-task-thinking={withThinking ? m.thinking || '' : undefined}>
      <ModelPill
        menuPortal scopeKey={pickKey} title={t('chat.task.pillTitle')} disabled={disabled}
        modelId={m.modelId || undefined} groups={groups} modelsResponse={resp} onSelect={m.pickModel}
        emptyLabel={m.pending ? card.model : m.active === 'card' ? m.cardModelName : undefined}
        thinkingLevel={m.thinking} onThinkingChange={withThinking ? (lv) => m.pickThinking(lv) : undefined}
        pins={{
          rows: [
            ...(m.cardModelId ? [{ id: 'card', modelId: m.cardModelId, note: t('chat.task.pinCard') }] : []),
            ...(m.base.modelId ? [{ id: 'session', modelId: m.base.modelId, note: t(sessionId ? 'chat.task.pinSession' : 'chat.task.pinDefault') }] : []),
          ],
          active: m.active, hint: modelProblemText(m, card.model, m.candidates, !!sessionId, t as never) || undefined, onPick: m.pickPin,
        }}
      />
    </span>
  )
}

export function TaskCards({ tasks, ownerId, onTask, noHere = false, todoStatus, onTodoRetry, sessionId, createdAt }: {
  tasks: TaskCard[]
  /** 卡片归属(消息 id):定格记录按它 + 卡序 + 内容哈希索引。 */
  ownerId: string
  /** 返回 false = 没做成(卡片保留按钮);其余(true / void)= 做成,卡片定格;{ childId } = 开出了子会话,卡原地变成子会话行。 */
  onTask?: (card: TaskCard, landing: TaskLanding) => boolean | void | { childId: string } | Promise<boolean | void | { childId: string }>
  /** 卡所在的会话(聊天):「开个子会话」挂在它下面,撤回标记也在它的消息里找。收件箱不传。 */
  sessionId?: string
  /** 写卡那条消息的时间(ms):超过 7 天的卡定格成「已过期」。不传不过期。 */
  createdAt?: number
  /** 收件箱没有当前会话:不给「在此执行」。 */
  noHere?: boolean
  /** Muse TODO 的真状态(id → status | 'missing' | 'error',收件箱按 id 现拉;缺键 = 还在查)。传了它,todo 卡只在确认 pending 后给按钮。 */
  todoStatus?: Record<string, string>
  /** 待办状态读取失败时的「重试」。 */
  onTodoRetry?: () => void
}) {
  const { t } = useI18n()
  const deck = useContext(ChoiceDeck)
  // 任务卡各自一次性:做成了才定格成「已…」(失败保留按钮),busy 期间按钮禁用 —— 防双击把同一任务书发两遍 / 建两条日程。
  const [taskDone, setTaskDone] = useState<Record<string, TaskLanding>>({})
  const [taskBusy, setTaskBusy] = useState<string | null>(null)
  const [taskOpen, setTaskOpen] = useState<Record<string, boolean>>({})
  const [evOpen, setEvOpen] = useState<Record<string, boolean>>({})
  const [pointed, setPointed] = useState<string | null>(null) // 鼠标停在 / 焦点在哪颗按钮上:`卡 key|落点`
  const childThinking = useApp((s) => childThinkingOn(s.modelsResp))
  const lock = useModelLockText()
  // 「在这里做」用的模型,写在它的提示里;外部引擎的会话用引擎自己的,不写
  const hereModel = useApp((s) => {
    if (!sessionId || (s.configBySession[sessionId] || s.sessions.find((x) => x.id === sessionId)?.agent_config)?.engineId) return ''
    const { modelId } = baseOf(s, sessionId)
    return modelId ? modelNameById(modelId, s.modelsResp?.models, s.tr) : ''
  })
  const evidenceById = useMuseTodoEvidence()
  const inFlight = useTaskInFlight()
  const withdrawn = useWithdrawn(sessionId)
  useTaskHandledVersion() // 另一处(卡片堆 / 分屏)处理了同一张,这里跟着定格
  // 能开子会话:本机引擎在场 + 这条会话自己不是子会话(子会话 / @项目派遣出的会话不能再开;分支能开)。否则回落「新会话」。
  const isChild = useApp((s) => { const x = sessionId ? s.sessions.find((y) => y.id === sessionId) : undefined; return !!x?.parent_session_id && !x.fork_message_id })
  const [, rerender] = useState(0)
  if (!tasks.some((c) => !c.withdraw)) return null
  const expired = !!createdAt && Date.now() - createdAt > TASK_CARD_TTL_MS
  return (
    <div className="t2-tasks">
      {tasks.map((c, i) => {
        if (c.withdraw) return null
        const key = taskCardKey(ownerId, i, c)
        const doneKey = taskDoneKey(sessionId || ownerId, c)
        const pickKey = taskPickKey(ownerId, i, c)
        const rec = taskHandled(doneKey)
        const done = taskDone[key] ?? rec?.landing
        const childId = rec?.childId
        // 开出了子会话:卡原地变成子会话行(同开出子会话那条回答下面的块)
        if (done === 'child' && childId && sessionId) return <ChildSessionsBlock key={key} parentId={sessionId} ids={[childId]} />
        const gone = !done && c.id && withdrawn.has(c.id) ? 'withdrawn' : !done && expired ? 'expired' : null
        // Muse TODO 卡只在确认 pending 后给按钮:还在查 / 读失败 / 已不存在 / 已在别处处理 —— 一律不给(Codex 09-11 P1)。
        const todoState = !done && c.todo && todoStatus ? (todoStatus[c.todo] ?? 'checking') : 'pending'
        const locked = todoState !== 'pending'
        const busy = taskBusy === key || !!inFlight[doneKey]
        const open = !!taskOpen[key]
        // 依据只给走了真状态读取的 Muse 待办卡(todoStatus 在 = MuseTodoCards / 收件箱):库里那一列,缺省收起
        const evidence = c.todo && todoStatus ? evidenceById[c.todo] : undefined
        const evShown = !!evOpen[key]
        // Muse 落点只在本地引擎在场时给(Web/移动端没有 /agent/special 端点,按钮只会失败)。
        const museOk = !!window.tangu?.backendStatus
        const pick = async (landing: TaskLanding): Promise<void> => {
          if (busy || done || locked || useTaskInFlight.getState()[doneKey] || taskHandled(doneKey)) return
          const stale = (): boolean => (!!createdAt && Date.now() - createdAt > TASK_CARD_TTL_MS) || withdrawnIn(sessionId, c.id)
          if (stale()) { rerender((n) => n + 1); return } // 挂着跨过 7 天:点的这一下定格成已过期
          setInFlight(doneKey, true)
          setTaskBusy(key)
          const release = (): void => { setInFlight(doneKey, false); setTaskBusy((b) => (b === key ? null : b)) }
          // 「开始 / 新会话」照药丸上写的发(具体模型 id,不是 AI 写的原串);其余落点不看药丸
          let run = c
          if (landing === 'child' || landing === 'new') {
            const app = useApp.getState()
            const m = await settleTaskModel(c, pickKey, sessionId)
            const nameOf = (id: string): string => modelNameById(id, app.modelsResp?.models, app.tr)
            if (m.changed) { release(); app.toast(t('chat.task.modelChanged', { why: modelProblemText(m, c.model, m.candidates, !!sessionId, t as never) }), true); return }
            const info = app.modelsResp?.models.find((x) => x.id === m.modelId)
            if (info && lock.isLocked(info)) { release(); app.toast(lock.lockTipText({ name: nameOf(m.modelId), multiplier: info.multiplier }), true); return }
            // 当前会话 / 默认开着 Ultra、又没人点名思考档:不带档位,新会话自己把 Ultra 接过去
            const thinking = m.ultra ? undefined : m.thinking
            run = { ...c, model: m.modelId || undefined, thinking: landing === 'new' || childThinking ? thinking : undefined }
          }
          // 另一端(手机 / 网页 / 连过来的电脑)可能刚处理过这张:执行前跟引擎再对一下(最多等 1.5s,等不到照旧执行)
          if (sessionId) {
            await refreshCardMarks(sessionId)
            if (taskHandled(doneKey)) { release(); return }
          }
          if (stale()) { release(); rerender((n) => n + 1); return } // 等上面几步的时候被撤回 / 过期了
          let ok = false
          let child: string | undefined
          try {
            // 没有执行入口(如画布视图)= 什么也没做:不能记成「已处理」(现在这条记录会同步到别的端,卡在那边也会消失)
            const r = onTask ? await onTask(run, landing) : false
            ok = r !== false
            if (r && typeof r === 'object') child = r.childId
          } catch { ok = false }
          release()
          if (ok) { markTaskHandled(doneKey, landing, child, sessionId); setTaskDone((p) => ({ ...p, [key]: landing })) }
        }
        // 落点是一排按钮:第一项 = 实心、最右、数字键 1;键盘和冷却规则同编号行(ChoiceRows)
        const btn = (landing: TaskLanding, label: string, title?: string): Choice => ({ id: landing, label, title, onPick: () => void pick(landing), attrs: { 'data-task-landing': landing } })
        // Muse 当主按钮:追踪卡(track),以及 Muse 自己提的 TODO 卡(todo:「交给 Muse 执行」= 批准它去做,见 taskLanding)。
        const musePrimary = !!(c.track || c.todo) && museOk
        // 聊天里能开子会话:主按钮「开始」= 开个子会话(做完送回这里),其次「在这里做」;开不了(收件箱 / 子会话里 / 没有本机引擎):
        // 「在这里做」+「新会话」(收件箱主按钮顺延给后者)。先问卡(ask)只有「新会话 / 在这里做」,也没有 ✕(那件事是用户点名要做的,只问在哪做)。
        // Muse 私聊里它提的待办(todo 卡)按收件箱那张的落点:交给 Muse / 在这里做 / 新会话 / 忽略,不开子会话。
        const canChild = !noHere && !!sessionId && museOk && !isChild && !c.todo
        const child = canChild ? btn('child', t(c.ask ? 'chat.task.askNew' : 'chat.task.start'), t('chat.task.startTip')) : null
        const here = noHere ? null : btn('here', t('chat.task.here'), hereModel ? t('chat.task.hereTip', { model: hereModel }) : undefined)
        const fresh = canChild ? null : btn('new', t('chat.task.askNew'), t('chat.task.newTip'))
        const muse = museOk && !c.ask ? btn('muse', t('chat.task.museShort'), t(c.todo ? 'chat.task.museDo' : 'chat.task.muse')) : null
        const doneText = doneTextOf(done, c)
        const active = !!onTask && !gone && !done && !locked
        const choices = (c.ask ? [child ?? fresh, here] : musePrimary ? [muse, child, here, fresh] : [child, here, fresh, muse])
          .filter((x): x is Choice => !!x).map((x, n) => (n ? x : { ...x, primary: true }))
        const over = pointed?.startsWith(`${key}|`) ? pointed.slice(key.length + 1) : null
        // ✕ = 忽略(记成处理过,别的端也消失;想晚点再说按 Esc)。卡片堆里画在翻页旁边,卡片堆外画在卡顶
        const close = active && !c.ask ? (
          <button type="button" className="t2c-apv-nav t2-taskcard-x" data-task-landing="ignore" title={t('chat.task.ignore')} aria-label={t('chat.task.ignore')}
            disabled={busy || deck.busy} onKeyDown={(e) => { if (e.repeat) e.preventDefault() }} onClick={() => { if (deck.armed && !deck.busy) void pick('ignore') }}><X size={14} /></button>
        ) : null
        return (
          <div key={key} className={`t2-taskcard${done || locked || gone ? ' done' : ''}${busy ? ' busy' : ''}`} data-task-state={gone || done || (c.ask ? 'ask' : 'open')} onKeyDown={toChoices}>
            {/* 卡顶「任务卡 · 等你选 / 7 天内有效」:卡片堆里由托盘画(taskCardWhy),卡片堆外卡自己画 */}
            {!deck.inDeck && <CardTop kind={t('deck.kind.task')} why={!done && !gone && !locked ? taskCardWhy(c, createdAt, t) : ''}>{close}</CardTop>}
            {deck.inDeck && deck.corner && close && createPortal(close, deck.corner)}
            <div className="t2-taskcard-head cr-q">
              <b>{c.title}</b>
              {c.track && <span className="t2-taskcard-tag">{t('chat.task.trackTag')}</span>}
            </div>
            <div className="t2-taskcard-tldr">
              {c.tldr && <span>{c.tldr}</span>}
              <button type="button" className="t2-taskcard-toggle t2-taskcard-brief" onClick={() => setTaskOpen((p) => ({ ...p, [key]: !open }))} aria-expanded={open} title={t(open ? 'chat.task.hidePrompt' : 'chat.task.showPrompt')}>
                {t('chat.task.brief')}{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
            </div>
            {open && <pre className="t2-taskcard-prompt" data-motion="enter">{c.brief ?? c.prompt}</pre>}
            {evidence?.length ? (
              <>
                <button className="t2-taskcard-toggle" data-evidence-toggle="" onClick={() => setEvOpen((p) => ({ ...p, [key]: !evShown }))} aria-expanded={evShown}>
                  {evShown ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {t('chat.task.evidence', { n: evidence.length })}
                </button>
                {evShown && <EvidenceList items={evidence} />}
              </>
            ) : null}
            {gone
              ? <div className="t2-taskcard-done">{gone === 'expired' ? t('chat.task.expired') : `${t('chat.task.withdrawn')}${withdrawn.get(c.id!) ? ` · ${withdrawn.get(c.id!)}` : ''}`}</div>
              : done
              ? <div className="t2-taskcard-done">{t(doneText)}</div>
              : locked
                ? (
                  <div className="t2-taskcard-done">
                    {t(todoState === 'checking' ? 'chat.task.todoChecking' : todoState === 'error' ? 'chat.task.todoCheckFail' : todoState === 'missing' ? 'chat.task.todoMissing' : 'chat.task.doneTodo')}
                    {todoState === 'error' && onTodoRetry && <> <button className="t2-taskcard-toggle" onClick={onTodoRetry}>{t('inbox.approval.retry')}</button></>}
                  </div>
                )
                // 没有执行入口(画布视图)就不摆按钮:摆了点下去什么也不做(只读的卡,要处理回对话里)
                : !onTask ? null : (
                <>
                <div className="t2-taskcard-foot">
                  <TaskModelPill card={c} pickKey={pickKey} sessionId={sessionId} withThinking={!canChild || childThinking} aside={over === 'here' || over === 'muse'} disabled={busy} />
                  <ChoiceRows variant="bar" className="t2-taskcard-choices" busy={busy} choices={choices} onPoint={(id) => setPointed(id && `${key}|${id}`)} />
                </div>
                {c.ask && <div className="t2-taskcard-note">{t('chat.task.askNote')}</div>}
                </>
              )}
          </div>
        )
      })}
    </div>
  )
}
