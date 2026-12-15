/**
 * 白板工具(Amadeus 的 `.excalidraw.md`,Forsion-Xuan 画):board_read / board_edit / board_look / board_create。
 * 线上契约 contracts/board.ts;方案(仓根)docs/ToBeImproved/Xuan白板体验方案_2026-12-11 的 B 案。
 *
 * - board_read(只读,host + 云端):纯 Node 解析文件,按元素一行列给模型(搜索 / frame / 区域 / ids / 翻页),带 revision。
 *   这个会话写过这块板的话,先报「你上次写之后用户改了什么」(内存里按 会话 × 板 记一份快照,LRU 有界)。
 * - board_edit(写,同 write_file 审批档):经 client_cmd {ns:'board', op:'edit'} 交给跑 Xuan 的窗口做(补全元素、量字、
 *   布局、CAS 落盘、打开着的画板实时更新);只在客户端声明了 board.agent 时可见(toolRegistry 的 clientCapability 中央闸)。
 *   revision 对不上 = 一笔不写,引擎重读、把最新清单连同用户改动一起回给模型,让它重新规划(绝不合并)。
 * - board_look(只读):同一通道 op:'look',PNG 经 ctx.collectImage 回灌(与 desk_screenshot 同一条图像通道),图绝不进文字。
 * - board_create(写):纯 Node 新建空白板(字节与桌面「新建白板」一致),不覆盖;可选把 `![[X.excalidraw]]` 追加进一篇笔记。
 *
 * 写白板第一期只在本机 vault 上做(host + 本地 vault);云端 / 在线库只有 board_read。
 * ⚠️ 不设 defaultTimeoutMs 给两个客户端工具:等待上限全归 clientAck 的两段计时(同 plugin_sandbox),
 *    否则 registry 先判超时、窗口那边照样写了(模型以为失败、实际改了)。
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ToolProvider, ToolDef } from '../toolRegistry.js';
import type { ClientActionResult, ToolContext } from '../toolTypes.js';
import {
  BOARD_CAPABILITY, BOARD_NS, BOARD_SHAPES, formatBoardHead, parseBoardReply,
  type BoardEditArgs, type BoardEditReply, type BoardLookArgs, type BoardLookReply,
} from '../../contracts/board.js';
import { AmadeusNotFoundError } from '../../seams/cloudBrain.js';
import { fitImageUrlForModel } from '../../services/imageShrink.js';
import {
  BLANK_SCENE_JSON, BOARD_LIST_MAX_LIMIT, blankDrawing, boardSnapshot, findFrame, formatUserChanges, parseBoardScene, renderBoardListing,
  type BoardListOptions, type BoardScene, type BoardSnapshot,
} from '../../services/boardFile.js';
import { amadeusBoardReadable, amadeusBoardVault, hasCanvasFrontmatter, type BoardVaultAccess } from './amadeus.js';

/** 窗口那边要读盘、等字体、量字、布局、CAS 写、刷新打开的画板;clientAck 钳在 5–120s。 */
const EDIT_EXEC_MS = 60_000;
const LOOK_EXEC_MS = 45_000;
export const BOARD_MAX_OPS = 200;
export const BOARD_MAX_MERMAID = 20_000;
export const BOARD_MAX_GRAPH_NODES = 200;
const BOARD_MAX_GRAPH_EDGES = 400;
const BOARD_MAX_IDS = 200;
/** clientAck 的 body 上限是 64 000 字符(含外壳);参数本身留出余量。 */
const EDIT_ARGS_MAX_CHARS = 60_000;
const REVISION_RE = /^r[0-9a-z]+$/;

const clip = (s: unknown, max: number): string => String(s ?? '').replace(/[\r\n]+/g, ' ').slice(0, max);

// ── 路径 ──────────────────────────────────────────────────────────────────

type Resolved = { rel: string };

/** 模型给的路径 → vault 相对路径(正斜杠)。what='board':`X.excalidraw.md` / `X.excalidraw` / 无扩展名的 `X` 都认;
 *  what='note':普通 `.md` 笔记(缺扩展名补 `.md`),结构化文件拒。出 vault 一律拒。 */
export function resolveBoardPath(raw: unknown, access: BoardVaultAccess, what: 'board' | 'note' = 'board'): Resolved | { error: string } {
  const p = typeof raw === 'string' ? raw.trim() : '';
  if (!p) {
    return { error: what === 'board' ? 'path is required: the board\'s vault-relative path, e.g. "Plans/Architecture.excalidraw.md".' : 'the note path is empty.' };
  }
  let rel: string;
  if (access.kind === 'local') {
    const root = path.resolve(access.root);
    const r = path.relative(root, path.isAbsolute(p) ? path.resolve(p) : path.resolve(root, p));
    if (!r || r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r)) {
      return { error: `"${clip(p, 300)}" is outside the Amadeus vault (${root}); board tools only work on files inside it.` };
    }
    rel = r.split(path.sep).join('/');
  } else {
    if (p.startsWith('/') || path.isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p)) {
      return { error: `pass a vault-relative path such as "Plans/Architecture.excalidraw.md" (this vault is online and has no folder on this machine), not "${clip(p, 300)}".` };
    }
    const norm = path.posix.normalize(p.replace(/\\/g, '/')).replace(/^(\.\/)+/, '');
    if (!norm || norm === '.' || norm === '..' || norm.startsWith('../')) return { error: `"${clip(p, 300)}" is outside the Amadeus vault.` };
    rel = norm;
  }
  const hasExt = /\.[A-Za-z0-9]{1,8}$/.test(rel);
  if (what === 'board') {
    if (/\.excalidraw\.md$/i.test(rel)) return { rel };
    if (/\.excalidraw$/i.test(rel)) return { rel: `${rel}.md` };
    if (hasExt) return { error: `"${rel}" is not a whiteboard: whiteboards are .excalidraw.md files.` };
    return { rel: `${rel}.excalidraw.md` };
  }
  if (/\.(excalidraw|mindmap)\.md$/i.test(rel) || /\.(db|excalidraw)$/i.test(rel)) {
    return { error: `"${rel}" is not a plain note (whiteboards, mind maps and databases cannot hold an embed added this way).` };
  }
  if (/\.md$/i.test(rel)) return { rel };
  if (hasExt) return { error: `"${rel}" is not a note: notes are .md files.` };
  return { rel: `${rel}.md` };
}

