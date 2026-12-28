import { useEffect, useState } from 'react'
import type { ViewProps } from '@lcl/engine'
import { DashboardView } from './DashboardView'
import { usePageStore } from '@amadeus/store/pageStore'
import { useI18n } from '../i18n'
import { knownHome } from './homeFile'
import { setHomeEditHandler } from './homeWidgets'

let sequence = 0
// A vault dashboard keeps the same save, conflict and disposal paths as a notes tab.
export default function VaultHome({ path }: { path: string }) {
  const { t } = useI18n()
  const known = usePageStore((s) => !!s.vaultRoot && knownHome(path, s.files, s.pages))
  const [id] = useState(() => 'home-vault-' + ++sequence)
  const [params, setParams] = useState<Record<string, unknown>>({ dashPath: path, locked: true })
  useEffect(() => (known ? setHomeEditHandler(() => setParams((p) => ({ ...p, locked: false }))) : undefined), [known])
  if (!known) return <p role="alert">{t('homeFiles.missingVault')}</p>
  const leaf = { id, type: 'dashboard', loc: 'main', params, setParams, setTitle: () => {}, close: () => {} }
  return (
    <div className="home-grid amadeus-root am-app tangu-lovable" style={{ height: '100%' }}>
      <DashboardView {...({ leaf, params } as unknown as ViewProps)} />
    </div>
  )
}
