// 多维表卡(core-database-views 的 `table` 组件)的台架:真 PluginToolCard / WidgetHost / DbCard / dbStore,桥是内存里的一个库。
// 查询工具还没接过来,参数在这里写死。?state= 选状态,?view= 先切到哪个视图,?w= 卡片宽,?ui=mobile 手机,?dark ?skin= ?en ?web ?shared。
// ?widget=ok|col|gone|elsewhere:网页 / 手机的聊天里那张连着表的小组件(components/WidgetTable),问不到引擎,凭工具结果里的连接自己读表。
// window.__dbcard:files(库里的文本)、dbs(表)、writes(每次写表)、opened(打开原表的去向)、showPins(按引用画出固定处的那份)、failWrites(写表失败)。
import './harnessBridge'
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import './styles/base.css'
import './theme/skins.css'
import './theme/themes/genesis-2/theme.css'
import './amadeus-host.css'
import './views/chat2/chat2.css'
import './components/IntelligentAppCard.css'
import './i18n.generated'
import { LocaleProvider, setLocaleGlobal } from './i18n'
import { applyTheme } from './theme/loader'
import { UI_MODE } from '@lcl/engine'
import type { DbFile, DbView } from '@amadeus-shared/db/schema'
import { componentKey } from '@amadeus-shared/componentRef'
import type { DbCardParams } from './amadeus/blocks/database/dbCardParams'

const q = new URLSearchParams(location.search)
const state = q.get('state') ?? 'query'
const dark = q.has('dark')

