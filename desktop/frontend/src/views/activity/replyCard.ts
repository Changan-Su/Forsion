/**
 * 从动态里回一段会话:链接预览卡里放那段会话,关掉就回到原处,在哪个 Space 都一样。
 * 单独成文件:activity.ts 是纯数据层,这里要用到切 Space / 开会话。
 */
import { canPreview, setActiveSpace, workspaceOpen } from '@lcl/engine'
import { translate } from '../../i18n'
import { openSession } from '../../sessionNav'
import { useChildChat, visiblePeekHosts } from '../../stores/childChatStore'

/** 卡上的聊天视图参数。`replyCard` 让 ChatView 收起卡里放不下的部分,并让卡上的「当前页」切回 Tangu 打开。 */
export const replyCardParams = (sessionId: string) => ({ sessionId, followActive: false, replyCard: true })

export function openReplyCard(sessionId: string, title: string): void {
  // 这段会话已经在眼前(某块看得见的聊天就是它):不弹卡,只收掉那块上开着的小窗,别让它挡着
  if (visiblePeekHosts().includes(sessionId)) { useChildChat.getState().close(sessionId); return }
  // 开不了卡的地方(Mini 面板等)照旧切到 Tangu 整页打开
  if (!canPreview('chat')) { setActiveSpace('tangu'); openSession(sessionId); return }
  // 不看结果:失败只会是已经开着的卡正忙或存不下,那张卡自己会提示。这时切 Space 会连卡带没存的内容一起关掉
  void workspaceOpen(
    { type: 'chat', params: replyCardParams(sessionId) },
    { mode: 'preview', title, from: translate('activity.title') },
  )
}
