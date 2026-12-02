import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { connectorAuthFile } from '../core/tanguHome.js';
import { isMailClientId, validateMcpEntry } from '../contracts/mcpConfig.js';
import { approvalPreview, approvalPreviewI18n } from '../services/approvals.js';
import { declaredPersistPlaceholder, mcpToolAllowedInContext } from '../tools/toolRegistry.js';
import type { ToolContext } from '../tools/toolTypes.js';
import { createMcpManager, type McpManager } from './manager.js';
import { mcpDeclaredApproval } from './connectors.js';
import { forgetServer, nativeConnectorSession } from './oauth.js';

const clients = {
  gmail: 'mail-preview.apps.googleusercontent.com',
  outlook: '01234567-89ab-4def-a123-456789abcdef',
};
const config = (provider: keyof typeof clients) => ({ mail: provider, connector: provider, oauth: { clientId: clients[provider] } });
const realFetch = globalThis.fetch;
let home: string;
let manager: McpManager | undefined;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'forsion-mail-'));
  const listener = createServer();
  await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address();
  if (!port || typeof port === 'string') throw new Error('Loopback test listener failed to start');
  await new Promise<void>(resolve => listener.close(() => resolve()));
  vi.stubEnv('TANGU_HOME', home);
  vi.stubEnv('TANGU_MCP_OAUTH_PORT', String(port.port));
  vi.stubEnv('FORSION_GMAIL_DESKTOP_CLIENT_ID', clients.gmail);
  vi.stubEnv('FORSION_GMAIL_DESKTOP_CLIENT_SECRET', 'gmail-fixture-secret');
});

