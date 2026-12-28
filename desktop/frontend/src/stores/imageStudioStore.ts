import { create } from 'zustand'
import type { Attachment } from '../types'
import { addCollected, boardForSession, chatBoardId, newBoard, onlyCollected, type CollectedImage, type ImageBoard } from '../views/imageStudio/model'
import { generationBoxes, type GenerationPlaceholder, type GenerationRequest } from '../views/imageStudio/generation'
import { boardStorage, loadBoards, saveBoard } from '../views/imageStudio/storage'
import { notifyComposerPrefill, registerComposerPrefill } from '../amadeus/plugins/tanguSeam'

interface ImageStudioState {
  boards: Record<string, ImageBoard>
  activeId: string | null
  ready: boolean
  error: string
  saving: boolean
  /** Selected layers of each project. Kept apart, so a canvas on the Desk and the one in Image Studio do not move each other. */
  selections: Record<string, string[]>
  past: Record<string, ImageBoard[]>
  future: Record<string, ImageBoard[]>
  /** Runtime-only image jobs. They never enter undo history or the persisted project. */
  placeholders: Record<string, GenerationPlaceholder[]>
  /** Tool calls already associated with this runtime, including completed or dismissed jobs. */
  generationTools: Record<string, string[]>
  pending: { sessionId: string; text: string; attachments: Attachment[]; seq: number } | null
  hydrate(): Promise<void>
  refresh(): Promise<boolean>
  create(name: string): string
  /** Add images made in a chat to the chat's project, starting from the newest saved copy. Resolves to the project id.
   *  '' = nothing was written: the saved projects could not be read, or there is no project yet and `name` is null
   *  (a name creates it). Never opens the project. */
  collect(sessionId: string, name: string | null, additions: CollectedImage[], boardId?: string): Promise<string>
  select(boardId: string, ids: string[]): void
  open(id: string): void
  /** Back to the project list. The board stays saved; only the "last open" pointer is cleared. */
  close(): void
  update(id: string, edit: (board: ImageBoard) => ImageBoard, history?: boolean): void
  undo(id: string, redo?: boolean): void
  flush(): Promise<void>
  queue(sessionId: string, text: string, attachments?: Attachment[]): void
  consume(seq: number): boolean
  beginGeneration(boardId: string, sessionId: string, request: GenerationRequest): string[]
  activateGeneration(ids: string[]): void
  bindGenerationTool(boardId: string, sessionId: string, toolId: string, request: GenerationRequest): void
  failGeneration(boardId: string, match: { ids?: string[]; sessionId?: string; toolId?: string }): void
  takeGeneration(boardId: string, sessionId: string): GenerationPlaceholder | undefined
  removeGeneration(boardId: string, id: string): void
}
// Keep timers, CAS versions and pending writes in the store that started them.
function studioFor(scope?: string | null) {
  const io = scope === undefined ? { loadBoards, saveBoard } : boardStorage(scope)
  const activeKey = scope ? 'image-studio.active:' + scope : 'image-studio.active'
  let hydration: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let sequence = 0
  const persisted = new Map<string, number>()
  /** The copy each project was last read or saved as: tells what another window changed since. */
  const bases = new Map<string, ImageBoard>()
  const settled = (board: ImageBoard): void => { persisted.set(board.id, board.updatedAt); bases.set(board.id, board) }
  // Other windows of this app read the projects again after one of them saved.
  const channel = typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined' && scope !== null
    ? new BroadcastChannel(activeKey) : undefined
  const reread = async () => {
    if (!store.getState().ready || await store.getState().refresh() || store.getState().error) return
    setTimeout(() => void store.getState().refresh(), 400) // an edit crossed the read; once more is enough, a later save compares versions anyway
  }
  channel?.addEventListener('message', () => void reread())
  let revision = 0
  const dirty = new Set<string>()
  let writing: Promise<void> | undefined
  function schedule(id: string): void {
    revision++
    dirty.add(id)
    store.setState({ saving: true })
    clearTimeout(timer)
    timer = setTimeout(() => void store.getState().flush(), 250)
  }
  /** Someone else saved this project first. When all they did was collect images, take those in and save again on top. */
  async function takeCollected(id: string): Promise<boolean> {
    const base = bases.get(id), theirs = (await io.loadBoards()).find(board => board.id === id)
    if (!base || !theirs || theirs.updatedAt === persisted.get(id)) return false
    const added = onlyCollected(base, theirs)
    if (!added) return false
    settled(theirs)
    fold(id, added)
    return true
  }
  /** Put the images into the working copy and its undo steps: undo goes back over the user's own edits, not over these. */
  function fold(id: string, added: CollectedImage[]): void {
    revision++
    store.setState(s => {
      const local = s.boards[id]
      if (!local) return {}
      const next = addCollected(local, added), put = (steps?: ImageBoard[]) => (steps || []).map(step => addCollected(step, added))
      return {
        boards: { ...s.boards, [id]: { ...next, updatedAt: Math.max(Date.now(), local.updatedAt + 1, (persisted.get(id) || 0) + 1) } },
        past: { ...s.past, [id]: put(s.past[id]) }, future: { ...s.future, [id]: put(s.future[id]) },
      }
    })
  }
  const store = create<ImageStudioState>((set, get) => ({
    boards: {}, activeId: null, ready: false, error: '', saving: false, selections: {}, past: {}, future: {}, placeholders: {}, generationTools: {}, pending: null,
    hydrate: () => hydration ??= (async () => {
      try {
        const boards = await io.loadBoards()
        for (const board of boards) settled(board)
        let activeId: string | null = null
        try { activeId = localStorage.getItem(activeKey) } catch { /* optional preference */ }
        // Reopen only what was open when the app closed. No pointer (first run, or the user went back to the list) = the project list.
        set({ boards: Object.fromEntries(boards.map(b => [b.id, b])), activeId: boards.find(b => b.id === activeId)?.id || null, ready: true, error: '' })
      } catch (e) { set({ error: String(e), ready: false }); hydration = undefined }
    })(),
    refresh: async () => {
      if (!get().ready) {
        await get().hydrate()
        return get().ready
      }
      if (dirty.size || writing) await get().flush()
      if (dirty.size || writing) return false
      const before = revision
      try {
        const fresh = await io.loadBoards()
        if (before !== revision) return false
        const { boards, past, future } = get()
        const next = { ...boards }, undo = { ...past }, redo = { ...future }
        for (const board of fresh) {
          if (persisted.get(board.id) === board.updatedAt) continue
          // Only images arrived: the user's undo steps stay valid, with the images in every step. Anything else ends them.
          const base = bases.get(board.id), added = base && onlyCollected(base, board)
          next[board.id] = board
          settled(board)
          if (added) {
            if (undo[board.id]) undo[board.id] = undo[board.id].map(step => addCollected(step, added))
            if (redo[board.id]) redo[board.id] = redo[board.id].map(step => addCollected(step, added))
          } else {
            delete undo[board.id]
            delete redo[board.id]
          }
        }
        revision++
        set({ boards: next, past: undo, future: redo, error: '' })
        return true
      } catch (e) { set({ error: String(e) }); return false }
    },
    create: name => {
      if (!get().ready) return ''
      const board = newBoard(name)
      set(s => ({ boards: { ...s.boards, [board.id]: board } }))
      get().open(board.id); schedule(board.id)
      return board.id
    },
    open: id => {
      if (!get().boards[id]) return
      set(s => ({ activeId: id, selections: { ...s.selections, [id]: [] }, pending: null }))
      try { localStorage.setItem(activeKey, id) } catch { /* board data uses IndexedDB */ }
    },
    close: () => {
      if (!get().activeId) return
      set({ activeId: null, pending: null })
      try { localStorage.removeItem(activeKey) } catch { /* optional preference */ }
    },
    select: (boardId, ids) => {
      if ((get().selections[boardId] || []).join('|') === ids.join('|')) return
      set(s => ({ selections: { ...s.selections, [boardId]: ids } }))
    },
    collect: async (sessionId, name, additions, boardId) => {
      if (!get().ready) await get().hydrate()
      if (!get().ready) return ''
      for (let attempt = 0; attempt < 8; attempt++) {
        if (writing) { await writing; await new Promise(resolve => setTimeout(resolve, 0)); continue }
        if (dirty.size) {
          await get().flush()
          if (dirty.size && get().error) return '' // an edit of the user's cannot be saved: leave the project to them
          continue
        }
        let id = '', failed: unknown
        // Holds the same lock as flush: an edit made while this runs waits, then saves on top of it.
        writing = (async () => {
          try {
            const boards = await io.loadBoards(), saved = boardId ? boards.find(b => b.id === boardId) : boardForSession(boards, sessionId) // a failed read throws: nothing is created or written
            if (!saved && (boardId || name === null || !additions.length)) return
            const from = saved || { ...newBoard(name || ''), id: chatBoardId(sessionId), sessionId }
            const next = addCollected(from, additions, get().placeholders[from.id])
            if (saved && next === from) { id = saved.id; adopt(saved, saved.updatedAt, []); return }
            const board = { ...next, updatedAt: Math.max(Date.now(), from.updatedAt + 1) }
            await io.saveBoard(board, saved?.updatedAt)
            channel?.postMessage(board.id)
            const before = new Set(from.images.map(image => image.id))
            adopt(board, saved?.updatedAt, board.images.filter(image => !before.has(image.id))
              .map(image => ({ key: image.sourceKey!, image, box: { x: image.x, y: image.y, w: image.w, h: image.h } })))
            id = board.id
          } catch (e) { failed = e }
        })()
        await writing
        writing = undefined
        if (dirty.size) schedule(dirty.values().next().value!)
        if (!failed) return id
        if (!String(failed).includes('IMAGE_BOARD_CONFLICT')) { set({ error: String(failed) }); return '' }
      }
      return ''
      function adopt(board: ImageBoard, from: number | undefined, added: CollectedImage[]): void {
        const known = persisted.get(board.id)
        if (known === board.updatedAt) return
        const sameBase = known === from
        // Edited meanwhile on top of a copy that is no longer the newest: the next save finds out and decides.
        if (dirty.has(board.id) && !sameBase) return
        const base = bases.get(board.id), arrived = base && onlyCollected(base, board)
        settled(board)
        if (sameBase && get().boards[board.id]) {
          const edited = dirty.has(board.id)
          fold(board.id, added)
          if (!edited) set(s => ({ boards: { ...s.boards, [board.id]: board } }))
          return
        }
        revision++
        // As in refresh: when only images arrived, the undo steps stay, with the images in every step.
        set(s => {
          const past = { ...s.past }, future = { ...s.future }
          for (const steps of [past, future]) {
            if (arrived && steps[board.id]) steps[board.id] = steps[board.id].map(step => addCollected(step, arrived))
            else delete steps[board.id]
          }
          return { boards: { ...s.boards, [board.id]: board }, past, future }
        })
      }
    },
    update: (id, edit, history = true) => {
      const board = get().boards[id]
      if (!board) return
      const next = edit(board)
      if (next === board) return
      set(s => ({ boards: { ...s.boards, [id]: { ...next, updatedAt: Math.max(Date.now(), board.updatedAt + 1) } },
        ...(history ? { past: { ...s.past, [id]: [...(s.past[id] || []).slice(-29), board] }, future: { ...s.future, [id]: [] } } : {}) }))
      schedule(id)
    },
    undo: (id, redo = false) => {
      const from = redo ? 'future' : 'past', to = redo ? 'past' : 'future'
      const stack = get()[from][id] || [], old = get().boards[id], next = stack.at(-1)
      if (!old || !next) return
      // Session ownership and acknowledged outputs are durable facts, never editor history.
      set(s => ({ boards: { ...s.boards, [id]: { ...next, sessionId: old.sessionId, collected: old.collected, updatedAt: Math.max(Date.now(), old.updatedAt + 1) } },
        [from]: { ...s[from], [id]: stack.slice(0, -1) }, [to]: { ...s[to], [id]: [...(s[to][id] || []), old] }, selections: { ...s.selections, [id]: [] } }))
      schedule(id)
    },
    flush: async () => {
      clearTimeout(timer)
      if (writing) return writing
      writing = (async () => {
        try {
          while (dirty.size) {
            const id = dirty.values().next().value!
            const board = get().boards[id]
            dirty.delete(id)
            try {
              if (board) {
                await io.saveBoard(board, persisted.get(id))
                settled(board)
                channel?.postMessage(id)
              }
            } catch (e) {
              dirty.add(id)
              if (!String(e).includes('IMAGE_BOARD_CONFLICT') || !await takeCollected(id)) throw e
            }
          }
          set({ saving: false, error: '' })
        } catch (e) { set({ saving: false, error: String(e) }) }
      })()
      try { await writing } finally { writing = undefined }
    },
    queue: (sessionId, text, attachments = []) => set(s => ({ pending: {
      sessionId, text: s.pending?.sessionId === sessionId ? `${s.pending.text}\n\n${text}` : text,
      attachments: [...(s.pending?.sessionId === sessionId ? s.pending.attachments : []), ...attachments], seq: ++sequence,
    } })),
    consume: seq => { if (get().pending?.seq !== seq) return false; set({ pending: null }); return true },
    beginGeneration: (boardId, sessionId, request) => {
      const board = get().boards[boardId]
      if (!board) return []
      const existing = get().placeholders[boardId] || []
      const boxes = generationBoxes(board, request, existing)
      const generationId = crypto.randomUUID(), createdAt = Date.now()
      const placeholders = boxes.map((box, index): GenerationPlaceholder => ({
        ...box, id: crypto.randomUUID(), generationId, boardId, sessionId,
        sourceIds: request.sourceIds || [], kind: request.kind, status: 'preparing',
        aspect: request.aspect, ratio: request.ratio, index, count: boxes.length, createdAt,
      }))
      set(s => ({ placeholders: { ...s.placeholders, [boardId]: [...(s.placeholders[boardId] || []), ...placeholders] } }))
      return placeholders.map(item => item.id)
    },
    activateGeneration: ids => {
      const wanted = new Set(ids)
      set(s => ({ placeholders: Object.fromEntries(Object.entries(s.placeholders).map(([boardId, items]) => [boardId,
        items.map(item => wanted.has(item.id) && item.status === 'preparing' ? { ...item, status: 'running' as const } : item),
      ])) }))
    },
    bindGenerationTool: (boardId, sessionId, toolId, request) => {
      if ((get().generationTools[boardId] || []).includes(toolId)) return
      set(s => ({ generationTools: {
        ...s.generationTools,
        [boardId]: [...(s.generationTools[boardId] || []).slice(-199), toolId],
      } }))
      const current = get().placeholders[boardId] || []
      const candidate = current.find(item => item.sessionId === sessionId && !item.toolId && item.status !== 'failed')
      if (candidate) {
        set(s => ({ placeholders: { ...s.placeholders, [boardId]: (s.placeholders[boardId] || []).map(item =>
          item.generationId === candidate.generationId ? { ...item, toolId, status: 'running' as const } : item) } }))
        return
      }
      const ids = get().beginGeneration(boardId, sessionId, request), wanted = new Set(ids)
      set(s => ({ placeholders: { ...s.placeholders, [boardId]: (s.placeholders[boardId] || []).map(item =>
        wanted.has(item.id) ? { ...item, toolId, status: 'running' as const } : item) } }))
    },
    failGeneration: (boardId, match) => {
      const ids = match.ids ? new Set(match.ids) : null
      set(s => ({ placeholders: { ...s.placeholders, [boardId]: (s.placeholders[boardId] || []).map(item => {
        const matches = (!ids || ids.has(item.id)) && (!match.sessionId || item.sessionId === match.sessionId) && (!match.toolId || item.toolId === match.toolId)
        return matches ? { ...item, status: 'failed' as const } : item
      }) } }))
    },
    takeGeneration: (boardId, sessionId) => {
      const items = get().placeholders[boardId] || []
      const item = items.filter(value => value.sessionId === sessionId && value.status !== 'failed').sort((a, b) => a.createdAt - b.createdAt || a.index - b.index)[0]
      if (!item) return undefined
      set(s => ({ placeholders: { ...s.placeholders, [boardId]: (s.placeholders[boardId] || []).filter(value => value.id !== item.id) } }))
      return item
    },
    removeGeneration: (boardId, id) => set(s => ({ placeholders: { ...s.placeholders, [boardId]: (s.placeholders[boardId] || []).filter(item => item.id !== id) } })),
  }))

  store.subscribe((s, prev) => { if (s.pending !== prev.pending) notifyComposerPrefill() })
  return store
}

