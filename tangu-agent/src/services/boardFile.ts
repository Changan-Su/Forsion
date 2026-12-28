/**
 * 白板文件(Obsidian Excalidraw 格式的 `.excalidraw.md`)在引擎这一侧:解析、给模型的元素清单、
 * 「你上次写之后用户改了什么」的差异。纯函数,不碰磁盘(读写由 tools/builtin/board.ts 负责)。
 *
 * ⚠️ parseDrawing / blankDrawing / BLANK_SCENE_JSON(连同 FRONTMATTER、两条 Drawing 正则、COMPRESSED_MARK、stripNewlines)
 *    是 desktop/shared/amadeus/excalidraw/format.ts 的逐字抄本(引擎不写场景,所以 withSceneJson / compress 没抄) —— tangu-agent 不 import desktop(要独立可 vendor),
 *    同 amadeus.ts 里 FM_RE 那条的处理。改那边的这几样必须同步改这里,反之亦然;BLANK_SCENE_JSON 与 blankDrawing 的
 *    输出必须逐字节一致(board_create 建出来的画板要和桌面「新建白板」一模一样)。boardFile.test.ts 有一条用例直接拿
 *    desktop 那份比对(desktop 不在旁边时跳过)。
 *
 * 契约(revision 的算法、线上形状)见 contracts/board.ts。
 */
// lz-string 是 CJS(module.exports = LZString):Node 原生 ESM 认不出它的具名导出,只能取 default(vitest 认得,
// 运行时不认 —— 具名导入能过单测、却在引擎启动时整个崩掉)。
import LZString from 'lz-string';
import { boardRevision } from '../contracts/board.js';

const { decompressFromBase64 } = LZString;

