import { useAvailableViewport } from './availableViewport'
import { Suspense, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Columns2, Expand, Plus, SquareArrowOutUpRight, X } from 'lucide-react'
import { Skeleton, ViewErrorBoundary, skeletonVariantOf } from './Skeleton'
import { useEngineI18n } from './i18nSeam'
import { singleColumnTabsAllowed, usePhoneForm } from './listFirst'
import { useNativeChromeClaim } from './nativeChrome'
import { isImeKeyEvent } from './ime'
import { formatHotkey, hotkeyKeyOf, isMacPlatform } from './shortcutStore'
import { useSpaceStore } from './spaceRegistry'
import { useWorkspace } from './workspaceStore'
import { getView } from './viewRegistry'
import { viewCopyable } from './viewCopy'
import { closePreview, movePreview, openLinkMode, previewSnapshot, resetPreview, subscribePreview, type LinkMode } from './linkPreview'
import type { Leaf } from './types'
import './linkPreview.css'

type Stack = NonNullable<ReturnType<typeof previewSnapshot>>
type Entry = Stack['entries'][number]

function Content({ entry }: { entry: Entry }): ReactNode {
  const [, redraw] = useState(0)
  const leaf = useMemo<Leaf>(() => ({
    id: entry.id, type: entry.type, loc: 'main', preview: entry,
    get params() { return entry.params },
    setTitle(title) { entry.title = title },
    setParams(next) {
      entry.params = { ...entry.params, ...next }
      redraw(n => n + 1)
    },
    close: entry.close,
  }), [entry])
  const def = getView(entry.type)
  return def?.factory({ leaf, params: entry.params, surface: { form: 'main', showInMain: () => void openLinkMode(entry, 'current', entry.title) } }) ?? null
}

