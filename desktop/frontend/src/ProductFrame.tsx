
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Info, Palette, X } from 'lucide-react'
import { useSpaceStore } from '@lcl/engine'
import type { ProductBranding } from '../../shared/product'
import type { PluginSettingsPageSchema } from '../../shared/settingsPage'
import { observeViewport } from './amadeus/components/useAvailableViewport'
import { APP_VERSION } from './changelog'
import { FloatingViewSurface } from './components/FloatingViewSurface'
import { SettingsPage } from './components/SettingsPage'
import { installFileDropGuard } from './fileDropGuard'
import { listFonts } from './fontPresets'
import { registerMessages, resolveInitialLocale, useI18n } from './i18n'
import { PRODUCT } from './product'
import { useEngineBootstrap } from './stores/bootstrap'
import { useTheme } from './stores/themeStore'
import { listSkins } from './theme/registry'
import { LOCALE_KEY } from './types'
import { applyUiFonts, readFont, writeFont } from './uiFont'
import './productFrame.css'

registerMessages({
  'product.guide': { zh: '使用指南', en: 'Getting started' },
  'product.appearance': { zh: '外观', en: 'Appearance' },
  'product.about': { zh: '关于', en: 'About' },
  'product.support': { zh: '技术支持', en: 'Support' },
  'product.attribution': { zh: '由 Forsion 提供技术支持', en: 'Powered by Forsion' },
  'product.nextLanguage': { zh: '界面语言', en: 'Language' },
  'product.nextLaunch': { zh: '下次启动时生效。', en: 'Applies on the next launch.' },
  'product.unavailable': {
    zh: '工作台未就绪。请关闭后重新打开。如仍未加载，请查看「关于」里的技术支持说明。',
    en: 'The workspace is not ready. Close and reopen the app. If it still won’t load, see Support in About.',
  },
})

type Section = 'guide' | 'appearance' | 'about'
const sections = { guide: BookOpen, appearance: Palette, about: Info }

function Appearance() {
  const { t } = useI18n()
  const theme = useTheme()
  const colors = listSkins().filter(s => s.id !== 'custom' || theme.skin === s.id || theme.bg === s.id)
    .map(({ id }) => ({ value: id, label: t(`settings.theme.skin.${id}`) }))
  const font = readFont('ui')
  const fonts = listFonts('ui').map(f => ({ value: f.id, label: f.labelKey ? t(f.labelKey) : f.label || f.id }))
  if (!font) fonts.unshift({ value: '', label: t('settings.theme.fontFollow') })
  const schema: PluginSettingsPageSchema = { groups: [{
    id: 'interface', title: t('settings.group.appearance'), items: [
      { id: 'mode', title: t('onboarding.theme.modeLabel'), type: 'segmented',
        value: theme.modePref, disabled: theme.modeLocked,
        desc: theme.modeLocked ? t('settings.theme.modeLockedHint') : undefined,
        options: [
          { value: 'system', label: t('settings.theme.system') },
          { value: 'light', label: t('onboarding.theme.light') },
          { value: 'dark', label: t('onboarding.theme.dark') },
        ],
        onChange: value => {
          if (value === 'system' || value === 'light' || value === 'dark') return theme.setModePref(value)
        } },
      { id: 'skin', title: t('settings.theme.skinLabel'), type: 'select',
        value: theme.skin, options: colors, onChange: theme.setSkin },
      { id: 'background', title: t('settings.theme.bgLabel'), type: 'select',
        value: theme.bg, options: colors, onChange: theme.setBg },
      { id: 'font', title: t('settings.theme.fontUi'), type: 'select',
        value: font, options: fonts, onChange: value => { writeFont('ui', value); applyUiFonts() } },
      { id: 'material', title: t('settings.theme.flatLabel'), type: 'segmented',
        value: theme.flat ? 'flat' : 'raised', onChange: value => theme.setFlat(value === 'flat'),
        options: [{ value: 'raised', label: t('settings.theme.flatOff') }, { value: 'flat', label: t('settings.theme.flatOn') }] },
      // A plugin can have an open document or an active job. Never remount it for a language change.
      { id: 'language', title: t('product.nextLanguage'), desc: t('product.nextLaunch'), type: 'segmented',
        value: resolveInitialLocale(), options: [{ value: 'zh', label: '中文' }, { value: 'en', label: 'English' }],
        onChange: value => { if (value === 'zh' || value === 'en') localStorage.setItem(LOCALE_KEY, value) } },
    ],
  }] }
  return <SettingsPage schema={schema} />
}

function Waiting() {
  const { t } = useI18n()
  const [late, setLate] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), 15000)
    return () => clearTimeout(timer)
  }, [])
  return <p className="product-wait" role="status">{t(late ? 'product.unavailable' : 'common.loading')}</p>
}

/** One installed view owns the client area. Opening a guide or preferences keeps that view mounted. */
export function ProductFrame({ brand }: { brand: ProductBranding }) {
  useEngineBootstrap()
  useEffect(() => installFileDropGuard(), [])
  const { t, locale } = useI18n()
  const [section, setSection] = useState<Section | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const target = useMemo(() => ({ type: brand.view }), [brand.view])
  const ready = useSpaceStore(s => s.activeSpaceId === PRODUCT.defaultSpace && s.spaces.some(sp => sp.id === PRODUCT.defaultSpace))
  useLayoutEffect(() => {
    const panel = dialog.current
    if (!section || !panel) return
    if (!panel.open) panel.showModal()
    return observeViewport(panel)
  }, [section])
  const name = PRODUCT.displayName
  return <div className="shell product-frame" data-navigation={brand.navigation}>
    <header className="product-caption">
      <img src={brand.logo} alt="" width="22" height="22" />
      <strong title={name}>{name}</strong>
    </header>
    <nav className="product-navigation" aria-label={name}>
      {(Object.keys(sections) as Section[]).map(key => {
        if (key === 'appearance' && !brand.appearance) return null
        const Icon = sections[key]
        const label = t(`product.${key}`)
        return <button key={key} title={label} aria-label={label} data-section={key}
          aria-haspopup="dialog" onClick={() => setSection(key)}>
          <Icon size={17} aria-hidden="true" /><span>{label}</span>
        </button>
      })}
    </nav>
    <div className="product-content">
      {ready ? <FloatingViewSurface target={target} keepTitle loading={<Waiting />} /> : <Waiting />}
    </div>
    <dialog className="product-dialog" aria-labelledby="product-heading" ref={dialog} onClose={() => setSection(null)}>
      {section && <>
        <header>
          <h2 id="product-heading">{t(`product.${section}`)}</h2>
          <button aria-label={t('common.close')} onClick={() => dialog.current?.close()}><X size={18} /></button>
        </header>
        <div className="product-details">
          {section === 'appearance' ? <Appearance /> : <>
            <div className="product-signature">
              <img src={brand.logo} alt="" width="44" height="44" />
              <div><strong>{name}</strong><small>{APP_VERSION}</small></div>
            </div>
            {section === 'guide'
              ? <ol>{brand.guide.map((step, i) => <li key={i}>{step[locale]}</li>)}</ol>
              : <p>{brand.about[locale]}</p>}
            <h3>{t('product.support')}</h3>
            <p>{brand.support[locale]}</p>
            {section === 'about' && brand.attribution === 'about' && <small>{t('product.attribution')}</small>}
          </>}
        </div>
      </>}
    </dialog>
  </div>
}