// ── desktop format.ts 的抄本(改动须两边同步)────────────────────────────────────
const DRAWING_RE = /(\n##? Drawing\n[^`]*```json\n)([\s\S]*?)(```\n)/;
const DRAWING_COMPRESSED_RE = /(\n##? Drawing\n[^`]*```compressed-json\n)([\s\S]*?)(```\n)/;
const COMPRESSED_MARK = /```compressed-json\n/;

export interface ParsedDrawing {
  /** `## Drawing` 段里的场景 JSON 原文(压缩态已解开)。 */
  sceneJson: string;
  compressed: boolean;
}

/** 解出场景 JSON;不是画板 / Drawing 段缺失 / 解压失败 → null(拿不准就不认,绝不猜)。 */
export function parseDrawing(source: string): ParsedDrawing | null {
  const compressed = COMPRESSED_MARK.test(source);
  const m = (compressed ? DRAWING_COMPRESSED_RE : DRAWING_RE).exec(source);
  if (!m) return null;
  const raw = compressed ? decompressFromBase64(stripNewlines(m[2])) : m[2];
  if (!raw) return null;
  const end = raw.lastIndexOf('}');
  return end === -1 ? null : { sceneJson: raw.slice(0, end + 1), compressed };
}

const FRONTMATTER = [
  '---',
  '',
  'excalidraw-plugin: parsed',
  'tags: [excalidraw]',
  '',
  '---',
  "==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠== You can decompress Drawing data with the command palette: 'Decompress current Excalidraw file'. For more info check in plugin settings under 'Saving'",
  '',
  '',
].join('\n');

/** 新画板文件(未压缩)。 */
export function blankDrawing(sceneJson: string): string {
  return `${FRONTMATTER}\n## Drawing\n\`\`\`json\n${sceneJson}\n\`\`\`\n%%`;
}

/** 空场景,与 desktop 的 BLANK_SCENE_JSON 逐字节一致。 */
export const BLANK_SCENE_JSON =
  '{"type":"excalidraw","version":2,"source":"Forsion Amadeus","elements":[],"appState":{"gridSize":null,"viewBackgroundColor":"transparent"}}';

const stripNewlines = (s: string): string => s.replace(/[\n\r]/g, '');
// ── 抄本到此为止 ─────────────────────────────────────────────────────────────

/** 场景里的一条元素(只读我们用得到的键;其余原样留在对象里)。 */
export type RawElement = Record<string, unknown> & { id: string };

export interface BoardScene {
  /** 场景里的全部元素,含墓碑(isDeleted) —— revision 要算它们。 */
  elements: RawElement[];
  revision: string;
}

/** `.excalidraw.md` 源文本 → 元素 + revision;不是画板 / JSON 坏了 → null。 */
export function parseBoardScene(source: string): BoardScene | null {
  const d = parseDrawing(source);
  if (!d) return null;
  let scene: unknown;
  try {
    scene = JSON.parse(d.sceneJson);
  } catch {
    return null;
  }
  const raw = scene && typeof scene === 'object' ? (scene as { elements?: unknown }).elements : undefined;
  if (!Array.isArray(raw)) return null;
  const elements = raw.filter((e): e is RawElement => !!e && typeof e === 'object' && typeof (e as { id?: unknown }).id === 'string');
  return { elements, revision: boardRevision(elements) };
}

// ── 元素视图(清单与差异共用)─────────────────────────────────────────────────

const LINEAR = new Set(['arrow', 'line']);
const STYLE_KEYS = ['strokeColor', 'backgroundColor', 'fillStyle', 'strokeWidth', 'strokeStyle', 'roughness', 'opacity', 'fontSize', 'fontFamily', 'textAlign'] as const;
const DEFAULT_STROKES = new Set(['#1e1e1e', '#000000', '#000']);

interface ElView {
  id: string;
  type: string;
  /** 外接框(线类按 points 算),已取整。 */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 文字:text 元素的内容 / 形状与箭头上绑的文字 / frame 的名字。 */
  label?: string;
  frameId?: string;
  groupIds: string[];
  /** 线类两端:绑定的元素 id,或没绑时的端点坐标。 */
  from?: string;
  to?: string;
  link?: string;
  locked: boolean;
  bg?: string;
  stroke?: string;
  style: Record<string, unknown>;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const textOf = (e: RawElement): string | undefined => str(e.originalText) ?? str(e.text);
const pt = (x: number, y: number): string => `(${Math.round(x)},${Math.round(y)})`;

function boundsOf(e: RawElement): { x: number; y: number; w: number; h: number } {
  const x = num(e.x);
  const y = num(e.y);
  const pts = Array.isArray(e.points) ? (e.points as unknown[]).filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2) : [];
  if (pts.length) {
    const xs = pts.map((p) => x + num(p[0]));
    const ys = pts.map((p) => y + num(p[1]));
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    return { x: minX, y: minY, w: Math.max(...xs) - minX, h: Math.max(...ys) - minY };
  }
  return { x, y, w: Math.abs(num(e.width)), h: Math.abs(num(e.height)) };
}

function endOf(e: RawElement, which: 'start' | 'end', live: Map<string, RawElement>): string {
  const b = e[which === 'start' ? 'startBinding' : 'endBinding'] as { elementId?: unknown } | null | undefined;
  const id = str(b?.elementId);
  if (id && live.has(id)) return id;
  const pts = Array.isArray(e.points) ? (e.points as Array<[number, number]>) : [];
  const p = which === 'start' ? pts[0] : pts[pts.length - 1];
  return p ? pt(num(e.x) + num(p[0]), num(e.y) + num(p[1])) : pt(num(e.x), num(e.y));
}

/** 活元素(非墓碑)→ 视图;绑在形状 / 箭头上的文字折进容器那一行,不单列。 */
function viewsOf(elements: readonly RawElement[]): ElView[] {
  const live = new Map<string, RawElement>();
  for (const e of elements) if (e.isDeleted !== true) live.set(e.id, e);
  const folded = new Map<string, string>(); // 容器 id → 绑定文字
  const foldedIds = new Set<string>();
  for (const e of live.values()) {
    if (e.type !== 'text') continue;
    const c = str(e.containerId);
    const container = c ? live.get(c) : undefined;
    if (!container || container.type === 'text') continue;
    folded.set(container.id, textOf(e) ?? '');
    foldedIds.add(e.id);
  }
  const out: ElView[] = [];
  for (const e of live.values()) {
    if (foldedIds.has(e.id)) continue;
    const type = str(e.type) ?? 'unknown';
    const b = boundsOf(e);
    const label = type === 'text' ? textOf(e)
      : type === 'frame' || type === 'magicframe' ? (str(e.name) ?? undefined)
        : folded.get(e.id);
    const bg = str(e.backgroundColor);
    const stroke = str(e.strokeColor);
    const style: Record<string, unknown> = {};
    for (const k of STYLE_KEYS) if (e[k] !== undefined) style[k] = e[k];
    out.push({
      id: e.id,
      type,
      x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h),
      ...(label !== undefined ? { label } : {}),
      ...(str(e.frameId) ? { frameId: str(e.frameId) } : {}),
      groupIds: Array.isArray(e.groupIds) ? (e.groupIds as unknown[]).filter((g): g is string => typeof g === 'string') : [],
      ...(LINEAR.has(type) ? { from: endOf(e, 'start', live), to: endOf(e, 'end', live) } : {}),
      ...(str(e.link) ? { link: str(e.link) } : {}),
      locked: e.locked === true,
      ...(bg && bg !== 'transparent' ? { bg } : {}),
      ...(stroke && !DEFAULT_STROKES.has(stroke.toLowerCase()) ? { stroke } : {}),
      style,
    });
  }
  return out;
}

