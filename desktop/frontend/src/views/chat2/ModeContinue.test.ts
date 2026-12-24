// @vitest-environment happy-dom
/** 「用新版本继续」:只认真人点;正在回答时不换;多了工具或审批更松先写明;老会话没存名单就列全部;换成功后药丸不再显示过期。 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { EnginePluginMode, ModeGrant } from '../chatModes'

const go = vi.hoisted(() => vi.fn())
vi.mock('../../services/backendService', async (real) => ({ ...(await real<object>()), continueSessionMode: go }))
vi.mock('../../services/engine/targets', async (real) => ({ ...(await real<object>()), targetForSession: () => ({ key: 'home', base: '' }) }))
await import('../../tangu/store/standalone')
const { useApp } = await import('../../stores/appStore')
const { useModeContinue } = await import('./ModeContinue')
const { modeAdditions } = await import('../chatModes')
const { setLocaleGlobal } = await import('../../i18n')

const grant = (over: Partial<ModeGrant> = {}): ModeGrant => ({ host: ['read_file', 'generate_video'], own: ['board'], approvalCeiling: 'readonly', ...over })
const mode = (g: ModeGrant): EnginePluginMode => ({ id: 'plugin:studio/create', plugin: 'studio', mode: 'create', name: { zh: '创作', en: 'Media' }, fingerprint: 'new', kind: 'fact', tools: { host: g.host, own: g.own }, memoryWrite: 'none', approvalCeiling: g.approvalCeiling, facing: ['none'], off: [], contract: '', official: true, grant: g })

function Pill({ m, had, running, sid = 's1' }: { m: EnginePluginMode; had: unknown; running?: boolean; sid?: string }) {
  const c = useModeContinue(sid, m, had, !!running)
  return React.createElement('div', null, React.createElement('button', { id: 'pill', onClick: (e: React.MouseEvent) => c.press(e.nativeEvent) }), c.dialog)
}
let host: HTMLDivElement, root: Root
const draw = (p: Parameters<typeof Pill>[0]) => act(async () => { root.render(React.createElement(Pill, p)) })
const tap = (el: Element, real = true) => act(async () => { const e = new MouseEvent('click', { bubbles: true }); if (real) Object.defineProperty(e, 'isTrusted', { value: true }); el.dispatchEvent(e) })
const pill = () => host.querySelector('#pill')!
const dialog = () => document.querySelector<HTMLElement>('[data-mode-continue]')
const confirm = () => [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === '用新版本继续')!

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocaleGlobal('zh')
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] })
  go.mockReset().mockResolvedValue({ agent_config: { mode: 'plugin:studio/create', modeFingerprint: 'new', modeGrant: grant() } })
  useApp.setState({ configBySession: { s1: { modeFingerprint: 'old', cwd: '/w' } as never }, toast: vi.fn() as never, refreshPluginModes: vi.fn(async () => {}) })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

it('没多什么:点一下就换,本地配置跟着换', async () => {
  await draw({ m: mode(grant()), had: grant() })
  await tap(pill())
  expect(dialog()).toBeNull()
  expect(go.mock.calls[0].slice(1)).toEqual(['s1', 'new'])
  expect(useApp.getState().configBySession.s1).toMatchObject({ modeFingerprint: 'new', modeGrant: grant(), cwd: '/w' })
})
it('脚本点的不算;正在回答时不换', async () => {
  await draw({ m: mode(grant()), had: grant() })
  await tap(pill(), false)
  await draw({ m: mode(grant()), had: grant(), running: true })
  await tap(pill())
  expect(go).not.toHaveBeenCalled()
  expect(useApp.getState().toast).toHaveBeenCalledTimes(1)
})
it('多了工具、审批更松:先写明多了什么,点确认才换', async () => {
  await draw({ m: mode(grant({ host: ['read_file', 'generate_video', 'generate_image', 'load_tools'], approvalCeiling: 'auto-edit' })), had: grant() })
  await tap(pill())
  expect(go).not.toHaveBeenCalled()
  expect(dialog()!.dataset.modeContinue).toBe('more')
  expect([...dialog()!.querySelectorAll('li')].map((x) => x.textContent)).toEqual(['画图（会用额度）', '不逐个问你就能改工作区里的文件'])
  await tap(confirm(), false)
  expect(go, '脚本点确认也不算').not.toHaveBeenCalled()
  await tap(pill()); await tap(confirm())
  expect(go).toHaveBeenCalledTimes(1)
})
it('老会话没存过名单:列出新版本的全部', async () => {
  await draw({ m: mode(grant()), had: undefined })
  await tap(pill())
  expect(dialog()!.dataset.modeContinue).toBe('all')
  expect([...dialog()!.querySelectorAll('li')].map((x) => x.textContent)).toEqual(['读文件', '出视频卡，你点开拍才拍', 'board', '动手改东西之前先问你'])
})
it('框开着换了会话:收掉', async () => {
  const m = mode(grant({ own: ['board', 'extra'] }))
  await draw({ m, had: grant() }); await tap(pill())
  expect(dialog()).not.toBeNull()
  await draw({ m, had: grant(), sid: 's2' })
  expect(dialog()).toBeNull()
})
it('引擎拒了:说明白,插件又更新过就重拉清单,本地配置不动', async () => {
  go.mockRejectedValue(Object.assign(new Error('x'), { code: 'mode_changed' }))
  await draw({ m: mode(grant()), had: grant() }); await tap(pill())
  expect(useApp.getState().refreshPluginModes).toHaveBeenCalled()
  expect((useApp.getState().configBySession.s1 as Record<string, unknown>).modeFingerprint).toBe('old')
})
it('名单比对:读不出的旧名单按没有算;变少不算多', () => {
  for (const bad of [{ host: 'x' }, grant({ approvalCeiling: 'full' }), grant({ own: [1] as never })]) expect(modeAdditions(bad, mode(grant()))).toMatchObject({ known: false, ceiling: 'readonly' })
  expect(modeAdditions(grant({ host: ['read_file', 'generate_video', 'edit_image'], approvalCeiling: 'auto-edit' }), mode(grant()))).toEqual({ known: true, tools: [], ceiling: null })
})
