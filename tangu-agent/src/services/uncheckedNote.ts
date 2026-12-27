/**
 * 私聊后台任务最终回复末尾的「没检查什么」一行(写法见 promptSections.DM_TASK_SECTION)。
 * 引擎把它读出来放进私聊那一轮的 run input(uncheckedNote),再挂到那一轮交出的文件卡上(DisplayFileItem.note),
 * 界面直接显示,不靠主对话转述。
 */
export const UNCHECKED_LABEL = 'Not checked:';
export const UNCHECKED_NOTE_MAX = 200;

/** 模型把「没有要说的」也写成一行时的几种写法:等于没有这一行。 */
const NOTHING = /^(none|nothing|n\/a|no|无|没有|暂无|[-–—])?[.。!！]?$/i;

/** 只认最后一个非空行,且整行以 `Not checked:` 开头(容忍全角冒号、加粗、列表符、引用符);正文里提到的不算。
 *  返回压成一行、去掉加粗和反引号的纯文本,超长截到 UNCHECKED_NOTE_MAX(含省略号);没有返回 undefined。 */
export function uncheckedNoteOf(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  const line = text.trimEnd().split(/\r\n|[\n\r\u2028\u2029]/).at(-1)!.trim();
  const m = /^(?:(?:[-*+•>]|\d+[.)])\s+)*([*_]{0,3})not checked\s*([*_]{0,3})\s*[:：]\s*([*_]{0,3})(.*)$/iu.exec(line);
  if (!m) return undefined;
  let note = m[4];
  // 开头的加粗没在标签里收住,就是整行加粗:去掉行尾那一半
  if (m[1] && !m[2] && !m[3] && note.endsWith(m[1])) note = note.slice(0, -m[1].length);
  note = note.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if (NOTHING.test(note)) return undefined;
  const chars = [...note];
  return chars.length > UNCHECKED_NOTE_MAX ? `${chars.slice(0, UNCHECKED_NOTE_MAX - 1).join('')}…` : note;
}
