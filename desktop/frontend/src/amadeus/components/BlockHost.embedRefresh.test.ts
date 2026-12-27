// @vitest-environment happy-dom
import { act, createElement, useEffect, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmbedResolved } from '@amadeus-shared/ipc'
import type { BlockEditorProps } from '../blocks/registry'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type PendingRequest = {
  target: string
  pagePath: string
  resolve: (value: EmbedResolved | null) => void
  reject: (reason?: unknown) => void
}

const harness = vi.hoisted(() => {
  const noop = vi.fn()
  const blocks = Object.fromEntries(['b1', 'b2', 'b3'].map((id) => [id, { id, type: 'markdown', content: '![[Source]]' }]))
  const state = {
    blocks,
    activePage: 'Notes/Host.md',
    pages: ['Notes/Host.md', 'Notes/Source.md'],
    files: [],
    linkGraphVersion: 0,
    dndActiveId: null,
    dndOverId: null,
    focusRequest: null,
    loadNonce: {},
    embedRenderers: [],
    setBlockContent: noop,
    insertBlockAfter: noop,
    duplicateBlock: noop,
    splitToColumn: noop,
    deleteBlock: noop,
    deleteBlockFocusPrev: noop,
    mergeWithPrev: noop,
    focusAdjacent: noop,
    moveBlockDir: noop,
    requestFocus: noop,
    consumeFocus: noop,
    openWikiLink: noop,
  }
  const selection = { ids: new Set<string>(), activeEmbed: null, select: noop, clear: noop, setActiveEmbed: noop }
  return { requests: [] as PendingRequest[], api: { resolveEmbed: vi.fn() }, state, selection }
})

