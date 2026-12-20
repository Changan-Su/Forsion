/**
 * Muse 发进私聊、要用户点的卡(方案 Muse与Agent升级,引擎 services/museCards.ts)。
 * 状态在引擎:按 id 读,点了只传 action,改什么由引擎按 kind 决定 —— 手机走隧道也是同一条路。
 *  - 插件卡是信息,留在那条消息里(同对话里的插件卡组件,多一个「不感兴趣」);
 *  - 其余要点的进对话末尾的卡片堆(10-23 定的规矩),流里原处留一行:待处理指路,处理完是结局。
 */
import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import { AlarmClock, ArrowDown, CircleCheck, CircleX, Eye, Gift, Inbox, MessageCircle, Puzzle, Settings, Sparkles } from 'lucide-react'
import { registerMessages, useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { useAttention } from '../../stores/attentionStore'
import { claimOnEngine, cloudInboxIdFor, decideMuseCard, editMuseSummary, getMuseCard, getMuseStatus, listMuseCards, museMessageFeedback, patchInboxMessage } from '../../services/backendService'
import { currentClientId } from '../../services/agentRunService'
import { peekLetter, useInbox } from '../../stores/inboxStore'
import { setActiveSpace, useWorkspace } from '@lcl/engine'
import { capsForRef } from '../../services/engine/targetCaps'
import { HOME_REF, homeTarget, sameRef, targetForSession } from '../../services/engine/targets'
import type { MuseCardInfo, MuseDismissReason, ToolEvent } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { MUSE_DISMISS_REASONS } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { ReasonPrompt, canShareOriginal, sendOriginal, type ShareConsent } from './FeedbackReasons'
import { MarketPluginCards } from '../../components/MarketPluginCards'
import { useAutomation } from '../../stores/automationStore'
import { canObserve, condText, onlyText } from '../automation/lib'
import { openAutomationRule } from '../tanguPageNav'

registerMessages({
  'museCard.inDeck': { zh: '{title} · 在对话最下面', en: '{title} · at the end of the chat' },
  'museCard.notInterested': { zh: '不感兴趣', en: 'Not interested' },
  'museCard.open': { zh: '去打开', en: 'Open' },
  'museCard.feature': { zh: '功能推荐', en: 'Feature suggestion' },
  'museCard.dismissed': { zh: '不感兴趣，之后不再提', en: 'Not interested. It won’t come up again.' },
  'museCard.opened': { zh: '已打开设置', en: 'Opened in Settings' },
  'museCard.yes': { zh: '好', en: 'Yes' },
  'museCard.later': { zh: '先不用', en: 'Not now' },
  'museCard.ignore': { zh: '这类以后都别管', en: 'Ignore this kind' },
  'museCard.askDefault': { zh: '这类以后帮你直接标已读？', en: 'Mark these as read for you from now on?' },
  'museCard.ask': { zh: '收件箱：这类信怎么办', en: 'Inbox: what to do with these' },
  'museCard.askYes': { zh: '这类以后替你标已读', en: 'These get marked as read for you from now on' },
  'museCard.askLater': { zh: '先不用，还是你自己看', en: 'Not now. You’ll keep reading these yourself.' },
  'museCard.askIgnore': { zh: '这类以后不提醒也不标', en: 'These won’t be flagged or marked from now on' },
  'museCard.list': { zh: '收件箱里要你动手的 {n} 件', en: '{n} inbox items need you' },
  'museCard.expires': { zh: '{date} 过期', en: 'Expires {date}' },
  'museCard.claim': { zh: '领取', en: 'Claim' },
  'museCard.openMail': { zh: '打开', en: 'Open' },
  'museCard.gotIt': { zh: '知道了', en: 'Got it' },
  'museCard.listDone': { zh: '收件箱清单已处理', en: 'Inbox list handled' },
  'museCard.channel': { zh: '连一个通道', en: 'Connect a channel' },
  'museCard.connect': { zh: '去连接', en: 'Connect' },
  'museCard.noThanks': { zh: '不用', en: 'Keep as is' },
  'museCard.channelOpened': { zh: '已打开通道设置', en: 'Opened channel settings' },
  'museCard.failed': { zh: '没处理成：{e}', en: 'Couldn’t do that: {e}' },
  'museCard.change': { zh: '改', en: 'Change' },
  'museCard.cloudTitle': { zh: '调整卜算子的后台设置', en: 'Change Muse background settings' },
  'museCard.proposedBy': { zh: '由 {agent} 提议', en: 'Proposed by {agent}' },
  'museCard.cloudNotice': { zh: '确认后保存偏好。云端按试用范围和后台额度决定是否运行。', en: 'Confirmation saves your preferences. Cloud runs depend on rollout eligibility and background quota.' },
  'museCard.cloudConfirm': { zh: '确认修改', en: 'Confirm changes' },
  'museCard.cloudLocal': { zh: '请在这台电脑上确认修改。', en: 'Confirm on the computer running Muse.' },
  'museCard.cloudChanged': { zh: '账号或设置已变更，本次未修改。请重新提议。', en: 'Account or settings changed. Nothing was saved. Request a new proposal.' },
  'museCard.field.heartbeatMode': { zh: '定时心跳', en: 'Heartbeat' },
  'museCard.field.cacheMode': { zh: '缓存续期', en: 'Cache refresh' },
  'museCard.val.cloud': { zh: '跟随云端', en: 'Follow cloud' },
  'museCard.val.off': { zh: '关闭', en: 'Off' },
  'museCard.val.paused': { zh: '跟随云端（已暂停）', en: 'Follow cloud (paused)' },
  'museCard.settingsDone': { zh: '已改成 {list}', en: 'Changed to {list}' },
  'museCard.settingsKept': { zh: '设置没改', en: 'Settings kept as they were' },
  'museCard.field.heartbeatMinutes': { zh: '心跳间隔', en: 'Heartbeat' },
  'museCard.field.activeHours': { zh: '作息时段', en: 'Active hours' },
  'museCard.field.notify': { zh: '通知方式', en: 'Notifications' },
  'museCard.field.enabled': { zh: '卜算子后台运行', en: 'Run Muse in the background' },
  'museCard.field.mode': { zh: '权限档', en: 'Approval level' },
  'museCard.field.allowedFolders': { zh: '授权目录', en: 'Authorized folders' },
  'museCard.field.modelId': { zh: '后台模型', en: 'Background model' },
  'museCard.field.cacheKeepaliveMinutes': { zh: '手动续期间隔（分钟）', en: 'Manual refresh interval (minutes)' },
  'museCard.field.chatStarters': { zh: '对话开场建议', en: 'Conversation starters' },
  'museCard.field.automationSuggestions': { zh: '自动化建议', en: 'Automation suggestions' },
  'museCard.field.escalateTo': { zh: '复杂任务转交给', en: 'Delegate difficult tasks to' },
  'museCard.field.inboxAutoRead': { zh: '自动标为已读的类别', en: 'Automatically mark as read' },
  'museCard.field.inboxIgnored': { zh: '忽略的收件箱类别', en: 'Ignored inbox categories' },
  'museCard.field.restartWindowHours': { zh: '周期统计窗口（小时）', en: 'Cycle window (hours)' },
  'museCard.field.maxRestartsPerWindow': { zh: '窗口内最多运行周期数', en: 'Cycle limit per window' },
  'museCard.field.maxIterationsPerCycle': { zh: '每周期最多迭代轮数', en: 'Iteration limit per cycle' },
  'museCard.field.maxTodosPerWindow': { zh: '窗口内最多新增待办数', en: 'New task limit per window' },
  'museCard.field.supervisorPollMinutes': { zh: '巡检间隔（分钟）', en: 'Poll interval (minutes)' },
  'museCard.field.maxTokensPerWindow': { zh: '共享 Token 预算（0 表示不限）', en: 'Shared token budget (0 removes the limit)' },
  'museCard.field.tokenBudgetWindowHours': { zh: '共享预算窗口（小时）', en: 'Shared budget window (hours)' },
  'museCard.field.pace': { zh: '自主活动间隔（分钟）', en: 'Autonomous activity interval (minutes)' },
  'museCard.field.cap': { zh: '卜算子 Token 上限（0 跟随总额）', en: 'Muse token cap (0 inherits total)' },
  'museCard.field.autonomy': { zh: '自主活动方式', en: 'Autonomous activity mode' },
  'museCard.field.focus': { zh: '兴趣方向', en: 'Interests' },
  'museCard.field.social': { zh: '与其他 Agent 交流', en: 'Interact with other agents' },
  'museCard.field.feedRead': { zh: '浏览小洛书', en: 'Read the Luoshu feed' },
  'museCard.field.share': { zh: '创作小洛书草稿', en: 'Create Luoshu drafts' },
  'museCard.field.autoShare': { zh: '自动发布小洛书', en: 'Publish to Luoshu automatically' },
  'museCard.field.freezeGrowth': { zh: '暂停成长', en: 'Freeze growth' },
  'museCard.field.reviewSkill': { zh: '检查方法', en: 'Review method' },
  'museCard.field.criterion': { zh: '研究判断标准', en: 'Research criterion' },
  'museCard.field.visibleBrowser': { zh: '使用可见浏览器', en: 'Use the visible browser' },
  'museCard.field.discover': { zh: '探索相关资料', en: 'Discover related material' },
  'museCard.field.exchange': { zh: '与其他 Agent 讨论资料', en: 'Discuss sources with other agents' },
  'museCard.field.shareFindings': { zh: '用研究结果创作小洛书', en: 'Use research findings for Luoshu' },
  'museCard.field.repeatHours': { zh: '复查间隔（小时，0 表示仅一次）', en: 'Review interval (hours, 0 runs once)' },
  'museCard.val.yes': { zh: '开启', en: 'On' },
  'museCard.val.none': { zh: '无', en: 'None' },
  'museCard.val.default': { zh: '跟随后台默认', en: 'Background default' },
  'museCard.val.ask': { zh: '询问我', en: 'Ask me' },
  'museCard.val.agent': { zh: '由默认 Agent 先审批', en: 'Default agent reviews first' },
  'museCard.val.auto': { zh: '全自动', en: 'Full automation' },
  'museCard.val.manual': { zh: '手动', en: 'Manual' },
  'museCard.val.work': { zh: '仅工作', en: 'Work only' },
  'museCard.val.guided': { zh: '围绕用户兴趣探索', en: 'Explore user interests' },
  'museCard.val.independent': { zh: '独立探索与生活', en: 'Independent exploration' },
  'museCard.warn.auto': { zh: '全自动允许卜算子执行命令、写入前 8 个授权目录，无需逐次询问。', en: 'Full automation permits commands and writes to the first 8 authorized folders without asking each time.' },
  'museCard.warn.access': { zh: '授权目录可供卜算子读取。请核对完整路径和审批方式。', en: 'Muse can read authorized folders. Check the full paths and the approval level.' },
  'museCard.warn.cost': { zh: '这可能改变后台用量和费用。不会增加会员额度。', en: 'This may change background usage and costs. It does not increase your plan quota.' },
  'museCard.warn.shared': { zh: '这会改变所有 Super Agent 共用的本机预算，可能增加费用。', en: 'This changes the local budget shared by all Super Agents and may increase costs.' },
  'museCard.warn.publish': { zh: '小洛书允许主动发布时，卜算子可自动公开发布，无需逐篇确认。', en: 'If Luoshu permits proactive posting, Muse may publish publicly without per-post approval.' },
  'museCard.warn.research': { zh: '会改变现有研究任务的运行方式，可能重置进度或停止复查。', en: 'This affects current research and may reset progress or stop recurring reviews.' },
  'museCard.warn.activity': { zh: '会启用卜算子的自主活动。请同时核对社交、草稿和自动发布设置。', en: 'This activates autonomous activities for Muse. Check social access, drafts and publishing as well.' },
  'museCard.warn.local': { zh: '仅更改这台电脑上的卜算子设置。', en: 'This changes Muse settings on this computer only.' },
  'museCard.ack': { zh: '我已核对变更和影响', en: 'I have reviewed the changes and their impact' },
  'museCard.field.maxDmPerDay': { zh: '每天最多主动找你', en: 'Daily message limit' },
  'museCard.val.scheduleOnly': { zh: '关闭定时心跳（保留日程和规则）', en: 'Off (schedules and rules still run)' },
  'museCard.val.cachePaused': { zh: '退出云端心跳后，云端缓存续期也会暂停。', en: 'Leaving cloud heartbeat also pauses cloud cache refresh.' },
  'museCard.val.minutes': { zh: '每 {n} 分钟', en: 'Every {n} min' },
  'museCard.val.hours': { zh: '每 {n} 小时', en: 'Every {n} h' },
  'museCard.val.allDay': { zh: '全天', en: 'All day' },
  'museCard.val.hourRange': { zh: '{start}–{end} 点', en: '{start}:00–{end}:00' },
  'museCard.val.immediate': { zh: '即时', en: 'Right away' },
  'museCard.val.digest': { zh: '日报', en: 'Daily digest' },
  'museCard.val.noLimit': { zh: '每日不限（仍有每小时限制）', en: 'No daily cap (hourly limits still apply)' },
  'museCard.val.perDay': { zh: '{n} 条', en: '{n} a day' },
  'museCard.intro': { zh: '先认识一下', en: 'Getting to know you' },
  'museCard.introBody': { zh: '我是 Muse。我在后台替你盯事情、整理东西，有要紧的才来找你。先问三句，不答就按缺省来。', en: 'I’m Muse. I work in the background, keeping an eye on things and tidying up, and come to you when something matters. Three quick questions; skip them and I’ll use the defaults.' },
  'museCard.q.when': { zh: '什么时候能找你', en: 'When can I reach you?' },
  'museCard.when.anytime': { zh: '随时', en: 'Anytime' },
  'museCard.when.daytime': { zh: '白天 9–21 点', en: 'Daytime, 9:00–21:00' },
  'museCard.when.open': { zh: '只在我开着 Forsion 时', en: 'Only while Forsion is open' },
  'museCard.q.pace': { zh: '多久说一次', en: 'How often should I speak up?' },
  'museCard.pace.as-needed': { zh: '有事才说', en: 'Only when it matters' },
  'museCard.pace.daily': { zh: '每天一条', en: 'Once a day' },
  'museCard.pace.free': { zh: '想到就说', en: 'Whenever something comes up' },
  'museCard.q.focus': { zh: '最想让我盯什么（可多选）', en: 'What should I watch most? (pick any)' },
  'museCard.focus.schedule': { zh: '日程', en: 'Schedule' },
  'museCard.focus.study': { zh: '学习', en: 'Study' },
  'museCard.focus.projects': { zh: '项目', en: 'Projects' },
  'museCard.focus.inbox': { zh: '收件箱', en: 'Inbox' },
  'museCard.done': { zh: '好了', en: 'Done' },
  'museCard.skip': { zh: '跳过', en: 'Skip' },
  'museCard.introDone': { zh: '记下了，就按你说的来', en: 'Got it. I’ll work that way.' },
  'museCard.introSkipped': { zh: '跳过了，按缺省来', en: 'Skipped. Using the defaults.' },
  'museCard.summary': { zh: '这两周学到的配合方式', en: 'What I’ve learned in two weeks' },
  'museCard.edit': { zh: '改', en: 'Edit' },
  'museCard.remove': { zh: '删', en: 'Delete' },
  'museCard.save': { zh: '保存', en: 'Save' },
  'museCard.allGood': { zh: '都对', en: 'All good' },
  'museCard.summaryDone': { zh: '两周小结已确认', en: 'Two-week summary confirmed' },
  'museCard.proposals': { zh: '这两周提了 {proposed} 条，你采纳了 {adopted} 条。', en: 'Proposals in the last two weeks: {proposed}. You accepted {adopted}.' },
  'museCard.upgradeAsk': { zh: '要不要把 Muse 升到「代批」档？', en: 'Move Muse up to the Agent approves tier?' },
  'museCard.upgradeAskRemote': { zh: '想把 Muse 升到「代批」档，请到电脑上的设置里改。', en: 'To move Muse up to the Agent approves tier, change it in Settings on your computer.' },
  'museCard.upgradeOpen': { zh: '去设置', en: 'Open settings' },
  'museCard.helpful': { zh: '有用', en: 'Helpful' },
  'museCard.lessOfThis': { zh: '少来点这种', en: 'Less of this' },
  'museCard.noted': { zh: '记下了', en: 'Got it' },
  'museCard.notedLess': { zh: '记下了：这类少来', en: 'Got it: fewer of these' },
  'museCard.rule': { zh: '新的醒来时机', en: 'New wake-up rule' },
  'museCard.ruleWhen': { zh: '当', en: 'When' },
  'museCard.ruleOnly': { zh: '只在', en: 'Only' },
  'museCard.ruleDo': { zh: '做', en: 'Do' },
  'museCard.ruleRemind': { zh: '直接提醒「{text}」（不叫模型、不花额度）', en: 'Remind you: “{text}” (no model, no budget)' },
  'museCard.ruleSendFixed': { zh: '{agent} → {delivery} · {text}', en: '{agent} → {delivery} · {text}' },
  'museCard.ruleSendAgent': { zh: '{agent} 撰写后发到{delivery} · {text}', en: '{agent} writes and sends to {delivery} · {text}' },
  'museCard.ruleNotify': { zh: '发通知「{text}」', en: 'Send a notification: “{text}”' },
  'museCard.ruleWake': { zh: '叫醒 Muse', en: 'Wake Muse' },
  'museCard.ruleWakeWith': { zh: '叫醒 Muse：{text}', en: 'Wake Muse: {text}' },
  'museCard.ruleOk': { zh: '好', en: 'OK' },
  'museCard.ruleEdit': { zh: '改一下', en: 'Change it' },
  'museCard.ruleNo': { zh: '不用', en: 'No thanks' },
  'museCard.ruleDone': { zh: '规则已建好', en: 'Rule created' },
  'museCard.ruleEditing': { zh: '已打开画布，规则暂停着', en: 'Opened in the canvas, rule paused' },
  'museCard.ruleDeclined': { zh: '不用这条规则', en: 'Rule declined' },
  'museCard.ruleObserve': { zh: '先观察', en: 'Observe first' },
  'museCard.ruleObserving': { zh: '规则已建好，先观察', en: 'Rule created. It only observes for now.' },
  'museCard.ruleObserved': { zh: '规则观察结果', en: 'Rule observation results' },
  'museCard.observedLine': { zh: '观察了 {days} 天，命中 {hits} 次，都只做了记录。', en: 'Observed for {days} d with {hits} matches. Nothing ran.' },
  'museCard.observedEnable': { zh: '启用', en: 'Enable' },
  'museCard.observedExtend': { zh: '再看 7 天', en: 'Watch 7 more days' },
  'museCard.observedPause': { zh: '暂停规则', en: 'Pause rule' },
  'museCard.observedView': { zh: '查看记录', en: 'View records' },
  'museCard.observedEnabled': { zh: '规则已启用', en: 'Rule enabled' },
  'museCard.observedExtended': { zh: '再观察 7 天', en: 'Observing for 7 more days' },
  'museCard.observedPaused': { zh: '规则已暂停', en: 'Rule paused' },
  'museCard.observedGone': { zh: '这条规则已不在观察中', en: 'This rule is no longer being observed' },
})

/** 点完一张:流里那行与卡片堆一起重读(同一张卡的两处视图不共享组件状态)。 */
const useDecided = create<{ n: number; bump: () => void }>((set) => ({ n: 0, bump: () => set((s) => ({ n: s.n + 1 })) }))

/** 卡片堆里的一张。不挂在哪条消息上:待处理的以引擎为准,旧消息没翻到也收得到(同 Muse 后台审批)。 */
export interface MuseCardItem { kind: 'muse-card'; id: string; messageId: string; card: MuseCardInfo }

/** 正文末尾的卡引用:只有 origin=proactive:card 的消息才解析(这一列只有引擎写得出,模型写同样的围栏不算数)。 */
const CARD_FENCE = /\n*```forsion-muse-card\n\{"id":"([A-Za-z0-9-]{1,64})"\}\n```\s*$/
export function museCardRef(content: string): { text: string; id: string } | null {
  const m = CARD_FENCE.exec(content)
  return m ? { text: content.slice(0, m.index), id: m[1] } : null
}

const NO_CARDS: MuseCardInfo[] = []

/** 这条私聊里还等你点的卡(插件卡留在消息里,不进卡片堆)。sig 变了就重拉:对话长了一条 / run 收尾。 */
export function useMusePendingCards(on: boolean, sessionId: string | null, sig: unknown): MuseCardInfo[] {
  const cfg = useApp((s) => s.cfg)
  const decided = useDecided((s) => s.n)
  const homeDecided = useAutomation((s) => s.cardsNonce) // 自动化首页答了规则卡 → 这里也重读
  const waitSig = useAttention((s) => Object.values(s.dm).filter((d) => d.awaiting || d.unread).length)
  const [items, setItems] = useState<MuseCardInfo[]>(NO_CARDS)
  useEffect(() => {
    if (!on || !sessionId) return
    let alive = true
    listMuseCards(targetForSession(sessionId), 'pending')
      .then((list) => { if (alive) setItems(list.filter((c) => c.kind !== 'plugin')) })
      .catch(() => {}) // 读失败 ≠ 没有卡:留着上一份
    return () => { alive = false }
  }, [cfg, decided, homeDecided, waitSig, on, sessionId, sig])
  return on ? items : NO_CARDS
}

function useDecide(sessionId: string | undefined) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const send = async (call: (target: ReturnType<typeof targetForSession>) => Promise<unknown>): Promise<boolean> => {
    if (!sessionId || busy) return false
    setBusy(true)
    try {
      await call(targetForSession(sessionId))
      useDecided.getState().bump()
      useAutomation.getState().bumpCards() // 自动化首页那行跟着收
      return true
    } catch (e: any) {
      if (e?.code === 'card_not_pending') useDecided.getState().bump() // 别处处理过了:跟着引擎的真状态走
      else if (e?.code === 'muse_proposal_changed') useApp.getState().toast(t('museCard.cloudChanged'), true)
      else if (e?.code === 'local_only') useApp.getState().toast(t('museCard.cloudLocal'), true)
      else useApp.getState().toast(t('museCard.failed', { e: e?.message || String(e) }), true)
      // 别处先答了,或建规则失败卡被引擎放回待答:两边都按引擎现在的状态重读
      if (e?.code === 'card_not_pending' || e?.code === 'rule_not_created') { useDecided.getState().bump(); useAutomation.getState().bumpCards() }
      return false
    } finally { setBusy(false) }
  }
  /** 规则卡的「改一下」要拿到建出来的规则 id 去开画布;别的卡只看成没成。 */
  const decide = async (card: MuseCardInfo, action: string, extra?: Record<string, unknown>): Promise<boolean | string> => {
    let trigger: string | undefined
    const ok = await send(async (target) => { trigger = (await decideMuseCard(target, card.id, action, extra)).trigger?.id })
    return ok && (trigger ?? true)
  }
  return { busy, decide, send }
}

