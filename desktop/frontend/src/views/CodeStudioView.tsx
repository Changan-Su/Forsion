import { useStudioSidebar } from './useStudioSidebar'
/** Coding Studio: project brief → build → real preview → evidence-based iteration → source versions. */
import { createPortal } from 'react-dom'
import { useActiveMainType } from "./activeMainType"
import { openCreationsPage } from "./tanguPageNav"
import { Suspense, useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Code2, Eye, Columns2, Folder, Globe, Loader2, ExternalLink, RotateCw, Monitor, Tablet, Smartphone, MousePointer2, Puzzle, TerminalSquare, FileText, History, CheckSquare, AlertCircle, Settings2, Square, X, ArrowLeft, PanelLeft, PanelRight, PanelBottom, FolderTree } from 'lucide-react'
import { getView, useSpaceStore, useWorkspace, useViewModes, ViewModeSwitch, type ViewProps, type ExtendViewController } from '@lcl/engine'
import { lazyRetry } from '../lazyRetry'
import { ConnectPublishDialog } from '../components/ConnectPublishDialog'
import { runPublish, useCanPublish } from './coding/publishEntry'
import { useApp } from '../stores/appStore'
import type { ChatBoxSelection } from '../components/chatbox'
import { useCodeStudio, type StudioMode } from '../stores/codeStudioStore'
import { translate, useI18n } from '../i18n'
import { parseStreamingWrite } from './streamingWrite'
import { useThrottled } from '../hooks/useThrottled'
import { ProjectLaunchpad } from './coding/ProjectLaunchpad'
import { useLaunchNavigation } from './coding/launchpadNavigation'
import { buildStudioDraft, type StudioBrief } from './coding/projectBrief'
import { saveStudioBriefFile } from './coding/briefFile'
import { StudioEditor } from './coding/StudioEditor'
import { flushStudioEditors, getUnsavedStudioEditorPaths } from './coding/editorSession'
import { autoVersionName, runEnded, sameProject } from './coding/gitHistory'
import { StudioPreview } from './coding/StudioPreview'
import { BriefPanel, ChecksPanel, HistoryPanel } from './coding/StudioPanels'
import { SandboxPanel } from './coding/SandboxPanel'
import { createReloadScheduler, shouldHotReload, type ReloadScheduler } from './coding/sandboxModel'
import { reloadDevPlugin } from '@amadeus/plugins/devSandbox'
import { collectStudioWrites, inflightStudioWrite, issuePrompt, elementPrompt, joinProjectPath, projectName, projectRelative, normPath, normalizeDevUrl, type StudioIssue, type SelectedElement, type PreviewDevice } from './coding/studioModel'
import { useStudioTools } from './coding/useStudioTools'
import { StudioReveal } from './coding/StudioReveal'
import { readTanguShell } from '../amadeus/plugins/tanguSeam'
import { requestTerminalFocus } from '../builtins/terminalFocus'
import { registerStudioCommands } from './coding/studioCommands'
import type { UiMessage } from '../types'
import type { ProductSummary } from '../../../shared/products'
import './coding/studioMessages'
import './coding/studio.css'
const CodeView = lazyRetry(() => import('../components/CodeView'))
const EMPTY_MESSAGES: UiMessage[] = []
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', 'vendor'])
async function scanFiles(root: string): Promise<string[]> {
  const files: string[] = []
  async function walk(dir: string, prefix: string, depth: number): Promise<void> {
    if (depth > 6 || files.length >= 600) return
    const list = await window.tangu!.listDir!(dir)
    for (const item of list) {
      if (files.length >= 600) break
      if (item.name.startsWith('.') || SKIP.has(item.name)) continue
      const relative = prefix + item.name
      if (!projectRelative(root, item.path)) continue
      if (item.isDir) await walk(item.path, relative + '/', depth + 1)
      else files.push(relative)
    }
  }
  await walk(root, '', 0)
  return files.sort((a, b) => a.localeCompare(b))
}
export function CodeStudioView({ extendView, leaf }: ViewProps) {
  const { t } = useI18n()
  const activate = useCallback(() => useWorkspace.getState().activateLeaf(leaf.id), [leaf.id])
  const root = useCodeStudio(s => s.activeProject)
  const inCodingSpace = useSpaceStore(s => s.activeSpaceId === 'coding')
  const inTangu = useSpaceStore(s=>s.activeSpaceId==='tangu')
  const focused = useActiveMainType(true)==='code-studio' && inTangu
  useStudioSidebar(focused && !!root)
  useEffect(()=>{if(inTangu) leaf.setTitle(root?projectName(root):t('space.coding'))},[root,inTangu,leaf,t])
  useLayoutEffect(()=>{
    if(!focused)return
    const {activeId,activeWorkspaceKey,newChatModel,newChatWs,newChatCfg}=useApp.getState()
    return ()=>{
      const app=useApp.getState()
      // A command may already have selected a new chat outside the project.
      const current = app.activeId ? app.sessions.find(s => s.id === app.activeId)?.project_path : app.newChatWs?.path
      if (!current || normPath(current) !== useCodeStudio.getState().activeProject) return
      if(activeId && !app.sessions.some(s=>s.id===activeId))return
      useApp.setState({activeId,activeWorkspaceKey,newChatModel,newChatWs,newChatCfg})
    }
  },[focused])
  useLayoutEffect(()=>{
    if(focused && root){
      useApp.getState().setActiveWorkspaceKey(root)
      useCodeStudio.getState().bindChatToProject(root,projectName(root))
    }
  },[focused,root])
  const projectsRoot = useCodeStudio(s => s.projectsRoot)
  const projects = useCodeStudio(s => s.projects)
  const recentProjects = useMemo(() => Object.entries(projects).sort((a, b) => b[1].openedAt - a[1].openedAt).map(([path, prefs]) => ({
    path, name: projectName(path), openedAt: prefs.openedAt, description: prefs.brief?.idea, kind: prefs.brief?.kind, templateId: prefs.brief?.templateId,
  })), [projects])
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [briefSaveError, setBriefSaveError] = useState<{ root: string; message: string } | null>(null)
  const briefWrites = useRef(new Set<string>())
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    let live = true
    if (projectsRoot || !window.tangu?.codeProjectsRoot) return
    void window.tangu.codeProjectsRoot().then(path => { if (live) { useCodeStudio.getState().setProjectsRoot(path); setError('') } }).catch(e => { if (live) setError(String(e.message || e)) })
    return () => { live = false }
  }, [projectsRoot, retry])
  useEffect(() => { if (!root && inCodingSpace) useCodeStudio.getState().idleChat() }, [root,inCodingSpace])
  useEffect(() => { if (root) useLaunchNavigation.getState().showProjects() }, [root])
  // 左栏:项目导航是固定 View,一直在;进项目时对话作为第二个标签开在它旁边(收起的左栏只进暂存、保持收起),
  // 回到项目索引再把它关掉。从前是把导航整个换成对话,进了项目就找不回导航。
  useEffect(() => {
    if (!inCodingSpace) return
    const ws = useWorkspace.getState()
    if (root) ws.replaceViewsOfType('coding-navigation', 'chat', CODING_CHAT)
    else ws.remapLeaves((type, params) => (type === 'chat' && params.studio ? null : undefined))
  }, [root, inCodingSpace])
  const saveCreatedBrief = async (path: string, brief: StudioBrief): Promise<void> => {
    path = normPath(path)
    if (briefWrites.current.has(path)) return
    briefWrites.current.add(path)
    setBriefSaveError(old => old?.root === path ? null : old)
    try {
      // Queue only after the portable brief is durable. Project switches must never hand this prompt to another project.
      await saveStudioBriefFile(path, brief)
      if (alive.current && useCodeStudio.getState().activeProject === path) useCodeStudio.getState().queuePrompt(buildStudioDraft(brief))
    } catch (e) {
      if (alive.current) setBriefSaveError({ root: path, message: String((e as Error).message || e) })
    } finally { briefWrites.current.delete(path) }
  }
  const create = (path: string, name: string, brief: StudioBrief, selection: ChatBoxSelection) => {
    useCodeStudio.getState().openProject(path, name)
    // Opening the project applies the selected agent defaults first. The visible launchpad
    // selection wins afterwards and belongs only to this new project draft.
    const app = useApp.getState()
    app.setSessionModel(selection.modelId, null, false)
    app.setSessionThinking(selection.thinkingLevel, null, false)
    app.setNewChatCfg(cfg => ({ ...cfg, engineId: undefined, engineModelId: undefined }))
    useCodeStudio.getState().updateProject({ brief })
    void saveCreatedBrief(path, brief)
  }
  if (root) return <ProjectStudio leafId={leaf.id} key={root} root={root} extendView={extendView} onActivate={activate} briefSaveError={briefSaveError?.root === root ? briefSaveError.message : ''} retryBrief={() => {
    const brief = useCodeStudio.getState().projects[root]?.brief
    if (brief) void saveCreatedBrief(root, brief)
  }} />
  return <div className="csu-launch-root">{error && <div className="csu-error" role="alert">{t('studio.loadError', { error })}<button onClick={() => setRetry(n => n + 1)}>{t('studio.retry')}</button></div>}<ProjectLaunchpad root={projectsRoot} recentProjects={recentProjects} onOpen={(path, name) => useCodeStudio.getState().openProject(path, name)} onCreate={create} /></div>
}
/** Coding 左栏的对话视图参数(studio = 只有它带,退出项目时按这个认它)。 */
const CODING_CHAT = { followActive: true, reuseKey: 'primary', studio: true }
function showCodingChat(): void {
  const ws = useWorkspace.getState()
  // A Coding layout may also contain a Chat tab in main. Explicitly create in
  // the left group so singleton reuse cannot steal that main tab instead.
  if(useSpaceStore.getState().activeSpaceId==='tangu'){
    if(!ws.leftVisible)ws.toggleSidebar('left')
    return
  }
  const leftChat = ws.api?.panels.find(panel => (panel.params as { __loc?: string; __type?: string } | undefined)?.__loc === 'left'
    && (panel.params as { __type?: string } | undefined)?.__type === 'chat')
  if (leftChat) ws.activateLeaf(leftChat.id)
  else ws.openView('chat', CODING_CHAT, 'left', { newTab: true })
}
function ProjectStudio({ root, extendView, onActivate, briefSaveError, retryBrief, leafId }: { root: string; leafId: string; extendView?: ExtendViewController; onActivate(): void; briefSaveError: string; retryBrief(): void }) {
  const { t } = useI18n()
  const activeId = useApp(s => s.activeId)
  const session = useApp(s => s.sessions.find(item => item.id === s.activeId))
  const messages = useApp(s => activeId && normPath(session?.project_path || '') === normPath(root) ? s.messagesBySession[activeId] || EMPTY_MESSAGES : EMPTY_MESSAGES)
  const running = useApp(s => s.sessions.some(item => normPath(item.project_path || '') === normPath(root) && !!s.runningBySession[item.id]))
  const mode = useCodeStudio(s => s.mode)
  // 预览 / 代码 / 并排 = 视图模式(lcl viewModes):⌥⌘V 切下一种;按项目记照旧(useCodeStudio)
  useViewModes(leafId, {
    modes: [
      { value: 'preview', label: t('coding.preview'), icon: Eye },
      { value: 'code', label: t('coding.code'), icon: Code2 },
      { value: 'split', label: t('studio.split'), icon: Columns2 },
    ],
    value: mode,
    onChange: (v) => { useCodeStudio.getState().setMode(v as StudioMode); if (v === 'code') setInspecting(false) },
  })
  const entry = useCodeStudio(s => s.entry)
  const activeFile = useCodeStudio(s => s.activeFile)
  const prefs = useCodeStudio(s => s.projects[root])
  const reloadNonce = useCodeStudio(s => s.reloadNonce)
  const [origin, setOrigin] = useState<string | null>(null)
  const [files, setFiles] = useState<string[]>([])
  const [serveError, setServeError] = useState('')
  const [scanError, setScanError] = useState('')
  const [watchError, setWatchError] = useState('')
  const tools = useStudioTools(extendView, root, { embeddedFallback: true })
  const panel = tools.active?.kind ?? null
  const openTool = tools.open
  const [issues, setIssues] = useState<StudioIssue[]>([])
  const [description, setDescription] = useState('')
  const [inspecting, setInspecting] = useState(false)
  const [selected, setSelected] = useState<SelectedElement | null>(null)
  const [change, setChange] = useState('')
  const [previewStatus, setPreviewStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [pendingChanges, setPendingChanges] = useState(false)
  const [fileRevision, setFileRevision] = useState(0)
  const [showPublish, setShowPublish] = useState(false)
  // 发布弹窗在 Forsion Extend 里开着(命令 connect.publish 的 run() 关掉时才 resolve):期间同样收起预览
  const [extendPublishing, setExtendPublishing] = useState(false)
  const canPublish = useCanPublish()
  const [urlDraft, setUrlDraft] = useState(prefs.devUrl)
  const [urlError, setUrlError] = useState('')
  const [scanNonce, setScanNonce] = useState(0)
  const [serveNonce, setServeNonce] = useState(0)
  const [watchNonce, setWatchNonce] = useState(0)
  const [historyNonce, setHistoryNonce] = useState(0)
  const [product, setProduct] = useState<ProductSummary | null>(null)
  const [productNonce, setProductNonce] = useState(0)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  // 产物判型(网页 / 插件)决定整块工作台的形态。托管根以外的项目、老宿主都拿不到 → 一律按网页走。
  useEffect(() => {
    let live = true
    if (!window.tangu?.productsEnsure) { setProduct(null); return }
    void window.tangu.productsEnsure(root)
      .then(next => { if (live) setProduct(next) })
      .catch(() => { if (live) setProduct(null) }) // 判不出型不是错误屏:这个项目照网页处理就好
    return () => { live = false }
  }, [root, productNonce])
  // devLoad 也算:授权过的插件项目把 manifest.json 写坏的那一刻会被判成 web / unknown,但宿主那边授权还在、
  // 开发副本以「清单无效」挂着 —— 这时把 Sandbox 入口收起来,用户既看不到报错也卸不掉它。
  const isPlugin = product?.kind === 'plugin' || product?.devLoad === true
  // 网页项目在这里选定的入口同步进产物身份文件:否则「造物」与桌面快捷方式只会按磁盘猜(根 index.html),
  // 用户明明选的是 demo/index.html,启动出来却是另一页(Codex 评审)。只在两边不一致时写,幂等。
  useEffect(() => {
    if (!product || product.kind !== 'web' || !entry || entry === product.entry || prefs.devUrl) return
    const update = window.tangu?.productsUpdate
    if (!update) return
    let live = true
    void update(product.id, { entry }).then(next => { if (live && mounted.current) setProduct(next) }).catch(e => console.warn('[studio] 同步产物入口失败', e))
    return () => { live = false }
  }, [product, entry, prefs.devUrl])
  const canSandbox = isPlugin && !!window.tangu?.productsEnsure && !!window.tangu?.productsUpdate
  // 监听回调与热重载调度器都在 effect 闭包里跑,读的必须是**当下**的产物,不是挂载那一刻的。
  const productRef = useRef(product)
  productRef.current = product
  const manifestTouched = useRef(false)
  const hotReload = useRef<ReloadScheduler | null>(null)
  // dev 插件的热重载:存盘即重载,一阵密集保存只重载一次,项目切走后一次都不再发。
  useEffect(() => {
    const scheduler = createReloadScheduler({
      run: async () => {
        const pluginId = productRef.current?.pluginId
        if (!pluginId || !mounted.current || useCodeStudio.getState().activeProject !== root) return
        await reloadDevPlugin(pluginId)
      },
      onError: e => console.warn('[studio] 插件热重载失败', e),
    })
    hotReload.current = scheduler
    return () => { scheduler.dispose(); hotReload.current = null }
  }, [root])

  useEffect(() => registerStudioCommands(root, openTool, () => mounted.current && useCodeStudio.getState().activeProject === root), [root, openTool])
  const owning = useActiveMainType(true)==='code-studio'
  useEffect(() => { if(owning && useSpaceStore.getState().activeSpaceId === 'coding')useCodeStudio.getState().bindChatToProject(root, projectName(root)) }, [root, activeId, owning])
  useEffect(() => {
    let live = true
    setServeError('')
    void window.tangu?.codePreviewServe?.(root).then(result => { if (live) setOrigin(result.origin) }).catch(e => { if (live) setServeError(String(e.message || e)) })
    return () => { live = false }
  }, [root, serveNonce])
  useEffect(() => {
    let live = true
    void scanFiles(root).then(list => {
      if (!live) return
      setFiles(list); setScanError('')
      const html = list.filter(path => /\.html?$/i.test(path))
      const current = useCodeStudio.getState().entry
      if (!current || !html.includes(current)) useCodeStudio.getState().setEntry(html.find(path => path === 'index.html') || html.find(path => path.endsWith('/index.html')) || html[0] || null)
    }).catch(e => { if (live) setScanError(String(e.message || e)) })
    return () => { live = false }
  }, [root, scanNonce])
  const refreshForChange = useCallback(() => {
    if (!mounted.current) return
    setFileRevision(n => n + 1); setScanNonce(n => n + 1)
    // manifest.json 动过就重判一次型(新写出 manifest 的项目要当场变成插件项目)。没有监听路径信息的
    // 宿主拿不到这条线索,那就每次刷新都重判 —— 漏判的代价是整块工作台停在网页形态。
    if (manifestTouched.current || !window.tangu?.codeStudioWatch) { manifestTouched.current = false; setProductNonce(n => n + 1) }
    const studio = useCodeStudio.getState()
    if (studio.activeProject !== root) return
    studio.updateProject({ checks: {} })
    if (studio.projects[root]?.autoRefresh) { studio.reload(); setPendingChanges(false) }
    else setPendingChanges(true)
  }, [root])
  useEffect(() => {
    if (!window.tangu?.codeStudioWatch || !window.tangu.onCodeStudioChanged) return
    let live = true
    setWatchError('')
    let canonicalRoot: string | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = window.tangu.onCodeStudioChanged(event => {
      if (!live || normPath(event.root) !== normPath(canonicalRoot || root)) return
      if (event.error) { setWatchError(event.error); return }
      setWatchError('')
      if (event.path === null || /(^|\/)manifest\.json$/i.test(event.path)) manifestTouched.current = true
      // 热重载走自己的节拍(更短的去抖 + 单飞),与预览刷新互不等待。
      if (shouldHotReload(event, productRef.current)) hotReload.current?.schedule()
      clearTimeout(timer); timer = setTimeout(refreshForChange, 400)
    })
    void window.tangu.codeStudioWatch(root).then(r => { if (live) canonicalRoot = r.root }).catch(e => { if (live) setWatchError(String(e.message || e)) })
    return () => { live = false; clearTimeout(timer); off(); void window.tangu?.codeStudioWatch?.(null).catch(() => {}) }
  }, [root, refreshForChange, watchNonce])
  const changedFiles = useMemo(() => collectStudioWrites(messages, root), [messages, root])
  const writeSig = changedFiles.join('|') + messages.flatMap(m => m.toolEvents || []).filter(e => e.done).map(e => e.id).join('|')
  const previousWrite = useRef(writeSig)
  useEffect(() => {
    if (previousWrite.current === writeSig) return
    previousWrite.current = writeSig
    // The filesystem watcher also covers shell tools / external editors. Tool events are a fallback for old hosts.
    if (!window.tangu?.codeStudioWatch) refreshForChange()
  }, [writeSig, refreshForChange])
  // 版本由宿主产生:一轮 agent 跑完就自动存一版(AI 自己永远不跑 git)。ProjectStudio 带 key={root},
  // 切项目会整块重挂,所以 ref 里的「上一次 running」不会把别的项目的 true→false 记到这个项目头上。
  const wasRunning = useRef(running)
  useEffect(() => {
    const previous = wasRunning.current
    wasRunning.current = running
    if (!runEnded(previous, running)) return // 沿判在 gitHistory.ts 里单测:挂载不补、只认 true→false、一轮只发一次
    const label = autoVersionName(messages)
    const untitled = translate('studio.history.untitled') // 提交标题落盘即不可变 → 按写入时的界面语言求值
    // 背景动作:绝不阻塞渲染,也不把失败弹给用户(没装 git / 只读仓都会走到这里,属正常)。
    void (async () => {
      try {
        const status = await window.tangu?.codeStudioGitStatus?.(root)
        // auto:外部造物还没开版本历史(没有我方的仓)时宿主不自动存;缺省(老宿主)按 writable
        if (!(status?.auto ?? status?.writable) || !window.tangu?.codeStudioGitCommit) return
        const version = await window.tangu.codeStudioGitCommit(root, { name: label, auto: true, untitled })
        if (!version || !mounted.current || !sameProject(root, useCodeStudio.getState().activeProject)) return
        setHistoryNonce(value => value + 1) // 开着的版本面板顺手刷新一下
      } catch (e) { console.warn('[studio] 自动保存版本失败', e) }
    })()
  }, [running, root, messages])
  const inflight = useMemo(() => inflightStudioWrite(messages), [messages])
  const streamArgs = useThrottled(inflight?.arguments || '')
  const streaming = useMemo(() => {
    if (!inflight) return null
    const parsed = parseStreamingWrite(streamArgs)
    if (!parsed.path || parsed.content == null) return null
    const relative = projectRelative(root, parsed.path)
    return relative ? { file: relative, content: parsed.content.slice(-500_000) } : null
  }, [inflight, streamArgs, root])
  const htmlFiles = files.filter(path => /\.html?$/i.test(path))
  // 插件项目没有页面预览(StudioPreview 从不挂载):目录里碰巧有个 html 也别算出 previewUrl,否则状态栏永远停在「加载中」。
  const previewUrl = isPlugin ? null : prefs.devUrl || (origin && entry ? `${origin}/${entry.split('/').map(encodeURIComponent).join('/')}` : null)
  const codeFile = activeFile || (entry ? joinProjectPath(root, entry) : files[0] ? joinProjectPath(root, files[0]) : null)
  const waiting = messages.some(m => m.approvals?.some(a => a.status === 'pending') || m.inquiries?.some(q => q.status === 'pending'))
  const addIssue = useCallback((issue: StudioIssue) => setIssues(old => {
    if (old.some(item => item.message === issue.message && item.source === issue.source)) return old
    return [...old.slice(-49), issue]
  }), [])
  const onPrompt = (text: string, plan?: boolean) => {
    if (useCodeStudio.getState().activeProject !== root) return
    const app = useApp.getState()
    useCodeStudio.getState().bindChatToProject(root, projectName(root))
    const id = useApp.getState().activeId
    if (plan !== undefined) {
      if (id) app.setSessionPlanMode(plan, id)
      else app.setNewChatCfg(config => ({ ...config, planMode: plan }))
    }
    showCodingChat()
    useCodeStudio.getState().queuePrompt(text)
    app.toast(t('studio.promptReady'))
  }
  const reload = () => { setPendingChanges(false); setIssues([]); setScanNonce(n => n + 1); setFileRevision(n => n + 1); useCodeStudio.getState().reload() }
  const openTerminal = () => {
    if (!getView('terminal')) return
    requestTerminalFocus()
    useWorkspace.getState().openView('terminal', { cwd: root, reuseKey: `studio:${root}` }, 'bottom')
  }
  // 前置检查是异步的:连点两下别起两份发布(Extend 的弹窗会顶掉前一个,前一个收尾时又把预览放出来盖住后一个)
  const publishInFlight = useRef(false)
  const publish = async () => {
    if (publishInFlight.current) return
    publishInFlight.current = true
    try { await publishChecked() } finally { publishInFlight.current = false }
  }
  const publishChecked = async () => {
    const saved = await flushStudioEditors(root)
    if (!mounted.current || useCodeStudio.getState().activeProject !== root) return
    if (!saved) {
      const pending = getUnsavedStudioEditorPaths(root)[0]
      if (pending) useCodeStudio.getState().openFile(pending)
      useApp.getState().toast(t('studio.saveFirst'), true); return
    }
    if (prefs.devUrl) { openTool('setup'); useApp.getState().toast(t('studio.publishStaticOnly'), true); return }
    const projectsRoot = useCodeStudio.getState().projectsRoot
    // 「原地加入造物」的项目留在 Project 文件夹外面,也能发布(宿主按同一份登记判;主进程 connect:publish 再核一次)。
    if (projectsRoot && !projectRelative(projectsRoot, root)) {
      const adopted = await window.tangu?.productsIsCreation?.(root).catch(() => false)
      if (!mounted.current || useCodeStudio.getState().activeProject !== root) return
      if (!adopted) { useApp.getState().toast(t('studio.publishImported'), true); return }
    }
    // 弹窗已搬进 Forsion Extend:有它的命令就交给它;没有(随包的 Extend 还是旧版)就开宿主自己的弹窗
    await runPublish({ root, projectName: projectName(root), entry, htmlFiles }, {
      openHostDialog: () => { if (mounted.current) setShowPublish(true) },
      setExtendOpen: open => { if (mounted.current) setExtendPublishing(open) },
    })
  }
  // 「文件」= 这个项目自己的树(根就是项目目录),和「验收」一样走工作室工具面板;再点一次收起。
  const openFiles = () => { if (panel === 'files') tools.close(); else openTool('files') }
  const FilesPanel = readTanguShell()?.FilesPanel // 工作区文件树是 Tangu 交进来的外壳件;台架页没激活 Tangu 就不画
  return <div className="csx csu" data-mode={mode}>
    <header className="csx-head csu-head">
      <button className="csu-project" title={t('coding.switchProject')} onClick={() => useSpaceStore.getState().activeSpaceId==='tangu' && getView('artificial') ? openCreationsPage() : useCodeStudio.getState().closeProject()}><ArrowLeft size={15} /><span>{projectName(root)}</span></button>
      <ViewModeSwitch leafId={leafId} className="csu-modes" />
      <div className="csu-head-actions">
        {/* 插件不是网页:发布(Forsion Connect 托管静态页)对它没有意义,整颗按钮不出现。有 Extend 的发布命令或宿主自己的发布桥才画。 */}
        {canPublish && !isPlugin && <button className="csu-primary" disabled={running || !entry || !!prefs.devUrl || extendPublishing} onClick={() => void publish()}><Globe size={14} /><span>{t('coding.publish')}</span></button>}
      </div>
    </header>
    {/* 设备宽度 / 点选元素 / 浏览器打开 / 预览设置这一排全是「这个项目是网页」的前提。插件项目里它们
        没有对象可指,留着只会让人以为插件也有页面 —— 整排收起,只留刷新(重扫文件、刷新编辑器)。 */}
    <div className="csu-tools" data-project-kind={isPlugin ? 'plugin' : 'web'}>
      {!isPlugin && <div className="csu-device" role="group" aria-label={t('coding.preview')}>{([['desktop', Monitor], ['tablet', Tablet], ['phone', Smartphone]] as const).map(([device, Icon]) => <button key={device} aria-label={t(`studio.${device}`)} title={t(`studio.${device}`)} aria-pressed={prefs.device === device} onClick={() => useCodeStudio.getState().updateProject({ device: device as PreviewDevice })}><Icon size={15} /></button>)}</div>}
      {isPlugin
        ? <button className="csu-address" data-action="sandbox-open" title={t('studio.sandbox')} onClick={() => openTool('sandbox')}><span>{t('studio.sandbox')}</span><Puzzle size={13} /></button>
        : <button className="csu-address" title={previewUrl || t('studio.setup')} onClick={() => openTool('setup')}><span>{prefs.devUrl || entry || t('studio.staticPreview')}</span><Settings2 size={13} /></button>}
      <button title={t('coding.reload')} aria-label={t('coding.reload')} data-press="reload" onClick={reload}><RotateCw size={15} /></button>
      {!isPlugin && <button className="csu-inspect" title={t('studio.inspect')} aria-label={t('studio.inspect')} disabled={!previewUrl || mode === 'code' || previewStatus !== 'ready'} aria-pressed={inspecting} onClick={() => setInspecting(value => !value)}><MousePointer2 size={15} /><span>{t('studio.inspectShort')}</span></button>}
      {!!window.tangu?.openExternal && !isPlugin && <button title={t('preview.openInBrowser')} aria-label={t('preview.openInBrowser')} disabled={!previewUrl} onClick={() => { if (previewUrl) void window.tangu!.openExternal!(previewUrl) }}><ExternalLink size={15} /></button>}
    </div>
    {(serveError || scanError || watchError) && <div role="alert" className="csu-error">{serveError || scanError ? t('studio.loadError', { error: [serveError, scanError].filter(Boolean).join('\n') }) : t('studio.watchError', { error: watchError })}<button onClick={() => { setScanNonce(n => n + 1); setServeNonce(n => n + 1); setWatchNonce(n => n + 1) }}>{t('studio.retry')}</button></div>}
    {briefSaveError && <div role="alert" className="csu-error">{t('studio.loadError', { error: briefSaveError })}<button onClick={retryBrief}>{t('studio.retry')}</button></div>}
    <div className="csu-workspace">
      <div className="csu-edit-preview">
        <section className="csu-code-pane" aria-hidden={mode === 'preview'} inert={mode === 'preview'} aria-label={t('coding.code')}>
          <div className="csu-filebar"><Code2 size={13} /><select aria-label={t('studio.files')} value={codeFile ? projectRelative(root, codeFile) || '' : ''} onChange={e => useCodeStudio.getState().setActiveFile(joinProjectPath(root, e.target.value))}><option value="" disabled>{t('coding.noFile')}</option>{files.map(file => <option key={file} value={file}>{file}</option>)}</select></div>
          {streaming && (!activeFile || projectRelative(root, activeFile) === streaming.file) ? <><div className="csu-writing"><Loader2 size={13} className="csx-spin" />{t('studio.streaming', { file: streaming.file })}</div><Suspense fallback={<div className="csx-empty">…</div>}><CodeView value={streaming.content} fileName={streaming.file} autoScroll /></Suspense></> : codeFile ? <StudioEditor path={codeFile} reloadNonce={fileRevision} onSaved={refreshForChange} /> : <div className="csx-empty">{t('coding.pickFile')}</div>}
        </section>
        <section className="csu-preview-pane" aria-hidden={mode === 'code'} inert={mode === 'code'} aria-label={t('coding.preview')}>
          {/* 插件项目永远不进 StudioPreview:哪怕目录里恰好有个 index.html,它也不是这个插件的样子。 */}
          {isPlugin ? <div className="csu-first-page" data-sandbox-placeholder><div className="csu-first-icon"><Puzzle size={28} /></div><h2>{t('studio.pluginPreview')}</h2><p>{t('studio.pluginPreviewHint')}</p><div className="csu-actions"><button className="csu-primary" data-action="sandbox-open" onClick={() => openTool('sandbox')}><Puzzle size={14} />{t('studio.openSandbox')}</button></div></div>
            : previewUrl ? <StudioPreview key={previewUrl} url={previewUrl} nonce={reloadNonce} device={prefs.device} visible={!showPublish && !extendPublishing && (!!extendView || !tools.active)} onActivate={onActivate} inspecting={inspecting} onInspectEnd={() => setInspecting(false)} onSelect={setSelected} onIssue={addIssue} onStatus={setPreviewStatus} /> : <div className="csu-first-page"><div className="csu-first-icon"><Code2 size={28} /></div><h2>{t('studio.firstPage')}</h2><p>{t('studio.firstPageHint')}</p><div className="csu-actions"><button className="csu-primary" onClick={() => openTool('brief')}><FileText size={14} />{t('studio.project')}</button></div></div>}
        </section>
      </div>

    </div>
    <StudioReveal open={!!selected}>{selected && <div className="csu-selection"><div className="csu-selection-head"><MousePointer2 size={15} /><strong>{t('studio.selection')}</strong><code>{selected.selector}</code><button title={t('studio.close')} aria-label={t('studio.close')} onClick={() => { setSelected(null); setChange('') }}><X size={15} /></button></div>{selected.text && <p>{selected.text.slice(0, 180)}</p>}<div className="csu-actions"><input aria-label={t('studio.changePlaceholder')} placeholder={t('studio.changePlaceholder')} value={change} onChange={e => setChange(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && change.trim()) { onPrompt(elementPrompt(selected, change), false); setSelected(null); setChange('') } }} /><button className="csu-primary" disabled={!change.trim()} onClick={() => { onPrompt(elementPrompt(selected, change), false); setSelected(null); setChange('') }}>{t('studio.addToChat')}</button></div></div>}</StudioReveal>
    <footer className="csu-footer">
      <nav className="csu-tool-nav" aria-label={t('studio.projectTools')}>
        {/* 宿主门控与 history 同一套写法:桥不在(或这个项目不是插件)就整颗按钮不出现,而不是点了没反应。 */}
        {([['brief', FileText, 'studio.project'], ['history', History, 'studio.history'], ['sandbox', Puzzle, 'studio.sandbox'], ['checks', CheckSquare, 'studio.checks']] as const)
          .filter(([kind]) => (kind !== 'history' || !!window.tangu?.codeStudioGitStatus || !!window.tangu?.codeStudioVersions) && (kind !== 'sandbox' || canSandbox))
          .map(([kind, Icon, key]) => <button key={kind} data-studio-tool={kind} aria-label={t(key)} title={t(key)} aria-pressed={panel === kind} onClick={() => openTool(kind)}><Icon size={14} /><span>{t(key)}</span></button>)}
        <span className="csu-tool-divider" />
        <button data-studio-tool="files" title={t('studio.files')} aria-label={t('studio.files')} aria-pressed={panel === 'files'} onClick={openFiles}><FolderTree size={14} /><span>{t('studio.filesShort')}</span></button>
        {!!getView('terminal') && <button title={t('studio.terminal')} aria-label={t('studio.terminal')} onClick={openTerminal}><TerminalSquare size={14} /></button>}
        {!!window.tangu?.revealHostPath && <button title={t('studio.reveal')} aria-label={t('studio.reveal')} onClick={() => void window.tangu!.revealHostPath!(root)}><Folder size={14} /></button>}
      </nav>
    <div className="csu-status" role="status"><span className={running ? 'csu-status-running' : ''}>{running ? <Loader2 size={13} className="csx-spin" /> : <Eye size={13} />}{waiting ? t('studio.waiting') : running ? t('studio.building') : previewUrl ? t(previewStatus === 'ready' ? 'studio.previewReady' : previewStatus === 'error' ? 'studio.previewFailed' : 'studio.loading') : t(isPlugin ? 'studio.sandbox.statusIdle' : 'studio.previewIdle')}</span>
      {changedFiles.length > 0 && <span className="csu-changed">{t('studio.filesChanged', { count: changedFiles.length })}</span>}
      <span className="csu-grow" />{pendingChanges && <button onClick={reload}>{t('studio.pendingChanges')}</button>}
      <label className="csu-live"><input type="checkbox" checked={prefs.autoRefresh} onChange={e => { useCodeStudio.getState().updateProject({ autoRefresh: e.target.checked }); if (e.target.checked && pendingChanges) reload() }} />{t('studio.autoRefresh')}</label>
      {running && <button title={t('studio.stopped')} aria-label={t('studio.stopped')} onClick={() => { const app = useApp.getState(); for (const item of app.sessions) if (normPath(item.project_path || '') === normPath(root) && app.runningBySession[item.id]) app.stop(item.id) }}><Square size={12} /></button>}
      <button className={issues.length ? 'csu-issue-count' : ''} onClick={() => openTool('issues')} aria-label={t('studio.issues')}><AlertCircle size={13} />{issues.length || t('studio.issues')}</button>
    </div>
    </footer>
    {tools.render((tool, side) => <div className="csu csu-tool-view" data-tool={tool} data-side={side}>
      <div className="csu-tool-placement"><span>{projectName(root)}</span><div role="group" aria-label={t('studio.panelPosition')}>
        {([['left', PanelLeft], ['bottom', PanelBottom], ['right', PanelRight]] as const).map(([next, Icon]) => <button key={next} aria-label={t(`studio.move.${next}`)} title={t(`studio.move.${next}`)} aria-pressed={side === next} onClick={() => openTool(tool, next)}><Icon size={13} /></button>)}
      </div></div>
        {tool === 'files' && FilesPanel && <FilesPanel workspaces={[{ key: `studio:${root}`, name: projectName(root), kind: 'local', path: root }]} activeWorkspaceKey={`studio:${root}`} pinnedWorkspaceKey={`studio:${root}`} onOpenPreview={target => { if (target.path) useCodeStudio.getState().openFile(target.path) }} tagFor={path => entry && projectRelative(root, path) === entry ? t('studio.entryTag') : undefined} emptyText={t('studio.filesEmpty')} />}
        {tool === 'brief' && <BriefPanel root={root} onPrompt={onPrompt} />}
        {tool === 'checks' && <ChecksPanel root={root} onPrompt={text => onPrompt(text, true)} />}
        {tool === 'history' && <HistoryPanel root={root} running={running} onRestored={refreshForChange} refreshNonce={historyNonce} />}
        {tool === 'sandbox' && <SandboxPanel root={root} product={product} onPrompt={onPrompt} onProductChanged={() => setProductNonce(n => n + 1)} />}
        {tool === 'issues' && <div className="csu-panel-body csu-issues-layout"><section className="csu-issue-evidence"><p className="csu-hint">{issues.length ? t('studio.errorCount', { count: issues.length }) : t('studio.noIssues')}</p>{issues.map(issue => <div className="csu-issue" key={issue.id}><AlertCircle size={14} /><div><pre>{issue.message}</pre>{issue.source && <small>{issue.source}</small>}</div></div>)}</section><section className="csu-issue-request"><label className="csu-field"><span>{t('studio.issueDescription')}</span><textarea rows={4} value={description} onChange={e => setDescription(e.target.value)} /></label><div className="csu-actions"><button className="csu-primary" onClick={() => onPrompt(issuePrompt(issues, description, previewUrl), false)}>{t('studio.diagnose')}</button><button onClick={() => setIssues([])}>{t('studio.clearIssues')}</button></div></section></div>}
        {tool === 'setup' && <div className="csu-panel-body"><label className="csu-field"><span>{t('studio.entry')}</span><select value={entry || ''} onChange={e => { useCodeStudio.getState().setEntry(e.target.value); useCodeStudio.getState().updateProject({ devUrl: '' }); setUrlDraft('') }}><option value="" disabled>{t('coding.noEntry')}</option>{htmlFiles.map(file => <option key={file}>{file}</option>)}</select></label><h3>{t('studio.devServer')}</h3><p className="csu-hint">{t('studio.devHint')}</p><label className="csu-field"><span>{t('studio.devUrl')}</span><input placeholder="http://localhost:5173" value={urlDraft} onChange={e => { setUrlDraft(e.target.value); setUrlError('') }} /></label>{urlError && <p className="csu-error">{urlError}</p>}<div className="csu-actions"><button className="csu-primary" onClick={() => { const url = normalizeDevUrl(urlDraft); if (url === null) { setUrlError(t('studio.invalidUrl')); return } useCodeStudio.getState().updateProject({ devUrl: url }); setIssues([]); tools.close() }}>{t('studio.apply')}</button><button onClick={() => { setUrlDraft(''); useCodeStudio.getState().updateProject({ devUrl: '' }); setIssues([]) }}>{t('studio.useStatic')}</button></div>{!!getView('terminal') && <button onClick={openTerminal}><TerminalSquare size={14} />{t('studio.terminal')}</button>}</div>}
    </div>)}
    {showPublish && createPortal(<ConnectPublishDialog root={root} projectName={projectName(root)} entry={entry} htmlFiles={htmlFiles} onClose={() => setShowPublish(false)} />, document.body)}
  </div>
}
