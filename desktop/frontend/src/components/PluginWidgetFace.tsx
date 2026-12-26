/**
 * 插件自绘组件在固定处(卡片区 / 仪表盘 / 主页)的卡身(ctx.registerWidget;小组件进聊天方案 C 第一步)。
 * 摆放存的是引用键(组件 id + 参数,shared/amadeus/componentRef.ts),这里按键找此刻的注册、交给插件画。
 *
 * 三种占位分开(读不到 ≠ 删了):
 *  - 插件没在运行(没装、停用、重载中、还没激活):留着位置,启用后自己回来 —— 绝不因此清掉摆放;
 *  - 原内容已删除:只有插件自己读到「没了」(ctx.markDeleted)才算,给「从这里拿掉」;
 *  - 没画出来:mount 抛错。
 * 两张脸(2026-12-19+):自绘(mount)和数据(data),按 pickWidgetFace 选 —— 仪表盘 / 主页的 sm 和手机上先用数据脸,别处先用自绘脸。
 */
import { motionSurface } from '@amadeus/plugins/pluginMotion'
import React, { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { parseComponentKey } from '@amadeus-shared/componentRef'
import { registerMessages, useI18n } from '../i18n'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import { pluginDisplayName } from '../amadeus/plugins/display'
import { drawsOwnHead, findWidget, mountContext, pinnedStateHandle, useWidgetDeleted, clearWidgetDeleted, widgetTitle, type WidgetSize } from '../amadeus/plugins/widgetFaces'
import { clampTier, findListWidget, invalidatePluginWidget, tierOfSize } from '../amadeus/plugins/pluginWidgets'
import { isPhoneHost, pickWidgetFace } from '../amadeus/plugins/widgetData'
import { WidgetDataFace } from './WidgetDataFace'
import { widgetTiers } from '@amadeus-shared/ipc'
import type { WidgetSurface } from '../amadeus/plugins/types'

// 插件 manifest 的列表卡(参数为空的引用键、同 id 没有自绘组件时):只在仪表盘上出现,按需拉列表卡那一套
const PluginListBody = lazy(() => import('../views/PluginListCard').then((m) => ({ default: m.PluginListBody })))

registerMessages({
  'widget.plugin.offTitle': { zh: '这张组件的插件没在运行', en: "This widget's plugin isn't running" },
  'widget.plugin.offBody': { zh: '启用「{name}」后会重新显示，这里的摆放不会丢。', en: 'Turn on {name} and it shows again. It keeps its place.' },
  'widget.plugin.goneTitle': { zh: '原内容已删除', en: 'The original was deleted' },
  'widget.plugin.goneBody': { zh: '这张卡指向的内容已经不在了。', en: 'What this card points to is gone.' },
  'widget.plugin.failed': { zh: '这张组件没画出来', en: "This widget couldn't be drawn" },
  'widget.plugin.deleted': { zh: '已删除', en: 'Deleted' },
  'widget.plugin.removeHere': { zh: '从这里拿掉', en: 'Remove from here' },
  'widget.plugin.reread': { zh: '再读一次', en: 'Check again' },
})

function Placeholder({ title, body, onRemove, onReread }: { title: string; body?: string; onRemove?: () => void; onReread?: () => void }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="wgt-ph" data-widget-placeholder="">
      <b>{title}</b>{body && <span>{body}</span>}
      {(onRemove || onReread) && (
        <span className="wgt-ph-acts">
          {onReread && <button type="button" className="wgt-btn" data-act="widget-reread" onClick={onReread}>{t('widget.plugin.reread')}</button>}
          {onRemove && <button type="button" className="wgt-btn wgt-solid" onClick={onRemove}>{t('widget.plugin.removeHere')}</button>}
        </span>
      )}
    </div>
  )
}

/** 组件键 → 名字与插件名(卡头用);插件没在运行时名字是空串,owner 是插件名(没装就是插件 id)。 */
export function usePluginWidgetTitle(id: string): { title: string; owner: string } {
  const { locale } = useI18n()
  const ref = parseComponentKey(id)
  const reg = usePluginStore((s) => (ref ? findWidget(s.widgetFaces, ref.pluginId, ref.widgetId) : undefined))
  const plugin = usePluginStore((s) => (ref ? s.plugins.find((p) => p.id === ref.pluginId) : undefined))
  const list = usePluginStore((s) => findListWidget(s.plugins, ref)?.spec)
  if (!ref) return { title: '', owner: '' }
  const owner = plugin ? pluginDisplayName(plugin, locale) : ref.pluginId
  // 插件没在运行时没有组件名:用插件名顶上,卡头 / 可访问名不留空
  const listTitle = list ? (locale === 'en' && list.titleEn ? list.titleEn : list.title) : ''
  return { title: reg ? widgetTitle(reg.item, locale, drawsOwnHead(ref.pluginId, ref.widgetId) ? ref.params : undefined) : listTitle || owner, owner }
}

