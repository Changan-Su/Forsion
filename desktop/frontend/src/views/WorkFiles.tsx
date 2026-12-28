import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ViewProps } from '@lcl/engine'
import { usePageStore } from '@amadeus/store/pageStore'
import { vaultScopeKey } from '@amadeus/store/vaultKind'
import { useApp } from '../stores/appStore'
import { foreignVaultOwner, useSharedVault } from '../stores/sharedVaultStore'
import { useI18n } from '../i18n'
import { importToFolder } from '../amadeusImport'
import { formatRowTime } from '../format/time'
import { accountStorageId, onAccountStorageChanged, targetForSession } from '../services/engine/targets'
import { listWorkspace, readWorkspaceFile, downloadWorkspaceFile } from '../services/backendService'
import { b64ToBytes, fmtSize } from '../services/fileKinds'
import { openSession } from '../sessionNav'
import type { SessionRecord, WorkspaceFileMeta } from '../types'
import { Library } from './Library'
import { workFileName } from './workFileScope'

interface WorkItem {
  key: string; title: string; sub: string; time: string
  file: WorkspaceFileMeta; session: SessionRecord; current(): boolean
}
const batch = 16
export function WorkFiles(props: ViewProps) {
  const account = useSyncExternalStore(onAccountStorageChanged, accountStorageId)
  return <WorkList key={account ?? ''} {...props} />
}

function WorkList({ leaf }: ViewProps) {
  const { t } = useI18n()
  const sessions = useApp(s => s.sessions)
  const cfg = useApp(s => s.cfg)
  const [items, setItems] = useState<WorkItem[]>([])
  const [filter, change] = useState('recent')
  const [offset, next] = useState(0)
  const [revision, refresh] = useState(0)
  const [loading, busy] = useState(true)
  const [failed, fail] = useState(false)
  useEffect(() => {
    next(0)
    setItems([])
    fail(false)
  }, [sessions, cfg, revision])
  useEffect(() => {
    let cancelled = false
    const account = accountStorageId()
    const queue = sessions.slice(offset, offset + batch)
    const result: WorkItem[] = []
    busy(true)
    async function worker() {
      while (!cancelled && queue.length) {
        const session = queue.shift()!
        const id = session.id
        try {
          const target = targetForSession(id)
          const current = () => accountStorageId() === account && useApp.getState().cfg === cfg &&
            useApp.getState().sessions.some(s => s.id === id) && targetForSession(id).key === target.key
          const files = await listWorkspace(target, id)
          if (cancelled) return
          if (!current()) continue
          for (const file of files) {
            const title = workFileName(file.path)
            if (!title) continue
            const project = !session.project_path && (session.agent_config?.workspaceProject || session.project_name)
            const sub = project || [session.agent_config?.agentSlug, session.project_name, session.title || id].filter(Boolean).join(' · ')
            const owner = project ? ['project', target.key, project] : ['session', id]
            result.push({ key: JSON.stringify([...owner, file.path]), title, sub, time: formatRowTime(file.updatedAt), file, session, current })
          }
        } catch { if (!cancelled) fail(true) }
      }
    }
    void Promise.all([worker(), worker(), worker()]).then(() => {
      if (cancelled) return
      setItems(prev => {
        const byKey = new Map<string, WorkItem>()
        const all = [...(offset ? prev : []), ...result].sort((a, b) => b.session.updated_at.localeCompare(a.session.updated_at))
        for (const row of all) if (!byKey.has(row.key)) byKey.set(row.key, row)
        return [...byKey.values()].sort((a, b) => b.file.updatedAt - a.file.updatedAt)
      })
      busy(false)
    })
    return () => { cancelled = true }
  }, [sessions, cfg, offset, revision])
  const rows = items.filter(({ session: s }) => filter === 'recent' || (filter === 'agent' ? s.agent_config?.agentSlug : filter === 'project' ? s.project_name || s.agent_config?.workspaceProject : !s.project_name && !s.agent_config?.workspaceProject))
  return <Library leaf={leaf} rows={rows} filter={filter} change={change} refresh={() => refresh(v => v + 1)} loading={loading}
    filters={[['recent', t('library.all')], ['agent', 'Agent'], ['project', t('library.project')], ['session', t('library.session')]]}
    footer={<>{failed && <div className="t2s-hint">{t('library.error')}</div>}
      {!loading && offset + batch < sessions.length && <button className="t2s-special" onClick={() => next(offset + batch)}>{t('library.more')}</button>}</>}>
    {row => <WorkPreview row={row} />}
  </Library>
}

function WorkPreview({ row }: { row: WorkItem }) {
  const { file, session, title, current } = row
  const { t } = useI18n()
  const root = usePageStore(s => s.vaultRoot)
  const scope = usePageStore(vaultScopeKey)
  const foreign = useSharedVault(foreignVaultOwner)
  const [saving, save] = useState(false)
  const [preview, show] = useState<{ text?: string; src?: string }>({})
  const load = async () => {
    if (!current()) throw Error(t('library.error'))
    const r = await readWorkspaceFile(targetForSession(session.id), session.id, file.path)
    if (!current()) throw Error(t('library.error'))
    return { bytes: b64ToBytes(r.content), size: r.size, mimeType: r.mimeType }
  }
  const error = () => useApp.getState().toast(t('publicview.opFailed'), true)
  useEffect(() => {
    let disposed = false, url = ''
    show({})
    const image = /\.(png|jpe?g|gif|webp)$/i.exec(title)
    if (file.size > 2 * 1024 * 1024 || (!image && !/\.(md|txt|csv|json|log|ts|css|html|py|js|yaml|xml)$/i.test(title))) return
    const timer = setTimeout(() => void load().then(({ bytes }) => {
      if (disposed) return
      if (image) {
        url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/' + image[1] }))
        show({ src: url })
      } else show({ text: new TextDecoder().decode(bytes) })
    }).catch(() => { if (!disposed) show({ text: t('library.error') }) }), 150)
    return () => { disposed = true; clearTimeout(timer); if (url) URL.revokeObjectURL(url) }
  }, [row])
  const copy = async () => {
    save(true)
    try {
      const data = await load()
      if (scope !== vaultScopeKey(usePageStore.getState()) || foreignVaultOwner(useSharedVault.getState())) throw Error()
      await importToFolder([new File([new Uint8Array(data.bytes)], title, { type: data.mimeType })], '')
    } catch { error() } finally { save(false) }
  }
  return <>
    <div className="lib-tools"><strong title={file.path}>{title} · {fmtSize(file.size)}</strong>
      <button className="btn ghost sm" onClick={() => openSession(session.id, { newTab: true })}>{t(!session.project_path && (session.project_name || session.agent_config?.workspaceProject) ? 'library.related' : 'library.source')}</button>
      {root && !foreign && file.size <= 50 * 1024 * 1024 && <button className="btn ghost sm" disabled={saving} onClick={() => void copy()}>{t('library.save')}</button>}
      <button className="btn ghost sm" onClick={() => useApp.getState().setFilePreview({ name: file.path, load, accountScope: accountStorageId(),
        download: () => { if (current()) void downloadWorkspaceFile(targetForSession(session.id), session.id, file.path).catch(error) },
      }, { newTab: true })}>{t('library.open')}</button>
    </div>
    <div className="lib-preview">{preview.src ? <img alt={title} src={preview.src}/> : preview.text ?? t('library.preview')}</div>
  </>
}
