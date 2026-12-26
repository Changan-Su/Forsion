/**
 * Where sandboxed code runs. Docker on this machine is one implementation, an E2B-compatible service is another
 * (remoteBackend.ts). sessionSandbox.ts does the rest for both: the session directory, loading the cloud workspace into
 * it, writing results back, and the per-session lock.
 *
 * The choice is per run: a run keeps the backend it started with (pinRunBackend), a changed setting applies from the
 * next run on. Runs that use the same project workspace at the same time share one backend, the one the first of them
 * started with. A process that was never told anything uses Docker.
 */
import type { ExecOpts, ExecResult } from './dockerProvider.js';

export interface SessionSandbox {
  /** Runs Python with the session directory as its workspace. The caller holds the session lock. */
  run(code: string, opts: { signal?: AbortSignal; runId?: string; timeoutMs?: number }): Promise<ExecResult>;
  /** Resolves once nothing in the sandbox can change the session directory any more. */
  dispose(): Promise<void>;
  /** Set when that could not be confirmed: the directory must not be reused. */
  readonly quarantined?: Error;
  readonly running: boolean;
  readonly kernelAlive: boolean;
}

export interface SandboxBackend {
  readonly kind: 'docker' | 'remote';
  /** Live sandboxes may be reused between two backends with the same id. */
  readonly id: string;
  openSession(session: { id: string; dir: string }): SessionSandbox;
  /** Runs a script with `node -`, without the workspace and with the same network rule as Python. */
  runNode(script: string, opts?: ExecOpts): Promise<ExecResult>;
  /** Makes packages importable in `session`. Docker installs into a cache all sessions share and ignores it. */
  installPackages(packages: string[], opts?: ExecOpts & { session?: SessionSandbox }): Promise<ExecResult>;
}

export type SandboxKind = SandboxBackend['kind'] | 'unknown';

let docker: SandboxBackend | null = null;
let selected: SandboxBackend | 'docker' | 'unknown' = 'docker';

/** Registered by dockerSession.ts; a separate step because Docker's code imports this module's types. */
export function registerDockerBackend(backend: SandboxBackend): void { docker = backend; }

export function selectBackend(next: SandboxBackend | 'docker' | 'unknown'): void { selected = next; }

/** null = the setting has not been read yet. Never assume Docker then: an admin may have chosen otherwise. */
export function selectedBackend(): SandboxBackend | null { return selected === 'unknown' ? null : selected === 'docker' ? docker : selected; }

export function selectedKind(): SandboxKind { return selected === 'unknown' || selected === 'docker' ? selected : selected.kind; }

/** Whether code can run here: a remote service works on machines without Docker. */
export function sandboxAvailable(deployment: 'docker' | 'none'): boolean { return deployment === 'docker' || selectedKind() === 'remote'; }

export class SandboxSettingUnknownError extends Error {
  constructor() { super('The sandbox setting has not been read from the server yet, so no code was run. Try again shortly.'); this.name = 'SandboxSettingUnknownError'; }
}

// Session key → the backend its running runs share. Several runs can use one session directory (project workspaces).
const pins = new Map<string, { backend: SandboxBackend | null; runs: Set<string> }>();

export function pinRunBackend(key: string, runId: string): void {
  let pin = pins.get(key);
  if (!pin) pins.set(key, pin = { backend: selectedBackend(), runs: new Set() });
  pin.runs.add(runId);
}

export function unpinRunBackend(key: string, runId: string): void {
  const pin = pins.get(key);
  if (pin?.runs.delete(runId) && !pin.runs.size) pins.delete(key);
}

export function backendFor(key: string): SandboxBackend | null {
  const pin = pins.get(key);
  // A run that started before the first reading may use it as soon as it arrives.
  if (pin && !pin.backend) pin.backend = selectedBackend();
  return pin ? pin.backend : selectedBackend();
}

export function requireBackend(key: string): SandboxBackend {
  const backend = backendFor(key);
  if (!backend) throw new SandboxSettingUnknownError();
  return backend;
}
