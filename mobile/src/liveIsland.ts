/**
 * 安卓灵动岛(2026-09-18):agent 在跑时,把「在干什么 / 等你批准 / 跑完了」贴到各家的岛上。
 * 原生那半(Android 16 Live Updates + 保活前台服务)在 LiveIslandPlugin.java / LiveIslandService.java,
 * 此处只管:从 store 派生岛的内容(liveIslandDerive.ts)→ 变了才发原生;点岛 → 插件的 openSession 事件 → 打开会话。
 *
 * 收尾口径对齐桌面的 run 结束提醒(notificationWiring):正看着这个会话就悄悄撤掉,不在看才留一条「已完成」。
 * ponytail: 岛只有一个位置 —— 多个会话并发时,先跑完的那个不单独报完成,等全部跑完才报最后显示的那个;
 *   真要逐个报,给每个会话一条独立的完成通知(另开 id)即可。
 *
 * 系统通知(2026-10-05)也从这里出,两件事:
 *  - 岛上显示的是待批审批时,通知带「拒绝 / 允许」;点了 → 插件的 answer 事件 → 与审批卡同一个 decideApproval。
 *    放哪个按钮、点下去认不认,都由 liveIslandDerive.shadeAsk 一处判。
 *  - 应用内通知(收件箱 / 同步 / 提醒…)在 App 退到后台时跟发一条系统通知:`window.tangu.notify`,同桌面那座桥。
 * 都只在进程活着时有:刚退后台的那一阵,或有 agent 在跑(前台服务保活)。进程被系统收走之后的推送要服务器来发,不在这里。
 *
 * iOS 走同一份接线(LiveIslandPlugin.swift 是同名插件):岛 = 实时活动,按钮和「已完成」= 本地通知。iOS 没有保活,退到后台约半分钟
 * 应用就停了,之后的变化都报不出来;实时活动到点改显示 `staleText`。
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { useWorkspace } from '@lcl/engine'
import { useApp } from '@/stores/appStore'
import { registerMessages, translate } from '@/i18n'
import { openSession } from '@/sessionNav'
import { dropStartupLanding } from '@/userSpaces'
import { fmtElapsed } from '../../tangu-agent/src/contracts/sessionStatus'
import { deriveIsland, lastAssistant, postNotice, shadeAnswer, type IslandState, type NoticeResult } from './liveIslandDerive'

/** 通知按钮送回来的一次作答(原生从按钮的意图里原样取出,全是不可信的串)。 */
type ShadeAnswer = Partial<Record<'sessionId' | 'messageId' | 'approvalId' | 'action', string>>
interface LiveIslandPlugin {
  show(o: IslandState & { channelName: string; sub?: string; done?: boolean; quiet?: boolean; allowLabel?: string; denyLabel?: string; staleText?: string; outcome?: 'done' | 'failed' | 'stopped' }): Promise<void>
  /** 一条普通系统通知;App 在前台时原生不贴。tag = 来源,key = dedupeKey(可无):同一来源 + key 只留最新一条(见 noticeRequest)。
   *  回这一条真贴出去了没有(没通知权限、渠道被关、App 在前台、原生出错 → posted: false);老外壳回空。 */
  notice(o: { title: string; text: string; tag: string; key?: string; channelName: string }): Promise<Partial<NoticeResult> | undefined>
  reset(): Promise<void>
  addListener(event: 'openSession', fn: (e: { id: string }) => void): Promise<PluginListenerHandle>
  addListener(event: 'answer', fn: (e: ShadeAnswer) => void): Promise<PluginListenerHandle>
}
const Native = registerPlugin<LiveIslandPlugin>('LiveIsland')

