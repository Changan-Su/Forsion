/** turnScenes: the scene each agent write left, for the chat card's thumbnail of that turn. */
import { beforeEach, describe, expect, it } from 'vitest'
import { clearTurnScenes, rememberTurnScene, turnSceneAt, TURN_SCENES_MAX } from './turnScenes'

const scene = (n: number) => ({ elements: [{ id: `e${n}`, type: 'rectangle', version: n, versionNonce: n, isDeleted: false }] }) as never

describe('turnScenes', () => {
  beforeEach(() => clearTurnScenes())
  it('finds a scene by path and revision only', () => {
    rememberTurnScene('A.excalidraw.md', 'r1', scene(1))
    expect(turnSceneAt('A.excalidraw.md', 'r1')).toEqual(scene(1))
    expect(turnSceneAt('A.excalidraw.md', 'r2')).toBeNull()
    expect(turnSceneAt('B.excalidraw.md', 'r1')).toBeNull()
  })
  it('keeps the newest TURN_SCENES_MAX', () => {
    for (let i = 0; i <= TURN_SCENES_MAX; i++) rememberTurnScene('A.excalidraw.md', `r${i}`, scene(i))
    expect(turnSceneAt('A.excalidraw.md', 'r0')).toBeNull()
    expect(turnSceneAt('A.excalidraw.md', `r${TURN_SCENES_MAX}`)).not.toBeNull()
  })
  it('skips a scene over the budget (images)', () => {
    rememberTurnScene('A.excalidraw.md', 'big', { elements: [], files: { f: { dataURL: 'x'.repeat(25_000_000) } } } as never)
    expect(turnSceneAt('A.excalidraw.md', 'big')).toBeNull()
  })
})
