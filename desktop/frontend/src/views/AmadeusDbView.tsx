/** 独立 .db 数据库视图:树上点 .db 在应用内打开表格(多实例,params.dbPath 认领文件并随布局持久化)。
 *  ref = 完整 vault 相对路径 —— 与 dbAggregateStore 的 load(p,p) 同一约定,与嵌入/聚合共享同一 dbStore entry。 */
import { useContext, useEffect, useMemo, useState } from 'react'
import { Share2 } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import type { ViewProps } from '@lcl/engine'
import { useVisualTheme as useTheme } from '../stores/themeStore'
import { useVaultRelParam } from './vaultRelParam'
import { useDbStore } from '@amadeus/store/dbStore'
import { DatabaseEmbed } from '@amadeus/blocks/database/DatabaseEmbed'
import { LostSource } from '@amadeus/blocks/database/LostSource'
import { draftViewOf, readDraft } from '@amadeus/blocks/database/dbCardParams'
import { InDashboardCard } from '@amadeus/plugins/databaseCore'
import { useCanShare } from '../stores/shareTarget'
import { ShareCard } from '../components/ShareCard'
import '@amadeus/blocks' // 属性类型/块注册 side-effect,独立挂载时不能指望编辑器先加载

registerMessages({
  'amxdbview.noFile': { zh: '未指定多维表文件。', en: 'No database file specified.' },
  'amxdbview.badDraft': { zh: '这一页带的条件读不懂，没有打开。可以从文件列表重新打开这张表。', en: "This page's filters couldn't be read, so the table wasn't opened. Open it again from the file list." },
  'amxdbview.query': { zh: '这次查的', en: 'This query' },
  'amxdbview.share': { zh: '共享 / 发布', en: 'Share / publish' },
})

const dbBase = (p: string): string => (p.split(/[\\/]/).pop() || p).replace(/\.db$/i, '')

export function AmadeusDbView({ leaf }: ViewProps) {
  const dbPath = useVaultRelParam(leaf, 'dbPath')
  /** 活动视图名:与笔记嵌入 `![[db|视图名]]` 同语义 —— 每处(tab / 仪表盘卡)各记各的。
   *  仪表盘卡经 ViewCard.setParams 落进围栏,独立 tab 随布局持久化;都是免费的。 */
  const viewName = typeof leaf.params.view === 'string' && leaf.params.view ? leaf.params.view : null
  const { t } = useI18n()
  const inCard = useContext(InDashboardCard)
  // 从聊天的表格卡过来:停在一组没存的条件上。条件只在标签参数里,不进表
  const draftJson = leaf.params.draft ? JSON.stringify(leaf.params.draft) : ''
  const draftView = useMemo(() => { const d = draftJson ? readDraft(JSON.parse(draftJson)) : null; return d ? draftViewOf(d, t('amxdbview.query')) : undefined }, [draftJson]) // eslint-disable-line react-hooks/exhaustive-deps
  // 顺手打开的那条记录只认一次:从参数里拿掉,重启还原布局时不再弹出来
  const [openRowId, setOpenRowId] = useState<string | null>(null)
  const row = typeof leaf.params.row === 'string' ? leaf.params.row : ''
  useEffect(() => { if (row && !inCard) { setOpenRowId(row); leaf.setParams({ ...leaf.params, row: undefined }) } }, [row, inCard]) // eslint-disable-line react-hooks/exhaustive-deps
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
  // 和笔记同一个入口、同一张卡;仪表盘卡片里不放(分不清分享的是仪表盘还是表)
  const sharable = useCanShare()
  const canShare = sharable && !inCard && /\.db$/i.test(dbPath)
  const [share, setShare] = useState<{ x: number; y: number; viewId: string; tab?: 'publish' } | null>(null)
  // navigateLeaf 会把标题重置为 displayName,挂载/参数/名称变化后设回 db 名(WsFileView 同款)。
  useEffect(() => {
    if (dbPath) leaf.setTitle(name || dbBase(dbPath))
  }, [dbPath, name]) // eslint-disable-line react-hooks/exhaustive-deps
  if (wrongTable) return <LostSource path={dbPath} table={typeof leaf.params.requiredTable === 'string' ? leaf.params.requiredTable : undefined} card={!!inCard} />
  // 条件读不懂时不能退成普通的表:那样改筛选、拖列宽都会写进文件
  if (draftJson && !draftView) return <div className="amx-db amx-db-state" role="alert">{t('amxdbview.badDraft')}</div>
  if (!dbPath) return <div className="amx-db amx-db-state">{t('amxdbview.noFile')}</div>
  return (
    /* 编辑器同款契约域(.am-app+bridge 取色,镜像 mode/flat),外层滚动由 .amx-dbview 管 */
    <div className="am-app tangu-lovable amx-pane amx-dbview" data-mode={mode}>
      <DatabaseEmbed
        target={dbPath}
        pagePath={dbPath}
        initialView={viewName}
        draftView={draftView}
        openRowId={openRowId}
        onRowOpened={() => setOpenRowId(null)}
        // 全量传参:仪表盘卡(ViewCard.setParams)是整份替换,漏了 dbPath 卡就废;
        // 独立 tab(Dockview)是合并,view: undefined 恰好把键清掉(布局序列化时被丢弃)。
        onViewChange={(name) => leaf.setParams({ ...leaf.params, view: name ?? undefined })}
        viewActions={canShare ? (view) => (
          <button className="amx-db-iconbtn" title={t('amxdbview.share')} aria-label={t('amxdbview.share')} data-db-share
            onClick={(e) => {
              e.stopPropagation()
              const r = e.currentTarget.getBoundingClientRect()
              setShare({ x: r.right, y: r.bottom, viewId: view.id })
            }}><Share2 size={15} /></button>
        ) : undefined}
        onPublishView={canShare ? (e, view) => {
          e.stopPropagation()
          const r = e.currentTarget.getBoundingClientRect()
          setShare({ x: r.right, y: r.bottom, viewId: view.id, tab: 'publish' })
        } : undefined}
      />
      {canShare && share && <ShareCard path={dbPath} anchor={share} viewId={share.viewId} initialTab={share.tab} onClose={() => setShare(null)} />}
    </div>
  )
}
