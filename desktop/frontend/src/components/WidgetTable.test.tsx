// @vitest-environment happy-dom
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { DbFile } from '@amadeus-shared/db/schema'
import { useDbStore } from '../amadeus/store/dbStore'
import { WidgetTable } from './WidgetTable'

const bridge = vi.hoisted(() => ({
  readDatabase: vi.fn(), writeDatabase: vi.fn(), open: vi.fn(), toast: vi.fn(),
  onPathGone: vi.fn<typeof import('../amadeus/store/pageStore').onNotePathGone>(),
}))
vi.mock('../amadeus/api', () => ({ amadeus: bridge }))
vi.mock('../amadeus/store/pageStore', async () => {
  const { create } = await import('zustand')
  return { usePageStore: create(() => ({ vaultRoot: 'vault', files: ['T.db'] })), onNotePathGone: bridge.onPathGone }
})
vi.mock('../amadeus/store/automationKick', () => ({ kickAutomation: vi.fn() }))
vi.mock('../amadeus/blocks/database/DatabaseDirectory', () => ({ DatabaseDirectory: vi.fn() }))
vi.mock('../amadeus/blocks/database/DatabaseEmbed', () => ({ kindOfIn: () => () => 'text' }))
vi.mock('../amadeusNav', () => ({ openDbAt: bridge.open }))
vi.mock('./RightPanel', () => ({ ContextMenu: vi.fn() }))
vi.mock('./PanelNotice', () => ({ panelToast: bridge.toast }))

const move = bridge.onPathGone.mock.calls[0][0]
const path = 'T.db'
const data: DbFile = { version: 2, tableId: 't1', name: 'T', columns: [{ id: 'c', name: 'Item', type: 'text' }], rows: [] }
const fresh = { status: 'ok', path, data: { ...data, rows: [{ id: 'external', cells: { c: 'Tea' } }] } }

afterEach(() => {
  useDbStore.setState({ entries: {} })
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it.each(['unknown', 'moved', 'ok'])('没有绑定写时加行，确认表后刷新结果为 %s', async result => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('React', React)
  const foot = document.createElement('div')
  const root = createRoot(document.createElement('div'))
  bridge.readDatabase.mockResolvedValueOnce({ status: 'ok', path, data })
  try {
    await React.act(async () => root.render(<WidgetTable id="w" title="Test" used={['Item']} inChat={false}
      link={{ v: 1, t: 't1', db: path, name: 'T', at: '', fields: [{ f: 'Item', c: 'c', n: 'Item' }] }}
      slots={{ chip: null, bars: null, foot }} onView={() => {}} />))
    const before = useDbStore.getState().entries[path]
    bridge.readDatabase.mockImplementationOnce(async () => {
      // 原表移走，原路径放入带同一 tableId 的副本。卡片仍握着原表的身份。
      if (result === 'moved') move(path, 'file', 'moved.db')
      return fresh
    }).mockResolvedValue(result === 'unknown' ? { status: 'missing', reason: 'unknown' } : fresh)
    await React.act(async () => foot.querySelector('button')!.click())
    expect(bridge.readDatabase).toHaveBeenNthCalledWith(3, path, path)
    if (result === 'ok') {
      expect(bridge.writeDatabase).toHaveBeenCalledOnce()
      expect(bridge.writeDatabase).toHaveBeenCalledWith(path, expect.objectContaining({ rows: [fresh.data.rows[0], expect.anything()] }))
      expect(bridge.open).toHaveBeenCalledOnce()
    } else {
      expect(bridge.writeDatabase).not.toHaveBeenCalled()
      if (result === 'moved') expect(useDbStore.getState().entries[path].identity).not.toBe(before.identity)
      expect(useDbStore.getState().entries[before.identity!].data!.rows).toEqual([])
      expect(bridge.toast).toHaveBeenCalledWith(expect.stringContaining('没有记上'), true)
      expect(bridge.open).not.toHaveBeenCalled()
    }
  } finally { await React.act(async () => root.unmount()) }
})
