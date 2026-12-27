import { createHash } from 'node:crypto';
import { query as defaultQuery, getDbType } from '../core/db.js';
import { AGENT_ROLES, CARD_KINDS, isLedgerField, type LedgerEvent } from './telemetryLedger.js';

export const DIAGNOSTICS_SUMMARY_VERSION = 1 as const;
const DAY_MS = 86_400_000;
const SESSION_KINDS = ['user', 'teamwork', 'discussion', 'delegate'] as const;
const MEMORY_ACTION_PREFIXES = ['memory', 'harness', 'project_memory', 'human', 'dream', 'log_appended'] as const;
const LEDGER_EVENTS = ['daily_muse', 'daily_muse_card', 'daily_memory', 'daily_judge', 'daily_human'] as const;
const TERMINAL_RUN_STATUSES = new Set(['done', 'failed', 'aborted']);
const RUN_MODES: Record<string, string> = {
  user: 'chat', agent: 'agent', muse: 'muse', historian: 'historian', teamwork: 'team', discussion: 'team', subagent: 'task',
};
const APPROVAL_REASON_KINDS = new Set(['custom-ask', 'escalate', 'mode', 'protected', 'control', 'always']);
const APPROVAL_MODES = new Set(['readonly', 'auto-edit', 'full-auto', 'custom']);
const OUTCOMES: Record<string, string> = { done: 'done', failed: 'error', aborted: 'aborted' };
const SAFE_ID = /^[A-Za-z0-9._:@+-]{1,128}$/;
const SAFE_DAY = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_SQL_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

export type DiagnosticsSection = 'sessions' | 'runs' | 'memory' | 'ledger';
export const DIAGNOSTICS_SECTIONS: readonly DiagnosticsSection[] = ['sessions', 'runs', 'memory', 'ledger'];

export interface DiagnosticsSummaryRequest {
  sections?: readonly DiagnosticsSection[];
  now?: Date;
  sessionsSince?: string;
  runsSince?: string;
  until?: string;
  runCursorAt?: string;
  runCursorId?: string;
  runBefore?: string;
  ledgerAfter?: string;
  ledgerBefore?: string;
  museUsageAfter?: string;
  accountId?: string;
}

export type SummaryError = { error: { code: 'READ_FAILED' } };

export interface SessionsSummary {
  sessions: Array<{
    id: string;
    kind: string;
    parent?: string;
    app?: string;
    model?: string;
    archived: boolean;
    createdAt: string | null;
    updatedAt: string | null;
    changedAt: string | null;
    messageCount: number;
    errorCount: number;
    toolCallCount: number;
    toolArgChars: number;
    toolResultChars: number;
    attachmentCount: number;
  }>;
}

export interface RunToolSummary {
  name: string;
  n: number;
  errors: number;
  ms: number;
  maxMs: number;
}

export interface RunSummary {
  id: string;
  session?: string;
  kind?: string;
  app?: string;
  model?: string;
  status: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  steps: number;
  tokens: number;
  retries: number;
  llmCalls: number;
  prompt: number;
  completion: number;
  cached: number;
  reasoning: number;
  llmMs: number;
  ttftMaxMs: number;
  requestMaxBytes: number;
  errorCount: number;
  tools: RunToolSummary[];
  outcome: string;
  durationMs?: number;
  errorClass?: string;
  partial?: boolean;
  muse?: {
    trigger: string;
    run: UsageCounters;
    keepalive: UsageCounters;
  };
}

export interface UsageCounters {
  calls: number;
  input: number;
  output: number;
  reportedInput: number;
  cached: number;
}

export interface RunTelemetryEvent {
  event: 'agent_run' | 'tool_call' | 'approval';
  ts: string;
  props: Record<string, string | number | boolean>;
}

export interface RunsSummary {
  runs: RunSummary[];
  events: RunTelemetryEvent[];
  cursor: { at: string; id: string };
}

export interface MemorySummary {
  activity: Array<{ at: string | null; agent?: string; action?: string; session?: string }>;
}

export interface LedgerSummary {
  days: Array<{ day: string; entries: Array<{ event: LedgerEvent; dim?: string; field: string; n: number }> }>;
  complete: true;
}

export interface DiagnosticsSummary {
  version: typeof DIAGNOSTICS_SUMMARY_VERSION;
  sessions?: SessionsSummary | SummaryError;
  runs?: RunsSummary | SummaryError;
  memory?: MemorySummary | SummaryError;
  ledger?: LedgerSummary | SummaryError;
}

export type DiagnosticsQuery = <T = any>(sql: string, params?: any[]) => Promise<T>;

type AnyRecord = Record<string, unknown>;

const rowsOf = <T extends AnyRecord>(value: unknown): T[] => {
  if (!Array.isArray(value)) throw new Error('diagnostics query did not return rows');
  return value as T[];
};

const recordOf = (value: unknown): AnyRecord | undefined => {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as AnyRecord;
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as AnyRecord : undefined;
  } catch {
    return undefined;
  }
};

