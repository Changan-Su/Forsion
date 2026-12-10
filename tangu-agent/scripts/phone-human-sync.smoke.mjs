// After npm run build: two real standalone engines on a disposable loopback cloud, no model or user account.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = await mkdtemp(join(tmpdir(), 'forsion-phone-sync-'));
const account = 'disposable-test-account';
const cloudToken = `fixture.${Buffer.from(JSON.stringify({ userId: account })).toString('base64url')}.synthetic`;
const engines = [];
const rows = new Map();
let seq = 0;
const sha = (text) => createHash('sha256').update(text).digest('hex');
const publish = (slug, relPath, content) => {
  const file = { relPath, content, seq: ++seq, hash: sha(content), size: Buffer.byteLength(content), mtimeMs: Date.now(), isBinary: false };
  const slot = rows.get(slug) ?? new Map();
  slot.set(relPath, file);
  rows.set(slug, slot);
  return file;
};
const human = (name) => rows.get('__human__')?.get(name);

const cloud = createServer(async (req, res) => {
  const reply = (value, code = 200) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
  if (req.headers.authorization !== `Bearer ${cloudToken}`) return reply({ detail: 'bad fixture token' }, 401);
  const path = req.url.split('?')[0];
  if (path === '/api/remotesync/sync/policy') return reply({ penzorMinIntervalSeconds: 60 });
  if (path === '/api/brain/agents/manifest') {
    return reply({
      paths: ['human-folder'], legacy: [],
      agents: [...rows].map(([slug, files]) => ({
        slug, files: [...files.values()].map(({ content, ...entry }) => entry),
      })),
    });
  }
  if (!path.startsWith('/api/brain/agents/file/')) return reply({ detail: 'no such fixture route' }, 404);
  let body = '';
  for await (const chunk of req) body += chunk;
  const { slug, relPath, content, baseSeq } = JSON.parse(body);
  const current = rows.get(slug)?.get(relPath);
  if (path.endsWith('/get')) return reply(current ?? { notFound: true });
  if (!path.endsWith('/put')) return reply({ detail: 'unexpected fixture write' }, 400);
  if ((current?.seq ?? 0) !== baseSeq) return reply({ ...current, code: 'CONFLICT' }, 409);
  return reply(publish(slug, relPath, content));
});
cloud.listen(0, '127.0.0.1');
await once(cloud, 'listening');
const cloudUrl = `http://127.0.0.1:${cloud.address().port}`;

async function start(name, phone, setting) {
  const home = join(root, name);
  await mkdir(join(home, 'agents'), { recursive: true });
  if (!phone) {
    const scope = sha(JSON.stringify([cloudUrl, account]));
    await writeFile(join(home, 'agents', '.cloudsync-default.json'), JSON.stringify({ accounts: { [scope]: { enabled: true } } }));
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:TANGU_|FORSION_|DATABASE_URL$)/i.test(key)));
  const token = `fixture-local-${name}`;
  const child = fork(fileURLToPath(new URL('../dist/standalone/main.js', import.meta.url)), [], {
    cwd: home, stdio: ['pipe', 'pipe', 'pipe', 'ipc'], env: {
      ...env, TANGU_HOME: home, FORSION_HOME: home, TANGU_PHONE: phone ? '1' : '0',
      TANGU_PHONE_HUMAN_SYNC: setting, TANGU_TOKEN: cloudToken, TANGU_LOCAL_TOKEN: token,
      TANGU_CLOUD_URL: cloudUrl, TANGU_DATA_DIR: join(home, 'db'), TANGU_DATABASE_URL: '',
      TANGU_PORT: '0', TANGU_HOST: '127.0.0.1', TANGU_SANDBOX: 'none',
      FORSION_HOST_STDIN: '1', TANGU_PHONE_SYNC_SAFE_SHUTDOWN: phone ? '1' : '0',
    },
  });
  engines.push(child);
  let log = '';
  child.stdout.on('data', (data) => { log += data; });
  child.stderr.on('data', (data) => { log += data; });
  const { promise, resolve, reject } = Promise.withResolvers();
  const timeout = setTimeout(() => reject(new Error(`Engine did not start: ${name}\n${log}`)), 30_000);
  child.once('exit', (code) => reject(new Error(`Engine exited: ${name} ${code}\n${log}`)));
  child.once('error', reject);
  child.on('message', (message) => { if (message?.type === 'tangu:ready') resolve(message.port); });
  const port = await promise.finally(() => clearTimeout(timeout));
  const request = (path, method = 'GET', body, credential = token) => fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000),
  });
  const shutdown = async () => {
    const finished = once(child, 'exit', { signal: AbortSignal.timeout(6000) });
    child.stdin.write('{"shutdown":true}\n');
    const [code] = await finished;
    assert.equal(code, 0);
  };
  return { request, file: (name) => join(home, 'human', name), shutdown };
}

async function until(check, label) {
  const end = performance.now() + 15_000;
  do {
    if (await check()) return;
    await delay(50);
  } while (performance.now() < end);
  throw new Error(label);
}
const text = (path) => readFile(path, 'utf8').catch((error) => {
  if (error.code === 'ENOENT') return '';
  throw error;
});

try {
  publish('__human__', 'AGENT.md', 'Requirements from the account.\n');
  publish('__human__', 'SOUL.md', '# Portrait\n\nPrefers metric units.\n');
  const phone = await start('phone', true, '1');
  const desktop = await start('desktop', false, '0');
  await until(async () => (await text(phone.file('AGENT.md'))).includes('Requirements'), 'Phone startup did not pull account requirements');
  const settingPath = '/agent/phone/human-sync';
  assert.equal((await desktop.request(settingPath, 'PUT', { on: false })).status, 404);
  assert.equal((await phone.request(settingPath, 'PUT', { on: false }, cloudToken)).status, 401);
  assert.equal((await phone.request(settingPath, 'PUT', { on: false })).status, 204);
  const before = human('SOUL.md').seq;
  // Emulate a local human file edit by the phone. This smoke does not call a language model.
  await writeFile(phone.file('SOUL.md'), '# Portrait\n\nPrefers metric units.\n\nUses Monday calendars.\n');
  assert.equal((await phone.request('/agent/sync', 'POST')).status, 200);
  assert.equal(human('SOUL.md').seq, before);
  assert.equal((await phone.request(settingPath, 'PUT', { on: true })).status, 204);
  await until(() => human('SOUL.md').content.includes('Monday calendars'), 'Phone did not push the saved edit');
  assert.equal((await desktop.request('/agent/sync', 'POST')).status, 200);
  assert.match(await text(desktop.file('SOUL.md')), /Monday calendars/);
  const offAtStartup = await start('phone-off', true, '0');
  assert.equal((await offAtStartup.request('/agent/sync', 'POST')).status, 200);
  assert.doesNotMatch(await text(offAtStartup.file('AGENT.md')), /Requirements from the account/);
  await writeFile(phone.file('AGENT.md'), 'Flush these requirements during shutdown.\n');
  await phone.shutdown();
  assert.match(human('AGENT.md').content, /during shutdown/);
  console.log('PASS standalone phone readiness, authenticated off/on, desktop pull, off at startup, and shutdown flush');
} finally {
  await Promise.all(engines.map(async (child) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }));
  await new Promise((resolve) => cloud.close(resolve));
  await rm(root, { recursive: true, force: true });
}
