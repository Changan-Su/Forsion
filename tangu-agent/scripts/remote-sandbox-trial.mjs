#!/usr/bin/env node
/**
 * Measures an E2B-compatible sandbox service before trusting it with real work: cold start, whether "offline" is really
 * offline, installing packages, files, output limits, pause and resume, how long a sandbox may live, and what it cost.
 *
 *   npm run build
 *   node scripts/remote-sandbox-trial.mjs --api-url https://api.<…> --domain <…> --template <…> [--out <dir>]
 *   node scripts/remote-sandbox-trial.mjs --fake        # against the local stand-in, no account needed
 *
 * The key is read from REMOTE_SANDBOX_API_KEY, from --env-file (same variable), or asked for without echo. Texts are
 * searched for it before they are written to the report. Every sandbox is created with a lifetime, removed at the end
 * and after Ctrl-C, and the service is then asked whether any is left.
 * Unless --no-sdk is given, the official SDK (installed into a temporary folder) runs the basics too. When it works and
 * this repository's client does not, look for the fault here first; when both fail, look at the service.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
if (flag('help')) { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^.*\/\*\*/s, '')); process.exit(0); }

async function askHidden(question) {
  if (!process.stdin.isTTY) throw new Error('No key: set REMOTE_SANDBOX_API_KEY, pass --env-file, or run in a terminal');
  process.stdout.write(question);
  process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
  let value = '';
  await new Promise((resolve, reject) => {
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') { process.stdin.off('data', onData); return resolve(); }
        if (c === '\u0003') { process.stdin.setRawMode(false); return reject(new Error('Cancelled')); }
        value = c === '\u007f' ? value.slice(0, -1) : value + c;
      }
    };
    process.stdin.on('data', onData);
  });
  process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n');
  return value.trim();
}

