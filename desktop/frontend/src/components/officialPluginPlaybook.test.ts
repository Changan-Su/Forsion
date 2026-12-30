import { describe, expect, it } from 'vitest'
import { findOfficialPluginPlaybook, groupOfficialPluginPlaybooks, OFFICIAL_PLUGIN_PLAYBOOK, playbookCopy } from './officialPluginPlaybook'

describe('official plugin playbook', () => {
  it('covers all 15 official plugin ids and their catalog aliases', () => {
    expect(OFFICIAL_PLUGIN_PLAYBOOK).toHaveLength(15)
    expect(OFFICIAL_PLUGIN_PLAYBOOK.every((entry) => entry.painPoints.length > 0 && entry.upgrade.zh && entry.upgrade.en && entry.performance?.zh && entry.performance?.en)).toBe(true)
    expect(findOfficialPluginPlaybook({ id: 'forsion-plugin-notebook', installSlug: 'notebook' })?.workflow).toBe('writing')
    expect(findOfficialPluginPlaybook({ id: 'forsion-mindmap', installSlug: 'mindmap', publisher: 'official' })?.id).toBe('forsion-plugin-mindmap')
    expect(findOfficialPluginPlaybook({ id: 'market-video', installSlug: 'video-studio', publisher: 'official' })?.id).toBe('forsion-video-studio')
    expect(findOfficialPluginPlaybook({ id: 'market-pdf', installSlug: 'pdf-reader', publisher: 'official' })?.id).toBe('forsion-plugin-pdf-reader')
    for (const entry of OFFICIAL_PLUGIN_PLAYBOOK) {
      const slug = entry.aliases?.[0] ?? entry.id
      expect(findOfficialPluginPlaybook({ id: `market-${slug}`, installSlug: slug, publisher: 'official' })?.id).toBe(entry.id)
    }
    const cards = OFFICIAL_PLUGIN_PLAYBOOK.map((entry, index) => ({
      id: `market-${entry.id}`,
      installSlug: entry.aliases?.[0] ?? entry.id,
      type: 'plugin' as const,
      source: 'github' as const,
      name: entry.name.en,
      summary: '',
      author: 'Forsion',
      downloads: index,
    }))
    expect(groupOfficialPluginPlaybooks(cards).flatMap((group) => group.items)).toHaveLength(15)
  })

  it('matches legacy install slugs and leaves unknown cards untouched', () => {
    expect(findOfficialPluginPlaybook({ id: 'market-pdf', installSlug: 'forsion-plugin-better-pdf', publisher: 'official' })?.id).toBe('forsion-plugin-pdf-reader')
    expect(findOfficialPluginPlaybook({ id: 'catalog-unknown-pdf', installSlug: 'vendor-pdf-2026', name: 'PDF Reader', publisher: 'official' })?.id).toBe('forsion-plugin-pdf-reader')
    expect(findOfficialPluginPlaybook({ id: 'catalog-unknown-notebook', installSlug: 'vendor-notes', name: 'Notebook', publisher: 'official' })?.id).toBe('forsion-plugin-notebook')
    expect(findOfficialPluginPlaybook({ id: 'third-party-notebook', installSlug: 'vendor-notes', name: 'Notebook', publisher: 'developer' })).toBeUndefined()
    expect(findOfficialPluginPlaybook({ id: 'third-party-alias', installSlug: 'notebook', name: 'Other plugin', publisher: 'developer' })).toBeUndefined()
    expect(findOfficialPluginPlaybook({ id: 'community-plugin', installSlug: 'community-plugin' })).toBeUndefined()
    expect(playbookCopy({ zh: '中文', en: 'English' }, 'zh')).toBe('中文')
    expect(playbookCopy({ zh: '', en: 'English' }, 'zh')).toBe('English')
  })
})
