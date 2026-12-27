// @vitest-environment happy-dom
import { act, createElement, useEffect, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmbedResolved } from '@amadeus-shared/ipc'
import type { BlockEditorProps } from '../blocks/registry'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type PendingRequest = {
  wire: string
  pagePath: string
  resolve: (value: EmbedResolved | null) => void
  reject: (reason?: unknown) => void
}

const harness = vi.hoisted(() => ({
  requests: [] as PendingRequest[],
  api: { resolveEmbed: vi.fn() },
}))

vi.mock('../api', () => ({ amadeus: harness.api }))

const { CrossNoteEmbed, updateEmbedDisplayState } = await import('./embedLayer')
const { registerBlockType } = await import('../blocks/registry')
const { usePageStore } = await import('../store/pageStore')

const resolved = (content: string, patch: Partial<EmbedResolved> = {}): EmbedResolved => ({
  owner: 'Notes/Source.md',
  type: 'markdown',
  content,
  ...patch,
})

const flush = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

const settlePending = async (value: EmbedResolved | null): Promise<void> => {
  const pending = harness.requests.splice(0)
  await act(async () => {
    pending.forEach((request) => request.resolve(value))
    await flush()
  })
}

const rejectPending = async (): Promise<void> => {
  const pending = harness.requests.splice(0)
  await act(async () => {
    pending.forEach((request) => request.reject(new Error('resolve failed')))
    await flush()
  })
}

const fakeEditor = (onMount: () => void, onUnmount: () => void): ((props: BlockEditorProps) => ReactElement) => {
  function Editor({ content }: BlockEditorProps): ReactElement {
    useEffect(() => {
      onMount()
      return onUnmount
    }, [])
    return createElement('div', { className: 'test-embed-editor', 'data-content': content })
  }
  return Editor
}