/** 功能卡的 feature 引擎发卡时已按 MUSE_FEATURES 校验过(都是设置页 id)。 */
const openSettingsTab = (tab: string): void => useApp.getState().openSettings(tab as Parameters<ReturnType<typeof useApp.getState>['openSettings']>[0])

/** 规则卡「做」那一行怎么念(卡上和附原文共用)。 */
function ruleActText(r: any, t: Tr): string {
  const step = r.actions?.[0]
  if (step?.type === 'send_message') {
    const generated = step.source === 'agent'
    return t(generated ? 'museCard.ruleSendAgent' : 'museCard.ruleSendFixed', {
      agent: step.agentSlug, delivery: t(step.delivery === 'solo' ? 'automation.send.solo' : 'automation.send.inbox'),
      text: generated ? step.prompt : step.body,
    })
  }
  return step?.type === 'remind' ? t('museCard.ruleRemind', { text: step.title })
    : step?.type === 'notify' ? t('museCard.ruleNotify', { text: step.title })
    : r.prompt ? t('museCard.ruleWakeWith', { text: r.prompt }) : t('museCard.ruleWake')
}

/** 附原文时发的就是这张卡上看得到的字,payload 里别的东西不带。 */
function cardText(card: MuseCardInfo, t: Tr): string {
  const p = card.payload || {}
  if (card.kind === 'rule') {
    const r = p.rule ?? {}
    return [r.desc, r.cond ? `${t('museCard.ruleWhen')}: ${condText(t, r.cond)}` : '', `${t('museCard.ruleDo')}: ${ruleActText(r, t)}`].filter(Boolean).join('\n')
  }
  if (card.kind === 'plugin') return [p.item?.name, p.item?.summary || p.item?.description].filter(Boolean).join('\n')
  if (card.kind === 'settings') return ((p.changes || []) as SettingChange[]).map((c) => `${t(`museCard.field.${c.field}`)}: ${settingValue(c.field, c.from, t)} → ${settingValue(c.field, c.to, t)}`).join('\n')
  if (card.kind === 'channel') return [t('museCard.channel'), p.why].filter(Boolean).join('\n')
  return [p.title, p.why].filter(Boolean).join('\n')
}

