import { useEffect, useRef } from 'react'
import { useApp } from '../../stores/appStore'
import { notifyApp } from '../../stores/notificationStore'
import { takeFreshNominations } from '../../stores/notificationWiring'
import { SESSION_TRACES_EVENT } from '../../components/SessionTraces'
import { getSessionDetail, getSessionHistorian } from '../../services/backendService'
import { currentLocale } from '../../i18n'
import { openAgentProfile } from '../agentProfileNav'
import { showDetails } from '../../stores/detailsSubject'
import { targetForSession } from '../../services/engine/targets'
import { agentName } from '../../agentName'
import '../../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)

/** 自进化自动档提名了工作笔记候选 → 右上角提醒,点「复盘」就地发 /refine。
 *  /refine 只在 run 开头被引擎识别,运行中发会变成 steer 而不生效(Composer2 同判);此时改为打开详情「进化」标签让人看候选。
 *  非 host 会话(云端 / sandbox)没有 manage_harness、plan 模式没有写工具(引擎不注入指令),同样只开详情。 */
function nudgeRefine(sessionId: string, activityId: string): void {
  const st = useApp.getState()
  const slug = st.configBySession[sessionId]?.agentSlug || st.defaultAgentSlug
  const name = st.sessions.find((x) => x.id === sessionId)?.title || slug
  notifyApp({
    event: 'harness.candidates', level: 'info', sticky: true, dedupeKey: `harness.candidates:${activityId}`,
    text: st.tr('ntf.harnessCandidates', { name }),
    action: {
      label: st.tr('ntf.actionRefine'),
      run: () => {
        const now = useApp.getState()
        const c = now.configBySession[sessionId]
        const refinable = c?.execMode === 'host' && !c?.planMode
        if (!refinable || now.runningBySession[sessionId]) openAgentProfile(slug, 'evolution')
        else void now.send('/refine', [], undefined, undefined, undefined, sessionId)
      },
    },
  })
}

// 这几条提醒的「复盘 / 查看」照旧整页落「进化」,不走名字入口的资料卡(agentProfileNav.showAgentCard):吐司的动作点完就收,没有能贴着开卡的锚点。

/** 后台复盘把一条做法直接写进了这个 Agent 的进化记录(10-04:不再等 /refine)→ 告诉用户写了什么,点一下去「进化」里看或撤销。 */
function notifyAdopted(sessionId: string, activityId: string, titles: string): void {
  const st = useApp.getState()
  const slug = st.configBySession[sessionId]?.agentSlug || st.defaultAgentSlug
  const name = agentName(st.agentDefs.find((a) => a.slug === slug)) || slug
  notifyApp({
    event: 'harness.candidates', level: 'info', sticky: true, dedupeKey: `harness.adopted:${activityId}`,
    text: st.tr('ntf.harnessAdopted', { name, titles: titles.split(' | ').join(currentLocale() === 'zh' ? '、' : ', ') }),
    action: { label: st.tr('ntf.actionView'), run: () => openAgentProfile(slug, 'evolution') },
  })
}

/** 后台提名里带网址、命令或权限字眼的候选:没有写进进化记录、/refine 也不取,等用户在「进化」页逐条采纳或丢弃(10-04)。 */
function notifyConfirm(sessionId: string, activityId: string): void {
  const st = useApp.getState()
  const slug = st.configBySession[sessionId]?.agentSlug || st.defaultAgentSlug
  notifyApp({
    event: 'harness.candidates', level: 'info', sticky: true, dedupeKey: `harness.confirm:${activityId}`,
    text: st.tr('ntf.harnessConfirm', { name: agentName(st.agentDefs.find((a) => a.slug === slug)) || slug }),
    action: { label: st.tr('ntf.actionView'), run: () => openAgentProfile(slug, 'evolution') },
  })
}

/** 同上,项目记忆那一份:候选在项目详情 › 配置 › 项目记忆里等用户点头。会话不在项目里(理论上不会)就只提醒、不给按钮。 */
function notifyProjectCandidates(sessionId: string, activityId: string, detail: string): void {
  const st = useApp.getState()
  const path = st.sessions.find((x) => x.id === sessionId)?.project_path || ''
  notifyApp({
    event: 'memory.projectCandidates', level: 'info', sticky: true, dedupeKey: `memory.projectCandidates:${activityId}`,
    text: st.tr('ntf.projectCandidates', { name: path.split(/[\\/]/).filter(Boolean).pop() || '' }),
    ...(path ? { action: { label: st.tr('ntf.actionView'), run: () => showDetails({ kind: 'project', path, records: { at: Date.now(), texts: detail.split(' | ') } }) } } : {}),
  })
}

