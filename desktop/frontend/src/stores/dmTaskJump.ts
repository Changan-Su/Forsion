/**
 * 从私聊外面(通知、搜索、活动页、最近使用)打开后台任务时,落点是父私聊里那件任务的位置。
 * 私聊这时可能还没挂载、历史还没拉完,所以先把目标记在这里,由 ChatView 等消息画出来再跳(见 jumpToTopic),跳完清掉。
 */
import { create } from 'zustand'

export interface DmTaskJump { sessionId: string; taskId: string; title: string; seq: number }

let seq = 0

export const useDmTaskJump = create<{ target: DmTaskJump | null; set: (x: Omit<DmTaskJump, 'seq'>) => void; clear: () => void }>((set) => ({
  target: null,
  set: (x) => set({ target: { ...x, seq: ++seq } }), // 连点同一件也要再跳一次
  clear: () => set({ target: null }),
}))