const CATS = ['餐饮', '咖啡', '交通', '购物', '居家', '娱乐']
const D: [string, number, string, number][] = [
  ['和林夏吃火锅', 268, '餐饮', 24], ['打车回家', 41, '交通', 24], ['星巴克 冰美式', 32, '餐饮', 23], ['盒马 买菜', 126.5, '居家', 23], ['午饭 轻食', 35, '餐饮', 22], ['地铁月卡', 100, '交通', 21],
  ['《三体》展门票', 128, '娱乐', 20], ['星巴克 拿铁', 36, '餐饮', 20], ['洗衣液', 45.9, '居家', 19], ['午饭 牛肉面', 29, '餐饮', 18], ['星巴克 拿铁', 36, '餐饮', 17], ['羽绒服', 899, '购物', 16],
  ['请方舟吃饭', 186, '餐饮', 15], ['打车 机场', 118, '交通', 14], ['午饭 食堂', 18, '餐饮', 12], ['星巴克 燕麦拿铁', 39, '餐饮', 11], ['电费', 156.2, '居家', 10], ['电影票', 49, '娱乐', 8], ['午饭 寿司', 58, '餐饮', 7], ['键盘清洁套装', 39.9, '购物', 5], ['早餐', 12, '餐饮', 3],
]
const N: [string, number, string, number][] = [['周末聚餐', 312, '餐饮', 22], ['高铁票', 553, '交通', 15], ['咖啡豆', 88, '咖啡', 9]]
const rowsOf = (list: typeof D, mon: string, p: string) => list.map(([a, b, c, d], i) => ({ id: p + i, cells: { c1: a, c2: b, c3: c, c4: `2026-${mon}-${String(d).padStart(2, '0')}` } }))
const dec = [{ colId: 'c4', op: 'gte', value: '2026-12-01' }]
const byDay: Pick<DbView, 'sorts' | 'sort'> = { sorts: [{ colId: 'c4', dir: 'desc' }], sort: { colId: 'c4', dir: 'desc' } }
const bills = (): DbFile => ({
  version: 2, name: '账单', tableId: 'tbl-bills',
  columns: [
    { id: 'c1', name: '项目', type: 'text' }, { id: 'c2', name: '金额', type: 'number', unitPrefix: '¥' },
    { id: 'c3', name: '分类', type: 'select', options: CATS, optionColors: { 餐饮: 'orange', 咖啡: 'brown', 交通: 'blue', 购物: 'yellow', 居家: 'green', 娱乐: 'purple' } },
    { id: 'c4', name: '日期', type: 'date' }, { id: 'c5', name: '备注', type: 'text' },
  ],
  rows: [...rowsOf(D, '12', 'd'), ...rowsOf(N, '11', 'n')],
  views: [
    { id: 'v1', name: '全部', type: 'table', ...byDay, stats: { c2: 'sum' } },
    { id: 'v2', name: '十二月', type: 'table', filters: dec, ...byDay, stats: { c2: 'sum' } },
    { id: 'v3', name: '按分类', type: 'chart', groupBy: 'c3', chartKind: 'bar', agg: 'sum', valueCol: 'c2', filters: dec },
    { id: 'v4', name: '日历', type: 'calendar', dateCol: 'c4', filters: dec, stats: { c2: 'sum' } },
    { id: 'v5', name: '看板', type: 'kanban', groupBy: 'c3', filters: dec, ...byDay, stats: { c2: 'sum' } },
    { id: 'v6', name: '每天', type: 'chart', groupBy: 'c4', chartKind: 'line', agg: 'sum', valueCol: 'c2', filters: dec },
    { id: 'v7', name: '填一笔', type: 'form' },
  ],
})
/** 问卷(?state=form…):17 题、有一题选项特别多、有一题要选了别的才出现、一个关联列;?answers=n 份回答。short = 只有一题,titled = 起过标题。 */
const survey = (kind: string): DbFile => {
  const pick = (id: string, name: string, options: string[], type: 'select' | 'multiselect' = 'select'): DbFile['columns'][number] => ({ id, name, type, options })
  const all: DbFile['columns'] = [
    { id: 'q1', name: '怎么称呼你', type: 'text' }, pick('q2', '你住在哪一带', ['城东', '城西', '城南', '城北', '郊区']), pick('q3', '多久来一次', ['每天', '每周', '每月', '很少']), pick('q4', '通常和谁一起来', ['自己', '家人', '朋友', '同事']),
    pick('q5', '借过哪几类书', Array.from({ length: 24 }, (_, i) => `第 ${i + 1} 类`), 'multiselect'), pick('q6', '参加过活动吗', ['参加过', '没有']), { id: 'q7', name: '参加过哪一场', type: 'text' }, { id: 'q8', name: '一年读几本', type: 'number' },
    { id: 'q9', name: '哪天方便来', type: 'date' }, { id: 'q10', name: '愿意收到提醒', type: 'checkbox' }, { id: 'q11', name: '想看的分馆', type: 'rowlink', refDb: '分馆.db' }, pick('q12', '座位够不够', ['够', '不够']), pick('q13', '灯光怎么样', ['太亮', '正好', '太暗']),
    { id: 'q14', name: '最想添什么', type: 'text' }, pick('q15', '会推荐给朋友吗', ['会', '不会', '说不好']), { id: 'q16', name: '还想说什么', type: 'text' }, { id: 'q17', name: '约个时间聊聊', type: 'calendarDate' },
  ]
  const columns = kind === 'formshort' ? all.slice(0, 1) : all
  return {
    version: 2, name: '读者问卷', tableId: 'tbl-survey', columns,
    rows: Array.from({ length: Number(q.get('answers') ?? 0) }, (_, i) => ({ id: `a${i}`, cells: { q1: `读者 ${i + 1}`, q2: '城东' } })),
    views: [{ id: 's1', name: '表格', type: 'table' }, { id: 's2', name: '表单', type: 'form', form: {
      fields: columns.map((c) => c.id), required: kind === 'formshort' ? ['q1'] : ['q1', 'q2'], ...(kind === 'formtitled' ? { title: '来馆小调查', intro: '两分钟就好' } : {}), ...(kind === 'formgo' ? { after: 'table' as const } : {}),
      ...(kind === 'formshort' ? {} : { when: { q7: { col: 'q6', in: ['参加过'] } } }),
    } }],
  } as DbFile
}
const isForm = state.startsWith('form')
const FILE = isForm ? '读者问卷.db' : '账单.db'
const base: DbCardParams = { v: 1, db: '账单.db', f: [{ c: 'c3', o: 'eq', v: '餐饮' }, { c: 'c4', o: 'gte', v: '2026-12-01' }], s: [{ c: 'c4', d: 'desc' }], sum: 'c2', was: { n: 11, sum: 749 } }
const PARAMS: Record<string, DbCardParams> = {
  none: { ...base, f: [{ c: 'c3', o: 'eq', v: '咖啡' }, base.f![1]], was: { n: 0, sum: 0 } },
  col: { ...base, f: [{ c: 'gone', o: 'eq', v: '餐饮' }] },
  chart: { ...base, f: [base.f![1]], as: 'chart', by: 'c3', was: { n: 21, sum: 2452.5 } },
  same: { ...base, view: 'v2', f: undefined, s: undefined } as DbCardParams,
  vault: { ...base, vault: 'v-elsewhere' },
  gone: { ...base, t: 'tbl-bills' },
  dup: { ...base, t: 'tbl-bills' },
  empty: { v: 1, db: '账单.db' },
}
const params: DbCardParams = JSON.parse(JSON.stringify(isForm ? { v: 1, db: FILE, t: 'tbl-survey', ...(q.has('plain') ? {} : { view: 's2' }), was: { n: 0 } } : PARAMS[state] ?? base)) as DbCardParams

