/** 删会话的二次确认:侧栏右键菜单与「已归档」View 共用同一句话、同一条规矩(删除只给已归档的,调用方先筛)。
 *  一条 = 带标题的确认;多条 = 带条数的确认。确认了才返回 true。 */
import '../../tangu/messages' // sidebar.deleteConfirm* 文案片段

type T = (key: string, vars?: Record<string, unknown>) => string

export function confirmDeleteSessions(count: number, title: string, t: T): boolean {
  return count > 1
    ? window.confirm(t('sidebar.deleteConfirmN', { n: String(count) }))
    : window.confirm(t('sidebar.deleteConfirm', { name: title }))
}
