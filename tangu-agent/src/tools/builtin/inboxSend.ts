/**
 * inbox_send —— agent 给用户收件箱(Inbox Space)发消息(即时投递)。
 *
 * 可见性:本地限定(profile.capabilities.hostExec;云端 worker/ai-studio 不可见,快照零扰动)。
 * 频控 20 条/小时(失控 agent 防刷屏)。定时投递(deliver_at)已下线——定时提醒改走自动化
 * (manage_automation 的 at/every 触发 + notify 动作:触发时刻插入,通道推送/系统通知全通)。
 * 不进 PLAN_MODE_TOOLS(写操作;Muse 走 planMode 白名单故对 Muse 不可见——要给 Muse 用时再白名单)。
 *
 * sendInboxMessage = 投递内核(落库+频控+通道转发),本工具与自动化 notify 动作共用。
 */
import { v4 as uuidv4 } from 'uuid';
import { query } from '../../core/db.js';
import type { ToolProvider } from '../toolRegistry.js';
import type { ToolContext } from '../toolTypes.js';
import { DEFAULT_AGENT_SLUG } from '../../core/tanguHome.js';
import { forwardInboxToChannels } from '../../channels/forward.js';
import { agentMessageHub, type AgentMessageOutcome } from '../../channels/agentMessages.js';
import { standInOf } from '../../services/accessDomain.js';
import { workspaceRun } from '../../workspace/runs.js';

const MAX_PER_HOUR = 20;
/** 正文上限(工具入口超了报错让模型缩短 —— 任务卡在末尾,静默截断会先截掉它;投递内核仍按它截,自动化 notify 行为不变)。 */
const MAX_BODY = 4000;
/** Muse 的发信人 id(与 agent slug 同名)。它的消息缺省**不**转发到微信/TG/QQ(M12):后台产出可能一小时几条,
 *  手机上全推就是打扰;只有 urgent 与日报走通道。 */
export const MUSE_SENDER_ID = 'muse';

/** 去掉模型写的文本里会被桌面当成 Muse 待办 id 的 `todo: <id>` 头行(与 suggest.ts 的 HEADER + APPROVAL_ID_RE 同口径)。
 *  桌面对 Muse 来信 / 私聊待办消息信任 `todo:` 头(「交给 Muse 执行」= 批准那条待办),只有引擎自己拼的卡能带它 ——
 *  否则模型在正文里夹一张围栏、填另一条待办的 id,用户看到的任务书和实际批准的不是一回事(Codex 10-18 评审 #1)。
 *  ponytail: 按行剥,不认围栏 —— 围栏解析两边各一份,按行剥不怕两边对不齐;代价是正文里恰好整行写成 `todo: abc` 的也会被剥掉。 */
export function stripTodoHeaders(md: string): string {
  return md.replace(/^[^\S\n]*todo[^\S\n]*:[^\S\n]*[A-Za-z0-9_-]{1,64}[^\S\n]*$\n?/gim, ''); // [^\S\n] = 桌面 \s 去掉换行(含 NBSP / 全角空格)
}

export interface InboxSendResult { ok: boolean; error?: string; id?: string }

/** 投递内核:频控+落库+通道转发。senderId 缺省=默认 agent;自动化 notify 传 `automation:<ruleId>`。
 *  forward 缺省 = 非 Muse 发信人都转发;urgent=true 强制转发。
 *  maxBody 缺省 4000(工具入口的防刷屏上限);引擎自己拼的正文(TODO 投影 = detail + 任务卡)放宽,免得卡被截断成半截代码块。 */
/** 转发到通道的裁决:urgent 强制转发(高于显式 forward:false,与注释一致 —— Codex 09-11 P2);
 *  否则显式 forward 说了算;都没说 = 非 Muse 发信人转发。 */
export function shouldForward(msg: { forward?: boolean; urgent?: boolean }, senderId: string): boolean {
  return !!msg.urgent || (msg.forward ?? senderId !== MUSE_SENDER_ID);
}