type Loaded = { scene: BoardScene } | { error: string; missing?: true };

async function loadBoard(access: BoardVaultAccess, rel: string): Promise<Loaded> {
  let source: string;
  try {
    source = access.kind === 'local' ? await fs.readFile(path.join(access.root, rel), 'utf8') : await access.read(rel);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || e instanceof AmadeusNotFoundError) {
      return { error: `no whiteboard at "${rel}". Find boards with amadeus_list_notes (query "excalidraw").`, missing: true };
    }
    if (code === 'EISDIR') return { error: `"${rel}" is a folder, not a whiteboard.` };
    return { error: `could not read "${rel}": ${clip((e as Error)?.message || e, 300)}` };
  }
  const scene = parseBoardScene(source);
  if (!scene) return { error: `"${rel}" is not a readable whiteboard (no Excalidraw "## Drawing" section, or its data is damaged). Ask the user to open it in the app.` };
  return { scene };
}

// ── 「你上次写之后用户改了什么」:会话 × 板 的快照(LRU)──────────────────────────

const SNAPSHOT_MAX = 32;
const snapshots = new Map<string, BoardSnapshot>();

const snapKey = (ctx: Pick<ToolContext, 'sessionId'>, access: BoardVaultAccess, rel: string): string =>
  `${ctx.sessionId}\0${access.kind === 'local' ? path.join(path.resolve(access.root), rel) : `remote:${rel}`}`;

function remember(key: string, snap: BoardSnapshot): void {
  snapshots.delete(key);
  snapshots.set(key, snap);
  while (snapshots.size > SNAPSHOT_MAX) snapshots.delete(snapshots.keys().next().value!);
}

/** 这个会话写过这块板:报差异并把快照前移到眼前这份;没写过 = ''(也不开始记)。 */
function userChanges(key: string, scene: BoardScene): string {
  const prev = snapshots.get(key);
  if (!prev) return '';
  const next = boardSnapshot(scene);
  remember(key, next);
  return formatUserChanges(prev, next);
}

