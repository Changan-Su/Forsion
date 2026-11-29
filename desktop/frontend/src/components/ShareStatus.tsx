import { vaultKindOf, vaultScopeKey } from '@amadeus/store/vaultKind'
// 编辑器工具条状态指示(字数统计左边):本页正在「协作共享」或「公开发布」时露出小标记,
// 点击打开 ShareCard。发布态含「被上级文件夹发布覆盖」(与 ShareCard 共用 publishStateFor)。
// 无 collab(纯本地/无云)或两态皆无 → 不渲染。

import { useEffect, useState, type MouseEvent } from 'react'
import { Users, Globe2 } from 'lucide-react'
import { usePageStore } from '@amadeus/store/pageStore'
import { useEntrySync, cloudPathFor } from '../stores/entrySyncStore'
import { useSyncMode } from '../sync/v2/mode'
import { sharedEntryFor, useSharedVault } from '../stores/sharedVaultStore'
import { publishStateFor, type PublishState } from '../amadeus/lib/shareState'
import { registerMessages, useI18n } from '../i18n'

registerMessages({
  'sharestatus.collabTitle': { zh: '本页正在协作共享 · 点击管理', en: 'This page is being shared for collaboration — click to manage' },
  'sharestatus.collab': { zh: '协作中', en: 'Collaborating' },
  'sharestatus.inheritedTitle': { zh: '已通过上级《{name}》发布 · 点击查看', en: 'Published via the parent "{name}" — click to view' },
  'sharestatus.pubTitle': { zh: '本页已公开发布 · 点击管理', en: 'This page is published publicly — click to manage' },
  'sharestatus.inherited': { zh: '已随文件夹发布', en: 'Published via folder' },
  'sharestatus.published': { zh: '已发布', en: 'Published' },
  'sharestatus.fromOwner': { zh: '{name} 共享 · {role}', en: 'Shared by {name} · {role}' },
  'sharestatus.fromOwnerTitle': { zh: '这一页是别人共享给你的', en: 'Someone shared this page with you' },
  'sharestatus.canEdit': { zh: '可编辑', en: 'Can edit' },
  'sharestatus.readOnly': { zh: '只读', en: 'Read-only' },
})

const baseName = (p: string): string => (p.split('/').pop() ?? p).replace(/\.md$/i, '')

interface ShareStatusProps {
  path: string
  refreshKey?: number // ShareCard 关闭后 bump 一下重新拉取
  onOpen: (x: number, y: number) => void
}

export function ShareStatus({ path: localPath, refreshKey, onOpen }: ShareStatusProps) {
  // 共享/发布记录键的是**云端路径**;本地侧要先按注册表翻成 `<云名>/<path>`,未同步的页没有云端对象。
  const vaultRoot = usePageStore((s) => s.vaultRoot)
  const kind = usePageStore(vaultKindOf)
  const identity = usePageStore(vaultScopeKey)
  const vaults = useEntrySync((s) => s.vaults)
  // 完整模式下本机库的旧注册前缀不可信(见 ShareCard):不按它显示共享 / 发布状态
  const full = useSyncMode((s) => s.mode === 'full')
  const path = kind === 'local' && full ? null : cloudPathFor(vaults, vaultRoot, kind, localPath)
  const { t } = useI18n()
  const shared = useSharedVault((s) => sharedEntryFor(s, localPath))
  if (shared) {
    const role = t(shared.role === 'viewer' ? 'sharestatus.readOnly' : 'sharestatus.canEdit')
    return (
      <span className="amx-sharestat">
        <span className="amx-sharestat-chip is-static" title={t('sharestatus.fromOwnerTitle')}>
          <Users size={12} /> {t('sharestatus.fromOwner', { name: shared.ownerName ?? '', role })}
        </span>
      </span>
    )
  }
  return <ShareStatusTarget key={JSON.stringify([identity, localPath, path])} path={path ?? ''} refreshKey={refreshKey} onOpen={onOpen} />
}

function ShareStatusTarget({ path, refreshKey, onOpen }: ShareStatusProps) {
  const collab = window.amadeusCollab
  const [shared, setShared] = useState(false)
  const [pub, setPub] = useState<PublishState>({ kind: 'none' })
  const { t } = useI18n()

  useEffect(() => {
    if (!collab || !path) { setShared(false); setPub({ kind: 'none' }); return }
    let alive = true
    // pageShare/publishes 都要 owner;非 owner(参与者页)会 404 → 静默不显示。
    void collab.pageShare(path).then((r) => alive && setShared(!!r.share)).catch(() => alive && setShared(false))
    void collab.publishes(path).then((r) => alive && setPub(publishStateFor(path, r.shares, r.target))).catch(() => alive && setPub({ kind: 'none' }))
    return () => { alive = false }
  }, [collab, path, refreshKey])

  if (!collab) return null
  const isPub = pub.kind !== 'none'
  if (!shared && !isPub) return null

  const open = (e: MouseEvent): void => {
    e.stopPropagation()
    const r = e.currentTarget.getBoundingClientRect()
    onOpen(r.right, r.bottom)
  }
  return (
    <span className="amx-sharestat">
      {shared && (
        <button className="amx-sharestat-chip is-collab" title={t('sharestatus.collabTitle')} onClick={open}>
          <Users size={12} /> {t('sharestatus.collab')}
        </button>
      )}
      {isPub && (
        <button
          className="amx-sharestat-chip is-pub"
          title={pub.kind === 'inherited' ? t('sharestatus.inheritedTitle', { name: baseName(pub.via) }) : t('sharestatus.pubTitle')}
          onClick={open}
        >
          <Globe2 size={12} /> {pub.kind === 'inherited' ? t('sharestatus.inherited') : t('sharestatus.published')}
        </button>
      )}
    </span>
  )
}