/** 项目记忆写满、被压缩了一遍(前台 remember 或后台复盘触发):告诉用户,点一下去项目详情 › 配置 › 项目记忆,被合并 / 去掉的原句能逐句恢复。 */
function notifyProjectCompacted(sessionId: string, activityId: string): void {
  const st = useApp.getState()
  const path = st.sessions.find((x) => x.id === sessionId)?.project_path || ''
  notifyApp({
    event: 'memory.projectCompacted', level: 'info', dedupeKey: `memory.projectCompacted:${activityId}`,
    text: st.tr('ntf.projectCompacted', { name: path.split(/[\\/]/).filter(Boolean).pop() || '' }),
    ...(path ? { action: { label: st.tr('ntf.actionView'), run: () => showDetails({ kind: 'project', path, records: { at: Date.now(), texts: [], part: 'compacted' } }) } } : {}),
  })
}

/**
 * 会话的后台记忆维护(补记 / 摘要 / 标题图标)的**无界面**观察者(12-05 史官退场第 2 步:聊天右栏那条「Historian」状态条撤掉)。
 * 条没了,它挂着的副作用照旧:每 2.5s 轮询这个会话的活动 → 自进化提名 / 项目记忆的右上角提醒、对话里留痕重读、自动图标回流到会话列表。
 * 组件名不改(台架按轮询次数认它);完整记录的入口随状态条一起撤掉。
 */
export function HistorianStatus({ sessionId }: { sessionId: string }) {
  const cfg = useApp((s) => s.cfg)
  const connected = useApp((s) => s.connState === 'ok')
  const seen = useRef<Set<string> | null>(null) // 本会话已见过的活动 id;null = 还没成功轮询过(首轮不提醒)
  const newestActivity = useRef('') // 上一轮轮询看到的活动 id 串;换了就让对话里的留痕重读
  const iconActivity = useRef<string | null>(null)
  useEffect(() => { seen.current = null; newestActivity.current = ''; iconActivity.current = null }, [sessionId])
  useEffect(() => {
    if (!connected) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const load = async (): Promise<void> => {
      try {
        const result = await getSessionHistorian(targetForSession(sessionId), sessionId, false)
        if (!disposed) {
          const { fresh, seen: next } = takeFreshNominations(result.activity || [], seen.current)
          seen.current = next
          // 对话里的留痕跟着重读:看活动流变没变,不看提名(只记进项目记忆的那种不是提名,也要留痕)
          const newest = (result.activity || []).map((x) => x.id).join(',')
          if (newest !== newestActivity.current) { newestActivity.current = newest; window.dispatchEvent(new CustomEvent(SESSION_TRACES_EVENT)) }
          for (const item of fresh) {
            if (item.action === 'harness_adopted') notifyAdopted(sessionId, item.id, item.detail || '')
            else if (item.action === 'harness_confirm') notifyConfirm(sessionId, item.id)
            else if (item.action === 'project_memory_candidates') notifyProjectCandidates(sessionId, item.id, item.detail || '')
            else if (item.action === 'project_memory_compacted') notifyProjectCompacted(sessionId, item.id)
            else nudgeRefine(sessionId, item.id)
          }
          const icon = result.activity?.find((item) => item.action === 'icon_updated')
          if (icon && icon.id !== iconActivity.current) {
            iconActivity.current = icon.id
            void getSessionDetail(targetForSession(sessionId), sessionId).then((record) => {
              if (disposed || record.id !== sessionId) return
              useApp.setState((st) => ({
                sessions: st.sessions.map((x) => x.id === sessionId ? { ...x, emoji: record.emoji } : x),
                archivedSessions: st.archivedSessions.map((x) => x.id === sessionId ? { ...x, emoji: record.emoji } : x),
              }))
            }).catch(() => { if (!disposed) iconActivity.current = null })
          }
        }
      } catch { /* 读不到这一轮就等下一轮 */ }
      if (!disposed) timer = setTimeout(load, 2500)
    }
    void load()
    return () => { disposed = true; clearTimeout(timer) }
  }, [cfg, sessionId, connected])
  return null
}