describe('unified embed refresh', () => {
  let host: HTMLDivElement
  let root: Root
  let mounts: number
  let unmounts: number

  beforeEach(() => {
    harness.requests.length = 0
    harness.api.resolveEmbed.mockReset()
    harness.api.resolveEmbed.mockImplementation((wire: string, pagePath: string) => new Promise<EmbedResolved | null>((resolve, reject) => {
      harness.requests.push({ wire, pagePath, resolve, reject })
    }))
    mounts = 0
    unmounts = 0
    registerBlockType({ id: 'markdown', fileExtensions: ['.md'], Editor: fakeEditor(() => { mounts += 1 }, () => { unmounts += 1 }) })
    usePageStore.setState({
      pages: ['Notes/Host.md', 'Notes/Source.md'],
      activePage: 'Notes/Host.md',
      linkGraphVersion: 0,
    })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    usePageStore.setState({ pages: [], activePage: null, linkGraphVersion: 0 })
  })

  const render = async (...embeds: Array<{ target: string; pagePath: string }>): Promise<void> => {
    await act(async () => {
      root.render(createElement(
        'div',
        null,
        embeds.map((embed, i) => createElement(CrossNoteEmbed, { ...embed, readOnly: true, key: i })),
      ))
      await flush()
    })
  }

  it('refetches a mounted preview when the embedded note is saved with only plain text changed', async () => {
    await render({ target: 'Source#One', pagePath: 'Notes/Host.md' })
    await settlePending(resolved('old'))
    await act(async () => {
      usePageStore.getState().noteSaved('# One\nold', '# One\nnew')
      await flush()
    })
    expect(harness.requests).toHaveLength(1)
    await settlePending(resolved('new'))
    expect(host.querySelector('.test-embed-editor')?.getAttribute('data-content')).toBe('new')
  })

  it('keeps three mounted editors through five unchanged link versions without a placeholder', async () => {
    await render(
      { target: 'Source', pagePath: 'Notes/Host.md' },
      { target: 'Source', pagePath: 'Notes/Host.md' },
      { target: 'Source', pagePath: 'Notes/Host.md' },
    )
    expect(harness.requests).toHaveLength(3)
    expect(host.querySelectorAll('.embed-loading')).toHaveLength(3)
    await settlePending(resolved('same'))
    expect(mounts).toBe(3)
    expect(host.querySelectorAll('.embed-loading')).toHaveLength(0)

    for (let version = 1; version <= 5; version += 1) {
      await act(async () => {
        usePageStore.setState({ linkGraphVersion: version })
        await flush()
      })
      expect(host.querySelectorAll('.embed-loading')).toHaveLength(0)
      expect(harness.requests).toHaveLength(3)
      await settlePending(resolved('same'))
    }

    expect(mounts).toBe(3)
    expect(unmounts).toBe(0)
  })

  it('shows loading when the target or host path changes', async () => {
    await render({ target: 'Source', pagePath: 'Notes/Host.md' })
    await settlePending(resolved('old'))

    await render({ target: 'Other', pagePath: 'Notes/Host.md' })
    expect(host.querySelectorAll('.embed-loading')).toHaveLength(1)
    expect(harness.requests).toHaveLength(1)
    expect(harness.requests[0]).toMatchObject({ wire: 'Other', pagePath: 'Notes/Host.md' })
    await settlePending(resolved('other'))

    await render({ target: 'Other', pagePath: 'Work/Host.md' })
    expect(host.querySelectorAll('.embed-loading')).toHaveLength(1)
    expect(harness.requests).toHaveLength(1)
    expect(harness.requests[0]).toMatchObject({ wire: 'Other', pagePath: 'Work/Host.md' })
  })

  it('replaces changed content, and shows the failure state for a deleted or rejected target', async () => {
    const current = resolved('same')
    expect(updateEmbedDisplayState(current, resolved('same'))).toBe(current)
    expect(updateEmbedDisplayState(current, { ...current, owner: 'Notes/Other.md' })).not.toBe(current)
    expect(updateEmbedDisplayState(current, { ...current, type: 'code' })).not.toBe(current)

    await render({ target: 'Source', pagePath: 'Notes/Host.md' })
    await settlePending(resolved('old'))

    await act(async () => {
      usePageStore.setState({ linkGraphVersion: 1 })
      await flush()
    })
    await settlePending(resolved('new'))
    expect(host.querySelector<HTMLElement>('.test-embed-editor')?.dataset.content).toBe('new')
    expect(mounts).toBe(1)

    await act(async () => {
      usePageStore.setState({ linkGraphVersion: 2 })
      await flush()
    })
    await settlePending(null)
    expect(host.querySelector('.embed-missing')).not.toBeNull()
    expect(host.querySelector('.test-embed-editor')).toBeNull()

    await render({ target: 'Source', pagePath: 'Notes/Host.md' })
    await settlePending(resolved('restored'))
    await act(async () => {
      usePageStore.setState({ linkGraphVersion: 3 })
      await flush()
    })
    await rejectPending()
    expect(host.querySelector('.embed-missing')).not.toBeNull()
    expect(host.querySelector('.test-embed-editor')).toBeNull()
  })

  it('drops an older refresh response after a newer one has completed', async () => {
    await render({ target: 'Source', pagePath: 'Notes/Host.md' })
    await settlePending(resolved('old'))

    await act(async () => {
      usePageStore.setState({ linkGraphVersion: 1 })
      await flush()
    })
    const older = harness.requests.splice(0)
    await act(async () => {
      usePageStore.setState({ linkGraphVersion: 2 })
      await flush()
    })
    const newer = harness.requests.splice(0)
    expect(older).toHaveLength(1)
    expect(newer).toHaveLength(1)

    await act(async () => {
      newer[0].resolve(resolved('newer'))
      await flush()
    })
    expect(host.querySelector<HTMLElement>('.test-embed-editor')?.dataset.content).toBe('newer')
    await act(async () => {
      older[0].resolve(resolved('older'))
      await flush()
    })
    expect(host.querySelector<HTMLElement>('.test-embed-editor')?.dataset.content).toBe('newer')
  })
})
