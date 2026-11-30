import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { authFile } from '../core/tanguHome.js';
import { loadCreds, managedAmadeusCredential, saveCreds, saveModel } from './credStore.js';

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
