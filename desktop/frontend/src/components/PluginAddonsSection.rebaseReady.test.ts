// @vitest-environment happy-dom
// #1203 走查(第 3 期 C5 顺带):适配好了、卡已进收件箱 → 原插件设置页「拓展」那一行指向收件箱,不再回到「让 Tangu 适配」。
import { describe, expect, it } from 'vitest'
import { addonRebaseReadyInInbox } from './PluginAddonsSection'
import type { RebaseJobView } from '../amadeus/plugins/addons/rebaseState'

const job = (over: Partial<RebaseJobView>): RebaseJobView => ({
  id: '0123456789abcdef', addon: { id: 'anki', packageId: 'anki', name: 'Anki', version: '0.1.0' },
  source: { kind: 'plain', dir: 'anki' }, copyDir: '/x', bases: [{ id: 'flashcards', version: '2.0.0', dir: 'flashcards' }], reason: 'mismatch', createdAt: 1, updatedAt: 1,
  phase: 'ready', inbox: ['msg-1'], noticed: 'ready', ...over,
})

const ANKI = { id: 'anki', version: '0.1.0' }
const NOW = [ANKI, { id: 'flashcards', version: '2.0.0' }]
describe('适配好了、卡已进收件箱', () => {
  it('最近一个作业 ready + 那封信记下了 → 指向收件箱(带信的 id)', () => {
    expect(addonRebaseReadyInInbox(ANKI, NOW, [job({})])?.inbox).toEqual(['msg-1'])
  })
  it('负对照:还没发出信 / 信没记下 id / 不是 ready / 最近的是另一个作业 / 别的拓展 → 不指', () => {
    expect(addonRebaseReadyInInbox(ANKI, NOW, [job({ noticed: undefined })])).toBeUndefined()
    expect(addonRebaseReadyInInbox(ANKI, NOW, [job({ inbox: [] })])).toBeUndefined()
    for (const phase of ['running', 'failed', 'swapped', 'restored', 'expired'] as const) expect(addonRebaseReadyInInbox(ANKI, NOW, [job({ phase })])).toBeUndefined()
    expect(addonRebaseReadyInInbox(ANKI, NOW, [job({}), job({ id: 'fedcba9876543210', phase: 'running', createdAt: 2, inbox: [], noticed: undefined })])).toBeUndefined()
    expect(addonRebaseReadyInInbox({ id: 'kanji', version: '0.1.0' }, NOW, [job({})])).toBeUndefined()
  })
  it('负对照:之后原插件或拓展又换了版(卡上换上只会过期)→ 不指', () => {
    expect(addonRebaseReadyInInbox(ANKI, [ANKI, { id: 'flashcards', version: '3.0.0' }], [job({})])).toBeUndefined()
    expect(addonRebaseReadyInInbox({ id: 'anki', version: '0.2.0' }, NOW, [job({})])).toBeUndefined()
    expect(addonRebaseReadyInInbox(ANKI, [ANKI], [job({})])).toBeUndefined()
  })
})
