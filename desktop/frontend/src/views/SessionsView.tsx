/** 左侧栏视图:复用真实 <Sidebar/>,props 由 appStore 映射(对齐 App.tsx 的 sidebarEl)。
 *  特殊视图入口(工作区详情)→ openSpecial 开主区 leaf。 */
import { useEffect, useMemo } from 'react'
import { SidebarPane } from './chat2/SidebarPane'
import { useApp } from '../stores/appStore'
import { openSpecial } from './SpecialViews'
import { openSessionHome, openNewChat } from '../sessionNav'
import { useShallow } from 'zustand/react/shallow'
import { usePageStore } from '../amadeus/store/pageStore'
import { currentPlatform } from '../services/agentRunService'
import { effectiveSessionMode, sessionsInMode, workspacesInMode } from './sessionMode'
import { showDetails } from '../stores/detailsSubject'
import { useSessionAttention } from '../stores/attentionStore' // P1-K3
import { isHomeSession } from '../../../../tangu-agent/src/contracts/clientTypes'
import { dmTaskParents } from '../../../../tangu-agent/src/contracts/dmTasks'
import { amadeusAvailable, runLocationsAvailable } from '../features/runtime'
import { ensureAmadeusReady } from '../amadeusPlugins'
import { useRemoteCapability } from '../services/engine/targets'
import { DeviceSessionSections, attentionBadge } from './chat2/DeviceSessionSections' // P1-K7a

/** sideFilter(工作区 view 左栏胶囊):cloud=只看云端(无 project_path 的会话+云端工作区),
 *  local=只看本地;undefined=不过滤(其他挂载点行为不变)。 */
