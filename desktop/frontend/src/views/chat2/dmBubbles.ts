const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/
/** 拆了会改意思的 Markdown:代码块(围栏 / 缩进)、表格(带不带头尾竖线)、标题(# / 下划线式)、引用、链接定义、公式块、HTML 块。 */
const NO_SPLIT = /```|~~~|\$\$|^\s*\||^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$|^\s{0,3}#{1,6}\s|^\s{0,3}(?:=+|-{2,})\s*$|^\s*>|^\s{0,3}\[[^\]]+\]:|^(?: {4}|\t)\S|^\s*<[a-zA-Z]/m
/** 本机私聊和插件的 `ctx.ui.splitChatText` 用的是同一个函数。
 *  私聊里一段正文按空行拆成几个气泡(私聊契约让模型「连发几条 = 空行分开」)。
 *  只在纯文字时拆:见 NO_SPLIT,命中就整段留一个气泡;列表项和缩进的续行并回前一个气泡。不拆 = 原样一项。 */
export function dmBubbles(text: string): string[] {
  const norm = text.replace(/\r\n?/g, '\n')
  if (NO_SPLIT.test(norm)) return [text]
  const out: string[] = []
  for (const part of norm.split(/\n[ \t]*\n+/)) {
    if (!part.trim()) continue
    if (out.length && (LIST_ITEM.test(part) || /^[ \t]/.test(part))) out[out.length - 1] += '\n\n' + part.trim()
    else out.push(part.trim())
  }
  return out.length ? out : [text]
}