export async function sendInboxMessage(
  userId: string,
  msg: { title: string; body?: string; en?: { title: string; body: string }; senderId?: string; forward?: boolean; urgent?: boolean; maxBody?: number; thread?: { kind: 'quota-pause'; pauseId: string } },
  occurrence?: string,
): Promise<InboxSendResult> {
  const title = String(msg.title || '').trim().slice(0, 200);
  if (!title) return { ok: false, error: 'Error: title 必填' };
  const body = String(msg.body || '').trim().slice(0, msg.maxBody ?? MAX_BODY);
  const senderId = String(msg.senderId || DEFAULT_AGENT_SLUG).slice(0, 64);
  try {
    if (occurrence && (await query<any[]>('SELECT id FROM inbox_messages WHERE id = ? AND user_id = ?', [occurrence, userId])).length)
      return { ok: true };
    // 方言无关的窗口计数(muse_todos 同款 cutoff 法;禁 PG 专有 make_interval/::int)。
    const cutoff = new Date(Date.now() - 3600_000).toISOString().slice(0, 19).replace('T', ' ');
    const cntRows = await query<any[]>(
      `SELECT COUNT(*) AS n FROM inbox_messages WHERE user_id = ? AND sender_kind = 'agent' AND created_at >= ?`,
      [userId, cutoff],
    );
    if ((Number(cntRows?.[0]?.n) || 0) >= MAX_PER_HOUR) {
      return { ok: false, error: `已达本小时收件箱发送上限(${MAX_PER_HOUR} 条),请稍后再发或合并内容。` };
    }
    const id = occurrence ?? uuidv4();
    // en / thread 只有引擎自己写的信才带(inbox_send 工具不透传):界面凭 thread 挂卡,模型写不出来
    if (msg.en || msg.thread) await query(
      `INSERT INTO inbox_messages (id, user_id, title, body, title_en, body_en, thread, sender_kind, sender_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'agent', ?)`,
      [id, userId, title, body, msg.en?.title ?? null, msg.en?.body ?? null, msg.thread ? JSON.stringify(msg.thread) : null, senderId],
    );
    else await query(
      `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id)
       VALUES (?, ?, ?, ?, 'agent', ?)`,
      [id, userId, title, body, senderId],
    );
    const forward = shouldForward(msg, senderId);
    if (forward) forwardInboxToChannels({ userId, title, body, senderKind: 'agent', senderId });
    return { ok: true, id };

  } catch (e: any) {
    return { ok: false, error: `Error: ${e?.message || e}` };
  }
}

/** Muse cycles, subagents, stand-ins, workspace tasks and runs started from a chat channel only write to the inbox. */
export function mayMessageChannel(ctx: ToolContext): boolean {
  return !ctx.muse && !((ctx.subAgentDepth ?? 0) >= 1) && ctx.runOrigin !== 'channel' && !standInOf(ctx) && workspaceRun(ctx.runId)?.domain.role !== 'work';
}
const channelsFor = (ctx: ToolContext) => (mayMessageChannel(ctx) ? agentMessageHub()?.agentMessageKinds() ?? [] : []);

function outcomeText({ result, channel }: AgentMessageOutcome, asked: string | undefined, name: (kind?: string) => string): string {
  const on = name(channel);
  switch (result) {
    case 'sent': return asked && asked !== channel
      ? `Saved to the inbox and sent to the user on ${on}, because ${name(asked)} cannot reach them right now. It is delivered. Do not send it again.`
      : `Saved to the inbox and sent to the user on ${on}.`;
    case 'forwarded': return `Saved to the inbox. The user's inbox forwarding also sends it to ${on}.`;
    case 'unconfirmed': return `Saved to the inbox and passed to ${on}, but it is not certain that it arrived. Do not send it again.`;
    case 'failed': return `Saved to the inbox. Not sent to a channel: ${on} did not accept it.`;
    case 'computer': return 'Saved to the inbox. Not sent to a channel: the user is at the computer.';
    case 'limit': return 'Saved to the inbox. Not sent to a channel: 3 messages already went out in the last hour. Do not try again this hour.';
    case 'unreachable': return 'Saved to the inbox. Not sent to a channel: none can reach the user right now.';
    case 'off': return 'Saved to the inbox. Not sent to a channel: channel messages are turned off right now.';
  }
}

