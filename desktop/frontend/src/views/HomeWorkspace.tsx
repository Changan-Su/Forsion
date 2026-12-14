import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { create } from 'zustand'
import { useBuiltins } from '../builtins'
import { vaultScopeKey } from '@amadeus/store/vaultKind'
import { getView } from '@lcl/engine'
import { ensureAmadeusReady } from '../amadeusPlugins'
import { openDashboard } from '../amadeusNav'
import { FolderOpen, House, Star, X } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import { useApp } from '../stores/appStore'
import { museAvailable } from '../features/runtime'
import { homeTarget } from '../services/engine/targets'
import { listHomeDashboards, readHomeDashboard, saveHomeDashboard, type HomeOwner } from '../services/backendService'
import { disposePageStoreScope, pageStoreFor, usePageStore } from '@amadeus/store/pageStore'
import { compile } from '@amadeus-shared/compiler/compile'
import { Surface } from '@amadeus/plugins/dashboardSurface'
import { decodeHome, homeTemplate, matchesProjectVault, museFile, projectVaultTag, type HomeTemplate } from './homeFile'
import './homeWorkspace.css'

registerMessages({
  'homeFiles.CannotOpenThisHome': { zh: '无法打开此主页，原文件未改动。', en: 'Cannot open this home. The original file is unchanged.' },
  'homeFiles.SaveFailedDownloadA': { zh: '未保存，请在离开前下载副本。', en: 'Save failed. Download a copy before leaving.' },
  'homeFiles.DownloadCopy': { zh: '下载副本', en: 'Download copy' },
  'homeFiles.Home': { zh: '主页', en: 'Home' },
  'homeFiles.SetAsDefaultOn': { zh: '设为本机默认主页', en: 'Set as default on this device' },
  'homeFiles.SetDefault': { zh: '设为默认', en: 'Set default' },
  'homeFiles.HomeWorkspace': { zh: '主页工作区', en: 'Home workspace' },
  'homeFiles.Close': { zh: '关闭', en: 'Close' },
  'homeFiles.ClassicHome': { zh: '经典主页', en: 'Classic home' },
  'homeFiles.MyDashboards': { zh: '我的主页', en: 'My dashboards' },
  'homeFiles.NewDashboardName': { zh: '新主页名称', en: 'New dashboard name' },
  'homeFiles.Template': { zh: '模板', en: 'Template' },
  'homeFiles.Today': { zh: '今日安排', en: 'Daily planner' },
  'homeFiles.Clock': { zh: '时钟主页', en: 'Clock and shortcuts' },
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

type Destination = { owner: HomeOwner; name: string }
// A debounced save can fail after the grid has unmounted. Keep each editor's
// latest failed revision available in the workspace, isolated by account.
type Recovery = { account?: string | null; name: string; text: string }
const useRecoveries = create<Record<string, Recovery>>(() => ({}))
function forget(id: string) {
  useRecoveries.setState(({ [id]: _saved, ...rest }) => rest, true)
}
let instance = 0
function ObjectGrid({ owner, name, fallback }: { owner: HomeOwner; name: string; fallback?: ReactNode }) {
  const { t } = useI18n()
  const [scope, show] = useState('')
  const [failed, fail] = useState(false)
  const [wrongVault, mismatch] = useState(false)
  const vault = usePageStore(vaultScopeKey)
  const path = 'plugin:forsion-home/' + owner + '/' + name
  const account = useApp(s => s.authInfo?.accountId)
  useLayoutEffect(() => {
    const target = homeTarget()
    const id = 'plugin:forsion-home:' + ++instance
    let active = true
    let mounted = false
    show(''); fail(false); mismatch(false)
    void readHomeDashboard(target, owner, name).then(async file => {
      if (!active) return
      if (!file) throw Error('Missing dashboard')
      const page = decodeHome(file.text, name, owner === 'muse')
      const matches = await matchesProjectVault(page.manifest.fmExtra ?? '', vault)
      if (!active) return
      if (!matches) { mismatch(true); return }
      let expected = file.version
      const store = pageStoreFor(id, {
        sink: async (_, manifest, contents) => {
          if (owner === 'muse') return
          const text = compile(manifest, contents)
          try {
            if (account !== useApp.getState().authInfo?.accountId) throw Error('Account changed')
            decodeHome(text, name, false)
            const written = await saveHomeDashboard(target, owner, name, text, expected)
            expected = written.version
            forget(id)
          } catch (error) {
            useRecoveries.setState({ [id]: { account, name, text } })
            throw error
          }
        },
      })
      mounted = true
      store.setState({ ...page, activePage: path, pendingPage: null, status: 'ready', error: null })
      show(id)
    }).catch(() => { if (active) fail(true) })
    return () => {
      active = false
      if (mounted) disposePageStoreScope(id)
    }
  }, [name, owner, account, path, vault])
  if (wrongVault) return <p role="alert">{t('homeFiles.OtherVault')}</p>
  if (failed) return fallback ?? <p role="alert">{t('homeFiles.CannotOpenThisHome')}</p>
  if (!scope) return null
  return <div className="home-grid">
    <div><Surface scope={scope} dashPath={path} locked /></div>
  </div>
}

export function MuseDashboard({ fallback }: { fallback: ReactNode }) {
  return <ObjectGrid owner="muse" name={museFile} fallback={fallback}/>
}

function readDefault(key: string): Destination | null {
  try {
    const d = JSON.parse(localStorage.getItem(key) || 'null')
    if (typeof d?.name === 'string' && (d.owner === 'human' || (d.owner === 'muse' && d.name === museFile && museAvailable()))) return d
  } catch { /* The classic home remains available. */ }
  return null
}

export function HomeWorkspace({ account, children }: { account: string; children: ReactNode }) {
  const vault = usePageStore(s => s.vaultRoot)
  useEffect(() => { if (getView('amadeus-editor')) ensureAmadeusReady() }, [])
  const identity = usePageStore(vaultScopeKey)
  return <Workspace key={identity} pref={'forsion.home.default.' + JSON.stringify([account, vault])}>{children}</Workspace>
}

function Workspace({ children, pref }: { children: ReactNode; pref: string }) {
  const { t } = useI18n()
  const [saved, star] = useState(() => readDefault(pref))
  const [selected, visit] = useState(saved)
  const muse = useBuiltins(s => s.enabled.muse) && museAvailable()
  const current = !muse && selected?.owner === 'muse' ? null : selected
  const identity = usePageStore(vaultScopeKey)
  const recoveries = useRecoveries()
  const [panel, open] = useState(false)
  const [names, list] = useState<string[] | null>(null)
  const [agent, available] = useState<boolean | null>(null)
  const files = usePageStore(s => s.files)
  const [error, report] = useState(false)
  const [busy, wait] = useState(false)
  const [title, setTitle] = useState('')
  const [template, choose] = useState<Exclude<HomeTemplate, 'muse'>>('today')
  const [dbPath, bind] = useState('')
  const databases = panel ? files.filter(path => /\.db$/i.test(path)) : []
  const picker = useRef<HTMLInputElement>(null)
  const account = useApp(s => s.authInfo?.accountId)
  const pinned = current?.owner === saved?.owner && current?.name === saved?.name
  const go = (dest: Destination | null) => { visit(dest); open(false) }
  useEffect(() => {
    if (!panel) return
    let live = true
    report(false); list(null); available(null)
    const target = homeTarget()
    void listHomeDashboards(target, 'human').then(v => { if (live) list(v) }).catch(() => { if (live) report(true) })
    if (muse) void listHomeDashboards(target, 'muse').then(v => { if (live) available(v.includes(museFile)) }).catch(() => { if (live) report(true) })
    return () => { live = false }
  }, [panel, muse])
  const create = async (owner: HomeOwner, imported?: File) => {
    const name = owner === 'muse' ? museFile : (title.trim() || imported?.name.replace(/\.dashboard\.md$/i, '') || '') + '.dashboard.md'
    if (busy) return
    wait(true); report(false)
    try {
      const target = homeTarget()
      if (owner === 'human' && !imported && template === 'project' && !databases.includes(dbPath)) throw Error('Project database unavailable')
      if (imported && imported.size > 1024 * 1024) throw Error('Too large')
      const text = imported ? new TextDecoder('utf-8', { fatal: true }).decode(await imported.arrayBuffer()) : homeTemplate(owner === 'muse' ? 'muse' : template, undefined, {
        vaultTag: template === 'project' && owner === 'human' ? await projectVaultTag(identity) : undefined,
        calendar: !!getView('home-tasks'), muse: muse && !!getView('home-brief'), project: title.trim(), dbPath,
      })
      decodeHome(text, name, owner === 'muse')
      if (account !== useApp.getState().authInfo?.accountId || identity !== vaultScopeKey(usePageStore.getState())) throw Error('Workspace changed')
      await saveHomeDashboard(target, owner, name, text, null)
      setTitle('')
      go({ owner, name })
    } catch { report(true) } finally { wait(false) }
  }
  return <div className="home-workspace" data-classic={!current}>
    <div className="home-switch">
      <button aria-expanded={panel} onClick={() => open(!panel)}><FolderOpen size={15}/>{current?.name.replace(/\.dashboard\.md$/i, '') ?? t('homeFiles.Home')}</button>
      {!pinned && <button title={t('homeFiles.SetAsDefaultOn')} onClick={() => {
        try {
          if (current) localStorage.setItem(pref, JSON.stringify(current))
          else localStorage.removeItem(pref)
          star(current)
        } catch { open(true); report(true) }
      }}><Star size={14}/>{t('homeFiles.SetDefault')}</button>}
    </div>
    {panel && <>
      <div className="home-shade" onClick={() => open(false)} />
      <aside className="home-folders" onKeyDown={e => { if (e.key === 'Escape') open(false) }}>
        <header><strong>{t('homeFiles.HomeWorkspace')}</strong><button aria-label={t('homeFiles.Close')} onClick={() => open(false)}><X size={16}/></button></header>
        <button onClick={() => go(null)}><House size={15}/>{t('homeFiles.ClassicHome')}</button>
        <h4>{t('homeFiles.MyDashboards')}</h4>
        {names?.map(name => <button key={name} onClick={() => go({ owner: 'human', name })}>{name.replace(/\.dashboard\.md$/i, '')}</button>)}
        <form onSubmit={e => { e.preventDefault(); void create('human') }}>
          <input required maxLength={64} placeholder={t('homeFiles.NewDashboardName')} value={title} onChange={e => setTitle(e.target.value)}/>
          <select aria-label={t('homeFiles.Template')} value={template} onChange={e => choose(e.target.value as typeof template)}>
            <option value="today">{t('homeFiles.Today')}</option>
            <option value="clock">{t('homeFiles.Clock')}</option>
            {databases.length > 0 && getView('amadeus-db') && <option value="project">{t('homeFiles.Project')}</option>}
          </select>
          {template === 'project' && <select required aria-label={t('homeFiles.Database')} value={dbPath} onChange={e => bind(e.target.value)}>
            <option value="">{t('homeFiles.Database')}</option>
            {databases.map(path => <option key={path} value={path}>{path}</option>)}
          </select>}
          <div><button type="submit" disabled={!names || busy}>{t('homeFiles.Create')}</button>
            <button type="button" disabled={!names || busy} onClick={() => picker.current?.click()}>{t('homeFiles.ImportCopy')}</button></div>
          <input ref={picker} type="file" hidden accept=".md" onChange={e => {
            const file = e.target.files?.[0]
            if (file) void create('human', file)
            e.target.value = ''
          }}/>
        </form>
        {muse && <><h4>Muse</h4><button disabled={agent === null || busy}
          onClick={() => agent ? go({ owner: 'muse', name: museFile }) : void create('muse')}>
          {agent === false ? t('homeFiles.EnableBriefingDashboard') : t('homeFiles.DailyBriefing')}
        </button></>}
        <h4>{t('homeFiles.VaultLinkedFiles')}</h4>
        {files.filter(path => /\.dashboard\.md$/i.test(path)).map(name => <button key={name} onClick={() => { open(false); openDashboard(name) }}>{name}</button>)}
        {error && <p role="alert">{t('homeFiles.CheckTheEngineFile')}</p>}
      </aside>
    </>}
    {Object.entries(recoveries).filter(([, r]) => r.account === account).map(([id, r]) =>
      <div key={id} role="alert" className="home-recovery">
        {t('homeFiles.SaveFailedDownloadA')} {r.name}
        <a download={r.name} href={'data:text/markdown;charset=utf-8,' + encodeURIComponent(r.text)}>{t('homeFiles.DownloadCopy')}</a>
        <button aria-label={t('homeFiles.Close')} onClick={() => forget(id)}><X size={14}/></button>
      </div>)}
    <div className="home-content">
      {!current ? children : <ObjectGrid key={JSON.stringify(current)} owner={current.owner} name={current.name}/>}
    </div>
  </div>
}
