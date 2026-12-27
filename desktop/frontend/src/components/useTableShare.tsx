/** 多维表的「共享 / 发布」入口:工具栏那颗按钮、问卷编辑页的「发布」,和它们打开的分享卡。单独打开的表和笔记里嵌的表共用。 */
import { Suspense, useContext, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { Share2 } from 'lucide-react'
import type { DbView } from '@amadeus-shared/db/schema'
import { amadeus } from '@amadeus/api'
import { usePageStore } from '@amadeus/store/pageStore'
import { vaultKindOf } from '@amadeus/store/vaultKind'
import { InDashboardCard } from '@amadeus/plugins/databaseCore'
import { registerMessages, useI18n } from '../i18n'
import { useCanShare } from '../stores/shareTarget'
import { foreignVaultOwner, useSharedVault } from '../stores/sharedVaultStore'
import { useVisualTheme } from '../stores/themeStore'
import { lazyRetry } from '../lazyRetry'

// 点开才加载:分享卡会引到同步设置,而同步设置又引回编辑器,静态引入会成环
const ShareCard = lazyRetry(() => import('./ShareCard').then((m) => ({ default: m.ShareCard })))

registerMessages({
  'tableshare.page': { zh: '共享 / 发布', en: 'Share / publish' },
  'tableshare.embed': { zh: '共享 / 发布这张表', en: 'Share or publish this database' },
})

export interface TableShare {
  viewActions?: (view: DbView) => ReactNode
  onPublishView?: (e: ReactMouseEvent, view: DbView) => void
  card: ReactNode
}

const stop = (e: SyntheticEvent): void => e.stopPropagation()

/** path 必须是解析好的库内完整路径;给空串 = 这里不给入口。
 *  identity:dbStore 条目的编号(不是表自己的 tableId),改名和移动不变。嵌入改指另一张表时编号会变,开着的卡随之收起,不会换成另一张表接着分享。
 *  单独打开的表路径由标签参数定,不用传。
 *  embedded:表在笔记里,提示文字写明分享的是这张表,不是所在的笔记。 */
export function useTableShare(path: string, { identity, embedded }: { identity?: string; embedded?: boolean } = {}): TableShare {
  const { t } = useI18n()
  const mode = useVisualTheme((s) => s.mode)
  // 只有库的主人能分享。useCanShare 认得在线打开的共享库,网页切到对方的库、桌面的共享镜像在这里排除
  const foreign = useSharedVault((s) => foreignVaultOwner(s) !== null)
  const others = usePageStore((s) => vaultKindOf(s) === 'shared' || (!s.onlineVault && foreign))
  const sharable = useCanShare() && !others
  // 仪表盘卡片里不放:分不清分享的是仪表盘还是表
  const inCard = useContext(InDashboardCard)
  const can = sharable && !inCard && !amadeus.hostCaps?.dbViewRefs && /\.db$/i.test(path) && !path.includes('://')
  const [open, setOpen] = useState<{ x: number; y: number; viewId: string; tab?: 'publish'; identity?: string } | null>(null)
  const back = useRef<Element | null>(null)
  if (!can) return { card: null }

  const show = (e: ReactMouseEvent, view: DbView, tab?: 'publish'): void => {
    e.stopPropagation()
    const r = e.currentTarget.getBoundingClientRect()
    back.current = document.activeElement
    setOpen({ x: r.right, y: r.bottom, viewId: view.id, tab, identity })
  }
  const close = (): void => {
    setOpen(null)
    // 焦点还给打开前的地方:编辑器原来的选区跟着回来
    if (back.current instanceof HTMLElement && back.current !== document.body && back.current.isConnected) back.current.focus({ preventScroll: true })
    back.current = null
  }
  const label = t(embedded ? 'tableshare.embed' : 'tableshare.page')
  return {
    viewActions: (view) => (
      <button className="amx-db-iconbtn" title={label} aria-label={label} data-db-share
        onMouseDown={(e) => {
          e.stopPropagation() // 不让外层编辑器把这一下当成点正文,挪走选区或选中整块
          // 焦点在外层编辑器上就留在那里;在格子里则照常失焦,正在改的内容先存下
          if (document.activeElement?.contains(e.currentTarget)) e.preventDefault()
        }}
        onClick={(e) => show(e, view)}><Share2 size={15} /></button>
    ),
    onPublishView: (e, view) => show(e, view, 'publish'),
    // 挂到 body:笔记的滚动容器、缩放的画布都不会裁到它;React 事件会沿组件树冒泡,在这里截住,不惊动嵌入块的拖动和右键
    card: open && open.identity === identity ? createPortal(
      <div className="am-app tangu-lovable" data-mode={mode} style={{ display: 'contents' }}
        onMouseDown={stop} onPointerDown={stop} onClick={stop} onDoubleClick={stop} onContextMenu={stop} onKeyDown={stop}>
        <Suspense fallback={null}><ShareCard path={path} anchor={open} viewId={open.viewId} initialTab={open.tab} onClose={close} /></Suspense>
      </div>, document.body) : null,
  }
}
