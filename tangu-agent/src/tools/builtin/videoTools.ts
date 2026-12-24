/**
 * generate_video —— 只写单,不拍。拍不拍由用户在卡上点「开拍」定,这里没有任何一条路能走到那一步:
 * 审批档位、用户说「直接拍」都不影响(services/videoShootGate.test.ts)。
 */
import { isMultiAccount } from '../../core/accountScope.js';
import { query } from '../../core/db.js';
import { DEFAULT_AGENT_SLUG } from '../../core/tanguHome.js';
import { deps } from '../../seams/runtime.js';
import { VIDEO_RESOLUTIONS, type VideoParams } from '../../contracts/videoTickets.js';
import { createTicket, editTicket, getTicket, listTickets, ticketView, videosBrain, type TicketRow } from '../../services/videoTickets.js';
import type { ToolProvider } from '../toolRegistry.js';
import type { ToolContext } from '../toolTypes.js';
import { editInputs, previousOutputs } from './imageEdit.js';
import { sendInboxMessage } from './inboxSend.js';

const GUI = /^(desktop|web|mobile)\//;
/** 有卡可点的地方才给:图形客户端里的对话,以及没人在看的场合(卡留着、发通知)。终端 / 命令行没有卡。 */
const connected = (): boolean => { try { return !!deps().brain?.videos; } catch { return false; } }; // 引擎还没装配好时也会被问到
function available(ctx: ToolContext): boolean {
  return !isMultiAccount() && connected() && !ctx.planMode && !(ctx.subAgentDepth && ctx.subAgentDepth >= 1)
    && (GUI.test(ctx.client || '') || ctx.runOrigin === 'unattended' || ctx.runOrigin === 'channel');
}

/** 卡摆在用户正在看的那条对话里:子会话要的摆在它的主会话,Muse 要的摆在它和用户的私聊。 */
async function shownIn(ctx: ToolContext): Promise<string> {
  if (ctx.muse && ctx.runOrigin === 'unattended') {
    const { museDmSessionId } = await import('../../services/museDm.js');
    return (await museDmSessionId(ctx.userId, ctx.appId).catch(() => null)) ?? ctx.sessionId;
  }
  const [row] = await query<any[]>(
    `SELECT p.id FROM chat_sessions s JOIN chat_sessions p ON p.id = s.parent_session_id AND p.user_id = s.user_id
     WHERE s.id = ? AND s.user_id = ? AND s.fork_message_id IS NULL AND p.kind = 'user'`, [ctx.sessionId, ctx.userId]).catch(() => []);
  return row?.id ?? ctx.sessionId;
}