registerMessages({
  'island.channel': { zh: 'Agent 运行状态', en: 'Agent activity' },
  'island.untitled': { zh: '新会话', en: 'New chat' },
  'island.thinking': { zh: '思考中…', en: 'Thinking…' },
  'island.writing': { zh: '正在回复…', en: 'Writing a reply…' },
  'island.tool': { zh: '正在执行 {tool}', en: 'Running {tool}' },
  'island.approval': { zh: '等你批准：{tool}', en: 'Needs your approval: {tool}' },
  'island.inquiry': { zh: '有个问题等你回答', en: 'Waiting for your answer' },
  'island.chipApproval': { zh: '待审批', en: 'Approve' },
  'island.chipInquiry': { zh: '待回答', en: 'Reply' },
  'island.more': { zh: '另有 {n} 个在跑', en: '{n} more running' },
  'island.done': { zh: '已完成', en: 'Done' },
  'island.failed': { zh: '运行出错', en: 'Failed' },
  'island.stopped': { zh: '已停止', en: 'Stopped' },
  'island.stale': { zh: '打开 Forsion 查看', en: 'Open Forsion to view' },
  'island.answerMissed': { zh: '没能从通知上作答，请在会话里处理。', en: 'Couldn’t answer from the notification. Please answer in the chat.' },
  'island.allow': { zh: '允许', en: 'Allow' },
  'island.deny': { zh: '拒绝', en: 'Deny' },
  'island.eventsChannel': { zh: '消息与提醒', en: 'Messages and reminders' },
})

/** runId → 首次看到的时刻。runStats 有真起点就用它(重挂的在飞 run 只能从看到那一刻算)。 */
const firstSeen = new Map<string, number>()
function since(sessionId: string): number {
  const s = useApp.getState()
  const runId = s.runningBySession[sessionId]
  const rs = s.runStatsBySession[sessionId]
  if (rs?.runId === runId) return Math.round(rs.startedAt)
  if (!firstSeen.has(runId)) firstSeen.set(runId, Date.now())
  return firstSeen.get(runId)!
}

let sent = ''
let shown: IslandState | null = null
let timer: number | null = null
let lastFlush = 0

function flush(): void {
  timer = null
  lastFlush = Date.now()
  const s = useApp.getState()
  const next = deriveIsland(s.runningBySession, s.messagesBySession, s.sessions, since, translate)
  const key = JSON.stringify(next)
  if (key === sent) return
  sent = key
  const channelName = translate('island.channel')
  if (next) {
    shown = next
    const sub = next.more ? translate('island.more', { n: next.more }) : undefined
    void Native.show({ ...next, channelName, sub, allowLabel: translate('island.allow'), denyLabel: translate('island.deny'), staleText: translate('island.stale') }).catch(() => { /* 老系统 / 权限受限:静默 */ })
    return
  }
  const prev = shown
  shown = null
  firstSeen.clear()
  if (!prev) return
  const status = lastAssistant(s.messagesBySession[prev.sessionId])?.status
  const quiet = document.visibilityState === 'visible' && s.activeId === prev.sessionId
  // 用时与会话里末条回复下面那行同源(run 结束时冻结的 runStats);对不上岛上那轮 run 就不写,不拿「从看到那一刻起」冒充。
  const rs = s.runStatsBySession[prev.sessionId]
  const took = rs?.finishedAt && Math.round(rs.startedAt) === prev.since ? ` · ${fmtElapsed(rs.finishedAt - rs.startedAt)}` : ''
  const outcome = status === 'error' ? 'failed' : status === 'stopped' ? 'stopped' : 'done'
  const text = translate(`island.${outcome}`) + took
  const { ask: _ask, ...last } = prev
  void Native.show({ ...last, text, chip: '', more: 0, channelName, done: true, quiet, outcome }).catch(() => { /* ignore */ })
}

/** 已经从通知上答过的审批:连点两下只发一次(第二发必然 410,还会把刚批的那张标成「已过期」)。 */
const answered = new Set<string>()

