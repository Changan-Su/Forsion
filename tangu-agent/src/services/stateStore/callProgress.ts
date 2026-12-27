import type { FinalizeMessageInput } from '../../seams/stateStore.js';
import { canonicalToolName } from '../../tools/toolRegistry.js';
import { isInflightEntry, type CallProgressWrite } from '../runProgress.js';

type Run = (sql: string, params?: any[]) => any[];

export function writeCallProgress(run: Run, m: CallProgressWrite): void {
  const { firstNew, positions, contentOffset, amendment } = m.changes;
  const at = m.timestamp ?? Date.now();
  for (const [i, index] of positions.entries()) {
    const call = m.toolCalls[i];
    const entry = m.toolResults[i];
    if (!entry || entry.tool_call_id !== call.id) throw new Error('Mismatched progress result');
    const flight = isInflightEntry(entry) ? entry.inflight : undefined;
    const state = flight?.state ?? 'done';
    const result = flight ? null : JSON.stringify(entry);
    if (index >= firstNew) {
      // 新批次的第一行带上从上一次写入到现在的正文和文件。
      const head = index === firstNew;
      run(`INSERT INTO agent_call_progress
        (run_id, message_id, call_index, call_id, name, state, side_effect, result, tool_call,
         content_offset, content, reasoning, display_files, model_id, agent_slug, origin, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [m.runId, m.messageId, index, call.id, entry.name, state, flight?.sideEffect ?? 'unknown', result,
        JSON.stringify(call), head ? contentOffset : null, head ? m.content : null, head ? m.reasoning : null,
        head && m.displayFiles?.length ? JSON.stringify(m.displayFiles) : null, m.modelId, m.agentSlug ?? null, m.origin ?? null, at]);
    } else {
      // 等待批准时可能又有了正文。同一调用也可能分多次交图，不能覆盖它最初那批的正文或回执。
      const extra = i === 0 && amendment ? JSON.stringify({
        after: firstNew, sequence: amendment, offset: contentOffset, content: m.content, reasoning: m.reasoning,
        modelId: m.modelId, agentSlug: m.agentSlug, origin: m.origin, files: m.displayFiles,
      }) : null;
      const saved = run(`UPDATE agent_call_progress
        SET state = ?, side_effect = COALESCE(?, side_effect), result = ?
          ${extra ? ", amendments = json_insert(COALESCE(amendments, '[]'), '$[#]', json(?))" : ''}
        WHERE run_id = ? AND message_id = ? AND call_index = ? AND call_id = ? RETURNING call_id`,
      [state, flight?.sideEffect ?? null, result, ...(extra ? [extra] : []), m.runId, m.messageId, index, call.id]);
      if (!saved.length) throw new Error('Missing progress row');
    }
  }
}

export function clearCallProgress(run: Run, runId: string, messageId: string): void {
  run('DELETE FROM agent_call_progress WHERE run_id = ? AND message_id = ?', [runId, messageId]);
}

function resultOf(row: any): any {
  if (row.state === 'done' && typeof row.result === 'string') {
    let result;
    try { result = JSON.parse(row.result); } catch { return; }
    if (result?.tool_call_id !== row.call_id || typeof result.name !== 'string'
      || canonicalToolName(result.name) !== canonicalToolName(row.name)) throw new Error('Conflicting progress result');
    if (typeof result.content === 'string' && !result.inflight) return result;
  } else if ((row.state === 'pending' || row.state === 'started') && row.result === null && typeof row.side_effect === 'string' && row.side_effect) {
    return { tool_call_id: row.call_id, name: row.name, inflight: { state: row.state, sideEffect: row.side_effect } };
  }
}

function parseProgress(value: string): any {
  // 解析器的报错可能带上文件或调用参数。恢复失败时只记录所属任务。
  try { return JSON.parse(value); } catch { throw new Error('Invalid progress data'); }
}

function checkedFiles(files: any): any[] {
  if (!Array.isArray(files) || !files.every(f => typeof f?.name === 'string' && f.name
    && (f.path || f.dataUrl) && (f.path === undefined || typeof f.path === 'string')
    && (f.dataUrl === undefined || typeof f.dataUrl === 'string')
    && (f.imageDelivery === undefined || (typeof f.imageDelivery?.id === 'string' && f.imageDelivery.id
      && typeof f.imageDelivery.receipt === 'string' && f.imageDelivery.receipt)))) throw new Error('Invalid progress files');
  return files;
}

/** 清理失败时一轮可留有多段。分支只读尚未落库的一段，启动恢复按消息逐段核对。 */
export function readCallProgress(run: Run, runId: string, sessionId: string, messageId?: string):
  (FinalizeMessageInput & { unreadableResult?: true }) | undefined {
  const rows = messageId === undefined
    ? run(`SELECT p.* FROM agent_call_progress p WHERE p.run_id = ?
          AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.id = p.message_id AND m.session_id = ? AND m.role = 'model')
          ORDER BY p.call_index`, [runId, sessionId])
    : run('SELECT * FROM agent_call_progress WHERE run_id = ? AND message_id = ? ORDER BY call_index', [runId, messageId]);
  if (!rows.length) return;
  const first = rows[0];
  if (!first.message_id || first.content_offset !== 0 || !Number.isSafeInteger(first.timestamp)) throw new Error('Invalid progress segment');
  const [existing] = run('SELECT session_id, role, display_files FROM chat_messages WHERE id = ?', [first.message_id]);
  if (existing && (existing.session_id !== sessionId || existing.role !== 'model')) throw new Error('Unexpected progress owner');
  const receipts = existing?.display_files == null ? [] : checkedFiles(parseProgress(existing.display_files));
  const displayFiles: any[] = [];
  const amendments: any[] = [];
  for (const row of rows) {
    if (row.amendments == null) continue;
    const list = parseProgress(row.amendments);
    if (!Array.isArray(list) || list.some(a => !Number.isInteger(a?.after) || a.after <= row.call_index || a.after > rows.length)) {
      throw new Error('Invalid progress order');
    }
    amendments.push(...list);
  }
  amendments.sort((a, b) => a.sequence - b.sequence);
  let next = 0;
  let content = '';
  let reasoning = '';
  let modelId = first.model_id, agentSlug = first.agent_slug, origin = first.origin;
  const append = (offset: number, text: string, thought: string, model: string, slug?: string, source?: string) => {
    if (!Number.isInteger(offset) || offset < 0 || offset > content.length || typeof text !== 'string'
      || typeof thought !== 'string' || typeof model !== 'string' || !model
      || (slug != null && typeof slug !== 'string') || (source != null && typeof source !== 'string')) {
      throw new Error('Invalid progress text');
    }
    content = content.slice(0, offset) + text;
    reasoning = thought;
    modelId = model;
    agentSlug = slug;
    origin = source;
  };
  const toolCalls = [];
  const toolResults = [];
  for (const [index, row] of rows.entries()) {
    const call = parseProgress(row.tool_call);
    if (row.message_id !== first.message_id || row.call_index !== index || !row.call_id || call?.id !== row.call_id
      || typeof call.function?.name !== 'string' || !call.function.name || typeof call.function.arguments !== 'string'
      || typeof row.name !== 'string' || canonicalToolName(call.function.name) !== canonicalToolName(row.name)) {
      throw new Error('Invalid progress call');
    }
    toolCalls.push(call);
    if (row.content_offset !== null || row.content !== null || row.reasoning !== null) {
      append(row.content_offset, row.content, row.reasoning, row.model_id, row.agent_slug, row.origin);
    }
    if (row.display_files !== null) displayFiles.push(...checkedFiles(parseProgress(row.display_files)));
    while (amendments[next]?.after === index + 1) {
      const a = amendments[next++];
      if (a.sequence !== next) throw new Error('Invalid progress sequence');
      append(a.offset, a.content, a.reasoning, a.modelId, a.agentSlug, a.origin);
      if (a.files !== undefined) displayFiles.push(...checkedFiles(a.files));
    }
    toolResults.push(resultOf(row));
  }
  if (next !== amendments.length) throw new Error('Invalid progress order');
  for (let i = 0; i < Math.min(receipts.length, displayFiles.length); i++) {
    if (JSON.stringify(receipts[i]) !== JSON.stringify(displayFiles[i])) throw new Error('Conflicting delivery receipts');
  }
  // 结果损坏时只信能核对的真结果，其余都可能已经生效，不能提示模型直接重做。
  const unreadableResult = toolResults.some(r => !r);
  if (unreadableResult) {
    for (const [i, row] of rows.entries()) {
      if (!toolResults[i] || isInflightEntry(toolResults[i])) {
        toolResults[i] = { tool_call_id: row.call_id, name: row.name, inflight: { state: 'started', sideEffect: 'unknown' } };
      }
    }
  }
  return {
    messageId: first.message_id, sessionId, timestamp: first.timestamp, modelId,
    agentSlug, origin, content, reasoning, toolCalls, toolResults,
    displayFiles: receipts.length > displayFiles.length ? receipts : displayFiles,
    ...(unreadableResult && { unreadableResult: true }),
  };
}
