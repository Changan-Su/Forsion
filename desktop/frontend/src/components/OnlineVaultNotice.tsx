import { useState } from 'react'
import { Cloud } from 'lucide-react'
import { amadeus } from '@amadeus/api'
import { usePageStore } from '@amadeus/store/pageStore'
import { useI18n } from '../i18n'
import { vaultSync } from '../sync/v2/client'
import { downloadPreviewFocus, openSyncSettings } from '../sync/v2/openSyncSettings'
import type { DownloadLibrary } from '../sync/v2/download'
import { retryOnlineLanding, useOnlineLanding } from '../sync/v2/onlineLandingSwitch'
import { folderHost } from '../sync/v2/vaultSurfaces'
import { useApp } from '../stores/appStore'
import { windowKind } from '../windowKind'
import { DownloadVaultDialog } from './DownloadVaultDialog'
import './vaultLandingMessages'

export function OnlineVaultNotice() {
  const ref = usePageStore((s) => s.onlineVault)
  const progress = useOnlineLanding((s) => s.progress?.ref === ref ? s.progress : null)
  const { t } = useI18n()
  const [download, setDownload] = useState<DownloadLibrary | null>(null)
  if (!ref) return null
  const hiddenCount = progress?.result?.hidden.length ?? 0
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
    <div className="amx-doc amx-online-notice" data-online-vault-notice="" data-landing-review={progress?.result ? true : undefined}>
      <Cloud size={15} aria-hidden="true" />
      <span className="amx-online-copy">
        {t('landing.onlineNotice')}
        {progress?.result && <small data-online-landing-result="" role="status">
          {!progress.result.unverified && progress.result.mismatches.length > 0 ? <>
            <span className="amx-online-mismatch">{t('landing.downloadMismatchCount', { n: progress.result.mismatches.length })}</span>
            {t('landing.downloadMismatchPaths', { list: progress.result.mismatches.join(t('landing.pathSeparator')) })}
          </> : progress.result.unverified && t('landing.downloadUnverified')}
          {hiddenCount > 0 && <span className="amx-online-hidden">
            {t(hiddenCount === 1 ? 'landing.downloadHiddenOne' : 'landing.downloadHidden', { n: hiddenCount })}
          </span>}
        </small>}
      </span>
      {progress?.result ? <button type="button" disabled={progress.checking} onClick={retryOnlineLanding}>
        {t('landing.downloadCheckAgain')}
      </button> : canDownload && <button type="button" disabled={isDefault || progress?.checking} title={isDefault ? t('landing.err.default_unsupported') : undefined}
        onClick={() => void open()}>{t('landing.download')}</button>}
      {download?.id === ref.libraryId && <DownloadVaultDialog library={download} onClose={() => setDownload(null)}
        onPreview={(preview) => openSyncSettings(downloadPreviewFocus(preview))} />}
    </div>
  )
}
