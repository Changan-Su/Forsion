import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { authFile } from '../core/tanguHome.js';
import { bindRunCloudAccount, enterRunContext, withoutRunContext } from '../seams/runContext.js';
import * as runtime from '../seams/runtime.js';
import { buildBrain } from './assemble.js';
import { currentCloudAccount, setCloudTokenSource } from '../services/cloudAccount.js';
import { parseConfig, type StandaloneConfig } from './config.js';
import { loadCreds, managedAmadeusCredential, saveCreds, saveModel } from './credStore.js';

vi.mock('../services/muse.js', () => ({ tokensInWindow: async () => null }));

const BAD = ['', '{"cloudUrl":"https://a.test","token":"t",', '[]', 'null', '{"token":1}'];
const backups = (): string => join(dirname(authFile()), 'config-backup');

describe('auth.json 读不出来 ≠ 没有', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'tangu-creds-'));
    vi.stubEnv('TANGU_HOME', home);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('坏文件经 saveModel 后内容不变,也不留任何旁支文件', () => {
    for (const bad of BAD) {
      writeFileSync(authFile(), bad);
      expect(() => saveModel('m')).toThrow(/unreadable/);
      expect(readFileSync(authFile(), 'utf8')).toBe(bad);
      expect(readdirSync(dirname(authFile()))).toEqual(['auth.json']);
    }
  });

  it('读本身失败(非 ENOENT)同样拒写', () => {
    mkdirSync(authFile());
    expect(loadCreds()).toEqual({});
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('unreadable'));
    expect(() => saveCreds({ token: 't' })).toThrow(/unreadable/);
    expect(statSync(authFile()).isDirectory()).toBe(true);
  });

  it('坏文件读到空但会说明原因;文件不存在才是干净的未登录', () => {
    writeFileSync(authFile(), '');
    expect(loadCreds()).toEqual({});
    expect(console.error).toHaveBeenCalledTimes(1);

    rmSync(authFile());
    vi.mocked(console.error).mockClear();
    expect(loadCreds()).toEqual({});
    expect(console.error).not.toHaveBeenCalled();
  });

  it('明确登录:坏文件原样另存(0600),auth.json 换成新凭据,之后普通写入恢复', () => {
    const bad = (): string[] => readdirSync(backups()).filter((n) => n.startsWith('auth.json.bad-'));
    for (const [i, raw] of BAD.entries()) {
      writeFileSync(authFile(), raw);
      saveCreds({ cloudUrl: 'https://a.test', token: 'new' }, { signIn: true });
      expect(JSON.parse(readFileSync(authFile(), 'utf8'))).toEqual({ cloudUrl: 'https://a.test', token: 'new' });
      if (process.platform !== 'win32') expect(statSync(authFile()).mode & 0o777).toBe(0o600);
      expect(bad()).toHaveLength(i + 1);
    }
    expect(bad().map((n) => readFileSync(join(backups(), n), 'utf8')).sort()).toEqual([...BAD].sort());
    if (process.platform !== 'win32') for (const n of bad()) expect(statSync(join(backups(), n)).mode & 0o777).toBe(0o600);
    expect(() => saveModel('m')).not.toThrow();
  });

  it('明确登录:坏文件留不下来就整次失败,不覆盖', () => {
    mkdirSync(authFile());
    expect(() => saveCreds({ token: 'new' }, { signIn: true })).toThrow();
    expect(statSync(authFile()).isDirectory()).toBe(true);
  });

  it('好文件上登录不留 .bad-*', () => {
    writeFileSync(authFile(), JSON.stringify({ token: 'old', model: 'm' }));
    saveCreds({ token: 'new' }, { signIn: true });
    expect(loadCreds()).toEqual({ token: 'new', model: 'm' });
    expect(existsSync(backups())).toBe(false);
  });

  it('修好或删掉坏文件后恢复写入', () => {
    writeFileSync(authFile(), '');
    expect(() => saveModel('m')).toThrow(/unreadable/);
    rmSync(authFile());
    saveModel('m');
    expect(loadCreds()).toEqual({ model: 'm' });
  });

  it('saveCreds 合并写:token 换了,记住的 model 还在;saveModel 不动 token', () => {
    writeFileSync(authFile(), JSON.stringify({ cloudUrl: 'https://old.test', token: 'old', model: 'm' }));
    saveCreds({ cloudUrl: 'https://new.test', token: 'new' });
    expect(loadCreds()).toEqual({ cloudUrl: 'https://new.test', token: 'new', model: 'm' });
    saveModel('m2');
    expect(loadCreds()).toEqual({ cloudUrl: 'https://new.test', token: 'new', model: 'm2' });
  });

  it('原子写:换的是新文件(不是原地截断),0600,不留临时文件和锁', () => {
    writeFileSync(authFile(), JSON.stringify({ token: 't' }), { mode: 0o644 });
    const before = statSync(authFile()).ino;
    saveModel('m');
    expect(statSync(authFile()).ino).not.toBe(before);
    if (process.platform !== 'win32') expect(statSync(authFile()).mode & 0o777).toBe(0o600);
    expect(readdirSync(dirname(authFile()))).toEqual(['auth.json']);
  });

  describe('desktop cloud requests', () => {
    const cloudUrl = 'https://cloud.test';
    const day = 86_400;
    const now = Math.floor(Date.now() / 1000);
    const jwt = (userId: string, exp: number, jti = 'session', iat = exp - 14 * day) =>
      `fixture.${Buffer.from(JSON.stringify({ userId, jti, iat, exp })).toString('base64url')}.unsigned`;
    const boot = jwt('work', now + 7 * day);
    const fresh = jwt('work', now + 13 * day);
    const other = jwt('other', now + 13 * day);
    const signedInAgain = jwt('work', now + 13 * day, 'another');
    const cfg: StandaloneConfig = {
      cloudUrl, token: boot, localToken: 'local', providers: [], sandbox: 'none', dataDir: 'memory', databaseUrl: '',
      host: '127.0.0.1', port: 0, userId: 'local', defaultModelId: '', showHelp: false, showVersion: false, printConfig: false,
    };
    const request = { path: '/api/usage/stats' };

    afterEach(() => {
      vi.unstubAllGlobals();
      setCloudTokenSource(null);
    });

    it('uses a late renewal on the next request and keeps it through a failed read', async () => {
      saveCreds({ cloudUrl, token: boot });
      const { brain } = buildBrain(cfg, { managedByDesktop: true });
      const seen: string[] = [];
      vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => {
        const auth = new Headers(init.headers).get('authorization');
        seen.push(auth === `Bearer ${boot}` ? 'boot' : auth === `Bearer ${fresh}` ? 'renewed' : 'unexpected');
        return new Response('{}');
      });
      await brain.cloud!.request(request);
      saveCreds({ cloudUrl: cloudUrl + '/', token: fresh });
      await brain.cloud!.request(request);
      await brain.amadeus!.list();
      writeFileSync(authFile(), '{');
      await expect(brain.amadeus!.list()).rejects.toMatchObject({ status: 401 });
      await brain.cloud!.request(request);
      expect(seen).toEqual(['boot', 'renewed', 'renewed', 'renewed']);
      expect(currentCloudAccount()).toBe('work');
      expect(readFileSync(authFile(), 'utf8')).toBe('{');
    });

    it('rejects expired, older and malformed replacements without losing the next renewal', async () => {
      saveCreds({ cloudUrl, token: fresh });
      const { brain } = buildBrain(cfg, { managedByDesktop: true });
      const next = jwt('work', now + 14 * day);
      const seen: string[] = [];
      vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => {
        const auth = new Headers(init.headers).get('authorization');
        seen.push(auth === `Bearer ${fresh}` ? 'fresh' : auth === `Bearer ${next}` ? 'next' : 'unexpected');
        return new Response('{}');
      });
      const rejected = [
        boot, jwt('work', now - 1), jwt('work', now + 14 * day, 'session', now - 2 * day),
        jwt('work', now + 12 * day, 'session', now), jwt('work', now + 14 * day, ''),
        jwt('', now + 14 * day, 'unknown'), 'invalid',
      ];
      for (const token of [fresh, ...rejected, next]) {
        saveCreds({ token });
        await brain.cloud!.request(request);
      }
      expect(seen).toEqual(['fresh', ...rejected.map(() => 'fresh'), 'next']);
    });

    it('does not send an expired credential even when the shared file is unreadable', async () => {
      saveCreds({ cloudUrl, token: boot });
      const { brain } = buildBrain(cfg, { managedByDesktop: true });
      let calls = 0;
      vi.stubGlobal('fetch', async () => { calls++; return new Response('{}'); });
      vi.spyOn(Date, 'now').mockReturnValue((now + 7 * day) * 1000);
      writeFileSync(authFile(), '{');
      expect((await brain.cloud!.request(request)).status).toBe(401);
      expect(calls).toBe(0);
      writeFileSync(authFile(), JSON.stringify({ cloudUrl, token: fresh }));
      expect((await brain.cloud!.request(request)).status).toBe(200);
      expect(calls).toBe(1);
    });

    it.each(['/api/market/submit', '/api/market/mine/work/update', '/api/wellness/agent/summary'])(
      'keeps the run bound across approval and an in-flight renewal for %s', async (path) => {
        saveCreds({ cloudUrl, token: boot });
        const { brain } = buildBrain(cfg, { managedByDesktop: true });
        const cloud = brain.cloud!;
        const seen: boolean[] = [];
        vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => {
          seen.push(new Headers(init.headers).get('authorization') === `Bearer ${fresh}`);
          saveCreds({ token: jwt('work', now + 14 * day) });
          return new Response('{}');
        });
        await withoutRunContext(async () => {
          enterRunContext('local', 'work');
          bindRunCloudAccount(cloud.accountBinding!());
          saveCreds({ token: fresh });
          expect((await cloud.request({ path, method: path.includes('/market/') ? 'POST' : 'GET' })).status).toBe(200);
        });
        expect(seen).toEqual([true]);
      });

    it.each([['another account', other], ['a new login', signedInAgain]])(
      'rejects %s both on return and before sending another submission', async (_, token) => {
        saveCreds({ cloudUrl, token: boot });
        const { brain } = buildBrain(cfg, { managedByDesktop: true });
        const cloud = brain.cloud!;
        let calls = 0;
        vi.stubGlobal('fetch', async () => {
          calls++;
          saveCreds({ token });
          return new Response('{}');
        });
        await withoutRunContext(async () => {
          enterRunContext('local', 'work');
          bindRunCloudAccount(cloud.accountBinding!());
          const submit = () => cloud.request({ path: '/api/market/submit', method: 'POST' });
          expect(await submit()).toMatchObject({ status: 403, error: 'account_changed' });
          expect(await submit()).toMatchObject({ status: 403, error: 'account_changed' });
        });
        expect(calls).toBe(1);
      });

    it.each([
      ['logout', { cloudUrl }],
      ['a different account', { cloudUrl, token: other }],
      ['a new login for the same user', { cloudUrl, token: signedInAgain }],
      ['a different server', { cloudUrl: 'https://other.test', token: fresh }],
      ['a new credential without a server', { token: fresh }],
    ] as const)('stops using the old session after %s, even if a renewal appears later', async (_label, next) => {
      saveCreds({ cloudUrl, token: boot });
      const { brain } = buildBrain(cfg, { managedByDesktop: true });
      let calls = 0;
      vi.stubGlobal('fetch', async () => { calls++; return new Response('{}'); });
      writeFileSync(authFile(), JSON.stringify(next));
      await expect(brain.asr!.transcribe({ audio: new Uint8Array([1]), mime: 'audio/wav' })).rejects.toMatchObject({ status: 401 });
      expect(calls).toBe(0);
      expect((await brain.cloud!.request(request)).status).toBe(401);
      expect(currentCloudAccount()).toBe('');
      await expect(brain.amadeus!.list()).rejects.toMatchObject({ status: 401 });
      saveCreds({ cloudUrl, token: fresh });
      expect((await brain.cloud!.request(request)).status).toBe(401);
      await expect(brain.agentFiles!.putFile('local', 'work', 'Notes', { content: 'a', size: 1, isBinary: false, mtimeMs: 1 })).rejects.toMatchObject({ status: 401 });
      expect(calls).toBe(0);
    });

    it('keeps the quota page and an in-flight balance bound to the same login', async () => {
      const { center, editCenter } = await import('../services/superCenter.js');
      const { readBalance } = await import('../services/superQuota.js');
      vi.spyOn(await import('../agents/agentRegistry.js'), 'listAgents').mockResolvedValue([]);
      saveCreds({ cloudUrl, token: boot });
      const { brain } = buildBrain(cfg, { managedByDesktop: true });
      vi.spyOn(runtime, 'deps').mockReturnValue({ brain } as ReturnType<typeof runtime.deps>);
      let calls = 0;
      vi.stubGlobal('fetch', async () => {
        calls++;
        saveCreds({ token: fresh });
        return Response.json({ dailyLimit: 10, dailyRemaining: 5, background: { modelId: null } });
      });
      const page = await center('local');
      expect(calls).toBe(0);
      expect((await readBalance())?.main.daily).toBe(50);
      expect(calls).toBe(1);
      await editCenter(page.scope, { key: 'total', value: 123 });
      expect((await center('local')).total).toBe(123);
      saveCreds({ token: signedInAgain });
      await expect(editCenter(page.scope, { key: 'total', value: 456 })).rejects.toThrow('Account changed');
    });

    it('finishes an active heartbeat exactly once after renewal', async () => {
      const { readHeartbeat, claimHeartbeat, resetHeartbeat } = await import('../services/museHeartbeat.js');
      const { saveSpecialAgentsConfig } = await import('../services/specialAgentsConfig.js');
      saveCreds({ cloudUrl, token: boot });
      const { brain } = buildBrain(cfg, { managedByDesktop: true });
      vi.spyOn(runtime, 'deps').mockReturnValue({ brain: {
        ...brain, models: undefined, llm: { resolveModelAndKey: async () => ({ model: { id: 'model' } }) },
      } } as ReturnType<typeof runtime.deps>);
      const calls: string[] = [];
      vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
        const action = url.pathname.split('/').at(-1)!;
        calls.push(action);
        if (action === 'finish' && new Headers(init.headers).get('authorization') !== `Bearer ${fresh}`) calls.push('wrong login');
        return Response.json({ active: true, binding: 'work', version: 1, minutes: 60, cacheMinutes: 0, cycle: 'work', reason: 'steady' });
      });
      try {
        const { muse } = saveSpecialAgentsConfig({ muse: { enabled: true, modelId: 'model', heartbeatMode: 'cloud', heartbeatMinutes: 60 } });
        await readHeartbeat(muse, true);
        const lease = await claimHeartbeat(muse, 'heartbeat');
        saveCreds({ token: fresh });
        await lease!.finish(true);
        await lease!.finish(true);
        expect(calls).toEqual(['advice', 'start', 'finish']);
      } finally { resetHeartbeat(); }
    });

    it('follows renewals only until an explicit file has supplied a token', async () => {
      const file = join(home, 'Work');
      vi.stubEnv('TANGU_TOKEN', boot);
      vi.stubEnv('TANGU_TOKEN_FILE', file);
      saveCreds({ cloudUrl, token: boot });
      const parse = () => parseConfig(['--cloud-url', cloudUrl]);
      const { brain } = buildBrain(parse(), { managedByDesktop: true });
      const seen: boolean[] = [];
      vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => {
        seen.push(new Headers(init.headers).get('authorization') === `Bearer ${fresh}`);
        return new Response('{}');
      });
      saveCreds({ token: fresh });
      await brain.cloud!.request(request);
      expect(seen).toEqual([true]);
      writeFileSync(file, other);
      expect(currentCloudAccount()).toBe('other');
      const explicit = parse();
      writeFileSync(file, '{');
      expect(currentCloudAccount()).toBe('other');
      buildBrain(explicit, { managedByDesktop: true });
      expect(currentCloudAccount()).toBe('other');
    });

    it('preserves explicit token files, standalone credentials and signed-out desktop capabilities', async () => {
      saveCreds({ cloudUrl, token: fresh });
      const file = join(home, 'Work');
      writeFileSync(file, other);
      buildBrain({ ...cfg, tokenFile: file }, { managedByDesktop: true });
      expect(currentCloudAccount()).toBe('other');
      buildBrain(cfg);
      writeFileSync(authFile(), '{}');
      expect(currentCloudAccount()).toBe('work');
      const { brain } = buildBrain({ ...cfg, token: '' }, { managedByDesktop: true });
      expect(brain.inbox).toBeUndefined();
      expect(brain.git).toBeUndefined();
      expect(brain.github).toBeUndefined();
    });
  });

  it('P-18 rejects managed online library credentials after logout, account change, host change or a failed read', () => {
    const cloudUrl = 'https://cloud.test';
    const makeToken = (userId: string) => `fixture.${Buffer.from(JSON.stringify({ userId })).toString('base64url')}.unsigned`;
    const boot = makeToken('test');
    const current = managedAmadeusCredential(cloudUrl, boot);
    for (const stored of [
      { cloudUrl, token: makeToken('another-account') },
      { cloudUrl: 'https://other.test', token: boot },
      { cloudUrl },
    ]) {
      writeFileSync(authFile(), JSON.stringify(stored));
      expect(Boolean(current())).toBe(false);
    }
    writeFileSync(authFile(), '{');
    expect(Boolean(current())).toBe(false);
  });

  it('review 4: distinguishes unreadable credentials from confirmed logout and account change', () => {
    const cloudUrl = 'https://cloud.test';
    const makeToken = (userId: string) => `fixture.${Buffer.from(JSON.stringify({ userId })).toString('base64url')}.unsigned`;
    const boot = makeToken('test');
    const current = managedAmadeusCredential(cloudUrl, boot);
    expect(current.accountNamespace()).toBeUndefined();
    for (const raw of ['{', JSON.stringify({ cloudUrl, token: 'invalid' })]) {
      writeFileSync(authFile(), raw);
      expect(current.accountNamespace()).toBeUndefined();
    }
    writeFileSync(authFile(), JSON.stringify({ cloudUrl }));
    expect(current.accountNamespace()).toBeNull();
    writeFileSync(authFile(), JSON.stringify({ cloudUrl, token: boot }));
    const original = current.accountNamespace();
    expect(original).toMatch(/^[a-f0-9]{64}$/);
    writeFileSync(authFile(), JSON.stringify({ cloudUrl, token: makeToken('another-account') }));
    const changed = current.accountNamespace();
    expect(changed).toMatch(/^[a-f0-9]{64}$/);
    expect(changed).not.toBe(original);
    expect(Boolean(current())).toBe(false);
  });
});
