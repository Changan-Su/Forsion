// Final transport boundary, after Chat / Messages / Responses translation.
// Never retain request contents, URLs, credentials or raw error messages.
import { createHash } from 'node:crypto';

const ranks = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const entries = new Map<string, { until: number; effort: string }>();
// A 200 can still carry an SSE error. Only the protocol parser can confirm
// that a complete, usable reply followed the header. Failed streams fall out
// of this weak map with their Response.
const pending = new WeakMap<Response, { key: string; effort: string }>();
export function confirmEffort(response: Response, finish: string | undefined, text: string, toolCount: number) {
  const candidate = pending.get(response);
  if (!candidate) return;
  pending.delete(response);
  if ((finish !== 'stop' && finish !== 'tool_calls') || (!text.trim() && !toolCount)) return;
  if (entries.size >= 512) entries.delete(entries.keys().next().value!);
  entries.set(candidate.key, { until: Date.now() + 600_000, effort: candidate.effort });
}

export type EffortWire = {
  protocol: 'chat' | 'responses' | 'messages';
  field: string;
  value: string | number | boolean | null;
  source: 'request' | 'retry' | 'cached';
};

function fieldOf(body: any): string {
  if (body.thinking?.type === 'disabled') return 'thinking.type';
  if (body.output_config?.effort) return 'output_config.effort';
  if (body.reasoning?.effort) return 'reasoning.effort';
  if (body.reasoning_effort) return 'reasoning_effort';
  if (body.thinking?.budget_tokens != null) return 'thinking.budget_tokens';
  if (body.thinking_budget != null) return 'thinking_budget';
  if (body.enable_thinking != null) return 'enable_thinking';
  if (body.chat_template_kwargs?.enable_thinking != null) return 'chat_template_kwargs.enable_thinking';
  if (body.generationConfig?.thinkingConfig?.thinkingBudget != null) return 'generationConfig.thinkingConfig.thinkingBudget';
  if (body.thinking?.type) return 'thinking.type';
  return '';
}

function fallback(raw: string, field: string, want: string): string | undefined {
  let message = raw.trim(), identified = false;
  try {
    const parsed = JSON.parse(raw);
    const err = parsed?.error ?? parsed;
    if (err?.param && err.param !== field) return;
    identified = err?.param === field;
    if (typeof err?.message !== 'string') return;
    message = err.message.trim();
  } catch { /* Plain text validation response */ }
  // Only one field and a complete, bounded list. Partial parses can turn an
  // unrelated error into another paid request.
  const separator = /(?:supported|allowed) (?:values|levels)(?: are)?|expected one of|must be one of|可选/i.exec(message);
  if (!separator) return;
  const reason = message.slice(0, separator.index).replace(/['"`]/g, '').trim();
  const target = field.replace('.', '\\.');
  const rejection = new RegExp('^(?:(?:invalid|unsupported)(?: value(?: (?:for|of))?)?[: ]+'
    + target + '\\b|' + target + '(?: is)? (?:invalid|unsupported|not supported|不支持)|不支持 *' + target + ')', 'i');
  if (!identified && !rejection.test(reason) && reason !== field) return;
  if (identified && !/invalid|unsupported|not support|not one of|不支持|^$/i.test(reason) && reason !== field) return;
  const list = message.slice(separator.index + separator[0].length).trim()
    .replace(/^[:：=]/, '').trim().replace(/[.。]$/, '').replace(/^\[(.*)\]$/, '$1');
  const allowed = list.toLowerCase().split(/[,|，]/).map(x => x.trim().replace(/^and +/, '').replace(/^(['"`])([a-z]+)\1$/, '$2'));
  if (!allowed.every(x => ranks.includes(x) || x === 'none' || x === 'off')) return;
  if (allowed.includes(want)) return;
  // Do not increase cost, disable thinking, or turn Off back on without consent.
  return ranks.slice(0, ranks.indexOf(want)).reverse().find(v => allowed.includes(v));
}

async function validationMessage(response: Response): Promise<string> {
  const reader = response.clone().body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let bytes = 0, text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > 8192) return '';
      text += decoder.decode(value, { stream: true });
    }
  } catch { return ''; }
  finally { void reader.cancel().catch(() => {}); }
}

export async function sendWithEffort(
  protocol: EffortWire['protocol'], endpoint: string, account: string | undefined, body: any,
  send: (wire: any) => Promise<Response>, observe?: (info: EffortWire) => void, probe = false,
): Promise<Response> {
  const field = fieldOf(body);
  const [root, leaf] = field.split('.');
  const value = field ? field.split('.').reduce((o, k) => o[k], body) : null;
  const adjustable = field.endsWith('effort') && ranks.includes(value);
  const emit = (v: any, source: EffortWire['source']) => {
    const safe = typeof v === 'number' || typeof v === 'boolean' || [...ranks, 'none', 'off', 'disabled', 'enabled', 'adaptive'].includes(v);
    if (!observe && source !== 'request') console.info('[effort]', protocol, source, value, '→', v);
    observe?.({ protocol, field, value: safe ? v : null, source });
  };
  if (!adjustable || probe) {
    emit(value, 'request');
    return send(body);
  }
  const key = createHash('sha256').update(JSON.stringify([protocol, endpoint, body.model, field, value, account])).digest('hex');
  const cached = entries.get(key);
  const current = cached && cached.until > Date.now() ? cached.effort : value;
  const transmit = (v: string) => send(v === value ? body : {
    ...body, [root]: leaf ? { ...body[root], [leaf]: v } : v,
  });
  emit(current, current === value ? 'request' : 'cached');
  const response = await transmit(current);
  if (response.status !== 400 || !response.clone) return response;
  entries.delete(key);
  const raw = await validationMessage(response);
  const next = raw && fallback(raw, field, current);
  if (!next) return response;
  void response.body?.cancel().catch(() => {});
  emit(next, 'retry');
  const second = await transmit(next);
  if (second.ok) pending.set(second, { key, effort: next });
  return second;
}
