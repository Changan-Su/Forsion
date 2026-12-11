/**
 * Whiteboard tools (board_read / board_edit / board_look / board_create) — the wire contract between the engine and
 * the client that runs Forsion-Xuan. Proposal: docs/ToBeImproved/Xuan白板体验方案_2026-12-11/agent.html (root repo), option B.
 *
 * Who does what
 * - Engine (tangu-agent/src/tools/builtin/board.ts): resolves the board path, lists / searches / pages elements, keeps the
 *   per-conversation "what the user changed since your last write" diff, composes every model-facing text. board_read and
 *   board_create are pure Node and need no client.
 * - Client (desktop / mobile renderer, desktop/frontend/src/amadeus/boardAgent/): declares BOARD_CAPABILITY, claims the
 *   `client_cmd` {ns: BOARD_NS, op: 'edit' | 'look'}, runs it through the Xuan renderer's agent core (element completion,
 *   text measuring, layout, PNG export), writes through drawingStore (fingerprint check + merge, live canvases update) and
 *   answers `result` with `text = JSON.stringify(reply)` and, for look, `image` = a PNG data URL.
 *   Transport and its claim / commit / result handshake: services/clientAck.ts, desktop services/clientSurfaces.ts.
 * - Xuan (Forsion-Xuan/src/agent/): the engine-touching core, exposed through the renderer's `open()` as `agent`
 *   (feature-detected by the host: older Xuan builds have no `agent`, so the host does not declare the capability).
 *
 * Stale writes are refused, never merged: the client flushes pending canvas edits, re-reads the disk, computes
 * boardRevision() of what it read and answers `status: 'stale'` when it differs from `expectedRevision`. The engine then
 * re-reads and returns the fresh listing to the model.
 *
 * This module is dependency-free: the desktop renderer imports it directly (like contracts/pluginSandbox.ts).
 */

export const BOARD_NS = 'board';
/** Declared by a client that can run board edit + look (v1). */
export const BOARD_CAPABILITY = 'board.agent';
export const BOARD_CLIENT_OPS = ['edit', 'look'] as const;
export type BoardClientOp = (typeof BOARD_CLIENT_OPS)[number];
export const isBoardClientOp = (v: unknown): v is BoardClientOp => (BOARD_CLIENT_OPS as readonly string[]).includes(v as string);

/** Element kinds the agent may add. `frame` is a named container; `text` is free text (no container). */
export const BOARD_SHAPES = ['rectangle', 'ellipse', 'diamond', 'text', 'arrow', 'line', 'frame'] as const;
export type BoardShape = (typeof BOARD_SHAPES)[number];

export interface BoardStyle {
  strokeColor?: string;
  backgroundColor?: string;
  fillStyle?: 'solid' | 'hachure' | 'cross-hatch' | 'zigzag';
  strokeWidth?: number;
  strokeStyle?: 'solid' | 'dashed' | 'dotted';
  roughness?: number;
  opacity?: number;
  fontSize?: number;
  textAlign?: 'left' | 'center' | 'right';
}

/** Relative placement. Ids may be real element ids or tempIds created earlier in the same batch. Default gap 60. */
export interface BoardPlacement {
  right_of?: string;
  left_of?: string;
  below?: string;
  above?: string;
  gap?: number;
}

export type BoardOp =
  | {
      op: 'add';
      /** Batch-local name, answered in idMap. */
      tempId?: string;
      /** Preferred id: kept unless it collides, then replaced (and reported in idMap under this value). */
      id?: string;
      type: BoardShape;
      /** Text inside a shape (rectangle / ellipse / diamond / arrow) or the frame name. */
      label?: string;
      /** Content of a `text` element. */
      text?: string;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      at?: BoardPlacement;
      style?: BoardStyle;
      /** Frame (id / tempId) to put the new element in. */
      frame?: string;
      /** arrow / line only: bind the ends to these elements. */
      from?: string;
      to?: string;
    }
  | {
      op: 'update';
      id: string;
      label?: string;
      text?: string;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      style?: BoardStyle;
    }
  | { op: 'delete'; ids: string[] }
  | { op: 'connect'; tempId?: string; from: string; to: string; label?: string; kind?: 'arrow' | 'line'; style?: BoardStyle }
  | { op: 'group'; ids: string[] }
  | { op: 'move'; ids: string[]; dx?: number; dy?: number; at?: BoardPlacement };

