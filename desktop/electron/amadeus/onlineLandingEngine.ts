import { setTimeout as delay } from 'node:timers/promises'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import type { OnlineWriteReceipt } from '@amadeus-shared/onlineLanding'

type Sealed = { state: 'sealed'; receipts: OnlineWriteReceipt[]; uncertain: string[] }
type Connection = { url: string; token: string; pid: number | null; instance?: object }
export type LandingOutcome = 'cancelled' | 'committed'
export type OnlineLandingEngineLease = {
  result: Promise<Sealed | { state: 'busy' | 'unsupported' | 'failed' } | null>
  valid(): boolean
  renew(): Promise<boolean>
  release(outcome?: LandingOutcome): Promise<void>
}

const LEASE_MS = 20_000
export const ONLINE_LANDING_RENEW_MS = 5_000
const isPath = (value: unknown): value is string => typeof value === 'string' && value.length <= 512 &&
  value === value.trim().normalize('NFC') && value.split('/').every(part => part && part !== '.' && part !== '..' && !/[\\\x00-\x1f\x7f]/.test(part))

function isReceipt(value: unknown): value is OnlineWriteReceipt {
  const r = value as Partial<OnlineWriteReceipt> | null
  return !!r && isPath(r.path) && typeof r.fileId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(r.fileId) &&
    Number.isSafeInteger(r.seq) && r.seq! > 0 && typeof r.hash === 'string' && /^[a-f0-9]{64}$/.test(r.hash)
}

export function createOnlineLandingEngine(getEngine: () => Connection | null, fetchFn: typeof fetch = fetch) {
  return (ref: OnlineVaultRef, id: string): OnlineLandingEngineLease | null => {
    const engine = getEngine()
    if (!engine?.token || !/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(engine.url)) return null
    const current = () => {
      const live = getEngine()
      return live?.url === engine.url && live.token === engine.token && live.pid === engine.pid && live.instance === engine.instance
    }
    const expiry = () => Date.now() + LEASE_MS
    const post = async (action: string, deadline?: number, timeout = 3_000, result?: LandingOutcome) => {
      try {
        const response = await fetchFn(`${engine.url.replace(/\/$/, '')}/agent/amadeus/cutover/${action}`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
          headers: { Authorization: `Bearer ${engine.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ref, id, ...(deadline !== undefined ? { leaseMs: LEASE_MS, expiresAt: deadline } : {}), ...(result ? { outcome: result } : {}) }),
        })
        if (action === 'seal' && [400, 401, 403, 404].includes(response.status)) return { state: 'unsupported' }
        return response.ok ? await response.json() : null
      } catch { return null }
    }
    let confirmedUntil = expiry()
    let mayHoldUntil = confirmedUntil
    let outcome: 'sealed' | 'rejected' | undefined
    let closed = false
    let renewal: Promise<boolean> | undefined
    const valid = () => !closed && current() && Date.now() < confirmedUntil
    const result: OnlineLandingEngineLease['result'] = post('seal', confirmedUntil, LEASE_MS).then(reply => {
      if (reply?.state === 'sealed' && Array.isArray(reply.receipts) && reply.receipts.every(isReceipt) &&
          Array.isArray(reply.uncertain) && reply.uncertain.every(isPath)) {
        outcome = 'sealed'
        return { state: 'sealed', receipts: reply.receipts, uncertain: reply.uncertain }
      }
      if (reply?.state === 'busy' || reply?.state === 'unsupported' || reply?.state === 'failed') {
        outcome = 'rejected'
        return { state: reply.state }
      }
      return null
    })
    return {
      result, valid,
      renew: () => {
        if (!valid()) return Promise.resolve(false)
        if (renewal) return renewal
        const deadline = expiry()
        mayHoldUntil = deadline
        renewal = post('renew', deadline).then(reply => {
          if (reply?.ok !== true || closed) return false
          confirmedUntil = deadline
          return valid()
        }).finally(() => { renewal = undefined })
        return renewal
      },
      release: async (disposition = 'cancelled') => {
        closed = true
        if (outcome === 'rejected') return
        const release = () => post('unseal', undefined, 3_000, disposition)
        const sealHadAnswered = outcome === 'sealed'
        let reply = await release()
        if (reply?.ok === true || reply?.ok === false && sealHadAnswered) return
        if (!sealHadAnswered) {
          const late = await result
          if (late && late.state !== 'sealed') return
          if (late?.state === 'sealed') reply = await release()
        }
        if (reply?.ok !== true && !(reply?.ok === false && outcome === 'sealed')) await delay(Math.max(0, mayHoldUntil - Date.now()))
      },
    }
  }
}
