/** TUI 状态机：把 agent 事件流归约成可渲染的 transcript + 流式块 + 状态/用量/审批。 */
import type { UiState, UiAction, Block, TranscriptItem } from './types.js';
import { L } from './i18n.js';

export const initialState: UiState = {
  items: [],
  nextId: 1,
  live: null,
  busy: false,
  status: { state: 'idle', iteration: 0 },
  usage: { total: 0, cost: 0, cached: 0, lastPrompt: 0 },
  approval: null,
  inquiry: null,
  todos: [],
};

/** 取末块若为 text 则在其上追加，否则新开一个 text 块（不可变更新）。 */
function appendToText(blocks: Block[], delta: string): Block[] {
  const last = blocks[blocks.length - 1];
  if (last && last.type === 'text') {
    const next = blocks.slice(0, -1);
    next.push({ type: 'text', text: last.text + delta });
    return next;
  }
  return [...blocks, { type: 'text', text: delta }];
}

function appendToReasoning(blocks: Block[], delta: string): Block[] {
  const last = blocks[blocks.length - 1];
  if (last && last.type === 'reasoning') {
    const next = blocks.slice(0, -1);
    next.push({ type: 'reasoning', text: last.text + delta });
    return next;
  }
  return [...blocks, { type: 'reasoning', text: delta }];
}

/** 把进行中的 live 块封装成一个已定稿的 assistant 项（若有内容）。 */
function flushLive(state: UiState, content?: string): { items: TranscriptItem[]; nextId: number } {
  let blocks = state.live ?? [];
  if (content) {
    // The engine can join separately streamed text blocks with paragraph breaks.
    // Match the text already shown in order before appending the terminal-only tail.
    let cursor = 0;
    for (const block of blocks) {
      if (block.type !== 'text' || !block.text.trim()) continue;
      const shown = block.text.trim();
      const at = content.indexOf(shown, cursor);
      if (at !== -1) cursor = at + shown.length;
    }
    const tail = content.slice(cursor);
    if (tail.trim()) blocks = appendToText(blocks, tail);
  }
  if (!blocks.length) return { items: state.items, nextId: state.nextId };
  const item: TranscriptItem = { id: state.nextId, kind: 'assistant', blocks };
  return { items: [...state.items, item], nextId: state.nextId + 1 };
}

export function reducer(state: UiState, action: UiAction): UiState {
  switch (action.type) {
    case 'ADD_USER':
      return {
        ...state,
        items: [...state.items, { id: state.nextId, kind: 'user', text: action.text }],
        nextId: state.nextId + 1,
      };

    case 'ADD_NOTICE':
      return {
        ...state,
        items: [
          ...state.items,
          { id: state.nextId, kind: 'notice', text: action.text, tone: action.tone || 'info', ...(action.variant ? { variant: action.variant } : {}) },
        ],
        nextId: state.nextId + 1,
      };

    case 'START_LIVE':
      return { ...state, live: [], busy: true, status: { state: 'running', iteration: 0 } };

    case 'APPEND_TEXT':
      return { ...state, live: appendToText(state.live ?? [], action.delta) };

    case 'APPEND_REASONING':
      return { ...state, live: appendToReasoning(state.live ?? [], action.delta) };

    case 'TOOL_CALL':
      return {
        ...state,
        live: [
          ...(state.live ?? []),
          { type: 'tool', id: action.id, name: action.name, args: action.args, done: false },
        ],
      };

    case 'TOOL_RESULT': {
      if (!state.live) return state;
      return {
        ...state,
        live: state.live.map((b) =>
          b.type === 'tool' && b.id === action.id
            ? { ...b, result: action.result, isError: action.isError, done: true }
            : b,
        ),
      };
    }

    case 'USAGE':
      return {
        ...state,
        usage: { total: state.usage.total + action.tokens, cost: state.usage.cost + action.cost, cached: state.usage.cached + action.cached, lastPrompt: action.prompt || state.usage.lastPrompt },
        status: { ...state.status, iteration: action.iteration },
      };

    case 'STATUS':
      if (action.phase === 'checkpoint_wait' && action.stage === 'done') {
        return state.status.phase === action.phase ? { ...state, status: { ...state.status, phase: undefined } } : state;
      }
      return {
        ...state,
        status: {
          state: action.state ?? state.status.state,
          iteration: action.iteration ?? state.status.iteration,
          phase: action.phase ?? state.status.phase,
        },
      };

    case 'APPROVAL':
      return { ...state, approval: action.approval };

    case 'APPROVAL_CLEAR':
      return { ...state, approval: null };

    case 'INQUIRY':
      return { ...state, inquiry: action.inquiry };

    case 'INQUIRY_CLEAR':
      return { ...state, inquiry: null };

    case 'TODO':
      return { ...state, todos: action.todos };

    // 群聊:封存当前发言人的 live 气泡为一条 assistant 项,再追加一行分隔提示(发言人头/投票/结束)。
    // 顺序发言 → 一次只一个 speaker 在流,故无需按 agentId 路由;靠"切发言人时 flush"分隔气泡。
    case 'GROUP_NOTE': {
      const { items, nextId } = flushLive(state);
      return {
        ...state,
        items: [...items, { id: nextId, kind: 'notice', text: action.text, tone: action.tone || 'info' }],
        nextId: nextId + 1,
        live: [],
      };
    }

    // 插话注入点:引擎已把此前的助手内容定稿落库(finalizeAssistantMessage)、插话作为 user 行落库 → 界面同序:
    // 先封存 live 气泡,再追加用户气泡,live 置空继续接新一段输出(仍在运行,busy 不变)。
    case 'TURN_BOUNDARY': {
      const flushed = flushLive(state);
      let nextId = flushed.nextId;
      const users: TranscriptItem[] = action.userTexts
        .filter((t) => t.trim())
        .map((text) => ({ id: nextId++, kind: 'user' as const, text }));
      return { ...state, items: [...flushed.items, ...users], nextId, live: state.live ? [] : state.live };
    }

    case 'DONE': {
      const { items, nextId } = flushLive(state, action.content);
      return {
        ...state,
        items,
        nextId,
        live: null,
        busy: false,
        approval: null,
        inquiry: null,
        status: { state: 'idle', iteration: 0 },
      };
    }

    case 'ERROR': {
      const flushed = flushLive(state, action.content);
      const tone = action.aborted ? 'warn' : 'error';
      const text = action.aborted ? L('⏹ 已中止', '⏹ Aborted') : `✗ ${action.msg}`;
      return {
        ...state,
        items: [...flushed.items, { id: flushed.nextId, kind: 'notice', text, tone }],
        nextId: flushed.nextId + 1,
        live: null,
        busy: false,
        approval: null,
        inquiry: null,
        status: { state: 'idle', iteration: 0 },
      };
    }

    case 'CLEAR_ITEMS':
      return { ...state, items: [] };

    case 'RESET_SESSION':
      return {
        ...state,
        items: action.items ?? [],
        nextId: (action.items ?? []).reduce((m, it) => Math.max(m, it.id + 1), 1),
        live: null,
        busy: false,
        approval: null,
        inquiry: null,
        todos: [],
        status: { state: 'idle', iteration: 0 },
      };

    default:
      return state;
  }
}
