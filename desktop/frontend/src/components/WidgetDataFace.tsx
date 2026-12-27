/**
 * 小组件数据脸的画法(小组件进聊天方案 C 第二步):插件交 JSON(amadeus/plugins/widgetData.ts 收紧),这里按版式 × 三档画。
 * list 复用列表卡(HomeList + tierList);stat / progress / item 按方案页版式表画。文字全是纯文本(不解析 Markdown);
 * 点卡 / 点行走 url(forsion://,经现有 deep link 打开),没有 url 走调用方给的缺省去处。
 *
 * 状态:还在拿 = 灰底占位;读失败 = 有上一份就照画、底下一行「暂时读不到」,没有就只写「暂时读不到」(不当成空);
 * 版式不认识 = 「更新 Forsion 后显示」;`{ deleted: true }` = 交给调用方的「已删除」(等同 markDeleted)。
 */
import React, { useEffect, useState } from 'react'
import { registerMessages, useI18n } from '../i18n'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import { isElectronHost } from '../amadeus/unified/writeSafety'
import { pluginAssetUrl } from '../../../shared/pluginAssetPath'
import { tierList, type WidgetListRow } from '../amadeus/plugins/pluginWidgets'
import { progressRatio, useManifestWidgetData, useWidgetData, type NormalizedWidgetData, type WidgetDataState } from '../amadeus/plugins/widgetData'
import { clearWidgetDeleted, markWidgetDeleted, useWidgetDeleted } from '../amadeus/plugins/widgetFaces'
import type { WidgetContribution, WidgetSurface } from '../amadeus/plugins/types'
import type { PluginWidgetLayout, WidgetTier } from '@amadeus-shared/ipc'
import { HomeList, type HomeListRow } from '../views/PluginListCard'
import './WidgetDataFace.css'
import '../views/homeList.css'

// 「暂时读不到」「还有 N 条」「暂时没有内容」沿用列表卡的 home.w.*(PluginListCard 里注册)
registerMessages({
  'widget.data.update': { zh: '更新 Forsion 后显示', en: 'Update Forsion to show this' },
  'widget.data.deleted': { zh: '原内容已删除', en: 'The original was deleted' },
})

/** 打开 forsion:// 链接(和插件 ctx.openLink 同一条路);打不开返回 false。 */
export async function openWidgetUrl(url: string): Promise<boolean> {
  const [{ parseDeepLink }, { resolveDeepLink }] = await Promise.all([import('../deepLinkPlan'), import('../deepLinkInstall')])
  const intent = parseDeepLink(url)
  return intent ? resolveDeepLink(intent).catch(() => false) : false
}

const RING_R = 26
function Ring({ ratio }: { ratio: number }): React.JSX.Element {
  const c = 2 * Math.PI * RING_R
  return (
    <svg viewBox="0 0 64 64" aria-hidden>
      <circle className="trk" cx="32" cy="32" r={RING_R} fill="none" strokeWidth="5" />
      {ratio > 0 && <circle className="val" cx="32" cy="32" r={RING_R} fill="none" strokeWidth="5" strokeLinecap="round" strokeDasharray={`${c * ratio} ${c}`} transform="rotate(-90 32 32)" />}
    </svg>
  )
}
const fmt = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1))

