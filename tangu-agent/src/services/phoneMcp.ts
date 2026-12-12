/** A run-scoped MCP client for the embedded Android server. The transport has no listening socket:
 * each JSON-RPC message is a separately claimed client_cmd, including the initialized notification.
 * The synchronous tool registry and the APK share the same manifest. Never load arbitrary tools,
 * instructions or descriptions from the device into a model session. */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import manifest from '../contracts/phoneMcp.json' with { type: 'json' };
import type { ClientActionResult, ToolContext } from '../tools/toolTypes.js';
import { ABORTED_CLAIMED_TEXT, NOT_PICKED_UP_TEXT, NO_REPORT_TEXT, sanitizeMultilineText } from './clientAck.js';

export const PHONE_MCP_TOOLS = manifest;
export const EXEC_UI_MS = 90_000; // Includes the on-device consent prompt.
const VERSION = '2025-06-18';
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
type Send = NonNullable<ToolContext['requestClientAction']>;
type Reply = { result: Record<string, unknown>; image?: string } | { failure: ClientActionResult };
const invalid: ClientActionResult = { ok: false, code: 'mcp_invalid' };

// No screen text, server exception or verbatim JSON may leak via an error result. In particular, errors
// persist to history, whereas the successful screen observations have a persistPlaceholder.
function failure(code: unknown): ClientActionResult {
  if (typeof code !== 'string' || !/^[a-z_]{1,32}$/.test(code)) return invalid;
  const error = code === 'undeclared' ? 'Mobile Use is unavailable for this request. Do not retry.'
    : code === 'not_picked_up' ? NOT_PICKED_UP_TEXT : code === 'no_report' ? NO_REPORT_TEXT
    : code === 'aborted_claimed' ? ABORTED_CLAIMED_TEXT : undefined;
  return { ok: false, code, error };
}

async function request(send: Send, method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<Reply> {
  const id = randomUUID();
  const ack = await send({ ns: 'phone', op: 'mcp', args: { jsonrpc: '2.0', id, method, params } },
    { signal, execMs: method === 'tools/call' ? EXEC_UI_MS : 10_000 });
  if (!ack.ok) return { failure: failure(ack.code) };
  let rpc: unknown;
  try { rpc = JSON.parse(ack.text ?? ''); } catch { return { failure: invalid }; }
  if (!object(rpc) || rpc.jsonrpc !== '2.0' || rpc.id !== id || 'error' in rpc || !object(rpc.result)) {
    return { failure: invalid };
  }
  return { result: rpc.result, image: ack.image };
}

async function initialize(send: Send, signal?: AbortSignal): Promise<ClientActionResult> {
  const init = await request(send, 'initialize', {
    protocolVersion: VERSION, capabilities: {}, clientInfo: { name: 'tangu-agent', version: '1.0' },
  }, signal);
  if ('failure' in init) return init.failure;
  const { protocolVersion, capabilities } = init.result;
  const mismatch = { ok: false, code: 'mcp_incompatible' };
  if (protocolVersion !== VERSION || !object(capabilities) || !object(capabilities.tools)) return mismatch;
  const notified = await send({ ns: 'phone', op: 'mcp', args: { jsonrpc: '2.0', method: 'notifications/initialized' } },
    { signal, execMs: 10_000 });
  if (!notified.ok) return failure(notified.code);
  const list = await request(send, 'tools/list', {}, signal);
  if ('failure' in list) return list.failure;
  const { tools } = list.result;
  if (!Array.isArray(tools) || !manifest.every(({ name, inputSchema }) =>
    tools.some(t => object(t) && t.name === name && isDeepStrictEqual(t.inputSchema, inputSchema)))) return mismatch;
  return { ok: true };
}

// agentLoop freezes a fresh capability array per run. Its identity survives execution-context copies
// and its lifetime bounds the cache, even if a run is interrupted. No screen data is cached here.
const sessions = new WeakMap<readonly string[], { runId: string; ready: Promise<ClientActionResult> }>();

export async function callPhoneMcp(ctx: ToolContext, name: string, args: Record<string, unknown>): Promise<ClientActionResult> {
  const { requestClientAction: send, clientCapabilities: caps, runId } = ctx;
  if (!runId || !caps || !send || !manifest.some(tool => tool.name === name)) return invalid;
  const signal = ctx.signal && ctx.userTurnSignal ? AbortSignal.any([ctx.signal, ctx.userTurnSignal]) : ctx.signal ?? ctx.userTurnSignal;
  let session = sessions.get(caps);
  if (!session || session.runId !== runId) {
    session = { runId, ready: initialize(send, signal) };
    sessions.set(caps, session);
  }
  const ready = await session.ready;
  if (!ready.ok) {
    sessions.delete(caps);
    return ready;
  }
  const reply = await request(send, 'tools/call', { name, arguments: args }, signal);
  if ('failure' in reply) return reply.failure;
  const { content, isError, structuredContent } = reply.result;
  const code = object(structuredContent) ? structuredContent.code : undefined;
  if (isError === true || (code !== undefined && code !== 'ok')) return failure(code);
  if (isError !== false || !object(structuredContent)) return invalid;
  if (!Array.isArray(content) || content.length > 1 || content.some(c => !object(c) || c.type !== 'text' || typeof c.text !== 'string')) return invalid;
  // JSON escapes survive the outer receipt sanitizer. Clean once more after decoding.
  const text = sanitizeMultilineText(content[0]?.text ?? '', 16_000);
  return { ok: true, text, image: name === 'phone_observe' && args.screenshot === true ? reply.image : undefined };
}
