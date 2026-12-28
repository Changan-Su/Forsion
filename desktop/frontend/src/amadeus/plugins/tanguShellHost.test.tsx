// @vitest-environment happy-dom
// 外壳的旁聊挂点(TanguBtwHost,Root / MobileRoot 各一处)也挂名字入口的资料卡宿主(AgentCardHost):少了这一处,
// 主页「管理 Super Agent」等入口会因为没人接而一律整页跳,随用随走悄悄失效。
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { setTanguShell, TanguBtwHost, type TanguShell } from './tanguSeam'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
afterEach(() => setTanguShell(null))

const render = async (shell: Partial<TanguShell> | null) => {
  setTanguShell(shell as TanguShell | null)
  const box = document.createElement('div')
  const root = createRoot(box)
  await act(async () => { root.render(<TanguBtwHost page />) })
  const html = box.innerHTML
  act(() => root.unmount())
  return html
}

it('mounts the agent card host next to the side chat host', async () => {
  const html = await render({ BtwHost: ({ page }) => <i data-btw={page ? 'page' : 'float'} />, AgentCardHost: () => <i data-agent-card-host /> })
  expect(html).toContain('data-btw="page"')
  expect(html).toContain('data-agent-card-host')
})

it('still mounts the side chat alone, and nothing before Tangu hands its shell over', async () => {
  expect(await render({ BtwHost: () => <i data-btw="solo" /> })).toBe('<i data-btw="solo"></i>')
  expect(await render(null)).toBe('')
})