/** 按码点截断后加引号(JSON 转义保证一行;按码点截不会切出孤立代理项)。 */
function quote(s: string, max: number): string {
  const cps = Array.from(s);
  return JSON.stringify(cps.length > max ? `${cps.slice(0, max).join('')}…` : s);
}

const LABEL_MAX = 80;
const FULL_MAX = 4000;

function lineOf(v: ElView, labelMax: number, members?: number): string {
  const parts = [v.id, v.type];
  if (v.label !== undefined && v.label !== '') parts.push(quote(v.label, labelMax));
  if (v.from !== undefined) parts.push(`${v.from}→${v.to}`);
  else parts.push(`@${v.x},${v.y} ${v.w}x${v.h}`);
  if (members !== undefined) parts.push(`(${members} inside)`);
  if (v.frameId) parts.push(`in ${v.frameId}`);
  if (v.groupIds.length) parts.push(`group ${v.groupIds.join(',')}`);
  if (v.bg) parts.push(`bg ${v.bg}`);
  if (v.stroke) parts.push(`stroke ${v.stroke}`);
  if (v.link) parts.push(`link ${quote(v.link, 120)}`);
  if (v.locked) parts.push('locked');
  return parts.join(' ');
}

const isFrame = (v: ElView): boolean => v.type === 'frame' || v.type === 'magicframe';

// ── 清单 ──────────────────────────────────────────────────────────────────

export interface BoardRegion { x: number; y: number; width: number; height: number }

export interface BoardListOptions {
  query?: string;
  /** frame id 或名字(名字不分大小写)。 */
  frame?: string;
  region?: BoardRegion;
  ids?: string[];
  offset?: number;
  limit?: number;
}

export const BOARD_LIST_DEFAULT_LIMIT = 150;
export const BOARD_LIST_MAX_LIMIT = 500;

/** 把模型给的 frame(id 或名字)解析成 frame id;找不到 = null。 */
export function findFrame(elements: readonly RawElement[], frame: string): { id: string; name?: string } | null {
  const want = frame.trim();
  const frames = viewsOf(elements).filter(isFrame);
  const hit = frames.find((f) => f.id === want) ?? frames.find((f) => (f.label ?? '').trim().toLowerCase() === want.toLowerCase());
  return hit ? { id: hit.id, ...(hit.label ? { name: hit.label } : {}) } : null;
}

function framesLine(views: ElView[], counts: Map<string, number>): string {
  const frames = views.filter(isFrame);
  if (!frames.length) return '';
  const shown = frames.slice(0, 30).map((f) => `${f.id}${f.label ? ` ${quote(f.label, 40)}` : ''} (${counts.get(f.id) ?? 0})`);
  return `Frames: ${shown.join(', ')}${frames.length > 30 ? `, … and ${frames.length - 30} more` : ''}`;
}

const intersects = (v: ElView, r: BoardRegion): boolean =>
  v.x <= r.x + r.width && v.x + v.w >= r.x && v.y <= r.y + r.height && v.y + v.h >= r.y;