const arrayOf = (value: unknown): unknown[] => {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const toolArgCharsOf = (value: unknown): number => arrayOf(value).reduce<number>((total, call) => {
  const item = recordOf(call);
  const fn = recordOf(item?.function);
  const args = fn?.arguments ?? item?.arguments;
  return total + (typeof args === 'string' ? args.length : 0);
}, 0);

const pathOf = (value: unknown, path: string): unknown => {
  let current: unknown = value;
  for (const key of path.split('.')) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined;
    current = (current as AnyRecord)[key];
  }
  return current;
};

const nonNegative = (value: unknown): number => {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
};

const positive = (value: unknown): number => {
  const n = nonNegative(value);
  return n > 0 ? n : 0;
};

const safeId = (value: unknown, max = 128): string | undefined => {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || !SAFE_ID.test(value)) return undefined;
  if (/^(?:bearer|sk-|ghp_)/i.test(value)) return undefined;
  if (!/^pr-[a-f0-9]{48}$/i.test(value) && !/^market-[0-9a-f-]{36}$/i.test(value)
      && (/^[0-9a-f]{32,}$/i.test(value) || /^[A-Za-z0-9+/]{40,}={0,2}$/.test(value) || /^[A-Za-z0-9_-]{40,}$/.test(value))) return undefined;
  return value;
};

const safeTool = (value: unknown, source?: unknown): string | undefined => {
  if (source === 'plugin') return 'plugin';
  if (source === 'mcp' || (typeof value === 'string' && value.startsWith('mcp__'))) return 'mcp';
  return safeId(value, 80);
};

const safeToolSource = (source: unknown): 'builtin' | 'mcp' | 'plugin' | 'other' =>
  source === 'builtin' || source === 'mcp' || source === 'plugin' ? source : 'other';

const safePluginId = (value: unknown, official: unknown): string | undefined => {
  if (typeof value !== 'string' || !value) return undefined;
  const market = /^market-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(value);
  if (market) return market[1].toLowerCase();
  return (official === true || official === 1) && /^[a-z0-9][a-z0-9-]{0,79}$/.test(value) ? value : undefined;
};

const safeModel = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || !value) return undefined;
  const last = value.slice(value.lastIndexOf('/') + 1);
  return safeId(last, 80);
};

const safeTime = (value: unknown): string | null => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value !== 'string' || !value) return null;
  const raw = SAFE_SQL_TIME.test(value) ? `${value.replace(' ', 'T')}Z` : value;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

const sqlTime = (value: Date | number): string => {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().slice(0, 19).replace('T', ' ');
};

const dayOf = (value: Date | number): string => {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().slice(0, 10);
};

const compareTime = (a: unknown, b: unknown): number => {
  const left = safeTime(a);
  const right = safeTime(b);
  if (!left || !right) return 0;
  return left.localeCompare(right);
};

const sessionKind = (value: unknown): string => {
  const kind = typeof value === 'string' ? value : '';
  return RUN_MODES[kind] ? kind : 'other';
};

const modeOf = (value: unknown): string => RUN_MODES[typeof value === 'string' ? value : ''] ?? 'other';

const outcomeOf = (status: unknown): string => OUTCOMES[typeof status === 'string' ? status : ''] ?? 'other';

const statusOf = (value: unknown): string | null => {
  const status = typeof value === 'string' ? value : '';
  return ['queued', 'running', 'done', 'failed', 'aborted'].includes(status) ? status : null;
};

const errorClassOf = (error: unknown, status: unknown): string | undefined => {
  if (status === 'aborted') return 'aborted';
  if (typeof error !== 'string' || !error) return undefined;
  const text = error.toLowerCase();
  if (/abort|cancel/.test(text)) return 'aborted';
  if (/timeout|timed out|etimedout/.test(text)) return 'timeout';
  if (/token_quota_exceeded/.test(text)) return 'quota';
  if (/\b429\b|rate.?limit|too many requests|quota/.test(text)) return 'rate_limit';
  if (/\b40[13]\b|unauthori[sz]ed|forbidden|invalid api key|authentication/.test(text)) return 'auth';
  if (/context.{0,20}(length|window|too long)|maximum context|too many tokens|prompt is too long/.test(text)) return 'context_length';
  if (/econn|enotfound|eai_again|socket|network|fetch failed|getaddrinfo/.test(text)) return 'network';
  if (/\b5\d\d\b|upstream|bad gateway|overloaded|service unavailable/.test(text)) return 'upstream';
  if (/tool/.test(text)) return 'tool';
  return 'other';
};