type Studio = ReturnType<typeof studioFor>
const useCurrent = create<{ store: Studio }>(() => ({ store: studioFor() }))
const NO_SELECTION: string[] = []
export const selectionOf = (state: { selections: Record<string, string[]> }, boardId: string | null | undefined): string[] =>
  boardId ? state.selections[boardId] || NO_SELECTION : NO_SELECTION
export const useImageStudio = Object.assign(
  <T>(selector: (state: ImageStudioState) => T) => {
    const useStudio = useCurrent(s => s.store)
    return useStudio(selector)
  },
  {
    getState: () => useCurrent.getState().store.getState(),
    setState: (patch: Partial<ImageStudioState> | ((s: ImageStudioState) => Partial<ImageStudioState>)) =>
      useCurrent.getState().store.setState(patch),
  },
)
// A file can finish decoding after logout. Commit only to the still-active studio.
export async function restoreStudioProject(read: () => Promise<ImageBoard>) {
  const owner = useCurrent.getState().store
  const imported = await read()
  if (owner !== useCurrent.getState().store) return
  const studio = owner.getState()
  const id = studio.create(imported.name)
  studio.update(id, board => ({ ...imported, id: board.id }))
}

// Keep a failed save retryable by its owner, never by the next account.
const settling = new Map<string, Studio>()
let mobileScope: string | null | undefined
export function switchMobileStudio(account: string | null) {
  if (mobileScope === account) return
  const previous = useCurrent.getState().store
  const previousScope = mobileScope
  const old = previous.getState()
  if (previousScope && old.ready && (old.saving || old.error)) {
    settling.set(previousScope, previous)
    void old.flush().then(() => {
      if (!previous.getState().error && settling.get(previousScope) === previous) settling.delete(previousScope)
    })
  }
  mobileScope = account
  const store = account && settling.get(account) || studioFor(account)
  useCurrent.setState({ store })
  notifyComposerPrefill()
  if (account && (old.ready || old.error)) void store.getState().hydrate()
}

// 往工作室里那条对话的输入框预填(核心插件化 2e-8:原来是 Composer2 反读本 store):只给图像工作室面板里、看得见的那张输入卡
registerComposerPrefill({
  claim: ({ card, sessionId }) => {
    const p = useImageStudio.getState().pending
    if (!p || p.sessionId !== sessionId || !card.closest('[data-image-studio-chat]') || !card.getClientRects().length) return null
    if (!useImageStudio.getState().consume(p.seq)) return null
    return { texts: [p.text], attachments: p.attachments }
  },
})
