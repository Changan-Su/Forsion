import { ProjectReview } from './chat2/PullReview'
import { HumanCollaborationPanel } from '../components/HumanCollaborationPanel'
import { humanRewritable, type HumanJump } from '../services/humanCollaboration'
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AppWindow, ArrowLeft, Check, ChevronRight, CircleAlert, Copy, Download, ExternalLink, EyeOff, FileText, Folder, FolderGit2, FolderInput, FolderOpen, GitBranch, GitBranchPlus, GitCommitHorizontal, ImageUp, Link2, Loader2, MessageSquarePlus, Pencil, Plus, RefreshCw, Search, Settings2, Smile, Sparkles, Star, TerminalSquare, Trash2, Upload, UserRound, Users, X } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { defaultModelOf, useApp } from '../stores/appStore'
import { usePageStore } from '../amadeus/store/pageStore'
import { useI18n } from '../i18n'
import { createProjectSkill, deleteProjectSkill, deleteProjectIcon, editProjectMemory, forgetProjectMemory, generateGitCommitMessage, getGitHosting, getGitRepo, type GitHosting, type GitRef, getGitSettings, getProjectContext, gitCommitProject, gitEmbeddedProject, gitCreateProjectBranch, gitInitProject, gitConnectRemoteProject, gitPendingProject, gitPublishGithubProject, gitPublishProject, gitPullProject, gitPushProject, gitSetPushTargetProject, gitTrustProject, initProjectContext, putProjectDoc, putProjectSettings, setProjectIconEmoji, uploadProjectIcon, resolveProjectCandidate, restoreProjectMemoryFact, organizeProjectMemory, undoProjectMemoryOrganize, pinProjectMemoryEntry } from '../services/backendService'
import { DetailTopics, OrganizeBar, PinButton, organizeOutcomeText } from '../components/MemoryLayers'
import { askString } from '../amadeus/components/askString'
import { normPath } from './coding/studioModel'
import { addToCreations } from './chat2/CreationCards'
import type { AgentConfig, GitIdentity, GitSummary, NormalAgentDef, ProjectContext, ProjectRepoInfo, ProjectSettings, SessionRecord, TeamDef } from '../../../../tangu-agent/src/contracts/clientTypes'
import { isTeamImageAvatar, sessionWorkspaceKey, THINKING_LEVELS } from '../../../../tangu-agent/src/contracts/clientTypes'
import { ProfileModelField, ProfileTextEditor, useSectionNavSlide } from './profileControls'
import { AvatarStack } from '../components/AvatarStack'
import { openSpecial } from './SpecialViews'
import { openTerminal, routeExternalUrl } from '../builtins'
import { isProjectWorkspace, type ProjectWorkspace } from '../stores/projectSettings'
import { projectExecutors, shortenPath, type ProjectExecutor } from './projectProfileState'
import { formatRelative } from '../format/time'
import { ProjectGitRemotes, siteName } from './ProjectGitRemotes'
import { askAddRemote } from '../components/GitAddRemoteDialog'
import { GIT_ERROR_CODES } from './projectProfileMessages'
import './teamProfile.css'
import './projectProfile.css'
import { AgentAvatar } from '../components/AgentAvatar'
import { ProjectIcon } from '../components/ProjectIcon'
import { UninstallDialog, notifyUninstalled } from '../components/UninstallDialog'
import { IconPicker } from '@amadeus/chrome/pageChrome'
import { thinkingLabel } from '../components/thinkingLabel'
import { APPROVAL_MODE_ORDER, MODE_KEY } from '../approvalReason'
import { freshJump, revealRecords, type RecordJump } from '../services/recordJump'
import { focusRef, homeTarget } from '../services/engine/targets'
import { agentName, agentNames } from '../agentName'
import { openCreationsPage } from './tanguPageNav'

type Tab = 'agents' | 'settings' | 'git' | 'human'
const TABS: Array<{ id: Tab; icon: typeof Users }> = [{ id: 'agents', icon: Users }, { id: 'human', icon: FileText }, { id: 'settings', icon: Settings2 }, { id: 'git', icon: GitBranch }]

type Props = {
  session: SessionRecord
  config: AgentConfig
  workspace: ProjectWorkspace
  renderAgent: (agent: NormalAgentDef, sessionId?: string | null) => ReactNode
  renderTeam: (session: SessionRecord, config: AgentConfig) => ReactNode
  /** 「当前会话」标记跟谁:缺省 = session。侧栏「查看详情」打开时 session 只是借来的载体(引擎端点按 sessionId 绑定),传真正的当前会话。 */
  humanJump?: HumanJump
  /** 对话里「复盘时记进项目记忆」之类的留痕点「查看」:落到「设置 › 项目记忆」里那几条。 */
  recordJump?: RecordJump
  /** 对话里的 Git 卡点「在项目详情中打开」:落到「Git」页(值是一次性令牌,变了就再落一次)。 */
  gitJump?: number
  /** 跟着 gitJump 落到哪个仓(ProjectRepoInfo.id;多仓 Git)。不给 = 仓库清单(只有一个仓时就是它)。 */
  gitRepo?: string
  currentSessionId?: string | null
}

/** 当前会话所属的 Project(侧栏分组口径:非系统的本地目录);不是 → null。选择器只吐一个字符串签名,`workspaces()` 每次都造新对象,
 *  直接返回它会让面板随每个 store 更新重渲。 */
export function useProjectWorkspace(session?: SessionRecord | null): ProjectWorkspace | null {
  // workspaces() 里笔记库那一项读的是 pageStore 的 vaultRoot(另一个 store):库恢复时 useApp 的订阅者不会被叫醒,
  // 签名就停在「普通本地组」上(名称可改、Git 可写),要等下一次 appStore 更新才纠正。订阅它 → 重渲 → 下面的选择器按最新状态重算。
  usePageStore((p) => p.vaultRoot)
  const signature = useApp((a) => {
    if (!session?.project_path || session.projectless) return ''
    const all = a.workspaces()
    const key = sessionWorkspaceKey(session, all)
    const ws = all.find((w) => w.key === key)
    // 家目录不行:引擎的 isForbiddenProjectDir 拒绝它(默认工作区没配置时回落家目录,或旧别名会话就在家目录)→ 照旧 Agent 详情。
    // 判的是**会话自己的**路径:引擎按 sessionId 绑定的就是它。
    return isProjectWorkspace(ws) && session.project_path !== a.homeDir ? JSON.stringify({ key: ws.key, name: ws.name, path: ws.path, system: ws.system, isDefault: ws.isDefault, sessionKeys: ws.sessionKeys }) : ''
  })
  return useMemo(() => (signature ? { ...(JSON.parse(signature) as Omit<ProjectWorkspace, 'kind'>), kind: 'local' as const } : null), [signature])
}

/** 侧栏「查看详情」指定的项目(不看当前会话):按路径找工作区,借它最近的一条会话当载体。没有会话可借 → null。 */
export function useProjectSubject(path: string | null): { workspace: ProjectWorkspace; carrierId: string } | null {
  usePageStore((p) => p.vaultRoot) // 同 useProjectWorkspace:库恢复后系统项的标记要跟上
  const signature = useApp((a) => {
    if (!path || path === a.homeDir) return ''
    const ws = a.workspaces().find((w) => w.path === path)
    const carrier = [...a.sessions, ...a.archivedSessions].find((x) => x.project_path === path && !x.projectless)
    return isProjectWorkspace(ws) && carrier ? JSON.stringify({ ws: { key: ws.key, name: ws.name, path: ws.path, system: ws.system, isDefault: ws.isDefault, sessionKeys: ws.sessionKeys }, carrierId: carrier.id }) : ''
  })
  return useMemo(() => {
    if (!signature) return null
    const v = JSON.parse(signature) as { ws: Omit<ProjectWorkspace, 'kind'>; carrierId: string }
    return { workspace: { ...v.ws, kind: 'local' as const }, carrierId: v.carrierId }
  }, [signature])
}

/** link = 这条失败要用户去的网页(Forsion Git 还没开通 → 站点地址);只收 https,交给统一的外链出口。
 *  linkGithub = 这条失败的出路是去账户中心绑定 / 重新绑定 GitHub 账号。 */
type GitErr = { message: string; info?: string; retry?: () => void; link?: string; linkGithub?: boolean }
/** 远端地址看着像 github.com 的 https 仓库 → 它的网页地址。只用来决定「要不要问引擎」和「打开 GitHub」去哪;
 *  引擎会不会用绑定的账号推拉以它回的 github.remote 为准(界面拿到的地址是遮过的,自带凭据的远端在这里看不出来)。 */
const githubRepoPage = (remote?: string | null): string | null => {
  const m = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(remote?.trim() ?? '')
  return m ? `https://github.com/${m[1]}` : null
}

/** PROJECT 详情:骨架与 TEAM 详情同一套(头部即基本信息 / 滑块导航 / 一个滚动体 / 底部保存栏),内容换成项目的三面:
 *  Agents(谁在这里工作过)/ 配置(指令文件 · 项目技能 · 计划 · 本机默认项)/ Git(现场 + 用户点的建仓 / 提交 / 建分支 / 拉取 / 推送)。数据全部来自引擎的 project-context,
 *  它读到什么就显示什么 —— 这个面板存在的意义就是回答「Tangu 到底看没看见这个项目的约定」。 */
