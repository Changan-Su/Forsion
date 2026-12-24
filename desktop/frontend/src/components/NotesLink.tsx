/** "Connect my notes" on a Unit page whose owner has not connected the account's cloud notes yet: a card on the notes
 *  home and a row at the foot of the rail. The page shim provides the two calls only there, so elsewhere nothing shows. */
import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Bot, CircleAlert, CloudDownload, Download, Files, RefreshCw } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import { isImeKeyEvent } from '@lcl/engine/ime'
import { notesLinkEntry, notesLinkError, useNotesLink } from './notesLinkStore'
import './syncSetup.css'

registerMessages({
  'notesLink.action': { zh: '连接我的笔记', en: 'Connect my notes' },
  'notesLink.cardTitle': { zh: '你的笔记还没连过来', en: 'Your notes are not here yet' },
  'notesLink.cardEmpty': { zh: '这里是空的，写下的只留在我的岛上。', en: 'Nothing here yet. What you write stays on this cloud Unit.' },
  'notesLink.cardLocal': { zh: '写下的只留在我的岛上。', en: 'What you write stays on this cloud Unit.' },
  'notesLink.lead': { zh: '连上后，我的岛和你的其他设备共用同一份云端笔记。', en: 'Once connected, this cloud Unit and your other devices share the same cloud notes.' },
  'notesLink.download': { zh: '下载全部云端笔记', en: 'Download all your cloud notes' },
  'notesLink.downloadSize': { zh: '{n} 个文件 · {size}，第一次要几分钟', en: 'Files: {n} · {size}. The first time takes a few minutes' },
  'notesLink.downloadUnknown': { zh: '第一次可能要几分钟', en: 'The first time may take a few minutes' },
  'notesLink.downloadNone': { zh: '云端现在还没有文件', en: 'There are no files in the cloud yet' },
  'notesLink.both': { zh: '以后一直双向同步', en: 'Keep both sides in sync from then on' },
  'notesLink.bothSub': { zh: '在这里新建、修改、删除笔记，你的其他设备会跟着变；反过来也一样', en: 'Notes you create, edit or delete here change on your other devices too, and the other way round' },
  'notesLink.agent': { zh: '这里的 Agent 能读写这些笔记', en: 'Agents here can read and write these notes' },
  'notesLink.agentSub': { zh: '它改的内容也会同步到你的所有设备', en: 'Their changes also sync to all your devices' },
  'notesLink.local': { zh: '这里已有的 {n} 个文件会合进去', en: 'Files already here are merged in: {n}' },
  'notesLink.localUnknown': { zh: '这里已有的文件会合进去', en: 'Files already here are merged in' },
  'notesLink.localSub': { zh: '同名但内容不同的，两份都留着', en: 'If the name matches but the content differs, both copies are kept' },
  'notesLink.hint': { zh: '连上后暂时不能断开', en: 'You cannot disconnect for now' },
  'notesLink.later': { zh: '先不连', en: 'Not now' },
  'notesLink.confirm': { zh: '连接并同步', en: 'Connect and sync' },
  'notesLink.connecting': { zh: '正在连接', en: 'Connecting' },
  'notesLink.failed': { zh: '没连上，可以再试一次。', en: 'Could not connect. You can try again.' },
  'notesLink.failedState': { zh: '读不到这里的同步状态，没有连接。', en: 'The sync state here could not be read, so nothing was connected.' },
  'notesLink.downloading': { zh: '正在下载你的笔记', en: 'Downloading your notes' },
  'notesLink.progress': { zh: '{done} / {total} 个文件。离开这里也会接着下。', en: '{done} of {total} files. It keeps going if you leave.' },
  'notesLink.preparing': { zh: '正在准备。离开这里也会接着下。', en: 'Getting ready. It keeps going if you leave.' },
  'notesLink.retrying': { zh: '同步遇到问题，正在重试。', en: 'Sync ran into a problem. Retrying.' },
  'notesLink.retryingOffline': { zh: '连不上云端，正在重试。', en: 'The cloud cannot be reached. Retrying.' },
  'notesLink.row': { zh: '正在同步', en: 'Syncing' },
  'notesLink.rowProgress': { zh: '正在同步 {done} / {total}', en: 'Syncing {done} / {total}' },
  'notesLink.rowRetrying': { zh: '同步出错，正在重试', en: 'Sync problem, retrying' },
  'notesLink.unknown': { zh: '读不到同步状态', en: 'Sync state could not be read' },
})