// ── board_read 参数 ────────────────────────────────────────────────────────

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function listOptions(args: Record<string, unknown>): BoardListOptions | { error: string } {
  const o: BoardListOptions = {};
  if (args.query != null) {
    if (typeof args.query !== 'string') return { error: 'query must be a string.' };
    if (args.query.trim()) o.query = args.query.slice(0, 200);
  }
  if (args.frame != null) {
    if (typeof args.frame !== 'string' || !args.frame.trim()) return { error: 'frame must be a frame id or name.' };
    o.frame = args.frame.slice(0, 200);
  }
  if (args.region != null) {
    const r = args.region as Record<string, unknown>;
    if (typeof r !== 'object' || Array.isArray(r) || !finite(r.x) || !finite(r.y) || !finite(r.width) || !finite(r.height) || r.width <= 0 || r.height <= 0) {
      return { error: 'region needs numbers x, y, width and height (width and height above 0), in board coordinates.' };
    }
    o.region = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  if (args.ids != null) {
    if (!Array.isArray(args.ids) || args.ids.some((i) => typeof i !== 'string')) return { error: 'ids must be a list of element ids.' };
    if (args.ids.length) o.ids = (args.ids as string[]).slice(0, BOARD_LIST_MAX_LIMIT);
  }
  if (args.offset != null) {
    if (!finite(args.offset) || args.offset < 0) return { error: 'offset must be a number of elements to skip (0 or more).' };
    o.offset = args.offset;
  }
  if (args.limit != null) {
    if (!finite(args.limit) || args.limit < 1) return { error: `limit must be a number from 1 to ${BOARD_LIST_MAX_LIMIT}.` };
    o.limit = args.limit;
  }
  return o;
}

// ── board_edit 参数 ────────────────────────────────────────────────────────

const EDIT_OPS = ['add', 'update', 'delete', 'connect', 'group', 'move'] as const;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

type EditContent = Pick<BoardEditArgs, 'expectedRevision' | 'ops' | 'mermaid' | 'graph' | 'at'>;

/** 只查形状和上限;逐条的语义(元素在不在、能不能连)由窗口那边答(status 'invalid' + errors)。纯函数,单测钉。 */
export function checkEditArgs(args: Record<string, unknown>): EditContent | { error: string } {
  const rev = args.expectedRevision;
  if (typeof rev !== 'string' || !REVISION_RE.test(rev.trim())) {
    return { error: 'expectedRevision is required: call board_read on this board first and pass the revision it reports (or the one from your last board_edit).' };
  }
  const out: EditContent = { expectedRevision: rev.trim() };
  if (args.ops != null) {
    if (!Array.isArray(args.ops)) return { error: 'ops must be a list of operations.' };
    if (args.ops.length > BOARD_MAX_OPS) {
      return { error: `ops has ${args.ops.length} operations; at most ${BOARD_MAX_OPS} fit in one batch. Split the work into several board_edit calls (each reply gives the revision for the next).` };
    }
    for (let i = 0; i < args.ops.length; i++) {
      const op = args.ops[i];
      if (!isObj(op) || !(EDIT_OPS as readonly string[]).includes(op.op as string)) {
        return { error: `ops[${i}]: each operation is an object whose "op" is one of ${EDIT_OPS.join(' | ')}.` };
      }
    }
    if (args.ops.length) out.ops = args.ops as BoardEditArgs['ops'];
  }
  if (args.mermaid != null) {
    if (typeof args.mermaid !== 'string') return { error: 'mermaid must be a string of Mermaid source.' };
    if (args.mermaid.length > BOARD_MAX_MERMAID) return { error: `mermaid is ${args.mermaid.length} characters; the limit is ${BOARD_MAX_MERMAID}. Split the diagram into several board_edit calls.` };
    if (args.mermaid.trim()) out.mermaid = args.mermaid;
  }
  if (args.graph != null) {
    const g = args.graph;
    if (!isObj(g) || !Array.isArray(g.nodes)) return { error: 'graph needs nodes: [{ id, label }], and optionally edges: [{ from, to }].' };
    if (!g.nodes.length || g.nodes.length > BOARD_MAX_GRAPH_NODES) return { error: `graph needs 1 to ${BOARD_MAX_GRAPH_NODES} nodes (got ${g.nodes.length}); split a bigger graph into several board_edit calls.` };
    const badNode = g.nodes.findIndex((n) => !isObj(n) || typeof n.id !== 'string' || !n.id.trim() || typeof n.label !== 'string');
    if (badNode !== -1) return { error: `graph.nodes[${badNode}] needs a string id and a string label.` };
    if (g.edges != null) {
      if (!Array.isArray(g.edges) || g.edges.length > BOARD_MAX_GRAPH_EDGES) return { error: `graph.edges must be a list of at most ${BOARD_MAX_GRAPH_EDGES} { from, to } objects.` };
      const badEdge = g.edges.findIndex((e) => !isObj(e) || typeof e.from !== 'string' || typeof e.to !== 'string');
      if (badEdge !== -1) return { error: `graph.edges[${badEdge}] needs string from and to (node ids).` };
    }
    if (g.direction != null && g.direction !== 'LR' && g.direction !== 'TB') return { error: 'graph.direction is "LR" or "TB".' };
    out.graph = g as unknown as BoardEditArgs['graph'];
  }
  if (args.at != null) {
    if (!isObj(args.at)) return { error: 'at must be an object (right_of / left_of / below / above / gap, or x / y, or frame).' };
    out.at = args.at as BoardEditArgs['at'];
  }
  if (!out.ops && !out.mermaid && !out.graph) return { error: 'nothing to do: give ops, mermaid or graph.' };
  return out;
}

/** 这一批加了东西或挪了东西:提醒去看一眼。 */
function movesThings(c: EditContent, added: number): boolean {
  if (added > 0 || c.mermaid || c.graph) return true;
  return (c.ops ?? []).some((o) => o.op === 'move' || (o.op === 'update' && ['x', 'y', 'width', 'height'].some((k) => (o as Record<string, unknown>)[k] != null)));
}

// ── 回执 → 给模型的话 ───────────────────────────────────────────────────────

/** clientAck 自产的码 → 白板的说法(它那几句写的是「手机」)。 */
export function formatBoardFailure(tool: 'board_edit' | 'board_look', r: ClientActionResult): string {
  const code = r.code || 'error';
  const edit = tool === 'board_edit';
  const said: Record<string, string> = {
    undeclared: 'This conversation is not attached to a Forsion app window that can work on whiteboards, so nothing was done.',
    not_picked_up: 'The Forsion app window did not pick this up, so nothing was done. It may have been closed or reloaded; tell the user instead of retrying in a loop.',
    no_report: edit
      ? 'The Forsion app accepted the edit but did not report back in time, so the board may or may not have changed. Call board_read before retrying.'
      : 'The Forsion app accepted the request but did not send the picture back in time. Try once more, or carry on without it.',
    aborted: 'Cancelled before the app picked it up; nothing was done.',
    wrong_vault: 'The Forsion app has another library open, not the one this conversation works in, so nothing was done. '
      + 'Ask the user to switch the app back to that library, then try again; do not retry before that.',
    aborted_claimed: edit
      ? 'Cancelled after the app had accepted the edit, so the board may or may not have changed. Call board_read before retrying.'
      : 'Cancelled after the app had accepted it; no picture came back.',
  };
  if (Object.hasOwn(said, code)) return `Error: ${tool}: ${said[code]}`;
  if (code === 'invalid_args') return `Error: ${tool}: the request was refused before it was sent (${clip(r.error, 300) || 'invalid'}); nothing was done.`;
  return `Error: ${tool}: ${clip(r.error, 500) || code}${edit ? ' It is unknown whether the board changed; call board_read before retrying.' : ''}`;
}

function staleText(rel: string, expected: string, fresh: Loaded, changes: string, listing: string, foundRevision?: string): string {
  const now = 'scene' in fresh ? fresh.scene.revision : foundRevision;
  const head = `Error: board_edit: "${rel}" changed since revision ${expected}${now ? ` (it is now at ${now})` : ''}, so nothing was written. `
    + 'Re-plan against the current board below; do not resend the same batch blindly.';
  if (!('scene' in fresh)) return `${head}\nCould not read it again: ${fresh.error} Call board_read.`;
  return `${head}\n\n${changes}${listing}`;
}

/** Exact change counts: the client's `counts` (its id lists may be cut to fit the reply), else the list lengths (older clients). */
export function replyCounts(reply: BoardEditReply): { added: number; updated: number; deleted: number } {
  const list = (v: unknown): number => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').length : 0);
  const n = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : fallback);
  const c: Record<string, unknown> = isObj(reply.counts) ? reply.counts : {};
  return {
    added: n(c.added, list(reply.changed?.added)),
    updated: n(c.updated, list(reply.changed?.updated)),
    deleted: n(c.deleted, list(reply.changed?.deleted)),
  };
}

