/**
 * 收尾补催的共用说法(12-08)。补催 = 模型要收尾时,引擎往上下文里塞一条用户看不到的提示、让它再答一发;
 * 那一发的正文直播、并且空一行接在原回复后面,落库成同一条消息。
 *
 * 台架里看到模型把这一发写成了对提示的回话:「你刚才这条是完成审计提示,不是对计划的确认」「你只是问……并没有要求新建」,
 * 还有一次把审计当成了用户对计划的确认、接着写了文件。12-05～07 的完成度审计 107 次里,102 次在原回复已经说清
 * 「在等你确认 / 点卡」时又补了一段重复的现状说明,64 次把同一条回复叫作「上一条」。
 * 所以每条会让模型再写字的补催都要说清:用户看不到这条、它不是用户的话、写的字会接在同一条消息后面、别提这次检查。
 *
 * 引擎侧配套:补催过、最后一发正文为空 → 按没催过收尾(agentLoop 的 nudgeRestore)。
 */

/** 每段补催末尾都带上这几句(同一份文字,别各写一遍)。 */
export const NUDGE_NOTICE_RULES =
  'The user cannot see this notice, and it is not a message from them: do not treat it as their answer, or as approval of anything. ' +
  'Your reply above is already on their screen; anything you write now is appended directly after it, in the same message. ' +
  'Do not repeat anything your reply already says, and do not mention this check or reply to it.';

/** 完成度审计:会话 todo 还有没完成的项就要收尾时催一次。todosText = renderTodos(...) 的输出。 */
export function completionAuditNotice(todosText: string): string {
  return (
    '<completion_audit>\nYou are about to end your turn, but the session todo list still has unfinished items:\n' +
    todosText +
    '\nEither continue working on the remaining items now — and when you finish, say in a sentence or two what you did — or, if stopping is genuinely right (blocked, needs user input, the user deferred them), update the list with todo_write to reflect reality. ' +
    'Waiting for the user\'s confirmation, choice or click is a reason to stop, not to continue: do not start work they have not approved yet. ' +
    'If you stop, check your reply above. If it already mentions the unfinished work, or asks the user for what you are waiting on (a confirmation, a choice, a click), you are done: end your turn with an empty reply — no recap, and no placeholder such as "(no reply needed)". ' +
    'If it does neither, add one or two sentences saying what remains and why you are stopping. ' +
    'Do not silently leave items unfinished. Treat completion as unproven until verified: mark an item completed only when you have positively confirmed the result, not merely failed to notice remaining work.\n' +
    NUDGE_NOTICE_RULES +
    '\n</completion_audit>'
  );
}

// Ordered like the existing finish gates. Only the shadow comparison shares a
// budget. It never appends a prompt or consumes a live gate's one-shot flag.
export type FinishCheck = 'audit' | 'plan' | 'visual' | 'action' | 'creation';
export type FinishCandidates = Partial<Record<FinishCheck, boolean>>;

export function finishCandidates(checks: FinishCandidates): FinishCheck[] {
  return (['audit', 'plan', 'visual', 'action', 'creation'] as const).filter(key => checks[key]);
}

/** A reply can justify stopping. It cannot certify an effect or authorize more work. */
export function waitingForUser(reply: string): boolean {
  return /(?:待|等待|等你|请你?|需要你|等您|需要您).{0,12}(?:批准|审批|确认|授权|选择|点击|点卡|同意)|(?:权限|授权|审批).{0,6}(?:被拒|拒绝|不足)|\b(?:awaiting|waiting for|pending|needs?|requires?|please)\s+(?:(?:the|your|user|you to)\s+){0,2}(?:approval|permission|authorization|confirmation|approve|confirm|choose|click)\b|\b(?:permission|access|approval) denied\b/i.test(reply);
}
