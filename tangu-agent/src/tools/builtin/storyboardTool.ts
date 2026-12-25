/**
 * edit_storyboard —— 看和改这条对话的分镜。只在点了它的名的插件模式里有(官方签名的插件才点得了,services/pluginModes.ts)。
 * 不拍、不选用哪一条、拍过的镜头不删。描述和参数在单子上,仍用 generate_video 改。
 *
 * 改之前核一遍:Agent 上次看到之后分镜变过(用户动了),这一步就不做,先把现在的样子给它。删镜头还要核它那几张没拍的单子:
 * 用户刚写了字的,不能当成没人动过收走。
 */
import type { Storyboard } from '../../contracts/storyboard.js';
import { VIDEO_RESOLUTIONS } from '../../contracts/videoTickets.js';
import { cardsOf, changeStoryboard, readStoryboard, StoryboardError, TroubleError } from '../../services/storyboard.js';
import { ticketView, VideoTicketError, type TicketRow } from '../../services/videoTickets.js';
import type { ToolProvider } from '../toolRegistry.js';
import type { ToolContext } from '../toolTypes.js';
import { cardsAvailable } from './videoCards.js';

export const STORYBOARD_TOOL = 'edit_storyboard';
export const hasStoryboard = (ctx: ToolContext): boolean => !!ctx.modeFace?.host.has(STORYBOARD_TOOL) && cardsAvailable(ctx);

/** 每条对话里 Agent 上次看到的:分镜第几版、镜头的单子各第几版。引擎重启就忘,那时先让它再看一眼。 */
const seen = new Map<string, { rev: number; cards: Map<string, number> }>();
function saw(sessionId: string, rev: number, cards: Map<string, number>): void { seen.delete(sessionId); seen.set(sessionId, { rev, cards }); if (seen.size > 500) seen.delete(seen.keys().next().value!); }
/** Agent 自己刚加了一张、写了一版:之前看到的就是上一版才算它看过。 */
export function agentWrote(sessionId: string, rev: number, card: TicketRow): void {
  const was = seen.get(sessionId);
  if (was?.rev === rev - 1 || rev === 1) saw(sessionId, rev, new Map(was?.cards).set(card.id, card.rev));
}
/** Agent 自己改了一张单子。 */
export const agentEdited = (card: TicketRow): void => { seen.get(card.sessionId)?.cards.set(card.id, card.rev); };

const quoted = (name: string): string => (name ? ` "${name}"` : '');
function shotLine(b: Storyboard, i: number, tickets: Map<string, TicketRow>): string {
  const s = b.shots[i], rows = s.cards.map((id) => tickets.get(id));
  const takes = rows.flatMap((r) => (r ? ticketView(r).clips.filter((c) => c.state !== 'failed' && c.state !== 'cancelled').map((c) => ({ ref: `video:${r.id}/${c.index}`, state: c.state })) : []));
  const there = rows.flatMap((r) => r ?? []).reverse(), last = there.find((r) => r.state === 'draft') ?? there[0];
  const picked = takes.findIndex((t) => t.ref === s.pick);
  const status = !last ? 'its video card is gone'
    : takes.length ? `filmed, ${takes.length} take(s)${takes.some((t) => t.state !== 'ready') ? ', still filming' : ''}${picked >= 0 ? `, the user chose take ${picked + 1}` : ''}${last.state === 'draft' ? ', another take is waiting' : ''}`
      : last.state === 'draft' ? 'not filmed' : last.state === 'dismissed' ? 'the user put its card aside' : last.state === 'failed' ? 'filming failed' : 'being filmed';
  return `${i + 1}. ${s.id}${quoted(s.name)}: ${status}. Card ${last?.id ?? s.cards[s.cards.length - 1]}${last?.state === 'draft' ? `, ${last.data.params.duration}s, ${last.data.frames.first ? 'has a first frame' : 'no first frame'}. Description: ${last.data.prompt.slice(0, 120) || '(empty)'}` : ''}`;
}
/** 把现在的分镜说给 Agent,并记下它看到的就是这一版。 */
export async function tellStoryboard(userId: string, sessionId: string, b: Storyboard): Promise<string> {
  const tickets = new Map((await cardsOf(userId, sessionId, b.shots.flatMap((s) => s.cards))).map((t) => [t.id, t]));
  saw(sessionId, b.rev, new Map([...tickets.values()].map((t) => [t.id, t.rev])));
  if (!b.shots.length) return 'The storyboard has no shots.';
  const { model, ratio, resolution } = b.film;
  return `Storyboard, ${b.shots.length} shot(s). Film settings: ${[model, ratio ?? 'shape from the first frames', resolution].filter(Boolean).join(', ')}.\n${b.shots.map((_s, i) => shotLine(b, i, tickets)).join('\n')}`;
}