const dbs = new Map<string, DbFile>()
const vers = new Map<string, number>()
const first = bills()
if (state === 'since') first.rows.push({ id: 'new', cells: { c1: '午饭', c2: 38, c3: '餐饮', c4: '2026-12-25' } })
if (state === 'one') first.views = [{ id: 'v1', name: '全部', type: 'table' }]
if (!['gone', 'dup', 'unread', 'load'].includes(state)) dbs.set(FILE, isForm ? survey(state) : first)
if (isForm) dbs.set('分馆.db', { version: 2, name: '分馆', tableId: 'tbl-branch', columns: [{ id: 'b', name: '名字', type: 'text' }], rows: ['河边馆', '山脚馆'].map((n, i) => ({ id: `b${i}`, cells: { b: n } })), views: [{ id: 'v', name: '表格', type: 'table' }] })
if (state === 'empty') { first.rows = []; first.views = [{ id: 'v1', name: '全部', type: 'table' }] }
const probe = { dbs, writes: [] as { path: string; data: DbFile }[], opened: [] as unknown[], failWrites: false, files: (window as unknown as { __vault: Map<string, string> }).__vault }
Object.assign(window, { __dbcard: probe })
const files = new Map<string, string>()
probe.files = files
Object.assign((window as unknown as { amadeus: Record<string, unknown> }).amadeus, {
  readTextFile: async (p: string) => files.get(p) ?? null,
  writeTextFile: async (p: string, text: string) => { files.set(p, text); return { ok: true } },
  readDatabase: async (_p: string, ref: string) => {
    if (state === 'load') await new Promise(() => {})
    const d = dbs.get(ref)
    return d ? { status: 'ok', path: ref, data: structuredClone(d), version: String(vers.get(ref) ?? 0) } : { status: 'missing' }
  },
  // ?web = 网页 / 手机的桥:没有按表编号找文件、按编号写的能力
  ...(q.has('web') ? {} : { findDatabaseByTableId: async (id: string) => { const hit = [...dbs].find(([, d]) => d.tableId === id); return hit ? { status: 'found', path: hit[0], version: String(vers.get(hit[0]) ?? 0) } : { status: state === 'dup' ? 'ambiguous' : 'none' } } }),
  writeDatabaseCas: async (p: string, data: DbFile, ver: string, bind?: { table: string }) => {
    if (bind && dbs.get(p)?.tableId !== bind.table) return { ok: false, table: dbs.has(p) ? 'mismatch' : 'missing' }
    if (probe.failWrites) throw new Error('disk full')
    if (ver !== String(vers.get(p) ?? 0)) return { ok: false, version: String(vers.get(p) ?? 0) }
    dbs.set(p, structuredClone(data)); vers.set(p, (vers.get(p) ?? 0) + 1); probe.writes.push({ path: p, data: structuredClone(data) })
    return { ok: true, version: String(vers.get(p)) }
  },
  listTrash: async () => (['gone', 'dup'].includes(state) ? [{ name: '账单.db', original: '账单.db', deletedAt: 1, dir: false, ...(state === 'gone' ? { tableId: 'tbl-bills' } : {}) }] : []),
})

