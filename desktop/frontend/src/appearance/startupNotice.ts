import { useAppearance } from './store'
import { translate } from '../i18n'
import { useApp } from '../stores/appStore'
import { notifyApp } from '../stores/notificationStore'
import '../components/startupAppearanceCopy'

const NOTICE_KEY = 'forsion_startup_fusang_notice'

/** Older desktop profiles cannot tell the old default apart from a deliberate choice. */
export function showSavedStartupNotice(): void {
  if (!window.tangu?.startupAppearance) return
  const { scene, treeShadowSelected, showSplash, splash } = useAppearance.getState().value
  if (scene !== 'treeShadow' || treeShadowSelected || !showSplash || splash) return
  try {
    if (localStorage.getItem(NOTICE_KEY)) return
    notifyApp({
      text: translate('startupAppearance.reviewSavedScene'), inAppOnly: true, dedupeKey: NOTICE_KEY, replace: true,
      action: { label: translate('startupAppearance.reviewAction'), run: () => useApp.getState().openSettings('theme') },
      // The main window can remain hidden or present the upgrade guide before the notice is seen.
      sticky: true,
      onClose: () => {
        try { localStorage.setItem(NOTICE_KEY, '1') } catch { /* A blocked flag never changes the appearance. */ }
      },
    })
  } catch { /* Settings remains available when the notice flag cannot be read. */ }
}
