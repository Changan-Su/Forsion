import type { FinalizeMessageInput } from '../../seams/stateStore.js';
import { isInflightEntry, type CallProgressWrite } from '../runProgress.js';

type Run = (sql: string, params?: any[]) => any[];

export function writeCallProgress(run: Run, m: CallProgressWrite): void {
  const { firstNew, positions, contentOffset } = m.changes;
  const at = m.timestamp ?? Date.now();
  for (const [i, index] of positions.entries()) {
    const call = m.toolCalls[i];
    const entry = m.toolResults[i];
    if (!entry || entry.tool_call_id !== call.id) throw new Error('Mismatched progress result');
    const flight = isInflightEntry(entry) ? entry.inflight : undefined;
    const state = flight?.state ?? 'done';
    const result = flight ? null : JSON.stringify(entry);
    const files = i === 0 && m.displayFiles?.length ? JSON.stringify(m.displayFiles) : null;
    if (index >= firstNew) {
      // 一批调用只带一份新增正文。后续的开始和完成只更新该调用的状态和结果。
      const head = index === firstNew;
      run(`INSERT INTO agent_call_progress
        (run_id, message_id, call_index, call_id, name, state, side_effect, result, tool_call,
         content_offset, content, reasoning, display_files, model_id, agent_slug, origin, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [m.runId, m.messageId, index, call.id, entry.name, state, flight?.sideEffect ?? 'unknown', result,
        JSON.stringify(call), head ? contentOffset : null, head ? m.content : null, head ? m.reasoning : null,
        files, m.modelId, m.agentSlug ?? null, m.origin ?? null, at]);
    } else {
      const saved = run(`UPDATE agent_call_progress
        SET state = ?, side_effect = COALESCE(?, side_effect), result = ?, display_files = COALESCE(?, display_files)
        WHERE run_id = ? AND message_id = ? AND call_index = ? AND call_id = ? RETURNING call_id`,
      [state, flight?.sideEffect ?? null, result, files, m.runId, m.messageId, index, call.id]);
      if (!saved.length) throw new Error('Missing progress row');
    }
  }
}

export function clearCallProgress(run: Run, runId: string, messageId: string): void {
  run('DELETE FROM agent_call_progress WHERE run_id = ? AND message_id = ?', [runId, messageId]);
}

function resultOf(row: any): any {
  if (row.state === 'done' && typeof row.result === 'string') {
    const result = JSON.parse(row.result);
    if (result?.tool_call_id === row.call_id && typeof result.content === 'string' && !result.inflight) return result;
  } else if ((row.state === 'pending' || row.state === 'started') && row.result === null && typeof row.side_effect === 'string' && row.side_effect) {
    return { tool_call_id: row.call_id, name: row.name, inflight: { state: row.state, sideEffect: row.side_effect } };
  }
  throw new Error('Invalid progress result');
}

/** 必须和助手消息的写入、进度行的删除共用事务，避免两个恢复进程中较晚的一个覆盖已落库的消息。 */
export function readCallProgress(run: Run, runId: string, sessionId: string): FinalizeMessageInput | undefined {
  const rows = run('SELECT * FROM agent_call_progress WHERE run_id = ? ORDER BY call_index', [runId]);
  if (!rows.length) return;
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (!first.message_id || first.content_offset !== 0) throw new Error('Invalid progress segment');
  const [existing] = run('SELECT session_id, role, display_files FROM chat_messages WHERE id = ?', [first.message_id]);
  if (existing && (existing.session_id !== sessionId || existing.role !== 'model')) throw new Error('Unexpected progress owner');
  // 图片交付可能先于工具返回。消息里的交付回执和进度里的文件都按追加顺序排列。
  let displayFiles = existing?.display_files == null ? [] : JSON.parse(existing.display_files);
  if (!Array.isArray(displayFiles)) throw new Error('Invalid message files');
  let content = '';
  let reasoning = '';
  let unknown = false;
  const toolCalls = [];
  const toolResults = [];
  for (const [index, row] of rows.entries()) {
    const call = JSON.parse(row.tool_call);
    if (row.message_id !== first.message_id || row.call_index !== index || !row.call_id || call?.id !== row.call_id
      || typeof call.function?.name !== 'string' || !call.function.name || typeof call.function.arguments !== 'string') {
      throw new Error('Invalid progress call');
    }
    toolCalls.push(call);
    if (row.content_offset !== null) {
      if (!Number.isInteger(row.content_offset) || row.content_offset < 0 || row.content_offset > content.length
        || typeof row.content !== 'string' || typeof row.reasoning !== 'string') throw new Error('Invalid progress text');
      content = content.slice(0, row.content_offset) + row.content;
      reasoning = row.reasoning;
    }
    if (row.display_files !== null) {
      const files = JSON.parse(row.display_files);
      if (!Array.isArray(files)) throw new Error('Invalid progress files');
      if (files.length > displayFiles.length) displayFiles = files;
    }
    try { toolResults.push(resultOf(row)); }
    catch { unknown = true; toolResults.push(undefined); }
  }
  // 结果损坏时只信能核对的真结果，其余都可能已经生效，不能提示模型直接重做。
  if (unknown) {
    for (const [i, row] of rows.entries()) {
      if (!toolResults[i] || isInflightEntry(toolResults[i])) {
        toolResults[i] = { tool_call_id: row.call_id, name: row.name, inflight: { state: 'started', sideEffect: 'unknown' } };
      }
    }
  }
  return {
    messageId: first.message_id, sessionId, timestamp: first.timestamp, modelId: last.model_id,
    agentSlug: last.agent_slug, origin: last.origin, content, reasoning, toolCalls, toolResults, displayFiles,
  };
}
