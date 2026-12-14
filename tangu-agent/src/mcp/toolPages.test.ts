import { expect, it, vi } from 'vitest';
import { CatalogClient, readToolPages } from './toolPages.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const tool = (name: string) => ({ name, inputSchema: { type: 'object' as const } });

it('reads the last page, detects repeated cursors and never returns a partial catalog', async () => {
  const first = { tools: [tool('a')], nextCursor: 'page2' };
  expect(await readToolPages(async cursor => cursor ? { tools: [tool('b')] } : first, 200)).toEqual({ tools: [tool('a'), tool('b')] });
  await expect(readToolPages(async () => first, 200)).rejects.toThrow('repeated cursor');
  await expect(readToolPages(async cursor => { if (cursor) throw new Error('offline'); return first }, 200)).rejects.toThrow('page 2');
  await expect(readToolPages(async () => ({ tools: Array(4097).fill(tool('a')) }), 200)).rejects.toThrow('count limit');
});
it('applies one timeout across pages, including a non-responsive transport', async () => {
  vi.useFakeTimers();
  try {
    const failed = expect(readToolPages(async cursor => {
      await new Promise(resolve => setTimeout(resolve, 60));
      return { tools: [], nextCursor: cursor ? undefined : 'second' };
    }, 100)).rejects.toThrow('deadline');
    await vi.advanceTimersByTimeAsync(100);
    await failed;
  } finally { vi.useRealTimers(); }
});


it('the SDK receives all pages together and retains validators after a late page fails', async () => {
  const client = new CatalogClient({ name: 'test', version: '1' });
  const server = new Server({ name: 'test', version: '1' }, { capabilities: { tools: {} } });
  server.setRequestHandler(CallToolRequestSchema, async () => ({ content: [] }));
  let fail = false;
  server.setRequestHandler(ListToolsRequestSchema, async req => {
    if (req.params?.cursor === 'next') {
      if (fail) throw new Error('offline');
      return { tools: [tool('second')] };
    }
    return { tools: [{ ...tool(fail ? 'changed' : 'first'), outputSchema: { type: 'object' } }], nextCursor: 'next' };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(a);
    await client.connect(b);
    expect((await client.listTools()).tools.map(t => t.name)).toEqual(['first', 'second']);
    fail = true;
    await expect(client.listTools()).rejects.toThrow('page 2');
    await expect(client.callTool({ name: 'first' })).rejects.toThrow('did not return structured content');
  } finally { await client.close(); await server.close(); }
});
