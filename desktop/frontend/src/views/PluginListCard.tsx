/** 列表卡(主页与仪表盘共用):内置卡与插件 manifest `widgets` 的列表卡同一套样子(方案 A 的「今天 / 待办 / 最近笔记」)。
 *  插件列表卡的数据经 `ctx.widgets.provide` 拿(pluginWidgets.ts);2026-12-19 起按小 / 中 / 大三档取数和截行:
 *  没在 manifest 写 `sizes` 的老插件由宿主按档截(tierList),写了的原样画。经典主页这一轮不分档(照旧整份画、卡里内滚)。
 *  从 homeWidgetKinds 拆出来:仪表盘(PluginWidgetFace)画插件列表卡时不用把主页的卡种都拉进来。 */
import { Fragment } from 'react'
import { Check } from 'lucide-react'
import { launchSpace } from '../objects/space'
import { registerMessages, useI18n } from '../i18n'
import { pluginWanted, usePluginStore } from '../amadeus/plugins/pluginStore'
import { pluginDisplayName } from '../amadeus/plugins/display'
import { tierList, usePluginWidgetData, type WidgetListRow } from '../amadeus/plugins/pluginWidgets'
import type { WidgetTier } from '@amadeus-shared/ipc'
import { ManifestDataFace, openWidgetUrl } from '../components/WidgetDataFace'
import './homeList.css'

registerMessages({
  'home.w.off': { zh: '{name} 已停用', en: '{name} is turned off' },
  'home.w.turnOn': { zh: '启用', en: 'Turn on' },
  'home.w.failed': { zh: '暂时读不到', en: "Couldn't load right now" },
  'home.w.empty': { zh: '暂时没有内容', en: 'Nothing here yet' },
  'home.w.missing': { zh: '来自插件 {name}。装上或更新它之后这张卡就回来；平时不显示。', en: 'From the {name} plugin. It comes back once the plugin is installed or updated. Hidden until then.' },
  'home.w.more': { zh: '还有 {n} 条', en: '{n} more' },
})

/** 列表卡的一行。 */
export interface HomeListRow extends Omit<WidgetListRow, 'id' | 'title'> {
  key: string
  title: React.ReactNode
  /** 左边的小图标 / 头像(没有 time、没有 done 时画)。 */
  lead?: React.ReactNode
  onClick?: () => void
}

/** hero = 第一行放大(小档);groups = false 时不画分组小标题(小 / 中档地方不够)。 */
export function HomeList({ rows, footer, empty, hero, groups = true }: { rows: HomeListRow[]; footer?: React.ReactNode; empty: string; hero?: boolean; groups?: boolean }): React.JSX.Element {
  if (!rows.length) return <div className="hp-wl-empty">{empty}</div>
  let group: string | undefined
  return (
    <div className="hp-wl">
      {rows.map((r, i) => {
        const head = groups && r.group && r.group !== group ? r.group : null
        group = r.group
        const lead = r.done !== undefined
          ? <span className={`hp-wl-box${r.done ? ' on' : ''}`} aria-hidden>{r.done && <Check size={10} strokeWidth={3} />}</span>
          : r.time !== undefined ? <i className={`hp-wl-dot${r.now ? ' on' : ''}`} aria-hidden /> : r.lead
        const big = hero && i === 0
        return (
          <Fragment key={r.key}>
            {head && <div className="hp-wl-group">{head}</div>}
            <button type="button" className={`hp-wl-row${r.done ? ' done' : ''}${r.now ? ' now' : ''}${big ? ' hero' : ''}`} onClick={r.onClick} disabled={!r.onClick}>
              {big
                ? <>
                    {(lead || r.time !== undefined) && <span className="hp-wl-hero-top">{lead && <span className="hp-wl-lead">{lead}</span>}{r.time !== undefined && <span className="hp-wl-time">{r.time}</span>}</span>}
                    <span className="hp-wl-title">{r.title}</span>
                    {r.meta && <span className="hp-wl-meta" data-tone={r.tone}>{r.meta}</span>}
                  </>
                : <>
                    {lead && <span className="hp-wl-lead">{lead}</span>}
                    {r.time !== undefined && <span className="hp-wl-time">{r.time}</span>}
                    <span className="hp-wl-title">{r.title}</span>
                    {r.meta && <span className="hp-wl-meta" data-tone={r.tone}>{r.meta}</span>}
                  </>}
            </button>
          </Fragment>
        )
      })}
      {footer && <div className="hp-wl-foot">{footer}</div>}
    </div>
  )
}

