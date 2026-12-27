/**
 * 接缝:HostServices —— DB / 鉴权中间件 / 日志 / SQL 方言。
 *
 * 与 server/src/microBackend/types.ts 的 MicroBackendHost 同构,故 microserver 模式下
 * Forsion 注入的 host 可直接当 HostServices 用(零适配);standalone 模式由 localHost 实现。
 */
import type { RequestHandler } from 'express';

export interface HostServices {
  /** PostgreSQL 查询(MySQL-style ? 占位符自动转 $1/$2…)。 */
  query<T = any>(sql: string, params?: any[]): Promise<T>;
  getDbType(): string;
  /** PGlite 也返回 postgres，但独占本地库，不参与外部 PostgreSQL 的跨实例迁移锁。 */
  readonly isPGlite?: boolean;
  getNowSql(): string;
  getDateSql(column: string): string;
  getDateSubSql(days: number): string;
  /** 可选:返回「column 早于 minutes 分钟前」的 SQL 片段(整数 minutes 内联,无注入)。
   *  缺省时 core 用 Postgres 形式(microserver/worker/外部 PG 皆为 PG,无需实现);
   *  仅 sqliteHost 覆写为 datetime() 形式。 */
  getOlderThanSql?(column: string, minutes: number): string;
  /** 可选:同步事务(只有本机 SQLite 实现)。fn 里用 run 同步执行语句(SELECT / RETURNING 回行,其余回空数组),
   *  整段 BEGIN IMMEDIATE … COMMIT,抛错整段回滚。fn 里不能 await —— 正是同步才保证别的异步任务插不进这段事务。
   *  没实现 = 调用方按各自的「可重放」退路逐条写(外部 PG / PGlite)。 */
  transactionSync?<T>(fn: (run: (sql: string, params?: any[]) => any[]) => T): T;
  /** 可选:异步事务(server 网关的 PostgreSQL 用一条独占连接实现)。fn 里只能用传进来的 q 执行语句(与 query 同口径:
   *  ? 占位符、回行数组),别再调全局 query —— 那会走别的连接、不在这段事务里。fn resolve = COMMIT,reject = ROLLBACK 并原样抛出。
   *  用处:外键要求「先建父行」、又不能让别人看见写了一半的父行(会话导入,services/sessionImport.ts)。
   *  没实现 = 调用方按各自的退路逐条写(本机 SQLite 没有外键约束,原路不变)。 */
  transaction?<T>(fn: (q: <R = any>(sql: string, params?: any[]) => Promise<R>) => Promise<T>): Promise<T>;

  /** 用户鉴权中间件(Bearer token)。 */
  authMiddleware: RequestHandler;
  /** 管理员鉴权中间件(需配合 authMiddleware)。 */
  adminMiddleware: RequestHandler;

  /** Only a local host may opt in to logging send timings. */
  readonly localSendTiming?: true;
  log(msg: string, ...args: any[]): void;
  warn(msg: string, ...args: any[]): void;
  error(msg: string, ...args: any[]): void;
}
