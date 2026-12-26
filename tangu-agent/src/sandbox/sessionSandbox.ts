/**
 * 会话级沙箱（T2：沙箱 + 本地工作区 + 持久 Python kernel 的生命周期 = 整个会话，而非单次调用）。
 * 代码在哪跑由 backend.ts 决定（本机 Docker 或第三方服务）；这里管会话目录、云端工作区的拉取与存回、会话锁和回收。
 *
 * 对齐 ChatGPT Code Interpreter 模型：
 *   - 每个 (userId, appId, sessionId) 一个**常驻**本地工作区目录 + 暖容器 + 持久 kernel。
 *   - **懒 hydrate**：首次文件/代码操作才从 Penzor 拉一次工作区；纯聊天的 run 零 FS 成本。
 *   - **持久 kernel**：run_python 不再每次起新 python 进程（重导入 pandas/matplotlib 1-3s），
 *     而是把代码喂给沙箱内一个长驻 python 进程（import 与变量跨调用保留）→ 第二次起近乎瞬时。
 *   - **本地优先 + 选择性上传**：文件工具/代码都在本地目录读写，run 结束按 sha256 diff 只回写变更文件。
 *   - **空闲 TTL + LRU 淘汰**：会话静默超时则 snapshot + 杀容器 + 删目录；并发会话数封顶。
 *
 * 隔离红线：sessionKey 含 userId，沙箱**绝不跨用户/会话复用**。容器的隔离参数见 dockerSession.ts。
 */
import { createHash } from 'crypto';
import { ExecutionQueue } from './executionQueue.js';
import { assertDockerWorkspaceAvailable, DockerCleanupError, reportStartupInspectionFailure, scheduleDockerStartupInspection, waitDockerStartupCleanup } from './dockerLifecycle.js';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ExecResult } from './dockerProvider.js';
import './dockerSession.js'; // registers the Docker backend
import { backendFor, pinRunBackend, requireBackend, unpinRunBackend, type SessionSandbox } from './backend.js';
import { hydrateWorkspaceToDir, snapshotDirToWorkspace, scopeOf } from '../tools/fileWorkspace.js';
import { readConfined, unlinkConfined, writeConfined } from './confinedFs.js';

export interface SessionKey {
  userId: string;
  appId: string;
  sessionId: string;
  /** 云端 Project 工作区名:有值时沙箱按 (user, app, project) 归并——同 Project 多会话共享同一
   *  本地目录/容器/kernel(per-project 锁串行,天然避免并发写各自基线互踩),hydrate/snapshot 走
   *  Cloud-Workspaces/Projects/<name>/ 云树。缺省=旧 per-session 工作区。 */
  wsProject?: string | null;
}

const BASE_DIR = process.env.AGENT_SANDBOX_SESSION_DIR || path.join(os.tmpdir(), 'forsion-agent-sessions');
const SESSION_TTL_MS = Number(process.env.AGENT_SANDBOX_SESSION_TTL_MS) || 600_000; // 10min 空闲回收
const MAX_SESSIONS = Math.max(1, Number(process.env.AGENT_SANDBOX_MAX_SESSIONS) || 24);
// ── 会话状态 ──────────────────────────────────────────────────────────────
interface Session {
  skillFolders?: Map<string, string>;
  ks: string;
  key: SessionKey;
  id: string;            // 容器/目录名用的短 hash
  dir: string;           // 常驻本地工作区目录
  manifest: Map<string, string>; // 相对路径 → sha256（diff snapshot 基线，回写后更新）
  hydrated: boolean;
  hydrating: Promise<void> | null;
  /** 会话目录归哪一类用：本机 Docker 会挂载它，第三方沙箱只收发文件。两类的目录分开放，见 sessionDirFor。 */
  kind: 'docker' | 'remote';
  sandbox: SessionSandbox | null;
  sandboxBackendId: string;
  lastUsed: number;
  dirty: boolean;        // 有未回写的本地改动
  lock: ExecutionQueue; // cancellable per-session admission; execution keeps its lease through cleanup
  disposing?: Promise<void>;
}

