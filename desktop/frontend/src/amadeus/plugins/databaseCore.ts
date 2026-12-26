import { createContext, createElement } from 'react'
import { create } from 'zustand'
import { mountHostReact } from '@lcl/components'
import { UI_MODE } from '@lcl/engine'
import type { AmadeusPlugin, DatabaseSourceContribution, PluginContext } from './types'
import { HostLocaleProvider, registerMessages, translate } from '../../i18n'
import { DB_CARD_WIDGET, readDbCardParams } from '../blocks/database/dbCardParams'

registerMessages({
  'dbcard.widget': { zh: '多维表', en: 'Table' },
  'dbcard.loadFailed': { zh: '表格卡没有加载出来，重新打开窗口再试', en: "The table card didn't load. Reopen the window and try again" },
})

export const InDashboardCard = createContext<string | null>(null)

export const useDatabaseCore = create<{
  context: PluginContext | null
  feeds: Map<string, DatabaseSourceContribution>
}>(() => ({ context: null, feeds: new Map() }))

export const databaseCore: AmadeusPlugin = {
  id: 'core-database-views',
  name: '多维表 · 组合视图',
  nameEn: 'Database · Combined views',
  description: '在笔记、表格与仪表盘中组合待办、日历和插件数据。',
  descriptionEn: 'Combine tasks, events and plugin feeds in notes, tables and dashboards.',
  builtin: true,
  version: '1.0.0',
  capabilities: ['databases', 'calendar', 'noteTasks'],
  setup(context) {
    useDatabaseCore.setState({ context })
    // 聊天里的表格卡。没有 tools:工具结果不会自动画成它,只有固定的引用(pw:core-database-views/table~…)会挂它。
    context.registerWidget?.({
      id: DB_CARD_WIDGET,
      // 固定在别处时卡头写表名;宿主自带的组件拿得到这一张的参数(widgetTitle)
      title: (...args: unknown[]) => readDbCardParams(args[0])?.db.split('/').pop()?.replace(/\.db$/i, '') || translate('dbcard.widget'),
      sizes: ['md', 'wide', 'lg', 'full'],
      mount(el, card) {
        const params = readDbCardParams(card.params)
        if (!params) throw new Error('unreadable table card params') // 聊天里退回通用记录,固定处画占位;绝不猜着画
        let off: (() => void) | null = null
        let alive = true
        // 卡身按需加载(整套多维表组件很大);先占好高度,到了下面的文字不动
        const hold = el.appendChild(document.createElement('div'))
        hold.style.minHeight = UI_MODE === 'mobile' ? '326px' : '266px'
        void import('../blocks/database/DbCard').then(({ DbCard }) => {
          if (!alive) return
          hold.remove()
          const face = createElement(DbCard, { params, surface: card.surface, state: card.state, onGone: () => card.markDeleted() })
          off = mountHostReact(el, createElement(HostLocaleProvider, null, face)).dispose // 另起的 React 根,不包就跟不上界面语言
        }, (e: unknown) => {
          console.error('[database] table card failed to load', e)
          if (!alive) return
          hold.textContent = translate('dbcard.loadFailed')
          hold.setAttribute('role', 'alert')
          Object.assign(hold.style, { display: 'grid', placeItems: 'center', color: 'var(--text-muted)', font: 'var(--ui-font-meta, 12px) var(--font-ui)' })
        })
        return () => { alive = false; off?.() }
      },
    })
    return () => {
      if (useDatabaseCore.getState().context === context) useDatabaseCore.setState({ context: null })
    }
  },
}

export function registerFeed(owner: string, feed: DatabaseSourceContribution): () => void {
  if (!feed || typeof feed.id !== 'string' || !/^[a-z0-9-]+$/.test(feed.id) ||
    typeof feed.title !== 'string' || !feed.title.trim() || typeof feed.subscribe !== 'function') {
    throw new Error('Invalid database source')
  }
  const key = 'plugin:' + owner + ':' + feed.id
  const feeds = useDatabaseCore.getState().feeds
  if (feeds.has(key)) throw new Error('Duplicate database source')
  useDatabaseCore.setState({ feeds: new Map(feeds).set(key, feed) })
  return () => {
    const next = new Map(useDatabaseCore.getState().feeds)
    if (next.get(key) !== feed) return
    next.delete(key)
    useDatabaseCore.setState({ feeds: next })
  }
}