/** 画一份已收紧的数据(不碰取数)。thumbUrl 把缩略图换成能放进 <img> 的地址(包内相对路径换不了 = 不画)。 */
export function DataFaceBody({ face, tier, onOpen, hasDefault = false, thumbUrl, listDeclared = false }: {
  face: Exclude<NormalizedWidgetData, { layout: 'deleted' }>; tier: WidgetTier; onOpen?: (url?: string) => void
  /** 没有 url 时也有缺省去处(manifest 卡的 Space);没有 = 不给 url 就不能点、不显示手型。 */
  hasDefault?: boolean
  thumbUrl?: (rel: string) => string | null; listDeclared?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  if (face.layout === 'unsupported') return <div className="dface dface-note" data-face="unsupported">{t('widget.data.update')}</div>
  const url = 'url' in face ? face.url : undefined
  const click = onOpen && (url || hasDefault)
    ? { 'data-clickable': '', role: 'button', tabIndex: 0, onClick: () => onOpen(url), onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(url) } } }
    : {}
  if (face.layout === 'list') {
    const shaped = tierList(face.list, tier, listDeclared)
    const rows: HomeListRow[] = shaped.rows.map((r: WidgetListRow) => ({ ...r, key: r.id, ...(onOpen && (r.url || url || hasDefault) ? { onClick: () => onOpen(r.url ?? url) } : {}) }))
    const footer = shaped.footer ?? (shaped.more > 0 ? t('home.w.more', { n: shaped.more }) : undefined)
    return <div className="dface wgt-plugin-list" data-face="list"><HomeList rows={rows} footer={footer} empty={face.list.empty ?? t('home.w.empty')} hero={shaped.hero} groups={shaped.groups} /></div>
  }
  if (face.layout === 'stat') {
    return (
      <div className="dface dface-stat" data-face="stat" data-tier={tier} {...click}>
        <div className="dface-stat-value"><span className="dface-num">{face.value}</span>{face.unit && <span className="dface-stat-unit">{face.unit}</span>}</div>
        <div className="dface-stat-label">{face.label}</div>
        {tier !== 's' && face.delta && <div className="dface-stat-delta dface-num" data-tone={face.tone}>{face.delta}</div>}
      </div>
    )
  }
  if (face.layout === 'progress') {
    const ratio = progressRatio(face.done, face.total)
    if (tier === 's') {
      return (
        <div className="dface dface-ring" data-face="progress" data-tier={tier} {...click} title={face.label}>
          <Ring ratio={ratio} /><span className="dface-ring-mid dface-num">{Math.round(ratio * 100)}%</span>
        </div>
      )
    }
    return (
      <div className="dface dface-prog" data-face="progress" data-tier={tier} {...click}>
        <div className="dface-prog-top"><span className="dface-prog-label">{face.label}</span><span className="dface-prog-count dface-num">{fmt(face.done)} / {fmt(face.total)}</span></div>
        <div className="dface-bar"><i style={{ width: `${ratio * 100}%` }} /></div>
        {tier === 'l' && face.meta && <div className="dface-prog-sub">{face.meta}</div>}
      </div>
    )
  }
  // item
  const src = [face.source, face.time].filter(Boolean).join(' · ')
  if (tier === 's') {
    return (
      <div className="dface dface-item-sm" data-face="item" data-tier={tier} {...click}>
        <div className="dface-item-title">{face.title}</div>
        {src && <div className="dface-src">{src}</div>}
      </div>
    )
  }
  const thumb = face.thumb ? ('data' in face.thumb ? face.thumb.data : thumbUrl?.(face.thumb.asset) ?? null) : null
  const img = thumb ? <img className="dface-thumb" src={thumb} alt="" draggable={false} /> : null
  if (tier === 'l') {
    return (
      <div className="dface dface-item-l" data-face="item" data-tier={tier} {...click}>
        {img}
        <div className="dface-item-title">{face.title}</div>
        {face.text && <div className="dface-item-sum">{face.text}</div>}
        {src && <div className="dface-src">{src}</div>}
      </div>
    )
  }
  return (
    <div className="dface dface-item" data-face="item" data-tier={tier} {...click}>
      {img}
      <div className="dface-item-main">
        <div className="dface-item-title">{face.title}</div>
        {face.text && <div className="dface-item-sum">{face.text}</div>}
        {src && <div className="dface-src">{src}</div>}
      </div>
    </div>
  )
}

