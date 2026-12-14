import { describe, expect, it } from 'vitest'
import { decodeHome, homeTemplate, museFile } from './homeFile'

describe('native homepage files', () => {
  it('round trips native files including deleted high block IDs', () => {
    const text = homeTemplate('personal').replace('dashboard3:', 'amadeus_next_id: 20\ndashboard3:')
    const page = decodeHome(text, 'Today.dashboard.md', false)
    expect(page.manifest.nextId).toBe(20)
    expect(Object.keys(page.blocks)).toEqual(['brief', 'tasks', 'calendar'])
  })
  it('rejects newer files, broken layouts and orphaned content', () => {
    const file = homeTemplate('today')
    for (const text of [file.replace('page/3', 'page/4'), file.replace('dashboard3:', 'dashboard3: ['), file + '<!-- a other -->\n', 'Hello']) {
      expect(() => decodeHome(text, 'Today', false)).toThrow()
    }
  })
  it('accepts only the fixed live Muse surface in the agent folder', () => {
    const text = homeTemplate('muse')
    expect(decodeHome(text, museFile, true).blocks.brief.content).toContain('muse-brief')
    expect(() => decodeHome(text.replace('muse-brief', 'calendar'), museFile, true)).toThrow()
    expect(() => decodeHome(homeTemplate('personal'), museFile, true)).toThrow()
  })
})