export const storyboardProvider: ToolProvider = {
  id: 'builtin:storyboard',
  tools: () => [{
    name: STORYBOARD_TOOL,
    mode: 'both',
    isEnabledFor: (_profile, ctx) => hasStoryboard(ctx),
    capabilities: { sideEffect: 'write', parallel: false, defaultTimeoutMs: 120_000 },
    definition: { type: 'function', function: {
      name: STORYBOARD_TOOL,
      description:
        'Read or change the storyboard of this chat: the ordered shots of one film. The user sees it next to the chat and may change it at any time. It never films anything, and you cannot choose which take is used or remove a shot that has been filmed. ' +
        'To add a new shot, call generate_video with its name in "shot". To change the description, length or first frame of a shot, call generate_video with the ticket_id of its card.',
      parameters: { type: 'object', properties: {
        action: { type: 'string', enum: ['list', 'order', 'rename', 'remove', 'add', 'settings'], description: 'list: read it. order: put the shots in a new order. rename / remove: one shot. add: put a video card that already exists in this chat into the storyboard. settings: model, shape or resolution of the whole film; unfilmed shots that use the film settings follow.' },
        order: { type: 'array', items: { type: 'string' }, description: 'For order: the id (sh_…) of every shot, in the new order.' },
        shot: { type: 'string', description: 'For rename and remove: the shot id (sh_…).' },
        name: { type: 'string', description: 'For rename and add: a short name in the language of the user, such as "海面" or "Hallway".' },
        card: { type: 'string', description: 'For add: the video card id (vt_…).' },
        model: { type: 'string', description: 'For settings: video model id.' },
        aspect_ratio: { type: 'string', enum: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'], description: 'For settings. A shot with a first frame keeps the shape of that frame.' },
        resolution: { type: 'string', enum: [...VIDEO_RESOLUTIONS], description: 'For settings.' },
      }, required: ['action'] },
    } },
    execute: async (args: Record<string, any>, ctx: ToolContext): Promise<string> => {
      const { userId, sessionId } = ctx;
      const show = async (b: Storyboard, lead: string): Promise<string> => `${lead}${lead ? '\n' : ''}${await tellStoryboard(userId, sessionId, b)}`;
      try {
        if (!hasStoryboard(ctx)) return 'Error: This chat has no storyboard.';
        const b = await readStoryboard(userId, sessionId);
        if (args.action === 'list') return await show(b, '');
        if ((seen.get(sessionId)?.rev ?? 0) !== b.rev) return await show(b, 'Not changed: the storyboard is different from what you last saw, probably because the user changed it. This is how it is now. Call again only if the change still makes sense.');
        const did = async (next: Storyboard, what: string): Promise<string> => show(next, `${what} Nothing was filmed.`);
        switch (args.action) {
          case 'order': {
            const want: string[] = Array.isArray(args.order) ? args.order.map(String) : [];
            if (want.length !== b.shots.length || new Set(want).size !== want.length || want.some((id) => !b.shots.some((s) => s.id === id))) return await show(b, 'Error: order must list the id of every shot exactly once.');
            return await did(await changeStoryboard(userId, sessionId, { do: 'order', order: want, was: b.shots.map((s) => s.id) }, 'agent'), 'Reordered.');
          }
          case 'rename': case 'remove': {
            const s = b.shots.find((x) => x.id === String(args.shot ?? '').trim());
            if (!s) return await show(b, 'Error: There is no such shot.');
            if (args.action === 'remove' && (await cardsOf(userId, sessionId, s.cards)).some((t) => t.state === 'draft' && seen.get(sessionId)?.cards.get(t.id) !== t.rev))
              return await show(b, 'Not changed: the card of this shot is different from what you last saw, probably because the user changed it. This is how it is now. Remove it only if the user still wants that.');
            if (args.action === 'remove') return await did(await changeStoryboard(userId, sessionId, { do: 'remove', shot: s.id, cards: s.cards }, 'agent'), 'Removed.');
            if (typeof args.name !== 'string' || !args.name.trim()) return 'Error: name is required.';
            return await did(await changeStoryboard(userId, sessionId, { do: 'rename', shot: s.id, name: args.name, was: s.name }, 'agent'), 'Renamed.');
          }
          case 'add': {
            if (typeof args.card !== 'string' || !args.card.trim()) return 'Error: card is required. For a shot that has no card yet, call generate_video with its name in "shot".';
            return await did(await changeStoryboard(userId, sessionId, { do: 'add', card: args.card.trim(), name: typeof args.name === 'string' ? args.name : '' }, 'agent'), 'Added at the end.');
          }
          case 'settings': {
            const set = { ...(args.model ? { model: String(args.model) } : {}), ...(args.aspect_ratio ? { ratio: String(args.aspect_ratio) } : {}), ...(args.resolution ? { resolution: String(args.resolution).toLowerCase() as typeof VIDEO_RESOLUTIONS[number] } : {}) };
            if (!Object.keys(set).length) return 'Error: Give model, aspect_ratio or resolution.';
            return await did(await changeStoryboard(userId, sessionId, { do: 'film', set, was: b.film }, 'agent'), 'Film settings changed.');
          }
          default: return 'Error: Unknown action.';
        }
      } catch (error) {
        if (ctx.signal?.aborted) throw error;
        if (error instanceof StoryboardError && error.latest) return await show(error.latest, `Not changed: ${error.message} This is how it is now.`);
        const said = error instanceof Error ? error.message : String(error);
        if (!(error instanceof VideoTicketError)) console.warn(`[${STORYBOARD_TOOL}]`, said);
        return `Error: ${said}${error instanceof TroubleError ? ' Its shots are not lost. Tell the user, and do not build a new one.' : ''}`;
      }
    },
  }],
};
