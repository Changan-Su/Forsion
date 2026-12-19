/**
 * 通话「实时操控」的喊停保险(12-19 用户定:不靠模型)。
 *
 * 开着实时操控、这通电话有正在做的操控任务时,用户这一轮的语音转写(最终稿)整句就是一个停止词 → 引擎直接停,不经通话模型判断。
 * 只认整句:去掉首尾的标点和空白后与下表逐字相等才算;长句里出现「停」不算(「别停」「停车场」「停下吧，先别放了」都不触发,
 * 后者照旧交给模型调 stop_tangu)。改口不做关键词,仍靠模型。
 */
const STOP_UTTERANCES = new Set([
  // 中文
  '停', '停停', '停停停', '停下', '停下来', '停止', '停吧', '停下吧', '快停', '快停下',
  '别做了', '不做了', '别弄了', '不要做了', '别继续了', '取消', '取消吧', '算了',
  // English
  'stop', 'stop it', 'stop now', 'stop that', 'cancel', 'cancel it', 'cancel that',
]);

// 首尾只去掉空白和标点(中英);符号($ + 等)不去,带了就不算
const EDGE = /^[\s\p{P}]+|[\s\p{P}]+$/gu;

/** 整句是不是一个停止词(大小写不分,首尾标点空白不计)。 */
export function isStopUtterance(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const core = text.replace(EDGE, '').replace(/\s+/g, ' ').toLowerCase();
  return core.length > 0 && core.length <= 12 && STOP_UTTERANCES.has(core);
}
