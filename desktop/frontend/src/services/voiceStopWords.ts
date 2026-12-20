/**
 * 通话喊停保险的前端一份(「主模型语音」模式在通话小窗里判,不经模型):整句就是一个停止词 → 直接停这一轮。
 * 规则与词表同 tangu-agent/src/services/voiceStopWords.ts;voiceStopWords.test.ts 读引擎那份源码逐条比对,改一边必须改另一边。
 * 只认整句:去掉首尾的标点和空白后与下表逐字相等才算;「别停」「停车场」「停下吧，先别放了」都不算。
 */
export const STOP_UTTERANCES: ReadonlySet<string> = new Set([
  // 中文
  '停', '停停', '停停停', '停下', '停下来', '停止', '停吧', '停下吧', '快停', '快停下',
  '别做了', '不做了', '别弄了', '不要做了', '别继续了', '取消', '取消吧', '算了',
  // English
  'stop', 'stop it', 'stop now', 'stop that', 'cancel', 'cancel it', 'cancel that',
])

// 首尾只去掉空白和标点(中英);符号($ + 等)不去,带了就不算
const EDGE = /^[\s\p{P}]+|[\s\p{P}]+$/gu

/** 整句是不是一个停止词(大小写不分,首尾标点空白不计)。 */
export function isStopUtterance(text: unknown): boolean {
  if (typeof text !== 'string') return false
  const core = text.replace(EDGE, '').replace(/\s+/g, ' ').toLowerCase()
  return core.length > 0 && core.length <= 12 && STOP_UTTERANCES.has(core)
}

/** 只有语气词 / 咳嗽类的定稿(「嗯」「啊」「呃…」「哦哦」「um」):朗读时开口了但不算插话,接着念下一句。 */
const FILLERS = new Set(['嗯', '啊', '呃', '额', '哦', '噢', '唔', '诶', '欸', '哈', '嘿', '咳', 'um', 'uh', 'hm', 'hmm', 'mm', 'ah', 'oh', 'er', 'erm'])
export function isFillerUtterance(text: unknown): boolean {
  if (typeof text !== 'string') return false
  const core = text.replace(/[\s\p{P}]+/gu, ' ').trim().toLowerCase()
  if (!core) return true
  return core.split(' ').every((w) => FILLERS.has(w) || [...w].every((ch) => FILLERS.has(ch)))
}

/** 打断门槛:听写出了 ≥ 2 个字才算真插话(数字母 / 汉字 / 数字,不数标点空白)。 */
export function interruptChars(text: string): number {
  return (text.match(/[\p{L}\p{N}]/gu) || []).length
}
