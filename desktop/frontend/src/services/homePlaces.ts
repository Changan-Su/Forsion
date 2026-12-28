// 「放到主页」写进用户实际看到的那份主页(落点见 views/homeDestination 的 homePlaceOf):
// 智库仪表盘走 widgetPlaces 的 CAS;引擎对象库里人的主页走 home-dashboards 的版本号(409 = 别处改过 → 重读重放)。
// 两条路都:读不到 = 不知道,拒绝写,绝不当空板新建或覆盖。主页插件的摆放(layout)写本机 homeWidgets,不经这里。
import { useEffect, useSyncExternalStore } from 'react'
import { addWidgetToBoard, readBoardWidgets, removeWidgetFromBoard } from '@amadeus-shared/widgetBoard'
import { amadeus } from '../amadeus/api'
import { useApp } from '../stores/appStore'
import { readHomeDashboard, saveHomeDashboard, type HomeFile } from './backendService'
import { homeTarget } from './engine/targets'
import { dashboardWidgetIds, placeOnExistingDashboard, removeFromDashboard } from './widgetPlaces'
import { decodeHome, matchesProjectVault } from '../views/homeFile'
import { usePageStore } from '../amadeus/store/pageStore'
import { vaultScopeKey } from '../amadeus/store/vaultKind'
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
/** 写之前钉死的落点:身份已定、账号、库、引擎。读回来后、每次写和重试前都核,变了就放弃(不写)。 */
function pinHome(account: string, engine: boolean): () => void {
  // 引擎身份经目标解析层取(活目标:基址 / 接入方式每次现读);宿主没装 = 读不出,记成空串,前后不一致照样放弃
  const engineKey = (): string => { const t = homeTarget(); try { return JSON.stringify([t.base, t.via]) } catch { return '' } }
  const vault = vaultScopeKey(usePageStore.getState())
  const eng = engineKey()
  return () => {
    const app = useApp.getState()
    // 身份还在问(主页还是骨架):不写;换了账号:不写(同 ObjectGrid 的写口)
    if (homeIdentityPending(app)) throw new Error('home identity pending')
    if ((app.authInfo?.accountId ?? '') !== account) throw new Error('account changed')
    if (vaultScopeKey(usePageStore.getState()) !== vault || (engine && engineKey() !== eng)) throw new Error('home changed')
  }
}

/** 主页自己的解码器读得懂原文才改:先验原文(width 0.5 这类会被编辑规范化掉的写法在这里就拒),再编辑。 */
function decodeOriginal(text: string, name: string): ReturnType<typeof decodeHome> {
  try { return decodeHome(text, name, false) } catch { throw new Error('home is not understood') }
}

async function editObject(name: string, account: string, id: string, on: boolean): Promise<void> {
  const engine = homeTarget()
  const still = pinHome(account, true)
  const vault = vaultScopeKey(usePageStore.getState())
  const path = objectPath(name)
  let pageId: string | undefined
  /** 读到的这份还是钉住的那份主页(同引擎、同库、同一个页 id:同名删了重建 = 另一份)。 */
  const read = async (): Promise<HomeFile> => {
    still()
    const file = await readHomeDashboard(engine, 'human', name)
    still()
    if (!file) throw new Error('home is not readable')
    const page = decodeOriginal(file.text, name)
    if (pageId === undefined) pageId = page.manifest.id
    else if (page.manifest.id !== pageId) throw new Error('home changed')
    // 项目主页只属于建它的那个库:主页自己都不显示它,这里也不写
    if (!(await matchesProjectVault(page.manifest.fmExtra ?? '', vault))) throw new Error('home belongs to another vault')
    still()
    return file
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const file = await read()
    const r = on ? addWidgetToBoard(file.text, path, '', { id }) : removeWidgetFromBoard(file.text, path, id)
    if (!r.ok) throw new Error(r.error)
    if (!r.changed) return
    decodeHome(r.text, name, false) // 主页读不懂的写法不落盘
    still()
    try {
      await saveHomeDashboard(engine, 'human', name, r.text, file.version)
    } catch (e) {
      if ((e as { status?: number } | null)?.status === 409) continue // 别处刚改过 → 重读重放
      // 其他错误(含响应丢了):不重放。重读一次,已经是想要的样子就算成功,否则报失败 —— 不自动再加
      const now = await read().catch(() => null)
      const ids = now ? readBoardWidgets(now.text, path) : null
      if (ids?.ok && ids.items.some((w) => w.ref.id === id) === on) return
      throw new Error('home save failed')
    }
    return
  }
  throw new Error('board changed too often, try again')
}

/** 加 / 拿掉一张。写完通知挂着的主页按名重读(否则它手里的版本号过期,下次保存会撞 409 进恢复条)。 */
export async function setOnHomeFile(place: FilePlace, id: string, on: boolean, account: string): Promise<void> {
  try {
    if (place.kind === 'vault') {
      const guard = { still: pinHome(account, false) }
      guard.still()
      await (on ? placeOnExistingDashboard(place.path, { id }, guard) : removeFromDashboard(place.path, id, guard))
    } else await editObject(place.name, account, id, on)
  } finally {
    if (place.kind === 'object') window.dispatchEvent(new CustomEvent(homeChangedEvent, { detail: { name: place.name } }))
    else void refresh(place)
  }
}
