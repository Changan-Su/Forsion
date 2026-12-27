/**
 * 远程活动 + 急停 + 解锁(设备能力 MCP 方案 P1 · K2 §3.5,方案 §6.5)。**本机专用**:桌面主进程带本机引擎令牌调。
 *   GET  /agent/remote/activity           ActivitySnapshot(在飞 run 分类 + 待批计数 + 非本机后台进程 + 锁状态)
 *   GET  /agent/remote/restart-status     本机退出清单(本进程的运行/排队任务 + 子任务 + 后台进程 + 其中会自动续跑的数)
 *   POST /agent/remote/restart-hold {ttlMs, holdId?}  idle check + hold in one step: no own task / delegate / process → hold (no run
 *                                                      starts until released or ttl lapses) → {ok:true, holdId}; busy → 409
 *   POST /agent/remote/restart-hold/release {holdId}   release that hold (held runs start); unknown id → {ok:false}
 *   GET  /agent/remote/activity/events    SSE:连上立即一帧全量 snapshot,之后每次变更(去抖 200ms)再发全量;15s 一次 `: hb`
 *   POST /agent/remote/estop {source}     急停:上闩 → 中止全部非本机 run(reason:'remote_estop')→ 杀其后台进程 → 撤回远端批准的 Muse 条目
 *   POST /agent/remote/unlock             清闩:只在主进程已写好解锁(锁文件可读且 lock===null)时成立,否则 409
 * 全部 deny-remote(unitWeb 允许清单之外的第二道:带 x-forsion-remote 一律 403);hostExec=false(云端 worker)一律 404。
 * GET /agent/diagnostics/summary   版本化的本机诊断聚合(只读、白名单字段、可按段请求)。
 * estop 幂等、与锁状态无关、**恒上闩**。活动快照只列已 dispatch 的 run:排在本机 run 后面(sessionQueue)与刚起还没登记的非本机 run
 * 由 abortUnregisteredNonLocalRuns 按 run 行现分类一并中止 —— 只靠扼流点的话,用户先解锁它们就会在急停之后照跑(独立评审 P1)。
 */
import { Router } from 'express';
import { authMiddleware } from '../core/http.js';
import { deps } from '../seams/runtime.js';
import { parseRemoteOrigin } from '../services/remoteOrigin.js';
import { abortRun, abortUnregisteredNonLocalRuns, acquireRestartHold, ownRunIds, releaseRestartHold, RESTART_HOLD_MAX_MS, waitForRunSettlement, wouldAutoResume } from '../services/agentLoop.js';
import { activitySnapshot, notifyActivity, onActivityChange, type RunCategory } from '../services/remoteActivity.js';
import { clearMuseCache } from '../services/museCacheKeepalive.js';
import { clearRemoteLatch, latchRemoteLock, remoteLatchId, remoteLocked, remoteLockState } from '../services/remoteLock.js';
import { killProcessesWhere, runningProcessCount } from '../tools/processRegistry.js';
import { activeDelegateCount } from '../services/delegateTranscript.js';
import { revertRemoteMuseEntries } from '../services/remoteCreated.js';
import { parseDiagnosticsSections, readDiagnosticsSummary, type DiagnosticsSummaryRequest } from '../services/diagnosticsSummary.js';

const router = Router();

const LOCAL_ONLY_BODY = { code: 'LOCAL_ONLY', detail: 'This is only available on the computer running the engine.' };
const SOURCES = new Set(['hotkey', 'tray', 'settings']);
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * 急停报告。计数是**这段锁定期**(上闩 → 解锁清闩)累计的:主进程超时后补发、或反向对账重发的 estop 回的是整段结果,
 * 而不是「这一发」的 0(第一发其实已经停掉了那些 run —— 独立评审 P2)。解锁后的下一次急停从零算起。
 */
export interface EstopReport {
  ok: true;
  aborted: Array<{ runId: string; sessionId: string; category: RunCategory }>;
  killedProcesses: number;
  revertedEntries: number;
  /** estop 之后 remoteLocked()(闩已上 → 恒 true)。 */
  locked: boolean;
}

let episode: { latchId: number | null; aborted: Map<string, EstopReport['aborted'][number]>; killedProcesses: number; revertedEntries: number } | null = null;

/** hostExec 否 → 404;带远程来源头 → 403。两道都过了返回 true。 */
function localOnly(req: any, res: any): boolean {
  if (!deps().profile.capabilities.hostExec) { res.status(404).json({ detail: 'not available in this deployment' }); return false; }
  if (parseRemoteOrigin(req.headers)) { res.status(403).json(LOCAL_ONLY_BODY); return false; }
  return true;
}

