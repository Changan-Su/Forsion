/**
 * 窗口发的系统通知(ui:notify):带编号的留着句柄,点了把编号送回去,同一编号只留最新一条,窗口也能按编号收走。
 * 发送一律经 post(main.ts 的 notifySystem):有组织的 Unit 时,点了要由它把窗口交给发通知的那一份。
 */
import type { AppNotice, NoticeHandle } from './unitCompanion'

/** 留多少条句柄;超出的丢最早的(那条通知还在,只是点了只叫出窗口、也收不走)。 */
export const MAX_NOTICES = 200

export interface OsNotices {
  notify(o: { title: string; body: string; id?: string }, onOpen?: (id: string) => void): void
  close(id: string): void
  /** 收走编号不满足 keep 的。 */
  retain(keep: (id: string) => boolean): void
}

export function createOsNotices(post: (o: AppNotice) => NoticeHandle | null): OsNotices {
  const live = new Map<string, NoticeHandle>()
  const close = (id: string): void => {
    const h = live.get(id)
    live.delete(id)
    try { h?.close() } catch { /* 系统已收走 */ }
  }
  return {
    notify({ title, body, id }, onOpen) {
      if (!id) { post({ title, body }); return }
      close(id)
      const h = post({ title, body, onClick: () => {
        if (live.get(id) !== h) return // 已经换成新的一条了:只叫出窗口
        live.delete(id)
        onOpen?.(id)
      } })
      if (!h) return
      live.set(id, h)
      if (live.size > MAX_NOTICES) live.delete(live.keys().next().value!)
    },
    close,
    retain(keep) { for (const id of [...live.keys()]) if (!keep(id)) close(id) },
  }
}
