/** 审批 / 询问卡在聊天里怎么分条、怎么认答复。通道自己的卡和电脑上的待办共用。 */

/** 卡片多久没人答就作废。 */
export const CHANNEL_APPROVAL_TIMEOUT_MS = 10 * 60_000;

/**
 * 审批卡里的 preview **不截断**(批准后执行的是完整参数,截断会让人批下没看到的部分):
 * 超过单条能放的就分条发,每条带 (i/n);超过条数上限就不在通道里批(按拒绝兑现,让用户去桌面端看全文)。
 * 每条 preview 片段 ≤ PREVIEW_PART_MAX,加上抬头 / 回复提示 / 排队提示 / 序号仍 < CHANNEL_REPLY_MAX。
 */
export const PREVIEW_PART_MAX = 1400;
export const APPROVAL_CARD_MAX_PARTS = 5;
/** 超时通知 / 过长拒绝里只引开头,提醒是哪个操作(不需要全文)。 */
const PREVIEW_HEAD_MAX = 300;

/** 按行切 preview(尽量在换行处断,不拆代理对),每段 ≤ size。只切不删:各段拼回去就是原文。 */
export function splitPreview(text: string, size = PREVIEW_PART_MAX): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = size; // 附近没有换行:硬切
    else cut += 1; // 换行留在前一段末尾
    const c = rest.charCodeAt(cut - 1);
    if (c >= 0xd800 && c <= 0xdbff) cut -= 1; // 不把代理对劈成两半
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  parts.push(rest);
  return parts;
}

export function previewHead(text: string): string {
  return text.length > PREVIEW_HEAD_MAX ? `${text.slice(0, PREVIEW_HEAD_MAX)}…` : text;
}

/** 询问的答复:纯序号且在范围内 → 对应选项原文;否则原样当自由文本。 */
export function inquiryAnswerFor(answers: string[], text: string): string {
  if (/^\d{1,2}$/.test(text)) {
    const n = Number(text);
    if (n >= 1 && n <= answers.length) return answers[n - 1];
  }
  return text;
}

/** A title with line breaks or invisible characters could pass for part of the card. */
export const oneLine = (s: string): string => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();