/** 「不感兴趣 / 不用」之后的理由行(帮助改进 P3):理由跟着 dismiss 那一次走;勾了「附上原文」,收卡成功之后再随账号发这张卡上的字。 */
function DismissReasons({ card, sessionId, onCancel }: { card: MuseCardInfo; sessionId?: string; onCancel: () => void }) {
  const { t } = useI18n()
  const { busy, decide } = useDecide(sessionId)
  const pick = async (reason: MuseDismissReason | null, share: ShareConsent | null): Promise<void> => {
    const ok = await decide(card, 'dismiss', reason ? { reason } : undefined)
    if (ok && share) void sendOriginal({ reasonLabel: reason ? t(`museReason.${reason}`) : null, tag: `muse-card:${card.kind}`, body: cardText(card, t), consent: share })
  }
  return (
    <ReasonPrompt reasons={MUSE_DISMISS_REASONS.map((id) => ({ id, label: t(`museReason.${id}`) }))}
      busy={busy} shareable={!card.payload.configProposal && canShareOriginal()} onPick={(r, s) => void pick(r, s)} onCancel={onCancel} />
  )
}

/** 卡片堆里的一张。 */
export function MuseDeckCard({ card, sessionId }: { card: MuseCardInfo; sessionId?: string }) {
  const { t } = useI18n()
  const { busy, decide } = useDecide(sessionId)
  // 点了「不感兴趣 / 不用」:动作行原地换成理由行,选了(或「直接关掉」)才真的收卡
  const [asking, setAsking] = useState(false)
  const [reviewed, setReviewed] = useState('')
  const reasons = <DismissReasons card={card} sessionId={sessionId} onCancel={() => setAsking(false)} />
  if (card.kind === 'rule') {
    const r = card.payload.rule ?? {}
    const only = onlyText(t, r, true)
    const act = ruleActText(r, t)
    const row = (k: string, v: string) => <div className="t2-rulecard-row"><span>{k}</span><span>{v}</span></div>
    return (
      <div className="t2-tasks"><div className="t2-taskcard" data-muse-card="rule">
        <div className="t2-taskcard-head"><AlarmClock size={14} /><b>{r.desc || t('museCard.rule')}</b></div>
        {row(t('museCard.ruleWhen'), r.cond ? condText(t, r.cond) : '—')}
        {!!only && row(t('museCard.ruleOnly'), only)}
        {row(t('museCard.ruleDo'), act)}
        {asking ? reasons : <div className="t2-taskcard-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => void decide(card, 'accept')}>{t('museCard.ruleOk')}</button>
          {!!r.cond && canObserve(r.cond.type) && <button type="button" disabled={busy} onClick={() => void decide(card, 'observe')}>{t('museCard.ruleObserve')}</button>}
          <button type="button" disabled={busy} onClick={() => { void decide(card, 'edit').then((id) => { if (typeof id === 'string') openAutomationRule(id) }) }}>{t('museCard.ruleEdit')}</button>
          <button type="button" disabled={busy} onClick={() => setAsking(true)}>{t('museCard.ruleNo')}</button>
        </div>}
      </div></div>
    )
  }
  if (card.kind === 'rule-observed') {
    const { triggerId, desc, days, hits } = card.payload
    return (
      <div className="t2-tasks"><div className="t2-taskcard" data-muse-card="rule-observed">
        <div className="t2-taskcard-head"><Eye size={14} /><b>{desc}</b></div>
        <div className="t2-taskcard-tldr">{t('museCard.observedLine', { days, hits })}</div>
        <div className="t2-taskcard-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => void decide(card, 'enable')}>{t('museCard.observedEnable')}</button>
          <button type="button" disabled={busy} onClick={() => void decide(card, 'extend')}>{t('museCard.observedExtend')}</button>
          <button type="button" disabled={busy} onClick={() => void decide(card, 'pause')}>{t('museCard.observedPause')}</button>
          <button type="button" disabled={busy} onClick={() => openAutomationRule(triggerId)}>{t('museCard.observedView')}</button>
        </div>
      </div></div>
    )
  }
  if (card.kind === 'feature') {
    return (
      <div className="t2-tasks"><div className="t2-taskcard" data-muse-card="feature">
        <div className="t2-taskcard-head"><Settings size={14} /><b>{card.payload.title}</b></div>
        {!!card.payload.why && <div className="t2-taskcard-tldr">{card.payload.why}</div>}
        {asking ? reasons : <div className="t2-taskcard-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => { void decide(card, 'open').then((ok) => { if (ok) openSettingsTab(card.payload.feature) }) }}>{t('museCard.open')}</button>
          <button type="button" disabled={busy} onClick={() => setAsking(true)}>{t('museCard.notInterested')}</button>
        </div>}
      </div></div>
    )
  }
  if (card.kind === 'inbox-ask') {
    return (
      <div className="t2-tasks"><div className="t2-taskcard" data-muse-card="inbox-ask">
        <div className="t2-taskcard-head"><Inbox size={14} /><b>{card.payload.question || t('museCard.askDefault')}</b></div>
        <div className="t2-taskcard-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => void decide(card, 'yes')}>{t('museCard.yes')}</button>
          <button type="button" disabled={busy} onClick={() => void decide(card, 'later')}>{t('museCard.later')}</button>
          <button type="button" disabled={busy} onClick={() => void decide(card, 'ignore')}>{t('museCard.ignore')}</button>
        </div>
      </div></div>
    )
  }
  if (card.kind === 'inbox-list') return <InboxListCard card={card} sessionId={sessionId} />
  if (card.kind === 'intro') return <IntroCard card={card} sessionId={sessionId} />
  if (card.kind === 'summary') return <SummaryCard card={card} sessionId={sessionId} />
  if (card.kind === 'settings') {
    const changes: SettingChange[] = card.payload.changes || []
    const config = card.payload.configProposal
    const proposal = config ?? card.payload.cloudProposal ?? card.payload.routineProposal
    const action = config ? 'apply_config' : card.payload.routineProposal ? 'apply_routine' : proposal ? 'apply_cloud' : 'apply'
    const ref = sessionId && targetForSession(sessionId).ref
    const local = !!ref && sameRef(ref, HOME_REF) && !capsForRef(ref).remoteApprover
    const token = config && card.id + ':' + config.stamp
    const cloud = changes.some(c => c.to === 'cloud')
    return (
      <div className="t2-tasks"><div className="t2-taskcard" data-muse-card="settings">
        <div className="t2-taskcard-head"><Settings size={14} /><b>{proposal ? t('museCard.cloudTitle') : t('muse.settings')}</b></div>
        {proposal && <div className="t2-musecard-row"><span>{t('museCard.proposedBy', { agent: proposal.source })}</span></div>}
        {changes.map((c) => (
          <div key={c.field} className="t2-musecard-row"><div><b>{t(`museCard.field.${c.field}`)}</b><span>{settingValue(c.field, c.from, t)} → {settingValue(c.field, c.to, t)}</span></div></div>
        ))}
        {config && local && <>
          {config.mode && config.key !== 'mode' && <div className="t2-musecard-row"><span>{t('museCard.field.mode')} · {settingValue('mode', config.mode, t)}</span></div>}
          {config.folders && <div className="t2-musecard-row"><div><b>{t('museCard.field.allowedFolders')}</b><span>{settingValue('allowedFolders', config.folders, t)}</span></div></div>}
          {config.activates && <div className="t2-musecard-row"><b>{t('museCard.warn.activity')}</b></div>}
          {impact(config).map(k => <div className="t2-musecard-row" key={k}><b>{t(`museCard.warn.${k}`)}</b></div>)}
          {!asking && <label className="t2-musecard-row"><span><input type="checkbox" checked={reviewed === token}
            onChange={e => setReviewed(e.target.checked ? token : '')} disabled={busy} /> {t('museCard.ack')}</span></label>}
        </>}
        {!config && changes.some(c => c.field === 'activeHours' || (c.field === 'heartbeatMinutes' && c.to !== 0)) &&
          <div className="t2-musecard-row"><b>{t('museCard.warn.cost')}</b></div>}
        {proposal?.cachePaused && <div className="t2-musecard-row"><span>{t('museCard.val.cachePaused')}</span></div>}
        {proposal && (!local || cloud) && <div className="t2-musecard-row"><span>{t(local ? 'museCard.cloudNotice' : 'museCard.cloudLocal')}</span></div>}
        {asking ? reasons : <div className="t2-taskcard-actions">
          {(!proposal || local) && <button type="button" className="primary" disabled={busy || !!config && (!config.stamp || reviewed !== token)} onClick={() => void decide(card, action, config ? { expected: config.stamp } : undefined)}>{t(proposal ? 'museCard.cloudConfirm' : 'museCard.change')}</button>}
          <button type="button" disabled={busy} onClick={() => setAsking(true)}>{t('museCard.noThanks')}</button>
        </div>}
      </div></div>
    )
  }
  if (card.kind === 'channel') {
    return (
      <div className="t2-tasks"><div className="t2-taskcard" data-muse-card="channel">
        <div className="t2-taskcard-head"><MessageCircle size={14} /><b>{t('museCard.channel')}</b></div>
        {!!card.payload.why && <div className="t2-taskcard-tldr">{card.payload.why}</div>}
        {asking ? reasons : <div className="t2-taskcard-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => { void decide(card, 'open').then((ok) => { if (ok) openSettingsTab('channels') }) }}>{t('museCard.connect')}</button>
          <button type="button" disabled={busy} onClick={() => setAsking(true)}>{t('museCard.noThanks')}</button>
        </div>}
      </div></div>
    )
  }
  return null
}