export function ProjectProfile({ session, config, workspace, renderAgent, renderTeam, currentSessionId, humanJump, recordJump, gitJump, gitRepo }: Props) {
  const { t, locale } = useI18n()
  const s = useApp(useShallow((a) => ({
    cfg: a.cfg, agents: a.agentDefs, avatars: a.agentAvatars, teams: a.teams, teamAvatars: a.teamAvatars, engines: a.engines, models: a.modelsResp?.models,
    sessions: a.sessions, archived: a.archivedSessions, configBySession: a.configBySession, runningBySession: a.runningBySession,
    defaultSlug: a.defaultAgentSlug, connected: a.connState === 'ok', homeDir: a.homeDir,
  })))
  // 项目模型留空 = 新会话的默认模型(全局记忆 → 目录默认,同 tanguSlice 建会话的回退链),写成「跟随默认 · 模型名」。
  // 项目设置走本机(homeTarget):焦点在别的设备时顶层目录 / 记忆属于那台,说不准就只写「跟随默认设置」
  const followModel = useApp((a) => focusRef().kind === 'home' ? defaultModelOf(a) || a.modelsResp?.defaultModelId || undefined : undefined)
  // 这个会话实际工作的目录 = 引擎按 sessionId 绑定的那个。默认工作区换过位置时,旧会话的目录(别名)≠ 组的当前路径:
  // 显示、读写、设置缓存一律跟会话走;只有「用它开新会话」落在组的当前目录(startWith 用 workspace)。
  const dir = session.project_path || workspace.path
  const [ctx, setCtx] = useState<ProjectContext | null>(null)
  const [loadError, setLoadError] = useState('')
  const [reloadAt, setReloadAt] = useState(0)
  const [tab, setTab] = useState<Tab>(gitJump ? 'git' : humanJump ? 'human' : freshJump(recordJump) ? 'settings' : 'agents')
  const navRef = useSectionNavSlide(tab)
  useEffect(() => { if (humanJump?.at) setTab('human') }, [humanJump?.at])
  // 换仓一律走 pickRepo:提交框、待提交清单、生成中的信息、在飞动作的回包都作废,不然确认时会带着上一个仓的清单和信息写进这个仓(Codex 评审)
  useEffect(() => { if (gitJump) { setTab('git'); pickRepo(gitRepo ?? null) } }, [gitJump]) // eslint-disable-line react-hooks/exhaustive-deps
  // 落点要等「设置」页连同项目记忆画出来:引擎回来之前 ctx 是 null。已经开着这个项目时手里的 ctx 可能是旧的(后台刚记下的那条还没读到):
  // 令牌一变先重读,读回来的那份才拿来落。点开着的执行者详情会盖住主区,一并收起(同「返回」)。
  const rootRef = useRef<HTMLElement>(null)
  const staleCtx = useRef<ProjectContext | null>(null)
  useEffect(() => {
    if (!freshJump(recordJump)) return
    setTab('settings'); setSelected('')
    staleCtx.current = ctx
    if (ctx) setReloadAt((n) => n + 1)
  }, [recordJump?.at]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const root = rootRef.current
    if (!freshJump(recordJump) || tab !== 'settings' || !ctx || ctx === staleCtx.current || !root) return
    const folded = recordJump.part === 'compacted' ? root.querySelector<HTMLDetailsElement>('[data-project-memory-compacted]') : null
    if (folded) folded.open = true
    revealRecords(recordJump, root.querySelectorAll<HTMLElement>('[data-project-memory-entry], [data-project-memory-candidate]'), folded || root.querySelector<HTMLElement>('[data-project-memory]'))
  }, [recordJump, tab, ctx])
  const [selected, setSelected] = useState('')
  const [opened, setOpened] = useState<string[]>([])
  const [picker, setPicker] = useState(false)
  const [query, setQuery] = useState('')
  const [nameDraft, setNameDraft] = useState(workspace.name)
  const [docDraft, setDocDraft] = useState('')
  const [docDirty, setDocDirty] = useState(false)
  const [settingsDraft, setSettingsDraft] = useState<ProjectSettings>({})
  const [settingsDirty, setSettingsDirty] = useState(false)
  const [skillForm, setSkillForm] = useState<{ slug: string; name: string; description: string; content: string } | null>(null)
  const [deletingSkill, setDeletingSkill] = useState<ProjectContext['skills'][number] | null>(null)
  const [iconPick, setIconPick] = useState<{ x: number; y: number } | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // Git 页:提交框(null = 收起)、生成中、带原文的 git 失败(git 的 stderr / 被点名的文件,显示在 Git 卡片里而不是底栏)
  const [commitDraft, setCommitDraft] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const [gitErr, setGitErr] = useState<GitErr | null>(null)
  const [pending, setPending] = useState<{ files: Array<{ code: string; path: string; from?: string }>; total: number; stagedOnly: boolean; token: string; tooMany?: boolean; identity?: GitIdentity | null } | null>(null)
  const genSeq = useRef(0)
  /** 选中的仓每换一次加一:在飞的写动作回来时对不上 → 结果和「信任后重试」都丢掉(重试会对着原来那个仓再写一次,而界面已经换了仓)。 */
  const selSeq = useRef(0)
  // 多仓 Git(仓根 docs/ToBeImproved/多仓Git方案_2026-11-07,方案 C):这个项目碰得到 ≥2 个仓 → Git 页先列仓库(同 Agents 页的成员卡),
  // 点进去是一个仓的详情(就是原来的 Git 页)。repoSel = 点开的那个(null = 清单);只有一个仓时直接是它。
  // 项目自己的那个仓(group 'project')用上下文里的 git;别的仓现读 git/repo,写动作带回 repoGit。
  const [repoSel, setRepoSel] = useState<string | null>(gitJump ? gitRepo ?? null : null)
  const [repoGit, setRepoGit] = useState<{ id: string; git: GitSummary | null; error?: string } | null>(null)
  // 写动作的两处禁区(只读摘要照常):① 默认工作区 —— 所有不在项目里的对话共用、常在笔记库里,建仓 / 整目录提交 = 把整片笔记收进仓
  //   (引擎 gitActions 也拒,这里是第一道);② 编码工作室托管的项目(~/Forsion/Project/<项目>)—— 版本由宿主在「版本」面板里管,
  //   这里再按用户口径提交 / 建分支 = 两个驱动方改同一个仓。
  const [managedRoot, setManagedRoot] = useState('')
  useEffect(() => { let alive = true; void window.tangu?.codeProjectsRoot?.().then((root) => { if (alive) setManagedRoot(root || '') }).catch(() => {}); return () => { alive = false } }, [])
  // 这个项目是不是造物(托管根的直接子目录 / 原地加入的外部文件夹;宿主只读判,不铸身份)。null = 还没问到。
  // 原地加入的外部造物开了版本历史(我方建的仓)= 版本由宿主管:Git 页同托管项目一样只读(② 那条理由)。
  const [inCreations, setInCreations] = useState<boolean | null>(null)
  const [hostVersions, setHostVersions] = useState(false)
  useEffect(() => {
    let alive = true
    setInCreations(null); setHostVersions(false)
    const api = window.tangu
    void (async () => {
      const yes = !!(await api?.productsIsCreation?.(dir).catch(() => false))
      if (!alive) return
      setInCreations(yes)
      if (yes) { const st = await api?.codeStudioGitStatus?.(dir).catch(() => null); if (alive) setHostVersions(st?.state === 'owned') }
    })()
    return () => { alive = false }
  }, [dir, reloadAt])
  // ③ 项目是更大仓库的子目录:老引擎只读(add -A 会暂存整个父仓,引擎也拒 nested_repo);新引擎带 scope = 子目录模式,
  //   提交只收这个文件夹,分支 / 推送 / 拉取照整个仓 —— 可写。
  // ① 只管项目自己的文件夹:默认工作区里面的仓、额外文件夹的仓照常可写(多仓 Git)。
  // 在看哪个仓在下面才定下来:这里只给判法,gitReadOnly 跟着 git 一起算
  const gitReadOnlyOf = (g: GitSummary | undefined, repo: ProjectRepoInfo | undefined): 'shared' | 'managed' | 'nested' | null =>
    (workspace.isDefault || workspace.system) && (!repo || repo.group === 'project') ? 'shared'
    : (managedRoot && normPath(dir).replace(/\/[^/]*$/, '') === normPath(managedRoot)) || hostVersions ? 'managed'
    : g?.nested && !g.scope ? 'nested' : null
  // 加入造物:原地登记(不复制、不移动);默认工作区 / 系统目录不给,已经是造物的给「在造物中查看」
  const canAdopt = !!window.tangu?.productsRegister && inCreations === false && !workspace.isDefault && !workspace.system
  const now = Date.now()

  const current = currentSessionId === undefined ? session.id : currentSessionId
  const executors = useMemo(() => projectExecutors({
    sessions: [...s.sessions, ...s.archived], projectPath: dir, aliases: workspace.sessionKeys, configBySession: s.configBySession,
    runningBySession: s.runningBySession, defaultSlug: s.defaultSlug, currentSessionId: current,
  }), [s.sessions, s.archived, s.configBySession, s.runningBySession, s.defaultSlug, dir, workspace.sessionKeys, current])
  const running = executors.some((e) => e.running)
  const sessionRunning = !!s.runningBySession[session.id]

  useEffect(() => { setNameDraft(workspace.name) }, [workspace.name])
  useEffect(() => {
    let alive = true
    setLoadError('')
    void getProjectContext(homeTarget(), session.id).then((value) => {
      if (!alive) return
      setCtx(value)
      useApp.getState().rememberProjectSettings(dir, value.settings)
    }).catch((e) => { if (alive) setLoadError(e?.status === 404 ? t('projectProfile.localOnly') : String(e?.message || e)) })
    return () => { alive = false }
  }, [s.cfg, session.id, dir, reloadAt]) // eslint-disable-line react-hooks/exhaustive-deps
  // 这个项目里的 run 刚结束(比如「让 Tangu 生成」写完了 AGENTS.md)→ 重拉;编辑中的草稿不动。
  const wasRunning = useRef(running)
  useEffect(() => { if (wasRunning.current && !running) setReloadAt((n) => n + 1); wasRunning.current = running }, [running])
  useEffect(() => { if (!docDirty) setDocDraft(ctx?.doc.content ?? '') }, [ctx?.doc.content, docDirty])
  // 「发布到 Forsion Git」的入口:仓库一个远端都没有时才问引擎(登录了 Forsion、站上给人发凭据 → 站点地址 + 预填的仓库名);
  // 问不到 / 没登录 / 老引擎 = null,入口不出现,也不报错。
  //  远端在 GitHub 时也问:绑没绑 GitHub 账号(绑了的推拉直接用它)。绑定在浏览器里的账户中心做,所以窗口回到前台时再问一次。
  //  有「远端」卡片的引擎(remoteList 在,10-14 起)Git 页打开就问:卡片上要写「用绑定的 @x」,「添加远端」对话框也要它。
  const repos: ProjectRepoInfo[] = ctx?.repos ?? []
  const ownRepo = repos.find((r) => r.group === 'project')
  const repoList = repos.length >= 2
  // 点开的仓:点名的 id 已经不在清单里(刷新后没了)→ 回清单
  const selRepo: ProjectRepoInfo | undefined = repoList ? repos.find((r) => r.id === repoSel) : repos[0]
  const selOwn = !selRepo || selRepo.id === ownRepo?.id
  const selId = selRepo && !selOwn ? selRepo.id : ''
  const showRepoList = repoList && !selRepo
  /** Git 页此刻在看的那个仓的摘要(项目自己的 = 上下文里的 git;别的仓 = 现读的那份,没读到 = undefined)。 */
  const git: GitSummary | undefined = selOwn ? ctx?.git : repoGit?.id === selId ? repoGit.git ?? undefined : undefined
  /** 写动作带哪个仓:老引擎(没有清单)只带会话。 */
  const gref: GitRef = selRepo ? { sessionId: session.id, repo: selRepo.id } : session.id
  /** 「在终端打开 / 显示 / 复制路径」对着哪个文件夹:项目自己的仓 = 项目目录,别的仓 = 它的仓根。 */
  const gitDir = selRepo && !selOwn ? selRepo.root : dir
  const gitReadOnly = gitReadOnlyOf(git, selRepo)
  useEffect(() => {
    if (!selId || tab !== 'git') return
    let alive = true
    void getGitRepo(homeTarget(), session.id, selId).then((r) => { if (alive) setRepoGit({ id: selId, git: r.git }) }, (e: any) => {
      if (!alive) return
      // 清单里已经没有它了(挪走 / 删了):回清单,重读上下文
      if (e?.code === 'unknown_repo') { setRepoSel(null); setRepoGit(null); setReloadAt((n) => n + 1); return }
      setRepoGit({ id: selId, git: null, error: e?.status === 404 ? t('projectProfile.git.err.unsupported') : String(e?.message || e) })
    })
    return () => { alive = false }
  }, [selId, tab, session.id, reloadAt, s.cfg]) // eslint-disable-line react-hooks/exhaustive-deps
  // 换了项目:回清单
  const prevDir = useRef(dir)
  useEffect(() => { if (prevDir.current === dir) return; prevDir.current = dir; setRepoSel(null); setRepoGit(null) }, [dir])
  const [hosting, setHosting] = useState<GitHosting | null>(null)
  const publishTo = hosting?.forsionGit ?? null
  const remoteList = git?.repo ? git.remoteList : undefined
  const noRemote = !!git?.repo && (remoteList ? !remoteList.length : !git.remote && !git.remotes && !git.upstream)
  const githubPage = git?.repo && !remoteList ? githubRepoPage(git.remote) : null
  const github = (remoteList ? remoteList.some((r) => r.auth === 'github') : githubPage && hosting?.github?.remote) ? hosting?.github ?? null : null
  useEffect(() => {
    if (tab !== 'git' || !(remoteList ? git?.repo : noRemote || githubPage)) { setHosting(null); return }
    let alive = true
    const read = () => {
      void getGitHosting(homeTarget(), gref).then((value) => {
        if (!alive) return
        setHosting(value)
        // 去账户中心绑好回来了:上一次「还没绑定」的那条报错已经过时,不留着和「账号」一行打架
        if (value?.github?.linked) setGitErr((cur) => (cur?.linkGithub ? null : cur))
      })
    }
    read()
    if (githubPage || remoteList) window.addEventListener('focus', read)
    return () => { alive = false; window.removeEventListener('focus', read) }
  }, [tab, noRemote, githubPage, !!remoteList, !!git?.repo, session.id, selRepo?.id, reloadAt]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!settingsDirty) setSettingsDraft(ctx?.settings ?? {}) }, [ctx?.settings, settingsDirty])

  const dirty = docDirty || settingsDirty
  const docPath = ctx?.doc.path.replace(/\\/g, '/') ?? ''
  const projectPath = ctx?.cwd.replace(/\\/g, '/').replace(/\/+$/, '') ?? ''
  const relDoc = docPath.startsWith(`${projectPath}/`) ? docPath.slice(projectPath.length + 1) : docPath
  const skillsDir = ctx ? `${ctx.workspaceDirName}/skills` : ''
  const clear = () => { setError(''); setNotice('') }
  // 项目记忆:删一条(带版本)。别处刚改过 → 引擎回 409,重载后让用户再删一次,不拿旧版本硬删。
  const forgetMemory = async (id: string): Promise<void> => {
    if (!ctx?.memory?.version || busy) return
    clear(); setBusy(`memory:${id}`)
    try {
      const memory = await forgetProjectMemory(homeTarget(), session.id, id, ctx.memory.version)
      setCtx((c) => (c ? { ...c, memory } : c)); setNotice(t('projectProfile.memoryForgotten'))
    } catch (e: any) {
      if (e?.status === 409 || e?.status === 404) { setReloadAt((n) => n + 1); setError(t('projectProfile.memoryConflict')) }
      else setError(String(e?.message || e))
    } finally { setBusy('') }
  }
  // 项目记忆:原地改一条。回车保存、Esc 放弃;没改动就当放弃。版本取开始改的那一刻的:改的途中界面重载过(别处改了),
  // 拿新版本去写会把别处的改动盖掉 —— 带旧版本让引擎回 409(Codex 评审 11-03)
  const [editing, setEditing] = useState<{ id: string; text: string; version: string } | null>(null)
  const saveMemory = async (): Promise<void> => {
    if (!editing || !ctx?.memory || busy) return
    const text = editing.text.trim()
    if (!text || text === ctx.memory.entries.find((e) => e.id === editing.id)?.content) { setEditing(null); return }
    clear(); setBusy(`memory:${editing.id}`)
    try {
      const memory = await editProjectMemory(homeTarget(), session.id, editing.id, text, editing.version)
      setCtx((c) => (c ? { ...c, memory } : c)); setEditing(null); setNotice(t('projectProfile.memoryEdited'))
    } catch (e: any) {
      if (e?.status === 409 || e?.status === 404) { setEditing(null); setReloadAt((n) => n + 1); setError(t('projectProfile.memoryEditConflict')) }
      else setError(e?.code === 'MEMORY_FULL' ? t('projectProfile.memoryEditFull') : String(e?.message || e))
    } finally { setBusy('') }
  }
  // 待确认的后台候选(带网址、命令或权限字眼,没有直接记):逐条采纳 / 丢弃。那条已经不在了 → 重载。
  const decideCandidate = async (id: string, action: 'adopt' | 'dismiss'): Promise<void> => {
    if (busy) return
    clear(); setBusy(`candidate:${id}`)
    try {
      const memory = await resolveProjectCandidate(homeTarget(), session.id, id, action)
      setCtx((c) => (c ? { ...c, memory } : c)); setNotice(t(action === 'adopt' ? 'projectProfile.memoryAdopted' : 'projectProfile.memoryDismissed'))
    } catch (e: any) {
      // 404 = 那条已经不在了;409 = 别处正在改(候选还在,请再点一次)。两种都重载,话不能说成一样的(Codex 评审 10-04)
      if (e?.status === 409 || e?.status === 404) { setReloadAt((n) => n + 1); setError(t(e.status === 404 ? 'projectProfile.memoryCandidateGone' : 'projectProfile.memoryBusy')) }
      else setError(e?.code === 'MEMORY_FULL' ? t('projectProfile.memoryFull') : String(e?.message || e))
    } finally { setBusy('') }
  }
  // 写满压缩时被合并 / 去掉的原句:逐句恢复(原样记回去,之后的压缩不再改它)。那一句已经不在记录里 → 重载。
  const restoreRemoved = async (id: string): Promise<void> => {
    if (busy) return
    clear(); setBusy(`removed:${id}`)
    try {
      const memory = await restoreProjectMemoryFact(homeTarget(), session.id, id)
      setCtx((c) => (c ? { ...c, memory } : c)); setNotice(t('projectProfile.memoryRestored'))
    } catch (e: any) {
      if (e?.status === 409 || e?.status === 404) { setReloadAt((n) => n + 1); setError(t(e.status === 404 ? 'projectProfile.memoryRemovedGone' : 'projectProfile.memoryBusy')) }
      else setError(e?.code === 'MEMORY_FULL' ? t('projectProfile.memoryFullRestore') : String(e?.message || e))
    } finally { setBusy('') }
  }
  // 项目记忆分层(11-09 2b):手点「整理」(先挪进详情,再丢过时的)、整次撤销一次整理、钉住 / 钉回常驻。老引擎不带 topics,这几样都不画。
  const [organizing, setOrganizing] = useState(false)
  const num = (n: number) => new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US').format(n)
  const runOrganize = async (): Promise<void> => {
    if (organizing || busy) return
    clear(); setOrganizing(true)
    try {
      const o = await organizeProjectMemory(homeTarget(), session.id)
      const text = organizeOutcomeText(t, o, num)
      setNotice(o.status === 'organized' && o.compacted ? `${text} ${t('projectProfile.memoryOrganizedCompacted', { before: o.compacted.before.count, after: o.compacted.after.count })}` : text)
    } catch (e: any) { setError(String(e?.message || e)) }
    finally { setOrganizing(false); setReloadAt((n) => n + 1) }
  }
  const undoOrganize = async (id: string): Promise<void> => {
    if (busy) return
    clear(); setBusy(`organize:${id}`)
    try {
      const r = await undoProjectMemoryOrganize(homeTarget(), session.id, id)
      setCtx((c) => (c ? { ...c, memory: r.memory } : c))
      setNotice(r.changed.length ? t('memoryLayers.undoChanged', { n: r.changed.length }) : t('memoryLayers.undoneNotice'))
    } catch (e: any) {
      if (e?.status === 409 || e?.status === 404) { setReloadAt((n) => n + 1); setError(t('projectProfile.memoryBusy')) }
      else setError(String(e?.message || e))
    } finally { setBusy('') }
  }
  const pinMemory = async (id: string, pinned: boolean): Promise<void> => {
    if (busy || !ctx?.memory) return
    clear(); setBusy(`pin:${id}`)
    try {
      const memory = await pinProjectMemoryEntry(homeTarget(), session.id, { id, pinned, ...(ctx.memory.version ? { expectedVersion: ctx.memory.version } : {}) })
      setCtx((c) => (c ? { ...c, memory } : c))
    } catch (e: any) {
      if (e?.status === 409 || e?.status === 404) { setReloadAt((n) => n + 1); setError(t('projectProfile.memoryBusy')) }
      else setError(String(e?.message || e))
    } finally { setBusy('') }
  }
  const open = (key: string) => { setSelected(key); setOpened((keys) => (keys.includes(key) ? keys : [...keys, key])) }
  const reveal = (p: string) => { void window.tangu?.revealHostPath?.(p) }
  const copyPath = (p = dir) => { void navigator.clipboard?.writeText(p).then(() => { setNotice(t('projectProfile.copied')) }) }
  const commitName = async () => {
    const name = nameDraft.trim()
    if (workspace.system || !name || name === workspace.name) { setNameDraft(workspace.name); return }
    await useApp.getState().renameWorkspace(workspace, name)
  }
  const patchSettings = (value: Partial<ProjectSettings>) => { setSettingsDraft((d) => ({ ...d, ...value })); setSettingsDirty(true); clear() }
  const execValue = settingsDraft.defaultAgent ? `agent:${settingsDraft.defaultAgent}` : settingsDraft.defaultTeam ? `team:${settingsDraft.defaultTeam}` : ''
  const setExec = (value: string) => {
    const [kind, id] = value.split(':')
    patchSettings({ defaultAgent: kind === 'agent' ? id : undefined, defaultTeam: kind === 'team' ? id : undefined })
  }

  /** 用某个执行者在这个项目里开新会话:落成「新对话草稿」(工作区 + 预选),会话在发送时才建 —— 不留空会话。 */
  const startWith = (target: { kind: 'agent'; slug: string } | { kind: 'team'; team: TeamDef }) => {
    const app = useApp.getState()
    app.setNewChatWs(workspace)
    app.setActiveId(null)
    if (target.kind === 'agent') { app.selectNewChatAgent(target.slug); app.setNewChatCfg((c) => ({ ...c, groupChat: undefined, groupAgents: undefined, teamRoles: undefined, teamDoc: undefined })) }
    else {
      const team = target.team
      app.setNewChatCfg((c) => ({ ...c, agentSlug: undefined, groupChat: true, groupAgents: team.members.map((m) => m.slug), teamRoles: Object.fromEntries(team.members.map((m) => [m.slug, m.role])), teamDoc: team.doc || undefined }))
    }
    setPicker(false); setQuery('')
  }
  /** 行内星标立即落盘。默认项是**一条**记录:配置页里还没保存的草稿一并带上(分开写会互相盖掉 —— 星标写完再点保存,旧草稿会把星标写回去),
   *  写完草稿即与落盘一致,保存栏收起。 */
  const saveDefaultExecutor = async (value: Pick<ProjectSettings, 'defaultAgent' | 'defaultTeam'>) => {
    if (busy) return
    setBusy('default'); clear()
    try {
      const saved = await putProjectSettings(homeTarget(), session.id, { ...(settingsDirty ? settingsDraft : ctx?.settings || {}), defaultAgent: undefined, defaultTeam: undefined, ...value })
      setCtx((c) => (c ? { ...c, settings: saved } : c))
      setSettingsDraft(saved ?? {}); setSettingsDirty(false)
      useApp.getState().rememberProjectSettings(dir, saved)
      setNotice(t('projectProfile.saved'))
    } catch (e: any) { setError(String(e?.message || e)) } finally { setBusy('') }
  }
  // 图标即时落盘(与名称同一习惯,不走保存栏),只经 icon 端点改 —— PUT settings 在引擎侧保留 icon 现值,保存栏里的草稿碰不到它;
  // 这里只把 icon 并进草稿,别的未保存改动留着。
  const icon = ctx?.settings?.icon
  const applyIcon = (saved: ProjectSettings | null) => {
    setCtx((c) => (c ? { ...c, settings: saved } : c))
    setSettingsDraft((d) => ({ ...d, icon: saved?.icon }))
    useApp.getState().rememberProjectSettings(dir, saved)
    void useApp.getState().loadProjectIcon(dir, true) // 换图 → 拉新图;换 emoji / 移除 → 404,旧 objectURL 随之回收
  }
  const pickIconImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || busy) return
    if (file.size > 1_048_576) { setError(t('projectProfile.iconTooLarge')); return }
    setBusy('icon'); clear()
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error || new Error('read failed'))
        reader.readAsDataURL(file)
      })
      applyIcon(await uploadProjectIcon(homeTarget(), session.id, dataUrl))
      setNotice(t('projectProfile.iconSaved'))
    } catch (e: any) { setError(String(e?.message || e)) } finally { setBusy('') }
  }
  /** emoji → 设为图标;null(选择器里的「移除图标」)→ 回默认。原来是导入的图片由引擎一并删掉(图片住在项目目录里,不留孤儿文件)。 */
  const pickIconEmoji = async (emoji: string | null) => {
    setIconPick(null)
    if (busy || (emoji ?? undefined) === icon) return
    setBusy('icon'); clear()
    try {
      applyIcon(await (emoji ? setProjectIconEmoji(homeTarget(), session.id, emoji) : deleteProjectIcon(homeTarget(), session.id)))
      setNotice(t(emoji ? 'projectProfile.iconSaved' : 'projectProfile.iconRemoved'))
    } catch (e: any) { setError(String(e?.message || e)) } finally { setBusy('') }
  }
  const joinCreations = async () => {
    if (busy) return
    setBusy('adopt'); clear()
    try {
      const r = await addToCreations(dir, dir, false)
      setInCreations(true)
      setNotice(t('projectProfile.creation.added', { name: r.name }))
    } catch (e: any) { setError(String(e?.message || e)) } finally { setBusy('') }
  }
  const init = async () => {
    if (busy) return
    setBusy('init'); clear()
    try {
      const r = await initProjectContext(homeTarget(), session.id)
      setCtx(r.context)
      setNotice(t('projectProfile.initialized', { dir: r.context.workspaceDirName }))
    } catch (e: any) { setError(String(e?.message || e)) } finally { setBusy('') }
  }
  // ── Git 动作(用户点了才做;引擎按 sessionId 绑定目录,做完连同新的上下文一起回)──
  /** 失败的四种样子:① 带机器码 → 本地化(untrusted_config 附「信任并继续」= 带 trust 重跑同一个动作);② 404 = 引擎太旧;
   *  ③ 其余 4xx → 引擎原话;④ 超时 / 断连 / 5xx → 动作可能已经做完:如实说「结果未确认」并重读状态,别让用户照「失败」去重试
   *  (重试 = 重复提交、再跑一遍钩子)。 */
  const gitErrorOf = (e: any, retry?: () => void): GitErr => {
    // git 进程超时(引擎回的是 400 + git_timeout):提交 / 推送可能已经做完了 —— 与断连同样按「结果未确认」处理并重读
    if (e?.code === 'git_timeout') { setReloadAt((n) => n + 1); return { message: t('projectProfile.git.unconfirmed'), info: typeof e?.info === 'string' ? e.info : undefined } }
    // 提交已经落下但复核不过(钩子加了清单外的东西)/ 提交过程中仓库被别的东西改了、没法确认:不猜、不撤,说清楚并重读
    if (e?.code === 'commit_unverified' || e?.code === 'hook_changed_commit') { setReloadAt((n) => n + 1); return { message: t(`projectProfile.git.err.${e.code}`), info: typeof e?.info === 'string' ? e.info : undefined } }
    // 5xx 先按状态判(哪怕带着机器码):动作可能已经做完
    if (e?.status >= 500) { setReloadAt((n) => n + 1); return { message: t('projectProfile.git.unconfirmed'), info: String(e?.message || e) } }
    // 这个人在 Forsion Git 还没有账号:info 是站点地址 —— 不当原文贴出来,给一个「打开 Forsion Git」
    if (e?.code === 'forsion_git_needs_setup') return { message: t('projectProfile.git.err.forsion_git_needs_setup'), ...(typeof e?.info === 'string' && /^https:\/\//i.test(e.info) ? { link: e.info } : {}) }
    // 远端是 GitHub、git 自己认证失败、而绑定的账号给不出凭据:出路是去账户中心绑定 / 重新绑定
    if (e?.code === 'github_not_linked' || e?.code === 'github_relink_required') return { message: t(`projectProfile.git.err.${e.code}`), linkGithub: true }
    // 带去的账号和这台电脑自己的凭据都被拒:推送去向在 GitHub 上(引擎替他带绑定账号)时,出路之一是换绑一个有权限的 GitHub 账号
    if (e?.code === 'credential_denied') return { message: t('projectProfile.git.err.credential_denied'), info: typeof e?.info === 'string' && e.info ? e.info : undefined, linkGithub: remoteList?.find((r) => r.name === git?.pushRemote)?.auth === 'github' }
    // 拉取时已经 fetch 过了才发现两边各有新提交 / 本地改动挡着:领先落后的数变了,重读一次
    if (e?.code === 'diverged' || e?.code === 'dirty_worktree' || e?.code === 'not_embedded') setReloadAt((n) => n + 1)
    // 内嵌仓挡住提交:Git 卡片上就有三选一那一块(老引擎没有 embedded 清单 → 照旧只说原因);重读一次让那一块出来
    if (e?.code === 'embedded_repo') {
      setReloadAt((n) => n + 1)
      if (git?.embedded?.length) return { message: `${t('projectProfile.git.err.embedded_repo')} ${t('projectProfile.git.emb.pointer')}`, info: typeof e?.info === 'string' && e.info ? e.info : undefined }
    }
    if (typeof e?.code === 'string') return {
      message: GIT_ERROR_CODES.has(e.code) ? t(`projectProfile.git.err.${e.code}`) : String(e?.message || e),
      info: typeof e?.info === 'string' && e.info ? e.info : undefined,
      // untrusted_transport:仓库自带网络配置(代理 / 证书校验),引擎不肯经它带上登录凭据 —— 同一个「信任并继续」
      ...((e.code === 'untrusted_config' || e.code === 'untrusted_transport') && retry ? { retry } : {}),
    }
    if (e?.status === 404) return { message: t('projectProfile.git.err.unsupported') }
    if (e?.status && e.status < 500) return { message: String(e?.message || e) }
    setReloadAt((n) => n + 1)
    return { message: t('projectProfile.git.unconfirmed'), info: String(e?.message || e) }
  }
  /** 动作做完但引擎没读出新上下文(context:null)→ 照成功处理,自己重读。 */
  const applyContext = (value: ProjectContext | null) => { if (value) setCtx(value); else setReloadAt((n) => n + 1) }
  /** 写动作的回包:上下文照旧;点开的是别的仓时用回来的 repoGit,没有(null = 做完了但重读失败)就自己重读。 */
  const applyResult = (r: { context: ProjectContext | null; repoGit?: GitSummary | null }) => {
    applyContext(r.context)
    if (!selId) return
    if (r.repoGit) setRepoGit({ id: selId, git: r.repoGit })
    else setReloadAt((n) => n + 1)
  }
  const gitRun = async <T,>(key: string, action: (trust: boolean) => Promise<T>, done: (value: T) => void, trust = false): Promise<void> => {
    if (busy) return
    const seq = selSeq.current
    setBusy(key); clear(); setGitErr(null)
    try { const value = await action(trust); if (seq === selSeq.current) done(value); else setReloadAt((n) => n + 1) }
    catch (e: any) { if (seq === selSeq.current) setGitErr(gitErrorOf(e, () => { void gitRun(key, action, done, true) })); else setReloadAt((n) => n + 1) }
    finally { setBusy('') }
  }
  const gitInit = () => gitRun('git-init', () => gitInitProject(homeTarget(), session.id), (r) => {
    applyContext(r.context)
    setNotice(t(r.createdGitignore ? 'projectProfile.git.initDoneIgnore' : 'projectProfile.git.initDone'))
  })
  const trustRepo = () => gitRun('git-trust', () => gitTrustProject(homeTarget(), gref), (r) => {
    applyResult(r)
    setNotice(t('projectProfile.git.trustedNotice'))
  })
  /** 让会话自己的模型写提交信息。关掉提交框 / 再点一次 → 旧的那次回来也不落(genSeq)。 */
  const generateMessage = async (trust = false) => {
    const seq = ++genSeq.current
    setGenerating(true); setGitErr(null)
    try {
      const message = await generateGitCommitMessage(homeTarget(), gref, trust)
      if (seq === genSeq.current) setCommitDraft((d) => (d === null ? d : message))
    } catch (e: any) {
      if (seq === genSeq.current) setGitErr(gitErrorOf(e, () => { void generateMessage(true) }))
    } finally {
      if (seq === genSeq.current) setGenerating(false)
    }
  }
  /** 打开提交框:先拿这次会提交的**完整**清单(有已暂存的只列已暂存的)给用户过目,再让模型写信息。 */
  const openCommit = async (trust = false) => {
    clear(); setGitErr(null); setCommitDraft(''); setPending(null)
    const seq = ++genSeq.current
    setGenerating(true)
    try {
      const list = await gitPendingProject(homeTarget(), gref, trust)
      if (seq !== genSeq.current) return
      setPending(list)
      if (!list.total) { setCommitDraft(null); setGitErr({ message: t('projectProfile.git.err.nothing_to_commit') }); return }
      const message = await generateGitCommitMessage(homeTarget(), gref, trust)
      if (seq === genSeq.current) setCommitDraft((d) => (d === null ? d : message))
    } catch (e: any) {
      if (seq === genSeq.current) setGitErr(gitErrorOf(e, () => { void openCommit(true) }))
    } finally {
      if (seq === genSeq.current) setGenerating(false)
    }
  }
  const closeCommit = () => { genSeq.current++; setGenerating(false); setCommitDraft(null); setPending(null); setGitErr(null) }
  const commit = () => {
    const message = commitDraft?.trim()
    if (!message) return
    void gitRun('git-commit', (trust) => gitCommitProject(homeTarget(), gref, message, pending?.token, trust).catch(async (e) => {
      // 看完之后改动又变了:重新列出这次会提交的东西(保留已写好的信息),让用户再过目一次
      if (e?.code === 'changes_changed') await gitPendingProject(homeTarget(), gref).then(setPending).catch(() => {})
      // 提交可能已经落下(复核不过 / 没法确认 / 超时 / 断连 / 5xx):收起提交框,再点一次 = 重复提交
      const landed = ['hook_changed_commit', 'commit_unverified', 'git_timeout'].includes(e?.code) || !(e?.status && e.status < 500)
      if (landed) { setCommitDraft(null); setPending(null) }
      throw e
    }), (r) => {
      applyResult(r); setCommitDraft(null); setPending(null)
      setNotice(t(r.commit.stagedOnly ? 'projectProfile.git.committedStaged' : 'projectProfile.git.committed', { subject: r.commit.subject }))
    })
  }
  const newBranch = async () => {
    if (busy) return
    const prefix = await getGitSettings(homeTarget()).then((r) => r.settings.branchPrefix).catch(() => '')
    const name = (await askString(t('projectProfile.git.newBranchTitle'), prefix, { label: t('projectProfile.git.newBranchLabel'), confirmLabel: t('projectProfile.git.newBranchConfirm') }))?.trim()
    if (!name || name === prefix) return
    await gitRun('git-branch', (trust) => gitCreateProjectBranch(homeTarget(), gref, name, trust), (r) => {
      applyResult(r)
      setNotice(t('projectProfile.git.branched', { branch: r.branch }))
    })
  }
  /** 带去的账号被拒、这次是照这台电脑自己的凭据成的(引擎的凭据回退):结果里写明用的是谁的。 */
  const ownNote = (own?: boolean): string => (own ? ` · ${t('projectProfile.git.ownCredentials')}` : '')
  const push = () => gitRun('git-push', (trust) => gitPushProject(homeTarget(), gref, trust), (r) => {
    applyResult(r)
    setNotice(t('projectProfile.git.pushed', { target: r.target }) + ownNote(r.ownCredentials))
  })
  /** 「远端」卡片:只推送这一次(推到那个远端的同名分支,不改推送去向)。 */
  const pushOnce = (remote: string) => gitRun('git-push', (trust) => gitPushProject(homeTarget(), gref, trust, remote), (r) => {
    applyResult(r)
    setNotice(t('projectProfile.git.pushed', { target: r.target }) + ownNote(r.ownCredentials))
  })
  /** 「远端」卡片:以后推送到这里(当前分支的上游改成它,只写配置)。 */
  const setPushTarget = (remote: string) => gitRun('git-push-target', () => gitSetPushTargetProject(homeTarget(), gref, remote), (r) => {
    applyResult(r)
    setNotice(t('projectProfile.git.targetSet', { remote: r.pushTarget.remote }))
  })
  // 项目这一份的「重写」发给这个项目的载体会话(和「生成」同一条路);本机直连、非计划模式才有 manage_human
  const carrierCfg = s.configBySession[session.id] || session.agent_config
  const rewriteHuman = (key: 'projectPrompt' | 'agentPrompt') => humanRewritable(carrierCfg) ? () => {
    if (current !== session.id) useApp.getState().setActiveId(session.id)
    void useApp.getState().send(t(`human.rewrite.${key}`), [], undefined, undefined, undefined, session.id)
  } : null
  // 「同时适用」的那几份长期说明:只有载体会话的 Agent 自己那份能从这里重写(别的 Agent 的那份它不该改),其余不出这一项
  const carrierSlug = carrierCfg?.agentSlug || carrierCfg?.soloAgentSlug || s.defaultSlug
  const pull = () => gitRun('git-pull', (trust) => gitPullProject(homeTarget(), gref, trust), (r) => {
    applyResult(r)
    setNotice((r.pull.updated ? t('projectProfile.git.pulled', { count: r.pull.commits, upstream: r.pull.upstream }) : t('projectProfile.git.pullNothing', { upstream: r.pull.upstream })) + ownNote(r.pull.ownCredentials))
  })
  /** 去账户中心的「账号安全」绑定 GitHub(那里要先确认是账号本人,所以不在桌面端另做一套)。没有这个宿主入口的端(网页)= undefined,按钮不出现,文案里写了去哪。 */
  const linkGithub = window.tangu?.openAccountCenter ? () => { void window.tangu!.openAccountCenter!('security') } : undefined
  /** 发布到 Forsion Git:仓库名让用户过目(预填由文件夹名整理出来的;中文文件夹名整理不出来,留空让他填)。 */
  const publish = async () => {
    if (busy || !publishTo) return
    const name = (await askString(t('projectProfile.git.publishTitle'), publishTo.name, { label: t('projectProfile.git.publishLabel', { site: publishTo.webUrl.replace(/^https:\/\//i, '') }), confirmLabel: t('projectProfile.git.publishConfirm') }))?.trim()
    if (!name) return
    await gitRun('git-publish', (trust) => gitPublishProject(homeTarget(), gref, name, trust), (r) => {
      applyResult(r)
      setNotice(t('projectProfile.git.published', { url: r.publish.url }))
    })
  }
  /** 发布到 GitHub:没绑定时不发请求,先说去绑定;绑了的让用户过目仓库名(会在哪个账号下建私有仓库写在对话框里)。 */
  const publishGithub = async () => {
    const to = hosting?.github
    if (busy || !to) return
    if (!to.linked) { setGitErr({ message: t('projectProfile.git.publishGithubNeedsLink'), linkGithub: true }); return }
    const name = (await askString(t('projectProfile.git.publishGithubTitle'), to.name, { label: t('projectProfile.git.publishGithubLabel', { login: to.login ?? '' }), confirmLabel: t('projectProfile.git.publishConfirm') }))?.trim()
    if (!name) return
    await gitRun('git-publish-github', (trust) => gitPublishGithubProject(homeTarget(), gref, name, trust), (r) => {
      applyResult(r)
      setNotice(t('projectProfile.git.published', { url: r.publish.url }))
    })
  }
  /** 连接已有远端:贴一个仓库地址;引擎当场连一次,连不上不会留下半截配置。 */
  const connectRemote = async () => {
    if (busy) return
    const url = (await askString(t('projectProfile.git.connectRemoteTitle'), '', { label: t('projectProfile.git.connectRemoteLabel'), confirmLabel: t('projectProfile.git.connectRemoteConfirm') }))?.trim()
    if (!url) return
    await gitRun('git-remote', (trust) => gitConnectRemoteProject(homeTarget(), gref, url, trust), (r) => {
      applyResult(r)
      setNotice(r.remote.upstream ? t('projectProfile.git.connectedUpstream', { upstream: r.remote.upstream }) : t('projectProfile.git.connected'))
    })
  }
  /** 「添加远端…」:去向在对话框里选(Forsion Git / GitHub 新建私有仓库,或贴一个已有地址);动作照走 gitRun。
   *  已经有远端时多一个「以后推送到这里」,缺省勾上;新远端由引擎按站点起名,原来的不动。 */
  const addRemote = async () => {
    if (busy) return
    const hasRemotes = !!remoteList?.length
    const choice = await askAddRemote(() => getGitHosting(homeTarget(), gref).then((h) => ({
      forsion: h?.forsionGit ? { name: h.forsionGit.name } : null,
      github: h?.github ? { linked: h.github.linked, login: h.github.login, name: h.github.name } : null,
      connect: !!h?.connect, hasRemotes,
    })))
    if (!choice) return
    const published = (r: { publish: { url: string }; context: ProjectContext | null; repoGit?: GitSummary | null }) => { applyResult(r); setNotice(t('projectProfile.git.published', { url: r.publish.url })) }
    if (choice.kind === 'forsion') await gitRun('git-add-remote', (trust) => gitPublishProject(homeTarget(), gref, choice.value, trust, choice.target), published)
    else if (choice.kind === 'github') await gitRun('git-add-remote', (trust) => gitPublishGithubProject(homeTarget(), gref, choice.value, trust, choice.target), published)
    else await gitRun('git-add-remote', (trust) => gitConnectRemoteProject(homeTarget(), gref, choice.value, trust, choice.target), (r) => {
      applyResult(r)
      setNotice(r.remote.upstream ? t('projectProfile.git.connectedUpstream', { upstream: r.remote.upstream }) : t(r.remote.target === false ? 'projectProfile.git.connected' : 'projectProfile.git.connectedTarget'))
    })
  }
  const copyRemote = (url: string) => { void navigator.clipboard?.writeText(url).then(() => { setNotice(t('projectProfile.git.copiedUrl')) }) }
  /** 仓里没登记的内嵌仓三选一。子模块要内嵌仓有远端:没有的话引擎回 no_remote,这里换成说清楚的那句(不是「推送不了」)。 */
  const resolveEmbedded = (path: string, how: 'exclude' | 'ignore' | 'submodule') => gitRun('git-emb', (trust) => gitEmbeddedProject(homeTarget(), gref, path, how, trust).catch((e) => {
    if (e?.code === 'no_remote' && how === 'submodule') throw Object.assign(new Error(t('projectProfile.git.err.submodule_no_remote', { path })), { status: 400 })
    throw e
  }), (r) => {
    applyResult(r)
    setNotice(t(`projectProfile.git.emb.done.${how}`, { path: r.embedded?.path || path }))
  })
  /** 清单 ↔ 某个仓:手里那个仓的提交框、报错、托管状态一并收起。 */
  const pickRepo = (id: string | null) => {
    genSeq.current++; selSeq.current++; setGenerating(false); setCommitDraft(null); setPending(null); setGitErr(null); setHosting(null)
    setRepoSel(id)
  }
  /** 清单上一个仓的状态行:分支 · 改动(或没提交过 / 领先落后 / 与上游一致)· 推去哪个站。 */
  const repoStatus = (r: ProjectRepoInfo): string => [
    r.detached ? t('projectProfile.git.detached') : r.branch,
    r.noCommits ? t('projectProfile.git.noCommits')
      : r.changesUnread ? t('projectProfile.git.unread')
      : r.changes ? t('projectProfile.git.changeCount', { count: r.changes })
      : r.ahead || r.behind ? [r.ahead ? t('projectProfile.git.ahead', { count: r.ahead }) : '', r.behind ? t('projectProfile.git.behind', { count: r.behind }) : ''].filter(Boolean).join(' · ')
      : r.upstream ? t('projectProfile.git.inSync') : '',
    r.remoteHost === 'forsion' ? 'Forsion Git' : r.remoteHost === 'github' ? 'GitHub' : r.remoteHost === 'other' ? t('projectProfile.git.otherSite') : r.remoteHost === null ? t('projectProfile.git.noRemoteYet') : '',
  ].filter(Boolean).join(' · ')
  const generate = () => {
    if (!ctx || sessionRunning) return
    clear()
    // 从侧栏「查看详情」进来时载体不是当前会话:先切过去,生成过程用户看得见(切会话会让右栏回到跟随,仍是这个项目)
    if (current !== session.id) useApp.getState().setActiveId(session.id)
    void useApp.getState().send(t('projectProfile.generatePrompt', { file: relDoc }), [], undefined, undefined, undefined, session.id)
    setNotice(t('projectProfile.generateSent'))
  }
  const save = async () => {
    if (busy || !dirty || !ctx) return
    setBusy('save'); clear()
    try {
      if (docDirty) {
        const r = await putProjectDoc(homeTarget(), session.id, docDraft, ctx.doc.mtimeMs)
        setCtx((c) => (c ? { ...c, doc: { ...c.doc, path: r.path, exists: true, content: docDraft, mtimeMs: r.mtimeMs, bytes: new TextEncoder().encode(docDraft).length } } : c))
        setDocDirty(false)
      }
      if (settingsDirty) {
        const saved = await putProjectSettings(homeTarget(), session.id, settingsDraft)
        setCtx((c) => (c ? { ...c, settings: saved } : c))
        useApp.getState().rememberProjectSettings(dir, saved)
        setSettingsDirty(false)
      }
      setNotice(t('projectProfile.saved'))
    } catch (e: any) { setError(e?.status === 409 ? t('projectProfile.docConflict') : String(e?.message || e)) } finally { setBusy('') }
  }
  const submitSkill = async () => {
    if (!skillForm || busy) return
    setBusy('skill'); clear()
    try {
      await createProjectSkill(homeTarget(), session.id, skillForm)
      setSkillForm(null)
      setReloadAt((n) => n + 1)
      setNotice(t('projectProfile.skillCreated'))
    } catch (e: any) { setError(String(e?.message || e)) } finally { setBusy('') }
  }

  const agentOf = (slug: string) => s.agents.find((a) => a.slug === slug)
  const collaborationSlugs = config.engineId || config.soloEngineId ? [] : config.groupChat || config.teamSlug
    ? [...new Set(config.groupAgents || s.teams.find(team => team.slug === config.teamSlug)?.members.map(m => m.slug) || [])]
    : [config.agentSlug || s.defaultSlug]
  const teamOf = (slug: string) => s.teams.find((team) => team.slug === slug)
  const executorLabel = (ex: ProjectExecutor): string => ex.kind === 'agent' ? agentName(agentOf(ex.id)) || ex.id
    : ex.kind === 'team' ? teamOf(ex.id)?.name || ex.id
    : ex.kind === 'party' ? ex.sessions[0]?.title || t('projectProfile.party')
    : s.engines.find((e) => e.id === ex.id)?.name || ex.id
  const executorPortrait = (ex: ProjectExecutor): ReactNode => {
    if (ex.kind === 'agent') return <AgentAvatar name={agentName(agentOf(ex.id)) || ex.id} url={s.avatars[ex.id]} fill />
    if (ex.kind === 'engine') return <TerminalSquare size={26} strokeWidth={1.2} />
    const team = ex.kind === 'team' ? teamOf(ex.id) : undefined
    if (team && s.teamAvatars[team.slug] && isTeamImageAvatar(team.avatar)) return <img src={s.teamAvatars[team.slug]} alt="" />
    if (team?.avatar && !isTeamImageAvatar(team.avatar)) return <span aria-hidden="true">{team.avatar}</span>
    const cfg = s.configBySession[ex.sessions[0]?.id] || ex.sessions[0]?.agent_config
    const slugs = team ? team.members.map((m) => m.slug) : cfg?.groupAgents || []
    return slugs.length ? <AvatarStack size={38} items={slugs.map((slug) => ({ slug, name: agentName(agentOf(slug)) || slug, avatarUrl: s.avatars[slug] }))} /> : <Users size={26} strokeWidth={1.2} />
  }
  const isDefault = (ex: ProjectExecutor) => (ex.kind === 'agent' && ctx?.settings?.defaultAgent === ex.id) || (ex.kind === 'team' && ctx?.settings?.defaultTeam === ex.id)
  const q = query.trim().toLowerCase()
  const listed = new Set(executors.map((ex) => ex.key))
  const agentCandidates = s.agents.filter((a) => a.createdBy !== 'system' && !listed.has(`agent:${a.slug}`) && `${agentNames(a).join(' ')} ${a.description} ${a.slug}`.toLowerCase().includes(q))
  const teamCandidates = s.teams.filter((team) => !listed.has(`team:${team.slug}`) && team.members.length >= 2 && `${team.name} ${team.description} ${team.slug}`.toLowerCase().includes(q))
  // 头部(分支芯片 / 图标)说的是项目自己;Git 页说的是点开的那个仓(git)
  const ownGit = ctx?.git
  const ownChanges = ownGit?.repo ? ownGit.changesTotal ?? 0 : 0
  const changeCount = git?.repo ? git.changesTotal ?? 0 : 0
  const subRepoName = git?.scope ? selRepo?.name || (git.root || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || '' : ''
  // 「推送」推去哪里(有远端卡片的引擎):按钮上写站名,几个远端都不是 origin、也没上游时不给按钮(卡片里挑一个「以后推送到这里」);
  // 上游写的是网址 / 已删的远端名(不在列表里)→ 照样给按钮,不写站名,悬停看得到去向(引擎照那里推)
  const pushTarget = remoteList?.find((r) => r.name === git?.pushRemote)
  const pushLabel = pushTarget
    ? git?.ahead ? t('projectProfile.git.pushToCount', { site: siteName(pushTarget, t), count: git.ahead }) : t('projectProfile.git.pushTo', { site: siteName(pushTarget, t) })
    : git?.ahead ? t('projectProfile.git.pushCount', { count: git.ahead }) : t('projectProfile.git.push')
  const docStatus = !ctx ? null : !ctx.doc.exists ? <span className="project-chip">{t('projectProfile.docMissing')}</span>
    : <>{ctx.doc.truncated ? <span className="project-chip warn">{t('projectProfile.docTruncated')}</span> : <span className="project-chip ok"><Check size={11} />{t('projectProfile.docActive')}</span>}
      {ctx.doc.sources.length > 1 && <span className="project-chip" title={ctx.doc.sources.filter((p) => p !== ctx.doc.path).join('\n')}>{t('projectProfile.docOthers', { count: ctx.doc.sources.length - 1 })}</span>}</>

  // 「当前会话」那一行点开 = 真正的当前会话:跟随模式下就是 session(用传进来的实时 config);侧栏「查看详情」时 session 只是借来的载体
  const currentOf = (ex: ProjectExecutor): SessionRecord | undefined => (!ex.current ? undefined : current === session.id ? session : ex.sessions.find((x) => x.id === current))
  const detailFor = (ex: ProjectExecutor): ReactNode => {
    const cur = currentOf(ex)
    if (ex.kind === 'agent') { const agent = agentOf(ex.id); return agent ? renderAgent(agent, cur ? cur.id : ex.sessions[0]?.id) : null }
    if (ex.kind === 'team' || ex.kind === 'party') {
      const target = cur || ex.sessions[0]
      return target ? renderTeam(target, (target === session ? config : s.configBySession[target.id]) || target.agent_config || {}) : null
    }
    return null
  }

  return <section ref={rootRef} className="team-profile project-profile" data-project-profile={dir}>
    <div className="team-profile-main" hidden={!!selected}>
      <header className="team-profile-hero">
        {/* 图标与 TEAM 头部同一套:点图标导入图片(存进项目的 .tangu/),角上笑脸开 emoji 选择器(内含「移除图标」)。 */}
        <div className="agent-portrait-slot">
          <label className="team-profile-emblem agent-portrait-edit" title={t('projectProfile.iconImageHint', { dir: ctx?.workspaceDirName || '.tangu' })} aria-busy={busy === 'icon' || undefined}>
            <ProjectIcon path={dir} fallback={ownGit?.repo ? <FolderGit2 size={26} strokeWidth={1.5} /> : <Folder size={26} strokeWidth={1.5} />} />
            <span className="agent-portrait-badge" aria-hidden="true">{busy === 'icon' ? <Loader2 size={10} className="spin" /> : <ImageUp size={10} />}</span>
            <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" aria-label={t('projectProfile.iconChange')} disabled={!!busy || !ctx} onChange={(e) => void pickIconImage(e)} />
          </label>
          <button type="button" className="agent-portrait-remove" data-project-icon-emoji title={t('projectProfile.iconEmoji')} aria-label={t('projectProfile.iconEmoji')} disabled={!!busy || !ctx} onClick={(e) => setIconPick({ x: e.clientX, y: e.clientY })}><Smile size={10} /></button>
        </div>
        {/* 选择器自身是 position:fixed 却不 portal;右栏祖先带 backdrop-filter 会把 fixed 的参照系换掉 → 挂到 body。 */}
        {iconPick && createPortal(<IconPicker x={iconPick.x} y={iconPick.y} current={icon ?? null} onPick={(em) => void pickIconEmoji(em)} onClose={() => setIconPick(null)} />, document.body)}
        <div className="team-profile-identity"><h3>{t('projectProfile.kind')}</h3>
          <input className="agent-character-name team-profile-name" aria-label={t('projectProfile.name')} title={workspace.name} value={nameDraft} maxLength={100} disabled={!!busy} readOnly={!!workspace.system}
            onChange={(e) => setNameDraft(e.target.value)} onBlur={() => void commitName()} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { setNameDraft(workspace.name); e.currentTarget.blur() } }} />
          <span className={`agent-state${running ? ' working' : ''}`}><i />{t(!s.connected ? 'agentProfile.offline' : running ? 'projectProfile.status.working' : 'projectProfile.status.idle')}
            <span>· {t('projectProfile.sessions', { count: executors.reduce((n, ex) => n + ex.sessions.length, 0) })}</span>
            {ownGit?.repo && <span className="project-branch" title={ownGit.detached ? t('projectProfile.git.detached') : ownGit.branch}><GitBranch size={10} /><span>{ownGit.branch}</span>{ownChanges > 0 && <span>*</span>}</span>}
          </span></div>
        <button className="profile-expand" title={t('projectProfile.open')} aria-label={t('projectProfile.open')} onClick={() => openSpecial('workspace', workspace.key)}><ExternalLink size={15} /></button>
      </header>
      <p className="team-profile-location project-profile-path"><button type="button" title={dir} onClick={() => reveal(dir)}>{shortenPath(dir, s.homeDir)}</button>
        {inCreations
          ? <button type="button" className="project-creation-action" data-project-creation="done" onClick={openCreationsPage}><AppWindow size={12} />{t('creation.card.openCreations')}</button>
          : canAdopt && <button type="button" className="project-creation-action" data-project-creation="add" title={t('projectProfile.creation.addHint')} disabled={!!busy} onClick={() => void joinCreations()}>{busy === 'adopt' ? <Loader2 size={12} className="spin" /> : <FolderInput size={12} />}{t('creation.card.add')}</button>}</p>
      <nav ref={navRef} className="agent-section-nav" aria-label={t('projectProfile.navigation')} role="tablist" onKeyDown={(e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        const index = TABS.findIndex((x) => x.id === tab)
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : (index + (e.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length
        setTab(TABS[next].id); (e.currentTarget.children[next] as HTMLElement).focus()
      }}>{TABS.map(({ id, icon: Icon }) => <button key={id} role="tab" aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} className={tab === id ? 'selected' : ''} onClick={() => setTab(id)}><Icon size={14} /><span>{t(`projectProfile.tab.${id}`)}</span></button>)}</nav>
      <fieldset disabled={!!busy} className="team-profile-fields" key={tab}>
        {loadError && <p className="agent-profile-error" role="alert" style={{ paddingTop: 16 }}>{loadError} <button className="profile-text-action" onClick={() => setReloadAt((n) => n + 1)}>{t('projectProfile.retry')}</button></p>}
        {tab === 'human' && <>
          <HumanCollaborationPanel engine={homeTarget()} cfg={s.cfg} target={{ kind: 'project', sessionId: session.id }} name={workspace.name} running={running} jump={humanJump} onRewrite={rewriteHuman('projectPrompt')} />
          {collaborationSlugs.map(slug => <details className="human-inherited" key={slug}><summary>{t('human.inherited', { name: agentName(agentOf(slug)) || slug })}</summary>
            <HumanCollaborationPanel engine={homeTarget()} cfg={s.cfg} target={{ kind: 'agent', slug }} name={agentName(agentOf(slug)) || slug} running={running} onRewrite={slug === carrierSlug ? rewriteHuman('agentPrompt') : undefined} />
          </details>)}
        </>}
        {tab === 'agents' && <>
          <div className="team-lineup-toolbar"><p className="team-profile-caption">{t('projectProfile.agentsHint')}</p><button className="team-member-add" onClick={() => setPicker(!picker)} aria-expanded={picker}><Plus size={24} strokeWidth={1.5} /><span>{t('projectProfile.add')}</span></button></div>
          {picker && <div className="team-candidate-picker"><div className="team-candidate-heading"><label className="agents-search"><Search size={13} /><input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('agentProfile.search')} placeholder={t('agentProfile.search')} /></label><button aria-label={t('projectProfile.closePicker')} onClick={() => setPicker(false)}><X size={14} /></button></div>
            <p className="team-profile-caption">{t('projectProfile.addHint')}</p>
            <div className="team-candidates project-candidates">
              {agentCandidates.map((a) => <button key={a.slug} onClick={() => startWith({ kind: 'agent', slug: a.slug })}><AgentAvatar name={agentName(a)} url={s.avatars[a.slug]} size={16} className="agent-avatar-mini" /><span><strong>{agentName(a)}</strong><small>{a.description}</small></span><MessageSquarePlus size={14} /></button>)}
              {teamCandidates.map((team) => <button key={team.slug} onClick={() => startWith({ kind: 'team', team })}><Users size={16} /><span><strong>{team.name}</strong><small>{team.description || team.members.map((m) => agentName(agentOf(m.slug)) || m.slug).join(' · ')}</small></span><MessageSquarePlus size={14} /></button>)}
              {!agentCandidates.length && !teamCandidates.length && <p className="agent-profile-muted">{t('projectProfile.noCandidates')}</p>}
            </div></div>}
          <div className="team-lineup">{executors.map((ex) => {
            const canOpen = ex.kind !== 'engine' && (ex.kind !== 'agent' || !!agentOf(ex.id))
            const team = ex.kind === 'team' ? teamOf(ex.id) : undefined
            return <article className="team-member project-executor" key={ex.key} data-project-executor={ex.key}>
              <button className="team-member-open" disabled={!canOpen} onClick={() => open(ex.key)} aria-label={[`${t('projectProfile.inspect')} ${executorLabel(ex)}`, ex.current && t('projectProfile.current'), isDefault(ex) && t('projectProfile.isDefault')].filter(Boolean).join(' · ')}>
                <span className="team-member-portrait">{executorPortrait(ex)}</span>
                <strong><span>{executorLabel(ex)}</span>{(ex.current || isDefault(ex)) && <span className="project-executor-tags">{ex.current && <em className="project-executor-tag is-text" title={t('projectProfile.current')}>{t('projectProfile.current')}</em>}{isDefault(ex) && <em className="project-executor-tag" title={t('projectProfile.isDefault')}><Star size={10} /></em>}</span>}</strong>
                <span className={`team-member-status ${ex.running ? 'working' : 'idle'}`}>{t(ex.running ? 'projectProfile.status.working' : ex.kind === 'party' ? 'projectProfile.party' : ex.kind === 'engine' ? 'projectProfile.engine' : 'projectProfile.status.idle')} · {t('projectProfile.sessions', { count: ex.sessions.length })}{ex.lastActive ? ` · ${t('projectProfile.lastActive', { time: formatRelative(ex.lastActive, { now, locale }) })}` : ''}</span>
                {canOpen && <ChevronRight size={14} className="team-member-chevron" />}
              </button>
              {(ex.kind === 'agent' || (ex.kind === 'team' && team)) && <div className="project-inline-actions">
                <button type="button" onClick={() => (ex.kind === 'agent' ? startWith({ kind: 'agent', slug: ex.id }) : team && startWith({ kind: 'team', team }))}><MessageSquarePlus size={13} />{t('projectProfile.startWith')}</button>
                <button type="button" className={isDefault(ex) ? 'is-default' : ''} aria-pressed={isDefault(ex)} disabled={!ctx} onClick={() => void saveDefaultExecutor(isDefault(ex) ? {} : ex.kind === 'agent' ? { defaultAgent: ex.id } : { defaultTeam: ex.id })}><Star size={13} />{t(isDefault(ex) ? 'projectProfile.isDefault' : 'projectProfile.setDefault')}</button>
              </div>}
            </article>
          })}</div>
        </>}
        {tab === 'settings' && ctx && <div className="project-section">
          <section className="project-card" data-project-doc>
            <div className="project-card-head"><div><h3><FileText size={13} style={{ verticalAlign: -2, marginRight: 5 }} />{t('projectProfile.instructions')}</h3><small title={ctx.doc.path}>{relDoc}</small><div className="project-chips">{docStatus}</div></div>
              {ctx.doc.exists && <button type="button" title={t('projectProfile.reveal')} aria-label={t('projectProfile.reveal')} onClick={() => reveal(ctx.doc.path)}><FolderOpen size={14} /></button>}</div>
            {ctx.doc.exists && ctx.doc.tooLarge ? <p className="agent-profile-muted">{t('projectProfile.docTooLarge')}</p>
              : ctx.doc.exists || docDirty ? <ProfileTextEditor label={t('projectProfile.instructions')} rows={12} value={docDraft} maxLength={200000} placeholder={t('projectProfile.docEmpty')} onChange={(value) => { setDocDraft(value); setDocDirty(true); clear() }} hint={t('projectProfile.docHint', { names: 'AGENTS.md / CLAUDE.md' })} />
              : <>
                <p className="agent-profile-muted">{t('projectProfile.docEmpty')}</p>
                <div className="project-card-actions">
                  <button type="button" className="btn ghost sm" onClick={() => void init()}>{busy === 'init' ? <Loader2 size={13} className="spin" /> : <Plus size={13} />}{t('projectProfile.init', { file: relDoc })}</button>
                  <button type="button" className="btn primary sm" disabled={sessionRunning || !s.connected} title={sessionRunning ? t('projectProfile.generateBusy') : undefined} onClick={generate}><Sparkles size={13} />{t('projectProfile.generate')}</button>
                </div>
                <p className="agent-profile-muted">{t('projectProfile.docHint', { names: 'AGENTS.md / CLAUDE.md' })}</p>
              </>}
          </section>
          <section className="project-card" data-project-skills>
            {deletingSkill && <UninstallDialog title={t('uninstall.skill.title', { name: deletingSkill.name })} confirmLabel={t('uninstall.delete')} note={t('uninstall.note')}
              rows={[{ icon: <Folder size={15} strokeWidth={1.8} />, title: t('uninstall.skill.folder'), sub: shortenPath(deletingSkill.path, s.homeDir), dest: t('uninstall.trash30') }]}
              onClose={() => setDeletingSkill(null)}
              onConfirm={() => { const sk = deletingSkill; void deleteProjectSkill(homeTarget(), session.id, sk.path).then((r) => { notifyUninstalled(t('uninstall.skill.done', { name: sk.name }), sk.name, { id: r.trashId, kind: 'skill', restorer: 'engine' }); return getProjectContext(homeTarget(), session.id).then(setCtx) }).catch((e: any) => setError(String(e?.message || e))) }} />}
            <div className="project-card-head"><div><h3><Sparkles size={13} style={{ verticalAlign: -2, marginRight: 5 }} />{t('projectProfile.skills')}</h3><small>{t('projectProfile.skillsHint', { dir: skillsDir })}</small></div>
              <button type="button" title={t('projectProfile.openSkills')} aria-label={t('projectProfile.openSkills')} onClick={() => void (ctx.skills.length || busy ? Promise.resolve() : initProjectContext(homeTarget(), session.id).then((r) => setCtx(r.context))).then(() => reveal(`${ctx.workspaceDir}/skills`))}><FolderOpen size={14} /></button></div>
            {ctx.skills.length ? <div className="project-list">{ctx.skills.map((skill) => <div key={`${skill.id}:${skill.legacy}`} className="project-skill-row"><button type="button" className="project-row" title={skill.path} onClick={() => reveal(`${skill.path}/SKILL.md`)}><strong>{skill.name}</strong>{skill.legacy && <small className="project-chip warn">{t('projectProfile.legacySkill')}</small>}<span style={{ gridColumn: '1 / -1' }}>{skill.description || skill.id}</span></button>
              <button type="button" className="project-skill-del" title={t('uninstall.delete')} aria-label={t('uninstall.delete')} disabled={!!busy} onClick={() => setDeletingSkill(skill)}><Trash2 size={13} /></button></div>)}</div>
              : <p className="agent-profile-muted">{t('projectProfile.noSkills')}</p>}
            {skillForm ? <form className="project-skill-form" onSubmit={(e) => { e.preventDefault(); void submitSkill() }}>
              <label>{t('projectProfile.skillFolder')}<input required autoFocus pattern="[a-z0-9][a-z0-9-]*" placeholder="my-skill" value={skillForm.slug} onChange={(e) => setSkillForm({ ...skillForm, slug: e.target.value })} /></label>
              <label>{t('agentProfile.name')}<input required value={skillForm.name} onChange={(e) => setSkillForm({ ...skillForm, name: e.target.value })} /></label>
              <label>{t('agentProfile.description')}<input value={skillForm.description} onChange={(e) => setSkillForm({ ...skillForm, description: e.target.value })} /></label>
              <label>{t('agentProfile.prompt')}<textarea required rows={6} value={skillForm.content} onChange={(e) => setSkillForm({ ...skillForm, content: e.target.value })} /></label>
              <div><button type="button" className="btn ghost sm" onClick={() => setSkillForm(null)}>{t('agentProfile.cancel')}</button><button type="submit" className="btn primary sm" disabled={!skillForm.slug.trim() || !skillForm.name.trim() || !skillForm.content.trim()}>{busy === 'skill' && <Loader2 size={13} className="spin" />}{t('projectProfile.newSkill')}</button></div>
            </form> : <div className="project-card-actions"><button type="button" className="btn ghost sm" onClick={() => { clear(); setSkillForm({ slug: '', name: '', description: '', content: '' }) }}><Plus size={13} />{t('projectProfile.newSkill')}</button></div>}
          </section>
          {ctx.memory && (() => { const mem = ctx.memory; const layered = Array.isArray(mem.topics); const topics = mem.topics ?? []; const hasDetails = topics.length > 0 || !!mem.archive?.entries.length
            return <section className="project-card" data-project-memory data-project-memory-layered={layered ? 'true' : undefined}>
            <div className="project-card-head"><div><h3>{t('projectProfile.memory')}</h3><small>{t(layered ? 'projectProfile.memoryHintLayered' : 'projectProfile.memoryHint')}</small>
              {(mem.entries.length > 0 || hasDetails) && <div className="project-chips"><span className="project-chip" data-over={mem.chars > mem.limit ? 'true' : undefined}>{layered ? t('memoryLayers.residentEntries', { count: mem.entries.length, chars: num(mem.chars), limit: num(mem.limit) }) : t('projectProfile.memoryUsage', { count: mem.entries.length, chars: mem.chars, limit: mem.limit })}</span>
                {topics.length > 0 && <span className="project-chip">{t('memoryLayers.detailCount', { n: topics.length })}</span>}</div>}</div>
              {mem.file && window.tangu?.revealHostPath && <button type="button" title={t('projectProfile.openMemory')} aria-label={t('projectProfile.openMemory')} onClick={() => reveal(mem.file!)}><FolderOpen size={14} /></button>}</div>
            {layered && mem.organize && (mem.entries.length > 0 || hasDetails) && <OrganizeBar busy={!!busy} running={organizing || mem.organize.running}
              view={{ available: mem.organize.available, running: mem.organize.running, last: mem.organize.last, history: mem.organizeHistory ?? [] }}
              onOrganize={() => void runOrganize()} onUndo={(id) => void undoOrganize(id)}
              summary={mem.organizeHistory?.[0] && !mem.organizeHistory[0].undoneAt ? t('memoryLayers.lastMoved', { moved: mem.organizeHistory[0].moved }) : t(mem.organize.available ? 'projectProfile.memoryOrganizeHint' : 'memoryLayers.noModel')} />}
            {layered && mem.chars > mem.limit && <p className="project-memory-over" data-project-memory-over>{t('projectProfile.memoryOverLine')}</p>}
            {hasDetails && mem.entries.length > 0 && <h4 className="memory-layer-head">{t('memoryLayers.resident')}</h4>}
            {mem.entries.length ? <ul className="project-list project-memory-list">{mem.entries.map((entry) => <li key={entry.id} className="project-memory-row" data-project-memory-entry={entry.id} data-pinned={entry.pinned ? 'true' : undefined}>
              {editing?.id === entry.id
                ? <textarea className="project-memory-edit" rows={1} autoFocus maxLength={300} value={editing.text} aria-label={t('projectProfile.memoryEdit')} disabled={!!busy}
                    onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void saveMemory() } else if (e.key === 'Escape') { e.preventDefault(); setEditing(null) } }} />
                : <span>{entry.content}</span>}
              <div className="project-memory-actions">
                {editing?.id === entry.id
                  ? <button type="button" title={t('projectProfile.memoryEditSave')} aria-label={t('projectProfile.memoryEditSave')} disabled={!!busy} onClick={() => void saveMemory()}>{busy === `memory:${entry.id}` ? <Loader2 size={13} className="spin" /> : <Check size={13} />}</button>
                  : <button type="button" title={t('projectProfile.memoryEdit')} aria-label={t('projectProfile.memoryEdit')} disabled={!!busy} onClick={() => { if (ctx.memory?.version) { clear(); setEditing({ id: entry.id, text: entry.content, version: ctx.memory.version }) } }}><Pencil size={13} /></button>}
                {layered && editing?.id !== entry.id && <PinButton pinned={!!entry.pinned} disabled={!!busy} onClick={() => void pinMemory(entry.id, !entry.pinned)} />}
                <button type="button" className="danger" title={editing?.id === entry.id ? t('projectProfile.memoryEditCancel') : t('projectProfile.memoryForget')} aria-label={editing?.id === entry.id ? t('projectProfile.memoryEditCancel') : t('projectProfile.memoryForget')} disabled={!!busy} onClick={() => (editing?.id === entry.id ? setEditing(null) : void forgetMemory(entry.id))}>{busy === `memory:${entry.id}` && editing?.id !== entry.id ? <Loader2 size={13} className="spin" /> : <X size={13} />}</button>
              </div>
            </li>)}</ul> : !hasDetails ? <p className="agent-profile-muted">{t('projectProfile.memoryEmpty')}</p> : null}
            {layered && <DetailTopics topics={topics.map((tp) => ({ ...tp, entries: tp.entries.map((e) => ({ id: e.id, text: e.text, by: e.by })) }))}
              archive={mem.archive ? { key: mem.archive.key, title: mem.archive.title, about: '', path: mem.archive.path, entries: mem.archive.entries.map((e) => ({ id: e.id, text: e.text, by: e.by })) } : null}
              busy={!!busy} onPinBack={(it) => void pinMemory(it.id, true)} />}
            {!!ctx.memory.candidates?.length && <div className="project-memory-pending" data-project-memory-candidates={ctx.memory.candidates.length}>
              <strong>{t('projectProfile.memoryCandidates', { count: ctx.memory.candidates.length })}</strong>
              <ul className="project-memory-list">{ctx.memory.candidates.map((c) => <li key={c.id} className="project-memory-candidate" data-project-memory-candidate={c.id}>
                <span>{c.content}</span>
                <div>
                  <button type="button" className="profile-text-action adopt" disabled={!!busy} onClick={() => void decideCandidate(c.id, 'adopt')}>{t('projectProfile.memoryAdopt')}</button>
                  <button type="button" className="profile-text-action" disabled={!!busy} onClick={() => void decideCandidate(c.id, 'dismiss')}>{t('projectProfile.memoryDismiss')}</button>
                </div>
              </li>)}</ul>
              <small>{t('projectProfile.memoryCandidatesHint')}</small>
            </div>}
            {ctx.memory.compacted && <details className="project-memory-compacted" data-project-memory-compacted={ctx.memory.compacted.removed.length}>
              <summary>{t('projectProfile.memoryCompacted', { before: ctx.memory.compacted.before.count, after: ctx.memory.compacted.after.count, when: formatRelative(ctx.memory.compacted.at, { now, locale }), count: ctx.memory.compacted.removed.length })}</summary>
              {ctx.memory.compacted.removed.length > 0 && <ul className="project-memory-list">{ctx.memory.compacted.removed.map((r) => <li key={r.id} className="project-memory-candidate" data-project-memory-removed={r.id}>
                <span>{r.content}</span>
                <div><button type="button" className="profile-text-action adopt" disabled={!!busy} onClick={() => void restoreRemoved(r.id)}>{t('projectProfile.memoryRestore')}</button></div>
              </li>)}</ul>}
              <small>{t('projectProfile.memoryCompactedHint')}</small>
            </details>}
          </section> })()}
          {ctx.plans.length > 0 && <section className="project-card" data-project-plans>
            <div className="project-card-head"><div><h3>{t('projectProfile.plans')}</h3><small>{t('projectProfile.plansHint', { dir: `${ctx.workspaceDirName}/plans` })}</small></div></div>
            <div className="project-list">{ctx.plans.map((plan) => <button type="button" key={plan.path} className="project-row" title={plan.path} onClick={() => void window.tangu?.openHostPath?.(plan.path)}><strong>{plan.title || plan.name}</strong><small>{formatRelative(plan.mtimeMs, { now, locale })}</small></button>)}</div>
          </section>}
          <section className="project-card" data-project-defaults>
            <div className="project-card-head"><div><h3>{t('projectProfile.defaults')}</h3><small>{t('projectProfile.defaultsHint')}</small></div></div>
            <label className="project-field">{t('projectProfile.defaultExecutor')}<select value={execValue} onChange={(e) => setExec(e.target.value)}>
              <option value="">{t('projectProfile.defaultNone')}</option>
              <optgroup label={t('projectProfile.agents')}>{s.agents.filter((a) => a.createdBy !== 'system').map((a) => <option key={a.slug} value={`agent:${a.slug}`}>{agentName(a)}</option>)}</optgroup>
              {s.teams.length > 0 && <optgroup label={t('projectProfile.teams')}>{s.teams.map((team) => <option key={team.slug} value={`team:${team.slug}`}>{team.name}</option>)}</optgroup>}
            </select></label>
            <label className="project-field">{t('agentProfile.approval')}<select value={settingsDraft.approvalMode || ''} onChange={(e) => patchSettings({ approvalMode: (e.target.value || undefined) as ProjectSettings['approvalMode'] })}>
              <option value="">{t('projectProfile.inherit')}</option>
              {APPROVAL_MODE_ORDER.map((mode) => <option key={mode} value={mode}>{t(MODE_KEY[mode])}</option>)}
            </select></label>
            <ProfileModelField models={(s.models || []).filter((m) => (m.modelType || 'llm') === 'llm')} namingCatalog={s.models} value={settingsDraft.model || ''} label={t('agentProfile.model')} followModelId={followModel} onChange={(model) => patchSettings({ model: model || undefined })} />
            <label className="project-field">{t('agentProfile.thinking')}<select value={settingsDraft.thinkingLevel || ''} onChange={(e) => patchSettings({ thinkingLevel: (e.target.value || undefined) as ProjectSettings['thinkingLevel'] })}>
              <option value="">{t('projectProfile.inherit')}</option>
              {THINKING_LEVELS.map((lv) => <option key={lv} value={lv}>{thinkingLabel(lv, t)}</option>)}
            </select></label>
          </section>
        </div>}
        {tab === 'git' && ctx && showRepoList && <div className="project-section" data-project-git-repos={repos.length}>
          <div className="team-lineup-toolbar"><p className="team-profile-caption">{workspace.isDefault ? t('projectProfile.git.reposCaptionShared', { dir: shortenPath(dir, s.homeDir) }) : t('projectProfile.git.reposCaption')}</p></div>
          <div className="team-lineup">{repos.map((r) => <article className="team-member project-executor project-git-repo" key={r.id} data-project-git-repo={r.id} data-repo-group={r.group}>
            <button className="team-member-open" title={r.label} aria-label={t('projectProfile.git.openRepo', { name: r.name })} onClick={() => pickRepo(r.id)}>
              <span className="team-member-portrait project-git-portrait">{r.group === 'extra' ? <Folder size={22} strokeWidth={1.5} /> : <FolderGit2 size={22} strokeWidth={1.5} />}</span>
              <strong><span>{r.name}</span>{r.group === 'extra' && <span className="project-executor-tags"><em className="project-executor-tag is-text">{t('projectProfile.git.extra')}</em></span>}</strong>
              <span className={`team-member-status${r.changes ? ' waiting' : ''}`}>{repoStatus(r)}</span>
              <ChevronRight size={14} className="team-member-chevron" />
            </button>
          </article>)}</div>
          {!!ctx.reposMore && <p className="agent-profile-muted project-git-more">{t('projectProfile.git.reposMore', { count: ctx.reposMore })}</p>}
          {/* 项目文件夹自己还不是仓(里面有仓):建仓照旧给,默认工作区 / 系统目录 / 托管项目不给 */}
          {ctx.git.available && !ctx.git.repo && !gitReadOnlyOf(ctx.git, undefined) && <div className="project-card-actions"><button className="btn sm" data-git-action="init" disabled={!!busy} onClick={() => void gitInit()}>{busy === 'git-init' ? <Loader2 size={13} className="spin" /> : <FolderGit2 size={13} />}{t('projectProfile.git.init')}</button></div>}
        </div>}
        {tab === 'git' && ctx && !showRepoList && !git && <div className="project-section">
          {repoList && <div className="team-member-heading project-git-back"><button type="button" data-git-back onClick={() => pickRepo(null)}><ArrowLeft size={14} />{t('projectProfile.git.allRepos')}</button></div>}
          {repoGit?.id === selId && repoGit.error
            ? <p className="agent-profile-error" role="alert">{t('projectProfile.git.repoLoadFailed')} {repoGit.error} <button className="profile-text-action" onClick={() => setReloadAt((n) => n + 1)}>{t('projectProfile.retry')}</button></p>
            : <p className="agent-profile-muted"><Loader2 size={14} className="spin" /> {t('projectProfile.loading')}</p>}
        </div>}
        {tab === 'git' && ctx && !showRepoList && git && <div className="project-section">
          {repoList && <div className="team-member-heading project-git-back"><button type="button" data-git-back onClick={() => pickRepo(null)}><ArrowLeft size={14} />{t('projectProfile.git.allRepos')}</button></div>}
          <ProjectReview readOnly={current !== session.id} key={session.id + ':' + selRepo?.id} sessionId={session.id} repo={selRepo?.id} sites={[...new Set((git.remoteList ?? []).flatMap(r => r.host !== 'other' && r.web ? [r.web] : []))]} />
          <section className="project-card" data-project-git data-project-git-repo-id={selRepo?.id}>
            {selRepo && !selOwn && <div className="project-card-head project-git-repohead" data-project-git-repohead>
              <div><h3><FolderGit2 size={13} />{selRepo.name}</h3><small title={selRepo.root}>{selRepo.group === 'extra' ? `${selRepo.label} · ${t('projectProfile.git.extra')}` : selRepo.label}</small></div>
            </div>}
            {!git.available ? <p className="agent-profile-muted">{t('projectProfile.git.unavailable')}</p>
              : !git.repo ? <div className="project-git-empty">
                <p className="agent-profile-muted">{t('projectProfile.git.none')}</p>
                {!gitReadOnly && <>
                  <p className="agent-profile-muted">{t('projectProfile.git.initHint')}</p>
                  <div className="project-card-actions"><button className="btn primary sm" data-git-action="init" disabled={!!busy} onClick={() => void gitInit()}>{busy === 'git-init' ? <Loader2 size={13} className="spin" /> : <FolderGit2 size={13} />}{t('projectProfile.git.init')}</button></div>
                </>}
              </div>
              : <div className="project-git-summary">
                {git.scope && <div data-project-git-sub="repo"><span>{t('projectProfile.git.subRepo')}</span><strong title={git.root}>{subRepoName}</strong></div>}
                {git.scope && <div data-project-git-sub="folder"><span>{t('projectProfile.git.subFolder')}</span><strong title={git.scope}>{git.scope}</strong></div>}
                <div><span>{t('projectProfile.git.branch')}</span><strong title={git.branch}>{git.branch}</strong>{git.detached && <span className="project-chip">{t('projectProfile.git.detached')}</span>}{git.noCommits && <span className="project-chip">{t('projectProfile.git.noCommits')}</span>}</div>
                <div><span>{t('projectProfile.git.upstream')}</span>{git.upstream ? <><strong title={git.upstream}>{git.upstream}</strong><span className="project-chip">{git.ahead || git.behind ? [git.ahead ? t('projectProfile.git.ahead', { count: git.ahead }) : '', git.behind ? t('projectProfile.git.behind', { count: git.behind }) : ''].filter(Boolean).join(' · ') : t('projectProfile.git.inSync')}</span></> : <strong className="agent-profile-muted">{t('projectProfile.git.noUpstream')}</strong>}</div>
                <div><span>{t('projectProfile.git.changes')}</span>{git.changesUnread ? <span className="project-chip warn">{t('projectProfile.git.unread')}</span> : changeCount ? <div className="project-chips">{!!git.staged && <span className="project-chip ok">{t('projectProfile.git.staged', { count: git.staged })}</span>}{!!git.unstaged && <span className="project-chip">{t('projectProfile.git.unstaged', { count: git.unstaged })}</span>}{!!git.untracked && <span className="project-chip">{t('projectProfile.git.untracked', { count: git.untracked })}</span>}{git.scope && <span className="project-chip" data-project-git-sub="only">{t('projectProfile.git.subOnly')}</span>}</div> : <strong className="agent-profile-muted">{t('projectProfile.git.clean')}</strong>}</div>
                {!remoteList && git.remote && <div><span>{t('projectProfile.git.remote')}</span><strong title={git.remote}>{git.remote}</strong></div>}
                {!remoteList && github?.linked && github.login && <div data-project-git-account><span>{t('projectProfile.git.account')}</span><strong title={t('projectProfile.git.accountHint')}>{`GitHub · @${github.login}`}</strong></div>}
              </div>}
            {git.repo && git.changesUnread && <div className="project-git-trust" data-project-git-untrusted>
              <p>{t('projectProfile.git.untrustedNote')}</p>
              {!!git.configRisks?.length && <pre>{git.configRisks.join('\n')}</pre>}
              <div className="project-card-actions"><button className="btn sm" data-git-action="trust" disabled={!!busy} onClick={() => void trustRepo()}>{busy === 'git-trust' && <Loader2 size={13} className="spin" />}{t('projectProfile.git.trust')}</button></div>
            </div>}
            {github && !github.linked && !gitReadOnly && <div className="project-git-trust" data-project-git-github-link>
              <p>{t('projectProfile.git.githubLinkNote')}</p>
              {linkGithub && <div className="project-card-actions"><button className="btn primary sm" data-git-action="link-github" onClick={linkGithub}>{t('projectProfile.git.linkGithub')}</button></div>}
            </div>}
            {git.repo && git.scope && !gitReadOnly && <p className="agent-profile-muted project-git-subnote" data-project-git-subnote>{t('projectProfile.git.subNote', { repo: subRepoName, folder: git.scope, branch: git.branch || 'HEAD' })}</p>}
            {git.repo && !gitReadOnly && git.embedded?.map((path) => <div className="project-git-emb" key={path} data-project-git-embedded={path}>
              <p><CircleAlert size={13} />{t('projectProfile.git.emb.title', { path })}</p>
              <p className="muted">{t('projectProfile.git.emb.body')}</p>
              <div className="project-git-emb-options">
                <button type="button" data-git-action="emb-exclude" disabled={!!busy} onClick={() => void resolveEmbedded(path, 'exclude')}><FolderGit2 size={13} /><span>{t('projectProfile.git.emb.exclude')}</span><small>{t('projectProfile.git.emb.excludeHint')}</small></button>
                <button type="button" data-git-action="emb-ignore" disabled={!!busy} onClick={() => void resolveEmbedded(path, 'ignore')}><EyeOff size={13} /><span>{t('projectProfile.git.emb.ignore')}</span><small>{t('projectProfile.git.emb.ignoreHint')}</small></button>
                <button type="button" data-git-action="emb-submodule" disabled={!!busy} onClick={() => void resolveEmbedded(path, 'submodule')}><Link2 size={13} /><span>{t('projectProfile.git.emb.submodule')}</span><small>{t('projectProfile.git.emb.submoduleHint')}</small></button>
              </div>
            </div>)}
            {git.available && gitReadOnly && <p className="agent-profile-muted" data-project-git-readonly={gitReadOnly}>{t(gitReadOnly === 'shared' ? 'projectProfile.git.sharedNote' : gitReadOnly === 'managed' ? 'projectProfile.git.managedNote' : 'projectProfile.git.nestedNote')}</p>}
            {git.repo && !gitReadOnly && <div className="project-card-actions" data-project-git-write>
              <button className="btn primary sm" data-git-action="commit" disabled={!!busy || (!changeCount && !git.changesUnread) || commitDraft !== null} onClick={() => void openCommit()}><GitCommitHorizontal size={13} />{t(git.scope ? 'projectProfile.git.subCommit' : 'projectProfile.git.commit')}</button>
              <button className="btn sm" data-git-action="branch" disabled={!!busy} onClick={() => void newBranch()}>{busy === 'git-branch' ? <Loader2 size={13} className="spin" /> : <GitBranchPlus size={13} />}{t('projectProfile.git.newBranch')}</button>
              {git.upstream && <button className="btn sm" data-git-action="pull" disabled={!!busy || !!git.detached} title={git.detached ? t('projectProfile.git.err.detached') : undefined} onClick={() => void pull()}>{busy === 'git-pull' ? <Loader2 size={13} className="spin" /> : <Download size={13} />}{git.behind ? t('projectProfile.git.pullCount', { count: git.behind }) : t('projectProfile.git.pull')}</button>}
              {(remoteList ? !!git.pushRemote : git.upstream || git.remote || !!git.remotes) && <button className="btn sm" data-git-action="push" disabled={!!busy || !!git.detached} title={git.detached ? t('projectProfile.git.err.detached') : remoteList && !pushTarget ? git.pushRemote ?? undefined : undefined} onClick={() => void push()}>{busy === 'git-push' ? <Loader2 size={13} className="spin" /> : <Upload size={13} />}{pushLabel}</button>}
              {!remoteList && publishTo && noRemote && <button className="btn sm" data-git-action="publish" disabled={!!busy || !!git.detached} title={git.detached ? t('projectProfile.git.err.detached') : undefined} onClick={() => void publish()}>{busy === 'git-publish' ? <Loader2 size={13} className="spin" /> : <Upload size={13} />}{t('projectProfile.git.publish')}</button>}
              {!remoteList && hosting?.github && noRemote && <button className="btn sm" data-git-action="publish-github" disabled={!!busy || !!git.detached} title={git.detached ? t('projectProfile.git.err.detached') : undefined} onClick={() => void publishGithub()}>{busy === 'git-publish-github' ? <Loader2 size={13} className="spin" /> : <Upload size={13} />}{t('projectProfile.git.publishGithub')}</button>}
              {!remoteList && hosting?.connect && noRemote && <button className="btn sm" data-git-action="connect-remote" disabled={!!busy} onClick={() => void connectRemote()}>{busy === 'git-remote' ? <Loader2 size={13} className="spin" /> : <Link2 size={13} />}{t('projectProfile.git.connectRemote')}</button>}
            </div>}
            {gitErr && <div className="project-git-error" role="alert" data-project-git-error><p>{gitErr.message}</p>{gitErr.info && <pre>{gitErr.info}</pre>}
              {gitErr.retry && <div className="project-card-actions"><button className="btn sm" data-git-action="trust-retry" onClick={() => { const retry = gitErr.retry!; setGitErr(null); retry() }}>{t('projectProfile.git.trustRetry')}</button></div>}
              {gitErr.linkGithub && linkGithub && <div className="project-card-actions"><button className="btn sm" data-git-action="link-github" onClick={linkGithub}>{t('projectProfile.git.linkGithub')}</button></div>}
              {gitErr.link && <div className="project-card-actions"><button className="btn sm" data-git-action="open-forsion-git" onClick={() => routeExternalUrl(gitErr.link!)}><ExternalLink size={13} />{t('projectProfile.git.openForsionGit')}</button></div>}
            </div>}
            <div className="project-inline-actions start" data-project-git-actions>
              <button type="button" onClick={() => openTerminal(gitDir)}><TerminalSquare size={13} />{t('projectProfile.terminal')}</button>
              <button type="button" onClick={() => reveal(gitDir)}><FolderOpen size={13} />{t('projectProfile.reveal')}</button>
              <button type="button" onClick={() => copyPath(gitDir)}><Copy size={13} />{t('projectProfile.copyPath')}</button>
              <button type="button" onClick={() => setReloadAt((n) => n + 1)}><RefreshCw size={13} />{t('projectProfile.refresh')}</button>
              {githubPage && <button type="button" data-git-open="github" onClick={() => routeExternalUrl(githubPage)}><ExternalLink size={13} />{t('projectProfile.git.openGithub')}</button>}
              {git.scope && git.root && <button type="button" data-git-open="repo-root" onClick={() => reveal(git.root!)}><FolderGit2 size={13} />{t('projectProfile.git.subOpenRepo')}</button>}
            </div>
          </section>
          {git.repo && !gitReadOnly && commitDraft !== null && <section className="project-card project-git-commit-form" data-project-git-commit-form>
            <div className="project-card-head"><div><h3>{t('projectProfile.git.commitTitle', { count: pending?.total ?? changeCount })}</h3><small>{t('projectProfile.git.commitHint')}</small></div></div>
            {pending && !!pending.total && <div className="project-git-files" data-project-git-files>
              <small>{t(pending.stagedOnly ? 'projectProfile.git.filesStaged' : 'projectProfile.git.filesAll', { count: pending.total })}</small>
              <ul>{pending.files.map((f) => { const label = f.from ? `${f.from} → ${f.path}` : f.path; return <li key={`${f.code}${f.path}`} title={label}><code>{f.code.trim() || '·'}</code><span>{label}</span></li> })}</ul>
              {pending.total > pending.files.length && <small>{t('projectProfile.git.more', { count: pending.total - pending.files.length })}</small>}
              {pending.tooMany && <p className="project-git-error" data-project-git-toomany>{t('projectProfile.git.tooManyToList')}</p>}
            </div>}
            {/* 这次提交署谁的名(老引擎不回 identity → 不显示)。git 配置里本来就有的不给「修改」:那是用户自己的配置,不归这里管 */}
            {pending && pending.identity !== undefined && <div className="project-git-identity" data-project-git-identity={pending.identity?.source ?? 'none'}>
              <UserRound size={12} />
              <span title={pending.identity ? `${pending.identity.name} <${pending.identity.email}>` : undefined}>{pending.identity ? t('projectProfile.git.commitAs', { name: pending.identity.name, email: pending.identity.email }) : t('projectProfile.git.commitAsNone')}</span>
              {pending.identity?.source !== 'git' && <button type="button" data-git-action="identity-settings" onClick={() => useApp.getState().openSettings('general/g-git' as never)}>{t(pending.identity ? 'projectProfile.git.commitAsEdit' : 'projectProfile.git.commitAsSet')}</button>}
            </div>}
            <textarea className="project-git-message" rows={4} value={commitDraft} disabled={generating || busy === 'git-commit'} aria-label={t('projectProfile.git.messageLabel')}
              placeholder={t(generating ? 'projectProfile.git.generating' : 'projectProfile.git.messagePlaceholder')} onChange={(e) => setCommitDraft(e.target.value)} />
            <div className="project-card-actions">
              <button className="btn sm" data-git-action="regenerate" disabled={generating || !!busy || !pending?.total} onClick={() => void generateMessage()}>{generating ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}{t('projectProfile.git.regenerate')}</button>
              {/* 取消与提交成组靠右:窄栏里折行时整组一起下去,不会把「提交」单独甩到下一行最左边 */}
              <div className="project-git-commit-confirm">
                <button className="btn sm" disabled={busy === 'git-commit'} onClick={closeCommit}>{t('common.cancel')}</button>
                <button className="btn primary sm" data-git-action="commit-confirm" disabled={!commitDraft.trim() || generating || !!busy || !pending?.token || !!pending.tooMany} onClick={commit}>{busy === 'git-commit' && <Loader2 size={13} className="spin" />}{t('projectProfile.git.commitConfirm')}</button>
              </div>
            </div>
          </section>}
          {git.repo && remoteList && <ProjectGitRemotes remotes={remoteList} pushRemote={git.pushRemote ?? null}
            githubLogin={hosting?.github ? (hosting.github.linked ? hosting.github.login ?? undefined : null) : undefined}
            busy={busy} readOnly={!!gitReadOnly} detached={!!git.detached} onAdd={gitReadOnly ? undefined : () => void addRemote()}
            onSetTarget={(name) => void setPushTarget(name)} onPushOnce={(name) => void pushOnce(name)} onOpen={routeExternalUrl} onCopy={copyRemote} />}
          {git.repo && !!git.changes?.length && <section className="project-card" data-project-git-changes>
            <div className="project-card-head"><div><h3>{t('projectProfile.git.changeCount', { count: changeCount })}</h3></div></div>
            <div className="project-list">{git.changes.map((c) => <div key={`${c.code}${c.path}`} className="project-row project-row-static project-git-change" title={c.path}><code className={c.code === '??' ? 'untracked' : c.code[0] !== ' ' ? 'staged' : ''}>{c.code.trim() || '·'}</code><span>{c.path}</span></div>)}
              {changeCount > git.changes.length && <p className="agent-profile-muted">{t('projectProfile.git.more', { count: changeCount - git.changes.length })}</p>}</div>
          </section>}
          {git.repo && !!git.commits?.length && <section className="project-card" data-project-git-commits>
            <div className="project-card-head"><div><h3>{t('projectProfile.git.commits')}</h3></div></div>
            <div className="project-list">{git.commits.map((c) => <div key={c.sha} className="project-row project-row-static project-git-commit" title={c.sha}><strong>{c.subject}</strong><small>{formatRelative(c.at, { now, locale })}</small><code>{c.short}</code></div>)}</div>
          </section>}
        </div>}
        {!ctx && !loadError && <p className="agent-profile-muted" style={{ paddingTop: 16 }}><Loader2 size={14} className="spin" /> {t('projectProfile.loading')}</p>}
      </fieldset>
      <footer className={`agent-profile-save${dirty ? ' is-dirty' : ''}`}>
        {error && <p className="agent-profile-error" role="alert">{error}{error === t('projectProfile.docConflict') && <> <button className="profile-text-action" onClick={() => { setDocDirty(false); setReloadAt((n) => n + 1); clear() }}>{t('projectProfile.retry')}</button></>}</p>}
        {notice && <p className="profile-save-notice" role="status"><Check size={13} />{notice}</p>}
        {dirty ? <><small>{t('projectProfile.saveScope')}</small><div><button className="btn" disabled={!!busy} onClick={() => { setDocDirty(false); setSettingsDirty(false); setDocDraft(ctx?.doc.content ?? ''); setSettingsDraft(ctx?.settings ?? {}); clear() }}>{t('agentProfile.cancel')}</button><button className="btn primary" disabled={!!busy} onClick={() => void save()}>{busy === 'save' && <Loader2 size={13} className="spin" />}{t(busy === 'save' ? 'agentProfile.saving' : 'projectProfile.save')}</button></div></> : null}
      </footer>
    </div>
    {selected && <div className="team-member-heading"><button aria-label={t('projectProfile.back')} onClick={() => setSelected('')}><ArrowLeft size={14} />{t('projectProfile.back')}{dirty && <span className="team-draft-dot" title={t('agentProfile.unsaved')} />}</button><small>{executors.find((ex) => ex.key === selected) ? executorLabel(executors.find((ex) => ex.key === selected)!) : ''}</small></div>}
    {/* 点开过的执行者详情保持挂载:返回项目再点进去,里面没保存的草稿还在(与 TEAM 详情同一手法)。 */}
    {opened.map((key) => {
      const ex = executors.find((item) => item.key === key)
      if (!ex) return null
      return <div className="team-detail-pane" key={key} hidden={selected !== key} data-project-executor-detail={key}>{detailFor(ex)}</div>
    })}
  </section>
}
