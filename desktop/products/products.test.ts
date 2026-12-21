/** 产品档案:默认档案值级锁死 + 结构校验。2026-07-05 产品名正式改 Forsion(appId 刻意保留=Windows 升级链锚点)。 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { resolveProduct, type ProductProfile } from '../shared/product'
import { nativeFeatureEnabled } from '../shared/nativeFeatures'

const load = (id: string): Record<string, unknown> => JSON.parse(readFileSync(join(__dirname, `${id}.json`), 'utf8'))

describe('产品档案', () => {
  it('部署档案可在运行时选择,显式发行档案优先;Unit 不依赖 agent 引擎', () => {
    const runtime = { id: 'basic', displayName: 'Basic', defaultSpace: 'admin', spaces: [], agentBackend: false, market: false, unit: true }
    expect(resolveProduct(undefined, runtime)).toEqual(runtime)
    const release = { ...runtime, id: 'standalone', unit: false }
    expect(resolveProduct(release, runtime)).toEqual(release)
    expect(resolveProduct().spaces).toEqual(load('forsion').spaces)
    expect(resolveProduct().unit).toBe(true)
  })

  it('默认档案 forsion = 现状全家桶(值级锁死)', () => {
    expect(load('forsion')).toEqual({
      id: 'forsion',
      displayName: 'Forsion',
      appId: 'com.forsion.tangu-desktop2',
      productName: 'Forsion',
      artifactPrefix: 'Forsion',
      defaultSpace: 'tangu',
      spaces: ['home', 'tangu', 'inbox', 'amadeus', 'calendar', 'coding', 'artificial', 'automation', 'muse', 'public'],

      agentBackend: true,
      market: true,
    })
  })

  it('amadeus 单品:无 agent 后端/无市场/amadeus + calendar space', () => {
    const p = load('amadeus')
    expect(p.agentBackend).toBe(false)
    expect(p.market).toBe(false)
    expect(p.spaces).toEqual(['amadeus', 'calendar'])
    expect(p.defaultSpace).toBe('amadeus')
  })

  it('定制档案可只安装 Tangu 入口，同时保留 Provider 设置所需的后端能力', () => {
    // 定制构建由发布流水线注入 ProductProfile。不要把这组能力写进 basic.json，
    // 否则会让不带 Tangu 的 Basic 发行版获得本机引擎和模型密钥入口。
    const custom: ProductProfile = {
      id: 'custom', displayName: 'Custom', defaultSpace: 'home', spaces: [],
      nativeFeatures: ['tangu'], agentBackend: true, market: false,
    }
    const profile = resolveProduct(custom)
    expect(nativeFeatureEnabled(profile, 'tangu')).toBe(true)
    expect(profile.agentBackend).toBe(true)
    expect(profile.unit).toBe(true)
  })

  it('全部档案:id=文件名 / defaultSpace ∈ spaces / 打包身份字段齐全', () => {
    for (const f of readdirSync(__dirname).filter((x) => x.endsWith('.json'))) {
      const p = load(f.replace(/\.json$/, ''))
      expect(p.id).toBe(f.replace(/\.json$/, ''))
      expect(p.spaces).toContain(p.defaultSpace)
      for (const k of ['displayName', 'appId', 'productName', 'artifactPrefix'] as const) expect(typeof p[k]).toBe('string')
      for (const k of ['agentBackend', 'market'] as const) expect(typeof p[k]).toBe('boolean')
    }
  })
})