afterEach(async () => {
  await manager?.dispose();
  manager = undefined;
  rmSync(home, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function start(provider: keyof typeof clients) {
  const file = join(home, 'mcp.json');
  writeFileSync(file, JSON.stringify({ mcpServers: { [provider]: config(provider) } }));
  manager = createMcpManager(file);
  await manager.start();
  return manager;
}

it.each(['gmail', 'outlook'] as const)('%s uses scoped PKCE, reuses one refresh, and exposes two local-only read tools', async provider => {
  const app = await start(provider);
  expect(app.listStatus()[0]).toMatchObject({ connector: provider, status: 'needs-login' });

  let tokenEndpointCalls = 0;
  let challenge: string | null = null;
  const mailRequests: URL[] = [];
  vi.stubGlobal('fetch', vi.fn(async (source: Request | URL, init?: RequestInit) => {
    const url = new URL(source instanceof Request ? source.url : source);
    if (url.hostname === '127.0.0.1') return realFetch(source, init);
    const headers = new Headers(source instanceof Request ? source.headers : init?.headers);
    if (source instanceof Request && source.method === 'POST') {
      expect(url.hostname).toBe(provider === 'gmail' ? 'oauth2.googleapis.com' : 'login.microsoftonline.com');
      tokenEndpointCalls++;
      const params = new URLSearchParams(await source.text());
      expect(params.get('client_id')).toBe(clients[provider]);
      expect(params.get('client_secret')).toBe(provider === 'gmail' ? 'gmail-fixture-secret' : null);
      if (params.get('grant_type') === 'authorization_code') {
        expect(params.get('code')).toBe('preview-code');
        expect(createHash('sha256').update(params.get('code_verifier')!).digest('base64url')).toBe(challenge);
        return Response.json({ token_type: 'Bearer', access_token: 'mail-first-access', refresh_token: 'mail-first-refresh' });
      }
      expect(params.get('refresh_token')).toBe('mail-first-refresh');
      return Response.json({ token_type: 'Bearer', access_token: 'mail-second-access', refresh_token: 'mail-second-refresh' });
    }
    expect(url.hostname).toBe(provider === 'gmail' ? 'gmail.googleapis.com' : 'graph.microsoft.com');
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init?.redirect).toBe('error');
    if (headers.get('authorization') === 'Bearer mail-first-access') return new Response(null, { status: 401 });
    expect(headers.get('authorization')).toBe('Bearer mail-second-access');
    mailRequests.push(url);
    const gmailMessage = {
      id: 'mail-1', payload: {
        mimeType: 'multipart/alternative',
        headers: [{ name: 'Subject', value: 'Synthetic invoice' }],
        parts: [{ mimeType: 'text/plain', body: { data: Buffer.from('Synthetic message').toString('base64url') } }],
      },
    };
    const outlookMessage = { id: 'mail-1', subject: 'Synthetic invoice', body: { contentType: 'text', content: 'Synthetic message' } };
    if (url.pathname.endsWith('/mail-1')) return Response.json(provider === 'gmail' ? gmailMessage : outlookMessage);
    return Response.json(provider === 'gmail' ? { messages: [{ id: 'mail-1' }] } : { value: [outlookMessage] });
  }));

  const { url } = await app.login(provider);
  const authorize = new URL(url!);
  expect(authorize.hostname).toBe(provider === 'gmail' ? 'accounts.google.com' : 'login.microsoftonline.com');
  expect(authorize.searchParams.get('scope')).toBe(provider === 'gmail'
    ? 'https://www.googleapis.com/auth/gmail.readonly'
    : 'offline_access https://graph.microsoft.com/Mail.Read');
  expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
  challenge = authorize.searchParams.get('code_challenge');
  const callback = new URL(authorize.searchParams.get('redirect_uri')!);
  callback.searchParams.set('code', 'preview-code');
  callback.searchParams.set('state', 'wrong-state');
  expect((await realFetch(callback)).status).toBe(404);
  callback.searchParams.set('state', authorize.searchParams.get('state')!);
  expect((await realFetch(callback)).status).toBe(200);
  await vi.waitFor(() => expect(app.listStatus()[0]).toMatchObject({ status: 'connected', signedIn: true, toolCount: 2 }));

  const definitions = app.toolsForRun();
  const search = definitions.get(`mcp__${provider}__search_mail`)!;
  const read = definitions.get(`mcp__${provider}__read_mail`)!;
  expect(mcpDeclaredApproval(search.name)).toBe('always');
  expect(declaredPersistPlaceholder(read.name)).toContain('raw tool result was not saved');
  const approval = { id: 'fixture-approval', type: 'function' as const, function: { name: search.name, arguments: '{"query":"invoice"}' } };
  expect(approvalPreview(approval)).toContain('send the results to the AI model in this conversation');
  expect(approvalPreviewI18n(approval)).toMatchObject({ key: 'approval.preview.mail', vars: { details: expect.stringContaining('invoice') } });
  expect(mcpToolAllowedInContext(search, { execMode: 'host' } as ToolContext)).toBe(true);
  expect(mcpToolAllowedInContext(read, { runOrigin: 'channel' } as ToolContext)).toBe(false);
  expect(mcpToolAllowedInContext(read, { muse: true } as ToolContext)).toBe(false);
  const [found, opened] = await Promise.all([
    app.callTool(search, { query: 'invoice', limit: 1 }),
    app.callTool(read, { id: 'mail-1' }),
  ]);
  expect(tokenEndpointCalls).toBe(2);
  expect(found).toMatchObject({ isError: false, text: expect.stringContaining('Synthetic invoice') });
  expect(found.text).not.toContain('Synthetic message');
  expect(opened).toMatchObject({ isError: false, text: expect.stringContaining('Synthetic message') });
  expect(opened.text).toContain('<mcp_data_');
  expect(mailRequests.some(u => u.searchParams.get(provider === 'gmail' ? 'q' : '$search')?.includes('invoice'))).toBe(true);
  expect((await app.callTool(read, { id: '../../mail' })).isError).toBe(true);
  const callsBeforeSwitch = mailRequests.length;
  const account = nativeConnectorSession(`mail:${provider}:${clients[provider]}`);
  expect(account.save({ token_type: 'Bearer', access_token: 'new-mailbox-access', refresh_token: 'new-mailbox-refresh' })).toBe(true);
  expect(await app.callTool(read, { id: 'mail-1' })).toMatchObject({ isError: true, text: expect.stringContaining('authorization changed') });
  expect(mailRequests).toHaveLength(callsBeforeSwitch);
  await app.logout(provider);
  expect(app.listStatus()[0]).not.toHaveProperty('signedIn');
  expect(readFileSync(connectorAuthFile(), 'utf8')).not.toContain('new-mailbox-refresh');
  expect(readFileSync(join(home, 'config-backup', 'connector-auth.json.bak'), 'utf8')).not.toContain('new-mailbox-refresh');
  expect(app.toolsForRun().size).toBe(0);
  expect((await app.callTool(read, { id: 'mail-1' })).isError).toBe(true);
});

it('only accepts the managed provider, matching client, and fixed permission contract', () => {
  expect(validateMcpEntry(config('gmail'), 'gmail')).toEqual(config('gmail'));
  expect(isMailClientId('gmail', clients.outlook)).toBe(false);
  expect(() => validateMcpEntry({ ...config('outlook'), connector: 'other' }, 'other')).toThrow(/\.mail/);
  expect(() => validateMcpEntry({ ...config('gmail'), url: 'https://example.test' }, 'gmail')).toThrow(/\.mail/);
  expect(() => validateMcpEntry({ ...config('gmail'), oauth: { clientId: clients.gmail, scopes: ['write'] } }, 'gmail')).toThrow(/\.mail/);
});

it('disconnect blocks a callback that started with an empty vault', () => {
  const key = `mail:outlook:${clients.outlook}`;
  const pendingLogin = nativeConnectorSession(key);
  forgetServer(key);
  expect(pendingLogin.save({ token_type: 'Bearer', access_token: 'late-authorization' })).toBe(false);
  expect(nativeConnectorSession(key).load()).toBeUndefined();
  expect(readFileSync(connectorAuthFile(), 'utf8')).not.toContain('late-authorization');
});
