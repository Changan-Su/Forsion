// @vitest-environment happy-dom
// 过程分段(11-28 方案 B,docs/ToBeImproved/Chat过程展示方案_2026-11-28/):一类一行;看图 / 改文件另起一段并摆证据;
// 没做成的步不单独成段;返工不另起段;失败命令露输出尾巴;段太多折中间。
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolEvent } from '../types'
import { ToolGroup, describeTool, foldSegments, outputTail, patchFileStats, segmentSteps, stepOutcomes, type ProcessEvidence } from './ToolGroup'
import { resolveIn } from '../views/chat2/processEvidence'

let n = 0
const ev = (name: string, args: Record<string, unknown>, extra: Partial<ToolEvent> = {}): ToolEvent =>
  ({ id: `e${++n}`, name, arguments: JSON.stringify(args), done: true, result: 'ok', startedAt: 1, ...extra })
const read = (p: string) => ev('read_file', { path: p })
const img = (p: string, extra: Partial<ToolEvent> = {}) => ev('view_image', { path: p }, extra)
const run = (c: string, extra: Partial<ToolEvent> = {}) => ev('run_bash', { command: c }, extra)
const write = (p: string, lines = 3) => ev('write_file', { path: p, content: Array.from({ length: lines }, (_, i) => `l${i}`).join('\n') })
const edit = (p: string) => ev('edit_file', { path: p, old_string: 'a', new_string: 'b\nc' })

const kinds = (events: ToolEvent[]): string[] => {
  const descs = events.map((e) => describeTool(e))
  return segmentSteps(events, descs, stepOutcomes(events, false)).map((s) => `${s.kind}:${s.idx.length}`)
}

describe('segmentSteps', () => {
  it('reads, searches and commands share a line; images and edits each get their own', () => {
    const g1 = [ev('list_dir', { path: 'x' }), ev('grep', { pattern: 'p' }), read('a.tsx'), read('b.tsx'), run('npm run shot'), img('s/1.png'), img('s/2.png')]
    expect(kinds(g1)).toEqual(['explore:5', 'image:2'])
  })

  it('a fix to a file already touched in this group stays in the running line; a retried failure joins the line of its retry', () => {
    const g2 = [
      write('src/M.tsx'), edit('src/Menu.tsx'), edit('src/m.css'),
      run('npm run typecheck'), run('npx vitest run M', { isError: true, result: 'Tests 1 failed' }),
      edit('src/M.tsx'), run('npx vitest run M'), img('s/after.png'),
    ]
    expect(kinds(g2)).toEqual(['edit:3', 'explore:4', 'image:1'])
  })

  it('a failed first step waits for the segment of its retry; a rejected step joins the line before it', () => {
    const failEdit = { ...edit('a.ts'), isError: true, result: 'Error: old_string not found' }
    expect(kinds([failEdit, edit('a.ts'), read('b.ts')])).toEqual(['edit:2', 'explore:1'])
    const failedImg = img('gone.png', { isError: true, result: 'Error: file not found' })
    expect(kinds([read('a.ts'), failedImg])).toEqual(['explore:2'])
  })

  it('folds the middle once there are more than 8 segments, keeping the first 2, the last 4 and any busy one', () => {
    expect(foldSegments(11, new Set(), false)).toEqual([0, 1, { fold: 5, at: 2 }, 7, 8, 9, 10])
    expect(foldSegments(11, new Set([4]), false)).toEqual([0, 1, { fold: 2, at: 2 }, 4, { fold: 2, at: 5 }, 7, 8, 9, 10])
    expect(foldSegments(11, new Set(), true)).toHaveLength(11)
    expect(foldSegments(8, new Set(), false)).toHaveLength(8)
  })

  it('output tail keeps the last non-empty lines and drops the engine footer meant for the model', () => {
    expect(outputTail('a\n\nb\nc\nd\n\n')).toEqual(['b', 'c', 'd'])
    expect(outputTail('x\ny\nz\n\n[Full output: out-1. Use read_tool_output({id:"out-1"}) to retrieve]')).toEqual(['x', 'y', 'z'])
  })

  it('patch chips follow renames, skip deleted files and count lines per file', () => {
    const patch = ['*** Begin Patch', '*** Update File: src/old.ts', '*** Move to: src/new.ts', '@@', '-a', '+b', '+c', '*** Delete File: src/gone.ts', '*** Add File: src/add.ts', '+x', '*** End Patch'].join('\n')
    expect(patchFileStats(patch)).toEqual([
      { path: 'src/new.ts', adds: 2, dels: 1, deleted: false, added: false },
      { path: 'src/gone.ts', adds: 0, dels: 0, deleted: true, added: false },
      { path: 'src/add.ts', adds: 1, dels: 0, deleted: false, added: true },
    ])
    expect(patchFileStats('--- a/x.ts\n+++ b/x.ts\n@@\n-1\n+2\n--- a/y.ts\n+++ /dev/null\n-z')).toEqual([
      { path: 'x.ts', adds: 1, dels: 1, deleted: false, added: false },
      { path: 'y.ts', adds: 0, dels: 1, deleted: true, added: false },
    ])
  })

  it('resolves relative image paths against the session folder like the engine does', () => {
    expect(resolveIn('/Users/me/proj', 'shots/a.png')).toBe('/Users/me/proj/shots/a.png')
    expect(resolveIn('/Users/me/proj/', './a.png')).toBe('/Users/me/proj/a.png')
    expect(resolveIn('/Users/me/proj', '/tmp/a.png')).toBe('/tmp/a.png')
    expect(resolveIn('C:\\work', 'a.png')).toBe('C:\\work\\a.png')
    expect(resolveIn(undefined, 'a.png')).toBe('a.png')
  })
})