export function PluginWidgetFace({ id, surface, size = 'auto', onRemove }: { id: string; surface: WidgetSurface; size?: WidgetSize | 'auto'; onRemove?: () => void }): React.JSX.Element {
  const { t } = useI18n()
  const ref = parseComponentKey(id)
  const reg = usePluginStore((s) => (ref ? findWidget(s.widgetFaces, ref.pluginId, ref.widgetId) : undefined))
  const blocked = usePluginStore((s) => !!(ref && s.plugins.find((p) => p.id === ref.pluginId)?.blocked))
  const { owner } = usePluginWidgetTitle(id)
  // 仪表盘上参数为空的键先认 manifest 列表卡(同 id 的自绘组件让开);别处(卡片区、聊天、经典主页)只认自绘组件
  const list = usePluginStore((s) => (surface === 'dashboard' ? findListWidget(s.plugins, ref)?.spec : undefined))
  const item = reg && !blocked && !list ? reg.item : undefined
  // 「已删除」只认这一份注册报的:插件重载(换了注册)后重新读、重新判
  const deleted = useWidgetDeleted((s) => !!item && s.keys[id] === item)
  const face = item ? pickWidgetFace({ hasMount: typeof item.mount === 'function', hasData: typeof item.data === 'function', surface, size, phone: isPhoneHost() }) : 'none'
  const host = useRef<HTMLDivElement>(null)
  // 记的是「哪一份注册、哪组参数、多大挂失败了」:换了注册 / 键 / 尺寸就再试
  const attempt = `${id}\u0000${surface}\u0000${size}`
  const [failedAt, setFailedAt] = useState<{ item: unknown; attempt: string } | null>(null)
  const failed = !!item && failedAt?.item === item && failedAt.attempt === attempt
  useEffect(() => {
    const el = host.current
    if (!el || !item || !ref || deleted || face !== 'mount' || !item.mount) return
    el.textContent = ''
    let cleanup: (() => void) | void
    const mc = mountContext({ key: id, item, params: ref.params, surface, size, state: pinnedStateHandle(id, surface) })
    try {
      motionSurface(el)
      cleanup = item.mount(el, mc.ctx)
    } catch (e) {
      console.error(`[plugin:${ref.pluginId}] 组件 ${ref.widgetId} 挂载失败(${surface})`, e)
      mc.dispose()
      setFailedAt({ item, attempt })
    }
    return () => {
      mc.dispose() // 卸了之后迟到的 markDeleted 不算
      try { cleanup?.() } catch (e) { console.warn(`[plugin:${ref.pluginId}] 组件 ${ref.widgetId} 清理失败`, e) }
      el.textContent = ''
    }
  }, [item, id, surface, size, deleted, failed, face]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!ref) return <Placeholder title={t('widget.plugin.failed')} onRemove={onRemove} />
  if (list) {
    const tier = clampTier(tierOfSize(size), widgetTiers(list))
    return (
      <div className="wgt-plugin-list" data-widget-id={id} data-widget-surface={surface} data-widget-tier={tier}>
        <Suspense fallback={null}><PluginListBody pluginId={ref.pluginId} widgetId={ref.widgetId} tier={tier} surface="dashboard" /></Suspense>
      </div>
    )
  }
  if (!item) return <Placeholder title={t('widget.plugin.offTitle')} body={t('widget.plugin.offBody', { name: owner })} onRemove={onRemove} />
  // 「已删除」是插件读到的;读失败被误报、或原件从回收站回来了 → 再读一次(清掉标记重挂,插件重读再报)
  if (deleted) return <Placeholder title={t('widget.plugin.goneTitle')} body={t('widget.plugin.goneBody')} onRemove={onRemove} onReread={() => { invalidatePluginWidget(ref.pluginId, ref.widgetId); clearWidgetDeleted(id) }} />
  if (face === 'data') {
    return (
      <div className="wgt-host wgt-plugin" data-widget-id={id} data-widget-surface={surface}>
        <WidgetDataFace pluginId={ref.pluginId} widgetId={ref.widgetId} params={ref.params} tier={tierOfSize(size)} surface={surface} widgetKey={id} item={item} />
      </div>
    )
  }
  if (failed || face === 'none') return <Placeholder title={t('widget.plugin.failed')} onRemove={onRemove} />
  return <div ref={host} className="wgt-host wgt-plugin" data-widget-id={id} data-widget-surface={surface} />
}
