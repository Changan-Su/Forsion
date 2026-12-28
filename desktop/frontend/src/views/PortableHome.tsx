import { lazy, Suspense, useMemo, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { getView, useNativeChromeSpaces } from '@lcl/engine'
import { usePageStore, disposePageStoreScope, pageStoreFor } from '@amadeus/store/pageStore'
import { vaultScopeKey } from '@amadeus/store/vaultKind'
import { Surface } from '@amadeus/plugins/dashboardSurface'
import { compile } from '@amadeus-shared/compiler/compile'
import { useI18n } from '../i18n'
import { ensureAmadeusReady } from '../amadeusPlugins'
import { decodeHome, homeTemplate, vaultHomes } from './homeFile'
import { useHomeSearch } from './homeContinue'
import { setHomeEditHandler } from './homeWidgets'
import './homeWorkspace.css'

const VaultHome = lazy(() => import('./VaultHome'))
let instance = 0
function LocalToday({ storage, picker }: { storage: string; picker: ReactNode }) {
  const { t } = useI18n()
  const [scope, setScope] = useState('')
  const [failed, fail] = useState(false)
  const path = 'plugin:forsion-home/Today.dashboard.md'
  useLayoutEffect(() => {
    const id = 'plugin:portable-home:' + ++instance
    try {
      let original = localStorage.getItem(storage)
      const text = original ?? homeTemplate('today', 'today', { calendar: !!getView('home-tasks'), muse: false })
      const page = decodeHome(text, 'Today.dashboard.md', false)
      const store = pageStoreFor(id, {
        sink: async (_, manifest, contents) => {
          try {
            if (original !== localStorage.getItem(storage)) throw Error('Home changed')
            const value = compile(manifest, contents)
            decodeHome(value, 'Today.dashboard.md', false)
            localStorage.setItem(storage, value)
            original = value
            fail(false)
          } catch (err) {
            fail(true)
            throw err
          }
        },
      })
      store.setState({ ...page, activePage: path, pendingPage: null, status: 'ready', error: null })
      setScope(id)
      return () => disposePageStoreScope(id)
    } catch {
      fail(true)
    }
  }, [storage])
  return (
    <div className="home-grid">
      {failed && <p role="alert">{t('homeFiles.localFailure')}</p>}
      <div>{scope ? <Surface scope={scope} dashPath={path} locked onEditRequest={setHomeEditHandler} toolbarStart={picker} /> : picker}</div>
    </div>
  )
}

export default function PortableHome({ account }: { account: string }) {
  // 手机顶栏的搜索胶囊(对话、笔记、文件)
  useHomeSearch(useNativeChromeSpaces())
  const identity = usePageStore(vaultScopeKey)
  useEffect(() => {
    if (getView('amadeus-editor')) ensureAmadeusReady()
  }, [])
  const storage = 'forsion.home.portable.' + JSON.stringify([account, identity])
  return <Picker key={storage} storage={storage} />
}
function Picker({ storage }: { storage: string }) {
  const { t } = useI18n()
  const files = usePageStore((s) => s.files)
  const pages = usePageStore((s) => s.pages)
  const paths = useMemo(() => vaultHomes(files, pages), [files, pages])
  const [value, choose] = useState(() => {
    try {
      const saved = localStorage.getItem(storage)
      // 'classic' = the removed classic home
      return !saved || saved === 'classic' ? 'today' : saved
    } catch {
      return 'today'
    }
  })
  const [failed, fail] = useState(false)
  const picker = (
    <select
      className="home-portable-picker"
      aria-label={t('homeFiles.HomeWorkspace')}
      value={value}
      onChange={(e) => {
        const path = e.currentTarget.value
        choose(path)
        try {
          localStorage.setItem(storage, path)
          fail(false)
        } catch {
          fail(true)
        }
      }}
    >
      <option value="today">{t('homeFiles.portableToday')}</option>
      {value !== 'today' && !paths.includes(value) && (
        <option disabled value={value}>
          {t('homeFiles.missingVault')}
        </option>
      )}
      {paths.map((p) => (
        <option key={p} value={p}>
          {p.replace(/\.dashboard\.md$/i, '')}
        </option>
      ))}
    </select>
  )
  return (
    <div className="home-workspace home-portable">
      {value !== 'today' && picker}
      {failed && <p role="alert">{t('homeFiles.localFailure')}</p>}
      <div className="home-content">
        {value === 'today' ? (
          <LocalToday picker={picker} storage={storage + '.layout'} />
        ) : (
          <Suspense fallback={null}>
            <VaultHome key={value} path={value} />
          </Suspense>
        )}
      </div>
    </div>
  )
}
