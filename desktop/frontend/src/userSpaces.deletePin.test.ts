// @vitest-environment happy-dom
/**
 * 确认删掉的用户 Space 顺手摘出置顶组(置顶是持久键,不摘就永远留着一个没人的 id);删除失败不动置顶。
 */
import { beforeEach, expect, it } from 'vitest'
import { registerView, useRibbonStore } from '@lcl/engine'
import { deleteUserSpace, loadUserSpaces } from './userSpaces'

const recipe = (id: string) => JSON.stringify({ id, name: id, layout: { main: [{ type: 'pin-test:chat' }], left: [], right: [] } })
let failDelete = false

beforeEach(async () => {
  failDelete = false
  registerView({ type: 'pin-test:chat', displayName: () => 'chat', factory: () => null })
  ;(window as any).tangu = {
    spacesList: async () => [{ slug: 'pin-a', json: recipe('pin-a') }, { slug: 'pin-b', json: recipe('pin-b') }],
    spacesDelete: async () => { if (failDelete) throw new Error('disk full') },
    requestMainAction: () => {},
    appVersion: async () => '9.9.9',
  }
  await loadUserSpaces()
  useRibbonStore.setState({ pinReadFailed: false, pinnedTop: ['space:pin-a', 'space:tangu', 'space:pin-b'] })
})

it('删除成功:摘出置顶组(内存 + 持久键);删除失败:置顶原样', async () => {
  failDelete = true
  expect(await deleteUserSpace('pin-b')).toBe(false)
  expect(useRibbonStore.getState().pinnedTop).toEqual(['space:pin-a', 'space:tangu', 'space:pin-b'])
  failDelete = false
  expect(await deleteUserSpace('pin-a')).toBe(true)
  expect(useRibbonStore.getState().pinnedTop).toEqual(['space:tangu', 'space:pin-b'])
  expect(JSON.parse(localStorage.getItem('forsion_tangu_ribbon_pinned_top')!)).toEqual(['space:tangu', 'space:pin-b'])
})
