/**
 * 「主模型语音」通话里干活时念的进度短句:工具名 → 文案 key(中英文案登记在 cascadeCall.ts 的 registerMessages)。
 * 电脑操作那几条照抄 Freefall 的 describeStep(tangu-computer-use src/assist.ts),其余工具补一张同样的小表。
 * 只认工具名和 act_ui 第一步的动作,不读其他参数:念出来的永远是固定的十来句,接通时就能全部预合成。
 */

export const VOICE_PROGRESS_KEYS = [
  'livecall.progress.openApp', 'livecall.progress.lookScreen', 'livecall.progress.waitScreen', 'livecall.progress.openPage',
  'livecall.progress.readPage', 'livecall.progress.click', 'livecall.progress.type', 'livecall.progress.key',
  'livecall.progress.scroll', 'livecall.progress.drag', 'livecall.progress.search', 'livecall.progress.readFile',
  'livecall.progress.writeFile', 'livecall.progress.command', 'livecall.progress.delegate', 'livecall.progress.working',
] as const
export type VoiceProgressKey = typeof VOICE_PROGRESS_KEYS[number]

const LOOK = new Set(['find_roots', 'observe_ui', 'search_ui', 'expand_ui', 'inspect_ui', 'read_text'])
const SEARCH = new Set(['web_search', 'web_fetch', 'browser_task', 'recall_memory', 'search_sessions'])
const READ = new Set(['read_file', 'read_document', 'list_dir', 'list_files', 'grep', 'glob', 'search_files', 'view_image'])
const WRITE = new Set(['write_file', 'edit_file', 'multi_edit', 'copy_path', 'move_path', 'delete_path', 'save_document_revision'])
const COMMAND = new Set(['run_bash', 'bash', 'shell', 'run_command'])
const DELEGATE = new Set(['delegate', 'delegate_task', 'spawn_agent', 'subagent'])

/** 插件注册给 Tangu 的工具可能带命名空间前缀(`<插件>__act_ui`、`plugin.act_ui`),按最后一段认。 */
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
  if (WRITE.has(n)) return 'livecall.progress.writeFile'
  if (COMMAND.has(n)) return 'livecall.progress.command'
  if (DELEGATE.has(n)) return 'livecall.progress.delegate'
  return 'livecall.progress.working'
}

/** 进度句节流(方案页第 1 节):工具开跑 1.5 s 还没结束、且 2.5 s 内没念过任何东西才念;同一句不连念;最多 4 s 一句。 */
export const PROGRESS_TOOL_MS = 1500
export const PROGRESS_QUIET_MS = 2500
export const PROGRESS_GAP_MS = 4000

export interface ProgressGate {
  /** 某工具已经跑了 runningFor 毫秒、此刻能不能念它的进度句。lastSpokeAt = 最近一次出声(念句子或进度)的时刻。 */
  shouldSpeak(key: VoiceProgressKey, runningFor: number, now: number, lastSpokeAt: number): boolean
  /** 念了一句进度。 */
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
