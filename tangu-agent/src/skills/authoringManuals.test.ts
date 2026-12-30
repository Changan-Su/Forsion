import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchPublic, type FetchedPage } from '../core/util/publicHttp.js';
import { readAuthoringManuals, refreshAuthoringManuals, type AuthoringManuals } from './authoringManuals.js';

vi.mock('../core/util/publicHttp.js', async original => ({
  ...await original<typeof import('../core/util/publicHttp.js')>(),
  fetchPublic: vi.fn(),
}));

const request = vi.mocked(fetchPublic);
const guide = 'forsion-plugin/guide.md';
const reference = 'forsion-plugin/references/builtin-ui.md';
const pack = (text = 'Guide'): AuthoringManuals => ({
  schema: 1, edition: 'v2-15-19', minClient: '2.15.19', maxClient: '2.16.0',
  files: { [guide]: text, [reference]: 'Read only', 'docs/customization/plugin-development.en.md': 'Developer manual' },
});
const etag = (body: Buffer) => `"${createHash('sha256').update(body).digest('hex')}"`;
const saved = (body: string, confirmed: unknown) => {
  const hash = etag(Buffer.from(body));
  const checksum = createHash('sha256').update(JSON.stringify([hash, confirmed])).digest('hex');
  return { body, etag: hash, confirmed, checksum };
};
function response(value: unknown, status = 200, headers: FetchedPage['headers'] = {}): FetchedPage {
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value, null, 1));
  const body = Readable.from([buf]);
  return {
    status, statusText: '', headers: { 'content-type': 'application/json; charset=utf-8', etag: etag(buf), ...headers },
    body, raw: { complete: true, destroyed: false } as FetchedPage['raw'],
    destroy: () => { body.destroy(); }, finalUrl: new URL('https://forsion.net/api/website/docs/manuals'),
  };
}

let home: string;
const cache = () => join(home, 'authoring-manuals');
const first = () => join(cache(), '2.15.19--2.16.0.json');
const client = (tag: string) => vi.stubEnv('TANGU_HOST_CLIENT', tag);
const advance = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);

beforeEach(async () => {
  home = await fs.mkdtemp(join(tmpdir(), 'manuals-'));
  vi.stubEnv('TANGU_HOME', home);
  client('desktop/2.15.19');
  request.mockReset();
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true });
});

