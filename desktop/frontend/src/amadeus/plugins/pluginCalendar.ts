/** ctx.calendar 的 'calendar' 能力档(2026-10-17;manifest 声明了才注入,接线在 pluginStore,ensureMember 那一档人人有)。
 *  读:叠加源(Agent 日程 / .ics 订阅 / 另一侧库)+ 日历设置(成员、颜色、显隐、默认表)。叠加源与日历视图共用同一份
 *  store 和计时器(acquireAgentSchedulePolling / startIcsRefresh / watchOtherSideCal),订阅期间持有、退订或插件停用时释放。
 *  写:与日历左栏同一组 store 动作(calendarConfigStore),按当前库生效。成员解析与日历视图同一个函数(resolveCalendarMembers)。
 *  .ics 订阅管理(ctx.calendar.ics)走 useIcsCalendars 同一组动作;联网仍是主进程的 fetchIcs(私网 / 回环 / 重定向那几道闸在那边)。 */
import { colorForDb, defaultDbPath, isHidden, isMigrated, memberOf, useCalendarConfig } from '../store/calendarConfigStore'
import { acquireCalendarColors } from '../store/calendarColors'
import { migrationSeeds, resolveCalendarMembers, watchHumanCal, withHumanCal } from '../store/calendarMembers'
import { getAggDb, isCheckboxCol, isDateCol, watchAllDatabases, type AggDb } from '../store/dbAggregateStore'
import { HUMAN_CAL } from '../store/humanCalendarIo'
import { useDbStore } from '../store/dbStore'
import { usePageStore } from '../store/pageStore'
import { acquireAgentSchedulePolling, agentScheduleDbs, useAgentSchedules } from '../../stores/agentScheduleStore'
import { MAX_IMPORT_BYTES, displayName, icsCalDbsNow, startIcsRefresh, syncIcsSubs, useIcsCalendars } from '../../stores/icsCalendarStore'
import { otherSideKey, otherVaultDbsNow, useOtherSideCal, watchOtherSideCal } from '../../stores/otherVaultCalStore'
import { currentLocale, subscribeLocale } from '../../i18n'
import { normalizeVaultRel } from './pluginAutomation'
import { toDb, type DataScope } from './pluginData'
import type { PluginCalendarOverlay, PluginCalendarSnapshot, PluginContext } from './types'

type CalendarApi = Omit<Required<NonNullable<PluginContext['calendar']>>, 'ensureMember' | 'events' | 'registerSourceOpener'>

const HEX = /^#[0-9a-f]{6}$/i
const NO_DATABASES: AggDb[] = []

/** 叠加源,顺序同日历左栏的图例(Agent → 另一侧 → .ics)。颜色是每个来源第一次出现时定下存住的(calendarColors),
 *  不跟这个顺序走;只有这个库还没播种的那一段,才按这个顺序取调色板色(和宿主图例对得上)。 */
function overlaysNow(): Array<{ db: AggDb; origin: PluginCalendarOverlay['origin'] }> {
  const agent = useAgentSchedules.getState().schedules
  return [
    ...agentScheduleDbs(Array.isArray(agent) ? agent : []).map((db) => ({ db, origin: 'agent' as const })),
    ...otherVaultDbsNow().map((db) => ({ db, origin: 'otherVault' as const })),
    ...icsCalDbsNow().map((db) => ({ db, origin: 'ics' as const })),
  ]
}

/** 「我的日历」现在是哪种情况(PluginCalendarSnapshot.myCalendar)。读失败 ≠ 没有:只有对端明确说这个宿主没有它才是 absent;
 *  引擎没起、网络错、5xx、文件解析不了都是 unknown —— 插件据此什么都不建、提示稍后再试。三端同一份:桌面问本机引擎,
 *  网页 / 手机问 server,设备页问那台设备(远端访客恒为 absent)。 */
export function myCalendarStatus(): NonNullable<PluginCalendarSnapshot['myCalendar']> {
  const e = useDbStore.getState().entries[HUMAN_CAL]
  if (!e || e.status === 'loading') return 'loading'
  if (e.status === 'ok') return 'ok'
  return e.status === 'missing' && e.reason === 'absent' ? 'absent' : 'unknown'
}

function snapshotOf(dbs: AggDb[], ready: boolean): PluginCalendarSnapshot {
  const vault = usePageStore.getState().vaultRoot ?? ''
  const byVault = useCalendarConfig.getState().byVault
  const human = getAggDb(HUMAN_CAL)
  const members = withHumanCal(human, resolveCalendarMembers(dbs, vault, byVault), vault)
  const overlays = overlaysNow()
  const colors: Record<string, string> = {}
  ;[...members.map((m) => m.db), ...overlays.map((o) => o.db)].forEach((db, i) => { colors[db.path] = colorForDb(vault, byVault, db.path, i) })
  return {
    ready: ready && !!useDbStore.getState().entries[HUMAN_CAL]?.status && useDbStore.getState().entries[HUMAN_CAL]?.status !== 'loading',
    members: members.map((m) => ({ path: m.db.path, dateCol: m.dateCol, ...(m.checkboxCol ? { checkboxCol: m.checkboxCol } : {}) })),
    overlays: overlays.map(({ db, origin }) => ({ ...toDb(db), origin, ...(db.vaultLabel ? { vaultLabel: db.vaultLabel } : {}) })),
    colors,
    hidden: (byVault[vault]?.hidden ?? []).filter((path) =>
      !path.startsWith('otherside:') || overlays.some(({ db }) => db.path === path)),
    defaultPath: defaultDbPath(vault, byVault) ?? (human ? HUMAN_CAL : null),
    icsSubscriptions: icsSubsNow(),
    myCalendar: myCalendarStatus(),
  }
}