const quarantineOf = (s: Session): Error | undefined => s.sandbox?.quarantined;

/**
 * A directory a container may have mounted is only usable once Docker confirmed what is running (startup inspection).
 * Sessions on a remote service must work on machines where Docker cannot answer, so they get directories no container
 * ever mounts and skip that wait.
 */
const sessionKind = (ks: string): Session['kind'] => (backendFor(ks)?.kind === 'docker' ? 'docker' : 'remote');
const sessionDirFor = (id: string, kind: Session['kind']): string => path.join(BASE_DIR, kind === 'docker' ? id : `remote-${id}`);

const sessions = new Map<string, Session>();

function keyStr(k: SessionKey): string {
  return k.wsProject
    ? `${k.userId}\0${k.appId}\0proj:${k.wsProject}`
    : `${k.userId}\0${k.appId}\0${k.sessionId}`;
}
function shortId(k: SessionKey): string {
  return createHash('sha1').update(keyStr(k)).digest('hex').slice(0, 24);
}

/** per-session 串行锁：保证同一会话的 exec / snapshot / 容器创建不并发交错。 */
async function withSessionLock<T>(s: Session, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  await s.lock.acquire(signal);
  try {
    signal?.throwIfAborted();
    if (s.disposing || quarantineOf(s)) throw quarantineOf(s) || new Error('Sandbox session is being disposed');
    assertDockerWorkspaceAvailable(s.dir);
    return await fn();
  } finally { s.lock.release(); }
}

/** 确保会话工作区目录已从 Penzor hydrate（整会话只拉一次）。并发首调用去重。
 *  重 hydrate(refreshSessionWorkspace 之后)会**清理云端已删文件**:上轮来自云端(旧 manifest 有)、
 *  本轮云端没有、且本地未被改动(sha 仍等于旧 manifest)的文件删掉——否则跨端删除的文件残留本地,
 *  下次 snapshot 又被当新文件回写云端(删除被悄悄撤销)。本地改过/新建的文件一律保留(冲突保守留数据)。 */
async function ensureHydrated(s: Session): Promise<void> {
  if (s.hydrated) return;
  if (!s.hydrating) {
    s.hydrating = (async () => {
      await fsp.mkdir(s.dir, { recursive: true }).catch(() => {});
      const prev = s.manifest;
      try {
        const r = await hydrateWorkspaceToDir(s.key.userId, s.key.appId, scopeOf(s.key), s.dir);
        s.manifest = r.manifest;
        // 只有权威完整快照(complete)才可据缺席判「云端已删」——部分失败的缺席可能只是网络抖。
        if (r.complete) {
          for (const [rel, hash] of prev) {
            if (s.manifest.has(rel)) continue;
            // 读 / 删都钳在会话目录内(P1 K10a):中间目录已被换成指到外面的软链时,不去删外面恰好同内容的文件。
            // 与并发换链的竞态没关上(realpath 父目录到 unlink 之间换一次就删到外面),见 confinedFs.ts 头注释。
            const buf = await readConfined(s.dir, rel);
            if (buf && createHash('sha256').update(buf).digest('hex') === hash) {
              await unlinkConfined(s.dir, rel);
            }
          }
        }
      } catch (e) {
        console.warn('[agent-core] session workspace hydrate failed:', e);
        s.manifest = new Map();
      }
      s.hydrated = true;
    })();
  }
  await s.hydrating;
}

async function evictIfOverCap(): Promise<void> {
  while (sessions.size >= MAX_SESSIONS) {
    const candidates = [...sessions.values()].filter((s) => !s.disposing && !quarantineOf(s) && s.lock.activeCount === 0 && s.lock.queued === 0)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    if (!candidates.length) {
      const disposing = [...sessions.values()].find((s) => s.disposing)?.disposing;
      if (disposing) { await disposing; continue; }
      throw new Error('Sandbox session capacity reached; all sessions are active or quarantined');
    }
    await disposeSession(candidates[0].ks);
  }
}

