export const VOICE_PROGRESS_KEYS = [
  'livecall.progress.openApp', 'livecall.progress.lookScreen', 'livecall.progress.waitScreen', 'livecall.progress.openPage',
  'livecall.progress.readPage', 'livecall.progress.click', 'livecall.progress.type', 'livecall.progress.key',
  'livecall.progress.scroll', 'livecall.progress.drag', 'livecall.progress.search', 'livecall.progress.readFile',
  'livecall.progress.deletePath', 'livecall.progress.movePath', 'livecall.progress.copyPath',
  'livecall.progress.writeFile', 'livecall.progress.command', 'livecall.progress.delegate', 'livecall.progress.working',
] as const
export type VoiceProgressKey = typeof VOICE_PROGRESS_KEYS[number]

const LOOK = new Set(['find_roots', 'observe_ui', 'search_ui', 'expand_ui', 'inspect_ui', 'read_text'])
const SEARCH = new Set(['web_search', 'web_fetch', 'browser_task', 'recall_memory', 'search_sessions'])
const READ = new Set(['read_file', 'read_document', 'list_dir', 'list_files', 'grep', 'glob', 'search_files', 'view_image'])
const WRITE = new Set(['write_file', 'edit_file', 'multi_edit', 'save_document_revision'])
const COMMAND = new Set(['run_bash', 'bash', 'shell', 'run_command'])
const DELEGATE = new Set(['delegate', 'delegate_task', 'spawn_agent', 'subagent'])

const bare = (name: string): string => name.split(/__|\./).pop() || name

export function voiceProgressKey(name: string, rawArgs?: unknown): VoiceProgressKey {
  const n = bare(String(name || ''))
  let args = rawArgs
  if (typeof args === 'string') { try { args = JSON.parse(args) } catch { args = undefined } }
  const a = (args && typeof args === 'object' ? args : {}) as { actions?: Array<{ action?: string }>; steps?: Array<{ action?: string }> }
  const first = String((a.actions ?? a.steps)?.[0]?.action ?? '').toLowerCase()
  if (n === 'ensure_app') return 'livecall.progress.openApp'
  if (LOOK.has(n)) return 'livecall.progress.lookScreen'
  if (n === 'wait_for') return 'livecall.progress.waitScreen'
  if (n === 'launch_browser' || n === 'navigate_browser') return 'livecall.progress.openPage'
  if (n === 'evaluate_browser') return 'livecall.progress.readPage'
  if (n === 'act_ui' || n === 'jev_ui') {
    if (['click', 'press', 'double_click'].includes(first)) return 'livecall.progress.click'
    if (['typetext', 'settext', 'type', 'fill'].includes(first)) return 'livecall.progress.type'
    if (['keypress', 'key'].includes(first)) return 'livecall.progress.key'
    if (first === 'scroll') return 'livecall.progress.scroll'
    if (first === 'drag') return 'livecall.progress.drag'
    return 'livecall.progress.working'
  }
  if (SEARCH.has(n)) return 'livecall.progress.search'
  if (READ.has(n)) return 'livecall.progress.readFile'
  if (n === 'delete_path') return 'livecall.progress.deletePath'
  if (n === 'move_path') return 'livecall.progress.movePath'
  if (n === 'copy_path') return 'livecall.progress.copyPath'
  if (WRITE.has(n)) return 'livecall.progress.writeFile'
  if (COMMAND.has(n)) return 'livecall.progress.command'
  if (DELEGATE.has(n)) return 'livecall.progress.delegate'
  return 'livecall.progress.working'
}

export const PROGRESS_TOOL_MS = 1500
export const PROGRESS_QUIET_MS = 2500
export const PROGRESS_GAP_MS = 4000

export interface ProgressGate {

  shouldSpeak(key: VoiceProgressKey, runningFor: number, now: number, lastSpokeAt: number): boolean

  spoke(key: VoiceProgressKey, now: number): void
}

export function createProgressGate(): ProgressGate {
  let lastKey: VoiceProgressKey | null = null
  let lastAt = -Infinity
  return {
    shouldSpeak(key, runningFor, now, lastSpokeAt) {
      return runningFor >= PROGRESS_TOOL_MS && now - lastSpokeAt >= PROGRESS_QUIET_MS && now - lastAt >= PROGRESS_GAP_MS && key !== lastKey
    },
    spoke(key, now) { lastKey = key; lastAt = now },
  }
}
