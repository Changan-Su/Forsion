import type { ThinkingLevel } from './clientTypes.js'

/** delegate 回报里写明这次用的模型那一行:引擎接在子代理结论后面,客户端读历史时据此画「子代理 · 名字 · 模型」
 *  (实时的走 subagent 事件)。只认末尾、后面紧跟回报自己的 id 行的那一处;长回报存成文件时引擎还会在最后接一行全文索引。 */
export interface DelegateRanOn { model: string; thinking?: ThinkingLevel }

export const delegateRanOnLine = (r: DelegateRanOn): string => `[ran on: ${r.model}${r.thinking ? ` · thinking ${r.thinking}` : ''}]`

const RE = /\n\[ran on: (\S+?)(?: · thinking ([a-z]+))?\](?: [^\n]*)?\n\[subagent id: [0-9a-f]{8} [^\n]*\](?:\s*\[Full output: [^\n]*\])?\s*$/

export function readDelegateRanOn(result: string | undefined): DelegateRanOn | undefined {
  const m = RE.exec(result || '')
  return m ? { model: m[1], ...(m[2] ? { thinking: m[2] as ThinkingLevel } : {}) } : undefined
}