/**
 * board_read 的正文:头(路径、revision、元素数、内容范围、frames)+ 每个元素一行 + 翻页尾。
 * 头一行刻意不是 formatBoardHead 的形状(那是「改了一笔」的卡片行,读不出卡)。
 */
export function renderBoardListing(rel: string, scene: BoardScene, opts: BoardListOptions = {}): string | { error: string } {
  const views = viewsOf(scene.elements);
  const counts = new Map<string, number>();
  for (const v of views) if (v.frameId) counts.set(v.frameId, (counts.get(v.frameId) ?? 0) + 1);

  const head: string[] = [];
  if (!views.length) {
    head.push(`Board "${rel}": revision ${scene.revision}; it is empty.`);
    return head.join('\n');
  }
  const minX = Math.min(...views.map((v) => v.x));
  const minY = Math.min(...views.map((v) => v.y));
  const maxX = Math.max(...views.map((v) => v.x + v.w));
  const maxY = Math.max(...views.map((v) => v.y + v.h));
  head.push(`Board "${rel}": revision ${scene.revision}; ${views.length} element(s) (text bound to a shape or arrow is shown as its label); content spans x ${minX}..${maxX}, y ${minY}..${maxY}.`);
  const fl = framesLine(views, counts);
  if (fl) head.push(fl);

  let picked = views;
  const filters: string[] = [];
  let full = false;
  const notes: string[] = [];
  if (opts.ids?.length) {
    const byId = new Map(views.map((v) => [v.id, v]));
    // 绑定文字的 id 换成它的容器(文字已折进那一行)
    const containerOf = new Map<string, string>();
    for (const e of scene.elements) {
      const c = str(e.containerId);
      if (e.isDeleted !== true && e.type === 'text' && c && byId.has(c)) containerOf.set(e.id, c);
    }
    const seen = new Set<string>();
    const missing: string[] = [];
    picked = [];
    for (const raw of opts.ids) {
      const id = containerOf.get(raw) ?? raw;
      const v = byId.get(id);
      if (!v) { missing.push(raw); continue; }
      if (seen.has(id)) continue;
      seen.add(id);
      picked.push(v);
    }
    filters.push(`ids (${opts.ids.length})`);
    if (missing.length) notes.push(`Not on the board (deleted or never existed): ${missing.slice(0, 50).join(', ')}${missing.length > 50 ? ', …' : ''}`);
    full = true;
  }
  if (opts.frame !== undefined) {
    const f = findFrame(scene.elements, opts.frame);
    if (!f) {
      const names = views.filter(isFrame).slice(0, 30).map((v) => `${v.id}${v.label ? ` ${quote(v.label, 40)}` : ''}`);
      return { error: `no frame "${opts.frame}" on this board. ${names.length ? `Frames: ${names.join(', ')}.` : 'It has no frames.'}` };
    }
    const members = new Set(views.filter((v) => v.frameId === f.id).map((v) => v.id));
    picked = picked.filter((v) => v.id === f.id || members.has(v.id) || (v.from !== undefined && (members.has(v.from) || members.has(v.to ?? ''))));
    filters.push(`frame ${f.id}${f.name ? ` ${quote(f.name, 40)}` : ''}`);
  }
  if (opts.region) {
    const r = opts.region;
    picked = picked.filter((v) => intersects(v, r));
    filters.push(`region ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  if (opts.query !== undefined && opts.query.trim()) {
    const q = opts.query.trim().toLowerCase();
    picked = picked.filter((v) => [v.label, v.id, v.link].some((s) => s?.toLowerCase().includes(q)));
    filters.push(`query ${quote(opts.query.trim(), 60)}`);
  }
  if (filters.length) head.push(`Filter: ${filters.join(', ')} → ${picked.length} of ${views.length} element(s) match.`);
  head.push(...notes);

  const total = picked.length;
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? BOARD_LIST_DEFAULT_LIMIT)), BOARD_LIST_MAX_LIMIT);
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const page = picked.slice(offset, offset + limit);
  const lines = page.map((v) => lineOf(v, full ? FULL_MAX : LABEL_MAX, isFrame(v) ? counts.get(v.id) ?? 0 : undefined));
  const end = offset + page.length;
  let tail = '';
  if (total && offset >= total) tail = `Offset ${offset} is past the end (${total} matching element(s)).`;
  else if (end < total) tail = `Showing ${offset + 1}–${end} of ${total}. Next page: offset ${end}.`;
  else if (offset > 0) tail = `Showing ${offset + 1}–${end} of ${total} (end).`;
  return [...head, '', ...lines, ...(tail ? ['', tail] : [])].join('\n').trimEnd();
}

// ── 用户改动差异 ────────────────────────────────────────────────────────────

export interface BoardSnapshot {
  revision: string;
  els: Map<string, ElView>;
}

export function boardSnapshot(scene: BoardScene): BoardSnapshot {
  return { revision: scene.revision, els: new Map(viewsOf(scene.elements).map((v) => [v.id, v])) };
}

const BOARD_DIFF_MAX = 30;

function brief(v: ElView): string {
  return `${v.id} ${v.type}${v.label ? ` ${quote(v.label, 40)}` : ''}`;
}

/** prev → next 的用户改动,每条一行;没变 = []。 */
export function diffBoardSnapshots(prev: BoardSnapshot, next: BoardSnapshot): string[] {
  const added: string[] = [];
  const deleted: string[] = [];
  const moved: string[] = [];
  const resized: string[] = [];
  const retexted: string[] = [];
  const restyled: string[] = [];
  const reconnected: string[] = [];
  for (const [id, n] of next.els) {
    const p = prev.els.get(id);
    if (!p) { added.push(`- added ${lineOf(n, 60)}`); continue; }
    const retext = (p.label ?? '') !== (n.label ?? '');
    if (retext) retexted.push(`- retexted ${n.id} ${n.type}: ${quote(p.label ?? '', 60)} → ${quote(n.label ?? '', 60)}`);
    if (n.from !== undefined || p.from !== undefined) {
      // 线类:两端绑在哪才是要说的;被绑的形状挪了时它的坐标会跟着变,那不算用户动了这根线
      if (p.from !== n.from || p.to !== n.to) {
        const bound = (s?: string): boolean => !!s && !s.startsWith('(');
        const allFree = !bound(p.from) && !bound(p.to) && !bound(n.from) && !bound(n.to);
        if (allFree) moved.push(`- moved ${brief(n)} from ${p.from}→${p.to} to ${n.from}→${n.to}`);
        else reconnected.push(`- reconnected ${brief(n)}: ${p.from}→${p.to} now ${n.from}→${n.to}`);
      }
    } else {
      if (p.x !== n.x || p.y !== n.y) moved.push(`- moved ${brief(n)} from ${p.x},${p.y} to ${n.x},${n.y}`);
      // 文字元素改了字,宽高跟着变 —— 那是同一件事,不再报一次 resized
      if ((p.w !== n.w || p.h !== n.h) && !(retext && n.type === 'text')) resized.push(`- resized ${brief(n)} from ${p.w}x${p.h} to ${n.w}x${n.h}`);
    }
    const changedStyle = STYLE_KEYS.filter((k) => JSON.stringify(p.style[k]) !== JSON.stringify(n.style[k]));
    if (changedStyle.length) {
      restyled.push(`- restyled ${brief(n)}: ${changedStyle.map((k) => `${k} ${JSON.stringify(p.style[k] ?? null)} → ${JSON.stringify(n.style[k] ?? null)}`).join(', ')}`);
    }
  }
  for (const [id, p] of prev.els) if (!next.els.has(id)) deleted.push(`- deleted ${brief(p)}`);
  return [...added, ...deleted, ...moved, ...resized, ...retexted, ...restyled, ...reconnected];
}

/** 差异 → 放在 board_read / stale 回执最前面的一段(没变 = '')。 */
export function formatUserChanges(prev: BoardSnapshot, next: BoardSnapshot): string {
  if (prev.revision === next.revision) return '';
  const lines = diffBoardSnapshots(prev, next);
  if (!lines.length) return '';
  const shown = lines.slice(0, BOARD_DIFF_MAX);
  if (lines.length > BOARD_DIFF_MAX) shown.push(`… and ${lines.length - BOARD_DIFF_MAX} more`);
  return `Since your last write, the user changed this board (${lines.length} change(s)):\n${shown.join('\n')}\n\n`;
}
