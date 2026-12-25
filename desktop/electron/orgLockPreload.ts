/** 锁定窗口的 preload:只有「现在什么状态」和四个按钮,没有 window.tangu。
 *  ⚠️ 只 import 类型:preload 各自打成单文件。通道名由 orgLock.test.ts 钉住和 shared/orgLock.ts 一致。 */
import { contextBridge, ipcRenderer } from 'electron'
import type { OrgLockAction, OrgLockView } from '../shared/orgLock'

const CH = { state: 'orgLock:state', get: 'orgLock:get', action: 'orgLock:action' } as const

contextBridge.exposeInMainWorld('forsionOrgLock', {
  get: (): Promise<OrgLockView | null> => ipcRenderer.invoke(CH.get),
  onState: (cb: (v: OrgLockView) => void): (() => void) => {
    const on = (_e: unknown, v: OrgLockView): void => cb(v)
    ipcRenderer.on(CH.state, on)
    return () => { ipcRenderer.removeListener(CH.state, on) }
  },
  action: (a: OrgLockAction): void => ipcRenderer.send(CH.action, a),
})