const providerKindOf = (model: unknown): string => {
  if (typeof model !== 'string' || !model) return 'other';
  if (/^pr-[a-f0-9]{48}$/.test(model)) return 'forsion';
  if (/^codex\//.test(model)) return 'codex';
  if (/^(?:ollama|lmstudio|local)[/:]/i.test(model)) return 'local';
  return 'byok';
};

const ownerHash = (accountId: string | undefined): string | null => accountId ? createHash('sha256').update(accountId).digest('hex') : null;

const parseDateParam = (value: string | undefined, fallback: string): string => {
  if (!value) return fallback;
  if (SAFE_SQL_TIME.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('invalid date');
  return sqlTime(date);
};

const parseDayParam = (value: string | undefined, fallback: string): string => {
  if (!value) return fallback;
  if (!SAFE_DAY.test(value)) throw new Error('invalid day');
  return value;
};

const fixedError = (): SummaryError => ({ error: { code: 'READ_FAILED' } });

function addTool(tools: Map<string, RunToolSummary>, name: string, failed: boolean, ms: number): void {
  const current = tools.get(name) ?? { name, n: 0, errors: 0, ms: 0, maxMs: 0 };
  current.n++;
  if (failed) current.errors++;
  current.ms += ms;
  current.maxMs = Math.max(current.maxMs, ms);
  tools.set(name, current);
}

function usageCounters(): UsageCounters {
  return { calls: 0, input: 0, output: 0, reportedInput: 0, cached: 0 };
}

interface ApprovalGroup {
  tool?: string;
  toolSource: string;
  reasonKind: string;
  mode: string;
  asked: number;
  approved: number;
  rejected: number;
  expired: number;
  decideSecTotal: number;
  remoteAnswers: number;
}

interface RunEventAggregate {
  llmCalls: number;
  prompt: number;
  completion: number;
  cached: number;
  reasoning: number;
  llmMs: number;
  ttftMaxMs: number;
  requestMaxBytes: number;
  retries: number;
  errorCount: number;
  tools: Map<string, RunToolSummary>;
  telemetryTools: Map<string, { tool: string; toolSource: 'builtin' | 'mcp' | 'plugin' | 'other'; pluginId?: string; calls: number; failures: number; totalMs: number; maxMs: number }>;
  runUsage: UsageCounters;
  keepaliveUsage: UsageCounters;
  context?: AnyRecord;
  sourceByCall: Map<string, unknown>;
  pluginByCall: Map<string, { id?: unknown; official?: unknown }>;
  approvals: Map<string, ApprovalGroup>;
  answers: Map<string, { action?: string; via?: string; at: number }>;
}

function emptyAggregate(): RunEventAggregate {
  return {
    llmCalls: 0, prompt: 0, completion: 0, cached: 0, reasoning: 0, llmMs: 0, ttftMaxMs: 0, requestMaxBytes: 0, retries: 0, errorCount: 0,
    tools: new Map(), telemetryTools: new Map(), runUsage: usageCounters(), keepaliveUsage: usageCounters(), sourceByCall: new Map(), pluginByCall: new Map(), approvals: new Map(), answers: new Map(),
  };
}

const projectedEventPayload = (row: AnyRecord): AnyRecord => {
  const payload: AnyRecord = {
    id: row.payload_id,
    name: row.payload_name,
    source: row.payload_source,
    isError: row.payload_is_error,
    elapsedMs: row.payload_elapsed_ms,
    prompt: row.payload_prompt,
    completion: row.payload_completion,
    cached: row.payload_cached,
    cacheWritten: row.payload_cache_written,
    cacheReported: row.payload_cache_reported,
    promptEstimated: row.payload_prompt_estimated,
    reasoningTokens: row.payload_reasoning,
    llmMs: row.payload_llm_ms,
    ttftMs: row.payload_ttft_ms,
    requestBytes: row.payload_request_bytes,
    phase: row.payload_phase,
    approvalId: row.payload_approval_id,
    toolCallId: row.payload_tool_call_id,
    action: row.payload_action,
    pluginId: row.payload_plugin_id,
    pluginOfficial: row.payload_plugin_official,
    sections: row.payload_sections,
    telemetry: {
      agentRole: row.payload_agent_role,
      recallEntries: row.payload_recall_entries,
      recallHistory: row.payload_recall_history,
      recallTruncated: row.payload_recall_truncated,
    },
    reason: { kind: row.payload_reason_kind, mode: row.payload_reason_mode },
    by: { via: row.payload_by_via },
  };
  return payload;
};

function readUsage(aggregate: RunEventAggregate, event: AnyRecord): void {
  const prompt = positive(pathOf(event, 'prompt'));
  const output = positive(pathOf(event, 'completion'));
  const cached = positive(pathOf(event, 'cached'));
  const written = positive(pathOf(event, 'cacheWritten'));
  const reasoning = positive(pathOf(event, 'reasoningTokens'));
  const llmMs = positive(pathOf(event, 'llmMs'));
  const ttft = positive(pathOf(event, 'ttftMs'));
  const requestBytes = positive(pathOf(event, 'requestBytes'));
  aggregate.llmCalls++;
  aggregate.prompt += prompt;
  aggregate.completion += output;
  aggregate.cached += cached;
  aggregate.reasoning += reasoning;
  aggregate.llmMs += llmMs;
  aggregate.ttftMaxMs = Math.max(aggregate.ttftMaxMs, ttft);
  aggregate.requestMaxBytes = Math.max(aggregate.requestMaxBytes, requestBytes);
  const target = pathOf(event, 'phase') === 'muse-keepalive' ? aggregate.keepaliveUsage : aggregate.runUsage;
  if (!prompt && !output) return;
  target.calls++;
  const estimated = pathOf(event, 'promptEstimated') === true || pathOf(event, 'promptEstimated') === 1;
  const input = !estimated && cached + written > prompt ? prompt + cached + written : prompt;
  target.input += input;
  target.output += output;
  const reported = pathOf(event, 'cacheReported');
  if (!estimated && input > 0 && (typeof pathOf(event, 'cached') === 'number' || typeof pathOf(event, 'cached') === 'string') && cached <= input
      && (reported === true || reported === 1 || reported === 'true' || (reported == null && cached > 0))) {
    target.reportedInput += input;
    target.cached += cached;
  }
}

function readContext(aggregate: RunEventAggregate, payload: AnyRecord): void {
  const sections = arrayOf(payload.sections);
  const values: AnyRecord = {};
  const telemetry = recordOf(payload.telemetry);
  if (telemetry) {
    for (const key of ['agentRole', 'recallEntries', 'recallHistory', 'recallTruncated']) {
      const value = telemetry[key];
      if (key === 'agentRole' && typeof value === 'string' && ['xyra', 'aria', 'recita', 'coding', 'muse', 'historian', 'custom'].includes(value)) values[key] = value;
      else if (key === 'recallTruncated' && (value === true || value === false)) values[key] = value;
      else if (key !== 'agentRole' && key !== 'recallTruncated' && value !== undefined) values[key] = nonNegative(value);
    }
  }
  for (const section of sections) {
    const row = recordOf(section);
    const key = row?.k;
    if (!row || typeof key !== 'string' || !['memory', 'human', 'profile', 'project'].includes(key)) continue;
    values[`${key}Tokens`] = (values[`${key}Tokens`] as number | undefined ?? 0) + nonNegative(row.tokens);
  }
  aggregate.context = Object.keys(values).length ? values : undefined;
}

function readEventRows(rows: AnyRecord[]): RunEventAggregate {
  const aggregate = emptyAggregate();
  const asks = new Map<string, { tool?: string; toolSource: string; reasonKind: string; mode: string; at: number }>();
  for (const row of rows) {
    const payload = projectedEventPayload(row);
    const type = row.type;
    if (type === 'tool_call' || type === 'tool_result') {
      const id = typeof payload.id === 'string' ? payload.id : undefined;
      if (id && payload.source != null) aggregate.sourceByCall.set(id, payload.source);
      if (id && (payload.pluginId != null || payload.pluginOfficial != null)) aggregate.pluginByCall.set(id, { id: payload.pluginId, official: payload.pluginOfficial });
    }
    if (type === 'usage') readUsage(aggregate, payload);
    else if (type === 'tool_result') {
      const source = payload.source ?? (typeof payload.id === 'string' ? aggregate.sourceByCall.get(payload.id) : undefined);
      const name = safeTool(payload.name, source) ?? '?';
      const failed = payload.isError === true || payload.isError === 1;
      const elapsed = positive(payload.elapsedMs);
      addTool(aggregate.tools, name, failed, elapsed);
      const toolSource = safeToolSource(source ?? (name === 'mcp' ? 'mcp' : undefined));
      const callId = typeof payload.id === 'string' ? payload.id : undefined;
      const plugin = callId ? aggregate.pluginByCall.get(callId) : undefined;
      const pluginId = toolSource === 'plugin' ? safePluginId(payload.pluginId ?? plugin?.id, payload.pluginOfficial ?? plugin?.official) : undefined;
      const key = `${name}\0${toolSource}\0${pluginId ?? ''}`;
      const group = aggregate.telemetryTools.get(key) ?? { tool: name, toolSource, ...(pluginId ? { pluginId } : {}), calls: 0, failures: 0, totalMs: 0, maxMs: 0 };
      group.calls++;
      if (failed) group.failures++;
      group.totalMs += elapsed;
      group.maxMs = Math.max(group.maxMs, elapsed);
      aggregate.telemetryTools.set(key, group);
    } else if (type === 'error') aggregate.errorCount++;
    else if (type === 'status' && payload.phase === 'llm_retry') aggregate.retries++;
    else if (type === 'status' && payload.phase === 'context_info') readContext(aggregate, payload);
    else if (type === 'approval_request') {
      if (typeof payload.name !== 'string' || !payload.name) continue;
      const toolCallId = typeof payload.toolCallId === 'string' ? payload.toolCallId : undefined;
      const source = toolCallId ? aggregate.sourceByCall.get(toolCallId) : undefined;
      const fallbackTool = typeof payload.name === 'string' && payload.name.startsWith('mcp__') ? 'mcp' : undefined;
      const tool = source == null ? fallbackTool : safeTool(payload.name, source);
      const toolSource = source === 'builtin' || source === 'mcp' || source === 'plugin' ? source : 'other';
      const reasonKind = typeof payload.reason === 'object' && payload.reason ? pathOf(payload.reason, 'kind') : undefined;
      const reason = typeof reasonKind === 'string' && APPROVAL_REASON_KINDS.has(reasonKind) ? reasonKind : 'other';
      const modeValue = typeof payload.reason === 'object' && payload.reason ? pathOf(payload.reason, 'mode') : undefined;
      const mode = typeof modeValue === 'string' && APPROVAL_MODES.has(modeValue) ? modeValue : 'other';
      const at = Date.parse(String(row.created_at ?? ''));
      const key = `${tool ?? ''}\0${toolSource}\0${reason}\0${mode}`;
      const group = aggregate.approvals.get(key) ?? { tool, toolSource, reasonKind: reason, mode, asked: 0, approved: 0, rejected: 0, expired: 0, decideSecTotal: 0, remoteAnswers: 0 };
      group.asked++;
      aggregate.approvals.set(key, group);
      const approvalId = typeof payload.approvalId === 'string' ? payload.approvalId : undefined;
      if (approvalId) asks.set(approvalId, { tool, toolSource, reasonKind: reason, mode, at: Number.isFinite(at) ? at : 0 });
    } else if (type === 'approval_result') {
      const approvalId = typeof payload.approvalId === 'string' ? payload.approvalId : undefined;
      if (approvalId && !aggregate.answers.has(approvalId)) {
        const at = Date.parse(String(row.created_at ?? ''));
        aggregate.answers.set(approvalId, { action: typeof payload.action === 'string' ? payload.action : undefined, via: typeof pathOf(payload, 'by.via') === 'string' ? pathOf(payload, 'by.via') as string : undefined, at: Number.isFinite(at) ? at : 0 });
      }
    }
  }
  for (const [approvalId, ask] of asks) {
    const answer = aggregate.answers.get(approvalId);
    if (!answer) {
      const key = `${ask.tool ?? ''}\0${ask.toolSource}\0${ask.reasonKind}\0${ask.mode}`;
      const group = aggregate.approvals.get(key);
      if (group) group.expired++;
      continue;
    }
    const key = `${ask.tool ?? ''}\0${ask.toolSource}\0${ask.reasonKind}\0${ask.mode}`;
    const group = aggregate.approvals.get(key);
    if (!group) continue;
    if (answer.action === 'approve' || answer.action === 'approve_always') group.approved++;
    else if (answer.action === 'reject') group.rejected++;
    const sec = Math.round((answer.at - ask.at) / 1000);
    if (Number.isFinite(sec) && sec > 0) group.decideSecTotal += sec;
    if (answer.via && answer.via !== 'local') group.remoteAnswers++;
  }
  return aggregate;
}

function makeTelemetryEvents(row: AnyRecord, aggregate: RunEventAggregate): RunTelemetryEvent[] {
  const ts = safeTime(row.updated_at);
  if (!ts) return [];
  const props: Record<string, string | number | boolean> = {
    providerKind: providerKindOf(row.model_id), mode: modeOf(row.kind), steps: nonNegative(row.current_step), llmCalls: aggregate.llmCalls,
    tokensIn: aggregate.prompt, tokensOut: aggregate.completion, tokensCached: aggregate.cached, retries: aggregate.retries,
    outcome: outcomeOf(row.status),
  };
  const duration = safeTime(row.created_at) && safeTime(row.updated_at) ? Date.parse(ts) - Date.parse(safeTime(row.created_at) as string) : NaN;
  if (safeModel(row.model_id)) props.modelId = safeModel(row.model_id)!;
  if (Number.isFinite(duration) && duration >= 0) props.durationMs = duration;
  const errorClass = errorClassOf(row.error, row.status);
  if (errorClass) props.errorClass = errorClass;
  if (aggregate.context) {
    for (const [key, value] of Object.entries(aggregate.context)) if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') props[key] = value;
  }
  const events: RunTelemetryEvent[] = [{ event: 'agent_run', ts, props }];
  for (const tool of aggregate.telemetryTools.values()) {
    events.push({ event: 'tool_call', ts, props: { ...tool, runOutcome: outcomeOf(row.status) } });
  }
  for (const group of aggregate.approvals.values()) {
    const approval: Record<string, string | number | boolean> = {
      toolSource: group.toolSource, reasonKind: group.reasonKind, mode: group.mode, asked: group.asked, approved: group.approved,
      rejected: group.rejected, expired: group.expired, decideSecTotal: group.decideSecTotal, remoteAnswers: group.remoteAnswers,
    };
    if (group.tool) approval.tool = group.tool;
    events.push({ event: 'approval', ts, props: approval });
  }
  return events;
}

function makeRunSummary(row: AnyRecord, aggregate: RunEventAggregate, diagnosticEligible: boolean): RunSummary | null {
  if (!diagnosticEligible) return null;
  const run: RunSummary = {
    id: safeId(row.id) ?? 'unknown',
    status: statusOf(row.status),
    createdAt: safeTime(row.created_at), updatedAt: safeTime(row.updated_at), steps: nonNegative(row.current_step), tokens: nonNegative(row.tokens_total),
    retries: aggregate.retries, llmCalls: aggregate.llmCalls, prompt: aggregate.prompt, completion: aggregate.completion, cached: aggregate.cached,
    reasoning: aggregate.reasoning, llmMs: aggregate.llmMs, ttftMaxMs: aggregate.ttftMaxMs, requestMaxBytes: aggregate.requestMaxBytes,
    errorCount: aggregate.errorCount, tools: [...aggregate.tools.values()], outcome: outcomeOf(row.status),
  };
  const session = safeId(row.session_id);
  const kind = sessionKind(row.kind);
  const app = safeId(row.app_id, 50);
  const model = safeModel(row.model_id);
  if (session) run.session = session;
  if (kind !== 'other') run.kind = kind;
  if (app) run.app = app;
  if (model) run.model = model;
  const created = safeTime(row.created_at);
  const updated = safeTime(row.updated_at);
  if (created && updated) {
    const duration = Date.parse(updated) - Date.parse(created);
    if (Number.isFinite(duration) && duration >= 0) run.durationMs = duration;
  }
  const errorClass = errorClassOf(row.error, row.status);
  if (errorClass) run.errorClass = errorClass;
  if (row.kind === 'muse' && row.muse_background === 'muse') {
    const raw = typeof row.muse_trigger === 'string' ? row.muse_trigger.split(':')[0] : 'unknown';
    const trigger = ['manual', 'heartbeat', 'rule', 'schedule'].includes(raw) ? raw : 'unknown';
    run.muse = { trigger, run: aggregate.runUsage, keepalive: aggregate.keepaliveUsage };
  }
  return run;
}

async function readSessions(since: string, until: string, runQuery: DiagnosticsQuery): Promise<SessionsSummary> {
  const rows = await runQuery<AnyRecord[]>(
    `SELECT s.id AS session_id, s.kind, s.parent_session_id, s.app_id, s.model_id, s.archived, s.created_at, s.updated_at,
            m.role, m.timestamp, m.model_id AS message_model_id, m.is_error, m.tool_calls,
            length(CAST(m.tool_results AS TEXT)) AS tool_result_chars, m.attachments, m.updated_at AS message_updated_at
       FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
      WHERE s.kind IN (${SESSION_KINDS.map(() => '?').join(', ')})
        AND m.updated_at >= ? AND m.updated_at < ? AND m.timestamp >= ?
      ORDER BY m.updated_at DESC, s.id, m.timestamp DESC`,
    [...SESSION_KINDS, since, until, Date.parse(`${since.replace(' ', 'T')}Z`)],
  );
  const sessions = new Map<string, SessionsSummary['sessions'][number]>();
  for (const row of rowsOf<AnyRecord>(rows)) {
    const id = safeId(row.session_id);
    if (!id) continue;
    const rowToolCalls = arrayOf(row.tool_calls).length;
    const rowToolArgChars = toolArgCharsOf(row.tool_calls);
    const rowToolResultChars = nonNegative(row.tool_result_chars);
    const rowAttachmentCount = arrayOf(row.attachments).length;
    let session = sessions.get(id);
    if (!session) {
      session = {
        id, kind: sessionKind(row.kind), archived: row.archived === true || row.archived === 1,
        createdAt: safeTime(row.created_at), updatedAt: safeTime(row.updated_at), changedAt: safeTime(row.message_updated_at),
        messageCount: 0, errorCount: 0, toolCallCount: 0, toolArgChars: 0, toolResultChars: 0, attachmentCount: 0,
      };
      const parent = safeId(row.parent_session_id); if (parent) session.parent = parent;
      const app = safeId(row.app_id, 50); if (app) session.app = app;
      const model = safeModel(row.model_id); if (model) session.model = model;
      sessions.set(id, session);
    } else if (compareTime(row.message_updated_at, session.changedAt) > 0) session.changedAt = safeTime(row.message_updated_at);
    session.messageCount++;
    if (row.is_error === true || row.is_error === 1) session.errorCount++;
    session.toolCallCount += rowToolCalls;
    session.toolArgChars += rowToolArgChars;
    session.toolResultChars += rowToolResultChars;
    session.attachmentCount += rowAttachmentCount;
  }
  return { sessions: [...sessions.values()] };
}

async function readRuns(request: DiagnosticsSummaryRequest, since: string, until: string, runQuery: DiagnosticsQuery): Promise<RunsSummary> {
  const now = request.now ?? new Date();
  const cursorAt = parseDateParam(request.runCursorAt, sqlTime(now));
  const cursorId = request.runCursorId === undefined || request.runCursorId === '~' ? '~' : safeId(request.runCursorId) ?? (() => { throw new Error('invalid cursor'); })();
  const before = parseDateParam(request.runBefore, until);
  const earliest = compareTime(cursorAt, since) < 0 ? cursorAt : since;
  const owner = ownerHash(request.accountId);
  const runRows = await runQuery<AnyRecord[]>(
    `SELECT r.id, r.session_id, r.app_id, r.status, r.current_step, r.model_id, r.error, r.tokens_total, r.created_at, r.updated_at,
            s.kind,
            CASE WHEN s.kind = 'muse' AND json_valid(r.input) THEN json_extract(r.input, '$.background') END AS muse_background,
            CASE WHEN s.kind = 'muse' AND json_valid(r.input) THEN substr(COALESCE(json_extract(r.input, '$.museTrigger'), ''), 1, 11) END AS muse_trigger
       FROM agent_runs r LEFT JOIN chat_sessions s ON s.id = r.session_id
      WHERE r.updated_at >= ? AND r.updated_at < ?
        AND (COALESCE(s.kind, '') <> 'muse' OR CASE WHEN json_valid(r.input) THEN json_extract(r.input, '$.museOwner') = ? ELSE 0 END)
      ORDER BY r.updated_at DESC, r.id`,
    [earliest, until, owner],
  );
  const rows = rowsOf<AnyRecord>(runRows);
  const ids = rows.map((row) => safeId(row.id)).filter((id): id is string => !!id);
  const eventRows = await runQuery<AnyRecord[]>(
    ids.length
      ? `SELECT run_id, seq, type, created_at,
                json_extract(payload, '$.id') AS payload_id,
                json_extract(payload, '$.name') AS payload_name,
                json_extract(payload, '$.source') AS payload_source,
                json_extract(payload, '$.isError') AS payload_is_error,
                json_extract(payload, '$.elapsedMs') AS payload_elapsed_ms,
                json_extract(payload, '$.prompt') AS payload_prompt,
                json_extract(payload, '$.completion') AS payload_completion,
                json_extract(payload, '$.cached') AS payload_cached,
                json_extract(payload, '$.cacheWritten') AS payload_cache_written,
                json_extract(payload, '$.cacheReported') AS payload_cache_reported,
                json_extract(payload, '$.promptEstimated') AS payload_prompt_estimated,
                json_extract(payload, '$.reasoningTokens') AS payload_reasoning,
                json_extract(payload, '$.llmMs') AS payload_llm_ms,
                json_extract(payload, '$.ttftMs') AS payload_ttft_ms,
                json_extract(payload, '$.requestBytes') AS payload_request_bytes,
                json_extract(payload, '$.phase') AS payload_phase,
                json_extract(payload, '$.approvalId') AS payload_approval_id,
                json_extract(payload, '$.toolCallId') AS payload_tool_call_id,
                json_extract(payload, '$.action') AS payload_action,
                json_extract(payload, '$.pluginId') AS payload_plugin_id,
                json_extract(payload, '$.pluginOfficial') AS payload_plugin_official,
                json_extract(payload, '$.sections') AS payload_sections,
                json_extract(payload, '$.telemetry.agentRole') AS payload_agent_role,
                json_extract(payload, '$.telemetry.recallEntries') AS payload_recall_entries,
                json_extract(payload, '$.telemetry.recallHistory') AS payload_recall_history,
                json_extract(payload, '$.telemetry.recallTruncated') AS payload_recall_truncated,
                json_extract(payload, '$.reason.kind') AS payload_reason_kind,
                json_extract(payload, '$.reason.mode') AS payload_reason_mode,
                json_extract(payload, '$.by.via') AS payload_by_via
           FROM agent_run_events WHERE run_id IN (${ids.map(() => '?').join(', ')})
            AND type IN ('usage', 'tool_call', 'tool_result', 'error', 'status', 'approval_request', 'approval_result')
            AND json_valid(payload) ORDER BY run_id, seq`
      : `SELECT run_id, seq, type, created_at FROM agent_run_events WHERE 1 = 0`,
    ids.length ? ids : [],
  );
  const eventsByRun = new Map<string, AnyRecord[]>();
  for (const event of rowsOf<AnyRecord>(eventRows)) {
    const id = safeId(event.run_id);
    if (!id) continue;
    const list = eventsByRun.get(id) ?? [];
    list.push(event);
    eventsByRun.set(id, list);
  }
  const summaries: RunSummary[] = [];
  const telemetryEvents: RunTelemetryEvent[] = [];
  let nextCursor = { at: cursorAt, id: cursorId };
  for (const row of rows) {
    const id = safeId(row.id);
    if (!id) continue;
    const aggregate = readEventRows(eventsByRun.get(id) ?? []);
    const summary = makeRunSummary(row, aggregate, true);
    if (summary) summaries.push(summary);
    const afterCursor = compareTime(row.updated_at, cursorAt) > 0
      || (compareTime(row.updated_at, cursorAt) === 0 && id > cursorId);
    if (TERMINAL_RUN_STATUSES.has(String(row.status)) && afterCursor && compareTime(row.updated_at, before) < 0) {
      telemetryEvents.push(...makeTelemetryEvents(row, aggregate));
      const at = typeof row.updated_at === 'string' ? row.updated_at : cursorAt;
      if (compareTime(at, nextCursor.at) > 0 || (compareTime(at, nextCursor.at) === 0 && id > nextCursor.id)) nextCursor = { at, id };
    }
  }
  return { runs: summaries, events: telemetryEvents, cursor: nextCursor };
}

async function readMemory(since: string, until: string, runQuery: DiagnosticsQuery): Promise<MemorySummary> {
  let dbType = 'sqlite';
  try { dbType = getDbType(); } catch { /* direct service callers can supply a query runner without runtime setup */ }
  const order = dbType === 'sqlite' ? 'rowid' : 'id';
  const rows = await runQuery<AnyRecord[]>(
    `SELECT agent, action, session_ref, created_at FROM special_agent_log
      WHERE created_at >= ? AND created_at < ?
        AND (${MEMORY_ACTION_PREFIXES.map(() => 'action GLOB ?').join(' OR ')})
      ORDER BY created_at DESC, ${order} DESC`,
    [since, until, ...MEMORY_ACTION_PREFIXES.map((prefix) => `${prefix}*`)],
  );
  return {
    activity: rowsOf<AnyRecord>(rows).map((row) => ({
      at: safeTime(row.created_at),
      ...(safeId(row.agent, 64) ? { agent: safeId(row.agent, 64)! } : {}),
      ...(safeId(row.action, 64) ? { action: safeId(row.action, 64)! } : {}),
      ...(safeId(row.session_ref) ? { session: safeId(row.session_ref)! } : {}),
    })),
  };
}

function allowedLedgerDim(event: string, dim: unknown): string | undefined {
  if (event === 'daily_muse_card') return typeof dim === 'string' && (CARD_KINDS as readonly string[]).includes(dim) ? dim : undefined;
  if (event === 'daily_memory') return typeof dim === 'string' && (AGENT_ROLES as readonly string[]).includes(dim) ? dim : undefined;
  return undefined;
}

async function readLedger(request: DiagnosticsSummaryRequest, runQuery: DiagnosticsQuery): Promise<LedgerSummary> {
  const now = request.now ?? new Date();
  const after = parseDayParam(request.ledgerAfter, dayOf(now.getTime() - DAY_MS));
  const before = parseDayParam(request.ledgerBefore, dayOf(now));
  const museUsageAfter = request.museUsageAfter ? parseDayParam(request.museUsageAfter, request.museUsageAfter) : undefined;
  const rows = await runQuery<AnyRecord[]>(
    `SELECT day, event, dim, field, n FROM telemetry_ledger
      WHERE day > ? AND day < ? AND day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
        AND event IN (${LEDGER_EVENTS.map(() => '?').join(', ')})
      ORDER BY day, event, dim, field`,
    [after, before, ...LEDGER_EVENTS],
  );
  const byDay = new Map<string, Map<string, LedgerSummary['days'][number]['entries'][number]>>();
  for (const row of rowsOf<AnyRecord>(rows)) {
    const day = typeof row.day === 'string' && SAFE_DAY.test(row.day) ? row.day : undefined;
    const event = typeof row.event === 'string' && (LEDGER_EVENTS as readonly string[]).includes(row.event) ? row.event as LedgerEvent : undefined;
    const field = typeof row.field === 'string' && event && isLedgerField(event, row.field) ? row.field : undefined;
    if (!day || !event || !field) continue;
    const expectedDim = allowedLedgerDim(event, row.dim);
    if ((event === 'daily_muse_card' || event === 'daily_memory') && !expectedDim) continue;
    if (event !== 'daily_muse_card' && event !== 'daily_memory' && row.dim !== '') continue;
    if (typeof row.n !== 'number' || !Number.isFinite(row.n) || row.n < 0) continue;
    if (museUsageAfter && event === 'daily_muse' && day <= museUsageAfter && /^(?:run(?:Calls|\w+Tokens)|keepalive(?:Calls|\w+Tokens)|gKeepalive(?:Enabled|Min))$/.test(field)) continue;
    const entries = byDay.get(day) ?? new Map();
    const key = `${event}\0${expectedDim ?? ''}\0${field}`;
    const entry = entries.get(key) ?? { event, ...(expectedDim ? { dim: expectedDim } : {}), field, n: 0 };
    entry.n += nonNegative(row.n);
    entries.set(key, entry);
    byDay.set(day, entries);
  }
  const days = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, entries]) => ({ day, entries: [...entries.values()] }));
  return { days, complete: true };
}

