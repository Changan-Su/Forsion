/**
 * 开拍凭证。桌面主进程签,它拉起的引擎验(services/shootPermit.ts):在这样的引擎上,只有本机令牌开不了拍。
 * 钥匙每次拉起引擎换一把,只经主进程到引擎的 stdin 交(core/hostChannel.ts),不进环境变量、命令行参数和 HTTP。
 *   press = 用户在这台电脑的界面上按了按钮。绑单子、版本和报价,放请求体的 permit。
 *   relay = 登录同一账号的别的设备经 unitWeb 来的。unitWeb 只看路径,所以只绑单子,放请求头。
 * 每张只用一次,PERMIT_MS 后过期。
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export type ShootClaim = { kind: 'press'; id: string; rev: number; quoteId: string | null } | { kind: 'relay'; id: string };
export const SHOOT_PERMIT_HEADER = 'x-forsion-shoot-permit';
const PERMIT_MS = 60_000;

const macOf = (key: Buffer, c: ShootClaim, exp: string, nonce: string): Buffer =>
  createHmac('sha256', key).update(JSON.stringify(c.kind === 'press' ? ['press', c.id, c.rev, c.quoteId, exp, nonce] : ['relay', c.id, exp, nonce])).digest();

export function signShootPermit(key: Buffer, claim: ShootClaim, now = Date.now()): string {
  const exp = String(now + PERMIT_MS), nonce = randomBytes(16).toString('hex');
  return [exp, nonce, macOf(key, claim, exp, nonce).toString('hex')].join('.');
}

/** 认得就给出它的编号和过期时间(由引擎记下用过的),否则 null。 */
export function readShootPermit(key: Buffer, claim: ShootClaim, permit: unknown, now = Date.now()): { nonce: string; exp: number } | null {
  const [, exp, nonce, mac] = (typeof permit === 'string' && /^(\d{13})\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(permit)) || [];
  if (!mac || !timingSafeEqual(Buffer.from(mac, 'hex'), macOf(key, claim, exp, nonce)) || Number(exp) <= now) return null;
  return { nonce, exp: Number(exp) };
}
