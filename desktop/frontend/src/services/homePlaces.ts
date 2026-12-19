// 「放到主页」写进用户实际看到的那份主页(落点见 views/homeDestination 的 homePlaceOf):
// 智库仪表盘走 widgetPlaces 的 CAS;引擎对象库里人的主页走 home-dashboards 的版本号(409 = 别处改过 → 重读重放)。
// 两条路都:读不到 = 不知道,拒绝写,绝不当空板新建或覆盖。内置主页(layout)仍写本机 homeLayout,不经这里。
import { useEffect, useSyncExternalStore } from 'react'
import { addWidgetToBoard, readBoardWidgets, removeWidgetFromBoard, type BoardEdit } from '@amadeus-shared/widgetBoard'
import { amadeus } from '../amadeus/api'
import { useApp } from '../stores/appStore'
import { readHomeDashboard, saveHomeDashboard } from './backendService'
import { homeTarget } from './engine/targets'
import { dashboardWidgetIds, placeOnExistingDashboard, removeFromDashboard } from './widgetPlaces'
import { decodeHome } from '../views/homeFile'
import { homeIdentityPending } from '../views/homeAccount'
import { homeChangedEvent, type HomePlace } from '../views/homeDestination'

export type FilePlace = Extract<HomePlace, { kind: 'vault' | 'object' }>
type HomeIds = { status: 'loading' | 'unknown' } | { status: 'ok'; ids: string[] }

const keyOf = (p: FilePlace): string => JSON.stringify([p.kind, p.kind === 'vault' ? p.path : p.name])
/** 对象库主页在 DashboardGridView 里的路径(与 HomeWorkspace 的 ObjectGrid 一致),只给解析用。 */
const objectPath = (name: string): string => 'plugin:forsion-home/human/' + name

const states = new Map<string, HomeIds>()
const inflight = new Map<string, Promise<void>>()
const watched = new Map<string, FilePlace>()
const subs = new Set<() => void>()
const emit = (): void => { for (const f of subs) f() }
const LOADING: HomeIds = { status: 'loading' }
const UNKNOWN: HomeIds = { status: 'unknown' }

async function readIds(p: FilePlace): Promise<string[] | null> {
  if (p.kind === 'vault') return dashboardWidgetIds(p.path)
  const file = await readHomeDashboard(homeTarget(), 'human', p.name)
  if (!file) return null
  const r = readBoardWidgets(file.text, objectPath(p.name))
  return r.ok ? r.items.map((w) => w.ref.id) : null
}

const dirty = new Set<string>()
/** 同一份文件同时只读一次;读的过程中又要刷新(刚写完别的一张)→ 读完再读一次,不拿写之前的结果收场。 */
function refresh(p: FilePlace): Promise<void> {
  const key = keyOf(p)
  const running = inflight.get(key)
  if (running) { dirty.add(key); return running }
  const run = readIds(p).catch(() => null).then((ids) => {
    states.set(key, ids ? { status: 'ok', ids } : { status: 'unknown' })
    emit()
  }).finally(() => {
    inflight.delete(key)
    if (dirty.delete(key)) void refresh(p)
  })
  inflight.set(key, run)
  return run
}
const refreshAll = (): void => { for (const p of watched.values()) void refresh(p) }

let wired = false
function wire(): void {
  if (wired) return
  wired = true
  window.addEventListener(homeChangedEvent, refreshAll)
  window.addEventListener('focus', refreshAll)
  amadeus?.onExternalChange?.((path) => { for (const p of watched.values()) if (p.kind === 'vault' && p.path === path) void refresh(p) })
}

/** 当前主页文件里有哪些小组件(id / 引用键)。place 不是文件型时恒为 unknown。 */
export function useHomeFileWidgets(place: HomePlace): HomeIds {
  const file = place.kind === 'vault' || place.kind === 'object' ? place : null
  const key = file ? keyOf(file) : ''
  useEffect(() => {
    if (!file) return
    wire()
    watched.set(key, file)
    void refresh(file)
  }, [key]) // key 相同 = 同一份文件
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f) }, () => (key ? states.get(key) ?? LOADING : UNKNOWN))
}
async function editObject(name: string, account: string, edit: (raw: string, path: string) => BoardEdit): Promise<void> {
  const engine = homeTarget()
  for (let attempt = 0; attempt < 4; attempt++) {
    const file = await readHomeDashboard(engine, 'human', name)
    if (!file) throw new Error('home is not readable')
    const r = edit(file.text, objectPath(name))
    if (!r.ok) throw new Error(r.error)
    if (!r.changed) return
    decodeHome(r.text, name, false) // 主页读不懂的写法不落盘
    // 身份还在问 / 换了账号:不写(同 ObjectGrid 的写口)
    const app = useApp.getState()
    if (homeIdentityPending(app) || (app.authInfo?.accountId ?? '') !== account) throw new Error('account changed')
    try {
      await saveHomeDashboard(engine, 'human', name, r.text, file.version)
    } catch (e) {
      const now = await readHomeDashboard(engine, 'human', name).catch(() => undefined)
      if (now && now.version !== file.version) continue // 别处刚改过 → 重读重放
      throw e
    }
    return
  }
  throw new Error('board changed too often, try again')
}

/** 加 / 拿掉一张。写完通知挂着的主页按名重读(否则它手里的版本号过期,下次保存会撞 409 进恢复条)。 */
export async function setOnHomeFile(place: FilePlace, id: string, on: boolean, account: string): Promise<void> {
  try {
    if (place.kind === 'vault') await (on ? placeOnExistingDashboard(place.path, { id }) : removeFromDashboard(place.path, id))
    else await editObject(place.name, account, (raw, path) => (on ? addWidgetToBoard(raw, path, '', { id }) : removeWidgetFromBoard(raw, path, id)))
  } finally {
    if (place.kind === 'object') window.dispatchEvent(new CustomEvent(homeChangedEvent, { detail: { name: place.name } }))
    else void refresh(place)
  }
}
