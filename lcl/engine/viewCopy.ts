import { getView } from './viewRegistry'
import { getDetachApi, type ViewRef } from './detachSeam'

export function copiedParams(type: string, params: Record<string, unknown>): Record<string, unknown> | null {
  const copy = getView(type)?.copyParams
  if (!copy) return params
  try { return copy({ ...params }) } catch { return params }
}

/** 这个 View 能不能再开一份到旁边(拆分)/ 新窗口 —— 标签右键菜单与 Desk ⋯ 共用这一套条件(11-23 Desk 标签栏互通)。
 *  单例视图只有声明了 copyParams(知道怎样做出一份不同的副本,如对话钉住会话)才给拆分,否则拆出来的是第二个「唯一」实例;
 *  没注册的(占位)不给新窗口:对面窗口开不出它(Codex 3a 评审)。没有 OS 窗口的宿主(web)没有新窗口。 */
export function viewCopyable(type: string): { split: boolean; window: boolean } {
  const def = getView(type)
  return { split: !!def && (def.singleton !== true || !!def.copyParams), window: !!def && !!getDetachApi() }
}

/** 再开一份这个 View 时带的描述(拆分 / 新窗口 / 拖出窗外):经它声明的 copyParams 钉住此刻看着的东西,同标签右键;
 *  做不出不同的副本(copyParams 回 null)就是 null。 */
export function copyOfView(view: ViewRef): ViewRef | null {
  const params = copiedParams(view.type, { ...(view.params ?? {}) })
  return params ? { type: view.type, params } : null
}
