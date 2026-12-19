// 插件组件的引用(小组件进聊天方案 C 第一步,12-18 定):固定 / 摆放存的是「哪个插件的哪个组件 + 什么参数」,
// 不是卡面快照。原对象改了,各处跟着变;原对象删了,组件自己读到 missing 再说「已删除」。
//
// 一个引用对应一个稳定的字符串键 `pw:<插件 id>/<组件 id>~<参数的 base64url>`,参数按键排序后序列化,
// 同一组参数永远同一个键 —— 看板去重、主页摆放、「同一参数只留最后一张」都按这个键比。
// 键里只有 [A-Za-z0-9_~:/-],主页摆放(localStorage)和看板围栏里都能原样放。
//
// 参数是插件按工具调用算出来的(params(call)),也可能来自同步过来的文件:只收朴素 JSON(字符串 / 数字 / 布尔 / null、
// 数组、对象),深 4 层、序列化后 1 KB 以内。参数里只该放 id 这类定位信息,不放正文(放了就是快照,还会把不可信文本写进看板)。
// 反引号一律转义成 `,写进 ```widget 围栏也撑不破它。

export type ComponentParams = Record<string, unknown>
export interface ComponentRef { pluginId: string; widgetId: string; params: ComponentParams }

export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
export const COMPONENT_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/
export const PARAMS_MAX = 1024
const KEY_RE = /^pw:([a-z0-9][a-z0-9-]{0,63})\/([a-z0-9][a-z0-9-]{0,47})~([A-Za-z0-9_-]{0,1400})$/
const MAX_DEPTH = 4

/** 朴素 JSON 的规范形:键排序;不是朴素 JSON(函数、undefined、NaN、循环、太深)回 undefined。 */
function canon(v: unknown, depth: number): unknown {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (depth >= MAX_DEPTH || typeof v !== 'object') return undefined
  if (Array.isArray(v)) {
    const out: unknown[] = []
    for (const x of v) {
      const c = canon(x, depth + 1)
      if (c === undefined) return undefined
      out.push(c)
    }
    return out
  }
  if (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) return undefined
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(v as object).sort()) {
    const c = canon((v as Record<string, unknown>)[k], depth + 1)
    if (c === undefined) return undefined
    out[k] = c
  }
  return out
}

/** 参数 → 规范 JSON 文本(一行、反引号转义);不合规回 null。 */
export function paramsJson(params: unknown): string | null {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null
  let c: unknown
  try { c = canon(params, 0) } catch { return null }
  if (c === undefined) return null
  const text = JSON.stringify(c).replace(/`/g, '\\u0060')
  return text.length <= PARAMS_MAX ? text : null
}

/** 规范 JSON 文本 → 参数;解不开 / 不是对象 / 不合规回 null。 */
export function readParamsJson(text: string): ComponentParams | null {
  if (typeof text !== 'string' || text.length > PARAMS_MAX * 2) return null
  let v: unknown
  try { v = JSON.parse(text) } catch { return null }
  const again = paramsJson(v)
  return again == null ? null : (JSON.parse(again) as ComponentParams)
}

function b64url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function unb64url(s: string): string | null {
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4))
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))
  } catch { return null }
}

/** 引用 → 键;插件 id / 组件 id / 参数任一不合规回 null。 */
export function componentKey(pluginId: string, widgetId: string, params: unknown): string | null {
  if (!PLUGIN_ID_RE.test(pluginId) || !COMPONENT_ID_RE.test(widgetId)) return null
  const json = paramsJson(params)
  return json == null ? null : `pw:${pluginId}/${widgetId}~${b64url(json)}`
}

export const isComponentKey = (id: unknown): id is string => typeof id === 'string' && KEY_RE.test(id)

/** 键 → 引用;不是组件键 / 参数解不开回 null。 */
export function parseComponentKey(id: string): ComponentRef | null {
  const m = KEY_RE.exec(id)
  if (!m) return null
  const json = unb64url(m[3])
  const params = json == null ? null : readParamsJson(json)
  if (!params) return null
  // 键必须是规范形:换个写法(键序、空白)的同一组参数不许生出第二个身份
  if (componentKey(m[1], m[2], params) !== id) return null
  return { pluginId: m[1], widgetId: m[2], params }
}
