import { useSyncExternalStore } from 'react'
import { activeCloudNoteLocation } from '../../../../../web/src/amadeus/cloudBridge'
import { cloudLibraryKeys, cloudLibraryState, onCloudLibraryState, type CloudLibraryState } from '../../../../../web/src/amadeus/cloudScope'
import { translate } from '../../i18n'
import { PHONE, useNotifications } from '../../stores/notificationStore'

function libraryNotice(state: CloudLibraryState | null, t = translate) {
  if (!state || state.kind === 'open' || (state.kind === 'moved' && !state.reopen)) return null
  // 在线搬库可以继续写到新位置。旧快照仍锁在原位置时，桥无法解析当前根的写入目标。
  const redirected = state.kind === 'moved' && activeCloudNoteLocation('')?.vaultId === state.to.vaultId
  const title = state.kind === 'deleted' ? t('amxbridge.vaultDeleted')
    : state.to.name ? t('amxbridge.vaultMovedTo', { name: state.to.name }) : t('amxbridge.vaultMoved')
  const text = state.kind === 'deleted' ? t('amxbridge.vaultUnsaved')
    : redirected ? t('amxbridge.vaultRedirected') : t('amxbridge.vaultReopen')
  return { title, text, redirected, kind: state.kind }
}

// 手机换库时转发壳不变，每个云桥会安装自己的入口，切回本地时会撤掉它。
export function cloudNoticeOwner() {
  if (typeof window === 'undefined' || !window.tangu?.cloudWeb) return undefined
  return (window as { amadeusCloudVaults?: () => Promise<string[]> }).amadeusCloudVaults
}

function currentCloudLibrary() {
  return cloudNoticeOwner() ? cloudLibraryState() : null
}

export function cloudWriteWarning(t = translate, state = currentCloudLibrary()) {
  const notice = libraryNotice(state, t)
  return notice?.redirected ? null : notice
}

const subscribeLibrary = (change: () => void) => onCloudLibraryState(change, change)

export function useCloudWriteWarning(t: typeof translate) {
  return cloudWriteWarning(t, useSyncExternalStore(subscribeLibrary, currentCloudLibrary))
}

export type CloudWriteWarning = NonNullable<ReturnType<typeof cloudWriteWarning>>

export function watchCloudLibraryNotices(
  refreshBridge: () => void,
  setFallback: (text: string | null) => void,
  onWriteStopped?: (notice: CloudWriteWarning) => void,
): () => void {
  if (!window.tangu?.cloudWeb) return () => {}
  const owner = cloudLibraryKeys().library
  let id: string | null = null
  let offQueue: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear = () => {
    offQueue?.()
    offQueue = undefined
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
      setFallback(null)
    }
    if (id) useNotifications.getState().dismiss(id)
    id = null
  }
  const show = (state: CloudLibraryState) => {
    clear()
    const notice = libraryNotice(state)
    if (!notice) return
    const { title, text, redirected } = notice
    if (!redirected) onWriteStopped?.(notice)
    id = useNotifications.getState().notify({ title, text, level: redirected ? 'info' : 'error', inAppOnly: true })
    const fallback = () => {
      setFallback(`${title} · ${text}`)
      timer = setTimeout(() => { timer = undefined; setFallback(null) }, PHONE.dwell)
    }
    // 通知编号也可能只代表入队。手机上同一次写入的失败横幅会把停写提示挤回队列。
    if (!id || !useNotifications.getState().items.some((n) => n.id === id)) fallback()
    else if (!redirected) {
      offQueue = useNotifications.subscribe(({ items, queue }) => {
        if (items.some((n) => n.id === id)) return
        offQueue?.()
        offQueue = undefined
        if (queue.some((n) => n.id === id)) fallback()
      })
    }
  }
  const onStorage = () => { if (cloudLibraryKeys().library !== owner) stop() }
  const stop = () => {
    off()
    offAuth?.()
    window.removeEventListener('storage', onStorage)
    clear()
  }
  const off = onCloudLibraryState(show, () => { stop(); refreshBridge() })
  const offAuth = window.tangu.onAuthChanged?.((event) => {
    // 网页退出失败也会报告当前登录状态。手机退出则不带参数。
    if (event?.committed === false) return
    if (event?.loggedIn && !event.committed && cloudLibraryKeys().library === owner) return
    stop()
  })
  // 网页宿主先更新账号作用域，再请求刷新。未保存的内容可能让用户取消刷新。
  window.addEventListener('storage', onStorage)
  const current = cloudLibraryState()
  if (current) show(current)
  return stop
}
