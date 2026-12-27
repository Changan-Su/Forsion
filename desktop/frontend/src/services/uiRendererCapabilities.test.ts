// #1085:每端只报自己渲染得了的卡片能力。手机 App 报原生文档 v1 / v2(同一份 IntelligentUi 渲染件),
// 不报 HTML 卡的随包库、不报小组件、不送应用卡目录。三端都参与逐轮形式选择。
import { describe, expect, it } from 'vitest'
import { sendsAppCardCatalog, uiRendererCapabilities } from './uiRendererCapabilities'

describe('uiRendererCapabilities', () => {
  it('reports native documents on the phone app, and nothing that needs model HTML or widgets', () => {
    expect(uiRendererCapabilities('mobile')).toEqual(['intelligent-ui.v1', 'intelligent-ui.v2', 'intelligent-ui-data.v1', 'intelligent-ui-inputs.v1', 'intelligent-ui-form.v1', 'intelligent-ui-layers.v1'])
    expect(sendsAppCardCatalog('mobile')).toBe(false)
  })
  it('announces answer form selection on desktop and web and withholds cloud actions before discovery', () => {
    expect(uiRendererCapabilities('desktop')).toEqual(['intelligent-ui.v1', 'intelligent-ui.v2', 'intelligent-ui-data.v1', 'intelligent-ui-inputs.v1', 'intelligent-ui-libs.v1', 'intelligent-ui-receipts.v1', 'widget.v1', 'intelligent-ui-actions.v1', 'intelligent-ui-form.v1', 'intelligent-ui-layers.v1'])
    expect(uiRendererCapabilities('web')).toEqual(['intelligent-ui.v1', 'intelligent-ui.v2', 'intelligent-ui-data.v1', 'intelligent-ui-inputs.v1', 'intelligent-ui-libs.v1', 'intelligent-ui-receipts.v1', 'intelligent-ui-form.v1', 'intelligent-ui-layers.v1'])
    expect(sendsAppCardCatalog('desktop')).toBe(true)
    expect(sendsAppCardCatalog('web')).toBe(true)
  })
  it.each(['web', 'mobile'] as const)('adds only actions to %s after discovery', platform => {
    const ready = uiRendererCapabilities(platform, true)
    expect(ready).toContain('intelligent-ui-actions.v1')
    expect(ready.filter(x => x !== 'intelligent-ui-actions.v1')).toEqual(uiRendererCapabilities(platform))
  })
  // 老引擎先截前 16 项:新能力排在每端列表最后,agentRunService 又把界面能力整段放在 client_capabilities 最后
  it.each(['desktop', 'web', 'mobile'] as const)('lists intelligent-ui-layers.v1 last on %s, with or without cloud actions', platform => {
    for (const cloud of [false, true]) expect(uiRendererCapabilities(platform, cloud).at(-1)).toBe('intelligent-ui-layers.v1')
  })
  it('fits the engine handshake format, which drops anything else silently', () => {
    for (const p of ['desktop', 'web', 'mobile'] as const) for (const c of uiRendererCapabilities(p)) expect(c).toMatch(/^[a-z][a-z0-9-]{0,23}\.[a-z0-9-]{1,16}$/)
  })
})
