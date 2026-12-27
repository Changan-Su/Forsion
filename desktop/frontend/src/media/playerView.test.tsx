// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { setMediaHost } from '@lcl/engine/media'
import type { Leaf } from '@lcl/engine'
import { MediaPlayerView } from './MediaPlayerView'
import { createMediaRuntime } from './runtime'
import { forgetPlayer } from './playerLease'

const space = vi.hoisted(() => ({ activeSpaceId: 'notes' }))
vi.mock('@lcl/engine', () => ({ useSpaceStore: { getState: () => space } }))

describe('independent media view', () => {
  it('loads only on submit, reclaims the session across Spaces and releases it on close', async () => {
    const leaf: Leaf = { id: 'test', type: 'media-player', params: {}, loc: 'main', setTitle: vi.fn(), setParams: vi.fn(), close: vi.fn() }
    const container = document.createElement('div')
    const root = createRoot(container)
    const r = createMediaRuntime(ref => ({ format: 'direct', url: ref.resourceId }))
    const detach = vi.fn()
    const attach = vi.fn(() => detach)
    r.register({ id: 'a', apiMajor: 1, probe: () => ['play'], prepare: () => attach })
    const dispose = setMediaHost(r.host)
    const render = async () => { await act(async () => root.render(<MediaPlayerView leaf={leaf} params={{}} />)) }
    try {
      await render()
      const enter = async (url: string) => {
        const input = container.querySelector<HTMLInputElement>('input[type=url]')!
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, url)
          input.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
      }
      expect(attach).not.toHaveBeenCalled()
      await enter('http://localhost/test.mp4')
      expect(attach).not.toHaveBeenCalled()
      await enter('https://media.example.org/movie.mp4')
      expect(attach).toHaveBeenCalledTimes(1)
      expect(leaf.setParams).not.toHaveBeenCalled()
      const video = container.querySelector('video')!
      expect(video).not.toBeNull()
      await enter('http://localhost/other.mp4')
      expect(container.querySelector('video')).toBe(video)
      expect(detach).not.toHaveBeenCalled()
      space.activeSpaceId = 'home'
      await act(async () => root.render(null))
      expect(detach).not.toHaveBeenCalled()
      await render()
      expect(container.querySelector('video')).toBeNull()
      await act(async () => root.render(null))
      space.activeSpaceId = 'notes'
      await render()
      expect(container.querySelector('video')).toBe(video)
      await enter('https://media.example.org/other.m3u8')
      expect(attach).toHaveBeenCalledTimes(2)
      expect(detach).toHaveBeenCalledTimes(1)
      await act(async () => root.render(null))
      expect(detach).toHaveBeenCalledTimes(2)
    } finally {
      await act(async () => root.unmount())
      forgetPlayer(JSON.stringify(['notes', leaf.id]))
      dispose()
    }
  })
})
