import { museAvailable } from '../features/runtime'
import { homeCards, type HomeCardKind } from './homeCardTypes'
import { Suspense } from 'react'
import { registerView, type ViewProps } from '@lcl/engine'
import { CalendarDays, Clock, History, ListTodo, NotebookPen, Sun, Newspaper } from 'lucide-react'
import { registerMessages } from '../i18n'
import { useApp } from '../stores/appStore'
import { lazyRetry } from '../lazyRetry'

registerMessages({
  'homeCard.welcome': { zh: '今日概览', en: 'Daily overview' },
  'homeCard.clock': { zh: '时钟与快捷操作', en: 'Clock and shortcuts' },
  'homeCard.resume': { zh: '继续上次工作', en: 'Pick up where you left off' },
  'homeCard.recent': { zh: '最近打开', en: 'Recently opened' },
  'homeCard.week': { zh: '本周日程', en: 'This week' },
  'homeCard.tasks': { zh: '今日待办', en: 'Today’s tasks' },
  'homeCard.brief': { zh: 'Agent 简报', en: 'Agent brief' },
})

const icons = { welcome: Sun, clock: Clock, resume: NotebookPen, recent: History, week: CalendarDays, tasks: ListTodo, brief: Newspaper }
const Card = lazyRetry(() => import('../views/HomeDashboardCard'))
export function installHomeCards(owner: keyof typeof homeCards) {
  for (const kind of homeCards[owner]) {
    if (kind === 'brief' && !museAvailable()) continue
    const wide = kind === 'welcome' || kind === 'clock' || kind === 'recent'
    const factory = (props: ViewProps) => <Suspense fallback={null}><Card kind={kind} {...props}/></Suspense>
    registerView({
      type: 'home-' + kind, kind: 'page', embeddable: true,
      displayName: () => useApp.getState().tr(`homeCard.${kind}`),
      icon: icons[kind], factory,
      dashboard: { sizes: ['md', 'wide', 'lg', 'full'], defaultSize: wide ? 'full' : 'wide',
        surface: 'summary', min: { w: 3, h: 2 }, factory },
    })
  }
}
