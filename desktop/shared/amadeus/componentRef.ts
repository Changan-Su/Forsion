// 插件组件的引用(小组件进聊天方案 C 第一步,12-18 定):固定 / 摆放存的是「哪个插件的哪个组件 + 什么参数」,
// 不是卡面快照。原对象改了,各处跟着变;原对象删了,组件自己读到 missing 再说「已删除」。
//
// 一个引用对应一个稳定的字符串键 `pw:<插件 id>/<组件 id>~<参数的 base64url>`,参数按键排序后序列化,
// 同一组参数永远同一个键 —— 看板去重、主页摆放、「同一参数只留最后一张」都按这个键比。只认规范形:
// 同一组参数换个写法(键序、空白)编出来的「别名」不算合法键,免得一张卡占两个身份。
// 键里只有 [A-Za-z0-9_~:/-],主页摆放(localStorage)和看板围栏里都能原样放。
//
// 参数是插件按工具调用算出来的(params(call)),也可能来自同步过来的文件:只收朴素 JSON(字符串 / 数字 / 布尔 / null、
// 数组、普通对象),深 4 层、序列化后 1 KB(UTF-8 字节)以内。参数里只该放 id 这类定位信息,不放正文。
// 序列化时反引号转义成 `、行分隔符 U+2028 / U+2029 转义:写进按行解析的 ```widget 围栏也撑不破、丢不了行。
// `__proto__` / `constructor` / `prototype` 键名一律拒:赋值会走原型 setter,两组参数会塌成一个键。

export type ComponentParams = Record<string, unknown>
export interface ComponentRef { pluginId: string; widgetId: string; params: ComponentParams }

export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
export const COMPONENT_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/
export const PARAMS_MAX = 1024
const KEY_RE = /^pw:([a-z0-9][a-z0-9-]{0,63})\/([a-z0-9][a-z0-9-]{0,47})~([A-Za-z0-9_-]{0,1400})$/
const MAX_DEPTH = 4
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** 朴素 JSON 的规范形:键排序;不是朴素 JSON(函数、undefined、NaN、类实例、循环、太深、危险键名)回 undefined。 */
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
  const proto = Object.getPrototypeOf(v)
  if (proto !== Object.prototype && proto !== null) return undefined
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(v as object).sort()) {
    if (BAD_KEYS.has(k)) return undefined
    const c = canon((v as Record<string, unknown>)[k], depth + 1)
    if (c === undefined) return undefined
    out[k] = c
  }
  return out
}

// 反引号与两个行分隔符(U+2028 / U+2029,码点写成数字,源码里不放这两个字符)
const ESCAPE_RE = new RegExp('[' + String.fromCharCode(0x60, 0x2028, 0x2029) + ']', 'g')
const utf8Length = (s: string): number => new TextEncoder().encode(s).length

/** 参数 → 规范 JSON 文本(一行;反引号、U+2028 / U+2029 转义);不合规回 null。 */
export function paramsJson(params: unknown): string | null {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null
  let c: unknown
  try { c = canon(params, 0) } catch { return null }
  if (c === undefined) return null
  const text = JSON.stringify(c).replace(ESCAPE_RE, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'))
  return utf8Length(text) <= PARAMS_MAX ? text : null
}

/** 规范 JSON 文本 → 参数;解不开 / 不是对象 / 不合规回 null。 */
export function readParamsJson(text: string): ComponentParams | null {
  if (typeof text !== 'string' || text.length > PARAMS_MAX * 6) return null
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
  if (json == null) return null
  const key = `pw:${pluginId}/${widgetId}~${b64url(json)}`
  return KEY_RE.test(key) ? key : null
}

/** 键 → 引用;不是组件键 / 参数解不开 / 不是规范形回 null。 */
export function parseComponentKey(id: string): ComponentRef | null {
  const m = typeof id === 'string' ? KEY_RE.exec(id) : null
  if (!m) return null
  const json = unb64url(m[3])
  const params = json == null ? null : readParamsJson(json)
  if (!params) return null
  if (componentKey(m[1], m[2], params) !== id) return null
  return { pluginId: m[1], widgetId: m[2], params }
}

const checked = new Map<string, boolean>()
/** 是不是合法(规范形)的组件键。 */
export function isComponentKey(id: unknown): id is string {
  if (typeof id !== 'string' || !id.startsWith('pw:')) return false
  let ok = checked.get(id)
  if (ok === undefined) {
    ok = parseComponentKey(id) !== null
    if (checked.size > 500) checked.clear()
    checked.set(id, ok)
  }
  return ok
}

/** 看起来是组件键(`pw:` 开头):别当 Agent 小组件 id 去问引擎;合不合法另说(不合法的画「没画出来」占位)。 */
export const looksLikeComponentKey = (id: unknown): id is string => typeof id === 'string' && id.startsWith('pw:')