function selectedSections(input: DiagnosticsSummaryRequest['sections']): readonly DiagnosticsSection[] {
  if (!input || input.length === 0) return DIAGNOSTICS_SECTIONS;
  const seen = new Set<DiagnosticsSection>();
  for (const section of input) {
    if (!(DIAGNOSTICS_SECTIONS as readonly string[]).includes(section)) throw new Error('invalid section');
    seen.add(section);
  }
  return [...seen];
}

export async function readDiagnosticsSummary(
  request: DiagnosticsSummaryRequest = {},
  runQuery: DiagnosticsQuery = defaultQuery,
): Promise<DiagnosticsSummary> {
  const now = request.now ?? new Date();
  const until = parseDateParam(request.until, sqlTime(now));
  const defaultSince = sqlTime(now.getTime() - 7 * DAY_MS);
  const sessionsSince = parseDateParam(request.sessionsSince, defaultSince);
  const runsSince = parseDateParam(request.runsSince, defaultSince);
  const sections = selectedSections(request.sections);
  const out: DiagnosticsSummary = { version: DIAGNOSTICS_SUMMARY_VERSION };
  if (sections.includes('sessions')) {
    try { out.sessions = await readSessions(sessionsSince, until, runQuery); } catch { out.sessions = fixedError(); }
  }
  if (sections.includes('runs')) {
    try { out.runs = await readRuns({ ...request, now }, runsSince, until, runQuery); } catch { out.runs = fixedError(); }
  }
  if (sections.includes('memory')) {
    try { out.memory = await readMemory(runsSince, until, runQuery); } catch { out.memory = fixedError(); }
  }
  if (sections.includes('ledger')) {
    try { out.ledger = await readLedger({ ...request, now }, runQuery); } catch { out.ledger = fixedError(); }
  }
  return out;
}

export function parseDiagnosticsSections(value: unknown): DiagnosticsSection[] {
  if (value === undefined) return [...DIAGNOSTICS_SECTIONS];
  const values = Array.isArray(value) ? value.flatMap((item) => String(item).split(',')) : String(value).split(',');
  const sections = values.map((item) => item.trim().toLowerCase()).filter(Boolean) as DiagnosticsSection[];
  selectedSections(sections);
  return [...new Set(sections)];
}