function okText(rel: string, reply: BoardEditReply, content: EditContent, revision: string, drift: string): string {
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const counts = replyCounts(reply);
  const lines = [formatBoardHead(rel, counts, revision)];
  // totals = full sizes the client had to cut to fit its reply (contract BoardEditReply.totals); `truncated` alone only means
  // capped `changed` lists, which are never shown here (the counts above are exact).
  const totals: Record<string, unknown> = isObj(reply.totals) ? reply.totals : {};
  const full = (v: unknown, have: number): number => (typeof v === 'number' && Number.isSafeInteger(v) && v > have ? v : have);
  const ids = Object.entries(isObj(reply.idMap) ? reply.idMap : {}).filter(([, v]) => typeof v === 'string');
  const idTotal = full(totals.idMap, ids.length);
  if (ids.length) {
    const shown = Math.min(ids.length, 300);
    const more = idTotal - shown;
    lines.push(`New ids${more > 0 ? ` (first ${shown} shown)` : ''}: ${ids.slice(0, shown).map(([k, v]) => `${clip(k, 80)} → ${clip(v, 80)}`).join(', ')}`
      + (more > 0 ? `, … and ${more} more (board_read lists the board)` : ''));
  } else if (idTotal) {
    lines.push(`New ids: ${idTotal} were left out of the app's reply to keep it small; board_read lists the board.`);
  }
  const issues = Array.isArray(reply.issues) ? reply.issues.filter(isObj) : [];
  const issueTotal = full(totals.issues, issues.length);
  if (issueTotal) {
    lines.push('Layout problems in what you just drew (fix them with another board_edit, or tell the user why not):');
    for (const i of issues.slice(0, 20)) lines.push(`- ${clip(i.kind, 20)} ${list(i.ids).slice(0, 6).join(', ')}: ${clip(i.note, 200)}`);
    const shown = Math.min(issues.length, 20);
    if (issueTotal > shown) lines.push(`… and ${issueTotal - shown} more${issues.length ? '' : ' (look with board_look)'}`);
  }
  if (drift) lines.push(drift);
  if (movesThings(content, counts.added)) lines.push('Look at the result with board_look before telling the user it is done.');
  return lines.join('\n');
}

// ── 工具定义 ──────────────────────────────────────────────────────────────

const PATH_PARAM = {
  type: 'string',
  description: 'The board: vault-relative ("Plans/Architecture.excalidraw.md") or an absolute path inside the vault; "X.excalidraw" and "X" mean "X.excalidraw.md".',
};
const PLACEMENT_PROPS = {
  right_of: { type: 'string', description: 'Element id or tempId to place it right of.' },
  left_of: { type: 'string' },
  below: { type: 'string' },
  above: { type: 'string' },
  gap: { type: 'number', description: 'Distance in px (default 60).' },
};
const STYLE_SCHEMA = {
  type: 'object',
  properties: {
    strokeColor: { type: 'string', description: 'e.g. "#1e1e1e".' },
    backgroundColor: { type: 'string', description: 'e.g. "#a5d8ff", or "transparent".' },
    fillStyle: { type: 'string', enum: ['solid', 'hachure', 'cross-hatch', 'zigzag'] },
    strokeWidth: { type: 'number' },
    strokeStyle: { type: 'string', enum: ['solid', 'dashed', 'dotted'] },
    roughness: { type: 'number', description: '0 = clean lines, 1 = hand-drawn (default), 2 = rougher.' },
    opacity: { type: 'number', description: '0–100.' },
    fontSize: { type: 'number' },
    textAlign: { type: 'string', enum: ['left', 'center', 'right'] },
  },
};
const ID = (description: string) => ({ type: 'string', description });