export const inboxSendProvider: ToolProvider = {
  id: 'builtin:inbox_send',
  tools: () => [
    {
      name: 'inbox_send',
      mode: 'both',
      // 本地限定(云端 no-op)。Muse 周期(10-18 方案 B):做好的成品走这里、要用户回话的走 message_user。
      // notify 从此只管日报发不发(方案页「日报:每天一封 / 不发」),不再拦成品信 —— 09-10 P2-10 那条「绕过 digest」随之不成立。
      // Muse 派出去的子代理不可见。
      isEnabledFor: (profile, ctx) => !!profile.capabilities.hostExec && (!(ctx as any).muse || !((ctx.subAgentDepth || 0) >= 1)),

      definition: {
        type: 'function',
        function: {
          name: 'inbox_send',
          // E1 三段式(§五)。ponytail: 上限 905B,不是 600 —— 下面的 ```forsion-task 围栏是**被解析的
          // 格式契约**(桌面端 TaskCards 按它解析),连同示例字段逐字留着,只压它周围的散文。
          // 再往下压就得动围栏本身 = §六 P08 说的「未标注的产品收窄」,不做。
          description:
            "Send the user a message in their inbox (the app's notification center) — results, reminders or " +
            'follow-ups they should notice outside this conversation, not a substitute for replying here. ' +
            `The body (max ${MAX_BODY} chars) renders as an Amadeus note: a short document leading with the conclusion, full markdown ` +
            '(tables, callouts, math, code), `![[note]]` vault embeds, absolute paths for other files. ' +
            'For a one-click follow-up, end the body with up to two task cards (run in a new session, hand to Muse, or ignore):\n' +
            '```forsion-task\ntitle: Short task title\ntldr: One line for the user (optional)\n---\n' +
            'Self-contained brief for a fresh session: paths, symptoms, acceptance criteria.\n```\n' +
            'Add `track: true` when it needs follow-up over days rather than now. ' +
            'A ```forsion-button block can reference a manual automation rule id.\n' +
            'Delivery is immediate — for a future or recurring reminder use manage_automation instead.',
          parameters: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'Concise message title shown in the inbox list' },
              body: { type: 'string', description: 'Optional message body (markdown; rendered by the Amadeus note renderer, see above)' },
            },
            required: ['title'],
          },
        },
      },
      definitionFor: (ctx) => {
        const base = inboxSendProvider.tools()[0].definition!;
        const kinds = channelsFor(ctx);
        if (!kinds.length) return base;
        const fn = base.function;
        // The model took the inbox itself for an instant alert and picked `none` for failures, so the text says who sees what.
        // One case for each kind of run: with both in one text, the model followed one and dropped the other.
        const when = ctx.runOrigin === 'unattended'
          ? 'Nobody is watching this run, and a user who is away learns of a problem only through a channel: pick one when the message reports a failure or something that needs them. When everything is as expected, pick `none`.'
          : 'They cannot see this conversation once they leave the computer: when they say they are going out and need the result, send it with `channel` before you give your final reply.';
        const plugins = kinds.filter((c) => c.name.en.toLowerCase() !== c.kind).map((c) => `${c.kind} is ${c.name.en}`).join(', ');
        return {
          ...base,
          function: {
            ...fn,
            description: `${fn.description}\nThe inbox is only seen at the computer. With \`channel\` the message also reaches the user's phone. ${when}`,
            parameters: {
              ...fn.parameters,
              properties: {
                ...fn.parameters.properties,
                // Required, with `none` as an answer: left optional, the model skipped it even for a backup that had failed for days.
                channel: {
                  type: 'string',
                  enum: [...kinds.map((c) => c.kind), 'none'],
                  description: "Chat channel that also takes this message to the user's phone. Pick one when something in it went wrong or needs attention, "
                    + 'when a long task finished, or for a result they are waiting for. '
                    + 'Pick `none` when a routine check found nothing unusual, or the message can wait until they open the app. '
                    + `While they are at the computer the message stays in the inbox either way.${plugins ? ` (${plugins})` : ''}`,
                },
                user_asked: {
                  type: 'boolean',
                  // Someone who just said they are leaving still counts as at the computer for a few minutes.
                  description: 'True only when the user asked in this conversation to be messaged on their phone or a channel, or said they are going out and need the result. '
                    + 'It is then sent even while they are at the computer.',
                },
              },
              required: [...fn.parameters.required, 'channel'],
            },
          },
        };
      },
      execute: async (args, ctx) => {
        const body = String(args.body || '').trim();
        if (body.length > MAX_BODY) {
          return `Error: body is ${body.length} characters; the inbox limit is ${MAX_BODY}. Shorten it (keep any task cards at the end) and send again.`;
        }
        const senderId = ctx.agentSlug || DEFAULT_AGENT_SLUG;
        const r = await sendInboxMessage(ctx.userId, {
          title: String(args.title || ''),
          // Muse 的信桌面信任 `todo:` 头(InboxBody museMail);模型写的这封不许带(10-18 起 Muse 周期能用本工具了)
          body: senderId === MUSE_SENDER_ID ? stripTodoHeaders(body) : body,
          senderId,
        });
        if (!r.ok) return r.error || 'Error: send failed';
        const kinds = channelsFor(ctx);
        const channel = kinds.find((c) => c.kind === args.channel)?.kind;
        // Asked for a message on a channel but not which one: the hub picks.
        if (r.id && (channel || (kinds.length && args.channel !== 'none' && args.user_asked === true))) {
          const outcome = await agentMessageHub()!.deliverAgentMessage({
            inboxId: r.id, userId: ctx.userId, title: String(args.title || ''), body, senderId, sessionId: ctx.sessionId,
            channel, userAsked: args.user_asked === true, forwarded: shouldForward({}, senderId),
          }).catch((): null => null);
          if (!outcome) return 'Saved to the inbox. Not sent to a channel because of an internal error.';
          return outcomeText(outcome, channel, (kind) => kinds.find((c) => c.kind === kind)?.name.en ?? kind ?? 'the channel');
        }
        return `已投递到用户收件箱：「${String(args.title || '').trim().slice(0, 200)}」。`;
      },
    },
  ],
};