function diagnosticsLocalOnly(req: any, res: any): boolean {
  if (!localOnly(req, res)) return false;
  if (!LOOPBACK.has(String(req.socket?.remoteAddress ?? ''))) {
    res.status(403).json(LOCAL_ONLY_BODY);
    return false;
  }
  if (['origin', 'referer', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest'].some((name) => req.headers?.[name] !== undefined)) {
    res.status(403).json(LOCAL_ONLY_BODY);
    return false;
  }
  return true;
}

const firstQueryValue = (value: unknown): string | undefined => {
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : undefined;
  return typeof value === 'string' ? value : undefined;
};

router.get('/agent/diagnostics/summary', authMiddleware, async (req, res) => {
  if (!diagnosticsLocalOnly(req, res)) return;
  try {
    const query = req.query as Record<string, unknown>;
    const request: DiagnosticsSummaryRequest = {
      sections: parseDiagnosticsSections(query.sections),
      sessionsSince: firstQueryValue(query.sessionsSince),
      runsSince: firstQueryValue(query.runsSince),
      until: firstQueryValue(query.until),
      runCursorAt: firstQueryValue(query.runCursorAt),
      runCursorId: firstQueryValue(query.runCursorId),
      runBefore: firstQueryValue(query.runBefore),
      ledgerAfter: firstQueryValue(query.ledgerAfter),
      ledgerBefore: firstQueryValue(query.ledgerBefore),
      museUsageAfter: firstQueryValue(query.museUsageAfter),
      accountId: firstQueryValue(query.accountId),
    };
    res.json(await readDiagnosticsSummary(request));
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message === 'invalid section' || message === 'invalid date' || message === 'invalid day' || message === 'invalid cursor') {
      res.status(400).json({ error: { code: 'INVALID_QUERY' } });
      return;
    }
    res.status(503).json({ error: { code: 'READ_FAILED' } });
  }
});

router.get('/agent/remote/activity', authMiddleware, (req, res) => {
  if (!localOnly(req, res)) return;
  res.json(activitySnapshot());
});

// Restart must also see queued work, delegates and local background processes absent from the remote activity list.
// 只算本进程实际持有的运行 / 排队 / 委派(D5):共用 state.db 的 TUI 被强杀留下的 running 行、别的进程的行都不算,否则延后重启永远等不到空闲。
// resumable(D10)= 此刻停机会被自动续跑的本进程任务数(团队、ACP / 外部引擎、没有 hostRecovery 戳、TANGU_AUTO_RESUME=0、
// 有取消请求、换了账号的都不算;委派是 run 里的子任务,随它所在的 run 一起续,不单算)。旧引擎没有这个字段 = 能力未知。
router.get('/agent/remote/restart-status', authMiddleware, async (req, res) => {
  if (!localOnly(req, res)) return;
  try {
    const own = ownRunIds();
    let resumable = 0;
    for (const id of own) if (await wouldAutoResume(id)) resumable++;
    res.json({ tasks: own.length + activeDelegateCount(), processes: runningProcessCount(), resumable });
  } catch {
    res.status(503).json({ detail: 'Task status unavailable' });
  }
});

// Unattended update (desktop installIfIdle): the host's last engine check before it stops this engine. The count and the hold
// happen in one synchronous step (no await in between), so no run can start between "idle" and "held".
router.post('/agent/remote/restart-hold', authMiddleware, (req, res) => {
  if (!localOnly(req, res)) return;
  const raw = Number(req.body?.ttlMs);
  const ttlMs = Number.isFinite(raw) && raw > 0 ? Math.min(raw, RESTART_HOLD_MAX_MS) : 15_000;
  const tasks = ownRunIds().length + activeDelegateCount();
  const processes = runningProcessCount();
  if (tasks || processes) { res.status(409).json({ ok: false, reason: 'busy', tasks, processes }); return; }
  const holdId = acquireRestartHold(ttlMs, typeof req.body?.holdId === 'string' ? req.body.holdId : undefined);
  if (!holdId) { res.status(409).json({ ok: false, reason: 'held' }); return; }
  res.json({ ok: true, holdId, ttlMs });
});

router.post('/agent/remote/restart-hold/release', authMiddleware, (req, res) => {
  if (!localOnly(req, res)) return;
  const holdId = typeof req.body?.holdId === 'string' ? req.body.holdId : '';
  res.json({ ok: !!holdId && releaseRestartHold(holdId) });
});