/** "Nodes + edges": the client lays it out, the model never computes coordinates. */
export interface BoardGraph {
  direction?: 'LR' | 'TB';
  nodes: Array<{ id: string; label: string; shape?: 'rectangle' | 'ellipse' | 'diamond'; style?: BoardStyle }>;
  edges?: Array<{ from: string; to: string; label?: string }>;
}

export interface BoardEditArgs {
  /** Vault-relative path of the `.excalidraw.md`, forward slashes (engine-resolved). */
  path: string;
  expectedRevision: string;
  /** The run that makes the change: the client journals pre-images per (runId, path) for the "undo this change" card. */
  runId: string;
  ops?: BoardOp[];
  /** Mermaid source (flowchart / sequence / class / ER / state); converted to editable elements where the converter can. */
  mermaid?: string;
  graph?: BoardGraph;
  /** Where mermaid / graph output goes. Default: to the right of the existing content. Graph node ids become tempIds. */
  at?: BoardPlacement & { x?: number; y?: number; frame?: string };
}

export interface BoardLayoutIssue {
  kind: 'overflow' | 'overlap' | 'arrow_crosses';
  ids: string[];
  note: string;
}

export interface BoardEditReply {
  status: 'ok' | 'stale' | 'invalid' | 'missing';
  /** Revision of the scene as written (ok) or as found on disk (stale). */
  revision?: string;
  /** tempId (or a rejected preferred id) → real id. Graph node ids appear here too. */
  idMap?: Record<string, string>;
  changed?: { added: string[]; updated: string[]; deleted: string[] };
  issues?: BoardLayoutIssue[];
  /** Per-op problems ("op 3: no element e9"). With status 'invalid' nothing was written. */
  errors?: string[];
}

export interface BoardLookArgs {
  path: string;
  /** Frame id: render just that frame. */
  frame?: string;
  /** Render just these elements (plus what is bound to them). */
  ids?: string[];
  /** Longest side of the PNG in px, default 1600, max 2400. */
  maxSize?: number;
}

export interface BoardLookReply {
  status: 'ok' | 'missing' | 'empty';
  width?: number;
  height?: number;
}

type RevisionElement = { id?: unknown; version?: unknown; versionNonce?: unknown; isDeleted?: unknown };

/** Content revision of a scene: FNV-1a 32 over the sorted `id:version:versionNonce:deleted` lines. Viewport / appState
 *  changes do not move it; every element change does (the editor bumps version + versionNonce on each change). Both the
 *  engine (from disk) and the client (before and after a write) compute it with this one function. */
export function boardRevision(elements: readonly RevisionElement[] | null | undefined): string {
  const lines: string[] = [];
  for (const e of elements ?? []) {
    if (!e || typeof e.id !== 'string') continue;
    lines.push(`${e.id}:${Number(e.version) || 0}:${Number(e.versionNonce) || 0}:${e.isDeleted === true ? 1 : 0}`);
  }
  lines.sort();
  let h = 0x811c9dc5;
  const s = lines.join('\n');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `r${h.toString(36)}${lines.length.toString(36)}`;
}

/** First line of a successful board_edit / board_create tool result. The chat card (desktop views/chat2/BoardCards.tsx)
 *  reads the board and the change counts from it, so the model-facing text and the card never drift apart. */
export function formatBoardHead(path: string, changed: { added: number; updated: number; deleted: number }, revision: string): string {
  return `Board "${path}": ${changed.added} added, ${changed.updated} updated, ${changed.deleted} deleted; revision ${revision}`;
}

export function parseBoardHead(text: string | undefined): { path: string; added: number; updated: number; deleted: number; revision: string } | null {
  const m = /^Board "([^"\n]+)": (\d+) added, (\d+) updated, (\d+) deleted; revision (r[0-9a-z]+)/.exec(text ?? '');
  return m ? { path: m[1], added: +m[2], updated: +m[3], deleted: +m[4], revision: m[5] } : null;
}

/** Client result text → reply object (engine side; anything malformed → null). */
export function parseBoardReply<T extends { status: string }>(text: string | undefined): T | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as T;
    return v && typeof v === 'object' && typeof v.status === 'string' ? v : null;
  } catch {
    return null;
  }
}
