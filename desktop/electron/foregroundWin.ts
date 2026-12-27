/**
 * Windows:Forsion 到底在不在前台。
 *
 * 系统不让抢前台时(启动时用户已经切去别处、从 Windows 10 的通知中心点开),win.focus() 只会让任务栏按钮闪,
 * 但 Chromium 仍把这扇窗当成有焦点:BrowserWindow.isFocused() 和页面里的 document.hasFocus() 都是 true。
 * 只信它们的话,用户明明在看别的应用,却收不到系统通知。所以向系统问一次真的前台窗口是谁的。
 */
import { systemLibrary, type Library } from './nativeFiles'

export interface Foreground {
  /** 前台窗口属于本进程。别的平台恒 true(那里的 hasFocus 可信);问不到也回 true,照旧只看 hasFocus。 */
  owned(): boolean
}

export function createForeground(o: { platform: NodeJS.Platform; pid: number; load: () => Library }): Foreground {
  type Fn = (...args: unknown[]) => number | bigint
  let api: { front: Fn; owner: Fn } | null | undefined
  const user32 = (): NonNullable<typeof api> | null => {
    if (api !== undefined) return api
    try {
      const lib = o.load()
      api = {
        front: lib.func('intptr_t __stdcall GetForegroundWindow()'),
        owner: lib.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t, _Out_ uint32_t *)'),
      }
    } catch (e) {
      console.warn('[foreground] user32 unavailable:', e)
      api = null
    }
    return api
  }
  return {
    owned() {
      if (o.platform !== 'win32') return true
      const u = user32()
      if (!u) return true
      try {
        const pid = [0]
        u.owner(u.front(), pid)
        return pid[0] === o.pid
      } catch { return true }
    },
  }
}

export const foreground = createForeground({ platform: process.platform, pid: process.pid, load: () => systemLibrary('user32.dll') })
