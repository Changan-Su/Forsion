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
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const BARE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HOSTED_MODEL = /^pr-[a-f0-9]{48}$/;
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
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
    archived?: true;
    createdAt: string | null;
    updatedAt: string | null;
    messageCount: number;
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
  tools: RunToolSummary[];
  partial?: boolean;
  computerUse?: ComputerUseSummary;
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

export interface ComputerUseSummary {
  version: 1;
  outcomes: Record<string, number>;
  reasons?: Record<string, number>;
  unreported?: number;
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

interface ParsedRunsRequest {
  cursorAt: string;
  cursorId: string;
  before: string;
  owner: string | null;
}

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
  if (value === undefined || value === null) return [];
  if (typeof value !== 'string') throw new Error('invalid JSON array');
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) throw new Error('invalid JSON array');
    return parsed;
  } catch {
    throw new Error('invalid JSON array');
  }
};

const toolArgCharsOf = (value: unknown): number => arrayOf(value).reduce<number>((total, call) => {
  const item = recordOf(call);
  const fn = recordOf(item?.function);
  const args = fn?.arguments;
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
  if (EMAIL.test(value) || /^(?:bearer|sk-|ghp_)/i.test(value)) return undefined;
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
  return (official === true || official === 1) && /^[a-z0-9][a-z0-9-]{0,79}$/.test(value) ? safeId(value, 80) : undefined;
};

const safeModel = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || !value) return undefined;
  const provider = /^codex\//.test(value) || HOSTED_MODEL.test(value) ? value : value.slice(value.lastIndexOf('/') + 1);
  return BARE_MODEL.test(provider) || /^codex\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(provider) || HOSTED_MODEL.test(provider)
    ? provider
    : undefined;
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

const rawSqlTime = (value: unknown): string | null => typeof value === 'string' && SAFE_SQL_TIME.test(value) ? value : null;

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
  tools: Map<string, RunToolSummary>;
  telemetryTools: Map<string, { tool: string; toolSource: 'builtin' | 'mcp' | 'plugin' | 'other'; pluginId?: string; calls: number; failures: number; totalMs: number; maxMs: number }>;
  runUsage: UsageCounters;
  keepaliveUsage: UsageCounters;
  context?: AnyRecord;
  sourceByCall: Map<string, unknown>;
  pluginByCall: Map<string, { id?: unknown; official?: unknown }>;
  approvals: Map<string, ApprovalGroup>;
  answers: Map<string, { action?: string; via?: string; at: number }>;
  computerUse?: ComputerUseSummary;
  partial?: boolean;
}

