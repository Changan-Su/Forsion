/**
 * 从动态里回一段会话:链接预览卡里放那段会话,关掉就回到原处,在哪个 Space 都一样。
 * 单独成文件:activity.ts 是纯数据层,这里要用到切 Space / 开会话。
 */
import { canPreview, closePreview, setActiveSpace, workspaceOpen } from '@lcl/engine'
import { dmTaskParents } from '../../../../../tangu-agent/src/contracts/dmTasks'
import { translate } from '../../i18n'
import { openSessionHome } from '../../sessionNav'
import { useApp } from '../../stores/appStore'
import { useChildChat } from '../../stores/childChatStore'

/** 卡上的聊天视图参数。`replyCard` 让 ChatView 收起卡里放不下的部分,并让卡上的「当前页」切回 Tangu 打开。 */
export const replyCardParams = (sessionId: string) => ({ sessionId, followActive: false, replyCard: true })

/** 这段会话正显示在某块聊天里,哪个 Space 都算。开着预览卡时底下整层是 inert,被盖住的不算;
 *  后台标签页上的量不到尺寸;被同一栏里的 Extend 页盖住的有尺寸、但是 visibility: hidden,也不算。 */
export const onScreen = (sessionId: string): boolean =>
  [...document.querySelectorAll<HTMLElement>(`.t2-chat-view[data-session-id="${CSS.escape(sessionId)}"]`)]
    .some((el) => !el.closest('[inert]') && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden')

/** 只收 id:通知上的按钮可能过很久才点,会话和标题按点击当时的列表取;会话已经不在列表里就什么也不做。 */
export function openReplyCard(sessionId: string): void {
  const { sessions, configBySession } = useApp.getState()
  const session = sessions.find((s) => s.id === sessionId)
  if (!session) return
  // 私聊的后台任务不单独回:和动态里点这一行一样,落到那段私聊里任务开始的地方
  if (dmTaskParents(sessions, configBySession).has(sessionId)) { closePreview(); setActiveSpace('tangu'); openSessionHome(sessionId); return }
  // 已经在眼前:不弹卡,只收掉它上面开着的子会话小窗
  if (onScreen(sessionId)) { useChildChat.getState().close(sessionId); return }
  // 开不了卡的地方(Mini 面板等)切到 Tangu 整页打开
  if (!canPreview('chat')) { setActiveSpace('tangu'); openSessionHome(sessionId); return }
  const cfg = configBySession[sessionId] ?? session.agent_config
  const title = session.title || cfg?.soloAgentSlug || cfg?.soloEngineId || translate('activity.chats')
  // 不看返回值:只有已经开着的卡正忙或存不下时才会失败,那张卡自己会提示;此时改切 Space 会连卡里没存的内容一起关掉
  void workspaceOpen(
    { type: 'chat', params: replyCardParams(sessionId) },
    { mode: 'preview', title, from: translate('activity.title') },
  )
}
