/**
 * 会话分支(branch):从某条历史消息「之后」复制出一个新会话,继承到该点为止的全部对话。
 * 区别于 /new(空会话)——新会话即一个普通独立会话,已预填历史,可直接续聊走另一条方向。
 *
 * 同时供 HTTP 路由(routes/sessions.ts)与 TUI(tui/app.tsx)进程内调用——两者都走 core/db 的 query。
 * SQLite(standalone)/Postgres(microserver) 通吃。
 */
import { v4 as uuidv4 } from 'uuid';
import { getDbType, messageTimeOrder, query } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import { readCallProgress } from './stateStore/callProgress.js';
import { rawConfigIsPluginMode } from './pluginModes.js';

/** JSON 列归一:对象→字符串、字符串原样、空→null。匹配既有 INSERT 风格(两后端都吃字符串)。 */
function asJsonText(v: any): string | null {
  if (v == null) return null;
  return typeof v === 'string' ? v : JSON.stringify(v);
}

export interface BranchSessionInput {
  sourceSessionId: string;
  userId: string;
  appId: string;
  /** 分支点消息 id(含该点)——其 timestamp 及之前的消息会被继承。须属于源会话。 */
  messageId: string;
  /** 新会话标题;缺省取源会话标题。 */
  title?: string;
  /** 新会话 kind(缺省 'user');Historian 辅助讨论传 'discussion' → 不进用户会话列表。 */
  kind?: string;
  /** 只继承分支点前最近 N 条消息(缺省全量);后台讨论用轻量窗口,避免长会话整表复制。 */
  lastN?: number;
  /** Background Session 父链接:指回来源会话(右栏「子聊天」经 /background 端点持久列出)。缺省 null。 */
  parentSessionId?: string;
  /** 并进新会话 agent_config 的键(远端发起的分支传 { remoteOrigin }):随建会话的同一条 INSERT 落库 ——
   *  先插无标记的行、复制完消息再补标记,中间(以及复制失败时)就有一条无标记的活动会话(桌面 D1 会把它的目录当本机会话根)。 */
  configOverlay?: Record<string, unknown>;
  /** 用户从这条消息分出的分支(只有 /branch 路由传):记进 fork_message_id,「从这里分出」块和 agent 的分支段靠它认。
   *  Historian 讨论 / TUI 不传 —— 它们不是用户眼里的分支。 */
  forkMessageId?: string;
}

/**
 * 从 sourceSessionId 的 messageId(含)处分支出新会话。
 * 返回 { id, copied } 或 null(源会话不存在/非本人本 app,或 messageId 不属于该会话)。
 */
