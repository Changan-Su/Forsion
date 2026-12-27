/**
 * 一条对话里 Agent 画过的图,按「一次画图调用 = 一批」列出来,以及取某一张的字节。只读,给插件的 ctx.media 用。
 *
 * 真相是对话记录里的 display_files(画图工具写的,带来源和 sha256),不扫 generated/ 文件夹:那里还有别的对话和用户自己放的文件。
 * 取字节时按记下的 sha256 核对,对不上就不给:路径来自对话记录(可能是导入或同步来的),不核对就成了「给个路径读任意文件」的口子。
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { query } from '../core/db.js';
import type { SessionPictureBatch } from '../contracts/sessionPictures.js';
import { IMAGE_TOOL_SOURCES, sha256 } from '../tools/builtin/imageEdit.js';

const MAX_BYTES = 40 * 1024 * 1024;
/** 图在这条对话里的 id:消息 id + 第几个文件。文件名会重复(同一张图可能又展示一次),不拿它当 id。 */
const ID_RE = /^(.{1,128})~(\d{1,4})$/;

const list = (v: unknown): any[] => {
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return []; } }
  return Array.isArray(v) ? v : [];
};
const args = (v: unknown): Record<string, unknown> => {
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return {}; } }
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
};
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const isPicture = (f: any): boolean => !!f && typeof f.name === 'string' && IMAGE_TOOL_SOURCES.has(f.source) && (typeof f.path === 'string' || typeof f.dataUrl === 'string');

/** 从旧到新。 */
export async function listSessionPictures(sessionId: string): Promise<SessionPictureBatch[]> {
  const rows = await query<any[]>(
    `SELECT id, tool_calls, tool_results, display_files, timestamp FROM chat_messages WHERE session_id = ? AND role IN ('model', 'assistant') AND display_files IS NOT NULL ORDER BY timestamp ASC`, [sessionId]);
  const out: SessionPictureBatch[] = [];
  for (const row of rows) {
    const files = list(row.display_files);
    if (!files.some(isPicture)) continue;
    // 哪次调用画的:工具结果里写着它交出的文件名
    const results = list(row.tool_results);
    const calls = list(row.tool_calls).map((c) => ({ id: String(c?.id ?? ''), args: args(c?.function?.arguments), said: String(results.find((r) => r?.tool_call_id === c?.id)?.content ?? '') }));
    const batches = new Map<string, SessionPictureBatch>();
    files.forEach((f, i) => {
      if (!isPicture(f)) return;
      const call = calls.find((c) => c.id && c.said.includes(f.name));
      const id = call ? `${row.id}~${call.id}` : String(row.id); // 有的厂商不给调用编号,引擎填 call_0:单看它,两条消息会撞
      const ratio = text(call?.args.size), model = text(call?.args.model);
      const batch = batches.get(id) ?? {
        id, createdAt: Number(row.timestamp) || 0, prompt: text(call?.args.prompt) ?? '', ...(ratio ? { ratio } : {}), ...(model ? { model } : {}),
        edited: f.source === 'edit_image', pictures: [],
      };
      // 同一次调用的同一个文件只算一张(恢复过的会再记一笔)
      if (!batch.pictures.some((p) => p.name === f.name)) batch.pictures.push({ id: `${row.id}~${i}`, name: f.name, mime: text(f.mime) ?? 'image/png', ...(typeof f.path === 'string' ? { path: f.path } : {}) });
      batches.set(id, batch);
    });
    out.push(...batches.values());
  }
  return out;
}

/** 某一张的字节。不是这条对话的、文件不在了、改过了,都返回 null。 */
export async function sessionPictureFile(sessionId: string, id: string): Promise<{ mime: string; bytes: Buffer } | null> {
  const at = ID_RE.exec(id);
  if (!at) return null;
  const [row] = await query<any[]>(`SELECT display_files FROM chat_messages WHERE session_id = ? AND id = ? AND role IN ('model', 'assistant')`, [sessionId, at[1]]);
  const file = list(row?.display_files)[Number(at[2])];
  if (!isPicture(file)) return null;
  try {
    if (typeof file.dataUrl === 'string') return imageOf(Buffer.from(file.dataUrl.slice(file.dataUrl.indexOf(',') + 1), 'base64'));
    if (typeof file.sha256 !== 'string' || !path.isAbsolute(file.path)) return null;
    const stat = await fs.stat(file.path);
    if (!stat.isFile() || stat.size > MAX_BYTES) return null;
    const bytes = await fs.readFile(file.path);
    return sha256(bytes) === file.sha256 ? imageOf(bytes) : null;
  } catch { return null; }
}

/** 类型按字节认,不听记录里写的:回给页面的 Content-Type 只会是这四种。 */
function imageOf(bytes: Buffer): { mime: string; bytes: Buffer } | null {
  const head = bytes.subarray(0, 12);
  const mime = head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png'
    : head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff ? 'image/jpeg'
      : head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp'
        : /^GIF8[79]a/.test(head.toString('latin1', 0, 6)) ? 'image/gif' : null;
  return mime ? { mime, bytes } : null;
}
