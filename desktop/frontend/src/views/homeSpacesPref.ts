/**
 * 主页网格下方「Space」一节的本机偏好(2026-12-18 方案 A):显示开关 + 展开 / 收起。
 * 只存本机 localStorage、按账号分键,不写进 `.dashboard.md`。缺省 = 显示、收起(最多两行)。
 * 读不到 / 解析不了按缺省显示,不据此写回(写回只在用户点了开关之后)。
 */
import { useSyncExternalStore } from 'react'

export interface HomeSpacesPref { show: boolean; expanded: boolean }

const EVENT = 'forsion-home-spaces-pref'
export const homeSpacesKey = (account: string): string => 'forsion.home.spaces.' + JSON.stringify(account)

function raw(account: string): string | null {
  try { return localStorage.getItem(homeSpacesKey(account)) } catch { return null }
}

export function parseHomeSpacesPref(text: string | null): HomeSpacesPref {
  try {
    const v = JSON.parse(text || 'null')
    return { show: v?.show !== false, expanded: v?.expanded === true }
  } catch {
    return { show: true, expanded: false }
  }
}

export function readHomeSpacesPref(account: string): HomeSpacesPref {
  return parseHomeSpacesPref(raw(account))
}

export function writeHomeSpacesPref(account: string, patch: Partial<HomeSpacesPref>): void {
  const next = { ...readHomeSpacesPref(account), ...patch }
  try { localStorage.setItem(homeSpacesKey(account), JSON.stringify(next)) } catch { /* 本机偏好写不进去就只在这一拍不变 */ }
  window.dispatchEvent(new Event(EVENT))
}

function subscribe(update: () => void): () => void {
  window.addEventListener(EVENT, update)
  window.addEventListener('storage', update)
  return () => {
    window.removeEventListener(EVENT, update)
    window.removeEventListener('storage', update)
  }
}

export function useHomeSpacesPref(account: string): HomeSpacesPref {
  const text = useSyncExternalStore(subscribe, () => raw(account))
  return parseHomeSpacesPref(text)
}
