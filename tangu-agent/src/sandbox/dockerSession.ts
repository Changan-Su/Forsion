/**
 * The Docker implementation of a session sandbox: one warm container per session with the session directory mounted,
 * and one Python process in it that lives across calls.
 *
 * 隔离红线：容器**绝不跨用户/会话复用**；--network none、cap-drop ALL、只读 rootfs、CPU/内存/pids 配额、不注入密钥。
 * kernel exec 受全局并发信号量约束。
 *
 * kernel 协议：docker exec -i <c> python3 -u -c <DRIVER>，stdin/stdout 走「10 位十进制长度前缀 + UTF-8」
 * 帧。driver 独立持有协议描述符，用户代码及其子进程的标准输出和错误按次捕获。
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { randomUUID } from 'crypto';
import { assertHostSpawnAllowed } from '../core/hostSpawn.js';
import { registerDockerBackend, type SessionSandbox } from './backend.js';
import { DockerCleanupError, removeDockerContainer, startDockerContainer } from './dockerLifecycle.js';
import {
  resolvePythonImage, ensurePkgDir, warmContainerArgs,
  acquireSlot, releaseSlot, beginExec, endExec, installPackages, runNode,
  runPython, DEFAULT_TIMEOUT_MS, MAX_CAPTURE, type ExecResult,
} from './dockerProvider.js';
import { pythonKernelDriver } from './pythonKernelDriver.js';

const KERNEL_START_TIMEOUT_MS = Number(process.env.AGENT_SANDBOX_KERNEL_START_TIMEOUT_MS) || 30_000;

const KERNEL_DRIVER = pythonKernelDriver(MAX_CAPTURE);

interface KernelResult { stdout: string; stderr: string; ok: boolean; }

/** 容器内持久 python 进程的宿主侧句柄。调用方保证串行 exec（同一时刻至多一个 pending）。 */
class PythonKernel {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buf: Buffer = Buffer.alloc(0);
  dead = false;
  private pending: ((r: KernelResult) => void) | null = null;
  private readyResolve: ((ok: boolean) => void) | null = null;

  constructor(private readonly containerName: string) {}

