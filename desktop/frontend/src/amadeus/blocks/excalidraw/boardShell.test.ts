/** Which whiteboard's shell the right panel's Library tab follows (boardShell.ts registry). Without a workspace (harness,
 *  check:boardshell S7): the newest registered / touched entry. With one: the main area's front tab, matched by leaf id
 *  (= Dockview panel id) — stubbed here with the same minimal Dockview shape as lcl's activeMainPanel.test.ts. */
import { afterEach, describe, expect, it } from 'vitest'
import { useWorkspace } from '@lcl/engine'
import type { DockviewApi } from 'dockview-react'
import { frontBoardShell, registerBoardShell, touchBoardShell, type BoardShell } from './boardShell'

const shell = (): BoardShell => ({ toggleMenu() {}, setPropsHost() {}, mountLibrary: () => () => {} })

type G = { id: string; activePanel: P | null; panels: P[] }
type P = { id: string; params: Record<string, unknown>; group: G }
function workspace() {
  const panels: P[] = []
  const groups: Record<string, G> = {}
  const api = { panels, activePanel: null as P | null, getPanel: (id: string) => panels.find((p) => p.id === id), toJSON: () => ({}) }
  const add = (id: string, type: string, loc: string, gid: string): P => {
    const group = (groups[gid] ??= { id: gid, activePanel: null, panels: [] })
    const p: P = { id, params: { __loc: loc, __type: type }, group }
    panels.push(p)
    group.panels.push(p)
    group.activePanel = p
    return p
  }
  useWorkspace.getState().setApi(api as unknown as DockviewApi)
  const focus = (p: P): void => { p.group.activePanel = p; api.activePanel = p; useWorkspace.getState().refreshTabs() }
  return { add, focus }
}

afterEach(() => { useWorkspace.getState().setApi(null) })

describe('board shell registry', () => {
  it('follows the newest registration, then the last touched whiteboard', () => {
    const a = shell()
    const b = shell()
    const offA = registerBoardShell('a', a)
    const offB = registerBoardShell('b', b)
    expect(frontBoardShell()?.shell).toBe(b)
    touchBoardShell('a')
    expect(frontBoardShell()?.leafId).toBe('a')
    offA()
    expect(frontBoardShell()?.leafId).toBe('b')
    offB()
    expect(frontBoardShell()).toBeNull()
  })

  it('a remounted canvas replaces its leaf entry, and the old unregister does not remove the new one', () => {
    const first = shell()
    const second = shell()
    const offFirst = registerBoardShell('a', first)
    const offSecond = registerBoardShell('a', second)
    offFirst() // the old canvas's cleanup runs after the new one registered
    expect(frontBoardShell()?.shell).toBe(second)
    offSecond()
    expect(frontBoardShell()).toBeNull()
  })

  it('in a workspace: the main area front tab wins over recency; a note in front means none; focus in a side panel keeps the board', () => {
    const { add, focus } = workspace()
    const chat = add('chat-panel#1', 'chat-panel', 'right', 'gr')
    const boardA = add('amadeus-drawing#1', 'amadeus-drawing', 'main', 'g1')
    const note = add('amadeus-editor#1', 'amadeus-editor', 'main', 'g1')
    add('amadeus-drawing#2', 'amadeus-drawing', 'main', 'g2')
    const a = shell()
    const offA = registerBoardShell('amadeus-drawing#1', a)
    const offB = registerBoardShell('amadeus-drawing#2', shell()) // registered last: the fallback would pick it
    focus(boardA)
    expect(frontBoardShell()?.shell).toBe(a)
    focus(chat) // typing in the side chat: the main area's last focused group still has board A in front
    expect(frontBoardShell()?.leafId).toBe('amadeus-drawing#1')
    focus(note) // a note in front of that group
    expect(frontBoardShell()).toBeNull()
    offA()
    offB()
  })
})
