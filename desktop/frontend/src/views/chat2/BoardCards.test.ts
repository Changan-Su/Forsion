/** 白板卡的排布:每块板一张、挂在这条消息里对它最后一次成功写之后;改动数按结果首行相加;只有 board_create = 新白板。 */
import { describe, expect, it } from 'vitest'
import type { ToolEvent } from '../../types'
import { formatBoardHead } from '../../../../../tangu-agent/src/contracts/board'
import { translate } from '../../i18n'
import { boardCardTitle, planBoardCards, thumbMaxSize, undoNote } from './BoardCards'
import { partitionToolSegment } from './EditorialMessage'

const edit = (id: string, path: string, c: [number, number, number], rev: string, argPath = path): ToolEvent => ({
  id, name: 'board_edit', done: true, arguments: JSON.stringify({ path: argPath }),
  result: `${formatBoardHead(path, { added: c[0], updated: c[1], deleted: c[2] }, rev)}\nidMap: {}`,
})
const t = (key: string, vars?: Record<string, string | number>) => translate(key, vars)

describe('planBoardCards', () => {
  it('one card per board, on its last successful write; counts summed over the message', () => {
    const events: ToolEvent[] = [
      edit('e1', 'Weekly.excalidraw.md', [2, 0, 0], 'r1'),
      { id: 'read', name: 'board_read', done: true, result: 'Board …' },
      edit('e2', 'Other.excalidraw.md', [1, 0, 0], 'r9'),
      edit('e3', 'Weekly.excalidraw.md', [1, 1, 0], 'r2', 'Weekly'), // the model spelled the path differently: the head decides
      { id: 'e4', name: 'board_edit', done: true, isError: true, arguments: JSON.stringify({ path: 'Weekly.excalidraw.md' }), result: 'Error: stale' },
      { id: 'e5', name: 'board_edit', done: true, arguments: JSON.stringify({ path: 'Weekly.excalidraw.md' }), result: 'The board changed since you read it. Re-plan.' },
      { id: 'e6', name: 'board_edit', done: false, arguments: JSON.stringify({ path: 'Weekly.excalidraw.md' }) },
    ]
    const plan = planBoardCards(events)
    expect([...plan.keys()]).toEqual(['e3', 'e2'])
    expect(plan.get('e3')).toEqual({ path: 'Weekly.excalidraw.md', added: 3, updated: 1, deleted: 0, created: false, edited: true, revisions: ['r1', 'r2'], lastRevision: 'r2' })
    expect(plan.get('e2')?.revisions).toEqual(['r9'])
  })

  it('board_create only → a new-board card; create then edit → counts', () => {
    const created: ToolEvent = { id: 'c1', name: 'board_create', done: true, arguments: JSON.stringify({ path: 'Plan.excalidraw.md' }), result: formatBoardHead('Plan.excalidraw.md', { added: 0, updated: 0, deleted: 0 }, 'r0') }
    const plainCreate: ToolEvent = { id: 'c2', name: 'board_create', done: true, arguments: JSON.stringify({ path: 'Bare.excalidraw.md' }), result: 'Created Bare.excalidraw.md' }
    let plan = planBoardCards([created, plainCreate])
    expect(plan.get('c1')).toMatchObject({ created: true, edited: false })
    expect(plan.get('c2')).toMatchObject({ path: 'Bare.excalidraw.md', created: true })
    expect(planBoardCards([{ ...plainCreate, id: 'c3', arguments: JSON.stringify({ path: 'Notes/Plan.md' }) }]).size).toBe(0)
    expect(boardCardTitle(plan.get('c1')!, t)).toBe('Plan · 新白板')
    plan = planBoardCards([created, edit('e1', 'Plan.excalidraw.md', [4, 0, 0], 'r1')])
    expect([...plan.keys()]).toEqual(['e1'])
    expect(boardCardTitle(plan.get('e1')!, t)).toBe('Plan · 4 处修改')
  })

  it('titles and undo notes read naturally', () => {
    const spec = { path: 'Team/周会白板.excalidraw.md', added: 2, updated: 1, deleted: 1, created: false, edited: true, revisions: [] }
    expect(boardCardTitle(spec, t)).toBe('周会白板 · 4 处修改')
    expect(boardCardTitle({ ...spec, added: 1, updated: 0, deleted: 0 }, t)).toBe('周会白板 · 1 处修改')
    expect(undoNote({ restored: 2, tombstoned: 1, skipped: 1 }, t)).toBe('已撤销：还原了 2 处，移除了 1 个新加的，1 处你之后改过，保留未动')
    expect(undoNote({ restored: 0, tombstoned: 0, skipped: 3 }, t)).toBe('没有可撤销的：这些改动你之后都改过了')
  })

  it('the card follows the tool segment that holds the last write, like web cards', () => {
    const e1 = edit('e1', 'Weekly.excalidraw.md', [1, 0, 0], 'r1')
    const read: ToolEvent = { id: 'r', name: 'read_file', done: true, result: 'x' }
    const plan = planBoardCards([e1, read])
    const parts = partitionToolSegment([e1, read], [], false, undefined, undefined, (ev) => plan.get(ev.id))
    expect(parts.map((p) => p.t)).toEqual(['tools', 'board'])
    expect(parts[0]).toEqual({ t: 'tools', events: [e1, read] })
  })
})

describe('thumbMaxSize', () => {
  it('renders at the box width × devicePixelRatio, in 160 px steps, within 160…2400', () => {
    expect(thumbMaxSize(416, 2)).toBe(960)
    expect(thumbMaxSize(416, 1)).toBe(480)
    expect(thumbMaxSize(172, 2)).toBe(480)
    expect(thumbMaxSize(0, 1)).toBe(160)
    expect(thumbMaxSize(2000, 3)).toBe(2400)
  })
})