export function SessionsView({ sideFilter }: { sideFilter?: 'local' | 'cloud' } = {}) {
  useRemoteCapability((c) => c.epoch) // 桌面:中转口到位 / 换号后 runLocationsAvailable() 才变,订阅它好重渲染「我的电脑」分组
  const s = useApp(useShallow((state) => ({
    runningBySession: state.runningBySession,
    configBySession: state.configBySession,
    sessions: state.sessions,
    archivedSessions: state.archivedSessions,
    activeId: state.activeId,
    unread: state.unread,
    cfg: state.cfg,
    modelsResp: state.modelsResp,
    setActiveId: state.setActiveId,
    setNewChatWs: state.setNewChatWs,
    setNewChatCfg: state.setNewChatCfg,
    setNewChatModel: state.setNewChatModel,
    openSettings: state.openSettings,
    workspaces: state.workspaces,
    createInWorkspace: state.createInWorkspace,
    addLocalWorkspace: state.addLocalWorkspace,
    renameWorkspace: state.renameWorkspace,
    removeWorkspace: state.removeWorkspace,
    renameSession: state.renameSession,
    archiveSession: state.archiveSession,
    deleteSession: state.deleteSession,
    toast: state.toast,
    connect: state.connect,
    activeWorkspaceKey: state.activeWorkspaceKey,
    setActiveWorkspaceKey: state.setActiveWorkspaceKey,
    sessionMode: state.sessionMode,
    setSessionMode: state.setSessionMode,
  })))
  const runningIds = useMemo(() => new Set(Object.keys(s.runningBySession)), [s.runningBySession])
  const attentionIds = useSessionAttention() // P1-K3「等你处理」点
  const activeSession = s.sessions.find((x) => x.id === s.activeId) || s.archivedSessions.find((x) => x.id === s.activeId) || null
  const amadeusRoot = usePageStore((state) => state.vaultRoot)
  // 智库是 workspaces() 里的常驻文件夹,但库是懒加载的:冷启动直接进 Tangu、没碰过笔记 / 日历时 vaultRoot 为空,
  // 列表里就没有这一项(库里有会话时只剩靠会话撑出来的旧名组)。左栏一挂上就唤起(幂等,同 WorkspaceView / AgentDesk)。
  // 只在桌面:手机本来 1.2 秒后就恢复;网页冷启动常直接落在 Tangu,提前整库恢复会打开上次那篇,
  // 那篇若已在别处删掉、树快照还是旧的,在线桥会把 404 当新建写回空页(Codex 评审 P2)。
  useEffect(() => { if (currentPlatform() === 'desktop' && amadeusAvailable()) ensureAmadeusReady() }, [])
  // Chat/Work 模式(新对话行右侧胶囊)。桌面左栏是 WorkspaceView 挂的 sessions 面,另带一层本地/云端侧过滤(sideFilter):
  // Chat 模式不分侧(chat 会话没有侧,全列);Work 模式沿用侧过滤,但无根组/无根会话恒在(用户拍板)。
  const mode = effectiveSessionMode(s.sessionMode, currentPlatform())
  // 模式跟着打开的会话走,**只有一个方向**:在 Chat 里(从全局快速查找 / 收件箱)开了个 work 会话 → 切到 Work,否则侧栏没有
  // 高亮行,像是坏了。反向不跟:chat 会话在 Work 模式的无根组里看得见,Work 里从无根组 + 建 chat 不该把侧栏跳成 Chat。
  // 只在换会话时判(deps 不含 mode):否则开着 work 会话点胶囊 Chat 会被立刻弹回。
  useEffect(() => {
    if (mode === 'chat' && activeSession && !activeSession.projectless) s.setSessionMode('work')
  }, [activeSession?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // 侧过滤:会话的云/本地归属 = project_path 有无(appStore 同判据);工作区按 kind。
  const inSide = (p: string | null | undefined): boolean => (sideFilter === 'cloud' ? !p : !!p)
  const sideOf = sideFilter ? (x: { project_path?: string | null }) => inSide(x.project_path) : undefined
  // P1-K7a:本端分组只列本端会话;在「我的电脑」上的会话(已注入的那几条)归 DeviceSessionSections
  const homeSessions = useMemo(() => s.sessions.filter(isHomeSession), [s.sessions])
  const homeArchived = useMemo(() => s.archivedSessions.filter(isHomeSession), [s.archivedSessions])
  // 私聊的后台任务只在私聊里露面,不进左栏(判据同 OrbitsView)
  const dmTasks = useMemo(() => dmTaskParents(s.sessions, s.configBySession), [s.sessions, s.configBySession])
  const sessions = useMemo(() => sessionsInMode(homeSessions.filter((x) => !dmTasks.has(x.id)), mode, sideOf), [homeSessions, dmTasks, sideFilter, mode]) // eslint-disable-line react-hooks/exhaustive-deps
  const archivedSessions = useMemo(() => sessionsInMode(homeArchived, mode, sideOf), [homeArchived, sideFilter, mode]) // eslint-disable-line react-hooks/exhaustive-deps
  const deviceFilter = useMemo(() => (rows: typeof s.sessions) => {
    const hidden = dmTaskParents(rows, s.configBySession)
    return sessionsInMode(rows.filter((x) => !hidden.has(x.id)), mode)
  }, [mode, s.configBySession])
  const workspaces = useMemo(() => {
    const all = s.workspaces()
    const sideKeep = sideFilter ? (w: (typeof all)[number]) => (sideFilter === 'cloud' ? w.kind === 'cloud' || w.kind === 'rootless' : w.kind !== 'cloud' && w.kind !== 'rootless') : undefined
    return workspacesInMode(all, mode, sideKeep)
  }, [s, sideFilter, amadeusRoot, mode])

  return (
    <div style={{ display: 'flex', flex: 1, minHeight: 0, minWidth: 0 }}>
    <SidebarPane
      collapsed={false}
      sessions={sessions}
      archivedSessions={archivedSessions}
      // 右键菜单/拖拽/计数仍要拿未经过模式与侧过滤的全集;会话查找统一走全局快速查找(⌘P)。
      allSessions={homeSessions}
      allArchived={homeArchived}
      activeId={s.activeId}
      runningIds={runningIds}
      attentionIds={attentionIds}
      unreadIds={s.unread}
      cfg={s.cfg}
      modelId={activeSession?.model_id || s.cfg.modelId || s.modelsResp?.defaultModelId || ''}
      activeSession={activeSession}
      onSelect={(id, o) => openSessionHome(id, o)}
      showSpecial={true} // 新对话 = createSession HTTP,云 web(无本地后端)同样可用,不 gate backendStatus
      onNewChat={() => openNewChat()}
      mode={mode}
      // 开着 work 会话点 Chat:列表只剩 chat,主区那个 work 会话就没有对应行了 → 顺手开一个新对话(空态,按 chat 建)。
      onModeChange={(m) => { s.setSessionMode(m); if (m === 'chat' && activeSession && !activeSession.projectless) openNewChat() }}
      flat={mode === 'chat'}
      onOpenWorkspace={(wsKey) => openSpecial('workspace', wsKey)}
      workspaces={workspaces}
      onNewInWorkspace={(ws) => void s.createInWorkspace(ws, { here: true })}
      onAddWorkspace={() => void s.addLocalWorkspace()}
      onRenameWorkspace={(ws, name) => void s.renameWorkspace(ws, name)}
      onRemoveWorkspace={(ws, o) => void s.removeWorkspace(ws, o)}
      onShowWorkspaceDetails={(ws) => { if (ws.path) showDetails({ kind: 'project', path: ws.path }) }}
      onRename={(id, title) => void s.renameSession(id, title)}
      onArchive={(id, a) => void s.archiveSession(id, a)}
      onDelete={(id) => void s.deleteSession(id)}
      onOpenSettings={() => s.openSettings()}
      onToast={s.toast}
      onAuthChange={() => { setTimeout(() => void s.connect(s.cfg), 1500) }}
      activeWorkspaceKey={s.activeWorkspaceKey}
      onEnterWorkspace={(key) => s.setActiveWorkspaceKey(key)}
      deviceSections={runLocationsAvailable() ? <DeviceSessionSections filter={deviceFilter} activeId={s.activeId} runningIds={runningIds} unreadIds={s.unread} rowBadge={(x) => attentionBadge(attentionIds, x.id)} /> : undefined}
    />
    </div>
  )
}
