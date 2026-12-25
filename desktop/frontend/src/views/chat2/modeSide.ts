/**
 * 模式声明的「进入会话就在右侧打开本插件的一个视图」(ChatModeRender.surround.side)。
 * 用户把它关掉或把右栏收起来,这条会话以后不再自动打开;记在本机,按会话记。换会话、切 Space、插件停用 / 更新造成的消失不算用户关的。
 * 换到不是这个模式的会话时,右侧那一份跟着收起(留着就是上一条会话的内容,在上面点的都算到上一条);用户放在主区的不动。
 * 会话开在几个标签里也一样:只听主区正显示的那个标签(here),退到后面的不出声。
 */
import { useEffect } from 'react'
import { getActiveSpace, getView, subscribeViews, useWorkspace } from '@lcl/engine'
import { usePluginStore } from '../../amadeus/plugins/pluginStore'
import { chatModeRenders, subscribeChatModeRenders } from '../chatModes'

const key = (sessionId: string): string => `tangu.modeSideClosed.${sessionId}`
// 存储用不了时只在这次运行里记
const closedHere = new Set<string>()
const wasClosed = (sessionId: string): boolean => {
  if (closedHere.has(sessionId)) return true
  try { return localStorage.getItem(key(sessionId)) !== null } catch { return false }
}
const noteClosed = (sessionId: string): void => { closedHere.add(sessionId); try { localStorage.setItem(key(sessionId), '1') } catch { /* 见 closedHere */ } }

type SidePanel = { id: string; params?: { __type?: string; __loc?: string; sessionId?: unknown } }
/** 此刻摆在屏上的(收起来的侧栏里的不算)。 */
const placed = (view: string): SidePanel[] => ((useWorkspace.getState().api?.panels ?? []) as SidePanel[]).filter((p) => p.params?.__type === view)
/** 只认右侧那份:用户拖到别处、或自己在主区开的不归这里管。 */
const onSide = (view: string): boolean => placed(view).some((p) => p.params?.__loc === 'right')

/** 消失之后等一等再判:切 Space、插件重载会先撤布局、后换别的状态。 */
const SETTLE_MS = 300

/** 主区上一个显示的会话要的是哪个视图。记在模块里:换标签时说话的是另一个 ChatView。 */
let last: { view: string; space: string | undefined } | null = null

/** 收起右侧那一份。右栏只剩它时连右栏一起收,不留一个空栏。 */
function closeSide(view: string): void {
  const there = placed(view)
  if (there.length && there.every((p) => p.params?.__loc === 'right')) usePluginStore.getState().viewControls?.close(view, { collapse: true })
  else for (const p of there) if (p.params?.__loc === 'right') useWorkspace.getState().closeLeaf(p.id)
}
/** 右侧留着别的会话的一份:重开应用时右栏照上次的布局摆回来,主区却可能是一条新对话。在它上面点的都会算到那条会话上。 */
function closeStray(sessionId: string | null, view: string | null): void {
  for (const type of new Set(chatModeRenders().flatMap((r) => r.surround?.side?.view ?? []))) {
    if (type !== view && placed(type).some((p) => p.params?.__loc === 'right' && !!p.params.sessionId && p.params.sessionId !== sessionId)) closeSide(type)
  }
}

export function useModeSide(sessionId: string | null, view: string | null, here = true): void {
  useEffect(() => {
    if (!here) return
    const had = last
    last = view ? { view, space: getActiveSpace()?.id } : null
    if (!had) { closeStray(sessionId, view); return subscribeChatModeRenders(() => closeStray(sessionId, view)) } // 插件可能比对话晚就绪
    if (had.view === view) return
    // 切 Space、插件撤下:那份布局 / 视图已经不在这里了
    if (!getView(had.view) || getActiveSpace()?.id !== had.space) return
    closeSide(had.view)
  }, [sessionId, view, here])
  useEffect(() => {
    if (!here || !sessionId || !view || wasClosed(sessionId)) return
    const space = getActiveSpace()?.id
    let shown = false, opened = false, timer: ReturnType<typeof setTimeout> | undefined
    const look = (): void => {
      if (!opened) return
      if (onSide(view)) { shown = true; clearTimeout(timer); timer = undefined; return }
      if (!shown || timer) return
      timer = setTimeout(() => {
        timer = undefined
        if (!onSide(view) && getView(view) && getActiveSpace()?.id === space) { noteClosed(sessionId); off() }
      }, SETTLE_MS)
    }
    const off = useWorkspace.subscribe(look)
    /** 视图可能比模式的声明晚登记,登记了再开。 */
    const open = (): void => {
      if (opened || !getView(view)) return
      opened = true
      // 已经开着的那份,打开器只把它切到前面、不换参数:换会话要自己把会话号交过去
      const there = placed(view)
      for (const p of there) if (p.params?.sessionId !== sessionId) useWorkspace.getState().leafById(p.id)?.setParams({ sessionId })
      if (!there.length || onSide(view)) usePluginStore.getState().viewOpener?.(view, 'right', { sessionId })
      look()
    }
    const offViews = subscribeViews(open)
    open()
    return () => { off(); offViews(); clearTimeout(timer) }
  }, [sessionId, view, here])
}

/** 仅测试用。 */
export const resetModeSide = (): void => { closedHere.clear(); last = null }
