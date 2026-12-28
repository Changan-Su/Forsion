/**
 * httpWorkerHost —— thin worker 的 HostServices(无 pg、无 JWT_SECRET)。
 *
 * 取代 cloudWorkerHost:thin worker 不持库、不验 JWT。入站请求由**网关**(已验用户 token)注入受信头
 * `X-Forsion-User`,本中间件据此填 req.user;网关同时把 per-dispatch token 放 Authorization,
 * 本中间件把后续 handler 放进 HttpStateStore 的请求 ALS 作用域(供 handler 期 state 调用)。**入站信任靠网络隔离**
 * (仅网关可达 worker)。host.query 不被调用(状态全经 deps().state = HttpStateStore)。
 */
import type { RequestHandler } from 'express';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HostServices } from '../seams/hostServices.js';
import type { StateStore } from '../seams/stateStore.js';
import { createHttpStateStore, currentToken, runWithRequestToken } from '../services/stateStore/httpStateStore.js';

export function createHttpWorkerHost(opts?: { fleetSecret?: string }): { host: HostServices } {
  const fleetSecret = opts?.fleetSecret;
  if (!fleetSecret) {
    console.warn('[tangu-worker] 未配置 worker 配对密钥:入站仅靠网络隔离(仅网关可达),生产务必配对。');
  }
  const authMiddleware: RequestHandler = (req, res, next) => {
    // fleet 通道鉴权:证明请求来自网关(持同一 TANGU_FLEET_SECRET),再信任 X-Forsion-User。
    if (fleetSecret && req.headers['x-fleet-auth'] !== fleetSecret) {
      return res.status(401).json({ detail: 'Unauthorized (fleet auth)' });
    }
    const userId = req.headers['x-forsion-user'];
    if (!userId || typeof userId !== 'string') {
      return res.status(401).json({ detail: 'Unauthorized (missing trusted gateway context)' });
    }
    const role = (req.headers['x-forsion-role'] as string) || 'USER';
    const username = (req.headers['x-forsion-username'] as string) || 'tangu-user';
    (req as any).user = { userId, username, role };
    // 网关注入的 per-dispatch token(出站凭证)→ 请求 ALS 作用域,供 handler 期 state 调用取用;res 交过去是为了让它知道应答何时结束。
    // 无 Authorization 也要显式 undefined 作用域(不串上一个请求的,见 runWithRequestToken)。
    const auth = req.headers.authorization;
    runWithRequestToken(auth?.startsWith('Bearer ') ? auth.slice(7) : undefined, next, res);
  };

  const adminMiddleware: RequestHandler = (req, res, next) => {
    if ((req as any).user?.role !== 'ADMIN') return res.status(403).json({ detail: 'Forbidden' });
    next();
  };

  const unavailable = (): never => {
    throw new Error('host.query 在 thin worker 不可用:状态请经 deps().state(HttpStateStore)。');
  };

  const host: HostServices = {
    query: unavailable as any,
    getDbType: () => 'postgres',
    getNowSql: () => 'CURRENT_TIMESTAMP',
    getDateSql: (column: string) => `DATE(${column})`,
    getDateSubSql: (days: number) => `CURRENT_DATE - INTERVAL '${days} days'`,
    authMiddleware,
    adminMiddleware,
    log: (msg, ...a) => console.log('[tangu-worker]', msg, ...a),
    warn: (msg, ...a) => console.warn('[tangu-worker]', msg, ...a),
    error: (msg, ...a) => console.error('[tangu-worker]', msg, ...a),
  };
  return { host };
}

/**
 * thin worker 装配工厂:把 httpWorkerHost + HttpStateStore + httpBrain token 函数一并装好。
 * worker 插件用它构造 createTanguModule 的 host/state/brain(token)。
 */
/**
 * 解析本 worker 的**配对密钥**(一 worker 一密钥):env TANGU_WORKER_KEY > ~/.tangu/worker-key(持久) >
 * 自动生成并持久化。返回密钥 + 来源(供打印)+ 是不是这次新生成的。
 */
function resolveWorkerKey(explicit?: string): { key: string; source: string; generated: boolean } {
  if (explicit && explicit.trim()) return { key: explicit.trim(), source: 'env TANGU_WORKER_KEY', generated: false };
  const dir = process.env.TANGU_HOME || path.join(os.homedir(), '.tangu');
  const file = path.join(dir, 'worker-key');
  try {
    const k = readFileSync(file, 'utf8').trim();
    if (k) return { key: k, source: file, generated: false };
  } catch { /* 不存在 → 生成 */ }
  const k = randomBytes(24).toString('hex');
  try { mkdirSync(dir, { recursive: true }); writeFileSync(file, k + '\n', { mode: 0o600 }); } catch { /* 持久化失败也用 */ }
  return { key: k, source: `自动生成并持久化到 ${file}`, generated: true };
}

export function createThinWorker(cfg: { cloudUrl: string; workerKey?: string }): {
  host: HostServices;
  state: StateStore;
  /** 供 httpBrain.token:当前 run(ALS runId)的 per-dispatch token。 */
  brainToken: () => string;
  /** 实际生效的配对密钥(env 或生成持久值):供 worker 调网关 X-Fleet-Auth 闸的其它端点(如 profile-overrides)。 */
  workerKey: string;
} {
  const { key, source, generated } = resolveWorkerKey(cfg.workerKey);
  // admin 在「实例管理」登记本 worker 时填配对密钥,配对一致才放行。新生成的没有别处可查,打印一次;
  // 已有的只说来源:拿着它能从 server 读到这台节点的设置,里面可能有第三方沙箱的密钥,不留在每次启动的日志里。
  const line = '─'.repeat(66);
  console.log(`\n${line}`);
  console.log('[tangu-worker] 配对密钥 (WORKER KEY) —— 在 Forsion admin →「实例管理」登记本 worker 时填入「配对密钥」:');
  if (generated) console.log(`\n    ${key}\n`);
  console.log(`  来源: ${source}${generated ? '' : '(已有,不打印)'}`);
  console.log('  固定: 设 env TANGU_WORKER_KEY=<key>(否则用 ~/.tangu/worker-key 的持久值,重启不变)。');
  console.log(`${line}\n`);

  const { host } = createHttpWorkerHost({ fleetSecret: key });
  const state = createHttpStateStore({ cloudUrl: cfg.cloudUrl, fleetSecret: key,
    completionOutboxDir: path.join(process.env.TANGU_HOME || path.join(os.homedir(), '.tangu'), 'completion-outbox'),
  });
  return { host, state, brainToken: () => currentToken() ?? '', workerKey: key };
}
