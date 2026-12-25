/** Feedback keeps its draft, shows exactly which diagnostics will be sent, and never silently drops a large attachment. */
import { ViewportLayer } from '../amadeus/components/Dialogs'
import React, { useEffect, useRef, useState } from 'react'
import { X, Plus, ChevronDown, MessageSquare, Loader2, MessagesSquare, Bug, Lightbulb, Check, FileText, ArrowLeft, RefreshCw, Download } from 'lucide-react'
import { useWorkspace } from '@lcl/engine'
import { useI18n } from '../i18n'
import { useApp } from '../stores/appStore'
import { buildFeedbackReport, FEEDBACK_LOG_LIMIT, FEEDBACK_TEXT_LIMIT, type FeedbackReport } from '../services/feedbackReport'
import type { SessionRecord, TanguDesktopConfig } from '../types'
import './feedbackMessages'
import { feedbackAccept, feedbackMime, readFeedbackFile } from './feedbackFiles'
import { FEEDBACK_MAX_BYTES, FEEDBACK_MAX_FILES, fmtKb, attachmentDataUrl, type FeedbackAttachmentInput } from '../views/inbox/feedbackThreadLib'
import { holdPageRelease } from '../../../../tangu-agent/src/contracts/pageRelease'
import './feedback.css'

/** 「让 Tangu 帮我诊断」的落点:草稿预填进主区聊天(不自动发)。Electron 下反馈是独立浮窗,那边的 store 与工作台
 *  都不是主窗的(以前在浮窗里调这两句,窗一关就什么都没了)→ 浮窗经 requestMainAction('chat-draft') 请主窗 Root 来调。 */
export function draftInMainChat(draft: string): void {
  useApp.getState().setPendingDraft(draft)
  useWorkspace.getState().openView('chat', { followActive: true, reuseKey: 'primary' }, 'main')
}

// The web frame and Android back action share the same discard guard as Escape.
export function requestFeedbackClose(): void {
  window.dispatchEvent(new Event('forsion:feedback-close'))
}

