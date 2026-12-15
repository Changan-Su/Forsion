import { expect, it } from 'vitest'
import { workFileName } from './workFileScope'

it('lists workspace artifacts but keeps private trees and profile documents out of the library', () => {
  expect(workFileName('/research/notes.md')).toBe('notes.md')
  expect(workFileName('images/chart.png')).toBe('chart.png')
  for (const path of ['/human/profile.md', 'AGENTS/project/result.txt', 'sub\\agent\\id.txt', '.config/a', 'a/../b', 'docs/MEMORY.md', 'human.md', 'SOUL.md', 'AGENTS.md', '']) {
    expect(workFileName(path)).toBeUndefined()
  }
})
