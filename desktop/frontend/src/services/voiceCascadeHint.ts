/**
 * 「主模型语音」通话每一轮带给主模型的一次性提示(POST /agent/runs 的 ephemeral_hint)。
 * 只进这一轮的模型上下文,不写进对话消息、不回放进之后的轮次(随 run 的输入记在 agent_runs.input 里);挂在本轮开头那条
 * 用户消息尾部,插话(steer)之后仍在。会话的系统提示不改,挂断后在输入框打字,模型照常写长文。
 * tangu-agent/scripts/live-harness.mjs 的 cascade 场景按正则从本文件读这段原文,改写法(不再是单个模板字符串)要同步那边。
 */
export const CASCADE_VOICE_HINT = `Voice call: the user is talking to you by voice. Your reply is read aloud sentence by sentence as you write it, and the full text is also shown on screen.
- Start with one short sentence: the answer itself, or what you are about to do.
- Speak plainly in short sentences. Never read out file paths, URLs, IDs, code, commands, tables or long lists.
- When the answer needs any of those, say one sentence about it (for example "I've put the steps on screen") and write the details after that; they are shown, not read.
- Keep using tools as usual. Before a step that takes a while, say in a few words what you are doing.
- If the user interrupts with a correction or a new request, follow the latest thing they said.`
