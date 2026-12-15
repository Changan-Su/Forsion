import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Bell, Boxes, FolderOpen, Workflow, ArrowLeft } from 'lucide-react'
import { addCommand, closePhonePage, useNativeChromeClaim, useSpaceStore, WINDOW_SPACE_ID } from '@lcl/engine'
import { registerMessages, translate, useI18n } from '@/i18n'
import { currentAuthGeneration, useApp } from '@/stores/appStore'
import { useDeviceSessions } from '@/stores/deviceSessionsStore'
import { installMobileCanvas, refreshCanvasEntry } from '@/useCanvasEntry'
import { accountStorageId, onAccountStorageChanged } from '@/services/engine/targets'
import { switchMobileStudio } from '@/stores/imageStudioStore'
import { create } from 'zustand'

registerMessages({
  'quick.refresh': { zh: '刷新', en: 'Refresh' },
  'quick.title': { zh: '快捷访问', en: 'Quick access' },
  'quick.projects': { zh: '项目', en: 'Projects' },
  'quick.activity': { zh: '动态', en: 'Activity' },
  'quick.creations': { zh: '造物', en: 'Creations' },
  'quick.automation': { zh: '自动化', en: 'Automation' },
  'quick.back': { zh: '返回', en: 'Back' },
  'quick.loading': { zh: '正在读取…', en: 'Loading…' },
})
const icons = { projects: FolderOpen, activity: Bell, creations: Boxes, automation: Workflow }
export type QuickPage = keyof typeof icons
const pageKeys: Record<QuickPage, string> = {
  projects: 'quick.projects', activity: 'quick.activity', creations: 'quick.creations', automation: 'quick.automation',
}
const pages = Object.keys(icons) as QuickPage[]
const useQuick = create<{ page: QuickPage | null }>(() => ({ page: null }))
export function closeQuick() { useQuick.setState({ page: null }) }
export function leaveQuick() { closeQuick(); closePhonePage() }
const supported = () => !!window.tangu?.mobile && !window.tangu.remoteCaller && !WINDOW_SPACE_ID
function available(page: QuickPage, spaces: { id: string }[]) {
  return supported() && spaces.some(s => s.id === (page === 'activity' ? 'inbox' : 'tangu'))
}
export function installQuickCommands() {
  if (!supported()) return
  const sync = () => { switchMobileStudio(accountStorageId()); refreshCanvasEntry() }
  sync()
  onAccountStorageChanged(sync)
  installMobileCanvas(() => !!accountStorageId() && supported() && useSpaceStore.getState().spaces.some(s => s.id === 'image-studio'))
  useSpaceStore.subscribe((s, prev) => { if (s.spaces !== prev.spaces) refreshCanvasEntry() })
  for (const page of pages) addCommand({
    id: 'mobile-quick-' + page, icon: icons[page], title: () => translate('quick.title') + ' · ' + translate(pageKeys[page]),
    run: () => { if (available(page, useSpaceStore.getState().spaces)) useQuick.setState({ page }) },
  })
}
export function QuickTiles() {
  const { t } = useI18n()
  const spaces = useSpaceStore(s => s.spaces)
  const shown = pages.filter(p => available(p, spaces))
  if (!shown.length) return null
  return <section className="pp-section"><div className="pp-section-title">{t('quick.title')}</div>
    <div className="pp-grid">{shown.map(page => {
      const Icon = icons[page]
      return <button key={page} type="button" className="pp-tile" data-quick={page} onClick={() => useQuick.setState({ page })}>
        <span className="pp-tile-icon"><Icon size={26} /></span><span className="pp-tile-name">{t(pageKeys[page])}</span>
      </button>
    })}</div></section>
}
const Content = lazy(() => import('./quickContent'))
const hidden = { mode: 'hidden' } as const
function QuickDialog({ page }: { page: QuickPage }) {
  const { t } = useI18n()
  const ref = useRef<HTMLDialogElement>(null)
  const [revision, reload] = useState(0)
  useNativeChromeClaim(hidden)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    const back = (e: Event) => {
      e.preventDefault()
      if (!(e as CustomEvent).detail?.probe) closeQuick()
    }
    window.addEventListener('forsion:mobile-back', back)
    return () => { window.removeEventListener('forsion:mobile-back', back); dialog.close() }
  }, [])
  return <dialog className="pp-quick" ref={ref} data-quick-page={page} onCancel={closeQuick} aria-labelledby="quick-title">
    <header><button type="button" aria-label={t('quick.back')} onClick={closeQuick}><ArrowLeft /></button>
      <strong id="quick-title">{t(pageKeys[page])}</strong>
      <button type="button" onClick={() => reload(v => v + 1)}>↻<span>{t('quick.refresh')}</span></button></header>
    <div className="pp-page"><Suspense fallback={<p role="status">{t('quick.loading')}</p>}><Content key={page === 'automation' ? page : revision} revision={revision} page={page}/></Suspense></div>
  </dialog>
}
export function QuickHost() {
  const page = useQuick(s => s.page)
  const gen = useDeviceSessions(s => s.gen)
  const auth = useApp(currentAuthGeneration)
  const spaces = useSpaceStore(s => s.spaces)
  return page && available(page, spaces) ? <QuickDialog key={[page, gen, auth].join(':')} page={page} /> : null
}