// Serialize admission only; hydration/execution retain their own session synchronization.
const sessionAdmission = new ExecutionQueue(() => 1);
async function getOrCreateSession(k: SessionKey, signal?: AbortSignal): Promise<Session> {
  signal?.throwIfAborted();
  const ks = keyStr(k);
  if (sessionKind(ks) === 'docker') await waitDockerStartupCleanup(signal);
  signal?.throwIfAborted();
  await sessionAdmission.acquire(signal);
  let s: Session;
  try {
    const kind = sessionKind(ks);
    // The setting changed since this session was last used: store its files, then start over in the other directory.
    if (sessions.has(ks) && sessions.get(ks)!.kind !== kind) await disposeSession(ks);
    const existing = sessions.get(ks);
    if (existing) s = existing;
    else {
      await evictIfOverCap();
      signal?.throwIfAborted();
      s = { ks, key: k, id: shortId(k), dir: sessionDirFor(shortId(k), kind), kind,
        manifest: new Map(), hydrated: false, hydrating: null,
        sandbox: null, sandboxBackendId: '', lastUsed: Date.now(), dirty: false, lock: new ExecutionQueue(() => 1) };
      sessions.set(ks, s);
    }
    if (s.disposing || quarantineOf(s)) throw quarantineOf(s) || new Error('Sandbox session is being disposed');
    assertDockerWorkspaceAvailable(s.dir);
    s.lastUsed = Date.now();
  } finally { sessionAdmission.release(); }
  await ensureHydrated(s!);
  signal?.throwIfAborted();
  if (s!.disposing || quarantineOf(s!)) throw quarantineOf(s!) || new Error('Sandbox session is being disposed');
  return s!;
}

// ── 对外 API（registry / agentLoop 调用）────────────────────────────────────

/** 取会话本地工作区目录（首次触发懒 hydrate）。供文件工具本地读写。 */
export async function getSessionDir(k: SessionKey): Promise<string> {
  const s = await getOrCreateSession(k);
  return s.dir;
}

/** Stage a user-owned package once in this sandbox. Dot directories are excluded from workspace snapshots. */
export async function stageSessionSkill(k: SessionKey, id: string, load: () => Promise<{ files: { path: string; base64: string }[] } | null>, signal?: AbortSignal): Promise<string> {
  const session = await getOrCreateSession(k, signal);
  return withSessionLock(session, async () => {
    const folders = session.skillFolders ??= new Map();
    const cached = folders.get(id);
    if (cached && (await fsp.lstat(path.join(session.dir, cached)).catch(() => null))?.isDirectory()) return cached;
    const pkg = await load();
    if (!pkg?.files.length) throw new Error('Cloud skill package is unavailable');
    const dir = await fsp.mkdtemp(path.join(session.dir, '.forsion-skill-'));
    const folder = path.basename(dir);
    try {
      for (const file of pkg.files) {
        signal?.throwIfAborted();
        if (!file.path.split('/').every(part => part && part !== '.' && part !== '..' && !part.includes('\\'))) throw new Error('Invalid skill file path');
        await writeConfined(session.dir, folder + '/' + file.path, Buffer.from(file.base64, 'base64'));
      }
      folders.set(id, folder);
      return folder;
    } catch (e) { await fsp.rm(dir, { recursive: true, force: true }); throw e; }
  }, signal);
}

/** 标记会话工作区有未回写改动（write_file 后调用），驱动 run 末 snapshot。 */
export function markSessionDirty(k: SessionKey): void {
  const s = sessions.get(keyStr(k));
  if (s) { s.dirty = true; s.lastUsed = Date.now(); }
}