void (async () => {
  setLocaleGlobal(q.has('en') ? 'en' : 'zh')
  await applyTheme(q.get('lang') ?? 'genesis-2', q.get('skin') ?? 'genesis2', q.get('skin') ?? 'genesis2', dark ? 'dark' : 'light')
  const [{ usePageStore }, { databaseCore }, { usePluginStore }, faces, { PluginToolCard }, { WidgetHost }, { useWorkspace }] = await Promise.all([
    import('./amadeus/store/pageStore'), import('./amadeus/plugins/databaseCore'), import('./amadeus/plugins/pluginStore'), import('./amadeus/plugins/widgetFaces'),
    import('./components/PluginToolCard'), import('./components/WidgetHost'), import('@lcl/engine'),
  ])
  useWorkspace.setState({ openView: ((type: string, p: unknown) => { probe.opened.push({ type, params: p }); return null }) as never })
  usePageStore.setState({ vaultRoot: '/harness', status: 'ready', pages: [], files: [...dbs.keys()] })
  const phone = UI_MODE === 'mobile'
  const bridge = window as unknown as { tangu?: Record<string, unknown> }
  if (phone || q.has('web')) {
    bridge.tangu = { ...bridge.tangu, ...(phone ? { mobile: true } : { cloudWeb: true }) }
  } else if (q.has('desktopHome')) {
    // 只有桌面用例选中这份内存仪表盘。网页和手机沿用各自的主页。
    const { homeScopeKeys, useSelection } = await import('./views/homeDestination')
    const { vaultScopeKey } = await import('./amadeus/store/vaultKind')
    const { useApp } = await import('./stores/appStore')
    const vault = usePageStore.getState()
    const { scope } = homeScopeKeys('', vault.vaultRoot, vaultScopeKey(vault))
    const name = 'Dashboards/主页.dashboard.md'
    files.set(name, '# 主页\n\n已有内容\n')
    files.set('Dashboards/卡片区.dashboard.md', '# 卡片区\n\n已有内容\n')
    bridge.tangu = { ...bridge.tangu, platform: 'win32', backendStatus: async () => ({ state: 'running' }) }
    useApp.setState({ authAsked: true })
    useSelection.setState({ scope, value: { vault: true, owner: 'human', name } })
  }
  const demo = { id: 'demo', name: '示例', builtin: true, version: '1.0.0', setup: (ctx: { registerWidget(d: unknown): void }) => { ctx.registerWidget({ id: 'note', title: (sep = '') => `示例组件${sep}`, mount: (el: HTMLElement) => { el.textContent = '普通小组件的内容' } }) } }
  usePluginStore.getState().init([databaseCore, ...(q.has('shared') ? [demo as never] : [])])
  await new Promise((r) => setTimeout(r, 50))
  const owned = faces.findWidget(usePluginStore.getState().widgetFaces, 'core-database-views', 'table')
  if (!owned) throw new Error('table widget not registered')
  const key = componentKey('core-database-views', 'table', params)!
  const widget = { pluginId: owned.pluginId, item: owned.item, key, params: params as unknown as Record<string, unknown> }
  const event = { id: 'e1', name: 'query', arguments: '{}', result: '', status: 'done' } as never
  const width = Number(q.get('w')) || (phone ? 0 : 712)

  // ?shared:和这张卡共用代码的几处 —— 普通小组件的卡头和去处、完整的折线视图、仪表盘折线卡
  const shared = q.has('shared') ? await (async () => {
    const [{ DatabaseEmbed }, { ChartCard }] = await Promise.all([import('./amadeus/blocks/database/DatabaseEmbed'), import('./views/dashDataCards')])
    const own = faces.findWidget(usePluginStore.getState().widgetFaces, 'demo', 'note')!
    return { DatabaseEmbed, ChartCard, widget: { pluginId: 'demo', item: own.item, key: componentKey('demo', 'note', { a: 1 })!, params: { a: 1 } } }
  })() : null

  // 网页 / 手机:没有本机引擎,卡上只有表名、内容、说明和「记一笔」
  const wt = q.get('widget')
  const linkedCard = wt ? await (async () => {
    const { ChatIntelligentUi } = await import('./components/WidgetHost')
    const [{ IntelligentUi, NativeDocument }, { setTanguIntelligentUi }] = await Promise.all([import('./components/IntelligentUi'), import('./amadeus/plugins/tanguSeam')])
    setTanguIntelligentUi({ IntelligentUi, NativeDocument })
    if (wt === 'col') { const d = dbs.get('账单.db')!; d.columns = d.columns.filter((c) => c.id !== 'c2') }
    if (wt === 'gone' || wt === 'elsewhere') { dbs.delete('账单.db'); usePageStore.setState({ files: [] }) }
    const doc = { version: 2, id: 'ledger', title: '记账', inputs: [], resources: [], blocks: [
      { id: 's', kind: 'stats', items: [{ label: '一共花了', value: "¥{{format(sum(each(records,'r',r['金额'])),'number',1)}}" }, { label: '笔数', value: '{{count(records)}}' }] },
      { id: 't', kind: 'table', columns: ['日期', q.has('longhead') ? (q.has('en') ? 'Where the money went' : '花在哪家店和买了什么') : '项目', '分类', '金额'], rows: "each(records,'r',[r['日期'],r['项目'],r['分类'],r['金额']])" }] }
    // 没连表的卡:自己写死的行,有一列长文字
    if (wt === 'plain') {
      (await import('./stores/appStore')).useApp.setState({ agentDefs: [] } as never)
      const own = { version: 2, id: 'trips', title: '三条路线', inputs: [], resources: [], blocks: [{ id: 't', kind: 'table', columns: ['出发日期', '路线', '交通', '费用'], rows: [['2026-12-03', '先到海边住一晚，第二天坐早班船上岛，傍晚回来', '船', '1268.5'], ['2026-12-10', '山里两天，走老路上去，坐缆车下来', '大巴', '740'], ['2026-12-17', '市区', '地铁', '96']] }] }
      return <ChatIntelligentUi event={{ id: 'e3', name: 'intelligent_ui', done: true, arguments: JSON.stringify({ title: own.title, document: JSON.stringify(own) }), result: 'Saved widget "trips" (id w_demo5678, rev 1, saved to you)' } as never} messageEvents={[]} live={false} />
    }
    const saved = { id: 'e2', name: 'intelligent_ui', done: true, arguments: JSON.stringify({ title: '记账', document: JSON.stringify(doc) }), result: 'Saved widget "ledger" (id w_demo1234, rev 1, saved to you)',
      widgetLink: { id: 'w_demo1234', link: { v: 1, t: 'tbl-bills', db: '账单.db', name: '账单', vaultName: wt === 'elsewhere' ? '工作' : 'harness', view: 'v2', viewName: '十二月', at: '', fields: [{ f: '项目', c: 'c1', n: '项目' }, { f: '金额', c: 'c2', n: '金额' }, { f: '日期', c: 'c4', n: '日期' }, { f: '分类', c: 'c3', n: '分类' }] } } }
    return <ChatIntelligentUi event={saved as never} messageEvents={[saved as never]} live={false} />
  })() : null

  function Page() {
    const [pins, setPins] = useState<string[]>([])
    const [, again] = useState(0)
    Object.assign(probe, { rerender: () => again((n) => n + 1), bump: () => vers.set(FILE, (vers.get(FILE) ?? 0) + 1), reload: async () => (await import('./amadeus/store/dbStore')).useDbStore.getState().reloadByPath(FILE), showPins: (refs: DbCardParams[]) => setPins(refs.map((r) => componentKey('core-database-views', 'table', r)!)) })
    return (
      <div className="t2-chat" style={{ padding: phone ? '14px 16px' : 24, boxSizing: 'border-box', width: width ? width + 48 : '100%' }} data-dbcard-harness>
        {/* a message in the chat is painted inside its own box (chat2.css), which also clips and moves anything fixed in it */}
        <div style={{ contentVisibility: 'auto', overflowClipMargin: 40 }}>
          {linkedCard ?? <PluginToolCard event={event} claim={{ pluginId: owned!.pluginId, item: faces.widgetAsRenderer(widget, 'query'), widget }} fallback={<div data-fallback>raw</div>} />}
        </div>
        {shared && (
          <div data-shared style={{ marginTop: 20, display: 'grid', gap: 20 }}>
            <PluginToolCard event={event} claim={{ pluginId: 'demo', item: faces.widgetAsRenderer(shared.widget, 'show'), widget: shared.widget }} fallback={<div data-fallback>raw</div>} />
            <div className="am-app tangu-lovable" data-mode={dark ? 'dark' : 'light'} style={{ height: 'auto', display: 'block' }}><shared.DatabaseEmbed target="账单.db" pagePath="账单.db" initialView="每天" /></div>
            <div className="am-app tangu-lovable" data-mode={dark ? 'dark' : 'light'} style={{ height: 200, width: 260 }} data-dash-line><shared.ChartCard filters={[]} opts={{ source: '账单.db', group: '日期', value: '金额', agg: 'sum', chart: 'line', kind: 'line' }} /></div>
          </div>
        )}
        <p data-after style={{ margin: '14px 0', color: 'var(--text)', font: 'var(--ui-font-body, 14px)/1.7 var(--font-ui)' }}>十二月餐饮一共 ¥749，11 笔。最大的一笔是平安夜的火锅，¥268。</p>
        {pins.map((id) => <div key={id} data-pin style={{ width: Number(q.get('pw')) || 420, padding: 12, background: 'var(--bg-card)', borderRadius: 12 }}><WidgetHost id={id} surface={(q.get('at') ?? 'dashboard') as 'dashboard'} size="wide" /></div>)}
      </div>
    )
  }
  Object.assign(document.body.style, { margin: '0', background: 'var(--bg)', fontFamily: 'var(--font-ui)' })
  createRoot(document.getElementById('root')!).render(<LocaleProvider><Page /></LocaleProvider>)
})()
