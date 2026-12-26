import { activeCloudNoteLocation } from '../../../../../web/src/amadeus/cloudBridge'
import { cloudLibraryState, onCloudLibraryState, type CloudLibraryState } from '../../../../../web/src/amadeus/cloudScope'
import { translate } from '../../i18n'
import { useNotifications } from '../../stores/notificationStore'
import { useUiStore } from '../store/uiStore'

export function watchCloudLibraryNotices(refreshBridge: () => void): () => void {
  if (!window.tangu?.cloudWeb) return () => {}
  let id: string | null = null
  let fallback: string | null = null
  const clear = () => {
    if (id) useNotifications.getState().dismiss(id)
    if (fallback && useUiStore.getState().toast === fallback) useUiStore.setState({ toast: null })
    id = fallback = null
  }
  const show = (state: CloudLibraryState) => {
    clear()
    if (state.kind === 'open' || (state.kind === 'moved' && !state.reopen)) return
    // 在线搬库可以继续写到新位置。旧快照仍锁在原位置时，桥无法解析当前根的写入目标。
    const redirected = state.kind === 'moved' && activeCloudNoteLocation('')?.vaultId === state.to.vaultId
    const text = state.kind === 'deleted' ? translate('amxbridge.vaultDeleted')
      : redirected ? translate('amxbridge.vaultRedirected') : translate('amxbridge.vaultMoved')
    id = useNotifications.getState().notify({ text, level: redirected ? 'info' : 'error', inAppOnly: true })
    if (id == null) {
      fallback = text
      useUiStore.getState().notify(text)
    }
  }
  const stop = () => { off(); offAuth?.(); clear() }
  const off = onCloudLibraryState(show, () => { stop(); refreshBridge() })
  const offAuth = window.tangu.onAuthChanged?.((event) => {
    if (event?.committed !== false) stop()
  })
  const current = cloudLibraryState()
  if (current) show(current)
  return stop
}
