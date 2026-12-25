import { describe, expect, it } from 'vitest'
import { resolveEngineMode } from './engineMode'

const desktop = { engineAvailable: true }

describe('resolveEngineMode', () => {
  it('没选过模式 → 内置引擎', () => {
    expect(resolveEngineMode({}, desktop)).toBe('managed')
    expect(resolveEngineMode({}, { ...desktop, envBackendUrl: ' ' })).toBe('managed')
  })
  it('选过的原样保留', () => {
    expect(resolveEngineMode({ mode: 'external' }, desktop)).toBe('external')
    expect(resolveEngineMode({ mode: 'managed', backendUrl: 'http://lan:8787' }, { ...desktop, envBackendUrl: 'http://x' })).toBe('managed')
    expect(resolveEngineMode({ mode: 'unit' }, desktop)).toBe('managed')
  })
  it('保存过外部连接、没有 mode 的老配置 → 仍是外部(地址清空、只存了令牌的也是)', () => {
    expect(resolveEngineMode({ backendUrl: 'http://localhost:8787' }, desktop)).toBe('external')
    expect(resolveEngineMode({ backendUrl: '' }, desktop)).toBe('external')
  })
  it('读不出来 / 不认识的值 → 不起内置引擎', () => {
    expect(resolveEngineMode(undefined, desktop)).toBe('external')
    expect(resolveEngineMode({ mode: 'later' }, desktop)).toBe('external')
    expect(resolveEngineMode({ mode: null }, desktop)).toBe('external')
  })
  it('环境变量给了外部地址,或产品不带引擎 / 在沙箱里 → 外部', () => {
    expect(resolveEngineMode({}, { ...desktop, envBackendUrl: 'http://127.0.0.1:9' })).toBe('external')
    expect(resolveEngineMode({}, { engineAvailable: false })).toBe('external')
  })
})
