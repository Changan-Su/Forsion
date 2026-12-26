/** 开拍凭证在主进程的一半。格式和钥匙见 tangu-agent/src/contracts/shootPermit.ts。 */
import { createHmac, randomBytes } from 'node:crypto'
import { SHOOT_PERMIT_MS, shootPermitText, type ShootClaim } from '../../tangu-agent/src/contracts/shootPermit'

export function signShootPermit(key: Buffer, claim: ShootClaim, now = Date.now()): string {
  const exp = now + SHOOT_PERMIT_MS, nonce = randomBytes(16).toString('hex')
  return [exp, nonce, createHmac('sha256', key).update(shootPermitText(claim, exp, nonce)).digest('hex')].join('.')
}

/** 单子在账号下另一台电脑上时,凭证由那台签,它看不到这边有没有人按。所以这边先登记按过的单子,中转口(unitRelay.ts)放行一次就划掉。 */
const pressed = new Map<string, number>()
export function notePress(ticketId: string, now = Date.now()): void {
  for (const [id, until] of pressed) if (until <= now) pressed.delete(id)
  pressed.set(ticketId, now + SHOOT_PERMIT_MS)
}
export function takePress(ticketId: string, now = Date.now()): boolean {
  const until = pressed.get(ticketId)
  pressed.delete(ticketId)
  return !!until && until > now
}
