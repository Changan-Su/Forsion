import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openBrowser } from '../utils/openBrowser.js';
import { OAUTH_PROVIDERS, providerOAuthLogin, readSubscriptionProviders } from './providerOAuth.js';

vi.mock('../utils/openBrowser.js', () => ({ openBrowser: vi.fn() }));

let home: string;
let port: number;
const exchange = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ access_token: 'fixture' }));
const addresses = ['127.0.0.1'];
if (Object.values(networkInterfaces()).flat().some(i => i?.address === '::1')) addresses.push('::1');

async function listen(host: string, port = 0) {
  const server = createServer();
  server.listen(port, host);
  await once(server, 'listening');
  return server;
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'provider-login-'));
  vi.stubEnv('TANGU_HOME', join(home, 'tangu'));
  vi.stubEnv('TANGU_MULTI_ACCOUNT', '0');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => init.method === 'POST'
    ? exchange(url, init) : Response.json({ models: [{ slug: 'fixture-model' }] }));
  const server = await listen('127.0.0.1');
  port = (server.address() as AddressInfo).port;
  server.close();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  rmSync(home, { recursive: true, force: true });
});

function request(url: URL, host: string) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    http.get({ host, port, path: url.pathname + url.search, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', part => { text += part; });
      res.on('end', () => resolve({ status: res.statusCode!, text }));
    }).on('error', reject);
  });
}

async function start(options: Parameters<typeof providerOAuthLogin>[1] = {}) {
  const login = providerOAuthLogin({ ...OAUTH_PROVIDERS.codex, redirectPort: port }, options)
    .then(() => 'ok', (e: Error) => e.message);
  await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledOnce());
  const auth = new URL(vi.mocked(openBrowser).mock.calls[0][0]);
  const redirect = auth.searchParams.get('redirect_uri')!;
  expect(redirect).toBe(`http://localhost:${port}/auth/callback`);
  const url = new URL(redirect);
  url.searchParams.set('state', auth.searchParams.get('state')!);
  url.searchParams.set('code', 'test-code');
  return { login, url, redirect };
}

describe('provider sign-in over real loopback HTTP', () => {
  it.each(addresses)('accepts %s and saves before confirming sign-in', async host => {
    const { login, url, redirect } = await start();
    const response = await request(url, host);
    expect(response.status).toBe(200);
    expect(readSubscriptionProviders()).toMatchObject([{ providerId: 'codex', modelIds: ['fixture-model'] }]);
    expect(await login).toBe('ok');
    expect(new URLSearchParams(exchange.mock.calls[0][1].body as string).get('redirect_uri')).toBe(redirect);
  });

  it('ignores an old tab without ending the current attempt', async () => {
    const { login, url } = await start();
    const old = new URL(url);
    old.searchParams.set('state', 'expired');
    expect((await request(old, 'localhost')).status).toBe(400);
    expect(exchange).not.toHaveBeenCalled();
    expect((await request(url, 'localhost')).status).toBe(200);
    expect(await login).toBe('ok');
  });

  it('does not claim success or expose the response body when exchange fails', async () => {
    exchange.mockResolvedValueOnce(Response.json({ error: 'private-detail' }, { status: 403 }));
    const { login, url } = await start();
    const response = await request(url, 'localhost');
    const result = await login;
    expect(response.status).toBe(502);
    expect(result).toContain('403');
    expect(response.text + result).not.toContain('private-detail');
    expect(readSubscriptionProviders()).toEqual([]);
  });

  it('writes where the desktop reads even if the CLI home is a separate directory', async () => {
    const file = join(home, 'provider-auth.json');
    const cliHome = join(home, '.tangu');
    mkdirSync(cliHome);
    vi.stubEnv('TANGU_HOME', cliHome);
    writeFileSync(file, JSON.stringify({ xai: { access_token: 'existing' } }));
    const { login, url } = await start({ credentialFile: file });
    await request(url, 'localhost');
    expect(await login).toBe('ok');
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8'))).sort()).toEqual(['codex', 'xai']);
    expect(existsSync(join(cliHome, 'provider-auth.json'))).toBe(false);
  });

  it.each(addresses)('does not open a browser when %s is busy', async host => {
    const busy = await listen(host, port);
    try {
      await expect(providerOAuthLogin({ ...OAUTH_PROVIDERS.codex, redirectPort: port }, { locale: 'en' }))
        .rejects.toThrow('port is busy');
      expect(openBrowser).not.toHaveBeenCalled();
      if (host === '::1') (await listen('127.0.0.1', port)).close();
    } finally { busy.close(); }
  });

  it('releases the port after denial and leaves an existing subscription intact', async () => {
    const file = join(home, 'provider-auth.json');
    const original = JSON.stringify({ codex: { access_token: 'existing' } });
    writeFileSync(file, original);
    const { login, url } = await start({ credentialFile: file, locale: 'en' });
    url.searchParams.set('error', 'access_denied');
    expect((await request(url, '127.0.0.1')).status).toBe(400);
    expect(await login).toMatch(/Authorization was not completed/);
    expect(exchange).not.toHaveBeenCalled();
    expect(readFileSync(file, 'utf8')).toBe(original);
    (await listen('127.0.0.1', port)).close();
  });

  it('waits for the desktop exchange and consumes a callback only once', async () => {
    let finish!: (result: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const requestViaDesktop = vi.fn(async (_url: string, init: RequestInit) =>
      init.method === 'POST' ? pending : Response.json({ models: [{ slug: 'desktop-model' }] }));
    const { login, url } = await start({ request: requestViaDesktop, locale: 'en' });
    let answered = false;
    const first = request(url, '127.0.0.1').then(res => { answered = true; return res; });
    await vi.waitFor(() => expect(requestViaDesktop).toHaveBeenCalledOnce());
    expect((await request(url, addresses.at(-1)!)).status).toBe(400);
    expect(answered).toBe(false);
    expect(readSubscriptionProviders()).toEqual([]);
    finish(Response.json({ access_token: 'fixture' }));
    expect((await first).text).toContain('Signed in');
    expect(await login).toBe('ok');
    expect(readSubscriptionProviders()[0].modelIds).toEqual(['desktop-model']);
    expect(requestViaDesktop).toHaveBeenCalledTimes(2);
    expect(exchange).not.toHaveBeenCalled();
  });

  it('reports a network failure without echoing request details', async () => {
    const { login, url } = await start({ locale: 'en', request: async () => { throw new Error('private-detail'); } });
    const response = await request(url, '127.0.0.1');
    expect(response.status).toBe(502);
    expect(response.text).toContain('system proxy');
    expect(await login).not.toContain('private-detail');
  });

  it('reports a save failure and preserves an unreadable desktop file', async () => {
    const file = join(home, 'provider-auth.json');
    writeFileSync(file, '{');
    const { login, url } = await start({ credentialFile: file, locale: 'en' });
    const response = await request(url, '127.0.0.1');
    expect(response.status).toBe(500);
    expect(response.text).toContain('Could not save');
    expect(await login).toContain('Could not save');
    expect(readFileSync(file, 'utf8')).toBe('{');
  });
});