function emptyAggregate(): RunEventAggregate {
  return {
    llmCalls: 0, prompt: 0, completion: 0, cached: 0, reasoning: 0, llmMs: 0, ttftMaxMs: 0, requestMaxBytes: 0, retries: 0,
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
    parked: row.payload_parked,
    computerUseVersion: row.payload_computer_use_version,
    computerUseOutcome: row.payload_computer_use_outcome,
    computerUseReason: row.payload_computer_use_reason,
    sectionsType: row.payload_sections_type,
    memoryTokens: row.payload_memory_tokens,
    humanTokens: row.payload_human_tokens,
    profileTokens: row.payload_profile_tokens,
    projectTokens: row.payload_project_tokens,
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
  const values: AnyRecord = {};
  const telemetry = recordOf(payload.telemetry);
  if (telemetry) {
    for (const key of ['agentRole', 'recallEntries', 'recallHistory', 'recallTruncated']) {
      const value = telemetry[key];
      if (key === 'agentRole' && typeof value === 'string' && ['xyra', 'aria', 'recita', 'coding', 'muse', 'historian', 'custom'].includes(value)) values[key] = value;
      else if (key === 'recallTruncated' && (value === true || value === false || value === 1 || value === 0)) values[key] = value === true || value === 1;
      else if (key !== 'agentRole' && key !== 'recallTruncated' && value !== undefined) values[key] = nonNegative(value);
    }
  }
  if (payload.sectionsType === 'array') {
    for (const key of ['memory', 'human', 'profile', 'project']) {
      const raw = payload[`${key}Tokens`];
      if (typeof raw === 'number' && Number.isFinite(raw)) values[`${key}Tokens`] = nonNegative(raw);
    }
  }
  aggregate.context = Object.keys(values).length ? values : undefined;
}

function readEventRows(rows: AnyRecord[]): RunEventAggregate {
  const aggregate = emptyAggregate();
  const asks = new Map<string, { tool?: string; toolSource: string; reasonKind: string; mode: string; at: number }>();
  const cuResults: Array<{ seq: number; id: string; parked: boolean; outcome?: string; reason?: string }> = [];
  const cuStarts: Array<{ seq: number; id: string }> = [];
  let contextSeen = false;
  for (const row of rows) {
    const payload = projectedEventPayload(row);
    const type = row.type;
    if (type === 'tool_call' || type === 'tool_result') {
      const id = typeof payload.id === 'string' ? payload.id : undefined;
      if (id && payload.source != null) aggregate.sourceByCall.set(id, payload.source);
      if (id && (payload.pluginId != null || payload.pluginOfficial != null)) aggregate.pluginByCall.set(id, { id: payload.pluginId, official: payload.pluginOfficial });
      if (type === 'tool_call' && id && payload.source === 'plugin' && payload.pluginId === 'computer-use' && payload.name === 'act_ui') {
        cuStarts.push({ seq: Number(row.seq), id });
      }
    }
    if (type === 'usage') readUsage(aggregate, payload);
    else if (type === 'tool_result') {
      const source = payload.source ?? (typeof payload.id === 'string' ? aggregate.sourceByCall.get(payload.id) : undefined);
      const summaryName = safeId(payload.name, 80) ?? '?';
      const name = safeTool(payload.name, source) ?? '?';
      const failed = payload.isError === true || payload.isError === 1;
      const elapsed = positive(payload.elapsedMs);
      addTool(aggregate.tools, summaryName, failed, elapsed);
      if (payload.source === 'plugin' && payload.pluginId === 'computer-use' && payload.name === 'act_ui'
          && typeof payload.id === 'string' && payload.id.length >= 1 && payload.id.length <= 256
          && (payload.parked === true || payload.parked === 1 || payload.parked === false || payload.parked === 0)) {
        const outcome = (payload.computerUseVersion === 1 && ['not_sent', 'sent_unverified', 'confirmed', 'partial', 'unknown'].includes(String(payload.computerUseOutcome)))
          ? String(payload.computerUseOutcome) : undefined;
        const reason = (payload.computerUseVersion === 1 && ['focus_changed', 'stale_state', 'policy', 'helper_unavailable', 'unsafe_text', 'cancelled'].includes(String(payload.computerUseReason)))
          ? String(payload.computerUseReason) : undefined;
        cuResults.push({ seq: Number(row.seq), id: payload.id, parked: payload.parked === true || payload.parked === 1, outcome, reason });
      }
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
    } else if (type === 'status' && payload.phase === 'llm_retry') aggregate.retries++;
    else if (type === 'status' && payload.phase === 'context_info' && !contextSeen) {
      contextSeen = true;
      readContext(aggregate, payload);
    }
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
  if (cuResults.some((result) => !result.parked && result.outcome !== undefined)) {
    const lastResultSeq = cuResults[cuResults.length - 1]?.seq ?? 0;
    const starts = cuStarts.filter((start) => start.seq < lastResultSeq);
    const latestStart = new Map<string, number>();
    const parked = new Set<string>();
    const finalResults = new Map<string | number, typeof cuResults[number]>();
    const legacyRound = new Map<string, number>();
    let cursor = 0;
    let ambiguous = false;
    for (const result of cuResults) {
      while (cursor < starts.length && starts[cursor].seq < result.seq) {
        const start = starts[cursor++];
        if (parked.has(start.id)) ambiguous = true;
        latestStart.set(start.id, start.seq);
      }
      if (ambiguous) break;
      const start = latestStart.get(result.id);
      const legacyKey = (round: number) => `${result.id}\u0000${round}`;
      if (result.parked) {
        if (start === undefined) {
          const round = legacyRound.get(result.id) ?? 0;
          if (finalResults.has(legacyKey(round))) legacyRound.set(result.id, round + 1);
        }
        parked.add(result.id);
        continue;
      }
      parked.delete(result.id);
      finalResults.set(start ?? legacyKey(legacyRound.get(result.id) ?? 0), result);
    }
    if (ambiguous) {
      aggregate.partial = true;
    } else {
      const outcomes: Record<string, number> = {};
      const reasons: Record<string, number> = {};
      let reported = 0;
      let unreported = 0;
      for (const result of finalResults.values()) {
        if (!result.outcome) { unreported++; continue; }
        reported++;
        outcomes[result.outcome] = (outcomes[result.outcome] ?? 0) + 1;
        if (result.reason) reasons[result.reason] = (reasons[result.reason] ?? 0) + 1;
      }
      if (reported) aggregate.computerUse = {
        version: 1,
        outcomes,
        ...(Object.keys(reasons).length ? { reasons } : {}),
        ...(unreported ? { unreported } : {}),
      };
    }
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
    createdAt: rawSqlTime(row.created_at), updatedAt: rawSqlTime(row.updated_at), steps: nonNegative(row.current_step), tokens: nonNegative(row.tokens_total),
    retries: aggregate.retries, llmCalls: aggregate.llmCalls, prompt: aggregate.prompt, completion: aggregate.completion, cached: aggregate.cached,
    reasoning: aggregate.reasoning, llmMs: aggregate.llmMs, ttftMaxMs: aggregate.ttftMaxMs, requestMaxBytes: aggregate.requestMaxBytes,
    tools: [...aggregate.tools.values()],
  };
  const session = safeId(row.session_id);
  const kind = sessionKind(row.kind);
  const app = safeId(row.app_id, 50);
  const model = safeModel(row.model_id);
  if (session) run.session = session;
  if (kind !== 'other') run.kind = kind;
  if (app) run.app = app;
  if (model) run.model = model;
  if (row.kind === 'muse' && row.muse_background === 'muse') {
    const raw = typeof row.muse_trigger === 'string' ? row.muse_trigger.split(':')[0] : 'unknown';
    const trigger = ['manual', 'heartbeat', 'rule', 'schedule'].includes(raw) ? raw : 'unknown';
    run.muse = { trigger, run: aggregate.runUsage, keepalive: aggregate.keepaliveUsage };
  }
  if (aggregate.computerUse) run.computerUse = aggregate.computerUse;
  if (aggregate.partial) run.partial = true;
  return run;
}

async function readSessions(since: string, until: string, timestampSince: string, runQuery: DiagnosticsQuery): Promise<SessionsSummary> {
  const rows = await runQuery<AnyRecord[]>(
    `SELECT s.id AS session_id, s.kind, s.parent_session_id, s.app_id, s.model_id, s.archived, s.created_at, s.updated_at,
            m.tool_calls, length(CAST(m.tool_results AS TEXT)) AS tool_result_chars, m.attachments
       FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
      WHERE s.kind IN (${SESSION_KINDS.map(() => '?').join(', ')})
        AND m.updated_at >= ? AND m.updated_at < ? AND m.timestamp >= ?
      ORDER BY m.updated_at DESC, s.id, m.timestamp DESC`,
    [...SESSION_KINDS, since, until, Date.parse(`${timestampSince.replace(' ', 'T')}Z`)],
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
        id, kind: sessionKind(row.kind),
        ...(row.archived === true || row.archived === 1 ? { archived: true as const } : {}),
        createdAt: rawSqlTime(row.created_at), updatedAt: rawSqlTime(row.updated_at),
        messageCount: 0, toolCallCount: 0, toolArgChars: 0, toolResultChars: 0, attachmentCount: 0,
      };
      const parent = safeId(row.parent_session_id); if (parent) session.parent = parent;
      const app = safeId(row.app_id, 50); if (app) session.app = app;
      const model = safeModel(row.model_id); if (model) session.model = model;
      sessions.set(id, session);
    }
    session.messageCount++;
    session.toolCallCount += rowToolCalls;
    session.toolArgChars += rowToolArgChars;
    session.toolResultChars += rowToolResultChars;
    session.attachmentCount += rowAttachmentCount;
  }
  return { sessions: [...sessions.values()] };
}

