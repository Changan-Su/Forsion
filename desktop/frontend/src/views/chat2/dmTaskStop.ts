/** 私聊里停下一件后台任务。任务的会话多半没有在这个窗口打开过,本地没有它的运行记录,
 *  `tanguSlice.stop` 对这种会话什么也不做就算成功,所以这里先问引擎它有哪几轮在跑,再逐轮停。 */
import { useApp } from '../../stores/appStore'
import { translate } from '../../i18n'
import { targetForSession } from '../../services/engine/targets'
import { abortRunAndWait, listActiveRuns } from '../../services/agentRunService'

const SETTLED = new Set(['done', 'failed', 'aborted', 'interrupted'])

/** 返回 true = 确认停下了(或本来就没有在跑的);false = 没能确认,已经弹过提示。 */
export async function stopDmTask(taskId: string): Promise<boolean> {
  const app = useApp.getState()
  if (app.runningBySession[taskId]) return app.stop(taskId)
  try {
    const target = targetForSession(taskId)
    const live = (await listActiveRuns(target, taskId)).filter((r) => !SETTLED.has(r.status))
    for (const r of live) await abortRunAndWait(target, r.id, taskId)
    return true
  } catch (e) {
    useApp.getState().toast(translate('appstore.stopFailed', { e: e instanceof Error ? e.message : String(e) }), true)
    return false
  } finally {
    const st = useApp.getState()
    if (st.cfg) void st.refreshSessions(st.cfg).catch(() => {})
  }
}