/** 一份取数状态 → 画面。onDeleted:拿到 `{ deleted: true }` 时调一次;failedFallback:读失败且手里没有上一份时画它(聊天里 = 通用记录)。 */
function DataFaceState({ state, tier, pluginId, onOpen, hasDefault, onDeleted, onAlive, failedFallback, listDeclared, noneFallback }: {
  state: WidgetDataState; tier: WidgetTier; pluginId: string; onOpen?: (url?: string) => void; hasDefault?: boolean; onDeleted?: () => void
  /** 读成功、且不是 deleted:原件回来了(从回收站恢复等),清掉「已删除」。 */
  onAlive?: () => void
  failedFallback?: React.ReactNode; listDeclared?: boolean
  /** 没有取数函数(status = none)时画它;不给 = 当作还在装载。 */
  noneFallback?: React.ReactNode
}): React.JSX.Element {
  const { t } = useI18n()
  const plugin = usePluginStore((s) => s.plugins.find((p) => p.id === pluginId))
  const face = state.status === 'none' ? undefined : state.face
  const deleted = face?.layout === 'deleted'
  const alive = state.status === 'ok' && !!face && !deleted
  useEffect(() => { if (deleted) onDeleted?.() }, [deleted, face]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (alive) onAlive?.() }, [alive, face]) // eslint-disable-line react-hooks/exhaustive-deps
  if (state.status === 'error' && !face) {
    if (failedFallback !== undefined) return <>{failedFallback}</>
    return <div className="dface dface-note" data-face="failed" title={state.error}>{t('home.w.failed')}</div>
  }
  if (state.status === 'none' && noneFallback !== undefined) return <>{noneFallback}</>
  if (!face) return <div className="dface dface-loading" data-face="loading"><div className="hp-wl-loading" aria-busy="true" /></div>
  if (face.layout === 'deleted') return <div className="dface dface-note" data-face="deleted">{t('widget.data.deleted')}</div>
  const thumbUrl = (rel: string): string | null => (isElectronHost() ? pluginAssetUrl(plugin, rel) : null)
  return (
    <div className="dface" data-face-state={state.status}>
      <DataFaceBody face={face} tier={tier} onOpen={onOpen} hasDefault={hasDefault} thumbUrl={thumbUrl} listDeclared={listDeclared} />
      {state.status === 'error' && <div className="dface-stale" data-face-stale="" title={state.error}>{t('home.w.failed')}</div>}
    </div>
  )
}

/** 打开:有 url 先走 url,打不开 / 没有再走缺省去处。 */
const opener = (fallback?: () => void) => (url?: string): void => {
  if (!url) { fallback?.(); return }
  void openWidgetUrl(url).then((ok) => { if (!ok) fallback?.() })
}

/** 组件(ctx.registerWidget)的数据脸。widgetKey + item 用来报「已删除」(同 markDeleted)。 */
export function WidgetDataFace({ pluginId, widgetId, params, tier, surface, widgetKey, item, failedFallback, onOpen }: {
  pluginId: string; widgetId: string; params: Readonly<Record<string, unknown>>; tier: WidgetTier; surface: WidgetSurface
  widgetKey: string; item: WidgetContribution; failedFallback?: React.ReactNode; onOpen?: () => void
}): React.JSX.Element {
  const state = useWidgetData(pluginId, widgetId, { params, size: tier, surface })
  return (
    <div className="wgt-data-face" data-widget-face="data" data-widget-tier={tier}>
      <DataFaceState state={state} tier={tier} pluginId={pluginId} onOpen={opener(onOpen)} hasDefault={!!onOpen} onDeleted={() => markWidgetDeleted(widgetKey, item)}
        onAlive={() => { if (useWidgetDeleted.getState().keys[widgetKey] === item) clearWidgetDeleted(widgetKey) }} failedFallback={failedFallback} />
    </div>
  )
}

/** manifest 非 list 卡等插件 provide 的最长时间。 */
export const MANIFEST_PROVIDE_WAIT_MS = 10_000

/** manifest 卡(layout 不是 list)的卡身:数据同一份 provide。 */
export function ManifestDataFace({ pluginId, widgetId, layout, tier, surface, onOpen }: {
  pluginId: string; widgetId: string; layout: PluginWidgetLayout; tier: WidgetTier; surface: 'home' | 'dashboard'; onOpen?: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const state = useManifestWidgetData(pluginId, widgetId, layout, { size: tier, surface })
  const active = usePluginStore((s) => s.activeIds.includes(pluginId))
  // 插件没 provide:激活完了还没有,或等了 MANIFEST_PROVIDE_WAIT_MS 还没有,就画列表卡没 provide 时那种「暂时没有内容」,不一直转圈
  const [waited, setWaited] = useState(false)
  const none = state.status === 'none'
  useEffect(() => {
    if (!none) { setWaited(false); return }
    const id = setTimeout(() => setWaited(true), MANIFEST_PROVIDE_WAIT_MS)
    return () => clearTimeout(id)
  }, [none])
  const noneFallback = none && (active || waited) ? <div className="dface dface-note" data-face="none">{t('home.w.empty')}</div> : undefined
  return (
    <div className="wgt-data-face" data-widget-face="data" data-widget-tier={tier}>
      <DataFaceState state={state} tier={tier} pluginId={pluginId} onOpen={opener(onOpen)} hasDefault={!!onOpen} noneFallback={noneFallback} />
    </div>
  )
}