  start(signal?: AbortSignal, timeoutMs = KERNEL_START_TIMEOUT_MS): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => { if (settled) return; settled = true; clearTimeout(t); signal?.removeEventListener('abort', onAbort); resolve(ok); };
      const onAbort = () => { this.dead = true; done(false); };
      const t = setTimeout(() => { this.dead = true; done(false); }, timeoutMs);
      if (signal?.aborted) { onAbort(); return; }
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        assertHostSpawnAllowed('sandbox kernel');
        this.child = spawn('docker', ['exec', '-i', this.containerName, 'python3', '-u', '-c', KERNEL_DRIVER],
          { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      } catch { this.dead = true; return done(false); }
      this.readyResolve = (ok) => done(ok);
      this.child.stdout.on('data', (d: Buffer) => this.onData(d));
      this.child.stderr.on('data', () => { /* driver 级 stderr：忽略（执行级 stderr 走帧） */ });
      // kernel 已退时写帧 → 异步 EPIPE（exec 的 try/catch 接不住）；按 kernel 死亡处理，不能变成未捕获异常。
      this.child.stdin.on('error', () => { this.dead = true; this.failAll(); });
      this.child.on('error', () => { this.dead = true; this.failAll(); done(false); });
      this.child.on('exit', () => { this.dead = true; this.failAll(); done(false); });
    });
  }

  private onData(d: Buffer): void {
    if (this.buf.length + d.length > MAX_CAPTURE * 2) { this.dead = true; this.failAll(); return; }
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 10) {
      const len = parseInt(this.buf.subarray(0, 10).toString('ascii'), 10);
      if (!Number.isFinite(len) || len < 0 || len > MAX_CAPTURE * 2) { this.dead = true; this.failAll(); return; } // 帧损坏
      if (this.buf.length < 10 + len) break;
      const payload = this.buf.subarray(10, 10 + len).toString('utf-8');
      this.buf = this.buf.subarray(10 + len);
      let obj: any = null;
      try { obj = JSON.parse(payload); } catch { /* 损坏帧 */ }
      if (obj && obj.ready) {
        const r = this.readyResolve; this.readyResolve = null; r?.(true);
        continue;
      }
      const p = this.pending; this.pending = null;
      p?.({ stdout: obj?.stdout || '', stderr: obj?.stderr || '', ok: !!(obj && obj.ok) });
    }
  }

  private failAll(): void {
    const p = this.pending; this.pending = null;
    p?.({ stdout: '', stderr: '[kernel died]', ok: false });
    const r = this.readyResolve; this.readyResolve = null; r?.(false);
  }

  exec(code: string, timeoutMs: number, signal?: AbortSignal): Promise<{ stdout: string; stderr: string; ok: boolean; timedOut: boolean; aborted: boolean }> {
    return new Promise((resolve) => {
      if (this.dead || !this.child) {
        resolve({ stdout: '', stderr: '[kernel unavailable]', ok: false, timedOut: false, aborted: false });
        return;
      }
      let settled = false;
      const finish = (r: KernelResult, timedOut: boolean, aborted: boolean) => {
        if (settled) return; settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve({ ...r, timedOut, aborted });
      };
      // 超时/中止：标记 kernel 死亡（容器由调用方真停）；in-container 代码随容器被杀而停。
      const timer = setTimeout(() => { this.dead = true; finish({ stdout: '', stderr: '[timed out]', ok: false }, true, false); }, timeoutMs);
      const onAbort = () => { this.dead = true; finish({ stdout: '', stderr: '[aborted]', ok: false }, false, true); };
      if (signal) {
        if (signal.aborted) { this.dead = true; finish({ stdout: '', stderr: '[aborted]', ok: false }, false, true); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.pending = (r) => finish(r, false, false);
      try {
        const codeBuf = Buffer.from(code, 'utf-8');
        const hdr = Buffer.from(String(codeBuf.length).padStart(10, '0'), 'ascii');
        this.child.stdin.write(hdr);
        this.child.stdin.write(codeBuf);
      } catch {
        this.dead = true;
        finish({ stdout: '', stderr: '[kernel write failed]', ok: false }, false, false);
      }
    });
  }

  dispose(): void {
    this.dead = true;
    try { this.child?.stdin.end(); } catch { /* ignore */ }
    try { this.child?.kill(); } catch { /* ignore */ }
    this.child = null;
  }
}

class DockerSessionSandbox implements SessionSandbox {
  private containerName: string | null = null;
  private kernel: PythonKernel | null = null;
  quarantined?: Error;

  constructor(private readonly id: string, private readonly dir: string) {}

  get running(): boolean { return !!this.containerName; }
  get kernelAlive(): boolean { return !!(this.kernel && !this.kernel.dead); }

  /** Called with the session lease held. Do not clear identity until removal is acknowledged. */
  async dispose(): Promise<void> {
    const name = this.containerName;
    this.kernel?.dispose();
    if (!name) return;
    try {
      await removeDockerContainer(name, [this.dir]);
      this.kernel = null;
      this.containerName = null;
      this.quarantined = undefined;
    } catch (error) {
      this.quarantined = error as Error;
      throw error;
    }
  }

  /** Startup has the same cancellation and cleanup contract as code execution. */
  private async ensureContainerKernel(signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    if (this.quarantined) throw this.quarantined;
    if (this.containerName && this.kernel && !this.kernel.dead) return true;
    if (this.containerName) await this.dispose();
    const image = await resolvePythonImage(signal);
    await ensurePkgDir();
    signal?.throwIfAborted();
    const name = `agent-sess-${this.id}-${randomUUID()}`;
    this.containerName = name; // identity exists before daemon work starts, including failed/late startup
    try {
      const okC = await startDockerContainer(name, warmContainerArgs(name, this.dir, image), [this.dir], signal);
      if (!okC) { this.containerName = null; return false; }
      signal?.throwIfAborted();
      const kernel = new PythonKernel(name);
      this.kernel = kernel;
      const okK = await kernel.start(signal);
      signal?.throwIfAborted();
      if (!okK) { await this.dispose(); return false; }
      return true;
    } catch (error) {
      if (error instanceof DockerCleanupError) { this.quarantined = error; throw error; }
      await this.dispose();
      throw error;
    }
  }

  async run(code: string, opts: { signal?: AbortSignal; runId?: string; timeoutMs?: number }): Promise<ExecResult> {
    await acquireSlot(opts.signal);
    let quarantined = false;
    let ownsSlot = true;
    try {
      const ok = await this.ensureContainerKernel(opts.signal);
      opts.signal?.throwIfAborted();
      if (!ok || !this.kernel) {
        // Ephemeral fallback acquires its own slot, but retains this session's workspace lease.
        releaseSlot(); ownsSlot = false;
        return await runPython(code, { mountDir: this.dir, signal: opts.signal, runId: opts.runId, timeoutMs: opts.timeoutMs });
      }
      const cname = this.containerName!;
      const startedAt = beginExec(cname, opts.runId ?? null, 'python:session');
      const r = await this.kernel.exec(code, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, opts.signal);
      if (r.timedOut || r.aborted || this.kernel.dead) await this.dispose();
      endExec(cname, opts.runId ?? null, 'python:session', startedAt, {
        exitCode: r.ok ? 0 : 1, timedOut: r.timedOut, aborted: r.aborted,
      });
      return { stdout: r.stdout.slice(0, MAX_CAPTURE), stderr: r.stderr.slice(0, MAX_CAPTURE),
        exitCode: r.ok ? 0 : 1, timedOut: r.timedOut, aborted: r.aborted };
    } catch (error) {
      quarantined = error instanceof DockerCleanupError;
      if (quarantined) this.quarantined = error as Error;
      throw error;
    } finally { if (ownsSlot && !quarantined) releaseSlot(); }
  }
}

registerDockerBackend({
  kind: 'docker',
  id: 'docker',
  openSession: ({ id, dir }) => new DockerSessionSandbox(id, dir),
  runNode,
  installPackages,
});