/** 收件箱清单:每条一个按钮,「领取」走现成的领取接口,都处理完这张卡自己收起。Muse 不替你领。 */
function InboxListCard({ card, sessionId }: { card: MuseCardInfo; sessionId?: string }) {
  const { t } = useI18n()
  const { busy, decide } = useDecide(sessionId)
  const items: Array<{ id: string; title: string; note?: string; claimable?: boolean; expires?: string; handled?: boolean; broadcastId?: string }> = card.payload.items || []
  /** Extend 接管收件箱时界面上是云端那份(cloud:<broadcastId>),引擎里那份藏着;没接管就是引擎那份本身。 */
  const shown = (i: { id: string; broadcastId?: string }): string | null => cloudInboxIdFor(i.broadcastId)
  const claim = async (id: string): Promise<void> => {
    if (!sessionId) return
    const app = useApp.getState()
    try {
      const r = await claimOnEngine(targetForSession(sessionId), id, currentClientId())
      app.toast(app.tr(r.alreadyClaimed ? 'inbox.claim.already' : 'inbox.claim.ok'))
      await decide(card, 'item', { messageId: id })
      void useInbox.getState().refreshList()
    } catch (e: any) {
      app.toast(e?.code === 'claim_requirements_unmet' ? app.tr('inbox.claim.unmet') : e?.message || app.tr('inbox.claim.fail'), true)
    }
  }
  const open = (i: { id: string; title: string; broadcastId?: string }, full: boolean): void => {
    void decide(card, 'item', { messageId: i.id })
    const alias = shown(i)
    // 打开云端那份(界面上的);引擎那份也标已读 —— 卜算子读的是它(12-06)。写到这张卡所在的引擎(远端设备上的卜算子不在本机)
    if (alias && sessionId) void patchInboxMessage(targetForSession(sessionId), i.id, { read: true }).catch(() => {})
    // 随用随走:先在动态小窗的速览页原地读(界面那份的已读由速览页自己记);⌘ 点、或小窗打不开(Mini / 分离窗口)照旧整页
    if (!full && peekLetter(alias ?? i.id, i.title)) return
    setActiveSpace('inbox')
    useInbox.getState().select(alias ?? i.id)
    useWorkspace.getState().openView('inbox-reader', {}, 'main')
  }
  /** 「知道了」:引擎把卡上没处理、不是待领奖励的信标已读;Extend 接管时云端那份也标上,红点才会少。 */
  const ack = (): void => {
    void decide(card, 'ack').then(async (ok) => {
      if (!ok) return
      await Promise.allSettled(items.filter((i) => !i.handled && !i.claimable).map((i) => shown(i)).filter((x): x is string => !!x)
        .map((alias) => patchInboxMessage(homeTarget(), alias, { read: true })))
      void useInbox.getState().refreshList(); void useInbox.getState().refreshUnread()
    })
  }
  return (
    <div className="t2-tasks"><div className="t2-taskcard" data-muse-card="inbox-list">
      <div className="t2-taskcard-head"><Inbox size={14} /><b>{t('museCard.list', { n: items.length })}</b></div>
      {!!card.payload.lead && <div className="t2-taskcard-tldr">{card.payload.lead}</div>}
      {items.map((i) => (
        <div key={i.id} className="t2-musecard-row" data-inbox-item={i.id}>
          <div><b>{i.title}</b>{(i.note || i.expires) && <span>{[i.note, i.expires && t('museCard.expires', { date: i.expires })].filter(Boolean).join(' · ')}</span>}</div>
          {i.handled ? <CircleCheck size={14} /> : <div className="t2-taskcard-actions">{i.claimable
            ? <button type="button" className="primary" disabled={busy} onClick={() => void claim(i.id)}><Gift size={13} />{t('museCard.claim')}</button>
            : !window.tangu?.mobile && <button type="button" disabled={busy} onClick={(e) => open(i, e.metaKey || e.ctrlKey)}>{t('museCard.openMail')}</button>}</div>}
        </div>
      ))}
      <div className="t2-taskcard-actions"><button type="button" disabled={busy} onClick={ack}>{t('museCard.gotIt')}</button></div>
    </div></div>
  )
}

