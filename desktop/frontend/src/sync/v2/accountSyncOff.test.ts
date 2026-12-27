import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

async function load(accountSync: boolean | undefined) {
  vi.resetModules()
  vi.stubGlobal('window', { tangu: { accountSync, cloudFetch: async () => ({ status: 200 }) } })
  return import('./mode')
}

describe('不参加账号同步的那份 Forsion 的界面', () => {
  it('同步通道没注册时不当成「老 Extend」:新旧两套同步入口都不给,之后的读数也改不动', async () => {
    const m = await load(false)
    expect(m.syncModeNow()).toBe('disabled')
    m.setSyncMode({ mode: 'legacy', compatReason: 'old-extend' })
    expect([m.syncModeNow(), m.isLegacySync(), m.isFullSync()]).toEqual(['disabled', false, false])
  })

  it('老宿主、网页、手机没有这个字段 = 照常', async () => {
    const m = await load(undefined)
    m.setSyncMode({ mode: 'legacy', compatReason: 'old-extend' })
    expect(m.isLegacySync()).toBe(true)
  })

  it('订阅的拓展存在账号里:这一份的商店不显示,也不去问;普通的那份照常', async () => {
    const cloudFetch = vi.fn(async () => ({ status: 200, json: { market_addons: true } }))
    for (const [accountSync, on, calls] of [[false, false, 0], [true, true, 1]] as const) {
      vi.resetModules()
      vi.stubGlobal('window', { tangu: { accountSync, cloudFetch } })
      const { marketAddonsSupported } = await import('../../services/marketAddons')
      expect(await marketAddonsSupported()).toBe(on)
      expect(cloudFetch).toHaveBeenCalledTimes(calls)
    }
  })
})
