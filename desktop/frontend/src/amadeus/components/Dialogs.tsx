// Small modal dialogs for file-management flows: confirm (delete), prompt (folder name),
// and folder picker (move a page). They share the .dialog-* styles.

import { isImeKeyEvent } from '@lcl/engine/ime'
import { useEffect, useRef, useState, type ReactNode, type RefObject, type HTMLAttributes } from 'react'
import { nativeSheetPresenter, presentNativeConfirm } from '@lcl/engine'
import { registerMessages, useI18n } from '../../i18n'
import { useAvailableViewport } from './useAvailableViewport'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import '../../components/viewportLayer.css'
import { DialogFrame } from './DialogFrame'

registerMessages({
  'amdlg.delete': { zh: '删除', en: 'Delete' },
  'amdlg.cancel': { zh: '取消', en: 'Cancel' },
  'amdlg.confirm': { zh: '确定', en: 'OK' },
  'amdlg.rootFolder': { zh: '（根目录）', en: '(Root folder)' },
  'amdlg.noOtherFolders': { zh: '没有其它可移动到的文件夹', en: 'No other folders to move to' },
})

// Window-wide overlays only. Embedded panes keep their own containing block.
// Use the non-trapping variant when the owner already manages focus or portals.
type LayerProps = HTMLAttributes<HTMLDivElement>

export function ViewportLayer({ layerRef, ...props }: LayerProps & { layerRef?: RefObject<HTMLDivElement | null> }) {
  const local = useRef<HTMLDivElement>(null)
  const ref = layerRef ?? local
  useAvailableViewport(ref)
  return <div {...props} ref={ref} data-viewport-layer="" />
}

export function ModalLayer({ onEscape, ...props }: Omit<LayerProps, 'onKeyDown'> & { onEscape?: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useAvailableViewport(ref)
  useFocusTrap(ref)
  return <div {...props} ref={ref} tabIndex={-1} data-viewport-layer="" onKeyDown={e => {
    if (e.key !== 'Escape' || e.defaultPrevented || isImeKeyEvent(e)) return
    e.preventDefault()
    e.stopPropagation()
    onEscape?.()
  }} />
}

export function useEscape(onClose: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented && !isImeKeyEvent(e)) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  danger = true,
  onConfirm,
  onClose,
  children,
}: {
  title: string
  message?: string
  confirmLabel?: string
  danger?: boolean
  /** event = 按下确认按钮的那个点击;安卓原生半屏确认没有它。要分清真人和脚本点击的调用方用它核对。 */
  onConfirm: (event?: Event) => void
  onClose: () => void
  /** 正文与按钮之间的附加内容(如移除确认里的「同时删除相关文件」勾选项)。 */
  children?: ReactNode
}) {
  const { t } = useI18n()
  // Android 原生半屏确认(lcl nativeSheet 的可选宿主)。带附加内容(勾选项等)的确认原生层画不了,保持 Web;
  // 宿主缺席或呈现失败同样回落 Web 对话框。
  const plain = children === undefined || children === null || children === false || children === ''
  const [web, setWeb] = useState(() => !(plain && nativeSheetPresenter()))
  const latest = useRef({ onConfirm, onClose })
  latest.current = { onConfirm, onClose }
  const confirmText = confirmLabel ?? t('amdlg.delete')
  const cancelText = t('amdlg.cancel')
  useEffect(() => {
    if (web) return
    const ctl = new AbortController()
    void presentNativeConfirm({ title, message, confirm: confirmText, cancel: cancelText, danger }, ctl.signal).then((out) => {
      if (ctl.signal.aborted) return
      if (!out.handled) { setWeb(true); return }
      if (out.value) latest.current.onConfirm()
      latest.current.onClose()
    })
    return () => ctl.abort()
  }, [web, title, message, confirmText, cancelText, danger])
  if (!web) return null
  return (
    <DialogFrame title={title} onClose={onClose} footer={
      <div className="dialog-actions">
        <button className="dialog-btn" onClick={onClose}>
          {t('amdlg.cancel')}
        </button>
        <button
          className="dialog-btn"
          data-danger={danger || undefined}
          data-primary={!danger || undefined}
          onClick={(e) => {
            onConfirm(e.nativeEvent)
            onClose()
          }}
        >
          {confirmLabel ?? t('amdlg.delete')}
        </button>
      </div>
    }>
      {message && <div className="dialog-msg">{message}</div>}
      {children}
    </DialogFrame>
  )
}

export function PromptDialog({
  title,
  label,
  initial = '',
  confirmLabel,
  altLabel,
  onAlt,
  onConfirm,
  onClose,
}: {
  title: string
  label?: string
  initial?: string
  confirmLabel?: string
  /** 次要出口(如「移除链接」):靠左单列,不经输入框的值。缺省不出。 */
  altLabel?: string
  onAlt?: () => void
  onConfirm: (value: string) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const [value, setValue] = useState(initial)
  const submit = (): void => {
    const v = value.trim()
    // 先 confirm 后 close:命令式包装(askString)在 close 里兜「取消」,顺序反了会把确定误判成取消
    if (v) onConfirm(v)
    onClose()
  }
  return (
    <DialogFrame title={title} onClose={onClose} footer={
      <div className="dialog-actions">
        {altLabel && onAlt && (
          <button className="dialog-btn" data-alt onClick={() => { onAlt(); onClose() }}>
            {altLabel}
          </button>
        )}
        <button className="dialog-btn" onClick={onClose}>
          {t('amdlg.cancel')}
        </button>
        <button className="dialog-btn" data-primary onClick={submit}>
          {confirmLabel ?? t('amdlg.confirm')}
        </button>
      </div>
    }>
      {label && <div className="dialog-msg">{label}</div>}
      <input
        className="dialog-input"
        data-initial-focus aria-label={label || title}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !isImeKeyEvent(e)) {
            e.preventDefault()
            submit()
          }
        }}
      />
    </DialogFrame>
  )
}

export function FolderPickerDialog({
  title,
  folders,
  currentFolder,
  onPick,
  onClose,
}: {
  title: string
  folders: string[]
  currentFolder: string
  onPick: (folder: string) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const options = ['', ...folders].filter((f) => f !== currentFolder)
  return (
    <DialogFrame title={title} onClose={onClose} footer={
      <div className="dialog-actions">
        <button className="dialog-btn" onClick={onClose}>
          {t('amdlg.cancel')}
        </button>
      </div>
    }>
      <div className="dialog-list">
        {options.map((f) => (
          <button
            key={f || '/'}
            className="dialog-listitem"
            onClick={() => {
              onClose()
              onPick(f)
            }}
          >
            {f === '' ? t('amdlg.rootFolder') : f}
          </button>
        ))}
        {options.length === 0 && <div className="dialog-msg">{t('amdlg.noOtherFolders')}</div>}
      </div>
    </DialogFrame>
  )
}