/** 使沙箱的懒 hydrate 失效(run 开始时调):下次文件操作重新从云端拉取,看见其它端/会话
 *  在此期间写入的 Project 文件与客户端新上传的文件。dirty(上次 snapshot 失败残留)时不失效,
 *  防止重 hydrate 覆盖未回写的本地改动——那些文件留在目录里,下次 snapshot 自动重试回写。 */
export function refreshSessionWorkspace(k: SessionKey): void {
  const s = sessions.get(keyStr(k));
  if (s && s.hydrated && !s.dirty) { s.hydrated = false; s.hydrating = null; }
}

/** run 开始 / 结束时各调一次：这个 run 用哪种沙箱在开始时定下，后台中途改设置不影响它。 */
export function beginSessionRun(k: SessionKey, runId: string): void { pinRunBackend(keyStr(k), runId); }
export function endSessionRun(k: SessionKey, runId: string): void { unpinRunBackend(keyStr(k), runId); }

/** 给会话装 Python 包（装在哪、谁能用由沙箱实现决定）。 */
export async function installPackagesInSession(k: SessionKey, packages: string[], opts?: { signal?: AbortSignal; runId?: string }): Promise<ExecResult> {
  const backend = requireBackend(keyStr(k));
  if (backend.kind === 'docker') return backend.installPackages(packages, opts);
  const s = await getOrCreateSession(k, opts?.signal);
  return withSessionLock(s, async () => {
    if (s.sandbox && s.sandboxBackendId !== backend.id) { await s.sandbox.dispose(); s.sandbox = null; }
    s.sandbox ??= backend.openSession({ id: s.id, dir: s.dir });
    s.sandboxBackendId = backend.id;
    return backend.installPackages(packages, { ...opts, session: s.sandbox });
  }, opts?.signal);
}

/** 跑一段 Node 脚本（自定义工具），不碰会话目录。 */
export async function runNodeForSession(k: SessionKey, script: string, opts?: { signal?: AbortSignal; runId?: string; kind?: string }): Promise<ExecResult> {
  return requireBackend(keyStr(k)).runNode(script, opts);
}

/** 在会话持久 kernel 里执行 Python（跨调用保留 import/变量）。 */
export async function runPythonInSession(
  k: SessionKey,
  code: string,
  opts?: { signal?: AbortSignal; runId?: string; timeoutMs?: number },
): Promise<ExecResult> {
  opts?.signal?.throwIfAborted();
  const s = await getOrCreateSession(k, opts?.signal);
  opts?.signal?.throwIfAborted();
  return withSessionLock(s, async () => {
    opts?.signal?.throwIfAborted();
    s.dirty = true;
    s.lastUsed = Date.now();
    const backend = requireBackend(s.ks);
    if (s.sandbox && s.sandboxBackendId !== backend.id) { await s.sandbox.dispose(); s.sandbox = null; }
    s.sandbox ??= backend.openSession({ id: s.id, dir: s.dir });
    s.sandboxBackendId = backend.id;
    const result = await s.sandbox.run(code, opts ?? {});
    s.lastUsed = Date.now();
    return result;
  }, opts?.signal);
}

/** run 末把会话本地改动按 diff 选择性回写 Penzor（更新基线 manifest）。保持沙箱温（不杀）。 */
export async function snapshotSession(k: SessionKey): Promise<string[]> {
  const s = sessions.get(keyStr(k));
  if (!s || !s.hydrated || !s.dirty) return [];
  return withSessionLock(s, async () => {
    if (!s.dirty) return [];
    let changed: string[] = [];
    try {
      changed = await snapshotDirToWorkspace(s.key.userId, s.key.appId, scopeOf(s.key), s.dir, s.manifest);
      s.dirty = false;
    } catch (e) {
      // 失败必须保留 dirty:清了它,下次 snapshotSession 直接短路、disposeSession 也不再补推,
      // 一次网络抖动 = 本地改动永久丢失。保留 dirty 还顺带挡住 refreshSessionWorkspace 的
      // 重 hydrate 覆盖(「dirty 不失效防覆盖」既有设计),下个 run 末自然重试。
      console.warn('[agent-core] session snapshot failed (dirty retained, will retry):', e);
    }
    s.lastUsed = Date.now();
    return changed;
  });
}