const readTool: ToolDef = {
  name: 'board_read',
  mode: 'both',
  isEnabledFor: (profile, ctx) => amadeusBoardReadable(profile, ctx),
  capabilities: { sideEffect: 'read', parallel: true, defaultTimeoutMs: 20_000 },
  definition: {
    type: 'function',
    function: {
      name: 'board_read',
      description:
        'Read an Amadeus whiteboard (`.excalidraw.md`) as text: one line per element with its id, type, text or label, '
        + 'position and size (@x,y wxh), arrows as from→to, and frame / group membership, plus the board\'s revision '
        + '(board_edit\'s expectedRevision). Filter with query (text search), frame (id or name), region or ids (ids also shows full text); '
        + 'page with offset / limit. If you changed this board earlier in the conversation, the result starts with what the user changed since. '
        + 'Never read or edit a board\'s JSON with file tools. Load the `forsion-board` skill before drawing on a board.',
      parameters: {
        type: 'object',
        properties: {
          path: PATH_PARAM,
          query: { type: 'string', description: 'Case-insensitive text search in labels, text, frame names, ids and links.' },
          frame: { type: 'string', description: 'Only this frame and what is in it (frame id or name).' },
          region: {
            type: 'object',
            description: 'Only elements overlapping this rectangle (board coordinates).',
            properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } },
            required: ['x', 'y', 'width', 'height'],
          },
          ids: { type: 'array', items: { type: 'string' }, description: 'Only these elements, with their full text.' },
          offset: { type: 'number', description: 'Elements to skip (paging; default 0).' },
          limit: { type: 'number', description: `Elements per page (default 150, max ${BOARD_LIST_MAX_LIMIT}).` },
        },
        required: ['path'],
      },
    },
  },
  execute: async (args, ctx) => {
    const access = amadeusBoardVault(ctx);
    if (!access) return 'Error: board_read: no Amadeus vault is available in this environment.';
    const r = resolveBoardPath(args.path, access);
    if ('error' in r) return `Error: board_read: ${r.error}`;
    const opts = listOptions(args);
    if ('error' in opts) return `Error: board_read: ${opts.error}`;
    const loaded = await loadBoard(access, r.rel);
    if ('error' in loaded) return `Error: board_read: ${loaded.error}`;
    const listing = renderBoardListing(r.rel, loaded.scene, opts);
    if (typeof listing !== 'string') return `Error: board_read: ${listing.error}`;
    return userChanges(snapKey(ctx, access, r.rel), loaded.scene) + listing;
  },
};

/** 写白板只在本机 vault 上(第一期)。 */
const localVault = (ctx: ToolContext): Extract<BoardVaultAccess, { kind: 'local' }> | null => {
  const a = amadeusBoardVault(ctx);
  return a?.kind === 'local' ? a : null;
};
const NOT_LOCAL = 'whiteboards can only be changed in an Amadeus vault that is a folder on this computer; nothing was done.';

