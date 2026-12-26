/**
 * Applies the sandbox choice this process receives from its server, and tries a configuration out.
 *
 * What arrives is one of:
 *   - nothing at all: a server without this setting, which means Docker, as before the setting existed;
 *   - { backend: 'docker' };
 *   - { backend: 'remote', config };
 *   - anything else, including { backend: 'unknown' }: the server could not read it. The last valid choice stays.
 */
import { selectBackend, selectedBackend, selectedKind, type SandboxKind } from './backend.js';
import { E2bClient, type E2bSandbox } from './e2bClient.js';
import {
  configureRemoteSandboxes, closeAllRemoteSandboxes, NETWORK_TARGETS, parseRemoteConfig, RemoteBackend, remoteSandboxStatus, SandboxQuotaError,
  type RemoteSandboxConfig, type SandboxLedger,
} from './remoteBackend.js';
import { AGENT_FILE, agentCommand, parseAgentReply, PREPARE_COMMAND, REMOTE_AGENT, REMOTE_WORKSPACE } from './remoteSandboxAgent.js';

export { SandboxQuotaError, type SandboxLedger };

let known = false;
let warned = '';
let swept = false;

/** Call before the first reading in a process that gets its choice from a server: until then nothing may run. */
export function awaitSandboxSettings(opts: { instanceId?: string; ledger?: SandboxLedger | null }): void {
  configureRemoteSandboxes(opts);
  known = false;
  selectBackend('unknown');
}

/** Returns what is in force afterwards. Never throws: a bad reading must not stop the poll it came with. */
export function applySandboxSettings(raw: unknown): SandboxKind {
  try {
    if (raw === undefined || raw === null) {
      if (!known) selectBackend('docker');
      else throw new Error('the server stopped sending the setting');
    } else if ((raw as any).backend === 'docker') {
      known = true;
      selectBackend('docker');
    } else if ((raw as any).backend === 'remote') {
      const next = new RemoteBackend(parseRemoteConfig((raw as any).config));
      known = true;
      if (selectedBackend()?.id !== next.id) {
        selectBackend(next);
        if (!swept) {
          swept = true;
          void next.sweep().catch((error) => console.warn('[sandbox] could not look for remote sandboxes left by an earlier process; they end by themselves:', error?.message || error));
        }
      }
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
 *  gives up on the request, commonly after a minute. */
const TEST_DEADLINE_MS = 40_000;

/** Creates two short-lived sandboxes, one offline and one online, runs a command in each and removes them. */
export async function testRemoteSandbox(raw: unknown, deadlineMs = TEST_DEADLINE_MS): Promise<SandboxTestResult> {
  const signal = AbortSignal.timeout(deadlineMs);
  const result: SandboxTestResult = { ok: false, steps: [], network: 'unknown' };
  const step = async <T>(name: SandboxTestStep, work: () => Promise<T>): Promise<T | undefined> => {
    const from = Date.now();
    try { const value = await work(); result.steps.push({ step: name, ok: true, ms: Date.now() - from }); return value; }
    catch (error: any) {
      const why = signal.aborted && name !== 'remove' ? `Not finished within ${Math.round(deadlineMs / 1000)} seconds` : String(error?.message || error).slice(0, 500);
      result.steps.push({ step: name, ok: false, ms: Date.now() - from, error: why });
      return undefined;
    }
  };
  let config: RemoteSandboxConfig;
  try { config = parseRemoteConfig(raw); }
  catch (error: any) { result.steps.push({ step: 'create', ok: false, ms: 0, error: error.message }); return result; }
  const client = new E2bClient(config);
  const ask = async (sandbox: E2bSandbox, ...args: string[]): Promise<any> => {
    const r = await sandbox.run(agentCommand(args[0], ...args.slice(1)), { timeoutMs: 30_000, signal });
    const reply = parseAgentReply(r.stdout);
    if (!reply) throw new Error(`No answer from Python in the sandbox (exit ${r.exitCode}): ${r.stderr.trim().slice(-200) || 'no output'}`);
    return reply;
  };
  const create = (allowInternet: boolean): Promise<E2bSandbox> =>
    client.create({ template: config.template, timeoutSec: 90, allowInternet, metadata: { app: 'tangu', purpose: 'test' }, signal });
  const ready = async (sandbox: E2bSandbox): Promise<void> => {
    const r = await sandbox.run(PREPARE_COMMAND, { user: 'root', timeoutMs: 30_000, signal });
    if (r.exitCode !== 0) throw new Error(`Preparing the sandbox failed (exit ${r.exitCode}): ${r.stderr.trim().slice(-200)}`);
    await sandbox.write(AGENT_FILE, REMOTE_AGENT, { signal });
  };

  const offline = await step('create', () => create(false));
  if (!offline) return result;
  const second = create(true);
  second.catch(() => {}); // Reported by the 'control' step.
  try {
    await step('command', async () => {
      await ready(offline);
      const about = await ask(offline, 'describe', ...EXPECTED_MODULES);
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
    let reachedOffline: string[] | null = null;
    await step('network', async () => {
      let reached = (await ask(offline, 'probe', ...NETWORK_TARGETS)).reached as string[];
      if (reached.length) {
        await client.denyInternet(offline.id, signal).catch(() => {});
        reached = (await ask(offline, 'probe', ...NETWORK_TARGETS)).reached;
      }
      reachedOffline = reached;
      if (reached.length && !config.allowInternet) throw new Error(`The sandbox was asked to be offline but reached ${reached.join(', ')}`);
    });
    // Without this, "reaches nothing" could also mean the addresses never answer from there.
    await step('control', async () => {
      const online = await second;
      await ready(online);
      const reached = (await ask(online, 'probe', ...NETWORK_TARGETS)).reached as string[];
      if (!reached.length) throw new Error('A sandbox with internet access reached none of the test addresses, so installing packages will not work and the offline check proves nothing');
      if (reachedOffline) result.network = (reachedOffline as string[]).length ? 'online' : 'isolated';
    });
    if (reachedOffline && (reachedOffline as string[]).length) result.network = 'online';
  } finally {
    await step('remove', async () => {
      const online = await second.catch(() => undefined);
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
  shutdown: closeAllRemoteSandboxes,
  QuotaError: SandboxQuotaError,
};
