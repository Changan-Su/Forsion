/**
 * 动作兑现兜底(10-02):模型收尾时一个工具都没调,正文却在说「我这就写 / 建好了 / 设好了」——
 * 承诺了动作、什么都没发生。live 实测 luna 在最简单的「在我的工作文件夹里建个 anniversaries.md」上
 * 约 1/5 这样收尾(新旧提示词一样;提示词加一句「说做了=状态声明」压不下去),正是用户投诉的「答应了却没做」。
 * 与 plan_submit_check / visual_delivery_check 同形:收尾前回灌一条不落库的检查,整 run 只催一次。
 *
 * 三个条件缺一不可(由调用方保证前两条):本 run 一个工具都没执行;用户这句话在要一个动作;回复在承诺或声称动作。
 * 只看回复会在人设聊天里误触 ——「我记住你了」是情话不是动作。
 * 已知边界:调了工具、失败后仍说「记牢了」(usedTools=true)不归本闸管;先窄后宽。
 */
import { NUDGE_NOTICE_RULES } from './finishNudge.js';

/** 用户这句话在要一个会落盘 / 生效的动作。 */
const USER_ACTION =
  /记下|记进|记到|记一下|记住|记得帮|写进|写到|写上|写一[个份篇]|建一|新建|创建|设一|设个|设置|设好|定个|存下|存到|存一|保存|提醒|安排|排进|放进|加到|加进|添加|改成|改一下|删掉|删除|发给|发送|\b(remember|save|write|create|add|set( up)?|remind|schedule|delete|remove|rename|send|note down|put (it|this) (in|on))\b/i;

/** 回复在承诺(马上要做)或声称(已经做了)一个动作。 */
const REPLY_PROMISE = /我(这就|现在就|现在|马上|立刻|先|来|去)|这就(给|帮|去|把)|\b(I'll|I will|let me|I'm going to|going to)\b/i;
/** 「动词 + 好 / 下 / 进 / 上 / 入 / 完」:后面紧跟着收尾(了、句末、标点),或几个字之内跟着「了」,才算声称做完了;
 *  「放进造物后可以预览」是在描述,不算(12-08 creationask 误触)。 */
const CLAIM_VERB = /(记|写|建|存|设|定|排|加|放|改|删|保存|安排)(好|下|进|上|入|完)/g;
// 落点带引号 / 书名号时跳过那一段再找「了」:「我把它放进「客户交付项目」了」(Codex 12-08 #6);引号后跟逗号的「放进「造物」，比如……」仍是描述
const CLAIM_DONE_AFTER = /^(?:[了啦咯喽啊。！!，,；;~～…\s]|$)|^(?:[「“"'`《][^」”"'`》\n]{0,40}[」”"'`》])?[^。！!？?，,\n]{0,6}?[了啦](?!解)/; // 「了解」的「了」不是完成(Codex 12-08 二轮 #4)
const REPLY_CLAIM_OTHER =
  /记住了|已经?(帮你|给你|替你)?(记|写|建|存|设|定|排|加|放|改|删|保存|安排|提醒)|\b(I've|I have) (saved|written|created|set|added|scheduled|noted|recorded|updated|deleted)\b|\b(done|saved|created|scheduled)\b[.!]/gi;

/** 紧挨在动作词前面的否定(中间至多一个「帮我 / 给我」之类的虚词):「今天不打算新建」「先别帮我存」「不用提醒我」「还没记下」。
 *  「别忘了帮我记下来」里「别」管的是「忘」,「分别保存」里的「别」不是否定(Codex 12-08 #5),都不算。 */
const NEG_BEFORE_ZH = /(不打算|不准备|不想|不需要|不用|不要|不必|无需|没让你?|先别|(?<![分特区告类级个差性识辨])别|先不|暂时不|暂不|今天不|没有|还没|没|未|并未|不会|不)(帮我|给我|替我|帮你|给你|去|再|急着|马上|先)?\s*$/;
const NEG_BEFORE_EN = /\b(don't|do not|no need to|not|never|without|haven't|have not|didn't|did not)\s+(\w+\s+)?$/i;
const negated = (text: string, at: number): boolean => { const before = text.slice(Math.max(0, at - 20), at); return NEG_BEFORE_ZH.test(before) || NEG_BEFORE_EN.test(before); };

/** 至少有一处命中、且这一处前面没有否定。 */
function hitNotNegated(re: RegExp, text: string, after?: RegExp): boolean {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (const m of text.matchAll(g)) {
    if (negated(text, m.index ?? 0)) continue;
    if (after && !after.test(text.slice((m.index ?? 0) + m[0].length))) continue;
    return true;
  }
  return false;
}

/** 只看短回复:live 里所有漏做的收尾都是一两句话;长回复是交付了正文(写诗、排计划),不该被催去调工具(Codex 10-02)。 */
const MAX_REPLY_CHARS = 200;

export function userRequestedAction(userMessage: string): boolean {
  return hitNotNegated(USER_ACTION, userMessage.replace(/[’‘]/g, "'"));
}

export function actionDeliveryNudgeNeeded(userMessage: string, reply: string): boolean {
  return userRequestedAction(userMessage) && claimsAction(reply);
}

/** Also used in shadow mode after unrelated tools. A claim is never a receipt. */
export function claimsAction(reply: string): boolean {
  const r = reply.replace(/[’‘]/g, "'").trim(); // 弯撇号「I’ve」也要认
  if (!r || r.length > MAX_REPLY_CHARS) return false;
  return REPLY_PROMISE.test(r) || hitNotNegated(CLAIM_VERB, r, CLAIM_DONE_AFTER) || hitNotNegated(REPLY_CLAIM_OTHER, r);
}

export const ACTION_DELIVERY_CHECK =
  '<action_delivery_check>\nYou are about to end this turn without having called any tool, but your reply says you did or are about to do something (save, write, create, set, schedule, remind, remember…). Nothing has happened yet. ' +
  'If the user asked for that action, do it now with the right tool and confirm only after it succeeds. If you cannot (no suitable tool, permission denied), say so plainly instead of implying it is done. ' +
  'If no action was requested and your reply above is accurate, end your turn with an empty reply — no placeholder such as "(no reply needed)".\n' +
  NUDGE_NOTICE_RULES +
  '\n</action_delivery_check>';
