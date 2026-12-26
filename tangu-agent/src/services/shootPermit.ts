/**
 * 引擎这一侧的开拍凭证(格式见 contracts/shootPermit.ts)。
 * 桌面拉起的引擎一律要凭证,钥匙没到也要(那就都不收)。别的引擎(命令行起的、云端、手机自带的)没有主进程可签,不要。
 */
import type { IncomingHttpHeaders } from 'node:http';
import { readShootPermit, SHOOT_PERMIT_HEADER, type ShootClaim } from '../contracts/shootPermit.js';
import { parseRemoteOrigin } from './remoteOrigin.js';

let required = false;
let key: Buffer | null = null;
/** 用过的,记到它过期为止。 */
const used = new Map<string, number>();

export function requireShootPermits(): void { required = true; }

/** 桌面交来的钥匙(hex)。形状不对不收,返回是否收下。 */
export function setShootKey(hex: unknown): boolean {
  if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/.test(hex)) return false;
  key = Buffer.from(hex, 'hex');
  return true;
}

/** 这次开拍的凭证对不对。对的当场作废,同一张不能再用。远端来的只认请求头里的,本机来的只认请求体里的。 */
export function takeShootPermit(headers: IncomingHttpHeaders, press: { id: string; rev: number; quoteId: string | null }, permit: unknown): boolean {
  if (!required) return true;
  if (!key) return false;
  const claim: ShootClaim = parseRemoteOrigin(headers) ? { kind: 'relay', id: press.id } : { kind: 'press', ...press };
  const now = Date.now();
  const read = readShootPermit(key, claim, claim.kind === 'relay' ? headers[SHOOT_PERMIT_HEADER] : permit, now);
  if (!read || used.has(read.nonce)) return false;
  for (const [nonce, exp] of used) if (exp <= now) used.delete(nonce);
  used.set(read.nonce, read.exp);
  return true;
}

/** 仅测试。 */
export function resetShootPermitsForTests(): void { required = false; key = null; used.clear(); }
