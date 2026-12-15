/** 独立 .db 数据库视图:树上点 .db 在应用内打开表格(多实例,params.dbPath 认领文件并随布局持久化)。
 *  ref = 完整 vault 相对路径 —— 与 dbAggregateStore 的 load(p,p) 同一约定,与嵌入/聚合共享同一 dbStore entry。 */
import { useEffect } from 'react'
import { registerMessages, useI18n } from '../i18n'
import type { ViewProps } from '@lcl/engine'
import { useVisualTheme as useTheme } from '../stores/themeStore'
import { useVaultRelParam } from './vaultRelParam'
import { useDbStore } from '@amadeus/store/dbStore'
import { DatabaseEmbed } from '@amadeus/blocks/database/DatabaseEmbed'
import '@amadeus/blocks' // 属性类型/块注册 side-effect,独立挂载时不能指望编辑器先加载

registerMessages({ 'amxdbview.noFile': { zh: '未指定多维表文件。', en: 'No database file specified.' } })

const dbBase = (p: string): string => (p.split(/[\\/]/).pop() || p).replace(/\.db$/i, '')

export function AmadeusDbView({ leaf }: ViewProps) {
  const dbPath = useVaultRelParam(leaf, 'dbPath')
  /** 活动视图名:与笔记嵌入 `![[db|视图名]]` 同语义 —— 每处(tab / 仪表盘卡)各记各的。
   *  仪表盘卡经 ViewCard.setParams 落进围栏,独立 tab 随布局持久化;都是免费的。 */
  const viewName = typeof leaf.params.view === 'string' && leaf.params.view ? leaf.params.view : null
  const { t } = useI18n()
  const mode = useTheme((s) => s.mode)
  const wrongTable = useDbStore(s => {
    const entry = s.entries[dbPath]
    return entry?.status === 'ok' && (!!leaf.params.requiredTable && leaf.params.requiredTable !== entry.data?.tableId ||
      !!leaf.params.requiredRevision && leaf.params.requiredRevision !== entry.version)
  })
  const name = useDbStore((s) => (dbPath ? s.entries[dbPath]?.data?.name : undefined))
  const gen = useDbStore((s) => s.gen) // 缓存整片作废后重读(见 dbStore 的 gen)
  useEffect(() => {
    if (dbPath) void useDbStore.getState().load(dbPath, dbPath)
  }, [dbPath, gen])
  // navigateLeaf 会把标题重置为 displayName,挂载/参数/名称变化后设回 db 名(WsFileView 同款)。
  useEffect(() => {
    if (dbPath) leaf.setTitle(name || dbBase(dbPath))
  }, [dbPath, name]) // eslint-disable-line react-hooks/exhaustive-deps
  if (wrongTable) return <div className="amx-db amx-db-state">{t('dbembed.missing')}{dbPath}</div>
  if (!dbPath) return <div className="amx-db amx-db-state">{t('amxdbview.noFile')}</div>
  return (
    /* 编辑器同款契约域(.am-app+bridge 取色,镜像 mode/flat),外层滚动由 .amx-dbview 管 */
    <div className="am-app tangu-lovable amx-pane amx-dbview" data-mode={mode}>
      <DatabaseEmbed
        target={dbPath}
        pagePath={dbPath}
        initialView={viewName}
        // 全量传参:仪表盘卡(ViewCard.setParams)是整份替换,漏了 dbPath 卡就废;
        // 独立 tab(Dockview)是合并,view: undefined 恰好把键清掉(布局序列化时被丢弃)。
        onViewChange={(name) => leaf.setParams({ ...leaf.params, view: name ?? undefined })}
      />
    </div>
  )
}
