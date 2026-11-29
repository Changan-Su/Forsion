import { vaultKindOf, vaultScopeKey } from '@amadeus/store/vaultKind'
/** 非活动侧的日历只读源：旧版从镜像读，退役后从云端笔记读。
 *  与 useAgentCalDbs 同为「外部只读日历源」,刻意不并进 dbAggregateStore(那是活动侧全库聚合)。
 *  只读:另一侧事件不可编辑/删除/拖拽,要改切到那一侧。经典表(rows 有值)才纳入——笔记视图的行在
 *  另一侧磁盘,这里读不到,跳过。快照式:挂载 + 侧切时重拉;另一侧运行时改动须切侧/重挂才反映(桌面专属)。 */
import { useEffect } from 'react'
import { create } from 'zustand'
import { parseDb, type CellValue, type DbColumn } from '@amadeus-shared/db/schema'
import { cellText, firstDateCol, type AggDb } from '../amadeus/store/dbAggregateStore'
import { useCalendarConfig } from '../amadeus/store/calendarConfigStore'
import { usePageStore } from '../amadeus/store/pageStore'
import { refreshMirrorRetirement, useMirrorRetirement, watchMirrorRetirement } from '../sync/v2/mirrorRetirement'
import { readCloudCalendarDbs } from './cloudCalendarDbs'

interface OtherSideState {
  dbs: AggDb[]
  /** 上一次读到结果(或确认无此能力)对应的是哪一侧哪个库(otherSideKey);null = 还没拉过。
   *  和当前的对不上 = dbs 还是别的库的 / 还没到:日历来源定色据此等它到齐,也不把别的库的来源记到这个库名下。 */
  loadedFor: string | null
  refresh(): Promise<void>
}

/** 「此刻是哪一侧哪个库」:另一侧的日历按它重拉。 */
export const otherSideKey = (): string => vaultScopeKey(usePageStore.getState())

const cloudCache: Parameters<typeof readCloudCalendarDbs>[1] = new Map()
let pending: AbortController | undefined
let watchers = 0
const RETIREMENT_RETRY_MS = [3000, 12_000] as const // Same bounded backoff as the page icon read.
let retryTimer: ReturnType<typeof setTimeout> | undefined
let retries = 0

function stopRetirementRetry(): void {
  clearTimeout(retryTimer)
  retryTimer = undefined
  retries = 0
}

function scheduleRetirementRetry(): void {
  const { done, failed } = useMirrorRetirement.getState()
  const delay = RETIREMENT_RETRY_MS[retries]
  if (!watchers || retryTimer !== undefined || delay === undefined || done !== undefined || !failed || !window.amadeusSync || !window.tangu?.cloudInvoke) return
  retries++
  retryTimer = setTimeout(() => {
    retryTimer = undefined
    void refreshMirrorRetirement().then(scheduleRetirementRetry)
  }, delay)
}

