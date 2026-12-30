import { useLayoutEffect, useMemo } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { useSpaceStore, useWorkspace } from '@lcl/engine'
import { usePageStore } from '../../amadeus/store/pageStore'
import { accountStorageId, refForSession, sameRef, targetKeyOf, useComposerRef } from '../../services/engine/targets'
import { currentAuthGeneration, useApp } from '../../stores/appStore'
import { isBlankDraft, moveDraft, panelDraftKey, useComposerDrafts, useDraftSending } from './composerDrafts'
import { mainReferenceKey } from './mainReference'
import { sessionRow } from './sessionTree'

export function panelScope(account: string | null, generation: number, target: string, vault: string | null, file: string, space: string) {
  const owner = account ? ['account', account] : ['window', generation]
  const key = JSON.stringify([owner, target, vault, file || ['space', space]])
  // A path inside a vault is ambiguous until the vault has loaded. An unknown account stays in this window.
  const storage = account && file && (vault || !file.startsWith('note:')) ? 'forsion.chatPanel.v1.' + key : null
  return { key, storage, file }
}

type Scope = ReturnType<typeof panelScope>

/** null means no association. An unreadable association must survive the next send. */
export function readPanelLink(key: string): string | null | undefined {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return null
    const id: unknown = JSON.parse(raw)
    if (typeof id === 'string' && id.trim()) return id
  } catch { /* unavailable or invalid */ }
  return undefined
}

// No id yet means the list may still report an unfinished run. null is an explicit request to start over.
type Visit = { key: string; id?: string | null }
interface PanelMemory {
  current?: Visit
  last: Map<string, string>
}
const useMemory = create<PanelMemory>(() => ({ last: new Map() }))

export function rememberPanelSession(scope: Scope, id: string) {
  const { key, storage } = scope
  // Creation can finish after the user has switched documents. Update the original link only.
  useMemory.setState(state => ({
    last: new Map(state.last).set(key, id),
    current: state.current?.key === key ? { key, id } : state.current,
  }))
  if (storage && readPanelLink(storage) !== undefined) {
    try { localStorage.setItem(storage, JSON.stringify(id)) } catch { /* keep the in-window link */ }
  }
}

function panelSelection(current: Visit | undefined, key: string, previous: string | null, unfinished: boolean, freshDraft: boolean) {
  if (!previous) return null
  if (current?.key === key && current.id !== undefined) return current.id === previous ? previous : null
  return unfinished && !freshDraft ? previous : null
}

/** The main area owns activeId. Only an unpinned companion gets this independent selection. */
export function usePanelSession() {
  const space = useSpaceStore(s => s.activeSpaceId)
  const file = useWorkspace(s => mainReferenceKey(s.mainTabs.filter(tab => tab.front || tab.active)))
  const vault = usePageStore(s => s.vaultRoot)
  const focus = useComposerRef(null)
  const account = useApp(s => s.authInfo?.loggedIn === false ? null : s.authInfo?.accountId || accountStorageId())
  const generation = useApp(() => currentAuthGeneration())
  const scope = useMemo(() => panelScope(account, generation, targetKeyOf(focus), vault, file, space), [account, generation, focus, vault, file, space])
  const { key, storage } = scope
  const freshKey = panelDraftKey(key, null)
  const saved = useMemo(() => storage ? readPanelLink(storage) : null, [storage])
  const last = useMemory(s => s.last.get(key) ?? saved)
  const current = useMemory(s => s.current)
  const row = useApp(s => sessionRow(s.sessions, last))
  const previous = row && !row.archived && sameRef(refForSession(row.id), focus) ? row.id : null
  const busy = useApp(s => !!(previous && (s.runningBySession[previous] || s.runControlBySession[previous]?.starting || s.failedBySession[previous]?.length)))
  const sessionKey = panelDraftKey(key, previous)
  const hasDraft = useComposerDrafts(drafts => !!previous && !isBlankDraft(drafts[sessionKey]))
  const freshDraft = useComposerDrafts(drafts => !isBlankDraft(drafts[freshKey]))
  const sending = useDraftSending(freshKey)
  const activeId = panelSelection(current, key, previous, busy || !!row?.busy || hasDraft, freshDraft)

  // A new first send replaces the last link. Keep older unsent drafts reachable in this window.
  const draftIds = useComposerDrafts(useShallow(drafts => activeId ? [] : Object.keys(drafts)
    .filter(k => k !== freshKey && k !== sessionKey && k.startsWith(freshKey) && !isBlankDraft(drafts[k]))
    .map(k => k.slice(freshKey.length))))
  const olderDrafts = useApp(useShallow(s => draftIds.flatMap(id => {
    const item = sessionRow(s.sessions, id)
    return item && !item.archived && sameRef(refForSession(id), focus) ? [item] : []
  })))
  const created = (id: string) => rememberPanelSession(saved === undefined ? { ...scope, storage: null } : scope, id)

  // Pin a restored run for this visit even when it finishes. Collapsing the panel keeps the visit.
  useLayoutEffect(() => {
    if (current?.key !== key || (activeId && current.id !== activeId)) {
      useMemory.setState({ current: { key, id: activeId ?? undefined } })
    }
  }, [current, key, activeId])

  return {
    key, file, draftKey: activeId ? sessionKey : freshKey, activeId,
    resumeTitle: previous && !activeId ? row?.title ?? '' : null,
    sending, created, olderDrafts,
    fresh: () => useMemory.setState({ current: { key, id: null } }),
    resume: (id = previous) => {
      if (!id || sending || (id !== previous && !olderDrafts.some(item => item.id === id))) return
      moveDraft(freshKey, panelDraftKey(key, id), id)
      if (id !== previous) created(id)
      else useMemory.setState({ current: { key, id } })
    },
    openMode: (mode: string) => {
      if (sending) return
      void useApp.getState().newModeSession(mode, { activeId, created: id => {
        if (!activeId) moveDraft(freshKey, panelDraftKey(key, id), id)
        created(id)
      } })
    },
  }
}

export type PanelSession = ReturnType<typeof usePanelSession>