/** 通知上点了「允许 / 拒绝」:认不认由 shadeAnswer 照此刻的 store 判,认了就走审批卡那同一个 decideApproval。回认没认。 */
function answer(e: ShadeAnswer): boolean {
  const s = useApp.getState()
  const sessionId = String(e.sessionId ?? '')
  const hit = shadeAnswer(e, s.messagesBySession[sessionId])
  if (!hit || answered.has(hit.approvalId)) return false
  answered.add(hit.approvalId)
  const retry = (): void => { answered.delete(hit.approvalId) } // 没发出去(断网 / 引擎拒了):岛还停在「等你批准」,让下一次点击重发
  void s.decideApproval(hit.messageId, hit.approvalId, hit.action, undefined, sessionId).then((ok) => { if (!ok) retry() }, retry)
  return true
}

/** 从岛或通知进某个会话。它可能就是把 App 打开的那一下:不作废启动落点,插件装完后页面又被带回启动 Space。 */
function showSession(id: string): void {
  dropStartupLanding()
  whenShellReady(() => openSession(id))
}

/** iOS:按钮会把 App 打开,可能是冷启动,那一刻会话的消息还没读回来。先打开那个会话,消息到了再作答;
 *  半分钟内没等到对得上的那张审批就不答,提示用户在会话里处理:过了很久才补上的「允许」不是用户此刻的意思。 */
const ANSWER_WAIT_MS = 30_000
function answerInApp(e: ShadeAnswer): void {
  if (typeof e.sessionId !== 'string' || !e.sessionId) return
  const { sessionId } = e
  showSession(sessionId)
  whenShellReady(() => {
    if (answer(e)) return
    const off = useApp.subscribe((s, p) => {
      if (s.messagesBySession[sessionId] !== p.messagesBySession[sessionId] && answer(e)) stop()
    })
    const giveUp = window.setTimeout(() => { off(); useApp.getState().toast(translate('island.answerMissed'), true) }, ANSWER_WAIT_MS)
    const stop = (): void => { window.clearTimeout(giveUp); off() }
  })
}

/** 节流:原生每秒至多一发(系统对通知更新限速,超了静默丢 —— 丢的若是最后一发,岛就停在旧状态)。 */
function schedule(): void {
  if (timer !== null) return
  timer = window.setTimeout(flush, Math.max(0, 1000 - (Date.now() - lastFlush)))
}

/** 等单列壳把上次的布局还原完再开会话:早开的话,壳见主区已有 leaf 就跳过还原,用户上次的标签全丢。
 *  标签一摆上,壳还要在同一段代码里落到列表层(landOnEntry),所以推到它之后:当场打开的会话会被列表盖住。 */
export function whenShellReady(fn: () => void): void {
  if (useWorkspace.getState().mainTabs.length) { fn(); return }
  const off = useWorkspace.subscribe((s) => { if (s.mainTabs.length) { off(); window.setTimeout(fn, 0) } })
}

let installed = false
export function installLiveIsland(): void {
  if (installed || !Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('LiveIsland')) return
  installed = true
  // 本 JS 上下文还没贴过任何岛:清掉上一程留下的常驻岛(进程死后残留 / 重载前的前台服务),仍在跑的 run 会重新贴回。
  void Native.reset().catch(() => { /* ignore */ })
  useApp.subscribe((s, p) => {
    if (s.runningBySession === p.runningBySession && s.messagesBySession === p.messagesBySession && s.sessions === p.sessions) return
    if (shown || Object.keys(s.runningBySession).length) schedule()
  })
  void Native.addListener('openSession', ({ id }) => showSession(id))
  void Native.addListener('answer', Capacitor.getPlatform() === 'ios' ? answerInApp : (e) => { answer(e) })
  // 应用内通知的系统通知出口(notificationStore 在页面失焦时调,同桌面的 window.tangu.notify)。
  // 「跑完了」不走这里:手机上由岛报(常驻那条撤掉、换成一条「已完成 · 用时」,正看着的会话在后台跑完也报),再发一条就是重复。
  // 投递结果原样交回(postNotice):没投 / 原生拒绝,页面把那张卡记成还欠着,回到前台时不丢。不在这里吞拒绝。
  const host = window.tangu
  if (host) {
    host.notify = (title, body, meta) => postNotice((req) => Native.notice(req), title, body, meta, translate('island.eventsChannel'))
  }
}