export const FeedbackModal: React.FC<{
  cfg: TanguDesktopConfig
  activeSession: SessionRecord | null
  openerAccount?: string
  onClose: () => void
  surface?: 'modal' | 'panel'
}> = ({ cfg, activeSession, openerAccount, onClose, surface = 'modal' }) => {
  const { t } = useI18n()
  // Freeze the originating session: changing the active tab must not attach a different conversation.
  const [context] = useState(() => ({ cfg, session: activeSession }))
  const text = useApp((s) => s.feedbackDraft)
  const [kind, setKind] = useState<'bug' | 'idea' | 'other'>('bug')
  const [diagnostics, setDiagnostics] = useState(true)
  // On by default whenever a conversation is linked: reports without it are rarely actionable.
  const [conversation, setConversation] = useState(() => !!activeSession)
  const [activity, setActivity] = useState(false)
  const [revision, setRevision] = useState(0)
  const [prepared, setPrepared] = useState<{ key: string; report?: FeedbackReport; failed?: boolean } | null>(null)
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ id?: string | null; attachmentSkipped?: boolean } | null>(null)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDivElement>(null)
  const submitting = useRef(false)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const wantsLog = diagnostics || conversation || activity
  const selectionKey = `${diagnostics}:${conversation}:${activity}:${revision}`
  const current = prepared?.key === selectionKey ? prepared : null
  const preparing = wantsLog && !current
  const report = wantsLog ? current?.report : undefined
  const tooLarge = !!report && report.bytes > FEEDBACK_LOG_LIMIT
  const tooLong = text.trim().length > FEEDBACK_TEXT_LIMIT
  const [expanded, setExpanded] = useState(false)
  const [files, setFiles] = useState<FeedbackAttachmentInput[]>([])
  const [image, setImage] = useState<FeedbackAttachmentInput | null>(null)
  const [fileError, setFileError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [reading, setReading] = useState(false)
  const loading = useRef(false)
  const picker = useRef<HTMLInputElement>(null)
  const account = useApp(s => s.authInfo?.accountId)
  const owner = useRef(openerAccount || account)
  if (!owner.current && account) owner.current = account
  const [expired, setExpired] = useState(false)
  const changed = expired || (!!owner.current && !!account && owner.current !== account)
  useEffect(() => window.tangu?.onAuthChanged?.(event => {
    if (event?.committed !== false) setExpired(true)
  }), [])
  useEffect(() => {
    if (!changed) return
    setExpired(true); setFiles([]); setImage(null); setPreview(false)
    useApp.setState({ feedbackDraft: '' })
  }, [changed])
  const slots = FEEDBACK_MAX_FILES - files.length - Number(wantsLog)
  const bytes = files.reduce((n, f) => n + f.size, report?.bytes ?? 0)
  const summary = [diagnostics && t('feedback.diagnostics'), conversation && t('feedback.conversation'), activity && t('feedback.activity')].filter(Boolean).join(' · ')
  const attach = async (list: FileList): Promise<void> => {
    if (!list.length || loading.current || submitting.current || changed) return
    const batch = Array.from(list)
    if (batch.length > slots) return setFileError(t('feedback.full', { name: batch[Math.max(0, slots)].name }))
    const bad = batch.find(f => !feedbackMime(f) || !f.size || f.size > FEEDBACK_MAX_BYTES)
    if (bad) return setFileError(t('feedback.invalidFile', { name: bad.name }))
    setFileError(''); setError(''); setReading(true); loading.current = true
    try {
      const additions = await Promise.all(batch.map(readFeedbackFile))
      const active = useApp.getState().authInfo?.accountId
      if (owner.current && active && owner.current !== active) return
      setFiles(prev => [...prev, ...additions])
    } catch { setFileError(t('feedback.readError')) }
    finally { loading.current = false; setReading(false) }
  }
  const released = useRef(false)
  const discard = (): boolean => {
    if (submitting.current) return false
    if (released.current || (!files.length && !loading.current)) return true
    if (!window.confirm(t('feedback.discard'))) return false
    released.current = true
    return true
  }
  const close = (): void => {
    if (image) setImage(null)
    else if (preview) setPreview(false)
    else if (discard()) closeRef.current()
  }
  const unsent = useRef(false)
  unsent.current = files.length > 0
  useEffect(() => holdPageRelease(() => submitting.current || loading.current || unsent.current), [])
  const closeAction = useRef(close)
  closeAction.current = close
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent): void => {
      if (!discard()) { event.preventDefault(); event.returnValue = false }
    }
    const request = (): void => closeAction.current()
    window.addEventListener('forsion:feedback-close', request)
    window.addEventListener('beforeunload', guard)
    return () => {
      window.removeEventListener('forsion:feedback-close', request)
      window.removeEventListener('beforeunload', guard)
    }
  }, [files, t])
  const canSubmit = slots >= 0 && !reading && !changed && !image && !!text.trim() && !tooLong && !busy && !result && !preparing && !tooLarge && (!wantsLog || !!report)

  useEffect(() => {
    if (!wantsLog || changed) return
    let alive = true
    void buildFeedbackReport(context.cfg, context.session, { diagnostics, conversation, activity })
      .then((value) => { if (alive) setPrepared({ key: selectionKey, report: value }) })
      .catch(() => { if (alive) setPrepared({ key: selectionKey, failed: true }) })
    return () => { alive = false }
  }, [context, diagnostics, conversation, activity, revision, selectionKey, wantsLog, changed])

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const frame = requestAnimationFrame(() => dialog.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus())
    const keydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopImmediatePropagation()
        closeAction.current()
      }
      if (event.key === 'Tab') {
        const nodes = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea:not(:disabled), input:not(:disabled), [tabindex="0"]') || [])
          .filter((node) => node.getClientRects().length > 0)
        const first = nodes[0], last = nodes[nodes.length - 1]
        if (!first) { event.preventDefault(); dialog.current?.focus(); return }
        if (event.shiftKey && (document.activeElement === first || !dialog.current?.contains(document.activeElement))) {
          event.preventDefault(); last.focus()
        } else if (!event.shiftKey && (document.activeElement === last || !dialog.current?.contains(document.activeElement))) {
          event.preventDefault(); first.focus()
        }
      }
    }
    document.addEventListener('keydown', keydown, true)
    return () => { cancelAnimationFrame(frame); document.removeEventListener('keydown', keydown, true); previous?.focus() }
  }, [])

  const submit = async (): Promise<void> => {
    if (!canSubmit || loading.current || submitting.current) return
    if (!window.tangu?.submitFeedback) { setError(t('feedback.errUnavailable')); return }
    submitting.current = true; setBusy(true); setError('')
    try {
      const description = `[Tangu · ${t(`feedback.${kind}`)}]\n\n${text.trim()}`
      const response = await window.tangu.submitFeedback({
        ...(files.length ? { description: '', fileSubmission: { description, files } } : { description }),
        ...(owner.current && window.tangu.openFloatingPanel ? { expectedAccountId: owner.current } : {}),
        ...(report ? { sessionLogJson: report.json, sessionLogName: report.filename } : {}),
      })
      if (!response.ok) {
        if (files.length && response.error === 'empty') setError(t('feedback.update'))
        else if (response.error === 'account-changed') setError(t('feedback.accountChanged'))
        else setError(response.error === 'attachment-too-large' ? t('feedback.tooLarge') : t('feedback.errFail', { err: response.error === 'not-logged-in' ? t('feedback.errNotLoggedIn') : response.error || 'Unknown error' }))
      } else {
        setFiles([]); setPreview(false); setResult(response)
        useApp.setState({ feedbackDraft: '' })
      }
    } catch (err) {
      setError(t('feedback.errFail', { err: String((err as Error)?.message || err) }))
    } finally { submitting.current = false; setBusy(false) }
  }

  const diagnoseViaChat = (): void => {
    if (!text.trim() || busy || !discard()) return
    const draft = t('feedback.diagnosePrompt', { description: text.trim() })
    if (window.tangu?.requestMainAction) window.tangu.requestMainAction('chat-draft', draft)
    else draftInMainChat(draft)
    closeRef.current()
  }
  const size = report ? `${(report.bytes / 1024).toFixed(1)} KB` : ''

  // 超限时 submit 被挡,本地导出是唯一出路,所以不按 tooLarge 门控
  const exportReport = (): void => {
    if (!report) return
    const url = URL.createObjectURL(new Blob([report.json], { type: 'application/json;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = report.filename
    a.click()
    // ponytail: 锚点下载;revoke 押后免得下载还没开始就撤链接。Capacitor 安卓壳若渲染本模态可能静默失败,到时再走 IPC
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  const Layer = surface === 'panel' ? 'div' : ViewportLayer
  return (
    <Layer className={surface === 'panel' ? 'feedback-panel-surface' : 'memv-modal feedback-overlay'} onClick={(event) => { if (surface === 'modal' && event.target === event.currentTarget) close() }}>
      <div ref={dialog} data-feedback-pending={files.length || reading || busy ? true : undefined} className="modal feedback-modal" role="dialog" aria-modal="true" aria-labelledby="feedback-title" tabIndex={-1}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void submit() }
        }}>
        <div className="modal-head feedback-head">
          <div className="feedback-heading"><MessageSquare size={19} /><div><h2 id="feedback-title">{t('feedback.title')}</h2><p>{t('feedback.subtitle')}</p></div></div>
          <button className="icon-btn" onClick={close} disabled={busy} aria-label={t('settings.btn.cancel')}><X size={18} /></button>
        </div>
        {changed ? <div className="feedback-success" role="alert">
          <p>{t('feedback.accountChanged')}</p><button className="btn primary" onClick={close}>{t('feedback.done')}</button>
        </div> : result ? <>
          <div className="modal-body feedback-success" role="status">
            <span className="feedback-success-icon"><Check size={28} /></span>
            <h3>{t('feedback.successTitle')}</h3><p>{t('feedback.successHint')}</p>
            {result.id && <code>{t('feedback.ticket', { id: result.id })}</code>}
            {result.attachmentSkipped && <p className="feedback-warning">{t('feedback.okNoLog')}</p>}
            {/* 反馈住在独立浮窗里,全局 toast 在这儿不渲染 → 「查看反馈」打不开的原因就地写。 */}
            {error && <p className="feedback-warning" role="alert">{error}</p>}
          </div>
          <div className="feedback-footer">
            {window.tangu?.openAccountCenter && <button className="btn ghost" onClick={() => { setError(''); void window.tangu!.openAccountCenter!('feedback').catch(() => setError(t('feedback.errUnavailable'))) }}>{t('feedback.viewFeedback')}</button>}
            <span className="grow" /><button autoFocus className="btn primary" onClick={close}>{t('feedback.done')}</button>
          </div>
        </> : <>
          <div className="modal-body feedback-body">
            {image ? <>
              <button autoFocus className="btn ghost sm feedback-back" onClick={() => setImage(null)}><ArrowLeft size={14} />{t('feedback.backToForm')}</button>
              <img className="feedback-zoom" src={attachmentDataUrl(image)} alt={image.filename} />
            </> : preview ? <>
              <button className="btn ghost sm feedback-back" onClick={() => setPreview(false)}><ArrowLeft size={14} />{t('feedback.backToForm')}</button>
              <div className="feedback-file"><FileText size={15} /><span>{report?.filename}</span><span>{size}</span></div>
              <pre className="feedback-preview" tabIndex={0}>{report?.json}</pre>
            </> : <>
              <div className="feedback-kinds" role="group" aria-label={t('feedback.kind')}>
                {([{ id: 'bug', Icon: Bug }, { id: 'idea', Icon: Lightbulb }, { id: 'other', Icon: MessageSquare }] as const).map(({ id, Icon }) => (
                  <button key={id} className="btn ghost" aria-pressed={kind === id} disabled={busy} onClick={() => setKind(id)}><Icon size={15} />{t(`feedback.${id}`)}</button>
                ))}
              </div>
              <div className="feedback-description" data-dragging={dragging || undefined}
                onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true) } }}
                onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false) }}
                onDrop={e => { setDragging(false); if (e.dataTransfer.files.length) { e.preventDefault(); void attach(e.dataTransfer.files) } }}
                onPaste={e => { if (e.clipboardData.files.length) { e.preventDefault(); void attach(e.clipboardData.files) } }}>
                <textarea id="feedback-description" value={text} aria-label={kind === 'bug' ? t('feedback.description') : t('feedback.label')}
                  onChange={(event) => { useApp.setState({ feedbackDraft: event.target.value }); setError('') }}
                  placeholder={t(`feedback.${kind}Placeholder`)} disabled={busy} aria-invalid={tooLong} aria-describedby="feedback-count" />
                {!!files.length && <div className="feedback-tray">{files.map((file, i) =>
                  <div className="feedback-chip" key={i}>
                    {file.mime_type.startsWith('image/') ? <button className="feedback-thumb" onClick={() => setImage(file)}>
                      <img src={attachmentDataUrl(file)} alt={file.filename} /></button> : <FileText size={16} />}
                    <div><strong title={file.filename}>{file.filename}</strong><small>{fmtKb(file.size)}</small></div>
                    <button className="icon-btn" aria-label={t('feedback.remove', { name: file.filename })} disabled={busy}
                      onClick={() => { setFiles(files.filter((_, index) => index !== i)); setFileError(''); setError('') }}><X size={14} /></button>
                  </div>)}</div>}
                <div className="feedback-tools">
                  <input hidden type="file" ref={picker} multiple accept={feedbackAccept}
                    onChange={e => { if (e.target.files) void attach(e.target.files); e.target.value = '' }} />
                  <button className="btn ghost sm" disabled={busy || reading || slots <= 0} onClick={() => picker.current?.click()}>
                    {reading ? <Loader2 size={15} className="spin" /> : <Plus size={15} />}{t('feedback.add')}</button>
                  <span>{dragging ? t('feedback.drop') : files.length ? t('feedback.remaining', { n: Math.max(slots, 0) }) : t('feedback.paste')}</span>
                  <span id="feedback-count" className={tooLong ? 'feedback-warning' : 'feedback-count'}>{text.trim().length.toLocaleString()} / {FEEDBACK_TEXT_LIMIT.toLocaleString()}</span>
                </div>
              </div>
              {!!files.length && <p className="feedback-note">{t('feedback.limits', { n: FEEDBACK_MAX_FILES - slots, size: (bytes / 1048576).toFixed(2) })}</p>}
              {fileError && <p className="feedback-warning" role="alert">{fileError}</p>}
              {slots < 0 && <p className="feedback-warning" role="alert">{t('feedback.capacity')}</p>}
              <div className="feedback-summary">
                <FileText size={14} /><span>{summary ? t('feedback.including', { items: summary }) : t('feedback.noReport')}</span>
                <button aria-expanded={expanded} className="btn ghost sm" onClick={() => {
                  setExpanded(!expanded)
                  if (!expanded) requestAnimationFrame(() => dialog.current?.querySelector('.feedback-summary')?.scrollIntoView?.({ block: 'start' }))
                }}>
                  {expanded ? t('feedback.collapse') : t('feedback.review')}<ChevronDown size={14} /></button>
              </div>
              <div hidden={!expanded}>
              <section className="feedback-context" aria-labelledby="feedback-context-title">
                <div className="feedback-section-heading"><h3 id="feedback-context-title">{t('feedback.context')}</h3><code>/feedback</code></div>
                <p className="feedback-session">{context.session ? t('feedback.sessionContext', { name: context.session.title || context.session.id.slice(0, 8) }) : t('feedback.withoutSession')}</p>
                {([
                  { id: 'diagnostics', checked: diagnostics, change: setDiagnostics, unavailable: false },
                  { id: 'conversation', checked: conversation, change: setConversation, unavailable: !context.session },
                  { id: 'activity', checked: activity, change: setActivity, unavailable: !window.tangu?.exportActivity },
                ] as const).map((option) => <label key={option.id} className="feedback-option" data-disabled={option.unavailable || undefined}>
                  <input type="checkbox" checked={option.checked} onChange={(event) => option.change(event.target.checked)} disabled={busy || option.unavailable} />
                  <span><strong>{t(`feedback.${option.id}`)}</strong><small>{t(`feedback.${option.id}Hint`)}</small></span>
                </label>)}
              </section>
              <div className="feedback-report-status" role="status">
                <span>{preparing ? <><Loader2 size={13} className="spin" />{t('feedback.preparing')}</> : report ? <><FileText size={13} />{t('feedback.ready', { size })}</> : !wantsLog ? t('feedback.noReport') : t('feedback.prepareFailed')}</span>
                <div>{report && <button className="btn ghost sm" onClick={() => setPreview(true)} disabled={busy}>{t('feedback.preview')}</button>}
                  {report && <button className="btn ghost sm" onClick={exportReport} disabled={busy}><Download size={13} />{t('feedback.export')}</button>}
                  {wantsLog && <button className="icon-btn" onClick={() => setRevision((n) => n + 1)} disabled={busy || preparing} aria-label={t('feedback.refresh')} title={t('feedback.refresh')}><RefreshCw size={13} /></button>}</div>
              </div>
              </div>
              {wantsLog && current?.failed && !expanded && <p className="feedback-warning" role="alert">{t('feedback.prepareFailed')}</p>}
              {!!report?.missing.length && <p className="feedback-warning">{t('feedback.partial', { sources: report.missing.map((source) => t(`feedback.source.${source}`)).join(', ') })}</p>}
              {report?.truncated && <p className="feedback-note">{t('feedback.truncated')}</p>}
              {expanded && wantsLog && <p className="feedback-note">{t('feedback.privacy')}</p>}
            </>}
            {tooLarge && <p className="feedback-warning" role="alert">{t('feedback.tooLarge')}</p>}
            {tooLong && <p className="feedback-warning" role="alert">{t('feedback.limit', { max: FEEDBACK_TEXT_LIMIT })}</p>}
            {error && <p className="feedback-warning" role="alert">{error}</p>}
          </div>
          <div className="feedback-footer">
            <button className="btn ghost feedback-diagnose" onClick={diagnoseViaChat} disabled={busy || changed || reading || !!image || !text.trim()} title={t('feedback.diagnoseViaChatHint')}><MessagesSquare size={15} />{t('feedback.diagnoseViaChat')}</button>
            <span className="grow" />
            <button className="btn primary" onClick={() => void submit()} disabled={!canSubmit}>{busy && <Loader2 size={14} className="spin" />}{t(busy ? 'feedback.sending' : error ? 'feedback.retry' : 'feedback.submit')}</button>
          </div>
        </>}
      </div>
    </Layer>
  )
}