router.get('/agent/remote/activity/events', authMiddleware, (req, res) => {
  if (!localOnly(req, res)) return;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  let ended = false;
  const safeWrite = (s: string): void => {
    if (ended || res.writableEnded) return;
    try { res.write(s); (res as any).flush?.(); } catch { /* socket closed */ }
  };
  const frame = (): void => safeWrite(`data: ${JSON.stringify({ type: 'snapshot', ...activitySnapshot() })}\n\n`);
  const unsub = onActivityChange(frame);
  const heartbeat = setInterval(() => safeWrite(': hb\n\n'), 15_000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();
  req.on('close', () => {
    ended = true;
    unsub();
    clearInterval(heartbeat);
  });
  safeWrite(': open\n\n');
  frame();
});

router.post('/agent/remote/estop', authMiddleware, async (req, res) => {
  if (!localOnly(req, res)) return;
  const source = typeof req.body?.source === 'string' && SOURCES.has(req.body.source) ? req.body.source : 'settings';
  // ① 无条件上闩(先于一切 await):此刻起新的非本机 run 在 dispatchRun 被拦 —— 哪怕主进程的锁文件还没写成
  latchRemoteLock();
  clearMuseCache();
  try {
    // ② 中止全部非本机 run(远程 / 通道 / 无人值守;本机交互 run 不动):
    //    a. 活动表里在飞的(已 dispatch,分类含中途染色)—— 同步先停;
    //    b. 活动表看不见的:排在同会话本机 run 后面的、刚起还没登记的(按 run 行现分类;排队中的直接终态化)。
    const registered = activitySnapshot().runs;
    const targets: EstopReport['aborted'] = registered.filter((r) => r.category !== 'local').map((r) => ({ runId: r.runId, sessionId: r.sessionId, category: r.category }));
    for (const r of targets) abortRun(r.runId, { reason: 'remote_estop' });
    targets.push(...await abortUnregisteredNonLocalRuns(new Set(registered.map((r) => r.runId)), 'remote_estop'));
    const ids = new Set(targets.map((r) => r.runId));
    // ③ 杀后台进程:非本机来源的全部 + 被中止 run 起的(本机起、后被染色的 run 起的进程 origin 仍是 local,靠 runId 命中)
    const killedProcesses = killProcessesWhere((p) => p.origin !== 'local' || (!!p.runId && ids.has(p.runId)));
    // ④ 撤回远端批准的 Muse 条目(还没跑的、以及带着它的周期刚被中止的:删掉、TODO 回 pending)
    let revertedEntries = 0;
    try { revertedEntries = await revertRemoteMuseEntries(ids); } catch (e: any) { console.warn('[remote] revert remote Muse entries failed:', e?.message || e); }
    // 等中止落定(不阻塞过久:3s 封顶,落不定的由各自的 finally 继续收尾)
    await Promise.all([...ids].map((id) => waitForRunSettlement(id, 3000).catch(() => false)));
    notifyActivity();
    console.log(`[remote] estop(${source}):中止 ${targets.length} 个非本机 run、结束 ${killedProcesses} 个后台进程、撤回 ${revertedEntries} 个远端批准的条目`);
    // 同一段闩内累计(闩编号变了 = 解锁过 / 引擎重启过 → 从零算)
    const latchId = remoteLatchId();
    if (!episode || episode.latchId !== latchId) episode = { latchId, aborted: new Map(), killedProcesses: 0, revertedEntries: 0 };
    for (const r of targets) episode.aborted.set(r.runId, r);
    episode.killedProcesses += killedProcesses;
    episode.revertedEntries += revertedEntries;
    const report: EstopReport = {
      ok: true, aborted: [...episode.aborted.values()], killedProcesses: episode.killedProcesses, revertedEntries: episode.revertedEntries, locked: remoteLocked(),
    };
    res.json(report);
  } catch (e: any) {
    // 闩已上;这里只可能是快照 / 中止本身出错 —— 如实回 500,主进程会在引擎下次 ready 时补发
    res.status(500).json({ detail: e?.message || 'estop failed', locked: true });
  }
});

router.post('/agent/remote/unlock', authMiddleware, (req, res) => {
  if (!localOnly(req, res)) return;
  if (!clearRemoteLatch()) {
    return res.status(409).json({ code: 'REMOTE_UNLOCK_NOT_CONFIRMED', detail: 'Unlock has not been confirmed on this computer.', lock: remoteLockState() });
  }
  notifyActivity();
  res.json({ ok: true, locked: remoteLocked() });
});

export default router;