const editTool: ToolDef = {
  name: 'board_edit',
  clientCapability: BOARD_CAPABILITY,
  mode: 'host',
  isEnabledFor: (profile, ctx) => profile.capabilities.hostExec && !!localVault(ctx),
  capabilities: { sideEffect: 'write', parallel: false, concurrencyKey: 'board', approval: 'edit' },
  definition: {
    type: 'function',
    function: {
      name: 'board_edit',
      description:
        'Change an Amadeus whiteboard in one batch. The Forsion app applies it (sizes text, binds arrows, saves; an open board updates live). '
        + 'expectedRevision = the revision from board_read or from your previous board_edit; if the board changed since, nothing is written '
        + 'and you get the current board to re-plan against. Give ops (add / update / delete / connect / group / move; a tempId names a new '
        + 'element for later ops in the same batch), mermaid (flowchart or state diagram) or graph (nodes + edges, laid out for you). '
        + 'Prefer graph, mermaid and relative placement (at) over computing coordinates. Load the `forsion-board` skill before the first edit.',
      parameters: {
        type: 'object',
        properties: {
          path: PATH_PARAM,
          expectedRevision: { type: 'string', description: 'Revision from board_read or the previous board_edit, e.g. "r1k3x9a2b".' },
          ops: {
            type: 'array',
            description: `Operations, applied in order (at most ${BOARD_MAX_OPS}).`,
            items: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: [...EDIT_OPS] },
                tempId: ID('add / connect: name for the new element; later ops in this batch may use it as an id; the reply maps it to the real id.'),
                id: ID('update: the element to change. add: a preferred id (replaced if taken).'),
                ids: { type: 'array', items: { type: 'string' }, description: 'delete / group / move: the elements.' },
                type: { type: 'string', enum: [...BOARD_SHAPES], description: 'add: what to add.' },
                label: ID('Text inside a shape or on an arrow; a frame\'s name.'),
                text: ID('Content of a free text element (type "text").'),
                x: { type: 'number' },
                y: { type: 'number' },
                width: { type: 'number' },
                height: { type: 'number' },
                at: { type: 'object', description: 'add / move: place relative to another element instead of x / y.', properties: PLACEMENT_PROPS },
                style: STYLE_SCHEMA,
                frame: ID('add: put the new element into this frame (id or tempId).'),
                from: ID('connect, or add of an arrow / line: the element the start is bound to.'),
                to: ID('connect, or add of an arrow / line: the element the end is bound to.'),
                kind: { type: 'string', enum: ['arrow', 'line'], description: 'connect: default "arrow".' },
                dx: { type: 'number', description: 'move: offset in px.' },
                dy: { type: 'number' },
              },
              required: ['op'],
            },
          },
          mermaid: { type: 'string', description: 'Mermaid flowchart (graph) or stateDiagram source, converted into editable elements.' },
          graph: {
            type: 'object',
            description: 'Nodes and edges; the app lays them out. Node ids work as tempIds.',
            properties: {
              direction: { type: 'string', enum: ['LR', 'TB'] },
              nodes: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { id: { type: 'string' }, label: { type: 'string' }, shape: { type: 'string', enum: ['rectangle', 'ellipse', 'diamond'] }, style: STYLE_SCHEMA },
                  required: ['id', 'label'],
                },
              },
              edges: {
                type: 'array',
                items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string' } }, required: ['from', 'to'] },
              },
            },
            required: ['nodes'],
          },
          at: {
            type: 'object',
            description: 'Where mermaid / graph output goes (default: right of the existing content).',
            properties: { ...PLACEMENT_PROPS, x: { type: 'number' }, y: { type: 'number' }, frame: ID('Put it inside this frame (id).') },
          },
        },
        required: ['path', 'expectedRevision'],
      },
    },
  },
  execute: async (args, ctx) => {
    const access = localVault(ctx);
    if (!access) return `Error: board_edit: ${NOT_LOCAL}`;
    const r = resolveBoardPath(args.path, access);
    if ('error' in r) return `Error: board_edit: ${r.error} Nothing was written.`;
    const content = checkEditArgs(args);
    if ('error' in content) return `Error: board_edit: ${content.error} Nothing was written.`;
    const loaded = await loadBoard(access, r.rel);
    if ('error' in loaded) return `Error: board_edit: ${loaded.error} Nothing was written.`;
    const key = snapKey(ctx, access, r.rel);
    // 盘上已经不是模型以为的那一版:窗口那边只会更不一样(它先冲掉画布里没存的改动),不必往返一趟
    if (loaded.scene.revision !== content.expectedRevision) {
      const listing = renderBoardListing(r.rel, loaded.scene);
      return staleText(r.rel, content.expectedRevision, loaded, userChanges(key, loaded.scene), typeof listing === 'string' ? listing : '');
    }
    if (!ctx.requestClientAction) return 'Error: board_edit: this conversation has no live link to a Forsion app window, so the board cannot be changed here. Nothing was written.';
    // vault: the window refuses (wrong_vault) when it has another library open, so the edit never lands in a same-named board there.
    const editArgs: BoardEditArgs = { path: r.rel, vault: path.resolve(access.root), runId: ctx.runId ?? '', ...content };
    if (JSON.stringify(editArgs).length > EDIT_ARGS_MAX_CHARS) {
      return 'Error: board_edit: this batch is too large to send in one call. Split it into several board_edit calls (each reply gives the revision for the next). Nothing was written.';
    }
    const res = await ctx.requestClientAction(
      { ns: BOARD_NS, op: 'edit', args: editArgs as unknown as Record<string, unknown> },
      { execMs: EDIT_EXEC_MS, signal: ctx.signal },
    );
    // 先认回执再看 ok:窗口答 stale / invalid 时可能带 ok:false
    const reply = parseBoardReply<BoardEditReply>(res.text);
    if (!reply) {
      return res.ok
        ? 'Error: board_edit: the app answered with something that is not a board reply (an older Forsion?), so it is unknown whether the board changed. Call board_read before retrying.'
        : formatBoardFailure('board_edit', res);
    }
    if (reply.status === 'ok') {
      const after = await loadBoard(access, r.rel);
      const written = typeof reply.revision === 'string' && REVISION_RE.test(reply.revision) ? reply.revision : '';
      let drift = '';
      if ('scene' in after) {
        // 写后从盘上重读一份当快照:下一次 board_read 据此报「用户改了什么」
        remember(key, boardSnapshot(after.scene));
        if (written && after.scene.revision !== written) {
          drift = `Note: the board changed again right after this write (it is now at revision ${after.scene.revision}); call board_read before your next edit.`;
        }
      } else {
        snapshots.delete(key);
      }
      return okText(r.rel, reply, content, written || ('scene' in after ? after.scene.revision : loaded.scene.revision), drift);
    }
    if (reply.status === 'stale') {
      const fresh = await loadBoard(access, r.rel);
      const listing = 'scene' in fresh ? renderBoardListing(r.rel, fresh.scene) : '';
      const changes = 'scene' in fresh ? userChanges(key, fresh.scene) : '';
      return staleText(r.rel, content.expectedRevision, fresh, changes, typeof listing === 'string' ? listing : '', typeof reply.revision === 'string' ? clip(reply.revision, 40) : undefined);
    }
    if (reply.status === 'invalid') {
      const errors = Array.isArray(reply.errors) ? reply.errors.map((e) => clip(e, 300)).filter(Boolean) : [];
      return `Error: board_edit: the batch was rejected and nothing was written (the board is still at revision ${content.expectedRevision}). Fix these and send it again:\n`
        + (errors.length ? errors.slice(0, 50).map((e) => `- ${e}`).join('\n') + (errors.length > 50 ? `\n… and ${errors.length - 50} more` : '') : '- (the app gave no details)');
    }
    if (reply.status === 'missing') {
      snapshots.delete(key);
      return `Error: board_edit: "${r.rel}" no longer exists (deleted or moved), so nothing was written. Find it again with amadeus_list_notes.`;
    }
    return `Error: board_edit: the app answered with an unknown status "${clip(reply.status, 40)}", so it is unknown whether the board changed. Call board_read before retrying.`;
  },
};

