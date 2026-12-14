import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ListToolsResultSchema, type ListToolsResult } from '@modelcontextprotocol/sdk/types.js';
import type { AnySchema, SchemaOutput } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type { RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js';

export async function readToolPages(
  read: (cursor: string | undefined, signal: AbortSignal) => Promise<ListToolsResult>,
  budgetMs: number,
): Promise<ListToolsResult> {
  const controller = new AbortController();
  const seen = new Set<string>();
  const tools: ListToolsResult['tools'] = [];
  let cursor: string | undefined;
  const timeout = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new Error('deadline exceeded')), { once: true });
  });
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    for (let page = 1; page <= 100; page++) {
      const next = await Promise.race([read(cursor, controller.signal), timeout]);
      if (tools.length + next.tools.length > 4096) throw new Error('tool count limit exceeded');
      tools.push(...next.tools);
      cursor = next.nextCursor;
      if (!cursor) return { tools };
      if (seen.has(cursor)) throw new Error('repeated cursor');
      seen.add(cursor);
    }
    throw new Error('page limit exceeded');
  } catch (error) {
    throw new Error(`Incomplete MCP tool list (page ${seen.size + 1}): ${error instanceof Error ? error.message : 'request failed'}`);
  } finally {
    clearTimeout(timer);
  }
}

// The SDK replaces its output validators and task metadata on each listTools()
// response. Aggregate below that boundary so it sees exactly one complete list.
export class CatalogClient extends Client {
  override request<T extends AnySchema>(request: Parameters<Client['request']>[0], schema: T, options?: RequestOptions): Promise<SchemaOutput<T>> {
    if (request.method !== 'tools/list' || !Object.is(schema, ListToolsResultSchema)) return super.request(request, schema, options);
    return readToolPages((cursor, signal) => super.request(
      { method: 'tools/list', params: cursor ? { cursor } : {} }, ListToolsResultSchema,
      { ...options, signal: options?.signal ? AbortSignal.any([options.signal, signal]) : signal },
    ), options?.timeout ?? 30_000) as Promise<SchemaOutput<T>>;
  }
}
