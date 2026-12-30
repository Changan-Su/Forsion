/**
 * Quit waits for open workspace `.md` tabs and stores with unsaved changes.
 *
 * A workspace file tab (WsFileView → MdFileEditor) holds the last edits for up to ~1s (the editor's 200ms listener
 * window, then an 800ms save debounce) and saves them from the renderer. Quitting never runs React cleanup, and the
 * usual exit route (`before-quit` prevented, engine stopped, then `app.exit(0)`) destroys the windows without unload
 * events. Renderers report a single count covering these tabs and any drawing or database store with pending work.
 * The host asks each window with a positive count to save and caps the wait so a hung window cannot block quit.
 * Pure logic, no electron dependency (renderers and the IPC events are injected); vitest covers it directly.
 */
export interface QuitSaveRenderer {
  id: number
  isDestroyed(): boolean
  send(channel: string, payload: unknown): void
  once(event: 'destroyed', listener: () => void): unknown
  removeListener(event: 'destroyed', listener: () => void): unknown
}
type AckListener = (event: { sender: { id: number } }, requestId: unknown, ready?: unknown) => void
export interface QuitSaveEvents {
  on(channel: string, listener: AckListener): unknown
  removeListener(channel: string, listener: AckListener): unknown
}

/** Host → renderer: save tabs and pending store changes now. Payload { requestId }. */
export const QUIT_SAVE_ASK = 'wsfile:quit-save'
/** Renderer → host: save attempts finished. A false result after requestId defers unattended installation. */
export const QUIT_SAVE_DONE = 'wsfile:quit-saved'
/** Renderer → host: total open workspace .md tabs plus stores with pending work in this window. */
export const OPEN_EDITORS = 'wsfile:open-editors'

export function createEditorQuitSave(deps: { events: QuitSaveEvents; timeoutMs?: number; newId?: () => string; log?: (m: string) => void }) {
  const timeoutMs = deps.timeoutMs ?? 5000
  let seq = 0
  const newId = deps.newId ?? (() => `quit-save-${Date.now()}-${++seq}`)
  const open = new Map<number, { renderer: QuitSaveRenderer; count: number }>()
  let quitDone = false
  let inflight: Promise<void> | null = null
  let generation = 0
  const invalidate = new Set<() => void>()
  function changed(): void {
    generation++
    for (const cancel of invalidate) cancel()
  }

  function ask(targets: QuitSaveRenderer[], install: boolean): Promise<boolean> {
    const requestId = newId()
    return new Promise<boolean>(resolve => {
      const pending = new Set(targets.map(r => r.id))
      const gone = new Map<QuitSaveRenderer, () => void>()
      const finish = (answered: boolean): void => {
        clearTimeout(timer)
        invalidate.delete(cancel)
        deps.events.removeListener(QUIT_SAVE_DONE, onDone)
        for (const [r, l] of gone) r.removeListener('destroyed', l)
        resolve(answered)
      }
      const cancel = (): void => finish(false)
      const settle = (id: number): void => {
        if (pending.delete(id) && !pending.size) finish(true)
      }
      const onDone: AckListener = (event, received, ready) => {
        if (received !== requestId || !pending.has(event.sender.id)) return
        if (install && ready === false) cancel()
        else settle(event.sender.id)
      }
      const timer = setTimeout(() => {
        deps.log?.(`[quit-save] ${pending.size} window(s) did not answer within ${timeoutMs}ms; ${install ? 'deferring install' : 'quitting anyway'}`)
        cancel()
      }, timeoutMs)
      if (install) invalidate.add(cancel)
      deps.events.on(QUIT_SAVE_DONE, onDone)
      for (const r of targets) {
        const listener = install ? cancel : () => settle(r.id)
        gone.set(r, listener)
        r.once('destroyed', listener)
      }
      for (const r of targets) {
        if (install && !invalidate.has(cancel)) break
        try { r.send(QUIT_SAVE_ASK, { requestId }) } catch {
          if (install) { cancel(); return }
          settle(r.id)
        }
      }
    })
  }

  return {
    /** A renderer reported its combined count. */
    report(renderer: QuitSaveRenderer, count: unknown): void {
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return
      if (!count) { open.delete(renderer.id); return }
      const prior = open.get(renderer.id)
      open.set(renderer.id, { renderer, count })
      if (!prior || prior.renderer !== renderer || count > prior.count) changed()
    },
    /** A navigation may reuse the same WebContents id with a different document. */
    forget(id: number): void {
      open.delete(id)
      changed()
    },
    /** NSIS starts before Electron requests quit. Wait for save attempts now without consuming the
     * ordinary quit request. A reply confirms completion of the attempt, not persistence. */
    async beforeInstall(): Promise<(() => boolean) | null> {
      const start = generation
      const targets = [...open.values()].map(entry => entry.renderer)
      const current = (): boolean => {
        try { return generation === start && targets.every(r => !r.isDestroyed()) }
        catch { return false }
      }
      if (!current() || (targets.length && !(await ask(targets, true)))) return null
      return current() ? current : null
    },
    /** Before quitting: null = nothing to wait for. Otherwise resolves once every window with a positive count
     *  answered, went away, or the cap passed; never rejects (quitting must not get stuck).
     *  Once per quit, like contentFlush.quit(): the restart / install path asks before stopping the engine, and the
     *  before-quit that follows gets null — it must not turn that quit into app.exit (relaunch / quitAndInstall).
     *  Typing during the engine stop is then saved by the windows' pagehide as they close. Asked again while the
     *  answer is pending → the same promise. reset() after a restart that did not happen. */
    quit(): Promise<void> | null {
      if (quitDone) return inflight
      quitDone = true
      const targets = [...open.values()].map(entry => entry.renderer).filter(r => !r.isDestroyed())
      if (!targets.length) return null
      const done = ask(targets, false).then(() => {}).finally(() => { if (inflight === done) inflight = null })
      inflight = done
      return done
    },
    reset(): void { quitDone = false; inflight = null },
  }
}

export interface UnloadWriteResult { ok?: boolean; conflict?: boolean; mtimeMs?: number; error?: string }

/** The save a page makes while it goes away (pagehide → `fs:writeFileSync`): the renderer is blocked until this resolves.
 *  - Always resolves, capped: a write stuck on a stalled mount must not freeze the window's reload / close for good
 *    (the write itself goes on; the renderer then tries its sidecar).
 *  - The CAS refused but the file already holds exactly these bytes (the editor's own autosave of the same text was in
 *    flight and landed first): that is a save, not a conflict — nothing to put in a sidecar. */
export function unloadWrite(
  deps: {
    write(path: string, content: string, expectedMtimeMs?: number, createNew?: boolean): Promise<{ ok?: boolean; conflict?: boolean; mtimeMs: number }>
    read(path: string): Promise<string | null>
    capMs?: number
  },
  path: string, content: string, expectedMtimeMs?: number, createNew?: boolean,
): Promise<UnloadWriteResult> {
  const capMs = deps.capMs ?? 3000
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ error: 'timeout' }), capMs)
    const done = (r: UnloadWriteResult): void => { clearTimeout(timer); resolve(r) }
    deps.write(path, content, expectedMtimeMs, createNew).then(async (r) => {
      if (r.conflict && !createNew && (await deps.read(path).catch(() => null)) === content) return done({ ok: true, mtimeMs: r.mtimeMs })
      done(r)
    }, (err) => done({ error: String((err as Error)?.message || err) }))
  })
}
