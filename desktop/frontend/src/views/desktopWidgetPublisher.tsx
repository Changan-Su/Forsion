/** macOS 系统桌面小组件的数据来源:今日待办(与主页「今日待办」卡同一份 usePendingTasks)。
 *  启动后(DesktopWidgetHost 延后挂载)发一次,之后待办变化按 30s 节流再发;换账号 / 登出立刻发一份空的。
 *  widgetId = 主页上日历「待办」卡的 data-home-id(不在主页就不带),点桌面卡回主页时高亮它。只发标题 + 3 行待办名。 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { usePendingTasks } from './DashboardCompactViews'
import { startOfDay } from './calendar/dateUtils'
import { useDatabasesReady } from '../amadeus/store/dbAggregateStore'
import { inlineMarkdownToPlain } from '../components/chatbox/chatBoxMarkdown'
import { registerMessages, useI18n } from '../i18n'
import { useApp } from '../stores/appStore'
import { CALENDAR_TODO, isOnHome, useHomeLayout } from './homeWidgets'
import { buildTasksSnapshot, createThrottle, type DesktopWidgetSnap } from './desktopWidgetSnapshot'

registerMessages({
  'desktopWidget.tasks': { zh: '今日待办', en: 'Today’s tasks' },
  'desktopWidget.noTasks': { zh: '今天的待办已经清空', en: 'All clear for today' },
})

const GAP_MS = 30_000

export default function DesktopWidgetPublisher(): null {
  const { t } = useI18n()
  const [midnight, setMidnight] = useState(() => startOfDay(new Date()).getTime())
  useEffect(() => {
    const id = setInterval(() => setMidnight(startOfDay(new Date()).getTime()), 60_000)
    return () => clearInterval(id)
  }, [])
  const rows = usePendingTasks(midnight, { view: 'today' })
  const ready = useDatabasesReady()
  const onHome = isOnHome(useHomeLayout(), CALENDAR_TODO)
  const account = useApp((s) => (s.authAsked ? s.authInfo?.accountId ?? '' : null))
  const throttle = useMemo(() => createThrottle<DesktopWidgetSnap | { lines: [] }>((snap) => {
    void window.tangu?.writeDesktopWidget?.(snap).catch(() => {})
  }, GAP_MS), [])
  useEffect(() => () => throttle.cancel(), [throttle])

  // 换账号 / 登出:上一个账号的待办不留在桌面上
  const prevAccount = useRef<string | null>(null)
  useEffect(() => {
    if (account === null) return
    if (prevAccount.current !== null && prevAccount.current !== account) throttle.now({ lines: [] })
    prevAccount.current = account
  }, [account, throttle])

  useEffect(() => {
    if (!ready || account === null) return // 库还没读完:别把「清空了」当真发出去
    const names = rows.map((r) => (r.md ? inlineMarkdownToPlain(r.name) : r.name))
    throttle.push(buildTasksSnapshot({ title: t('desktopWidget.tasks'), names, empty: t('desktopWidget.noTasks'), widgetId: onHome ? CALENDAR_TODO : undefined }))
  }, [rows, ready, account, onHome, t, throttle])
  return null
}