const GB = 1024 ** 3
/** Whole MB: a rough size is all the dialog needs. */
const sizeText = (n: number): string => n >= GB ? `${(n / GB).toFixed(1)} GB` : n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`

/** Home page card. Nothing on it once the first sync is done, or when the state could not be read (the rail says so). */
export function NotesLinkCard(): JSX.Element | null {
  const { t } = useI18n()
  const link = useNotesLink((s) => s.link)
  const [open, setOpen] = useState(false)
  useEffect(() => notesLinkEntry(), [])
  const progress = link?.progress
  const state = link?.state === 'disconnected' ? 'connect' : link?.merging ? 'syncing' : null
  if (!link || !state) return null
  return (
    <>
      <div className="notes-link-card" data-notes-link={state} role={state === 'syncing' ? 'status' : undefined}>
        <span className="sync-setup-tile">{state === 'connect' ? <CloudDownload size={16} /> : link.error ? <CircleAlert size={16} /> : <RefreshCw size={16} className="spin" />}</span>
        <span className="sync-setup-copy">
          <b>{t(state === 'connect' ? 'notesLink.cardTitle' : 'notesLink.downloading')}</b>
          <small>{state === 'connect' ? t(link.localFiles === 0 ? 'notesLink.cardEmpty' : 'notesLink.cardLocal')
            : link.error ? t(link.error === 'offline' ? 'notesLink.retryingOffline' : 'notesLink.retrying')
              : progress?.total ? t('notesLink.progress', { done: String(progress.done), total: String(progress.total) }) : t('notesLink.preparing')}</small>
        </span>
        {state === 'connect' ? <button type="button" className="btn notes-link-go" onClick={() => setOpen(true)}>{t('notesLink.action')}</button>
          : !!progress?.total && <span className="sync-setup-bar"><i style={{ width: `${Math.min(100, Math.round(progress.done / progress.total * 100))}%` }} /></span>}
      </div>
      {open && <NotesLinkDialog onClose={() => setOpen(false)} />}
    </>
  )
}

/** Row at the foot of the notes rail, above the trash. */
export function NotesLinkRow(): JSX.Element | null {
  const { t } = useI18n()
  const link = useNotesLink((s) => s.link)
  const [open, setOpen] = useState(false)
  useEffect(() => notesLinkEntry(), [])
  if (!link || (link.state === 'connected' && !link.merging)) return null
  if (link.state === 'disconnected') return (
    <>
      <button type="button" className="t2s-special" data-notes-link="connect" onClick={() => setOpen(true)}>
        <span className="t2s-special-ic"><CloudDownload /></span>
        <span className="t2s-special-title">{t('notesLink.action')}</span>
      </button>
      {open && <NotesLinkDialog onClose={() => setOpen(false)} />}
    </>
  )
  const progress = link.progress
  const text = link.state === 'unknown' ? t('notesLink.unknown') : link.error ? t('notesLink.rowRetrying')
    : progress?.total ? t('notesLink.rowProgress', { done: String(progress.done), total: String(progress.total) }) : t('notesLink.row')
  return (
    <div className="t2s-special notes-link-row" data-notes-link={link.state === 'unknown' ? 'unknown' : 'syncing'} role="status" title={text}>
      <span className="t2s-special-ic">{link.state === 'unknown' || link.error ? <CircleAlert /> : <RefreshCw className="spin" />}</span>
      <span className="t2s-special-title">{text}</span>
    </div>
  )
}

function NotesLinkDialog({ onClose }: { onClose: () => void }): JSX.Element | null {
  const { t } = useI18n()
  const link = useNotesLink((s) => s.link)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const back = useRef(document.activeElement as HTMLElement | null)
  // The cloud size costs two requests: only this dialog asks for it.
  useEffect(() => { void useNotesLink.getState().load(true); box.current?.focus(); const el = back.current; return () => el?.focus?.() }, [])
  const cloud = link?.cloud
  const connect = async (): Promise<void> => {
    if (busy) return
    setBusy(true); setError(null)
    try { await useNotesLink.getState().connect(); onClose() }
    catch (e) { setError(notesLinkError(e) === 'UNKNOWN_STATE' ? 'notesLink.failedState' : 'notesLink.failed'); setBusy(false) }
  }
  const row = (icon: ReactNode, title: string, sub: string): JSX.Element => (
    <div className="sync-setup-row"><span className="sync-setup-tile">{icon}</span><span className="sync-setup-copy"><b>{title}</b><small>{sub}</small></span></div>
  )
  return createPortal(
    <div className="u-backdrop sync-setup-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div ref={box} tabIndex={-1} className="modal modal-sm sync-setup notes-link-dialog" role="dialog" aria-modal="true" aria-label={t('notesLink.action')}
        onKeyDown={(e) => { if (e.key === 'Escape' && !isImeKeyEvent(e) && !busy) { e.stopPropagation(); onClose() } }}>
        <div className="modal-head"><CloudDownload size={16} /><span className="sync-setup-title">{t('notesLink.action')}</span></div>
        <div className="sync-setup-body">
          <p className="sync-setup-lead">{t('notesLink.lead')}</p>
          {row(<Download size={15} />, t('notesLink.download'), !cloud ? t('notesLink.downloadUnknown') : cloud.files === 0 ? t('notesLink.downloadNone')
            : t('notesLink.downloadSize', { n: String(cloud.files), size: sizeText(cloud.bytes) }))}
          {row(<RefreshCw size={15} />, t('notesLink.both'), t('notesLink.bothSub'))}
          {row(<Bot size={15} />, t('notesLink.agent'), t('notesLink.agentSub'))}
          {link?.localFiles !== 0 && row(<Files size={15} />, link?.localFiles ? t('notesLink.local', { n: String(link.localFiles) }) : t('notesLink.localUnknown'), t('notesLink.localSub'))}
          {error && <p className="notes-link-error" role="alert">{t(error)}</p>}
        </div>
        <div className="sync-setup-foot">
          <span className="sync-setup-hint">{t('notesLink.hint')}</span>
          <span className="sync-setup-acts">
            <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>{t('notesLink.later')}</button>
            <button type="button" className="btn primary" disabled={busy} aria-busy={busy} onClick={() => void connect()}>{t(busy ? 'notesLink.connecting' : 'notesLink.confirm')}</button>
          </span>
        </div>
      </div>
    </div>, document.body)
}
