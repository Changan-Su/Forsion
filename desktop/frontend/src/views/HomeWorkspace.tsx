import { lazy, Suspense, useMemo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { create } from 'zustand'
import { MuseIcon } from '../components/HomeAgentIcon'
import { useHomepageClaimed } from '../builtins/homepage'
import HomeMaintenance, { boardEvent, boardSource } from './HomeMaintenance'
import { HomeTransfer } from './HomeTransfer'
import { HomeMenu } from './HomeMenu'
import { homeBase, homeHistory, previousHome } from '../services/backendService'
import { HomeVault } from '@amadeus/blocks/database/linkedCards'
import { vaultScopeKey, vaultScopePending } from '@amadeus/store/vaultKind'
import { getView, Skeleton, useWorkspace } from '@lcl/engine'
import { IS_VIEW_WINDOW } from '@lcl/engine/uiMode'
import { ensureAmadeusReady } from '../amadeusPlugins'
import { openDashboard } from '../amadeusNav'
import { Settings2, Ellipsis, FileOutput, History, FilePlus, ChevronRight, FileInput, House, LayoutDashboard, LayoutGrid, LayoutTemplate, Check, Plus, RefreshCw, Star, X, type LucideIcon } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import { useApp } from '../stores/appStore'
import { homeTarget } from '../services/engine/targets'
import { listHomeDashboards, readHomeDashboard, saveHomeDashboard } from '../services/backendService'
import { disposePageStoreScope, pageStoreFor, usePageStore } from '@amadeus/store/pageStore'
import { generatePageId } from '@amadeus-shared/compiler/names'
import { compile } from '@amadeus-shared/compiler/compile'
import { Surface } from '@amadeus/plugins/dashboardSurface'
import { vaultHomes, knownHome, decodeHome, homeTemplate, originalPlanner, matchesProjectVault, museFile, projectVaultTag, starterVersion, type Starter } from './homeFile'
import { starterKeyFor, starterRecord, updateStarter, type StarterUpdate } from './homeStarter'
import { HomeUpdateNotice, updateSeen } from './HomeUpdateNotice'
import { HomeSpaces } from './HomeSpaces'
import { setHomeEditHandler } from './homeWidgets'
import { ComputerHistoryAsk } from '../components/ComputerHistoryAsk'
import { dropHomeCache, homeCacheKey, readHomeCache, writeHomeCache } from './homeCache'
import { homeIdentityPending, useHomeAccount } from './homeAccount'
import { useHomeSpacesPref, writeHomeSpacesPref } from './homeSpacesPref'
import { hasBriefSource } from './briefSource'
import { returnToHome } from './homeSelection'
import { homeScopeKeys, isUnset, preference, subscribeDefault, useDestination, readDefault, useSelection, writeDefault, type Destination } from './homeDestination'
import './homeWorkspace.css'

registerMessages({
  'homeFiles.returnHome': { zh: '返回我的主页', en: 'Back to my home' },
  'homeFiles.savedAs': {zh:'已保存为「{name}」。请刷新智库并确认文件后缀。',en:'Saved as “{name}”. Refresh the vault and check the file extension.'},
  'homeFiles.blank': {zh:'新建空白主页',en:'New blank home'},
  'homeFiles.from': {zh:'从内置模板新建',en:'Use a built-in template'},
  'homeFiles.import': {zh:'导入文件…',en:'Import file…'},
  'homeFiles.actions': {zh:'更多操作',en:'More actions'},
  'homeFiles.showSpaces': { zh: '在主页显示 Space', en: 'Show Spaces on Home' },
  'homeFiles.manage': {zh:'管理主页…',en:'Manage home…'},
  'homeFiles.noVersion': {zh:'暂无上一版',en:'No previous version'},
  'homeFiles.failedVersion': {zh:'无法读取上一版',en:'Previous version unavailable'},
  'homeFiles.startFailed': {zh:'未能打开今日安排，你的主页文件没有改动。',en:'Could not open the daily planner. Your home files are unchanged.'},
  'homeFiles.CannotOpenThisHome': { zh: '无法打开此主页，原文件未改动。', en: 'Cannot open this home. The original file is unchanged.' },
  'homeFiles.SaveFailedDownloadA': { zh: '未保存，请在离开前下载副本。', en: 'Save failed. Download a copy before leaving.' },
  'homeFiles.DownloadCopy': { zh: '下载副本', en: 'Download copy' },
  'homeFiles.SetAsDefaultOn': { zh: '设为本机默认主页', en: 'Set as default on this device' },
  'homeFiles.Agents': { zh: 'Agent 主页', en: 'Agent dashboards' },
  'homeFiles.export': { zh: '导出…', en: 'Export…' },
  'homeFiles.agentSettings': {zh:'Agent 主页与授权',en:'Agent dashboards & access'},
  'homeFiles.previous': { zh: '恢复上一版…', en: 'Restore previous version…' },
  'homeFiles.New': { zh: '新建主页', en: 'New home' },
  'homeFiles.Unavailable': { zh: '引擎未连接，恢复后会自动加载主页。', en: 'Homes will load when the engine reconnects.' },
  'homeFiles.Refresh': { zh: '刷新主页列表', en: 'Refresh homes' },
  'homeFiles.Reset': { zh: '恢复今日安排为默认', en: 'Use daily planner by default' },
  'homeFiles.openToday': { zh: '打开今日安排', en: 'Open daily planner' },
  'homeFiles.retry': { zh: '重试', en: 'Try again' },
  'homeFiles.gone': { zh: '这份主页已经不在了。', en: 'This home no longer exists.' },
  'homeFiles.noAccount': { zh: '还不知道当前登录的账号。', en: 'The signed-in account is not known yet.' },
  'homeFiles.Empty': { zh: '从模板新建你的第一个主页', en: 'Create your first home from a template' },
  'homeFiles.Close': { zh: '关闭', en: 'Close' },
  'homeFiles.PluginHome': { zh: '插件主页', en: 'Plugin home' },
  'homeFiles.MyDashboards': { zh: '我的主页', en: 'My dashboards' },
  'homeFiles.NewDashboardName': { zh: '新主页名称', en: 'New dashboard name' },
  'homeFiles.Template': { zh: '内置模板', en: 'Built-in templates' },
  'homeFiles.Writing': { zh: '阅读与写作', en: 'Reading and writing' },
  'homeFiles.Planner': { zh: '一周计划', en: 'Weekly planner' },
  'homeFiles.hint.today': { zh: '概览、快捷操作和最近工作', en: 'Overview, shortcuts and recent work' },
  'homeFiles.hint.clock': { zh: '大时钟和常用入口', en: 'Large clock and shortcuts' },
  'homeFiles.hint.writing': { zh: '继续写作和最近文档', en: 'Resume writing and recent files' },
  'homeFiles.hint.planner': { zh: '并排查看日程和待办', en: 'Calendar and tasks side by side' },
  'homeFiles.hint.project': { zh: '连接已有多维表', en: 'Connect an existing database' },
  'homeFiles.Today': { zh: '今日安排', en: 'Daily planner' },
  'homeFiles.Clock': { zh: '专注时钟', en: 'Focus clock' },
  'homeFiles.Project': { zh: '项目工作台', en: 'Project workspace' },
  'homeFiles.OtherVault': { zh: '请切换到创建此项目主页时使用的智库。', en: 'Switch to the vault where you created this project home.' },
  'homeFiles.Database': { zh: '选择项目多维表', en: 'Choose a project database' },
  'homeFiles.Create': { zh: '新建', en: 'Create' },
  'homeFiles.ImportCopy': { zh: '导入副本', en: 'Import copy' },
  'homeFiles.EnableBriefingDashboard': { zh: '启用简报主页', en: 'Enable briefing dashboard' },
  'homeFiles.DailyBriefing': { zh: '今日简报', en: 'Daily briefing' },
  'homeFiles.VaultLinkedFiles': { zh: '智库 · 打开原文件', en: 'Vault · Open original' },
  'homeFiles.CheckTheEngineFile': { zh: '操作失败。请检查引擎、文件名、重名和原生网格格式。', en: 'Check the engine, file name, duplicates and native grid format.' },
})

const SuperProgress = lazy(() => import('./SuperProgress'))
const VaultHome = lazy(() => import('./VaultHome'))
// A debounced save can fail after the grid has unmounted. Keep each editor's
// latest failed revision available in the workspace, isolated by account.
type Recovery = { account?: string | null; name: string; text: string }
const useRecoveries = create<Record<string, Recovery>>(() => ({}))
function forget(id: string) {
  useRecoveries.setState(({ [id]: _saved, ...rest }) => rest, true)
}
// The native sidebar and a pinned home can mount before the managed engine boots.
function useHomeConnection() {
  return useApp(s => !s.cfgLoaded ? 'idle' : s.desktopMode === 'managed' ? s.connState : 'ok')
}

// Placeholder while a home file is being read: never a blank main area.
function HomeSkeleton() {
  return <div className="home-skeleton" aria-busy="true"><Skeleton variant="document" /></div>
}

let instance = 0
type Sink = NonNullable<Parameters<typeof pageStoreFor>[1]>['sink']
// One page store on screen: either attached to the file (`write` set) or a read-only frame
// (a cached copy, or the previous store while the same home is re-read). A read-only frame
// never reaches disk or the recovery list; any save it attempts only marks it `deferred`.
// `flushing` is the writer handed back once, to send the save that was queued when it detached.
type Shown = { target: string; id: string; store: ReturnType<typeof pageStoreFor>; text: string; write?: Sink; flushing?: Sink; settle?: Promise<void>; deferred: boolean }
function sinkOf(cell: Shown): Sink {
  return (...args) => {
    const writer = cell.write ?? cell.flushing
    cell.flushing = undefined
    if (writer) return writer(...args)
    cell.deferred = true
  }
}
function ObjectGrid({ owner, name, slug, automatic, fallback, onMissing }: Destination & { fallback?: ReactNode; onMissing?: () => void }) {
  const { t } = useI18n()
  const [tag, setTag] = useState('')
  const [scope, show] = useState('')
  const [frozen, freeze] = useState(false)
  const [failed, fail] = useState(false)
  const [wrongVault, mismatch] = useState(false)
  const [updated, announce] = useState<StarterUpdate['undo'] | null>(null)
  const vault = usePageStore(vaultScopeKey)
  const connection = useHomeConnection()
  // `account` is for display and cache lookup only. Until the identity is known nothing is read,
  // cached or written; writes re-check the real account themselves.
  const { account, known } = useHomeAccount()
  // A transient reconnect must not dispose an already open editor (a read-only frame is not one).
  const canRead = known && ((!!scope && !frozen) || connection === 'ok')
  const path = 'plugin:forsion-home/' + (slug ? 'agent/'+slug : owner) + '/' + name
  const [revision,refresh]=useState(0)
  // The planner upgrade only runs for a real reported identity (as before), not for "asked, no answer".
  const signedKnown = useApp(s => s.authInfo !== null)
  const starter = owner === 'human' && !slug && !IS_VIEW_WINDOW && signedKnown
  const upgradable = !!automatic && starter
  const target = JSON.stringify([account, vault, path])
  const cacheKey = homeCacheKey(account, vault, owner, slug, name)
  const shown = useRef<Shown | null>(null)
  const last = useRef(target)
  useLayoutEffect(() => () => {
    const current = shown.current
    shown.current = null
    if (current) disposePageStoreScope(current.id)
  }, [])
  useLayoutEffect(() => {
    const drop = () => {
      const current = shown.current
      shown.current = null
      if (current) disposePageStoreScope(current.id)
      show(''); freeze(false)
    }
    // Another file, account or vault: never keep painting the previous one, nor its error.
    // Dropping a store that is still attached flushes its queued save to its own file.
    if (last.current !== target) { last.current = target; fail(false); mismatch(false); announce(null) }
    if (shown.current && shown.current.target !== target) drop()
    // The same home again (reload, identity lost, …): send what was queued through the writer
    // still attached, then hold the store read-only until a successful read takes it back.
    const current = shown.current
    if (current?.write) {
      const writer = current.write
      current.write = undefined
      current.flushing = writer
      current.settle = current.store.getState().flushSave().catch(() => {}).finally(() => {
        if (current.flushing === writer) current.flushing = undefined
      })
      freeze(true)
    }
    if (!shown.current) {
      const hit = readHomeCache(cacheKey)
      let page: ReturnType<typeof decodeHome> | undefined
      try { page = hit && decodeHome(hit.text, name, !slug && owner === 'muse') } catch { dropHomeCache(cacheKey) }
      if (hit && page) {
        const id = 'plugin:forsion-home:' + ++instance
        const cell: Shown = { target, id, text: hit.text, deferred: false, store: undefined! }
        // Read-only until the file is read: nothing reaches disk or the recovery list.
        cell.store = pageStoreFor(id, { sink: sinkOf(cell) })
        cell.store.setState({ ...page, activePage: path, pendingPage: null, status: 'ready', error: null })
        shown.current = cell
        setTag(hit.tag); show(id); freeze(true)
      } else { show(''); freeze(false) }
    }
    if (!canRead) return
    const engine = homeTarget()
    const before = automatic ? useWorkspace.getState() : undefined
    let active = true
    fail(false); mismatch(false)
    let reload: (()=>void)|undefined
    let timer:ReturnType<typeof setInterval>|undefined
    // Read after the detached store's last save landed, so the read sees it.
    void Promise.resolve(shown.current?.settle).then(() => active ? (slug ? boardSource(slug,name) : readHomeDashboard(engine, owner, name)) : undefined).then(async file => {
      if (!active) return
      if (!file && onMissing) { drop(); dropHomeCache(cacheKey); onMissing(); return }
      if (!file) throw Error('Missing dashboard')
      const same = () => active && useApp.getState().authInfo !== null && (useApp.getState().authInfo?.accountId ?? '') === account &&
        vaultScopeKey(usePageStore.getState()) === vault
      if (upgradable) {
        const starterKey = starterKeyFor(account, 'today')
        const raw = preference(starterKey)
        const valid = () => same() && preference(starterKey) === raw
        try {
          const starter = JSON.parse(raw ?? 'null')
          const next = starter?.name === name && typeof starter.id === 'string' && originalPlanner(file.text, starter.id)
          if (next) {
            const history = await homeHistory(engine, name)
            // Removal may produce exactly the original bytes. Never infer
            // "untouched" from missing support, a read error or an old backup.
            if (valid() && history.previous === true && history.file === null) {
              const saved = await saveHomeDashboard(engine, owner, name, next, { untouched: file.version })
              if (!active) return
              file = { text: next, version: saved.version }
              const ws = useWorkspace.getState()
              if (valid() && before?.leftVisible && before.sideProfileKey === 'home' && ws.sideProfileKey === 'home' &&
                ws.leftVisible && before.leftTabs === ws.leftTabs &&
                ws.leftTabs.length === 1 && ws.leftTabs[0].type === 'home-workspace' &&
                ws.mainTabs.length === 1 && ws.mainTabs[0].type === 'homepage' &&
                ws.sideWidths.left === null && !ws.rightVisible && !ws.bottomVisible) ws.toggleSidebar('left')
            }
          }
        } catch {
          // A racing window may already have upgraded or edited this file.
          if (!active) return
          file = await readHomeDashboard(engine, owner, name)
          if (!active) return
          if (!file) throw Error('Missing dashboard')
        }
      }
      let undo: StarterUpdate['undo']
      if (starter) {
        const update = await updateStarter(engine, account, name, file, same)
        if (!active) return
        file = update.file
        undo = update.undo
      }
      const page = decodeHome(file.text, name, !slug && owner === 'muse')
      const matches = await matchesProjectVault(page.manifest.fmExtra ?? '', vault)
      if (!active) return
      if (!matches) { drop(); dropHomeCache(cacheKey); mismatch(true); return }
      const vaultTag = await projectVaultTag(vault)
      if (!active) return
      setTag(vaultTag)
      let expected = file.version
      const previous = shown.current
      // Same bytes as the read-only frame on screen (cached copy or the store being re-read): keep it, reattach the writer
      // against the version just read. A frame that tried to save is replaced by a fresh store instead:
      // nothing that happened while it was read-only is ever written.
      const keep = previous && previous.target === target && previous.text === file.text && !previous.deferred && !previous.store.getState().hasPendingSave()
      const cell: Shown = keep ? previous : { target, id: 'plugin:forsion-home:' + ++instance, text: file.text, deferred: false, store: undefined! }
      const id = cell.id
      cell.write = async (_, manifest, contents) => {
        if (owner === 'muse') return
        const text = compile(manifest, contents)
        try {
          // Identity still being asked: refuse. Asked but unanswered counts as signed out ('').
          const app = useApp.getState()
          if (homeIdentityPending(app) || (app.authInfo?.accountId ?? '') !== account) throw Error('Account changed')
          decodeHome(text, name, false)
          const written = await saveHomeDashboard(engine, owner, name, text, expected)
          expected = written.version
          cell.text = text
          if (shown.current === cell) announce(null)
          // A store already replaced or dropped must not overwrite the cache of what is on screen now.
          if (shown.current === cell) writeHomeCache(cacheKey, { text, version: written.version, tag: vaultTag })
          forget(id)
        } catch (error) {
          useRecoveries.setState({ [id]: { account, name, text } })
          throw error
        }
      }
      if (!keep) cell.store = pageStoreFor(id, { sink: sinkOf(cell) })
      const store = cell.store
      reload = () => {
        void store.getState().flushSave(true).then(()=>{ if (active) refresh(n=>n+1) }).catch(()=>{})
      }
      if (slug || (owner==='human' && file.text.includes('type: home-agent-note'))) {
        timer=setInterval(()=>{
          if (!active || document.hidden || store.getState().hasPendingSave()) return
          const known=expected
          void (slug ? boardSource(slug,name) : readHomeDashboard(engine,owner,name)).then(latest=>{
            if (active && latest && expected===known && latest.version!==known && !store.getState().hasPendingSave()) reload?.()
          }).catch(()=>{})
        },30000)
      }
      writeHomeCache(cacheKey, { text: file.text, version: file.version, tag: vaultTag })
      if (!keep) {
        store.setState({ ...page, activePage: path, pendingPage: null, status: 'ready', error: null })
        shown.current = cell
        if (previous) disposePageStoreScope(previous.id)
        show(id)
      }
      announce(undo && !updateSeen(name, undo.after) ? undo : null)
      freeze(false)
    }).catch(() => { if (active) { drop(); dropHomeCache(cacheKey); announce(null); fail(true) } })
    const changed = (event:Event) => {
      const d = (event as CustomEvent).detail
      if (d?.name===name && d?.slug===slug) reload?.()
    }
    window.addEventListener(boardEvent,changed)
    return () => {
      clearInterval(timer)
      window.removeEventListener(boardEvent,changed)
      active = false
      // The store on screen stays until the next read replaces it or the grid unmounts;
      // a re-run for the same home detaches its writer first (above).
    }
  }, [name, owner, account, path, vault, canRead, slug, revision, onMissing, automatic, starter, upgradable, target, cacheKey])
  // Undo is an ordinary save over the exact bytes the update published. An edit made meanwhile is
  // saved first and changes that version, so the undo is refused and the edit stays.
  const revert = async () => {
    const cell = shown.current
    if (!updated || !cell) return
    freeze(true)
    try {
      await cell.store.getState().flushSave(true)
      const app = useApp.getState()
      if (homeIdentityPending(app) || (app.authInfo?.accountId ?? '') !== account) throw Error('Account changed')
      await saveHomeDashboard(homeTarget(), 'human', name, updated.text, updated.after)
    } catch { useApp.getState().toast(t('homeUpdate.undoFailed'), true) }
    announce(null)
    refresh(n => n + 1)
  }
  if (!canRead && connection === 'err') return fallback ?? <p role="alert">{t('homeFiles.Unavailable')}</p>
  if (wrongVault) return <p role="alert">{t('homeFiles.OtherVault')}</p>
  if (failed) return fallback ?? <p role="alert">{t('homeFiles.CannotOpenThisHome')}</p>
  if (!scope) return <HomeSkeleton/>
  return <div className="home-grid" data-home-scope={scope}>
    {slug && <Suspense fallback={null}><SuperProgress slug={slug}/></Suspense>}
    {updated && <HomeUpdateNotice key={updated.after} name={name} after={updated.after} fresh={updated.fresh} types={updated.types}
      busy={frozen} onUndo={() => void revert()} onClose={() => announce(null)}/>}
    {/* 「Space」一节放进仪表盘自己的滚动区、卡片网格下面(方案 A);只给人的主页,Muse / Agent 主页不挂 */}
    {/* 缓存画面整块 inert:卡片里的任何输入都进不来,不会落进不写盘的 sink 被丢掉;换 store 时按 scope 重挂 */}
    <div inert={frozen || undefined}><HomeVault.Provider value={tag}><Surface key={scope} scope={scope} dashPath={path} locked frozen={frozen} onEditRequest={owner === 'human' && !slug ? setHomeEditHandler : undefined} footer={owner === 'human' && !slug ? <HomeSpaces account={account}/> : undefined} /></HomeVault.Provider></div>
  </div>
}

export function MuseDashboard({ fallback }: { fallback: ReactNode }) {
  return <ObjectGrid owner="muse" name={museFile} fallback={fallback}/>
}

const BriefFallback = lazy(() => import('./museBrief/MuseBriefView').then(m => ({ default: m.MuseBriefView })))
export async function selectMuseHome() {
  const account = useApp.getState().authInfo?.accountId
  const opening = usePageStore.getState().onlineVaultOpening
  if (opening) await opening
  const page = usePageStore.getState()
  if (vaultScopePending(page) || account !== useApp.getState().authInfo?.accountId) return
  const scope = JSON.stringify([account ?? '', vaultScopeKey(page)])
  useSelection.setState({ scope, value: { owner: 'muse', name: museFile } })
}
// A write may outlive its sidebar. Each completion also invalidates a remounted list.
type WriteState = { status: 'busy' | 'failed' | 'done' }
const useWrites = create<Record<string, WriteState>>(() => ({}))
const same = (a: Destination | null, b: Destination | null) => !!a?.vault === !!b?.vault && a?.owner === b?.owner && a?.name === b?.name && a?.slug === b?.slug

function useHomeScope(account: string) {
  const vault = usePageStore(s => s.vaultRoot)
  const opening = usePageStore(vaultScopePending)
  const identity = usePageStore(vaultScopeKey)
  const { scope, pref } = homeScopeKeys(account, vault, identity)
  useEffect(() => { if (getView('amadeus-editor')) ensureAmadeusReady() }, [])
  return { scope, pref, identity, opening }
}

async function starterDashboard(account: string, template: Starter, title: string, muse: boolean, valid: () => boolean) {
  const target = homeTarget()
  const names = await listHomeDashboards(target, 'human')
  if (!valid()) return
  // Human files share a directory. Only reuse an ID this account created,
  // never another user's document that happens to have the template title.
  const starterKey = starterKeyFor(account, template)
  const starter = starterRecord(account, template)
  if (starter && names.includes(starter.name)) {
    const file = await readHomeDashboard(target, 'human', starter.name)
    if (!valid()) return
    if (!file) throw Error('Home changed')
    if (file.text.startsWith('---\namadeus_page: ' + starter.id + '\n')) {
      decodeHome(file.text, starter.name, false)
      return starter.name
    }
  }
  let name = title + '.dashboard.md'
  for (let n = 2; names.some(v => v.toLowerCase() === name.toLowerCase()); n++) name = title + ' ' + n + '.dashboard.md'
  const id = generatePageId()
  // When the engine cannot say who writes briefs, the Muse switch decides; one card never keeps the page from being made.
  const options = { calendar: !!getView('home-tasks'), muse: !!getView('home-brief') && await hasBriefSource(muse).catch(() => muse) }
  const text = homeTemplate(template, id, options)
  const version = starterVersion(template)
  decodeHome(text, name, false)
  // An engine that keeps no bases still gets the page; the version below then says what it was made from.
  const known = await homeBase(target, name).then(r => r.known === true, () => false)
  if (!valid()) return
  try {
    await saveHomeDashboard(target, 'human', name, text, known ? { from: null, base: { template, version, options, text } } : null)
  } catch (error) {
    // A second window can win create-only. Never overwrite its file.
    if (!valid()) return
    const winner = await readHomeDashboard(target, 'human', name)
    const other = starterRecord(account, template)
    if (!winner || other?.name !== name || !winner.text.startsWith('---\namadeus_page: ' + other.id + '\n')) throw error
    decodeHome(winner.text, name, false)
    return valid() ? name : undefined
  }
  localStorage.setItem(starterKey, JSON.stringify({ id, name, version }))
  return valid() ? name : undefined
}

export function HomeStatus() {
  const { t } = useI18n()
  const account = useApp(s => s.authInfo?.accountId ?? '')
  const { scope, pref, opening } = useHomeScope(account)
  const { saved, needsDefault } = useDestination(scope, pref)
  const claimed = useHomepageClaimed()
  if (opening) return <strong>{t('guide.homeWaiting')}</strong>
  const daily = !claimed && (needsDefault || saved?.automatic)
  return <strong>{t(daily ? 'guide.default' : 'guide.saved')}</strong>
}

// An explicit pick uses the same create-only template path as automatic first launch.
// Never reinterpret an existing file with a matching display title as a starter.
export function HomeChoice({ commitRef }: { commitRef: React.MutableRefObject<(() => Promise<void | boolean>) | null> }) {
  const { t } = useI18n()
  const account = useApp(s => s.authInfo?.accountId)
  const ready = useApp(s => s.authInfo !== null)
  const { scope, pref, opening } = useHomeScope(account ?? '')
  const { saved, muse } = useDestination(scope, pref)
  const raw = useSyncExternalStore(subscribeDefault, () => preference(pref))
  const claimed = useHomepageClaimed()
  const connection = useHomeConnection()
  const canPick = !opening && ready && !claimed && connection === 'ok' && raw !== undefined
  const [choice, setChoice] = useState<{ scope: string; pref: string; raw: string | null; value: Starter }>()
  const selected = choice?.scope === scope && choice.pref === pref && choice.raw === raw ? choice.value : undefined
  // Do not retarget a draft to another account, vault or newly saved preference.
  useEffect(() => { if (choice && (!selected || !canPick)) setChoice(undefined) }, [choice, selected, canPick])
  const initial = saved?.automatic || isUnset(raw) ? 'today' : 'keep'
  useEffect(() => {
    if (!selected || !canPick) return
    let live = true
    const valid = () => live && preference(pref) === raw && useApp.getState().authInfo?.accountId === account &&
      JSON.stringify([account ?? '', vaultScopeKey(usePageStore.getState())]) === scope
    commitRef.current = async () => {
      const name = await starterDashboard(account ?? '', selected, t(`guide.${selected}`), muse, valid)
      if (!name || !valid()) throw Error(t('guide.homeChanged'))
      const dest = { owner: 'human' as const, name }
      writeDefault(pref, dest)
      useSelection.setState({ scope, value: dest })
    }
    return () => { live = false; commitRef.current = null }
  }, [scope, pref, selected, raw, account, muse, canPick, commitRef, t])
  if (!canPick) return <span className="ob3-note">{t(claimed ? 'guide.saved' : 'guide.homeWaiting')}</span>
  return <div className="ob3-actions ob-home-choice" role="group" aria-label={t('guide.home')}>
    <span>{t('guide.home')}</span>
    {initial === 'keep' && <button type="button" className="ob3-pill" aria-pressed={!selected} onClick={() => setChoice(undefined)}>{t('guide.homeKeep')}</button>}
    {(['today', 'writing'] as const).map(value => <button type="button" className="ob3-pill" key={value} data-ob-home={value}
      aria-pressed={(selected ?? initial) === value} onClick={() => setChoice(value === initial ? undefined : { scope, pref, raw, value })}>{t(`guide.${value}`)}</button>)}
  </div>
}

/** children = the Home plugin's own page, drawn only while that plugin has taken Home over. */
export function HomeWorkspace({ account, children }: { account: string; children?: ReactNode }) {
  const context = useHomeScope(account)
  if (context.opening) return <HomeSkeleton/>
  return <Workspace key={context.scope} {...context} account={account}>{children}</Workspace>
}

/** No home can be drawn: say why and give the way on. */
function HomeNotice({ text, action, onAction }: { text: string; action?: string; onAction?: () => void }) {
  return <div className="home-notice" role="alert">
    <p>{text}</p>
    {action && <button type="button" className="btn" onClick={onAction}>{action}</button>}
  </div>
}

// How long to wait for "who is signed in" before offering Daily planner without the answer.
const ACCOUNT_WAIT_MS = 3000

function Workspace({ children, pref, account, scope }: { children?: ReactNode; pref: string; account: string; scope: string }) {
  const { t } = useI18n()
  const { current: chosen, saved, needsDefault, museAway, claimed, muse } = useDestination(scope, pref)
  // Daily planner drawn while the chosen home cannot be; the preference stays as it is.
  const [standIn, setStandIn] = useState<Destination | null>(null)
  const current = chosen ?? (claimed ? null : standIn)
  // A confirmed deletion is not a request to recreate the dashboard.
  // Keep the preference so the reset action remains available.
  const missing = useCallback(() => useSelection.setState({scope,value:null}), [scope])
  const connection = useHomeConnection()
  const accountReady = useApp(s => s.authInfo !== null)
  // The `account` prop may be the last-account display hint. Recoveries and a vault home (which reads
  // and edits the vault directly, without a read-only frame) wait for the real identity.
  const identity = useHomeAccount()
  const [failed, fail] = useState(false)
  // The user asked for Daily planner from the notice: seed even where it is not automatic.
  const [asked, ask] = useState(false)
  const [waited, setWaited] = useState(false)
  const title = t('homeFiles.Today')
  const seeding = !current && !claimed && (needsDefault || museAway || asked)
  // Never seed on our own for an account that was not reported; a click may (it reads as signed out).
  const canSeed = connection === 'ok' && (accountReady || (asked && identity.known))
  useEffect(() => {
    if (!seeding || accountReady || connection !== 'ok') return
    const timer = setTimeout(() => setWaited(true), ACCOUNT_WAIT_MS)
    return () => clearTimeout(timer)
  }, [seeding, accountReady, connection])
  useEffect(() => fail(false), [connection, account])
  useEffect(() => {
    if (!seeding || !canSeed || failed) return
    let active = true
    const raw = preference(pref)
    const picked = () => { const s = useSelection.getState(); return s.scope === scope ? s.value : null }
    const before = picked()
    const unchanged = () => { const now = preference(pref); return now === raw || (isUnset(now) && isUnset(raw)) }
    const valid = () => active && unchanged() && picked() === before &&
      JSON.stringify([useApp.getState().authInfo?.accountId ?? '', vaultScopeKey(usePageStore.getState())]) === scope
    void starterDashboard(account, 'today', title, muse, valid).then(name => {
      if (!name || !valid()) return
      ask(false)
      // Only an unset default or a deleted automatic planner is replaced; anything else stays as it is.
      if (!isUnset(raw) && !readDefault(raw)?.automatic) { setStandIn({ owner: 'human', name }); return }
      writeDefault(pref, { owner: 'human', name, automatic: true })
      if (useSelection.getState().scope === scope) returnToHome()
    }).catch(() => { if (valid()) fail(true) })
    return () => { active = false }
  }, [seeding, canSeed, failed, account, scope, pref, title, muse])
  const openToday = () => {
    fail(false)
    ask(true)
  }
  const placeholder = () => {
    if (claimed) return children
    if (connection === 'err') return <HomeNotice text={t('homeFiles.Unavailable')}/>
    if (failed) return <HomeNotice text={t('homeFiles.startFailed')} action={t('homeFiles.retry')} onAction={openToday}/>
    if (!seeding) return <HomeNotice text={t(saved ? 'homeFiles.gone' : 'homeFiles.CannotOpenThisHome')} action={t('homeFiles.openToday')} onAction={openToday}/>
    // A click counts as signed out, so it is offered only once the app has an answer about the account.
    if (!canSeed && waited && connection === 'ok') return <HomeNotice text={t('homeFiles.noAccount')} {...(identity.known ? { action: t('homeFiles.openToday'), onAction: openToday } : {})}/>
    return <HomeSkeleton/>
  }
  const recoveries = useRecoveries()
  return <div className="home-workspace">
    {identity.known && Object.entries(recoveries).filter(([, r]) => (r.account ?? '') === identity.account).map(([id, r]) =>
      <div key={id} role="alert" className="home-recovery">
        {t('homeFiles.SaveFailedDownloadA')} {r.name}
        <a download={r.name} href={'data:text/markdown;charset=utf-8,' + encodeURIComponent(r.text)}>{t('homeFiles.DownloadCopy')}</a>
        <button aria-label={t('homeFiles.Close')} onClick={() => forget(id)}><X size={14}/></button>
      </div>)}
    {current && (current.slug || current.owner === 'muse') && !same(current, saved) &&
      <button className="btn home-return" onClick={returnToHome}>{t('homeFiles.returnHome')}</button>}
    {IS_VIEW_WINDOW && <details className="home-detached">
      <summary>{t('homeFiles.HomeWorkspace')}</summary>
      <HomePanel/>
    </details>}
    {(!current || (current.owner === 'human' && !current.slug)) && !claimed && <ComputerHistoryAsk/>}
    <div className="home-content">
      {!current ? placeholder() : current.vault ? (identity.known ? <Suspense fallback={null}><VaultHome key={current.name} path={current.name}/></Suspense> : <HomeSkeleton/>) : <ObjectGrid key={JSON.stringify(current)} owner={current.owner} name={current.name} slug={current.slug} automatic={current.automatic}
        fallback={current.owner === 'muse' && !current.slug ? <Suspense fallback={null}><BriefFallback previewOnly/></Suspense> : undefined} onMissing={current.automatic ? missing : undefined}/>}
    </div>
  </div>
}

export function HomePanel() {
  const account = useApp(s => s.authInfo?.accountId)
  const context = useHomeScope(account ?? '')
  if (context.opening) return <Skeleton variant="list" />
  return <Panel key={context.scope} {...context} account={account}/>
}

function Panel({
  account,
  scope,
  pref,
  identity,
}: ReturnType<typeof useHomeScope> & { account?: string | null }) {
  const { t } = useI18n()
  const { current, muse, saved, claimed } = useDestination(scope, pref)
  const [menu, popup] = useState<{ anchor: HTMLElement; dest?: Destination }>()
  const spacesPref = useHomeSpacesPref(account ?? '')
  const [manage, settings] = useState<string>()
  const [transfer, openTransfer] = useState<{
    file?: File
    name?: string
    restore?: string
    blank?: boolean
  }>()
  const [previous, setPrevious] = useState<string | null>()
  const targetName = menu?.dest?.owner === 'human' && !menu.dest.vault ? menu.dest.name : undefined
  useEffect(() => {
    if (!targetName) return
    let active = true
    void previousHome(homeTarget(), targetName)
      .then((file) => {
        if (active) setPrevious(file?.version ?? null)
      })
      .catch(() => {
        if (active) setPrevious('')
      })
    return () => {
      active = false
    }
  }, [targetName])
  const toggle = (anchor: HTMLElement, dest?: Destination) => {
    if (menu?.anchor === anchor) {
      popup(undefined)
      return
    }
    setPrevious(undefined)
    popup({ anchor, dest })
  }
  const [revision, refresh] = useState(0)
  const mounted = useRef(true)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const connection = useHomeConnection()
  const [names, list] = useState<string[] | null>(null)
  const [agent, available] = useState<boolean | null>(null)
  const files = usePageStore((s) => s.files)
  const [savedAs, setSavedAs] = useState('')
  const [error, report] = useState(false)
  const write = useWrites((s) => s[scope])
  const busy = write?.status === 'busy'
  const mark = (status: WriteState['status']) => useWrites.setState({ [scope]: { status } })
  useEffect(() => {
    if (menu && !menu.anchor.closest('.home-nav')) popup(undefined)
  }, [menu, names, agent])
  const databases = transfer ? files.filter((path) => /\.db$/i.test(path)) : []
  const templates = [
    { id: 'today', name: t('homeFiles.Today') },
    { id: 'clock', name: t('homeFiles.Clock') },
    { id: 'writing', name: t('homeFiles.Writing') },
  ]
  if (getView('home-tasks')) templates.push({ id: 'planner', name: t('homeFiles.Planner') })
  if (databases.length && getView('amadeus-db'))
    templates.push({ id: 'project', name: t('homeFiles.Project') })
  const picker = useRef<HTMLInputElement>(null)
  const pages = usePageStore(s=>s.pages)
  const dashboards = useMemo(() => vaultHomes(files,pages), [files,pages])
  const go = (value: Destination | null) => {
    useSelection.setState({ scope, value })
    if (mounted.current && !IS_VIEW_WINDOW) useWorkspace.getState().openView('homepage', {}, 'main')
  }
  const setDefault = (dest: Destination) => {
    try {
      const next = same(saved, dest) ? null : dest
      writeDefault(pref, next)
      useSelection.setState({ scope, value: current })
    } catch {
      report(true)
    }
  }
  useEffect(() => {
    let live = true
    if (write?.status === 'busy') return
    report(false)
    list(null)
    available(null)
    if (connection !== 'ok') return
    const target = homeTarget()
    void listHomeDashboards(target, 'human')
      .then((v) => {
        if (live) list(v)
      })
      .catch(() => {
        if (live) report(true)
      })
    if (muse)
      void listHomeDashboards(target, 'muse')
        .then((v) => {
          if (live) available(v.includes(museFile))
        })
        .catch(() => {
          if (live) report(true)
        })
    return () => {
      live = false
    }
  }, [revision, muse, connection, write, saved?.automatic, saved?.name])
  const availableName = (label: string) =>
    !!names &&
    mounted.current &&
    !busy &&
    /^[\p{L}\p{N}_-][\p{L}\p{N}_ -]{0,63}$/u.test(label) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(label) &&
    !names.some((n) => n.toLowerCase() === label.toLowerCase() + '.dashboard.md') &&
    account === useApp.getState().authInfo?.accountId &&
    identity === vaultScopeKey(usePageStore.getState())
  const copy = async (label: string, text: string) => {
    const name = label + '.dashboard.md'
    if (
      !availableName(label) ||
      useWrites.getState()[scope]?.status === 'busy' ||
      account !== useApp.getState().authInfo?.accountId ||
      identity !== vaultScopeKey(usePageStore.getState())
    )
      throw Error('Invalid destination')
    const selection = useSelection.getState()
    decodeHome(text, name, false)
    mark('busy')
    try {
      await saveHomeDashboard(homeTarget(), 'human', name, text, null)
      mark('done')
      if (
        mounted.current &&
        selection === useSelection.getState() &&
        account === useApp.getState().authInfo?.accountId &&
        identity === vaultScopeKey(usePageStore.getState())
      )
        go({ owner: 'human', name })
    } catch (e) {
      mark('failed')
      throw e
    }
  }
  const enableBrief = async () => {
    if (busy || connection !== 'ok' || agent !== false) return
    mark('busy')
    report(false)
    const selection = useSelection.getState()
    try {
      await saveHomeDashboard(homeTarget(), 'muse', museFile, homeTemplate('muse'), null)
      mark('done')
      if (
        account === useApp.getState().authInfo?.accountId &&
        identity === vaultScopeKey(usePageStore.getState()) &&
        selection === useSelection.getState()
      )
        go({ owner: 'muse', name: museFile })
    } catch {
      mark('failed')
    }
  }
  const row = (dest: Destination, label: string, Icon: LucideIcon = LayoutDashboard) => {
    const pinned = same(saved, dest)
    const expanded = same(menu?.dest ?? null, dest)
    const more = (el: HTMLElement) =>
      toggle(el.closest('.home-nav-item')!.querySelector<HTMLElement>('.home-more')!, dest)
    return (
      <div
        key={dest.name}
        className="home-nav-item"
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          more(e.currentTarget)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault()
            more(e.currentTarget)
          }
        }}
      >
        <button
          aria-current={same(current, dest) ? 'page' : undefined}
          title={label}
          onClick={() => dest.vault ? openDashboard(dest.name) : go(dest)}
        >
          <Icon size={16} />
          <span>{label}</span>
        </button>
        {pinned && <Star size={12} fill="currentColor" aria-label={t('homeFiles.SetAsDefaultOn')} />}
        <button
          className="home-more"
          aria-expanded={expanded}
          aria-label={t('homeFiles.actions') + ' · ' + label}
          onClick={(e) => toggle(e.currentTarget, dest)}
        >
          <Ellipsis size={16} />
        </button>
      </div>
    )
  }
  return (
    <nav className="home-nav" aria-label={t('homeFiles.HomeWorkspace')}>
      <header>
        <strong>{t('homeFiles.HomeWorkspace')}</strong>
        <button
          title={t('homeFiles.New')}
          aria-label={t('homeFiles.New')}
          aria-expanded={!!menu && !menu.dest}
          onClick={(e) => toggle(e.currentTarget)}
        >
          <Plus size={18} />
        </button>
      </header>
      {menu && (
        <HomeMenu anchor={menu.anchor} close={() => popup(undefined)}>
          {!menu.dest ? (
            <>
              <button disabled={!names || busy} onClick={() => openTransfer({ blank: true })}>
                <FilePlus size={16} />
                {t('homeFiles.blank')}
              </button>
              <button disabled={!names || busy} onClick={() => openTransfer({})}>
                <LayoutTemplate size={16} />
                {t('homeFiles.from')}
              </button>
              <button disabled={!names || busy} onClick={() => picker.current?.click()}>
                <FileInput size={16} />
                {t('homeFiles.import')}
              </button>
              {names?.length === 0 && (
                <button disabled={busy} onClick={() => settings('')}>
                  <Settings2 size={16} />
                  {t('homeFiles.agentSettings')}
                </button>
              )}
            </>
          ) : (
            <>
              {targetName && (
                <button disabled={busy} onClick={() => settings(targetName)}>
                  <Settings2 size={16} />
                  {t('homeFiles.manage')}
                </button>
              )}
              {/* The automatic planner already is what "reset" goes back to. */}
              {!(saved?.automatic && same(saved, menu.dest)) && <button data-home-default disabled={busy} onClick={() => setDefault(menu.dest!)}>
                <Star size={16} />
                {t(same(saved, menu.dest) ? 'homeFiles.Reset' : 'homeFiles.SetAsDefaultOn')}
              </button>}
              {menu.dest.owner === 'human' && !menu.dest.slug && !menu.dest.vault && (
                <button data-home-spaces disabled={busy} role="menuitemcheckbox" aria-checked={spacesPref.show} onClick={() => writeHomeSpacesPref(account ?? '', { show: !spacesPref.show })}>
                  <LayoutGrid size={16} />
                  {t('homeFiles.showSpaces')}
                  {spacesPref.show && <Check size={14} className="home-menu-check" />}
                </button>
              )}
              {targetName && (
                <>
                  <div className="ctx-separator" role="separator" />
                  <button disabled={busy} onClick={() => openTransfer({ name: targetName })}>
                    <FileOutput size={16} />
                    {t('homeFiles.export')}
                  </button>
                  <button
                    disabled={busy || !previous}
                    onClick={() => openTransfer({ name: targetName, restore: previous! })}
                  >
                    <History size={16} />
                    {previous
                      ? t('homeFiles.previous')
                      : previous === undefined
                        ? '…'
                        : t(previous === null ? 'homeFiles.noVersion' : 'homeFiles.failedVersion')}
                  </button>
                </>
              )}
            </>
          )}
          {(menu.dest || error) && (
            <button
              disabled={busy}
              onClick={() => menu?.dest?.vault ? void usePageStore.getState().refreshStructure().catch(()=>report(true)) : (write?.status === 'failed' ? mark('done') : refresh((n) => n + 1))}
            >
              <RefreshCw size={16} />
              {t('homeFiles.Refresh')}
            </button>
          )}
        </HomeMenu>
      )}
      <div className="home-nav-scroll">
        {savedAs && <p role="status">{t('homeFiles.savedAs',{name:savedAs})}
          <button aria-label={t('homeFiles.Close')} onClick={()=>setSavedAs('')}><X size={14}/></button></p>}
        {connection === 'err' && <p role="alert">{t('homeFiles.Unavailable')}</p>}
        {(error || (!transfer && write?.status === 'failed')) && (
          <p role="alert">{t('homeFiles.CheckTheEngineFile')}</p>
        )}
        {claimed && (
          <button className="home-nav-plugin" aria-current={!current ? 'page' : undefined} onClick={() => go(null)}>
            <House size={16} />
            {t('homeFiles.PluginHome')}
          </button>
        )}
        {saved &&
          (saved.owner === 'human' ? names && !names.includes(saved.name) : !muse || agent === false) && (
            <button
              onClick={() => {
                try { writeDefault(pref, null) } catch { report(true); return }
                go(null)
              }}
            >
              <Star size={15} />
              {t('homeFiles.Reset')}
            </button>
          )}
        <details open>
          <summary>
            <ChevronRight size={14} />
            {t('homeFiles.MyDashboards')}
          </summary>
          {names?.map((name) => row({ owner: 'human', name }, name.replace(/\.dashboard\.md$/i, '')))}
          {names?.length === 0 && (
            <button onClick={() => openTransfer({})}>
              <Plus size={15} />
              {t('homeFiles.Empty')}
            </button>
          )}
        </details>
        {muse && (
          <details open>
            <summary>
              <ChevronRight size={14} />
              {t('homeFiles.Agents')}
            </summary>
            {agent ? (
              row(
                { owner: 'muse', name: museFile },
                t('space.muse') + ' · ' + t('homeFiles.DailyBriefing'),
                MuseIcon,
              )
            ) : (
              <button aria-current={current?.owner === 'muse' && !current.slug ? 'page' : undefined} disabled={agent === null || busy} onClick={() => void enableBrief()}>
                <MuseIcon size={18} />
                {t('space.muse')} · {t('homeFiles.EnableBriefingDashboard')}
              </button>
            )}
          </details>
        )}
        {!!dashboards.length && (
          <details open>
            <summary>
              <ChevronRight size={14} />
              {t('homeFiles.VaultLinkedFiles')}
            </summary>
            {dashboards.map((path) => (
              row({owner:'human',vault:true,name:path},path.replace(/\.dashboard\.md$/i,''))
            ))}
          </details>
        )}
      </div>
      {manage !== undefined && (
        <HomeMaintenance
          initial={manage || undefined}
          open={(slug, name) => go({ slug, name, owner: 'muse' })}
          close={() => settings(undefined)}
        />
      )}
      {transfer && (
        <HomeTransfer
          {...transfer}
          templates={templates}
          databases={databases}
          names={names}
          vault={identity}
          storeCopy={usePageStore.getState().vaultRoot ? async (seed,text) => {
            const { amadeus } = await import('@amadeus/api')
            const current = () => mounted.current && vaultScopeKey(usePageStore.getState())===identity &&
              (useApp.getState().authInfo?.accountId ?? '') === (account ?? '')
            if (!current()) throw Error('Home scope changed')
            const state = usePageStore.getState()
            const paths = new Set([...state.files,...state.pages].map(p=>p.toLowerCase()))
            let name = seed + '.dashboard.md'
            for (let i=2; paths.has(name.toLowerCase()); i++) name=seed+' '+i+'.dashboard.md'
            const result = await amadeus.saveAttachment('',name,new TextEncoder().encode(text),{mode:'vault',folder:''})
            if (!current()) return
            // The attachment already exists. A collision or refresh error must
            // never invite a second write or open the other window's file.
            try {
              await state.refreshStructure()
              if (!current()) return
              const latest = usePageStore.getState()
              if (knownHome(result.base,latest.files,latest.pages)) {
                setSavedAs('')
                openDashboard(result.base)
                return
              }
            } catch { /* report the actual saved name below */ }
            if (current()) setSavedAs(result.base)
          } : undefined}
          muse={muse}
          available={availableName}
          close={() => openTransfer(undefined)}
          create={copy}
        />
      )}
      <input
        ref={picker}
        type="file"
        hidden
        accept=".md,.json"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) openTransfer({ file })
          e.target.value = ''
        }}
      />
    </nav>
  )
}
