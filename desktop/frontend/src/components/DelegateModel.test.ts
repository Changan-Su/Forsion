// @vitest-environment happy-dom
/** 派子代理那一步:「子代理 · 名字 · 模型」。跑着看实时条目,重新打开对话看回报那一行;老引擎两处都没有就不画。 */
import * as React from 'react'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it } from 'vitest'
import { delegateRanOnLine } from '../../../../tangu-agent/src/contracts/delegateReceipt'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, React })
const { DelegateModel, delegateTarget } = await import('./DelegateModel')
const { useApp } = await import('../stores/appStore')
await import('../tangu/store/standalone')
const { setLocaleGlobal } = await import('../i18n')

const chip = (ev: Record<string, unknown>): string | null => {
  const host = document.createElement('div')
  act(() => createRoot(host).render(createElement(DelegateModel, { ev: { id: 'c1', name: 'delegate', done: true, ...ev } as any })))
  return host.querySelector('.t2-model-chip')?.textContent ?? null
}
beforeEach(() => {
  setLocaleGlobal('en')
  useApp.setState({ subChatsBySession: {}, agentDefs: [{ slug: 'coding', name: 'Coder' }] as any, modelsResp: { models: [{ id: 'k3', name: 'Kimi K3', provider: 'forsion' }], directProviders: [] } as any })
})

it('模型:实时条目优先,其次回报,都没有不画', () => {
  const result = `ok\n\n${delegateRanOnLine({ model: 'k3', thinking: 'low' })}\n[subagent id: 0a1b2c3d — it remembers this work]`
  expect(chip({ result })).toMatch(/^Kimi K3 · /)
  expect(chip({ result: 'ok' })).toBeNull()
  useApp.setState({ subChatsBySession: { p: [{ id: 's', kind: 'subagent', title: 'x', model: 'k3', toolCallId: 'c1', streaming: true, segs: [] }] } })
  expect(chip({ done: false })).toBe('Kimi K3')
  expect(chip({ id: 'c2', done: false })).toBeNull()
})
it('名字:点名的 Agent > 给起的名 > 任务第一行', () => {
  expect(delegateTarget({ agentSlug: 'coding', name: 'n', task: 't' })).toBe('Coder')
  expect(delegateTarget({ agentSlug: 'gone', task: 't' })).toBe('gone')
  expect(delegateTarget({ name: '找删除路径', task: 't' })).toBe('找删除路径')
  expect(delegateTarget({ task: 'line one\nline two' })).toBe('line one')
})