export const useOtherSideCal = create<OtherSideState>((set) => ({
  dbs: [],
  loadedFor: null,
  async refresh() {
    const state = usePageStore.getState()
    const loadedFor = vaultScopeKey(state)
    const kind = vaultKindOf(state)
    const api = window.amadeusSync
    const retirement = useMirrorRetirement.getState()
    const { done, accountId, accountEpoch } = retirement
    pending?.abort()
    pending = undefined
    if (retirement.transitioning) return
    if (!api || kind === 'online' || kind === 'shared' || (done !== true && !api.otherSideCalDbs)) {
      set({ dbs: [], loadedFor })
      return
    }
    // With a live Extend bridge, an unread retirement state cannot establish that the mirror still exists.
    if (done === undefined && window.tangu?.cloudInvoke) {
      scheduleRetirementRetry()
      return
    }
    const controller = new AbortController()
    pending = controller
    try {
      const res = done
        ? await readCloudCalendarDbs(controller.signal, cloudCache)
        : await api.otherSideCalDbs!()
      const isCurrent = () => {
        const now = useMirrorRetirement.getState()
        return !controller.signal.aborted && loadedFor === otherSideKey() && now.accountEpoch === accountEpoch && !now.transitioning
      }
      if (!isCurrent()) return
      if (!res) {
        set({ dbs: [], loadedFor })
        return
      }
      const dbs: AggDb[] = []
      const calendarPaths: string[] = []
      for (const { rel, source } of res.dbs) {
        const p = parseDb(source)
        if (!p.ok || p.data.source) continue // 解析失败 / 笔记视图(另一侧无行)跳过
        const df = p.data
        const nameId = df.columns[0]?.id ?? ''
        const agg: AggDb = {
          // 合成唯一 path:避开活动侧 colorForDb/isHidden 按相对路径的键碰撞(两侧都有 Calendar.db),自动取调色板色。
          path: `otherside:${res.root}/${rel}`,
          name: df.name, // 原名不拼后缀;Vault 归属走 vaultLabel(图例淡显),rename/数据层不受污染
          vaultLabel: res.vaultName,
          isNoteView: false,
          readonly: true,
          columns: df.columns as DbColumn[],
          rows: df.rows.map((r) => {
            const cells = r.cells as Record<string, CellValue>
            return { rowId: r.id, name: cellText(cells[nameId]), cells }
          }),
        }
        if (firstDateCol(agg)) {
          dbs.push(agg)
          calendarPaths.push(rel)
        }
      }
      if (done && accountId && kind === 'local' && state.vaultRoot && calendarPaths.length) {
        const mirror = await window.amadeusLocal?.calendarLegacyMirrorRoot?.(accountId).catch(() => null)
        if (!isCurrent()) return
        if (mirror && useMirrorRetirement.getState().done === true && useMirrorRetirement.getState().accountId === accountId) {
          useCalendarConfig.getState().migrateRetiredCalendarKeys(state.vaultRoot, accountId, mirror, res.root, calendarPaths)
        }
      }
      set({ dbs, loadedFor })
    } catch { /* The previous scoped snapshot is kept until a read succeeds. */ }
    finally { if (pending === controller) pending = undefined }
  },
}))

useMirrorRetirement.subscribe((state, previous) => {
  const accountChanged = state.accountEpoch !== previous.accountEpoch
  if (accountChanged || state.done !== undefined) stopRetirementRetry()
  else scheduleRetirementRetry()
  if (accountChanged) cloudCache.clear()
  const sourceChanged = (state.done === true) !== (previous.done === true)
  if (accountChanged || sourceChanged || state.transitioning !== previous.transitioning) {
    pending?.abort()
  }
  if (accountChanged || sourceChanged) useOtherSideCal.setState({ dbs: [], loadedFor: null })
  if (watchers && !state.transitioning && state.done !== undefined
      && (accountChanged || state.done !== previous.done || previous.transitioning)) {
    void useOtherSideCal.getState().refresh()
  }
})

/** 拉一次,之后库根或类型改变时重拉;返回退订。
 *  日历视图(useOtherVaultCalDbs)与插件接缝 ctx.calendar(pluginCalendar.ts)共用。 */
export function watchOtherSideCal(): () => void {
  watchers++
  const unwatchRetirement = watchMirrorRetirement()
  void useOtherSideCal.getState().refresh()
  const unwatchVault = usePageStore.subscribe((state, previous) => {
    if (vaultScopeKey(state) !== vaultScopeKey(previous)) void useOtherSideCal.getState().refresh()
  })
  return () => {
    if (--watchers === 0) stopRetirementRetry()
    unwatchVault()
    unwatchRetirement()
  }
}

/** 非活动侧只读日历库。挂载即拉;库根或类型改变时重拉。 */
const EMPTY_DBS: AggDb[] = []
export function otherVaultDbsNow(scope = otherSideKey()): AggDb[] {
  const state = useOtherSideCal.getState()
  return state.loadedFor === scope ? state.dbs : EMPTY_DBS
}

export function useOtherVaultCalDbs(): AggDb[] {
  const scope = usePageStore(vaultScopeKey)
  const dbs = useOtherSideCal((s) => s.loadedFor === scope ? s.dbs : EMPTY_DBS)
  useEffect(watchOtherSideCal, [])
  return dbs
}
