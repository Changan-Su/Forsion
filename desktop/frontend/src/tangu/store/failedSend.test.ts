import { describe, expect, it } from 'vitest'
import { failReason } from './failedSend'

describe('发送失败留在原地', () => {
  it('原因:没状态码 = 连不上;402 / 余量字样 = 余量不足;其余带码 = 被拒', () => {
    expect(failReason(new TypeError('Failed to fetch'))).toBe('offline')
    expect(failReason(Object.assign(new Error('Payment required'), { status: 402 }))).toBe('quota')
    expect(failReason(Object.assign(new Error('余量不足,请充值'), { status: 403 }))).toBe('quota')
    expect(failReason(Object.assign(new Error('engine unreachable'), { status: 503 }))).toBe('refused')
    expect(failReason('boom')).toBe('offline')
  })
})

it('blocks sending until the engine confirms every workspace file', async () => {
  const { requireUploaded } = await import('./failedSend')
  const failed = { success: true, saved: 0, total: 1, errors: ['docker ps: timeout'] }
  expect(() => requireUploaded(failed, 1)).toThrow('docker ps: timeout')
  expect(() => requireUploaded({ ...failed, saved: 1, total: 2 }, 2)).toThrow()
  expect(() => requireUploaded({ ...failed, saved: 1, errors: [] }, 2)).toThrow()
  expect(() => requireUploaded({ ...failed, saved: 1, errors: [] }, 1)).not.toThrow()
})
