/** 签开拍凭证。格式和钥匙见 tangu-agent/src/contracts/shootPermit.ts。 */
import { createHmac, randomBytes } from 'node:crypto'
import { SHOOT_PERMIT_MS, shootPermitText, type ShootClaim } from '../../tangu-agent/src/contracts/shootPermit'

export function signShootPermit(key: Buffer, claim: ShootClaim, now = Date.now()): string {
  const exp = now + SHOOT_PERMIT_MS, nonce = randomBytes(16).toString('hex')
  return [exp, nonce, createHmac('sha256', key).update(shootPermitText(claim, exp, nonce)).digest('hex')].join('.')
}
