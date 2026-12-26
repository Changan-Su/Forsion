/**
 * HTTP 垫片:鉴权中间件 + AuthRequest 类型,收敛到注入的 host。
 * 中间件用 lazy 包装(把 deps() 推迟到请求时),故路由可在装配前的 import 期就构造。
 */
import type { Request, RequestHandler, Response } from 'express';
import { deps } from '../seams/runtime.js';
import { currentRequestIsRemote, runWithRemoteRequest } from '../seams/runContext.js';

/** 与 Forsion AuthRequest 同构:core 只读 req.user.userId(其余字段透传)。 */
export interface AuthRequest extends Request {
  user?: { userId: string; username?: string; role?: string; [k: string]: any };
}

/** 异常原文可能含本机路径。远端请求和会转发给外部工具的响应只用固定提示。 */
export function sendInternalError(
  res: Response, error: unknown, fallback: string,
  options: { fixedDetail?: boolean; unreadable?: true } = {},
): void {
  let message: string | undefined;
  try {
    const value = (error as { message?: unknown } | null)?.message;
    if (typeof value === 'string' && value.trim()) message = value;
    const original = typeof error === 'string' ? error : message;
    if (original) console.error('[agent-core]', fallback, original);
  } catch {
    // 读取异常消息或写日志失败时，仍要结束请求。
  }
  if (res.headersSent || res.writableEnded) return;
  const detail = currentRequestIsRemote() || options.fixedDetail ? fallback : message ?? fallback;
  res.status(500).json(options.unreadable ? { detail, unreadable: true } : { detail });
}

/** 用户鉴权中间件(lazy → deps().host.authMiddleware)。 */
export const authMiddleware: RequestHandler = (req, res, next) =>
  runWithRemoteRequest(req.headers['x-forsion-remote'] !== undefined, () => deps().host.authMiddleware(req, res, next));

/** 管理员鉴权中间件(lazy → deps().host.adminMiddleware)。 */
export const adminMiddleware: RequestHandler = (req, res, next) =>
  runWithRemoteRequest(req.headers['x-forsion-remote'] !== undefined, () => deps().host.adminMiddleware(req, res, next));
