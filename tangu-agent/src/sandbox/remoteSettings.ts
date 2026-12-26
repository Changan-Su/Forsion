/**
 * Applies the sandbox choice this process receives from its server, and tries a configuration out.
 *
 * What arrives is one of:
 *   - undefined, the answer has no such field: a server from before the setting existed, which means Docker. Only as long
 *     as this process has never seen the field; a server that stops sending it is a bad reading;
 *   - { backend: 'docker' };
 *   - { backend: 'remote', config };
 *   - anything else, including null and { backend: 'unknown' }: a bad reading. The last valid choice stays, and without
 *     one no code runs.
 */
import { selectBackend, selectedBackend, selectedKind, type SandboxKind } from './backend.js';
import type { E2bSandbox } from './e2bClient.js';
import {
  agent, configureRemoteSandboxes, goOffline, parseRemoteConfig, prepare, reachable, RemoteBackend, remoteSandboxStatus, SandboxQuotaError, shutdownRemoteSandboxes,
  type SandboxLedger,
} from './remoteBackend.js';
import { agentCommand, REMOTE_WORKSPACE } from './remoteSandboxAgent.js';

export { SandboxQuotaError, type SandboxLedger };

/** The server has sent the field at least once. */
let offered = false;
let warned = '';
let swept: 'no' | 'running' | 'yes' = 'no';
let sweepProblem = '';

/** Call before the first reading in a process that gets its choice from a server: until then nothing may run. */
export function awaitSandboxSettings(opts: { instanceId?: string; ledger?: SandboxLedger | null }): void {
  configureRemoteSandboxes(opts);
  offered = false;
  selectBackend('unknown');
}

/** Once per process, repeated with the next reading until it worked. */
function sweepOnce(backend: RemoteBackend): void {
  if (swept !== 'no') return;
  swept = 'running';
  backend.sweep().then(() => { swept = 'yes'; }, (error) => {
    swept = 'no';
    const problem = String(error?.message || error);
    if (problem !== sweepProblem) console.warn('[sandbox] could not remove remote sandboxes left by an earlier process, trying again later; the service ends them when their lifetime is over:', problem);
    sweepProblem = problem;
  });
}

/** Returns what is in force afterwards. Never throws: a bad reading must not stop the poll it came with. */
export function applySandboxSettings(raw: unknown): SandboxKind {
  try {
    const before = offered;
    if (raw !== undefined) offered = true;
    if (raw === undefined) {
      if (before) throw new Error('the server stopped sending the setting');
      selectBackend('docker');
    } else if ((raw as any)?.backend === 'docker') {
      selectBackend('docker');
    } else if ((raw as any)?.backend === 'remote') {
      const next = new RemoteBackend(parseRemoteConfig((raw as any).config));
      if (selectedBackend()?.id !== next.id) selectBackend(next);
      sweepOnce(next);
    } else throw new Error('the server could not read the setting');
    warned = '';
  } catch (error: any) {
    const message = String(error?.message || error);
    if (warned !== message) console.warn(`[sandbox] setting not applied, keeping "${selectedKind()}": ${message}`);
    warned = message;
  }
  return selectedKind();
}

export function sandboxSettingsStatus() {
  const backend = selectedBackend();
  return { selected: selectedKind(), problem: warned || null, ...(backend?.kind === 'remote' || remoteSandboxStatus().active ? { remote: remoteSandboxStatus() } : {}) };
}

/** Modules the tool description promises. */
const EXPECTED_MODULES = ['docx', 'openpyxl', 'xlsxwriter', 'pptx', 'reportlab', 'pypdf', 'pdfplumber', 'pandas', 'numpy', 'matplotlib', 'PIL'];

export type SandboxTestStep = 'create' | 'command' | 'files' | 'network' | 'control' | 'remove';
export interface SandboxTestResult {
  ok: boolean;
  steps: Array<{ step: SandboxTestStep; ok: boolean; ms: number; error?: string }>;
  /** isolated = a sandbox asked to be offline reaches nothing while one asked to be online does. */
  network: 'isolated' | 'online' | 'unknown';
  size?: { vcpu?: number; memoryMB?: number };
  python?: string;
  node?: boolean;
  missing?: string[];
}

/** Two cold starts fit in it, and the answer is still back before a proxy in front of the admin page
 *  gives up on the request, commonly after a minute. Removing the sandboxes may take 10 seconds more. */
const TEST_DEADLINE_MS = 40_000;
let testing = false;