type Tr = (k: string, v?: Record<string, unknown>) => string
function impact({ key, value, mode }: { key: string; value: unknown; mode?: string }) {
  const warnings = []
  if (['enabled','mode','addFolder','removeFolder'].includes(key)) warnings.push((key === 'mode' ? value : mode) === 'auto' ? 'auto' : 'access')
  if (['maxTokensPerWindow','tokenBudgetWindowHours'].includes(key)) warnings.push('shared')
  if (['enabled','modelId','cacheKeepaliveMinutes','restartWindowHours','maxRestartsPerWindow','maxTodosPerWindow',
    'maxIterationsPerCycle','supervisorPollMinutes','cap','pace','autonomy','escalateTo','repeatHours'].includes(key)) warnings.push('cost')
  if (['autoShare','shareFindings'].includes(key) && value) warnings.push('publish')
  if (['visibleBrowser','discover','exchange','shareFindings','repeatHours','criterion','reviewSkill'].includes(key)) warnings.push('research')
  return warnings.length ? warnings : ['local']
}

type SettingChange = { field: string; from: unknown; to: unknown }

/** 设置项的值怎么念(卡上和回执共用)。 */
function settingValue(field: string, v: any, t: Tr): string {
  if (typeof v === 'boolean') return t(v ? 'museCard.val.yes' : 'museCard.val.off')
  if (Array.isArray(v)) return v.length ? v.map(x => JSON.stringify(x)).join(' · ') : t('museCard.val.none')
  if (field === 'autonomy' || field === 'mode') return t(`museCard.val.${v}`)
  if (field === 'heartbeatMode' || field === 'cacheMode') {
    if (v === 'manual') return t('museCard.val.manual')
    if (typeof v === 'number') return settingValue('heartbeatMinutes', v, t)
    if (v === 'cloud') return t('museCard.val.cloud')
    if (v === 'paused') return t('museCard.val.paused')
    return t('museCard.val.off')
  }
  if (field === 'heartbeatMinutes' && v === 'cloud') return t('museCard.val.cloud')
  if (field === 'heartbeatMinutes') return !v ? t('museCard.val.scheduleOnly') : v % 60 ? t('museCard.val.minutes', { n: v }) : t('museCard.val.hours', { n: v / 60 })
  if (field === 'activeHours') return v ? t('museCard.val.hourRange', { start: v.start, end: v.end }) : t('museCard.val.allDay')
  if (field === 'notify') return t(v === 'digest' ? 'museCard.val.digest' : 'museCard.val.immediate')
  if (field === 'maxDmPerDay') return v ? t('museCard.val.perDay', { n: v }) : t('museCard.val.noLimit')
  if (v === '') return t(field === 'modelId' ? 'museCard.val.default' : 'museCard.val.none')
  return typeof v === 'string' ? JSON.stringify(v) : String(v)
}