/** 插件 manifest 列表卡的卡身。tier 不给 = 经典主页:按中档取数,不截、不放大(照 12-19 之前的样子)。 */
export function PluginListBody({ pluginId, widgetId, tier, surface }: { pluginId: string; widgetId: string; tier?: WidgetTier; surface: 'home' | 'dashboard' }): React.JSX.Element {
  const plugin = usePluginStore((s) => s.plugins.find((p) => p.id === pluginId))
  const wanted = usePluginStore((s) => (plugin ? pluginWanted(plugin, s.disabledIds) : false))
  const spec = plugin?.widgets?.find((w) => w.id === widgetId)
  // 版式不是 list(2026-12-19+):同一份 provide,按数据脸画(ListBody 只管列表)
  if (spec && spec.layout !== 'list' && plugin && !plugin.blocked && wanted) {
    return <ManifestDataFace pluginId={pluginId} widgetId={widgetId} layout={spec.layout} tier={tier ?? 'm'} surface={surface} onOpen={spec.space ? () => launchSpace(spec.space!) : undefined} />
  }
  return <ListBody pluginId={pluginId} widgetId={widgetId} tier={tier} surface={surface} />
}

function ListBody({ pluginId, widgetId, tier, surface }: { pluginId: string; widgetId: string; tier?: WidgetTier; surface: 'home' | 'dashboard' }): React.JSX.Element {
  const { t, locale } = useI18n()
  const plugin = usePluginStore((s) => s.plugins.find((p) => p.id === pluginId))
  const wanted = usePluginStore((s) => (plugin ? pluginWanted(plugin, s.disabledIds) : false))
  const active = usePluginStore((s) => s.activeIds.includes(pluginId))
  const data = usePluginWidgetData(pluginId, widgetId, { size: tier ?? 'm', surface })
  const spec = plugin?.widgets?.find((w) => w.id === widgetId)
  if (!plugin || !spec || plugin.blocked) return <div className="hp-wl-empty">{t('home.w.missing', { name: plugin ? pluginDisplayName(plugin, locale) : pluginId })}</div>
  if (!wanted) {
    return (
      <div className="hp-wl-empty">
        {t('home.w.off', { name: pluginDisplayName(plugin, locale) })}
        {!plugin.locked && <button type="button" className="hp-wbtn" onClick={() => usePluginStore.getState().enable(pluginId)}>{t('home.w.turnOn')}</button>}
      </div>
    )
  }
  // 插件还在装载 / 这次还没拿到:灰底占着高度,不闪「没有内容」
  if (data.status === 'none' ? !active : data.status === 'loading' && !data.list) return <div className="hp-wl-loading" aria-busy="true" />
  // 读失败:手里没有上一份、或上一份是空的,都写「读不到」(不把失败画成「暂时没有内容」)
  if (data.status === 'error' && (!data.list || !data.list.rows.length)) return <div className="hp-wl-empty" title={data.error}>{t('home.w.failed')}</div>
  const list = data.status === 'none' ? { rows: [] } : data.list ?? { rows: [] }
  const go = spec.space ? () => launchSpace(spec.space!) : undefined
  const empty = list.empty ?? t('home.w.empty')
  // 行带 forsion:// 的 url(2026-12-19+)就点行去那里,打不开再走卡的 Space
  const rowsOf = (rows: WidgetListRow[]): HomeListRow[] => rows.map((r) => ({ ...r, key: r.id, onClick: r.url ? () => { void openWidgetUrl(r.url!).then((ok) => { if (!ok) go?.() }) } : go }))
  if (!tier) return <HomeList rows={rowsOf(list.rows)} footer={list.footer} empty={empty} />
  const shaped = tierList(list, tier, !!spec.sizes?.length)
  const footer = shaped.footer ?? (shaped.more > 0 ? t('home.w.more', { n: shaped.more }) : undefined)
  return <HomeList rows={rowsOf(shaped.rows)} footer={footer} empty={empty} hero={shaped.hero} groups={shaped.groups} />
}
