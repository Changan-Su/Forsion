import { useEffect, useState } from 'react'
import { amadeus } from '@amadeus/api'
import { usePageStore } from '@amadeus/store/pageStore'
import { vaultScopeKey, vaultFilesPending } from '@amadeus/store/vaultKind'
import { readTanguIntelligentUi } from '@amadeus/plugins/tanguSeam'
import { useI18n } from '../i18n'
import { parseSharedWidget, widgetFile, latestRevision } from './homeWidgetSync'
import '../components/WidgetHost.css'

export default function SharedHomeWidget({ token }: { token: string }) {
  const identity = usePageStore(vaultScopeKey)
  const { t } = useI18n()
  const waiting = usePageStore(vaultFilesPending)
  if (waiting) return <div className="wgt-ph">{t('common.loading')}</div>
  return <Original key={identity + token} token={token} identity={identity} />
}
function Original({ token, identity }: { token: string; identity: string }) {
  const { t } = useI18n()
  const [file, set] = useState<ReturnType<typeof parseSharedWidget> | null>()
  useEffect(() => {
    let active = true,
      busy = false
    const load = async () => {
      if (!active || busy || vaultScopeKey(usePageStore.getState()) !== identity) return
      busy = true
      try {
        const files = (await amadeus.listFiles?.()) ?? usePageStore.getState().files
        const rev = latestRevision(files, token)
        if (!active || vaultScopeKey(usePageStore.getState()) !== identity) return
        const raw = await amadeus.readTextFile(widgetFile(token, rev))
        if (!raw) throw Error()
        const next = parseSharedWidget(raw, token)
        if (next.rev !== rev) throw Error()
        if (active) set((prev) => (prev?.rev === next.rev ? prev : next))
      } catch {
        if (active) set(null)
      } finally {
        busy = false
      }
    }
    void load()
    const timer = setInterval(() => {
      if (!document.hidden) void load()
    }, 15000)
    window.addEventListener('forsion-widget-sync', load)
    return () => {
      active = false
      clearInterval(timer)
      window.removeEventListener('forsion-widget-sync', load)
    }
  }, [token, identity])
  const NativeDocument = readTanguIntelligentUi()?.NativeDocument
  if (file === undefined) return null
  if (!file || !NativeDocument) return <div className="wgt-ph">{t('homeSync.missing')}</div>
  return (
    <div className="wgt-host wgt-titled" data-widget-version={file.rev}>
      <NativeDocument
        key={file.rev}
        doc={file.doc}
        complete
        live={false}
        stateKey={'vault-widget:' + identity + ':' + token}
        contentRevision={file.rev}
        records={[]}
      />
    </div>
  )
}