describe('ToolGroup segments', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
  })
  const opened: string[] = []
  const evidence: ProcessEvidence = {
    Thumb: ({ path }) => React.createElement('span', { className: 'tool-thumb', 'data-path': path }),
    openFile: (p) => { opened.push(p) },
  }
  const render = (props: Parameters<typeof ToolGroup>[0]) => act(async () => root.render(React.createElement(ToolGroup, props)))
  const sums = () => [...host.querySelectorAll('.tool-group-sum-long')].map((x) => x.textContent)

  it('one line per segment with a kind icon; viewed images become thumbnails and edits become chips', async () => {
    await render({
      evidence,
      events: [read('a.tsx'), run('npm run shot'), img('s/1.png'), img('s/2.png'), write('src/M.tsx', 48), edit('src/Menu.tsx'), edit('src/Menu.tsx')],
    })
    expect(sums()).toEqual(['运行 1 命令 · 读取 1 项', '看了 2 张图', '写入 1 文件 · 编辑 1 文件'])
    expect([...host.querySelectorAll('.tool-group')].map((g) => g.getAttribute('data-seg'))).toEqual(['explore', 'image', 'edit'])
    expect([...host.querySelectorAll('[data-seg="image"] .tool-thumb')].map((t) => t.getAttribute('data-path'))).toEqual(['s/1.png', 's/2.png'])
    const chips = [...host.querySelectorAll('[data-seg="edit"] .tool-chip')]
    expect(chips.map((c) => c.textContent)).toEqual(['M.tsx+48', 'Menu.tsx+4−2'])
    await act(async () => (chips[1] as HTMLButtonElement).click())
    expect(opened).toEqual(['src/Menu.tsx'])
  })

  it('more than six images show six thumbnails and a +N tile; without evidence there are no thumbnails, only the line', async () => {
    const many = Array.from({ length: 8 }, (_, i) => img(`s/${i}.png`))
    await render({ evidence, events: many })
    expect(host.querySelectorAll('.tool-thumb[data-path]')).toHaveLength(6)
    expect(host.querySelector('.tool-thumb--more')?.textContent).toBe('+2')
    await render({ events: many })
    expect(host.querySelector('.tool-evidence')).toBeNull()
    expect(sums()).toEqual(['看了 8 张图'])
  })

  it('a command that finally failed shows its last lines with the error lines marked; once retried it goes away', async () => {
    const fail = run('npx vitest run M', { isError: true, result: ' ❯ M.test.tsx\n   × respects reduced motion\n     expected "scroll" to be "static"\n Tests  1 failed | 3 passed (4)' })
    await render({ events: [read('a.ts'), fail] })
    const tail = host.querySelector('.tool-tail.is-err')
    expect([...tail!.children].map((d) => d.textContent?.trim())).toEqual(['× respects reduced motion', 'expected "scroll" to be "static"', 'Tests  1 failed | 3 passed (4)'])
    expect(tail!.querySelectorAll('.bad')).toHaveLength(3)
    await render({ events: [read('a.ts'), fail, run('npx vitest run M')] })
    expect(host.querySelector('.tool-tail.is-err')).toBeNull()
  })

  it('while running, the segment being worked on carries the step number of the whole group and a placeholder tile for the image', async () => {
    await render({ evidence, running: true, events: [read('a.ts'), img('s/1.png'), img('s/2.png', { done: false, result: undefined })] })
    expect(host.querySelector('[data-seg="image"] .tool-group-cur')?.textContent).toBe('读取 2.png… · 第 3 步')
    expect(host.querySelector('[data-seg="image"] .tool-thumb--wait')).not.toBeNull()
    expect(host.querySelectorAll('[data-seg="image"] .tool-thumb[data-path]')).toHaveLength(1)
  })

  it('an expanded line lists its calls, and successful commands show their last output lines', async () => {
    await render({ events: [read('a.ts'), run('npm run build', { result: 'step 1\nstep 2\nstep 3\nDone in 4s' })] })
    await act(async () => (host.querySelector('.tool-group-head') as HTMLButtonElement).click())
    expect(host.querySelectorAll('.tool-group-list > .tool-row')).toHaveLength(2)
    expect([...host.querySelectorAll('.tool-row .tool-tail > div')].map((d) => d.textContent)).toEqual(['step 2', 'step 3', 'Done in 4s'])
  })

  it('review fixes: parked calls give no evidence; every final failure gets its own labelled tail; rework adds up on the first chip', async () => {
    const parkedWrite = { ...write('src/p.ts', 5), parked: true, result: 'Awaiting approval' }
    const parkedRun = run('rm -rf build', { parked: true, result: 'Awaiting approval' })
    await render({ evidence, events: [parkedWrite, read('a.ts'), parkedRun] })
    expect(host.querySelector('.tool-chip')).toBeNull()
    await act(async () => (host.querySelectorAll('.tool-group-head')[0] as HTMLButtonElement).click())
    expect(host.querySelector('.tool-tail')).toBeNull()

    await render({ events: [run('npm run build', { isError: true, result: 'error TS2304' }), run('npm run lint', { isError: true, result: '1 problem (1 error)' })] })
    expect([...host.querySelectorAll('.tool-tail-label')].map((x) => x.textContent)).toEqual(['npm run build', 'npm run lint'])

    await render({ evidence, events: [write('app.ts', 10), read('b.ts'), edit('app.ts')] })
    expect([...host.querySelectorAll('.tool-chip')].map((c) => c.textContent)).toEqual(['app.ts+12−1'])
  })

  it('folds the middle of a long run into one line that opens on click', async () => {
    const events: ToolEvent[] = []
    for (let i = 0; i < 5; i++) events.push(read(`r${i}.ts`), img(`s/${i}.png`))
    await render({ events })
    expect(host.querySelectorAll('.tool-group')).toHaveLength(7) // 2 + 折叠行 + 4
    const more = host.querySelector('[data-seg="more"] .tool-group-head') as HTMLButtonElement
    expect(more.textContent).toBe('另外 4 段')
    await act(async () => more.click())
    expect(host.querySelectorAll('.tool-group')).toHaveLength(10)
  })
})