/** 彻底回收一个会话：确认容器已停，再 snapshot 和删除本地目录；失败保留现场。 */
export async function disposeSession(ks: string): Promise<void> {
  const s = sessions.get(ks);
  if (!s) return;
  if (s.disposing) return s.disposing;
  s.disposing = (async () => {
    await s.lock.acquire(undefined, 0);
    try {
      // An in-flight hydration must finish before its directory can be removed.
      await s.hydrating;
      await s.sandbox?.dispose();
      assertDockerWorkspaceAvailable(s.dir);
      if (s.dirty && s.hydrated) {
        await snapshotDirToWorkspace(s.key.userId, s.key.appId, scopeOf(s.key), s.dir, s.manifest);
        s.dirty = false;
      }
      await fsp.rm(s.dir, { recursive: true, force: true });
      if (sessions.get(ks) === s) sessions.delete(ks);
    } catch (error) {
      // A confirmed-stopped container plus a transient upload/fs error is recoverable. Keep dirty
      // data and permit another snapshot/dispose; only uncertain container cleanup stays sealed.
      if (!(error instanceof DockerCleanupError) && !quarantineOf(s)) s.disposing = undefined;
      throw error;
    } finally { s.lock.release(); }
  })();
  // Failure retains the session+directory. No same-key replacement while cleanup is uncertain.
  return s.disposing;
}

// ── 后台维护 ────────────────────────────────────────────────────────────────
let reaperTimer: ReturnType<typeof setInterval> | null = null;
/** 空闲 TTL 回收器（默认每 60s 扫一次）。幂等。 */
export function startSessionReaper(intervalMs = 60_000): void {
  if (reaperTimer) return;
  reaperTimer = setInterval(() => {
    const now = Date.now();
    for (const [ks, s] of sessions) {
      if (!s.disposing && !quarantineOf(s) && s.lock.activeCount === 0 && s.lock.queued === 0 && now - s.lastUsed > SESSION_TTL_MS) {
        void disposeSession(ks).catch((e) => console.warn('[agent-core] session cleanup not confirmed:', e));
      }
    }
  }, intervalMs);
  if (typeof reaperTimer.unref === 'function') reaperTimer.unref();
}

/** 停止会话回收器(dispose/热加载用)。 */
export function stopSessionReaper(): void {
  if (reaperTimer) { clearInterval(reaperTimer); reaperTimer = null; }
}

/** 启动只读检查已有 agent-sess-* 的挂载；无法确认属主的冲突目录隔离，绝不按前缀杀其它实例。 */
export function reapOrphanSessions(dockerInUse = true): void {
  // Old directories remain recoverable. A matching name alone cannot establish orphan ownership.
  if (sessions.size) return; // startup-only; never reap this process's live sessions
  void scheduleDockerStartupInspection(['agent-sess-'])
    .catch((e) => reportStartupInspectionFailure(e, dockerInUse));
}

/** 进程内会话沙箱快照（供 admin 面板观测）。 */
export function getSessionSnapshot() {
  return {
    count: sessions.size,
    maxSessions: MAX_SESSIONS,
    ttlMs: SESSION_TTL_MS,
    sessions: Array.from(sessions.values()).map((s) => ({
      id: s.id,
      kind: s.kind,
      hasContainer: !!s.sandbox?.running,
      kernelAlive: !!s.sandbox?.kernelAlive,
      dirty: s.dirty,
      disposing: !!s.disposing,
      quarantined: quarantineOf(s)?.message,
      idleMs: Date.now() - s.lastUsed,
    })),
  };
}