function icsSubsNow(): PluginCalendarSnapshot['icsSubscriptions'] {
  const { subs, errors } = useIcsCalendars.getState()
  return subs.map((s) => ({ id: s.id, path: `ics://${s.id}`, name: displayName(s), url: s.url, ...(errors[s.id] ? { error: errors[s.id] } : {}) }))
}

/** 订阅地址:http(s) 或 webcal,和设置里「添加订阅」同一个口径(主进程还会再核一遍并挡私网)。 */
const icsUrl = (raw: unknown): string => {
  if (typeof raw !== 'string') return ''
  const u = raw.trim()
  if (!u || u.length > 2048) return ''
  try { return ['http:', 'https:', 'webcal:'].includes(new URL(u).protocol) ? u : '' } catch { return '' }
}

/** 导入 / 替换用的 .ics 文本:字符串且不超过导入上限(得像日历由 store 判)。 */
const icsText = (raw: unknown): string | null =>
  typeof raw === 'string' && new TextEncoder().encode(raw).length <= MAX_IMPORT_BYTES ? raw : null

export function createCalendarApi(scope: DataScope): CalendarApi {
  const reportSave = (callback: ((saved: boolean) => void) | undefined, saved: boolean): void => {
    if (typeof callback !== 'function' || !scope.alive()) return
    try { callback(saved) } catch { /* 回调抛错不能让插件把已导入的日历当成无效文件。 */ }
  }
  // 设置按 vaultRoot 存(calendarConfigStore 的键),不是 pluginData 的 `side:root` —— 键对不上,插件改的颜色宿主看不见。
  const vault = (): string | null => (scope.alive() ? usePageStore.getState().vaultRoot : null)
  const path = (p: unknown): string => (typeof p === 'string' ? p === HUMAN_CAL ? HUMAN_CAL : normalizeVaultRel(p) : '')
  const table = (p: string): AggDb | null => (p ? getAggDb(p) : null)
  const isOverlay = (p: string): boolean => !!p && overlaysNow().some((o) => o.db.path === p)
  // 颜色 / 显隐:库里的表或当前的叠加源(叠加源的路径是 agent:// / ics:// / otherside:,不归一,原样比)
  const legendPath = (raw: unknown): string => {
    if (typeof raw === 'string' && raw.startsWith('otherside:')) return isOverlay(raw) ? raw : ''
    const p = path(raw)
    if (table(p)) return p
    return typeof raw === 'string' && isOverlay(raw) ? raw : ''
  }
  const member = (v: string, db: AggDb): boolean => db.path === HUMAN_CAL || resolveCalendarMembers([db], v, useCalendarConfig.getState().byVault).length > 0

  return {
    subscribe: (cb) => {
      if (!scope.alive() || typeof cb !== 'function') return () => {}
      let dbs: AggDb[] = []
      let ready = false
      let dbScope: string | undefined
      let live = false
      let last: unknown[] = []
      const emit = (): void => {
        if (!live || !scope.alive()) return
        // 只在输入真变了时回调:.ics 的 loading 位、另一侧 store 的无关字段变化不该把整份快照推一遍
        // .ics 的列名 / 回退名随语言变 → 语言也进签名
        const key = otherSideKey()
        const currentDbs = dbScope === key ? dbs : NO_DATABASES
        const currentReady = dbScope === key && ready
        const sig = [currentDbs, currentReady, currentLocale(), key, useCalendarConfig.getState().byVault,
          useAgentSchedules.getState().schedules, otherVaultDbsNow(), useIcsCalendars.getState().subs, useIcsCalendars.getState().events,
          useIcsCalendars.getState().errors, myCalendarStatus()]
        if (sig.length === last.length && sig.every((x, i) => x === last[i])) return
        last = sig
        try { cb(snapshotOf(currentDbs, currentReady)) } catch (e) { console.error('[amadeus] ctx.calendar 回调抛错', e) }
      }
      const offs = [
        // 排第一:来源一变,先由它给新来源定色、再轮到下面的 emit 出快照(snapshotOf 只读不写)
        acquireCalendarColors(),
        watchHumanCal(),
        acquireAgentSchedulePolling(), startIcsRefresh(), watchOtherSideCal(),
        watchAllDatabases((d, r) => {
          dbs = d; ready = r; dbScope = otherSideKey()
          // 与打开宿主日历同一步一次性迁移(隐式成员 → 显式,解析结果不变):不迁,插件撤掉的成员会被「有日期列即入历」的旧行为补回来
          const v = usePageStore.getState().vaultRoot
          if (r && v && scope.alive() && !isMigrated(v, useCalendarConfig.getState().byVault)) useCalendarConfig.getState().migrate(v, migrationSeeds(d))
          emit()
        }),
        useCalendarConfig.subscribe(emit), useAgentSchedules.subscribe(emit), useIcsCalendars.subscribe(emit), useOtherSideCal.subscribe(emit),
        usePageStore.subscribe(emit), subscribeLocale(emit),
      ]
      live = true
      emit()
      return scope.own(() => { live = false; for (const off of offs) off() })
    },
    setColor: (raw, color) => {
      const v = vault()
      const p = v ? legendPath(raw) : ''
      if (!v || !p) return false
      if (color === null) { useCalendarConfig.getState().clearColor(v, p); return true }
      if (typeof color !== 'string' || !HEX.test(color)) return false
      useCalendarConfig.getState().setColor(v, p, color.toLowerCase())
      return true
    },
    setHidden: (raw, hidden) => {
      const v = vault()
      const p = v ? legendPath(raw) : ''
      if (!v || !p || typeof hidden !== 'boolean') return false
      if (isHidden(v, useCalendarConfig.getState().byVault, p) !== hidden) useCalendarConfig.getState().toggleHidden(v, p)
      return true
    },
    setDefault: (raw) => {
      const v = vault()
      const db = v ? table(path(raw)) : null
      if (!v || !db || db.readonly || !member(v, db)) return false
      useCalendarConfig.getState().setDefault(v, db.path)
      return true
    },
    setMember: (raw, dateCol, checkboxCol) => {
      if (raw === HUMAN_CAL) return false // This managed source always uses its intrinsic date/done columns.
      const v = vault()
      const db = v ? table(path(raw)) : null
      if (!v || !db || db.readonly) return false
      const date = db.columns.find((c) => c.id === dateCol)
      if (!date || !isDateCol(date)) return false
      if (checkboxCol !== undefined) {
        const check = db.columns.find((c) => c.id === checkboxCol)
        if (!check || !isCheckboxCol(check)) return false
      }
      useCalendarConfig.getState().addMember(v, db.path, date.id, checkboxCol)
      return true
    },
    removeMember: (raw) => {
      if (raw === HUMAN_CAL) return false // Hide the managed calendar instead of claiming to remove it.
      const v = vault()
      const p = v ? path(raw) : ''
      // 首次迁移前(从没打开过日历、也没订阅到 ready)不收:撤了也会被旧行为补回来,返回 true 就是骗人
      const byVault = useCalendarConfig.getState().byVault
      if (!v || !p || !isMigrated(v, byVault) || !memberOf(v, byVault, p)) return false
      useCalendarConfig.getState().removeMember(v, p)
      return true
    },
    // 判断「有没有这条」前先 syncIcsSubs():别的窗口刚加 / 刚删的,storage 事件可能还没到
    ics: {
      add: (raw) => {
        const url = scope.alive() ? icsUrl(raw) : ''
        if (!url) return null
        return (syncIcsSubs().find((x) => x.url === url) ?? useIcsCalendars.getState().add(url)).id // 同一个地址不订两份
      },
      importText: (name, text, onSaved) => {
        const body = scope.alive() ? icsText(text) : null
        if (body === null) return null
        const sub = useIcsCalendars.getState().importText(typeof name === 'string' ? name.slice(0, 200) : '', body)
        if (sub) reportSave(onSaved, sub.saved)
        return sub?.id ?? null
      },
      replaceText: (id, text, onSaved) => {
        const body = scope.alive() && typeof id === 'string' ? icsText(text) : null
        return body !== null && useIcsCalendars.getState().replaceText(id, body, (saved) => reportSave(onSaved, saved))
      },
      rename: (id, name) => {
        if (!scope.alive() || typeof name !== 'string' || !name.trim() || !syncIcsSubs().some((x) => x.id === id)) return false
        useIcsCalendars.getState().rename(String(id), name.slice(0, 200))
        return true
      },
      remove: (id) => {
        if (!scope.alive() || !syncIcsSubs().some((x) => x.id === id)) return false
        useIcsCalendars.getState().remove(String(id))
        return true
      },
      refresh: async (id) => {
        const sub = scope.alive() ? syncIcsSubs().find((x) => x.id === id) : undefined
        if (!sub?.url) return false // 导入的快照没有地址,刷不了
        const saved = await useIcsCalendars.getState().refresh(sub.id)
        const { subs, errors } = useIcsCalendars.getState()
        return saved === true && scope.alive() && !errors[sub.id] && subs.some((x) => x.id === sub.id) // 拉取期间被删 = 没成
      },
    },
  }
}
