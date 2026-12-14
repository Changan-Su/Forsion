import { createContext } from 'react'
import { create } from 'zustand'
import type { AmadeusPlugin, DatabaseSourceContribution, PluginContext } from './types'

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