vi.mock('../api', () => ({ amadeus: harness.api }))
vi.mock('../store/pageStore', () => {
  const usePageStore = Object.assign((selector: (state: typeof harness.state) => unknown) => selector(harness.state), {
    getState: () => harness.state,
  })
  return { usePageStore, useScopedPageStore: () => ({ getState: () => harness.state }) }
})
vi.mock('../store/blockSelection', () => ({
  useBlockSelection: Object.assign((selector: (state: typeof harness.selection) => unknown) => selector(harness.selection), {
    getState: () => harness.selection,
  }),
}))
vi.mock('../plugins/pluginStore', () => ({
  usePluginStore: (selector: (state: { embedRenderers: unknown[] }) => unknown) => selector({ embedRenderers: [] }),
  findEmbedRenderer: () => null,
}))
vi.mock('../../i18n', () => ({ registerMessages: vi.fn(), useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@amadeus/lib/linkRequest', () => ({ requestLink: () => false }))
vi.mock('../../lazyRetry', () => ({ lazyRetry: () => () => null }))
vi.mock('../lib/vaultFiles', () => ({ resolveFileName: () => null }))
vi.mock('../lib/clampMenu', () => ({ OverlayAt: ({ children }: { children: ReactElement }) => children }))
vi.mock('../lib/overlayPortal', () => ({ OverlayPortal: ({ children }: { children: ReactElement }) => children }))
vi.mock('@dnd-kit/core', () => ({ useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }) }))
vi.mock('@dnd-kit/sortable', () => ({ useSortable: () => ({
  attributes: {}, listeners: {}, setNodeRef: vi.fn(), setActivatorNodeRef: vi.fn(), transform: null, transition: undefined, isDragging: false,
}) }))
vi.mock('@dnd-kit/utilities', () => ({ CSS: { Translate: { toString: () => '' } } }))
vi.mock('lucide-react', () => ({ Columns2: () => null, Copy: () => null, Link2: () => null, Maximize2: () => null, Trash2: () => null }))
vi.mock('./MediaPlayer', () => ({ MediaPlayer: () => null }))
vi.mock('./WebEmbed', () => ({ WebEmbed: () => null }))
vi.mock('./BookmarkCard', () => ({ BookmarkCard: () => null }))
vi.mock('../blocks/database/EmbeddedDatabase', async () => ({ EmbeddedDatabase: () => null, ShareTables: (await import('react')).createContext(false) }))
vi.mock('../blocks/excalidraw/ExcalidrawEmbed', () => ({ ExcalidrawEmbed: () => null }))
vi.mock('../blocks/button/ButtonBlock', () => ({ ButtonBlock: () => null }))
vi.mock('../blocks/plugin/PluginEmbed', () => ({ PluginEmbed: () => null }))

const { BlockHost, updateEmbedDisplayState } = await import('./BlockHost')
const { registerBlockType } = await import('../blocks/registry')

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

describe('block embed refresh', () => {
  let host: HTMLDivElement
  let root: Root
  let mounts: number
  let unmounts: number

  beforeEach(() => {
    harness.requests.length = 0
    harness.api.resolveEmbed.mockReset()
    harness.api.resolveEmbed.mockImplementation((target: string, pagePath: string) => new Promise<EmbedResolved | null>((resolve, reject) => {
      harness.requests.push({ target, pagePath, resolve, reject })
    }))
    Object.assign(harness.state, {
      blocks: Object.fromEntries(['b1', 'b2', 'b3'].map((id) => [id, { id, type: 'markdown', content: '![[Source]]' }])),
      activePage: 'Notes/Host.md',
      pages: ['Notes/Host.md', 'Notes/Source.md'],
      linkGraphVersion: 0,
      dndActiveId: null,
      dndOverId: null,
      focusRequest: null,
      loadNonce: {},
    })
    harness.selection.ids.clear()
    harness.selection.activeEmbed = null
    mounts = 0
    unmounts = 0
    registerBlockType({ id: 'markdown', fileExtensions: ['.md'], Editor: fakeEditor(() => { mounts += 1 }, () => { unmounts += 1 }) })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
  })

  const render = async (version: number): Promise<void> => {
    await act(async () => {
      root.render(createElement(
        'div',
        null,
        ['b1', 'b2', 'b3'].map((blockId) => createElement(BlockHost, {
          blockId,
          gutterLead: createElement('span', { 'data-version': version }),
          key: blockId,
        })),
      ))
      await flush()
    })
  }

  it('keeps three mounted editors through five unchanged link versions without a placeholder', async () => {
    await render(0)
    expect(harness.requests).toHaveLength(3)
    expect(host.querySelectorAll('.embed-loading')).toHaveLength(3)
    expect(harness.requests.every((request) => request.pagePath === 'Notes/Host.md')).toBe(true)
    await settlePending(resolved('same'))
    expect(mounts).toBe(3)
    expect(host.querySelectorAll('.embed-loading')).toHaveLength(0)

    for (let version = 1; version <= 5; version += 1) {
      harness.state.linkGraphVersion = version
      await render(version)
      expect(host.querySelectorAll('.embed-loading')).toHaveLength(0)
      expect(harness.requests).toHaveLength(3)
      await settlePending(resolved('same'))
    }

    expect(mounts).toBe(3)
    expect(unmounts).toBe(0)
  })

  it('shows loading when the target or host path changes and passes the host path to resolveEmbed', async () => {
    await render(0)
    await settlePending(resolved('old'))

    harness.state.blocks = Object.fromEntries(['b1', 'b2', 'b3'].map((id) => [id, { id, type: 'markdown', content: '![[Other]]' }]))
    await render(1)
    expect(host.querySelectorAll('.embed-loading')).toHaveLength(3)
    expect(harness.requests).toHaveLength(3)
    expect(harness.requests.every((request) => request.target === 'Other' && request.pagePath === 'Notes/Host.md')).toBe(true)
    await settlePending(resolved('other'))

    harness.state.activePage = 'Work/Host.md'
    await render(2)
    expect(host.querySelectorAll('.embed-loading')).toHaveLength(3)
    expect(harness.requests).toHaveLength(3)
    expect(harness.requests.every((request) => request.target === 'Other' && request.pagePath === 'Work/Host.md')).toBe(true)
  })

  it('replaces changed content, and shows the failure state for a deleted or rejected target', async () => {
    const current = resolved('same')
    expect(updateEmbedDisplayState(current, resolved('same'))).toBe(current)
    expect(updateEmbedDisplayState(current, { ...current, owner: 'Notes/Other.md' })).not.toBe(current)
    expect(updateEmbedDisplayState(current, { ...current, type: 'code' })).not.toBe(current)

    await render(0)
    await settlePending(resolved('old'))

    harness.state.linkGraphVersion = 1
    await render(1)
    await settlePending(resolved('new'))
    expect(host.querySelectorAll('.test-embed-editor')).toHaveLength(3)
    expect(host.querySelector<HTMLElement>('.test-embed-editor')?.dataset.content).toBe('new')
    expect(mounts).toBe(3)

    harness.state.linkGraphVersion = 2
    await render(2)
    await settlePending(null)
    expect(host.querySelectorAll('.embed-missing')).toHaveLength(3)
    expect(host.querySelectorAll('.test-embed-editor')).toHaveLength(0)

    harness.state.blocks = Object.fromEntries(['b1', 'b2', 'b3'].map((id) => [id, { id, type: 'markdown', content: '![[Source]]' }]))
    await render(3)
    await settlePending(resolved('restored'))
    harness.state.linkGraphVersion = 3
    await render(4)
    await rejectPending()
    expect(host.querySelectorAll('.embed-missing')).toHaveLength(3)
    expect(host.querySelectorAll('.test-embed-editor')).toHaveLength(0)
  })

  it('drops an older refresh response after a newer one has completed', async () => {
    await render(0)
    await settlePending(resolved('old'))

    harness.state.linkGraphVersion = 1
    await render(1)
    const older = harness.requests.splice(0)
    harness.state.linkGraphVersion = 2
    await render(2)
    const newer = harness.requests.splice(0)
    expect(older).toHaveLength(3)
    expect(newer).toHaveLength(3)

    await act(async () => {
      newer.forEach((request) => request.resolve(resolved('newer')))
      await flush()
    })
    expect(host.querySelector<HTMLElement>('.test-embed-editor')?.dataset.content).toBe('newer')
    await act(async () => {
      older.forEach((request) => request.resolve(resolved('older')))
      await flush()
    })
    expect(host.querySelector<HTMLElement>('.test-embed-editor')?.dataset.content).toBe('newer')
  })
})
