import type { CuLiveFrame, ToolEvent, UiMessage } from '../types'

export const LIVE_VIEW = 'plugin:tangu-computer-use:live'
export const BROWSER_TOOL = 'computer_use_browser'

/** The plugin publishes this single bare view after delivering the first input.
 * Keep named, mixed and explicit Desk presentations on their normal path. */
export function isAutoLiveView(spec: Record<string, any>, message?: UiMessage): boolean {
  const v = spec.views?.[0]
  if (spec.size !== 'half' || spec.note || !Array.isArray(spec.views) || spec.views.length !== 1 ||
      v?.type !== 'view' || v.view !== LIVE_VIEW || v.name || v.params) return false
  return !message?.toolEvents?.some(e => e.name === 'desk_present' && !e.done)
}

export function activityKind(event: ToolEvent) {
  if (event.name === BROWSER_TOOL) return 'browser'
  if (event.name === 'act_ui' || event.name === 'jev_ui') return 'computer'
  return null
}

export function lastActivity(events?: ToolEvent[]) {
  for (let n = (events?.length ?? 0) - 1; n >= 0; n--) {
    const e = events![n]
    if (activityKind(e)) return e
  }
}

/** A user can steer an existing run. Move its card to the new reply without
 * copying the previous page contents, or resetting the collapse preference. */
export function nextReplyOperation(message: UiMessage, runId: string) {
  const op = message.operation
  if (!op || op.runId !== runId) return
  const event = lastActivity(message.toolEvents)
  if (!event) return op
  const previousBrowser = event.name === BROWSER_TOOL
  return { ...op, previousBrowser, startedAt: op.startedAt ?? event.startedAt ?? message.timestamp }
}

export type LiveFrame = CuLiveFrame & { pngBase64?: string }

export function previewFrame(frame: LiveFrame | undefined, runId: string) {
  if (!frame?.active || frame.turnActive === false || !runId || frame.runId !== runId) return
  const src = frame.pngBase64 ? 'data:image/png;base64,' + frame.pngBase64
    : frame.jpegBase64 ? 'data:image/jpeg;base64,' + frame.jpegBase64 : ''
  if (src) return { src, app: frame.app, cursor: frame.cursor, action: frame.lastAction?.kind }
}