const lookTool: ToolDef = {
  name: 'board_look',
  clientCapability: BOARD_CAPABILITY,
  mode: 'host',
  isEnabledFor: (profile, ctx) => profile.capabilities.hostExec && !!localVault(ctx),
  deferred: true,
  deferGroup: 'board',
  deferHint: 'Render an Amadeus whiteboard (or one frame of it) to a picture and look at it yourself, e.g. to check the layout after board_edit.',
  capabilities: { sideEffect: 'read', parallel: false, concurrencyKey: 'board' },
  definition: {
    type: 'function',
    function: {
      name: 'board_look',
      description:
        'Render an Amadeus whiteboard to a picture and look at it yourself: the whole board, one frame, or some elements. '
        + 'Use it after board_edit to check the layout (overlaps, cut-off text, crossing arrows) before telling the user it is done. '
        + 'The picture comes back as an image (needs a vision-capable model).',
      parameters: {
        type: 'object',
        properties: {
          path: PATH_PARAM,
          frame: { type: 'string', description: 'Render just this frame (id or name).' },
          ids: { type: 'array', items: { type: 'string' }, description: 'Render just these elements (and what is bound to them).' },
          maxSize: { type: 'number', description: 'Longest side in px (default 1600, max 2400).' },
        },
        required: ['path'],
      },
    },
  },
  execute: async (args, ctx) => {
    const access = localVault(ctx);
    if (!access) return `Error: board_look: ${NOT_LOCAL}`;
    if (!ctx.collectImage) return 'Error: board_look: this environment has no image channel back to the model, so you cannot see the picture.';
    const r = resolveBoardPath(args.path, access);
    if ('error' in r) return `Error: board_look: ${r.error}`;
    // Both would draw the whole frame while the reply names just the ids.
    if (args.frame != null && args.ids != null && !(Array.isArray(args.ids) && !args.ids.length)) {
      return 'Error: board_look: give frame or ids, not both. To look at some elements of a frame, pass just their ids.';
    }
    const loaded = await loadBoard(access, r.rel);
    if ('error' in loaded) return `Error: board_look: ${loaded.error}`;
    const look: BoardLookArgs = { path: r.rel, vault: path.resolve(access.root) };
    let what = `the whole board "${r.rel}"`;
    if (args.frame != null) {
      if (typeof args.frame !== 'string' || !args.frame.trim()) return 'Error: board_look: frame must be a frame id or name.';
      const f = findFrame(loaded.scene.elements, args.frame);
      if (!f) return `Error: board_look: no frame "${clip(args.frame, 120)}" on "${r.rel}"; board_read lists its frames.`;
      look.frame = f.id;
      what = `frame ${f.id}${f.name ? ` "${clip(f.name, 60)}"` : ''} of "${r.rel}"`;
    }
    if (args.ids != null) {
      if (!Array.isArray(args.ids) || args.ids.some((i) => typeof i !== 'string')) return 'Error: board_look: ids must be a list of element ids.';
      if (args.ids.length > BOARD_MAX_IDS) return `Error: board_look: at most ${BOARD_MAX_IDS} ids; use frame, or look at the whole board.`;
      if (args.ids.length) {
        look.ids = args.ids as string[];
        what = `${look.ids.length} element(s) of "${r.rel}" (${look.ids.slice(0, 5).map((i) => clip(i, 40)).join(', ')}${look.ids.length > 5 ? ', …' : ''})`;
      }
    }
    if (args.maxSize != null) {
      if (!finite(args.maxSize)) return 'Error: board_look: maxSize must be a number of px.';
      look.maxSize = Math.round(Math.min(2400, Math.max(256, args.maxSize)));
    }
    if (!ctx.requestClientAction) return 'Error: board_look: this conversation has no live link to a Forsion app window, so the board cannot be rendered here.';
    const res = await ctx.requestClientAction({ ns: BOARD_NS, op: 'look', args: look as unknown as Record<string, unknown> }, { execMs: LOOK_EXEC_MS, signal: ctx.signal });
    const reply = parseBoardReply<BoardLookReply>(res.text);
    if (!reply && !res.ok) return formatBoardFailure('board_look', res);
    if (!reply && !res.image) return 'Error: board_look: the app answered with something that is not a board reply (an older Forsion?), and no picture came back.';
    if (reply?.status === 'missing') return `Error: board_look: "${r.rel}" no longer exists (deleted or moved).`;
    if (reply?.status === 'empty') return `Nothing to draw: ${what} has no visible elements.`;
    if (!res.image) return `Error: board_look: the app answered but no picture came back${res.error ? ` (${clip(res.error, 200)})` : ''}.`;
    const taken = ctx.collectImage({ url: fitImageUrlForModel(res.image), name: 'board.png' });
    if (taken === false) return 'Error: board_look: the picture was rendered, but this step cannot take more images. Call board_look again in a later step.';
    const size = reply && finite(reply.width) && finite(reply.height) ? ` at ${Math.round(reply.width)}×${Math.round(reply.height)} px` : '';
    return `Rendered ${what}${size}; the picture is attached. Judge it yourself (overlaps, cut-off text, crossing arrows) and fix what you see with board_edit; do not ask the user to describe it.`;
  },
};

/** 追加到笔记末尾:与前文隔一个空行(紧贴上一段会被并进那个段落)。 */
export function appendEmbed(note: string, line: string): string {
  const sep = !note ? '' : note.endsWith('\n\n') ? '' : note.endsWith('\n') ? '\n' : '\n\n';
  return `${note}${sep}${line}\n`;
}

const EMBED_TRIES = 3;

