import { lazy, Suspense, useState } from 'react'
import { Feather, House, Palette } from 'lucide-react'
import { useI18n } from '../../i18n'
import { useTheme } from '../../stores/themeStore'
import { previousAppearance } from './appearanceUpgrade'

const Migration = lazy(() => import('../../tangu/PersonaMigration').then(m => ({ default: m.PersonaMigration })))
const HomeStatus = lazy(() => import('../../views/HomeWorkspace').then(m => ({ default: m.HomeStatus })))

export function Upgrade({ version, notice, children }: { version: string; notice: React.ReactNode; children: React.ReactNode }) {
  const { t } = useI18n()
  const lang = useTheme(s => s.lang)
  const [restored, setRestored] = useState(false)
  const previous = previousAppearance()
  const restore = () => {
    if (!previous) return
    const theme = useTheme.getState()
    theme.setLang(previous.lang)
    if (useTheme.getState().skin !== previous.skin) theme.setSkin(previous.skin)
    if (useTheme.getState().bg !== previous.bg) theme.setBg(previous.bg)
    setRestored(true)
  }
  return <div className="ob3-col narrow ob-upgrade">
    <div className="ob3-head"><h1 tabIndex={-1} data-ob-title="">{t('onboarding.update.title', { version })}</h1></div>
    <section className="ob3-card">
      <div className="ob-news"><Palette size={19}/><div><strong>{t('guide.theme')}</strong><p>{t('guide.themeInfo')}</p>
        {lang === 'genesis-2' && previous && <button className="ob3-link" data-ob-restore="" onClick={restore}>{t('guide.restore')}</button>}
        {restored && <span role="status">{t('guide.restored')}</span>}</div></div>
      <div className="ob-news"><House size={19}/><div><Suspense fallback={<strong>{t('guide.home')}</strong>}><HomeStatus /></Suspense>
        <p>{t('guide.todayInfo')}</p><details><summary>{t('guide.more')}</summary><p>{t('guide.extras')}</p></details></div></div>
      <div className="ob-news"><Feather size={19}/><div><strong>{t('guide.splash')}</strong><p>{t('guide.splashInfo')}</p></div></div>
      <Suspense fallback={null}><Migration manual onboarding /></Suspense>
    </section>
    {notice}
    <details><summary>{t('guide.changes')}</summary>{children}</details>
  </div>
}