function Panel({ stack }: { stack: Stack }): ReactElement {
  const { t } = useEngineI18n()
  const mask = useRef<HTMLDivElement>(null)
  useAvailableViewport(mask)
  const body = useRef<HTMLDivElement>(null)
  const pressed = useRef(false)
  const { entries, index, busy, error } = stack
  const entry = entries[index]
  const from = entries[index - 1]?.title || stack.source
  const mobile = useWorkspace(s => 'activeMainId' in s)
  useNativeChromeClaim(mobile ? { mode: 'hidden' } : null)
  const copy = viewCopyable(entry.type)
  const phone = usePhoneForm()
  const currentLabel = t(mobile ? 'lcl.preview.open' : 'lcl.preview.current')
  const newTab = !mobile || singleColumnTabsAllowed(phone)
  // Browsers reserve Cmd/Ctrl+T for their own tabs. Only advertise it in the desktop app.
  const tabShortcut = newTab && copy.window
  const split = !mobile && copy.split
  const detach = !mobile && copy.window
  const open = (mode: LinkMode): void => { void openLinkMode(entry, mode, entry.title) }
  const tip = (id: string, key: string): string => t('lcl.withHotkey', { label: t(id), key: formatHotkey(key, isMacPlatform()) })

  useLayoutEffect(() => {
    const onBack = (event: Event): void => {
      if (event.defaultPrevented) return
      event.preventDefault()
      if ((event as CustomEvent).detail?.probe) return
      if (previewSnapshot()?.index) movePreview(-1)
      else closePreview()
    }
    window.addEventListener('forsion:mobile-back', onBack)
    const saved = document.activeElement
    const shell = document.querySelector<HTMLElement>('.shell-host')
    const inert = shell?.inert
    if (shell) shell.inert = true
    return () => {
      window.removeEventListener('forsion:mobile-back', onBack)
      if (shell) shell.inert = !!inert
      if (saved instanceof HTMLElement && saved.isConnected) saved.focus({ preventScroll: true })
    }
  }, [])
  useLayoutEffect(() => {
    const panel = body.current!
    panel.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || isImeKeyEvent(e) || e.getModifierState?.('AltGraph')) return
      if (e.target instanceof Element && e.target !== document.body && !panel.contains(e.target)) return
      const mod = e.metaKey || e.ctrlKey
      let action: (() => void) | undefined
      if (!mod && e.key === 'Escape') action = closePreview
      if (mod && e.shiftKey && !e.altKey && e.key === 'Enter') action = () => open('current')
      if (mod && e.altKey && !e.shiftKey && detach && hotkeyKeyOf(e) === 'n') action = () => open('newWindow')
      if (mod && !e.altKey && !e.shiftKey) {
        // On macOS Ctrl+T belongs to text editing (transpose).
        const tabMod = isMacPlatform() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
        if (tabShortcut && tabMod && hotkeyKeyOf(e) === 't') action = () => open('newTab')
        if (split && (e.key === '\\' || e.code === 'Backslash' || e.code === 'IntlBackslash')) action = () => open('split')
        if (e.key === '[') action = () => movePreview(-1)
        if (e.key === ']') action = () => movePreview(1)
      }
      if (!action) return
      // Menus and dialogs use portals outside the panel. Let their own Escape run first.
      // OverlayAt leaves an inert copy behind during its exit animation.
      const overlays = document.querySelectorAll('.ctx-menu, .cmd-overlay, [role="menu"], [role="dialog"]:not(.lcl-preview)')
      for (const el of overlays) {
        if (!el.closest('[inert], [hidden], [aria-hidden="true"], [data-lcl-exit]')) return
      }
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!e.repeat) action()
    }
    // Rich text editors consume even an unbound Escape. Capture it at the panel, after
    // document-level menus and before the editor. Other controls get first refusal.
    const editorEscape = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && e.target instanceof HTMLElement && e.target.isContentEditable) onKey(e)
    }
    const shortcuts = (e: KeyboardEvent): void => { if (e.key !== 'Escape') onKey(e) }
    const escape = (e: KeyboardEvent): void => { if (e.key === 'Escape') onKey(e) }
    panel.addEventListener('keydown', editorEscape, true)
    window.addEventListener('keydown', shortcuts, true)
    document.addEventListener('keydown', escape)
    return () => {
      panel.removeEventListener('keydown', editorEscape, true)
      window.removeEventListener('keydown', shortcuts, true)
      document.removeEventListener('keydown', escape)
    }
  }, [entry, tabShortcut, split, detach])

  return createPortal(
    <div ref={mask} data-viewport-layer="" className="lcl-preview-mask" data-sheet={mobile || undefined}
      onPointerDown={e => { pressed.current = e.target === e.currentTarget && e.button === 0 }}
      onClick={e => { if (pressed.current && e.target === e.currentTarget) closePreview(); pressed.current = false }}>
      <div ref={body} className="lcl-preview" role="dialog" aria-modal="true" aria-label={t('lcl.preview.label')} tabIndex={-1} aria-busy={busy}>
        <header className="lcl-preview-head">
          <button type="button" aria-label={t('lcl.preview.back')} title={tip('lcl.preview.back', 'mod+[')} disabled={!index || busy} onClick={() => movePreview(-1)}><ChevronLeft size={16} /></button>
          <button type="button" aria-label={t('lcl.preview.forward')} title={tip('lcl.preview.forward', 'mod+]')} disabled={index === entries.length - 1 || busy} onClick={() => movePreview(1)}><ChevronRight size={16} /></button>
          <span className="lcl-preview-source">{from ? t('lcl.preview.from', { name: from }) : t('lcl.preview.label')}</span>
          <button type="button" data-mode="current" disabled={busy} aria-label={currentLabel} title={tip('lcl.preview.current', 'mod+shift+enter')} onClick={() => open('current')}>
            <Expand size={14} /><span>{currentLabel}</span>
          </button>
          {newTab && <button type="button" data-mode="newTab" disabled={busy} aria-label={t('lcl.preview.openInTab')}
            title={tabShortcut ? tip('lcl.preview.openInTab', 'mod+t') : t('lcl.preview.openInTab')} onClick={() => open('newTab')}>
            <Plus size={14} /><span>{t('lcl.preview.tab')}</span>
          </button>}
          {split && <button type="button" data-mode="split" disabled={busy} aria-label={t('lcl.preview.split')} title={tip('lcl.preview.split', 'mod+\\')} onClick={() => open('split')}>
            <Columns2 size={14} /><span>{t('lcl.preview.split')}</span>
          </button>}
          {detach && <button type="button" data-mode="newWindow" disabled={busy} aria-label={t('lcl.preview.window')} title={tip('lcl.preview.window', 'mod+alt+n')} onClick={() => open('newWindow')}>
            <SquareArrowOutUpRight size={14} /><span>{t('lcl.preview.window')}</span>
          </button>}
          <i />
          <button type="button" aria-label={t('lcl.tab.close')} disabled={busy} title={tip('lcl.tab.close', 'escape')} onClick={closePreview}><X size={16} /></button>
        </header>
        {error && <div role="alert">{t(error === 'save' ? 'lcl.preview.saveError' : 'lcl.preview.openError')}</div>}
        <div className="lcl-preview-body" inert={busy || undefined} data-view={entry.type} key={entry.id}>
          <ViewErrorBoundary>
            <Suspense fallback={<Skeleton variant={skeletonVariantOf(entry.type, 'right')} />}>
              <Content entry={entry} />
            </Suspense>
          </ViewErrorBoundary>
        </div>
      </div>
    </div>, document.body,
  )
}

export function LinkPreview(): ReactElement | null {
  const stack = useSyncExternalStore(subscribePreview, previewSnapshot)
  const space = useSpaceStore(s => s.activeSpaceId)
  useLayoutEffect(() => {
    if (stack && stack.space !== space) resetPreview()
  }, [stack, space])
  useLayoutEffect(() => resetPreview, [])
  return stack && stack.space === space ? <Panel stack={stack} /> : null
}