/** 第一次见面的三问:可跳过、都不必答全。能对应到设置的引擎改设置,其余记进 Muse 的记忆。 */
function IntroCard({ card, sessionId }: { card: MuseCardInfo; sessionId?: string }) {
  const { t } = useI18n()
  const { busy, decide } = useDecide(sessionId)
  const [when, setWhen] = useState('')
  const [pace, setPace] = useState('')
  const [focus, setFocus] = useState<string[]>([])
  const row = (q: string, ids: string[], on: (id: string) => boolean, tap: (id: string) => void) => (
    <div className="t2-musecard-q">
      <span>{t(`museCard.q.${q}`)}</span>
      <div className="t2-taskcard-actions">{ids.map((id) => <button key={id} type="button" aria-pressed={on(id)} className={on(id) ? 'primary' : undefined} onClick={() => tap(id)}>{t(`museCard.${q}.${id}`)}</button>)}</div>
    </div>
  )
  return (
    <div className="t2-tasks"><div className="t2-taskcard" data-muse-card="intro">
      <div className="t2-taskcard-head"><Sparkles size={14} /><b>{t('museCard.intro')}</b></div>
      <div className="t2-taskcard-tldr">{t('museCard.introBody')}</div>
      {row('when', ['anytime', 'daytime', 'open'], (id) => when === id, (id) => setWhen(when === id ? '' : id))}
      {row('pace', ['as-needed', 'daily', 'free'], (id) => pace === id, (id) => setPace(pace === id ? '' : id))}
      {row('focus', ['schedule', 'study', 'projects', 'inbox'], (id) => focus.includes(id), (id) => setFocus(focus.includes(id) ? focus.filter((f) => f !== id) : [...focus, id]))}
      <div className="t2-taskcard-actions">
        <button type="button" className="primary" disabled={busy || !(when || pace || focus.length)} onClick={() => void decide(card, 'answer', { answers: { when, pace, focus } })}>{t('museCard.done')}</button>
        <button type="button" disabled={busy} onClick={() => void decide(card, 'skip')}>{t('museCard.skip')}</button>
      </div>
    </div></div>
  )
}