/** Creates two short-lived sandboxes, one offline and one online, runs a command in each and removes them. One at a time per process. */
export async function testRemoteSandbox(raw: unknown, deadlineMs = TEST_DEADLINE_MS): Promise<SandboxTestResult> {
  const result: SandboxTestResult = { ok: false, steps: [], network: 'unknown' };
  const refuse = (error: string): SandboxTestResult => { result.steps.push({ step: 'create', ok: false, ms: 0, error }); return result; };
  if (testing) return refuse('Another connection test is still running on this node');
  let backend: RemoteBackend;
  try { backend = new RemoteBackend(parseRemoteConfig(raw)); }
  catch (error: any) { return refuse(error.message); }
  testing = true;
  try { return await runTest(backend, result, deadlineMs); } finally { testing = false; }
}

async function runTest(backend: RemoteBackend, result: SandboxTestResult, deadlineMs: number): Promise<SandboxTestResult> {
  const { client, config } = backend;
  const signal = AbortSignal.timeout(deadlineMs);
  const step = async <T>(name: SandboxTestStep, work: () => Promise<T>): Promise<T | undefined> => {
    const from = Date.now();
    try { const value = await work(); result.steps.push({ step: name, ok: true, ms: Date.now() - from }); return value; }
    catch (error: any) {
      const why = signal.aborted && name !== 'remove' ? `Not finished within ${Math.round(deadlineMs / 1000)} s` : String(error?.message || error).slice(0, 500);
      result.steps.push({ step: name, ok: false, ms: Date.now() - from, error: why });
      return undefined;
    }
  };
  const create = (online: boolean): Promise<E2bSandbox> => backend.create('test', { ttlSec: 90, online, signal });

  const offline = await step('create', () => create(false));
  if (!offline) return result;
  const second = create(true);
  second.catch(() => {}); // Reported by the 'control' step.
  let reachedOffline: string[] | null = null;
  try {
    await step('command', async () => {
      await prepare(offline, signal);
      const about = await agent(offline, agentCommand('describe', ...EXPECTED_MODULES), { timeoutMs: 30_000, signal });
      result.python = String(about.python ?? '');
      result.node = about.node === true;
      result.missing = Array.isArray(about.missing) ? about.missing.map(String) : [];
      const info = await client.info(offline.id, signal).catch(() => null);
      result.size = { vcpu: info?.cpuCount ?? (Number(about.cpus) || undefined), memoryMB: info?.memoryMB ?? (Number(about.memoryMB) || undefined) };
      if ((info?.cpuCount ?? 0) > config.maxVcpu || (info?.memoryMB ?? 0) > config.maxMemoryMB) throw new Error(`The template has ${info?.cpuCount} vCPU / ${info?.memoryMB} MB, more than the limit of ${config.maxVcpu} vCPU / ${config.maxMemoryMB} MB`);
    });
    await step('files', async () => {
      const content = Buffer.from('forsion 沙箱 \u0000\u0001', 'utf8');
      await offline.write(`${REMOTE_WORKSPACE}/check 文件.bin`, content, { signal });
      if (!(await offline.read(`${REMOTE_WORKSPACE}/check 文件.bin`, { maxBytes: 1_000, signal })).equals(content)) throw new Error('A file came back different from what was sent');
    });
    await step('network', async () => {
      reachedOffline = await goOffline(client, offline, signal);
      if (reachedOffline.length && !config.allowInternet) throw new Error(`The sandbox was asked to be offline but reached ${reachedOffline.join(', ')}`);
    });
    // Without this, "reaches nothing" could also mean the addresses never answer from there.
    await step('control', async () => {
      const online = await second;
      await prepare(online, signal);
      if (!(await reachable(online, signal)).length) throw new Error('A sandbox with internet access reached none of the test addresses, so installing packages will not work and the offline check proves nothing');
      if (reachedOffline && !reachedOffline.length) result.network = 'isolated';
    });
    if ((reachedOffline as string[] | null)?.length) result.network = 'online';
  } finally {
    await step('remove', async () => {
      const online = await second.catch(() => undefined); // one that arrives later is removed by create()
      const removed = await Promise.allSettled([offline, online].filter((s): s is E2bSandbox => !!s).map((s) => client.kill(s.id, AbortSignal.timeout(10_000))));
      const failed = removed.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
      if (failed) throw failed.reason;
    });
  }
  result.ok = result.steps.every((s) => s.ok);
  return result;
}

/** What a process that gets its sandbox choice from a server needs. */
export const remoteSandbox = {
  await: awaitSandboxSettings,
  apply: applySandboxSettings,
  status: sandboxSettingsStatus,
  test: testRemoteSandbox,
  shutdown: shutdownRemoteSandboxes,
  QuotaError: SandboxQuotaError,
};
