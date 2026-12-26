/**
 * 「任务在等你」的提醒通道:本机待批流在主进程(electron/approvalDelivery.ts),弹卡和发系统通知在主窗(frontend/src/stores/waitingNotify.ts)。
 * 只带会话和种类,不带工具名、命令、参数。
 */
export const WAITING_PROMPT_CHANNEL = 'approvals:local'
export const WAITING_PROMPT_LIST_CHANNEL = 'approvals:localList'
/** 系统通知被点了:主进程把发通知时的编号送回窗口。 */
export const NOTICE_CLICK_CHANNEL = 'ui:notifyClick'
export const NOTICE_CLOSE_CHANNEL = 'ui:notifyClose'

export interface WaitingPrompt { id: string; kind: 'approval' | 'inquiry' | 'plan'; sessionId: string; sessionTitle: string | null }
/** added.known = 应用启动时它早就在等:只记数,不提醒。 */
export type WaitingPromptChange = { type: 'added'; item: WaitingPrompt; known?: boolean } | { type: 'removed'; id: string }