async function readIfExists(abs: string): Promise<string | null> {
  try {
    return await fs.readFile(abs, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw e;
  }
}

/** 往笔记末尾追加嵌入,比较后交换:临时文件写好后、换上去之前再读一次笔记;编辑器这期间存过盘 → 重读重追加(最多 3 次),
 *  绝不拿旧文本盖掉新的。笔记这期间没了 → 不重建。 */
async function appendEmbedCas(abs: string, embed: string): Promise<'embedded' | 'gone' | 'busy'> {
  for (let attempt = 0; attempt < EMBED_TRIES; attempt++) {
    const text = await readIfExists(abs);
    if (text === null) return 'gone';
    const tmp = `${abs}.tmp-${process.pid}-${Date.now()}-${attempt}`;
    let renamed = false;
    try {
      await fs.writeFile(tmp, appendEmbed(text, embed), 'utf8');
      const now = await readIfExists(abs);
      if (now === null) return 'gone';
      if (now !== text) continue;
      await fs.rename(tmp, abs);
      renamed = true;
      return 'embedded';
    } finally {
      if (!renamed) await fs.rm(tmp, { force: true }).catch(() => {});
    }
  }
  return 'busy';
}

const createTool: ToolDef = {
  name: 'board_create',
  mode: 'host',
  isEnabledFor: (profile, ctx) => profile.capabilities.hostExec && !!localVault(ctx),
  deferred: true,
  deferGroup: 'board',
  deferHint: 'Create a new, empty Amadeus whiteboard (.excalidraw.md), optionally embedded in a note.',
  capabilities: { sideEffect: 'write', parallel: false, concurrencyKey: 'board', approval: 'edit', defaultTimeoutMs: 15_000 },
  definition: {
    type: 'function',
    function: {
      name: 'board_create',
      description:
        'Create a new, empty Amadeus whiteboard (`.excalidraw.md`); it never overwrites an existing file. '
        + 'embedIn: a note to append an embed of the board to (`![[Name.excalidraw]]`), so it shows inside that note. '
        + 'Then draw on it with board_edit.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Where to create it: vault-relative ("Plans/Architecture.excalidraw.md"; ".excalidraw.md" is added if missing) or an absolute path inside the vault. Missing folders are created.' },
          embedIn: { type: 'string', description: 'Optional: an existing plain note (vault-relative or absolute .md path) to append the embed to.' },
        },
        required: ['path'],
      },
    },
  },
  execute: async (args, ctx) => {
    const access = localVault(ctx);
    if (!access) return `Error: board_create: ${NOT_LOCAL}`;
    const r = resolveBoardPath(args.path, access);
    if ('error' in r) return `Error: board_create: ${r.error} Nothing was created.`;
    const abs = path.join(access.root, r.rel);
    // 嵌入目标先核:不对就一样都不做
    let note: Resolved | null = null;
    if (args.embedIn != null && !(typeof args.embedIn === 'string' && !args.embedIn.trim())) {
      const n = resolveBoardPath(args.embedIn, access, 'note');
      if ('error' in n) return `Error: board_create: embedIn: ${n.error} Nothing was created.`;
      let text: string;
      try {
        text = await fs.readFile(path.join(access.root, n.rel), 'utf8');
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        return `Error: board_create: embedIn: ${code === 'ENOENT' ? `there is no note "${n.rel}"` : `could not read "${n.rel}": ${clip((e as Error)?.message || e, 200)}`}. Nothing was created.`;
      }
      if (hasCanvasFrontmatter(text)) return `Error: board_create: embedIn: "${n.rel}" is a canvas note; add the board to it in the app. Nothing was created.`;
      note = n;
    }
    const source = blankDrawing(BLANK_SCENE_JSON);
    try {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, source, { encoding: 'utf8', flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'EEXIST') {
        return `Error: board_create: "${r.rel}" already exists, so nothing was written. Read it with board_read, or pick another name.`;
      }
      return `Error: board_create: could not create "${r.rel}": ${clip((e as Error)?.message || e, 300)}`;
    }
    const revision = parseBoardScene(source)!.revision;
    const lines = [formatBoardHead(r.rel, { added: 0, updated: 0, deleted: 0 }, revision), `Created a blank whiteboard at "${r.rel}".`];
    if (note) {
      const embed = `![[${path.posix.basename(r.rel).replace(/\.md$/i, '')}]]`;
      try {
        const done = await appendEmbedCas(path.join(access.root, note.rel), embed);
        lines.push(done === 'embedded'
          ? `Embedded it at the end of "${note.rel}" (${embed}).`
          : done === 'gone'
            ? `Could not embed it in "${note.rel}": the note was deleted or moved meanwhile, so it was not recreated. The board itself was created.`
            : `Could not embed it in "${note.rel}": the note kept changing while the embed was added (it is being edited). The board itself was created.`);
      } catch (e) {
        lines.push(`Could not embed it in "${note.rel}": ${clip((e as Error)?.message || e, 200)}. The board itself was created.`);
      }
    }
    lines.push(ctx.clientCapabilities?.includes(BOARD_CAPABILITY)
      ? `Draw on it with board_edit (expectedRevision ${revision}).`
      : 'This conversation is not attached to a Forsion app window, so you cannot draw on it here; the user can open it in Forsion.');
    return lines.join('\n');
  },
};

export const boardProvider: ToolProvider = {
  id: 'builtin:board',
  tools: () => [readTool, editTool, lookTool, createTool],
};

/** 单测用:清空会话快照。 */
export function resetBoardSnapshotsForTest(): void {
  snapshots.clear();
}