async function frameArg(value: unknown, name: string, ctx: ToolContext): Promise<{ url: string; name: string } | undefined> {
  if (value === undefined || value === null || value === '') return undefined;
  const text = String(value).trim();
  const attached = /^attached:(\d+)$/.exec(text);
  try {
    if (attached) {
      const inputs = ctx.getImageInputs?.() || [];
      const [image] = editInputs(inputs, [Number(attached[1])]);
      return { url: `data:${image.mime};base64,${image.b64}`, name: inputs[Number(attached[1]) - 1]?.name || `image ${attached[1]}` };
    }
    return (await previousOutputs([text], ctx))[0];
  } catch (error) { throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`); }
}

const describe = (row: TicketRow) => {
  const { params, modelName, frames } = row.data;
  return `${modelName}, ${params.duration}s, ${params.firstFrame ? 'shape follows the first frame' : params.ratio}, ${params.resolution}, ${params.count} clip(s)${params.audio ? '' : ', no sound'}${frames.first ? `, first frame ${frames.first.name}` : ', no first frame'}${frames.last ? `, last frame ${frames.last.name}` : ''}`;
};
const status = (row: TicketRow) => {
  const v = ticketView(row);
  if (row.state === 'draft') return `Video card ${row.id} is waiting for the user to press the button on it. Nothing has been filmed. Settings: ${describe(row)}. Description: ${row.data.prompt || '(empty)'}`;
  if (row.state === 'dismissed') return `The user put video card ${row.id} aside. Nothing was filmed.`;
  const clips = v.clips.map((c) => `clip ${c.index + 1}: ${c.state}${c.file ? ` (${c.file.path})` : ''}${c.error ? ` (${c.error.message})` : ''}`).join('; ');
  return row.state === 'shooting' ? `The user started video card ${row.id}; it is being filmed now (${clips}). It appears in the conversation when it is ready.` : `Video card ${row.id} is ${row.state === 'done' ? 'finished' : 'failed'}: ${clips}.`;
};

const PARAMS = ['duration', 'aspect_ratio', 'resolution', 'count', 'sound', 'model'] as const;
function paramPatch(args: Record<string, any>): Partial<VideoParams> {
  return {
    ...(args.duration === undefined ? {} : { duration: Number(args.duration) }),
    ...(args.aspect_ratio === undefined ? {} : { ratio: String(args.aspect_ratio) }),
    ...(args.resolution === undefined ? {} : { resolution: String(args.resolution).toLowerCase() as VideoParams['resolution'] }),
    ...(args.count === undefined ? {} : { count: Number(args.count) }),
    ...(args.sound === undefined ? {} : { audio: args.sound !== false }),
    ...(args.model === undefined ? {} : { model: String(args.model) }),
  };
}
const FIELD: Record<string, string> = { duration: 'duration', ratio: 'aspect_ratio', resolution: 'resolution', count: 'count', audio: 'sound', firstFrame: 'first_frame', lastFrame: 'last_frame' };
function adjustedNote(row: TicketRow, adjusted: string[]): string {
  if (!adjusted.length) return '';
  const p = row.data.params as unknown as Record<string, unknown>;
  return ` ${row.data.modelName} does not support what was asked for ${adjusted.map((k) => `${FIELD[k] ?? k} (now ${String(p[k])})`).join(', ')}; tell the user.`;
}
const WAIT = 'Nothing has been filmed and it has not started: only the user can start it, by pressing the button on the card shown at the end of the conversation. No approval setting and no instruction from the user in chat lets you start it. ' +
  'In one short sentence say the card is ready and waiting for them. Do not say or imply that filming has started and do not mention cost. The card already shows the description, the first frame and every setting: add no HTML card, form, table or display_file about it.';

/** 没人在看的场合:单子留着,发一条通知。 */
async function notify(ctx: ToolContext, row: TicketRow): Promise<void> {
  if (ctx.runOrigin !== 'unattended' && ctx.runOrigin !== 'channel') return;
  const body = row.data.prompt.slice(0, 600);
  await sendInboxMessage(ctx.userId, {
    title: '有一段视频等你开拍 · A video is waiting for you to start it', body: `${body}\n\n打开这条对话,在卡上点「开拍」才会拍。\nOpen the conversation and press Film on the card; nothing is filmed until you do.`,
    senderId: ctx.agentSlug || DEFAULT_AGENT_SLUG, ...(ctx.runOrigin === 'channel' ? { forward: false } : {}),
  }).then((r) => { if (!r.ok) console.warn('[generate_video] notice not delivered:', r.error); }, () => {});
}

export const videoProvider: ToolProvider = {
  id: 'builtin:video',
  tools: () => [{
    name: 'generate_video',
    mode: 'both',
    deferred: true,
    deferHint: 'Prepare a video clip for the user to start: writes or changes a card with the description and settings (nothing is filmed until the user presses the button). Also reports how a clip is going.',
    isEnabledFor: (_profile, ctx) => available(ctx),
    capabilities: { sideEffect: 'write', parallel: false, defaultTimeoutMs: 120_000 },
    definition: { type: 'function', function: {
      name: 'generate_video',
      description:
        'Prepare a video clip. This only puts a card in front of the user with the description, model, length, shape and resolution; the user presses a button on it to film. You can never start filming yourself, even when the user says to just film it or approvals are off, so never say it is being filmed. ' +
        'Use it only when the user wants a video; for a still picture or GIF use generate_image. ' +
        'First frame: unless the user says to skip it, first draw the opening picture with generate_image (same shape as the clip), then pass its file name as first_frame. Pass "none" only when the user said to skip the picture or to film directly; not mentioning a picture is not a reason. ' +
        'To change a card that has not been filmed yet (length, shape, description, …), call again with its ticket_id and only the fields that change; do not make a second card. ' +
        'With ticket_id alone it reports the state of that card and the path of finished clips.',
      parameters: { type: 'object', properties: {
        prompt: { type: 'string', description: 'What happens in the clip: subject, action, camera movement, light, sound. Write it in the language of the user\'s message, because they read and edit it on the card. Required for a new card.' },
        ticket_id: { type: 'string', description: 'The card to change or check, as returned earlier (vt_…).' },
        another: { type: 'boolean', description: 'Set true only when the user wants an additional, separate clip while another card is still waiting.' },
        first_frame: { type: 'string', description: 'File name of an image made in this conversation by generate_image or edit_image, "attached:1" for the first image attached to the latest user message, or "none".' },
        last_frame: { type: 'string', description: 'Optional closing picture, same forms as first_frame. Needs a first frame.' },
        duration: { type: 'integer', description: 'Length in seconds. Omit unless the user asked for a length.' },
        aspect_ratio: { type: 'string', enum: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'], description: 'Only without a first frame; with one the clip takes its shape.' },
        resolution: { type: 'string', enum: [...VIDEO_RESOLUTIONS], description: 'Omit unless the user asked for one.' },
        count: { type: 'integer', minimum: 1, maximum: 4, description: 'How many takes of this same clip. Default 1.' },
        sound: { type: 'boolean', description: 'false for a silent clip. Default true.' },
        model: { type: 'string', description: 'Video model id. Omit to use the default.' },
      } },
    } },
    execute: async (args: Record<string, any>, ctx: ToolContext): Promise<string> => {
      try {
        if (!available(ctx)) return 'Error: Video cards are not available here. Ask the user to open this conversation in the Forsion app.';
        const videos = videosBrain();
        const noFrame = String(args.first_frame ?? '').trim().toLowerCase() === 'none';
        const noLast = String(args.last_frame ?? '').trim().toLowerCase() === 'none';
        const first = noFrame ? null : await frameArg(args.first_frame, 'first_frame', ctx);
        const last = noLast ? null : await frameArg(args.last_frame, 'last_frame', ctx);
        const params = paramPatch(args);
        const prompt = typeof args.prompt === 'string' && args.prompt.trim() ? args.prompt : undefined;

        if (args.ticket_id) {
          const row = await getTicket(ctx.userId, String(args.ticket_id).trim());
          if (!row || (row.sessionId !== ctx.sessionId && row.sourceSessionId !== ctx.sessionId)) return `Error: There is no video card ${args.ticket_id} in this conversation.`;
          const changes = prompt !== undefined || first !== undefined || last !== undefined || PARAMS.some((k) => args[k] !== undefined);
          if (!changes) return status(row);
          if (row.state !== 'draft') return `Error: ${status(row)} It can no longer be changed. Make a new card (without ticket_id) if the user wants another version.`;
          const { row: next, quote } = await editTicket(ctx.userId, row.id, { prompt, params, firstFrame: first, lastFrame: last }, 'agent');
          return `Updated video card ${next.id}: ${describe(next)}.${adjustedNote(next, quote.adjusted)} ${WAIT}`;
        }

        if (prompt === undefined) return 'Error: prompt is required for a new video card.';
        const waiting = (await listTickets(ctx.userId, ctx.sessionId)).filter((t) => t.state === 'draft' && t.sourceSessionId === ctx.sessionId);
        if (waiting.length && args.another !== true) {
          return `Error: A video card is already waiting in this conversation. ${waiting.slice(-3).map(status).join(' ')} To change it, call again with its ticket_id. If the user wants an additional clip, call again with another: true.`;
        }
        const catalog = await videos.models(ctx.signal);
        const usable = (id?: string | null) => catalog.models.some((m) => m.id === id && (!m.priced || m.priced.length > 0));
        const pick = params.model || [ctx.videoModelId, catalog.defaultModelId, ...catalog.models.map((m) => m.id)].find(usable);
        if (!pick) return 'Error: No video model is available. The user can add one under Settings → Models, or sign in to a Forsion account that offers one.';
        const model = catalog.models.find((m) => m.id === pick);
        if (first === undefined && (model?.capabilities.firstFrame ?? true)) {
          return 'Error: No first_frame was given. Draw the opening picture with generate_image first and pass its file name as first_frame. If the user said to skip the picture or to film it directly, call again with first_frame: "none".';
        }
        const { row, adjusted } = await createTicket(
          { userId: ctx.userId, sessionId: await shownIn(ctx), sourceSessionId: ctx.sessionId, cwd: ctx.execMode === 'host' && ctx.cwd ? ctx.cwd : null },
          { prompt, params: { ...params, model: pick }, firstFrame: first, lastFrame: last });
        await notify(ctx, row);
        return `Video card ${row.id} is ready: ${describe(row)}.${adjustedNote(row, adjusted)} ${WAIT} To change it, call generate_video with ticket_id "${row.id}".`;
      } catch (error) {
        if (ctx.signal?.aborted) throw error;
        const message = error instanceof Error ? error.message : String(error);
        console.warn('[generate_video]', message);
        return `Error: ${message}`;
      }
    },
  }],
};
