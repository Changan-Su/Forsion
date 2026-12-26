/**
 * 会话列表接口上的两个只读字段,现算、不写任何东西:
 * last_line = 左栏私聊行名字下面那句「最后一句话」,只给 Agent 私聊(agent_config.soloAgentSlug)算;
 * last_question = 在等用户的普通会话结尾那句问话。
 * 机器行(续跑 / 审批回执 / 子会话回报 / 会话消息,都以 `<标签` 开头)和空的助手行(只调了工具)跳过。
 * 读不到就不带字段:客户端把「没有」当「不知道」。
 */
import { getDbType, query } from '../core/db.js';

export interface SoloLastLine { role: 'user' | 'assistant'; text: string; at: number }

const MACHINE_ROW = /^<[a-z_]+[\s>]/;
const MAX_CHARS = 120;

function stripMarkdown(content: string): string {
  return content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
    .replace(/^[ \t>#*+-]+/gm, '')
    .replace(/[*_`~]+/g, '')
    .trim();
}

export function plainLine(content: string): string {
  return stripMarkdown(content).replace(/\s+/g, ' ').slice(0, MAX_CHARS);
}

/** 保留句末标点和闭引号。短问句带上同段前一句，便于看懂指代。 */
export function questionText(content: string): string {
  const paragraph = stripMarkdown(content).split(/\r?\n\s*\n/).at(-1) || '';
  const starts = [0];
  for (const m of paragraph.matchAll(/(?:[。！？!?]+|[.](?=\s))["'”’」』)）\]】〉》]*\s*|\n+/g)) {
    const end = m.index! + m[0].length;
    if (end < paragraph.length) starts.push(end);
  }
  let text = paragraph.slice(starts.at(-1)).trim();
  if ([...text].length < 8 && starts.length > 1) text = paragraph.slice(starts.at(-2)).trim();
  const chars = [...text.replace(/\s+/g, ' ')];
  return chars.length > 160 ? '…' + chars.slice(-159).join('') : chars.join('');
}

type Row = { role: string; content: string | null; timestamp: number | string | null };

/** 新 → 旧排好的几行里挑第一句人说的话。 */
export function pickLastLine(rows: Row[]): SoloLastLine | undefined {
  for (const r of rows) {
    // 引擎存的助手回复是 'model';'assistant' 留给旧行
    const role = r.role === 'user' ? 'user' : r.role === 'model' || r.role === 'assistant' ? 'assistant' : null;
    if (!role) continue;
    const raw = String(r.content ?? '').trim();
    if (!raw || MACHINE_ROW.test(raw)) continue;
    const text = plainLine(raw);
    if (!text) continue;
    return { role, text, at: Number(r.timestamp) || 0 };
  }
  return undefined;
}

export function soloLastLines(ids: string[]) {
  return recentLines(ids, pickLastLine);
}

export function lastQuestions(ids: string[]) {
  return recentLines(ids, (rows) => {
    for (const r of rows) {
      if (r.role !== 'assistant' && r.role !== 'model') continue;
      const raw = String(r.content ?? '').trim();
      if (!raw || MACHINE_ROW.test(raw)) continue;
      const text = questionText(raw);
      if (text) return { id: r.id, text, at: Number(r.timestamp) || 0 };
    }
  });
}

/** 每条会话取最近 30 行来挑;一条查不到不影响别的。排序和 idx_chat_messages_time 一致(COALESCE + 行序兜底),走索引不排全表。 */
async function recentLines<T>(ids: string[], pick: (rows: (Row & { id: string })[]) => T | undefined) {
  const out = new Map<string, T>();
  await Promise.all(ids.map(async (id) => {
    try {
      const tie = getDbType() === 'sqlite' ? 'rowid' : 'id';
      const rows = await query<any[]>(
        `SELECT id, role, content, COALESCE(timestamp, 0) AS timestamp FROM chat_messages WHERE session_id = ?
         ORDER BY COALESCE(timestamp, 0) DESC, ${tie} DESC LIMIT 30`, [id]);
      const line = pick(rows);
      if (line) out.set(id, line);
    } catch (e: any) {
      console.warn('[sessions] last line lookup failed:', e?.message || e);
    }
  }));
  return out;
}