describe('authoring manuals cache', () => {
  it('only refresh contacts the fixed public endpoint, coalesces work and never installs a skill', async () => {
    expect(await readAuthoringManuals()).toBeNull();
    expect(request).not.toHaveBeenCalled();
    const skill = join(home, 'skills', 'forsion-plugin');
    await fs.mkdir(skill, { recursive: true });
    await fs.writeFile(join(skill, 'SKILL.md'), 'User content');
    const page = response(pack());
    request.mockResolvedValueOnce(page);
    await Promise.all([refreshAuthoringManuals(), refreshAuthoringManuals()]);
    await refreshAuthoringManuals();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('https://forsion.net/api/website/docs/manuals?client=2.15.19', {
      method: 'GET', headers: { Accept: 'application/json' }, signal: expect.any(AbortSignal), maxRedirects: 0,
    });
    expect(await fs.readdir(cache())).toEqual(['2.15.19--2.16.0.json']);
    const raw = await fs.readFile(first(), 'utf8');
    expect(JSON.parse(raw)).toEqual(saved(JSON.stringify(pack(), null, 1), { '2.15.19': 1 }));
    expect(await fs.readFile(join(skill, 'SKILL.md'), 'utf8')).toBe('User content');
    const [a, b] = await Promise.all([readAuthoringManuals(), readAuthoringManuals()]);
    expect(a).toEqual(pack());
    a!.files[guide] = 'Temporary';
    expect(b).toEqual(pack());
    expect(await readAuthoringManuals()).toEqual(pack());
    advance(30);
    request.mockResolvedValueOnce(response({}, 304, { etag: page.headers.etag }));
    await refreshAuthoringManuals();
    expect(request.mock.calls[1]?.[1]?.headers?.['If-None-Match']).toBe(page.headers.etag);
    expect(await fs.readFile(first(), 'utf8')).toBe(raw);
  });

  it('shares the latest revision across patches and picks the highest matching lower bound', async () => {
    request.mockResolvedValueOnce(response(pack()));
    await refreshAuthoringManuals();
    client('desktop/2.15.20');
    expect(await readAuthoringManuals()).toEqual(pack());
    request.mockResolvedValueOnce(response(pack('Revised')));
    await refreshAuthoringManuals();
    client('desktop/2.15.19');
    expect(await readAuthoringManuals()).toEqual(pack('Revised'));
    client('mobile/2.15.20+build.3');
    const next = { ...pack('Newer'), edition: 'v2-15-20', minClient: '2.15.20+build.2', maxClient: '2.15.21' };
    request.mockResolvedValueOnce(response(next));
    await refreshAuthoringManuals();
    expect(request.mock.calls[2]?.[0]).toBe('https://forsion.net/api/website/docs/manuals?client=2.15.20%2Bbuild.3');
    expect(await readAuthoringManuals()).toEqual(next);
    client('desktop/2.15.20+build.2');
    expect(await readAuthoringManuals()).toEqual(next);
    for (const version of ['2.15.20+build.1', '2.15.21']) {
      client(`desktop/${version}`);
      expect(await readAuthoringManuals()).toEqual(pack('Revised'));
    }
    client('desktop/2.16.0');
    expect(await readAuthoringManuals()).toBeNull();
    request.mockResolvedValueOnce(response(pack('Out of range')));
    await refreshAuthoringManuals();
    expect(request.mock.calls[3]?.[1]?.headers?.['If-None-Match']).toBeUndefined();
    expect(await readAuthoringManuals()).toBeNull();
    client('desktop/2.15.19');
    expect(await readAuthoringManuals()).toEqual(pack('Revised'));
  });

  it('remembers which range the website selected for each client through rollbacks and 304 responses', async () => {
    const wide = { ...pack(), edition: 'previous', minClient: '2.15.18' };
    const release = pack('New version');
    const rolledBack = { ...wide, files: pack('Rollback with corrections').files };
    for (const selected of [wide, release, rolledBack]) {
      request.mockResolvedValueOnce(response(selected));
      await refreshAuthoringManuals();
      expect(await readAuthoringManuals()).toEqual(selected);
      advance(30);
    }
    const digest = response(rolledBack).headers.etag;
    request.mockResolvedValueOnce(response({}, 304, { etag: digest }));
    await refreshAuthoringManuals();
    expect(request.mock.calls[3]?.[1]?.headers?.['If-None-Match']).toBe(digest);
    expect(await readAuthoringManuals()).toEqual(rolledBack);
    client('desktop/2.15.20');
    expect(await readAuthoringManuals()).toEqual(release);
    request.mockResolvedValueOnce(response({}, 304, { etag: response(release).headers.etag }));
    await refreshAuthoringManuals();
    client('desktop/2.15.19+build.0');
    expect(await readAuthoringManuals()).toEqual(rolledBack);
    advance(30);
    request.mockResolvedValueOnce(response(release));
    await refreshAuthoringManuals();
    expect(await readAuthoringManuals()).toEqual(release);
  });

  it('does not resurrect a withdrawn edition after a valid-looking change to the rollback sequence', async () => {
    const wide = { ...pack('Previous'), minClient: '2.15.18' };
    for (const selected of [wide, pack('Withdrawn'), wide]) {
      request.mockResolvedValueOnce(response(selected));
      await refreshAuthoringManuals();
      advance(30);
    }
    const file = join(cache(), '2.15.18--2.16.0.json');
    const state = JSON.parse(await fs.readFile(file, 'utf8'));
    expect(state.confirmed['2.15.19']).toBe(3);
    state.confirmed['2.15.19'] = 1;
    const damaged = JSON.stringify(state);
    await fs.writeFile(file, damaged);
    expect(await readAuthoringManuals()).toBeNull();
    await refreshAuthoringManuals();
    expect(request).toHaveBeenCalledTimes(3);
    expect(await fs.readFile(file, 'utf8')).toBe(damaged);
  });

  it('keeps failed responses out of the cache and retries later without dropping the last good copy', async () => {
    request.mockResolvedValueOnce(response(pack()));
    await refreshAuthoringManuals();
    const original = await fs.readFile(first(), 'utf8');
    advance(30);
    request.mockRejectedValueOnce(new Error('Offline'));
    await refreshAuthoringManuals();
    await refreshAuthoringManuals();
    expect(request).toHaveBeenCalledTimes(2);
    const invalid = [
      response(pack(), 302), response(pack(), 503), response(pack(), 200, { 'content-type': 'text/html' }),
      response(pack(), 200, { etag: undefined }), response(pack('changed'), 200, { etag: response(pack()).headers.etag }),
      response(Buffer.from([0xff, 0xff])), response(Buffer.alloc(8 * 1024 * 1024 + 1)), response(pack('字'.repeat(350_000))),
      response({ ...pack(), schema: 2 }), response({ ...pack(), edition: 'V2' }),
      response({ ...pack(), minClient: '2.15.019' }), response({ ...pack(), maxClient: '2.15.19' }),
      response({ ...pack(), files: { [guide]: 'Incomplete' } }), response(pack('---\nname: no\n---\n')), response(pack('---\rname: no\r---\r')),
      response(pack('  ')), response({ ...pack(), files: { ...pack().files, ...Object.fromEntries(Array.from({ length: 254 }, (_, i) => [`docs/x-${i}.md`, 'x'])) } }),
      ...['guide.md', 'other/../x.md', 'other/skill.md', 'other/skill.en.md', 'other/SKILL.md', 'a/b/c/d/e/f.md', 'a/script.js', 'a/x--y.md',
        'a/' + 'a'.repeat(160) + '.md'].map(name => response({ ...pack(), files: { ...pack().files, [name]: 'x' } })),
    ];
    for (const page of invalid) {
      advance(5);
      request.mockResolvedValueOnce(page);
      await refreshAuthoringManuals();
      expect(await fs.readFile(first(), 'utf8')).toBe(original);
    }
    expect(request).toHaveBeenCalledTimes(invalid.length + 2);
    expect(await readAuthoringManuals()).toEqual(pack());
  });

  it('does not treat a damaged cache or an unexpected file revision as an empty slot', async () => {
    request.mockResolvedValueOnce(response(pack()));
    await refreshAuthoringManuals();
    advance(30);
    const prior = JSON.parse(await fs.readFile(first(), 'utf8'));
    const damaged = JSON.stringify({ ...prior, body: JSON.stringify(pack('tampered')) });
    request.mockImplementationOnce(async () => {
      await fs.writeFile(first(), damaged);
      return response(pack('late'));
    });
    await refreshAuthoringManuals();
    expect(await readAuthoringManuals()).toBeNull();
    advance(30);
    request.mockResolvedValueOnce(response(pack('fresh')));
    await refreshAuthoringManuals();
    expect(await fs.readFile(first(), 'utf8')).toBe(damaged);
    expect(await readAuthoringManuals()).toBeNull();
  });

  it('leaves unverifiable ranges and invalid confirmation records untouched', async () => {
    await fs.mkdir(cache());
    for (const [bundle, confirmed] of [
      [{ ...pack(), minClient: '2.15.18' }, {}], [pack(), { '2.16.0': 1 }], [pack(), { '2.15.19': -1 }],
    ]) {
      const body = JSON.stringify(bundle);
      const raw = JSON.stringify(saved(body, confirmed));
      await fs.writeFile(first(), raw);
      expect(await readAuthoringManuals()).toBeNull();
      await refreshAuthoringManuals();
      expect(await fs.readFile(first(), 'utf8')).toBe(raw);
      advance(30);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it('discards a response after switching clients and respects newly created overlapping ranges', async () => {
    request.mockImplementationOnce(async () => {
      client('mobile/2.16.0');
      return response(pack());
    });
    await refreshAuthoringManuals();
    expect(await fs.readdir(home)).toEqual([]);
    client('desktop/2.15.19');
    advance(30);
    request.mockImplementationOnce(async () => {
      await fs.mkdir(cache());
      const body = JSON.stringify(pack('Published elsewhere'));
      await fs.writeFile(first(), JSON.stringify(saved(body, {})));
      return response({ ...pack('Delayed'), minClient: '2.15.18' });
    });
    await refreshAuthoringManuals();
    expect(await fs.readdir(cache())).toEqual(['2.15.19--2.16.0.json']);
    expect(await readAuthoringManuals()).toEqual(pack('Published elsewhere'));
  });

  it('rejects unknown host versions without making a request or borrowing another edition', async () => {
    for (const tag of ['', 'web/2.15.19', 'desktop/latest', 'desktop/2.15.19-beta.1', 'desktop/02.15.19',
      'desktop/2.15.19+build.02', 'mobile/1.2.1000000000', 'desktop/2.15.19&x=1']) {
      client(tag);
      await refreshAuthoringManuals();
      expect(await readAuthoringManuals()).toBeNull();
    }
    expect(request).not.toHaveBeenCalled();
    expect(await fs.readdir(home)).toEqual([]);
  });

  it('bounds a stalled request and keeps the local read independent of the network', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let dispatched!: () => void;
    const sent = new Promise<void>(resolve => { dispatched = resolve; });
    request.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new Error('Timed out')), { once: true });
      dispatched();
    }));
    const pending = refreshAuthoringManuals();
    await sent;
    expect(await readAuthoringManuals()).toBeNull();
    await vi.advanceTimersByTimeAsync(10_001);
    await pending;
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(await fs.readdir(home)).toEqual([]);
  });
});