async function readRuns(request: ParsedRunsRequest, since: string, until: string, runQuery: DiagnosticsQuery): Promise<RunsSummary> {
  const { cursorAt, cursorId, before, owner } = request;
  const earliest = compareTime(cursorAt, since) < 0 ? cursorAt : since;
  const runRows = await runQuery<AnyRecord[]>(
    `SELECT r.id, r.session_id, r.app_id, r.status, r.current_step, r.model_id, substr(r.error, 1, 2000) AS error, r.tokens_total, r.created_at, r.updated_at,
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
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.id') END AS payload_id,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.name') END AS payload_name,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.source') END AS payload_source,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.isError') END AS payload_is_error,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.elapsedMs') END AS payload_elapsed_ms,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.prompt') END AS payload_prompt,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.completion') END AS payload_completion,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.cached') END AS payload_cached,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.cacheWritten') END AS payload_cache_written,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.cacheReported') END AS payload_cache_reported,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.promptEstimated') END AS payload_prompt_estimated,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.reasoningTokens') END AS payload_reasoning,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.llmMs') END AS payload_llm_ms,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.ttftMs') END AS payload_ttft_ms,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.requestBytes') END AS payload_request_bytes,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.phase') END AS payload_phase,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.approvalId') END AS payload_approval_id,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.toolCallId') END AS payload_tool_call_id,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.action') END AS payload_action,
                json_valid(payload) AS payload_valid,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.pluginId') END AS payload_plugin_id,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.pluginOfficial') END AS payload_plugin_official,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.parked') END AS payload_parked,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.metadata.computerUse.version') END AS payload_computer_use_version,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.metadata.computerUse.outcome') END AS payload_computer_use_outcome,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.metadata.computerUse.reason') END AS payload_computer_use_reason,
                CASE WHEN json_valid(payload) THEN json_type(payload, '$.sections') END AS payload_sections_type,
                CASE WHEN json_valid(payload) THEN (SELECT total(json_extract(s.value, '$.tokens')) FROM json_each(payload, '$.sections') s WHERE json_extract(s.value, '$.k') = 'memory') END AS payload_memory_tokens,
                CASE WHEN json_valid(payload) THEN (SELECT total(json_extract(s.value, '$.tokens')) FROM json_each(payload, '$.sections') s WHERE json_extract(s.value, '$.k') = 'human') END AS payload_human_tokens,
                CASE WHEN json_valid(payload) THEN (SELECT total(json_extract(s.value, '$.tokens')) FROM json_each(payload, '$.sections') s WHERE json_extract(s.value, '$.k') = 'profile') END AS payload_profile_tokens,
                CASE WHEN json_valid(payload) THEN (SELECT total(json_extract(s.value, '$.tokens')) FROM json_each(payload, '$.sections') s WHERE json_extract(s.value, '$.k') = 'project') END AS payload_project_tokens,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.telemetry.agentRole') END AS payload_agent_role,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.telemetry.recallEntries') END AS payload_recall_entries,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.telemetry.recallHistory') END AS payload_recall_history,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.telemetry.recallTruncated') END AS payload_recall_truncated,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.reason.kind') END AS payload_reason_kind,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.reason.mode') END AS payload_reason_mode,
                CASE WHEN json_valid(payload) THEN json_extract(payload, '$.by.via') END AS payload_by_via
           FROM agent_run_events WHERE run_id IN (${ids.map(() => '?').join(', ')})
            AND type IN ('usage', 'tool_call', 'tool_result', 'error', 'status', 'approval_request', 'approval_result')
            ORDER BY run_id, seq`
      : `SELECT run_id, seq, type, created_at FROM agent_run_events WHERE 1 = 0`,
    ids.length ? ids : [],
  );
  const eventsByRun = new Map<string, AnyRecord[]>();
  for (const event of rowsOf<AnyRecord>(eventRows)) {
    if (event.payload_valid !== 1 && event.payload_valid !== true) throw new Error('invalid event JSON');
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
      at: rawSqlTime(row.created_at),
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

async function readLedger(request: { after: string; before: string; museUsageAfter?: string }, runQuery: DiagnosticsQuery): Promise<LedgerSummary> {
  const { after, before, museUsageAfter } = request;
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
  const horizonStart = Date.parse(`${dayOf(now)}T00:00:00Z`) - 6 * DAY_MS;
  const defaultSince = sqlTime(horizonStart);
  const sessionsSince = parseDateParam(request.sessionsSince, defaultSince);
  const runsSince = parseDateParam(request.runsSince, defaultSince);
  const sections = selectedSections(request.sections);
  const runCursorAt = parseDateParam(request.runCursorAt, runsSince);
  const runCursorId = request.runCursorId === undefined
    ? (request.runCursorAt === undefined ? '' : '~')
    : request.runCursorId === '~' || request.runCursorId === ''
      ? request.runCursorId
      : safeId(request.runCursorId) ?? (() => { throw new Error('invalid cursor'); })();
  const runBefore = parseDateParam(request.runBefore, until);
  const ledgerAfter = parseDayParam(request.ledgerAfter, dayOf(now.getTime() - DAY_MS));
  const ledgerBefore = parseDayParam(request.ledgerBefore, dayOf(now));
  const museUsageAfter = request.museUsageAfter ? parseDayParam(request.museUsageAfter, request.museUsageAfter) : undefined;
  const runsRequest: ParsedRunsRequest = { cursorAt: runCursorAt, cursorId: runCursorId, before: runBefore, owner: ownerHash(request.accountId) };
  const ledgerRequest = { after: ledgerAfter, before: ledgerBefore, museUsageAfter };
  const out: DiagnosticsSummary = { version: DIAGNOSTICS_SUMMARY_VERSION };
  if (sections.includes('sessions')) {
    try { out.sessions = await readSessions(sessionsSince, until, defaultSince, runQuery); } catch { out.sessions = fixedError(); }
  }
  if (sections.includes('runs')) {
    try { out.runs = await readRuns(runsRequest, runsSince, until, runQuery); } catch { out.runs = fixedError(); }
  }
  if (sections.includes('memory')) {
    try { out.memory = await readMemory(defaultSince, until, runQuery); } catch { out.memory = fixedError(); }
  }
  if (sections.includes('ledger')) {
    try { out.ledger = await readLedger(ledgerRequest, runQuery); } catch { out.ledger = fixedError(); }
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
