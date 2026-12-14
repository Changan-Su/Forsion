import { embeddedType, viewOptions, withViewMode } from './widgetModes'
import { parseWidget } from '@amadeus-shared/dashboard'
import { describe, expect, it } from 'vitest'
import { decodeHome, homeTemplate, matchesProjectVault, museFile, projectVaultTag } from './homeFile'

describe('native homepage files', () => {
  it('round trips native files including deleted high block IDs', () => {
    const text = homeTemplate('today').replace('dashboard3:', 'amadeus_next_id: 20\ndashboard3:')
    const page = decodeHome(text, 'Today.dashboard.md', false)
    expect(page.manifest.nextId).toBe(20)
    expect(Object.keys(page.blocks)).toEqual(['welcome', 'resume', 'week', 'tasks', 'brief', 'recent'])
  })
  it('uses independent native cards, omits unavailable providers and never seeds sample data', () => {
    const clock = decodeHome(homeTemplate('clock'), 'clock', false)
    expect(Object.keys(clock.blocks)).toEqual(['clock', 'tasks', 'week', 'brief', 'recent'])
    const minimal = homeTemplate('today', undefined, { calendar: false, muse: false })
    expect(Object.keys(decodeHome(minimal, 'minimal', false).blocks)).toEqual(['welcome', 'resume', 'recent'])
    expect(minimal).toContain('type: home-welcome')
    expect(minimal).not.toMatch(/home-(tasks|week|brief)/)
  })
  it('offers reading and weekly layouts without a specific vault or sample content', () => {
    const writing = decodeHome(homeTemplate('writing'), 'reading', false)
    const planner = decodeHome(homeTemplate('planner'), 'weekly', false)
    expect(Object.keys(writing.blocks)).toEqual(['resume', 'recent'])
    expect(Object.keys(planner.blocks)).toEqual(['week', 'tasks', 'resume'])
    expect(() => homeTemplate('planner', undefined, { calendar: false })).toThrow()
  })
  it('changes only the presentation of paired native views', () => {
    const source = '```view\ntype: home-week\nsource: personal\ntitle: Agenda\n```'
    const full = withViewMode(source, true)
    expect(embeddedType(parseWidget(full)!.opts)).toBe('calendar')
    expect(withViewMode(full, false)).toBe(source)
    expect(embeddedType({ type: 'not-registered', dashMode: 'full' })).toBe('not-registered')
    expect(embeddedType({ type: 'home-brief', dashMode: 'full' })).toBe('muse-brief')
  })
  it('keeps the todo source through tab changes and supports explicit resets', () => {
    const opts = { type: 'home-tasks', dashMode: 'full', db: 'work.db', src: 'db' }
    const updated = viewOptions(opts, { view: 'today' })
    expect(updated).toEqual({ ...opts, view: 'today' })
    expect(viewOptions(updated, { db: '', src: 'all' })).toEqual({ ...updated, db: '', src: 'all' })
  })
  it('binds an existing database by path without embedding its contents', async () => {
    const opts = { project: 'Writing', dbPath: 'Projects/Sprint 1.db', vaultTag: await projectVaultTag('vault A') }
    const text = homeTemplate('project', undefined, opts)
    expect(text).not.toContain('vault A')
    const { blocks, manifest } = decodeHome(text, 'project', false)
    expect(await matchesProjectVault(manifest.fmExtra!, 'vault A')).toBe(true)
    expect(await matchesProjectVault(manifest.fmExtra!, 'vault B')).toBe(false)
    expect(await matchesProjectVault('home_project_vault: ', 'vault B')).toBe(false)
    expect(await matchesProjectVault('', 'vault B')).toBe(true)
    expect(blocks.progress.content).toContain('type: amadeus-db')
    expect(blocks.progress.content).toContain('dbPath: Projects/Sprint 1.db')
    expect(blocks.welcome.content).toContain('project: Writing')
    expect(() => homeTemplate('project')).toThrow()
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
    expect(() => decodeHome(homeTemplate('today'), museFile, true)).toThrow()
  })
})
