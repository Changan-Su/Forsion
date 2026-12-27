/**
 * 验开拍凭证。格式见 contracts/shootPermit.ts。
 * 桌面拉起的引擎一律要凭证,钥匙没到就都不收。别的引擎(命令行起的、云端、手机自带的)没有主进程可签,不要。
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { SHOOT_PERMIT_HEADER, shootPermitText, type ShootClaim } from '../contracts/shootPermit.js';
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

/**
 * 这次开拍的凭证不对就给出原因,对的当场作废(同一张不能再用)并返回 null。
 * 远端来的只认请求头里的,本机来的只认请求体里的。
 */
export function refuseShoot(headers: IncomingHttpHeaders, press: { id: string; rev: number; quoteId: string | null }, given: unknown): 'press_required' | 'app_outdated' | null {
  if (!required) return null;
  if (!key) return 'app_outdated'; // 桌面太旧,还不会交钥匙
  const claim: ShootClaim = parseRemoteOrigin(headers) ? { kind: 'relay', id: press.id } : { kind: 'press', ...press };
  const permit = claim.kind === 'relay' ? headers[SHOOT_PERMIT_HEADER] : given;
  const [, until, nonce, mac] = (typeof permit === 'string' && /^(\d{13})\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(permit)) || [];
  const exp = Number(until), now = Date.now();
  if (!mac || !timingSafeEqual(Buffer.from(mac, 'hex'), createHmac('sha256', key).update(shootPermitText(claim, exp, nonce)).digest())) return 'press_required';
  if (exp <= now || used.has(nonce)) return 'press_required';
  for (const [n, end] of used) if (end <= now) used.delete(n);
  used.set(nonce, exp);
  return null;
}

/** 仅测试。 */
export function resetShootPermitsForTests(): void { required = false; key = null; used.clear(); }
