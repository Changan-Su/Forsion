/**
 * 「用新版本继续」:官方插件升级后,旧对话在原处接着做(引擎 POST /agent/sessions/:id/mode/continue)。
 * 新版本能做的比这条对话点头时多,先写明多了什么再让人点;没多就直接换。非官方插件没有这条路,药丸照旧另开。
 */
import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ConfirmDialog } from '@amadeus/components/Dialogs'
import { registerMessages, translate, useI18n } from '../../i18n'
import { isUserPress } from '@lcl/components'
import { continueSessionMode } from '../../services/backendService'
import { targetForSession } from '../../services/engine/targets'
import { useApp } from '../../stores/appStore'
import { modeAdditions, type EnginePluginMode } from '../chatModes'

registerMessages({
  'modeContinue.pill': { zh: '模式已更新 · 用新版本继续', en: 'Mode updated · Continue with the new version' },
  'modeContinue.title': { zh: '用新版本的「{name}」继续', en: 'Continue with the new version of {name}' },
  'modeContinue.more': { zh: '新版本比这条对话原来能用的多了：', en: 'The new version can use more than this chat could before:' },
  'modeContinue.all': { zh: '这条对话没记下原来能用什么。新版本能用的全部在这里：', en: 'This chat has no record of what it could use before. The new version can use:' },
  'modeContinue.ceiling.auto-edit': { zh: '不逐个问你就能改工作区里的文件', en: 'Change files in the workspace without asking each time' },
  'modeContinue.ceiling.readonly': { zh: '动手改东西之前先问你', en: 'Asks before it changes anything' },
  'modeContinue.go': { zh: '用新版本继续', en: 'Continue' },
  'modeContinue.running': { zh: '等这一轮回答完再换到新版本。', en: 'Wait for the current reply to finish, then switch to the new version.' },
  'modeContinue.changed': { zh: '插件刚又更新了一次，再点一下看看新的内容。', en: 'The plugin was just updated again. Press once more to see what is new.' },
  'modeContinue.fail': { zh: '没能换到新版本：{e}', en: 'Couldn’t switch to the new version: {e}' },
  // 工具名 → 人话。插件自己的工具和没列的写原名
  'modeContinue.tool.generate_image': { zh: '画图（会用额度）', en: 'Create images (uses your quota)' },
  'modeContinue.tool.edit_image': { zh: '改图（会用额度）', en: 'Edit images (uses your quota)' },
  'modeContinue.tool.generate_video': { zh: '出视频卡，你点开拍才拍', en: 'Prepare video cards; nothing is filmed until you press Film' },
  'modeContinue.tool.edit_storyboard': { zh: '排分镜，不会开拍', en: 'Arrange the storyboard; nothing is filmed' },
  'modeContinue.tool.remember': { zh: '往这个 Agent 的记忆里写', en: 'Write to this agent’s memory' },
  'modeContinue.tool.log_event': { zh: '记日志', en: 'Write to the log' },
  'modeContinue.tool.read_log': { zh: '读日志', en: 'Read the log' },
  'modeContinue.tool.web_search': { zh: '搜索网页', en: 'Search the web' },
  'modeContinue.tool.read_file': { zh: '读文件', en: 'Read files' },
  'modeContinue.tool.read_document': { zh: '读文档', en: 'Read documents' },
  'modeContinue.tool.list_dir': { zh: '看文件夹里有什么', en: 'List folders' },
  'modeContinue.tool.list_files': { zh: '列出文件', en: 'List files' },
  'modeContinue.tool.search_files': { zh: '在文件里搜索', en: 'Search in files' },
  'modeContinue.tool.glob_files': { zh: '按名字找文件', en: 'Find files by name' },
  'modeContinue.tool.display_file': { zh: '在对话里展示文件', en: 'Show files in the chat' },
  'modeContinue.tool.ask_user': { zh: '向你提问', en: 'Ask you questions' },
  'modeContinue.tool.todo_write': { zh: '写任务清单', en: 'Write the task list' },
  'modeContinue.tool.todo_read': { zh: '读任务清单', en: 'Read the task list' },
})
/** 只读模型自己的状态或做计算,碰不到用户的东西,不列进清单。 */
const QUIET = new Set(['load_tools', 'read_tool_output', 'get_datetime', 'calculator', 'session_status'])
const toolLine = (name: string): string => { const key = `modeContinue.tool.${name}`, s = translate(key); return s === key ? name : s }

async function follow(sessionId: string, mode: EnginePluginMode): Promise<void> {
  const app = useApp.getState()
  try {
    const { agent_config: cfg } = await continueSessionMode(targetForSession(sessionId), sessionId, mode.fingerprint)
    const { modeFingerprint, modeGrant } = cfg as Record<string, unknown>
    useApp.setState((s) => ({ configBySession: { ...s.configBySession, [sessionId]: { ...s.configBySession[sessionId], modeFingerprint, modeGrant } as never } }))
  } catch (e) {
    const { code, message } = e as { code?: string; message?: string }
    if (code === 'mode_changed' || code === 'mode_unavailable') void app.refreshPluginModes()
    app.toast(code === 'running' ? translate('modeContinue.running') : code === 'mode_changed' ? translate('modeContinue.changed') : translate('modeContinue.fail', { e: message || String(e) }), true)
  }
}

/** 药丸用:press = 点下去;dialog = 要先写明多了什么时的那个框。running = 这条对话正在回答。 */
export function useModeContinue(sessionId: string | null | undefined, mode: EnginePluginMode | null, grant: unknown, running: boolean): { press(event: Event): void; dialog: ReactNode } {
  const { t, locale } = useI18n()
  const [asked, setAsked] = useState<{ sessionId: string; mode: EnginePluginMode } | null>(null)
  const more = asked && modeAdditions(grant, asked.mode)
  const press = (event: Event): void => {
    if (!isUserPress(event) || !sessionId || !mode) return
    if (running) { useApp.getState().toast(t('modeContinue.running'), true); return }
    const added = modeAdditions(grant, mode)
    if (added.known && !added.tools.filter((x) => !QUIET.has(x)).length && !added.ceiling) void follow(sessionId, mode)
    else setAsked({ sessionId, mode })
  }
  // 框开着的工夫换了会话:收掉,别替另一条对话点头
  const dialog = asked && more && asked.sessionId === sessionId ? createPortal(
    <div className="am-app tangu-lovable" style={{ display: 'contents' }} data-mode-continue={more.known ? 'more' : 'all'}>
      <ConfirmDialog
        title={t('modeContinue.title', { name: asked.mode.name[locale === 'zh' ? 'zh' : 'en'] })} message={t(more.known ? 'modeContinue.more' : 'modeContinue.all')} confirmLabel={t('modeContinue.go')} danger={false}
        onConfirm={(event) => { if (event && isUserPress(event)) void follow(asked.sessionId, asked.mode) }} onClose={() => setAsked(null)}
      >
        <ul className="ct-note" style={{ margin: '6px 0 0', paddingLeft: 18 }}>
          {more.tools.filter((x) => !QUIET.has(x)).map((x) => <li key={x}>{toolLine(x)}</li>)}
          {more.ceiling && <li>{t(`modeContinue.ceiling.${more.ceiling}`)}</li>}
        </ul>
      </ConfirmDialog>
    </div>, document.body) : null
  return { press, dialog }
}
