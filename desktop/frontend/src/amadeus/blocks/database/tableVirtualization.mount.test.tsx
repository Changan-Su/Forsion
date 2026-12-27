/* @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { DbFile } from '@amadeus-shared/db/schema'
import { TABLE_ROW_ESTIMATE } from './tableVirtualization'

vi.mock('../../api', () => ({ amadeus: {} }))
vi.setConfig({ testTimeout: 15_000 })

const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; React: typeof React }
g.IS_REACT_ACT_ENVIRONMENT = true
g.React = React

let root: Root | null = null
const { DatabaseEmbed } = await import('./DatabaseEmbed')

const database = (count: number): DbFile => ({
  version: 1,
  name: 'Notes',
  columns: Array.from({ length: 9 }, (_, index) => ({ id: `c${index}`, name: `Column ${index}`, type: 'text' as const })),
  rows: Array.from({ length: count }, (_, index) => ({ id: `row-${index}`, cells: { c0: `Row ${index}` } })),
})

const host = (): HTMLElement => document.getElementById('host')!
const dataRows = (): HTMLElement[] => [...host().querySelectorAll<HTMLElement>('.amx-db-row[data-row]')]

async function mount(db: DbFile, readOnly = true): Promise<void> {
  document.body.innerHTML = '<div id="host"></div>'
  root = createRoot(host())
  await act(async () => { root!.render(createElement(DatabaseEmbed, { db, readOnly })) })
}

async function settle(): Promise<void> {
  await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)) })
}

afterEach(async () => {
  if (root) await act(async () => { root!.unmount() })
  root = null
  document.body.innerHTML = ''
})

describe('large table viewport window', () => {
  it('mounts only a bounded number of rows for 5,500 rows', async () => {
    await mount(database(5_500))
    await settle()
    expect(dataRows().length).toBeLessThan(80)
    expect(dataRows().length).toBeLessThan(5_500)
    expect(host().querySelector('[data-virtual-table]')?.getAttribute('data-grid-row-count')).toBe('5500')
    expect(host().querySelectorAll('.amx-db-cell').length).toBeLessThan(80 * 9)
  })

  it('keeps every row mounted at the threshold', async () => {
    await mount(database(200))
    expect(dataRows()).toHaveLength(200)
    expect(host().querySelector('[data-virtual-table]')).toBeNull()
  })

  it('moves keyboard focus from a mounted row to an unmounted row', async () => {
    await mount(database(5_500), false)
    await settle()
    const rows = dataRows()
    const source = rows[rows.length - 1]
    const sourceCell = source.querySelector<HTMLElement>('[data-db-cell]')!
    const sourceIndex = Number(source.getAttribute('data-grid-row-index'))
    await act(async () => { sourceCell.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    await settle()
    expect(document.activeElement?.getAttribute('data-grid-row-index')).toBe(String(sourceIndex + 1))
  })

  it('shows the requested middle and final rows with complete placeholder height', async () => {
    await mount(database(5_500))
    await settle()
    const virtualHost = host().querySelector<HTMLElement>('[data-virtual-table]')!
    const focusRow = async (rowIndex: number): Promise<void> => {
      await act(async () => {
        virtualHost.dispatchEvent(new CustomEvent('db-grid-focus', { bubbles: true, detail: { rowIndex, colIndex: 0 } }))
      })
      await settle()
    }
    const assertWindow = (rowIndex: number): void => {
      const body = host().querySelector<HTMLElement>('.amx-db-virtual-body')!
      const start = Number(body.dataset.virtualRangeStart)
      const end = Number(body.dataset.virtualRangeEnd)
      expect(start).toBeLessThanOrEqual(rowIndex)
      expect(end).toBeGreaterThan(rowIndex)
      const top = Number.parseFloat((body.firstElementChild as HTMLElement).style.height)
      const bottom = Number.parseFloat((body.lastElementChild as HTMLElement).style.height)
      const total = Number(virtualHost.dataset.virtualTotalHeight)
      expect(top + (end - start) * TABLE_ROW_ESTIMATE + bottom).toBe(total)
      expect(dataRows().some((row) => row.getAttribute('data-grid-row-index') === String(rowIndex))).toBe(true)
    }
    await focusRow(2_750)
    assertWindow(2_750)
    await focusRow(5_499)
    assertWindow(5_499)
  })

  it('focuses a newly appended row after adding it', async () => {
    await mount(database(5_500), false)
    await settle()
    await act(async () => { host().querySelector<HTMLButtonElement>('.amx-db-newbtn')!.click() })
    await settle()
    expect(document.activeElement?.getAttribute('data-grid-row-index')).toBe('5500')
  })

  it('filters a row that was outside the mounted slice', async () => {
    await mount(database(5_500))
    const search = host().querySelector<HTMLInputElement>('.amx-db-search')!
    await act(async () => { search.focus() })
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(search, 'Row 5000')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
    expect(dataRows()).toHaveLength(1)
    expect(dataRows()[0].textContent).toContain('Row 5000')
  })
})
