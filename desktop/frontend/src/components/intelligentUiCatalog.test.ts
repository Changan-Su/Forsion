// @vitest-environment happy-dom
// 组件目录(#1087)× 原生渲染器:目录里每个块 / 动作种类,拿它自己的最小示例真渲染一遍,块里得画出东西。
// 新组件(#1088 起)只登记目录、忘了在 IntelligentUi.tsx 的 draw() 里加分支时,这里红(validator 已认、渲染端空白)。
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { IntelligentUi } from './IntelligentUi'
import { UI_CATALOG } from '../../../../tangu-agent/src/contracts/intelligentUiCatalog'
import type { ToolEvent } from '../types'

// 客户端渲染:应用卡读的是外部 store(useSyncExternalStore),服务端渲染画不了
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const html = (doc: unknown): string => {
  const host = document.createElement('div'), root = createRoot(host)
  act(() => root.render(React.createElement(IntelligentUi, {
    event: { id: 'call-1', name: 'intelligent_ui', arguments: JSON.stringify({ document: JSON.stringify(doc) }), done: true, result: 'Intelligent UI rendered: x', isError: false } as unknown as ToolEvent,
    live: false,
  })))
  const out = host.innerHTML
  act(() => root.unmount())
  return out
}

describe('every catalogued component has a renderer branch', () => {
  for (const e of UI_CATALOG) if (e.slot === 'block' || e.slot === 'action') it(`${e.slot} ${e.kind}`, () => {
    const doc = { version: e.gate.version, id: 'doc', title: 'Doc', inputs: [], resources: [], ...e.example }
    const out = html(doc)
    expect(out).toContain('data-document-id="doc"')
    const blocks = (e.example.blocks as { id: string; kind: string }[]).filter(b => e.slot === 'action' ? b.kind === 'actions' : b.kind === e.kind)
    for (const b of blocks) {
      const at = out.indexOf(`data-block-id="${b.id}"`)
      expect(at, `${b.kind} ${b.id}`).toBeGreaterThan(0)
      expect(out.slice(out.indexOf('>', at) + 1).startsWith('</div>'), `${b.kind} ${b.id} rendered empty`).toBe(false)
    }
    // 动作只钉「画出了可点的东西」:渲染端把不认识的动作也画成模型按钮,新动作种类缺分支在这里抓不到,要在它自己的测试里钉
    if (e.slot === 'action') expect(out).toMatch(/<(button|a)\b/)
  })
})
