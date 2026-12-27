import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const unifiedSource = readFileSync(new URL('./UnifiedPage.tsx', import.meta.url), 'utf8')
const markdownSource = readFileSync(new URL('../blocks/markdown/MarkdownBlock.tsx', import.meta.url), 'utf8')

const marker = (source: string, stage: string): number =>
  source.match(new RegExp(`markNoteSwitchTiming\\(switchTiming, '${stage}'\\)`, 'g'))?.length ?? 0

describe('note switch timing wiring', () => {
  it('connects each production phase exactly once', () => {
    expect(marker(unifiedSource, 'routeRead')).toBe(1)
    expect(marker(markdownSource, 'editorConstructed')).toBe(1)
    expect(marker(markdownSource, 'bodyParsed')).toBe(1)
    expect(marker(markdownSource, 'firstPaint')).toBe(1)
    expect(marker(unifiedSource, 'secondRead')).toBe(1)

    expect(markdownSource.indexOf("'bodyParsed'")).toBeGreaterThan(markdownSource.indexOf("'editorConstructed'"))
    expect(markdownSource.indexOf("'firstPaint'")).toBeGreaterThan(markdownSource.indexOf("'bodyParsed'"))
    expect(unifiedSource.indexOf("'secondRead'")).toBeGreaterThan(unifiedSource.indexOf("'routeRead'"))
  })
})