let fake = null;
let connection;
if (flag('fake')) {
  const { startFakeE2b } = await import('./lib/fake-e2b.mjs');
  fake = await startFakeE2b({ behaviour: { pip: async (_c, _b, dir) => { mkdirSync(path.join(dir, 'a/packages/tqdm'), { recursive: true }); writeFileSync(path.join(dir, 'a/packages/tqdm/__init__.py'), '__version__="0"\n'); return { stdout: 'ok', stderr: '', exitCode: 0 }; } } });
  connection = { apiUrl: fake.apiUrl, sandboxUrl: fake.sandboxUrl, domain: fake.domain, apiKey: fake.apiKey };
} else {
  let apiKey = process.env.REMOTE_SANDBOX_API_KEY;
  delete process.env.REMOTE_SANDBOX_API_KEY; // npm and the SDK run in or under this process
  const envFile = option('env-file');
  if (!apiKey && envFile && existsSync(envFile)) apiKey = /^\s*REMOTE_SANDBOX_API_KEY\s*=\s*["']?([^"'\r\n]+)/m.exec(readFileSync(envFile, 'utf8'))?.[1]?.trim();
  if (!option('api-url') || !option('domain')) { console.error('--api-url and --domain are required (or --fake)'); process.exit(2); }
  apiKey ||= await askHidden('API key (not shown): ');
  connection = { apiUrl: option('api-url'), domain: option('domain'), apiKey };
}
const template = option('template', 'code-interpreter-v1');
const scratch = mkdtempSync(path.join(tmpdir(), 'sandbox-trial-'));
process.env.AGENT_SANDBOX_PKG_DIR = path.join(scratch, 'pkgs');
process.env.AGENT_SANDBOX_SESSION_DIR = path.join(scratch, 'sessions');
if (option('pip-index')) process.env.AGENT_SANDBOX_PIP_INDEX_URL = option('pip-index');

const { E2bClient } = await import(pathToFileURL(path.join(root, 'dist/sandbox/e2bClient.js')));
const { RemoteBackend, NETWORK_TARGETS, shutdownRemoteSandboxes } = await import(pathToFileURL(path.join(root, 'dist/sandbox/remoteBackend.js')));
const { AGENT_FILE, agentCommand, parseAgentReply, PREPARE_COMMAND, REMOTE_AGENT } = await import(pathToFileURL(path.join(root, 'dist/sandbox/remoteSandboxAgent.js')));

const client = new E2bClient(connection);
const alive = new Map(); // id → created at
let aliveMs = 0;
const metadata = { app: 'tangu-trial', trial: String(Date.now()) };
const create = async (allowInternet = false, timeoutSec = 300) => { const from = Date.now(); const box = await client.create({ template, timeoutSec, allowInternet, metadata }); alive.set(box.id, from); return box; };
const remove = async (box) => { await client.kill(box.id); aliveMs += Date.now() - (alive.get(box.id) ?? Date.now()); alive.delete(box.id); };
/** Returns what may still be running, in words, or ''. */
async function cleanUp() {
  await Promise.race([shutdownRemoteSandboxes(), new Promise((resolve) => setTimeout(resolve, 60_000))]);
  await Promise.allSettled([...alive.keys()].map((id) => client.kill(id)));
  let left = '';
  try {
    // Also finds one whose creation was cut off, so that its id never got here.
    for (const box of await client.list(metadata)) await client.kill(box.id);
    const still = (await client.list(metadata)).filter((box) => box.state !== 'killed').map((box) => box.id);
    if (still.length) left = `still running: ${still.join(', ')}`;
  } catch (error) { left = `could not ask the service what is left (${String(error?.message || error).split(connection.apiKey).join('[key]')})`; }
  rmSync(scratch, { recursive: true, force: true });
  await fake?.stop();
  return left;
}
let cleaning = null;
const cleanUpOnce = () => (cleaning ??= cleanUp());
process.on('SIGINT', () => { void cleanUpOnce().then((left) => { if (left) console.error(`Check the console of the service: ${left}`); process.exit(130); }); });

const rows = [];
const clean = (value) => JSON.parse(JSON.stringify(value ?? null).split(connection.apiKey).join('[key]'));
async function check(id, title, work) {
  const from = Date.now();
  let row;
  try { const r = await work(); row = { id, title, result: r.result ?? 'pass', detail: r.detail ?? '', data: r.data }; }
  catch (error) { row = { id, title, result: 'fail', detail: String(error?.message || error).slice(0, 500) }; }
  row.ms = Date.now() - from;
  rows.push(clean(row));
  console.log(`${{ pass: '✓', fail: '✗', note: '·' }[row.result]} ${title} (${(row.ms / 1000).toFixed(1)}s)${row.detail ? ` — ${rows.at(-1).detail}` : ''}`);
  return row;
}
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const ready = async (box) => { const r = await box.run(PREPARE_COMMAND, { user: 'root', timeoutMs: 30_000 }); if (r.exitCode) throw new Error(`prepare: ${r.stderr}`); await box.write(AGENT_FILE, REMOTE_AGENT); };
const ask = async (box, ...rest) => { const r = await box.run(agentCommand(...rest), { timeoutMs: 40_000 }); const reply = parseAgentReply(r.stdout); if (!reply) throw new Error(`no answer (exit ${r.exitCode}): ${r.stderr.slice(-300)}`); return reply; };

let size = {};
let main = null;
try {
  await check('cold', 'Cold start: create and run one command, 5 times', async () => {
    const samples = [];
    for (let i = 0; i < 5; i++) {
      const from = Date.now();
      const box = await create();
      const created = Date.now() - from;
      const r = await box.run('echo ready', { timeoutMs: 30_000 });
      if (r.stdout.trim() !== 'ready') throw new Error(`unexpected output ${JSON.stringify(r.stdout)}`);
      samples.push({ createMs: created, firstCommandMs: Date.now() - from - created });
      if (i < 4) await remove(box); else main = box;
    }
    return { detail: `create median ${median(samples.map((s) => s.createMs))} ms, first command median ${median(samples.map((s) => s.firstCommandMs))} ms`, data: samples };
  });
  if (!main) throw new Error('No sandbox could be created; the remaining checks were not run');

  await check('machine', 'What the template provides', async () => {
    await ready(main);
    const info = await client.info(main.id);
    const about = await ask(main, 'describe', 'docx', 'openpyxl', 'xlsxwriter', 'pptx', 'reportlab', 'pypdf', 'pdfplumber', 'pandas', 'numpy', 'matplotlib', 'PIL');
    size = { vcpu: info?.cpuCount ?? about.cpus, memoryMB: info?.memoryMB ?? about.memoryMB };
    return { result: about.missing.length ? 'note' : 'pass', data: { info, about }, detail: `${size.vcpu} vCPU / ${size.memoryMB} MB, Python ${about.python}, node ${about.node ? 'yes' : 'no'}, ${about.missing.length ? `missing: ${about.missing.join(', ')}` : 'all expected libraries present'}` };
  });
  await check('environment', 'No cloud credentials in the sandbox environment', async () => {
    const r = await main.run("env | cut -d= -f1 | sort | tr '\\n' ' '", { timeoutMs: 20_000 });
    const names = r.stdout.trim().split(/\s+/);
    const suspicious = names.filter((name) => /SECRET|TOKEN|ACCESS_KEY|CREDENTIAL|PASSWORD/i.test(name));
    if (suspicious.length) throw new Error(`variables that look like credentials: ${suspicious.join(', ')} (values not recorded)`);
    return { data: names };
  });

  await check('access', 'The sandbox address refuses requests without its token', async () => {
    const res = await fetch(`${main.base}/files?path=/etc/hostname&username=user`, { headers: { 'E2b-Sandbox-Id': main.id, 'E2b-Sandbox-Port': '49983' }, signal: AbortSignal.timeout(20_000) });
    await res.body?.cancel();
    if (![401, 403].includes(res.status)) throw new Error(`answered HTTP ${res.status}: whoever knows the address may be able to read files and run commands`);
    return {};
  });

  await check('offline-flag', 'Offline when created offline', async () => {
    const { reached } = await ask(main, 'probe', ...NETWORK_TARGETS);
    if (reached.length) throw new Error(`still reached ${reached.join(', ')}`);
    return {};
  });
  await check('offline-update', 'Offline after changing the network of a running sandbox', async () => {
    const box = await create(true);
    try {
      await ready(box);
      const before = (await ask(box, 'probe', ...NETWORK_TARGETS)).reached;
      if (!before.length) return { result: 'fail', detail: 'a sandbox with internet access reached nothing either, so the offline checks prove nothing' };
      await client.denyInternet(box.id);
      const after = (await ask(box, 'probe', ...NETWORK_TARGETS)).reached;
      if (after.length) throw new Error(`still reached ${after.join(', ')}`);
      return { detail: `reached ${before.length} addresses before, none after`, data: { before } };
    } finally { await remove(box); }
  });
  await check('metadata-service', 'Cloud metadata address not reachable', async () => {
    if (fake) return { result: 'note', detail: 'skipped with --fake' };
    const { reached } = await ask(main, 'probe', '100.100.100.200:80', '169.254.169.254:80');
    if (reached.length) throw new Error(`reached ${reached.join(', ')}`);
    return {};
  });
  await check('dns', 'DNS lookups while offline', async () => {
    const r = await main.run("python3 -c \"import socket;print(socket.gethostbyname('www.aliyun.com'))\"", { timeoutMs: 20_000 });
    return r.exitCode === 0 ? { result: 'note', detail: 'names still resolve; a slow data channel through DNS cannot be ruled out' } : { detail: 'names do not resolve' };
  });

  await check('files', 'Files both ways, unchanged', async () => {
    const data = [];
    for (const bytes of [1_000, 1_000_000, 5_000_000, 20_000_000]) {
      const content = Buffer.alloc(bytes, 'forsion沙箱\u0000');
      let from = Date.now(); await main.write(`/workspace/t 文件${bytes}.bin`, content); const up = Date.now() - from;
      from = Date.now(); const back = await main.read(`/workspace/t 文件${bytes}.bin`, { maxBytes: bytes + 1 }); const down = Date.now() - from;
      if (!back.equals(content)) throw new Error(`${bytes} bytes came back different`);
      data.push({ bytes, upMs: up, downMs: down });
    }
    return { data, detail: data.map((d) => `${d.bytes / 1e6} MB ↑${d.upMs} ↓${d.downMs} ms`).join(', ') };
  });
  await check('output', 'Large output is cut at the limit and the command still succeeds', async () => {
    const r = await main.run("python3 -c \"print('x'*5_000_000)\"", { timeoutMs: 60_000, maxOutputBytes: 1_000_000 });
    if (r.stdout.length !== 1_000_000 || !r.truncated || r.exitCode !== 0) throw new Error(`got ${r.stdout.length} bytes, exit ${r.exitCode}`);
    return {};
  });
  await check('silent', 'A command that prints nothing for 40 seconds', async () => {
    if (fake) return { result: 'note', detail: 'skipped with --fake' };
    const r = await main.run('sleep 40; echo done', { timeoutMs: 70_000 });
    if (r.stdout.trim() !== 'done') throw new Error('output missing');
    return {};
  });
  await check('list', 'Finding sandboxes by metadata', async () => {
    const found = await client.list(metadata);
    if (!found.some((s) => s.id === main.id)) throw new Error('not listed; sandboxes left by a crash will only end by their lifetime');
    return { detail: `${found.length} found` };
  });
  await check('pause', 'Pause and resume: how long, and whether processes survive', async () => {
    await main.run('mkdir -p /tmp/p; (while true; do date +%s%N > /tmp/p/tick; sleep 0.2; done) >/dev/null 2>&1 & echo $! > /tmp/p/pid', { timeoutMs: 20_000 });
    let from = Date.now(); await client.pause(main.id); const pauseMs = Date.now() - from;
    from = Date.now(); const again = await client.connect(main.id, 300); const r = await again.run('kill -0 $(cat /tmp/p/pid) && echo alive', { timeoutMs: 30_000 }); const resumeMs = Date.now() - from;
    main = again;
    return { result: r.stdout.includes('alive') ? 'pass' : 'note', detail: `pause ${pauseMs} ms, resume and first command ${resumeMs} ms, processes ${r.stdout.includes('alive') ? 'kept' : 'not kept'}` };
  });
  await check('lifetime', 'Ends by itself when its lifetime is over', async () => {
    const box = await create(false, fake ? 2 : 20);
    await new Promise((resolve) => setTimeout(resolve, fake ? 2_300 : 28_000));
    const info = await client.info(box.id);
    if (info && info.state !== 'killed') { await remove(box); throw new Error(`still ${info.state ?? 'there'} after its lifetime; a crash would keep costing money`); }
    aliveMs += fake ? 2_000 : 20_000; alive.delete(box.id);
    return {};
  });
  await check('longest', 'Longest lifetime the service accepts', async () => {
    const accepted = [];
    let refused = '';
    try {
      for (const hours of [1, 6, 24, 72]) { try { await client.extend(main.id, hours * 3600); accepted.push(hours); } catch (error) { refused = `; ${hours} h refused: ${error.message}`; break; } }
    } finally { await client.extend(main.id, 300).catch(async () => { await remove(main); main = null; }); } // never leave it with days to live
    return { result: 'note', detail: `accepted ${accepted.map((h) => `${h} h`).join(', ') || 'none'}${refused} (accepting is not proof it runs that long)` };
  });

  // The path run_python really takes, including the offline check, file sync, stop and package install.
  // Internet is allowed here so that the remaining checks run in any case; the code is harmless and the offline checks above have their own result.
  const backend = new RemoteBackend({ ...connection, template, allowInternet: true, maxConcurrent: 3, execTimeoutSec: 60, idleSec: 60, maxVcpu: 64, maxMemoryMB: 262_144 });
  const workspace = path.join(scratch, 'workspace'); mkdirSync(workspace);
  const session = backend.openSession({ id: 'trial', dir: workspace });
  await check('engine', 'run_python as the engine does it', async () => {
    writeFileSync(path.join(workspace, 'in.txt'), '输入');
    let from = Date.now();
    const first = await session.run("text=open('in.txt').read()\nopen('out.txt','w').write(text*2)\nprint(text)", {});
    const coldMs = Date.now() - from;
    if (first.stdout.trim() !== '输入' || readFileSync(path.join(workspace, 'out.txt'), 'utf8') !== '输入输入') throw new Error(JSON.stringify(first));
    from = Date.now(); const second = await session.run('print(len(text))', {}); const warmMs = Date.now() - from;
    if (second.stdout.trim() !== '2') throw new Error(`variables were not kept: ${JSON.stringify(second)}`);
    return { detail: `first call ${coldMs} ms, next call ${warmMs} ms`, data: { coldMs, warmMs } };
  });
  await check('engine-install', 'pip_install, then import it offline', async () => {
    const installed = await backend.installPackages(['tqdm'], { session });
    if (installed.exitCode !== 0) throw new Error(installed.stderr.slice(-400) || installed.stdout.slice(-400));
    const r = await session.run('import tqdm\nprint(tqdm.__file__)', {});
    if (r.exitCode !== 0) throw new Error(r.stderr.slice(-300));
    if (!r.stdout.includes('/pkgs/')) throw new Error(`imported a copy the template already had: ${r.stdout.trim()}`);
    return {};
  });
  await check('engine-timeout', 'A time limit brings files back and removes the sandbox', async () => {
    const r = await session.run("import time\nopen('partial.txt','w').write('half')\ntime.sleep(60)", { timeoutMs: 6_000 });
    if (!r.timedOut || readFileSync(path.join(workspace, 'partial.txt'), 'utf8') !== 'half' || session.running) throw new Error(JSON.stringify(r));
    return {};
  });
  await session.dispose();

  if (!flag('no-sdk')) {
    const version = option('sdk', '2.31.0');
    await check('sdk', `Official SDK ${version}: create, command, files, kill`, async () => {
      const folder = path.join(scratch, 'sdk'); mkdirSync(folder); writeFileSync(path.join(folder, 'package.json'), '{"type":"module"}');
      execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', `e2b@${version}`], { cwd: folder, stdio: 'pipe' });
      if (connection.sandboxUrl) process.env.E2B_SANDBOX_URL = connection.sandboxUrl;
      const { Sandbox } = await import(pathToFileURL(path.join(folder, 'node_modules/e2b/dist/index.mjs')));
      const from = Date.now();
      const box = await Sandbox.create(template, { apiKey: connection.apiKey, apiUrl: connection.apiUrl, domain: connection.domain, timeoutMs: 120_000, allowInternetAccess: false, metadata, validateApiKey: false });
      alive.set(box.sandboxId, from);
      try {
        const r = await box.commands.run('echo sdk; echo err >&2');
        if (r.stdout.trim() !== 'sdk' || r.stderr.trim() !== 'err') throw new Error(JSON.stringify(r));
        const failed = await box.commands.run('exit 3').catch((error) => error);
        if (failed.exitCode !== 3) throw new Error('exit code lost');
        await box.files.write('/workspace/sdk.txt', '你好');
        if (await box.files.read('/workspace/sdk.txt') !== '你好') throw new Error('file differs');
        await box.setTimeout(60_000);
        const own = await client.info(box.sandboxId);
        if (own?.id !== box.sandboxId) throw new Error('the two clients disagree about the sandbox');
      } finally { await box.kill(); aliveMs += Date.now() - from; alive.delete(box.sandboxId); }
      return {};
    });
  }
} catch (error) { rows.push(clean({ id: 'stopped', title: 'Stopped early', result: 'fail', detail: String(error?.message || error), ms: 0 })); console.error(rows.at(-1).detail); }

if (main) await remove(main).catch(() => {});
const left = await cleanUpOnce();
if (left) { rows.push(clean({ id: 'left', title: 'Nothing left running', result: 'fail', detail: `${left}. Check the console of the service`, ms: 0 })); console.error(rows.at(-1).detail); }
const priceCpu = Number(option('price-vcpu-hour', 0)); const priceMemory = Number(option('price-gib-hour', 0));
const hourly = (size.vcpu ?? 0) * priceCpu + ((size.memoryMB ?? 0) / 1024) * priceMemory;
const cost = hourly ? { hourly, thisTrial: hourly * aliveMs / 3_600_000, per100Calls: hourly * 100 * (60 + 5) / 3600, currency: option('currency', 'CNY') } : null;
const count = (result) => rows.filter((r) => r.result === result).length;
const failed = count('fail');
const summary = `${count('pass')} passed, ${failed} failed, ${count('note')} to read`;
const report = clean({ at: new Date().toISOString(), service: fake ? 'fake' : connection.apiUrl, template, size, cost, aliveSeconds: Math.round(aliveMs / 1000), rows });
const out = path.resolve(option('out', path.join(tmpdir(), `sandbox-trial-${Date.now()}`)));
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2));
const cell = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ');
writeFileSync(path.join(out, 'report.md'), [
  `# Sandbox trial: ${report.service}`, '', `${report.at} · template ${template} · ${size.vcpu ?? '?'} vCPU / ${size.memoryMB ?? '?'} MB · ${summary}`, '',
  ...(cost ? [`Cost: ${cost.hourly.toFixed(4)} ${cost.currency} per sandbox hour; this trial about ${cost.thisTrial.toFixed(4)} (sandboxes alive ${report.aliveSeconds} s, engine checks not included); 100 separate calls that each keep a sandbox for 65 s about ${cost.per100Calls.toFixed(3)}.`, ''] : []),
  '| Check | Result | Seconds | Detail |', '|---|---|---|---|', ...rows.map((r) => `| ${cell(r.title)} | ${r.result} | ${(r.ms / 1000).toFixed(1)} | ${cell(r.detail)} |`), '',
].join('\n'));
console.log(`\n${summary}. Report: ${path.join(out, 'report.md')}`);
process.exit(failed ? 1 : 0);
