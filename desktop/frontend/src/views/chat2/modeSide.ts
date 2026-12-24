/**
 * 模式声明的「进入会话就在右侧打开本插件的一个视图」(ChatModeRender.surround.side)。
 * 用户把它关掉或把右栏收起来,这条会话以后不再自动打开;记在本机,按会话记。换会话、切 Space、插件停用 / 更新造成的消失不算用户关的。
 */
import { useEffect } from 'react'
import { getActiveSpace, getView, useWorkspace } from '@lcl/engine'
import { usePluginStore } from '../../amadeus/plugins/pluginStore'

const key = (sessionId: string): string => `tangu.modeSideClosed.${sessionId}`
// 存储用不了时只在这次运行里记
const closedHere = new Set<string>()
const wasClosed = (sessionId: string): boolean => {
  if (closedHere.has(sessionId)) return true
  try { return localStorage.getItem(key(sessionId)) !== null } catch { return false }
}
const noteClosed = (sessionId: string): void => { closedHere.add(sessionId); try { localStorage.setItem(key(sessionId), '1') } catch { /* 见 closedHere */ } }

/** 此刻摆在屏上(收起来的侧栏里的不算)。 */
const showing = (view: string): boolean => (useWorkspace.getState().api?.panels ?? []).some((p) => (p.params as { __type?: string } | undefined)?.__type === view)

/** 消失之后等一等再判:切 Space、插件重载会先撤布局、后换别的状态。 */
const SETTLE_MS = 300

export function useModeSide(sessionId: string | null, view: string | null): void {
  useEffect(() => {
    if (!sessionId || !view || wasClosed(sessionId)) return
    const space = getActiveSpace()?.id
    let shown = false, timer: ReturnType<typeof setTimeout> | undefined
    const look = (): void => {
      if (showing(view)) { shown = true; clearTimeout(timer); timer = undefined; return }
      if (!shown || timer) return
      timer = setTimeout(() => {
        timer = undefined
        if (!showing(view) && getView(view) && getActiveSpace()?.id === space) { noteClosed(sessionId); off() }
      }, SETTLE_MS)
    }
    const off = useWorkspace.subscribe(look)
    if (getView(view)) usePluginStore.getState().viewOpener?.(view, 'right', { sessionId })
    look()
    return () => { off(); clearTimeout(timer) }
  }, [sessionId, view])
}

/** 仅测试用。 */
export const resetModeSide = (): void => { closedHere.clear() }
