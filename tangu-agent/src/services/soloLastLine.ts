/**
 * 左栏私聊行名字下面那句「最后一句话」(私聊聊天化方案 A,12-18,第一步界面唯一的引擎改动):会话列表接口上的只读字段,
 * 只给 Agent 私聊(agent_config.soloAgentSlug)算,不写任何东西。机器行(续跑 / 审批回执 / 子会话回报 / 会话消息,都以 `<标签` 开头)
 * 和空的助手行(只调了工具)跳过。读不到就不带这个字段 —— 客户端把「没有」当「不知道」,照旧写原来的小字。
 */
import { query } from '../core/db.js';

export interface SoloLastLine { role: 'user' | 'assistant'; text: string; at: number }

const MACHINE_ROW = /^<[a-z_]+[\s>]/;
const MAX_CHARS = 120;

/** 一行纯文字:去掉常见 Markdown 记号,压成一行,截断。 */
export function plainLine(content: string): string {
  return content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
    .replace(/^[\s>#*+-]+/gm, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_CHARS);
}

/** 新 → 旧排好的几行里挑第一句人说的话。 */
export function pickLastLine(rows: Array<{ role: string; content: string | null; timestamp: number | string | null }>): SoloLastLine | undefined {
  for (const r of rows) {
    if (r.role !== 'user' && r.role !== 'assistant') continue;
    const raw = String(r.content ?? '').trim();
    if (!raw || MACHINE_ROW.test(raw)) continue;
    const text = plainLine(raw);
    if (!text) continue;
    return { role: r.role, text, at: Number(r.timestamp) || 0 };
  }
  return undefined;
}

/** 每条私聊取最近 12 行里的最后一句;一条查不到不影响别的。 */
export async function soloLastLines(ids: string[]): Promise<Map<string, SoloLastLine>> {
  const out = new Map<string, SoloLastLine>();
  await Promise.all(ids.map(async (id) => {
    try {
      const rows = await query<any[]>(
        `SELECT role, content, timestamp FROM chat_messages WHERE session_id = ? AND role IN ('user', 'assistant')
         ORDER BY timestamp DESC LIMIT 12`, [id]);
      const line = pickLastLine(rows);
      if (line) out.set(id, line);
    } catch (e: any) {
      console.warn('[sessions] last line lookup failed:', e?.message || e);
    }
  }));
  return out;
}
