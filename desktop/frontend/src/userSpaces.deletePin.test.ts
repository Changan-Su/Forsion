// @vitest-environment happy-dom
/**
 * 确认删掉的用户 Space 顺手摘出置顶组(置顶是持久键,不摘就永远留着一个没人的 id);删除失败不动置顶。
 */
import { beforeEach, expect, it, vi } from 'vitest'
import { registerView, useRibbonStore } from '@lcl/engine'
import { deleteUserSpace, loadUserSpaces } from './userSpaces'

const recipe = (id: string) => JSON.stringify({ id, name: id, layout: { main: [{ type: 'pin-test:chat' }], left: [], right: [] } })
let failDelete = false

beforeEach(async () => {
  localStorage.clear()
  failDelete = false
  registerView({ type: 'pin-test:chat', displayName: () => 'chat', factory: () => null })
  ;(window as any).tangu = {
    spacesList: async () => [{ slug: 'pin-a', json: recipe('pin-a') }, { slug: 'pin-b', json: recipe('pin-b') }],
    spacesDelete: vi.fn(async () => { if (failDelete) throw new Error('disk full'); return { ok: true } }),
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
  expect(JSON.parse(localStorage.getItem('forsion_tangu_ribbon_v3')!).pinnedTop).toEqual(['space:tangu', 'space:pin-b'])
})

it('另一窗口刚追加置顶时只清掉已删除的 Space', async () => {
  const key = 'forsion_tangu_ribbon_v3'
  localStorage.setItem(key, JSON.stringify({ seeded: true, folders: [], pinnedTop: ['space:pin-a', 'space:new'] }))
  expect(await deleteUserSpace('pin-a')).toBe(true)
  expect(JSON.parse(localStorage.getItem(key)!).pinnedTop).toEqual(['space:new'])
})

it('持久化失败或锁不可用时不删除目录,恢复后重试不残留置顶', async () => {
  const key = 'forsion_tangu_ribbon_v3'
  const raw = JSON.stringify({ seeded: true, folders: [], pinnedTop: ['space:pin-a', 'space:other'] })
  localStorage.setItem(key, raw)
  const lock = vi.spyOn(navigator, 'locks', 'get').mockReturnValue({ request: () => Promise.reject(Error('locked')) } as unknown as LockManager)
  try { expect(await deleteUserSpace('pin-a')).toBe(false) } finally { lock.mockRestore() }
  const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('quota') })
  try { expect(await deleteUserSpace('pin-a')).toBe(false) } finally { spy.mockRestore() }
  expect(window.tangu!.spacesDelete).not.toHaveBeenCalled()
  expect(localStorage.getItem(key)).toBe(raw)
  failDelete = true
  expect(await deleteUserSpace('pin-a')).toBe(false)
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject(JSON.parse(raw))
  failDelete = false
  expect(await deleteUserSpace('pin-a')).toBe(true)
  expect(JSON.parse(localStorage.getItem(key)!).pinnedTop).toEqual(['space:other'])
  await loadUserSpaces()
  expect(useRibbonStore.getState().pinnedTop).not.toContain('space:pin-a')
})

it('普通项的排序和收纳夹也受保护,写失败不删目录', async () => {
  const key = 'forsion_tangu_ribbon_v3'
  const folder = { id: 'folder:f', name: 'f', zone: 'top', items: ['space:pin-a', 'other'] }
  localStorage.setItem(key, JSON.stringify({ seeded: true, pinnedTop: [], folders: [folder], order: ['space:pin-b', folder.id] }))
  const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('quota') })
  try { expect(await deleteUserSpace('pin-a')).toBe(false) } finally { spy.mockRestore() }
  expect(window.tangu!.spacesDelete).not.toHaveBeenCalled()
  expect(await deleteUserSpace('pin-a')).toBe(true)
  expect(await deleteUserSpace('pin-b')).toBe(true)
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ folders: [{ items: ['other'] }], order: [folder.id] })
})
