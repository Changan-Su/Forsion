import { useState } from 'react'
import { Cloud } from 'lucide-react'
import { amadeus } from '@amadeus/api'
import { usePageStore } from '@amadeus/store/pageStore'
import { useI18n } from '../i18n'
import { vaultSync } from '../sync/v2/client'
import { downloadPreviewFocus, openSyncSettings } from '../sync/v2/openSyncSettings'
import type { DownloadLibrary } from '../sync/v2/download'
import { folderHost } from '../sync/v2/vaultSurfaces'
import { useApp } from '../stores/appStore'
import { windowKind } from '../windowKind'
import { DownloadVaultDialog } from './DownloadVaultDialog'
import './vaultLandingMessages'

export function OnlineVaultNotice() {
  const ref = usePageStore((s) => s.onlineVault)
  const { t } = useI18n()
  const [download, setDownload] = useState<DownloadLibrary | null>(null)
  if (!ref) return null
  const canDownload = windowKind() === 'main' && !!amadeus.vaultSyncActions?.().download && !!folderHost(amadeus)
  const isDefault = ref.libraryId === ref.vaultId && ref.name === 'My Vault'
  const open = async () => {
    const listed = await vaultSync.libraries()
    if (usePageStore.getState().onlineVault !== ref) return
    const library = listed.ok && !listed.value.stale && listed.value.list.libraries.find((item) => item.id === ref.libraryId && !item.deleted)
    if (library && library.kind !== 'default') setDownload(library)
    else useApp.getState().toast(t('landing.err.failed'), true)
  }
  return (
    <div className="amx-doc amx-online-notice" data-online-vault-notice="">
      <Cloud size={15} aria-hidden="true" />
      <span>{t('landing.onlineNotice')}</span>
      {canDownload && <button type="button" disabled={isDefault} title={isDefault ? t('landing.err.default_unsupported') : undefined}
        onClick={() => void open()}>{t('landing.download')}</button>}
      {download?.id === ref.libraryId && <DownloadVaultDialog library={download} onClose={() => setDownload(null)}
        onPreview={(preview) => openSyncSettings(downloadPreviewFocus(preview))} />}
    </div>
  )
}
