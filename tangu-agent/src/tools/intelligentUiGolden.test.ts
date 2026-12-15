import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { intelligentUiProvider, intelligentUiSection, intelligentUiV2Section } from './builtin/intelligentUi.js'
import { validateUIDocument } from '../shared/intelligentUi.js'

/** 金样(#1087):目录接管 schema 行之后,模型看到的提示段与工具定义必须与接管前逐字相同(前缀缓存不动、不必跑 live)。
 *  哈希取自改造前的 origin/main(7d25183c7)。要有意改文字时,另开提示段或在 PR 里写明前缀缓存一次性失效,再更新这里。 */
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)
const definitionOf = (ctx: any) => { const t = intelligentUiProvider.tools()[0]; return JSON.stringify(t.definitionFor?.(ctx) ?? t.definition) }
const errorOf = (version: 1 | 2): string => { try { validateUIDocument({ version, id: 'a', title: 'A', inputs: [], resources: [], blocks: [{ id: 'b', kind: 'prose' }] }) } catch (e) { return String(e) } return '' }
const v1 = ['intelligent-ui.v1'], v2 = ['intelligent-ui.v1', 'intelligent-ui.v2']
export const goldenTexts = (): Record<string, string> => ({
  'section html+cards': intelligentUiSection({ html: true, appCards: true }),
  'section html': intelligentUiSection({ html: true, appCards: false }),
  'section cards': intelligentUiSection({ html: false, appCards: true }),
  'section native': intelligentUiSection({ html: false, appCards: false }),
  'v2 html': intelligentUiV2Section(true),
  'v2 native': intelligentUiV2Section(false),
  'tool desktop v1': definitionOf({ client: 'desktop/2.14.9', clientCapabilities: v1 }),
  'tool desktop v2': definitionOf({ client: 'desktop/2.14.9', clientCapabilities: v2 }),
  'tool desktop widget': definitionOf({ client: 'desktop/2.14.9', clientCapabilities: [...v2, 'widget.v1'], execMode: 'host' }),
  'tool mobile v1': definitionOf({ client: 'mobile/2.14.9', clientCapabilities: v1 }),
  'tool mobile v2': definitionOf({ client: 'mobile/2.14.9', clientCapabilities: v2 }),
  'unknown block v1': errorOf(1),
  'unknown block v2': errorOf(2),
})
const GOLDEN: Record<string, string> = {
  'section cards': '4a4b5e5ee6028c73',
  'section html': 'eb693badc9a6138e',
  'section html+cards': '51f783fae2e9deae',
  'section native': '4fc25f3ca5aeec94',
  'tool desktop v1': '40aa186ddbec5328',
  'tool desktop v2': '36b4d8f75eaa8465',
  'tool desktop widget': '90200d19d3d5b81b',
  'tool mobile v1': 'e0c3cc84c085672d',
  'tool mobile v2': 'c4fe2d37d242c64d',
  'v2 html': '8011a82908e74700',
  'v2 native': '6807d9240969dbdf',
  'unknown block v1': '208cbe78cae274d4',
  'unknown block v2': '0b03b1c58ae986b9',
}

describe('Intelligent UI prompt golden', () => {
  it('section and tool text match the pre-catalog bytes', () => {
    // 对不上时:IUI_GOLDEN_DUMP=<文件> 把全文写出来,与改造前的同一份 diff
    if (process.env.IUI_GOLDEN_DUMP) writeFileSync(process.env.IUI_GOLDEN_DUMP, JSON.stringify(goldenTexts(), null, 1))
    const got = Object.fromEntries(Object.entries(goldenTexts()).map(([k, v]) => [k, sha(v)]))
    expect(got).toEqual(GOLDEN)
  })
})