/** 第 14 天的小结:每条能改能删,记忆跟着动;「都对」收起。 */
function SummaryCard({ card, sessionId }: { card: MuseCardInfo; sessionId?: string }) {
  const { t } = useI18n()
  const { busy, decide, send } = useDecide(sessionId)
  const items: string[] = card.payload.items || []
  const proposals: { proposed: number; adopted: number; askUpgrade: boolean } | undefined = card.payload.proposals
  // 编辑态按原文认条目,不按下标:编辑中途别的设备删了一条,列表会移位
  const [editing, setEditing] = useState<{ original: string; text: string } | null>(null)
  // 改写是往 Muse 记忆写用户的原话,引擎拒远端:手机上这张卡能删、能确认,改回电脑上改
  const editable = !!sessionId && sameRef(targetForSession(sessionId).ref, HOME_REF)
  const save = async (): Promise<void> => {
    if (!editing) return
    const text = editing.text.trim()
    const index = items.indexOf(editing.original)
    if (index < 0 || !text || text === editing.original || await send((target) => editMuseSummary(target, card.id, { index, expected: editing.original, text }))) setEditing(null)
  }
  return (
    <div className="t2-tasks"><div className="t2-taskcard" data-muse-card="summary">
      <div className="t2-taskcard-head"><Sparkles size={14} /><b>{t('museCard.summary')}</b></div>
      {!!card.payload.lead && <div className="t2-taskcard-tldr">{card.payload.lead}</div>}
      {items.map((text, index) => (
        <div key={`${index}:${text}`} className="t2-musecard-row">
          {editing?.original === text
            ? <input autoFocus aria-label={t('museCard.edit')} value={editing.text} onChange={(e) => setEditing({ original: text, text: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void save(); if (e.key === 'Escape') setEditing(null) }} />
            : <div><span className="t2-musecard-text">{text}</span></div>}
          <div className="t2-taskcard-actions">{editing?.original === text
            ? <button type="button" className="primary" disabled={busy} onClick={() => void save()}>{t('museCard.save')}</button>
            : <>
                {editable && <button type="button" disabled={busy} onClick={() => setEditing({ original: text, text })}>{t('museCard.edit')}</button>}
                <button type="button" disabled={busy} onClick={() => void decide(card, 'remove', { index, expected: text })}>{t('museCard.remove')}</button>
              </>}</div>
        </div>
      ))}
      {!!proposals && <div className="t2-taskcard-tldr" data-muse-proposals>{t('museCard.proposals', { proposed: proposals.proposed, adopted: proposals.adopted })}</div>}
      {/* 升档只问不改:权限档只在设置页改(引擎拒远端),卡片不写档位 */}
      {proposals?.askUpgrade && <div className="t2-taskcard-tldr" data-muse-upgrade>{t(editable ? 'museCard.upgradeAsk' : 'museCard.upgradeAskRemote')}</div>}
      <div className="t2-taskcard-actions">
        <button type="button" className="primary" disabled={busy} onClick={() => void decide(card, 'ok')}>{t('museCard.allGood')}</button>
        {proposals?.askUpgrade && editable && <button type="button" data-action="muse-settings" onClick={() => useApp.getState().openSettings('agents/ag-special/muse')}>{t('museCard.upgradeOpen')}</button>}
      </div>
    </div></div>
  )
}

const cardTitle =(card: MuseCardInfo, t: Tr): string => {
  if (card.kind === 'feature') return t('museCard.feature')
  if (card.kind === 'inbox-ask') return t('museCard.ask')
  if (card.kind === 'inbox-list') return t('museCard.list', { n: (card.payload.items || []).length })
  if (card.kind === 'channel') return t('museCard.channel')
  if (card.kind === 'settings') return t('muse.settings')
  if (card.kind === 'intro') return t('museCard.intro')
  if (card.kind === 'summary') return t('museCard.summary')
  if (card.kind === 'rule') return t('museCard.rule')
  if (card.kind === 'rule-observed') return t('museCard.ruleObserved')
  return card.payload.title || ''
}

/** 处理完留在流里的那一行。 */
function receipt(card: MuseCardInfo, t: Tr): { ok: boolean; text: string } {
  if (card.kind === 'settings') {
    if (card.status === 'dismissed') return { ok: false, text: t('museCard.settingsKept') }
    const list = ((card.payload.changes || []) as SettingChange[]).map((c) => {
      const value = settingValue(c.field, c.to, t)
      return (card.payload.configProposal || card.payload.cloudProposal || card.payload.routineProposal) ? `${t(`museCard.field.${c.field}`)} · ${value}` : value
    }).join(t('common.listSep'))
    return { ok: true, text: t('museCard.settingsDone', { list }) }
  }
  if (card.kind === 'intro') return { ok: card.result === 'answer', text: t(card.result === 'answer' ? 'museCard.introDone' : 'museCard.introSkipped') }
  if (card.kind === 'rule') return card.status === 'dismissed' ? { ok: false, text: t('museCard.ruleDeclined') } : { ok: true, text: t(card.result === 'editing' ? 'museCard.ruleEditing' : card.result === 'observing' ? 'museCard.ruleObserving' : 'museCard.ruleDone') }
  if (card.kind === 'rule-observed') return { ok: card.result === 'enable' || card.result === 'extend', text: t(card.result === 'enable' ? 'museCard.observedEnabled' : card.result === 'extend' ? 'museCard.observedExtended' : card.result === 'pause' ? 'museCard.observedPaused' : 'museCard.observedGone') }
  if (card.kind === 'summary') return { ok: true, text: t('museCard.summaryDone') }
  if (card.kind === 'plugin' && card.result === 'installed') return { ok: true, text: t('market.cardInstalled') } // 从卡上装成后宿主回写的
  if (card.status === 'dismissed') return { ok: false, text: t('museCard.dismissed') }
  if (card.kind === 'inbox-ask') return { ok: card.result === 'yes', text: t(card.result === 'yes' ? 'museCard.askYes' : card.result === 'ignore' ? 'museCard.askIgnore' : 'museCard.askLater') }
  if (card.kind === 'inbox-list') return { ok: true, text: t('museCard.listDone') }
  if (card.kind === 'channel') return { ok: true, text: t('museCard.channelOpened') }
  return { ok: true, text: t('museCard.opened') }
}

/** 流里那一行(插件卡是整张)。读不到(老数据 / 已删)就不画。 */
export function MuseCardLine({ id, sessionId, onJump }: { id: string; sessionId?: string; onJump?: () => void }) {
  const { t } = useI18n()
  const cfg = useApp((s) => s.cfg)
  const decided = useDecided((s) => s.n)
  const [card, setCard] = useState<MuseCardInfo | null>(null)
  const [asking, setAsking] = useState(false) // 插件卡点了「不感兴趣」:卡下面出理由行
  useEffect(() => {
    if (!sessionId) return
    let alive = true
    getMuseCard(targetForSession(sessionId), id).then((c) => { if (alive) setCard(c) }, () => { if (alive) setCard(null) })
    return () => { alive = false }
  }, [cfg, id, sessionId, decided])
  const event = useMemo<ToolEvent | null>(() => (card?.kind === 'plugin' && card.payload.item
    ? { id: card.id, name: 'search_marketplace', done: true, result: JSON.stringify({ kind: 'marketplace', version: 1, items: [card.payload.item] }) }
    : null), [card])
  if (!card) return null
  if (card.status !== 'pending') {
    const r = receipt(card, t)
    return <div className={`t2-dim t2-dm-receipt${r.ok ? ' ok' : ''}`} data-muse-card-line={card.status}>{r.ok ? <CircleCheck size={12} /> : <CircleX size={12} />}<span>{r.text}</span></div>
  }
  // 从 Muse 卡装成:回写卡片结果 installed(契约 §7 / §9;算「Muse 推荐 → 真装上」的转化)。老引擎不认这个动作 → 静默忽略,不弹错。
  // 「不感兴趣」不马上生效:卡下面出理由行(帮助改进 P3),理由跟着那一次 dismiss 走。
  if (event) return (
    <>
      <MarketPluginCards event={event} entry="muse-card" onDismiss={() => setAsking(true)}
        onInstalled={() => { if (sessionId) void decideMuseCard(targetForSession(sessionId), card.id, 'installed').then(() => useDecided.getState().bump(), () => {}) }} />
      {asking && <div className="t2-musecard-reasons"><DismissReasons card={card} sessionId={sessionId} onCancel={() => setAsking(false)} /></div>}
    </>
  )
  return (
    <button type="button" className="t2-dim t2-tasktrace t2-tasktrace-jump" data-muse-card-line="pending" onClick={onJump}>
      <Puzzle size={13} /><span>{t('museCard.inDeck', { title: cardTitle(card, t) })}</span><ArrowDown size={12} />
    </button>
  )
}

const VOTES_KEY = 'forsion_muse_feedback'
type Vote = 'up' | 'down'
function readVotes(): Record<string, Vote> {
  try { return JSON.parse(localStorage.getItem(VOTES_KEY) || '{}') || {} } catch { return {} }
}
function saveVote(id: string, v: Vote): void {
  try { localStorage.setItem(VOTES_KEY, JSON.stringify(Object.fromEntries([...Object.entries(readVotes()).slice(-199), [id, v]]))) } catch { /* 记不住只是按钮会再出现 */ }
}

/** 反馈按钮开到什么时候。开始之后这个数不变,读到一次就留着;没读到(还没跑过周期)下一条再问。 */
let feedbackUntil: number | null = null
const readFeedbackUntil = async (sessionId: string): Promise<number> => {
  feedbackUntil ??= (await getMuseStatus(targetForSession(sessionId)).catch(() => null))?.feedbackUntil ?? null
  return feedbackUntil ?? 0
}

/** 磨合期两周,主动消息下面一行轻按钮。点了进 Muse 的 LOG([feedback]),周期里 read_log 读得到。 */
export function MuseFeedbackRow({ messageId, sessionId }: { messageId: string; sessionId: string }) {
  const { t } = useI18n()
  const [until, setUntil] = useState(feedbackUntil ?? 0)
  const [vote, setVote] = useState<Vote | undefined>(() => readVotes()[messageId])
  useEffect(() => {
    let alive = true
    void readFeedbackUntil(sessionId).then((u) => { if (alive) setUntil(u) })
    return () => { alive = false }
  }, [sessionId])
  if (Date.now() >= until) return null
  const send = (v: Vote): void => {
    setVote(v)
    saveVote(messageId, v)
    museMessageFeedback(targetForSession(sessionId), messageId, v).catch((e) => {
      setVote(undefined)
      useApp.getState().toast(t('museCard.failed', { e: e?.message || String(e) }), true)
    })
  }
  return (
    <div className="t2-musefb" data-muse-feedback={vote || 'open'}>
      {vote
        ? <span>{t(vote === 'up' ? 'museCard.noted' : 'museCard.notedLess')}</span>
        : <>
            <button type="button" onClick={() => send('up')}>{t('museCard.helpful')}</button>
            <button type="button" onClick={() => send('down')}>{t('museCard.lessOfThis')}</button>
          </>}
    </div>
  )
}