export async function branchSession(input: BranchSessionInput): Promise<{ id: string; copied: number } | null> {
  const { sourceSessionId, userId, appId, messageId, title, kind, lastN, parentSessionId, configOverlay, forkMessageId } = input;

  // 1) 源会话 + owner/app 校验
  const srcRows = await query<any[]>(
    `SELECT id, user_id, app_id, title, title_manual, model_id, emoji, emoji_manual, agent_config, project_path, project_name, projectless
     FROM chat_sessions WHERE id = ? LIMIT 1`,
    [sourceSessionId],
  );
  const src = srcRows[0];
  if (!src || src.user_id !== userId || src.app_id !== appId) return null;
  // 插件模式的会话不能分支(HTTP 路由先回 409;TUI 等直接调这里的也挡住):分支照抄历史和配置,
  // 等于绕过「只在本机建会话时写一次 mode」
  if (rawConfigIsPluginMode(src.agent_config)) return null;

  // 2) 分支点时间戳(含该消息);消息须属于源会话
  const msgRows = await query<any[]>(
    `SELECT timestamp FROM chat_messages WHERE id = ? AND session_id = ? LIMIT 1`,
    [messageId, sourceSessionId],
  );
  // 取分支点时可能正好封段。事务内重查正式消息，尚未封段时只为分支拼一次进度。
  const pending = !msgRows[0] && getDbType() === 'sqlite' ? deps().host.transactionSync?.(run => {
    const [saved] = run('SELECT timestamp FROM chat_messages WHERE id = ? AND session_id = ?', [messageId, sourceSessionId]);
    if (saved) { msgRows.push(saved); return; }
    if (!run("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_runs'").length) return;
    const [owner] = run(`SELECT r.id FROM agent_runs r JOIN agent_call_progress p ON p.run_id = r.id
      WHERE p.message_id = ? AND p.call_index = 0 AND r.session_id = ? AND r.user_id = ? AND r.app_id = ?`,
    [messageId, sourceSessionId, userId, appId]);
    if (owner) return readCallProgress(run, owner.id, sourceSessionId);
  }) : undefined;
  if (!msgRows[0] && !pending) return null;
  const throughTs = Number(pending?.timestamp ?? msgRows[0].timestamp);

  // 3) 建新会话:克隆模型/配置/工程信息(archived/todos 走默认,从干净状态起;kind 可指定,缺省 'user')
  const newId = uuidv4();
  const newTitle = (typeof title === 'string' && title.trim() ? title.trim() : (src.title || 'New Chat')).slice(0, 200);
  let cfgText = asJsonText(src.agent_config);
  if (configOverlay) {
    let base: any = src.agent_config;
    if (typeof base === 'string') { try { base = JSON.parse(base); } catch { base = null; } }
    cfgText = JSON.stringify({ ...(base && typeof base === 'object' && !Array.isArray(base) ? base : {}), ...configOverlay });
  }
  await query(
    `INSERT INTO chat_sessions (id, user_id, app_id, title, title_manual, model_id, emoji, emoji_manual, agent_config, project_path, project_name, projectless, kind, parent_session_id, fork_message_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    // 手动标记跟着值走:沿用源标题才算手动(/branch 缺省叫 New Chat,要由 Historian 起名),图标原样复制。
    [newId, userId, appId, newTitle, !!src.title_manual && newTitle === src.title, src.model_id, src.emoji, !!src.emoji_manual,
     cfgText, src.project_path, src.project_name, !!src.projectless, kind || 'user', parentSessionId || null, forkMessageId || null],
  );

  // 4) 复制 timestamp <= 分支点 的消息:新 uuid,保留原 timestamp 与全部字段(lastN → 只取最近 N 条)
  // 同一毫秒的几行按落库先后排:不然最近 N 条的名额会让给同毫秒里更早的那条,倒序再翻回来时它们在新会话里的先后也会反过来
  const msgs = lastN && lastN > 0
    ? (await query<any[]>(
        `SELECT id, role, content, timestamp, model_id, reasoning, is_error, tool_calls, tool_results, attachments, display_files, agent_slug, origin
         FROM chat_messages WHERE session_id = ? AND timestamp <= ? ORDER BY ${messageTimeOrder('DESC')} LIMIT ?`,
        [sourceSessionId, throughTs, Math.floor(lastN)],
      )).reverse()
    : await query<any[]>(
        `SELECT id, role, content, timestamp, model_id, reasoning, is_error, tool_calls, tool_results, attachments, display_files, agent_slug, origin
         FROM chat_messages WHERE session_id = ? AND timestamp <= ? ORDER BY ${messageTimeOrder('ASC')}`,
        [sourceSessionId, throughTs],
      );
  if (pending && !msgs.some(m => m.id === messageId)) {
    msgs.push({ role: 'model', content: pending.content, timestamp: pending.timestamp, model_id: pending.modelId,
      reasoning: pending.reasoning || null, is_error: false, tool_calls: pending.toolCalls, tool_results: pending.toolResults,
      display_files: pending.displayFiles?.length ? pending.displayFiles : null, agent_slug: pending.agentSlug, origin: pending.origin });
    if (lastN && lastN > 0 && msgs.length > Math.floor(lastN)) msgs.shift();
  }
  // ponytail: 逐行插入。分支是一次性操作(非热路径),量大再批量;与既有删除级联一样不开显式事务。
  for (const m of msgs) {
    await query(
      `INSERT INTO chat_messages
         (id, session_id, role, content, timestamp, model_id, reasoning, is_error, tool_calls, tool_results, attachments, display_files, agent_slug, origin)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [uuidv4(), newId, m.role, m.content, m.timestamp, m.model_id, m.reasoning, m.is_error,
       asJsonText(m.tool_calls), asJsonText(m.tool_results), asJsonText(m.attachments), asJsonText(m.display_files),
       m.agent_slug ?? null, m.origin ?? null],
    );
  }

  // 5) fork 子会话的主会话背景(childSessions.seedForkContext 落的 through_timestamp=1 检查点)跟着走:它不在消息行里,不拷就丢了
  // 尽力而为(同 compaction 的 fail-safe):没有这张表的宿主 / 读写失败不影响分支本身
  try {
    const seeds = await query<any[]>(`SELECT summary FROM session_summaries WHERE session_id = ? AND through_timestamp = 1`, [sourceSessionId]);
    for (const s of seeds) {
      await query(`INSERT INTO session_summaries (id, session_id, summary, through_timestamp) VALUES (?, ?, ?, 1)`, [uuidv4(), newId, s.summary]);
    }
  } catch { /* 背景丢了只是少上下文 */ }

  return { id: newId, copied: msgs.length };
}
